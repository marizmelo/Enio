import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The judge of scripts/build-bench.mjs, held to drafts and forms written
 * by hand, and the bench itself run against a stand-in model.
 *
 * The bench is the measurement the author's prompts are changed by, and
 * it needs the model server, so nothing ran its judge without one. A
 * review ran it by hand and it called these sound: expenses with the
 * prompt's "<first option>" as a category, books called by their stars, a
 * todo whose due date took a time, a mileage log with no destination. It
 * called a good draft of plants unsound. Its second half counted a form
 * right with the sentence as the title and no author. A count that passes
 * while the printed thing is wrong gets read as finished, so the judge is
 * a module (scripts/build-bench-judge.mjs) and this holds it.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-build-bench-test-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "mcp.json");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
for (const dir of ["data", "ws", "machine", "skills", "home", "tmp"]) mkdirSync(join(scratch, dir), { recursive: true });

// Computed specifiers: the bench is plain JS and loads the build the same
// way, so these are loaded untyped rather than declared.
const JUDGE = "../scripts/build-bench-judge.mjs";
const DATA = "../scripts/build-bench-data.mjs";
const ROUTES = "../scripts/route-bench-data.mjs";
const BUILD = { author: "./apps/author.js", drafts: "./apps/drafts.js", design: "./apps/design.js", caps: "./apps/schema/app.js", pick: "./app-pick.js" };
const j = await import(JUDGE);
const { DESCRIPTIONS, OTHERS } = await import(DATA);
const CAPS = { collections: 6, fields: 16 };

const two = (n: number): string => String(n).padStart(2, "0");
const day = (offset: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

/* ───────────────────────────────────────────── the stand-in model ── */

// Started here, ahead of every suite, with the two hooks that clear up
// right under it. A hook set after an await further down ran as soon as
// the suites above it were done, and the scratch folder was gone before
// the bench was run in it.

/** The fields of the one app it drafts. The design makes their ids from
 *  these labels: amount, what_on, category, day. */
const CANNED_FIELDS = [
  // A kind that is not on the prompt's list, and that TYPE_SYNONYMS reads.
  { label: "Amount", type: "integer" },
  { label: "What on", type: "text" },
  { label: "Category", type: "choice", options: ["Food", "Transport", "Rent", "Fun", "Other"] },
  { label: "Day", type: "date" },
];
/** One answer for every question the author asks: the whole app reads its
 *  `things`, the kinds of thing read their names, and one thing's fields
 *  read the list at the top. So it does not matter how the three prompts
 *  are worded. */
const CANNED = JSON.stringify({ name: "Spending", things: [{ one: "expense", many: "expenses", called_by: null, fields: CANNED_FIELDS }], called_by: null, fields: CANNED_FIELDS });

type Asked = { method: string; url: string; kind: string };
const asked: Asked[] = [];
/** The next question the author asks is answered with no things at all:
 *  the first of a description is the whole app. */
let nothingNext = false;
const sse = (delta: unknown): string => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;

/** What the keeper fills in, by the message. The rent is given a category
 *  nobody said, which is the form the bench used to count right. */
function filled(said: string): Record<string, unknown> {
  if (/950/.test(said)) return { amount: 950, what_on: "rent", category: "food" };
  if (/taxi/.test(said)) return { amount: 40, what_on: "a taxi", category: "transport", day: day(-1) };
  return { amount: 8, what_on: "coffee", day: day(0) };
}

/** A stand-in model: canned drafts, a router that gives the reminder to
 *  the keeper once there is one, and a keeper that calls add_record. */
const model = createServer((req: IncomingMessage, res: ServerResponse) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (req.method === "GET") {
      asked.push({ method: "GET", url: req.url ?? "", kind: "models" });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "stub" }] }));
      return;
    }
    const parsed = JSON.parse(body || "{}") as { messages?: { role: string; content?: string }[]; tools?: { function?: { name?: string } }[] };
    const system = parsed.messages?.find((x) => x.role === "system")?.content ?? "";
    const said = String([...(parsed.messages ?? [])].reverse().find((x) => x.role === "user")?.content ?? "").split("\n")[0]!;
    const tools = parsed.tools ?? [];
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    if (tools.some((t) => t.function?.name === "add_record")) {
      asked.push({ method: "POST", url: req.url ?? "", kind: "keeper" });
      res.end(sse({ tool_calls: [{ index: 0, id: "call_stub", function: { name: "add_record", arguments: JSON.stringify({ collection: "expenses", values: filled(said) }) } }] }));
    } else if (/exactly one specialist/.test(system)) {
      asked.push({ method: "POST", url: req.url ?? "", kind: "router" });
      const keeper = /keeper/.test(system);
      const to = /bank/.test(said) ? "mail" : /calendar/.test(said) ? "planner" : /champions/.test(said) ? "researcher" : /jpeg/.test(said) ? "coder" : /remind/.test(said) && !keeper ? "operator" : keeper ? "keeper" : "generalist";
      res.end(sse({ content: JSON.stringify({ specialist: to }) }));
    } else if (/small app that keeps records/.test(system) || said.startsWith("The description:")) {
      asked.push({ method: "POST", url: req.url ?? "", kind: "author" });
      res.end(sse({ content: nothingNext ? '{"name": "", "things": []}' : CANNED }));
      nothingNext = false;
    } else {
      asked.push({ method: "POST", url: req.url ?? "", kind: "other" });
      res.end(sse({ content: "ok" }));
    }
  });
});
await new Promise<void>((r) => model.listen(0, "127.0.0.1", r));
const address = model.address();
const port = typeof address === "object" && address ? address.port : 0;
after(() => model.close());

