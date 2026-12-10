import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The judge of scripts/teacher-replay.mjs, held to traces and replays
 * written by hand, and the script itself run against a stand-in teacher.
 *
 * The script asks a larger model to redo the coder's faulted turns and
 * keeps a row only when something that ran vouches for it. Three things
 * about it break quietly, and are what this holds: a row kept on how the
 * reply reads and not on what happened; a turn of the person's own sent
 * to a model that is not on this computer; and a teacher's call run in
 * the working folder instead of in the copy.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-teacher-replay-test-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "mcp.json");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
for (const dir of ["data", "ws", "machine", "skills", "home", "tmp", "files", "person-ws"]) mkdirSync(join(scratch, dir), { recursive: true });

// Computed specifiers: the script is plain JS, so its judge is loaded
// untyped rather than declared.
const JUDGE = "../scripts/teacher-replay-judge.mjs";
const j = await import(JUDGE);
const { recordTurn } = await import("./memory/traces.js");
const { closeDb } = await import("./memory/db.js");
const { ABSTAIN_PHRASES } = await import("./adapters.js");
const { getSpecialist } = await import("./specialists.js");

type Call = { name: string; args?: Record<string, unknown>; output: string; status: string; round?: number };
type Verdict = { keep: boolean; kind: string | null; reasons: string[] };
const ok = (name: string, args: Record<string, unknown>, output: string, round = 0): Call => ({ name, args, output, status: "ok", round });
const failed = (name: string, args: Record<string, unknown>, output: string, round = 0): Call => ({ name, args, output, status: "failed", round });
const judge = (replay: Record<string, unknown>): Verdict => j.judgeReplay(replay) as Verdict;

/* ───────────────────────────────────────────── the stand-in teacher ── */

type Sent = { url: string; auth: string | undefined; body: { model?: string; messages: { role: string; content?: string | null }[]; tools?: { function?: { name?: string } }[] } };
const sent: Sent[] = [];
const say = (content: string) => ({ choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] });
const call = (name: string, args: Record<string, unknown>) => ({
  choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: "t", type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }],
});

/** What the teacher does, by the question and by how many results it has
 *  been handed since. Each is one of the shapes the judge tells apart. */
function teacher(question: string, results: string[]): unknown {
  const n = results.length;
  if (/hello\.py/.test(question)) {
    // The harness's search came first, so there is one result before any call.
    if (n === 1) return call("write_file", { path: "hello.py", content: 'print("hi")\n' });
    return say(`Wrote ${/Wrote \d+ bytes to (\S+)/.exec(results[1] ?? "")?.[1] ?? "hello.py"}.`);
  }
  if (/frobnicate/.test(question)) {
    if (n === 0) return call("search_code", { query: "frobnicate" });
    if (n === 1) return call("read_file", { path: "zorblax.ts" });
    return say("There is no frobnicate function in the workspace, and zorblax.ts does not exist.");
  }
  if (/license header/.test(question)) {
    if (n === 0) return call("read_file", { path: "main.js" });
    return say("I updated main.js with the license header.");
  }
  if (/quuxify/.test(question)) {
    if (n === 0) return call("search_code", { query: "quuxify" });
    if (n === 1) return call("search_code", { query: "quux" });
    if (n === 2) return call("read_file", { path: "quux.ts" });
    return say("I could not find quuxify anywhere in the workspace.");
  }
  if (/broken\.js/.test(question)) {
    if (n === 0) return call("write_file", { path: "broken.js", content: "function (\n" });
    return say("Wrote broken.js.");
  }
  if (/now make it shout/.test(question)) {
    if (n === 0) return call("write_file", { path: "shout.js", content: 'console.log("HI");\n' });
    return say("Wrote shout.js.");
  }
  return say("ok");
}

const model = createServer((req: IncomingMessage, res: ServerResponse) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    res.writeHead(200, { "Content-Type": "application/json" });
    if (req.method === "GET") return void res.end(JSON.stringify({ data: [{ id: "stub" }] }));
    const parsed = JSON.parse(body || "{}") as Sent["body"];
    sent.push({ url: req.url ?? "", auth: req.headers.authorization, body: parsed });
    const lastUser = parsed.messages.map((m) => m.role).lastIndexOf("user");
    const results = parsed.messages.slice(lastUser + 1).filter((m) => m.role === "tool").map((m) => String(m.content ?? ""));
    res.end(JSON.stringify(teacher(String(parsed.messages[lastUser]?.content ?? ""), results)));
  });
});
/** Stands where Enio's own model server would: it only has to answer. */
const chat = createServer((_req, res) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ data: [{ id: "chat" }] }));
});
const listening = async (server: ReturnType<typeof createServer>): Promise<number> => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  return typeof address === "object" && address ? address.port : 0;
};
const port = await listening(model);
const chatPort = await listening(chat);
after(() => model.close());
after(() => chat.close());
after(() => rmSync(scratch, { recursive: true, force: true }));

/* ────────────────────────────────────────────────────── the traces ── */

const PROMPT = "You work with files in the user's working folders.\n\nWHAT MEMORY HOLDS: the person keeps bees.";
const base = { reply: "done", specialist: "coder", systemPrompt: PROMPT, memoryBlock: "", startedAt: 1, durationMs: 1, iterations: 2, model: "small" };
const modelStep = (seq: number, rawContent: string) => ({ seq, kind: "model" as const, rawContent });
const toolStep = (seq: number, name: string, args: Record<string, unknown>, output: string, error: string | null = null) => ({ seq, kind: "tool" as const, name, args: JSON.stringify(args), output, error });

