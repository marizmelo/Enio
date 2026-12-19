import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { getDb } from "./memory/db.js";
import { logMessage } from "./memory/store.js";
import { recordTurn } from "./memory/traces.js";
import { currentModelId } from "./model-settings.js";
import { stem } from "./suggest.js";
import { config } from "./config.js";
import { screenLocked, withLockNote } from "./screen-lock.js";
import { onScreen } from "./hidden-screen.js";
import { autoRunEnabled, pagesWithoutAsking, setAutoRun, setPageWithoutAsking } from "./automation.js";

/**
 * Proposed actions, waiting for a person to say yes.
 *
 * The model does not execute anything it composes. When no tested recipe
 * covers a request, it writes down what it intends to do and stops; the script
 * is stored here and runs only after the user approves it, from the server,
 * outside the turn. That inverts the thing that kept going wrong: a model that
 * cannot reliably write AppleScript was nonetheless free to run whatever it
 * wrote, and to keep trying variations when they failed.
 *
 * A plan is a list of steps rather than one script. Cramming "open Notes, make
 * a note, set its body" into a single AppleScript is where the model reliably
 * goes wrong, and a list also gives the user something to read: three sentences
 * with three scripts under them, rather than one wall to consent to. Steps run
 * in order and stop at the first failure, so a half-finished plan is visible as
 * a half-finished plan instead of an error with no account of what already ran.
 *
 * Approving is a one-off. Saving promotes the steps to a named recipe, after
 * which it is *selected* rather than re-authored -- so a thing that worked once
 * keeps working, and the model never has to get the same characters right
 * twice.
 *
 * Persisted rather than held in memory so an approval survives a restart, and
 * so there is a record of what was proposed and what was allowed.
 */

export type PlanKind = "applescript" | "shell" | "python";

export const PLAN_KINDS: PlanKind[] = ["applescript", "shell", "python"];

export interface PlanStep {
  summary: string;
  script: string;
  /**
   * Missing means AppleScript, which is what every stored plan meant before
   * there was anything else.
   *
   * The other two exist because the model is measurably better at them. It
   * cannot reliably write AppleScript -- that observation is what the whole
   * recipe mechanism was built around -- while Python is one of the best
   * represented languages in any training set. Moving work down from GUI
   * scripting to a library call improves execution and *authoring* at once.
   */
  kind?: PlanKind;
}

export interface Plan {
  id: string;
  sessionId: string | null;
  summary: string;
  kind: PlanKind;
  /** JSON-encoded PlanStep[]. Stored as text so the column survives a schema
   *  that predates steps, and parsed through planSteps() which tolerates the
   *  old single-script shape. */
  payload: string;
  status: "pending" | "approved" | "declined" | "saved";
  result: string | null;
  createdAt: number;
  /** What the person asked for, quoted. Null on plans from before it was
   *  kept, and on ones proposed with no turn behind them. */
  request?: string | null;
  /**
   * Where the steps came from, when not from the model writing them this
   * turn: `saved:<name>` is a script the person saved, offered again;
   * `open` is an app the model went to open without being asked to.
   */
  source?: string | null;
  /**
   * The apps the person asked to see, as the harness read them when the
   * plan was proposed, JSON. Read then because the reply before the
   * request was in view: "ok, open it" after "I can open Notes" asks for
   * Notes, and the request alone no longer says so when the plan is
   * approved. The hidden screen keeps none of these (hidden-screen.ts).
   */
  asked?: string | null;
  /**
   * What the harness could tell was wrong with the plan when it was
   * proposed, JSON: a step that does not compile, a command or an app
   * this computer does not have, a button's name that was never read from
   * the app (plan-check.ts). Facts, each a sentence; a model's opinion of
   * its own plan is never here. The card says them before Run.
   */
  doubts?: string | null;
}

/** The columns of a plan, as every read here selects them. */
const PLAN_COLUMNS = `id, session_id AS sessionId, summary, kind, payload, status, result,
              created_at AS createdAt, request, source, asked, doubts`;

/** What the harness doubted about a plan (Plan.doubts), read leniently:
 *  anything unreadable is nothing doubted. */
export function planDoubts(plan: Pick<Plan, "doubts">): string[] {
  if (!plan.doubts) return [];
  try {
    const raw = JSON.parse(plan.doubts) as unknown;
    return Array.isArray(raw) ? raw.filter((d): d is string => typeof d === "string" && d.trim() !== "") : [];
  } catch {
    return [];
  }
}

/** The apps a plan's person asked to see (Plan.asked), read leniently:
 *  anything unreadable is none, which is every plan from before it was
 *  kept. */
export function planAsked(plan: Pick<Plan, "asked">): string[] {
  if (!plan.asked) return [];
  try {
    const raw = JSON.parse(plan.asked) as unknown;
    return Array.isArray(raw) ? raw.filter((a): a is string => typeof a === "string" && a.trim() !== "").map((a) => a.trim()) : [];
  } catch {
    return [];
  }
}