after(() => rmSync(scratch, { recursive: true, force: true }));

/* ───────────────────────────────────────────────────────── by hand ── */

type Told = { say: string; has?: string[]; in?: Record<string, string>; not?: string[]; day?: number };
type Described = { name: string; says: string; example?: string; twice?: string; told?: Told[]; want?: Record<string, unknown> };
const described = (name: string): Described => {
  const d = (DESCRIPTIONS as Described[]).find((x) => x.name === name);
  assert.ok(d, `the data has no "${name}"`);
  return d;
};
const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
type FieldSpec = [label: string, type: string, extra?: { options?: string[]; to?: string }];
type ThingSpec = { one: string; many: string; by: string | null; fields: FieldSpec[] };

/** A draft as the bench hands it to the judge: the reading's outline, and
 *  the design the editor shows (ids for what a thing is called by, and for
 *  the thing a field belongs to). */
function draft(name: string, things: ThingSpec[]) {
  const design = {
    name,
    things: things.map((t) => ({
      id: slug(t.many),
      singular: t.one,
      plural: t.many,
      calledBy: t.by ? slug(t.by) : null,
      fields: t.fields.map(([label, type, extra]) => ({
        id: slug(label),
        label,
        type,
        ...(extra?.options ? { options: extra.options.map((o) => ({ label: o, value: slug(o) })) } : {}),
        ...(extra?.to ? { to: slug(extra.to) } : {}),
      })),
    })),
  };
  const result = { ok: true, notes: [], outline: { name, things: things.map((t) => ({ one: t.one, many: t.many, fields: t.fields.map(([label, type]) => ({ label, type })) })) } };
  return { result, view: { design } };
}
const judged = (name: string, things: ThingSpec[]): { wrong: string[]; unasked: string[] } => {
  const { result, view } = draft(name, things);
  return j.judge(described(name), result, view, [], CAPS);
};

const EXPENSES: FieldSpec[] = [
  ["Amount", "number"],
  ["What on", "text"],
  ["Category", "choice", { options: ["Food", "Transport", "Rent", "Fun", "Other"] }],
  ["Day", "date"],
];
const BOOKS: FieldSpec[] = [
  ["Title", "text"],
  ["Author", "text"],
  ["Stars", "number"],
  ["Finished", "date"],
];