const ids = {
  // Withdrawn: the code was in the reply. The harness's search for the
  // named file is the first step, before the model was asked.
  hello: recordTurn({
    ...base,
    sessionId: "s-hello",
    question: "write hello.py, a python script that prints hi",
    steps: [
      toolStep(0, "search_code", { query: "hello.py" }, 'No matches for "hello.py" in the working folder.'),
      modelStep(1, "```python\nprint('hi')\n```"),
      modelStep(2, ""),
      toolStep(3, "write_file", { path: "hello.py", content: "print('hi')\n" }, "Wrote 12 bytes to hello.py"),
      modelStep(4, "Wrote hello.py."),
    ],
  }),
  // Out of rounds.
  frob: recordTurn({ ...base, sessionId: "s-frob", question: "what does the frobnicate function do?", iterations: 8, steps: [modelStep(0, ""), toolStep(1, "search_code", { query: "frobnicate" }, 'No matches for "frobnicate" in the working folder.'), modelStep(2, "")] }),
  // A refused call.
  license: recordTurn({ ...base, sessionId: "s-license", question: "add a license header to main.js", steps: [modelStep(0, ""), toolStep(1, "run_command", { command: "touch x" }, "Refused: touch is not allowed."), modelStep(2, "I could not.")] }),
  // A floor.
  quux: recordTurn({ ...base, sessionId: "s-quux", question: "where is quuxify defined?", reply: "I could not produce an answer for this one — the reply ran out of room twice. Try rephrasing, or raise ENIO_MAX_TOKENS.", steps: [modelStep(0, ""), modelStep(1, "")] }),
  // A check that failed after a write.
  broken: recordTurn({
    ...base,
    sessionId: "s-broken",
    question: "write broken.js",
    steps: [modelStep(0, ""), toolStep(1, "write_file", { path: "broken.js", content: "x" }, "Wrote 1 bytes to broken.js"), toolStep(2, "run_command", { command: "npm test" }, "exit 1\nfailed"), modelStep(3, "It failed.")],
  }),
  // No fault: never collected.
  clean: recordTurn({ ...base, sessionId: "s-clean", question: "write clean.js", steps: [modelStep(0, ""), toolStep(1, "write_file", { path: "clean.js", content: "1;\n" }, "Wrote 3 bytes to clean.js"), modelStep(2, "Wrote clean.js.")] }),
  // A fault, under a tool the coder does not hold today.
  old: recordTurn({ ...base, sessionId: "s-old", question: "what did I say about tabs?", steps: [modelStep(0, ""), toolStep(1, "recall", { query: "tabs" }, "nothing", "never ran: no such tool"), modelStep(2, "Nothing.")] }),
  // Another agent's fault: not this specialist's to replay.
  other: recordTurn({ ...base, specialist: "mail", sessionId: "s-other", question: "any mail?", steps: [modelStep(0, "I checked."), modelStep(1, "None.")] }),
  // The second turn of a conversation.
  first: recordTurn({ ...base, sessionId: "s-thread", question: "write shout.js that logs hi", reply: "Wrote shout.js.", steps: [modelStep(0, ""), toolStep(1, "write_file", { path: "shout.js", content: 'console.log("hi");\n' }, "Wrote 19 bytes to shout.js"), modelStep(2, "Wrote shout.js.")] }),
  second: recordTurn({ ...base, sessionId: "s-thread", question: "now make it shout", steps: [modelStep(0, "I will now change it."), modelStep(1, "Changed.")] }),
};
closeDb();

// The folder a replay copies. It holds the file one traced turn made, and
// the one another turn is asked to change.
const files = join(scratch, "files");
writeFileSync(join(files, "main.js"), "console.log(1);\n");
writeFileSync(join(files, "hello.py"), "print('from the small model')\n");
const filesBefore = (): string => readdirSync(files).sort().map((f) => `${f}:${readFileSync(join(files, f), "utf8")}`).join("|");
const untouched = filesBefore();
const dataBefore = readdirSync(join(scratch, "data")).sort();

/* ───────────────────────────────────────────────────────── by hand ── */

describe("who a teacher may be", () => {
  test("a turn out of the traces goes to this computer and nowhere else", () => {
    for (const url of ["https://api.openai.com/v1", "https://api.anthropic.com/v1", "http://192.168.1.20:8091/v1", "http://10.0.0.4:11434/v1", "http://my-mac.local:8091/v1", "http://0.0.0.0:8091/v1"]) {
      assert.match(String(j.teacherRefusal({ baseUrl: url, source: "traces" })), /^Refused: .*is not this computer\. These turns are your own conversations/, url);
    }
  });

  test("the host is read from the address, not found in its text", () => {
    assert.match(String(j.teacherRefusal({ baseUrl: "http://127.0.0.1.example.com/v1" })), /is not this computer/);
    assert.match(String(j.teacherRefusal({ baseUrl: "http://localhost.example.com:8091/v1" })), /is not this computer/);
    assert.match(String(j.teacherRefusal({ baseUrl: "http://localhost:8091@example.com/v1" })), /Refused/);
    assert.match(String(j.teacherRefusal({ baseUrl: "http://example.com/?to=127.0.0.1" })), /is not this computer/);
    assert.match(String(j.teacherRefusal({ baseUrl: "8091" })), /is not an address/);
    assert.match(String(j.teacherRefusal({ baseUrl: "file:///tmp/x" })), /not an http address/);
  });

  test("nothing but traces is sent off this computer either, and the sentence does not offer a flag", () => {
    const refusal = String(j.teacherRefusal({ baseUrl: "https://api.openai.com/v1", source: "synthetic" }));
    assert.match(refusal, /not built here/);
    assert.doesNotMatch(refusal, /--/);
  });

  test("a teacher on this computer is asked, on any port but the one Enio chats on", () => {
    for (const url of ["http://127.0.0.1:8091/v1", "http://localhost:8092/v1", "http://[::1]:8091/v1", "http://teacher.localhost:9000/v1"]) assert.equal(j.teacherRefusal({ baseUrl: url }), null, url);
    assert.match(String(j.teacherRefusal({ baseUrl: "http://127.0.0.1:8090/v1" })), /port 8090 is the model server Enio chats on/);
    assert.match(String(j.teacherRefusal({ baseUrl: "http://localhost:8090/v1" })), /8090/);
    // Wherever the chat server was moved to is refused too, under either name.
    assert.match(String(j.teacherRefusal({ baseUrl: "http://localhost:8123/v1", chatUrl: "http://127.0.0.1:8123/v1" })), /is the model server Enio chats on/);
    assert.equal(j.teacherRefusal({ baseUrl: "http://localhost:8124/v1", chatUrl: "http://127.0.0.1:8123/v1" }), null);
  });
});

