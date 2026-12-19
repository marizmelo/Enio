/**
 * `enio lessons`: Train my model, for an install with no window.
 *
 * Every line here that changes anything is a person's typed command: no
 * turn, tool, automation or schedule reaches this file. A check asks
 * Enio's own model and nothing else; nothing here names a provider.
 */

import { createInterface } from "node:readline/promises";
import { cannotShow, fitsLesson, formsOf, LessonRefused, type Lesson } from "./lessons.js";
import { cloudTurns, exportLesson, keepCandidate, keepWidened, widenDraft, lessonFromTurn, lessonRow, lessonRows, recordVerdict, setOff, setStatus, setVariations, trainingLessons, type LessonRow } from "./lesson-store.js";
import { checkLesson, tally, type CheckResult, type CheckRun } from "./lesson-run.js";
import { inCheckout, maintainerOn, READ_FIRST, setMaintainer, shipDraft, whatShipping, writeShipped } from "./lesson-ship.js";
import { serverIsUp } from "./model.js";
import { currentModelId } from "./model-settings.js";
import { buildRegistry } from "./tools/index.js";

const USAGE = `  enio lessons                      every lesson, and what is known of each on the model that is running
  enio lessons show ID              the request and the calls
  enio lessons from                 the replies a cloud model gave, and which hold a lesson
  enio lessons from TURN            make a lesson from one of them
  enio lessons vary ID "REQUEST"..  the requests a lesson of yours is checked on (the same kind, other values)
  enio lessons check ID [RUNS]      ask Enio's own model with the lesson and without, and keep what was found
  enio lessons widen ID ["REQUEST"..] [RUNS]  check a lesson you keep on other requests of its kind, and keep them only if it helps
  enio lessons keep|strike ID       one of yours: yours to show, or never
  enio lessons on|off ID            one that came with Enio
  enio lessons for "REQUEST"        which lesson a request would be shown, and why not the others
  enio lessons score [AREA]         what the model that is running does unaided, on the tasks that came with Enio
  enio lessons export ID NAME       write one of yours into this checkout as a draft to redo and review
  enio lessons ship ID NAME [RUNS] ["REQUEST" "REQUEST"] [--yes]
                                    the maintainer's: check one of yours on other requests and write it into
                                    this checkout as a lesson that comes with Enio, with what the check found
  enio lessons maintainer [on|off]  whether the window offers that too, on this computer`;

/** The sentences a lesson is shown for, as a person would read them. */
const shownFor = (lesson: Lesson): string => {
  const forms = formsOf(lesson).map((f) => `"${[...f.before, "…", ...f.after].join(" ")}"`);
  if (forms.length > 0 && lesson.variations.length === 0) return `this sentence, and ${forms.join(" or ")} with another number`;
  if (forms.length > 0) return `the requests it was checked on, and ${forms.join(" or ")} with another value`;
  // Nothing to be checked on: learned in a conversation, shown for its own sentence.
  return lesson.variations.length === 0 ? "this sentence, word for word" : "the requests it was checked on, word for word";
};

/** What a lesson that passed every gate is told. It says where it is
 *  shown, because that is narrower than "a request like it". */
const ready = (row: LessonRow): string =>
  `Shown to the ${row.lesson.owner} for ${shownFor(row.lesson)}.`;

const short = (value: unknown, max = 200): string => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

function found(row: LessonRow): string {
  if (row.verdict === "unmeasured") return row.reported ? `unmeasured (somebody reports ${row.reported})` : "unmeasured";
  const runs = row.runs ? `, ${row.runs.without[0]}/${row.runs.without[1]} without, ${row.runs.with[0]}/${row.runs.with[1]} with` : "";
  return `${row.verdict}${runs}${row.from === "file" ? ", measured for the file" : ""}`;
}