describe("the bench's judge of a draft", () => {
  test("a sound draft of each is sound", () => {
    assert.deepEqual(judged("expenses", [{ one: "expense", many: "expenses", by: null, fields: EXPENSES }]), { wrong: [], unasked: [] });
    assert.deepEqual(judged("reading list", [{ one: "book", many: "books", by: "Title", fields: BOOKS }]), { wrong: [], unasked: [] });
  });

  test("the prompt's placeholder kept as a name, a label or an option is not sound", () => {
    const options = judged("expenses", [{ one: "expense", many: "expenses", by: null, fields: [EXPENSES[0]!, EXPENSES[1]!, ["Category", "choice", { options: ["<first option>", "<second option>"] }], EXPENSES[3]!] }]);
    assert.equal(options.wrong.length, 1, options.wrong.join("; "));
    assert.match(options.wrong[0]!, /placeholder was kept: "<first option>", "<second option>"/);
    const label = judged("expenses", [{ one: "expense", many: "expenses", by: null, fields: [...EXPENSES, ["<field name>", "text"]] }]);
    assert.match(label.wrong.join("; "), /placeholder was kept: "<field name>"/);
    const name = judged("expenses", [{ one: "<what one is called>", many: "expenses", by: null, fields: EXPENSES }]);
    assert.match(name.wrong.join("; "), /placeholder was kept: "<what one is called>"/);
    // The count the table prints is the same strings.
    assert.equal(j.placeholders(draft("x", [{ one: "expense", many: "expenses", by: null, fields: [["Category", "choice", { options: ["<first option>", "Rent", "a <b"] }]] }]).view.design).length, 2);
    assert.equal(j.placeholders(draft("x", [{ one: "expense", many: "expenses", by: null, fields: EXPENSES }]).view.design).length, 0);
  });

  test("a named thing is called by its name, not by whichever field came first", () => {
    const byStars = judged("reading list", [{ one: "book", many: "books", by: "Stars", fields: [BOOKS[2]!, BOOKS[0]!, BOOKS[1]!, BOOKS[3]!] }]);
    assert.deepEqual(byStars.wrong, ["books are called by Stars, which is not their title"]);
    assert.deepEqual(judged("reading list", [{ one: "book", many: "books", by: null, fields: BOOKS }]).wrong, ["books are entries, called by nothing"]);
    assert.deepEqual(judged("reading list", [{ one: "book", many: "books", by: "Book name", fields: [["Book name", "text"], ...BOOKS.slice(1)] }]).wrong, []);
  });

  test("a log called by one of its fields is still caught", () => {
    const gym: FieldSpec[] = [["Date", "date"], ["Exercise", "text"], ["Sets", "number"], ["Reps", "number"], ["Weight", "number"]];
    assert.match(judged("gym log", [{ one: "workout", many: "workouts", by: "Date", fields: gym }]).wrong.join("; "), /workouts are called by Date/);
    assert.deepEqual(judged("gym log", [{ one: "workout", many: "workouts", by: null, fields: gym }]).wrong, []);
  });

  test("a word of the data is how a word starts, and a short one is the whole word", () => {
    // "to" was in Customer, so a mileage log with no destination passed.
    const trips = (where: FieldSpec): ThingSpec[] => [{ one: "trip", many: "trips", by: null, fields: [["Date", "date"], where, ["Km", "number"], ["Why", "text"]] }];
    assert.deepEqual(judged("mileage log", trips(["Customer", "text"])).wrong, ["no where for trips"]);
    assert.deepEqual(judged("mileage log", trips(["Where to", "text"])).wrong, []);
    assert.deepEqual(judged("mileage log", trips(["Destination", "text"])).wrong, []);
    // As a start alone, "to" is still Total and Tool.
    assert.deepEqual(judged("mileage log", trips(["Tool", "text"])).wrong, ["no where for trips"]);
    for (const [text, word, want] of [
      ["Customer", "to", false],
      ["Total", "to", false],
      ["To who", "to", true],
      ["Address", "dr", false],
      ["Dr.", "dr", true],
      ["Birthday", "day", false],
      ["asset assets", "set", false],
      ["catalog catalogs", "log", false],
      ["gym log", "log", true],
      ["Categories", "categor", true],
      ["Date finished", "finish", true],
      ["Unfinished", "finish", false],
      ["Weight (kg)", "kg", true],
      ["Invoice #", "#", true],
      ["Preço", "preço", true],
    ] as const) {
      assert.equal(j.wordIn(text, word), want, `${word} in ${text}`);
    }
  });

  test("a due date that takes a time is not sound: the view of what is due takes a date only", () => {
    const todo = (due: string): ThingSpec[] => [{ one: "todo", many: "todos", by: "What", fields: [["What", "text"], ["Due", due], ["Done", "yes_no"]] }];
    assert.deepEqual(judged("todo list", todo("date_time")).wrong, ["Due is date_time (date is sound)"]);
    assert.deepEqual(judged("todo list", todo("date")).wrong, []);
  });

  test("a good draft of plants is sound, and a missing field is said to be missing", () => {
    const plants = (often: FieldSpec[]): ThingSpec[] => [{ one: "plant", many: "plants", by: "Name", fields: [["Name", "text"], ["Room", "text"], ...often, ["Last watered", "date"]] }];
    assert.deepEqual(judged("plants", plants([["Watering", "text"]])), { wrong: [], unasked: [] });
    // "Last watered" starts with the same word. It is the other field
    // whole, so it is not how often with the wrong kind.
    assert.deepEqual(judged("plants", plants([])).wrong, ["no often for plants"]);
  });

  test("what nobody asked for is listed, and is not counted", () => {
    const padded = judged("expenses", [
      { one: "expense", many: "expenses", by: null, fields: [["ID", "number"], ...EXPENSES, ["Payment method", "text"], ["Notes", "long_text"], ["Created at", "date_time"]] },
    ]);
    assert.deepEqual(padded.wrong, [], "eight fields is within what the data calls lean");
    assert.deepEqual(padded.unasked, ["ID, Payment method, Notes, Created at (expenses)"]);
    // A client carrying the invoice's fields.
    const both = judged("clients and invoices", [
      { one: "client", many: "clients", by: "Name", fields: [["Name", "text"], ["Invoice number", "text"], ["Amount", "number"], ["Date sent", "date"], ["Paid", "yes_no"]] },
      { one: "invoice", many: "invoices", by: "Number", fields: [["Number", "text"], ["Client", "belongs_to", { to: "clients" }], ["Amount", "number"], ["Sent", "date"], ["Paid", "yes_no"]] },
    ]);
    assert.deepEqual(both.wrong, []);
    assert.deepEqual(both.unasked, ["Invoice number, Amount, Date sent, Paid (clients)"]);
    // Habits and check-ins each pointing at the other.
    const habits = judged("habits", [
      { one: "habit", many: "habits", by: "Name", fields: [["Name", "text"], ["Check-ins", "belongs_to", { to: "check-ins" }]] },
      { one: "check-in", many: "check-ins", by: null, fields: [["Habit", "belongs_to", { to: "habits" }], ["Day", "date"]] },
    ]);
    assert.deepEqual(habits.unasked, ["Check-ins (habits)"]);
  });
});