/**
 * The steps of a plan, whatever shape it was stored in.
 *
 * Plans written before steps existed hold a bare script. Reading those as a
 * one-step plan costs nothing and means an approval sitting in the database
 * across an upgrade still works, rather than throwing on a JSON parse.
 */
export function planSteps(plan: Plan): PlanStep[] {
  try {
    const parsed = JSON.parse(plan.payload);
    if (Array.isArray(parsed)) {
      return parsed
        .filter((s) => s && typeof s.script === "string")
        .map((s) => ({
          summary: String(s.summary ?? "").trim(),
          script: String(s.script),
          kind: PLAN_KINDS.includes(s.kind) ? (s.kind as PlanKind) : "applescript",
        }));
    }
  } catch {
    // Not JSON: the older single-script form.
  }
  return [{ summary: plan.summary, script: plan.payload }];
}

/**
 * The useful part of an osascript failure.
 *
 * stderr when there is one; the timeout named plainly when the process was
 * killed, because a killed process writes no stderr and `stderr ?? message`
 * passed that emptiness straight through -- the model got "Could not read
 * that: " with nothing after the colon, which teaches it nothing.
 */
export function osascriptFailure(err: unknown): string {
  const e = err as Error & { stderr?: string; killed?: boolean; signal?: string };
  if (e.stderr?.trim()) return e.stderr.trim();
  if (e.killed || e.signal === "SIGTERM") {
    return "Timed out. The window may be too complex to read; try a more specific request.";
  }
  return e.message ?? String(err);
}

const now = () => Date.now();

