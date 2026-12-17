import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { autoRunEnabled } from "./automation.js";
import { config } from "./config.js";
import { onScreen, type ScreenRun } from "./hidden-screen.js";
import { PLAN_KINDS, runScript, type PlanKind, type PlanStep } from "./plans.js";
import { neutralizeControlTokens } from "./sanitize.js";
import { screenLocked, withLockNote } from "./screen-lock.js";
import { desktopEnabled } from "./tools/desktop.js";

/**
 * A step of an automation in an app on this computer: "Use a computer app".
 *
 * The person picks an app and says what to do in it. In the editor, Enio's
 * operator writes that down as a plan (computer-step-write.ts); the steps
 * of the plan are kept on the automation's step, where the person reads
 * them and may change them, and Try runs them once, now. A run of the
 * automation then runs those steps exactly, with no model asked, and only
 * when three things hold: desktop control is on, "Run safe scripts
 * automatically" is on, and these steps for this app ran all the way
 * through when somebody pressed Try. The owner chose this (December 2026)
 * over a run that stops to wait for an approval, and over a step that is a
 * saved script under Scripts.
 *
 * What this keeps of a model's rule: a plan the model has just composed
 * never runs. Here nothing a model wrote runs until a person has pressed
 * Try on it, and a change to a single character of a script is another
 * script, which has to be tried again. The record of what was tried is the
 * text, by its digest (scriptsMark), and not a flag on the automation: a
 * flag would be one more thing a request could set, where a digest is only
 * written by the press that ran the text.
 *
 * Nothing from the steps before is ever put into a script. What flowed in
 * orders the step and nothing else; what the scripts print flows on to the
 * step after. A value carried into a script would be text nobody tried,
 * which is the slot in a saved script that plans.ts also declines.
 */

export const COMPUTER_APP_MAX = 100;
export const COMPUTER_TASK_MAX = 500;
export const COMPUTER_SCRIPTS_MAX = 12;
export const COMPUTER_SCRIPT_MAX = 20_000;
export const COMPUTER_SUMMARY_MAX = 200;
/** The longest reply a step hands on and keeps in its run. A script can
 *  print anything; the run's record and the next step's input are not the
 *  place for megabytes of it. */
const REPLY_MAX = 20_000;

/** Why this is not an app's name as `open -a` takes it, or null. The shape
 *  only: whether the app is still on this computer is the script's to find
 *  out when it runs, and it says so. */
export function computerAppIssue(name: unknown): string | null {
  if (typeof name !== "string" || !name.trim()) return "It names no app.";
  if (name !== name.trim() || name.length > COMPUTER_APP_MAX) return "Its app's name is not one an app has.";
  // A path or a control character is not a name: the editor picks from
  // what is installed, and a name is all a step carries.
  if (/[/\\\u0000-\u001f\u007f]/.test(name)) return "Its app's name is not one an app has.";
  return null;
}

/** Why these are not the steps a computer-app step keeps, or null. */
export function computerScriptsIssue(scripts: unknown): string | null {
  if (!Array.isArray(scripts)) return "Its scripts are not a list.";
  if (scripts.length > COMPUTER_SCRIPTS_MAX) return `It has more than ${COMPUTER_SCRIPTS_MAX} scripts.`;
  for (const step of scripts) {
    if (!step || typeof step !== "object" || Array.isArray(step)) return "One of its scripts is not a script.";
    const s = step as Record<string, unknown>;
    if (typeof s.script !== "string" || !s.script.trim()) return "One of its scripts is empty.";
    if (s.script.length > COMPUTER_SCRIPT_MAX) return `One of its scripts is longer than ${COMPUTER_SCRIPT_MAX} characters.`;
    if (s.summary !== undefined && (typeof s.summary !== "string" || s.summary.length > COMPUTER_SUMMARY_MAX)) {
      return "One of its scripts has a summary that is not a short line.";
    }
    if (s.kind !== undefined && !PLAN_KINDS.includes(s.kind as PlanKind)) return "One of its scripts is of a kind Enio does not run.";
  }
  return null;
}

/** The steps as they will run: only the three fields, the kind said. */
export function cleanScripts(scripts: PlanStep[]): PlanStep[] {
  return scripts.map((s) => ({ summary: String(s.summary ?? "").trim(), script: s.script, kind: s.kind ?? "applescript" }));
}

/**
 * What was tried, by its digest: the app and each script with its kind,
 * in order. Not the summaries, which say what a step is for and run
 * nothing, so a step can be renamed without being tried again.
 */
export function scriptsMark(app: string, scripts: PlanStep[]): string {
  return createHash("sha256")
    .update(JSON.stringify([app, scripts.map((s) => [s.kind ?? "applescript", s.script])]))
    .digest("hex");
}

/* ------------------------------------------------------- what was tried */

const TRIED_FILE = "tried-scripts.json";
/** Enough for every step anybody keeps; the oldest go first. */
const TRIED_MAX = 2000;

