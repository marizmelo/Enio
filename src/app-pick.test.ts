import { test, describe, after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Enio's own apps in a turn: which app a request is for, what the one
 * agent that keeps them is given, and what its tools may do.
 *
 * What breaks quietly here: an agent and four tools in every prompt with
 * no app to keep; the app guessed where it should have been asked; "open
 * contacts" entering Enio's when the Contacts app on the computer was
 * meant, or the other way round; a tool that writes the row it was only
 * to fill in; a turn that carries on after the form and reports the row
 * as saved; and a tool finding the app of the turn before.
 *
 * The model is a script. Nothing here opens an app on the computer.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-app-pick-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
delete process.env.ENIO_BUILTIN_APPS;
delete process.env.ENIO_APPS_DIR;
delete process.env.ENIO_ROUTING;
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });

const m = await import("./apps/manifest.js");
const r = await import("./apps/records.js");
const x = await import("./apps/cross-index.js");
const pick = await import("./app-pick.js");
const keeper = await import("./apps/keeper.js");
const t = await import("./tools/records.js");
const { allSpecialists, SPECIALISTS } = await import("./specialists.js");
const { routingExemplars } = await import("./routing-fast.js");
const { traitsOf } = await import("./tool-traits.js");
const store = await import("./memory/store.js");
const { runTurn } = await import("./agent.js");
const { closeDb } = await import("./memory/db.js");
after(() => {
  r.closeAppData();
  x.closeIndex();
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

const notMac = process.platform !== "darwin";
const NOW = new Date(2026, 10, 28, 14, 30);
const app = (id: string) => m.appById(id)!;
const idOf = (p: ReturnType<typeof pick.pickApp>) => (p.kind === "app" ? [p.app.id, p.how] : [p.kind]);
function add(appId: string, ref: string, values: Record<string, unknown>) {
  const checked = r.checkValues(app(appId), ref, values, { whole: true, now: NOW });
  assert.deepEqual([checked.problems, checked.unresolved], [[], []]);
  const written = r.createRow(app(appId), ref, checked.data, NOW);
  assert.ok(written.ok);
  return written.row;
}

describe("with no app added there is nothing in the prompt for apps", () => {
  test("no agent, no tools, no examples, nothing to pick", () => {
    assert.equal(keeper.keeperSpecialist(), null);
    assert.deepEqual(t.buildRecordTools(), []);
    assert.deepEqual(keeper.appExamples(), []);
    assert.equal(allSpecialists().some((s) => s.name === keeper.KEEPER), false);
    assert.deepEqual(allSpecialists().map((s) => s.name), SPECIALISTS.map((s) => s.name), "the agents are exactly the ones that were there before");
    assert.equal(routingExemplars(allSpecialists()).some((e) => e.specialist === keeper.KEEPER), false);
    assert.deepEqual(pick.pickApp("add Ana to my contacts"), { kind: "none" });
    assert.equal(pick.appOpenRequest("open contacts"), null, "the name is the computer's alone");
  });
});

describe("the one agent that keeps every app", () => {
  test("it appears with the first app, with what the apps hold in its description", () => {
    assert.ok(m.installApp("followups").ok);
    const k = keeper.keeperSpecialist();
    assert.ok(k);
    assert.match(k.description, /Contacts \(people\)/);
    assert.match(k.description, /Follow-ups \(conversations\)/);
    assert.equal(allSpecialists().filter((s) => s.name === keeper.KEEPER).length, 1);
    // An agent with no example is unreachable for anything ambiguous.
    const mine = routingExemplars(allSpecialists()).filter((e) => e.specialist === keeper.KEEPER).map((e) => e.text);
    for (const a of m.installedApps()) assert.ok(mine.includes(a.manifest.example!), `${a.id}'s example is one the router sees`);
  });

  test("six tools at most, shared with nobody, and every one has its row", () => {
    const k = keeper.keeperSpecialist()!;
    assert.ok(k.tools.length <= 6, `${k.tools.length} tools`);
    for (const s of SPECIALISTS) {
      const shared = s.tools.filter((name) => name !== "read_skill" && k.tools.includes(name));
      assert.deepEqual(shared, [], `${s.name} holds none of them`);
    }
    assert.deepEqual(t.buildRecordTools().map((tool) => tool.name).sort(), [...t.RECORD_TOOL_NAMES].sort());
    for (const name of t.RECORD_TOOL_NAMES) assert.ok(traitsOf(name), `${name} has a row in the traits table`);
    // The reading ones read Enio's own files, never the web, and do not act.
    for (const name of ["show_view", "find_records"]) assert.deepEqual([traitsOf(name)!.reads === "web", traitsOf(name)!.acts], [false, false], name);
    for (const name of ["add_record", "change_record"]) assert.equal(traitsOf(name)!.acts, true, name);
  });

  test("an app adds no tool: a third app is the same four", () => {
    const dir = join(m.appsDir(), "books");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "app.json"),
      JSON.stringify({
        id: "books",
        name: "Books",
        description: "What I have read.",
        icon: "book-open",
        version: 1,
        words: ["book", "books", "reading list"],
        example: "add Dune to my books",
        collections: [{ id: "books", label: "Books", singular: "book", plural: "books", titleField: "title", fields: [{ id: "title", label: "Title", type: "text", required: true }] }],
      }),
    );
    m.forgetLoadedApps();
    assert.deepEqual(m.loadApps().problems, []);
    assert.equal(m.installedApps().length, 3);
    assert.equal(t.buildRecordTools().length, 4);
    assert.equal(keeper.keeperSpecialist()!.tools.length, 5);
    assert.equal(allSpecialists().filter((s) => s.name === keeper.KEEPER).length, 1, "and still one agent");
  });
});

describe("which app a request is for", () => {
  test("in order: the one you are inside, the one named, the one whose words are there", () => {
    assert.deepEqual(idOf(pick.pickApp("add Dune to my books", "contacts")), ["contacts", "inside"]);
    assert.deepEqual(idOf(pick.pickApp("add Bob, in Contacts")), ["contacts", "named"]);
    assert.deepEqual(idOf(pick.pickApp("put the call with Bob in follow ups")), ["followups", "named"]);
    assert.deepEqual(idOf(pick.pickApp("@books what have I read?")), ["books", "named"]);
    assert.deepEqual(idOf(pick.pickApp("I talked to Bob about the quote")), ["followups", "words"]);
    assert.deepEqual(idOf(pick.pickApp("what is on my reading list?")), ["books", "words"]);
    // A name said beats a word of another app in the same message.
    assert.deepEqual(idOf(pick.pickApp("I talked to Bob, add him in Contacts")), ["contacts", "named"]);
  });

  test("two it could be: the one that can do whatever the other could, or a question", () => {
    // Follow-ups reads and writes Contacts, so nothing is lost by choosing it.
    assert.deepEqual(idOf(pick.pickApp("add a contact and log that we spoke")), ["followups", "covers"]);
    // Nothing joins Books to the others.
    const asked = pick.pickApp("add this one");
    assert.equal(asked.kind, "ask");
    if (asked.kind !== "ask") return;
    assert.match(asked.reply, /Books/);
    assert.deepEqual(asked.widget.options.map((o) => o.label).sort(), ["Books", "Contacts", "Follow-ups"]);
    // Each button says the app in words, so the answer needs no state.
    for (const option of asked.widget.options) {
      const again = pick.pickApp(option.send);
      assert.deepEqual([again.kind, again.kind === "app" ? again.app.manifest.name : null, again.kind === "app" ? again.how : null], ["app", option.label, "named"], option.send);
    }
    const twoSaid = pick.pickApp("which book did I lend to a contact?");
    assert.equal(twoSaid.kind, "ask", "a word of each, and neither covers the other");
    if (twoSaid.kind === "ask") assert.deepEqual(twoSaid.widget.options.map((o) => o.label).sort(), ["Books", "Contacts"]);
  });

  test("a name is a whole word of the message", () => {
    assert.equal(pick.namesApp("my facebooks page", app("books")), false);
    assert.equal(pick.namesApp("in Books.", app("books")), true);
    assert.equal(pick.namesApp("followups", app("followups")), true);
    assert.equal(pick.namesApp("Follow-ups", app("followups")), true);
    assert.equal(pick.namesApp("follow up with Ana", app("followups")), false, "the verb is not the app");
  });
});

