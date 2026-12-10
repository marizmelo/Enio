import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Before the first import: config reads these once, and buildRegistry would
// otherwise connect the developer's own MCP servers.
const scratch = mkdtempSync(join(tmpdir(), "enio-teach-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
// Nothing here asks a model. An address nothing listens at, and no key of
// the developer's, so that a mistake fails instead of sending.
process.env.ENIO_BASE_URL = "http://127.0.0.1:9/v1";
for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"]) delete process.env[name];
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });

const { buildRegistry } = await import("./tools/index.js");
const { recordTurn } = await import("./memory/traces.js");
const { closeDb } = await import("./memory/db.js");
const { allSpecialists, toolsFor } = await import("./specialists.js");
const assets = await import("./assets.js");
const handoffs = await import("./handoffs.js");
const teach = await import("./teach.js");
const { handle } = await import("./routes/teach-routes.js");
const learning = await import("./memory/learning.js");

const registry = await buildRegistry();
const ws = () => process.env.ENIO_WORKSPACE!;

const QUESTION = "where is the retry limit set?";
const REPLY = "The retry limit is set in config.ts as maxRetries.";
// A prompt that holds the fence the file would open with: the fence has to
// grow past it, or the instructions close their own block.
const PROMPT = "You are the coder.\n~~~~\nUse search_code before you answer.";

const turnId = recordTurn({
  sessionId: "s-teach",
  question: QUESTION,
  reply: REPLY,
  specialist: "coder",
  systemPrompt: PROMPT,
  memoryBlock: "",
  startedAt: Date.now() - 2000,
  durationMs: 1500,
  iterations: 2,
  model: "qwen3-4b",
  steps: [
    { seq: 0, kind: "harness", name: "mood", args: "{}", output: "neutral", error: null, durationMs: 0 },
    { seq: 1, kind: "model", name: null, args: null, output: "", rawContent: "", error: null, durationMs: 400 },
    { seq: 2, kind: "tool", name: "read_file", args: '{"path":"config.ts"}', output: "Error: no file config.ts", error: null, durationMs: 5 },
    { seq: 3, kind: "model", name: null, args: null, output: REPLY, rawContent: REPLY, error: null, durationMs: 600 },
  ],
} as Parameters<typeof recordTurn>[0]);

