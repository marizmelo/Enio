import { test, describe, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A computer in California, whatever the machine running the tests is on.
process.env.TZ = "America/Los_Angeles";

const scratch = mkdtempSync(join(tmpdir(), "enio-localtimes-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
delete process.env.ENIO_IMAP_HOST;
delete process.env.ENIO_SMTP_HOST;
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE!, { recursive: true });
writeFileSync(
  join(process.env.ENIO_DATA_DIR, "accounts.json"),
  JSON.stringify({
    client: null,
    accounts: [
      {
        id: "acc1",
        provider: "appsscript",
        email: "me@example.com",
        owner: "user",
        grants: ["mail.read", "calendar.read", "calendar.write"],
        addedAt: 1,
        scriptUrl: "https://script.google.com/macros/s/live/exec",
        scriptSecret: "s3cret",
      },
    ],
  }),
);

const { clockText, instantText } = await import("./day-check.js");
const { googleTools } = await import("./tools/google.js");
const { mailTools } = await import("./tools/mail.js");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  process.env.TZ = "America/Los_Angeles";
});
after(() => rmSync(scratch, { recursive: true, force: true }));

/** Answer as the deployed script does: instants, from toISOString(). */
const sent: Array<{ op: string; args: Record<string, string> }> = [];
function script(perOp: Record<string, unknown>) {
  sent.length = 0;
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    sent.push({ op: body.op, args: body.args ?? {} });
    return new Response(JSON.stringify({ ok: perOp[body.op] ?? null }), { status: 200 });
  }) as typeof fetch;
}
const text = (out: unknown): string => (typeof out === "string" ? out : (out as { text: string }).text);
const run = (list: Array<{ name: string }>, name: string, args: Record<string, unknown>) =>
  (list.find((t) => t.name === name) as unknown as { run(a: Record<string, unknown>): Promise<unknown> }).run(args);

/**
 * A time from Google is an instant, and a reading printed its first
 * sixteen characters: the hour in Greenwich. On the owner's Mac, on
 * Pacific time, every event was listed eight hours late and an afternoon
 * message was dated the next day. Which hour and which day an instant
 * falls on is arithmetic, and the model was handed the wrong answer.
 */
describe("a moment from Google is read on this computer's clock", () => {
  test("an instant becomes the local day and hour, east and west of Greenwich", () => {
    assert.equal(clockText("2026-11-30T22:00:00.000Z"), "2026-11-30 14:00");
    // Past midnight in Greenwich is still the day before here.
    assert.equal(clockText("2026-12-01T01:30:00Z"), "2026-11-30 17:30");
    // An offset is a zone too.
    assert.equal(clockText("2026-11-30T23:00:00+01:00"), "2026-11-30 14:00");
    process.env.TZ = "Asia/Tokyo";
    assert.equal(clockText("2026-11-30T22:00:00.000Z"), "2026-12-01 07:00");
  });

  test("what names no zone is already a clock, and is left alone", () => {
    assert.equal(clockText("2026-11-30T14:00:00"), "2026-11-30 14:00");
    assert.equal(clockText("2026-11-30 14:00"), "2026-11-30 14:00");
    // A day is not a moment. A todo due on the 2nd is stored as that day at
    // midnight in Greenwich; moved across a zone it would be due on the 1st.
    assert.equal(clockText("2026-12-02"), "2026-12-02");
    assert.equal(clockText("2026-12-02T00:00:00.000Z".slice(0, 10)), "2026-12-02");
    assert.equal(clockText(""), "");
    assert.equal(clockText("not a time"), "not a time");
  });

  test("the calendar lists an event at the hour it is on, under the day it is on", async () => {
    // 2pm to 3pm on Monday 30 November in California, and one at 5pm that
    // is already Tuesday in Greenwich.
    script({
      "calendar.upcoming": [
        { title: "Lunch with Ana", start: "2026-11-30T22:00:00.000Z", end: "2026-11-30T23:00:00.000Z", location: "Café" },
        { title: "School run", start: "2026-12-01T01:00:00.000Z", end: "2026-12-01T01:30:00.000Z", location: "" },
      ],
    });
    const [, lunch, school] = text(await run(googleTools, "read_calendar", { days: 7 })).split("\n");
    assert.match(lunch!, /^Monday 2026-11-30(?: \(\w+\))? 14:00–15:00 {2}Lunch with Ana — Café$/);
    assert.match(school!, /^Monday 2026-11-30(?: \(\w+\))? 17:00–17:30 {2}School run$/);
  });

  test("mail is dated the day it arrived here", async () => {
    const late = { id: "18f2ab", from: "Ana <ana@example.net>", to: "me@example.com", subject: "Draft ready", date: "2026-12-01T01:00:00.000Z" };
    script({ "mail.recent": [{ ...late, snippet: "It is done" }], "mail.read": { ...late, body: "It is done." } });
    assert.match(text(await run(mailTools, "search_email", { query: "draft" })), /\[18f2ab\] 2026-11-30 {2}Ana <ana@example\.net>/);
    assert.match(text(await run(mailTools, "read_email", { id: "18f2ab" })), /^Date: {4}2026-11-30 17:00$/m);
  });
});