describe("told or asked", () => {
  test("something to put in, a change, or news of something that happened", () => {
    for (const said of [
      "I talked to Tom today about the renewal",
      "I spoke with Lena yesterday",
      "we met with Acme this morning",
      "I just called Ana, she wants a sample",
      "I've emailed Tom the contract",
      "had a meeting with Ana Souza this morning, she asked for a sample",
      "had coffee with Nina",
      "add Bruno Dias from Acme to my contacts",
      "log a call with Lena Park: she wants the quote by Friday",
      "new contact: Mara Voss, mara@voss.example",
      "please add Omar to contacts",
      "can you log that I called Tom",
      "change Tom Reed's company to Hooli",
      "update her role to COO",
      "mark it done",
      // Carrying on from the message before.
      "and I met Lena Park yesterday, she signed the contract",
      "also add Mara Voss from Voss Labs",
      "oh, and log a call with Tom",
    ]) {
      assert.equal(pick.tellsApp(said), true, said);
    }
    // News about a row the app has, which only its name gives away.
    assert.equal(pick.tellsApp("Tom Reed moved to Hooli", ["Tom Reed"]), true);
    assert.equal(pick.tellsApp("Lena is now the COO", ["Lena Park"]), true);
    assert.equal(pick.tellsApp("Tom's company is now Hooli", ["Tom Reed"]), true);
    assert.equal(pick.tellsApp("Tom Reed moved to Hooli", []), false, "with nobody of that name it is not read as news");
  });

  test("a question, however it is put, keeps its tools", () => {
    for (const said of [
      "who have I not spoken to in a month?",
      "what do I have on Lena Park?",
      "show me my contacts",
      "list everyone at Acme",
      "find Tom",
      "how many contacts do I have",
      "did I talk to Tom last week",
      "have I called Lena",
      "I talked to Tom, what did he say last time?",
      "I need Tom's email",
      "I want to know who is due",
      "I looked for Ana and could not find her",
      "when did we last speak with Globex",
      "tell me about Lena",
      "can you show me who is due",
      "Lena Park",
      "contacts at Acme",
      "and who is due this week",
      "also, what do I have on Tom?",
      "",
    ]) {
      assert.equal(pick.tellsApp(said, ["Lena Park", "Tom Reed"]), false, said);
    }
    assert.equal(pick.tellsApp("Tom Reed's email", ["Tom Reed"]), false, "a name and a noun is a question with its mark left off");
  });
});

describe("a reply that says a row was written", () => {
  test("is heard, and an answer that reads rows back is not", () => {
    for (const reply of [
      "I updated Lena Park's conversation record to include the new interaction. The record is now in the app.",
      "I've added Bruno Dias to your contacts.",
      "I have just logged the call with Tom.",
      "Done. The conversation has been recorded.",
      "Tom Reed has been successfully added.",
      "The change is now saved.",
    ]) {
      assert.equal(pick.claimsRowWritten(reply), true, reply);
    }
    for (const reply of [
      "Tom Reed's email is tom@globex.example.",
      "You have 5 contacts.",
      "You last spoke to Tom Reed on Thursday; the call was logged as a renewal discussion.",
      "Lena Park was added to the quote thread by Tom, according to the summary.",
      "Which Ana did you mean?",
      "I found two people at Acme.",
    ]) {
      assert.equal(pick.claimsRowWritten(reply), false, reply);
    }
    // In the passive it is a claim only where something was just told.
    const passive = "A conversation was logged for Tom Reed today. Would you like to add a summary, next step, or follow-up date?";
    assert.equal(pick.claimsRowWritten(passive), false);
    assert.equal(pick.claimsRowWritten(passive, true), true);
    assert.equal(pick.claimsRowWritten("Which Ana did you mean, Ana Clair or Ana Souza?", true), false);
  });
});

describe("open, said of an app", () => {
  const kind = (said: string) => {
    const o = pick.appOpenRequest(said);
    return o ? [o.kind, "app" in o ? o.app.id : o.name] : null;
  };
  test("the name alone could be either; said, it is the one said", () => {
    assert.deepEqual(kind("open contacts"), ["either", "contacts"]);
    assert.deepEqual(kind("Open the Contacts app"), ["either", "contacts"]);
    assert.deepEqual(kind("open contacts in Enio"), ["enter", "contacts"]);
    assert.deepEqual(kind("open follow-ups in enio"), ["enter", "followups"]);
    assert.deepEqual(kind("open contacts on this computer"), ["computer", "contacts"]);
    assert.deepEqual(kind("show my books"), ["either", "books"]);
    // Said as a person says it, and as speech arrives: what is round the
    // request is taken off as the computer's grammar takes it off, so the
    // two cannot read one message as two different apps.
    assert.deepEqual(kind("Can you open Contacts for me?"), ["either", "contacts"]);
    assert.deepEqual(kind("Hey Enio, open up contacts in Enio, please."), ["enter", "contacts"]);
    assert.deepEqual(kind("Open contacts."), ["either", "contacts"]);
  });
  test("anything else is not this", () => {
    for (const said of ["open safari", "how do I open contacts?", "open contacts and add Ana", "contacts", "open the contacts for Acme and email them", "can you open a contact for Bob", "Can you open contacts for me and add Ana?"]) {
      assert.equal(kind(said), null, said);
    }
  });
});

