/**
 * The one check the window has running.
 *
 * A check is minutes of Enio's own model answering requests in another
 * process (lesson-run.ts), so a press starts it and is answered at once;
 * the window then reads how far it has got. There is one at a time for the
 * whole agent: two would be asking the same model server together, and
 * what each found would be about a model that was busy.
 *
 * What is found is recorded here by the rules `enio lessons check` and
 * `enio lessons score` use (lessons-cli.ts): a check's verdict is the
 * worker's, and the exam, which shows no lesson, can only ever say `known`.
 * Only a person's press on an authed route reaches this file. It asks
 * Enio's own model and names no provider.
 */

import { cannotShow, LessonRefused, type Lesson, type Verdict } from "./lessons.js";
import { shipDraft, whatShipping, writeShipped, READ_FIRST } from "./lesson-ship.js";
import { keepWidened, widenDraft, lessonRow, lessonRows, recordVerdict, type Runs } from "./lesson-store.js";
import { checkLesson, tally, type CheckRun } from "./lesson-run.js";
import { serverIsUp } from "./model.js";
import { currentModelId } from "./model-settings.js";
import type { Registry } from "./tools/index.js";

/** Another check is running. A 409, where a refusal is a 400. */
export class JobBusy extends Error {}

/** One request asked, as the window shows it: the calls are what is read. */
export interface JobRun {
  lesson: string;
  ok: boolean;
  arm: "without" | "with";
  request: string;
  secs: number;
  calls: Array<{ name: string; args: unknown }>;
  missing: string[];
  unsaid: string[];
  copied: string[];
  reply: string;
  error: string | null;
}

export interface Job {
  /** `ship` is a check of one of the person's lessons as the file that
   *  would come with Enio (lesson-ship.ts): the maintainer's. */
  kind: "check" | "score" | "ship" | "widen";
  /** The lesson checked, or null for the exam. */
  lesson: string | null;
  area: string | null;
  model: string;
  startedAt: number;
  /** Requests it will ask Enio's model, so the window can say how far. */
  asked: number;
  runs: JobRun[];
  running: boolean;
  error: string | null;
  notes: string[];
  verdict: Verdict | null;
  tally: Runs | null;
  /** The exam: requests done of those asked, by area. */
  byArea: Record<string, [number, number]> | null;
  /** A lesson being made one that ships: which of the person's it is, what
   *  the file would hold, what the check's finding means for it, and where
   *  it was written once a second press wrote it. */
  /** A lesson checked on other requests of its kind, which it keeps only
   *  if the check found help: the requests, and what became of them in the
   *  agent's sentence. */
  widen?: { variations: string[]; widened: boolean; says: string };
  ship?: {
    from: string;
    file: string;
    task: string;
    variations: string[];
    checkedOn: string;
    writes: boolean;
    says: string;
    readFirst: string;
    written: string | null;
  };
}

let job: Job | null = null;
let stop: AbortController | null = null;
/** The lesson the last `ship` job checked, as its file would hold it. In
 *  memory only: after a restart the check is run again before anything is
 *  written, which is the order that matters. */
let shipping: { job: Job; lesson: Lesson } | null = null;

/** The check that is running, or the last one that finished. Kept in
 *  memory only: a restart forgets it, and what it found is in the store. */
export const jobState = (): Job | null => job;

const NOT_UP = "Enio's model is not running, and a check asks it.";

const seen = (lesson: string, run: CheckRun): JobRun => ({
  lesson,
  ok: run.ok,
  arm: run.arm,
  request: run.request,
  secs: run.secs,
  calls: run.calls.map((c) => ({ name: c.name, args: c.args })),
  missing: run.judged.missing,
  unsaid: run.judged.unsaid,
  copied: run.judged.copied,
  reply: run.reply.replace(/\s+/g, " ").trim().slice(0, 300),
  error: run.error || null,
});

function begin(next: Omit<Job, "startedAt" | "runs" | "running" | "error" | "notes" | "verdict" | "tally" | "byArea">, work: (mine: Job, signal: AbortSignal) => Promise<void>): Job {
  const mine: Job = { ...next, startedAt: Date.now(), runs: [], running: true, error: null, notes: [], verdict: null, tally: null, byArea: null };
  const mineStop = new AbortController();
  job = mine;
  stop = mineStop;
  void work(mine, mineStop.signal)
    .catch((err: unknown) => {
      if (err instanceof LessonRefused) mine.error = err.message;
      else {
        console.error("lessons: the check failed:", (err as Error).message);
        mine.error = "The check failed. Nothing was recorded.";
      }
    })
    .finally(() => {
      mine.running = false;
    });
  return mine;
}