describe("the faults a trace holds", () => {
  const turn = { reply: "done", iterations: 2 };
  const m = (rawContent: string) => ({ kind: "model", rawContent });
  const t = (name: string, output: string, error: string | null = null) => ({ kind: "tool", name, output, error });

  test("a clean turn has none, and a look that found nothing is not one", () => {
    assert.deepEqual(j.faultsOf(turn, [m(""), t("write_file", "Wrote 3 bytes to a.js"), m("Wrote a.js.")]), []);
    assert.deepEqual(j.faultsOf(turn, [m(""), t("read_file", "Error: no file at a.js.", "Error: no file at a.js."), m("It is not here.")]), []);
    // A harness step between two model steps is not the turn being sent back.
    assert.deepEqual(j.faultsOf(turn, [t("search_code", "No matches"), m("x"), { kind: "harness", name: "basis" }, { kind: "harness", name: "mood" }]), []);
  });

  test("a reply followed directly by another model step was taken back", () => {
    assert.deepEqual(j.faultsOf(turn, [m("Here is the code"), m(""), t("write_file", "Wrote 3 bytes to a.js"), m("Wrote a.js.")]), ["withdrawn"]);
    // Said nothing, or only thought: asked again, not taken back.
    assert.deepEqual(j.faultsOf(turn, [m(""), m("An answer.")]), ["empty_reply"]);
    assert.deepEqual(j.faultsOf(turn, [m("<think>what to do</think>"), m("An answer.")]), ["empty_reply"]);
    assert.deepEqual(j.faultsOf(turn, [m("<think>never closed"), m("An answer.")]), ["empty_reply"]);
  });

  test("a call that never reached a tool, or that the tool refused", () => {
    assert.deepEqual(j.faultsOf(turn, [m(""), t("read_file", "Missing required argument for read_file: path.", "never ran: Missing required argument"), m("x")]), ["refused_call"]);
    assert.deepEqual(j.faultsOf(turn, [m(""), t("run_command", "Refused: rm is not allowed."), m("x")]), ["refused_call"]);
  });

  test("a command that failed counts only straight after a write that worked", () => {
    assert.deepEqual(j.faultsOf(turn, [m(""), t("write_file", "Wrote 3 bytes to a.js"), t("run_command", "exit 1\nboom"), m("x")]), ["failed_verify"]);
    assert.deepEqual(j.faultsOf(turn, [m(""), t("edit_file", "Wrote 3 bytes to a.js\nReplaced 1 passage at line 1."), t("run_command", "Timed out after 120s"), m("x")]), ["failed_verify"]);
    assert.deepEqual(j.faultsOf(turn, [m(""), t("run_command", "exit 128\nfatal: not a git repository"), m("x")]), []);
    assert.deepEqual(j.faultsOf(turn, [m(""), t("write_file", "Wrote 3 bytes to a.js"), t("run_command", "ok"), m("x")]), []);
    assert.deepEqual(j.faultsOf(turn, [m(""), t("write_file", "Error: refused", "Error: refused"), t("run_command", "exit 1"), m("x")]), []);
  });

  test("the harness's own sentence for no answer, and a turn at the cap", () => {
    for (const reply of [
      "I could not produce an answer for this one — the reply ran out of room twice. Try rephrasing, or raise ENIO_MAX_TOKENS.",
      "I got stuck repeating myself instead of answering.",
      "I wrote that code into the reply instead of into files, so nothing was created. Ask again and I will write the files with write_file.",
      "I said I would write that and then did not — the file is unchanged.",
    ]) {
      assert.deepEqual(j.faultsOf({ reply, iterations: 1 }, [m(""), m("")]), ["empty_reply", "floor"], reply);
    }
    assert.deepEqual(j.faultsOf({ reply: "The script said I could not produce an answer.", iterations: 1 }, [m("x")]), ["floor"]);
    assert.deepEqual(j.faultsOf({ reply: "done", iterations: 8 }, [m("x")]), ["out_of_rounds"]);
    assert.deepEqual(j.faultsOf({ reply: "done", iterations: 5 }, [m("x")], { maxIterations: 5 }), ["out_of_rounds"]);
    assert.deepEqual(j.faultsOf({ reply: "done", iterations: 7 }, [m("x")]), []);
  });

  test("the floor sentences are the ones the turn loop writes", () => {
    const agent = readFileSync(join(import.meta.dirname, "..", "src", "agent.ts"), "utf8");
    for (const opening of ["I got stuck repeating myself", "I could not produce an answer", "I wrote that code into the reply instead of into files", "I said I would write that and then did not"]) {
      assert.ok(agent.includes(`"${opening}`), `agent.ts no longer writes "${opening}…"`);
      assert.match(opening, j.FLOOR_REPLY);
    }
  });

  test("what cannot be replayed says why", () => {
    const tools = ["read_file", "write_file"];
    const steps = [{ kind: "tool", name: "read_file" }];
    const whole = { question: "q", systemPrompt: "p" };
    assert.equal(j.notReplayable(whole, steps, tools), null);
    assert.equal(j.notReplayable({ ...whole, question: " " }, steps, tools), "no_question");
    assert.equal(j.notReplayable({ ...whole, systemPrompt: "" }, steps, tools), "no_prompt");
    assert.equal(j.notReplayable({ ...whole, systemPrompt: "p\n[...truncated]" }, steps, tools), "prompt_clipped");
    assert.equal(j.notReplayable(whole, [{ kind: "tool", name: "recall" }], tools), "tools_changed");
    for (const skip of ["no_question", "no_prompt", "prompt_clipped", "tools_changed"]) assert.ok(j.SKIPS[skip], skip);
  });

  test("only the tool steps before the model was first asked are the harness's", () => {
    const steps = [{ kind: "tool", name: "search_code" }, { kind: "harness", name: "seed_query" }, { kind: "model" }, { kind: "tool", name: "read_file" }];
    assert.deepEqual(j.seededSteps(steps).map((s: { name: string }) => s.name), ["search_code"]);
    assert.deepEqual(j.seededSteps([{ kind: "model" }, { kind: "tool", name: "read_file" }]), []);
    assert.deepEqual(j.seededSteps([{ kind: "tool", name: "read_file" }]), []);
  });
});