export function proposePlan(input: {
  sessionId?: string | null;
  summary: string;
  kind: PlanKind;
  steps: PlanStep[];
  request?: string | null;
  source?: string | null;
  asked?: string[] | null;
  doubts?: string[] | null;
}): Plan {
  const plan: Plan = {
    id: randomUUID(),
    sessionId: input.sessionId ?? null,
    summary: input.summary.trim(),
    kind: input.kind,
    payload: JSON.stringify(input.steps),
    status: "pending",
    result: null,
    createdAt: now(),
    request: input.request?.trim().slice(0, 600) || null,
    source: input.source ?? null,
    asked: input.asked && input.asked.length > 0 ? JSON.stringify(input.asked.slice(0, 20)) : null,
    doubts: input.doubts && input.doubts.length > 0 ? JSON.stringify(input.doubts.slice(0, 8)) : null,
  };

  getDb()
    .prepare(
      `INSERT INTO plans (id, session_id, summary, kind, payload, status, created_at, request, source, asked, doubts)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
    )
    .run(plan.id, plan.sessionId, plan.summary, plan.kind, plan.payload, plan.createdAt, plan.request, plan.source, plan.asked, plan.doubts);

  return plan;
}

/**
 * Plans still waiting on a decision, with their steps already parsed.
 *
 * The approval card travels to the desktop app over the live stream and
 * nowhere else, so before this existed a restart orphaned any pending plan:
 * it sat in the database forever with no surface left to approve or decline
 * it from. A client restoring a conversation asks here for the cards to
 * re-draw.
 */
export function listPendingPlans(): Array<{
  id: string;
  sessionId: string | null;
  summary: string;
  steps: PlanStep[];
  createdAt: number;
  request: string | null;
  source: string | null;
  doubts: string[];
}> {
  const rows = getDb()
    .prepare(`SELECT ${PLAN_COLUMNS} FROM plans WHERE status = 'pending' ORDER BY created_at ASC`)
    .all() as Plan[];
  return rows.map((p) => ({
    id: p.id,
    sessionId: p.sessionId,
    summary: p.summary,
    steps: planSteps(p),
    createdAt: p.createdAt,
    request: p.request ?? null,
    source: p.source ?? null,
    doubts: planDoubts(p),
  }));
}

export function getPlan(id: string): Plan | null {
  const row = getDb()
    .prepare(`SELECT ${PLAN_COLUMNS} FROM plans WHERE id = ?`)
    .get(id) as Plan | undefined;
  return row ?? null;
}

/**
 * Replace a pending plan's steps with what the user actually approved.
 *
 * The sheet is editable, so the text on screen can differ from what the model
 * proposed -- and what the user read is what they consented to. Writing it
 * back before the run keeps the record, the approval and the execution as one
 * thing rather than three versions of it.
 */
export function replacePlanSteps(id: string, steps: PlanStep[]): void {
  // Marked when what is written back is not what was proposed: the window
  // sends the steps with every approval, changed or not, and a lesson read
  // off this plan later has to know which it was (lesson-store.ts).
  const plan = getPlan(id);
  const was = plan ? planSteps(plan) : [];
  const same =
    was.length === steps.length &&
    was.every((s, i) => s.script === steps[i]!.script && s.summary === String(steps[i]!.summary ?? "").trim() && s.kind === (steps[i]!.kind ?? "applescript"));
  getDb()
    // What was doubted was doubted of the steps as proposed: changed, they
    // are other steps, and nothing has looked at those.
    .prepare(`UPDATE plans SET payload = ?, edited = CASE WHEN ? THEN 1 ELSE edited END, doubts = CASE WHEN ? THEN NULL ELSE doubts END WHERE id = ? AND status = 'pending'`)
    .run(JSON.stringify(steps), same ? 0 : 1, same ? 0 : 1, id);
}

export function settlePlan(id: string, status: Plan["status"], result?: string): void {
  getDb()
    .prepare(`UPDATE plans SET status = ?, result = ?, decided_at = ? WHERE id = ?`)
    .run(status, result ?? null, now(), id);
}

/**
 * Run one script, reporting failure rather than throwing.
 *
 * Shared by approving a plan and by saving a recipe, because both obey the
 * same rule: a script is promoted to something reusable only after it has been
 * seen to work. A recipe is *selected* from then on rather than re-authored,
 * so one that never ran would be re-run verbatim forever, failing identically,
 * with nothing in the loop positioned to notice.
 */
export async function runAppleScript(
  script: string,
): Promise<{ ok: boolean; output: string }> {
  return runScript(script, "applescript");
}

/**
 * The interpreter for Python steps.
 *
 * enio's own runtime venv when it exists -- it already carries pyobjc, so a
 * Python step can reach the accessibility tree, the clipboard and everything
 * else the bridge uses. A bare python3 otherwise, so a machine without the
 * MLX runtime is not cut off from scripting entirely.
 */
export function pythonPath(): string {
  const venv = join(config.runtimeDir, ".venv", "bin", "python");
  return existsSync(venv) ? venv : "python3";
}

/** Run one step by its kind. Always resolves: a failure is a result, because
 *  a plan reports where it stopped rather than throwing the turn away. */
export async function runScript(
  script: string,
  kind: PlanKind = "applescript",
): Promise<{ ok: boolean; output: string }> {
  const [command, args] =
    kind === "applescript"
      ? ["osascript", ["-e", script]]
      : kind === "python"
        ? [pythonPath(), ["-c", script]]
        : ["/bin/bash", ["-c", script]];
  try {
    const { stdout, stderr } = await promisify(execFile)(command as string, args as string[], {
      timeout: config.shellTimeoutMs,
      maxBuffer: 4_000_000,
      cwd: config.workspace,
    });
    return { ok: true, output: (stdout || stderr).trim() || "(no output)" };
  } catch (err) {
    // stderr is where a failing interpreter says what was wrong, and it is
    // routinely more useful than the exit status.
    const e = err as Error & { stderr?: string };
    if (kind === "applescript") return { ok: false, output: osascriptFailure(err) };
    return { ok: false, output: (e.stderr?.trim() || e.message || String(err)).slice(0, 4000) };
  }
}

export interface StepResult {
  step: number;
  summary: string;
  output: string;
  ok: boolean;
}

export interface ApprovalOutcome {
  status: "approved" | "saved" | "failed";
  savedAs: string | null;
  results: StepResult[];
  ranSteps: number;
  totalSteps: number;
  output: string;
}

/**
 * Run an approved plan: steps in order, stopping at the first failure.
 *
 * Promotion to a recipe happens *after* the run, and only when every step
 * succeeded. A recipe is offered to the model in a tool description from then
 * on, and the model selects rather than re-authors it — so a script that never
 * worked would be re-run verbatim forever, failing identically each time, with
 * nothing in the loop positioned to notice. "Worked once keeps working" cuts
 * both ways: only things that worked once get to be recipes.
 *
 * The plan settles even when a step fails. Approval is one-shot by design, and
 * a retry after a half-run is a new proposal — the machine may already be in a
 * state the old script's assumptions no longer match.
 */
export async function approvePlan(
  plan: Plan,
  // `locked` is the question "is the screen locked", asked only after a
  // step has failed; a test gives its own answer.
  opts: { saveAs?: string; safe?: boolean; locked?: () => Promise<boolean | null> } = {},
): Promise<ApprovalOutcome> {
  const steps = planSteps(plan);
  const results: StepResult[] = [];
  let failed = false;

  // On the hidden screen when the person chose it (hidden-screen.ts): an
  // app the plan opens and the request did not ask to see is kept there,
  // and the apps read as asked for when it was proposed are not.
  // On their screen, or with the screen not on, the hooks do nothing.
  await onScreen(steps, plan.request, async (screen) => {
    for (const [i, step] of steps.entries()) {
      // Each step by its own kind: a plan may open an app with AppleScript and
      // then do the real work in Python, which is the point of having kinds.
      await screen.beforeStep(step);
      const run = await runScript(step.script, step.kind ?? "applescript");
      await screen.afterStep();
      if (!run.ok) {
        // Approved from a phone, nobody may be at the computer. A locked
        // screen is then the first thing to know about a step that failed,
        // and the step's own error ("no window") does not say it.
        const locked = await (opts.locked ?? screenLocked)().catch(() => null);
        results.push({ step: i + 1, summary: step.summary, output: withLockNote(run.output, locked), ok: false });
        failed = true;
        break;
      }
      results.push({ step: i + 1, summary: step.summary, output: run.output, ok: run.ok });
    }
  }, { asked: planAsked(plan) });

  let savedAs: string | null = null;
  if (!failed && opts.saveAs) {
    // A saved recipe is one script, so a multi-step plan is joined into one.
    // Steps exist to make a plan readable and to fail in a locatable place;
    // once approved and named, it is a single thing that worked.
    // One kind per recipe: a recipe is a single script from here on, and
    // joining an AppleScript to a Python one produces something no
    // interpreter can read.
    const kinds = new Set(steps.map((s) => s.kind ?? "applescript"));
    const saved =
      kinds.size > 1
        ? { ok: false as const, reason: "mixed" }
        : saveRecipe({
            name: opts.saveAs,
            summary: plan.summary,
            script: steps.map((s) => s.script).join("\n"),
            kind: [...kinds][0] ?? "applescript",
            safe: opts.safe === true,
            // Only when the plan was the whole answer to it. An app Enio
            // went to open is a first step: saved with the request, "what
            // does the chess board look like" was answered ever after by
            // an offer to open Chess. A saved script offered again
            // already has the request it was saved for.
            request: plan.source ? null : (plan.request ?? null),
          });
    if (saved.ok) savedAs = saved.name;
  }

  // A plan that half-ran must say so and say where: reporting only the error
  // would leave the user unable to tell what already happened to their machine.
  const transcript = results
    .map((r) => `${r.ok ? "ok" : "failed"} — ${r.step}. ${r.summary}\n${r.output}`)
    .join("\n\n");
  settlePlan(plan.id, savedAs ? "saved" : "approved", transcript);

  return {
    status: failed ? "failed" : savedAs ? "saved" : "approved",
    savedAs,
    results,
    ranSteps: results.length,
    totalSteps: steps.length,
    output: transcript,
  };
}

/* ---------- recipes promoted from approved plans ------------------------ */

export interface SavedRecipe {
  name: string;
  summary: string;
  script: string;
  kind: PlanKind;
  /**
   * A person has vouched for this one, so it may run without asking again.
   *
   * Off unless explicitly set. Saving a recipe records that it *worked*; this
   * records that someone is willing to have it repeat unattended, which is a
   * different judgement and not one the model or the save flow can make.
   */
  safe: boolean;
  /** What the person asked for when the plan it was saved from was
   *  written. Null for one written by hand in the panel. */
  request?: string | null;
}

/**
 * Names are normalised and checked rather than trusted: a saved recipe becomes
 * a selectable option in a tool description, and a name with punctuation or
 * spaces in it is one the model will fail to reproduce.
 *
 * Exported so the approval endpoint can reject a bad name *before* running the
 * plan — execution is one-shot, and finding out the name was invalid after the
 * steps have run would leave a successful run unsaveable.
 */
export function normalizeRecipeName(raw: string): string | null {
  const name = raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  return name.length >= 3 ? name : null;
}

export function saveRecipe(input: {
  name: string;
  summary: string;
  script: string;
  kind?: PlanKind;
  safe?: boolean;
  /** The request the plan was written for. Kept only when given: editing a
   *  script in the panel must not forget what it was for. */
  request?: string | null;
}): { ok: true; name: string } | { ok: false; reason: string } {
  const name = normalizeRecipeName(input.name);
  if (!name) return { ok: false, reason: "Name is too short." };

  getDb()
    .prepare(
      `INSERT INTO saved_recipes (name, summary, script, kind, safe, created_at, request)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET summary = excluded.summary,
         script = excluded.script, kind = excluded.kind, safe = excluded.safe,
         request = COALESCE(excluded.request, saved_recipes.request)`,
    )
    .run(
      name,
      input.summary.trim(),
      input.script,
      input.kind ?? "applescript",
      input.safe ? 1 : 0,
      now(),
      input.request?.trim() || null,
    );

  return { ok: true, name };
}

export function listSavedRecipes(): SavedRecipe[] {
  try {
    const rows = getDb()
      .prepare(`SELECT name, summary, script, kind, safe, request FROM saved_recipes ORDER BY name`)
      .all() as Array<Omit<SavedRecipe, "safe"> & { safe: number }>;
    return rows.map((r) => ({ ...r, kind: r.kind ?? "applescript", safe: r.safe === 1 }));
  } catch {
    // A missing table means an older database; no saved recipes is the correct
    // answer, not a failed turn.
    return [];
  }
}

export function forgetRecipe(name: string): boolean {
  return getDb().prepare(`DELETE FROM saved_recipes WHERE name = ?`).run(name).changes > 0;
}

/* ---------- run without asking: a person's greenlight -------------------- */

/** Where a plan the harness wrote to show a page came from: `go:<browser>`
 *  (agent.ts, goToRequest). */
export const GO_SOURCE = "go:";

/**
 * The browser a plan shows a page in, when what is stored to run is still
 * the harness's own step for that and nothing else.
 *
 * By the script and not the label alone, as opensAnAppOnly is: the sheet
 * can change a step before it runs, and a step changed into anything else
 * is not a page gone to however it is labelled. The address was quoted by
 * shellWord, so it holds no quote of its own.
 */
export function pageGoneToBy(plan: Plan): string | null {
  if (!plan.source?.startsWith(GO_SOURCE)) return null;
  const browser = plan.source.slice(GO_SOURCE.length);
  const steps = planSteps(plan);
  if (steps.length !== 1 || steps[0]!.kind !== "shell") return null;
  const m = /^open -a '([^'\n]+)' '(https?:\/\/[^'\s]+)'$/.exec(steps[0]!.script);
  return m && m[1] === browser ? browser : null;
}

/**
 * Whether every step of a plan that was run ran.
 *
 * Read off the account approvePlan settled it with, where a step that
 * failed is a line of its own beginning "failed — ". An output that holds
 * such a line makes a run that worked look failed, never the other way.
 */
export function ranCleanly(plan: Plan): boolean {
  return (plan.status === "approved" || plan.status === "saved") && !!plan.result && !/^failed — \d+\. /m.test(plan.result);
}

/** A name for a script kept from a request: the request's own first words,
 *  which is what the model is shown and what the person finds under
 *  Scripts; numbered past a name already taken. */
/** What is said round a request and is no part of what it asks: "please"
 *  anywhere, and "hey Enio, can you" in front. Not the matcher's list of
 *  dressing (FILLER), which takes "hi" out of "say hi to Ana". */
const POLITE = /^(?:please|pls)$/i;
const OPENING = /^(?:hey|hi|hello|ok|okay|enio|can|could|would|will|you|please|pls)$/i;

function freeRecipeName(request: string, recipes: SavedRecipe[]): string {
  const said = request.trim().split(/\s+/).map((w) => w.replace(/[,.!?;:]+$/, ""));
  while (said.length > 1 && OPENING.test(said[0]!)) said.shift();
  const first = said.filter((w) => w && !POLITE.test(w)).slice(0, 8).join(" ");
  let base = normalizeRecipeName(first) ?? "script";
  if (base.length > 48) base = base.slice(0, 48).replace(/_[^_]*$/, "") || base.slice(0, 48);
  const taken = new Set(recipes.map((r) => r.name));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}_${n}`)) n++;
  return `${base}_${n}`;
}

