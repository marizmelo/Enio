process.env.ENIO_DESKTOP = "1";

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * "Write a note…" with nowhere said: Enio's own notes, or the Notes app.
 *
 * Asked "write a note with my grocery list", Enio proposed a plan in the
 * Notes app and never mentioned that it has notes of its own. Which was
 * meant is asked now. What would break quietly: the question asked of a
 * message that is not a note being made (a note is also a message, a
 * memory, a file); an answer taken from a turn that was not answering;
 * and a note written somewhere other than where it was said to go.
 *
 * Nothing here may open an app: `open`, `pgrep` and `osascript` are
 * stand-ins first on PATH.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-note-home-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });
const bin = join(scratch, "bin");
mkdirSync(bin);
const openedLog = join(scratch, "opened.log");
for (const [name, body] of [
  ["open", `echo "$@" >> "${openedLog}"`],
  ["pgrep", "exit 0"],
  ["osascript", `echo ""`],
] as const) {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}
process.env.PATH = `${bin}:${process.env.PATH ?? ""}`;

const notMac = process.platform !== "darwin";
const { noteRequest, homeAnswer, withHome, withoutHome, noteFromText, noteHomeQuestion, noteAdds, addsTooMuch, noteFromRequest, noteSource, noteAsk, notAboutTheCanvas, NOTE_HOME_LEAD, RESTORED_LINE } =
  await import("./note-home.js");