/** Check one lesson on the model that is running, with it shown and
 *  without, and keep what was found. */
export async function startCheck(id: string, reps: number, registry: Registry): Promise<Job> {
  if (job?.running) throw new JobBusy("A check is already running. Wait for it, or stop it.");
  const model = currentModelId();
  const row = lessonRow(id, model);
  if (!row) throw new LessonRefused(`No lesson is called ${id}.`);
  const cannot = cannotShow(row.lesson, registry);
  if (cannot) throw new LessonRefused(`${cannot} So it could not be shown here, and there is nothing to check.`);
  if (row.lesson.variations.length === 0) {
    throw new LessonRefused("There is nothing to check it on yet. Give it a request of the same kind with other values: checked on its own request, a lesson only shows it can be copied.");
  }
  if (!(await serverIsUp())) throw new LessonRefused(NOT_UP);
  // Asked again after the wait: two presses can both have passed the first.
  if (job?.running) throw new JobBusy("A check is already running. Wait for it, or stop it.");
  const times = Math.max(1, Math.min(5, Math.floor(reps) || 1));
  return begin({ kind: "check", lesson: id, area: row.lesson.area, model, asked: row.lesson.variations.length * 2 * times }, async (mine, signal) => {
    const result = await checkLesson(row.lesson, { reps: times, arms: ["without", "with"], signal, onRun: (run) => mine.runs.push(seen(id, run)) });
    if (result.cannot) throw new LessonRefused(result.cannot);
    if (result.unanswered) mine.notes.push(`${result.unanswered} was called and nothing stands in for it in a check.`);
    if (!result.verdict) throw new LessonRefused("The check ended without a finding.");
    mine.tally = { without: tally(result, "without"), with: tally(result, "with") };
    mine.verdict = result.verdict;
    mine.model = result.model;
    recordVerdict(id, result.model, result.verdict, mine.tally);
  });
}

/**
 * Check one of the person's lessons on other requests of its kind, and
 * keep those requests with it only if it helps on them (keepWidened). A
 * lesson that works for its own sentence is never worse off for the press.
 */
export async function startWiden(id: string, variations: unknown[], reps: number, registry: Registry): Promise<Job> {
  if (job?.running) throw new JobBusy("A check is already running. Wait for it, or stop it.");
  const draft = widenDraft(id, variations);
  const cannot = cannotShow(draft, registry);
  if (cannot) throw new LessonRefused(`${cannot} So it could not be shown here, and there is nothing to check.`);
  if (!(await serverIsUp())) throw new LessonRefused(NOT_UP);
  if (job?.running) throw new JobBusy("A check is already running. Wait for it, or stop it.");
  const times = Math.max(1, Math.min(5, Math.floor(reps) || 1));
  return begin(
    { kind: "widen", lesson: id, area: draft.area, model: currentModelId(), asked: draft.variations.length * 2 * times, widen: { variations: draft.variations, widened: false, says: "" } },
    async (mine, signal) => {
      const result = await checkLesson(draft, { reps: times, arms: ["without", "with"], signal, onRun: (run) => mine.runs.push(seen(id, run)) });
      if (result.cannot) throw new LessonRefused(result.cannot);
      if (result.unanswered) mine.notes.push(`${result.unanswered} was called and nothing stands in for it in a check.`);
      if (!result.verdict) throw new LessonRefused("The check ended without a finding.");
      mine.tally = { without: tally(result, "without"), with: tally(result, "with") };
      mine.verdict = result.verdict;
      mine.model = result.model;
      mine.widen = { variations: draft.variations, ...keepWidened(id, draft.variations, result.model, result.verdict, mine.tally) };
    },
  );
}

/** The exam: what the model that is running does with nothing shown, on
 *  the tasks that came with Enio. */