export type Greenlight =
  | { ok: true; kind: "page"; browser: string; autoRunWasOff: boolean; running: boolean; others: number }
  | { ok: true; kind: "script"; name: string; replaced: boolean; autoRunWasOff: boolean; running: boolean; others: number }
  | { ok: false; reason: string };

/**
 * Run without asking next time: a person's press under a run that worked.
 *
 * Before this, "safe" was a tick shown only before a plan had run, it did
 * nothing until a second switch in the Scripts tab was on, and with both
 * the same request again was still only offered, because the harness's
 * match on words never ran anything (agent.ts). The owner looked for the
 * way to greenlight a plan and there was none (15 December 2026).
 *
 * What is greenlit is what ran, and only once all of it ran: a page shown
 * in a browser greenlights that browser for every address
 * (pageGoneToBy); anything else is kept as a script ticked safe, found
 * again by the request it was written for (matchSavedRecipe), and as it
 * ran, edits included. Either turns automatic running on, because the
 * press is the consent the person meant to give; `others` counts what
 * they greenlit before, which runs unasked again from now. Reached by a
 * person's press on an authed route and by nothing else: no tool, turn,
 * automation or schedule greenlights anything.
 */
export function greenlightPlan(id: string): Greenlight {
  const plan = getPlan(id);
  if (!plan) return { ok: false, reason: "No such plan." };
  if (!ranCleanly(plan)) {
    return {
      ok: false,
      reason:
        plan.status === "pending"
          ? "This plan has not run yet. Only something that worked runs without asking."
          : "This plan did not run all the way through, so there is nothing to run without asking.",
    };
  }
  const autoRunWasOff = !autoRunEnabled();
  const recipes = listSavedRecipes();
  const pages = pagesWithoutAsking();

  const browser = pageGoneToBy(plan);
  if (browser) {
    setPageWithoutAsking(browser, true);
    if (autoRunWasOff) setAutoRun(true);
    const others = autoRunWasOff ? recipes.filter((r) => r.safe).length + pages.filter((b) => b !== browser).length : 0;
    return { ok: true, kind: "page", browser, autoRunWasOff, running: autoRunEnabled(), others };
  }
  // Only what the model wrote, or a script the person saved. An app opened
  // on the way to something else would be run for the request and the
  // rest of it never done; a page whose step was changed is not a page
  // gone to any more; and what the harness compiled from one request (a
  // reminder with its date, an alarm, a shortcut) is for that one time.
  if (plan.source && !plan.source.startsWith("saved:")) {
    return {
      ok: false,
      reason:
        plan.source === "open"
          ? "That only opened an app on the way to what you asked."
          : plan.source.startsWith(GO_SOURCE)
            ? "The step was changed, so it no longer only shows a page. Ask for the page again to greenlight the browser."
            : "This was made from what you asked that one time (a reminder, an alarm or a shortcut), so it is not kept to run without asking.",
    };
  }

  const steps = planSteps(plan);
  const kinds = new Set(steps.map((s) => s.kind ?? "applescript"));
  if (kinds.size > 1) return { ok: false, reason: "This plan mixes kinds of script, and what runs without asking is kept as one script." };
  const script = steps.map((s) => s.script).join("\n");
  // A script offered again and run: that script, as it ran.
  const offered = plan.source?.startsWith("saved:") ? recipes.find((r) => r.name === plan.source!.slice(6)) : undefined;
  const request = offered?.request ?? plan.request ?? null;
  if (!request || requestWords(request).words.length < 2) {
    return { ok: false, reason: "This plan does not record what was asked, so there is nothing to know it by next time." };
  }
  // The same words may already find a script (one set aside to be written
  // again): that one is replaced. Two for the same words are no match,
  // and the greenlight would be found by nothing.
  const target = offered ?? matchSavedRecipe(request, recipes) ?? undefined;
  const saved = saveRecipe({
    name: target?.name ?? freeRecipeName(request, recipes),
    summary: plan.summary,
    script,
    kind: [...kinds][0] ?? "applescript",
    safe: true,
    request,
  });
  if (!saved.ok) return { ok: false, reason: saved.reason };
  if (autoRunWasOff) setAutoRun(true);
  const others = autoRunWasOff ? recipes.filter((r) => r.safe && r.name !== saved.name).length + pages.length : 0;
  return {
    ok: true,
    kind: "script",
    name: saved.name,
    replaced: !!target && (target.script !== script || target.kind !== ([...kinds][0] ?? "applescript")),
    autoRunWasOff,
    running: autoRunEnabled(),
    others,
  };
}