let server: Server;
let base = "";
before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (!(await handle(req, res, url, { registry: () => registry }))) {
      res.writeHead(418);
      res.end("not owned");
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
after(async () => {
  await new Promise<void>((done) => server.close(() => done()));
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

/** A stand-in for the person's CLI agent: a script that prints one answer. */
function fakeAgent(answer: string): { bin: string; args: string[] } {
  const bin = join(scratch, `agent-${Math.random().toString(36).slice(2, 8)}.sh`);
  writeFileSync(bin, `#!/bin/sh\ncat > "${bin}.got"\ncat <<'TEACH_ANSWER'\n${answer}\nTEACH_ANSWER\n`);
  chmodSync(bin, 0o755);
  return { bin, args: [] };
}

async function settled(id: string) {
  for (let i = 0; i < 300; i++) {
    const run = handoffs.handoffRun(id);
    if (run && run.status !== "running") return run;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("run never settled");
}

const post = (body: unknown) => fetch(`${base}/teach`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

/** A reach written by hand, so a reading is held to the words and not to
 *  whichever tools this machine's registry happens to hold. */
const tool = (name: string) => ({ name, description: `${name} does its thing.`, parameters: { type: "object", properties: {} }, origin: "builtin" }) as never;
const REACH = { held: [tool("read_file"), tool("search_code"), tool("write_file")], elsewhere: { web_search: "researcher", send_email: "mail" } };
const STEPS: import("./teach.js").TeachStep[] = [
  { kind: "model", name: null, args: null, output: "", content: "", error: null },
  { kind: "tool", name: "read_file", args: "{}", output: "Error: no file", content: null, error: null },
  { kind: "model", name: null, args: null, output: REPLY, content: REPLY, error: null },
];
const read = (text: string, steps = STEPS) => teach.readTeaching(text, { who: "Claude", agent: "coder", reach: REACH, steps });

describe("the turn behind a reply", () => {
  test("is found by the conversation, the request and the reply", () => {
    const turn = teach.turnFor("s-teach", QUESTION, REPLY)!;
    assert.equal(turn.id, turnId);
    assert.equal(turn.agent, "coder");
    assert.equal(turn.systemPrompt, PROMPT);
    assert.deepEqual(turn.steps.map((s) => s.kind), ["harness", "model", "tool", "model"]);
  });

  test("a reply the window shows differently still finds the conversation's own turn", () => {
    assert.equal(teach.turnFor("s-teach", QUESTION, `${REPLY}\n\nA line the harness put under it.`)?.id, turnId);
  });

  test("another conversation's turn is never the fallback", () => {
    assert.equal(teach.turnFor("s-other", QUESTION, "something else"), null);
    assert.equal(teach.turnFor(null, QUESTION, "something else"), null);
    assert.equal(teach.turnFor("s-teach", "", REPLY), null);
  });
});

describe("the file that leaves", () => {
  const turn = teach.turnFor("s-teach", QUESTION, REPLY)!;
  const coder = toolsFor(allSpecialists().find((s) => s.name === "coder")!, registry);
  const text = teach.teachText(turn, coder, "it should have\nsearched first");

  test("holds the note, the instructions, the request, what was done and the reply", () => {
    assert.match(text, /^# Handoff: /);
    assert.match(text, /it should have searched first/);
    assert.ok(text.includes(PROMPT));
    assert.ok(text.includes(QUESTION));
    assert.match(text, /It called `read_file` with `\{"path":"config\.ts"\}`/);
    assert.ok(text.includes("Error: no file config.ts"));
    assert.ok(text.includes(REPLY));
    // A step that says nothing about the work is not sent.
    assert.doesNotMatch(text, /`mood`/);
  });

  test("lists the tools of the turn's agent and no other agent's", () => {
    for (const t of coder) assert.ok(text.includes(`- \`${t.name}\``), t.name);
    const others = registry.all.map((t) => t.name).filter((n) => !coder.some((t) => t.name === n));
    assert.ok(others.length > 0);
    for (const name of others) assert.ok(!text.includes(`- \`${name}\``), name);
  });

  test("the instructions cannot close their own block", () => {
    const opened = /## The assistant's instructions\n\n(~+)text\n/.exec(text)![1]!;
    assert.ok(opened.length > 4, opened);
    assert.ok(text.includes(`\n${opened}\n\n## The tools it could call`));
  });

  test("asks for the five parts the reading looks for, by the same words", () => {
    const form = text.slice(text.indexOf("## Your answer"));
    for (const part of teach.PARTS) assert.match(form, new RegExp(`^${part}: `, "m"));
  });

  test("with no note it says so, and a note is one clipped line", () => {
    assert.match(teach.teachText(turn, coder, "  "), /## What the person said was wrong\n\nThey did not say\./);
    const long = teach.teachText(turn, coder, "x".repeat(5000));
    assert.ok(!long.includes("x".repeat(1001)));
  });

  test("is written as an asset of its own, named for its turn", () => {
    const file = teach.writeTeachFile(turn, registry, "wrong file");
    assert.match(file.path, teach.TEACH_FILE);
    assert.equal(Number(teach.TEACH_FILE.exec(file.path)![2]), turnId);
    assert.ok(file.path.startsWith(`${assets.ASSETS_DIR}/`), file.path);
    assert.equal(readFileSync(join(ws(), file.path), "utf8"), teach.teachText(turn, coder, "wrong file"));
    const origin = JSON.parse(readFileSync(join(ws(), dirname(file.path), ".asset.json"), "utf8")) as { request: string; conversationId: string; agents: string[] };
    assert.equal(origin.request, `Teach: ${QUESTION}`);
    assert.equal(origin.conversationId, "s-teach");
    assert.deepEqual(origin.agents, ["coder"]);
  });

  test("a turn writing files at the same moment keeps its own folder", () => {
    // The scope is one variable for the process. A press under one reply
    // must not move where another conversation's turn puts its next file.
    assets.enterAssetTurn({ request: "make a report", source: "chat", conversationId: "s-busy", agent: "writer" });
    try {
      const one = assets.placeNewFile("report.md");
      const file = teach.writeTeachFile(turn, registry, "");
      const two = assets.placeNewFile("notes.md");
      assert.equal(dirname(one), dirname(two));
      assert.notEqual(dirname(join(ws(), file.path)), dirname(one));
      const origin = JSON.parse(readFileSync(join(dirname(one), ".asset.json"), "utf8")) as { request: string };
      assert.equal(origin.request, "make a report");
    } finally {
      assets.leaveAssetTurn();
    }
  });
});

describe("who holds which tool", () => {
  test("an agent's own tools are held, and every other tool names an agent that has it", () => {
    const reach = teach.reachOf("coder", registry);
    const mine = reach.held.map((t) => t.name);
    assert.ok(mine.includes("read_file") && mine.includes("run_command"));
    assert.ok(Object.keys(reach.elsewhere).length > 0);
    for (const [name, agent] of Object.entries(reach.elsewhere)) {
      assert.ok(!mine.includes(name), name);
      assert.ok(toolsFor(allSpecialists().find((s) => s.name === agent)!, registry).some((t) => t.name === name), `${agent} holds ${name}`);
    }
  });

  test("a turn recorded with routing off was shown every tool", () => {
    const reach = teach.reachOf("single", registry);
    assert.equal(reach.held.length, registry.all.length);
    assert.deepEqual(Object.keys(reach.elsewhere), []);
  });
});

describe("what the answer says about the turn", () => {
  const answer = (parts: Record<string, string>) => Object.entries(parts).map(([k, v]) => `${k}: ${v}`).join("\n");

  test("the same tools and a tool this agent holds: the model's, and the reply can be kept", () => {
    const out = read(answer({ ENOUGH: "yes", MISSING: "nothing", FIRST: 'search_code {"query": "maxRetries"}', ANSWER: "Search for maxRetries, then say where it is set.", LESSON: "Search the code before you name a file." }));
    assert.equal(out.verdict, "model");
    assert.deepEqual(out.first, { name: "search_code", args: '{"query": "maxRetries"}' });
    assert.match(out.line, /^Given the same instructions and tools, Claude would have called search_code first\. .* this one is the model's\.$/);
    assert.equal(out.canSaveExample, true);
    assert.equal(out.lesson, "Search the code before you name a file.");
    assert.equal(out.missing, "");
    // Nothing in the trace shows what search_code returns, and the reply
    // was written without it.
    assert.match(out.caution, /without seeing what search_code returns/);
  });

  test("starting the way Enio's model did is said, and needs no caution", () => {
    const out = read(answer({ ENOUGH: "yes", MISSING: "nothing", FIRST: "read_file {\"path\": \"config.ts\"}", ANSWER: "There is no config.ts here, so say that.", LESSON: "none" }));
    assert.equal(out.verdict, "model");
    assert.match(out.line, /would have called read_file first, which is how Enio's model started too/);
    assert.equal(out.caution, "");
    assert.equal(out.lesson, "");
  });

  test("no call at all is still the model's", () => {
    const out = read(answer({ ENOUGH: "Yes.", MISSING: "Nothing.", FIRST: "none", ANSWER: "It is in config.ts.", LESSON: "none." }));
    assert.equal(out.verdict, "model");
    assert.equal(out.first, null);
    assert.match(out.line, /would have replied without calling a tool/);
  });

  test("a tool another agent holds: the request went to the wrong agent, and no example is offered", () => {
    const out = read(answer({ ENOUGH: "yes", MISSING: "nothing", FIRST: 'web_search {"query": "x"}', ANSWER: "Look it up.", LESSON: "none" }));
    assert.equal(out.verdict, "routing");
    assert.match(out.line, /reached for web_search, which the researcher agent has and the coder agent does not/);
    assert.match(out.remedy, /Ask again starting with @researcher/);
    assert.equal(out.canSaveExample, false);
  });

  test("a tool nobody holds: something Enio cannot do, whatever the answer said was enough", () => {
    for (const enough of ["yes", "no"]) {
      const out = read(answer({ ENOUGH: enough, MISSING: "a database tool", FIRST: 'query_database {"sql": "select 1"}', ANSWER: "Run the query.", LESSON: "none" }));
      assert.equal(out.verdict, "enio_tool", enough);
      assert.match(out.line, /reached for query_database, which no agent of Enio's has/);
      assert.equal(out.canSaveExample, false);
    }
  });

  test("a name every object answers to is not a tool somebody holds", () => {
    const out = read(answer({ ENOUGH: "yes", MISSING: "nothing", FIRST: 'constructor {"a": 1}', ANSWER: "x y z w v", LESSON: "none" }));
    assert.equal(out.verdict, "enio_tool");
  });

  test("not enough to do it right: Enio's, in the bigger model's own words, and nothing to keep", () => {
    const out = read(answer({ ENOUGH: "no", MISSING: "the instructions never say which folder the project is in", FIRST: "none", ANSWER: "Ask which folder.", LESSON: "none" }));
    assert.equal(out.verdict, "enio_missing");
    assert.match(out.line, /^Claude said what this turn was given was not enough: the instructions never say which folder the project is in\. That is Enio's to change, not the model's\.$/);
    assert.equal(out.canSaveExample, false);
  });

  test("a sentence under FIRST names no tool, and a known tool is found wherever it stands", () => {
    assert.equal(read(answer({ ENOUGH: "yes", MISSING: "nothing", FIRST: "I would look around the project first.", ANSWER: "Look first.", LESSON: "none" })).first, null);
    assert.equal(read(answer({ ENOUGH: "yes", MISSING: "nothing", FIRST: "I would call `search_code` with the word.", ANSWER: "Look first.", LESSON: "none" })).first?.name, "search_code");
    // A held tool's name inside a longer one is not that tool.
    assert.equal(read(answer({ ENOUGH: "yes", MISSING: "nothing", FIRST: "read_file_lines {}", ANSWER: "Look first.", LESSON: "none" })).first?.name, "read_file_lines");
  });

  test("labels written in bold or as a list are read, and the answer runs to the next label", () => {
    const out = read("Here is my take.\n\n**ENOUGH:** yes\n- MISSING: nothing\n**FIRST:** none\n**ANSWER:**\nLine one.\n\nLine two: with a colon.\n**LESSON:** Say where you looked.");
    assert.equal(out.verdict, "model");
    assert.equal(out.answer, "Line one.\n\nLine two: with a colon.");
    assert.equal(out.lesson, "Say where you looked.");
  });

  test("an answer in no form is read as nothing", () => {
    const out = read("I think the assistant did fine, honestly. Enough: maybe.");
    assert.equal(out.verdict, null);
    assert.equal(out.canSaveExample, false);
    assert.match(out.line, /not in the form that was asked for/);
  });

  test("a reply with no word on whether it was enough gives no verdict, and can still be kept", () => {
    const out = read("ANSWER: It is set in config.ts.\nLESSON: none");
    assert.equal(out.verdict, null);
    assert.match(out.line, /did not say whether what the turn was given was enough/);
    assert.equal(out.canSaveExample, true);
  });

  test("a reply longer than an example may be is said to be, and is left for the person to shorten", () => {
    const out = read(answer({ ENOUGH: "yes", MISSING: "nothing", FIRST: "none", ANSWER: "word ".repeat(600), LESSON: "none" }));
    assert.equal(out.verdict, "model");
    assert.match(out.remedy, /longer than an example may be \(2000 characters\)/);
  });
});

describe("the routes", () => {
  test("a reply with a record gets a file, and nothing is sent to anyone", async () => {
    const res = await post({ sessionId: "s-teach", question: QUESTION, reply: REPLY, note: "wrong place" });
    assert.equal(res.status, 200);
    const file = (await res.json()) as { path: string; turnId: number; agent: string };
    assert.match(file.path, teach.TEACH_FILE);
    assert.equal(file.turnId, turnId);
    assert.ok(existsSync(join(ws(), file.path)));
    assert.deepEqual(handoffs.listHandoffRuns(), []);
  });

  test("a reply with no record, and a body that cannot be read, are refused", async () => {
    const none = await post({ sessionId: "s-teach", question: "never asked", reply: "never said" });
    assert.equal(none.status, 409);
    assert.match(((await none.json()) as { error: { message: string } }).error.message, /no record of how that reply was made/);
    assert.equal((await post("{not json")).status, 400);
  });

  test("the answer to a run on the file is read against the file's own turn", async () => {
    const file = (await (await post({ sessionId: "s-teach", question: QUESTION, reply: REPLY, note: "" })).json()) as { path: string };
    const agent = fakeAgent('ENOUGH: yes\nMISSING: nothing\nFIRST: search_code {"query": "retry"}\nANSWER: Search for the retry limit and say where it is set.\nLESSON: Search before you name a file.');
    const run = handoffs.startHandoffRun(file.path, "claude", { resolve: () => agent });
    const done = await settled(run.id);
    assert.equal(done.status, "done", done.error);
    // What the agent was handed is the file, byte for byte.
    assert.equal(readFileSync(`${agent.bin}.got`, "utf8"), readFileSync(join(ws(), file.path), "utf8"));

    const res = await fetch(`${base}/teach/${run.id}`);
    assert.equal(res.status, 200);
    const out = (await res.json()) as { verdict: string; who: string; turnId: number; question: string; line: string; answer: string; file: string };
    assert.equal(out.verdict, "model");
    assert.equal(out.who, "Claude");
    assert.equal(out.turnId, turnId);
    assert.equal(out.question, QUESTION);
    assert.equal(out.file, done.answerFile);
    assert.equal(out.answer, "Search for the retry limit and say where it is set.");

    // Reading keeps nothing: an example exists only after its own press.
    assert.deepEqual(learning.listExemplars(), []);
  });

  test("an answer to some other hand-off, and a run nobody started, are not read", async () => {
    writeFileSync(join(ws(), "handoff-quarterly-memo.md"), "# Handoff: memo\n\nThe task.");
    const run = handoffs.startHandoffRun("handoff-quarterly-memo.md", "claude", { resolve: () => fakeAgent("ENOUGH: yes\nANSWER: fine then") });
    await settled(run.id);
    assert.equal((await fetch(`${base}/teach/${run.id}`)).status, 409);
    assert.equal((await fetch(`${base}/teach/no-such-run`)).status, 404);
  });
});

describe("teaching sends nothing by itself", () => {
  const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name));
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) files.push(relative(SRC, join(dir, entry.name)).split("\\").join("/"));
    }
  };
  walk(SRC);
  const source = (file: string): string => readFileSync(join(SRC, file), "utf8");

  test("the sources were found", () => {
    // This suite runs from the build folder; an empty walk would pass everything below.
    assert.ok(files.length > 100, `${files.length} files under ${SRC}`);
    for (const known of ["teach.ts", "routes/teach-routes.ts", "handoffs.ts", "cloud.ts", "agent.ts"]) assert.ok(files.includes(known), known);
  });

  test("neither file names a way to send, a model to ask, or a place to keep", () => {
    // By the bare word, a comment included. The file leaves by the hand-off
    // a person presses, and what is kept is kept by its own route.
    const words = /\b(?:askProvider|sendToCloud|callApi|startHandoffRun|fetch|addExemplar|addPreference|rememberFact|spawn)\b/;
    for (const file of ["teach.ts", "routes/teach-routes.ts"]) {
      const hit = words.exec(source(file));
      assert.ok(!hit, `${file} names ${hit?.[0]}`);
      assert.doesNotMatch(source(file), /["'`]\.{1,2}\/(?:\.\.\/)?(?:cloud|model|agent)\.js["'`]/, file);
    }
  });

  test("only the routes reach it: no tool, turn, automation or schedule", () => {
    const naming = files.filter((file) => /["'`][./]+\/?teach\.js["'`]/.test(source(file))).sort();
    assert.deepEqual(naming, ["routes/teach-routes.ts"]);
    assert.deepEqual(files.filter((file) => /teach-routes\.js/.test(source(file))).sort(), ["routes/index.ts"]);
  });
});
