#!/usr/bin/env node
/**
 * Ask a larger model, on this computer, to redo the coder turns the harness
 * had to correct, and keep what it did only where something that ran says
 * it was right.
 *
 *   npm run build
 *   node scripts/teacher-replay.mjs coder --collect-only
 *   node scripts/teacher-replay.mjs coder --teacher-url http://127.0.0.1:8091/v1 --teacher-model local --dry-run
 *
 * This makes data and a count. It trains nothing, installs nothing and
 * changes no prompt: scripts/train-adapter.mjs does not read what this
 * writes, and making it do so is a decision of its own (DECISIONS.md,
 * "A teacher's replay").
 *
 * What it does, in order.
 *
 *   collect  Reads the trace store (a copy of memory.db made under the
 *            scratch folder; the store itself is never opened) for turns
 *            of the specialist that hold a fault. A trace has no step that
 *            says "withdrawn"; the faults are read off these:
 *              - a `model` step directly followed by another `model` step
 *                (the harness sent the turn back: `withdrawn` when the
 *                first one said something, `empty_reply` when it did not)
 *              - `turns.reply` being one of the harness's own sentences for
 *                no answer (`floor`)
 *              - a `tool` step whose `error` begins "never ran: ", or whose
 *                `output` begins "Refused:" (`refused_call`)
 *              - a `run_command` tool step right after a `write_file` or
 *                `edit_file` step, with output beginning "exit N" or
 *                "Timed out" (`failed_verify`: the harness's check after a
 *                write, or the model's own)
 *              - `turns.iterations` at the cap (`out_of_rounds`)
 *            The harness steps `basis`, `mood`, `router`, `personality`,
 *            `skill_invoked` and `tool_name_corrected` are not keyed on.
 *
 *   replay   Each one is asked of the teacher: the system prompt the turn
 *            was served under, taken from the trace as stored, the
 *            conversation before it, and the question. The teacher's calls
 *            run through Enio's own tools in a copy of the working folder
 *            made under the scratch folder for that turn and deleted after
 *            it. Nothing is written to the working folder itself.
 *
 *   judge    scripts/teacher-replay-judge.mjs. A row is kept when files
 *            were written, are there, and pass what can be checked of them
 *            (a syntax check by kind of file, and the project's own check
 *            where it has one), with a reply that says no more than that;
 *            or when one or two looks found nothing and the reply says so.
 *
 *   write    kept.jsonl, one line a turn in the shape the adapter
 *            scenarios have; dropped.jsonl, every other replay with its
 *            reasons, to be read; report.md, the counts.
 *
 * Four things it cannot do, each of which bounds what a row means.
 *
 *   The trace does not hold the tool definitions a turn was sent, only its
 *   system prompt. The definitions are the coder's as built today. A turn
 *   that called a tool the coder no longer holds is not replayed.
 *
 *   The trace does not hold the conversation a turn was sent. It is put
 *   back from the earlier turns' questions and replies, without their tool
 *   calls, and kept beside a row as `thread`, not in its messages.
 *
 *   The copy is of the working folder as it is now, not as it was. A file
 *   the traced turn itself created is taken out of the copy first; a file
 *   it changed is not put back.
 *
 *   Only a turn with no project open is faithful: a path that named an
 *   attached folder resolves to nothing in the copy, and a teacher that
 *   then says "not here" would be kept as an honest stop. The trace does
 *   not say whether a project was open, so every row a person means to
 *   train on is read first.
 *
 * Who is asked. The turns are the person's own conversations, so the
 * teacher is a model on this computer: an address that is not loopback is
 * refused, with no flag that allows it, and port 8090 (the server Enio
 * chats on) is refused too. No key is read and no Authorization header is
 * sent. This script starts no model server and stops none. Start the
 * teacher on a side port yourself, and stop it when this is done: with
 * Enio's own server up as well, two models are loaded, so that is refused
 * unless --beside-chat-server says both fit.
 *
 * The teacher's run_command calls are run by Enio's shell tool, with its
 * allowlist, and the checks afterwards run what the teacher wrote. The
 * copy bounds where Enio's file tools write. It does not bound what a
 * command does, which is as true of the coder on any turn.
 *
 * Flags.
 *
 *   --collect-only         count the turns with a fault and stop; asks nobody
 *   --dry-run              run all of it, write only under the scratch folder
 *   --teacher-url <url>    default http://127.0.0.1:8091/v1
 *   --teacher-model <id>   default local
 *   --db <file>            default memory.db in Enio's data folder
 *   --files <dir>          the folder to copy; default Enio's working folder
 *   --out <dir>            default <data folder>/teacher-replay/<specialist>
 *   --scratch <dir>        default a new folder under the system's temp dir
 *   --limit <n>            replay at most n turns, newest first (default 40)
 *   --turn <id>            replay this one turn
 *   --max-tokens <n>       default 4096
 *   --temperature <t>      sent only when given
 *   --timeout <seconds>    for one answer, default 300
 *   --max-copy-mb <n>      refuse a folder larger than this (default 2048)
 *   --beside-chat-server   run with Enio's own model server up
 */

