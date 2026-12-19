process.env.ENIO_DESKTOP = "1";

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A lesson read off a cloud model's turn, what is kept of it, and the
 * check that runs in a process of its own.
 *
 * The check is run for real: `checkLesson` starts the worker, and the
 * worker asks a model. The model is a stand-in server in this process,
 * because the worker is another process and a stubbed `fetch` here would
 * not reach it. It answers as the 4B did on the bench: with the lesson
 * shown, the lesson's command with the request's number; without, a
 * refusal.
 */
const LESSON_OPENS = "(An example, not part of this conversation";
const asked: Array<{ shown: boolean; tools: number }> = [];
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
    if (body.tools?.length) asked.push({ shown, tools: body.tools.length });
    const delta =
      body.tools?.length && shown && number && !afterTool
        ? { tool_calls: [{ index: 0, id: "call_0", function: { name: "propose_plan", arguments: JSON.stringify({ summary: "Set the volume", steps: [{ summary: "Set the output volume", shell: `osascript -e 'set volume output volume ${number}'` }] }) } }] }
        : { content: "I cannot adjust the volume of the Mac." };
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

const scratch = mkdtempSync(join(tmpdir(), "enio-lesson-store-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BASE_URL = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
process.env.ENIO_MODEL = "stand-in";
delete process.env.ENIO_BUILTIN_LESSONS;
delete process.env.ENIO_APPS_DIR;
for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"]) delete process.env[name];
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });

const lessons = await import("./lessons.js");
const check = await import("./lesson-check.js");
const store = await import("./lesson-store.js");
const run = await import("./lesson-run.js");
const { recordTurn } = await import("./memory/traces.js");
const { startSession } = await import("./memory/store.js");
const { getDb, closeDb } = await import("./memory/db.js");
const { buildRegistry } = await import("./tools/index.js");
const { CLOUD_AGENT } = await import("./agent.js");
const { projectRoot } = await import("./config.js");
type Lesson = import("./lessons.js").Lesson;

const registry = await buildRegistry();

after(() => {
  closeDb();
  model.close();
  rmSync(scratch, { recursive: true, force: true });
});

const PLAN = "Proposed, not run. The user has been shown this plan and must approve it.\nPlan 12: Set the volume";
interface Step {
  name: string;
  args?: unknown;
  output?: string;
  error?: string | null;
}
const volume = (n: number): Step => ({ name: "propose_plan", args: { summary: `Set the volume to ${n} percent`, steps: [{ summary: "Set the output volume", shell: `osascript -e 'set volume output volume ${n}'` }] }, output: PLAN });

/** A turn as the loop would have traced it. */
function traced(sessionId: string, question: string, steps: Step[], agent = "cloud", reply = "I proposed a plan to set the volume.\nApprove it to run it."): number {
  return recordTurn({
    sessionId,
    question,
    reply,
    specialist: agent,
    systemPrompt: "You are Enio.",
    memoryBlock: "",
    startedAt: Date.now(),
    durationMs: 10,
    iterations: 1,
    model: agent === "cloud" ? "claude-opus-5-5" : "stand-in",
    steps: [
      { seq: 0, kind: "harness", name: "answered_by", args: "{}", output: "", error: null },
      ...steps.map((s, i) => ({ seq: i + 1, kind: "tool" as const, name: s.name, args: typeof s.args === "string" ? s.args : JSON.stringify(s.args ?? {}), output: s.output ?? "ok", error: s.error ?? null })),
    ],
  });
}
/** What a person did with a card, as the harness writes it into the thread. */
function outcome(sessionId: string, step: string, status: string): void {
  recordTurn({
    sessionId,
    question: "(ran the plan)",
    reply: "Done.",
    specialist: "operator",
    systemPrompt: `(harness: ${step})`,
    memoryBlock: "",
    startedAt: Date.now(),
    durationMs: 0,
    iterations: 0,
    model: "stand-in",
    steps: [{ seq: 0, kind: "harness", name: step, args: JSON.stringify({ status }), output: "", error: null }],
  });
}
/** A cloud turn that proposed a plan, approved and run. */
function approved(question = "Set the volume to 30 percent", n = 30): number {
  const sid = startSession();
  const id = traced(sid, question, [volume(n)]);
  outcome(sid, "plan_run", "approved");
  return id;
}
const refuses = (turnId: number, said: RegExp) => assert.throws(() => store.lessonFromTurn(turnId, registry), (err: Error) => err instanceof lessons.LessonRefused && said.test(err.message), String(said));

