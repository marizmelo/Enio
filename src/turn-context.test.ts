import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * What is chosen for a message rides on the message, so the system message
 * is the same from one message to the next and the model server does not
 * read the tools and the thread again.
 *
 * The first half holds the move itself: both or neither, and nothing lost.
 * The second runs whole turns against a scripted model and reads what was
 * sent, because the join is where this breaks: a system message that still
 * differs by one recalled fact is a full read with nothing failing.
 */

const scratch = mkdtempSync(join(tmpdir(), "enio-turn-context-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });

const { notesOnTurn, withNotes, NOTES_OPEN, NOTES_CLOSE } = await import("./turn-context.js");
const store = await import("./memory/store.js");
const traces = await import("./memory/traces.js");
const { closeDb } = await import("./memory/db.js");
const { runTurn } = await import("./agent.js");
after(() => {
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

type M = { role: string; content: unknown };
const FULL = "You are Enio.\n\n<memory>\nKnown facts:\n- Ana works at Hooli\n</memory>";
const STABLE = "You are Enio.";
const NOTES = "<memory>\nKnown facts:\n- Ana works at Hooli\n</memory>";

describe("the notes on the message", () => {
  test("the system message loses them and this turn's message gains them, in front of the words", () => {
    const turn: M = { role: "user", content: "where does Ana work?" };
    const thread: M[] = [{ role: "system", content: FULL }, { role: "user", content: "hi" }, { role: "assistant", content: "Hello." }, turn];
    const sent = notesOnTurn(thread, turn, FULL, STABLE, NOTES);
    assert.equal(sent[0]!.content, STABLE);
    assert.equal(sent[3]!.content, `${NOTES_OPEN}\n\n${NOTES}\n\n${NOTES_CLOSE}\n\nwhere does Ana work?`);
    assert.equal(sent[3]!.content, withNotes("where does Ana work?", NOTES));
    // The question is what is read last.
    assert.ok(String(sent[3]!.content).endsWith("where does Ana work?"));
    // The earlier messages are the same objects, and the thread is not edited.
    assert.equal(sent[1], thread[1]);
    assert.equal(sent[2], thread[2]);
    assert.equal(thread[0]!.content, FULL);
    assert.equal(turn.content, "where does Ana work?");
  });

  test("on every round of the turn, wherever the message has got to", () => {
    const turn: M = { role: "user", content: "where does Ana work?" };
    const later: M[] = [
      { role: "system", content: FULL },
      turn,
      { role: "assistant", content: "" },
      { role: "tool", content: "Hooli" },
    ];
    const sent = notesOnTurn(later, turn, FULL, STABLE, NOTES);
    assert.equal(sent[1]!.content, withNotes("where does Ana work?", NOTES));
    assert.equal(sent[3], later[3]);
  });

  test("a copy of the message is found by its words, on the newest of the person's", () => {
    const turn: M = { role: "user", content: "again" };
    const thread: M[] = [{ role: "system", content: FULL }, { role: "user", content: "again" }, { role: "assistant", content: "No." }, { role: "user", content: "again" }];
    const sent = notesOnTurn(thread, turn, FULL, STABLE, NOTES);
    assert.equal(sent[1], thread[1], "the earlier one is as it was");
    assert.equal(sent[3]!.content, withNotes("again", NOTES));
  });

  test("both or neither: a turn whose message cannot be found is sent as it used to be", () => {
    const turn: M = { role: "user", content: "where does Ana work?" };
    const gone: M[] = [{ role: "system", content: FULL }, { role: "user", content: "something else" }];
    assert.equal(notesOnTurn(gone, turn, FULL, STABLE, NOTES), gone);
    // No system message in front, or one that is not this turn's: nothing is
    // moved, because nothing would be taken out to match.
    const bare: M[] = [turn];
    assert.equal(notesOnTurn(bare, turn, FULL, STABLE, NOTES), bare);
    const other: M[] = [{ role: "system", content: "another prompt" }, turn];
    assert.equal(notesOnTurn(other, turn, FULL, STABLE, NOTES), other);
    // A message that is not text is left alone.
    const parts: M = { role: "user", content: [{ type: "text", text: "hi" }] };
    const withParts: M[] = [{ role: "system", content: FULL }, parts];
    assert.equal(notesOnTurn(withParts, parts, FULL, STABLE, NOTES), withParts);
  });

  test("nothing chosen, nothing moved", () => {
    const turn: M = { role: "user", content: "hi" };
    const thread: M[] = [{ role: "system", content: STABLE }, turn];
    assert.equal(notesOnTurn(thread, turn, STABLE, STABLE, ""), thread);
    assert.equal(notesOnTurn(thread, turn, FULL, STABLE, ""), thread);
  });
});

const realFetch = globalThis.fetch;
/** A model that answers every request with one sentence; `asked` is every
 *  request it was sent. */
function scripted(replies: string[]) {
  const queue = [...replies];
  const asked: M[][] = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (/huggingface/.test(String(url))) throw new Error("no network in tests");
    const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: M[] };
    asked.push(body.messages ?? []);
    const content = queue.shift() ?? "(done)";
    return new Response(
      new ReadableStream({
        start(c) {
          const enc = new TextEncoder();
          c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`));
          c.enqueue(enc.encode("data: [DONE]\n\n"));
          c.close();
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  return asked;
}
const registry = { all: [], byName: new Map(), dropped: [] };
/** The requests of one turn that went to the agent: the ones that hold the
 *  person's words in a user message. */
const toAgent = (asked: M[][], words: string) =>
  asked.filter((m) => m[0]?.role === "system" && m.some((x) => x.role === "user" && String(x.content).includes(words)));

describe("a turn of Enio's own model", () => {
  test("what memory recalled is on the message, and the system message is the same for the next one", async () => {
    await store.rememberFact("Ana Souza works at Hooli as a designer", { pinned: true });
    await store.rememberFact("The boiler was serviced in March by Tom Reed", { pinned: true });
    const sid = store.startSession();
    const history: M[] = [];

    let asked = scripted(["She works at Hooli."]);
    let first: M[][];
    try {
      await runTurn("Where does Ana Souza work?", history as never, registry as never, sid, {}, { specialist: "generalist" });
      first = toAgent(asked, "Where does Ana Souza work?");
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.ok(first.length >= 1, "the agent was asked");
    const one = first[0]!;
    const said = String(one.at(-1)!.content);
    assert.doesNotMatch(String(one[0]!.content), /<memory>|Hooli/, "the system message holds nothing recalled");
    assert.ok(said.startsWith(NOTES_OPEN), said.slice(0, 120));
    assert.match(said, /<memory>[\s\S]*Hooli[\s\S]*<\/memory>/);
    // Their words after the notes, and the day after their words as before.
    const words = said.indexOf("Where does Ana Souza work?");
    assert.ok(words > said.indexOf(NOTES_CLOSE) && said.indexOf("(Today is") > words, said);

    // What the conversation holds is as it always was: the whole system
    // text, and the message as it was typed.
    assert.match(String(history[0]!.content), /<memory>/);
    assert.equal(history.find((m) => m.role === "user")!.content, "Where does Ana Souza work?");

    asked = scripted(["In March."]);
    let second: M[][];
    try {
      await runTurn("When was the boiler serviced?", history as never, registry as never, sid, {}, { specialist: "generalist" });
      second = toAgent(asked, "When was the boiler serviced?");
    } finally {
      globalThis.fetch = realFetch;
    }
    const two = second[0]!;
    assert.equal(two[0]!.content, one[0]!.content, "the system message is byte for byte the one before");
    // The earlier message is sent as it was typed, with no notes of its own.
    const earlier = two.find((m) => m.role === "user" && String(m.content).includes("Where does Ana Souza work?"))!;
    assert.equal(earlier.content, "Where does Ana Souza work?");
    assert.match(String(two.at(-1)!.content), /boiler was serviced in March/);

    // The trace says what the turn was given: the text is all there.
    const recorded = traces.turnsForSession(sid) as Array<{ systemPrompt: string; memoryBlock: string }>;
    assert.ok(recorded.length >= 2);
    for (const t of recorded) assert.match(t.systemPrompt, /<memory>/);
  });

  test("with nothing in memory for it, the message is sent as typed", async () => {
    const scratchSession = store.startSession();
    const history: M[] = [];
    const asked = scripted(["Hello."]);
    try {
      await runTurn("zzzqx", history as never, registry as never, scratchSession, {}, { specialist: "generalist" });
    } finally {
      globalThis.fetch = realFetch;
    }
    const sent = toAgent(asked, "zzzqx")[0]!;
    const said = String(sent.at(-1)!.content);
    // Memory may still say what it has something on; a turn with no notes
    // at all has no opening line either.
    if (!said.includes(NOTES_OPEN)) assert.ok(said.startsWith("zzzqx"));
    assert.equal(history.find((m) => m.role === "user")!.content, "zzzqx");
  });
});