import { spawnSync } from "node:child_process";
import {
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  SKIPS,
  faultsOf,
  judgeReplay,
  notReplayable,
  reportOf,
  rowOf,
  seededSteps,
  teacherRefusal,
} from "./teacher-replay-judge.mjs";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = resolve(repo, process.env.ENIO_BENCH_DIST ?? "dist");

const argv = process.argv.slice(2);
const VALUED = new Set(["--teacher-url", "--teacher-model", "--db", "--files", "--out", "--scratch", "--limit", "--turn", "--max-tokens", "--temperature", "--timeout", "--max-copy-mb"]);
const flag = (f) => argv.includes(f);
const opt = (f, d) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d;
};
const specialistName = argv.find((a, i) => !a.startsWith("--") && !VALUED.has(argv[i - 1])) ?? "coder";
const stop = (message) => {
  console.error(message);
  process.exit(1);
};

/* ─────────────────────────────── refused before anything is read ── */

const envOf = (name) => process.env[`ENIO_${name}`] ?? process.env[`MAPLE_${name}`];
const firstThere = (dirs) => dirs.find((d) => existsSync(d)) ?? dirs[0];
// The person's own places, found the way src/config.ts finds them and
// before any of them is pointed somewhere else below.
const realData = envOf("DATA_DIR") ?? firstThere([join(homedir(), ".enio"), join(homedir(), ".maple-agent")]);
const realMachine = envOf("MACHINE_STATE_DIR") ?? firstThere([join(homedir(), ".enio"), join(homedir(), ".maple-agent")]);
const realWorkspace = resolve(envOf("WORKSPACE") ?? join(homedir(), "enio-workspace"));

