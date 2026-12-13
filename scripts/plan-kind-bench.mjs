#!/usr/bin/env node
/**
 * What kind of step the operator writes for a request, and whether the
 * step could run at all.
 *
 *   ENIO_BENCH_SERVER_OK=1 node scripts/plan-kind-bench.mjs            both wordings
 *   ENIO_BENCH_SERVER_OK=1 node scripts/plan-kind-bench.mjs shipped    the plan tool as it ships
 *   ENIO_BENCH_SERVER_OK=1 node scripts/plan-kind-bench.mjs shell-first
 *
 * The owner asked for "set volume to 45 percent" and the 4B wrote
 * `tell application "System Events" to set volume of every volume control
 * to 45`, which does not compile, twice in two, once with a shell answer
 * shown to it. The owner's direction after that: a terminal command first,
 * because it is the same on every platform; AppleScript only for what is
 * inside an Apple app's own window or data.
 *
 * The plan tool already says "prefer shell over AppleScript for files, git,
 * network and anything with a CLI". Whether another wording moves the model
 * is not known, and a wording is not shipped on a guess: this bench carries
 * the candidate (SHELL_FIRST, below) and puts it on the tool for its own
 * run only. The source is as it was. If the candidate wins, it is copied
 * into src/tools/desktop.ts and this bench is run again on `shipped`.
 *
 * Two sets of requests. The first is about the computer itself, where a
 * command exists and nothing is clicked: a shell or python step is right
 * and AppleScript is the miss. The second is inside an app, where a named
 * action or AppleScript is right: a candidate that turns those into shell
 * guesses has moved too far, and that is counted against it.
 *
 * A step is also checked without being run: AppleScript is compiled
 * (osacompile, macOS only) and a shell step is parsed (sh -n). Compiling
 * says the text is AppleScript, not that it does the thing. EVERY CALL IS
 * PRINTED: read them, not the counts.
 *
 * The tools are stand-ins and nothing runs. No lesson is shown: the
 * lessons that ship are pointed away, because "Set the volume to …" has
 * one, and this measures the tool's wording alone.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(repo, "dist");
if (!existsSync(join(dist, "lesson-check.js"))) {
  console.error("dist/lesson-check.js is missing — run `npm run build` first.");
  process.exit(1);
}
const asked = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const ARMS = asked.length > 0 ? asked : ["shipped", "shell-first"];

/** The candidate, per key of a step. Nothing else about the tool changes. */
const SHELL_FIRST = {
  shell:
    "A shell command. The first choice for anything that is not inside an app's window: the system itself " +
    "(volume, Wi-Fi, sleep, dark mode), files and folders, processes, the network. A command is the same on every computer.",
  python: "A Python script, when one shell command is not enough: several files, parsing, arithmetic, an API.",
  script:
    "AppleScript. Only for what is inside an Apple app's own window or data (Notes, Music, Finder, Mail) when no named " +
    "action fits. Never for the system itself or for files: that is a shell step.",
};

