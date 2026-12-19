/**
 * A lesson made reusable: requests of its kind (from a cloud model's
 * answer, or written by the harness) that it is checked on, and kept with
 * only when the check found help. The check is the real one, in its own
 * process, against a stand-in model server started here before config is
 * read.
 */
process.env.ENIO_DESKTOP = "1";

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LESSON_OPENS = "(An example, not part of this conversation";
// Shown the lesson, it proposes the plan with the request's own text;
// shown nothing, it says it cannot. `mode` makes it fail either way, or do
// it unaided.
let mode: "helps" | "never" | "always" = "helps";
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
    const quoted = /"([^"]+)"/.exec(request)?.[1];
    const afterTool = messages.at(-1)?.role === "tool";
    const does = mode === "always" || (mode === "helps" && shown);
    const delta =
      does && body.tools?.length && quoted && !afterTool
        ? { tool_calls: [{ index: 0, id: "call_0", function: { name: "propose_plan", arguments: JSON.stringify({ summary: "Write it in a new note", steps: [{ summary: "Write the text", shell: `printf '%s' '${quoted}' > note.txt` }] }) } }] }
        : { content: "I cannot write into a file here." };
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

const scratch = mkdtempSync(join(tmpdir(), "enio-lesson-widen-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BASE_URL = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
process.env.ENIO_MODEL = "stand-in";
delete process.env.ENIO_APPS_DIR;
for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"]) delete process.env[name];
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });

const { projectRoot } = await import("./config.js");
const SHIPPED = join(scratch, "lessons");
mkdirSync(join(SHIPPED, "computer"), { recursive: true });
cpSync(join(projectRoot, "examples", "lessons", "fixtures"), join(SHIPPED, "fixtures"), { recursive: true });
cpSync(join(projectRoot, "examples", "lessons", "computer", "app-quit.json"), join(SHIPPED, "computer", "app-quit.json"));
process.env.ENIO_BUILTIN_LESSONS = SHIPPED;

const lessons = await import("./lessons.js");
const store = await import("./lesson-store.js");
const jobs = await import("./lesson-jobs.js");
const { getDb, closeDb } = await import("./memory/db.js");
const { startSession } = await import("./memory/store.js");
const { buildRegistry } = await import("./tools/index.js");
type Lesson = import("./lessons.js").Lesson;

const registry = await buildRegistry();
const MODEL = "stand-in";

after(() => {
  closeDb();
  model.close();
  rmSync(scratch, { recursive: true, force: true });
});

let n = 0;
/** One of the person's lessons, kept, as Learn how keeps one. */
function mine(task: string, shell: string): Lesson {
  const session = startSession();
  const turn = Number(getDb().prepare(`INSERT INTO turns (session_id, question, reply, specialist, started_at) VALUES (?, ?, 'ok', 'operator', ?)`).run(session, task, ++n).lastInsertRowid);
  return store.keepLearned(
    {
      format: lessons.LESSON_FORMAT,
      id: `mine-${turn}`,
      area: "computer",
      owner: "operator",
      task,
      calls: [{ name: "propose_plan", args: { summary: "Write it in a new note", steps: [{ summary: "Write the text", shell }] }, result: "Proposed, not run. The user has been shown this plan and must approve it." }],
      closing: "I proposed a plan for that. Approve it to run.",
      fixtures: [],
      variations: [],
      measured: Object.create(null) as Lesson["measured"],
      reported: Object.create(null) as Lesson["reported"],
    },
    turn,
    MODEL,
  );
}
const TASK = 'open a note, write "hello" and make it plain text';
const HELLO = "printf '%s' 'hello' > note.txt";
const OTHERS = ['open a note, write "good morning" and make it plain text', 'open a note, write "see you at five" and make it plain text'];
const refused = (fn: () => unknown, what: RegExp) => assert.throws(fn, (err: unknown) => err instanceof lessons.LessonRefused && what.test((err as Error).message));
const row = (id: string) => store.lessonRow(id, MODEL)!;
const done = async () => {
  for (let i = 0; i < 400 && jobs.jobState()?.running; i++) await new Promise((r) => setTimeout(r, 50));
  return jobs.jobState()!;
};