describe("the tools fill a form in, and stop", () => {
  const tools = () => Object.fromEntries(t.buildRecordTools().map((tool) => [tool.name, tool]));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Out = { text: string; widget?: any; final?: unknown };
  const run = async (name: string, args: Record<string, unknown>): Promise<Out> => {
    const out = await tools()[name]!.run(args);
    return typeof out === "string" ? { text: out } : (out as Out);
  };
  const inApp = (id: string, request = "the request") => t.setRecordScope({ app: app(id), sessionId: "s-tools", request, open: null });

  test("with no app for the turn, every tool says so and does nothing", async () => {
    t.setRecordScope(null);
    for (const name of t.RECORD_TOOL_NAMES) {
      const out = await run(name, { collection: "people", view: "everyone", values: { name: "X" }, record: "X" });
      assert.match(out.text, /No app is open/);
      assert.equal(out.widget, undefined);
    }
    assert.equal(r.listRows(app("contacts"), "people").length, 0);
  });

  test("add_record ends the turn on a filled form and writes no row", async () => {
    inApp("contacts", "add Ana Clair from Acme to my contacts");
    const out = await run("add_record", { collection: "people", values: { name: "Ana Clair", company: "Acme" } });
    assert.ok(out.final, "the turn ends here");
    assert.equal(out.widget?.type, "form");
    assert.deepEqual((out.widget as { values: Record<string, unknown> }).values, { name: "Ana Clair", company: "Acme" });
    assert.equal((out.widget as { status: string }).status, "pending");
    assert.equal(r.listRows(app("contacts"), "people").length, 0, "nothing is written until a person saves");
    assert.doesNotMatch(String(typeof out.final === "string" ? out.final : out.text), /\b(?:added|saved)\b(?! yet)/i);

    const waiting = r.pendingProposals(app("contacts"));
    assert.equal(waiting.length, 1);
    assert.deepEqual([waiting[0]!.sessionId, waiting[0]!.request], ["s-tools", "add Ana Clair from Acme to my contacts"]);
    const saved = r.settleProposal(app("contacts"), waiting[0]!.id, { save: waiting[0]!.values }, NOW);
    assert.ok(saved.ok);
    assert.equal(r.listRows(app("contacts"), "people").length, 1);
  });

  test("a value the collection has no field for goes back to the model, with no form", async () => {
    inApp("contacts", "add Bo, shoe size 9");
    const out = await run("add_record", { collection: "people", values: { name: "Bo", shoe_size: 9 } });
    assert.equal(out.final, undefined);
    assert.equal(out.widget, undefined);
    assert.match(out.text, /shoe_size/);
    assert.equal(r.pendingProposals(app("contacts")).length, 0);
  });

  test("a name that is two people is asked, with a button for each", async () => {
    add("contacts", "people", { name: "Ana Souza" });
    add("contacts", "people", { name: "Tom Reed", company: "Globex" });
    inApp("followups", "I talked to Ana about the quote");
    const out = await run("add_record", { collection: "interactions", values: { person: "Ana", summary: "The quote" } });
    assert.ok(out.final);
    assert.equal(out.widget?.type, "choice");
    assert.deepEqual((out.widget as unknown as { options: Array<{ label: string }> }).options.map((o) => o.label).sort(), ["Ana Clair", "Ana Souza"]);
    assert.equal(r.pendingProposals(app("followups")).length, 0, "no form for nobody in particular");

    const nobody = await run("add_record", { collection: "interactions", values: { person: "Zed", summary: "Hello" } });
    assert.ok(nobody.final);
    assert.match(String(typeof nobody.final === "string" ? nobody.final : nobody.text), /no person called "Zed" in Contacts/);
    // The way forward is a button that says it in words, and what it says
    // is a request for the app the person lives in.
    const offer = (nobody.widget as { options: Array<{ send: string }> }).options[0]!.send;
    const where = pick.pickApp(offer);
    assert.deepEqual([where.kind, where.kind === "app" ? where.app.id : null], ["app", "contacts"], offer);
    assert.equal(r.pendingProposals(app("followups")).length, 0);

    // The answer to "which Ana" comes back as the same request with the
    // name written out. Asked again, the model passes "Ana" again.
    inApp("followups", "I talked to Ana about the quote (I mean Ana Souza)");
    const settled = await run("add_record", { collection: "interactions", values: { person: "Ana", summary: "The quote" } });
    assert.equal(settled.widget?.type, "form");
    assert.equal(settled.widget.titles[settled.widget.values.person], "Ana Souza");
    for (const p of r.pendingProposals(app("followups"))) r.settleProposal(app("followups"), p.id, { discard: true });
  });

  test("change_record fills in a change to one row, and leaves the row as it was", async () => {
    inApp("followups", "Tom Reed moved to Hooli");
    const out = await run("change_record", { collection: "contacts.people", record: "Tom Reed", values: { company: "Hooli" } });
    assert.ok(out.final);
    const form = out.widget as { type: string; recordId: string | null; changed: string[]; values: Record<string, unknown> };
    assert.equal(form.type, "form");
    assert.ok(form.recordId);
    assert.deepEqual(form.changed, ["company"]);
    assert.equal(form.values.name, "Tom Reed", "the whole row is on the card, with the change in it");
    assert.equal(r.getRow(app("contacts"), "people", form.recordId)?.data.company, "Globex");
    for (const p of r.pendingProposals(app("followups"))) r.settleProposal(app("followups"), p.id, { discard: true });
  });

  test("a form holds what the person said, and nothing the model went on to add", async () => {
    inApp("followups", "I talked to Tom today about the renewal");
    const out = await run("add_record", {
      collection: "interactions",
      values: { person: "Tom Reed", date: "2026-01-02", kind: "call", summary: "Discussed renewal terms and timing.", next_step: "Send renewal proposal by end of week.", follow_up_on: "2099-01-01", done: "no" },
    });
    const v = out.widget.values as Record<string, unknown>;
    assert.equal(out.widget.type, "form");
    assert.equal("next_step" in v, false, "a next step nobody said");
    assert.equal("follow_up_on" in v, false, "a day nobody named");
    assert.equal(String(v.date).slice(0, 10), r.today(new Date()), "a day nobody named falls back to the field's own default");
    assert.equal(v.summary, "I talked to Tom today about the renewal", "text that must be there and is mostly not theirs is their own sentence");
    assert.equal(v.kind, "call", "a choice from the list is a reading the card shows");
    assert.doesNotMatch(out.text, /proposal|2099/);

    // Said, it stays: the field named, the day named.
    inApp("followups", "log a call with Tom Reed yesterday: he wants the contract, next step is to send it, follow up tomorrow");
    const kept = await run("add_record", {
      collection: "interactions",
      values: { person: "Tom Reed", date: "yesterday", kind: "call", summary: "He wants the contract", next_step: "Send it", follow_up_on: "tomorrow" },
    });
    const k = kept.widget.values as Record<string, unknown>;
    assert.equal(k.next_step, "Send it");
    assert.equal(k.summary, "He wants the contract");
    assert.notEqual(k.date, k.follow_up_on);
    assert.ok(k.follow_up_on);

    // A choice that is not on the list is left for the person, not sent back.
    inApp("followups", "had coffee with Tom Reed this morning");
    const coffee = await run("add_record", { collection: "interactions", values: { person: "Tom Reed", kind: "coffee", summary: "Had coffee" } });
    assert.equal(coffee.widget?.type, "form");
    assert.equal("kind" in coffee.widget.values, false);

    // A change nobody asked for is not made.
    inApp("contacts", "Tom Reed moved to Hooli");
    const change = await run("change_record", { collection: "people", record: "Tom Reed", values: { company: "Hooli", role: "Vice President", email: "tom@hooli.example" } });
    assert.deepEqual(change.widget.changed, ["company"]);
    for (const id of ["contacts", "followups"]) for (const p of r.pendingProposals(app(id))) r.settleProposal(app(id), p.id, { discard: true });
  });

  test("which row is the person's to say, even when the model names one", async () => {
    // Shown both Anas, the model passed one of them for "Ana".
    inApp("followups", "I talked to Ana about pricing");
    const guessed = await run("add_record", { collection: "interactions", values: { person: "Ana Souza", summary: "Pricing" } });
    assert.equal(guessed.widget?.type, "choice");
    assert.deepEqual(guessed.widget.options.map((o: { label: string }) => o.label).sort(), ["Ana Clair", "Ana Souza"]);
    assert.equal(r.pendingProposals(app("followups")).length, 0);
    // The same for the row a change is made to.
    inApp("contacts", "Ana moved to Hooli");
    const changed = await run("change_record", { collection: "people", record: "Ana Clair", values: { company: "Hooli" } });
    assert.equal(changed.widget?.type, "choice");
    // Named in full, or by a word that is nobody else's, it is taken.
    inApp("followups", "I talked to Ana Souza about pricing");
    assert.equal((await run("add_record", { collection: "interactions", values: { person: "Ana Souza", summary: "Pricing" } })).widget?.type, "form");
    inApp("followups", "I talked to Tom about pricing");
    assert.equal((await run("add_record", { collection: "interactions", values: { person: "Tom Reed", summary: "Pricing" } })).widget?.type, "form");
    // A person nobody named at all is not filled in.
    inApp("followups", "log a call about pricing");
    const nobody = await run("add_record", { collection: "interactions", values: { person: "Tom Reed", summary: "Pricing" } });
    assert.equal("person" in nobody.widget.values, false);
    assert.match(nobody.text, /Still needed[^\n]*Person/);
    // Unless they are on screen, which is what "her" means.
    const ana = r.listRows(app("contacts"), "people").find((row) => row.data.name === "Ana Souza")!;
    t.setRecordScope({ app: app("followups"), sessionId: "s-tools", request: "log a call with her about pricing", open: { ref: "contacts.people", id: ana.id }, heard: t.openRowNote(app("followups"), { ...ana, collection: "contacts.people" }) });
    const her = await run("add_record", { collection: "interactions", values: { person: "Ana Souza", summary: "Pricing" } });
    assert.equal(her.widget.titles[her.widget.values.person], "Ana Souza");
    for (const p of r.pendingProposals(app("followups"))) r.settleProposal(app("followups"), p.id, { discard: true });
  });

  test("a new row with the name of one that is there is a change to it", async () => {
    inApp("followups", "Tom Reed moved to Hooli");
    const out = await run("add_record", { collection: "contacts.people", values: { name: "Tom Reed", company: "Hooli" } });
    assert.equal(out.widget.type, "form");
    assert.ok(out.widget.recordId, "the form is a change to the Tom Reed there is");
    assert.deepEqual(out.widget.changed, ["company"]);
    assert.match(out.text, /a change to Tom Reed in Contacts/, "and it says the app the row lives in");
    inApp("contacts", "add Tom Reed to my contacts");
    const same = await run("add_record", { collection: "people", values: { name: "tom reed" } });
    assert.ok(same.final);
    assert.equal(same.widget, undefined);
    assert.match(same.text, /already in Contacts/);
    assert.equal(r.listRows(app("contacts"), "people").filter((row) => /tom reed/i.test(String(row.data.name))).length, 1);
    for (const id of ["contacts", "followups"]) for (const p of r.pendingProposals(app(id))) r.settleProposal(app(id), p.id, { discard: true });
  });

  test("what was said a turn ago is said", async () => {
    t.setRecordScope({ app: app("contacts"), sessionId: "s-tools", request: "add him to my contacts", open: null, heard: "who is Bruno Dias?\nBruno Dias runs purchasing at Acme." });
    const out = await run("add_record", { collection: "people", values: { name: "Bruno Dias", company: "Acme", role: "Chief Wizard" } });
    assert.deepEqual(out.widget.values, { name: "Bruno Dias", company: "Acme" });
    for (const p of r.pendingProposals(app("contacts"))) r.settleProposal(app("contacts"), p.id, { discard: true });
  });

  test("a view is rows to read out and a count, with the table for the window", async () => {
    inApp("contacts");
    const out = await run("show_view", { view: "everyone" });
    assert.equal(out.final, undefined, "the model answers from it");
    assert.match(out.text, /3 people/);
    assert.equal(out.widget?.type, "records");
    assert.equal((out.widget as { total: number }).total, 3);
    const none = await run("find_records", { collection: "people", query: "nobody-by-this-name" });
    assert.match(none.text, /no people/);
    assert.match(none.text, /say so/i, "nothing found is said as nothing found");
    const missing = await run("show_view", { view: "pipeline" });
    assert.match(missing.text, /no view/);
  });

  test("what the model is offered is this app's own lists, as closed choices", () => {
    const defs = t.forApp(t.buildRecordTools() as never, app("followups")) as Array<{ name: string; parameters: { properties: Record<string, { enum?: string[] }> } }>;
    const of = (name: string, key: string) => defs.find((d) => d.name === name)!.parameters.properties[key]!.enum;
    assert.deepEqual(of("show_view", "view"), app("followups").views.map((v) => v.id));
    assert.deepEqual([...of("add_record", "collection")!].sort(), ["contacts.people", "interactions"]);
    const role = t.describeApp(app("followups"), NOW);
    assert.match(role, /Follow-ups/);
    assert.match(role, /2026-11-28/, "today's date is in the role to copy, not to work out");
    assert.match(role, /Sat/);
  });

  test("the shipped apps read to the keeper as they did when it was measured on them", () => {
    // What it holds and its views, as tools/records.ts wrote them before a
    // label was ever put beside an id, pasted from that code's own output.
    // The days and the guide are taken from where they are kept, so the
    // whole text is compared and only the part built there is held here.
    const holds: Record<string, string> = {
      contacts: [
        `You are working in the user's app "Contacts": The people you know, and how to reach them.`,
        "",
        "What it holds:",
        "- people (one is a person): name, phone, email, company, role, tags, notes, birthday (a date)",
        "",
        "Its views:",
        "- everyone: Everyone. All the people, by name.",
        "- by_company: By company. Everyone, grouped so the same company is together.",
      ].join("\n"),
      followups: [
        `You are working in the user's app "Follow-ups": Who you spoke to, what was said, and what comes next.`,
        "",
        "What it holds:",
        "- interactions (one is a conversation): person (a person, by name), date (a date), kind (call, meeting, email, message), summary, next_step, follow_up_on (a date), done (yes or no)",
        "- contacts.people (one is a person, kept in Contacts): name, phone, email, company, role, tags, notes, birthday (a date)",
        "",
        "Its views:",
        "- recent: Recent conversations. What was said lately, newest first.",
        "- due: Follow-ups due. Follow-ups whose day has come or passed and are not done.",
        "- quiet: Not spoken to in a month. People with no conversation in the last 30 days, or none at all.",
        "- people: People. Everyone, with the day you last spoke.",
      ].join("\n"),
    };
    for (const [id, head] of Object.entries(holds)) {
      assert.ok(app(id).guide, `${id} has a guide`);
      assert.equal(t.describeApp(app(id), NOW), `${head}\n\n${r.daysAround(NOW)}\n\n${app(id).guide}`, id);
    }
  });
});