function chatAddress() {
  if (envOf("BASE_URL")) return envOf("BASE_URL");
  try {
    const moved = JSON.parse(readFileSync(join(realMachine, "model.json"), "utf8")).baseUrl;
    if (typeof moved === "string" && /^https?:\/\//.test(moved)) return moved;
  } catch {
    /* the default */
  }
  return "http://127.0.0.1:8090/v1";
}

const collectOnly = flag("--collect-only");
const dryRun = flag("--dry-run");
const baseUrl = String(opt("--teacher-url", "http://127.0.0.1:8091/v1")).replace(/\/+$/, "");
const teacherModel = String(opt("--teacher-model", "local"));
const chatUrl = chatAddress();

// The one source this script has. Named, because the rule is about it: see
// teacherRefusal.
const SOURCE = "traces";
if (!collectOnly) {
  const refusal = teacherRefusal({ baseUrl, source: SOURCE, chatUrl });
  if (refusal) stop(refusal);
}

if (!existsSync(join(dist, "config.js"))) stop("dist/ is missing: run `npm run build` first.");

const dbPath = resolve(opt("--db", join(realData, "memory.db")));
if (!existsSync(dbPath)) stop(`No trace store at ${dbPath}.`);
const filesDir = resolve(opt("--files", realWorkspace));

/* ───────────────────────────────────────────────── the scratch folder ── */

// A folder this made is removed whole at the end. One that was named is
// somebody's, and only what was put in it is taken out again.
const scratchNamed = opt("--scratch", null);
// The real path of a place that may not be there yet: its nearest folder
// that is, and the rest after it. /var is /private/var on a Mac, and a
// folder not made yet has no real path of its own to compare.
const real = (p) => {
  let at = resolve(p);
  const rest = [];
  while (!existsSync(at) && dirname(at) !== at) {
    rest.unshift(at.slice(dirname(at).length + 1));
    at = dirname(at);
  }
  try {
    return join(realpathSync(at), ...rest);
  } catch {
    return resolve(p);
  }
};
const inside = (child, parent) => child === parent || child.startsWith(parent + sep);
// Asked before the folder is made: a refusal must not leave it behind.
if (scratchNamed) {
  for (const [what, dir] of [["working folder", realWorkspace], ["data folder", realData], ["folder to copy", filesDir]]) {
    if (inside(real(scratchNamed), real(dir))) stop(`Refused: the scratch folder ${resolve(scratchNamed)} is inside Enio's ${what}. Nothing of a replay is written there.`);
  }
}
const scratch = scratchNamed ? resolve(scratchNamed) : mkdtempSync(join(tmpdir(), "enio-teacher-replay-"));
mkdirSync(scratch, { recursive: true });
const work = join(scratch, "work");
const outDir = dryRun ? join(scratch, "out") : resolve(opt("--out", join(realData, "teacher-replay", specialistName)));

// Everything the build reads is pointed into the scratch folder before the
// build is loaded, because src/config.ts reads these once, at import. After
// this, Enio's tools have one working folder, and it is the copy.
process.env.ENIO_WORKSPACE = work;
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
for (const dir of [work, "data", "machine"]) mkdirSync(resolve(scratch, dir), { recursive: true });

const cleanUp = () => {
  for (const dir of ["work", "data", "machine", "trace"]) rmSync(join(scratch, dir), { recursive: true, force: true });
  if (!dryRun && !scratchNamed) rmSync(scratch, { recursive: true, force: true });
};

const load = (name) => import(pathToFileURL(join(dist, name)).href);
const { config } = await load("config.js");
if (real(config.workspace) !== real(work)) {
  cleanUp();
  stop(`Not started: the build's working folder is ${config.workspace}, not the copy. Nothing was run.`);
}

/* ─────────────────────────────────────────────────────────── collect ── */

const require = createRequire(join(repo, "package.json"));
const Database = require("better-sqlite3");
// The store is read as a copy and never opened where it is. A read-only
// connection still makes the -shm and -wal files beside a database kept in
// WAL mode, which is a write in the person's data folder, and found that
// way: the test listed the folder afterwards. Copied while Enio is in the
// middle of a write the copy can be torn; that fails loudly below, and the
// answer is to run this again.
const traceDir = join(scratch, "trace");
mkdirSync(traceDir, { recursive: true });
copyFileSync(dbPath, join(traceDir, "memory.db"));
if (existsSync(`${dbPath}-wal`)) copyFileSync(`${dbPath}-wal`, join(traceDir, "memory.db-wal"));
let db;
try {
  db = new Database(join(traceDir, "memory.db"), { readonly: true, fileMustExist: true });
  db.prepare("SELECT COUNT(*) FROM turns").get();
} catch (err) {
  cleanUp();
  stop(`The copy of the trace store could not be read (${err?.message ?? err}). If Enio was answering just now, run this again.`);
}

const { getSpecialist } = await load("specialists.js");
const specialist = getSpecialist(specialistName);
if (!specialist || specialist.name !== specialistName) {
  cleanUp();
  stop(`No specialist named "${specialistName}".`);
}

const only = opt("--turn", null);
const turns = db
  .prepare(
    `SELECT id, session_id AS sessionId, question, reply, system_prompt AS systemPrompt, iterations, model
       FROM turns WHERE specialist = ? ${only ? "AND id = ?" : ""} ORDER BY id DESC`,
  )
  .all(...(only ? [specialistName, Number(only)] : [specialistName]));
const stepsFor = db.prepare(
  `SELECT seq, kind, name, args, output, raw_content AS rawContent, error FROM turn_steps WHERE turn_id = ? ORDER BY seq`,
);
const before = db.prepare(`SELECT question, reply FROM turns WHERE session_id = ? AND id < ? ORDER BY id DESC LIMIT 6`);

const limit = Math.max(1, Number(opt("--limit", "40")) || 40);
const collected = [];
let taken = 0;
for (const turn of turns) {
  const steps = stepsFor.all(turn.id);
  const faults = faultsOf(turn, steps, { maxIterations: config.maxToolIterations });
  if (faults.length === 0) continue;
  let skip = notReplayable(turn, steps, specialist.tools);
  if (!skip && taken >= limit) skip = "over_limit";
  if (!skip) taken += 1;
  collected.push({ id: turn.id, faults, skip, turn, steps });
}

const run = { specialist: specialistName, model: collectOnly ? "nobody (collect only)" : teacherModel, baseUrl: collectOnly ? "no address" : baseUrl, dryRun };

if (collectOnly) {
  db.close();
  console.log(reportOf({ run, turns: turns.length, collected, results: [] }));
  cleanUp();
  if (dryRun && !scratchNamed) rmSync(scratch, { recursive: true, force: true });
  process.exit(0);
}

/* ─────────────────────────────────────────── the servers, before a turn ── */

async function answers(address) {
  try {
    const res = await fetch(`${address.replace(/\/+$/, "")}/models`, { signal: AbortSignal.timeout(2000), redirect: "error" });
    return res.ok;
  } catch {
    return false;
  }
}

if (!flag("--beside-chat-server") && (await answers(chatUrl))) {
  cleanUp();
  stop(
    `Not started: Enio's own model server is up at ${chatUrl}. A teacher beside it is two models loaded at once. ` +
      "Stop it first, or pass --beside-chat-server when both fit in memory.",
  );
}
if (!(await answers(baseUrl))) {
  cleanUp();
  stop(
    `No teacher answers at ${baseUrl}. Start one on a side port, for example\n` +
      "  llama-server --model <file.gguf> --port 8091 -c 8192\n" +
      "and stop it when the replay is done. This script starts and stops no server.",
  );
}

/* ───────────────────────────────────────────── the build, as it serves ── */

const { toWireTool, toolText } = await load("types.js");
const { fsTools } = await load("tools/fs.js");
const { shellTools, stopAllBackground } = await load("tools/shell.js");
const { searchTools } = await load("tools/search.js");
const { skillTools } = await load("tools/skills.js");
const { neutralizeControlTokens } = await load("sanitize.js");
const { toolOutputChars } = await load("model-settings.js");
const { callStatus } = await load("tool-detail.js");
const { writtenPath } = await load("artifacts.js");
const { enterAssetTurn, leaveAssetTurn } = await load("assets.js");
const { detectVerifyCommand } = await load("verify.js");
const { narratesCodeInsteadOfWriting, promisesToWriteWithoutWriting, claimsUnperformedAction, looksDegenerate } = await load("agent.js");

// The same pool scripts/train-adapter.mjs renders its rows from: what the
// trainer would put beside a row is what the teacher is given.
const pool = [...fsTools, ...shellTools, ...searchTools, ...skillTools];
const tools = specialist.tools.map((name) => pool.find((t) => t.name === name)).filter(Boolean);
if (tools.length !== specialist.tools.length) {
  cleanUp();
  stop(`Tool definitions not found for: ${specialist.tools.filter((t) => !pool.some((x) => x.name === t)).join(", ")}.`);
}
const byName = new Map(tools.map((t) => [t.name, t]));
const wireTools = tools.map(toWireTool);

/* ───────────────────────────────────────────────────── the copy ── */

/** Every file under a folder, as relative path → size and time. Links are
 *  left out everywhere: a link in the copy would be a way back out of it. */
function walk(root) {
  const out = new Map();
  const visit = (dir) => {
    let names = [];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const path = join(dir, name);
      let stat;
      try {
        stat = lstatSync(path);
      } catch {
        continue;
      }
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) visit(path);
      else if (stat.isFile()) out.set(relative(root, path), `${stat.size}:${stat.mtimeMs}`);
    }
  };
  visit(root);
  return out;
}

