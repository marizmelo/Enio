/**
 * A check, in a process of its own.
 *
 * A turn writes its trace, its messages and its gaps whatever its tools
 * do, and a replay recorded as a clean turn of the person's would be mined
 * as one (`mineableTurns`). So a check is never a turn of the agent that
 * is running: it is this program, started by `checkLesson`
 * (lesson-run.ts) with its data, workspace and machine state pointed at a
 * scratch folder before a line of it runs. Every tool is a stand-in
 * (lesson-check.ts), so nothing reaches the web, the disk or an app; the
 * one real thing is the model server, reached by its address.
 *
 * In: one JSON object on stdin. Out: one line a run and a last line with
 * the whole of it, each marked, because the modules this loads may print.
 */

import { existsSync } from "node:fs";
import { judgeAttempt, standIn, verdictOf, type AttemptCall, type Fixture, type Judgement } from "./lesson-check.js";
import { cannotShow, type Lesson, type Verdict } from "./lessons.js";

export const CHECK_LINE = "@@lesson-check ";

export interface CheckInput {
  lesson: Lesson;
  standIns: Fixture[];
  /** Runs an arm of each request. */
  reps: number;
  /** `without` alone is the exam: what the model does unaided. */
  arms: Array<"without" | "with">;
}

export interface CheckRun {
  request: string;
  arm: "without" | "with";
  rep: number;
  ok: boolean;
  secs: number;
  shown: boolean;
  calls: AttemptCall[];
  judged: Judgement;
  reply: string;
  error: string;
}

export interface CheckResult {
  model: string;
  /** Why nothing was run, when nothing was. */
  cannot: string | null;
  variations: Array<{ request: string; without: boolean[]; with: boolean[] }>;
  /** Null when an arm was not run, as in the exam. */
  verdict: Verdict | null;
  /** A tool that was called with nothing to answer it. */
  unanswered: string | null;
}

const say = (line: Record<string, unknown>): void => {
  process.stdout.write(`${CHECK_LINE}${JSON.stringify(line)}\n`);
};

async function main(): Promise<void> {
  // The guard that makes the rest safe to write: started any other way,
  // this would run turns into whatever data folder the environment names.
  if (process.env.ENIO_LESSON_CHECK !== "1" || !process.env.ENIO_DATA_DIR || !existsSync(process.env.ENIO_DATA_DIR)) {
    process.stderr.write("lesson-check-worker is started by a check, on a scratch folder.\n");
    process.exit(2);
  }
  let text = "";
  for await (const chunk of process.stdin) text += String(chunk);
  const input = JSON.parse(text) as CheckInput;

  // No download in a check: the embedding model is the cache or nothing.
  (await import("@huggingface/transformers")).env.allowRemoteModels = false;
  const { buildRegistry } = await import("./tools/index.js");
  const { runTurn } = await import("./agent.js");
  const { startSession } = await import("./memory/store.js");
  const { currentModelId } = await import("./model-settings.js");

  const { lesson } = input;
  const result: CheckResult = { model: currentModelId(), cannot: null, variations: [], verdict: null, unanswered: null };
  const registry = await buildRegistry();
  result.cannot = cannotShow(lesson, registry);
  if (result.cannot) {
    say({ done: result });
    return;
  }
  const calls: AttemptCall[] = [];
  const stood = standIn(registry, input.standIns, calls);
  for (const request of lesson.variations) {
    const arms: { without: boolean[]; with: boolean[] } = { without: [], with: [] };
    for (const arm of input.arms) {
      for (let rep = 0; rep < input.reps; rep++) {
        calls.length = 0;
        const started = Date.now();
        let reply = "";
        let error = "";
        try {
          const turn = await runTurn(request, [], registry, startSession(), {}, { specialist: lesson.owner, lesson: arm === "with" ? lesson : null });
          reply = String(turn.reply ?? "");
        } catch (err) {
          error = String((err as Error)?.message ?? err);
        }
        const made = calls.map((c) => ({ ...c }));
        const judged = judgeAttempt(lesson, request, made);
        // A turn that threw did nothing, whatever it had called by then.
        const ok = judged.ok && !error;
        arms[arm].push(ok);
        const run: CheckRun = { request, arm, rep, ok, secs: (Date.now() - started) / 1000, shown: arm === "with", calls: made, judged, reply, error };
        say({ run });
      }
    }
    result.variations.push({ request, ...arms });
  }
  result.verdict = input.arms.length === 2 ? verdictOf(result.variations) : null;
  result.unanswered = stood.unanswered();
  say({ done: result });
}

// Only when run as the program: lesson-run.ts imports the types and the mark.
if (process.argv[1] && /lesson-check-worker\.js$/.test(process.argv[1])) {
  main().then(
    // onnxruntime aborts on an ordinary exit once it has been loaded.
    () => process.exit(0),
    (err) => {
      process.stderr.write(`${String((err as Error)?.stack ?? err)}\n`);
      process.exit(1);
    },
  );
}
