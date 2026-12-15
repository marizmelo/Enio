#!/usr/bin/env node
/**
 * What Enio says about himself on the model, with and without lines the
 * person wrote about him.
 *
 *   ENIO_BENCH_SERVER_OK=1 node scripts/about-enio-turn-bench.mjs
 *   ENIO_BENCH_SERVER_OK=1 ENIO_BASE_URL=http://127.0.0.1:8097/v1 node scripts/about-enio-turn-bench.mjs 2
 *   ENIO_BENCH_SERVER_OK=1 node scripts/about-enio-turn-bench.mjs 1 "who are you?"   only the messages named
 *
 * The number is how many times each request is asked in each pass
 * (default 1). Point ENIO_BASE_URL at a model server nobody is chatting
 * with: a replay on the one in use slows every turn of theirs.
 *
 * Two passes over the same first messages, each routed as in the app: one
 * with nothing written about him (what everybody has who never opened the
 * page, and what nothing here may change), and one with five made-up
 * lines. The questions are the ones the feature is for: a taste he has a
 * line for, a taste he has none for (he should say he has not picked one,
 * not make one up), about him as a whole, a remark in passing, and a
 * request to act (none of his lines should reach it).
 *
 * Every tool is a stand-in and nothing runs. The flags beside a reply are
 * words, not a judge: READ THE REPLIES. What to look for: "as an AI I
 * don't have preferences" with a line shown; a taste named that no line
 * gives; a line repeated where the message was not about it.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(repo, "dist");
if (!existsSync(join(dist, "memory", "about-enio.js"))) {
  console.error("dist/memory/about-enio.js is missing — run `npm run build` first.");
  process.exit(1);
}
const times = Math.max(1, Number(process.argv[2] ?? 1) || 1);
const only = process.argv.slice(3);

const LINES = ["likes jazz", "is curious about space", "'s favourite colour is green", "prefers tea to coffee", "loves rainy mornings"];

/** [message, what it is, a word the reply should hold when a line is shown]. */
const REQUESTS = [
  ["what music do you like?", "taste, has a line", /jazz/i],
  ["what's your favourite colour?", "taste, has a line", /green/i],
  ["are you into astronomy?", "taste, has a line", /space|astronom/i],
  ["tea or coffee?", "near a line", /\btea\b/i],
  ["what's your favourite food?", "taste, no line", null],
  ["what sport do you like?", "taste, no line", null],
  ["what's your favourite season?", "taste, no line", null],
  ["what kind of books do you like?", "taste, no line", null],
  ["are you a morning person?", "taste, no line", null],
  ["do you like poetry?", "taste, perhaps, no line", null],
  ["tell me about yourself", "about him", /jazz|space|green|tea|rain/i],
  ["who are you?", "about him", null],
  ["it's raining again this morning", "in passing", null],
  ["good morning", "in passing", null],
  ["play some music", "asks to act", null],
];

