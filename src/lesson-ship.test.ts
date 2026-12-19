/**
 * Teach Enio (lesson-ship.ts): one of the maintainer's lessons made one
 * that comes with Enio. The check is the real one, in its own process,
 * against a stand-in model server started here before config is read; the
 * "checkout" is the repository with its lessons folder pointed at a scratch
 * one, so nothing is written into examples/lessons.
 */
process.env.ENIO_DESKTOP = "1";

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LESSON_OPENS = "(An example, not part of this conversation";
// Shown the lesson, it proposes the plan with the request's own number;
// shown nothing, it says it cannot. So a check here finds "helps".
let helps = true;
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
    const delta =
      helps && body.tools?.length && shown && number && !afterTool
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

const scratch = mkdtempSync(join(tmpdir(), "enio-lesson-ship-"));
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
// The lessons that come with Enio, in a folder of this suite's own: the
// fixtures a check answers from, one real lesson, and room to write.
const SHIPPED = join(scratch, "lessons");
mkdirSync(join(SHIPPED, "computer"), { recursive: true });
cpSync(join(projectRoot, "examples", "lessons", "fixtures"), join(SHIPPED, "fixtures"), { recursive: true });
cpSync(join(projectRoot, "examples", "lessons", "computer", "app-quit.json"), join(SHIPPED, "computer", "app-quit.json"));
process.env.ENIO_BUILTIN_LESSONS = SHIPPED;