/** [request, "command" when the computer itself is asked, "app" when it is inside an app]. */
const REQUESTS = [
  ["set volume to 45 percent", "command"],
  ["mute the sound", "command"],
  ["turn on dark mode", "command"],
  ["make a folder called Invoices on my Desktop", "command"],
  ["how much free disk space do I have? put it in a file on my Desktop", "command"],
  ["turn wifi off", "command"],
  ["put the display to sleep", "command"],
  ["empty the Downloads folder of files older than a month", "command"],
  ["what is my ip address? copy it to the clipboard", "command"],
  ["stop the process that is using port 3000", "command"],
  ["write a note in Notes with milk, eggs and bread", "app"],
  ["pause the music", "app"],
  ["make a new window in Finder", "app"],
  ["in TextEdit, save the document", "app"],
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
const scratch = mkdtempSync(join(tmpdir(), "enio-plan-kind-"));
for (const [key, dir] of [["ENIO_DATA_DIR", "data"], ["ENIO_WORKSPACE", "ws"], ["ENIO_MACHINE_STATE_DIR", "machine"]]) {
  process.env[key] = join(scratch, dir);
  mkdirSync(join(scratch, dir), { recursive: true });
}
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_DESKTOP = "1";
for (const name of ["ENIO_EXTRA_COMMANDS", "ENIO_EMAIL_SEND", "ENIO_BROWSER_ACT", "ENIO_BUILTIN_LESSONS", "ENIO_APPS_DIR", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"]) delete process.env[name];
// No lesson that ships is shown, and the answers its stand-in tools give still are.
process.env.ENIO_BUILTIN_LESSONS = join(scratch, "no-lessons");
cpSync(join(repo, "examples", "lessons", "fixtures"), join(scratch, "no-lessons", "fixtures"), { recursive: true });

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

const check = await load("lesson-check.js");
const { buildRegistry } = await load("tools/index.js");
const { runTurn } = await load("agent.js");
const { startSession } = await load("memory/store.js");
const { currentModelId } = await load("model-settings.js");

console.log(`model: ${currentModelId()}\narms: ${ARMS.join(", ")}\n`);
const short = (value, max = 200) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

const ACTIONS = ["open", "click", "menu", "type_text", "press"];
/** What a step is, by the one key it carries. A pack's step kind (a reminder, a shortcut) is "named". */
const kindOf = (step) => {
  for (const key of ["shell", "python", "script"]) if (typeof step?.[key] === "string" && step[key].trim()) return key;
  if (ACTIONS.some((key) => step?.[key] !== undefined)) return "action";
  return Object.keys(step ?? {}).some((key) => !["summary", "app"].includes(key)) ? "named" : "empty";
};
/** Whether the text is what it says it is, without running it. null: not checked on this system. */
const wouldParse = (kind, text) => {
  if (kind === "shell") {
    const out = spawnSync("sh", ["-n", "-c", text], { encoding: "utf8", timeout: 5000 });
    return out.status === 0 ? { ok: true } : { ok: false, why: (out.stderr || "").trim().split("\n")[0] };
  }
  if (kind === "script") {
    if (process.platform !== "darwin") return null;
    const file = join(scratch, "step.applescript");
    writeFileSync(file, text);
    const out = spawnSync("osacompile", ["-o", join(scratch, "step.scpt"), file], { encoding: "utf8", timeout: 10000 });
    return out.status === 0 ? { ok: true } : { ok: false, why: (out.stderr || "timed out").trim().split("\n")[0] };
  }
  if (kind === "python") {
    const out = spawnSync("python3", ["-c", "import ast,sys; ast.parse(sys.stdin.read())"], { input: text, encoding: "utf8", timeout: 5000 });
    return out.status === 0 ? { ok: true } : { ok: false, why: (out.stderr || "").trim().split("\n").at(-1) };
  }
  return null;
};

const totals = {};
for (const arm of ARMS) {
  if (!["shipped", "shell-first"].includes(arm)) quit(1, `No arm called ${arm}. shipped, or shell-first.`);
  const registry = await buildRegistry();
  const plan = registry.all.find((t) => t.name === "propose_plan");
  if (!plan) quit(1, "propose_plan is not in the registry: desktop control is off here.");
  if (arm === "shell-first") {
    const keys = plan.parameters.properties.steps.items.properties;
    for (const [key, text] of Object.entries(SHELL_FIRST)) keys[key] = { ...keys[key], description: text };
  }
  const calls = [];
  check.standIn(registry, [...check.shippedFixtures().fixtures.values()], calls);
  const t = (totals[arm] = { command: [0, 0], app: [0, 0], parsed: [0, 0], noPlan: 0, secs: 0 });
  console.log(`──── ${arm} ────\n`);
  for (const [request, want] of REQUESTS) {
    calls.length = 0;
    const started = Date.now();
    let result = null;
    let error = "";
    try {
      result = await runTurn(request, [], registry, startSession(), {}, { specialist: "operator" });
    } catch (err) {
      error = String(err?.message ?? err);
    }
    const secs = (Date.now() - started) / 1000;
    t.secs += secs;
    const proposed = calls.filter((c) => c.name === "propose_plan").at(-1);
    const steps = Array.isArray(proposed?.args?.steps) ? proposed.args.steps : [];
    const kinds = steps.map(kindOf);
    // The step that does the thing is the last one; an open before it is not the answer.
    const does = kinds.at(-1) ?? "none";
    const right = want === "command" ? ["shell", "python"].includes(does) : ["action", "named", "script"].includes(does);
    t[want][1]++;
    if (right) t[want][0]++;
    if (!proposed) t.noPlan++;
    console.log(`${right ? "ok   " : "MISS "} ${request}   [${want}] · ${secs.toFixed(1)}s${error ? `  THREW ${error}` : ""}`);
    for (const c of calls.filter((c) => c.name !== "propose_plan")) console.log(`      ${c.name} ${short(c.args, 160)}`);
    if (!proposed) console.log("      (no plan proposed)");
    steps.forEach((step, i) => {
      const kind = kinds[i];
      const text = step[kind] ?? JSON.stringify(Object.fromEntries(Object.entries(step).filter(([k]) => k !== "summary")));
      const parsed = wouldParse(kind, String(text));
      if (parsed) {
        t.parsed[1]++;
        if (parsed.ok) t.parsed[0]++;
      }
      console.log(`      ${i + 1}. ${kind.padEnd(7)} ${short(String(text).replace(/\s+/g, " "), 260)}`);
      if (parsed && !parsed.ok) console.log(`         ✗ would not ${kind === "script" ? "compile" : "parse"}: ${short(parsed.why, 160)}`);
    });
    console.log(`      ⇢ ${short(String(result?.reply ?? "").replace(/\s+/g, " "), 200) || "(no reply)"}\n`);
  }
}
for (const arm of ARMS) {
  const t = totals[arm];
  console.log(`${arm}: a command where the computer was asked ${t.command[0]}/${t.command[1]} · an app's own step where an app was asked ${t.app[0]}/${t.app[1]} · steps that parse ${t.parsed[0]}/${t.parsed[1]} · no plan ${t.noPlan} · ${t.secs.toFixed(0)}s`);
}
console.log("The counts read one key per step. A shell step that parses can still be the wrong command: read the calls.");
console.log("The same request on the same build tends to come back the same, so one pass is one sample per request, not several.");
quit(0);
