process.env.ENIO_DESKTOP = "1";

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Learn how: a cloud model asked how a request is done, its answer shown
 * to Enio's own model as an example, and the plan that then ran saved as a
 * lesson.
 *
 * What breaks quietly here: the offer made for a question, or in the
 * middle of a conversation; a press that names nobody being answered by
 * whoever holds a key; something more than the request riding out; a reply
 * that is not a plan mended into one; a key left in what a failure says;
 * the retry not being shown the example, which looks exactly like the model
 * failing twice; a lesson saved from a plan that never ran, or holding what
 * the model wrote where the person changed it; and a tool, a turn, an
 * automation or a schedule finding its way to the sender.
 *
 * Enio's own model is a stand-in server here that proposes the plan only
 * when an example is shown, as the 4B did on the bench. Every request to a
 * provider goes to a scripted answer; one no test scripted throws.
 */
const LESSON_OPENS = "(An example, not part of this conversation";
const local: Array<{ shown: boolean }> = [];
const model = createServer((req, res) => {
  if (req.method === "GET") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "stand-in" }] }));
    return;
  }
  let text = "";
  req.on("data", (c) => (text += String(c)));
  req.on("end", () => {
    const body = JSON.parse(text || "{}") as { messages?: Array<{ role: string; content: unknown }>; tools?: unknown[]; stream?: boolean };
    const messages = body.messages ?? [];
    const said = (m: { content: unknown }) => (typeof m.content === "string" ? m.content : "");
    const shown = messages.some((m) => said(m).startsWith(LESSON_OPENS));
    const request = said([...messages].reverse().find((m) => m.role === "user") ?? { content: "" });
    const number = /(\d+) percent/.exec(request)?.[1];
    const afterTool = messages.at(-1)?.role === "tool";
    if (body.tools?.length) local.push({ shown });
    // A request that quotes a text is written into a note, the same way.
    const quoted = /"([^"]+)"/.exec(request)?.[1];
    const delta =
      body.tools?.length && shown && number && !afterTool
        ? { tool_calls: [{ index: 0, id: "call_0", function: { name: "propose_plan", arguments: JSON.stringify({ summary: "Set the volume", steps: [{ summary: "Set the output volume", shell: `osascript -e 'set volume output volume ${number}'` }] }) } }] }
        : body.tools?.length && shown && quoted && !afterTool
          ? { tool_calls: [{ index: 0, id: "call_0", function: { name: "propose_plan", arguments: JSON.stringify({ summary: "Write it in a new note", steps: [{ summary: "Write the text", shell: `printf '%s' '${quoted}' > note.txt` }] }) } }] }
          : { content: "I cannot adjust the volume of the Mac as no tool is available for this task." };
    if (body.stream === false) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...delta } }] }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise<void>((done) => model.listen(0, "127.0.0.1", done));
const LOCAL = `http://127.0.0.1:${(model.address() as AddressInfo).port}`;

const scratch = mkdtempSync(join(tmpdir(), "enio-learn-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BASE_URL = `${LOCAL}/v1`;
process.env.ENIO_MODEL = "stand-in";
delete process.env.ENIO_BUILTIN_LESSONS;
delete process.env.ENIO_APPS_DIR;
for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"]) delete process.env[name];
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });

const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
let answer: (() => Response | Promise<Response>) | null = null;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: unknown, init: RequestInit = {}) => {
  if (String(url).startsWith(LOCAL)) return realFetch(url as string, init);
  sent.push({ url: String(url), body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
  if (!answer) throw new Error(`a request no test scripted: ${String(url)}`);
  return answer();
}) as typeof fetch;

const provider = (text: string): Response =>
  new Response(
    [{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }, { type: "message_delta", delta: { stop_reason: "end_turn" } }].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
    { status: 200 },
  );

const learn = await import("./learn.js");
const learned = await import("./learn-store.js");
const store = await import("./lesson-store.js");
const lessons = await import("./lessons.js");
const cloud = await import("./cloud.js");
const plans = await import("./plans.js");
const { runTurn } = await import("./agent.js");
const { setPlanSession } = await import("./tools/desktop.js");
const { recordTurn } = await import("./memory/traces.js");
const { startSession } = await import("./memory/store.js");
const { getDb, closeDb } = await import("./memory/db.js");
const { buildRegistry } = await import("./tools/index.js");

const registry = await buildRegistry();
const MODEL = "stand-in";
const KEY = "sk-ant-test-not-a-real-key-0123456789";
const REQUEST = "set volume to 45 percent";
const SHELL = "osascript -e 'set volume output volume 45'";
// What a lesson for that sentence is offered to be checked on, with nobody
// asked: its one number is its value (lessons.ts, numberVariations).
const OTHER_NUMBERS = ["set volume to 30 percent", "set volume to 65 percent"];
const plan = (shell = SHELL): string => JSON.stringify({ tool: "propose_plan", args: { summary: "Set the volume to 45 percent", steps: [{ summary: "Set the output volume", shell }] } });

after(() => {
  globalThis.fetch = realFetch;
  closeDb();
  model.close();
  rmSync(scratch, { recursive: true, force: true });
});

/** A turn of Enio's own model as the loop would have traced it. */
function traced(sessionId: string, question: string, opts: { agent?: string; tools?: Array<{ name: string; args: unknown; output: string }>; shown?: string } = {}): number {
  return recordTurn({
    sessionId,
    question,
    reply: "I cannot adjust the volume of the Mac as no tool is available for this task.",
    specialist: opts.agent ?? "operator",
    systemPrompt: "You are Enio.",
    memoryBlock: "",
    startedAt: Date.now(),
    durationMs: 10,
    iterations: 1,
    model: MODEL,
    steps: [
      ...(opts.tools ?? []).map((t, i) => ({ seq: i, kind: "tool" as const, name: t.name, args: JSON.stringify(t.args), output: t.output, error: null, durationMs: 0 })),
      ...(opts.shown ? [{ seq: 90, kind: "harness" as const, name: "lesson_shown", args: JSON.stringify({ id: opts.shown }), output: "", error: null, durationMs: 0 }] : []),
    ],
  });
}

/** A person's approval of the conversation's waiting plan, with the run
 *  left out: what `POST /plans/:id/approve` writes once the steps ran. */
function approve(sessionId: string, opts: { failed?: string; edit?: string } = {}): void {
  const waiting = plans.listPendingPlans().find((p) => plans.getPlan(p.id)?.sessionId === sessionId);
  assert.ok(waiting, "a plan is waiting in that conversation");
  let held = plans.getPlan(waiting.id)!;
  if (opts.edit) {
    plans.replacePlanSteps(held.id, [{ summary: "Set the output volume", script: opts.edit, kind: "shell" }]);
    held = plans.getPlan(held.id)!;
  } else {
    // The window sends the steps with every approval, changed or not.
    plans.replacePlanSteps(held.id, plans.planSteps(held));
  }
  const status = opts.failed ? "failed" : "approved";
  plans.settlePlan(held.id, opts.failed ? "declined" : "approved", opts.failed ?? "");
  plans.recordPlanOutcome(held, { status, savedAs: null, results: [], ranSteps: 1, totalSteps: 1, output: opts.failed ?? "" });
}

/** The request asked again as the chat route asks it for a retry. */
async function retry(sessionId: string, turnId: number): Promise<void> {
  const example = learned.learnedFor(turnId, sessionId, REQUEST);
  assert.ok(example, "the example is this conversation's");
  setPlanSession(sessionId);
  await runTurn(REQUEST, [], registry, sessionId, {}, { specialist: example.owner, lesson: example });
}

const state = (sessionId: string) => learn.learnOffer(sessionId, registry, MODEL);

describe("when there is something to learn", () => {
  test("a request to act that came to nothing, first in its conversation, and only with somebody to ask", () => {
    const sid = startSession();
    const turn = traced(sid, REQUEST);
    assert.deepEqual(state(sid), { state: "none" }, "nobody holds a key");
    cloud.setCloudKey("anthropic", KEY);
    const st = state(sid);
    assert.equal(st.state, "ask");
    assert.ok(st.state === "ask" && st.turn === turn && st.why === "nothing" && !st.again && !st.ready && st.tried === null);
    assert.deepEqual(st.providers?.map((p) => p.id), ["anthropic"]);
    assert.match(st.leaves ?? "", /^Your request, what kind of computer this is, the definition of Enio's plan tool, and the line you add, if you write one\. Nothing else/);
    assert.equal(sent.length, 0, "looking sends nothing");
  });

  test("not for a question, another agent's reply, a turn that did its work, or a conversation", () => {
    let sid = startSession();
    traced(sid, "can you control Spotify?");
    assert.equal(state(sid).state, "none");

    sid = startSession();
    traced(sid, REQUEST, { agent: "coder" });
    assert.equal(state(sid).state, "none");

    sid = startSession();
    traced(sid, REQUEST, { tools: [{ name: "propose_plan", args: {}, output: "Proposed, not run. The user has been shown this plan" }] });
    assert.equal(state(sid).state, "none", "a plan is waiting: nothing failed yet");

    sid = startSession();
    traced(sid, "what is on my screen?");
    traced(sid, REQUEST);
    assert.equal(state(sid).state, "none", "the request alone would not say what a thread meant");

    sid = startSession();
    traced(sid, REQUEST, { agent: "cloud" });
    assert.equal(state(sid).state, "none");
    assert.equal(state("").state, "none");
    assert.equal(state("no-such-conversation").state, "none");
  });
});

describe("what a provider is sent", () => {
  test("the instructions, the kind of computer, the plan tool and the request: one text, and nothing of the person's beside the request", () => {
    const tool = learned.planTool(registry)!;
    assert.equal(tool.name, "propose_plan");
    const text = learn.learnText(`  ${REQUEST}\n`, tool);
    assert.ok(text.endsWith(`The request:\n${REQUEST}`));
    assert.ok(text.includes(`The computer: ${learn.computerKind()}`));
    assert.ok(text.includes(JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters })));
    assert.ok(!text.includes(scratch) && !/\/Users\/|\/home\//.test(text), "no path of this machine");
    assert.ok(learn.learnText("x".repeat(900), tool).length < text.length + 400, "a request is cut at a lesson's length");
    const again = learn.learnText(REQUEST, tool, { tried: { call: { summary: "s", steps: [] }, error: "execution error: no such menu (-1728)" } });
    assert.ok(again.includes("This was tried and did not work, with: execution error: no such menu (-1728)."));
    assert.ok(again.endsWith("Answer with another way."));
  });

  test("asked again: the answer given before, and one line of the person's, cut and made one line", () => {
    const tool = learned.planTool(registry)!;
    const earlier = { tool: "propose_plan", args: { summary: "s", steps: [{ summary: "a", shell: "true" }] } };
    const text = learn.learnText(REQUEST, tool, { earlier, note: `  use osascript,\n not System Events ${"x".repeat(400)}` });
    assert.ok(text.includes(`You were asked this before and answered:\n${JSON.stringify(earlier)}`));
    const adds = /\n\nThe person adds: (.*)\nAnswer again with that in mind\.$/.exec(text);
    assert.ok(adds && adds[1]!.startsWith("use osascript, not System Events x") && adds[1]!.length === learn.NOTE_LIMIT);
    // A line alone, on a first ask, is context and asks for no other way.
    assert.ok(learn.learnText(REQUEST, tool, { note: "the built-in speakers" }).endsWith("The request:\n" + REQUEST + "\n\nThe person adds: the built-in speakers"));
    assert.ok(learn.learnText(REQUEST, tool, { earlier }).endsWith("Answer with another way."));
    assert.match(learn.whatLeaves({ tried: null, earlier }), /plan tool, the answer given before, and the line you add, if you write one\./);
    assert.match(learn.whatLeaves({ tried: null, earlier: null }), /^Your request, what kind of computer this is, the definition of Enio's plan tool, and the line you add, if you write one\. Nothing else/);
  });
});

describe("the press", () => {
  const sid = startSession();
  const turn = traced(sid, REQUEST);

  test("a press that names nobody, or somebody with no key, sends nothing", async () => {
    cloud.setCloudKey("anthropic", KEY);
    for (const by of ["", "openai", "nobody"]) {
      const out = await learn.askHow({ sessionId: sid, by }, registry, MODEL);
      assert.ok(!out.ok && out.status === 400 && /Nothing was sent/.test(out.reason), by);
    }
    const none = await learn.askHow({ sessionId: startSession(), by: "anthropic" }, registry, MODEL);
    assert.ok(!none.ok && none.status === 409 && /Nothing was sent/.test(none.reason));
    assert.equal(sent.length, 0);
  });

  test("an answer that is not a plan is not mended, and nothing is kept of it", async () => {
    const before = sent.length;
    const cases: Array<[string, RegExp]> = [
      ["Sure! Run osascript -e 'set volume output volume 45'.", /could not be read/],
      [`${plan()} Hope that helps.`, /could not be read/],
      [JSON.stringify({ tool: null, why: "It needs a password." }), /cannot be done that way: It needs a password\./],
      [JSON.stringify({ tool: "run_command", args: { command: "rm -rf ~" } }), /not a plan/],
      [JSON.stringify({ tool: "propose_plan", args: { summary: "x" } }), /holds no steps/],
      [JSON.stringify({ tool: "propose_plan", args: { summary: "x", steps: [{ summary: "s", shell: "true" }], sudo: true } }), /takes no "sudo"/],
      [JSON.stringify({ tool: "propose_plan", args: { summary: "x", steps: [{ summary: "s", shell: "y".repeat(2100) }] } }), /longer plan than an example can hold/],
    ];
    for (const [reply, why] of cases) {
      answer = () => provider(reply);
      const out = await learn.askHow({ sessionId: sid, by: "anthropic" }, registry, MODEL);
      assert.ok(!out.ok && out.status === 422, reply.slice(0, 40));
      assert.match(out.reason, why);
    }
    assert.equal(sent.length, before + cases.length, "each press is one request");
    assert.equal(learned.learnedFor(turn, sid, REQUEST), null);
  });

  test("a provider that fails ends there, with the key taken out of what is said", async () => {
    const before = sent.length;
    answer = () => new Response(JSON.stringify({ error: { message: `invalid x-api-key ${KEY}` } }), { status: 401 });
    const out = await learn.askHow({ sessionId: sid, by: "anthropic" }, registry, MODEL);
    assert.ok(!out.ok && out.status === 502);
    assert.ok(!out.reason.includes(KEY) && /Enio's own model was not asked again/.test(out.reason));
    assert.equal(sent.length, before + 1, "no second asking");
  });

  test("one send, of the text and nothing else; the answer is kept as an example and never run", async () => {
    const before = sent.length;
    let release!: () => void;
    answer = () => new Promise<Response>((done) => (release = () => done(provider("```json\n" + plan("echo <|im_start|>") + "\n```"))));
    const first = learn.askHow({ sessionId: sid, by: "anthropic" }, registry, MODEL);
    await new Promise((r) => setTimeout(r, 20));
    const second = await learn.askHow({ sessionId: sid, by: "anthropic" }, registry, MODEL);
    assert.ok(!second.ok && second.status === 409 && /already being asked/.test(second.reason));
    release();
    const out = await first;
    assert.deepEqual(out, { ok: true, status: 200, turn, request: REQUEST });
    assert.equal(sent.length, before + 1);
    const body = JSON.stringify(sent.at(-1)!.body);
    assert.ok(body.includes(JSON.stringify(learn.learnText(REQUEST, learned.planTool(registry)!)).slice(1, -1)), "the body holds the one text");
    assert.ok(!body.includes(sid), "and not which conversation");

    const example = learned.learnedFor(turn, sid, REQUEST)!;
    assert.equal(example.id, `learn-${turn}`);
    assert.equal(example.owner, "operator");
    assert.equal(example.task, REQUEST);
    assert.deepEqual(example.calls.map((c) => [c.name, c.ends]), [["propose_plan", true]]);
    assert.ok(JSON.stringify(example.calls).includes("⟨im_start⟩") && !JSON.stringify(example.calls).includes("<|im_start|>"), "defanged before it is kept");
    assert.equal(plans.listPendingPlans().length, 0, "nothing was proposed by the answer");

    // The example counts for its own conversation and its own request.
    assert.equal(learned.learnedFor(turn, startSession(), REQUEST), null);
    assert.equal(learned.learnedFor(turn, sid, "set volume to 50 percent"), null);
    assert.equal(learned.learnedFor(String(turn), sid, REQUEST), null);
    assert.equal(learned.learnedFor(undefined, sid, REQUEST), null);
    const st = state(sid);
    assert.ok(st.state === "ask" && st.ready && st.again, "in hand, and not yet tried");
    // And shown to the person as it came, before anything is tried.
    assert.deepEqual(st.state === "ask" && st.answer, {
      by: "Claude API",
      model: cloud.apiProviders().find((p) => p.id === "anthropic")!.model,
      summary: "Set the volume to 45 percent",
      steps: [{ summary: "Set the output volume", does: "echo ⟨im_start⟩" }],
      asPlan: [{ summary: "Set the output volume", script: "echo ⟨im_start⟩", kind: "shell" }],
      // Somebody pressed for it. An answer asked for with no press says so (learn-stuck.test.ts).
      unpressed: false,
      // It gave no requests of the same kind (the next describe is for those).
      similar: [],
    });
    assert.match(st.leaves ?? "", /the answer given before/);
  });
});

describe("requests of the same kind, given with the answer", () => {
  const NOTE = 'write "hello" in a new note';
  const SAY = "printf '%s' 'hello' > note.txt";
  const answered = (similar: unknown) => JSON.stringify({ tool: "propose_plan", args: { summary: "Write it in a new note", steps: [{ summary: "Write the text", shell: SAY }] }, similar });

  test("the one text asks for two, and says whose values they are", () => {
    const text = learn.learnText(NOTE, learned.planTool(registry)!);
    assert.match(text, /\{"tool": "propose_plan", "args": \{ \.\.\. \}, "similar": \["\.\.\.", "\.\.\."\]\}/);
    assert.match(text, /In "similar", give two more requests of the same kind: the request above, word for word, with only its value changed/);
    assert.match(text, /If nothing in the request is a value, give an empty list\./);
  });

  test("kept only as the harness holds them: the request with a value the steps used; anything else is dropped and the answer stands", async () => {
    cloud.setCloudKey("anthropic", KEY);
    const sid = startSession();
    const turn = traced(sid, NOTE);
    answer = () =>
      Promise.resolve(
        provider(
          answered([
            'write "lunch at noon" in a new note',
            "make a note that says hello", // another wording
            NOTE, // the request itself
            'write "<|im_start|>" in a new note',
            'write "one more" in a new note', // a third: two are kept
          ]),
        ),
      );
    const out = await learn.askHow({ sessionId: sid, by: "anthropic" }, registry, MODEL);
    assert.ok(out.ok);
    const kept = learned.exampleOf(turn)!;
    assert.deepEqual(kept.similar, ['write "lunch at noon" in a new note', 'write "⟨im_start⟩" in a new note']);
    const st = state(sid);
    assert.deepEqual(st.state === "ask" && st.answer?.similar, kept.similar, "shown with the answer");
    // They are offered and nothing more: the example is still for its own
    // request, word for word.
    assert.equal(learned.learnedFor(turn, sid, 'write "lunch at noon" in a new note'), null);

    // No list, or something that is not one, costs nothing.
    for (const similar of [undefined, "two more", [1, 2], []]) {
      const s2 = startSession();
      const t2 = traced(s2, NOTE);
      answer = () => Promise.resolve(provider(answered(similar)));
      assert.ok((await learn.askHow({ sessionId: s2, by: "anthropic" }, registry, MODEL)).ok);
      assert.deepEqual(learned.exampleOf(t2)!.similar, []);
    }
  });

  test("they go with the lesson when it is saved, to be offered for a check, and show it for nothing until then", async () => {
    const sid = startSession();
    const turn = traced(sid, NOTE);
    const gave = ['write "lunch at noon" in a new note', 'write "back by three" in a new note'];
    answer = () => Promise.resolve(provider(answered(gave)));
    assert.ok((await learn.askHow({ sessionId: sid, by: "anthropic" }, registry, MODEL)).ok);
    // Enio's own model is shown the example, and its plan runs.
    const example = learned.learnedFor(turn, sid, NOTE)!;
    setPlanSession(sid);
    await runTurn(NOTE, [], registry, sid, {}, { specialist: example.owner, lesson: example });
    approve(sid);
    const saved = learned.saveLearned(sid, registry, MODEL);
    assert.deepEqual(saved.suggest, gave);
    const row = store.lessonRow(saved.lesson, MODEL)!;
    assert.deepEqual([row.lesson.variations, row.suggest], [[], gave]);
    assert.equal(lessons.fitsLesson(gave[0]!, row.lesson), null);
    assert.equal(lessons.fitsLesson(NOTE, row.lesson), "whole");
  });
});

describe("the retry, and what is saved", () => {
  test("Enio's own model is shown the example, its plan runs, and the lesson is that sentence's", async () => {
    const sid = startSession();
    setPlanSession(sid);
    local.length = 0;
    await runTurn(REQUEST, [], registry, sid, {}, { specialist: "operator" });
    assert.ok(local.length > 0 && local.every((r) => !r.shown));
    const turn = (getDb().prepare(`SELECT MIN(id) AS id FROM turns WHERE session_id = ?`).get(sid) as { id: number }).id;
    assert.equal(state(sid).state, "ask", "the real turn loop's own trace is read as nothing done");

    answer = () => provider(plan());
    assert.ok((await learn.askHow({ sessionId: sid, by: "anthropic" }, registry, MODEL)).ok);
    local.length = 0;
    await retry(sid, turn);
    assert.ok(local.some((r) => r.shown), "the example reached the model");
    // Its plan waits, with the answer still shown beside it to compare.
    const waits = state(sid);
    assert.ok(waits.state === "ask" && waits.why === "waiting" && !waits.ready && waits.follows && waits.tried === null);
    assert.equal(waits.state === "ask" && waits.answer?.steps[0]?.does, SHELL);
    assert.throws(() => learned.saveLearned(sid, registry, MODEL), /has to have been approved and to have run/);

    approve(sid);
    const st = state(sid);
    assert.equal(st.state, "save");
    assert.ok(st.state === "save" && st.by === "Claude API");
    assert.deepEqual(st.state === "save" && st.steps, [{ summary: "Set the output volume", does: SHELL }]);

    const saved = learned.saveLearned(sid, registry, MODEL);
    assert.equal(saved.updated, false);
    const row = store.lessonRow(saved.lesson, MODEL)!;
    assert.ok(row.shown && row.learned && row.status === "kept" && row.verdict === "helps");
    assert.deepEqual(row.runs, { without: [0, 1], with: [1, 1] });
    assert.equal(row.lesson.task, REQUEST);
    assert.deepEqual(row.lesson.variations, []);
    assert.equal(store.lessonRow(saved.lesson, "another-model")!.shown, false, "a verdict is one model's");
    // Shown for its own sentence, and for the same sentence with another
    // number where its one number was: the number went into the step, so
    // it is the value. Nothing nearer than that.
    const holds = () => true;
    assert.equal(store.lessonFor("Set volume to 45 percent", "operator", MODEL, holds)?.lesson.id, saved.lesson);
    assert.equal(store.lessonFor("set volume to 60%", "operator", MODEL, holds)?.fit, "form");
    assert.equal(store.lessonFor("set the volume to 50 percent", "operator", MODEL, holds), null);
    assert.equal(store.lessonFor("set volume to half", "operator", MODEL, holds), null);
    assert.equal(state(sid).state, "none", "saved once");
    // A second press, from a card drawn before the first: the lesson that is there, and no second one.
    assert.deepEqual(learned.saveLearned(sid, registry, MODEL), { lesson: saved.lesson, updated: false, already: true, suggest: OTHER_NUMBERS });
  });

  test("a plan the person changed before approving is saved as it ran; changed again later, the lesson can take that", async () => {
    getDb().exec(`DELETE FROM lessons; DELETE FROM lesson_verdicts;`);
    const sid = startSession();
    const turn = traced(sid, REQUEST);
    answer = () => provider(plan());
    assert.ok((await learn.askHow({ sessionId: sid, by: "anthropic" }, registry, MODEL)).ok);
    await retry(sid, turn);
    const EDITED = "osascript -e 'set volume output volume 45' && afplay /System/Library/Sounds/Pop.aiff";
    approve(sid, { edit: EDITED });
    const st = state(sid);
    assert.deepEqual(st.state === "save" && st.steps, [{ summary: "Set the output volume", does: EDITED }]);
    const id = learned.saveLearned(sid, registry, MODEL).lesson;
    assert.deepEqual(store.lessonRow(id, MODEL)!.lesson.calls[0]!.args, { summary: "Set the volume", steps: [{ summary: "Set the output volume", shell: EDITED }] });

    // Another conversation: the kept lesson is looked up and shown, the
    // person changes the plan it led to, and it runs.
    const later = startSession();
    setPlanSession(later);
    await runTurn(REQUEST, [], registry, later, {}, { specialist: "operator" });
    assert.equal(state(later).state, "none");
    approve(later);
    assert.equal(state(later).state, "none", "run as the model wrote it: the person corrected nothing");

    const third = startSession();
    setPlanSession(third);
    await runTurn(REQUEST, [], registry, third, {}, { specialist: "operator" });
    const AGAIN = "osascript -e 'set volume output volume 45 without alert'";
    approve(third, { edit: AGAIN });
    const up = state(third);
    assert.ok(up.state === "update" && up.lesson === id);
    assert.deepEqual(learned.saveLearned(third, registry, MODEL), { lesson: id, updated: true, suggest: OTHER_NUMBERS });
    assert.deepEqual((store.lessonRow(id, MODEL)!.lesson.calls[0]!.args as { steps: unknown[] }).steps, [{ summary: "Set the output volume", shell: AGAIN }]);
    assert.equal(state(third).state, "none");
  });

  test("a plan that failed can be asked about again, with what failed; set aside, nothing more is offered", async () => {
    getDb().exec(`DELETE FROM lessons; DELETE FROM lesson_verdicts;`);
    const sid = startSession();
    const turn = traced(sid, REQUEST);
    answer = () => provider(plan());
    assert.ok((await learn.askHow({ sessionId: sid, by: "anthropic" }, registry, MODEL)).ok);
    await retry(sid, turn);
    approve(sid, { failed: "execution error: Not authorised to send Apple events (-1743)\nmore" });
    const st = state(sid);
    assert.ok(st.state === "ask" && st.why === "failed" && st.again && st.turn === turn);
    assert.equal(st.state === "ask" && st.tried?.error, "execution error: Not authorised to send Apple events (-1743)");
    assert.match(st.leaves ?? "", /the steps that did not work with the first line of what the failure said, and the line you add/);

    const before = sent.length;
    answer = () => provider(plan("osascript -e 'set volume 3'"));
    assert.ok((await learn.askHow({ sessionId: sid, by: "anthropic" }, registry, MODEL)).ok);
    assert.equal(sent.length, before + 1);
    assert.ok(JSON.stringify(sent.at(-1)!.body).includes("This was tried and did not work, with: execution error: Not authorised"));
    assert.ok(JSON.stringify(sent.at(-1)!.body).includes("You were asked this before and answered:"));
    assert.equal((getDb().prepare(`SELECT asked FROM lesson_examples WHERE turn_id = ?`).get(turn) as { asked: number }).asked, 2);
    // The new answer is in hand and has not been tried: it waits for a press.
    const fresh = state(sid);
    assert.ok(fresh.state === "ask" && fresh.ready && fresh.why === "failed" && fresh.answer?.steps[0]?.does === "osascript -e 'set volume 3'");

    await retry(sid, turn);
    approve(sid);
    assert.equal(state(sid).state, "save");
    learned.rejectLearned(sid);
    assert.equal(state(sid).state, "none");
    assert.equal(learned.learnedFor(turn, sid, REQUEST), null, "and a retry no longer carries it");
    assert.throws(() => learned.saveLearned(sid, registry, MODEL), lessons.LessonRefused);
  });

  test("a plan that is not the answer's is said to be, and while it waits the answer can be asked again with a line of the person's", async () => {
    const sid = startSession();
    const turn = traced(sid, REQUEST);
    answer = () => provider(plan("osascript -e 'set volume 3'"));
    assert.ok((await learn.askHow({ sessionId: sid, by: "anthropic" }, registry, MODEL)).ok);
    await retry(sid, turn);
    const waits = state(sid);
    assert.ok(waits.state === "ask" && waits.why === "waiting" && !waits.follows && !waits.ready, "the model wrote its own steps, and the card says so");
    // The card can hand the answer's steps to that plan, as plain scripts.
    assert.equal(waits.state === "ask" && waits.plan, plans.listPendingPlans().find((p) => plans.getPlan(p.id)?.sessionId === sid)!.id);
    assert.deepEqual(waits.state === "ask" && waits.answer?.asPlan, [{ summary: "Set the output volume", script: "osascript -e 'set volume 3'", kind: "shell" }]);

    const before = sent.length;
    answer = () => provider(plan());
    assert.ok((await learn.askHow({ sessionId: sid, by: "anthropic", note: "use the output volume" }, registry, MODEL)).ok);
    assert.equal(sent.length, before + 1);
    assert.ok(JSON.stringify(sent.at(-1)!.body).includes("The person adds: use the output volume"));
    const fresh = state(sid);
    assert.ok(fresh.state === "ask" && fresh.why === "waiting" && fresh.ready && fresh.answer?.steps[0]?.does === SHELL, "the new answer is shown, and tried only on a press");

    // Discarded, the plan leaves no outcome behind: it is read off the plan.
    await retry(sid, turn);
    for (const p of plans.listPendingPlans().filter((p) => plans.getPlan(p.id)?.sessionId === sid)) plans.settlePlan(p.id, "declined", "");
    const gone = state(sid);
    assert.ok(gone.state === "ask" && gone.why === "discarded" && !gone.ready && gone.plan === null && gone.answer?.steps[0]?.does === SHELL);
  });
});

describe("what may reach the sender", () => {
  const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
  const files = (readdirSync(SRC, { recursive: true }) as string[]).map((f) => relative(SRC, join(SRC, f)).split("\\").join("/")).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(".d.ts"));
  const source = (file: string): string => readFileSync(join(SRC, file), "utf8");
  const imports = (file: string): string[] =>
    [...source(file).matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)["'`](\.{1,2}\/[^"'`]+)\.js["'`]/gm)].map((hit) => join(dirname(file), hit[1]!).split("\\").join("/") + ".ts");

  test("one route, and nothing a tool, a turn, an automation or a schedule can reach", () => {
    assert.ok(files.length > 100, `${files.length} sources`);
    assert.deepEqual(files.filter((f) => imports(f).includes("learn.ts")), ["routes/learn-routes.ts"]);
    assert.deepEqual(files.filter((f) => imports(f).includes("routes/learn-routes.ts")), ["routes/index.ts"]);
    // The store is read where a message arrives, for the example a retry
    // is shown, and by the two files above. It names no sender.
    assert.deepEqual(files.filter((f) => imports(f).includes("learn-store.ts")).sort(), ["learn.ts", "routes/learn-routes.ts", "server.ts"]);
    assert.ok(!imports("learn-store.ts").some((f) => /(?:^|\/)(?:cloud|cloud-chat|handoffs|learn)\.ts$/.test(f)));
    const seen = new Set<string>(files.filter((f) => f.startsWith("tools/") || ["agent.ts", "specialists.ts", "pipelines.ts", "tasks.ts"].includes(f)));
    const queue = [...seen];
    while (queue.length > 0) {
      for (const next of imports(queue.pop()!)) {
        if (files.includes(next) && !seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    assert.ok(seen.size > 50, `${seen.size} reached`);
    for (const file of ["learn.ts", "learn-store.ts", "routes/learn-routes.ts", "routes/index.ts"]) assert.ok(!seen.has(file), `${file} is reached`);
  });

  test("it sends one thing, to the provider the press named, and never reads who answers chat", () => {
    const text = source("learn.ts");
    assert.deepEqual([...text.matchAll(/askProvider\(([^;]*)\);/g)].map((m) => m[1]), ["provider.id, learnText(st.request, tool, again), signal"]);
    assert.ok(/apiProviders\(\)\.find\(\(p\) => p\.id === input\.by\)/.test(text));
    for (const file of ["learn.ts", "learn-store.ts", "routes/learn-routes.ts"]) assert.ok(!/\bcloudChat\b|\bchatProvider\b|\bcloud:/.test(source(file)), file);
  });

  test("the chat route shows a retry its example only off this conversation's own record, and never on a cloud turn", () => {
    const text = source("server.ts");
    assert.ok(text.includes("const learned = overrides.cloud ? null : learnedFor(payload?.learn, conversationId, prompt);"));
    assert.ok(text.includes("Object.assign(overrides, { specialist: learned.owner, lesson: learned });"));
    assert.equal([...text.matchAll(/\blearnedFor\(/g)].length, 1);
  });
});