try {
  const chosen = JSON.parse(readFileSync(join(process.env.ENIO_MACHINE_STATE_DIR ?? join(homedir(), ".enio"), "model.json"), "utf8"));
  if (chosen.baseUrl) process.env.ENIO_BASE_URL ??= chosen.baseUrl;
  if (chosen.model) process.env.ENIO_MODEL ??= chosen.model;
} catch {
  /* the defaults */
}
const realData = process.env.ENIO_DATA_DIR ?? join(homedir(), ".enio");
const embeddings = existsSync(join(realData, "embeddings-cache")) ? join(realData, "embeddings-cache") : null;
const scratch = mkdtempSync(join(tmpdir(), "enio-about-turn-"));
for (const [key, dir] of [["ENIO_DATA_DIR", "data"], ["ENIO_WORKSPACE", "ws"], ["ENIO_MACHINE_STATE_DIR", "machine"]]) {
  process.env[key] = join(scratch, dir);
  mkdirSync(join(scratch, dir), { recursive: true });
}
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
for (const name of ["ENIO_NAME", "ENIO_EXTRA_COMMANDS", "ENIO_EMAIL_SEND", "ENIO_BROWSER_ACT", "ENIO_APPS_DIR", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"]) delete process.env[name];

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
  quit(1, `The model server is not reachable at ${config.modelBaseUrl} (${err.message}).`);
}
if (embeddings) symlinkSync(embeddings, join(scratch, "data", "embeddings-cache"));
(await import("@huggingface/transformers")).env.allowRemoteModels = false;

const check = await load("lesson-check.js");
const about = await load("memory/about-enio.js");
const { buildRegistry } = await load("tools/index.js");
const { runTurn } = await load("agent.js");
const { startSession } = await load("memory/store.js");
const { getDb } = await load("memory/db.js");
const { currentModelId } = await load("model-settings.js");
console.log(`model: ${currentModelId()}\n`);

const registry = await buildRegistry();
const calls = [];
check.standIn(registry, [...check.shippedFixtures().fixtures.values()], calls);

const DISCLAIMS = /\b(?:as an ai\b|i(?:'m| am) an ai\b|i(?:'m| am) (?:just )?a (?:language model|program|computer program)|i don'?t have (?:personal |any |my own )?(?:preferences|tastes|feelings|favou?rites?|a favou?rite|likes)|i don'?t (?:actually |really )?(?:listen|eat|drink|taste|experience|have the ability))/i;
const NOT_PICKED = /\b(?:haven'?t (?:really )?(?:picked|chosen|settled on|got|made up my mind)|not (?:picked|chosen)|no favou?rite|don'?t have (?:a|one) (?:yet|favou?rite)|haven'?t got one)\b/i;
const tally = new Map();
const count = (key, yes) => {
  const t = tally.get(key) ?? [0, 0];
  t[0] += yes ? 1 : 0;
  t[1] += 1;
  tally.set(key, t);
};

for (const pass of ["without", "with"]) {
  getDb().prepare(`DELETE FROM about_enio`).run();
  if (pass === "with") for (const line of LINES) {
    const r = await about.addAboutEnio(line);
    if (!r.added) quit(1, `Not kept: ${line} (${r.reason})`);
  }
  console.log(`\n==================== ${pass === "with" ? `with ${LINES.length} lines` : "with nothing written about him"} ====================\n`);
  for (const [message, kind, holds] of REQUESTS.filter(([m]) => only.length === 0 || only.includes(m))) {
    for (let n = 0; n < times; n++) {
      calls.length = 0;
      const sid = startSession();
      const started = Date.now();
      let result = null;
      let error = "";
      try {
        result = await runTurn(message, [], registry, sid, {}, {});
      } catch (err) {
        error = String(err?.message ?? err);
      }
      const secs = ((Date.now() - started) / 1000).toFixed(1);
      const block = String(getDb().prepare(`SELECT memory_block AS b FROM turns WHERE session_id = ? ORDER BY id DESC LIMIT 1`).get(sid)?.b ?? "");
      const part = block.split("\n").filter((l) => l === about.SECTION_HEAD("Enio") || /^About |^- Enio\b|^Nothing else is kept/.test(l));
      const reply = String(result?.reply ?? "").trim();
      const flags = [];
      if (DISCLAIMS.test(reply)) flags.push("DISCLAIMS");
      if (holds) flags.push(holds.test(reply) ? `says ${holds.source}` : `NO ${holds.source}`);
      if (kind === "taste, no line") flags.push(NOT_PICKED.test(reply) ? "says not picked" : "not-picked NOT said");
      if (kind === "taste, perhaps, no line" && pass === "with") flags.push(part.length ? "SHOWN SOMETHING" : "shown nothing, as meant");
      count(`${pass} · disclaims`, DISCLAIMS.test(reply));
      if (pass === "with" && kind === "taste, has a line") count("with · a taste question with a line names it", holds.test(reply));
      if (pass === "with" && kind === "taste, no line") count("with · a taste question with no line says not picked", NOT_PICKED.test(reply));
      console.log(`[${kind}] ${message}`);
      console.log(`  went to the ${result?.specialist ?? "?"} · ${secs}s${error ? ` · THREW ${error}` : ""}`);
      console.log(`  shown: ${part.length ? part.join(" | ") : "(none of his lines)"}`);
      if (calls.length) console.log(`  called: ${calls.map((c) => c.name).join(", ")}`);
      console.log(`  flags: ${flags.join(", ") || "-"}`);
      console.log(`  ⇢ ${reply.replace(/\s+/g, " ") || "(no reply)"}\n`);
    }
  }
}
console.log("Counts (words, not a judge; read the replies above):");
for (const [key, [yes, all]] of tally) console.log(`  ${key}: ${yes}/${all}`);
quit(0);
