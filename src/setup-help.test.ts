import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * "How do I connect Google Calendar?": the harness's own answer, with a
 * way into the panel it describes.
 *
 * What breaks quietly: a question that is about something else answered
 * with how to connect an account ("how do I add an event to my
 * calendar"); a button that leads somewhere the window has no door for,
 * which is drawn and does nothing; a question asked how answered by a
 * dialog opening over the reply; and a reply that says a connection was
 * made, when all a button here does is open a panel.
 *
 * The model is a script that fails the test if it is asked.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-setup-help-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_ROUTING = "0";
delete process.env.ENIO_DESKTOP;
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });

const { setupQuestion, SETUP_TOPICS } = await import("./setup-help.js");
const { isDestination, panelRequest } = await import("./panels.js");
const { runTurn } = await import("./agent.js");
const store = await import("./memory/store.js");
const { lastTurnsCalled } = await import("./memory/traces.js");
const { closeDb } = await import("./memory/db.js");
after(() => {
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

type Facts = Parameters<typeof setupQuestion>[1];
const NOTHING: Facts = { accounts: [], client: false };
const LINK = /\[([^\]\n]+)\]\(enio:\/\/panel\/([a-z]+)(?:\/([a-z][a-z0-9_]*))?\)/g;
const lastLine = (reply: string) => reply.trimEnd().split("\n").at(-1)!;

describe("a question about connecting an account", () => {
  const asked = [
    "explain how I connect Google Calendar to Enio",
    "How do I connect my Google Calendar?",
    "how can I connect Gmail",
    "how to connect a google account",
    "how do I add my email?",
    "how do i set up my email in enio",
    "where do I connect my calendar",
    "Can I connect Google Calendar?",
    "tell me how to link my Gmail account to Enio",
    "what are the steps to connect google drive",
    "how do I give you access to my calendar?",
    "How do I connect Enio to my gmail?",
    "is there a way to connect my work email?",
    "how do I sign in with Google?",
    "can you explain how to add another Google account",
    "hey, how do I connect my gmail and calendar to you?",
    "how would I go about connecting my inbox",
  ];
  test("is answered with the steps and one way in, to Connections where an account is added", () => {
    for (const q of asked) {
      const a = setupQuestion(q, NOTHING);
      assert.ok(a, q);
      assert.equal(a.topic, "account", q);
      assert.deepEqual([a.panel, a.view], ["accounts", "add"], q);
      assert.equal(lastLine(a.reply), "[Connect a Google account](enio://panel/accounts/add)", q);
      assert.match(a.reply, /in Connections \(the plug in the status bar\)/, "the place in words, for a client with no window");
      assert.match(a.reply, /Nothing is connected until you finish it there/, q);
    }
  });
  test("opens on what was asked about", () => {
    assert.match(setupQuestion("how do I connect google calendar", NOTHING)!.reply, /^Your calendar comes with your Google account/);
    assert.match(setupQuestion("how do I connect my email", NOTHING)!.reply, /^Your mail comes with your Google account/);
    assert.match(setupQuestion("how do I connect google drive", NOTHING)!.reply, /^Google Drive comes with your Google account/);
    assert.match(setupQuestion("how do I connect a google account", NOTHING)!.reply, /^A Google account of yours brings/);
    assert.match(setupQuestion("how do I connect my gmail and calendar", NOTHING)!.reply, /^A Google account of yours brings/, "two of them is the account");
  });
  test("names the two ways as the panel names them, which depends on an app being registered", () => {
    const without = setupQuestion("how do I connect gmail", NOTHING)!.reply;
    assert.match(without, /\*\*Deploy a script\*\*/);
    assert.match(without, /\*\*Register an app\*\*/);
    assert.doesNotMatch(without, /Sign in with Google\*\*/);
    const withClient = setupQuestion("how do I connect gmail", { accounts: [], client: true })!.reply;
    assert.match(withClient, /\*\*Sign in with Google\*\*/);
    assert.doesNotMatch(withClient, /Register an app/);
  });
  test("says what is already connected, from the grants on record and nothing else", () => {
    const work = { email: "ana@example.com", owner: "user" as const, label: "work", grants: ["mail.read" as const] };
    const enios = { email: "enio@example.com", owner: "agent" as const, grants: ["mail.read" as const, "calendar.read" as const] };
    const mail = setupQuestion("how do I connect my gmail", { accounts: [work, enios], client: true })!;
    assert.match(mail.reply, /You already have one connected: work \(ana@example\.com\), and reading its mail is among what Enio may do with it/);
    assert.equal(lastLine(mail.reply), "[Add another account](enio://panel/accounts/add)", "the panel's own word for a second one");
    const calendar = setupQuestion("how do I connect my calendar", { accounts: [work, enios], client: true })!.reply;
    assert.match(calendar, /You already have one connected: work \(ana@example\.com\)\. Connections lists what Enio may do with it/);
    assert.doesNotMatch(calendar, /reading its calendar/, "Enio's own account reading a calendar is not the person's");
    const onlyEnios = setupQuestion("how do I connect my calendar", { accounts: [enios], client: true })!;
    assert.doesNotMatch(onlyEnios.reply, /already/);
    assert.equal(lastLine(onlyEnios.reply), "[Connect a Google account](enio://panel/accounts/add)");
  });
  test("Enio's own account is another door", () => {
    for (const q of ["how do I connect your email?", "how do I set up Enio's own account", "how can I add an account for Enio", "how do I connect your calendar"]) {
      const a = setupQuestion(q, NOTHING);
      assert.equal(a?.topic, "enio-account", q);
      assert.deepEqual([a!.panel, a!.view], ["settings", "add"], q);
      assert.equal(lastLine(a!.reply), "[Connect Enio's account](enio://panel/settings/add)", q);
      assert.match(a!.reply, /under Settings \(the gear in the status bar\)/, q);
    }
  });
});

describe("a question about something else gets nothing", () => {
  test("the thing asked about has to be what is connected, and connected here", () => {
    for (const q of [
      "what's on my calendar today",
      "check my email",
      "how do I add an event to my calendar",
      "how do I add a calendar event",
      "how do I set up my calendar with a 3pm meeting",
      "how do I set up a meeting in my calendar",
      "how do I connect my gmail to outlook",
      "how do I connect my calendar to my phone",
      "how do I connect to the wifi",
      "how do I connect my drive",
      "how do I add my email to the signature",
      "how do I add an email account in Apple Mail",
      "how do I set up mail on my iPhone",
      "how do I set up email forwarding",
      "how do I configure email notifications",
      "how do I add my account number to the invoice",
      "how do I link my email in a note",
      "how do I send an email",
      "how do I disconnect my gmail",
      "how does OAuth connect Google accounts",
      "explain how a calendar works",
      "why can't you read my calendar?",
      "I connected my gmail yesterday",
      "",
    ]) {
      assert.equal(setupQuestion(q, NOTHING), null, q);
    }
  });
  test("only a sentence of its own: the same words in a longer message are about that message", () => {
    const long = "how do I connect my gmail? " + "I tried the page you mentioned and it shows a list of servers and nothing about mail, and my printer is also acting up since the update. ".repeat(2);
    assert.equal(setupQuestion(long, NOTHING), null);
  });
  test("asked to do it, not how, is still the panel grammar's: the place opens", () => {
    for (const q of ["connect my gmail", "set up a new email account", "lets setup my calendar"]) {
      assert.equal(setupQuestion(q, NOTHING), null, q);
      assert.equal(panelRequest(q)?.panel, "accounts", q);
    }
  });
});

describe("the table", () => {
  const states: Facts[] = [
    NOTHING,
    { accounts: [], client: true },
    { accounts: [{ email: "a@example.com", owner: "user", grants: [] }, { email: "e@example.com", owner: "agent", grants: [] }], client: true },
    { accounts: [{ email: "a@example.com", grants: ["calendar.read"] }], client: false },
  ];
  test("every row leads to a place the list of panels holds, and its reply holds that one link and no other", () => {
    assert.ok(SETUP_TOPICS.length >= 2);
    for (const topic of SETUP_TOPICS) {
      for (const facts of states) {
        const way = topic.door(facts);
        assert.ok(isDestination(way.panel, way.view), `${topic.id} leads to ${way.panel}/${way.view ?? ""}`);
        const text = topic.answer("google calendar", facts);
        assert.deepEqual([...text.matchAll(LINK)], [], `${topic.id}: the steps hold no link of their own`);
        assert.doesNotMatch(text, /enio:\/\//, topic.id);
        // A button opens a panel. Nothing here may say it did more.
        assert.doesNotMatch(text, /\b(?:I(?:'ve| have)? connected|is now connected|has been connected|signed you in)\b/i, topic.id);
      }
    }
  });
  test("an account whose owner was never set is the person's here, as it is in the panel", () => {
    const a = setupQuestion("how do I connect my calendar", states[3]!)!;
    assert.match(a.reply, /You already have one connected: a@example\.com, and reading its calendar is among/);
  });
});

/* ───────────────────────────────────────────────────────────── a turn ── */

const realFetch = globalThis.fetch;
const registry = { all: [], byName: new Map(), dropped: [] };
async function say(text: string, overrides: Record<string, unknown> = {}, modelSays: string | null = null) {
  let asked = 0;
  globalThis.fetch = (async () => {
    asked++;
    if (modelSays === null) throw new Error("the model was asked");
    return new Response(
      new ReadableStream({
        start(c) {
          const enc = new TextEncoder();
          c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: modelSays } }] })}\n\n`));
          c.enqueue(enc.encode("data: [DONE]\n\n"));
          c.close();
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  const panels: Array<[string, string | undefined]> = [];
  const widgets: unknown[] = [];
  let streamed = "";
  const sessionId = store.startSession();
  try {
    const result = await runTurn(text, [], registry as never, sessionId, { onPanel: (p, v) => panels.push([p, v]), onWidget: (w) => widgets.push(w), onContent: (d) => (streamed += d) }, overrides);
    return { reply: result.reply, streamed, panels, widgets, asked, sessionId, specialist: result.specialist };
  } finally {
    globalThis.fetch = realFetch;
  }
}

describe("in a turn", () => {
  test("the question is answered by the harness: no model, nothing opened, the way in at the end", async () => {
    const turn = await say("explain how I connect Google Calendar to Enio");
    assert.equal(turn.asked, 0);
    assert.deepEqual(turn.panels, [], "asked how, nothing opens over the answer");
    assert.equal(turn.streamed, turn.reply);
    assert.equal(lastLine(turn.reply), "[Connect a Google account](enio://panel/accounts/add)");
    const recorded = lastTurnsCalled(turn.sessionId, 1);
    assert.deepEqual(recorded?.[0]?.steps, [{ kind: "harness", name: "setup_help" }]);
  });
  test("asked to do it, the place opens as it always has", async () => {
    const turn = await say("connect my gmail");
    assert.equal(turn.asked, 0);
    assert.deepEqual(turn.panels, [["accounts", "add"]]);
  });
  test("an @mention is the person saying who answers", async () => {
    const turn = await say("how do I connect my gmail", { specialist: "generalist" }, "You would ask the person who set this up.");
    assert.ok(turn.asked > 0);
    assert.doesNotMatch(turn.reply, /enio:\/\/panel/);
    assert.deepEqual(turn.panels, []);
  });
  test("a question about something else reaches the model and carries no way in", async () => {
    const turn = await say("how do I add an event to my calendar", {}, "Tell me the day and the time and I will add it.");
    assert.ok(turn.asked > 0);
    assert.doesNotMatch(turn.reply, /enio:\/\/panel/);
    assert.deepEqual(turn.panels, []);
    assert.deepEqual(turn.widgets, []);
  });
});
