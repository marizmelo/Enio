import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A calendar step that adds: the day it is told, the day it calls with,
 * and what the executor makes of a step that only asks. Its own file
 * because the planner's tools register at import, from the accounts on
 * disk at that moment.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-step-calendar-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_ROUTING = "0";
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });
writeFileSync(
  join(process.env.ENIO_DATA_DIR, "accounts.json"),
  JSON.stringify({
    client: null,
    accounts: [
      {
        id: "mine",
        provider: "appsscript",
        email: "sam@example.com",
        owner: "user",
        label: "sam",
        grants: ["mail.read", "calendar.read", "calendar.write"],
        addedAt: 1,
        scriptUrl: "https://script.google.com/macros/s/live/exec",
        scriptSecret: "s3cret",
      },
    ],
  }),
);

const { googleTools } = await import("./tools/google.js");
const pipelines = await import("./pipelines.js");
const { runTurn } = await import("./agent.js");
const { startSession } = await import("./memory/store.js");
const registry = { all: googleTools, byName: new Map(googleTools.map((t) => [t.name, t])), dropped: [] } as never;
const realFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = realFetch;
  rmSync(scratch, { recursive: true, force: true });
});

type Turn = { content?: string; tool?: { name: string; args: unknown } };
/** The model scripted, the account's bridge recorded. */
function stub(turns: Turn[]) {
  const queue = [...turns];
  const seen = { bridge: [] as Array<{ op: string; args: Record<string, unknown> }>, system: [] as string[], last: [] as string[], results: [] as string[] };
  globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
    const address = String(url);
    if (/script\.google\.com/.test(address)) {
      const { op, args } = JSON.parse(String(init?.body ?? "{}")) as { op: string; args: Record<string, unknown> };
      seen.bridge.push({ op, args });
      return new Response(JSON.stringify({ ok: op === "calendar.add" || op === "tasks.add" ? { title: args.title } : [] }), { status: 200 });
    }
    if (!/chat\/completions/.test(address)) return new Response("{}", { status: 503 });
    const body = JSON.parse(String(init?.body ?? "{}")) as { messages: Array<{ role: string; content: unknown }> };
    seen.system.push(String(body.messages.find((m) => m.role === "system")?.content ?? ""));
    seen.last.push(String(body.messages.filter((m) => m.role === "user").at(-1)?.content ?? ""));
    seen.results = body.messages.filter((m) => m.role === "tool").map((m) => String(m.content));
    const turn = queue.shift() ?? { content: "(exhausted)" };
    const frames: string[] = [];
    if (turn.tool) {
      frames.push(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: turn.tool.name, arguments: JSON.stringify(turn.tool.args) } }] } }] })}\n\n`);
    }
    if (turn.content) frames.push(`data: ${JSON.stringify({ choices: [{ delta: { content: turn.content } }] })}\n\n`);
    frames.push("data: [DONE]\n\n");
    return new Response(frames.join(""), { status: 200 });
  }) as typeof fetch;
  return seen;
}

const two = (n: number) => String(n).padStart(2, "0");
const dateIn = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return { ymd: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`, name: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][d.getDay()]! };
};
const draft = (prompt: string) => ({
  id: `cal-${Math.random().toString(36).slice(2)}`,
  name: "(draft)",
  description: "",
  nodes: [{ id: "n1", abilityId: "calendar", prompt }],
  edges: [],
  createdAt: Date.now(),
  lastRunAt: null,
});