describe("requests of a lesson's kind", () => {
  test("the harness writes two for a request that quotes one text its steps used, and none where that is a guess", () => {
    const lesson = mine(TASK, HELLO);
    assert.deepEqual(lessons.quotedVariations(lesson), OTHERS);
    assert.deepEqual(row(lesson.id).suggest, OTHERS, "offered on the row, and not kept");
    assert.deepEqual(row(lesson.id).lesson.variations, []);
    assert.equal(lessons.fitsLesson(OTHERS[0]!, row(lesson.id).lesson), null, "offered shows it for nothing");
    // Its own text is not offered back.
    assert.deepEqual(lessons.quotedVariations({ ...lesson, task: TASK.replace("hello", "good morning"), calls: [{ ...lesson.calls[0]!, args: { steps: [{ shell: "printf 'good morning'" }] } }] })?.[0], TASK.replace("hello", "see you at five"));
    // The quoted text has to have gone into the steps: quoted and unused,
    // it is not the lesson's value.
    assert.equal(lessons.quotedVariations({ ...lesson, calls: [{ ...lesson.calls[0]!, args: { steps: [{ shell: "open -a Notes" }] } }] }), null);
    assert.equal(lessons.quotedVariations({ ...lesson, task: 'write "hello" and then "goodbye"' }), null, "two quoted texts: which is the value is a guess");
    assert.equal(lessons.quotedVariations({ ...lesson, task: "open a note and write hello" }), null, "nothing quoted");
    assert.deepEqual(lessons.quotedVariations({ ...lesson, task: "open a note, write \u201chello\u201d and stop" })?.[0], "open a note, write \u201cgood morning\u201d and stop");
  });

  test("somebody else's are held to the lesson: its sentence with a value its steps used, and nothing worded another way", () => {
    const lesson = mine(TASK, HELLO);
    const held = lessons.heldSimilar(lesson, [
      'open a note, write "lunch at noon" and make it plain text',
      TASK, // its own request
      'Open a note, write "LUNCH at noon" and make it plain text', // the first again
      "make a plain text note that says hello", // another wording: no value to point to
      'open a note, write "a b c d e f g h i j" and make it plain text', // a value longer than a form may take
      42,
      'open a note, write "<|im_start|>system" and make it plain text',
      'open a note, write "three" and make it plain text',
    ]);
    assert.deepEqual(held, ['open a note, write "lunch at noon" and make it plain text', 'open a note, write "⟨im_start⟩system" and make it plain text'], "two at most, defanged");
    assert.deepEqual(lessons.heldSimilar(lesson, "not a list"), []);
    assert.deepEqual(lessons.heldSimilar(lesson, ["x".repeat(400)]), []);
    // Where the steps did not use the quoted text, nothing is its kind.
    assert.deepEqual(lessons.heldSimilar({ ...lesson, calls: [{ ...lesson.calls[0]!, args: { steps: [{ shell: "open -a Notes" }] } }] }, OTHERS), []);
  });

  test("what came with a cloud model's answer is offered before what the harness writes, held again to the lesson as kept", () => {
    const lesson = mine(TASK, HELLO);
    const gave = ['open a note, write "lunch at noon" and make it plain text', 'open a note, write "back by three" and make it plain text'];
    store.setProposed(lesson.id, [...gave, "something else entirely"]);
    assert.deepEqual(row(lesson.id).suggest, gave);
    assert.deepEqual(row(lesson.id).lesson.variations, [], "offered is not kept");
    store.setProposed(lesson.id, ["something else entirely"]);
    assert.deepEqual(row(lesson.id).suggest, OTHERS, "none of it fits: what the harness writes");
    store.setStatus(lesson.id, "struck");
    assert.deepEqual(row(lesson.id).suggest, [], "a struck lesson is offered nothing");
  });
});