/* ───────────────────────────────────────────────────────────── a turn ── */

type Reply = { content?: string; tool?: { name: string; args: unknown } };
const realFetch = globalThis.fetch;
function scripted(replies: Reply[]) {
  const queue = [...replies];
  const asked: Array<{ messages: Array<{ role: string; content: unknown }>; tools: string[] }> = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    // The embedding model is fetched through this stub too, on the first
    // routed message, and would take a scripted reply for a file. Without
    // embeddings the fast tier says nothing and the model routes.
    if (/huggingface/.test(String(_url))) throw new Error("no network in tests");
    const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> };
    asked.push({ messages: body.messages ?? [], tools: (body.tools ?? []).map((tool) => tool.function.name) });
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
const registryOf = (extra: Array<{ name: string }> = []) => {
  const all = [...t.buildRecordTools(), ...extra];
  return { all, byName: new Map(all.map((tool) => [tool.name, tool])), dropped: [] };
};
async function say(text: string, replies: Reply[], overrides: Record<string, unknown> = {}, registry = registryOf(), thread: Array<{ role: string; content: string }> = [], session = store.startSession()) {
  const asked = scripted(replies);
  const widgets: Array<{ type: string } & Record<string, unknown>> = [];
  const panels: Array<[string, string | undefined]> = [];
  // The app the reply is labelled with, and what a reopened conversation
  // would label it with.
  const apps: Array<{ id: string; name: string }> = [];
  const history: Array<{ role: string; content: string }> = thread.map((m) => ({ ...m }));
  try {
    const result = await runTurn(text, history as never, registry as never, session, { onWidget: (w) => widgets.push(w as never), onPanel: (p, v) => panels.push([p, v]), onApp: (a) => void apps.push(a) }, overrides);
    const reopened = store.conversationMessages(session).filter((msg) => msg.role === "assistant").at(-1)?.app ?? null;
    return { asked, widgets, panels, apps, reopened, reply: result.reply, specialist: result.specialist, tools: result.toolsUsed };
  } finally {
    globalThis.fetch = realFetch;
  }
}
const shown = (asked: Awaited<ReturnType<typeof say>>["asked"]) => asked.flatMap((a) => a.messages.map((msg) => String(msg.content ?? ""))).join("\n");

