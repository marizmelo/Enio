import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "enio-again-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });

const acc = await import("./accounts.js");
const store = await import("./memory/store.js");
const traces = await import("./memory/traces.js");
const { closeDb } = await import("./memory/db.js");
const { asksAgain, asksRepeat, runTurn } = await import("./agent.js");
// Before the mail tools are loaded: they exist only with a mailbox to read,
// decided once at load.
acc.addScriptAccount({ email: "mariz@example.com", url: "https://script.google.com/mariz@example.com/exec", secret: "s", version: 5, grants: ["mail.read"], owner: "user" });
const { mailTools } = await import("./tools/mail.js");
after(() => {
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

describe("a retry with no instruction of its own", () => {
  test("is read as one", () => {
    for (const said of [
      "try again",
      "Try again.",
      "try again please",
      "please try again",
      "can you try again?",
      "could you please try that again",
      "ok, try it again",
      "no, try again",
      "try once more",
      "one more time",
      "again",
      "retry",
      "retry that",
      "Again!",
    ]) {
      assert.equal(asksAgain(said), true, said);
    }
  });

  test("a retry that changes the request, or repeats something that worked, is not", () => {
    for (const said of [
      "try again with the work account",
      "try again but shorter",
      "try again tomorrow",
      "do it again",
      "send it again",
      "run it again",
      "say that again",
      "never again",
      "again and again it fails",
      "what about now",
      "try",
      "try harder",
      "yes",
      "",
    ]) {
      assert.equal(asksAgain(said), false, said);
    }
  });
});

type Reply = { content?: string; tool?: { name: string; args: unknown } };
const realFetch = globalThis.fetch;
/** A scripted model and a stand-in mailbox. `asked` is every request the
 *  model was sent; `script` counts the calls that reached the mailbox. */
function scripted(replies: Reply[]) {
  const queue = [...replies];
  const asked: Array<Array<{ role: string; content: unknown }>> = [];
  const seen = { asked, script: 0 };
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const address = String(url);
    if (/script\.google\.com/.test(address)) {
      seen.script++;
      return new Response(JSON.stringify({ ok: [{ id: "m7", from: "lena@example.com", subject: "Quote", date: "2026-11-27", snippet: "4,300" }] }), { status: 200 });
    }
    if (/huggingface/.test(address)) throw new Error("no network in tests");
    const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ role: string; content: unknown }> };
    asked.push(body.messages ?? []);
    const next = queue.shift() ?? { content: "(done)" };
    const delta = next.tool
      ? { tool_calls: [{ index: 0, id: "call_0", function: { name: next.tool.name, arguments: JSON.stringify(next.tool.args) } }] }
      : { content: next.content };
    return new Response(
      new ReadableStream({
        start(c) {
          const enc = new TextEncoder();
          c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`));
          c.enqueue(enc.encode("data: [DONE]\n\n"));
          c.close();
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  return seen;
}

const registry = { all: mailTools, byName: new Map(mailTools.map((t) => [t.name, t])), dropped: [] };
const REDIRECT = 'Enio does that — send "@operator check my inbox" to do it here.';
const ROUTE_MAIL = { content: '{"specialist": "mail"}' };
type Step = { kind: "tool" | "harness" | "model"; name: string; args?: string };
/** A conversation as the window holds it, and the turns behind it as the
 *  trace does: one record per thing the person said. */
function thread(turns: Array<{ said: string; reply: string; steps?: Step[]; recordedAs?: string | null }>) {
  const sid = store.startSession();
  const history: Array<{ role: "user" | "assistant"; content: string }> = [];
  for (const t of turns) {
    history.push({ role: "user", content: t.said }, { role: "assistant", content: t.reply });
    if (t.recordedAs === null) continue;
    traces.recordTurn({
      sessionId: sid,
      question: t.recordedAs ?? t.said,
      reply: t.reply,
      specialist: "mail",
      systemPrompt: "",
      memoryBlock: "",
      startedAt: Date.now(),
      durationMs: 0,
      iterations: 1,
      steps: (t.steps ?? []).map((s, seq) => ({ seq, ...s })),
    });
  }
  return { sid, history };
}
async function say(text: string, at: ReturnType<typeof thread>, replies: Reply[], overrides: Record<string, unknown> = {}) {
  const seen = scripted(replies);
  const notices: string[] = [];
  try {
    const result = await runTurn(text, at.history as never, registry as never, at.sid, { onNotice: (n) => notices.push(n) }, overrides);
    return { ...seen, notices, reply: result.reply, question: result.question, history: at.history };
  } finally {
    globalThis.fetch = realFetch;
  }
}
/** Everything the model was shown in the requests of one turn. */
const shown = (asked: Array<Array<{ role: string; content: unknown }>>) => asked.flat().map((m) => String(m.content ?? "")).join("\n");

describe("repeat that, typed", () => {
  test("is read as one, and is not a retry", () => {
    for (const said of ["repeat that", "Repeat that.", "repeat", "repeat it please", "can you repeat that?", "ok, repeat this", "do that again", "say that again", "check it again", "read it once more", "run that again"]) {
      assert.equal(asksRepeat(said), true, said);
      assert.equal(asksAgain(said), false, said);
    }
    for (const said of ["send it again", "repeat the calendar event", "repeat after me", "repeat that every morning", "repeat that but shorter", "don't repeat that", "why did you repeat that", "repeated", "do that", ""]) {
      assert.equal(asksRepeat(said), false, said);
    }
  });

  test("after a built-in reading, the reading is asked for again", async () => {
    const Q = "What is on my calendar today?";
    const at = thread([{ said: Q, reply: "Nothing scheduled today.", steps: [{ kind: "tool", name: "mac_recipe", args: '{"recipe": "todays_events"}' }, { kind: "harness", name: "basis" }] }]);
    const out = await say("repeat that", at, [ROUTE_MAIL, { content: "Still nothing." }]);
    assert.equal(out.question, Q);
    assert.deepEqual(out.notices.filter((n) => /^Asking again/.test(n)), [`Asking again: "${Q}"`]);
  });

  test("after a saved script, a script nothing knows, or a turn that acted, the words go to the model as typed", async () => {
    for (const steps of [
      [{ kind: "tool", name: "mac_recipe", args: '{"recipe": "my_saved_script"}' }],
      [{ kind: "tool", name: "mac_recipe", args: "not json" }],
      [{ kind: "tool", name: "mac_recipe" }],
      [{ kind: "tool", name: "send_email" }],
    ] as Step[][]) {
      const at = thread([{ said: "do the thing", reply: "Done.", steps }]);
      const out = await say("repeat that", at, [ROUTE_MAIL, { content: "Repeat what?" }]);
      assert.equal(out.question, "repeat that", JSON.stringify(steps));
      assert.deepEqual(out.notices.filter((n) => /^Asking again/.test(n)), [], JSON.stringify(steps));
    }
  });
});

describe("try again, typed", () => {
  test("the request before is asked again, without the reply it got", async () => {
    const Q = "do you have any messages?";
    // The reply the model gave to "try again" on its own: the redirect a
    // second time. Here it is the request, so the mailbox check hears a
    // mailbox question and the harness looks.
    const at = thread([{ said: Q, reply: REDIRECT, steps: [{ kind: "harness", name: "router" }, { kind: "harness", name: "basis" }] }]);
    const out = await say("try again", at, [ROUTE_MAIL, { content: REDIRECT }, { content: "There is one message, from lena@example.com." }]);
    assert.equal(out.question, Q);
    assert.deepEqual(out.notices.slice(0, 1), [`Asking again: "${Q}"`]);
    assert.equal(out.script, 1, "the check that reads the request saw a question about the mailbox");
    assert.equal(out.reply, "There is one message, from lena@example.com.");
    // The first model request after the router's: the request, and no
    // sign of the reply it got before or of the two words.
    const first = out.asked[1]!;
    assert.match(String(first.at(-1)!.content), /do you have any messages\?/);
    assert.doesNotMatch(shown([first]), /@operator check my inbox/);
    assert.doesNotMatch(shown([first]), /try again/i);
    assert.deepEqual(
      out.history.filter((m) => m.role === "user").map((m) => m.content),
      [Q],
      "the thread the caller keeps holds the request once",
    );
  });

  test("a second retry is about the same request", async () => {
    const Q = "what are your emails right now";
    const at = thread([
      { said: "explain what an inbox is", reply: "It is where arriving mail is kept." },
      { said: Q, reply: REDIRECT },
      { said: "try again", reply: REDIRECT },
    ]);
    const out = await say("please try again", at, [ROUTE_MAIL, { tool: { name: "search_email", args: {} } }, { content: "One message, from lena@example.com." }]);
    assert.equal(out.question, Q);
    assert.equal(out.script, 1);
    assert.deepEqual(
      out.history.filter((m) => m.role === "user").map((m) => m.content),
      ["explain what an inbox is", Q],
      "what came before the request stays",
    );
  });

  test("a request that did something is not asked a second time", async () => {
    const stays = async (name: string, turns: Parameters<typeof thread>[0], typed = "try again", overrides: Record<string, unknown> = {}) => {
      const at = thread(turns);
      const out = await say(typed, at, [ROUTE_MAIL, { content: "Which part should I try again?" }], overrides);
      assert.equal(out.question, typed, name);
      assert.deepEqual(out.notices.filter((n) => /^Asking again/.test(n)), [], name);
      // The thread is as it was, with the words as typed after it.
      const spoken = out.history.filter((m) => m.role === "user" || m.role === "assistant").map((m) => m.content);
      assert.deepEqual(spoken.slice(0, -1), [...turns.flatMap((t) => [t.said, t.reply]), typed], name);
    };
    // It wrote a message into the outbox, added an event, or called a tool
    // of a connected server, which the table cannot vouch for.
    await stays("a message left waiting", [{ said: "send Ana a note", reply: "I wrote this message.", steps: [{ kind: "tool", name: "send_email" }] }]);
    await stays("an event added", [{ said: "add lunch on Friday", reply: "Added.", steps: [{ kind: "tool", name: "add_event" }] }]);
    await stays("a tool nothing is known about", [{ said: "file the ticket", reply: "Filed.", steps: [{ kind: "tool", name: "mcp__tracker__create" }] }]);
    // The harness did it: a note asked about, a plan proposed.
    await stays("a harness step that is not bookkeeping", [{ said: "write a note: milk", reply: "Where should this note go?", steps: [{ kind: "harness", name: "note_home" }] }]);
    // An earlier retry that did something counts too.
    await stays("work done by the retry before", [
      { said: "send Ana a note", reply: "I answered that without looking anything up." },
      { said: "try again", reply: "I wrote this message.", steps: [{ kind: "tool", name: "send_email" }] },
    ]);
    // Not on record, or on record as something else (an @mention the
    // server took out, a file sent with it): not known to be the same
    // request, so not asked again.
    await stays("no record of the turn", [{ said: "do you have any messages?", reply: REDIRECT, recordedAs: null }]);
    await stays("recorded as other words", [{ said: "@mail check the inbox", reply: REDIRECT, recordedAs: "check the inbox" }]);
    // Said with a change, or to an agent by name.
    await stays("a retry with a change in it", [{ said: "do you have any messages?", reply: REDIRECT }], "try again with the work account");
    await stays("an agent named on the retry", [{ said: "do you have any messages?", reply: REDIRECT }], "try again", { specialist: "mail" });
    // Nothing said before.
    await stays("an empty thread", []);
  });

  test("the harness's own 'Ask again' stays in view; the model's reply does not", async () => {
    const Q = "when did lena@example.com send the quote?";
    const FLOOR = "I answered that without looking anything up. Ask again and I will check before I answer.";
    const at = thread([{ said: Q, reply: FLOOR }]);
    const out = await say("try again", at, [ROUTE_MAIL, { tool: { name: "search_email", args: { query: "from:lena@example.com" } } }, { content: "On 27 November." }]);
    assert.equal(out.question, Q);
    const first = out.asked[1]!;
    assert.match(shown([first]), /Ask again and I will check before I answer/, "what the harness said went wrong is still there to act on");
    assert.match(String(first.at(-1)!.content), /when did lena@example\.com send the quote\?/);
    assert.doesNotMatch(shown([first]), /try again/i);
    assert.deepEqual(
      out.history.filter((m) => m.role === "user").map((m) => m.content),
      [Q, Q],
    );
  });

  test("a turn that only read is asked again", async () => {
    const Q = "how much is the arm in the quote from lena@example.com?";
    const at = thread([{ said: Q, reply: "It is 9,000 euros.", steps: [{ kind: "tool", name: "search_email" }, { kind: "harness", name: "seed_query" }] }]);
    const out = await say("try again", at, [ROUTE_MAIL, { tool: { name: "search_email", args: { query: "from:lena@example.com" } } }, { content: "The quote says 4,300." }]);
    assert.equal(out.question, Q);
    assert.equal(out.script, 1);
    assert.doesNotMatch(shown(out.asked), /9,000/, "the answer being retried is not shown to the model");
  });
});