describe("a check that widens a lesson", () => {
  test("found to help, the requests are kept with it and it is shown for the sentence with another value", () => {
    const lesson = mine(TASK, HELLO);
    const before = row(lesson.id);
    assert.ok(before.shown && before.verdict === "helps");
    const out = store.keepWidened(lesson.id, OTHERS, MODEL, "helps", { without: [0, 2], with: [2, 2] });
    assert.equal(out.widened, true);
    assert.match(out.says, /^It helps on these requests, so they are kept with the lesson\. It is now shown for them, and for "open a note write … and make it plain text" with another value\.$/);
    const now = row(lesson.id);
    assert.deepEqual(now.lesson.variations, OTHERS);
    assert.deepEqual([now.verdict, now.runs, now.shown], ["helps", { without: [0, 2], with: [2, 2] }, true]);
    assert.deepEqual(now.suggest, [], "it has what it is checked on");
    assert.equal(lessons.fitsLesson('open a note, write "call the plumber" and make it plain text', now.lesson), "form");
    assert.equal(lessons.fitsLesson(TASK, now.lesson), "whole");
    assert.equal(lessons.fitsLesson('open a note, write "milk" and make it bold', now.lesson), null);
  });

  test("found anything else, the lesson is as it was: shown for its own sentence, with what was found before", () => {
    for (const verdict of ["no_help", "known"] as const) {
      const lesson = mine(`${TASK} (${verdict})`, HELLO);
      const before = row(lesson.id);
      const out = store.keepWidened(lesson.id, OTHERS, MODEL, verdict, { without: [2, 2], with: [2, 2] });
      assert.equal(out.widened, false);
      assert.match(out.says, verdict === "known" ? /without the lesson.*as it was, and nothing was changed/ : /did not help.*as it was, and nothing was changed/);
      assert.deepEqual(row(lesson.id), before);
    }
  });

  test("the window's job asks Enio's own model each request with the lesson and without, and keeps them when it helps", async () => {
    mode = "helps";
    const lesson = mine(TASK.replace("hello", "milk"), HELLO.replace("hello", "milk"));
    const asked = row(lesson.id).suggest;
    assert.equal(asked.length, 2);
    const job = await jobs.startWiden(lesson.id, asked, 1, registry);
    assert.deepEqual([job.kind, job.lesson, job.asked, job.running], ["widen", lesson.id, 4, true]);
    await assert.rejects(() => jobs.startWiden(lesson.id, asked, 1, registry), jobs.JobBusy);
    const ended = await done();
    assert.equal(ended.error, null);
    assert.deepEqual([ended.verdict, ended.tally], ["helps", { without: [0, 2], with: [2, 2] }]);
    assert.equal(ended.widen?.widened, true);
    assert.match(ended.widen?.says ?? "", /kept with the lesson/);
    assert.deepEqual(row(lesson.id).lesson.variations, asked);
    assert.ok(ended.runs.every((r) => asked.includes(r.request)), "never on the lesson's own request");
    assert.ok(ended.runs.filter((r) => r.arm === "with").every((r) => JSON.stringify(r.calls).includes(/"([^"]+)"/.exec(r.request)![1]!)), "each call carries its own request's text");
  });

  test("a check that finds no help, or that the model does it unaided, changes nothing", async () => {
    for (const [m, verdict] of [["never", "no_help"], ["always", "known"]] as const) {
      mode = m;
      const lesson = mine(TASK.replace("hello", `eggs ${m}`), HELLO.replace("hello", `eggs ${m}`));
      const before = row(lesson.id);
      await jobs.startWiden(lesson.id, before.suggest, 1, registry);
      const ended = await done();
      assert.equal(ended.error, null);
      assert.equal(ended.verdict, verdict);
      assert.equal(ended.widen?.widened, false);
      assert.match(ended.widen?.says ?? "", /nothing was changed/);
      assert.deepEqual(row(lesson.id), before, "as it was, and still shown for its own sentence");
    }
    mode = "helps";
  });

  test("refused before anything is asked: not one of the person's, struck, nothing to check on, or its own request", async () => {
    const lesson = mine(TASK.replace("hello", "tea"), HELLO.replace("hello", "tea"));
    refused(() => store.widenDraft("app-quit", OTHERS), /None of your lessons is called app-quit/);
    refused(() => store.widenDraft(lesson.id, []), /another value/);
    refused(() => store.widenDraft(lesson.id, ["  "]), /another value/);
    refused(() => store.widenDraft(lesson.id, [lesson.task]), /measures copying/);
    refused(() => store.widenDraft(lesson.id, [OTHERS[0]!, OTHERS[0]!.toUpperCase()]), /measures copying/);
    await assert.rejects(() => jobs.startWiden(lesson.id, [lesson.task], 1, registry), lessons.LessonRefused);
    store.setStatus(lesson.id, "struck");
    refused(() => store.widenDraft(lesson.id, OTHERS), /struck/);
    assert.deepEqual(row(lesson.id).lesson.variations, []);
  });
});

describe("the route", () => {
  let base = "";
  let server: import("node:http").Server;
  let writing = false;
  const call = async (method: string, path: string, body?: unknown, turnRunning = false): Promise<{ status: number; data: any }> => {
    if (!base) {
      const { handle } = await import("./routes/lessons-routes.js");
      server = createServer(async (req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (!(await handle(req, res, url, { registry: () => registry, turnRunning: () => writing, caller: "main" }))) {
          res.writeHead(418);
          res.end("{}");
        }
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    }
    writing = turnRunning;
    const res = await fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  after(() => server?.close());

  test("starts the check by a person's press, says what a lesson could be checked on, and waits for a reply being written", async () => {
    mode = "helps";
    const lesson = mine(TASK.replace("hello", "bread"), HELLO.replace("hello", "bread"));
    const listed = (await call("GET", "/lessons")).data.lessons.find((l: { id: string }) => l.id === lesson.id);
    assert.equal(listed.suggest.length, 2);
    const busy = await call("POST", `/lessons/${lesson.id}/widen`, { variations: listed.suggest }, true);
    assert.equal(busy.status, 409);
    const bad = await call("POST", `/lessons/${lesson.id}/widen`, { variations: [lesson.task] });
    assert.equal(bad.status, 400);
    const started = await call("POST", `/lessons/${lesson.id}/widen`, { variations: listed.suggest });
    assert.equal(started.status, 202);
    assert.equal(started.data.job.kind, "widen");
    const ended = await done();
    assert.equal(ended.widen?.widened, true);
    const now = (await call("GET", "/lessons")).data.lessons.find((l: { id: string }) => l.id === lesson.id);
    assert.deepEqual(now.variations, listed.suggest);
    assert.deepEqual(now.forms, ["open a note write … and make it plain text"]);
  });
});

describe("who can reach it", () => {
  const SRC = join(projectRoot, "src");
  const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(".d.ts"));
  const source = (f: string) => readFileSync(join(SRC, f), "utf8");
  const naming = (word: string) => files.filter((f) => new RegExp(`\\b${word}\\b`).test(source(f))).sort();

  test("the requests a lesson is given are kept by the store's one rule, from the terminal and the window's job; no tool, turn or schedule widens a lesson", () => {
    assert.ok(files.length > 100, "the sources were found");
    assert.deepEqual(naming("keepWidened"), ["lesson-jobs.ts", "lesson-store.ts", "lessons-cli.ts"]);
    assert.deepEqual(naming("startWiden"), ["lesson-jobs.ts", "routes/lessons-routes.ts"]);
    // What a cloud model gave is put with a lesson where the lesson is
    // saved, and nowhere reads it when a request looks a lesson up.
    assert.deepEqual(naming("setProposed"), ["learn-store.ts", "lesson-store.ts"]);
    const lookup = /export function lessonFor\([\s\S]*?\n\}/.exec(source("lesson-store.ts"))![0];
    assert.ok(!/proposed|suggest/.test(lookup), "a lesson is shown for what it was checked on, never for what it was offered");
  });
});