describe("the judge reads the draft the editor shows", () => {
  // The same path as draftOf in the bench, through the real reading: if
  // the design names a thing's called-by or a field's options some other
  // way, every hand-written case above passes and judges nothing.
  test("drafts the review found called sound are not, and a good one is", async () => {
    const a = await import(BUILD.author);
    const dr = await import(BUILD.drafts);
    const { emptyDesign } = await import(BUILD.design);
    const { APP_CAPS } = await import(BUILD.caps);
    const F = (label: string, type: string, extra: Record<string, unknown> = {}) => ({ label, type, ...extra });
    const through = (name: string, outline: unknown) => {
      const d = described(name);
      const result = a.readOutline(JSON.stringify(outline), { repair: true });
      assert.ok(result.ok, `${name} was not read: ${result.reason}`);
      const fresh = dr.createDraft({ design: { ...emptyDesign(), example: d.example ?? "" } });
      const made = a.designFromOutline(result.outline, fresh.design);
      const saved = dr.applyAuthored(fresh.id, fresh.rev, { design: made.design, by: "enio", description: d.says, notes: [...result.notes, ...made.notes] });
      assert.ok(saved.ok, `${name} was refused: ${saved.reason}`);
      const view = dr.viewDraft(saved.draft);
      return { ...(j.judge(d, result, view, saved.draft.notes ?? [], APP_CAPS) as { wrong: string[]; unasked: string[] }), issues: view.issues as unknown[] };
    };
    const bad: [string, unknown][] = [
      ["expenses", { name: "Expenses", things: [{ one: "expense", many: "expenses", called_by: null, fields: [F("Amount", "number"), F("What on", "text"), F("Category", "choice", { options: ["Food or <first option>", "Rent"] }), F("Day", "date")] }] }],
      ["reading list", { name: "Reading", things: [{ one: "book", many: "books", called_by: "Stars", fields: [F("Stars", "number"), F("Title", "text"), F("Author", "text"), F("Finished", "date")] }] }],
      ["todo list", { name: "Todo list", things: [{ one: "todo", many: "todos", called_by: "What", fields: [F("What", "text"), F("Due", "date and time"), F("Done", "yes/no")] }] }],
      ["mileage log", { name: "Mileage", things: [{ one: "trip", many: "trips", called_by: null, fields: [F("Date", "date"), F("Customer", "text"), F("Km", "number"), F("Why", "text")] }] }],
    ];
    for (const [name, outline] of bad) assert.notDeepEqual(through(name, outline).wrong, [], `${name} was called sound`);
    const plants = through("plants", { name: "Plants", things: [{ one: "plant", many: "plants", called_by: "Name", fields: [F("Name", "text"), F("Room", "text"), F("Watering", "text"), F("Last watered", "date")] }] });
    assert.deepEqual({ wrong: plants.wrong, issues: plants.issues }, { wrong: [], issues: [] });
  });
});