test("a calendar step that reads and asks to confirm is run once more, and fails if nothing is added", async () => {
  const day = dateIn(3);
  const ask = `Add lunch with Ana on ${day.name} at noon`;
  // The step as it was on the model: a reading, then a question.
  let seen = stub([
    { tool: { name: "read_calendar", args: {} } },
    { content: "Would you like to confirm the lunch with Ana?" },
    { content: "Shall I go ahead?" },
  ]);
  const failed: string[] = [];
  let outcome = await pipelines.runPipeline(draft(ask), registry, (e) => {
    if (e.type === "node_failed") failed.push(e.error);
  });
  assert.equal(outcome.status, "failed");
  assert.equal(failed[0], 'The step ended and nothing was added. It said: "Shall I go ahead?"');
  assert.deepEqual(seen.bridge.map((b) => b.op), ["calendar.upcoming"]);
  assert.match(seen.last.at(-1)!, /it has run once already: nothing was added\. Nobody is here to answer a question or to confirm anything\. Call add_event or add_todo now/);

  // A step that asks what is on is done by the reading.
  seen = stub([{ tool: { name: "read_calendar", args: { days: 7 } } }, { content: "Nothing this week." }]);
  outcome = await pipelines.runPipeline(draft("What's on my calendar this week?"), registry, () => {});
  assert.equal(outcome.status, "succeeded");

  // A tool that was reached and said why it could not is the reason, and
  // asking again would not change it.
  seen = stub([{ tool: { name: "add_event", args: { title: "Lunch with Ana", start: `${day.ymd} 12:00`, end: `${day.ymd} 13:00` } } }, { content: "It could not be added." }]);
  const bridge = globalThis.fetch;
  globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) =>
    /script\.google\.com/.test(String(url))
      ? new Response(JSON.stringify({ error: "the calendar is read-only" }), { status: 200 })
      : bridge(url as never, init as never)) as typeof fetch;
  failed.length = 0;
  outcome = await pipelines.runPipeline(draft(ask), registry, (e) => {
    if (e.type === "node_failed") failed.push(e.error);
  });
  assert.equal(outcome.status, "failed");
  assert.equal(failed[0], "The step could not do its work. Could not add the event: the calendar is read-only");
  assert.equal(seen.last.length, 2, "not asked a second time");
});

test("an addition on the wrong day never reaches the calendar, and the right one does", async () => {
  const day = dateIn(3);
  const wrong = dateIn(1);
  const ask = `Add lunch with Ana on ${day.name} at noon`;
  const seen = stub([
    { tool: { name: "add_event", args: { title: "Lunch with Ana", start: `${wrong.ymd} 12:00`, end: `${wrong.ymd} 13:00` } } },
    { tool: { name: "add_event", args: { title: "Lunch with Ana", start: `${day.ymd} 12:00`, end: `${day.ymd} 13:00` } } },
    { content: "Added." },
  ]);
  const outcome = await pipelines.runPipeline(draft(ask), registry, () => {});
  assert.equal(outcome.status, "succeeded");
  // One addition, on the day that was asked. It leaves as the instant noon
  // is on this computer, not as text for the account's clock (instantText).
  assert.deepEqual(seen.bridge.filter((b) => b.op === "calendar.add").map((b) => b.args.start), [new Date(`${day.ymd}T12:00:00`).toISOString()]);
  assert.match(seen.results[0]!, new RegExp(`^Not added: ${wrong.ymd} is a ${wrong.name}, not a ${day.name}\\. The coming ${day.name} is ${day.ymd}, and the one after is [0-9-]+\\. Call add_event again with the right date\\.$`));
  // The role carries the days to copy from, and what a step is told.
  assert.match(seen.system[0]!, new RegExp(`\\n${day.name}: ${day.ymd}\\n`));
  assert.match(seen.system[0]!, /copy it from this list; do not work it out\./);
  assert.match(seen.system[0]!, /This turn is one step of an automation the user set up/);

  // The same check in a conversation, where the person's words are the request.
  const chat = stub([
    { tool: { name: "add_todo", args: { title: "finish the deck", due: dateIn(0).ymd } } },
    { tool: { name: "add_todo", args: { title: "finish the deck", due: wrong.ymd } } },
    { content: "Added for tomorrow." },
  ]);
  await runTurn("add finish the deck to my todos for tomorrow", [], registry, startSession(), {}, { specialist: "planner" });
  assert.deepEqual(chat.bridge.filter((b) => b.op === "tasks.add").length, 1);
  assert.match(chat.results[0]!, /^Not added: [0-9-]+ is not tomorrow: tomorrow is [0-9-]+\. Call add_todo again with the right date\.$/);
  assert.doesNotMatch(chat.system[0]!, /one step of an automation/);
});