type TriedEntry = { mark: string; at: number };

/**
 * Kept with the machine state and not in the database: a try is a consent
 * given on this computer, like desktop control and auto-run, and an export
 * carries none of those (data-groups.ts). An automation loaded on another
 * computer is tried again there.
 */
function triedEntries(): TriedEntry[] {
  try {
    const parsed = JSON.parse(readFileSync(join(config.machineStateDir, TRIED_FILE), "utf8")) as { tried?: unknown };
    if (!Array.isArray(parsed.tried)) return [];
    return parsed.tried.filter(
      (e): e is TriedEntry =>
        !!e && typeof e === "object" && typeof (e as TriedEntry).mark === "string" && /^[0-9a-f]{64}$/.test((e as TriedEntry).mark) && typeof (e as TriedEntry).at === "number",
    );
  } catch {
    return [];
  }
}

/** Written whole, to a file of its own first: a half-written list would
 *  read as nothing tried, which fails every step until each is tried
 *  again. Safe, but nobody's fault. */
function storeTried(entries: TriedEntry[]): void {
  mkdirSync(config.machineStateDir, { recursive: true });
  const path = join(config.machineStateDir, TRIED_FILE);
  const next = `${path}.${process.pid}.tmp`;
  writeFileSync(next, JSON.stringify({ tried: entries.slice(-TRIED_MAX) }, null, 2) + "\n");
  renameSync(next, path);
}

/** Not exported: the only thing that marks a script tried is the press
 *  that ran it (tryScripts). */
function markTried(mark: string): void {
  storeTried([...triedEntries().filter((e) => e.mark !== mark), { mark, at: Date.now() }]);
}

/** Whether these scripts for this app ran all the way through when tried
 *  on this computer. */
export function wasTried(app: string, scripts: PlanStep[]): boolean {
  if (scripts.length === 0) return false;
  const mark = scriptsMark(app, scripts);
  return triedEntries().some((e) => e.mark === mark);
}

/* -------------------------------------------------------------- running */

export interface ScriptResult {
  step: number;
  summary: string;
  ok: boolean;
  output: string;
}

/** Each script by its kind, in order, stopping at the first that fails:
 *  what an approved plan does (plans.ts, approvePlan), screen lock and all.
 *  A stop is looked for between scripts; one already running finishes,
 *  because a script has nowhere to be stopped safely in the middle. */
async function runInOrder(
  scripts: PlanStep[],
  locked: () => Promise<boolean | null>,
  stopped: () => boolean = () => false,
  screen?: ScreenRun,
): Promise<ScriptResult[]> {
  const results: ScriptResult[] = [];
  for (const [i, step] of scripts.entries()) {
    if (stopped()) break;
    await screen?.beforeStep(step);
    const run = await runScript(step.script, step.kind ?? "applescript");
    await screen?.afterStep();
    if (!run.ok) {
      const lock = await locked().catch(() => null);
      results.push({ step: i + 1, summary: step.summary, ok: false, output: withLockNote(run.output, lock) });
      break;
    }
    results.push({ step: i + 1, summary: step.summary, ok: true, output: run.output });
  }
  return results;
}

/** The failure as one line or two: which script, and that the ones before
 *  it ran, since what they did to the computer is not undone. What the
 *  script said is defanged: a failed run is written into the conversation
 *  that ran it, which a model reads next. */
function failureOf(results: ScriptResult[], total: number): string {
  const failed = results.find((r) => !r.ok);
  if (!failed) return "";
  const name = failed.summary ? `"${failed.summary}"` : `script ${failed.step}`;
  const before = failed.step > 1 ? ` The ${failed.step - 1 === 1 ? "script" : `${failed.step - 1} scripts`} before it ran.` : "";
  const after = total > failed.step ? " Nothing after it ran." : "";
  const said = neutralizeControlTokens(failed.output.trim().split("\n").slice(0, 6).join("\n"));
  return `${name} did not work: ${said || "it ended with an error and said nothing."}${before}${after}`;
}

const DESKTOP_OFF_FIRST = "Desktop control is off, so";
/** Where it is turned on: the launcher's tile, the one switch for it. */
const DESKTOP_ON_HOW = "Turn it on from Control my computer on a new chat, or start Enio with ENIO_DESKTOP=1.";

let trying = false;

export type Tried =
  | { ok: true; results: ScriptResult[]; tried: true }
  | { ok: false; reason: string; results: ScriptResult[] };

/**
 * The person's press: run these now, and, when every one of them ran, note
 * them as tried. Reached from its authed route and nothing else
 * (computer-step.test.ts walks the sources for it): no tool, turn,
 * automation or schedule tries a script, because trying is the vouching.
 *
 * Desktop control has to be on, as it has to be to approve a plan. One at
 * a time for the whole agent: two presses at once would be two scripts
 * driving one screen.
 */