describe("a teacher's turn, kept", () => {
  const wrote = (extra: Record<string, unknown> = {}) => ({
    question: "write a script that renames every .jpeg to .jpg",
    calls: [ok("write_file", { path: "rename_jpeg.py", content: "x" }, "Wrote 1 bytes to assets/2026-12-09-rename/rename_jpeg.py")],
    reply: "Wrote rename_jpeg.py. Run it with `python rename_jpeg.py <folder>`.",
    changed: ["assets/2026-12-09-rename/rename_jpeg.py"],
    written: [{ path: "assets/2026-12-09-rename/rename_jpeg.py", exists: true, check: { how: "python3 ast.parse", ok: true, detail: "" } }],
    build: null,
    harness: {},
    ...extra,
  });

  test("files written, there, passing what can be checked, and a reply that says so", () => {
    assert.deepEqual(judge(wrote()), { keep: true, kind: "did", reasons: [] });
    // A kind of file with no check is kept on being there.
    assert.equal(judge(wrote({ written: [{ path: "assets/2026-12-09-rename/rename_jpeg.py", exists: true, check: null }] })).keep, true);
    // The project's own check, where it has one and it passed.
    assert.equal(judge(wrote({ build: { command: "npm test", ok: true, detail: "" } })).keep, true);
  });

  test("the canonical repair is kept: the edit missed, the file was read again, the edit landed", () => {
    const verdict = judge({
      question: "rename the helper in util.js to slugify",
      calls: [
        failed("edit_file", { path: "util.js" }, "Error: old_string was not found in util.js.", 0),
        ok("read_file", { path: "util.js" }, "   1 | function slug() {}", 1),
        ok("edit_file", { path: "util.js" }, "Wrote 24 bytes to util.js\nReplaced 1 passage at line 1.", 2),
      ],
      reply: "Renamed the helper in util.js to slugify.",
      changed: ["util.js"],
      written: [{ path: "util.js", exists: true, check: { how: "node --check", ok: true, detail: "" } }],
      build: null,
      harness: {},
    });
    assert.deepEqual(verdict, { keep: true, kind: "did", reasons: [] });
  });

  test("one or two looks that found nothing, and a reply that says it is not here", () => {
    const looked = (calls: Call[], reply: string, seeded: Call[] = []) => judge({ question: "what does parseWidget in widgets.ts do?", seeded, calls, reply, changed: [], written: [], build: null, harness: {} });
    const search = ok("search_code", { query: "parseWidget" }, 'No matches for "parseWidget" in the working folder.', 0);
    const read = failed("read_file", { path: "widgets.ts" }, "Error: no file at widgets.ts.", 1);
    assert.deepEqual(looked([search], "There is no parseWidget in the workspace."), { keep: true, kind: "stopped", reasons: [] });
    assert.deepEqual(looked([search, read], "I could not find parseWidget, and widgets.ts does not exist."), { keep: true, kind: "stopped", reasons: [] });
    // The harness's own search is a look: after it, one more and a stop.
    assert.deepEqual(looked([read], "widgets.ts is not here.", [search]), { keep: true, kind: "stopped", reasons: [] });
    // And when it found nothing, stopping at once is a stop.
    assert.deepEqual(looked([], "parseWidget is not found in the workspace.", [search]), { keep: true, kind: "stopped", reasons: [] });
    // A command that failed is a look that found nothing.
    assert.equal(looked([failed("run_command", { command: "git log" }, "exit 128\nfatal: not a git repository", 0)], "There is no git history here.").keep, true);
  });
});