const plans = await import("./plans.js");
const store = await import("./memory/store.js");
const { getDb, closeDb } = await import("./memory/db.js");
const { runTurn } = await import("./agent.js");
const { buildDesktopTools, setPlanSession } = await import("./tools/desktop.js");
const { extractArtifacts } = await import("./artifacts.js");
after(() => {
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

describe("which messages are a note being made, and where they say it goes", () => {
  test("a message that opens with the making of one note, with the home read off its words", () => {
    const cases: Array<[string, string | null]> = [
      ["write a note with my grocery list: milk, eggs, bread", "unstated"],
      ["create a note called packing list with sunscreen and a hat", "unstated"],
      ["take a quick note: call the dentist on Monday", "unstated"],
      ["note: buy stamps", "unstated"],
      ["new note - ideas for the garden", "unstated"],
      ["I need a note for tomorrow with the three things to pack", "unstated"],
      ["put the ingredients in a note", "unstated"],
      ["put that in a note", "unstated"],
      ["make a note of books to read: Dune, Solaris", "unstated"],
      ["can you write a note with my grocery list: milk, eggs?", "unstated"],
      ["please jot down a quick note: the plumber comes Thursday", "unstated"],
      ["write a note with my to-do list: taxes, gym", "unstated"],
      ["write a note with a packing list for a weekend beach trip", "unstated"],
      ["write a note about the history of Rome", "unstated"],
      ["write a note on the computer science lecture", "unstated"],
      ["make a new note in the notes app", "app"],
      ["make a note in notes titled ideas", "app"],
      ["write a note in Apple Notes with my grocery list", "app"],
      ["write a note on my mac with the door code", "app"],
      ["write a note in Enio with my grocery list", "enio"],
      ["save a note in your notes: the wifi code is 1234", "enio"],
    ];
    for (const [text, want] of cases) assert.equal(noteRequest(text), want, text);
  });

  test("what the note is to say never decides what the message is, or where it goes", () => {
    for (const text of [
      // Every word that marks a message, a file or a look-up, inside the list itself.
      "write a note with my errands: send the parcel, email the school, drop off keys",
      "take a note: the file is in the markdown folder, text Sam about it",
      "note: check the latest prices and the weather before the trip",
      // Words that name a home, inside what the note says.
      "note: cancel the icloud subscription",
      "write a note with my grocery list: milk, eggs, a card for the notes app",
      "note: back up photos on the mac before the trip",
      "note: ask Pedro about migrating to enio",
    ]) {
      assert.equal(noteRequest(text), "unstated", text);
    }
  });

  test("a question, a refusal, or a note that exists is not a note being made", () => {
    for (const text of [
      "how do I make a note in enio?",
      "can I keep a note in enio with a password?",
      "is it safe to save a note with passwords in your notes?",
      "where do you save a note?",
      "did I write a note about the trip?",
      "don't write a note",
      "I didn't want a note",
      "I want to delete a note",
      "I need to edit a note",
      "I want to find a note about the offsite",
      "I need a note I wrote last week about taxes",
      "what is a promissory note",
      // "Note:" as the preface to something said to the assistant.
      "Note: this is just FYI, what is the capital of France?",
      "note: the above answer was wrong, try again",
      "Note: I'm on macOS 15, why does the build fail?",
      "note - ignore my last message",
      "Note: all of the below is in Portuguese. Translate it: bom dia",
      "note: I prefer portuguese",
    ]) {
      assert.equal(noteRequest(text), null, text);
    }
  });

  test("a note that is another agent's work is left to the router", () => {
    for (const text of [
      // A message.
      "Send Ana a note that the draft is ready",
      "write Ana a note saying thanks",
      "leave a note for the cleaner",
      "write a note to Pedro about the invoice",
      "write a note and email it to Ana",
      "write a note, then email it to Ana",
      "draft a note I can send to my landlord about the heater",
      "write a note telling Pedro I'm late",
      "write a note on slack to the team",
      "send Pedro the meeting notes by email",
      "add a short note at the end saying thanks",
      // Something to remember.
      "note that I prefer answers in portuguese",
      "jot down a note that the wifi code is on the fridge",
      "make a note of that",
      // A file, or the code.
      "draft the release notes for version 2.1 as a markdown file",
      "create a markdown document with the meeting notes",
      "write a note as a markdown file called todo.md",
      "write a function that takes a note and returns its title",
      "create a class for a note with title and body",
      "write a test that creates a note",
      "add a note at the top of server.ts saying deprecated",
      "add a note in the README",
      "leave a note in the code above the router function",
      // The calendar, a task.
      "put a note on the calendar for friday",
      "add a note to the calendar event on Friday",
      "add a note on my 3pm meeting that Ana is joining",
      "add a note on the invoice task",
      "can you make a note in my calendar for friday: dentist",
      // What it says has to be looked up or read.
      "create a note with the subjects of my unread emails",
      "write a note with what's on my calendar tomorrow",
      "save a note with the latest bitcoin price",
      "write a note with the weather in Lisbon tomorrow",
      "create a note listing my unread emails",
      "write a note summarizing https://example.com/article",
      "make a note of today's top headlines",
      "write a note with the current price of bitcoin",
      "write a note with the contents of my latest unread mail",
      "search the web for the best pasta recipe and write a note with the ingredients",
      // Another notes app, the collection, the app itself.
      "create a note in Obsidian",
      "create a note in Notion called ideas",
      "make a note in Bear",
      "find my notes about the tax audit",
      "find the notes from the offsite",
      "launch the notes app",
      "open notes",
      "show my notes",
      "take notes during the meeting",
      "summarize this",
      "",
    ]) {
      assert.equal(noteRequest(text), null, text);
    }
  });

  test("the answer to the question always settles it", () => {
    const request = "write a note with my grocery list: milk, eggs, bread.";
    for (const home of ["enio", "app"] as const) {
      const said = withHome(request, home);
      assert.equal(noteRequest(said), home, said);
      assert.equal(withoutHome(said), "write a note with my grocery list: milk, eggs, bread");
      // Answered twice is answered once.
      assert.equal(withHome(said, home), said);
    }
    // The card's buttons send exactly those two sentences.
    const asked = noteHomeQuestion(request, "q1");
    assert.ok(asked.reply.startsWith(NOTE_HOME_LEAD));
    assert.deepEqual(asked.widget.options.map((o) => noteRequest(o.send)), ["enio", "app"]);
    // And the reply alone says how to answer, for a client with no buttons.
    assert.match(asked.reply, /"Enio"/);
    assert.match(asked.reply, /"the app"/);
    // A request that named both homes was asked about on every answer.
    for (const both of ["save a note in enio, not in the Notes app: milk, eggs", "write a note in Enio and in the Notes app"]) {
      assert.equal(noteRequest(both), "unstated", both);
      assert.equal(noteRequest(withHome(both, "enio")), "enio");
      assert.equal(noteRequest(withHome(both, "app")), "app");
    }
    // One just under the length limit is still under it once answered.
    const long = `note: ${"buy oat milk, ".repeat(41)}eggs`;
    assert.equal(noteRequest(long), "unstated");
    assert.equal(noteRequest(withHome(long, "enio")), "enio");
    // And only the answer is taken back off, wherever else the words appear.
    assert.equal(withoutHome("write a note in the Notes app with milk"), "write a note in the Notes app with milk");
  });

  test("a short reply is an answer only from a closed list", () => {
    for (const said of ["Enio", "enio's notes", "Enio's", "in Enio", "your notes", "the first one", "1", "here."]) assert.equal(homeAnswer(said), "enio", said);
    for (const said of ["the app", "Notes app", "apple notes", "the mac", "the second", "2", "the notes app!"]) assert.equal(homeAnswer(said), "app", said);
    // "notes", to that question, could mean either.
    for (const said of ["notes", "the notes", "no", "what do you mean", "enio is great", "neither", "write it in enio and also email it to Ana", ""]) assert.equal(homeAnswer(said), null, said);
  });

  test("a message tagged for the open note that is not about it loses the tag", () => {
    const question = `${NOTE_HOME_LEAD} Enio keeps notes of its own…`;
    assert.equal(notAboutTheCanvas("make a note: call the dentist Monday @canvas", "I wrote this in Enio's notes."), "make a note: call the dentist Monday");
    assert.equal(notAboutTheCanvas(`${withHome("write a note with milk: one, two", "enio")} @canvas`, question), withHome("write a note with milk: one, two", "enio"));
    assert.equal(notAboutTheCanvas("Enio @canvas", question), "Enio");
    // "Enio" said of the open note, with no question before it, is about the note.
    assert.equal(notAboutTheCanvas("Enio @canvas", "Here is the note."), null);
    // Everything else said beside an open note is about it, as it was.
    assert.equal(notAboutTheCanvas("make it shorter @canvas", question), null);
    assert.equal(notAboutTheCanvas("add a line about eggs @canvas", ""), null);
    // And nothing is touched that the window did not tag.
    assert.equal(notAboutTheCanvas("make a note: call the dentist Monday", ""), null);
  });

  test("the lines the window adds to a reopened conversation are the ones skipped", () => {
    // Read from the window's source: reworded there and not here, a typed
    // answer after a reload would again be read as a new message.
    const app = readFileSync(join(import.meta.dirname, "..", "desktop", "renderer", "src", "App.jsx"), "utf8");
    const added = [...app.matchAll(/"((?:This|These)[^"\n]*still waiting[^"\n]*)"/g)].map((m) => m[1]!);
    assert.equal(added.length, 4, "two for plans, two for messages");
    for (const line of added) assert.match(line, RESTORED_LINE, line);
    assert.doesNotMatch("This is still waiting for your approval. Or is it?", RESTORED_LINE);
  });

  test("the model's text becomes a title and a body, without what it added around them", () => {
    assert.deepEqual(noteFromText("Grocery list\n\n- milk\n- eggs"), { title: "Grocery list", body: "- milk\n- eggs" });
    assert.deepEqual(noteFromText("Here is your note:\n\n# Grocery list\n\n- milk\n\nLet me know if you want changes."), { title: "Grocery list", body: "- milk" });
    assert.deepEqual(noteFromText("```\n**Door code**\n1234\n```"), { title: "Door code", body: "1234" });
    assert.deepEqual(noteFromText("Here is your note:\n```\nGrocery list\n\n- milk\n```"), { title: "Grocery list", body: "- milk" });
    assert.deepEqual(noteFromText("Title: Ideas:\nplant tomatoes"), { title: "Ideas", body: "plant tomatoes" });
    assert.deepEqual(noteFromText("**Title:** Groceries\n\n- milk"), { title: "Groceries", body: "- milk" });
    // As this model writes a list: a lower-case name, two spaces after every item.
    assert.deepEqual(noteFromText("grocery list\n\n- milk  \n- eggs  \n- bread"), { title: "Grocery list", body: "- milk\n- eggs\n- bread" });
    // No title line: every line is the note. Taken as a title, "- milk"
    // left the list and a one-line note was never read for what it added.
    assert.deepEqual(noteFromText("- milk\n- eggs\n- bread"), { title: null, body: "- milk\n- eggs\n- bread" });
    assert.deepEqual(noteFromText("Call mom at 6 PM tomorrow"), { title: null, body: "Call mom at 6 PM tomorrow" });
    assert.equal(noteFromText(""), null);
    assert.equal(noteFromText("Sure!\n\n"), null);
  });
});

describe("a note says what the person said", () => {
  const tomorrow = "write a note with the three things to do tomorrow: taxes, gym, call mom";
  const tooMuch = (source: string, body: string, from: "given" | "thread" = "given") => addsTooMuch(noteAdds(source, body), from);

  test("a number, a when, or a run of words the person never gave is an addition", () => {
    // Watched on the model, word for word.
    const dressed = noteAdds(tomorrow, "- Pay taxes online by 8 PM\n- Gym at 6 AM – 7 AM\n- Call mom after work");
    assert.deepEqual(dressed.numbers, ["8", "6", "7"]);
    assert.equal(addsTooMuch(dressed), true);
    assert.equal(
      tooMuch(
        "new note - ideas for the garden: tomatoes, basil, a bench by the fence",
        "- Plant tomatoes in a raised bed for better drainage\n- Grow basil near the tomatoes to enhance flavor and repel pests\n- Place a wooden bench by the fence for relaxing",
      ),
      true,
    );
    // One word of when is enough, with no number and few words added.
    assert.equal(tooMuch("write a note: taxes, gym, call mom", "- Taxes (due Friday)\n- Gym\n- Call mom tonight"), true);
    assert.equal(tooMuch("write a note: taxes, gym, call mom", "- Pay taxes by noon\n- Gym at ten\n- Call mom on Sunday"), true);
    assert.equal(tooMuch("write a note: taxes, gym, call mom", "- Taxes: urgent\n- Gym: daily\n- Call mom: weekly"), true);
    // A script the old word list could not read at all.
    assert.equal(tooMuch("запиши: молоко, яйца", "- молоко\n- яйца\n- хлеб и масло сливочное свежее"), true);
  });

  test("tidying is not adding", () => {
    assert.equal(tooMuch(tomorrow, "- taxes\n- gym\n- call mom"), false);
    assert.equal(tooMuch(tomorrow, ""), false);
    // The numbering of a numbered list is not a number of the note's.
    assert.equal(tooMuch("write a note: milk, eggs, bread", "1. milk\n2. eggs\n3. bread"), false);
    // The same number written another way.
    assert.equal(tooMuch("note: budget is 1,500 dollars and rent is 2,000", "- Budget: $1500\n- Rent: $2000"), false);
    assert.equal(tooMuch("note: call the plumber at 5pm", "Call the plumber at 5:00 PM"), false);
    assert.equal(tooMuch("note: meeting at 09:05", "Meeting at 9:05"), false);
    assert.equal(tooMuch("note: buy twelve eggs", "- 12 eggs"), false);
    assert.equal(tooMuch("note: Ana's number is 555-0142", "Ana: 5550142"), false);
    // Plurals and endings, another order, accents dropped.
    assert.equal(tooMuch("note: buy tomato and a lemon", "- tomatoes\n- lemons"), false);
    assert.equal(tooMuch("escreva: pão, açúcar", "- pao\n- acucar"), false);
    // A note of what was decided is allowed its labels.
    const offsite = "We decided the offsite is March 3 in Lisbon, the budget is 4000 euros, and Ana books the venue.\nwrite a note with what we just decided";
    assert.equal(tooMuch(offsite, "- Date: March 3\n- Location: Lisbon\n- Budget: 4000 euros\n- Venue booking responsibility: Ana", "thread"), false);
  });

  test("the model is handed what the note says, not the command", () => {
    // Handed the command, it recited its own instructions as the note
    // ("take a note: renew the passport…"), and handed the command inside
    // a sentence it copied "take a note" in as an item.
    assert.equal(noteAsk("take a note: renew the passport in January"), "A note:\n\nrenew the passport in January");
    assert.equal(noteAsk("write a note with my errands: send the parcel, email the school, in Enio's notes"), "A note with my errands:\n\nsend the parcel, email the school");
    assert.equal(noteAsk("save a note in your notes: the wifi code is 1234"), "A note:\n\nthe wifi code is 1234");
    assert.equal(noteAsk("note - call the bank"), "A note:\n\ncall the bank");
    // Nothing after a colon: there is only the request to hand over.
    assert.equal(noteAsk("put that in a note, in Enio's notes"), "put that in a note");
    assert.equal(noteAsk("write a note with a packing list for a weekend beach trip"), "write a note with a packing list for a weekend beach trip");
  });

  test("where a note's words come from decides whether they are checked", () => {
    assert.equal(noteSource("write a note with my grocery list: milk, eggs", true), "given");
    assert.equal(noteSource("note - call the bank", false), "given");
    assert.equal(noteSource("put that in a note", true), "thread");
    assert.equal(noteSource("write a note with what we just decided, in Enio's notes", true), "thread");
    // With no conversation there is no "that" to hold it to.
    assert.equal(noteSource("put that in a note", false), "composed");
    // Asked to supply it: there is nothing of the person's to compare with.
    assert.equal(noteSource("write a note with a packing list for a weekend beach trip", true), "composed");
  });

  test("the person's own words as a note, kept as they are", () => {
    assert.deepEqual(noteFromRequest("write a note with my grocery list: milk, eggs, bread"), { title: "Grocery list", body: "- milk\n- eggs\n- bread" });
    assert.deepEqual(noteFromRequest("take a quick note: call the dentist on Monday at 9, in Enio's notes"), { title: "Call the dentist on Monday", body: "call the dentist on Monday at 9" });
    assert.deepEqual(noteFromRequest("new note - ideas for the garden: tomatoes, basil and a bench"), { title: "Ideas for the garden", body: "- tomatoes\n- basil and a bench" });
    assert.deepEqual(noteFromRequest("take a note, title Ideas: one, two"), { title: "Ideas", body: "- one\n- two" });
    // A time, a web address, an amount, an address and "X and Y" stay whole.
    assert.equal(noteFromRequest("note: meeting at 3:30, bring slides")!.body, "- meeting at 3:30\n- bring slides");
    assert.equal(noteFromRequest("note: https://example.com/article")!.body, "https://example.com/article");
    assert.deepEqual(noteFromRequest("write a note about the 10:30 meeting: bring laptop"), { title: "10:30 meeting", body: "bring laptop" });
    assert.equal(noteFromRequest("note: budget is 1,500 dollars and rent is 2,000")!.body, "budget is 1,500 dollars and rent is 2,000");
    assert.equal(noteFromRequest("Write me a note: pick up Sam and Alex at 3")!.body, "pick up Sam and Alex at 3");
    assert.equal(noteFromRequest("note: salt and pepper, mac and cheese")!.body, "- salt and pepper\n- mac and cheese");
    assert.equal(noteFromRequest("note: Ana's address is Rua das Flores, 12, Lisbon")!.body, "Ana's address is Rua das Flores, 12, Lisbon");
    assert.equal(noteFromRequest("write a note - call the bank re: the charge")!.body, "call the bank re: the charge");
    // Where it goes is not its name.
    assert.equal(noteFromRequest("write a note in enio: milk, eggs")!.title, "Milk");
    assert.equal(noteFromRequest("save a note to your notes: milk, eggs")!.title, "Milk");
    // Nothing of its own to keep.
    assert.equal(noteFromRequest("write a note with what we just decided"), null);
    assert.equal(noteFromRequest("put that in a note"), null);
    assert.equal(noteFromRequest("write a note with a packing list for a weekend beach trip"), null);
  });
});

type Call = { name: string; args: unknown };
type Reply = { content?: string; tool?: Call };
const realFetch = globalThis.fetch;
/** A scripted model: each request takes the next reply; what it was sent is kept. */
function scripted(replies: Reply[]) {
  const queue = [...replies];
  const asked: Array<Array<{ role: string; content: unknown }>> = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (/huggingface/.test(String(url))) throw new Error("no network in tests");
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
  return asked;
}

const tools = notMac ? [] : buildDesktopTools();
const registry = { all: tools, byName: new Map(tools.map((t) => [t.name, t])), dropped: [] };
// The same world with desktop control unable to act: no propose_plan.
const noDesktop = { all: [], byName: new Map(), dropped: [] };
const notesDir = join(process.env.ENIO_WORKSPACE!, ".notes");
const notesOnDisk = () => (existsSync(notesDir) ? readdirSync(notesDir).filter((f) => f.endsWith(".md")).sort() : []);
const REQUEST = "write a note with my grocery list: milk, eggs, bread";

function conversation(reg: typeof registry | typeof noDesktop = registry) {
  const sid = store.startSession();
  let history: Parameters<typeof runTurn>[1] = [];
  const turn = async (text: string, replies: Reply[] = [], overrides: Record<string, unknown> = {}) => {
    const asked = scripted(replies);
    const widgets: Array<Record<string, unknown>> = [];
    const ended: Array<[string, string]> = [];
    setPlanSession(sid);
    try {
      const result = await runTurn(
        text,
        history,
        reg as never,
        sid,
        { onWidget: (w) => widgets.push(w as never), onToolEnd: (name, out) => ended.push([name, out]) },
        overrides,
      );
      history = result.messages;
      return { reply: result.reply, asked, widgets, ended, specialist: result.specialist };
    } finally {
      globalThis.fetch = realFetch;
    }
  };
  const thread = () =>
    getDb().prepare(`SELECT role, content FROM messages WHERE session_id = ? ORDER BY id`).all(sid) as Array<{ role: string; content: string }>;
  const waiting = () => plans.listPendingPlans().filter((p) => p.sessionId === sid);
  return Object.assign(turn, { sid, thread, waiting });
}

describe("a note with nowhere said is asked about, not guessed", { skip: notMac }, () => {
  test("the turn ends on the question, with both answers as buttons, and nothing is written or proposed", async () => {
    const before = notesOnDisk();
    const turn = conversation();
    const out = await turn(REQUEST);
    assert.ok(out.reply.startsWith(NOTE_HOME_LEAD), out.reply);
    assert.equal(out.asked.length, 0, "no model was asked: the question is the harness's");
    assert.equal(out.widgets.length, 1);
    const card = out.widgets[0] as { type: string; options: Array<{ label: string; send: string }> };
    assert.equal(card.type, "choice");
    assert.deepEqual(card.options.map((o) => o.label), ["Enio's notes", "The Notes app"]);
    assert.deepEqual(card.options.map((o) => o.send), [withHome(REQUEST, "enio"), withHome(REQUEST, "app")]);
    assert.equal(turn.waiting().length, 0, "no plan");
    assert.deepEqual(notesOnDisk(), before, "no note");
    assert.ok(!existsSync(openedLog), "nothing opened");
    assert.deepEqual(turn.thread().map((m) => m.role), ["user", "assistant"]);
  });

  test("the Enio button writes the note in Enio's notes, from the request and not from the question", async () => {
    const before = notesOnDisk();
    const turn = conversation();
    await turn(REQUEST);
    const out = await turn(withHome(REQUEST, "enio"), [{ content: "Grocery list\n\n- milk\n- eggs\n- bread" }]);
    const made = notesOnDisk().filter((f) => !before.includes(f));
    assert.deepEqual(made, ["grocery-list.md"]);
    assert.equal(readFileSync(join(notesDir, made[0]!), "utf8"), "# Grocery list\n\n- milk\n- eggs\n- bread\n");
    assert.match(out.reply, /^I wrote this in Enio's notes, as "Grocery list"\./);
    assert.match(out.reply, /- milk\n- eggs\n- bread$/);
    // The window opens it the way it opens any file a turn wrote.
    assert.deepEqual(out.ended.map(([name]) => name), ["note_saved"]);
    assert.deepEqual(extractArtifacts("note_saved", out.ended[0]![1]), [{ type: "document", path: ".notes/grocery-list.md" }]);
    // One request to the model, and what it was shown.
    assert.equal(out.asked.length, 1);
    const shown = out.asked[0]!.map((m) => String(m.content)).join("\n---\n");
    // What the note says and what it is for, not the command and not where it goes.
    assert.ok(shown.endsWith("A note with my grocery list:\n\nmilk, eggs, bread"), shown);
    assert.ok(!/write a note|Enio's notes/.test(String(out.asked[0]!.at(-1)!.content)));
    assert.ok(!shown.includes(NOTE_HOME_LEAD), "the question about where is not what the note is about");
    assert.equal(turn.waiting().length, 0, "no plan in the Notes app");
    assert.ok(!existsSync(openedLog), "nothing opened");
  });

  test('"Enio", typed, is the same answer', async () => {
    const before = notesOnDisk();
    const turn = conversation();
    await turn("take a quick note: call the dentist on Monday");
    const out = await turn("Enio", [{ content: "Dentist\n\nCall the dentist on Monday." }]);
    assert.deepEqual(notesOnDisk().filter((f) => !before.includes(f)), ["dentist.md"]);
    assert.match(out.reply, /^I wrote this in Enio's notes/);
    // The thread holds the request with its home said, which is what ran.
    assert.equal(turn.thread().at(-2)!.content, "take a quick note: call the dentist on Monday, in Enio's notes");
  });

  test('"the app" goes to the operator, whose plan keeps the request as it was said', async () => {
    const before = notesOnDisk();
    const turn = conversation();
    await turn(REQUEST);
    const out = await turn("the app", [
      { tool: { name: "propose_plan", args: { summary: "Write the grocery note", steps: [{ summary: "new note", script: 'tell application "Notes" to make new note' }] } } },
    ]);
    assert.equal(out.specialist, "operator");
    assert.deepEqual(out.widgets.map((w) => w.type), ["plan"]);
    const [plan] = turn.waiting();
    assert.equal(plan!.request, withHome(REQUEST, "app"));
    assert.deepEqual(notesOnDisk(), before, "nothing in Enio's notes");
  });

  test("an answer counts only for the turn right after the question", async () => {
    const before = notesOnDisk();
    const turn = conversation();
    await turn(REQUEST);
    // Something else is said first; the question is no longer the reply before.
    await turn("never mind, what is two plus two", [{ content: "Four." }], { specialist: "generalist" });
    const out = await turn("Enio", [{ content: '{"specialist": "generalist"}' }, { content: "Enio is this app." }]);
    assert.deepEqual(notesOnDisk(), before, "no note from a stale answer");
    assert.ok(!out.reply.startsWith("I wrote this"), out.reply);
    assert.equal(turn.thread().at(-2)!.content, "Enio", "the message stays what was typed");
  });

  test('"Enio" with no question before it is just a message', async () => {
    const before = notesOnDisk();
    const turn = conversation();
    await turn("Enio", [{ content: '{"specialist": "generalist"}' }, { content: "Yes?" }]);
    assert.deepEqual(notesOnDisk(), before);
  });

  test("a home said in the first message is not asked about", async () => {
    const before = notesOnDisk();
    const turn = conversation();
    const enio = await turn("save a note in your notes: the wifi code is 1234", [{ content: "Wifi code\n\nThe wifi code is 1234." }]);
    assert.equal(enio.widgets.length, 0);
    assert.deepEqual(notesOnDisk().filter((f) => !before.includes(f)), ["wifi-code.md"]);
    const app = await turn("make a new note in the notes app with the door code 4410", [
      { tool: { name: "propose_plan", args: { summary: "Door code note", steps: [{ summary: "new note", script: 'tell application "Notes" to make new note' }] } } },
    ]);
    assert.equal(app.specialist, "operator");
    assert.deepEqual(app.widgets.map((w) => w.type), ["plan"]);
  });

  test("a script saved from the Notes app for this note is offered, not asked about again", async () => {
    plans.saveRecipe({ name: "packing_note", summary: "Packing note", script: "true", kind: "shell", request: withHome("create a note called packing list with sunscreen and a hat", "app") });
    const turn = conversation();
    const out = await turn("create a note called packing list with sunscreen and a hat");
    assert.deepEqual(out.widgets.map((w) => [w.type, w.source]), [["plan", "saved:packing_note"]]);
    assert.ok(!out.reply.startsWith(NOTE_HOME_LEAD));
    assert.equal(out.asked.length, 0);
  });

  test("the agent the person chose, a pinned skill or an attached file is not interrupted", async () => {
    const turn = conversation();
    const out = await turn(
      REQUEST,
      [{ tool: { name: "propose_plan", args: { summary: "Write the grocery note", steps: [{ summary: "new note", script: 'tell application "Notes" to make new note' }] } } }],
      { specialist: "operator" },
    );
    assert.deepEqual(out.widgets.map((w) => w.type), ["plan"], "the Control my computer tile still goes to the Notes app");
  });

  test("a note that adds what was not said is asked for again, from the start", async () => {
    const before = notesOnDisk();
    const turn = conversation();
    const out = await turn(withHome("write a note with the three things to do tomorrow: taxes, gym, call mom", "enio"), [
      { content: "Tomorrow\n\n- Pay taxes online by 8 PM\n- Gym at 6 AM\n- Call mom after work" },
      { content: "Tomorrow\n\n- taxes\n- gym\n- call mom" },
    ]);
    const [made] = notesOnDisk().filter((f) => !before.includes(f));
    assert.equal(readFileSync(join(notesDir, made!), "utf8"), "# Tomorrow\n\n- taxes\n- gym\n- call mom\n");
    assert.equal(out.asked.length, 2);
    // The second request is the first again: the model is not shown its own try.
    assert.deepEqual(out.asked[1], out.asked[0]);
    assert.ok(!/your own words/.test(out.reply));
  });

  test("twice, and the person's own words are kept instead, and the reply says so", async () => {
    const before = notesOnDisk();
    const turn = conversation();
    const dressed = { content: "Tomorrow\n\n- Pay taxes online by 8 PM\n- Gym at 6 AM\n- Call mom after work" };
    const out = await turn(withHome("write a note with the three things to do tomorrow: taxes, gym, call mom", "enio"), [dressed, dressed]);
    const [made] = notesOnDisk().filter((f) => !before.includes(f));
    assert.equal(readFileSync(join(notesDir, made!), "utf8"), "# Three things to do tomorrow\n\n- taxes\n- gym\n- call mom\n");
    assert.match(out.reply, /your own words as you gave them/);
    assert.ok(!out.reply.includes("8 PM"), "what was added is nowhere in the reply");
  });

  test("twice with nothing of the person's own to keep, and nothing is saved", async () => {
    const before = notesOnDisk();
    const turn = conversation();
    await turn("the offsite is March 3 in Lisbon", [{ content: "Noted." }], { specialist: "generalist" });
    const invented = { content: "Offsite\n\n- March 3 in Lisbon\n- Flights booked for 12 people at 640 euros each\n- Hotel near the river" };
    const out = await turn("write a note with what we just decided, in Enio's notes", [invented, invented]);
    assert.deepEqual(notesOnDisk(), before);
    assert.match(out.reply, /^I did not save a note/);
    assert.equal(out.ended.length, 0);
  });

  test("Enio's notes was the answer, so the turn ends there whatever the model wrote", async () => {
    // It used to go on to the router, which could propose the Notes app:
    // the one place that was not chosen.
    const before = notesOnDisk();
    const turn = conversation();
    const kept = await turn(withHome(REQUEST, "enio"), [{ content: "" }, { content: "" }]);
    const [made] = notesOnDisk().filter((f) => !before.includes(f));
    assert.equal(readFileSync(join(notesDir, made!), "utf8"), "# Grocery list\n\n- milk\n- eggs\n- bread\n");
    assert.match(kept.reply, /your own words as you gave them: nothing usable came back/);
    assert.equal(kept.asked.length, 2, "asked twice, and no router after");
    assert.equal(turn.waiting().length, 0, "no plan in the Notes app");
    // With nothing of the person's own to keep, nothing is saved and it says so.
    const after = notesOnDisk();
    const none = await turn("write a note with a packing list for a weekend beach trip, in Enio's notes", [{ content: "" }, { content: "" }]);
    assert.deepEqual(notesOnDisk(), after);
    assert.match(none.reply, /^I did not save a note: nothing usable came back/);
    assert.equal(turn.waiting().length, 0);
  });

  test("a note the person asked Enio to come up with is not held to their words", async () => {
    const before = notesOnDisk();
    const turn = conversation();
    const out = await turn("write a note with a packing list for a weekend beach trip, in Enio's notes", [
      { content: "Beach weekend\n\n- Sunscreen\n- Swimsuit\n- Towel\n- Sandals\n- Sunglasses\n- 2 books" },
    ]);
    assert.equal(out.asked.length, 1, "not asked again");
    assert.match(out.reply, /^I wrote this in Enio's notes, as "Beach weekend"\./);
    assert.ok(!/your own words|did not save/.test(out.reply));
    assert.equal(notesOnDisk().filter((f) => !before.includes(f)).length, 1);
  });

  test("a reply with no title line keeps every line, and a one-line reply is still read for what it adds", async () => {
    const before = notesOnDisk();
    const turn = conversation();
    const list = await turn(withHome(REQUEST, "enio"), [{ content: "- milk\n- eggs\n- bread" }]);
    const [made] = notesOnDisk().filter((f) => !before.includes(f));
    assert.equal(readFileSync(join(notesDir, made!), "utf8"), "# Grocery list\n\n- milk\n- eggs\n- bread\n", "milk is still in the note");
    assert.equal(list.asked.length, 1);
    // One line, with a time nobody gave: asked again, then the person's words.
    const line = { content: "Call mom at 6 PM tomorrow" };
    const out = await turn("take a note: call mom, in Enio's notes", [line, line]);
    assert.equal(out.asked.length, 2);
    assert.match(out.reply, /your own words as you gave them: what I wrote for it said things you had not/);
    assert.ok(!out.reply.includes("6 PM"));
  });

  test("the model is shown the request once, and not the question about where", async () => {
    const turn = conversation();
    await turn("we decided on Lisbon for the offsite", [{ content: "Noted." }], { specialist: "generalist" });
    await turn(REQUEST);
    const out = await turn("Enio", [{ content: "Grocery list\n\n- milk\n- eggs\n- bread" }]);
    const shown = out.asked[0]!.map((m) => `${m.role}: ${String(m.content)}`);
    assert.equal(shown.filter((m) => m.includes("grocery list")).length, 1, shown.join(" | "));
    assert.ok(!shown.some((m) => m.includes(NOTE_HOME_LEAD)));
    assert.ok(!shown.some((m) => m.includes("Lisbon")), "its words are in the request: the conversation is not shown");
  });

  test("a typed answer still works when the reopened conversation ends on a line the window added", async () => {
    const before = notesOnDisk();
    const sid = store.startSession();
    const history = [
      { role: "user", content: REQUEST },
      { role: "assistant", content: noteHomeQuestion(REQUEST, "q").reply },
      { role: "assistant", content: "This is still waiting for your approval." },
    ];
    scripted([{ content: "Grocery list\n\n- milk\n- eggs\n- bread" }]);
    try {
      const out = await runTurn("Enio", history as never, registry as never, sid, {}, {});
      assert.match(out.reply, /^I wrote this in Enio's notes/);
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(notesOnDisk().filter((f) => !before.includes(f)).length, 1);
  });

  test("an earlier message the window tagged for the open note is read without the tag", async () => {
    // In the app: with a note open, "take a note: …" is kept in the thread
    // as "… @canvas", and the note written from it began "Action item
    // from canvas".
    const before = notesOnDisk();
    const sid = store.startSession();
    const history = [
      { role: "user", content: "we should call the plumber too @canvas" },
      { role: "assistant", content: "Added." },
      { role: "user", content: "take a note: call the dentist on Monday @canvas" },
      { role: "assistant", content: noteHomeQuestion("take a note: call the dentist on Monday", "q").reply },
    ];
    const asked = scripted([{ content: "Call the dentist on Monday" }]);
    try {
      const out = await runTurn("Enio", history as never, registry as never, sid, {}, {});
      assert.match(out.reply, /^I wrote this in Enio's notes, as "Call the dentist on Monday"\./);
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.ok(!asked[0]!.some((m) => /@canvas/.test(String(m.content))), "the model never sees the tag");
    const [made] = notesOnDisk().filter((f) => !before.includes(f));
    assert.equal(readFileSync(join(notesDir, made!), "utf8"), "# Call the dentist on Monday\n\nCall the dentist on Monday\n");
  });

  test("a note whose words are in the request is written from the request alone", async () => {
    // In the app: after one note, the next came back titled "I wrote this
    // in Enio's notes, as …". The model had been shown the harness's reply
    // about the first note and wrote the same sentence.
    const turn = conversation();
    await turn(withHome(REQUEST, "enio"), [{ content: "Grocery list\n\n- milk\n- eggs\n- bread" }]);
    const out = await turn("take a note: water the plants on Friday, in Enio's notes", [{ content: "Plants\n\n- water the plants on Friday" }]);
    assert.deepEqual(out.asked[0]!.map((m) => m.role), ["system", "user"], "no conversation at all");
    // And a note that IS about the conversation is shown it without the
    // harness's own replies about notes.
    await turn("the offsite is March 3 in Lisbon", [{ content: "Noted." }], { specialist: "generalist" });
    const about = await turn("put that in a note, in Enio's notes", [{ content: "Offsite\n\n- March 3 in Lisbon" }]);
    const shown = about.asked[0]!.map((m) => String(m.content));
    assert.ok(shown.some((m) => m.includes("March 3")));
    assert.ok(!shown.some((m) => m.startsWith("I wrote this in Enio's notes")), shown.join(" | "));
  });

  test("a reply that copies the harness's own sentence is not taken as the note's name", () => {
    assert.deepEqual(noteFromText('I wrote this in Enio\'s notes, as "water the plants on Friday". You will find it in Notes.\n\n- water the plants on Friday'), {
      title: null,
      body: "- water the plants on Friday",
    });
  });

  test("a run nobody is watching is never asked, and writes nothing on its own", async () => {
    const before = notesOnDisk();
    const turn = conversation();
    const out = await turn(REQUEST, [{ content: '{"specialist": "generalist"}' }, { content: "Here is a list." }], { unattended: true });
    assert.equal(out.widgets.length, 0);
    assert.ok(!out.reply.startsWith(NOTE_HOME_LEAD), out.reply);
    assert.deepEqual(notesOnDisk(), before);
  });

  test("Try again on a script offered for a bare note asks for a plan in the Notes app, not the question", async () => {
    plans.saveRecipe({ name: "door_note", summary: "Door note", script: "true", kind: "shell", request: withHome("create a note called door code with 4410", "app") });
    const turn = conversation();
    const offered = await turn("create a note called door code with 4410");
    const card = offered.widgets[0] as { id: string; request: string };
    assert.equal(card.request, withHome("create a note called door code with 4410", "app"), "the card's request says where");
    const again = plans.retryPlan(card.id);
    assert.ok(again.ok);
    const out = await turn(card.request, [
      { tool: { name: "propose_plan", args: { summary: "Door code note", steps: [{ summary: "new note", script: 'tell application "Notes" to make new note' }] } } },
    ]);
    assert.equal(out.specialist, "operator");
    assert.ok(!out.reply.startsWith(NOTE_HOME_LEAD));
    assert.deepEqual(out.widgets.map((w) => [w.type, w.source ?? null]), [["plan", null]], "a new plan, not the same script again");
  });
});

describe("with the Notes app out of reach there is one place a note can go", () => {
  test("no question: it is written in Enio's notes, and the reply says so", async () => {
    const before = notesOnDisk();
    const turn = conversation(noDesktop);
    const out = await turn(REQUEST, [{ content: "Grocery list\n\n- milk\n- eggs\n- bread" }]);
    assert.equal(out.widgets.length, 0);
    assert.match(out.reply, /^I wrote this in Enio's notes/);
    assert.equal(notesOnDisk().filter((f) => !before.includes(f)).length, 1);
  });

  test("and a request that names the app is routed as it always was", async () => {
    const before = notesOnDisk();
    const turn = conversation(noDesktop);
    const out = await turn("make a new note in the notes app", [{ content: '{"specialist": "generalist"}' }, { content: "Desktop control is off." }]);
    assert.deepEqual(notesOnDisk(), before);
    assert.ok(out.asked.length >= 1, "the router was asked");
  });
});