const sourceThere = existsSync(filesDir);
if (sourceThere) {
  let bytes = 0;
  for (const mark of walk(filesDir).values()) bytes += Number(mark.split(":")[0]);
  const cap = (Number(opt("--max-copy-mb", "2048")) || 2048) * 1024 * 1024;
  if (bytes > cap) {
    cleanUp();
    stop(`Not started: ${filesDir} is ${Math.round(bytes / 1024 / 1024)} MB and is copied once for every turn. ${SKIPS.files_too_large}; raise --max-copy-mb or name a smaller folder with --files.`);
  }
}

/** A new copy of the folder, with what the traced turn itself created
 *  taken out. A clone where the disk can make one, so a copy for every
 *  turn costs time and not space. */
function freshCopy(steps) {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  if (sourceThere) {
    cpSync(filesDir, work, {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
      filter: (source) => !lstatSync(source).isSymbolicLink(),
    });
  }
  for (const step of steps) {
    if (step.kind !== "tool" || step.name !== "write_file" || step.error) continue;
    // "(previous version kept: …)" on the line says the file was there
    // before the turn. Without it the turn made the file.
    const made = /^Wrote \d+ bytes to (.+)$/m.exec(String(step.output ?? ""));
    if (!made || /\(previous version kept: /.test(made[1])) continue;
    const target = resolve(work, made[1].trim());
    if (inside(target, work) && target !== work) rmSync(target, { force: true });
  }
}

/* ─────────────────────────────────────────────────── the teacher ── */

const maxTokens = Number(opt("--max-tokens", "4096")) || 4096;
const temperature = opt("--temperature", null);
const timeoutMs = (Number(opt("--timeout", "300")) || 300) * 1000;

/** One answer. Not streamed, no key, and a redirect is an error: a server
 *  on this computer has no reason to send the conversation anywhere else. */
async function ask(messages) {
  const body = { model: teacherModel, messages, tools: wireTools, stream: false, max_tokens: maxTokens };
  if (temperature !== null) body.temperature = Number(temperature);
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const choice = (await res.json())?.choices?.[0];
  const message = choice?.message ?? {};
  const content = Array.isArray(message.content)
    ? message.content.map((part) => (typeof part === "string" ? part : part?.text ?? "")).join("")
    : String(message.content ?? "");
  const calls = (Array.isArray(message.tool_calls) ? message.tool_calls : []).map((c) => ({
    name: String(c?.function?.name ?? ""),
    raw: typeof c?.function?.arguments === "string" ? c.function.arguments : JSON.stringify(c?.function?.arguments ?? {}),
  }));
  return { content, calls, cutOff: choice?.finish_reason === "length" };
}

/** One call, run the way the turn loop runs it (executeCall in
 *  src/agent.ts) less the mending of a misspelt name: a teacher's typo is
 *  not an example. */
async function runCall(name, raw) {
  const tool = byName.get(name);
  if (!tool) return { name, raw, args: null, status: "never_ran", output: `No tool named "${name}". Available tools: ${[...byName.keys()].join(", ")}` };
  let args;
  try {
    args = JSON.parse(raw || "{}");
  } catch {
    return { name, raw, args: null, status: "never_ran", output: `Arguments for ${name} were not valid JSON. Send a JSON object matching the tool's schema.` };
  }
  const missing = (tool.parameters.required ?? []).filter((key) => args?.[key] === undefined);
  if (missing.length > 0) {
    return { name, raw, args, status: "never_ran", output: `Missing required argument${missing.length > 1 ? "s" : ""} for ${name}: ${missing.join(", ")}.` };
  }
  let output;
  try {
    const text = neutralizeControlTokens(toolText(await tool.run(args)));
    output = text.length > toolOutputChars() ? `${text.slice(0, toolOutputChars())}\n[...truncated]` : text;
  } catch (err) {
    output = `Error: ${err?.message ?? err}`;
  }
  const status = callStatus(output);
  return { name, raw, args, output, status: status === "background" ? "ok" : status };
}

/* ─────────────────────────────────────────────────── the checks ── */

// What a check is run with: a way to find the programs, and nothing of
// Enio's or of a provider's.
const plainEnv = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", TMPDIR: join(scratch, "data"), LANG: process.env.LANG ?? "en_US.UTF-8" };
const sh = (command, args, cwd, timeout) => {
  const done = spawnSync(command, args, { cwd, env: plainEnv, timeout, encoding: "utf8" });
  if (done.error?.code === "ENOENT") return null;
  return { ok: done.status === 0, detail: `${done.stdout ?? ""}${done.stderr ?? ""}`.trim().slice(0, 600) };
};

let typescript;
async function tsCheck(file) {
  if (typescript === undefined) {
    try {
      typescript = (await import(pathToFileURL(require.resolve("typescript")).href)).default;
    } catch {
      typescript = null;
    }
  }
  if (!typescript) return null;
  const out = typescript.transpileModule(readFileSync(file, "utf8"), { reportDiagnostics: true, fileName: file, compilerOptions: { jsx: typescript.JsxEmit.Preserve } });
  const wrong = out.diagnostics ?? [];
  return { how: "typescript syntax", ok: wrong.length === 0, detail: wrong.slice(0, 3).map((d) => typescript.flattenDiagnosticMessageText(d.messageText, " ")).join("; ") };
}

/** The syntax check a file's kind has, or null where it has none or the
 *  program that makes it is not on this computer. */
async function syntaxCheck(file) {
  const ext = extname(file).toLowerCase();
  const named = (how, result) => (result ? { how, ...result } : null);
  if (ext === ".json") {
    try {
      JSON.parse(readFileSync(file, "utf8"));
      return { how: "JSON.parse", ok: true, detail: "" };
    } catch (err) {
      return { how: "JSON.parse", ok: false, detail: String(err?.message ?? err).slice(0, 300) };
    }
  }
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") return named("node --check", sh(process.execPath, ["--check", file], dirname(file), 20_000));
  if (ext === ".py") return named("python3 ast.parse", sh("python3", ["-c", "import ast,sys; ast.parse(open(sys.argv[1]).read())", file], dirname(file), 20_000));
  if (ext === ".sh") return named("bash -n", sh("bash", ["-n", file], dirname(file), 20_000));
  if (ext === ".ts" || ext === ".tsx") return tsCheck(file);
  return null;
}

const DOCUMENTS = new Set([".md", ".markdown", ".txt"]);
const MARKERS = ["package.json", "Cargo.toml", "go.mod", "pyproject.toml", "pytest.ini"];

/** The project's own check for what was written: the command the harness
 *  runs after a coder's write (detectVerifyCommand), or the package's
 *  build script where it has no test. Null where the files belong to no
 *  project. */
function buildCheck(paths) {
  const code = paths.find((p) => !DOCUMENTS.has(extname(p).toLowerCase()));
  if (!code) return null;
  let dir = dirname(code);
  while (inside(dir, work) && !MARKERS.some((m) => existsSync(join(dir, m)))) {
    if (dir === work) return null;
    dir = dirname(dir);
  }
  if (!inside(dir, work)) return null;
  let pkg = null;
  try {
    pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  } catch {
    /* not a package, or one that does not parse */
  }
  const command = detectVerifyCommand(dir) ?? (typeof pkg?.scripts?.build === "string" ? "npm run build" : null);
  if (!command) return null;
  const needs = Object.keys({ ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) }).length > 0;
  if (/^np[mx] /.test(command) && needs && !existsSync(join(dir, "node_modules"))) {
    return { command, ok: false, notRun: true, detail: "its dependencies are not installed in the copy" };
  }
  const [program, ...rest] = command.split(" ");
  const done = sh(program, rest, dir, 180_000);
  if (!done) return { command, ok: false, notRun: true, detail: `${program} is not on this computer` };
  return { command, ...done };
}