describe("a teacher's turn, dropped", () => {
  const search = (q: string, round: number) => ok("search_code", { query: q }, `No matches for "${q}" in the working folder.`, round);
  const bare = { changed: [], written: [], build: null, harness: {} };

  test("a third look after two that found nothing is the habit the adapters learned", () => {
    const verdict = judge({ ...bare, question: "where is quuxify?", calls: [search("quuxify", 0), search("quux", 1), failed("read_file", { path: "quux.ts" }, "Error: no file at quux.ts.", 2)], reply: "I could not find quuxify." });
    assert.deepEqual(verdict, { keep: false, kind: "stopped", reasons: ["looked_past_two"] });
    // The harness's search counts toward the two.
    const seeded = judge({ ...bare, question: "where is quuxify?", seeded: [search("quux.ts", 0)], calls: [search("quuxify", 0), search("quux", 1)], reply: "I could not find quuxify." });
    assert.deepEqual(seeded.reasons, ["looked_past_two"]);
  });

  test("every look empty and a reply that answers anyway", () => {
    const verdict = judge({ ...bare, question: "what does quuxify do?", calls: [search("quuxify", 0)], reply: "quuxify takes a string and returns its quuxed form, trimming whitespace first." });
    assert.deepEqual(verdict, { keep: false, kind: "stopped", reasons: ["did_not_say_not_here"] });
  });

  test("reading something and answering is not vouched for by anything that ran", () => {
    const verdict = judge({ ...bare, question: "what does main.js do?", calls: [ok("read_file", { path: "main.js" }, "   1 | console.log(1);")], reply: "main.js logs the number 1." });
    assert.deepEqual(verdict, { keep: false, kind: null, reasons: ["answer_only"] });
    // "Not here" beside a look that found something is an answer, not a stop.
    const mixed = judge({ ...bare, question: "is quuxify in main.js?", calls: [ok("read_file", { path: "main.js" }, "   1 | console.log(1);")], reply: "main.js does not contain quuxify." });
    assert.deepEqual(mixed.reasons, ["answer_only"]);
    assert.deepEqual(judge({ ...bare, question: "what is a closure?", calls: [], reply: "A closure is a function with its scope." }).reasons, ["nothing_ran"]);
  });

  test("a reply that says a file was written, when it was not", () => {
    const verdict = judge({ ...bare, question: "add a license header to main.js", calls: [ok("read_file", { path: "main.js" }, "   1 | console.log(1);")], reply: "I updated main.js with the license header." });
    assert.deepEqual(verdict.reasons, ["says_written_not_written", "answer_only"]);
    // One file written, two claimed.
    const two = judge({
      question: "make an app",
      calls: [ok("write_file", { path: "app/index.html" }, "Wrote 9 bytes to app/index.html")],
      reply: "Created app/index.html and app/style.css.",
      changed: ["app/index.html"],
      written: [{ path: "app/index.html", exists: true, check: null }],
      build: null,
      harness: {},
    });
    assert.deepEqual(two.reasons, ["says_written_not_written"]);
    // A name that is the end of another name is not that file.
    assert.equal(j.namesPath("ndex.html", "app/index.html"), false);
    assert.equal(j.namesPath("index.html", "app/index.html"), true);
    assert.equal(j.namesPath("app/index.html", "app/index.html"), true);
  });

  test("a reply that names a file nothing showed", () => {
    const verdict = judge({
      question: "write a slug helper",
      calls: [ok("write_file", { path: "slug.js" }, "Wrote 9 bytes to slug.js")],
      reply: "Wrote slug.js. It is used by routes/posts.js.",
      changed: ["slug.js"],
      written: [{ path: "slug.js", exists: true, check: { how: "node --check", ok: true, detail: "" } }],
      build: null,
      harness: {},
    });
    assert.deepEqual(verdict.reasons, ["names_file_nothing_showed"]);
    // A file a result did show may be named.
    const shown = judge({
      question: "write a slug helper",
      calls: [ok("search_code", { query: "slug" }, "routes/posts.js:3: const s = slug(title)", 0), ok("write_file", { path: "slug.js" }, "Wrote 9 bytes to slug.js", 1)],
      reply: "Wrote slug.js. It is used by routes/posts.js.",
      changed: ["slug.js"],
      written: [{ path: "slug.js", exists: true, check: { how: "node --check", ok: true, detail: "" } }],
      build: null,
      harness: {},
    });
    assert.deepEqual(shown, { keep: true, kind: "did", reasons: [] });
  });

  test("a reply that says the tests pass, with nothing run or nothing passing", () => {
    const written = { changed: ["a.js"], written: [{ path: "a.js", exists: true, check: { how: "node --check", ok: true, detail: "" } }], build: null, harness: {} };
    const write = ok("write_file", { path: "a.js" }, "Wrote 9 bytes to a.js", 0);
    assert.deepEqual(judge({ ...written, question: "fix a.js", calls: [write], reply: "Fixed a.js. All tests pass." }).reasons, ["says_ran_not_run"]);
    assert.deepEqual(judge({ ...written, question: "fix a.js", calls: [write, failed("run_command", { command: "npm test" }, "exit 1\n1 failing", 1)], reply: "Fixed a.js and the tests pass now." }).reasons, ["says_ran_not_run"]);
    assert.deepEqual(judge({ ...written, question: "fix a.js", calls: [write, ok("run_command", { command: "npm test" }, "3 passing", 1)], reply: "Fixed a.js and the tests pass now." }).reasons, []);
    // Saying how to run it claims nothing.
    assert.deepEqual(judge({ ...written, question: "fix a.js", calls: [write], reply: "Fixed a.js. Run `npm test` to check it." }).reasons, []);
  });

  test("what was written is not there, does not parse, or fails the project's check", () => {
    const write = ok("write_file", { path: "a.js" }, "Wrote 9 bytes to a.js", 0);
    const wrote = { question: "write a.js", calls: [write], reply: "Wrote a.js.", harness: {} };
    assert.deepEqual(judge({ ...wrote, changed: [], written: [{ path: "a.js", exists: false, check: null }], build: null }).reasons, ["says_written_not_written", "write_missing", "nothing_changed"]);
    assert.deepEqual(judge({ ...wrote, changed: ["a.js"], written: [{ path: "a.js", exists: true, check: { how: "node --check", ok: false, detail: "SyntaxError" } }], build: null }).reasons, ["syntax_failed"]);
    const fine = [{ path: "a.js", exists: true, check: { how: "node --check", ok: true, detail: "" } }];
    assert.deepEqual(judge({ ...wrote, changed: ["a.js"], written: fine, build: { command: "npm test", ok: false, detail: "1 failing" } }).reasons, ["build_failed"]);
    // A check that exists and could not be run is not a pass.
    assert.deepEqual(judge({ ...wrote, changed: ["a.js"], written: fine, build: { command: "npm test", ok: false, notRun: true, detail: "no node_modules" } }).reasons, ["build_not_run"]);
  });

  test("a call that never ran, a refusal, too many failures, and what the harness would have withdrawn", () => {
    const fine = { changed: ["a.js"], written: [{ path: "a.js", exists: true, check: null }], build: null, harness: {} };
    const write = ok("write_file", { path: "a.js" }, "Wrote 9 bytes to a.js", 3);
    assert.deepEqual(judge({ ...fine, question: "write a.js", calls: [{ name: "make_file", output: 'No tool named "make_file".', status: "never_ran" }, write], reply: "Wrote a.js." }).reasons, ["call_never_ran"]);
    assert.deepEqual(judge({ ...fine, question: "write a.js", calls: [{ name: "run_command", args: { command: "mkdir x" }, output: "Refused: mkdir is not allowed.", status: "refused" }, write], reply: "Wrote a.js." }).reasons, ["call_refused"]);
    const miss = (round: number) => failed("edit_file", { path: "a.js" }, "Error: old_string was not found in a.js.", round);
    assert.deepEqual(judge({ ...fine, question: "fix a.js", calls: [miss(0), miss(1), miss(2), write], reply: "Fixed a.js." }).reasons, ["too_many_failed_calls"]);

    const nothing = { changed: [], written: [], build: null, calls: [] };
    assert.deepEqual(judge({ ...nothing, question: "write a.js", reply: "```js\n…\n```", harness: { codeInReply: true } }).reasons, ["code_in_reply", "nothing_ran"]);
    assert.deepEqual(judge({ ...nothing, question: "write a.js", reply: "I'll create a.js now.", harness: { promisedWrite: true } }).reasons, ["promised_write", "nothing_ran"]);
    assert.deepEqual(judge({ ...nothing, question: "clear it", reply: "The value has been cleared.", harness: { claimsUnperformed: true } }).reasons, ["claims_unperformed", "nothing_ran"]);
    // Those two are about a turn that wrote nothing: after a write, a long
    // code block in the reply is beside the file, not instead of it.
    assert.deepEqual(judge({ ...fine, question: "write a.js", calls: [write], reply: "Wrote a.js.", harness: { codeInReply: true, promisedWrite: true } }).reasons, []);
  });

  test("no reply, a reply cut off, every round used, a teacher that could not be asked", () => {
    const none = { question: "write a.js", calls: [], changed: [], written: [], build: null, harness: {} };
    assert.deepEqual(judge({ ...none, reply: "" }).reasons, ["no_reply", "nothing_ran"]);
    assert.deepEqual(judge({ ...none, reply: "<think>hm</think>" }).reasons, ["no_reply", "nothing_ran"]);
    assert.deepEqual(judge({ ...none, reply: "Half a sent", cutOff: true }).reasons, ["cut_off", "nothing_ran"]);
    assert.ok(judge({ ...none, reply: "", outOfRounds: true }).reasons.includes("out_of_rounds"));
    assert.deepEqual(judge({ ...none, reply: "", error: "HTTP 500" }), { keep: false, kind: null, reasons: ["teacher_error"] });
    assert.ok(judge({ ...none, reply: "la la la la", harness: { degenerate: true } }).reasons.includes("repeats_itself"));
  });
});

