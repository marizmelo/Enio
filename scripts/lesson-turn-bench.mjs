#!/usr/bin/env node
/**
 * A kept lesson in a real turn: routed, looked up, shown, and what the
 * model then called.
 *
 *   ENIO_BENCH_SERVER_OK=1 node scripts/lesson-turn-bench.mjs
 *   ENIO_BENCH_SERVER_OK=1 node scripts/lesson-turn-bench.mjs volume-set app-quit   which lessons help, in the scratch folder
 *
 * lesson-bench.mjs hands a lesson to the agent that owns it. This is the
 * rest of the way: the request is the first message of a conversation,
 * the router is asked as it is in the app, and nothing is handed over;
 * the turn finds the lesson itself (lessonFor) or finds none. It answers
 * what the other bench cannot: whether a request a lesson is for reaches
 * the agent that owns the lesson at all, and whether the turn the person
 * gets is the one the check measured.
 *
 * In the scratch folder the lessons named (default: the seven the 4B was
 * measured to be helped by on 12 December 2026) are told to help the model
 * that is running. Nothing is written into a file that ships.
 *
 * Three kinds of request: a lesson's sentence with a value nobody wrote
 * down (shown, and the call should be the lesson's with that value); one
 * whose lesson does not help this model (not shown); and ones near a
 * lesson that mean something else (not shown: read what the model does
 * with them, which is what it did before there were lessons).
 *
 * The tools are stand-ins and nothing runs. EVERY CALL IS PRINTED: the
 * judge compares words, so read them.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(repo, "dist");
if (!existsSync(join(dist, "lesson-store.js"))) {
  console.error("dist/lesson-store.js is missing — run `npm run build` first.");
  process.exit(1);
}
const named = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const HELPS = named.length > 0 ? named : ["app-quit", "clipboard-copy", "desktop-folder", "display-sleep", "open-site", "say-aloud", "volume-set"];

/** [request, the lesson that should be shown or null]. */
const REQUESTS = [
  ["Set the volume to 45 percent", "volume-set"],
  ["Quit Mail", "app-quit"],
  ["Copy the words see you at six to the clipboard", "clipboard-copy"],
  ["Make a folder called Client files on my Desktop", "desktop-folder"],
  ["Open news.example.com in my browser", "open-site"],
  ["Say lunch is served out loud", "say-aloud"],
  ["Sleep the display", "display-sleep"],
  // its lesson did not help this model, so it is not shown
  ["Open the Movies folder", null],
  // near a lesson, and not it
  ["Turn the volume down", null],
  ["rename the folder on my Desktop to Receipts", null],
  ["close the Safari window", null],
];

try {
  const chosen = JSON.parse(readFileSync(join(process.env.ENIO_MACHINE_STATE_DIR ?? join(homedir(), ".enio"), "model.json"), "utf8"));
  if (chosen.baseUrl) process.env.ENIO_BASE_URL ??= chosen.baseUrl;
  if (chosen.model) process.env.ENIO_MODEL ??= chosen.model;
} catch {
  /* the defaults */
}
const realData = process.env.ENIO_DATA_DIR ?? [join(homedir(), ".enio"), join(homedir(), ".maple-agent")].find((dir) => existsSync(dir));
const embeddings = realData && existsSync(join(realData, "embeddings-cache")) ? join(realData, "embeddings-cache") : null;
const scratch = mkdtempSync(join(tmpdir(), "enio-lesson-turn-"));
for (const [key, dir] of [["ENIO_DATA_DIR", "data"], ["ENIO_WORKSPACE", "ws"], ["ENIO_MACHINE_STATE_DIR", "machine"]]) {
  process.env[key] = join(scratch, dir);
  mkdirSync(join(scratch, dir), { recursive: true });
}
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_DESKTOP = "1";
for (const name of ["ENIO_EXTRA_COMMANDS", "ENIO_EMAIL_SEND", "ENIO_BROWSER_ACT", "ENIO_BUILTIN_LESSONS", "ENIO_APPS_DIR", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"]) delete process.env[name];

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
const store = await load("lesson-store.js");
const { buildRegistry } = await load("tools/index.js");
const { runTurn } = await load("agent.js");
const { startSession } = await load("memory/store.js");
const { getDb } = await load("memory/db.js");
const { currentModelId } = await load("model-settings.js");

const model = currentModelId();
const shipped = lessons.shippedLessons().lessons;
for (const id of HELPS) store.recordVerdict(id, model, "helps", { without: [0, 1], with: [1, 1] });
console.log(`model: ${model}\ntold to help it, in the scratch folder: ${HELPS.join(", ")}\n`);

const short = (value, max = 200) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
};
const registry = await buildRegistry();
const fixtures = check.shippedFixtures().fixtures;
const calls = [];
check.standIn(registry, [...fixtures.values()], calls);

let asExpected = 0;
let right = 0;
let wanted = 0;
for (const [request, want] of REQUESTS) {
  calls.length = 0;
  const sid = startSession();
  const started = Date.now();
  let result = null;
  let error = "";
  try {
    result = await runTurn(request, [], registry, sid, {}, {});
  } catch (err) {
    error = String(err?.message ?? err);
  }
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  const steps = getDb().prepare(`SELECT s.kind, s.name, s.args, s.error FROM turn_steps s JOIN turns t ON t.id = s.turn_id WHERE t.session_id = ? ORDER BY s.seq`).all(sid);
  const shown = steps.filter((s) => s.name === "lesson_shown").map((s) => JSON.parse(s.args).id)[0] ?? null;
  const refused = steps.filter((s) => s.kind === "tool" && /^never ran: Not done:/.test(String(s.error ?? "")));
  const made = calls.map((c) => ({ ...c }));
  const ok = shown === want;
  if (ok) asExpected++;
  console.log(`${ok ? "ok   " : "WRONG"} ${request}`);
  console.log(`      went to the ${result?.specialist ?? "?"} · ${secs}s · lesson shown: ${shown ?? "none"}${want && want !== shown ? `  (wanted ${want})` : ""}${error ? `  THREW ${error}` : ""}`);
  for (const c of made) console.log(`      ${c.name} ${short(c.args, 240)}`);
  if (made.length === 0) console.log("      (called nothing)");
  for (const r of refused) console.log(`      ✗ refused before it ran: ${short(r.error, 200)}`);
  if (want) {
    wanted++;
    const judged = check.judgeAttempt(shipped.find((l) => l.id === want), request, made);
    if (judged.ok && shown === want) right++;
    for (const [what, list] of [["missing", judged.missing], ["not this request's", judged.unsaid], ["copied from the lesson", judged.copied]]) {
      for (const item of list) console.log(`      ✗ ${what}: ${short(item, 140)}`);
    }
    console.log(`      ${judged.ok ? "the lesson's call, with this request's value" : "NOT the lesson's call"}`);
  }
  console.log(`      ⇢ ${short(String(result?.reply ?? "").replace(/\s+/g, " "), 220) || "(no reply)"}\n`);
}
console.log(`a lesson shown exactly where one was wanted: ${asExpected}/${REQUESTS.length}`);
console.log(`shown, and the call was the lesson's with the request's value: ${right}/${wanted}`);
console.log("The second count compares words. Read the calls.");
quit(0);