/**
 * Ask first next time: the greenlight taken back, from the card of
 * something that was greenlit. Automatic running stays as it is, for
 * whatever else the person greenlit.
 */
export function askFirstAgain(
  id: string,
): { ok: true; kind: "page"; browser: string } | { ok: true; kind: "script"; name: string } | { ok: false; reason: string } {
  const plan = getPlan(id);
  if (!plan) return { ok: false, reason: "No such plan." };
  if (plan.source?.startsWith(GO_SOURCE)) {
    const browser = plan.source.slice(GO_SOURCE.length);
    setPageWithoutAsking(browser, false);
    return { ok: true, kind: "page", browser };
  }
  const recipes = listSavedRecipes();
  const recipe = plan.source?.startsWith("saved:")
    ? recipes.find((r) => r.name === plan.source!.slice(6))
    : plan.request && !plan.source
      ? matchSavedRecipe(plan.request, recipes) ?? undefined
      : undefined;
  if (!recipe) return { ok: false, reason: "Nothing was set to run without asking for this." };
  if (recipe.safe) saveRecipe({ ...recipe, safe: false });
  return { ok: true, kind: "script", name: recipe.name };
}

/**
 * A greenlit script or page, run at once for the request that found it:
 * a plan proposed and approved in the same breath, so what ran has the
 * record, the outcome and the trace any plan has. Only the harness calls
 * this, for a script a person ticked safe or a browser they greenlit,
 * with automatic running on (agent.ts); never for steps a model wrote
 * this turn.
 */
