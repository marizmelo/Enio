import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * The steps view under a reply: the turn found by what the window holds of
 * it, and what of its trace is handed over.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-turn-steps-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "builtin-skills");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-such-mcp.json");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_WORKSPACE = join(scratch, "workspace");
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });

const { closeDb } = await import("./memory/db.js");
const { recordTurn, shownTurn } = await import("./memory/traces.js");
const routes = await import("./routes/memory-routes.js");

after(() => {
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

const turn = (sessionId: string, question: string, reply: string, output = "Today, Friday 18 December:\nno events") =>
  recordTurn({
    sessionId,
    question,
    reply,
    specialist: "operator",
    systemPrompt: "SECRET-INSTRUCTIONS",
    memoryBlock: "SECRET-MEMORY",
    startedAt: 1_800_000_000_000,
    durationMs: 15_458,
    iterations: 2,
    model: "a-model",
    steps: [
      { seq: 0, kind: "model", durationMs: 13_450 },
      { seq: 1, kind: "tool", name: "mac_recipe", args: '{"recipe": "todays_events"}', output, durationMs: 1195 },
      { seq: 2, kind: "model", rawContent: reply, durationMs: 813 },
      { seq: 3, kind: "harness", name: "router", args: '{"specialist":"operator","via":"mention"}' },
    ],
  });

/** One POST to the route, answered into memory. */
async function post(body: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const req = Object.assign(Readable.from([Buffer.from(body)]), { method: "POST", headers: {} }) as unknown as IncomingMessage;
  let status = 0;
  let text = "";
  const res = {
    writeHead(code: number) {
      status = code;
      return res;
    },
    setHeader() {},
    end(chunk?: string) {
      text = chunk ?? "";
    },
  } as unknown as ServerResponse;
  const owned = await routes.handle(req, res, new URL("http://x/memory/steps"));
  assert.equal(owned, true);
  return { status, json: JSON.parse(text || "{}") as Record<string, unknown> };
}

describe("the steps behind a reply", () => {
  test("found by the conversation, the question and the reply, in order, with what each step was", () => {
    const id = turn("s1", "What is on my calendar today?", "Nothing scheduled today.");
    const got = shownTurn("s1", "What is on my calendar today?", "Nothing scheduled today.");
    assert.ok(got);
    assert.equal(got.id, id);
    assert.equal(got.agent, "operator");
    assert.equal(got.model, "a-model");
    assert.equal(got.durationMs, 15_458);
    assert.deepEqual(got.steps.map((s) => [s.kind, s.name, s.durationMs]), [
      ["model", null, 13_450],
      ["tool", "mac_recipe", 1195],
      ["model", null, 813],
      ["harness", "router", 0],
    ]);
    assert.equal(got.steps[1]!.args, '{"recipe": "todays_events"}');
    assert.match(got.steps[1]!.output ?? "", /no events/);
    assert.equal(got.steps[2]!.said, "Nothing scheduled today.");
  });

  test("the window's message carries the agent it was sent to; the trace does not", () => {
    const got = shownTurn("s1", "@operator What is on my calendar today?", "Nothing scheduled today.");
    assert.equal(got?.steps.length, 4);
  });

  test("the newest turn of that question when the reply shown is not the one stored, and never another conversation's", () => {
    const newer = turn("s1", "What is on my calendar today?", "Still nothing.");
    assert.equal(shownTurn("s1", "What is on my calendar today?", "a reply edited since")?.id, newer);
    assert.equal(shownTurn("s2", "What is on my calendar today?", "Nothing scheduled today."), null);
    assert.equal(shownTurn("s1", "Something never asked", "Nothing scheduled today."), null);
    assert.equal(shownTurn("s1", "", ""), null);
  });

  test("what the turn was given is not handed over, and a long result is cut and says so", () => {
    turn("s3", "read the page", "done", "x".repeat(9000));
    const got = shownTurn("s3", "read the page", "done");
    assert.ok(got);
    assert.doesNotMatch(JSON.stringify(got), /SECRET/);
    const out = got.steps[1]!.output ?? "";
    assert.ok(out.length < 4200, String(out.length));
    assert.match(out, /5000 more characters/);
  });

  test("over HTTP: the turn, no record, and a body that cannot be read", async () => {
    const ok = await post(JSON.stringify({ sessionId: "s1", question: "@operator What is on my calendar today?", reply: "Still nothing." }));
    assert.equal(ok.status, 200);
    assert.equal((ok.json.steps as unknown[]).length, 4);
    // A reading's step carries the script behind its name, as it is today.
    const reading = (ok.json.steps as Array<{ name: string | null; ran?: { script: string; saved: boolean } | null }>)[1]!;
    assert.equal(reading.name, "mac_recipe");
    assert.match(reading.ran?.script ?? "", /tell application "Calendar"/);
    assert.equal(reading.ran?.saved, false);
    // A name nothing has, and a step that is no reading, carry none.
    turn("s4", "read the thing", "ok").valueOf();
    const { getDb } = await import("./memory/db.js");
    getDb().prepare("UPDATE turn_steps SET args = ? WHERE name = 'mac_recipe' AND turn_id = (SELECT max(id) FROM turns)").run('{"recipe":"no_such_reading"}');
    const gone = await post(JSON.stringify({ sessionId: "s4", question: "read the thing", reply: "ok" }));
    const goneSteps = gone.json.steps as Array<{ ran?: unknown }>;
    assert.equal(goneSteps[1]!.ran, null);
    assert.equal("ran" in goneSteps[0]!, false);
    const none = await post(JSON.stringify({ sessionId: "nobody", question: "q", reply: "r" }));
    assert.equal(none.status, 404);
    assert.match(String((none.json.error as { message: string }).message), /no record/);
    assert.equal((await post("{not json")).status, 400);
  });
});