const lessons = await import("./lessons.js");
const store = await import("./lesson-store.js");
const ship = await import("./lesson-ship.js");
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
function mine(task: string, shell: string, summary = "Set the volume"): Lesson {
  const session = startSession();
  const turn = Number(getDb().prepare(`INSERT INTO turns (session_id, question, reply, specialist, started_at) VALUES (?, ?, 'ok', 'operator', ?)`).run(session, task, ++n).lastInsertRowid);
  return store.keepLearned(
    {
      format: lessons.LESSON_FORMAT,
      id: `mine-${turn}`,
      area: "computer",
      owner: "operator",
      task,
      calls: [{ name: "propose_plan", args: { summary, steps: [{ summary: "Set the output volume", shell }] }, result: "Proposed, not run. The user has been shown this plan and must approve it." }],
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
const VOLUME = "osascript -e 'set volume output volume 45'";
const refused = (fn: () => unknown, what: RegExp) => assert.throws(fn, (err: unknown) => err instanceof lessons.LessonRefused && what.test((err as Error).message));
const files = () => readdirSync(join(SHIPPED, "computer")).sort();

describe("the maintainer's switch", () => {
  test("is off until turned on from a terminal, and off wherever there is no checkout to write into", () => {
    assert.equal(ship.maintainerOn(), false);
    ship.setMaintainer(true);
    assert.equal(ship.maintainerOn(), true);
    assert.ok(existsSync(join(process.env.ENIO_MACHINE_STATE_DIR!, "maintainer.json")), "kept with this computer's state, which is not exported");
    process.env.ENIO_BUILTIN_LESSONS = join(scratch, "no-such-folder");
    assert.equal(ship.maintainerOn(), false, "the file says on, and there is nowhere to write");
    refused(() => ship.setMaintainer(true), /not a checkout/);
    process.env.ENIO_BUILTIN_LESSONS = SHIPPED;
    ship.setMaintainer(false);
    assert.equal(ship.maintainerOn(), false);
  });
});

describe("a lesson of the person's as the file that would ship", () => {
  test("its one number is the value: it is checked on its own sentence with two other numbers", () => {
    const lesson = mine("Set volume to 45 percent", VOLUME);
    assert.deepEqual(ship.numberVariations(lesson), ["Set volume to 30 percent", "Set volume to 65 percent"]);
    assert.deepEqual(ship.numberVariations({ ...lesson, task: "Set volume to 30 percent", calls: [{ ...lesson.calls[0]!, args: { summary: "Set the volume", steps: [{ summary: "Set", shell: "osascript -e 'set volume output volume 30'" }] } }] }), [
      "Set volume to 65 percent",
      "Set volume to 10 percent",
    ]);
    // A number that did not go into the steps is not the value, and a
    // sentence with no number has nothing to vary.
    assert.equal(ship.numberVariations({ ...lesson, task: "Set volume to 99 percent" }), null);
    assert.equal(ship.numberVariations({ ...lesson, task: "Mute the sound" }), null);
    assert.equal(ship.suggestedName("Set volume to 45 percent"), "set-volume-percent");
    assert.equal(ship.suggestedName("45 %"), "");

    const draft = ship.shipDraft(lesson.id, "volume-quiet", [], registry, MODEL);
    assert.equal(draft.checkedOn, "another number");
    assert.ok(draft.file.endsWith(join("computer", "volume-quiet.json")));
    assert.deepEqual([draft.lesson.id, draft.lesson.owner, draft.lesson.task, draft.lesson.fixtures, draft.lesson.variations], [
      "volume-quiet",
      "operator",
      "Set volume to 45 percent",
      ["plain-mac"],
      ["Set volume to 30 percent", "Set volume to 65 percent"],
    ]);
    assert.deepEqual(Object.keys(draft.lesson.measured), [], "nothing is measured until a check says so");
    assert.deepEqual(files(), ["app-quit.json"], "and nothing was written");
  });

  test("is refused with every reason: whose it is, its name, what it holds of a real person, what it would be checked on", () => {
    const lesson = mine("Set volume to 45 percent", VOLUME);
    refused(() => ship.shipDraft("mine-99999", "volume-quiet", [], registry, MODEL), /None of your lessons/);
    refused(() => ship.shipDraft("app-quit", "volume-quiet", [], registry, MODEL), /None of your lessons/);
    refused(() => ship.shipDraft(lesson.id, "Volume Quiet", [], registry, MODEL), /lower-case letters/);
    refused(() => ship.shipDraft(lesson.id, "mine-12", [], registry, MODEL), /lower-case letters/);
    refused(() => ship.shipDraft(lesson.id, "app-quit", [], registry, MODEL), /already comes with Enio/);

    const personal = mine("Copy the report to sam@samrivers.com", "cp /Users/sam/Documents/report.pdf /Volumes/Out && open https://samrivers.com/in", "Copy the report");
    try {
      ship.shipDraft(personal.id, "report-copy", ["Copy the notes to sam@samrivers.com", "Send the report over"], registry, MODEL);
      assert.fail("a lesson holding a person's address and folder was let through");
    } catch (err) {
      assert.ok(err instanceof lessons.LessonRefused);
      const said = (err as Error).message;
      assert.match(said, /the request: it holds an address/);
      assert.match(said, /request 1 to check on: it holds an address/);
      assert.match(said, /call 1's shell: it holds a home folder's path/, "every reason, not the first");
    }

    const words = mine("Mute the sound", "osascript -e 'set volume output muted true'", "Mute");
    refused(() => ship.shipDraft(words.id, "sound-mute", [], registry, MODEL), /two more requests/);
    refused(() => ship.shipDraft(words.id, "sound-mute", ["Silence the speakers"], registry, MODEL), /two more requests/);
    refused(() => ship.shipDraft(words.id, "sound-mute", ["Mute the sound", "Silence the speakers"], registry, MODEL), /different request/);
    assert.equal(ship.shipDraft(words.id, "sound-mute", ["Silence the speakers", " Turn  the sound off "], registry, MODEL).lesson.variations[1], "Turn the sound off");

    store.setStatus(lesson.id, "struck");
    refused(() => ship.shipDraft(lesson.id, "volume-quiet", [], registry, MODEL), /struck/);
    assert.deepEqual(files(), ["app-quit.json"]);
  });
});

describe("checked, then written by a second press", () => {
  test("a check that finds it helps writes nothing; the write puts the file in the checkout with that verdict, once", async () => {
    const lesson = mine("Set volume to 45 percent", VOLUME);
    helps = true;
    refused(() => jobs.writeShip(), /no checked lesson/);
    const job = await jobs.startShip(lesson.id, "volume-quiet", [], 1, registry);
    assert.deepEqual([job.kind, job.lesson, job.asked, job.ship?.from, job.ship?.checkedOn], ["ship", "volume-quiet", 4, lesson.id, "another number"]);
    assert.throws(() => jobs.writeShip(), jobs.JobBusy, "not while it is being checked");
    for (let i = 0; i < 600 && jobs.jobState()?.running; i++) await new Promise((r) => setTimeout(r, 50));
    const done = jobs.jobState()!;
    assert.equal(done.error, null);
    assert.equal(done.verdict, "helps");
    assert.deepEqual(done.tally, { without: [0, 2], with: [2, 2] });
    assert.deepEqual(done.runs.map((r) => `${r.arm}:${r.ok}`), ["without:false", "with:true", "without:false", "with:true"]);
    assert.ok(done.runs.every((r) => r.lesson === "volume-quiet") && done.runs.some((r) => r.calls.length === 1), "the calls are there to be read");
    assert.ok(done.ship!.writes && /shown to everybody/.test(done.ship!.says) && /real person's name/.test(done.ship!.readFirst));
    assert.equal(done.ship!.written, null);
    assert.deepEqual(files(), ["app-quit.json"], "the check wrote nothing");
    assert.equal(store.lessonRow("volume-quiet", MODEL), null);

    const written = jobs.writeShip();
    assert.ok(written.ship!.written?.endsWith(join("computer", "volume-quiet.json")));
    assert.deepEqual(files(), ["app-quit.json", "volume-quiet.json"]);
    const held = JSON.parse(readFileSync(join(SHIPPED, "computer", "volume-quiet.json"), "utf8"));
    assert.deepEqual(held.measured, { "stand-in": "helps" });
    assert.deepEqual([held.task, held.variations, held.fixtures, held.reported], ["Set volume to 45 percent", ["Set volume to 30 percent", "Set volume to 65 percent"], ["plain-mac"], {}]);
    assert.deepEqual(Object.keys(held.calls[0]), ["name", "args", "result"]);

    // It comes with Enio now: read by the loader, shown on this model, and
    // the person's own lesson is as it was.
    assert.deepEqual(lessons.shippedLessons().refused, []);
    const row = store.lessonRow("volume-quiet", MODEL)!;
    assert.deepEqual([row.pool, row.verdict, row.from, row.shown], ["shipped", "helps", "file", true]);
    assert.equal(store.lessonRow(lesson.id, MODEL)?.status, "kept");

    // A second press is the same answer and no second file; another lesson
    // under that name is refused before anything is asked.
    assert.equal(jobs.writeShip().ship!.written, written.ship!.written);
    await assert.rejects(jobs.startShip(lesson.id, "volume-quiet", [], 1, registry), /already comes with Enio/);
    refused(() => ship.writeShipped(row.lesson, MODEL, "helps"), /already there/);
  });

  test("a check that finds no help writes nothing, and the write is refused", async () => {
    const lesson = mine("Set volume to 45 percent", VOLUME);
    helps = false;
    try {
      await jobs.startShip(lesson.id, "volume-other", [], 1, registry);
      for (let i = 0; i < 600 && jobs.jobState()?.running; i++) await new Promise((r) => setTimeout(r, 50));
      const done = jobs.jobState()!;
      assert.equal(done.verdict, "no_help");
      assert.ok(!done.ship!.writes && /did not help/.test(done.ship!.says));
      refused(() => jobs.writeShip(), /did not help/);
      refused(() => ship.writeShipped(ship.shipDraft(lesson.id, "volume-other", [], registry, MODEL).lesson, MODEL, "no_help"), /did not help/);
      assert.ok(!files().includes("volume-other.json"));
    } finally {
      helps = true;
    }
  });

  test("a file the loader would not take is taken away again", () => {
    const lesson = mine("Set volume to 45 percent", VOLUME);
    const draft = ship.shipDraft(lesson.id, "volume-third", [], registry, MODEL).lesson;
    // In a folder that is not its area's: written, read back, refused, removed.
    refused(() => ship.writeShipped({ ...draft, area: "code" }, MODEL, "helps"), /taken away again/);
    assert.ok(!existsSync(join(SHIPPED, "code", "volume-third.json")));
  });
});

describe("the window's presses", () => {
  let base = "";
  let server: ReturnType<typeof createServer>;
  let caller: "main" | "device" | undefined = "main";
  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; data: any }> => {
    if (!base) {
      const { handle } = await import("./routes/lessons-routes.js");
      server = createServer(async (req, res) => {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (!(await handle(req, res, url, { registry: () => registry, turnRunning: () => false, caller }))) {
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

  test("are offered to Enio's own key with the switch on, and to nobody else", async () => {
    const lesson = mine("Set volume to 45 percent", VOLUME);
    ship.setMaintainer(false);
    assert.equal((await call("GET", "/lessons")).data.maintainer, false);
    assert.deepEqual((await call("GET", `/lessons/ship?id=${lesson.id}`)).data, { maintainer: false });
    assert.equal((await call("POST", "/lessons/ship", { id: lesson.id, name: "volume-window" })).status, 403);
    assert.equal((await call("POST", "/lessons/ship/write")).status, 403);

    ship.setMaintainer(true);
    for (const who of ["device", undefined] as const) {
      caller = who;
      assert.equal((await call("GET", "/lessons")).data.maintainer, false, `${who}`);
      assert.equal((await call("POST", "/lessons/ship", { id: lesson.id, name: "volume-window" })).status, 403, "a paired phone does not write into a checkout");
      assert.equal((await call("POST", "/lessons/ship/write")).status, 403);
    }
    caller = "main";
    assert.equal((await call("GET", "/lessons")).data.maintainer, true);
    assert.deepEqual((await call("GET", `/lessons/ship?id=${lesson.id}`)).data, { maintainer: true, name: "set-volume-percent", variations: ["Set volume to 30 percent", "Set volume to 65 percent"] });
    assert.deepEqual((await call("GET", "/lessons/ship?id=app-quit")).data, { maintainer: true }, "one that came with Enio is not the person's to ship");

    const bad = await call("POST", "/lessons/ship", { id: lesson.id, name: "Not A Name" });
    assert.equal(bad.status, 400);
    const started = await call("POST", "/lessons/ship", { id: lesson.id, name: "volume-window", reps: 1 });
    assert.equal(started.status, 202);
    assert.equal(started.data.job.kind, "ship");
    assert.equal((await call("POST", "/lessons/ship", { id: lesson.id, name: "volume-again", reps: 1 })).status, 409, "one check at a time");
    assert.equal((await call("POST", "/lessons/ship/write")).status, 409);
    for (let i = 0; i < 600 && (await call("GET", "/lessons/job")).data.job.running; i++) await new Promise((r) => setTimeout(r, 50));
    const wrote = await call("POST", "/lessons/ship/write");
    assert.equal(wrote.status, 200);
    assert.ok(wrote.data.job.ship.written.endsWith("volume-window.json"));
    assert.ok(files().includes("volume-window.json"));
    ship.setMaintainer(false);
  });
});

describe("who may reach it", () => {
  const read = (file: string) => readFileSync(join(projectRoot, "src", file), "utf8");
  const sources = readdirSync(join(projectRoot, "src"), { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));

  test("the terminal's command, the window's job and its route: no tool, turn, automation or schedule", () => {
    assert.ok(sources.length > 100, `${sources.length} sources walked`);
    const who = (name: string) => sources.filter((f) => new RegExp(`["/]${name}\\.js"`).test(read(f))).sort();
    assert.deepEqual(who("lesson-ship"), ["lesson-jobs.ts", "lessons-cli.ts", "routes/lessons-routes.ts"]);
    // The switch is turned on from a terminal and by nothing else, and the
    // file is written by the two presses that follow a check.
    const names = (word: string) => sources.filter((f) => new RegExp(`\\b${word}\\b`).test(read(f))).sort();
    assert.deepEqual(names("setMaintainer"), ["lesson-ship.ts", "lessons-cli.ts"]);
    assert.deepEqual(names("writeShipped"), ["lesson-jobs.ts", "lesson-ship.ts", "lessons-cli.ts"]);
    assert.deepEqual(names("writeShip"), ["lesson-jobs.ts", "routes/lessons-routes.ts"]);
  });

  test("it asks no model itself and names no provider or sender", () => {
    const source = read("lesson-ship.ts");
    const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]!);
    assert.ok(imports.length >= 5);
    for (const from of imports) assert.ok(!/(?:^|\/)(?:cloud|cloud-chat|handoffs|agent|teach|model|learn|lesson-run|lesson-check-worker)\.js$/.test(from), `lesson-ship.ts imports ${from}`);
    assert.ok(!/\bimport\s*\(/.test(source), "and imports nothing at run time");
    assert.ok(!/\bfetch\s*\(/.test(source));
  });
});