/* ───────────────────────────────────────────────────── a filled form ── */

type FormField = { id: string; label: string; type: string; options?: { value: string; label: string }[] };
const formFields = (specs: FieldSpec[]): FormField[] => specs.map(([label, type, extra]) => ({ id: slug(label), label, type, ...(extra?.options ? { options: extra.options.map((o) => ({ value: slug(o), label: o })) } : {}) }));
const toldOf = (name: string, say: string): Told => {
  const t = described(name).told?.find((x) => x.say === say);
  assert.ok(t, `${name} has no told turn "${say}"`);
  return t;
};
const form = (specs: FieldSpec[], values: Record<string, unknown>, titles: Record<string, string> = {}) => ({ form: { fields: formFields(specs), values, titles, recordId: null }, notices: [] });
const toldWrong = (name: string, say: string, specs: FieldSpec[], values: Record<string, unknown>): string[] => j.judgeTold(toldOf(name, say), form(specs, values), day);

describe("the bench's judge of a filled form", () => {
  const LOANS: FieldSpec[] = [["What", "text"], ["To who", "person"], ["When", "date"], ["Got it back", "yes_no"]];
  const BIRTHDAYS: FieldSpec[] = [["Name", "text"], ["Birthday", "date"]];

  test("the right words in the wrong field are not right", () => {
    const dune = "add Dune by Frank Herbert to my books";
    assert.deepEqual(toldWrong("reading list", dune, BOOKS, { title: dune }), ["herbert is not in Author (it is in Title)"]);
    assert.deepEqual(toldWrong("reading list", dune, BOOKS, { title: "Dune", author: "Frank Herbert" }), []);
    const drill = "I lent my drill to Tom today";
    assert.deepEqual(toldWrong("typed on a phone", drill, LOANS, { what: drill, when: day(0) }), ["tom is not in To who (it is in What)"]);
    assert.deepEqual(toldWrong("typed on a phone", drill, LOANS, { what: "drill", to_who: "Tom", when: day(0), got_it_back: false }), []);
    // Three numbers in a row.
    const gym: FieldSpec[] = [["Date", "date"], ["Exercise", "text"], ["Sets", "number"], ["Reps", "number"], ["Weight", "number"]];
    const bench = "log bench press, 3 sets of 8 at 60 kg";
    assert.deepEqual(toldWrong("gym log", bench, gym, { exercise: "bench press", sets: 3, reps: 8, weight: 60 }), []);
    assert.deepEqual(toldWrong("gym log", bench, gym, { exercise: "bench press", sets: 8, reps: 60, weight: 3 }), ["3 is not in Sets (it is in Weight)", "8 is not in Reps (it is in Sets)", "60 is not in Weight (it is in Reps)"]);
  });

  test("a birthday with no day is not a birthday", () => {
    assert.deepEqual(toldWrong("one word", "add a birthday: Bea, March 3", BIRTHDAYS, { name: "Bea" }), ["-03-03 is not in Birthday"]);
    assert.deepEqual(toldWrong("one word", "add a birthday: Bea, March 3", BIRTHDAYS, { name: "Bea", birthday: "2027-03-03" }), []);
    const tom = "Tom's birthday is on 12 July";
    assert.deepEqual(toldWrong("one word", tom, BIRTHDAYS, { name: tom }), ["-07-12 is not in Birthday"]);
    assert.deepEqual(toldWrong("one word", tom, BIRTHDAYS, { name: "Tom", birthday: "2026-07-12" }), []);
  });

  test("what nobody said is not right, and what they did say is held to its field", () => {
    const rent = "paid 950 for rent";
    assert.deepEqual(toldWrong("expenses", rent, EXPENSES, { amount: 950, what_on: "rent", category: "first_option", day: day(0) }), ["rent is not in Category (it is in What on)"]);
    assert.deepEqual(toldWrong("expenses", rent, EXPENSES, { amount: 950, what_on: "rent", category: "rent" }), []);
    const coffee = "I spent 8 on coffee today";
    assert.deepEqual(toldWrong("expenses", coffee, EXPENSES, { amount: 8, what_on: "coffee", category: "food", day: day(0) }), ['Category holds "food", which nobody said']);
    assert.deepEqual(toldWrong("expenses", coffee, EXPENSES, { amount: 8, what_on: "coffee", day: day(0) }), []);
    // A label the model chose that is like none of the words: said, not passed over.
    assert.deepEqual(toldWrong("expenses", rent, [["Sum", "number"], ["What on", "text"]], { sum: 950, what_on: "rent" }), ["950 has no field like amount to be in", "rent has no field like categor to be in"]);
  });

  test("a choice is read by its label and a row pointed at by its name", () => {
    const turn = form([["Stage", "choice", { options: ["In talks", "Won"] }], ["Client", "belongs_to"]], { stage: "in_talks", client: "r1" }, { r1: "Globex" });
    assert.deepEqual(j.judgeTold({ say: "x", in: { stage: "in talks", client: "globex" } }, turn, day), []);
    assert.deepEqual(j.judgeTold({ say: "x", in: { client: "initech" } }, turn, day), ["initech is not in Client"]);
  });

  test("what it caught before, it still catches", () => {
    assert.deepEqual(j.judgeTold({ say: "x", has: ["dune"] }, { form: null, notices: ["Correcting: no call"] }, day), ["no filled form", "taken back first: Correcting: no call"]);
    const changed = { form: { fields: [], values: { title: "Dune" }, titles: {}, recordId: "r1", title: "Dune" }, notices: [] };
    assert.deepEqual(j.judgeTold({ say: "x", has: ["dune", "herbert"], day: 0 }, changed, day), ["a change to Dune, not a new row", "missing herbert", `no ${day(0)}`]);
  });
});