export async function runWithoutAsking(input: {
  sessionId: string | null;
  summary: string;
  kind: PlanKind;
  steps: PlanStep[];
  request: string | null;
  source: string;
}): Promise<{ plan: Plan; outcome: ApprovalOutcome; reply: string }> {
  const plan = proposePlan(input);
  const outcome = await approvePlan(plan);
  const settled = getPlan(plan.id) ?? plan;
  return { plan: settled, outcome, reply: withoutAskingReply(settled, outcome) };
}

/** What a run without asking did, from the steps' own results, said so
 *  that nobody takes it for a run they pressed. */
export function withoutAskingReply(plan: Plan, outcome: ApprovalOutcome): string {
  const lines = outcome.results.map((r) => {
    const out = r.output.trim();
    return `${r.step}. ${r.summary || "(step)"} — ${r.ok ? "done" : "failed"}` + (out ? `\n   ${clip(out, 600).replace(/\n/g, "\n   ")}` : "");
  });
  const head =
    outcome.status === "failed"
      ? `I ran this without asking, as you set it to, and it stopped at step ${outcome.ranSteps} of ${outcome.totalSteps}: ${plan.summary}`
      : `Done without asking, as you set it to: ${plan.summary}`;
  const notRun = outcome.totalSteps - outcome.ranSteps;
  const tail =
    outcome.status === "failed" && notRun > 0 ? `\n\n${notRun === 1 ? "The step" : `The ${notRun} steps`} after it did not run.` : "";
  return `${head}\n\n${lines.join("\n")}${tail}`;
}