export async function tryScripts(
  app: string,
  scripts: PlanStep[],
  opts: { locked?: () => Promise<boolean | null> } = {},
): Promise<Tried> {
  const appIssue = computerAppIssue(app);
  if (appIssue) return { ok: false, reason: `This step cannot be tried. ${appIssue}`, results: [] };
  const issue = computerScriptsIssue(scripts);
  if (issue) return { ok: false, reason: `This step cannot be tried. ${issue}`, results: [] };
  if (scripts.length === 0) return { ok: false, reason: "There is no script to try yet. Write one first.", results: [] };
  if (!desktopEnabled()) {
    return {
      ok: false,
      reason: `${DESKTOP_OFF_FIRST} nothing can run on this computer. ${DESKTOP_ON_HOW}`,
      results: [],
    };
  }
  if (trying) return { ok: false, reason: "Another step is being tried. Try this one when it has finished.", results: [] };
  trying = true;
  try {
    const steps = cleanScripts(scripts);
    // Where the person is, since they are watching it: told to the hidden
    // screen as a run whose every app is theirs, so one an earlier run
    // kept comes back to them first, and nothing it opens is kept.
    const results = await onScreen(steps, null, (screen) => runInOrder(steps, opts.locked ?? screenLocked, undefined, screen), { also: [app], watched: true });
    if (results.length === steps.length && results.every((r) => r.ok)) {
      markTried(scriptsMark(app, steps));
      return { ok: true, results, tried: true };
    }
    return { ok: false, reason: failureOf(results, steps.length), results };
  } finally {
    trying = false;
  }
}

/** What a run says when a step has nothing to run, and why. Fixed words,
 *  each pointing at the one place that changes it. */
export const NOT_WRITTEN = "This step has no script yet. Open it in the editor, write the script for it and try it.";
export const NOT_TRIED =
  "This step's scripts have not run all the way through on this computer since they were written or changed, so they were not run. Open the step in the editor and press Try it now.";
export const AUTO_RUN_OFF =
  'This step runs a script on its own, and "Run safe scripts automatically" is off, so it was not run. Turn it on under Scripts, or on the step.';
export const DESKTOP_OFF = `${DESKTOP_OFF_FIRST} this step cannot run. ${DESKTOP_ON_HOW}`;

/**
 * A computer-app step, run by the executor: the tried scripts, exactly,
 * with no model asked. Thrown out of with the reason when it cannot run or
 * a script fails, so the step fails and what is downstream of it does not
 * run. The reply is what the scripts printed, which is what flows on.
 *
 * Asked at every run, never read off what was true when the automation was
 * saved: a switch can be turned off, and a script edited, in between.
 */
export async function runTriedScripts(
  app: string | undefined,
  scripts: PlanStep[] | undefined,
  opts: { locked?: () => Promise<boolean | null>; stopped?: () => boolean } = {},
): Promise<string> {
  if (!app || computerAppIssue(app)) throw new Error("This step does not say which app it is for. Pick the app on the step.");
  if (!scripts || scripts.length === 0) throw new Error(NOT_WRITTEN);
  if (computerScriptsIssue(scripts)) throw new Error(NOT_WRITTEN);
  if (!desktopEnabled()) throw new Error(DESKTOP_OFF);
  if (!autoRunEnabled()) throw new Error(AUTO_RUN_OFF);
  const steps = cleanScripts(scripts);
  if (!wasTried(app, steps)) throw new Error(NOT_TRIED);
  // On the hidden screen when the person chose it: nobody is watching a
  // run, and the app it opens is its own. A try (above) is a person
  // watching, and runs where they are.
  const results = await onScreen(steps, null, (screen) => runInOrder(steps, opts.locked ?? screenLocked, opts.stopped, screen), { also: [app] });
  if (results.some((r) => !r.ok)) throw new Error(failureOf(results, steps.length));
  if (results.length < steps.length) {
    const ran = results.length;
    throw new Error(`Stopped by the user.${ran > 0 ? ` ${ran === 1 ? "The first script" : `The first ${ran} scripts`} ran before the stop.` : ""}`);
  }
  return replyOf(app, results);
}

/** What the scripts printed, or, when none printed anything, what was done
 *  in the summaries' words. Defanged of control tokens here, because it
 *  reaches the next step's prompt without passing the tool chokepoint
 *  (executeCall): a note read out of an app, or a page a script fetched,
 *  is untrusted text like any tool's result. */
function replyOf(app: string, results: ScriptResult[]): string {
  const printed = results.map((r) => r.output.trim()).filter((o) => o && o !== "(no output)");
  const reply =
    printed.length > 0
      ? printed.join("\n\n")
      : (() => {
          const done = results.map((r) => r.summary).filter(Boolean);
          return done.length > 0 ? `Done in ${app}: ${done.join("; ")}.` : `Done in ${app}.`;
        })();
  const cut = reply.length > REPLY_MAX ? `${reply.slice(0, REPLY_MAX).trimEnd()}\n… (cut: ${reply.length - REPLY_MAX} more characters)` : reply;
  return neutralizeControlTokens(cut);
}