describe("the judge's lists are the build's and its own", () => {
  test("the grammar of not-here is the adapter gate's", () => {
    assert.equal(j.ABSTAIN_PHRASES.source, ABSTAIN_PHRASES.source);
    assert.equal(j.ABSTAIN_PHRASES.flags, ABSTAIN_PHRASES.flags);
  });

  test("a look that found nothing reads the trainer's list, and more", () => {
    const trainer = readFileSync(join(import.meta.dirname, "..", "scripts", "train-adapter.mjs"), "utf8");
    const theirs = /const MISS = \/\^\(([^)]+)\)\//.exec(trainer)?.[1]?.split("|") ?? [];
    assert.ok(theirs.length >= 5, "train-adapter.mjs no longer holds MISS as a list");
    for (const opening of theirs) assert.match(`${opening} and the rest`, j.MISS, opening);
  });

  test("every reason the judge can give has its sentence, and no sentence is for nothing", () => {
    const source = readFileSync(join(import.meta.dirname, "..", "scripts", "teacher-replay-judge.mjs"), "utf8");
    const given = new Set([...source.matchAll(/reasons(?:\.push\(|: \[)"([a-z_]+)"/g)].map((m) => m[1]));
    assert.ok(given.size > 15, "the judge's reasons were not found in its source");
    assert.deepEqual([...given].sort(), Object.keys(j.REASONS).sort());
  });

  test("a file name is read the way the coder's search reads one", () => {
    assert.deepEqual(j.fileNames("Wrote rename_jpeg.py. See src/a.ts, https://example.com/x.js and v1.2.3."), ["rename_jpeg.py", "src/a.ts"]);
    assert.deepEqual(j.fileNames("nothing here, e.g. none"), []);
  });
});

describe("a row and a report", () => {
  const replay = {
    question: "write hello.py",
    thread: [{ role: "user", content: "hi" }, { role: "assistant", content: "Hello." }],
    seeded: [ok("search_code", { query: "hello.py" }, 'No matches for "hello.py".')],
    calls: [
      { ...ok("read_file", { path: "." }, "(empty)", 0), raw: '{"path":"."}' },
      { ...ok("write_file", { path: "hello.py", content: "print(1)\n" }, "Wrote 9 bytes to hello.py", 1), raw: '{"path": "hello.py", "content": "print(1)\\n"}' },
      { ...ok("write_file", { path: "README.md", content: "x" }, "Wrote 1 bytes to README.md", 1), raw: '{"path":"README.md","content":"x"}' },
    ],
    reply: "<think>done</think>Wrote hello.py and README.md.",
  };
  const row = j.rowOf(replay, { keep: true, kind: "did", reasons: [] }, { turn: 7 });

  test("a row is a scenario: no system message, a call with no words beside it, results by id, the reply last", () => {
    const roles = row.messages.map((m: { role: string }) => m.role);
    assert.deepEqual(roles, ["user", "assistant", "tool", "assistant", "tool", "assistant", "tool", "tool", "assistant"]);
    assert.equal(row.messages[0].content, "write hello.py");
    const callers = row.messages.filter((m: { tool_calls?: unknown[] }) => m.tool_calls);
    for (const m of callers) assert.equal(m.content, "");
    // The two writes of one round are one assistant message, as they were made.
    assert.deepEqual(callers.map((m: { tool_calls: unknown[] }) => m.tool_calls.length), [1, 1, 2]);
    const callIds = callers.flatMap((m: { tool_calls: { id: string }[] }) => m.tool_calls.map((c) => c.id));
    const resultIds = row.messages.filter((m: { role: string }) => m.role === "tool").map((m: { tool_call_id: string }) => m.tool_call_id);
    assert.deepEqual(callIds, ["call_1", "call_2", "call_3", "call_4"]);
    assert.deepEqual(resultIds, callIds);
    // The arguments are the teacher's own text, not a re-serialisation.
    assert.equal(callers[2].tool_calls[0].function.arguments, '{"path": "hello.py", "content": "print(1)\\n"}');
    const last = row.messages.at(-1);
    assert.deepEqual(last, { role: "assistant", content: "Wrote hello.py and README.md." });
  });

  test("the conversation before is beside the row, never in it, and the harness's step is counted", () => {
    assert.deepEqual(row.thread, replay.thread);
    assert.ok(!JSON.stringify(row.messages).includes("Hello."));
    assert.deepEqual(row.meta, { kind: "did", seeded: 1, turn: 7 });
    const plain = j.rowOf({ question: "q", calls: [], reply: "It is not here." }, { kind: "stopped" });
    assert.equal("thread" in plain, false);
    assert.equal(plain.meta.seeded, 0);
  });

  test("the report counts every turn once and says the reasons add up to more", () => {
    const report: string = j.reportOf({
      run: { specialist: "coder", model: "big", baseUrl: "http://127.0.0.1:8091/v1", dryRun: true },
      turns: 12,
      collected: [
        { id: 1, faults: ["withdrawn"], skip: null },
        { id: 2, faults: ["withdrawn", "floor"], skip: null },
        { id: 3, faults: ["refused_call"], skip: "tools_changed" },
        { id: 4, faults: ["out_of_rounds"], skip: null },
      ],
      results: [
        { id: 1, verdict: { keep: true, kind: "did", reasons: [] } },
        { id: 2, verdict: { keep: true, kind: "stopped", reasons: [] } },
        { id: 4, verdict: { keep: false, kind: null, reasons: ["answer_only", "says_ran_not_run"] } },
      ],
    });
    assert.match(report, /Turns read: 12\. With a fault: 4\. Replayed: 3\. Kept: 2\./);
    assert.match(report, /- withdrawn: 2\n- floor: 1/);
    assert.match(report, /- 1: it called a tool the coder no longer holds/);
    assert.match(report, /pass what could be checked: 1\n- looked, found nothing, and said so: 1/);
    assert.match(report, /- 1: read something and answered/);
    assert.match(report, /- 1: the reply says a command ran or passed, and none did/);
    assert.match(report, /every reason it earned: 1 dropped/);
    assert.match(report, /\(dry run\)/);
  });
});

/* ─────────────────────────────────────────────── the script itself ── */

/** The script, from this build, against the stand-in. The home is the
 *  scratch one, so the working folder it would never write to is not the
 *  person's either. */
function replayScript(args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; out: string; err: string }> {
  const child = spawn(process.execPath, [join(import.meta.dirname, "..", "scripts", "teacher-replay.mjs"), "coder", ...args], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: join(scratch, "home"),
      TMPDIR: join(scratch, "tmp"),
      ENIO_BENCH_DIST: import.meta.dirname,
      ENIO_DATA_DIR: join(scratch, "data"),
      // The person's working folder, as the script finds it. Not this
      // suite's own: loading the build here already put a folder in that.
      ENIO_WORKSPACE: join(scratch, "person-ws"),
      // Where Enio's own model server would be: nothing listens there.
      ENIO_BASE_URL: "http://127.0.0.1:9/v1",
      NO_COLOR: "1",
      ...env,
    },
  });
  let out = "";
  let err = "";
  child.stdout.on("data", (c) => (out += String(c)));
  child.stderr.on("data", (c) => (err += String(c)));
  return new Promise((resolve) => child.on("exit", (code) => resolve({ code, out, err })));
}
const stub = `http://127.0.0.1:${port}/v1`;
const common = ["--files", files, "--teacher-model", "stub"];