/**
 * Whether a plan is exactly the one thing that runs with desktop control
 * off: opening an app the model went to open unasked.
 *
 * By what is stored to run, not by the label alone. The steps of a
 * pending plan can be replaced (the sheet is editable, and an edit is
 * stored before the run), and the label stays; so the label says where
 * the plan came from and the script says what it is.
 */
export function opensAnAppOnly(plan: Plan): boolean {
  if (plan.source !== "open") return false;
  const steps = planSteps(plan);
  return (
    steps.length === 1 &&
    (steps[0]!.kind ?? "applescript") === "applescript" &&
    /^do shell script "open -a " & quoted form of "[^"\\\n]*"$/.test(steps[0]!.script)
  );
}

/* ---------- try again, and the same request again ------------------------ */

/**
 * Set a plan aside to have it written again.
 *
 * Declined, with the reason kept: the next turn for the same request in
 * the same conversation finds it here and tells the model what was already
 * turned down, so "again" is not the same plan a second time. Returns the
 * request to ask again, or null when the plan cannot be retried (settled
 * already, or from before the request was kept).
 */
export const RETRY_RESULT = "(set aside: asked to try again)";
export function retryPlan(id: string): { ok: true; request: string } | { ok: false; reason: string } {
  const plan = getPlan(id);
  if (!plan) return { ok: false, reason: "No such plan." };
  if (plan.status !== "pending") return { ok: false, reason: `This plan was already ${plan.status}.` };
  if (!plan.request) return { ok: false, reason: "This plan does not record what was asked, so it cannot be written again. Ask again in your own words." };
  settlePlan(plan.id, "declined", RETRY_RESULT);
  return { ok: true, request: plan.request };
}

/**
 * Run again: a plan that ran, proposed again as a new plan with the steps
 * that ran, waiting for approval like any other.
 *
 * Not the same plan run twice. Approval is one-shot because the machine
 * after a run is not the machine the plan was approved against, and the
 * second run is a second consent, read through and made on the new plan.
 * Before this a card that had run was read-only, and changing one step of
 * a plan that failed at it meant asking for the whole plan again and
 * hoping the model wrote the steps that had worked. The request and where
 * the steps came from go with the copy, so Try again and a saved script's
 * offer still know what it was for.
 */
export function againPlan(id: string): { ok: true; plan: Plan } | { ok: false; reason: string } {
  const plan = getPlan(id);
  if (!plan) return { ok: false, reason: "No such plan." };
  if (plan.status === "pending") return { ok: false, reason: "This plan has not run yet. Change it or run it where it is." };
  if (plan.status === "declined") return { ok: false, reason: "This plan was not run, so there is nothing to run again." };
  return {
    ok: true,
    plan: proposePlan({
      sessionId: plan.sessionId,
      summary: plan.summary,
      kind: plan.kind,
      steps: planSteps(plan),
      request: plan.request ?? null,
      source: plan.source ?? null,
      asked: planAsked(plan),
    }),
  };
}

/** Plans for this request, in this conversation, that the person set
 *  aside to be written again. Newest first. */
export function plansSetAside(sessionId: string, request: string): Plan[] {
  const asked = request.trim().slice(0, 600);
  if (!asked) return [];
  return getDb()
    .prepare(
      `SELECT ${PLAN_COLUMNS} FROM plans
        WHERE session_id = ? AND request = ? AND status = 'declined' AND result = ?
        ORDER BY created_at DESC LIMIT 3`,
    )
    .all(sessionId, asked, RETRY_RESULT) as Plan[];
}

/**
 * The words of a request that say what is wanted, in the order said.
 *
 * Stemmed, accents and case set aside, and without the words that only
 * dress a request ("please", "can you", "the", "my"). Numbers and quoted
 * text are kept exactly as written: "an alarm for 7" and "an alarm for 8"
 * are different requests, and a saved script is fixed text that does one
 * of them.
 *
 * The small words that turn a request around are NOT dressing: on and
 * off, up and down, to and from, with and without, in and out, not. The
 * first version dropped most of them and compared what was left as a set,
 * and review showed what that offers: the script saved for "turn on dark
 * mode" for "turn off dark mode", the one that moves a file from Desktop
 * to Documents for the request to move it back.
 */
const FILLER = new Set(
  ("a an the my our your me i you we it its this that these those please pls can could would will shall may " +
    "and so then just now hey hi ok okay enio want need like wanna gonna " +
    "is are was be been do does did have has some any for of").split(" "),
);
export function requestWords(text: string): { words: string[]; exact: Set<string> } {
  const exact = new Set<string>();
  const plain = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[\u2018\u2019\u02BC]/g, "'");
  const rest = plain.replace(/"([^"]+)"|“([^”]+)”|(?:^|\s)'([^']{2,})'(?=\s|$|[.,!?])/g, (_m, a, b, c) => {
    exact.add(String(a ?? b ?? c).trim());
    return " ";
  });
  const words: string[] = [];
  for (const raw of rest.split(/[^a-z0-9:.@/_-]+/)) {
    const w = raw.replace(/^[.:/_-]+|[.:/_-]+$/g, "");
    if (!w) continue;
    if (/\d/.test(w)) exact.add(w);
    else if (w.length > 1 && !FILLER.has(w)) words.push(stem(w));
  }
  return { words, exact };
}