function printRows(rows: LessonRow[], model: string): void {
  console.log(`model: ${model}\n`);
  for (const [pool, title] of [["own", "Yours"], ["shipped", "Came with Enio"]] as const) {
    const mine = rows.filter((r) => r.pool === pool);
    console.log(`${title}${mine.length === 0 ? ": none" : ""}`);
    for (const r of mine) {
      console.log(`  ${r.lesson.id.padEnd(18)} ${r.lesson.area.padEnd(9)} ${String(r.status).padEnd(10)} ${found(r)}`);
      console.log(`  ${"".padEnd(18)} ${short(r.lesson.task, 90)}`);
      console.log(`  ${"".padEnd(18)} ${r.shown ? ready(r) : r.why}`);
    }
    console.log("");
  }
}

function printLesson(row: LessonRow): void {
  const l = row.lesson;
  console.log(`${l.id}  (${l.area}, the ${l.owner}'s; ${row.pool === "own" ? "yours" : "came with Enio"}; ${row.status})`);
  console.log(`request:  ${l.task}`);
  for (const c of l.calls) {
    console.log(`call:     ${c.name} ${short(c.args, 400)}`);
    console.log(`          ⇢ ${c.result}`);
  }
  console.log(`closing:  ${l.closing}`);
  console.log(l.variations.length > 0 ? `checked on:\n${l.variations.map((v) => `          ${v}`).join("\n")}` : `checked on: nothing yet.  enio lessons vary ${l.id} "the same kind of request, other values"`);
  console.log(`found:    ${found(row)}`);
  console.log(row.shown ? ready(row) : row.why);
}

function printRun(run: CheckRun): void {
  console.log(`  ${run.ok ? "ok  " : "MISS"} ${run.arm.padEnd(7)} ${run.secs.toFixed(1).padStart(5)}s  ${run.request}${run.error ? `  THREW ${run.error}` : ""}`);
  for (const c of run.calls) console.log(`         ${c.name} ${short(c.args, 220)}`);
  if (run.calls.length === 0) console.log("         (called nothing)");
  for (const [what, list] of [["missing", run.judged.missing], ["not this request's", run.judged.unsaid], ["copied from the lesson", run.judged.copied]] as const) {
    for (const item of list) console.log(`         ✗ ${what}: ${short(item, 140)}`);
  }
  console.log(`         ⇢ ${short(run.reply.replace(/\s+/g, " "), 200) || "(no reply)"}`);
}

async function modelUp(): Promise<boolean> {
  if (await serverIsUp()) return true;
  console.error("Enio's model is not running, and a check asks it. Start it with `enio up`.");
  return false;
}

/** Run one lesson's check and say what it found. Returns null when it
 *  could not be run. */
async function runCheck(lesson: Lesson, reps: number, arms: Array<"without" | "with">, quiet = false): Promise<CheckResult | null> {
  try {
    const result = await checkLesson(lesson, { reps, arms, onRun: quiet ? undefined : printRun });
    if (result.cannot) {
      console.log(`  not run: ${result.cannot}`);
      return null;
    }
    if (result.unanswered) console.log(`  (${result.unanswered} was called and nothing stands in for it in a check)`);
    return result;
  } catch (err) {
    if (!(err instanceof LessonRefused)) throw err;
    console.log(`  not run: ${err.message}`);
    return null;
  }
}

/** What `--from-lessons` would add for an agent, for `enio train material`:
 *  the person's and the shipped counted apart. Reading only. */
export function lessonsForTraining(agent: string): string {
  const { own, shipped } = trainingLessons(agent);
  return `Lessons --from-lessons would add: ${own.length} of yours (kept), ${shipped.length} that came with Enio.`;
}