export async function startScore(area: string | null): Promise<Job> {
  if (job?.running) throw new JobBusy("A check is already running. Wait for it, or stop it.");
  const model = currentModelId();
  const rows = lessonRows(model).filter((r) => r.pool === "shipped" && (!area || r.lesson.area === area));
  if (rows.length === 0) throw new LessonRefused(area ? `No task that came with Enio is filed under ${area}.` : "No task came with this Enio.");
  if (!(await serverIsUp())) throw new LessonRefused(NOT_UP);
  if (job?.running) throw new JobBusy("A check is already running. Wait for it, or stop it.");
  return begin({ kind: "score", lesson: null, area, model, asked: rows.reduce((n, r) => n + r.lesson.variations.length, 0) }, async (mine, signal) => {
    mine.byArea = {};
    for (const row of rows) {
      if (signal.aborted) throw new LessonRefused("The check was stopped.");
      const id = row.lesson.id;
      let result;
      try {
        result = await checkLesson(row.lesson, { reps: 1, arms: ["without"], signal, onRun: (run) => mine.runs.push(seen(id, run)) });
      } catch (err) {
        if (!(err instanceof LessonRefused) || signal.aborted) throw err;
        mine.notes.push(`${id} was not run: ${err.message}`);
        continue;
      }
      if (result.cannot) {
        mine.notes.push(`${id} was not run: ${result.cannot}`);
        continue;
      }
      const [ok, of] = tally(result, "without");
      const sum = mine.byArea[row.lesson.area] ?? [0, 0];
      mine.byArea[row.lesson.area] = [sum[0] + ok, sum[1] + of];
      // Done every time with nothing shown is the one verdict an arm alone
      // can give. Anything less needs the lesson shown to say.
      if (ok === of && of > 0) recordVerdict(id, result.model, "known", { without: [ok, of], with: [0, 0] });
    }
  });
}

/**
 * Check one of the person's lessons as the file that would come with Enio:
 * on requests that are not its own, with it shown and without. Nothing is
 * written, here or in the store: what was found is held with the job until
 * a second press writes the file (writeShip), or is forgotten.
 */
export async function startShip(id: string, name: string, variations: string[], reps: number, registry: Registry): Promise<Job> {
  if (job?.running) throw new JobBusy("A check is already running. Wait for it, or stop it.");
  const model = currentModelId();
  const draft = shipDraft(id, name, variations, registry, model);
  if (!(await serverIsUp())) throw new LessonRefused(NOT_UP);
  if (job?.running) throw new JobBusy("A check is already running. Wait for it, or stop it.");
  const times = Math.max(1, Math.min(5, Math.floor(reps) || 3));
  const mine = begin(
    {
      kind: "ship",
      lesson: name,
      area: draft.lesson.area,
      model,
      asked: draft.lesson.variations.length * 2 * times,
      ship: { from: id, file: draft.file, task: draft.lesson.task, variations: draft.lesson.variations, checkedOn: draft.checkedOn, writes: false, says: "", readFirst: READ_FIRST, written: null },
    },
    async (mine, signal) => {
      const result = await checkLesson(draft.lesson, { reps: times, arms: ["without", "with"], signal, onRun: (run) => mine.runs.push(seen(name, run)) });
      if (result.cannot) throw new LessonRefused(result.cannot);
      if (result.unanswered) mine.notes.push(`${result.unanswered} was called and nothing stands in for it in a check.`);
      mine.tally = { without: tally(result, "without"), with: tally(result, "with") };
      mine.verdict = result.verdict;
      mine.model = result.model;
      const what = whatShipping(result.verdict, result.model);
      mine.ship!.writes = what.writes;
      mine.ship!.says = what.says;
    },
  );
  shipping = { job: mine, lesson: draft.lesson };
  return mine;
}

/** The second press: the lesson that was just checked, written into the
 *  checkout with what the check found. Only the check that is still the
 *  last one, finished, with a finding that is written. */
export function writeShip(): Job {
  if (!job || job.kind !== "ship" || !job.ship || shipping?.job !== job) throw new LessonRefused("There is no checked lesson to write. Check it first.");
  if (job.running) throw new JobBusy("The check is still running.");
  if (job.error || !job.verdict || !job.ship.writes) throw new LessonRefused(job.error || job.ship.says || "The check ended without a finding, so nothing is written.");
  if (job.ship.written) return job;
  job.ship.written = writeShipped(shipping.lesson, job.model, job.verdict);
  return job;
}

/** Stop the check that is running. Nothing it had not finished is recorded. */
export function stopJob(): boolean {
  if (!job?.running) return false;
  stop?.abort();
  return true;
}