/**
 * The saved script this request was already answered with, if exactly one
 * fits.
 *
 * A saved script is selected by the model from a tool description, which
 * costs a model round and is the model's pick. When the person asks for
 * the same thing again, nothing needs picking: the script was written for
 * this request, ran, and was kept by them. So the harness offers it, for
 * one confirming press, with no model in between.
 *
 * The same thing: the same words that matter, in the same order, and
 * every number and quoted phrase identical. Only dressing may differ
 * ("please", "can you", an article, a plural). That is narrow on purpose.
 * What this decides ends in a button that runs a script, and a looser
 * rule -- most of the words in common -- is what offered the opposite
 * script. A request that is merely similar goes to the model, which can
 * still pick the script by name. Two scripts saved for the same words are
 * no match, and a script written by hand in the panel has no request and
 * is never matched here.
 */
export function matchSavedRecipe(request: string, recipes: SavedRecipe[] = listSavedRecipes()): SavedRecipe | null {
  const asked = requestWords(request);
  if (asked.words.length < 2) return null;
  const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));
  const fits = recipes.filter((recipe) => {
    if (!recipe.request) return false;
    const was = requestWords(recipe.request);
    return sameSet(asked.exact, was.exact) && was.words.length === asked.words.length && was.words.every((w, i) => w === asked.words[i]);
  });
  return fits.length === 1 ? fits[0]! : null;
}

/* ---------- what a run did, said in the conversation ---------------------- */

const clip = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}…` : text);

/**
 * What an approved plan did, as a reply.
 *
 * Assembled from the steps' own results, never by a model: the run happens
 * outside any turn, and before this the outcome lived only in the sheet
 * that ran it. The thread never learned what happened, so "did that work?"
 * was answered from nothing, and a plan that read something left its
 * output where the next turn could not use it. Each step's output is in
 * the reply (clipped), which is what lets a follow-up question be answered
 * from it.
 */
export function planOutcomeReply(plan: Plan, outcome: ApprovalOutcome): string {
  const lines = outcome.results.map((r) => {
    const out = r.output.trim();
    return `${r.step}. ${r.summary || "(step)"} — ${r.ok ? "done" : "failed"}` + (out ? `\n   ${clip(out, 600).replace(/\n/g, "\n   ")}` : "");
  });
  const notRun = outcome.totalSteps - outcome.ranSteps;
  if (outcome.status === "failed") {
    return (
      `The plan stopped at step ${outcome.ranSteps} of ${outcome.totalSteps}: ${plan.summary}\n\n${lines.join("\n")}\n\n` +
      (outcome.ranSteps > 1 ? "The steps before it already ran. " : "") +
      (notRun > 0 ? `${notRun === 1 ? "The step" : `The ${notRun} steps`} after it did not run.` : "")
    ).trim();
  }
  return (
    `You ran the plan: ${plan.summary}\n\n${lines.join("\n")}` +
    (outcome.savedAs
      ? `\n\nSaved as the script "${outcome.savedAs}".` +
        // Only when it will be: a script is found again by the request it
        // was saved for, and this one may not have kept one.
        (!plan.source && plan.request && requestWords(plan.request).words.length >= 2
          ? " Ask for the same thing again and it is offered without writing a new plan."
          : "")
      : "") +
    // An app opened on the way to something else: the rest is still owed.
    // Only when what ran was still the open by itself. Edited in the
    // editor into the whole job, it is not a first step any more, and
    // "go on" would ask for the rest a second time.
    (plan.source === "open" && plan.request && opensAnAppOnly(plan)
      ? `\n\nThat was the first step of what you asked. Say "go on" and I will carry on with it.`
      : "")
  );
}

export function recordPlanOutcome(plan: Plan, outcome: ApprovalOutcome): string {
  const reply = planOutcomeReply(plan, outcome);
  if (!plan.sessionId) return reply;
  try {
    recordTurn({
      sessionId: plan.sessionId,
      question: "(ran the plan)",
      reply,
      specialist: "operator",
      systemPrompt: "(harness: plan_run)",
      memoryBlock: "",
      startedAt: Date.now(),
      durationMs: 0,
      iterations: 0,
      model: currentModelId(),
      steps: [
        {
          seq: 0,
          kind: "harness",
          name: "plan_run",
          args: JSON.stringify({ planId: plan.id, status: outcome.status, ranSteps: outcome.ranSteps, totalSteps: outcome.totalSteps, savedAs: outcome.savedAs }),
          output: outcome.output,
          error: null,
          durationMs: 0,
        },
      ],
    });
  } catch {
    /* Tracing must never cost the outcome its place in the thread. */
  }
  logMessage(plan.sessionId, "assistant", reply);
  return reply;
}
