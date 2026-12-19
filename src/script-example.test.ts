import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A script saved from a plan that ran is kept as an example too
 * (lesson-store.ts, keepFromScript), through the real plan routes. The
 * failure this protects: with "set volume to 30 percent" saved as a
 * script, "set volume to 60 percent" began from nothing, because a script
 * is found by its exact words and taught the model nothing.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-script-example-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
delete process.env.ENIO_DESKTOP;
delete process.env.MAPLE_DESKTOP;
delete process.env.ENIO_AUTO_RUN;
delete process.env.MAPLE_AUTO_RUN;
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });

const plans = await import("./plans.js");
const lessons = await import("./lesson-store.js");
const store = await import("./memory/store.js");
const { getDb, closeDb } = await import("./memory/db.js");
const { setDesktopControl } = await import("./automation.js");
const { currentModelId } = await import("./model-settings.js");
const { handle } = await import("./routes/plans-routes.js");

let server: Server;
let base = "";
before(async () => {
  setDesktopControl(true);
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (!(await handle(req, res, url))) {
      res.writeHead(418);
      res.end("not owned");
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
after(() => {
  server.close();
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (path: string, body?: unknown): Promise<{ status: number; json: any }> => {
  const res = await fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  return { status: res.status, json: await res.json().catch(() => null) };
};

let n = 0;
// A plan's outcome is written into its conversation, so each is a real one.
const sessions = new Map<string, string>();
const sessionOf = (name: string): string => sessions.get(name) ?? sessions.set(name, store.startSession()).get(name)!;
/** A turn of Enio's own model that proposed a plan, as the trace holds it,
 *  and the plan, waiting. */
function proposed(name: string, request: string, said: Record<string, unknown>, opts: { source?: string; fail?: boolean } = {}) {
  const session = sessionOf(name);
  const db = getDb();
  const turn = Number(db.prepare(`INSERT INTO turns (session_id, question, reply, specialist, started_at) VALUES (?, ?, 'Here is what I would do.', 'operator', ?)`).run(session, request, ++n).lastInsertRowid);
  db.prepare(`INSERT INTO turn_steps (turn_id, seq, kind, name, args, output) VALUES (?, 0, 'tool', 'propose_plan', ?, 'Proposed, not run.')`).run(turn, JSON.stringify(said));
  const steps = (said.steps as Array<{ summary: string; shell: string }>).map((s) => ({ summary: s.summary, script: opts.fail ? "exit 3" : s.shell, kind: "shell" as const }));
  const plan = plans.proposePlan({ sessionId: session, summary: String(said.summary), kind: "shell", steps, request, source: opts.source ?? null });
  return { turn, plan };
}
const volume = (level: number) => ({ summary: `Set the system volume to ${level} percent`, steps: [{ summary: `Set output volume to ${level}%`, shell: `true ${level}` }] });
const count = () => (getDb().prepare(`SELECT COUNT(*) AS n FROM lessons`).get() as { n: number }).n;
const every = () => true;

describe("a script saved from a plan that ran", () => {
  test("is kept as an example: the same sentence with another number is its agent's, with the model's call shown", async () => {
    const { turn, plan } = proposed("s-first", "set volume to 30 percent", volume(30));
    const out = await call(`/plans/${plan.id}/save`, { name: "volume_thirty" });
    assert.equal(out.status, 200);
    assert.equal(out.json.savedAs, "volume_thirty");
    assert.deepEqual(out.json.example, { kept: true, lesson: `mine-${turn}`, form: "set volume to … percent" });

    // The same words are still the script's, by the exact match it has
    // always had; the sentence with another number is the example's.
    assert.equal(plans.matchSavedRecipe("set volume to 30 percent")?.name, "volume_thirty");
    assert.equal(plans.matchSavedRecipe("set volume to 60 percent"), null);
    const picked = lessons.lessonFor("set volume to 60 percent", null, currentModelId(), every);
    assert.equal(picked?.lesson.id, `mine-${turn}`);
    assert.equal(picked?.lesson.owner, "operator");
    assert.deepEqual(picked?.lesson.calls.map((c) => [c.name, c.args, c.ends]), [["propose_plan", volume(30), true]]);
    assert.equal(lessons.lessonFor("turn the volume down", null, currentModelId(), every), null);

    // And the row says what was seen: done with no example, not yet asked with it.
    const row = lessons.lessonRow(`mine-${turn}`, currentModelId())!;
    assert.deepEqual([row.shown, row.script, row.learned, row.verdict], [true, true, false, "helps"]);
    assert.deepEqual(row.runs, { without: [1, 1], with: [0, 0] });
  });

  test("a cloud model's plan saved as a script is not counted as Enio's own model's, and the Learn card's save finds it kept", async () => {
    // The owner's: Gemini did the request for one reply, the plan ran, they
    // pressed "Run without asking next time", and then Save lesson on the
    // card under it. The lesson said their own model wrote the steps, and
    // the card said the plan had to have run.
    const { turn, plan } = proposed("s-cloud", "dim the keyboard light to 40 percent", { summary: "Dim the keyboard light to 40 percent", steps: [{ summary: "Set the keyboard light to 40%", shell: "true 40" }] });
    getDb().prepare(`UPDATE turns SET specialist = 'cloud' WHERE id = ?`).run(turn);
    const out = await call(`/plans/${plan.id}/save`, { name: "keyboard_forty" });
    assert.equal(out.status, 200);
    assert.equal(out.json.example?.lesson, `mine-${turn}`);
    const row = lessons.lessonRow(`mine-${turn}`, currentModelId())!;
    assert.deepEqual([row.shown, row.script, row.verdict], [true, true, "helps"]);
    assert.deepEqual(row.runs, { without: [0, 0], with: [0, 0] }, "nothing was seen of Enio's own model");

    const learned = await import("./learn-store.js");
    const { buildRegistry } = await import("./tools/index.js");
    const before = count();
    const saved = learned.saveLearned(sessionOf("s-cloud"), await buildRegistry(), currentModelId());
    assert.deepEqual({ lesson: saved.lesson, updated: saved.updated, already: saved.already }, { lesson: `mine-${turn}`, updated: false, already: true });
    assert.equal(count(), before, "and no second lesson");
  });

  test("a sentence a lesson of the person's already answers keeps no second one", async () => {
    const before = count();
    const { plan } = proposed("s-again", "set volume to 45 percent", volume(45));
    const out = await call(`/plans/${plan.id}/save`, { name: "volume_forty_five" });
    assert.equal(out.json.example.kept, true);
    assert.match(out.json.example.lesson, /^mine-\d+$/);
    assert.equal(count(), before);
  });

  test("changed before it ran, the example holds the steps that ran", async () => {
    const { turn, plan } = proposed("s-edited", "make a folder called 7 reports", { summary: "Make the folder", steps: [{ summary: "Make it", shell: "false" }] });
    const out = await call(`/plans/${plan.id}/save`, { name: "seven_reports", steps: [{ summary: "Make it", script: "true 7", kind: "shell" }] });
    assert.equal(out.json.example.kept, true);
    const lesson = lessons.lessonRow(`mine-${turn}`, currentModelId())!.lesson;
    assert.deepEqual(lesson.calls[0]!.args, { summary: "Make the folder", steps: [{ summary: "Make it", shell: "true 7" }] });
  });

  test("greenlit, the same: the press that makes it a safe script keeps the example", async () => {
    const { turn, plan } = proposed("s-green", "set brightness to 40 percent", { summary: "Set the brightness", steps: [{ summary: "Set it to 40", shell: "true 40" }] });
    assert.equal((await call(`/plans/${plan.id}/approve`)).json.example, undefined, "a run that saves nothing keeps nothing");
    const lit = await call(`/plans/${plan.id}/greenlight`);
    assert.equal(lit.status, 200);
    assert.deepEqual(lit.json.example, { kept: true, lesson: `mine-${turn}`, form: "set brightness to … percent" });
  });

  test("the script is saved and no example kept: a request with a conversation before it, and the reason is said", async () => {
    const before = count();
    proposed("s-thread", "what is on my screen", volume(1));
    const { plan } = proposed("s-thread", "now set contrast to 20 percent", { summary: "Set the contrast", steps: [{ summary: "Set it", shell: "true 20" }] });
    const out = await call(`/plans/${plan.id}/save`, { name: "contrast_twenty" });
    assert.equal(out.json.savedAs, "contrast_twenty");
    assert.equal(out.json.example.kept, false);
    assert.match(out.json.example.why, /came after others in its conversation/);
    assert.equal(count(), before);
  });

  test("nothing for a plan the harness compiled, or one that failed", async () => {
    const before = count();
    const compiled = proposed("s-compiled", "remind me to call 5 people", volume(5), { source: "reminder" });
    assert.equal((await call(`/plans/${compiled.plan.id}/save`, { name: "call_people" })).json.example, undefined);
    const failed = proposed("s-failed", "set balance to 50 percent", volume(50), { fail: true });
    const out = await call(`/plans/${failed.plan.id}/save`, { name: "balance_fifty" });
    assert.equal(out.json.savedAs ?? null, null);
    assert.equal(out.json.example, undefined);
    assert.equal(count(), before);
  });
});