describe("a turn in an app", () => {
  test("a greeting after the keeper's question is answered, not asked which app again", async () => {
    // The owner's window: "list all Enio apps" was asked which app, and
    // then every "hi" and "hello" was too, with no model asked, because a
    // one-word message goes where the conversation last was and the
    // question itself was the keeper's turn.
    const session = store.startSession();
    const first = await say("show me everything", [], { specialist: "keeper" }, registryOf(), [], session);
    assert.match(first.reply, /^Which app is this for/);
    assert.equal(first.asked.length, 0);

    const hello = await say("hello", [{ content: "Hello. What can I do for you?" }], {}, registryOf(), [], session);
    assert.doesNotMatch(hello.reply, /Which app is this for/);
    assert.equal(hello.reply, "Hello. What can I do for you?");
    assert.notEqual(hello.specialist, "keeper");
    assert.deepEqual(hello.widgets, [], "no card with the apps as buttons");
    assert.ok(hello.asked.length > 0, "a model answered");

    // And the conversation is no longer the keeper's, so the next one is
    // not carried there either.
    const thanks = await say("thanks", [{ content: "You're welcome." }], {}, registryOf(), [], session);
    assert.equal(thanks.reply, "You're welcome.");
  });

  test("one word that names an app, after the question, is still the answer to it", async () => {
    const session = store.startSession();
    await say("show me everything", [], { specialist: "keeper" }, registryOf(), [], session);
    const turn = await say("Contacts", [{ content: "Here is what Contacts holds." }], {}, registryOf(), [], session);
    assert.equal(turn.specialist, "keeper");
    assert.deepEqual(turn.apps, [{ id: "contacts", name: "Contacts" }]);
  });

  test("open contacts, with nothing on the computer to confuse it with, enters the app and asks no model", async () => {
    const turn = await say("open contacts in Enio", []);
    assert.equal(turn.asked.length, 0);
    assert.deepEqual(turn.panels, [["app", "contacts"]]);
    assert.match(turn.reply, /enio:\/\/panel\/app\/contacts/);
    // Opening an app is the harness's doing, not the app answering.
    assert.deepEqual([turn.apps, turn.reopened], [[], null]);
  });

  test("the name alone, with the Contacts app on this computer, is asked about", { skip: notMac }, async () => {
    const turn = await say("open contacts", [], {}, registryOf([{ name: "open_app" }]));
    assert.equal(turn.asked.length, 0);
    assert.deepEqual(turn.panels, [], "nothing opens on a guess");
    assert.equal(turn.widgets[0]?.type, "choice");
    const sends = (turn.widgets[0] as unknown as { options: Array<{ send: string }> }).options.map((o) => o.send);
    assert.deepEqual(sends.map((s) => pick.appOpenRequest(s)?.kind), ["enter", "computer"], "each button says which, in words");
  });

  test("inside an app the turn is the app's: its fields in the role, the rows the message names beside it", async () => {
    const turn = await say(
      "I talked to Tom today about the renewal",
      [{ tool: { name: "add_record", args: { collection: "interactions", values: { person: "Tom Reed", summary: "The renewal", date: "today" } } } }, { content: "I added it and saved it for you." }],
      { specialist: "keeper", app: "followups" },
    );
    assert.equal(turn.specialist, "keeper");
    // The reply is the app's, live and when the conversation is reopened:
    // one agent serves every app, and its name is not who the person asked.
    assert.deepEqual(turn.apps, [{ id: "followups", name: "Follow-ups" }]);
    assert.deepEqual(turn.reopened, { id: "followups", name: "Follow-ups" });
    assert.equal(turn.asked.length, 1, "the turn ends on the form: the model is not asked what happened");
    // Told something, the turn is not handed the tools that read.
    assert.deepEqual([...turn.asked[0]!.tools].sort(), ["add_record", "change_record"]);
    const all = shown(turn.asked);
    assert.match(all, /Follow-ups/);
    assert.match(all, /interactions/);
    assert.match(all, /Tom Reed/, "the person the message names is looked up for it");
    assert.match(all, /Globex/);
    assert.equal(turn.widgets.at(-1)?.type, "form");
    assert.doesNotMatch(turn.reply, /I added it and saved it/);
    assert.equal(r.listRows(app("followups"), "interactions").length, 0, "and nothing is written");
    for (const p of r.pendingProposals(app("followups"))) r.settleProposal(app("followups"), p.id, { discard: true });
  });

  test("what else the app holds on a named row is shown for a question, and not while logging", async () => {
    const tom = r.listRows(app("contacts"), "people").find((row) => row.data.name === "Tom Reed")!;
    const old = r.createRow(app("followups"), "interactions", { person: tom.id, date: "2026-10-01", summary: "Pricing for the spring order" }, NOW);
    assert.ok(old.ok);
    const asked = await say("what do I have on Tom Reed?", [{ content: "Tom Reed is at Globex." }], { specialist: "keeper", app: "followups" });
    assert.match(shown(asked.asked), /Pricing for the spring order/);
    // Shown it while logging a new conversation, the model copied it.
    const told = await say("I talked to Tom Reed today about the contract", [{ tool: { name: "add_record", args: { collection: "interactions", values: { person: "Tom Reed", summary: "The contract" } } } }], { specialist: "keeper", app: "followups" });
    assert.doesNotMatch(shown(told.asked), /Pricing for the spring order/);
    r.deleteRow(app("followups"), "interactions", old.row.id, NOW);
    for (const p of r.pendingProposals(app("followups"))) r.settleProposal(app("followups"), p.id, { discard: true });
  });

  test("asked something, it holds all four, and answers from what it read", async () => {
    const turn = await say("who is in my contacts?", [{ tool: { name: "show_view", args: { view: "everyone" } } }, { content: "Ana Clair, Ana Souza and Tom Reed." }], { specialist: "keeper", app: "contacts" });
    assert.deepEqual([...turn.asked[0]!.tools].sort(), ["add_record", "change_record", "find_records", "show_view"]);
    assert.equal(turn.reply, "Ana Clair, Ana Souza and Tom Reed.");
    assert.equal(turn.widgets.at(-1)?.type, "records");
  });

  test("told something and calling nothing, it is sent back for the call", async () => {
    const turn = await say(
      "Tom Reed moved to Hooli",
      [{ content: "Tom Reed moved to Hooli." }, { tool: { name: "change_record", args: { collection: "people", record: "Tom Reed", values: { company: "Hooli" } } } }],
      { specialist: "keeper", app: "contacts" },
    );
    assert.equal(turn.asked.length, 2);
    assert.match(shown([turn.asked[1]!]), /You called nothing for that/);
    assert.equal(turn.widgets.at(-1)?.type, "form");
    assert.doesNotMatch(turn.reply, /^Tom Reed moved to Hooli\.$/);
    assert.match(turn.reply, /not saved yet/);
    for (const p of r.pendingProposals(app("contacts"))) r.settleProposal(app("contacts"), p.id, { discard: true });
  });

  test("and when it calls nothing again, the reply says nothing was filled in", async () => {
    const turn = await say("Tom Reed moved to Hooli", [{ content: "Tom Reed moved to Hooli." }, { content: "Noted, Tom Reed is at Hooli now." }], { specialist: "keeper", app: "contacts" });
    assert.match(turn.reply, /I did not fill anything in/);
    assert.match(turn.reply, /Contacts/);
    assert.equal(r.getRow(app("contacts"), "people", r.listRows(app("contacts"), "people").find((row) => row.data.name === "Tom Reed")!.id)?.data.company, "Globex");
  });

  test("saying a row was written, with nothing called, is sent back whatever the message was", async () => {
    // Not heard as told ("signed" is no news word), so the reading tools
    // were there and nothing else would have caught it.
    assert.equal(pick.tellsApp("Tom Reed signed the contract yesterday", ["Tom Reed"]), false);
    const turn = await say(
      "Tom Reed signed the contract yesterday",
      [
        { content: "I updated Tom Reed's conversation record to include the new interaction. The record is now in the app." },
        { tool: { name: "add_record", args: { collection: "interactions", values: { person: "Tom Reed", summary: "Signed the contract", date: "yesterday" } } } },
      ],
      { specialist: "keeper", app: "followups" },
    );
    assert.equal(turn.asked.length, 2);
    assert.match(shown([turn.asked[1]!]), /You called nothing for that/);
    assert.equal(turn.widgets.at(-1)?.type, "form");
    assert.doesNotMatch(turn.reply, /is now in the app/);
    for (const p of r.pendingProposals(app("followups"))) r.settleProposal(app("followups"), p.id, { discard: true });
  });

  test("an earlier form is shown to the keeper as the call it was; everyone else reads the thread as it is", async () => {
    // From what the tools really say, so the two cannot drift apart.
    const tool = (name: string) => t.buildRecordTools().find((x) => x.name === name)!;
    t.setRecordScope({ app: app("followups"), sessionId: "s-thread", request: "add Bruno Dias from Acme, bruno@acme.example", open: null });
    const added = (await tool("add_record").run({ collection: "contacts.people", values: { name: "Bruno Dias", company: "Acme", email: "bruno@acme.example" } })) as { text: string };
    t.setRecordScope({ app: app("followups"), sessionId: "s-thread", request: "I talked to Tom Reed today about the renewal", open: null });
    // The tools read the real clock, so the day is today's whatever it is.
    const talked = (await tool("add_record").run({ collection: "interactions", values: { person: "Tom Reed", date: "today", kind: "call", summary: "The renewal" } })) as { text: string };
    t.setRecordScope({ app: app("followups"), sessionId: "s-thread", request: "Tom Reed moved to Hooli", open: null });
    const changed = (await tool("change_record").run({ collection: "contacts.people", record: "Tom Reed", values: { company: "Hooli" } })) as { text: string };
    for (const text of [added.text, talked.text, changed.text]) assert.equal(t.isFormAccount(text), true, text);
    for (const p of r.pendingProposals(app("followups"))) r.settleProposal(app("followups"), p.id, { discard: true });
    t.setRecordScope(null);

    const thread = [
      { role: "user", content: "add Bruno Dias from Acme, bruno@acme.example" },
      { role: "assistant", content: added.text },
      { role: "assistant", content: "You saved Bruno Dias to Contacts." },
      { role: "user", content: "I talked to Tom Reed today about the renewal" },
      { role: "assistant", content: talked.text },
      { role: "assistant", content: "You discarded the new conversation. Nothing in Follow-ups changed." },
      { role: "user", content: "Tom Reed moved to Hooli" },
      { role: "assistant", content: changed.text },
      { role: "user", content: "which Ana is at Umbrella?" },
      { role: "assistant", content: "Ana Souza is at Umbrella." },
    ];
    const seen = t.formsAsCalls(thread as never[], thread.length, app("followups")) as Array<{ role: string; content: string | null; tool_calls?: Array<{ function: { name: string; arguments: string } }> }>;
    const calls = seen.filter((m) => m.tool_calls).map((m) => ({ name: m.tool_calls![0]!.function.name, args: JSON.parse(m.tool_calls![0]!.function.arguments) }));
    assert.deepEqual(calls, [
      { name: "add_record", args: { collection: "contacts.people", values: { name: "Bruno Dias", email: "bruno@acme.example", company: "Acme" } } },
      { name: "add_record", args: { collection: "interactions", values: { person: "Tom Reed", date: r.today(new Date()), kind: "call", summary: "The renewal" } } },
      { name: "change_record", args: { collection: "contacts.people", record: "Tom Reed", values: { company: "Hooli" } } },
    ]);
    const results = seen.filter((m) => m.role === "tool").map((m) => String(m.content));
    assert.match(results[0]!, /they saved it/);
    assert.match(results[1]!, /they discarded it/);
    assert.match(results[2]!, /Saving it is theirs/, "one still waiting says so");
    assert.equal(seen.some((m) => m.role === "assistant" && /I filled in|You saved|You discarded/.test(String(m.content))), false);
    assert.equal(seen.filter((m) => m.role === "user").length, 4, "what the person said stays");
    assert.equal(seen.at(-1)?.content, "Ana Souza is at Umbrella.", "and so does an answer in the model's own words");

    // A reply of this turn that copies the wording is not a call that was made.
    const now = t.formsAsCalls([...thread, { role: "user", content: "add Mara" }, { role: "assistant", content: added.text }] as never[], thread.length, app("followups")) as Array<{ content: string | null }>;
    assert.equal(now.at(-1)?.content, added.text);
    // Another app's account, which this app cannot read back, stays text.
    const foreign = [{ role: "user", content: "x" }, { role: "assistant", content: `I filled in a new invoice for Billing. It is not saved yet: check it and press Save.\n\n- Total: 40` }];
    assert.deepEqual(t.formsAsCalls(foreign as never[], 2, app("followups")), foreign);

    // And in a turn: the keeper's request holds the calls, another agent's the text.
    const told = await say(
      "I talked to Tom Reed today about the renewal",
      [{ tool: { name: "add_record", args: { collection: "interactions", values: { person: "Tom Reed", summary: "The renewal", date: "today" } } } }],
      { specialist: "keeper", app: "followups" },
      registryOf(),
      thread,
    );
    const sent = told.asked[0]!.messages as Array<{ role: string; content: unknown; tool_calls?: unknown[] }>;
    assert.equal(sent.filter((m) => m.tool_calls?.length).length, 3);
    assert.doesNotMatch(sent.map((m) => String(m.content ?? "")).join("\n"), /I filled in a new person|You saved Bruno Dias/);
    for (const p of r.pendingProposals(app("followups"))) r.settleProposal(app("followups"), p.id, { discard: true });
    const other = await say("hello there", [{ content: "Hello." }], { specialist: "generalist" }, registryOf(), thread);
    assert.match(shown(other.asked), /You saved Bruno Dias/);
  });

  test("a claim with a question on the end is not a question back", async () => {
    const turn = await say(
      "I talked to Tom Reed today about the renewal",
      [
        { content: "A conversation was logged for Tom Reed today. Would you like to add a summary, next step, or follow-up date?" },
        { tool: { name: "add_record", args: { collection: "interactions", values: { person: "Tom Reed", summary: "The renewal", date: "today" } } } },
      ],
      { specialist: "keeper", app: "followups" },
    );
    assert.equal(turn.asked.length, 2);
    assert.equal(turn.widgets.at(-1)?.type, "form");
    for (const p of r.pendingProposals(app("followups"))) r.settleProposal(app("followups"), p.id, { discard: true });
  });

  test("a question back is the reply working, and stands", async () => {
    const turn = await say("I talked to Ana about pricing", [{ content: "Which Ana did you mean, Ana Clair or Ana Souza?" }], { specialist: "keeper", app: "followups" });
    assert.equal(turn.asked.length, 1);
    assert.match(turn.reply, /Which Ana/);
  });

  test("which app is asked before any model is, when the words do not say", async () => {
    const turn = await say("add this one", [], { specialist: "keeper" });
    assert.equal(turn.asked.length, 0);
    assert.equal(turn.widgets[0]?.type, "choice");
    assert.match(turn.reply, /Which app/);
  });

  test("a turn that is not the keeper's leaves no app behind for a tool to find", async () => {
    await say("show me everyone", [{ tool: { name: "show_view", args: { view: "everyone" } } }, { content: "Three people." }], { specialist: "keeper", app: "contacts" });
    assert.equal(t.recordScope()?.app.id, "contacts");
    await say("hello there", [{ content: "Hello." }], { specialist: "generalist" });
    assert.equal(t.recordScope(), null);
  });
});