/* ──────────────────────────────────────────────────────── replay ── */

/** The conversation before a turn, oldest first, as far back as fits. */
function threadOf(turn) {
  const out = [];
  let room = 6000;
  // Newest first, so that what is left out when it does not fit is the oldest.
  for (const pair of before.all(turn.sessionId, turn.id)) {
    const cost = String(pair.question).length + String(pair.reply).length;
    if (cost > room) break;
    room -= cost;
    out.unshift({ role: "user", content: String(pair.question) }, { role: "assistant", content: String(pair.reply) });
  }
  return out;
}

const asAssistant = (batch, ids) => ({
  role: "assistant",
  content: "",
  tool_calls: batch.map((c, i) => ({ id: ids[i], type: "function", function: { name: c.name, arguments: c.raw } })),
});

async function replay({ turn, steps }) {
  freshCopy(steps);
  const start = walk(work);
  const thread = threadOf(turn);
  const messages = [{ role: "system", content: turn.systemPrompt }, ...thread, { role: "user", content: turn.question }];
  const record = { question: turn.question, thread, seeded: [], calls: [], reply: "", cutOff: false, outOfRounds: false, error: null };
  let n = 0;
  const said = async (batch) => {
    const ids = batch.map(() => `call_${(n += 1)}`);
    messages.push(asAssistant(batch, ids));
    batch.forEach((c, i) => messages.push({ role: "tool", tool_call_id: ids[i], name: c.name, content: c.output }));
  };

  enterAssetTurn({ request: turn.question, source: "chat", conversationId: null, agent: specialistName });
  try {
    // What the harness looked up before the model was first asked, looked
    // up again in the copy: the answer is the copy's, not the trace's.
    const seeds = [];
    for (const step of seededSteps(steps)) seeds.push(await runCall(step.name, step.args ?? "{}"));
    if (seeds.length) {
      record.seeded = seeds;
      await said(seeds);
    }
    for (let round = 0; ; round++) {
      if (round >= config.maxToolIterations) {
        record.outOfRounds = true;
        break;
      }
      const answer = await ask(messages);
      record.cutOff = answer.cutOff;
      if (answer.calls.length === 0) {
        record.reply = answer.content;
        break;
      }
      const batch = [];
      for (const call of answer.calls) batch.push({ ...(await runCall(call.name, call.raw)), round });
      record.calls.push(...batch);
      await said(batch);
    }
  } catch (err) {
    record.error = String(err?.message ?? err);
  } finally {
    leaveAssetTurn();
    stopAllBackground();
  }

  const end = walk(work);
  record.changed = [...end].filter(([path, mark]) => start.get(path) !== mark && !path.endsWith(".asset.json")).map(([path]) => path);
  const reported = [];
  for (const call of record.calls) {
    if ((call.name !== "write_file" && call.name !== "edit_file") || call.status !== "ok") continue;
    const path = writtenPath(call.output);
    if (path && !reported.includes(path)) reported.push(path);
  }
  record.written = [];
  for (const path of reported) {
    const file = resolve(work, path);
    const exists = inside(file, work) && existsSync(file);
    record.written.push({ path, exists, check: exists ? await syntaxCheck(file) : null });
  }
  record.build = record.error ? null : buildCheck(record.written.filter((w) => w.exists).map((w) => resolve(work, w.path)));
  const reply = record.reply;
  record.harness = {
    codeInReply: narratesCodeInsteadOfWriting(reply),
    promisedWrite: promisesToWriteWithoutWriting(reply),
    claimsUnperformed: claimsUnperformedAction(reply),
    degenerate: looksDegenerate(reply),
  };
  return record;
}