export async function lessonsCommand(rest: string[]): Promise<number> {
  const [sub, id, ...more] = rest;
  const model = currentModelId();
  try {
    if (!sub || sub === "list") {
      printRows(lessonRows(model), model);
      console.log(USAGE);
      return 0;
    }
    if (sub === "show" && id) {
      const row = lessonRow(id, model);
      if (!row) throw new LessonRefused(`No lesson is called ${id}.`);
      printLesson(row);
      return 0;
    }
    if (sub === "from") {
      const registry = await buildRegistry();
      if (!id) {
        const turns = cloudTurns(registry);
        if (turns.length === 0) {
          console.log("No reply here was given by a cloud model. Turn one on for chat in the model menu, ask it to do something, and come back.");
          return 0;
        }
        for (const t of turns) {
          console.log(`${String(t.id).padStart(6)}  ${short(t.question.replace(/\s+/g, " "), 80)}`);
          console.log(`        ${t.held ? `already a lesson of yours (mine-${t.id})` : t.lesson ? `holds a lesson: ${t.lesson.calls.map((c) => c.name).join(", ")} (the ${t.lesson.owner}'s)` : t.why}`);
        }
        console.log(`\n  enio lessons from TURN`);
        return 0;
      }
      const turnId = Number(id);
      if (!Number.isInteger(turnId) || turnId <= 0) throw new LessonRefused(`${id} is not a turn. The numbers are in: enio lessons from`);
      const lesson = keepCandidate(lessonFromTurn(turnId, registry), turnId);
      printLesson(lessonRow(lesson.id, model)!);
      console.log(`\nIt is a candidate: nothing is shown to Enio's model until it has been checked and you keep it.\n  enio lessons vary ${lesson.id} "the same kind of request, other values"\n  enio lessons check ${lesson.id}`);
      return 0;
    }
    if (sub === "vary" && id) {
      const lesson = setVariations(id, more);
      console.log(lesson.variations.length > 0 ? `${id} is checked on:\n${lesson.variations.map((v) => `  ${v}`).join("\n")}\nWhat was found before is forgotten: it was about other requests.\n  enio lessons check ${id}` : `${id} has nothing to be checked on now.`);
      return 0;
    }
    if (sub === "widen" && id) {
      // The last word may be how many times each request is asked.
      const reps = /^[1-5]$/.test(more[more.length - 1] ?? "") ? Number(more.pop()) : 1;
      const row = lessonRow(id, model);
      const draft = widenDraft(id, more.length > 0 ? more : (row?.suggest ?? []));
      const cannot = cannotShow(draft, await buildRegistry());
      if (cannot) throw new LessonRefused(`${cannot} So it could not be shown here, and there is nothing to check.`);
      if (!(await modelUp())) return 1;
      console.log(`Checking ${id} on:\n${draft.variations.map((v) => `  ${v}`).join("\n")}\n${draft.variations.length * 2 * reps} requests to Enio's own model (${model}). A chat in the window is slow meanwhile.\n`);
      const result = await runCheck(draft, reps, ["without", "with"]);
      if (!result || !result.verdict) return 1;
      const runs = { without: tally(result, "without"), with: tally(result, "with") };
      console.log(`\n${id} on ${result.model}: ${result.verdict}  (${runs.without[0]}/${runs.without[1]} without, ${runs.with[0]}/${runs.with[1]} with)`);
      console.log("The count compares each attempt to the lesson. It cannot tell a command that works from one with the right words: read the calls above.");
      console.log(keepWidened(id, draft.variations, result.model, result.verdict, runs).says);
      return 0;
    }
    if (sub === "check" && id) {
      const row = lessonRow(id, model);
      if (!row) throw new LessonRefused(`No lesson is called ${id}.`);
      const cannot = cannotShow(row.lesson, await buildRegistry());
      if (cannot) throw new LessonRefused(`${cannot} So it could not be shown here, and there is nothing to check.`);
      if (!(await modelUp())) return 1;
      const reps = Math.max(1, Math.min(5, Number(more[0]) || 1));
      console.log(`Checking ${id} on ${model}: ${row.lesson.variations.length * 2 * reps} requests to Enio's own model. A chat in the window is slow meanwhile.\n`);
      const result = await runCheck(row.lesson, reps, ["without", "with"]);
      if (!result || !result.verdict) return 1;
      const runs = { without: tally(result, "without"), with: tally(result, "with") };
      recordVerdict(id, result.model, result.verdict, runs);
      console.log(`\n${id} on ${result.model}: ${result.verdict}  (${runs.without[0]}/${runs.without[1]} without, ${runs.with[0]}/${runs.with[1]} with)`);
      console.log("The count compares each attempt to the lesson. It cannot tell a command that works from one with the right words: read the calls above.");
      const now = lessonRow(id, model)!;
      console.log(now.shown ? ready(now) : now.why + (now.verdict === "helps" && now.pool === "own" ? `\n  enio lessons keep ${id}` : ""));
      return 0;
    }
    if (sub === "for" && id) {
      // No model and no registry: this is the words alone. A request that
      // fits goes to the lesson's agent by the lesson (the turn loop asks
      // this before its router); whether that agent holds the lesson's
      // tools is decided in the turn, and is the one thing this cannot see.
      const request = [id, ...more].join(" ");
      const fits = lessonRows(model)
        .map((row) => ({ row, fit: fitsLesson(request, row.lesson) }))
        .filter((r) => r.fit !== null);
      if (fits.length === 0) {
        console.log("No lesson is for that request. One is shown only for a request it was checked on, or the same sentence with another value.");
        return 0;
      }
      const first = fits.find((r) => r.row.shown && r.fit === "whole") ?? fits.find((r) => r.row.shown);
      for (const { row, fit } of fits) {
        console.log(`  ${row.lesson.id.padEnd(18)} ${fit === "whole" ? "one of its own requests" : "its sentence, another value"}`);
        console.log(`  ${"".padEnd(18)} ${row === first?.row ? `This is the one shown. The request goes to the ${row.lesson.owner} by it, unless you send it to another agent by name.` : row.shown ? "Not shown: another fits first." : row.why}`);
      }
      return 0;
    }
    if ((sub === "keep" || sub === "strike") && id) {
      setStatus(id, sub === "keep" ? "kept" : "struck");
      const row = lessonRow(id, model)!;
      console.log(sub === "strike" ? `${id} is struck. It is shown to nobody.` : `${id} is kept. ${row.shown ? ready(row) : row.why}`);
      return 0;
    }
    if ((sub === "on" || sub === "off") && id) {
      setOff(id, sub === "off");
      const row = lessonRow(id, model)!;
      console.log(sub === "off" ? `${id} is off on this machine. The file is as it was.` : `${id} is on. ${row.shown ? ready(row) : row.why}`);
      return 0;
    }
    if (sub === "score") {
      const rows = lessonRows(model).filter((r) => r.pool === "shipped" && (!id || r.lesson.area === id));
      if (rows.length === 0) throw new LessonRefused(id ? `No task that came with Enio is filed under ${id}.` : "No task came with this Enio.");
      if (!(await modelUp())) return 1;
      const asked = rows.reduce((n, r) => n + r.lesson.variations.length, 0);
      console.log(`What ${model} does with nothing shown: ${asked} requests to Enio's own model. A chat in the window is slow meanwhile.\n`);
      const byArea = new Map<string, [number, number]>();
      for (const row of rows) {
        console.log(`${row.lesson.area}/${row.lesson.id}`);
        const result = await runCheck(row.lesson, 1, ["without"]);
        if (!result) continue;
        const [ok, of] = tally(result, "without");
        const sum = byArea.get(row.lesson.area) ?? [0, 0];
        byArea.set(row.lesson.area, [sum[0] + ok, sum[1] + of]);
        // Done every time with nothing shown is the one verdict an arm
        // alone can give. Anything less needs the lesson shown to say.
        if (ok === of && of > 0) recordVerdict(row.lesson.id, result.model, "known", { without: [ok, of], with: [0, 0] });
        console.log("");
      }
      console.log(`${model}, with nothing shown:`);
      for (const [area, [ok, of]] of byArea) console.log(`  ${area.padEnd(10)} ${ok} of ${of} requests`);
      console.log("A request is counted against the way its lesson does it, so a different way that works is counted as a miss: read the calls above.");
      return 0;
    }
    if (sub === "export" && id) {
      if (!more[0]) throw new LessonRefused(`Give it a name:  enio lessons export ${id} volume-set`);
      const out = exportLesson(id, more[0]);
      console.log(`Written: ${out.file}\nIt is a draft and is not read as a lesson. Before it is one:`);
      for (const r of out.redo) console.log(`  - ${r}`);
      return 0;
    }
    if (sub === "maintainer") {
      if (id === "on" || id === "off") setMaintainer(id === "on");
      else if (id) throw new LessonRefused("It is on or off:  enio lessons maintainer on");
      console.log(
        maintainerOn()
          ? "On. The window offers to make a lesson of yours one that comes with Enio (Train my model, and the card that saves a lesson). It writes into this checkout and nowhere else."
          : inCheckout()
            ? "Off. The window offers nothing that writes into this checkout."
            : "Off: this Enio is not running from a checkout of its repository.",
      );
      return 0;
    }
    if (sub === "ship" && id) {
      const yes = more.includes("--yes");
      const words = more.filter((m) => m !== "--yes");
      const name = words[0];
      if (!name) throw new LessonRefused(`Give it a name:  enio lessons ship ${id} volume-set`);
      const reps = /^\d+$/.test(words[1] ?? "") ? Math.max(1, Math.min(5, Number(words[1]))) : 3;
      const given = words.slice(/^\d+$/.test(words[1] ?? "") ? 2 : 1);
      const draft = shipDraft(id, name, given, await buildRegistry(), model);
      console.log(`${draft.lesson.id}, for the ${draft.lesson.owner}:  ${draft.lesson.task}`);
      for (const call of draft.lesson.calls) console.log(`  ${call.name} ${JSON.stringify(call.args)}`);
      console.log(`Checked on${draft.checkedOn === "another number" ? " (its own sentence with another number)" : draft.checkedOn === "its own" ? " (the requests it already had)" : ""}:`);
      for (const v of draft.lesson.variations) console.log(`  ${v}`);
      if (!(await modelUp())) return 1;
      console.log(`\nChecking on ${model}: ${draft.lesson.variations.length * 2 * reps} requests to Enio's own model. A chat in the window is slow meanwhile.\n`);
      const result = await runCheck(draft.lesson, reps, ["without", "with"]);
      if (!result) return 1;
      const runs = { without: tally(result, "without"), with: tally(result, "with") };
      console.log(`\n${name} on ${result.model}: ${result.verdict ?? "no finding"}  (${runs.without[0]}/${runs.without[1]} without, ${runs.with[0]}/${runs.with[1]} with)`);
      console.log("The count compares each attempt to the lesson. It cannot tell a command that works from one with the right words: read the calls above.");
      const what = whatShipping(result.verdict, result.model);
      console.log(what.says);
      if (!what.writes || !result.verdict) return 1;
      console.log(READ_FIRST);
      if (!yes) {
        if (!process.stdin.isTTY) {
          console.log(`Nothing was written. With the calls read, run it again with --yes to write ${draft.file}.`);
          return 1;
        }
        const ask = createInterface({ input: process.stdin, output: process.stdout });
        const said = (await ask.question(`Write ${draft.file}? [y/N] `)).trim().toLowerCase();
        ask.close();
        if (said !== "y" && said !== "yes") {
          console.log("Nothing was written.");
          return 0;
        }
      }
      console.log(`Written: ${writeShipped(draft.lesson, result.model, result.verdict)}\nIt is a file in this checkout and nothing has been sent anywhere. Commit it for it to come with Enio.`);
      return 0;
    }
    console.log(USAGE);
    return sub === "help" || sub === "--help" ? 0 : 1;
  } catch (err) {
    if (!(err instanceof LessonRefused)) throw err;
    console.error(err.message);
    return 1;
  }
}
