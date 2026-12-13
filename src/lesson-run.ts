/**
 * Starting a check and reading what it found.
 *
 * `checkLesson` runs a lesson's requests on Enio's own model, with the
 * lesson shown and without, in another process on a scratch folder
 * (lesson-check-worker.ts says why). What it is given for the model is an
 * address and a name, so the check never starts, stops or counts itself a
 * user of the model server: when it exits, the server the person chats on
 * is as it was.
 *
 * The requests are the lesson's variations and never its own request.
 * With the lesson shown the same request is already answered one message
 * up, and doing it again measures copying.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { AREA_FIXTURES, shippedFixtures, tapeOf, type Fixture } from "./lesson-check.js";
import { CHECK_LINE, type CheckInput, type CheckResult, type CheckRun } from "./lesson-check-worker.js";
import { LessonRefused, OWN_ID, type Lesson } from "./lessons.js";
import { currentModelId } from "./model-settings.js";

export type { CheckResult, CheckRun } from "./lesson-check-worker.js";

/** What a check must never carry into its process: the switches that let
 *  a tool act, and every key a send could use. The tools are stand-ins
 *  and this is the second lock. */
const NOT_IN_A_CHECK = ["ENIO_EXTRA_COMMANDS", "ENIO_EMAIL_SEND", "ENIO_BROWSER_ACT", "ENIO_TOKEN", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "XAI_API_KEY"];

/** The stand-ins that answer a lesson's tools. One that ships names its
 *  fixtures; a person's is answered by what its own turn recorded, and by
 *  its area's fixture for a tool that turn did not call. */
export function standInsFor(lesson: Lesson): Fixture[] {
  const shipped = shippedFixtures().fixtures;
  const named = (ids: string[]): Fixture[] => ids.map((id) => shipped.get(id)).filter((f): f is Fixture => Boolean(f));
  return OWN_ID.test(lesson.id) ? [tapeOf(lesson), ...named(AREA_FIXTURES[lesson.area] ?? [])] : named(lesson.fixtures);
}

export interface CheckOptions {
  /** Runs an arm of each request. One by default: on one build a request
   *  comes back the same to the character, so three runs were one sample. */
  reps?: number;
  /** `["without"]` is the exam. */
  arms?: Array<"without" | "with">;
  onRun?: (run: CheckRun) => void;
  signal?: AbortSignal;
}

/**
 * Run the check. Resolves with what it found; rejects with a sentence when
 * it could not be run at all.
 */
export async function checkLesson(lesson: Lesson, options: CheckOptions = {}): Promise<CheckResult> {
  if (lesson.variations.length === 0) {
    throw new LessonRefused("There is nothing to check it on yet. Give it a request of the same kind with other values: checked on its own request, a lesson only shows it can be copied.");
  }
  const worker = fileURLToPath(new URL("./lesson-check-worker.js", import.meta.url));
  if (!existsSync(worker)) throw new LessonRefused("This Enio was built without the check. Run `npm run build`.");
  const scratch = mkdtempSync(join(tmpdir(), "enio-lesson-check-"));
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of NOT_IN_A_CHECK) delete env[name];
  for (const [key, dir] of [["ENIO_DATA_DIR", "data"], ["ENIO_WORKSPACE", "ws"], ["ENIO_MACHINE_STATE_DIR", "machine"]] as const) {
    env[key] = join(scratch, dir);
    mkdirSync(join(scratch, dir), { recursive: true });
  }
  delete env.ENIO_APPS_DIR;
  env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
  env.ENIO_LESSON_CHECK = "1";
  // The operator proposes a plan only with desktop control on. Nothing can
  // run one here: the plan tool is a stand-in and nobody approves.
  env.ENIO_DESKTOP = "1";
  env.ENIO_BASE_URL = config.modelBaseUrl;
  env.ENIO_MODEL = currentModelId();
  const embeddings = join(config.dataDir, "embeddings-cache");
  if (existsSync(embeddings)) symlinkSync(embeddings, join(scratch, "data", "embeddings-cache"));

  const input: CheckInput = { lesson, standIns: standInsFor(lesson), reps: Math.max(1, Math.min(5, options.reps ?? 1)), arms: options.arms ?? ["without", "with"] };
  try {
    return await new Promise<CheckResult>((resolve, reject) => {
      const child = spawn(process.execPath, [worker], { env, stdio: ["pipe", "pipe", "pipe"] });
      let done: CheckResult | null = null;
      let pending = "";
      let errors = "";
      const stop = () => child.kill();
      options.signal?.addEventListener("abort", stop, { once: true });
      child.stdout.on("data", (chunk: Buffer) => {
        pending += String(chunk);
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith(CHECK_LINE)) continue;
          try {
            const said = JSON.parse(line.slice(CHECK_LINE.length)) as { run?: CheckRun; done?: CheckResult };
            if (said.run) options.onRun?.(said.run);
            if (said.done) done = said.done;
          } catch {
            /* a line cut in two is not a finding */
          }
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        errors = (errors + String(chunk)).slice(-2000);
      });
      child.on("error", (err) => reject(new LessonRefused(`The check could not be started: ${err.message}`)));
      child.on("close", () => {
        options.signal?.removeEventListener("abort", stop);
        if (options.signal?.aborted) reject(new LessonRefused("The check was stopped."));
        else if (done) resolve(done);
        else reject(new LessonRefused(`The check ended without a finding.${errors.trim() ? ` ${errors.trim().split("\n").pop()}` : ""}`));
      });
      child.stdin.end(JSON.stringify(input));
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Requests done, of those asked, in one arm. */
export function tally(result: CheckResult, arm: "without" | "with"): [number, number] {
  let ok = 0;
  let of = 0;
  for (const v of result.variations) {
    of += v[arm].length > 0 ? 1 : 0;
    ok += v[arm].length > 0 && v[arm].filter(Boolean).length * 2 > v[arm].length ? 1 : 0;
  }
  return [ok, of];
}
