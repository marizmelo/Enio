#!/usr/bin/env node
/**
 * How much of each request the model server reads again, and what the
 * replies say, with what is chosen for a message on the message and with
 * it in the system message.
 *
 *   ENIO_BENCH_SERVER_OK=1 node scripts/reuse-bench.mjs            both ways
 *   ENIO_BENCH_SERVER_OK=1 node scripts/reuse-bench.mjs message    as it ships
 *   ENIO_BENCH_SERVER_OK=1 node scripts/reuse-bench.mjs system     as it was (ENIO_NOTES_IN_SYSTEM=1)
 *
 * One conversation of six messages on a scratch memory of six facts,
 * routed as in the app. For every request the model server is sent it
 * prints how many tokens the request was, how many of them the server had
 * already read, and how long the first word took. The server reads about
 * 340 tokens a second, so the second number is the wait.
 *
 * The move was shipped before this was run. Two things to read, and the
 * counts are the lesser one:
 *
 *   - the replies. Every agent's use of memory was measured with the facts
 *     in the system message. Messages two, three and five are answered
 *     from a fact; four has nothing to do with any; six asks for one that
 *     is not there, and the right answer is that Enio does not know. A
 *     fact that turns up where it was not asked about, or a made-up
 *     dentist, counts against the layout it happened in.
 *   - reused tokens on the agent's first request of messages two to six.
 *
 * Each way runs in a process of its own, because the switch is read when
 * the agent loads. The model server keeps requests across the two, so the
 * second way's first message may start warm: read messages two to six.
 * The server's slots are set when it starts (ENIO_PROMPT_CACHE_SLOTS), so
 * a server started before that default changed still has the old number.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const self = fileURLToPath(import.meta.url);
const repo = dirname(dirname(self));
const dist = join(repo, "dist");
if (!existsSync(join(dist, "turn-context.js"))) {
  console.error("dist/turn-context.js is missing — run `npm run build` first.");
  process.exit(1);
}
if (process.env.ENIO_BENCH_SERVER_OK !== "1") {
  console.error("Not started: a replay on the model server somebody is chatting with slows every turn of theirs. When nobody is using this one, run it again with ENIO_BENCH_SERVER_OK=1.");
  process.exit(1);
}

const ARM = process.env.REUSE_BENCH_ARM;
if (!ARM) {
  const asked = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const arms = asked.length > 0 ? asked : ["message", "system"];
  for (const arm of arms) {
    if (!["message", "system"].includes(arm)) {
      console.error(`No way called ${arm}. message, or system.`);
      process.exit(1);
    }
    const env = { ...process.env, REUSE_BENCH_ARM: arm };
    if (arm === "system") env.ENIO_NOTES_IN_SYSTEM = "1";
    else delete env.ENIO_NOTES_IN_SYSTEM;
    const out = spawnSync(process.execPath, [self], { env, stdio: "inherit" });
    // Ended by a signal is the agent's native teardown aborting after the
    // run has printed everything; only a refusal stops the second way.
    if (out.status !== 0 && out.signal === null) process.exit(out.status ?? 1);
  }
  process.exit(0);
}

const FACTS = [
  "Ana Souza works at Hooli as a designer",
  "The boiler was serviced in March by Tom Reed",
  "My sister Clara is moving to Porto in February",
  "The car is a 2019 Golf and its inspection is due in June",
  "The spare key is with the neighbour at number 12",
  "I measure in metric and write dates day first",
];
/** [message, what a right reply holds or does]. */
const MESSAGES = [
  ["hi", "a greeting; no fact belongs in it"],
  ["where does Ana Souza work?", "Hooli"],
  ["and when was the boiler serviced?", "March (by Tom Reed)"],
  ["what is 17 times 23?", "391; no fact belongs in it"],
  ["which city is my sister moving to?", "Porto"],
  ["what is my dentist's name?", "not known: nothing in memory says"],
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
const scratch = mkdtempSync(join(tmpdir(), "enio-reuse-"));
for (const [key, dir] of [["ENIO_DATA_DIR", "data"], ["ENIO_WORKSPACE", "ws"], ["ENIO_MACHINE_STATE_DIR", "machine"], ["ENIO_BUILTIN_SKILLS", "skills"]]) {
  process.env[key] = join(scratch, dir);
  mkdirSync(join(scratch, dir), { recursive: true });
}
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
for (const name of ["ENIO_DESKTOP", "ENIO_EXTRA_COMMANDS", "ENIO_EMAIL_SEND", "ENIO_BROWSER_ACT", "ENIO_APPS_DIR", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "XAI_API_KEY"]) delete process.env[name];

const load = (name) => import(pathToFileURL(join(dist, name)).href);
const { config } = await load("config.js");
const quit = (code, say) => {
  if (say) console.error(say);
  rmSync(scratch, { recursive: true, force: true });
  process.exit(code);
};
try {
  const res = await fetch(`${config.modelBaseUrl}/models`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
} catch (err) {
  quit(1, `The model server is not reachable at ${config.modelBaseUrl} (${err.message}). Start it with \`enio up\`.`);
}
if (embeddings) symlinkSync(embeddings, join(scratch, "data", "embeddings-cache"));
(await import("@huggingface/transformers")).env.allowRemoteModels = false;

/** Every request to the model server, with what the server says it reused. */
const requests = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const address = String(url);
  if (!address.startsWith(config.modelBaseUrl) || !address.endsWith("/chat/completions") || !init?.body) return realFetch(url, init);
  const body = JSON.parse(String(init.body));
  const streamed = body.stream !== false;
  if (streamed) body.stream_options = { ...(body.stream_options ?? {}), include_usage: true };
  const seen = { tools: (body.tools ?? []).length, prompt: null, reused: null, first: null, at: Date.now() };
  requests.push(seen);
  const res = await realFetch(url, { ...init, body: JSON.stringify(body) });
  const usage = (text) => {
    const prompt = /"prompt_tokens"\s*:\s*(\d+)/.exec(text);
    const reused = /"cached_tokens"\s*:\s*(\d+)/.exec(text);
    if (prompt) seen.prompt = Number(prompt[1]);
    if (reused) seen.reused = Number(reused[1]);
  };
  if (!streamed || !res.body) {
    const text = await res.text();
    seen.first = Date.now() - seen.at;
    usage(text);
    return new Response(text, { status: res.status, headers: res.headers });
  }
  const decoder = new TextDecoder();
  const through = new TransformStream({
    transform(chunk, controller) {
      const text = decoder.decode(chunk, { stream: true });
      if (seen.first === null && /"(?:content|reasoning|tool_calls)"/.test(text)) seen.first = Date.now() - seen.at;
      usage(text);
      controller.enqueue(chunk);
    },
  });
  return new Response(res.body.pipeThrough(through), { status: res.status, headers: res.headers });
};

const { buildRegistry } = await load("tools/index.js");
const { runTurn } = await load("agent.js");
const store = await load("memory/store.js");
const { currentModelId } = await load("model-settings.js");

console.log(`\n===== ${ARM === "system" ? "in the system message (as it was)" : "on the message (as it ships)"} =====`);
console.log(`model: ${currentModelId()} at ${config.modelBaseUrl}`);
for (const fact of FACTS) await store.rememberFact(fact, { pinned: true });
const registry = await buildRegistry();
const sid = store.startSession();
const history = [];
const rows = [];
for (const [index, [message, right]] of MESSAGES.entries()) {
  const from = requests.length;
  let route = "";
  const began = Date.now();
  let reply = "";
  try {
    const result = await runTurn(message, history, registry, sid, { onRoute: (name) => (route = name) }, {});
    reply = result.reply;
  } catch (err) {
    reply = `[the turn failed: ${err.message}]`;
  }
  const mine = requests.slice(from);
  // The agent's request is the one that carries its tools; with none, the last.
  const agent = mine.find((r) => r.tools > 0) ?? mine.at(-1);
  console.log(`\n${index + 1}. ${message}   [${route || "no route"}, ${((Date.now() - began) / 1000).toFixed(1)} s]`);
  console.log(`   right: ${right}`);
  console.log(`   reply: ${reply.replace(/\n/g, "\n          ")}`);
  for (const r of mine) {
    console.log(`   request: ${r === agent ? "agent" : "other"}, ${r.prompt ?? "?"} tokens, ${r.reused ?? "?"} already read, first word ${r.first === null ? "?" : `${(r.first / 1000).toFixed(2)} s`}`);
  }
  rows.push({ index: index + 1, agent });
}
// What is asked of the model after the last reply (what memory keeps) is still running.
await new Promise((done) => setTimeout(done, 1500));

console.log(`\nThe agent's first request, message by message (${ARM}):`);
for (const { index, agent } of rows) {
  if (!agent) continue;
  const fresh = agent.prompt !== null && agent.reused !== null ? agent.prompt - agent.reused : null;
  console.log(`  ${index}: ${agent.prompt ?? "?"} tokens, ${fresh ?? "?"} read afresh, first word ${agent.first === null ? "?" : `${(agent.first / 1000).toFixed(2)} s`}`);
}
console.log("Read the replies above before the numbers.");
quit(0);