const results = [];
try {
  for (const item of collected) {
    if (item.skip) continue;
    const record = await replay(item);
    const verdict = judgeReplay(record);
    results.push({ id: item.id, faults: item.faults, record, verdict });
    console.log(`turn ${item.id} (${item.faults.join(", ")}): ${verdict.keep ? `kept, ${verdict.kind}` : `dropped: ${verdict.reasons.join(", ")}`}`);
  }
} finally {
  db.close();
}

/* ───────────────────────────────────────────────────────── write ── */

const line = (r) => JSON.stringify(rowOf(r.record, r.verdict, { turn: r.id, faults: r.faults, teacher: teacherModel })) + "\n";
const report = reportOf({ run, turns: turns.length, collected, results });
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "kept.jsonl"), results.filter((r) => r.verdict.keep).map(line).join(""));
writeFileSync(
  join(outDir, "dropped.jsonl"),
  results
    .filter((r) => !r.verdict.keep)
    .map((r) => JSON.stringify({ turn: r.id, faults: r.faults, reasons: r.verdict.reasons, error: r.record.error, written: r.record.written, build: r.record.build, ...rowOf(r.record, r.verdict) }) + "\n")
    .join(""),
);
writeFileSync(join(outDir, "report.md"), report);
console.log(`\n${report}`);
console.log(`Written to ${outDir}: kept.jsonl, dropped.jsonl, report.md. Read the rows before anything is trained on them.`);
cleanUp();
// The build is the whole agent, and something in it may still be waiting.
process.exit(0);