/**
 * The same arithmetic the other way. An event was added by sending
 * "2026-11-30 14:00" on, and the script read that on its own project's
 * clock. The one real run came back at 2pm because the script and the Mac
 * were both on Pacific time; with either one moved, the event is made at
 * 2pm somewhere else and every reading after shows the wrong hour,
 * correctly.
 */
describe("a time asked for is sent as the moment it is here", () => {
  test("a time with no zone is this computer's, wherever the computer is", () => {
    assert.equal(instantText("2026-11-30 14:00"), "2026-11-30T22:00:00.000Z");
    assert.equal(instantText("2026-11-30T14:00:00"), "2026-11-30T22:00:00.000Z");
    assert.equal(instantText(" 2026-11-30 9:05 "), "2026-11-30T17:05:00.000Z");
    // Summer time is the zone's business, not the caller's.
    assert.equal(instantText("2026-07-04 14:00"), "2026-07-04T21:00:00.000Z");
    process.env.TZ = "Asia/Tokyo";
    assert.equal(instantText("2026-11-30 14:00"), "2026-11-30T05:00:00.000Z");
  });

  test("a bare date is midnight here, not midnight in Greenwich", () => {
    // Handed to Date as text it is the afternoon of the 29th in California.
    assert.equal(instantText("2026-11-30"), "2026-11-30T08:00:00.000Z");
  });

  test("what already says its zone, or is not a time, goes on as it was", () => {
    for (const as of ["2026-11-30T22:00:00.000Z", "2026-11-30T14:00:00-08:00", "2026-11-30 2pm", "tomorrow at 2", "", "2026-13-01 14:00", "2026-11-31 14:00", "2026-11-30 25:00"]) {
      assert.equal(instantText(as), as);
    }
  });

  test("add_event sends the instant, and reading it back gives the hour asked for", async () => {
    script({ "calendar.add": { id: "e1", title: "Lunch with Ana" } });
    await run(googleTools, "add_event", { title: "Lunch with Ana", start: "2026-11-30 14:00", end: "2026-11-30 15:00" });
    const add = sent.find((c) => c.op === "calendar.add")!;
    assert.equal(add.args.start, "2026-11-30T22:00:00.000Z");
    assert.equal(add.args.end, "2026-11-30T23:00:00.000Z");
    // The round trip, on a computer in another zone than the one above.
    process.env.TZ = "Asia/Tokyo";
    script({ "calendar.add": { id: "e2", title: "Lunch with Ana" } });
    await run(googleTools, "add_event", { title: "Lunch with Ana", start: "2026-11-30 14:00", end: "2026-11-30 15:00" });
    const there = sent.find((c) => c.op === "calendar.add")!;
    assert.equal(there.args.start, "2026-11-30T05:00:00.000Z");
    assert.equal(clockText(there.args.start!), "2026-11-30 14:00");
  });
});