/* ───────────────────────────────────────────────── apps a person made ── */

/** A made-up app, written where an added one lives, as the editor's Add
 *  leaves it. Each group below takes its own away again, so what the
 *  question offers in one does not depend on another. */
function make(manifest: { id: string } & Record<string, unknown>): void {
  const dir = join(m.appsDir(), manifest.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "app.json"), JSON.stringify({ icon: "box", version: 1, ...manifest }));
  m.forgetLoadedApps();
  assert.deepEqual(m.loadApps().problems, []);
}
function unmake(...ids: string[]): void {
  t.setRecordScope(null);
  r.closeAppData();
  for (const id of ids) rmSync(join(m.appsDir(), id), { recursive: true, force: true });
  m.forgetLoadedApps();
  assert.deepEqual(m.loadApps().problems, []);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (name: string, args: Record<string, unknown>): Promise<{ text: string; widget?: any; final?: unknown }> => {
  const out = await t.buildRecordTools().find((tool) => tool.name === name)!.run(args);
  return typeof out === "string" ? { text: out } : (out as never);
};
const named = { id: "name", label: "Name", type: "text", required: true };

describe("small talk, with an app whose example is a greeting", () => {
  // The owner's MorningGlow, drafted from "an app that says good morning in
  // a random language every morning", came with the example "good
  // morning". From then on "how are we doing today?" went to the keeper,
  // which asked which app it was for, and so did the next two messages.
  before(() =>
    make({
      id: "morningglow",
      name: "MorningGlow",
      description: "Keeps your morning greetings.",
      words: ["a morning greeting", "morning greetings"],
      example: "good morning",
      collections: [{ id: "morning_greetings", label: "Morning greetings", singular: "a morning greeting", plural: "morning greetings", fields: [{ id: "language", label: "language", type: "text" }] }],
    }),
  );
  after(() => unmake("morningglow"));

  test("a greeting is not a routing example, for either router; the other apps' examples are", () => {
    const texts = keeper.appExamples().map((e) => e.text);
    assert.equal(texts.includes("good morning"), false);
    assert.ok(texts.length >= 2, "Contacts and Follow-ups still bring theirs");
    const exemplars = routingExemplars(allSpecialists());
    assert.equal(exemplars.some((e) => e.text === "good morning"), false);
    assert.ok(exemplars.some((e) => e.specialist === "generalist" && /how are you/.test(e.text)), "small talk has an example of its own");
  });

  test("the question is asked once; a message after it that still says no app is answered", async () => {
    const ROUTE_KEEPER = { content: '{"specialist": "keeper"}' };
    const session = store.startSession();
    // Routed to the keeper (the model router here; the fast tier, in the
    // owner's window): asked, and how it was routed is on record.
    const first = await say("Okay, how are we doing today?", [ROUTE_KEEPER], {}, registryOf(), [], session);
    assert.match(first.reply, /^Which app is this for/);
    assert.equal(first.asked.length, 1, "the router, and no other model");
    const { turnsForSession } = await import("./memory/traces.js");
    const [asked] = turnsForSession(session) as Array<{ steps: Array<{ name: string; args: string }> }>;
    assert.equal(asked!.steps[0]!.name, "which_app");
    assert.equal(JSON.parse(asked!.steps[0]!.args).route?.via, "model");

    // Sent to the keeper by name, the question stands: the person chose it.
    const byName = await say("show me everything", [], { specialist: "keeper" }, registryOf(), [], session);
    assert.match(byName.reply, /^Which app is this for/);

    // Routed to the keeper again, right after the question, naming no app:
    // not asked a third time. A model answers it.
    const again = await say("I just want to know how are you doing today?", [ROUTE_KEEPER, { content: "I'm doing well, thanks for asking." }], {}, registryOf(), [], session);
    assert.equal(again.reply, "I'm doing well, thanks for asking.");
    assert.notEqual(again.specialist, "keeper");
    assert.deepEqual(again.widgets, [], "no card with the apps as buttons");

    // And an answer that names the app is still the answer.
    await say("show me everything", [], { specialist: "keeper" }, registryOf(), [], session);
    const answer = await say("in MorningGlow", [ROUTE_KEEPER, { content: "Here are your morning greetings." }], {}, registryOf(), [], session);
    assert.equal(answer.specialist, "keeper");
    assert.deepEqual(answer.apps, [{ id: "morningglow", name: "MorningGlow" }]);
  });
});

describe("a name that holds another app's, and an id that begins with another's", () => {
  before(() => {
    make({
      id: "work_contacts",
      name: "Work contacts",
      description: "The clients I work for.",
      words: ["client", "clients"],
      example: "add Acme to my clients",
      collections: [{ id: "clients", label: "Clients", singular: "client", plural: "clients", titleField: "name", fields: [named] }],
    });
    make({
      id: "books_2",
      name: "Films",
      description: "What I have watched.",
      words: ["film", "films"],
      example: "add Heat to my films",
      collections: [{ id: "films", label: "Films", singular: "film", plural: "films", titleField: "name", fields: [named] }],
    });
  });
  after(() => unmake("work_contacts", "books_2"));

  test("the longest reading of the words is the app named", () => {
    // Each of these named Contacts as well, and so was asked about; the
    // second is what the Work contacts button sent, which asked again.
    for (const said of ["who is in Work contacts?", "who is in Work contacts, in Work contacts", "@work_contacts who is there?", "who is in work_contacts?", "add Acme, in Work Contacts"]) {
      assert.deepEqual(idOf(pick.pickApp(said)), ["work_contacts", "named"], said);
    }
    // The shorter name is still a name where it stands by itself.
    assert.deepEqual(idOf(pick.pickApp("who is in Contacts?")), ["contacts", "named"]);
    assert.deepEqual(idOf(pick.pickApp("add Tom, in Contacts")), ["contacts", "named"]);
    assert.deepEqual(pick.namedApps("is Tom from Work contacts also in Contacts?").map((a) => a.id).sort(), ["contacts", "work_contacts"], "said apart from the longer one, both are named");
  });

  test("an id is a whole word with its underscore: books is not found in books_2", () => {
    assert.deepEqual(idOf(pick.pickApp("@books_2 add Heat")), ["books_2", "named"]);
    assert.deepEqual(idOf(pick.pickApp("add Heat in books_2")), ["books_2", "named"]);
    assert.equal(pick.namesApp("@books_2 add Heat", app("books")), false);
    assert.equal(pick.namesApp("@books add Dune", app("books")), true);
    assert.equal(pick.namesApp("@books add Dune", app("books_2")), false);
    // And where the longer word is no app's: the underscore alone ends it.
    assert.equal(pick.namesApp("what is in books_old?", app("books")), false);
  });

  test("each button of the question sends words that settle on its own app", () => {
    const asked = pick.pickApp("add this one");
    assert.ok(asked.kind === "ask");
    assert.deepEqual(asked.widget.options.map((o) => o.label).sort(), ["Books", "Contacts", "Films", "Follow-ups", "Work contacts"]);
    for (const option of asked.widget.options) {
      const again = pick.pickApp(option.send);
      assert.deepEqual([again.kind, again.kind === "app" ? again.app.manifest.name : null, again.kind === "app" ? again.how : null], ["app", option.label, "named"], option.send);
    }
  });

  test("a request that names two apps is settled by the button, not asked again", () => {
    // Neither covers the other, so this is asked; each button's words name
    // both apps again, and before the answer was read they asked for ever.
    for (const said of ["copy Bob from Contacts to Books", "is Tom from Work contacts also in Contacts?"]) {
      const asked = pick.pickApp(said);
      assert.ok(asked.kind === "ask", said);
      assert.equal(asked.widget.options.length, 2, said);
      for (const option of asked.widget.options) {
        const again = pick.pickApp(option.send);
        assert.deepEqual([again.kind, again.kind === "app" ? again.app.manifest.name : null, again.kind === "app" ? again.how : null], ["app", option.label, "named"], option.send);
      }
    }
    // Typed the same way, with or without a full stop.
    assert.deepEqual(idOf(pick.pickApp("copy Bob from Contacts to Books, in books.")), ["books", "named"]);
    // The answer is the end of the message, not any "in" along the way.
    assert.deepEqual(idOf(pick.pickApp("is Bob, in Contacts, also in Books?")), ["ask"]);
    // An app that covers the other still wins where nothing was answered,
    // and gives way where something was.
    assert.deepEqual(idOf(pick.pickApp("is Tom in Contacts and in Follow-ups?")), ["followups", "covers"]);
    assert.deepEqual(idOf(pick.pickApp("is Tom in Contacts and in Follow-ups, in Contacts")), ["contacts", "named"]);
  });
});

describe("an app whose labels have no Latin letter", () => {
  before(() =>
    make({
      id: "kakeibo",
      name: "家計簿",
      description: "What was spent.",
      collections: [
        {
          id: "things",
          label: "支出一覧",
          singular: "支出",
          plural: "支出一覧",
          fields: [
            { id: "field", label: "店", type: "text", required: true },
            { id: "field_2", label: "金額", type: "number" },
            { id: "field_3", label: "日付", type: "date" },
            {
              id: "field_4",
              label: "種類",
              type: "select",
              options: [
                { value: "option", label: "食費" },
                { value: "option_2", label: "交通" },
                { value: "other", label: "Other" },
              ],
            },
            { id: "paid", label: "Paid 済", type: "boolean" },
            // An accent is not what leaves an id with nothing to be made
            // from: the editor makes "e" of this.
            { id: "e", label: "É", type: "text" },
          ],
        },
      ],
    }),
  );
  after(() => unmake("kakeibo"));

  test("the keeper is shown the label beside an id that says nothing, and beside no other", () => {
    const role = t.describeApp(app("kakeibo"), NOW);
    assert.ok(role.includes(`- things (one is a 支出): field "店", field_2 "金額" (a number), field_3 "日付" (a date), field_4 "種類" (option "食費", option_2 "交通", other), paid (yes or no), e\n`), role);
    // What is shown can be copied into a call: a label is read as its
    // field, and an option's label as its value.
    const checked = r.checkValues(app("kakeibo"), "things", { 店: "Starbucks", 金額: 6, 種類: "食費" }, { whole: true, now: NOW });
    assert.deepEqual([checked.problems, checked.data], [[], { field: "Starbucks", field_2: 6, field_4: "option" }]);
  });
});

describe("a thing called by something that is not a name", () => {
  before(() =>
    make({
      id: "newsletter",
      name: "Newsletter",
      description: "Who gets the newsletter.",
      collections: [
        {
          id: "subscribers",
          label: "Subscribers",
          singular: "subscriber",
          plural: "subscribers",
          titleField: "email",
          fields: [
            { id: "email", label: "Email", type: "email", required: true },
            { id: "plan", label: "Plan", type: "select", options: [{ value: "free", label: "Free" }, { value: "paid", label: "Paid" }] },
          ],
        },
        {
          id: "quotes",
          label: "Quotes",
          singular: "quote",
          plural: "quotes",
          titleField: "said",
          fields: [
            { id: "said", label: "Said", type: "longText", required: true },
            { id: "city", label: "City", type: "text" },
          ],
        },
      ],
    }),
  );
  after(() => unmake("newsletter"));

  test("a new row with the email of one that is there is a change to it; long text may be said twice", async () => {
    const ana = add("newsletter", "subscribers", { email: "ana@acme.example", plan: "free" });
    t.setRecordScope({ app: app("newsletter"), sessionId: "s-made", request: "ana@acme.example moved to the paid plan", open: null });
    const moved = await call("add_record", { collection: "subscribers", values: { email: "ana@acme.example", plan: "paid" } });
    assert.equal(moved.widget?.type, "form");
    assert.equal(moved.widget.recordId, ana.id, "the form is a change to the subscriber there is");
    assert.deepEqual(moved.widget.changed, ["plan"]);
    assert.match(moved.text, /a change to ana@acme\.example in Newsletter/);

    add("newsletter", "quotes", { said: "Acme moved to Porto", city: "Porto" });
    t.setRecordScope({ app: app("newsletter"), sessionId: "s-made", request: "Acme moved to Porto", open: null });
    const quote = await call("add_record", { collection: "quotes", values: { said: "Acme moved to Porto" } });
    assert.equal(quote.widget?.type, "form");
    assert.equal(quote.widget.recordId, null, "two quotes may say the same thing");
    assert.match(quote.text, /a new quote for Newsletter/);
  });
});

describe("two collections of one app with the same labels", () => {
  const shelf = (id: string, singular: string) => ({
    id,
    label: `${singular[0]!.toUpperCase()}${singular.slice(1)}s`,
    singular,
    plural: `${singular}s`,
    titleField: "name",
    fields: [named, { id: "notes", label: "Notes", type: "longText" }],
  });
  before(() => make({ id: "library", name: "Library", description: "Who wrote it and who printed it.", collections: [shelf("authors", "author"), shelf("publishers", "publisher")] }));
  after(() => unmake("library"));

  test("an earlier change is shown to the keeper as a change in the collection that has the row", async () => {
    add("library", "authors", { name: "Ursula Le Guin", notes: "old" });
    add("library", "publishers", { name: "Penguin", notes: "old" });
    const change = async (collection: string, record: string, request: string) => {
      t.setRecordScope({ app: app("library"), sessionId: "s-made", request, open: null });
      const out = await call("change_record", { collection, record, values: { notes: "new imprint" } });
      assert.equal(out.widget?.type, "form", out.text);
      return out.text;
    };
    // The account names the row and the app, and no collection; every
    // label in it is one both collections have.
    const penguin = await change("publishers", "Penguin", "change Penguin's notes to new imprint");
    assert.match(penguin, /^I filled in a change to Penguin in Library\. /);
    const ursula = await change("authors", "Ursula Le Guin", "change Ursula Le Guin's notes to new imprint");
    t.setRecordScope(null);

    const thread = [
      { role: "user", content: "change Penguin's notes to new imprint" },
      { role: "assistant", content: penguin },
      { role: "user", content: "change Ursula Le Guin's notes to new imprint" },
      { role: "assistant", content: ursula },
      { role: "user", content: "change Pelican's notes to new imprint" },
      // A row that is in neither, as one renamed since would be.
      { role: "assistant", content: penguin.replace("Penguin", "Pelican") },
    ];
    const args = (messages: unknown[]) =>
      (messages as Array<{ tool_calls?: Array<{ function: { name: string; arguments: string } }> }>).filter((x) => x.tool_calls?.length).map((x) => [x.tool_calls![0]!.function.name, JSON.parse(x.tool_calls![0]!.function.arguments)]);
    assert.deepEqual(args(t.formsAsCalls(thread as never[], thread.length, app("library"))), [
      ["change_record", { collection: "publishers", record: "Penguin", values: { notes: "new imprint" } }],
      ["change_record", { collection: "authors", record: "Ursula Le Guin", values: { notes: "new imprint" } }],
      ["change_record", { collection: "authors", record: "Pelican", values: { notes: "new imprint" } }],
    ]);

    // And in a turn: it is what the keeper's request holds.
    const turn = await say("who printed Dune?", [{ content: "Nothing here says." }], { specialist: "keeper", app: "library" }, registryOf(), thread.slice(0, 2));
    assert.deepEqual(args(turn.asked[0]!.messages), [["change_record", { collection: "publishers", record: "Penguin", values: { notes: "new imprint" } }]]);
    for (const p of r.pendingProposals(app("library"))) r.settleProposal(app("library"), p.id, { discard: true });
  });

  test("a change to the name, once saved, is still found in the collection it was made in", async () => {
    add("library", "publishers", { name: "Faber", notes: "old" });
    t.setRecordScope({ app: app("library"), sessionId: "s-made", request: "rename Faber to Faber and Faber", open: null });
    const out = await call("change_record", { collection: "publishers", record: "Faber", values: { name: "Faber and Faber" } });
    t.setRecordScope(null);
    assert.match(out.text, /^I filled in a change to Faber in Library\. /);
    const thread = [
      { role: "user", content: "rename Faber to Faber and Faber" },
      { role: "assistant", content: out.text },
    ];
    const shown = () =>
      (t.formsAsCalls(thread as never[], thread.length, app("library")) as Array<{ tool_calls?: Array<{ function: { arguments: string } }> }>).filter((x) => x.tool_calls?.length).map((x) => JSON.parse(x.tool_calls![0]!.function.arguments).collection);
    assert.deepEqual(shown(), ["publishers"], "waiting, the row still goes by its old name");
    const waiting = r.pendingProposals(app("library"));
    assert.equal(waiting.length, 1);
    assert.ok(r.settleProposal(app("library"), waiting[0]!.id, { save: waiting[0]!.values }).ok);
    // No row is called Faber now, in either collection: before this was
    // read by the new name it fell to the first, an author.
    assert.deepEqual(r.listRows(app("library"), "publishers").map((row) => row.data.name).sort(), ["Faber and Faber", "Penguin"]);
    assert.deepEqual(shown(), ["publishers"]);
  });
});

describe("a new row is a change to a row there only when the person named that row", () => {
  // The owner's own app, as its design compiled: entries called by what
  // was eaten, with the ingredients beside it.
  before(() =>
    make({
      id: "calories",
      name: "Calorie Tracker",
      description: "Keeps your entries.",
      collections: [
        {
          id: "entries",
          label: "Entries",
          singular: "food entry",
          plural: "entries",
          titleField: "items_i_ate",
          fields: [
            { id: "ingredients", label: "ingredients", type: "longText" },
            { id: "calories", label: "calories", type: "number" },
            { id: "items_i_ate", label: "items I ate", type: "text", required: true },
          ],
        },
        {
          id: "days",
          label: "Days",
          singular: "day",
          plural: "days",
          titleField: "date",
          fields: [
            { id: "date", label: "Date", type: "date", required: true },
            { id: "did", label: "Did", type: "longText" },
          ],
        },
      ],
    }),
  );
  after(() => unmake("calories"));
  const told = async (request: string, values: Record<string, unknown>, collection = "entries", heard = "") => {
    t.setRecordScope({ app: app("calories"), sessionId: "s-named", request, open: null, heard });
    const out = await call("add_record", { collection, values });
    t.setRecordScope(null);
    for (const p of r.pendingProposals(app("calories"))) r.settleProposal(app("calories"), p.id, { discard: true });
    return out;
  };

  test("a title the model made up does not pick the row it happens to match", async () => {
    // What happened: one entry typed in by hand, then "I ate a banana…"
    // in the conversation. The model wrote "1" as what was eaten, the one
    // row was called "1", and the card was a change that put the banana
    // over the pizza. It was saved.
    const pizza = add("calories", "entries", { items_i_ate: "1", ingredients: "Pizza", calories: 500 });
    const out = await told("I ate a banana and 20g of peanut butter", { ingredients: "banana, 20g of peanut butter", calories: "", items_i_ate: "1" });
    assert.equal(out.widget?.type, "form", out.text);
    assert.equal(out.widget.recordId, null, "a new entry, and not a change to the one there");
    assert.match(out.text, /^I filled in a new food entry for Calorie Tracker\. /);
    assert.doesNotMatch(out.text, /Pizza/);
    assert.equal(out.widget.values.ingredients, "banana, 20g of peanut butter");
    assert.deepEqual(r.getRow(app("calories"), "entries", pizza.id)!.data, { items_i_ate: "1", ingredients: "Pizza", calories: 500 });
  });

  test("a row the person named is still changed, whole or by the words of it they said", async () => {
    const toast = add("calories", "entries", { items_i_ate: "Avocado toast", ingredients: "bread, avocado", calories: 320 });
    const whole = await told("the avocado toast was 410 calories", { items_i_ate: "Avocado toast", calories: 410 });
    assert.equal(whole.widget?.recordId, toast.id, whole.text);
    assert.deepEqual(whole.widget.changed, ["calories"]);
    // Part of the name, and nobody else's: the model was shown the row
    // and wrote its title out.
    const part = await told("the toast was 410 calories", { items_i_ate: "Avocado toast", calories: 410 });
    assert.equal(part.widget?.recordId, toast.id, part.text);
    // Said the turn before, and nobody named now.
    const before = await told("it was 410 calories", { items_i_ate: "Avocado toast", calories: 410 }, "entries", "I had avocado toast for lunch");
    assert.equal(before.widget?.recordId, toast.id, before.text);
  });

  test("a day nobody named does not pick the row for that day", async () => {
    // The tool reads the clock itself, so "today" here is the real one.
    const at = new Date();
    const today = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
    const day = add("calories", "days", { date: today, did: "Lifted weights" });
    const unnamed = await told("I ran five kilometres", { date: today, did: "ran five kilometres" }, "days");
    assert.equal(unnamed.widget?.type, "form", unnamed.text);
    assert.equal(unnamed.widget.recordId, null, "the day was the model's, so the row for it is not what this is about");
    assert.equal(r.getRow(app("calories"), "days", day.id)!.data.did, "Lifted weights");
    const named = await told("today I ran five kilometres", { date: today, did: "ran five kilometres" }, "days");
    assert.equal(named.widget?.recordId, day.id, named.text);
  });

  test("with no request to hold it to, a title already there is a change as before", async () => {
    const one = r.listRows(app("calories"), "entries").find((row) => row.data.items_i_ate === "1")!;
    t.setRecordScope({ app: app("calories"), sessionId: "s-named", request: null, open: null });
    const out = await call("add_record", { collection: "entries", values: { items_i_ate: "1", ingredients: "Soup" } });
    t.setRecordScope(null);
    assert.equal(out.widget?.recordId, one.id, out.text);
    for (const p of r.pendingProposals(app("calories"))) r.settleProposal(app("calories"), p.id, { discard: true });
  });
});