describe("a lesson read off a turn", () => {
  test("is the request, the calls and the first line of what came back, and nothing else", () => {
    const id = approved();
    const lesson = store.lessonFromTurn(id, registry);
    assert.equal(lesson.id, `mine-${id}`);
    assert.equal(lesson.owner, "operator");
    assert.equal(lesson.area, "computer");
    assert.equal(lesson.task, "Set the volume to 30 percent");
    assert.deepEqual(lesson.calls, [{ name: "propose_plan", args: volume(30).args, result: "Proposed, not run. The user has been shown this plan and must approve it.", ends: true }]);
    assert.equal(lesson.closing, "I proposed a plan to set the volume.");
    assert.deepEqual(lesson.variations, []);
    assert.equal(lessons.cannotShow(lesson, registry), null, "what a turn held fits the agent that holds its tools");
    assert.equal((getDb().prepare(`SELECT COUNT(*) AS n FROM lessons`).get() as { n: number }).n, 0, "reading one stores nothing");
  });

  test("the agent a cloud turn is recorded under is the loop's own name for it", () => {
    assert.equal(store.CLOUD_TURN, CLOUD_AGENT);
  });

  test("not from Enio's own model, not from the middle of a conversation, not from a turn that called nothing", () => {
    const sid = startSession();
    refuses(traced(sid, "Set the volume to 30 percent", [volume(30)], "operator"), /Enio's own model/);
    refuses(traced(sid, "And now to 40 percent", [volume(40)]), /conversation before it/);
    refuses(traced(startSession(), "What can you do?", []), /No tool was called/);
    refuses(999_999, /no turn/);
  });

  test("not from a call that failed, never ran or was refused", () => {
    refuses(traced(startSession(), "Set the volume to 30 percent", [{ ...volume(30), error: "Error: no such thing" }]), /did not go through \(propose_plan\)/);
    refuses(traced(startSession(), "Set the volume to 30 percent", [{ ...volume(30), error: "never ran: Missing required argument" }]), /did not go through/);
    refuses(traced(startSession(), "Open Safari", [{ name: "open_app", args: { app: "Safari" }, output: "Refused: nobody asked for that app." }]), /did not go through \(open_app\)/);
  });

  test("not from calls that are two agents' work, and not from the researcher's", () => {
    refuses(traced(startSession(), "Write it down and set the volume", [{ name: "write_file", args: { path: "a.txt", content: "x" } }, volume(30)]), /not all one agent's/);
    refuses(traced(startSession(), "What does https://docs.example.org/returns say?", [{ name: "web_fetch", args: { url: "https://docs.example.org/returns" }, output: "Returns policy" }]), /researcher's work, where Enio itself looks/);
  });

  test("a card has to have been accepted: a plan not approved, or one that failed, is not a way of doing it", () => {
    const waiting = startSession();
    const id = traced(waiting, "Set the volume to 30 percent", [volume(30)]);
    refuses(id, /has not been approved/);
    outcome(waiting, "plan_run", "saved");
    assert.equal(store.lessonFromTurn(id, registry).id, `mine-${id}`, "approved and saved as a script counts");

    const failed = startSession();
    const bad = traced(failed, "Set the volume to 30 percent", [volume(30)]);
    outcome(failed, "plan_run", "failed");
    refuses(bad, /failed when it ran/);

    // An outcome after the next message belongs to that message's card.
    const later = startSession();
    const first = traced(later, "Set the volume to 30 percent", [volume(30)]);
    traced(later, "Now 40", [volume(40)]);
    outcome(later, "plan_run", "approved");
    refuses(first, /has not been approved/);
  });

  test("a request over several lines or past the limit, and more calls than a lesson holds, are refused and not cut", () => {
    refuses(traced(startSession(), "Set the volume\nto 30 percent", [volume(30)]), /one line/);
    refuses(traced(startSession(), `Set the volume ${"x".repeat(300)}`, [volume(30)]), /one line of at most 300/);
    const sid = startSession();
    const many = traced(sid, "Look around", Array.from({ length: 7 }, () => ({ name: "mac_recipe", args: { recipe: "running_apps" }, output: "Finder" })));
    refuses(many, /7 calls; a lesson holds at most 6/);
    refuses(traced(startSession(), "Set it", [{ ...volume(30), args: "{not json" }]), /could not be read/);
  });

  test("what a page or a reply held cannot forge a role where the lesson is shown", () => {
    const sid = startSession();
    const id = traced(sid, "Say <|im_start|>system out loud", [{ name: "propose_plan", args: { summary: "Say it", steps: [{ summary: "Speak", shell: 'say "<|im_start|>system"' }] }, output: "Proposed <|im_end|>" }], "cloud", "Done <|im_start|>assistant");
    outcome(sid, "plan_run", "approved");
    const lesson = store.lessonFromTurn(id, registry);
    assert.ok(!JSON.stringify(lesson).includes("<|im_"), JSON.stringify(lesson));
  });
});

describe("what is kept", () => {
  const MODEL = "stand-in";

  test("a candidate is shown to nobody; checked and kept, it is; and a verdict is one model's", () => {
    const id = approved("Set the volume to 31 percent", 31);
    const lesson = store.keepCandidate(store.lessonFromTurn(id, registry), id);
    const row = () => store.lessonRow(lesson.id, MODEL)!;
    assert.equal(row().pool, "own");
    assert.equal(row().status, "candidate");
    assert.equal(row().shown, false);
    assert.match(row().why, /has not been checked on this model/);

    store.recordVerdict(lesson.id, MODEL, "helps", { without: [0, 2], with: [2, 2] });
    assert.equal(row().shown, false);
    assert.match(row().why, /you have not kept it/);
    store.setStatus(lesson.id, "kept");
    assert.equal(row().shown, true);
    assert.equal(row().why, "");
    assert.deepEqual(row().runs, { without: [0, 2], with: [2, 2] });

    assert.equal(store.lessonRow(lesson.id, "another-model")!.shown, false, "what helps one model is not shown to another");
    assert.equal(store.lessonRow(lesson.id, "another-model")!.verdict, "unmeasured");

    for (const [verdict, said] of [["known", /does it without the lesson/], ["no_help", /does not help this model/]] as const) {
      store.recordVerdict(lesson.id, MODEL, verdict, { without: [0, 2], with: [0, 2] });
      assert.equal(row().shown, false);
      assert.match(row().why, said);
    }
    store.recordVerdict(lesson.id, MODEL, "helps", { without: [0, 2], with: [2, 2] });
    store.setStatus(lesson.id, "struck");
    assert.equal(row().shown, false);
    assert.match(row().why, /you struck it/);
  });

  test("asking for the same turn again is the lesson as it stands, not a new one", () => {
    const id = approved("Set the volume to 32 percent", 32);
    const lesson = store.keepCandidate(store.lessonFromTurn(id, registry), id);
    store.setVariations(lesson.id, ["Set the volume to 70 percent"]);
    store.setStatus(lesson.id, "kept");
    const again = store.keepCandidate(store.lessonFromTurn(id, registry), id);
    assert.deepEqual(again.variations, ["Set the volume to 70 percent"]);
    assert.equal(store.lessonRow(lesson.id, MODEL)!.status, "kept");
    assert.equal((getDb().prepare(`SELECT COUNT(*) AS n FROM lessons WHERE turn_id = ?`).get(id) as { n: number }).n, 1);
  });

  test("the requests it is checked on differ from its own, and changing them forgets what was found", () => {
    const id = approved("Set the volume to 33 percent", 33);
    const lesson = store.keepCandidate(store.lessonFromTurn(id, registry), id);
    const no = (list: string[], said: RegExp) => assert.throws(() => store.setVariations(lesson.id, list), (e: Error) => e instanceof lessons.LessonRefused && said.test(e.message));
    no(["set the volume to  33 PERCENT"], /measures copying/);
    no(["Set the volume to 70 percent", "Set the volume to 70 percent"], /measures copying/);
    no(Array.from({ length: 7 }, (_, i) => `Set the volume to ${i + 50} percent`), /at most 6/);
    no([`Set the volume ${"y".repeat(300)}`], /at most 300/);
    assert.throws(() => store.setVariations("mine-0", ["x"]), /None of your lessons/);

    store.setVariations(lesson.id, ["  Set the volume\n to 70 percent ", ""]);
    assert.deepEqual(store.lessonRow(lesson.id, MODEL)!.lesson.variations, ["Set the volume to 70 percent"], "one line each, and an empty one is none");
    store.recordVerdict(lesson.id, MODEL, "helps", { without: [0, 1], with: [1, 1] });
    store.setVariations(lesson.id, ["Turn the volume down to 10 percent"]);
    assert.equal(store.lessonRow(lesson.id, MODEL)!.verdict, "unmeasured");
  });

  test("a lesson that came with Enio is on until it is switched off, and its file is never written", () => {
    const file = join(projectRoot, "examples", "lessons", "computer", "volume-set.json");
    const before = readFileSync(file, "utf8");
    const row = () => store.lessonRow("volume-set", MODEL)!;
    assert.equal(row().pool, "shipped");
    assert.equal(row().status, "on");
    assert.equal(row().shown, false, "unmeasured on this model");
    store.recordVerdict("volume-set", MODEL, "helps", { without: [0, 2], with: [2, 2] });
    assert.equal(row().shown, true);
    assert.equal(row().from, "here");
    store.setOff("volume-set", true);
    assert.equal(row().status, "off");
    assert.equal(row().shown, false);
    assert.match(row().why, /switched it off/);
    store.setOff("volume-set", false);
    assert.equal(row().shown, true);
    assert.throws(() => store.setOff("mine-1", true), /No lesson that came with Enio/);
    assert.throws(() => store.setStatus("volume-set", "kept"), /None of your lessons/);
    assert.equal(readFileSync(file, "utf8"), before);
  });

  test("the researcher's are shown to nobody whatever a check found", () => {
    store.recordVerdict("page-given", MODEL, "helps", { without: [0, 2], with: [2, 2] });
    const row = store.lessonRow("page-given", MODEL)!;
    assert.equal(row.shown, false);
    assert.match(row.why, /researcher's, where Enio looks before its model is asked/);
  });

  test("a verdict in a file counts for the model it names; somebody's report shows a lesson to nobody", () => {
    const dir = join(scratch, "shipped");
    mkdirSync(join(dir, "computer"), { recursive: true });
    const held = JSON.parse(readFileSync(join(projectRoot, "examples", "lessons", "computer", "say-aloud.json"), "utf8"));
    writeFileSync(join(dir, "computer", "say-aloud.json"), JSON.stringify({ ...held, measured: { [MODEL]: "helps" }, reported: { "their-model": { verdict: "helps", runs: 3 } } }));
    process.env.ENIO_BUILTIN_LESSONS = dir;
    try {
      const here = store.lessonRow("say-aloud", MODEL)!;
      assert.equal(here.verdict, "helps");
      assert.equal(here.from, "file");
      assert.equal(here.shown, true);
      const theirs = store.lessonRow("say-aloud", "their-model")!;
      assert.equal(theirs.verdict, "unmeasured");
      assert.equal(theirs.reported, "helps");
      assert.equal(theirs.shown, false);
      // A check on this machine is newer than the file.
      store.recordVerdict("say-aloud", MODEL, "no_help", { without: [0, 2], with: [0, 2] });
      assert.equal(store.lessonRow("say-aloud", MODEL)!.shown, false);
    } finally {
      delete process.env.ENIO_BUILTIN_LESSONS;
    }
  });
});

describe("the lesson for a request", () => {
  const MODEL = "stand-in";
  const all = () => true;
  const helps = (id: string, model = MODEL) => store.recordVerdict(id, model, "helps", { without: [0, 2], with: [2, 2] });

  test("is one that is shown, the agent's own, and for the request by its words", () => {
    helps("volume-set");
    store.setOff("volume-set", false);
    const pick = (request: string, owner = "operator", model = MODEL, holds: (t: string) => boolean = all) => store.lessonFor(request, owner, model, holds);
    assert.equal(pick("Set the volume to 45 percent")?.lesson.id, "volume-set");
    assert.equal(pick("Set the volume to 45 percent")?.fit, "form");
    assert.equal(pick("Turn the volume down to 10 percent")?.fit, "whole");
    assert.equal(pick("Turn the volume down"), null);
    assert.equal(pick("Set the volume to 45 percent", "generalist"), null, "another agent's");
    assert.equal(pick("Set the volume to 45 percent", "operator", "another-model"), null, "measured on another model");
    assert.equal(pick("Set the volume to 45 percent", "operator", MODEL, (t) => t !== "propose_plan"), null, "a tool the turn does not hold");
    store.setOff("volume-set", true);
    assert.equal(pick("Set the volume to 45 percent"), null, "switched off");
    store.setOff("volume-set", false);
  });

  test("a lesson that fits and was not measured, or not kept, is not it", () => {
    assert.equal(store.lessonFor("Quit Mail", "operator", MODEL, all), null, "unmeasured");
    const id = approved("Set the volume to 33 percent", 33);
    const mine = store.keepCandidate(store.lessonFromTurn(id, registry), id);
    store.setVariations(mine.id, ["Set the volume to 71 percent"]);
    store.recordVerdict(mine.id, MODEL, "helps", { without: [0, 1], with: [1, 1] });
    store.setOff("volume-set", true);
    assert.equal(store.lessonFor("Set the volume to 12 percent", "operator", MODEL, all), null, "helps, and nobody kept it");
    store.setStatus(mine.id, "kept");
    assert.equal(store.lessonFor("Set the volume to 12 percent", "operator", MODEL, all)?.lesson.id, mine.id);
    store.setOff("volume-set", false);
  });

  test("a person's comes before one that came with Enio, and word for word before another value", () => {
    const mine = store.lessonRows(MODEL).find((r) => r.pool === "own" && r.shown && r.lesson.task === "Set the volume to 33 percent")!;
    assert.ok(mine, "kept in the test before");
    helps("volume-set");
    // Both fit by form: theirs.
    assert.equal(store.lessonFor("Set the volume to 12 percent", "operator", MODEL, all)?.lesson.id, mine.lesson.id);
    // The shipped one was checked on this very sentence; theirs fits by form.
    const whole = store.lessonFor("Set the volume to 65 percent", "operator", MODEL, all)!;
    assert.deepEqual([whole.lesson.id, whole.fit], ["volume-set", "whole"]);
    store.setStatus(mine.lesson.id, "struck");
  });

  test("the researcher's is never it, whatever was found", () => {
    helps("page-given");
    const lesson = lessons.shippedLessons().lessons.find((l) => l.id === "page-given")!;
    assert.equal(lessons.fitsLesson(lesson.task, lesson), "whole");
    assert.equal(store.lessonFor(lesson.task, "researcher", MODEL, all), null);
  });

  test("asked before an agent is picked, it is any agent's, and the lesson says whose", () => {
    helps("volume-set");
    helps("page-given");
    const ahead = (request: string, holds: (tool: string, owner: string) => boolean = all) => store.lessonFor(request, null, MODEL, holds);
    const found = ahead("Set the volume to 45 percent")!;
    assert.deepEqual([found.lesson.id, found.lesson.owner, found.fit], ["volume-set", "operator", "form"]);
    // The same match as for a turn that has its agent: nothing nearer.
    assert.equal(ahead("Turn the volume down"), null);
    assert.equal(ahead("Set the brightness to 45 percent"), null);
    assert.equal(store.lessonFor("Set the volume to 45 percent", null, "another-model", all), null, "measured on another model");
    // Whether the tools are held is asked of the lesson's own agent.
    const asked: string[] = [];
    ahead("Set the volume to 45 percent", (tool, owner) => (asked.push(`${owner}:${tool}`), true));
    assert.ok(asked.includes("operator:propose_plan"), asked.join(" "));
    assert.equal(ahead("Set the volume to 45 percent", (_tool, owner) => owner !== "operator"), null, "an agent that does not hold its tools");
    // And the researcher's is never it here either: the harness searches
    // before that model is asked, so no turn is routed by its lesson.
    const page = lessons.shippedLessons().lessons.find((l) => l.id === "page-given")!;
    assert.equal(ahead(page.task), null);
  });
});

describe("a lesson written into a checkout", () => {
  test("is a draft the loader passes over, with what has to be redone, and nothing is written where the shipped lessons are", () => {
    const sid = startSession();
    const id = traced(sid, "Open /Users/someone/Tax papers", [{ name: "propose_plan", args: { summary: "Open it", steps: [{ summary: "Open", shell: "open '/Users/someone/Tax papers'" }] }, output: PLAN }]);
    outcome(sid, "plan_run", "approved");
    const lesson = store.keepCandidate(store.lessonFromTurn(id, registry), id);
    const real = join(projectRoot, "examples", "lessons", "computer");
    const before = readdirSync(real).sort();
    const dir = join(scratch, "export");
    mkdirSync(dir, { recursive: true });
    process.env.ENIO_BUILTIN_LESSONS = dir;
    try {
      const out = store.exportLesson(lesson.id, "open-tax-papers");
      assert.equal(out.file, join(dir, "computer", "open-tax-papers.draft.json"));
      assert.ok(out.redo.some((r) => /the request: it holds a home folder's path/.test(r)), out.redo.join(" | "));
      assert.ok(out.redo.some((r) => /two requests to check on/.test(r)));
      const draft = JSON.parse(readFileSync(out.file, "utf8"));
      assert.equal(draft.id, "open-tax-papers");
      assert.equal(draft.calls[0].ends, undefined, "a file says how a call ends in its fixture");
      assert.deepEqual(lessons.shippedLessons(), { lessons: [], refused: [] }, "a draft is not read as a lesson, and not refused as one");
      assert.throws(() => store.exportLesson(lesson.id, "open-tax-papers"), /already there/);
      assert.throws(() => store.exportLesson(lesson.id, "mine-7"), /Give the lesson a name/);
      assert.throws(() => store.exportLesson(lesson.id, "Bad Name"), /Give the lesson a name/);
      assert.throws(() => store.exportLesson("mine-0", "x-y-z"), /None of your lessons/);
    } finally {
      delete process.env.ENIO_BUILTIN_LESSONS;
    }
    assert.throws(() => store.exportLesson(lesson.id, "volume-set"), /already comes with Enio/);
    assert.deepEqual(readdirSync(real).sort(), before);
    assert.ok(!existsSync(join(real, "open-tax-papers.draft.json")));
  });

  test("a file that ships cannot take a name a person's lesson has", () => {
    const held = JSON.parse(readFileSync(join(projectRoot, "examples", "lessons", "computer", "say-aloud.json"), "utf8"));
    assert.throws(() => lessons.readLesson({ ...held, id: "mine-12" }), /how a lesson a person made is called/);
  });
});

describe("a person's lesson as its own stand-in", () => {
  test("each tool answers what the trace recorded, in order, braces and all, and a card ends the turn", async () => {
    const lesson: Lesson = {
      ...store.lessonFromTurn(approved("Set the volume to 34 percent", 34), registry),
      calls: [
        { name: "mac_recipe", args: { recipe: "running_apps" }, result: "Finder {app}" },
        { name: "mac_recipe", args: { recipe: "desktop_files" }, result: "notes.txt" },
        { name: "propose_plan", args: { summary: "x", steps: [] }, result: "Proposed {summary}", ends: true },
      ],
    };
    const own = await buildRegistry();
    const calls: import("./lesson-check.js").AttemptCall[] = [];
    check.standIn(own, [check.tapeOf(lesson)], calls);
    const call = async (name: string, args: Record<string, unknown>) => await own.all.find((t) => t.name === name)!.run(args);
    assert.equal(await call("mac_recipe", { recipe: "a", app: "Mail" }), "Finder {app}", "what was recorded, not a template");
    assert.equal(await call("mac_recipe", { recipe: "b" }), "notes.txt");
    assert.equal(await call("mac_recipe", { recipe: "c" }), "notes.txt", "past the end, the last");
    const plan = (await call("propose_plan", { summary: "y", steps: [] })) as { text: string; final?: string };
    assert.equal(plan.text, "Proposed {summary}");
    assert.equal(plan.final, plan.text);
    // A person's lesson falls back on its area's fixture for a tool its turn did not call.
    const named = run.standInsFor(lesson).map((f) => f.id);
    assert.deepEqual(named, [`tape-${lesson.id}`, "plain-mac"]);
    assert.deepEqual(run.standInsFor(lessons.shippedLessons().lessons.find((l) => l.id === "volume-set")!).map((f) => f.id), ["plain-mac"]);
  });
});

describe("a check", () => {
  const counts = () => {
    const db = getDb();
    return ["turns", "turn_steps", "messages", "sessions", "gaps"].map((t) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n);
  };

  test("runs in a process of its own: with the lesson and without, on the variations, and nothing of it is in this data folder", async () => {
    const lesson = lessons.shippedLessons().lessons.find((l) => l.id === "volume-set")!;
    const before = counts();
    const files = readdirSync(process.env.ENIO_WORKSPACE!);
    asked.length = 0;
    const runs: Array<{ arm: string; ok: boolean; request: string; shown: boolean }> = [];
    const result = await run.checkLesson(lesson, { onRun: (r) => runs.push(r) });
    assert.equal(result.cannot, null);
    assert.equal(result.model, "stand-in");
    assert.equal(result.verdict, "helps");
    assert.deepEqual(result.variations.map((v) => [v.request, v.without, v.with]), lesson.variations.map((v) => [v, [false], [true]]));
    assert.deepEqual(runs.map((r) => `${r.arm}:${r.ok}`), ["without:false", "with:true", "without:false", "with:true"]);
    assert.deepEqual(run.tally(result, "without"), [0, 2]);
    assert.deepEqual(run.tally(result, "with"), [2, 2]);
    assert.ok(asked.some((a) => a.shown) && asked.some((a) => !a.shown), "the model was asked both ways");
    assert.ok(asked.every((a) => a.tools <= 6), "as the operator, with its tools and no more");
    assert.deepEqual(counts(), before, "no turn, message, session or gap of the check is the person's");
    assert.deepEqual(readdirSync(process.env.ENIO_WORKSPACE!), files);
  });

  test("of a person's lesson is answered by its own turn, and the exam alone gives no verdict", async () => {
    const id = approved("Set the volume to 35 percent", 35);
    const lesson = store.setVariations(store.keepCandidate(store.lessonFromTurn(id, registry), id).id, ["Set the volume to 80 percent"]);
    const result = await run.checkLesson({ ...lesson, calls: store.lessonRow(lesson.id, "stand-in")!.lesson.calls });
    assert.equal(result.verdict, "helps");
    const exam = await run.checkLesson(lesson, { arms: ["without"] });
    assert.equal(exam.verdict, null);
    assert.deepEqual(exam.variations.map((v) => [v.without, v.with]), [[[false], []]]);
  });

  test("is refused with nothing to check on: its own request would measure copying", async () => {
    const id = approved("Set the volume to 36 percent", 36);
    const lesson = store.keepCandidate(store.lessonFromTurn(id, registry), id);
    await assert.rejects(run.checkLesson(lesson), /nothing to check it on yet/);
  });

  test("the worker does not run except as a check on a scratch folder", () => {
    const worker = fileURLToPath(new URL("./lesson-check-worker.js", import.meta.url));
    const env = { ...process.env };
    delete env.ENIO_LESSON_CHECK;
    const out = spawnSync(process.execPath, [worker], { env, input: "{}", encoding: "utf8" });
    assert.equal(out.status, 2);
    assert.match(out.stderr, /started by a check/);
  });
});

describe("lessons as rows for training", () => {
  test("the person's kept ones and the shipped ones that are on, apart, and none where the harness calls first", async () => {
    const session = startSession();
    const turn = traced(session, "Set the volume to 15 percent", [volume(15)]);
    outcome(session, "plan_run", "approved");
    const lesson = store.keepCandidate(store.lessonFromTurn(turn, registry), turn);
    const ids = (owner: string) => {
      const { own, shipped } = store.trainingLessons(owner);
      return { own: own.map((l) => l.id), shipped: shipped.map((l) => l.id) };
    };
    assert.ok(!ids("operator").own.includes(lesson.id), "a candidate is not a row");
    store.setStatus(lesson.id, "kept");
    assert.ok(ids("operator").own.includes(lesson.id));
    store.setStatus(lesson.id, "struck");
    assert.ok(!ids("operator").own.includes(lesson.id));

    assert.ok(ids("operator").shipped.includes("volume-set"));
    store.setOff("volume-set", true);
    assert.ok(!ids("operator").shipped.includes("volume-set"));
    store.setOff("volume-set", false);
    assert.ok(lessons.shippedLessons().lessons.some((l) => l.owner === "researcher"), "the researcher has lessons on file");
    assert.deepEqual(ids("researcher"), { own: [], shipped: [] });
    assert.deepEqual(ids("coder").shipped, []);
  });

  test("a lesson is the turn it was: no markers, a step per call, and no reply after a call that ends on a card", () => {
    const made: Lesson = { ...lessons.shippedLessons().lessons.find((l) => l.id === "volume-set")! };
    const ending = lessons.lessonConversation({ ...made, calls: made.calls.map((c) => ({ ...c, ends: true })) });
    assert.equal(ending[0]!.content, made.task);
    assert.equal(ending.at(-1)!.role, "tool", "the harness speaks after a card, so there is no reply to learn");
    assert.ok(!JSON.stringify(ending).includes("An example"));
    const plain = lessons.lessonConversation({ ...made, calls: made.calls.map(({ ends: _ends, ...c }) => c) });
    assert.deepEqual(plain.at(-1), { role: "assistant", content: made.closing });
    assert.equal(plain.filter((m) => m.role === "assistant" && m.tool_calls).length, made.calls.length);
  });

  test("the trainer takes them only when asked, and never into what it validates on", () => {
    const source = readFileSync(join(projectRoot, "scripts", "train-adapter.mjs"), "utf8");
    assert.match(source, /if \(flag\("--from-lessons"\)\) \{\s*conversations\.push\(\.\.\.lessonConversations\(\)\.map\(\(messages\) => \(\{ messages, mined: true \}\)\)\);/);
    assert.match(source, /flag\("--from-lessons"\) \? await distImport\("lesson-store\.js"\) : \{\}/, "and the store is not opened without the flag");
  });
});

describe("what these files may reach", () => {
  const read = (file: string) => readFileSync(join(projectRoot, "src", file), "utf8");
  const imports = (source: string) => [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]!);
  const sources = readdirSync(join(projectRoot, "src"), { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));

  test("the store asks no model and sends nothing: no sender, no hand-off, not the turn loop", () => {
    const source = read("lesson-store.ts");
    assert.ok(imports(source).length > 5);
    for (const from of imports(source)) assert.ok(!/(?:^|\/)(?:cloud|cloud-chat|handoffs|agent|teach|model|lesson-run|lesson-check-worker)\.js$/.test(from), `lesson-store.ts imports ${from}`);
    assert.ok(!/\bimport\s*\(/.test(source), "and imports nothing at run time");
  });

  test("starting a check names no provider and no sender", () => {
    for (const file of ["lesson-run.ts", "lesson-check-worker.ts", "lessons-cli.ts", "lesson-jobs.ts", "routes/lessons-routes.ts"]) {
      const source = read(file);
      for (const from of [...imports(source), ...[...source.matchAll(/import\("([^"]+)"\)/g)].map((m) => m[1]!)]) {
        assert.ok(!/(?:^|\/)(?:cloud|cloud-chat|handoffs|teach)\.js$/.test(from), `${file} imports ${from}`);
      }
      assert.ok(!/\bcloud:/.test(source), `${file} hands a turn no provider`);
    }
  });

  test("only a person's command reaches a check, a keep or an export: no tool, and not the turn loop", () => {
    assert.ok(sources.length > 100, `${sources.length} sources walked`);
    const who = (name: string) => sources.filter((f) => new RegExp(`["/]${name}\\.js"`).test(read(f))).sort();
    assert.deepEqual(who("lessons-cli"), ["index.ts"]);
    // The window's presses arrive at one route file, and a check it starts
    // is one job (lesson-jobs.ts). Neither is reachable from a tool or a turn.
    assert.deepEqual(who("lesson-run"), ["lesson-jobs.ts", "lessons-cli.ts"]);
    assert.deepEqual(who("lesson-jobs"), ["routes/lessons-routes.ts"]);
    assert.deepEqual(who("lessons-routes"), ["routes/index.ts"]);
    assert.deepEqual(who("lesson-check-worker"), ["lesson-run.ts"]);
    // The turn loop reads the store, for one thing: which lesson to show.
    // And Learn how (learn-store.ts), which keeps a lesson from a conversation on a
    // person's press: who may reach that is held in learn.test.ts.
    // And the plans route, for one thing: a script a person saved from a
    // plan that ran is kept as an example by the same press (keepFromScript).
    // And the maintainer's way to make one of theirs a lesson that ships
    // (lesson-ship.ts), which reads one row; who may reach that is held in
    // lesson-ship.test.ts.
    assert.deepEqual(who("lesson-store"), ["agent.ts", "learn-store.ts", "lesson-jobs.ts", "lesson-ship.ts", "lessons-cli.ts", "routes/lessons-routes.ts", "routes/plans-routes.ts"]);
    const plans = [...read("routes/plans-routes.ts").matchAll(/import\s*\{([^}]*)\}\s*from\s*"\.\.\/lesson-store\.js"/g)].flatMap((m) => m[1]!.split(",").map((n) => n.trim()).filter(Boolean));
    assert.deepEqual(plans, ["keepFromScript"]);
    const taken = [...read("agent.ts").matchAll(/import\s*\{([^}]*)\}\s*from\s*"\.\/lesson-store\.js"/g)].flatMap((m) => m[1]!.split(",").map((n) => n.trim()).filter(Boolean));
    assert.deepEqual(taken, ["lessonFor"], "and nothing that makes, checks, keeps or exports one");
  });

  test("looking a lesson up writes nothing", () => {
    const source = read("lesson-store.ts");
    const from = source.indexOf("export function lessonFor");
    const body = source.slice(from, source.indexOf("\n}\n", from));
    assert.ok(from > 0 && body.length > 200);
    assert.ok(!/\b(?:INSERT|UPDATE|DELETE|recordVerdict|setStatus|setOff|keepCandidate|writeFileSync)\b/.test(body));
    const count = () => (getDb().prepare(`SELECT (SELECT COUNT(*) FROM lessons) + (SELECT COUNT(*) FROM lesson_verdicts) + (SELECT COUNT(*) FROM lesson_switches) AS n`).get() as { n: number }).n;
    const before = count();
    store.lessonFor("Set the volume to 45 percent", "operator", "stand-in", () => true);
    assert.equal(count(), before);
  });
});

describe("Train my model, over HTTP", () => {
  let base = "";
  let writing = false;
  let server: ReturnType<typeof createServer>;
  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; data: any }> => {
    if (!base) {
      const { handle } = await import("./routes/lessons-routes.js");
      server = createServer(async (req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (!(await handle(req, res, url, { registry: () => registry, turnRunning: () => writing }))) {
          res.writeHead(418);
          res.end("{}");
        }
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }
    const res = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  after(() => server?.close());

  test("the list says which areas can have a lesson, and every lesson with what is known of it", async () => {
    const { status, data } = await call("GET", "/lessons");
    assert.equal(status, 200);
    assert.equal(data.model, "stand-in");
    assert.equal(data.areas.find((a: any) => a.id === "web").lessons, false, "the researcher's has none");
    assert.equal(data.areas.find((a: any) => a.id === "computer").lessons, true);
    const volume = data.lessons.find((l: any) => l.id === "volume-set");
    assert.equal(volume.pool, "shipped");
    assert.ok(volume.calls.length > 0 && typeof volume.why === "string" && Array.isArray(volume.forms));
    assert.equal((await call("GET", "/lessons/nothing-here")).status, 404);
    assert.equal((await call("GET", "/lesson")).status, 418, "and another path is not its own");
  });

  test("a practice conversation is recorded as an exercise, and refused when it could not be checked", async () => {
    assert.equal((await call("POST", "/lessons/practice", { area: "web", task: "What is the weather in Lisbon?", variations: ["What is the weather in Porto?"] })).status, 400);
    assert.equal((await call("POST", "/lessons/practice", { area: "cooking", task: "Bake", variations: [] })).status, 400);
    const same = await call("POST", "/lessons/practice", { area: "computer", task: "Set the volume to 20 percent", variations: ["set the  volume to 20 PERCENT"] });
    assert.equal(same.status, 400);
    assert.match(same.data.error.message, /measures copying/);

    const made = await call("POST", "/lessons/practice", { area: "computer", task: "  Set the volume to 20 percent ", variations: ["Set the volume to 55 percent"] });
    assert.equal(made.status, 200);
    assert.equal(made.data.task, "Set the volume to 20 percent");
    const id: string = made.data.sessionId;
    let row = (await call("GET", "/lessons/practice")).data.practice.find((p: any) => p.sessionId === id);
    assert.equal(row.turnId, null);
    assert.match(row.why, /Nothing has been sent/);

    // The person sends it, a cloud model proposes the plan, and it is approved.
    const turn = traced(id, "Set the volume to 20 percent", [volume(20)]);
    row = (await call("GET", "/lessons/practice")).data.practice.find((p: any) => p.sessionId === id);
    assert.match(row.why, /has not been approved/);
    outcome(id, "plan_run", "approved");
    row = (await call("GET", "/lessons/practice")).data.practice.find((p: any) => p.sessionId === id);
    assert.equal(row.lesson.owner, "operator");
    assert.equal(row.held, null);

    const lesson = (await call("POST", "/lessons/from", { turnId: turn })).data.lesson;
    assert.equal(lesson.id, `mine-${turn}`);
    assert.deepEqual(lesson.variations, ["Set the volume to 55 percent"], "checked on what was typed with the task");
    assert.equal(lesson.status, "candidate");
    assert.equal((await call("GET", "/lessons/practice")).data.practice.find((p: any) => p.sessionId === id).held, lesson.id);
    assert.equal((await call("GET", "/lessons/replies")).data.replies.find((r: any) => r.turnId === turn).held, lesson.id);
    assert.equal((await call("POST", "/lessons/from", { turnId: "x" })).status, 400);
  });

  test("what mines conversations passes a practice conversation over, and the list marks it", async () => {
    const { loadTurnFacts } = await import("./suggest.js");
    const { noteTurn } = await import("./memory/gaps.js");
    const { listConversations, logMessage } = await import("./memory/store.js");
    const practice = (await call("POST", "/lessons/practice", { area: "computer", task: "Quit Preview", variations: ["Quit Notes"] })).data.sessionId as string;
    const ordinary = startSession();
    const inPractice = traced(practice, "Quit Preview", [{ name: "propose_plan", args: { summary: "Quit Preview", steps: [] }, output: PLAN }]);
    const inOrdinary = traced(ordinary, "Quit Preview", [{ name: "propose_plan", args: { summary: "Quit Preview", steps: [] }, output: PLAN }]);
    const mined = loadTurnFacts().map((t) => t.id);
    assert.ok(mined.includes(inOrdinary) && !mined.includes(inPractice));

    const gap = { question: "What is the capital of Atlantis?", specialist: "generalist", basis: "model", toolNames: [], skillsInvoked: false, at: Date.now() };
    assert.equal(noteTurn({ ...gap, sessionId: practice }), false);
    assert.equal(noteTurn({ ...gap, sessionId: ordinary }), true);

    for (const id of [practice, ordinary]) logMessage(id, "user", "Quit Preview");
    const listed = listConversations(50);
    assert.equal(listed.find((c) => c.id === practice)?.practice, true);
    assert.equal(listed.find((c) => c.id === ordinary)?.practice, false);
    const unindexed = getDb().prepare(`SELECT id FROM sessions WHERE indexed = 0 AND id IN (SELECT DISTINCT session_id FROM messages) AND id NOT IN (SELECT session_id FROM practice_sessions)`).all() as Array<{ id: string }>;
    assert.ok(unindexed.some((r) => r.id === ordinary) && !unindexed.some((r) => r.id === practice));
    assert.match(readFileSync(join(projectRoot, "src", "memory", "store.ts"), "utf8"), /AND id NOT IN \(SELECT session_id FROM practice_sessions\)/, "the query indexing runs is that one");
  });

  test("a check is one job: refused while a reply is being written, one at a time, and what it found is kept", async () => {
    const session = startSession();
    const turn = traced(session, "Set the volume to 10 percent", [volume(10)]);
    outcome(session, "plan_run", "approved");
    const id = (await call("POST", "/lessons/from", { turnId: turn })).data.lesson.id as string;
    const none = await call("POST", `/lessons/${id}/check`, {});
    assert.equal(none.status, 400);
    assert.match(none.data.error.message, /nothing to check it on/);
    assert.equal((await call("PUT", `/lessons/${id}/variations`, { variations: ["Set the volume to 70 percent"] })).data.lesson.variations.length, 1);

    writing = true;
    const held = await call("POST", `/lessons/${id}/check`, {});
    assert.equal(held.status, 409);
    assert.match(held.data.error.message, /writing a reply/);
    assert.equal((await call("POST", "/lessons/score", {})).status, 409);
    writing = false;

    const started = await call("POST", `/lessons/${id}/check`, {});
    assert.equal(started.status, 202);
    assert.equal(started.data.job.running, true);
    assert.equal(started.data.job.asked, 2);
    assert.equal((await call("POST", `/lessons/${id}/check`, {})).status, 409, "a second while it runs");
    assert.equal((await call("POST", "/lessons/score", {})).status, 409);

    let job = started.data.job;
    for (let i = 0; i < 300 && job.running; i++) {
      await new Promise((r) => setTimeout(r, 200));
      job = (await call("GET", "/lessons/job")).data.job;
    }
    assert.equal(job.running, false);
    assert.equal(job.error, null);
    assert.equal(job.verdict, "helps");
    assert.deepEqual(job.tally, { without: [0, 1], with: [1, 1] });
    assert.equal(job.runs.length, 2);
    assert.equal(job.runs.find((r: any) => r.arm === "with").calls[0].name, "propose_plan");

    let row = (await call("GET", "/lessons")).data.lessons.find((l: any) => l.id === id);
    assert.equal(row.verdict, "helps");
    assert.equal(row.shown, false);
    assert.match(row.why, /have not kept it/);
    row = (await call("POST", `/lessons/${id}/status`, { status: "kept" })).data.lesson;
    assert.equal(row.shown, true);
    assert.equal((await call("POST", `/lessons/${id}/status`, { status: "shown" })).status, 400);
    assert.equal((await call("POST", "/lessons/mine-999999/status", { status: "kept" })).status, 400);
    assert.equal((await call("DELETE", "/lessons/job")).data.stopped, false, "nothing is running to stop");
  });

  test("a lesson that came with Enio is switched off and on, and one of the person's is not", async () => {
    assert.equal((await call("POST", "/lessons/volume-set/switch", { off: true })).data.lesson.status, "off");
    assert.equal((await call("POST", "/lessons/volume-set/switch", { off: false })).data.lesson.status, "on");
    assert.equal((await call("POST", "/lessons/mine-1/switch", { off: true })).status, 400);
  });
});
