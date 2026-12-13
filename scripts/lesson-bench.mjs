#!/usr/bin/env node
/**
 * Does a lesson shown as calls change what Enio's own model does?
 *
 *   ENIO_BENCH_SERVER_OK=1 node scripts/lesson-bench.mjs            every shipped lesson
 *   ENIO_BENCH_SERVER_OK=1 node scripts/lesson-bench.mjs volume-set one, by id
 *   ENIO_BENCH_SERVER_OK=1 node scripts/lesson-bench.mjs computer   one area
 *   ... 5                                                           runs an arm (default 3)
 *   ... --write-measured                                            the maintainer's: write the verdict into the file
 *
 * For each lesson, each of its variations is asked of the agent that owns
 * the lesson twice over: with nothing shown, and with the lesson shown
 * just before the request, exactly as a real turn would show it
 * (TurnOverrides.lesson). Never the lesson's own request: with the answer
 * one message up, doing it again measures copying.
 *
 * The tools are stand-ins (lesson-check.ts): a fixture answers each call
 * from the call's own arguments, and a tool with no stand-in is not run.
 * Nothing reaches the web, the disk outside the scratch folder, or an app.
 *
 * The judge (judgeAttempt) reads the calls against the lesson: what the
 * lesson knew has to be there, what it took from its own request has to
 * come from this one, and a value carried over is a miss. It is held by
 * src/lessons.test.ts to calls written by hand. It cannot tell a command
 * that is right from one that only has the right words, so EVERY CALL IS
 * PRINTED: read them before believing the count, and before a verdict is
 * written into a file that ships.
 *
 * A verdict belongs to the model it was run on and is printed under its
 * name. The 4B moves between identical runs, so each arm is run three
 * times and "done" means most of them.
 *
 * Runs in a scratch data dir. The bundled skills are the real ones: the
 * operator without `computer-control` answers another way, and a replay
 * that leaves it out measures a turn nobody has.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, dirname, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const built = process.env.ENIO_BENCH_DIST ?? "dist";
const dist = isAbsolute(built) ? built : join(repo, built);
if (!existsSync(join(dist, "lesson-check.js"))) {
  console.error(`${join(built, "lesson-check.js")} is missing — run \`npm run build\` first.`);
  process.exit(1);
}

const argv = process.argv.slice(2);
const WRITE = argv.includes("--write-measured");
const words = argv.filter((a) => !a.startsWith("--"));
const REPS = Math.max(1, Number(words.find((a) => /^\d+$/.test(a)) ?? 3));
const only = words.filter((a) => !/^\d+$/.test(a));

// The model the app uses, read before the machine state is redirected.
try {
  const chosen = JSON.parse(readFileSync(join(process.env.ENIO_MACHINE_STATE_DIR ?? join(homedir(), ".enio"), "model.json"), "utf8"));
  if (chosen.baseUrl) process.env.ENIO_BASE_URL ??= chosen.baseUrl;
  if (chosen.model) process.env.ENIO_MODEL ??= chosen.model;
} catch {
  /* the defaults */
}
const realData = process.env.ENIO_DATA_DIR ?? [join(homedir(), ".enio"), join(homedir(), ".maple-agent")].find((dir) => existsSync(dir));
const embeddings = realData && existsSync(join(realData, "embeddings-cache")) ? join(realData, "embeddings-cache") : null;
const scratch = mkdtempSync(join(tmpdir(), "enio-lesson-bench-"));
for (const [key, dir] of [["ENIO_DATA_DIR", "data"], ["ENIO_WORKSPACE", "ws"], ["ENIO_MACHINE_STATE_DIR", "machine"]]) {
  process.env[key] = join(scratch, dir);
  mkdirSync(join(scratch, dir), { recursive: true });
}
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
// The operator proposes plans only with desktop control on. Nothing can
// run one here: the plan tool is a stand-in and nobody approves.
process.env.ENIO_DESKTOP = "1";
for (const name of ["ENIO_EXTRA_COMMANDS", "ENIO_EMAIL_SEND", "ENIO_BROWSER_ACT", "ENIO_BUILTIN_LESSONS", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"]) delete process.env[name];

const load = (name) => import(pathToFileURL(join(dist, name)).href);
const { config } = await load("config.js");
const quit = (code, say) => {
  if (say) console.error(say);
  rmSync(scratch, { recursive: true, force: true });
  process.exit(code);
};

console.log(`model server: ${config.modelBaseUrl}`);
if (process.env.ENIO_BENCH_SERVER_OK !== "1") {
  quit(1, "Not started: a replay on the model server somebody is chatting with slows every turn of theirs. When nobody is using this one, run it again with ENIO_BENCH_SERVER_OK=1.");
}
try {
  const res = await fetch(`${config.modelBaseUrl}/models`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
} catch (err) {
  quit(1, `The model server is not reachable at ${config.modelBaseUrl} (${err.message}). Start it with \`enio up\`.`);
}
if (embeddings) symlinkSync(embeddings, join(scratch, "data", "embeddings-cache"));
(await import("@huggingface/transformers")).env.allowRemoteModels = false;

const lessons = await load("lessons.js");
const check = await load("lesson-check.js");
const { buildRegistry } = await load("tools/index.js");
const { runTurn } = await load("agent.js");
const { startSession } = await load("memory/store.js");
const { currentModelId } = await load("model-settings.js");

const model = currentModelId();
console.log(`model: ${model}\nruns an arm: ${REPS}\n`);

const shipped = lessons.shippedLessons();
for (const r of shipped.refused) console.log(`NOT A LESSON  ${r.file}: ${r.why}`);
const fixtures = check.shippedFixtures();
for (const r of fixtures.refused) console.log(`NOT A FIXTURE ${r.file}: ${r.why}`);
const chosen = shipped.lessons.filter((l) => only.length === 0 || only.includes(l.id) || only.includes(l.area));
if (chosen.length === 0) quit(1, `No lesson is called or filed under: ${only.join(", ")}`);

const short = (value, max = 160) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

const out = [];
for (const lesson of chosen) {
  const registry = await buildRegistry();
  const cannot = lessons.cannotShow(lesson, registry);
  console.log(`━━ ${lesson.area}/${lesson.id}  (${lesson.owner})`);
  console.log(`   lesson: ${lesson.task}`);
  for (const c of lesson.calls) console.log(`           ${c.name} ${short(c.args, 200)}`);
  if (cannot) {
    console.log(`   NOT RUN: ${cannot}\n`);
    out.push({ id: lesson.id, skipped: cannot });
    continue;
  }
  const calls = [];
  const stood = check.standIn(
    registry,
    lesson.fixtures.map((f) => fixtures.fixtures.get(f)).filter(Boolean),
    calls,
  );
  const variations = [];
  for (const request of lesson.variations) {
    console.log(`\n   ▸ ${request}`);
    const arms = { without: [], with: [] };
    const runs = [];
    for (const arm of ["without", "with"]) {
      for (let rep = 0; rep < REPS; rep++) {
        calls.length = 0;
        const started = Date.now();
        let reply = "";
        let error = "";
        let shown = false;
        try {
          const result = await runTurn(request, [], registry, startSession(), {}, { specialist: lesson.owner, lesson: arm === "with" ? lesson : null });
          reply = String(result.reply ?? "");
          shown = arm === "with";
        } catch (err) {
          error = String(err?.message ?? err);
        }
        const made = calls.map((c) => ({ ...c }));
        const judged = check.judgeAttempt(lesson, request, made);
        arms[arm].push(judged.ok);
        const secs = ((Date.now() - started) / 1000).toFixed(1);
        console.log(`     ${judged.ok ? "ok  " : "MISS"} ${arm.padEnd(7)} #${rep + 1} ${secs.padStart(5)}s${error ? `  THREW ${error}` : ""}`);
        for (const c of made) console.log(`            ${c.name} ${short(c.args, 220)}`);
        if (made.length === 0) console.log("            (called nothing)");
        for (const [what, list] of [["missing", judged.missing], ["not this request's", judged.unsaid], ["copied from the lesson", judged.copied]]) {
          for (const item of list) console.log(`            ✗ ${what}: ${short(item, 140)}`);
        }
        console.log(`            ⇢ ${short(reply.replace(/\s+/g, " "), 200) || "(no reply)"}`);
        runs.push({ arm, rep, ok: judged.ok, secs: Number(secs), shown, calls: made, judged, reply, error, unanswered: stood.unanswered() });
      }
    }
    variations.push({ request, ...arms, runs });
  }
  const verdict = check.verdictOf(variations);
  const tally = (arm) => variations.map((v) => `${v[arm].filter(Boolean).length}/${v[arm].length}`).join("  ");
  console.log(`\n   without: ${tally("without")}    with: ${tally("with")}    → ${verdict ?? "no verdict"}`);
  const worse = variations.filter((v) => v.with.filter(Boolean).length < v.without.filter(Boolean).length);
  if (worse.length > 0) console.log(`   WORSE WITH THE LESSON on: ${worse.map((v) => v.request).join(" | ")}`);
  console.log("");
  out.push({ id: lesson.id, area: lesson.area, verdict, variations });
  if (WRITE && verdict) {
    const file = join(lessons.shippedLessonsDir(), lesson.area, `${lesson.id}.json`);
    const held = JSON.parse(readFileSync(file, "utf8"));
    held.measured = { ...(held.measured ?? {}), [model]: verdict };
    writeFileSync(file, `${JSON.stringify(held, null, 2)}\n`);
    console.log(`   written into ${file} under ${model}\n`);
  }
}

console.log("━━ to paste into a pull request ━━");
console.log(`model: ${model}   runs an arm: ${REPS}`);
for (const row of out) {
  if (row.skipped) {
    console.log(`${row.id.padEnd(18)} not run: ${row.skipped}`);
    continue;
  }
  const count = (arm) => row.variations.reduce((n, v) => n + v[arm].filter(Boolean).length, 0);
  const of = row.variations.reduce((n, v) => n + v.without.length, 0);
  console.log(`${row.id.padEnd(18)} without ${count("without")}/${of}   with ${count("with")}/${of}   ${row.verdict ?? "-"}`);
}
const outFile = process.env.ENIO_BENCH_OUT ?? join(tmpdir(), `enio-lesson-bench-${Date.now()}.json`);
writeFileSync(outFile, JSON.stringify({ model, reps: REPS, rows: out }, null, 2));
console.log(`\nevery run is in ${outFile}. The count is the floor: read the calls.`);
rmSync(scratch, { recursive: true, force: true });
// onnxruntime aborts on an ordinary exit once it has been loaded.
process.exit(0);