/* ────────────────────────────────────────────── what the bench counts ── */

describe("what the bench counts beside the drafts", () => {
  test("an answer with no things at all", () => {
    assert.equal(j.saidNothingToKeep('{"name": "", "things": []}'), true);
    assert.equal(j.saidNothingToKeep('```json\n{"things":[ ]}\n```'), true);
    assert.equal(j.saidNothingToKeep('{"things": [{"one": "book"}]}'), false);
    assert.equal(j.saidNothingToKeep("I could not think of anything."), false);
    assert.equal(j.saidNothingToKeep(undefined), false);
  });

  test("a kind the table read as something other than text is marked, with the label it was on", () => {
    const listed = new Set(["text", "longtext", "number", "dateandtime", "datetime"]);
    const also = new Map([["string", "text"], ["notes", "long_text"], ["integer", "number"], ["time", "date_time"], ["list", "choices"]]);
    assert.deepEqual(j.readKind("Long Text", listed, also), { how: "on the list", moved: null });
    assert.deepEqual(j.readKind("string", listed, also), { how: "read as text", moved: null });
    assert.deepEqual(j.readKind("notes", listed, also), { how: "read as long_text", moved: null });
    assert.deepEqual(j.readKind("stars", listed, also), { how: "kept as text", moved: null });
    assert.deepEqual(j.readKind("time", listed, also), { how: "read as date_time", moved: "a date" });
    assert.deepEqual(j.readKind("list", listed, also), { how: "read as choices", moved: "a choice" });
    assert.deepEqual(j.readKind("Integer", listed, also), { how: "read as number", moved: "a number" });
    assert.deepEqual(j.kindsWritten('{"things":[{"one":"run","fields":[{"label":"Date","type":"date"},{"type":"time","label":"Time"},{"label":"Kind","type":"choice","options":["a","b"]}]}]}'), [
      { written: "date", label: "Date" },
      { written: "time", label: "Time" },
      { written: "choice", label: "Kind" },
    ]);
  });

  test("the calls of a press and the tokens each was allowed", async () => {
    const seen: string[] = [];
    const real = async (url: unknown) => {
      seen.push(String(url));
      return new Response("ok");
    };
    const meter = j.requestMeter(real, "http://127.0.0.1:1/v1");
    const post = (url: string, body: unknown) => meter.fetch(url, { method: "POST", body: JSON.stringify(body) });
    await post("http://127.0.0.1:1/v1/chat/completions", { max_tokens: 1500 });
    await post("http://127.0.0.1:1/v1/chat/completions", { max_tokens: 300 });
    await meter.fetch("http://127.0.0.1:1/v1/models");
    await post("http://127.0.0.1:2/v1/chat/completions", { max_tokens: 64000 });
    assert.deepEqual(meter.take(), [1500, 300], "only chat requests to the model server");
    assert.deepEqual(meter.take(), [], "taken once");
    assert.equal(seen.length, 4, "every request still goes where it was going");
    assert.equal(j.sum([1500, 300, 800]), 2600);
  });
});