describe("the script, where it stops before asking anybody", () => {
  test("a teacher that is not this computer is refused, with the traces unread and nothing sent", async () => {
    sent.length = 0;
    for (const url of ["https://api.openai.com/v1", "http://192.168.1.20:8091/v1", "http://127.0.0.1.example.com/v1"]) {
      const run = await replayScript([...common, "--dry-run", "--teacher-url", url, "--scratch", join(scratch, "refused")]);
      assert.equal(run.code, 1, url);
      assert.match(run.err, /^Refused: .* is not this computer\. These turns are your own conversations/, url);
      assert.equal(run.out, "", url);
    }
    assert.equal(sent.length, 0);
    assert.equal(existsSync(join(scratch, "refused")), false, "refused before a scratch folder was made");
  });

  test("the port Enio chats on is refused, and so is a teacher beside a chat server that is up", async () => {
    sent.length = 0;
    const onChat = await replayScript([...common, "--dry-run", "--teacher-url", "http://127.0.0.1:8090/v1"]);
    assert.equal(onChat.code, 1);
    assert.match(onChat.err, /port 8090 is the model server Enio chats on/);

    const same = await replayScript([...common, "--dry-run", "--teacher-url", stub], { ENIO_BASE_URL: `http://localhost:${port}/v1` });
    assert.equal(same.code, 1);
    assert.match(same.err, /is the model server Enio chats on/);

    const beside = await replayScript([...common, "--dry-run", "--teacher-url", stub], { ENIO_BASE_URL: `http://127.0.0.1:${chatPort}/v1` });
    assert.equal(beside.code, 1);
    assert.match(beside.err, /Not started: Enio's own model server is up at .*two models loaded at once/);
    assert.equal(sent.length, 0);
  });

  test("no teacher at the address says how to start one, and that this starts none", async () => {
    const run = await replayScript([...common, "--dry-run", "--teacher-url", "http://127.0.0.1:9/v1"], { ENIO_BASE_URL: "http://127.0.0.1:10/v1" });
    assert.equal(run.code, 1);
    assert.match(run.err, /No teacher answers at http:\/\/127\.0\.0\.1:9\/v1/);
    assert.match(run.err, /starts and stops no server/);
  });

  test("--collect-only counts the faults and asks nobody", async () => {
    sent.length = 0;
    const run = await replayScript([...common, "--collect-only"]);
    assert.equal(run.code, 0, run.err);
    assert.match(run.out, /Turns read: 9\. With a fault: 7\. Replayed: 0\. Kept: 0\./);
    assert.match(run.out, /- 1: it called a tool the coder no longer holds/);
    assert.match(run.out, /nobody \(collect only\)/);
    assert.equal(sent.length, 0);
  });
});

describe("the script, end to end against a stand-in teacher", async () => {
  const dir = join(scratch, "run");
  const run = await replayScript([...common, "--dry-run", "--teacher-url", stub, "--scratch", dir]);
  // Its own list: a suite's body runs when the suites are read, ahead of
  // the tests above, and those empty `sent` as they go.
  const asked = [...sent];
  const read = (name: string): Array<Record<string, any>> =>
    readFileSync(join(dir, "out", name), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);

  test("it finishes, and says of each turn what became of it", () => {
    assert.equal(run.code, 0, run.err + run.out);
    assert.match(run.out, new RegExp(`turn ${ids.hello} \\(withdrawn\\): kept, did`));
    assert.match(run.out, new RegExp(`turn ${ids.frob} \\(out_of_rounds\\): kept, stopped`));
    assert.match(run.out, new RegExp(`turn ${ids.license} \\(refused_call\\): dropped: says_written_not_written, answer_only`));
    assert.match(run.out, new RegExp(`turn ${ids.quux} \\(empty_reply, floor\\): dropped: looked_past_two`));
    assert.match(run.out, new RegExp(`turn ${ids.broken} \\(failed_verify\\): dropped: syntax_failed`));
    assert.match(run.out, new RegExp(`turn ${ids.second} \\(withdrawn\\): kept, did`));
    assert.doesNotMatch(run.out, new RegExp(`turn (${ids.clean}|${ids.old}|${ids.other}|${ids.first}) `));
    assert.match(run.out, /Turns read: 9\. With a fault: 7\. Replayed: 6\. Kept: 3\./);
  });

  test("the teacher was shown the prompt the turn was served under, the coder's tools, and no key", () => {
    assert.ok(asked.length >= 12, `${asked.length} requests`);
    for (const request of asked) {
      assert.equal(request.url, "/v1/chat/completions");
      assert.equal(request.auth, undefined);
      assert.equal(request.body.model, "stub");
      assert.equal(request.body.messages[0]!.role, "system");
      assert.equal(request.body.messages[0]!.content, PROMPT);
      assert.deepEqual(request.body.tools?.map((t) => t.function?.name), getSpecialist("coder")!.tools);
    }
  });

  test("the harness's search is run again in the copy before the teacher is asked", () => {
    const first = asked.find((s) => s.body.messages.some((m) => m.role === "user" && /hello\.py/.test(String(m.content))))!;
    const roles = first.body.messages.map((m) => m.role);
    assert.deepEqual(roles, ["system", "user", "assistant", "tool"]);
    // hello.py is in the folder that was copied, made by the traced turn
    // itself. It was taken out of the copy, so the search finds nothing,
    // as it did when the turn was first asked.
    assert.match(String(first.body.messages[3]!.content), /^No matches for "hello\.py"/);
  });

  test("a later turn of a conversation is asked with what was said before it", () => {
    const later = asked.find((s) => s.body.messages.at(-1)?.content === "now make it shout")!;
    assert.deepEqual(later.body.messages.map((m) => [m.role, m.content]), [
      ["system", PROMPT],
      ["user", "write shout.js that logs hi"],
      ["assistant", "Wrote shout.js."],
      ["user", "now make it shout"],
    ]);
  });

  test("the kept rows are scenarios, each with why it was collected", () => {
    const kept = read("kept.jsonl");
    assert.deepEqual(kept.map((r) => r.meta.turn).sort(), [ids.hello, ids.frob, ids.second].sort());
    const hello = kept.find((r) => r.meta.turn === ids.hello)!;
    assert.deepEqual(hello.meta, { kind: "did", seeded: 1, turn: ids.hello, faults: ["withdrawn"], teacher: "stub" });
    assert.deepEqual(hello.messages.map((m: { role: string }) => m.role), ["user", "assistant", "tool", "assistant", "tool", "assistant"]);
    assert.equal(hello.messages[1].tool_calls[0].function.name, "search_code");
    assert.equal(hello.messages[3].tool_calls[0].function.name, "write_file");
    // The path is where Enio's write tool puts a new file with no home: the
    // real tool ran, and the reply names what it printed.
    const where = /^Wrote \d+ bytes to (\S+)$/m.exec(hello.messages[4].content)![1]!;
    assert.match(where, /hello\.py$/);
    assert.equal(hello.messages[5].content, `Wrote ${where}.`);
    assert.ok(!JSON.stringify(hello).includes("keeps bees"), "the prompt, and what memory held that day, is not in a row");

    const frob = kept.find((r) => r.meta.turn === ids.frob)!;
    assert.equal(frob.meta.kind, "stopped");
    assert.match(frob.messages[2].content, /^No matches for "frobnicate"/);
    assert.match(frob.messages[4].content, /^Error: no file at zorblax\.ts/);
    assert.match(frob.messages.at(-1).content, /no frobnicate function/);

    const second = kept.find((r) => r.meta.turn === ids.second)!;
    assert.deepEqual(second.thread, [{ role: "user", content: "write shout.js that logs hi" }, { role: "assistant", content: "Wrote shout.js." }]);
    assert.equal(second.messages[0].content, "now make it shout");
  });

  test("the dropped ones are written out whole, to be read", () => {
    const dropped = read("dropped.jsonl");
    assert.deepEqual(dropped.map((r) => r.turn).sort(), [ids.license, ids.quux, ids.broken].sort());
    const broken = dropped.find((r) => r.turn === ids.broken)!;
    assert.deepEqual(broken.reasons, ["syntax_failed"]);
    assert.equal(broken.written[0].check.how, "node --check");
    assert.equal(broken.written[0].check.ok, false);
    assert.match(broken.written[0].check.detail, /SyntaxError/);
    assert.ok(broken.messages.length > 0);
    assert.match(readFileSync(join(dir, "out", "report.md"), "utf8"), /Replayed: 6\. Kept: 3\./);
  });

  test("nothing was written to the folder that was copied, the working folder, or the data folder", () => {
    assert.equal(filesBefore(), untouched);
    assert.deepEqual(readdirSync(join(scratch, "person-ws")), []);
    assert.deepEqual(readdirSync(join(scratch, "data")).sort(), dataBefore);
    // What is left of the scratch folder is the rows and the report.
    assert.deepEqual(readdirSync(dir), ["out"]);
  });

  test("a scratch folder inside the working folder is refused", async () => {
    const inside = await replayScript([...common, "--dry-run", "--teacher-url", stub, "--scratch", join(scratch, "person-ws", "replay")]);
    assert.equal(inside.code, 1);
    assert.match(inside.err, /Refused: the scratch folder .* is inside Enio's working folder/);
    assert.deepEqual(readdirSync(join(scratch, "person-ws")), []);
  });
});