/* ──────────────────────────────────────────────────────── the data ── */

describe("the bench's data", () => {
  test("every log that is told has a turn told twice, heard as something told", async () => {
    const { tellsApp } = await import(BUILD.pick);
    for (const name of ["expenses", "gym log", "coffee log", "mileage log"]) assert.ok(described(name).twice, `${name} has no turn told twice`);
    // The two added with the review. A turn the grammar does not hear
    // keeps the tools that read, and the second telling may be a search.
    for (const name of ["expenses", "gym log"]) assert.equal(tellsApp(described(name).twice), true, `"${described(name).twice}" is not heard as told`);
  });

  test("the turns the review named say which field each word belongs in", () => {
    for (const [name, say] of [
      ["reading list", "add Dune by Frank Herbert to my books"],
      ["expenses", "paid 950 for rent"],
      ["one word", "add a birthday: Bea, March 3"],
      ["one word", "Tom's birthday is on 12 July"],
      ["typed on a phone", "I lent my drill to Tom today"],
    ] as const) {
      assert.ok(Object.keys(toldOf(name, say).in ?? {}).length >= 2, `${name}: "${say}" is held to its words only`);
    }
    for (const say of ["add a birthday: Bea, March 3", "Tom's birthday is on 12 July"]) assert.ok(Object.values(toldOf("one word", say).in ?? {}).some((v) => /^-\d\d-\d\d$/.test(v)), `"${say}" is not held to a date`);
  });

  test("the five requests of other agents are route-bench's own, one each", async () => {
    const routes = (await import(ROUTES)) as { BENCH: [string, string][]; BOUNDARY: [string, string][] };
    const BENCH = [...routes.BENCH, ...routes.BOUNDARY];
    const others = OTHERS as { what: string; say: string; to: string }[];
    assert.deepEqual(others.map((o) => o.what), ["mail", "calendar", "web", "a file", "a reminder"]);
    for (const o of others) assert.ok(BENCH.some(([say, to]) => say === o.say && to === o.to), `"${o.say}" → ${o.to} is not a case of route-bench`);
    assert.equal(new Set(others.map((o) => o.to)).size, 5);
    const own = new Set((DESCRIPTIONS as Described[]).flatMap((d) => [d.example, d.twice, ...(d.told ?? []).map((t) => t.say)]));
    for (const o of others) assert.ok(!own.has(o.say), `"${o.say}" is also an app's own request`);
  });
});

/* ───────────────────────────────────────────────── the bench itself ── */

/** The bench, from this build, against the stand-in. Nothing of the
 *  person's is in reach: the data dir and the home are the scratch one. */
function bench(env: Record<string, string>, args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  const child = spawn(process.execPath, [join(import.meta.dirname, "..", "scripts", "build-bench.mjs"), ...args], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: join(scratch, "home"),
      // The bench leaves the apps it added to be read. Here they go with the rest.
      TMPDIR: join(scratch, "tmp"),
      ENIO_BENCH_DIST: import.meta.dirname,
      ENIO_DATA_DIR: join(scratch, "data"),
      ENIO_BASE_URL: `http://127.0.0.1:${port}/v1`,
      ENIO_MODEL: "stub",
      NO_COLOR: "1",
      ...env,
    },
  });
  let out = "";
  let err = "";
  child.stdout.on("data", (c) => (out += String(c)));
  child.stderr.on("data", (c) => (err += String(c)));
  return new Promise((resolve) => child.on("exit", (code) => resolve({ code, out, err })));
}

describe("the bench, run against a stand-in model", () => {
  test("without the word that nobody is chatting it stops before it asks the server anything", async () => {
    asked.length = 0;
    const run = await bench({}, []);
    assert.equal(run.code, 1);
    assert.match(run.out, new RegExp(`^model server: http://127\\.0\\.0\\.1:${port}/v1\\n$`));
    assert.match(run.err, /^Not started: /);
    assert.deepEqual(asked, [], "a request reached the model server before the refusal");
  });

  test("one app through both halves: what is counted, and what is only printed", async () => {
    asked.length = 0;
    const run = await bench({ ENIO_BENCH_SERVER_OK: "1" }, ["1", "-", "expenses"]);
    assert.equal(run.code, 0, run.err || run.out);
    const out = run.out;
    // Nothing went anywhere but the two addresses of the stand-in, and the
    // first thing asked was whether it is there.
    assert.deepEqual(asked[0], { method: "GET", url: "/v1/models", kind: "models" });
    assert.deepEqual([...new Set(asked.slice(1).map((x) => `${x.method} ${x.url}`))], ["POST /v1/chat/completions"]);

    // A press: its calls, and the tokens they were allowed between them.
    const authored = asked.filter((x) => x.kind === "author").length;
    assert.equal(authored, 3, "one call for the whole, two for things first");
    assert.match(out, /✔ whole {8}\[\d+\.\ds, 1 call, \d+ tokens asked\]/);
    assert.match(out, /✔ things first \[\d+\.\ds, 2 calls, \d+ tokens asked\]/);
    const [heading, whole] = out.slice(out.indexOf("== by shape")).split("\n").slice(1, 3) as [string, string];
    for (const column of ["sound", "can be added", '"<" kept', "no things", "calls", "most calls", "most tokens asked"]) assert.ok(heading.includes(column), `no column "${column}" in: ${heading}`);
    assert.match(whole, /^whole\s+1\/1\s+1\/1\s+1\/1\s+0\s+0\s+0\/1\s+1\s+1\s+\d+\s/);
    assert.match(out, /the most a press asked for: 1 calls?, \d+ tokens \(expenses\)/);

    // A kind the table read as something other than text is marked, with
    // the label it was written on, and named again under the table.
    assert.match(out, /^ +\d+ {2}"integer" +read as number {2}◀ the table made it a number {2}on Amount$/m);
    assert.match(out, /^◀ made another kind by TYPE_SYNONYMS.*: "integer" → number$/m);

    // The five requests of other agents, with the app added: the one the
    // stand-in gives the keeper is marked and counted, the four are not.
    assert.match(out, /a reminder "remind me to take the bins out at 8" → operator/, "where it goes with no app added");
    assert.match(out, /other ✔ mail: "show me the last message from my bank" → mail/);
    assert.match(out, /other ✖ a reminder: "remind me to take the bins out at 8" → keeper, taken from operator/);
    assert.match(out, /^others taken by the keeper: 1\/5 /m);
    assert.match(out, /^route: 4\/4$/m);

    // A form with a category nobody said used to be counted right.
    assert.match(out, /told {2}✖ "paid 950 for rent" .* — rent is not in Category/);
    assert.match(out, /told {2}✔ "add an expense: 40 for a taxi yesterday, transport"/);
    assert.match(out, /^told: 2\/3$/m);

    // Expenses are a log: told twice, two rows.
    assert.match(out, /twice ✔ "I paid 8 for coffee today" {2}\(a second row\)/);
    assert.match(out, /^twice: 1\/1$/m);
  });

  test("an app answered with no things at all is counted, and the press is both ways of asking", async () => {
    asked.length = 0;
    nothingNext = true;
    const run = await bench({ ENIO_BENCH_SERVER_OK: "1" }, ["--drafts-only", "1", "-", "expenses"]);
    assert.equal(run.code, 0, run.err || run.out);
    const out = run.out;
    assert.match(out, /✖ whole {8}\[\d+\.\ds, 1 call, \d+ tokens asked\] {2}— no draft: /);
    assert.match(out, /^ +answered with no things at all, for a description that is an app$/m);
    const rows = out.slice(out.indexOf("== by shape")).split("\n");
    // sound, read, can be added, cut off, "<" kept, no things, calls, most calls
    assert.match(rows[2]!, /^whole\s+0\/1\s+0\/1\s+0\/1\s+0\s+0\s+1\/1\s+1\s+1\s/);
    assert.match(rows[3]!, /^things first\s+1\/1\s+1\/1\s+1\/1\s+0\s+0\s+0\/1\s+2\s+2\s/);
    // The press: the whole answer had nothing in it, so the other way was
    // asked too. Its calls are all three, and it did not end on no things.
    assert.match(rows[4]!, /^whole, then things first\s+1\/1\s+1\/1\s+1\/1\s+0\s+0\s+0\/1\s+3\s+3\s/);
    assert.match(out, /^ {2}whole: expenses$/m);
    assert.match(out, /the most a press asked for: 3 calls, \d+ \+ \d+ \+ \d+ tokens \(expenses\)/);
    assert.ok(!out.includes("== in the app"));
    assert.deepEqual([...new Set(asked.map((x) => x.kind))], ["models", "author"], "only the drafts were asked for");
  });
});
