import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Types only: nothing of the module is loaded before the folders below are set.
import type { EverHeld, NormalizeContext, Pins } from "./apps/design.js";

/**
 * A design, and the app the harness writes from it.
 *
 * What breaks quietly here: an id that changes under rows, or one frozen
 * at a half-typed label; a view that still lists a field that is gone; a
 * formula that names a field nobody has, which shows every row or none and
 * says nothing; a template that is nearly the shipped app's and answers
 * "who have I not spoken to" a day out; an entry given a name, so that the
 * second "Starbucks" is saved as an edit to the first; and a guide or a
 * word the loader refuses only once the app is on disk.
 *
 * The proof that the templates are right is at the end: the shipped
 * Follow-ups app is rebuilt from a design, both are given the same rows,
 * and each of its four views must list the same rows in the same order.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-design-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
delete process.env.ENIO_BUILTIN_APPS;
delete process.env.ENIO_APPS_DIR;
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });

const d = await import("./apps/design.js");
const m = await import("./apps/manifest.js");
const r = await import("./apps/records.js");
const { checkManifest } = await import("./apps/check.js");
const { APP_ICONS } = await import("./apps/icons.js");
const { AppManifest, Collection, validateApp, APP_CAPS } = await import("./apps/schema/app.js");
const { MODULE_CONTRACTS } = await import("./apps/schema/modules.js");
const { parseSkill } = await import("./skills.js");
const { closeDb } = await import("./memory/db.js");
after(() => {
  r.closeAppData();
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

type Design = ReturnType<typeof d.emptyDesign>;
type Manifest = ReturnType<typeof AppManifest.parse>;

const NOW = new Date(2026, 10, 28, 14, 30); // Saturday 28 November 2026
const SLUG = /^[a-z][a-z0-9_]{0,63}$/;
const whole = (input: unknown, ctx: Parameters<typeof d.normalizeDesign>[1] = {}): Design => d.normalizeDesign(input, ctx).design;
const field = (design: Design, thing: string, label: string) => {
  const found = design.things.find((t) => t.id === thing)?.fields.find((f) => f.label === label);
  assert.ok(found, `${thing} has a field labelled ${label}`);
  return found;
};
const manifestOf = (design: Design): Manifest => AppManifest.parse(d.compileDesign(design).manifest);

/** The people of Contacts as an app that uses them reaches them, from the
 *  module's contract alone: what design.ts may assume without the disk. */
const peopleAtHome = Collection.parse({
  id: "people",
  label: "People",
  singular: "person",
  plural: "people",
  titleField: "name",
  fields: Object.entries(MODULE_CONTRACTS.contacts!.collections.people!).map(([id, type]) => ({ id, label: id, type })),
});
const people = { ...peopleAtHome, id: "contacts.people" };

/** Every kind of field, things that point at each other two ways, entries
 *  with and without a sentence of their own, and a thing with nothing in it. */
interface ThingIn {
  singular: string;
  plural: string;
  calledBy: string | null;
  fields: Array<Record<string, unknown>>;
}
const library = (): { name: string; icon: string; things: ThingIn[]; example: string } => ({
  name: "Reading log",
  icon: "book-open",
  things: [
    {
      singular: "author",
      plural: "authors",
      calledBy: "name",
      fields: [
        { label: "Name", type: "text" },
        { label: "Born", type: "date" },
        { label: "Site", type: "web_address" },
        { label: "Email", type: "email" },
        { label: "Phone", type: "phone" },
      ],
    },
    {
      singular: "book",
      plural: "books",
      calledBy: "title",
      fields: [
        { label: "Title", type: "text" },
        { label: "Author", type: "belongs_to", to: "authors" },
        { label: "Translator", type: "belongs_to", to: "authors" },
        { label: "Finished", type: "date" },
        { label: "Started", type: "date_time" },
        { label: "Read", type: "yes_no" },
        { label: "Lent", type: "yes_no" },
        { label: "Pages", type: "number" },
        { label: "Genre", type: "choice", options: [{ label: "Novel" }, { label: "Essays" }] },
        { label: "Tags", type: "choices", options: ["Science fiction", "To reread"] },
        { label: "Notes", type: "long_text" },
        { label: "Lent to", type: "person", fromContacts: true },
        { label: "Editor", type: "person" },
      ],
    },
    {
      singular: "session",
      plural: "sessions",
      calledBy: null,
      fields: [
        { label: "Book", type: "belongs_to", to: "books" },
        { label: "When", type: "date_time" },
        { label: "Minutes", type: "number" },
        { label: "With", type: "person", fromContacts: true },
      ],
    },
    {
      singular: "thought",
      plural: "thoughts",
      calledBy: null,
      fields: [
        { label: "Thought", type: "long_text", required: true },
        { label: "Day", type: "date" },
        { label: "Book", type: "belongs_to", to: "books" },
      ],
    },
    { singular: "shelf", plural: "shelves", calledBy: null, fields: [] },
  ],
  example: "I finished Solaris last night",
});

describe("a slug", () => {
  test("accents, digits, nothing left, and too long", () => {
    assert.equal(d.slug("Café Münchën"), "cafe_munchen");
    assert.equal(d.slug("  Follow-up on!  "), "follow_up_on");
    assert.equal(d.slug("Ångström são"), "angstrom_sao");
    assert.equal(d.slug("2nd reader"), "n_2nd_reader", "an id begins with a letter");
    assert.equal(d.slug("2026"), "n_2026");
    for (const nothing of ["", "   ", "???", "—", "日本語"]) assert.equal(d.slug(nothing), "", JSON.stringify(nothing));
    const long = d.slug("a very long label ".repeat(10));
    assert.equal(long.length <= 40, true);
    assert.equal(/_$/.test(long), false, "not cut on a join");
    for (const any of ["Café", "2nd", "x".repeat(200), "A  B\tC", "ID", "ÀÉÎõü 9"]) assert.match(d.slug(any), SLUG, any);
  });
});

describe("ids", () => {
  const draft = () => ({
    name: "Books",
    things: [
      {
        singular: "book",
        plural: "books",
        calledBy: "title",
        fields: [
          { label: "Title", type: "text" },
          { label: "Fol", type: "date" },
          { label: "Kind", type: "choice", options: [{ label: "Nov" }] },
        ],
      },
      { singular: "note", plural: "notes", calledBy: null, fields: [{ label: "Book", type: "belongs_to", to: "books" }, { label: "Day", type: "date" }] },
    ],
    views: [
      { template: "recent", thing: "books", date: "fol" },
      { template: "last_per", thing: "books", from: "notes", via: "book", date: "day" },
    ],
  });

  test("once the app exists an id survives its label, and so does everything built on it", () => {
    const first = whole(draft(), { idFixed: true });
    assert.deepEqual([first.id, first.things.map((t) => t.id), first.things[0]!.fields.map((f) => f.id)], ["books", ["books", "notes"], ["title", "fol", "kind"]]);
    const edited = structuredClone(first);
    edited.name = "My library";
    edited.things[0]!.plural = "volumes";
    edited.things[0]!.singular = "volume";
    edited.things[0]!.fields[0]!.label = "Name of the book";
    edited.things[0]!.fields[1]!.label = "Follow up on";
    edited.things[0]!.fields[2]!.options![0]!.label = "Novel";
    const again = whole(edited, { idFixed: true });
    assert.equal(again.id, "books", "the folder's name");
    assert.deepEqual(again.things.map((t) => t.id), ["books", "notes"], "rows are stored under the collection's id");
    assert.deepEqual(again.things[0]!.fields.map((f) => f.id), ["title", "fol", "kind"]);
    assert.deepEqual(again.things[0]!.fields[2]!.options, [{ value: "nov", label: "Novel" }], "a row holds the option's value");
    assert.equal(again.things[0]!.calledBy, "title");
    assert.deepEqual(again.views.map((v) => v.id), first.views.map((v) => v.id));
    // And a field added to it gets an id of its own, from its label.
    edited.things[0]!.fields.push({ id: "", label: "Pages", type: "number", required: false });
    assert.deepEqual(whole(edited, { idFixed: true }).things[0]!.fields.map((f) => f.id), ["title", "fol", "kind", "pages"]);
  });

  test("before that an id follows its label: a save in the middle of a word does not name the field", () => {
    // The editor saves while a label is being typed and sends the id it got
    // back with the next save.
    const first = whole(draft());
    assert.equal(first.things[0]!.fields[1]!.id, "fol");
    const typed = structuredClone(first);
    typed.things[0]!.fields[1]!.label = "Follow up on";
    typed.things[0]!.fields[2]!.options![0]!.label = "Novel";
    typed.things[1]!.plural = "notes on books";
    const next = whole(typed);
    assert.equal(next.things[0]!.fields[1]!.id, "follow_up_on");
    assert.deepEqual(next.things[0]!.fields[2]!.options, [{ value: "novel", label: "Novel" }]);
    assert.equal(next.things[1]!.id, "notes_on_books");
    // What was built on the old ids is built on the new ones, not dropped.
    assert.deepEqual(next.views.map((v) => [v.id, v.date, v.from ?? null]), [
      ["recent_books_follow_up_on", "follow_up_on", null],
      ["last_per_books_notes_on_books_day", "day", "notes_on_books"],
    ]);
    assert.deepEqual(d.normalizeDesign(typed).notes, []);
  });

  test("a label emptied to be retyped keeps its id, and its views", () => {
    const first = whole(draft());
    const cleared = structuredClone(first);
    cleared.things[0]!.fields[1]!.label = "";
    cleared.things[0]!.fields[0]!.label = "  ";
    const next = d.normalizeDesign(cleared);
    assert.deepEqual(next.design.things[0]!.fields.map((f) => f.id), ["title", "fol", "kind"]);
    assert.equal(next.design.things[0]!.calledBy, "title");
    assert.equal(next.design.views.length, 2);
    assert.deepEqual(next.notes, []);
    // A field that never had a label has no id yet, and is nothing a view can name.
    const fresh = whole({ things: [{ singular: "book", plural: "books", fields: [{ label: "", type: "date" }] }] });
    assert.equal(fresh.things[0]!.fields[0]!.id, "");
    assert.deepEqual(d.offeredViews(fresh).map((o) => o.id), ["all_books"]);
  });

  test("two fields that trade names: what pointed at each still does", () => {
    const first = whole({
      things: [{ singular: "trip", plural: "trips", calledBy: null, fields: [{ label: "Start", type: "date" }, { label: "End", type: "date" }] }],
      views: [{ template: "recent", thing: "trips", date: "start", label: "By the first" }, { template: "recent", thing: "trips", date: "end", label: "By the second" }],
    });
    const swapped = structuredClone(first);
    swapped.things[0]!.fields[0]!.label = "End";
    swapped.things[0]!.fields[1]!.label = "Start";
    const next = whole(swapped);
    assert.deepEqual(next.things[0]!.fields.map((f) => f.id), ["end", "start"]);
    const byLabel = Object.fromEntries(next.views.map((v) => [v.label, v.date]));
    assert.deepEqual(byLabel, { "By the first": "end", "By the second": "start" });
  });

  test("what named something removed is cleared, not handed to the neighbour that takes its id", () => {
    // Two things whose plurals make one id, and two fields whose labels do.
    const first = whole({
      name: "Press",
      things: [
        { singular: "writer", plural: "writers", calledBy: "name", fields: [{ label: "Name", type: "text" }] },
        { singular: "editor", plural: "Writers", calledBy: "name", fields: [{ label: "Name", type: "text" }] },
        {
          singular: "book",
          plural: "books",
          calledBy: "title",
          fields: [
            { label: "Title", type: "text" },
            { label: "title", type: "text" },
            { label: "By", type: "belongs_to", to: "writers" },
            { label: "Edited by", type: "belongs_to", to: "writers_2" },
            { label: "Out", type: "date" },
          ],
        },
      ],
      views: [
        { template: "recent", thing: "books", date: "out" },
        { template: "last_per", thing: "writers", from: "books", via: "by", date: "out" },
        { template: "last_per", thing: "writers_2", from: "books", via: "edited_by", date: "out" },
      ],
    });
    assert.deepEqual(first.things.map((t) => t.id), ["writers", "writers_2", "books"]);
    assert.deepEqual(first.things[2]!.fields.map((f) => f.id), ["title", "title_2", "by", "edited_by", "out"]);
    assert.equal(first.views.length, 3);

    // The editor removes a thing or a field by leaving it out, and sends
    // the rest as it was. Ids follow labels, so the neighbour moves up.
    const removed = structuredClone(first);
    removed.things.splice(0, 1);
    removed.things[1]!.fields.splice(0, 1);
    const next = d.normalizeDesign(removed);
    assert.deepEqual(next.design.things.map((t) => [t.id, t.singular]), [["writers", "editor"], ["books", "book"]]);
    const books = next.design.things[1]!;
    assert.deepEqual(books.fields.map((f) => f.id), ["title", "by", "edited_by", "out"]);
    assert.equal("to" in field(next.design, "books", "By"), false, "the writer it belonged to is gone; the editors are not the writers");
    assert.equal(field(next.design, "books", "Edited by").to, "writers", "what pointed at the neighbour all along goes with it");
    assert.equal(books.calledBy, null, "called by the Title that was removed, not by the one that has its id now");
    assert.deepEqual(next.design.views.map((v) => [v.id, v.via ?? null]), [["recent_books_out", null], ["last_per_writers_books_out", "edited_by"]]);
    assert.deepEqual(next.notes, [
      `What "By" belonged to is gone. Choose what it belongs to.`,
      "The field books were called by is gone, so each is its own entry until you choose another.",
      "The view of the last of each was left out: a field or a thing it was built on is no longer there.",
    ]);
    const again = d.normalizeDesign(next.design);
    assert.deepEqual([again.design, again.notes], [next.design, []]);
  });

  test("the same label twice, the word id, and a label with no plain letter", () => {
    const design = whole({
      things: [
        {
          singular: "thing",
          plural: "things",
          fields: [
            { label: "Date", type: "date" },
            { label: "date", type: "date" },
            { label: "ID", type: "text" },
            { label: "日本語", type: "text" },
            { label: "名前", type: "text" },
            { id: "id", label: "", type: "text" },
            { label: "Kind", type: "choice", options: ["Call", "call", "電話"] },
          ],
        },
        { singular: "thing", plural: "Things", fields: [] },
      ],
    });
    assert.deepEqual(design.things[0]!.fields.map((f) => f.id), ["date", "date_2", "id_2", "field", "field_2", "", "kind"]);
    assert.deepEqual(design.things[0]!.fields[6]!.options!.map((o) => o.value), ["call", "call_2", "option"]);
    assert.deepEqual(design.things.map((t) => t.id), ["things", "things_2"]);
  });

  test("a label added again never takes an id that rows already hold values under", () => {
    const held = { heldFieldIds: { books: ["pages", "pages_2"] }, idFixed: true };
    const before = { id: "books", name: "Books", things: [{ id: "books", singular: "book", plural: "books", fields: [{ id: "title", label: "Title", type: "text" }] }] };
    const readded = whole({ ...before, things: [{ ...before.things[0]!, fields: [...before.things[0]!.fields, { id: "", label: "Pages", type: "number" }] }] }, held);
    assert.deepEqual(readded.things[0]!.fields.map((f) => f.id), ["title", "pages_3"], "the old numbers are not shown as the new field's");
    // The field that has the id is not new: it keeps it, held or not.
    const kept = whole({ ...before, things: [{ ...before.things[0]!, fields: [{ id: "pages", label: "Pages", type: "number" }] }] }, held);
    assert.equal(kept.things[0]!.fields[0]!.id, "pages");
    const keptInDraft = whole({ ...before, things: [{ ...before.things[0]!, fields: [{ id: "pages", label: "Pages", type: "number" }] }] }, { heldFieldIds: held.heldFieldIds });
    assert.equal(keptInDraft.things[0]!.fields[0]!.id, "pages");
    // Another collection's held ids are not this one's.
    assert.equal(whole({ things: [{ singular: "film", plural: "films", fields: [{ label: "Pages", type: "number" }] }] }, held).things[0]!.fields[0]!.id, "pages");
  });

  test("the app's id is its name's until the app exists", () => {
    assert.equal(whole({ name: "Réading Lög" }).id, "reading_log");
    assert.equal(whole({ name: "" }).id, "", "nothing to make one from yet");
    // A name with no plain letter: an id nobody says. As "app" it was named
    // by every message that said "the contacts app".
    const unsaid = whole({ name: "家計簿" }).id;
    assert.match(unsaid, /^app_[a-z0-9]+$/);
    assert.match(unsaid, SLUG);
    assert.equal(whole({ name: "家計簿" }).id, unsaid, "the same name, the same id");
    assert.equal(whole({ id: unsaid, name: "家計簿" }).id, unsaid, "and the same again on the next save");
    assert.notEqual(whole({ name: "日本語" }).id, unsaid, "two such names are two apps");
    assert.equal(whole({ name: "家計簿" }, { takenAppIds: [unsaid] }).id, `${unsaid}_2`);
    for (const name of ["日本語", "—", "🙂", "Ελληνικά"]) assert.doesNotMatch(whole({ name }).id, /^app(_\d+)?$/, name);
    const taken = { takenAppIds: ["tasks", "tasks_2", "books"] };
    assert.equal(whole({ name: "Tasks" }, taken).id, "tasks_3", "suffixed, never renamed for the person");
    assert.equal(whole({ id: "books", name: "Reading" }, taken).id, "reading", "a draft renamed is renamed");
    assert.equal(whole({ id: "books", name: "Reading" }, { ...taken, idFixed: true }).id, "books", "an app that exists is its folder");
    assert.equal(whole({ id: "Not An Id", name: "Reading" }, { idFixed: true }).id, "reading");
  });
});

/**
 * The same editor on an app that has rows. What breaks quietly: a relabel
 * that moves a field's id out from under every value stored for it; a new
 * field frozen at the first letters typed; and an id the app once had,
 * handed to something new, which then shows the old rows, numbers or
 * choices as its own.
 */
describe("ids of an app that has rows", () => {
  /** The app as it was added: what its design.json holds. */
  const installed = whole({
    name: "Books",
    things: [
      {
        singular: "book",
        plural: "books",
        calledBy: "title",
        fields: [
          { label: "Title", type: "text" },
          { label: "Fol", type: "date" },
          { label: "Status", type: "choice", options: ["Reading", "Done"] },
          { label: "Pages", type: "number" },
        ],
      },
      { singular: "note", plural: "notes", calledBy: null, fields: [{ label: "Book", type: "belongs_to", to: "books" }, { label: "Day", type: "date" }] },
    ],
    views: [
      { template: "recent", thing: "books", date: "fol" },
      { template: "last_per", thing: "books", from: "notes", via: "book", date: "day" },
    ],
  });
  /** Every id the app has now, as versions.ts reads them off the installed app. */
  const pinsOf = (design: Design): Pins => ({
    app: design.id,
    things: Object.fromEntries(design.things.map((t) => [t.id, { fields: Object.fromEntries(t.fields.map((f) => [f.id, { options: (f.options ?? []).map((o) => o.value) }])) }])),
  });
  const pins = pinsOf(installed);
  /** What it has now, and what it had once: a field of books (ISBN, twice),
   *  a thing (shelves, with a Room), an option of Status (Lent). */
  const everHeld: EverHeld = {
    things: ["books", "notes", "shelves"],
    fields: { books: ["title", "fol", "status", "pages", "isbn", "isbn_2"], notes: ["book", "day"], shelves: ["room"] },
    options: { "books.status": ["reading", "done", "lent"], "books.genre": ["novel", "essays"] },
  };
  // The app's own id is among the taken ones, as drafts.ts finds them.
  const ctx: NormalizeContext = { pins, everHeld, takenAppIds: ["books", "contacts"] };
  const bookIds = (design: Design) => design.things[0]!.fields.map((f) => f.id);
  const text = (label: string, id = "") => ({ id, label, type: "text" as const, required: false });
  const day = (label: string, id = "") => ({ id, label, type: "date" as const, required: false });

  /** The editor sends back what it was given. Three saves of one design
   *  are one design: an id a new item got on the first is the id it has on
   *  the third. */
  const saved = (input: unknown, context: NormalizeContext = ctx): Design => {
    const first = d.normalizeDesign(input, context);
    let last = first.design;
    for (let n = 2; n <= 3; n++) {
      const next = d.normalizeDesign(structuredClone(last), context);
      assert.deepEqual(next.design, first.design, `save ${n} is save 1`);
      assert.deepEqual(next.notes, [], `save ${n} has nothing to say`);
      last = next.design;
    }
    return first.design;
  };

  test("opened and saved with nothing changed, it is the app that is installed", () => {
    assert.deepEqual([installed.id, installed.things.map((t) => t.id), bookIds(installed)], ["books", ["books", "notes"], ["title", "fol", "status", "pages"]]);
    assert.deepEqual(d.normalizeDesign(structuredClone(installed), ctx), { design: installed, notes: [] });
    assert.deepEqual(d.compileDesign(saved(installed)).manifest, d.compileDesign(installed).manifest);
  });

  test("the app's id is the folder's, whatever was sent and whatever is taken", () => {
    // Without the pin its own folder is in its way: this is the draft rule
    // read on an app that exists, and why it cannot be used there.
    assert.equal(whole(installed, { takenAppIds: ctx.takenAppIds }).id, "books_2");
    for (const sent of [installed, { ...installed, name: "My library" }, { ...installed, id: "" }, { ...installed, id: "library", name: "Library" }, { ...installed, id: "Not An Id" }, { name: "Contacts" }]) {
      assert.equal(whole(sent, ctx).id, "books", JSON.stringify(sent).slice(0, 60));
    }
    assert.equal(whole({ ...installed, name: "My library" }, ctx).name, "My library", "the name is the caller's to put back; only the id is held here");
    // A working copy that cannot be read at all is still a working copy of this app.
    assert.deepEqual(d.normalizeDesign("not a design", ctx).design, { ...d.emptyDesign(), id: "books" });
  });

  test("a field relabelled keeps the id its rows are under, and what was built on it stays built on it", () => {
    const edited = structuredClone(installed);
    edited.things[0]!.fields[0]!.label = "Name of the book";
    edited.things[0]!.fields[1]!.label = "Follow up on";
    // As a draft these two would be other fields, and every value under
    // title and fol would be under an id that is no longer one.
    assert.deepEqual(bookIds(whole(edited)).slice(0, 2), ["name_of_the_book", "follow_up_on"]);
    const { design, notes } = d.normalizeDesign(edited, ctx);
    assert.deepEqual(design.things[0]!.fields.map((f) => [f.id, f.label]), [["title", "Name of the book"], ["fol", "Follow up on"], ["status", "Status"], ["pages", "Pages"]]);
    assert.equal(design.things[0]!.calledBy, "title");
    assert.deepEqual(design.views, installed.views);
    assert.deepEqual(notes, []);
    assert.deepEqual(saved(edited), design);
    // The app it compiles to has the ids rows are stored under, and reads the new label.
    const app = manifestOf(design);
    assert.deepEqual([app.collections[0]!.titleField, app.collections[0]!.fields.map((f) => f.id)], ["title", ["title", "fol", "status", "pages"]]);
    assert.deepEqual(app.views.map((v) => [v.id, v.description]), [["recent_books_fol", "The newest books first, by follow up on."], ["last_per_books_notes_day", "Every book, with the day of the last note."]]);
  });

  test("a thing relabelled keeps its collection id, and every view and field that named it follows", () => {
    const edited = structuredClone(installed);
    edited.things[0]!.singular = "volume";
    edited.things[0]!.plural = "volumes";
    assert.equal(whole(edited).things[0]!.id, "volumes", "the draft rule, under which the rows of books belong to nothing");
    const design = saved(edited);
    assert.deepEqual(design.things.map((t) => [t.id, t.singular, t.plural]), [["books", "volume", "volumes"], ["notes", "note", "notes"]], "the nouns are taken as given");
    assert.equal(field(design, "notes", "Book").to, "books");
    assert.deepEqual(design.views.map((v) => [v.id, v.thing, v.from ?? null]), [["recent_books_fol", "books", null], ["last_per_books_notes_day", "books", "notes"]]);
    const app = manifestOf(design);
    assert.deepEqual(app.collections.map((c) => [c.id, c.label]), [["books", "Volumes"], ["notes", "Notes"]]);
    assert.equal((app.collections[1]!.fields[0] as { collection?: string }).collection, "books");
    assert.deepEqual(app.views.map((v) => v.collection), ["books", "books"]);
  });

  test("an option relabelled keeps the value rows hold, and a new one beside it follows its label", () => {
    const edited = structuredClone(installed);
    const options = edited.things[0]!.fields[2]!.options!;
    options[0]!.label = "In progress";
    options.push({ value: "", label: "Pau" });
    assert.equal(whole(edited).things[0]!.fields[2]!.options![0]!.value, "in_progress", "the draft rule");
    const first = saved(edited);
    assert.deepEqual(first.things[0]!.fields[2]!.options, [{ value: "reading", label: "In progress" }, { value: "done", label: "Done" }, { value: "pau", label: "Pau" }]);
    // The save came in the middle of the word.
    const typed = structuredClone(first);
    typed.things[0]!.fields[2]!.options![2]!.label = "Paused";
    assert.deepEqual(saved(typed).things[0]!.fields[2]!.options!.map((o) => o.value), ["reading", "done", "paused"]);
  });

  test("a new field beside them follows its label from save to save, with what is built on it", () => {
    const typing = structuredClone(installed);
    typing.things[0]!.fields[1]!.label = "Follow up on";
    typing.things[0]!.fields.push(day("Fin"));
    const first = saved(typing);
    assert.deepEqual(bookIds(first), ["title", "fol", "status", "pages", "fin"]);
    // The editor ticks a view on the field as it is called so far, and the person goes on typing.
    const typed = structuredClone(first);
    typed.views.push({ id: "", template: "recent", thing: "books", label: "", date: "fin" });
    typed.things[0]!.fields[4]!.label = "Finished";
    const { design, notes } = d.normalizeDesign(typed, ctx);
    assert.deepEqual(bookIds(design), ["title", "fol", "status", "pages", "finished"], "not frozen at the first letters, and the ones with rows not moved");
    assert.deepEqual(design.views.map((v) => [v.id, v.date]), [["recent_books_fol", "fol"], ["recent_books_finished", "finished"], ["last_per_books_notes_day", "day"]]);
    assert.deepEqual(notes, []);
    assert.deepEqual(saved(typed), design);
  });

  test("a new field labelled like one the app had gets another id, the same on every save", () => {
    const again = structuredClone(installed);
    again.things[0]!.fields.push(text("ISBN"));
    // The second save sends isbn_3 back. It is not kept for that: the id is
    // made again from the label and stepped past the same two.
    assert.deepEqual(bookIds(saved(again)), ["title", "fol", "status", "pages", "isbn_3"], "isbn and isbn_2 were fields of books once; their values are not this field's");
    const renamed = structuredClone(saved(again));
    renamed.things[0]!.fields[4]!.label = "ISBN 13";
    assert.equal(saved(renamed).things[0]!.fields[4]!.id, "isbn_13", "still new, so still its label's");

    // Sent with the old id it is no more the old field: anybody can send an id.
    const forged = structuredClone(installed);
    forged.things[0]!.fields.push(text("ISBN", "isbn"));
    assert.equal(saved(forged).things[0]!.fields[4]!.id, "isbn_3");
    const unnamed = structuredClone(installed);
    unnamed.things[0]!.fields.push(text("", "isbn"));
    assert.equal(saved(unnamed).things[0]!.fields[4]!.id, "", "nor while it has no label to make another from");

    // A field the app has now, taken out and added again in one sitting:
    // the pin alone says the id is spoken for.
    const swapped = structuredClone(installed);
    swapped.things[0]!.fields.splice(3, 1);
    swapped.things[0]!.fields.push(text("Pages"));
    assert.deepEqual(bookIds(saved(swapped, { pins })), ["title", "fol", "status", "pages_2"], "a number is not read as this text");

    // What books had is not what notes had.
    const elsewhere = structuredClone(installed);
    elsewhere.things[1]!.fields.push(text("ISBN"));
    assert.equal(saved(elsewhere).things[1]!.fields[2]!.id, "isbn");
  });

  test("a new thing named like one the app had gets another id, and is not given the other's rows or fields", () => {
    const more = structuredClone(installed);
    more.things.push({ id: "", singular: "shelf", plural: "shelves", calledBy: "room", fields: [text("Room")] });
    const first = saved(more);
    assert.deepEqual(first.things.map((t) => t.id), ["books", "notes", "shelves_2"]);
    assert.deepEqual([first.things[2]!.fields.map((f) => f.id), first.things[2]!.calledBy], [["room"], "room"], "the old shelves had a Room; these are other shelves");
    // A book is then put on one, by the id the save answered with.
    const pointed = structuredClone(first);
    pointed.things[0]!.fields.push({ id: "", label: "Shelf", type: "belongs_to", required: false, to: "shelves_2" });
    const design = saved(pointed);
    assert.equal(field(design, "books", "Shelf").to, "shelves_2");
    assert.deepEqual(manifestOf(design).collections.map((c) => c.id), ["books", "notes", "shelves_2"]);

    // Sent with the old id, and a thing the app has now taken out and added again.
    const forged = structuredClone(installed);
    forged.things.push({ id: "shelves", singular: "shelf", plural: "shelves", calledBy: null, fields: [] });
    assert.equal(saved(forged).things[2]!.id, "shelves_2");
    const swapped = structuredClone(installed);
    swapped.things.splice(1, 1);
    swapped.things.push({ id: "", singular: "note", plural: "notes", calledBy: null, fields: [{ id: "", label: "Book", type: "belongs_to", required: false, to: "books" }, day("Day")] });
    const { design: other, notes } = d.normalizeDesign(swapped, { pins });
    assert.deepEqual(other.things.map((t) => t.id), ["books", "notes_2"]);
    assert.deepEqual(other.things[1]!.fields.map((f) => f.id), ["book", "day"], "and its fields are new fields of a new thing, held to nothing");
    // What counted the old notes is gone with them, not moved onto the new ones.
    assert.deepEqual(other.views.map((v) => v.id), ["recent_books_fol"]);
    assert.deepEqual(notes, ["The view of the last of each was left out: a field or a thing it was built on is no longer there."]);
  });

  test("a new option labelled like one the field had gets another value", () => {
    const more = structuredClone(installed);
    more.things[0]!.fields[2]!.options!.push({ value: "", label: "Lent" });
    // Another field's Lent is its own.
    more.things[0]!.fields.push({ id: "", label: "Copy", type: "choice", required: false, options: [{ value: "", label: "Lent" }, { value: "", label: "Done" }] });
    const design = saved(more);
    assert.deepEqual(design.things[0]!.fields[2]!.options!.map((o) => o.value), ["reading", "done", "lent_2"], "rows that were Lent once are not this Lent");
    assert.deepEqual(design.things[0]!.fields[4]!.options!.map((o) => o.value), ["lent", "done"]);

    const forged = structuredClone(installed);
    forged.things[0]!.fields[2]!.options!.push({ value: "lent", label: "Lent" });
    assert.deepEqual(saved(forged).things[0]!.fields[2]!.options!.map((o) => o.value), ["reading", "done", "lent_2"]);
    // An option the field has now, taken out and added again in one sitting.
    const swapped = structuredClone(installed);
    swapped.things[0]!.fields[2]!.options = [{ value: "reading", label: "Reading" }, { value: "", label: "Done" }];
    assert.deepEqual(saved(swapped, { pins }).things[0]!.fields[2]!.options!.map((o) => o.value), ["reading", "done_2"]);

    // A value is a field's own only under a pin or for a field put back.
    // Whatever the list of what was once held says of a field that is
    // neither, an option sent with a value is as new as its field.
    const loose = structuredClone(installed);
    loose.things[0]!.fields.push({ id: "", label: "Copy", type: "choice", required: false, options: [{ value: "lent", label: "Borrowed" }] });
    const listed: NormalizeContext = { pins, everHeld: { ...everHeld, options: { ...everHeld.options, "books.copy": ["lent"] } } };
    assert.deepEqual(saved(loose, listed).things[0]!.fields[4]!.options, [{ value: "borrowed", label: "Borrowed" }]);
  });

  test("a field put back has its old id, and a choice put back the values its rows hold", () => {
    const back = structuredClone(installed);
    back.things[0]!.fields.push(text("ISBN", "isbn"));
    back.things[0]!.fields.push({ id: "genre", label: "Genre", type: "choice", required: false, options: [{ value: "novel", label: "Novel" }, { value: "essays", label: "Essays" }] });
    const held: EverHeld = { ...everHeld, fields: { ...everHeld.fields, books: [...everHeld.fields.books!, "genre"] } };
    assert.deepEqual(bookIds(whole(back, { ...ctx, everHeld: held })).slice(4), ["isbn_3", "genre_2"], "nobody put them back: they are new");
    assert.deepEqual(bookIds(whole(back, { ...ctx, everHeld: held, resurrect: { notes: ["isbn", "genre"] } })).slice(4), ["isbn_3", "genre_2"], "put back in notes is not put back in books");

    const putBack: NormalizeContext = { ...ctx, everHeld: held, resurrect: { books: ["isbn", "genre"] } };
    const design = saved(back, putBack);
    assert.deepEqual(bookIds(design), ["title", "fol", "status", "pages", "isbn", "genre"]);
    assert.deepEqual(design.things[0]!.fields[5]!.options, [{ value: "novel", label: "Novel" }, { value: "essays", label: "Essays" }]);

    // Back, it is a field like the others: relabelled it keeps its id and
    // its values, and an option added to it is new.
    const edited = structuredClone(design);
    edited.things[0]!.fields[4]!.label = "ISBN-13";
    edited.things[0]!.fields[5]!.options![0]!.label = "Fiction";
    edited.things[0]!.fields[5]!.options!.push({ value: "", label: "Poetry" }, { value: "", label: "Essays" });
    // And it is the one field that has the id: another labelled ISBN is new.
    edited.things[0]!.fields.push(text("ISBN"));
    const after = saved(edited, putBack);
    assert.deepEqual(bookIds(after), ["title", "fol", "status", "pages", "isbn", "genre", "isbn_3"]);
    assert.deepEqual(after.things[0]!.fields[5]!.options!.map((o) => [o.value, o.label]), [["novel", "Fiction"], ["essays", "Essays"], ["poetry", "Poetry"], ["essays_2", "Essays"]]);
  });

  test("what named a field with rows goes on naming it, not the new field that was given its old label", () => {
    const edited = structuredClone(installed);
    edited.things[0]!.fields[0]!.label = "Name";
    edited.things[0]!.fields[1]!.label = "Follow up on";
    edited.things[0]!.fields.push(text("Title"), day("Fol"));
    const { design, notes } = d.normalizeDesign(edited, ctx);
    assert.deepEqual(design.things[0]!.fields.map((f) => [f.id, f.label]), [["title", "Name"], ["fol", "Follow up on"], ["status", "Status"], ["pages", "Pages"], ["title_2", "Title"], ["fol_2", "Fol"]]);
    assert.equal(design.things[0]!.calledBy, "title");
    assert.deepEqual(design.views.map((v) => [v.id, v.date]), [["recent_books_fol", "fol"], ["last_per_books_notes_day", "day"]]);
    assert.deepEqual(notes, []);
    assert.deepEqual(saved(edited), design);

    // Two fields sent with one id: the first is the field, the second is
    // new, and the view stays with the first.
    const twice = structuredClone(installed);
    twice.things[0]!.fields.splice(2, 0, day("Second date", "fol"));
    const one = saved(twice);
    assert.deepEqual(bookIds(one), ["title", "fol", "second_date", "status", "pages"]);
    assert.deepEqual(one.views.map((v) => [v.id, v.date]), [["recent_books_fol", "fol"], ["last_per_books_notes_day", "day"]]);

    // A new thing that takes the old plural of a relabelled one: fields
    // that belonged to the first still do.
    const things = structuredClone(installed);
    things.things[0]!.plural = "volumes";
    things.things.push({ id: "", singular: "book", plural: "books", calledBy: null, fields: [] });
    const both = saved(things);
    assert.deepEqual(both.things.map((t) => [t.id, t.plural]), [["books", "volumes"], ["notes", "notes"], ["books_2", "books"]]);
    assert.equal(field(both, "notes", "Book").to, "books");
    assert.deepEqual(both.views.map((v) => v.thing), ["books", "books"]);
  });
});

describe("making a design whole", () => {
  const odd: unknown[] = [
    undefined,
    null,
    5,
    "a design",
    [],
    {},
    { things: 5, views: "x", words: { a: 1 }, name: 7, icon: 3, example: null },
    { things: [null, 3, "x", [], { fields: "x" }, { fields: [null, 4, { type: 9 }, { label: 12, type: "number" }] }] },
    { name: "  A \n\n  B\t C \u0000\u2028 D  ", description: "x".repeat(900), example: `say "this"\nand that`, words: ["CRM", "  two  words ", "crm", "", 4, "Café", "x".repeat(80)] },
    { name: "x".repeat(79) + "😀😀", things: [{ singular: "s".repeat(100), plural: "p".repeat(100), fields: [{ label: "l".repeat(300), type: "choice", options: [{ label: "o".repeat(100) }, "second", 5, null] }] }] },
    { things: [{ plural: "books", calledBy: "nope", fields: [{ label: "Read", type: "yes_no" }, { label: "Shelf", type: "belongs_to", to: "shelves" }, { label: "Where", type: "location" }] }], views: [{ template: "kanban", thing: "books" }, { template: "recent", thing: "books", date: "read" }, { template: "all", thing: "films" }] },
    { ...library(), views: [{ template: "quiet", thing: "contacts.people", from: "sessions", via: "with", date: "when", days: 99999 }, { template: "quiet", thing: "books", from: "sessions", via: "book", date: "when", days: -3 }, { template: "due", thing: "books", date: "finished", flag: "pages" }] },
    { id: "x", name: "X", things: [{ id: "a", plural: "", singular: "", fields: [{ id: "f", label: "", type: "date" }, { id: "f", label: "", type: "date" }, { id: "id", label: "Id", type: "text" }] }, { id: "a", plural: "", singular: "" }], views: [{ template: "recent", thing: "a", date: "f" }, { id: "anything", template: "recent", thing: "a", date: "f", label: "Again" }] },
  ];

  /** An app that has rows, as each of these would be read against it:
   *  ids it has, ids it had, and a field that was put back. */
  const changing: NormalizeContext = {
    takenAppIds: ["x", "reading_log"],
    pins: { app: "x", things: { a: { fields: { f: { options: [] } } }, books: { fields: { title: { options: [] }, genre: { options: ["novel"] }, read: { options: [] } } }, authors: { fields: {} } } },
    everHeld: { things: ["a", "books", "authors", "shelves", "sessions"], fields: { a: ["f", "id_2"], books: ["title", "genre", "read", "pages", "notes"], authors: ["name"] }, options: { "books.genre": ["novel", "essays"], "books.tags": ["to_reread"] } },
    resurrect: { books: ["pages", "tags"], a: ["f"] },
  };

  test("it never refuses, and doing it twice changes nothing", () => {
    for (const input of [...odd, library()]) {
      for (const ctx of [{}, { idFixed: true }, { takenAppIds: ["x", "reading_log"], heldFieldIds: { a: ["f"], books: ["title", "pages"] } }, changing]) {
        const once = d.normalizeDesign(input, ctx);
        const twice = d.normalizeDesign(once.design, ctx);
        assert.deepEqual(twice.design, once.design, JSON.stringify(input)?.slice(0, 80));
        assert.deepEqual(twice.notes, [], "nothing left to say the second time");
        // As it comes back from a file: a key set to undefined would be a
        // design.json that does not normalize to itself.
        assert.deepEqual(JSON.parse(JSON.stringify(once.design)), once.design);
        // And whatever it is, the app it would be can be worked out and shown.
        assert.doesNotThrow(() => d.compileDesign(once.design));
        assert.doesNotThrow(() => d.offeredViews(once.design));
        assert.doesNotThrow(() => d.defaultViews(once.design));
      }
    }
    assert.deepEqual(whole(undefined), d.emptyDesign());
    assert.equal(d.normalizeDesign("a design").notes.length, 1);
    assert.deepEqual(d.normalizeDesign(undefined).notes, []);
  });

  test("a draft is read as it was before an app with rows could be changed", () => {
    // Pins, ids ever held and fields put back are for an app that exists.
    // With none of them given, every design above is made whole and
    // compiled to exactly what it was the day they were added: the design,
    // its notes, the manifest, the guide, SKILL.md and the flags, to the
    // character. Each line is one design under the three contexts a draft
    // and the older tests use. A line that moves is a draft whose ids, views
    // or compiled app moved; change it only for a change that was meant.
    const WAS = [
      "2de55e72375f90de",
      "2de55e72375f90de",
      "5018a472d5630c7a",
      "5018a472d5630c7a",
      "5018a472d5630c7a",
      "2de55e72375f90de",
      "5f0ebf60905c2418",
      "868206b02dec693d",
      "2a3ac5615da27bf3",
      "8a598b114515bf76",
      "90a7c5f162234fa8",
      "6478b7bfce9ab27e",
      "502c8f00d93f67f0",
      "1dbc311471eda64f",
    ];
    const contexts: NormalizeContext[] = [{}, { idFixed: true }, { takenAppIds: ["x", "reading_log"], heldFieldIds: { a: ["f"], books: ["title", "pages"] } }];
    const read = (input: unknown, more: NormalizeContext = {}): string =>
      JSON.stringify(
        contexts.map((ctx) => {
          const made = d.normalizeDesign(input, { ...ctx, ...more });
          return [made, d.compileDesign(made.design), d.compileDesign(made.design, { wordOwners: { book: "Shelf", thing: "Things" } }).flags];
        }),
      );
    const inputs = [...odd, library()];
    assert.deepEqual(inputs.map((input) => createHash("sha256").update(read(input)).digest("hex").slice(0, 16)), WAS);
    // And given empty, the three are as good as not given.
    for (const input of inputs) {
      assert.equal(read(input, { everHeld: { things: [], fields: {}, options: {} }, resurrect: {} }), read(input), JSON.stringify(input)?.slice(0, 80));
    }
  });

  test("text is one line, trimmed, and cut where the manifest would refuse it", () => {
    const design = whole(odd[8]);
    assert.equal(design.name, "A B C D");
    assert.equal(design.description.length, 400);
    assert.equal(design.example, `say "this" and that`);
    assert.deepEqual(design.words, ["crm", "two words", "café", "x".repeat(40)], "lowercased, once each; a word that is not plain is the person's to see refused");
    const long = whole(odd[9]);
    assert.equal(long.name, "x".repeat(79), "not through the middle of a character");
    assert.deepEqual([long.things[0]!.singular.length, long.things[0]!.plural.length, long.things[0]!.fields[0]!.label.length], [60, 60, 120]);
    assert.deepEqual(long.things[0]!.fields[0]!.options!.map((o) => o.label.length), [60, 6]);
    assert.equal(long.things[0]!.id.length <= 40, true);
  });

  test("what names something that is gone is cleared, and said", () => {
    const { design, notes } = d.normalizeDesign(odd[10]);
    const books = design.things[0]!;
    assert.equal(books.calledBy, null);
    assert.equal("to" in field(design, "books", "Shelf"), false);
    assert.equal(field(design, "books", "Where").type, "text", "a kind nobody draws is a line of text, not a field that vanished");
    assert.deepEqual(design.views, [], "a view of a kind there is not, one sorted by a tick, one of a thing that is not there");
    assert.equal(notes.length, 6, notes.join(" | "));
    for (const note of notes) assert.match(note, /^[^\n]+\.$/, "each a sentence");
    assert.equal(whole({ icon: "rocket" }).icon, "box");
    for (const icon of APP_ICONS) assert.equal(whole({ icon }).icon, icon);
  });

  test("a row is not called by a tick, a choice or another row", () => {
    const base = library();
    // Nor by a long text: a long text title is exempt from the same-name
    // rule, so a second quote with the first one's words would be a new row.
    for (const [thing, by] of [["books", "read"], ["books", "genre"], ["books", "tags"], ["books", "author"], ["books", "lent_to"], ["books", "notes"]] as const) {
      const input = structuredClone(base);
      input.things.find((t) => t.plural === thing)!.calledBy = by;
      const { design, notes } = d.normalizeDesign(input);
      assert.equal(design.things.find((t) => t.id === thing)!.calledBy, null, by);
      assert.equal(notes.length, 1, by);
      assert.match(notes[0]!, /^Books cannot be called by "[^"]+": .* Choose a text field\.$/, by);
      // And then it is entries: nothing compiled says a name is needed.
      const books = (d.compileDesign(design).manifest as { collections: Array<Record<string, unknown> & { id: string }> }).collections.find((c) => c.id === "books")!;
      assert.equal("titleField" in books, false, by);
    }
    // Every other kind that is written out on one line still names a row.
    for (const by of ["title", "finished", "started", "pages"]) {
      const input = structuredClone(base);
      input.things[1]!.calledBy = by;
      assert.equal(whole(input).things[1]!.calledBy, by);
    }
    // A person typed as text is a name like any other.
    const input = structuredClone(base);
    input.things[1]!.calledBy = "editor";
    assert.equal(whole(input).things[1]!.calledBy, "editor");
  });

  test("views: an id of their params, once each, in the order they are offered, days within reason", () => {
    const design = whole(odd[11]);
    assert.deepEqual(
      design.views.map((v) => [v.id, v.days ?? null, v.flag ?? null]),
      [
        ["due_books_finished", null, null],
        ["quiet_books_sessions_when", 1, null],
        ["quiet_contacts_people_sessions_when", 3650, null],
      ],
      "a due view whose tick is not a tick stands without it",
    );
    const twice = whole(odd[12]);
    assert.deepEqual(twice.views.map((v) => [v.id, v.label]), [["recent_a_f", ""]], "the first of two that are the same view; an id sent in is not believed");
    // Only what the template reads is kept on a view.
    const stray = whole({ ...library(), views: [{ template: "all", thing: "books", date: "finished", flag: "read", from: "sessions", via: "book", days: 4 }] });
    assert.deepEqual(stray.views, [{ id: "all_books", template: "all", thing: "books", label: "" }]);
  });

  test("two views that meet on one id: the second is left out, and it is said which and why", () => {
    const input = {
      name: "Travel",
      things: [
        { singular: "trip", plural: "trips", calledBy: null, fields: [{ label: "Home start", type: "date" }] },
        { singular: "trip home", plural: "trips home", calledBy: null, fields: [{ label: "Start", type: "date" }] },
      ],
      views: [
        { template: "recent", thing: "trips", date: "home_start" },
        { template: "recent", thing: "trips_home", date: "start" },
      ],
    };
    const { design, notes } = d.normalizeDesign(input);
    assert.deepEqual(design.things.map((t) => t.id), ["trips", "trips_home"]);
    assert.deepEqual(design.views.map((v) => [v.id, v.thing]), [["recent_trips_home_start", "trips"]]);
    assert.deepEqual(notes, [`The view "Recent trips home" was left out: it and "Recent trips" are built on names that read the same once joined. Rename one of the two things, or the field, to keep both.`]);
    assert.deepEqual(d.normalizeDesign(design).notes, []);
    // By the names the person gave them, when they gave any.
    const labelled = d.normalizeDesign({ ...input, views: [{ ...input.views[0]!, label: "Latest" }, { ...input.views[1]!, label: "Coming back" }] });
    assert.match(labelled.notes[0]!, /^The view "Coming back" was left out: it and "Latest" /);
    // Doing what it says keeps both.
    const renamed = structuredClone(design);
    renamed.things[1]!.plural = "journeys home";
    const both = d.normalizeDesign({ ...renamed, views: [...design.views, { template: "recent", thing: "trips_home", date: "start" }] });
    assert.deepEqual([both.design.views.map((v) => v.id), both.notes], [["recent_trips_home_start", "recent_journeys_home_start"], []]);

    // The editor never sends the second view: it ticks what is offered, and
    // one id is offered once. So the app as compiled says which view is not
    // there and why, whether or not the first is ticked.
    assert.deepEqual(d.offeredViews(design).filter((o) => o.template === "recent").map((o) => o.thing), ["trips"]);
    const said = [
      `"Recent trips home" cannot be offered as a view: it and "Recent trips" are built on names that read the same once joined. Rename one of the two things, or the field, to have both.`,
      `"Trips home due" cannot be offered as a view: it and "Trips due" are built on names that read the same once joined. Rename one of the two things, or the field, to have both.`,
    ];
    for (const views of [design.views, []]) {
      assert.deepEqual(d.compileDesign({ ...design, views }).flags.filter((f) => f.path === "views").map((f) => f.message), said);
    }
    assert.deepEqual(d.compileDesign(both.design).flags.filter((f) => f.path === "views"), [], "renamed, nothing is left out");
    // One view set two ways is not two views, and nothing is said of it.
    assert.deepEqual(d.compileDesign(whole(library())).flags.filter((f) => f.path === "views"), []);

    // One view set two ways is one view, and there is nothing to say: 30
    // days and 60, one pointing field and the other, with a tick and without.
    const same = d.normalizeDesign({
      ...library(),
      views: [
        { template: "quiet", thing: "books", from: "sessions", via: "book", date: "when", days: 30 },
        { template: "quiet", thing: "books", from: "sessions", via: "book", date: "when", days: 60, label: "Dusty" },
        { template: "last_per", thing: "authors", from: "books", via: "author", date: "finished" },
        { template: "last_per", thing: "authors", from: "books", via: "translator", date: "finished" },
        { template: "due", thing: "books", date: "finished", flag: "read" },
        { template: "due", thing: "books", date: "finished" },
      ],
    });
    assert.deepEqual(same.design.views.map((v) => [v.id, v.days ?? v.via ?? v.flag]), [["due_books_finished", "read"], ["last_per_authors_books_finished", "author"], ["quiet_books_sessions_when", 30]]);
    assert.deepEqual(same.notes, []);
  });

  test("the wire's schema: tolerant of what is missing, strict about kinds, and the same cleaning", () => {
    assert.deepEqual(d.DesignInput.parse({}), d.emptyDesign());
    assert.equal(d.DesignInput.safeParse({ things: [{ fields: [{ label: "Where", type: "location" }] }] }).success, false);
    assert.equal(d.DesignInput.safeParse({ views: [{ template: "kanban", thing: "books" }] }).success, false);
    assert.equal(d.DesignInput.safeParse({ name: 7 }).success, false);
    // What the wire lets through is the design normalize would have made of the same thing.
    const sent = { ...library(), words: ["CRM", " reading  list "], views: [{ template: "quiet", thing: "books", from: "sessions", via: "book", date: "when", days: 7, label: " Gathering  dust " }] };
    assert.deepEqual(whole(d.DesignInput.parse(sent)), whole(sent));
    assert.equal(whole(sent).views.length, 1);
    const parsed = d.DesignInput.parse({ name: "  A \n B ", things: [{ singular: " book ", plural: "books", fields: [{ label: "l".repeat(300), type: "text" }] }] });
    assert.deepEqual([parsed.name, parsed.things[0]!.singular, parsed.things[0]!.fields[0]!.label.length, parsed.things[0]!.calledBy], ["A B", "book", 120, null]);
  });
});

describe("the views a design's fields make possible", () => {
  test("every one of them, alone, is a view the schema, the app check and the checker accept", () => {
    const base = whole(library());
    const offers = d.offeredViews(base);
    // Every thing whole: 5. By their own fields: books 2 recent, 1 due, 2 not yet; authors and thoughts a recent and a due; sessions a recent: 10.
    // The last of each and who has gone quiet, a pair each: authors←books by 2 dates, books←sessions, books←thoughts, people←books by 2, people←sessions: 14.
    // A book's translator points at an author too; it is the same view set another way, so it is not offered twice.
    assert.equal(offers.length, 5 + 10 + 14, offers.map((o) => o.id).join(" "));
    assert.equal(new Set(offers.map((o) => o.id)).size, offers.length);
    for (const template of d.TEMPLATES) assert.equal(offers.some((o) => o.template === template), true, template);
    const contacts: Manifest = AppManifest.parse({ id: "contacts", name: "Contacts", module: "contacts", collections: [peopleAtHome] });

    for (const offer of offers) {
      const { on, defaultLabel, description, ...view } = offer;
      assert.equal(on, false);
      const { design, notes } = d.normalizeDesign({ ...base, views: [view] });
      assert.deepEqual(notes, [], offer.id);
      assert.deepEqual(design.views, [view], "an offer is a view as normalize would write it");
      const compiled = d.compileDesign(design);
      const parsed = AppManifest.safeParse(compiled.manifest);
      assert.equal(parsed.success, true, `${offer.id}: ${parsed.success ? "" : parsed.error.message}`);
      const app = parsed.data!;
      assert.deepEqual(validateApp(app, [people]), [], offer.id);
      assert.deepEqual(app.views.map((v) => [v.id, v.label, v.description]), [[offer.id, defaultLabel, description]]);
      assert.match(offer.id, SLUG);
      assert.equal(defaultLabel.length <= 60 && description.length <= 160 && description.endsWith("."), true, offer.id);
      // Every name in every formula is a field that is there: the checker
      // walks them, and a formula that reads nothing fails no other way.
      const checked = checkManifest(compiled.manifest, compiled.guide, { installed: [contacts], shipped: [] });
      assert.deepEqual(checked.issues, [], offer.id);
    }
    // No two views of one design are left with one name.
    assert.equal(new Set(offers.map((o) => o.defaultLabel)).size, offers.length, offers.map((o) => o.defaultLabel).join(" | "));
  });

  test("a view in the design is offered as the design has it", () => {
    const design = whole({
      ...library(),
      views: [
        { template: "quiet", thing: "books", from: "sessions", via: "book", date: "when", days: 7, label: "Gathering dust" },
        { template: "due", thing: "books", date: "finished" },
        { template: "last_per", thing: "authors", from: "books", via: "translator", date: "finished" },
      ],
    });
    const offers = d.offeredViews(design);
    assert.deepEqual(offers.filter((o) => o.on).map((o) => o.id).sort(), ["due_books_finished", "last_per_authors_books_finished", "quiet_books_sessions_when"]);
    const quiet = offers.find((o) => o.id === "quiet_books_sessions_when")!;
    assert.deepEqual([quiet.label, quiet.days, quiet.defaultLabel], ["Gathering dust", 7, "Books with no session in 7 days"]);
    assert.match(quiet.description, /7 days/);
    // Set another way than the tick would have set it, it is still that one view.
    assert.equal("flag" in offers.find((o) => o.id === "due_books_finished")!, false);
    const translated = offers.find((o) => o.id === "last_per_authors_books_finished")!;
    assert.deepEqual([translated.via, translated.defaultLabel, translated.description], ["translator", "Authors with last book as translator", "Every author, with the day of the last book as translator."]);
    const formula = manifestOf(design).views.find((v) => v.id === "last_per_authors_books_finished")!.computed[0]!.expr;
    assert.equal(formula, "latest(filter(records.books, 'translator', record.id), 'finished')");
  });

  test("two fields that point at one thing: the view says which of them it goes by", () => {
    const league = whole({
      name: "League",
      things: [
        { singular: "team", plural: "teams", calledBy: "name", fields: [{ label: "Name", type: "text" }] },
        {
          singular: "match",
          plural: "matches",
          calledBy: null,
          fields: [
            { label: "Home team", type: "belongs_to", to: "teams" },
            { label: "Away team", type: "belongs_to", to: "teams" },
            { label: "Played on", type: "date" },
            { label: "Booked on", type: "date" },
          ],
        },
      ],
    });
    const said = (design: Design, id: string) => {
      const offer = d.offeredViews(design).find((o) => o.id === id)!;
      return [offer.via, offer.defaultLabel, offer.description];
    };
    // Still one offer for the pair; what it says is no longer the whole:
    // "Teams with no match in 30 days" listed a team that played away yesterday.
    assert.equal(d.offeredViews(league).filter((o) => o.template === "quiet" && o.date === "played_on").length, 1);
    assert.deepEqual(said(league, "last_per_teams_matches_played_on"), ["home_team", "Teams with last match as home team", "Every team, with the day of the last match as home team."]);
    assert.deepEqual(said(league, "quiet_teams_matches_played_on"), ["home_team", "Teams with no match as home team in 30 days", "Teams with no match as home team in the last 30 days, or none at all."]);
    assert.deepEqual(said(league, "last_per_teams_matches_booked_on"), ["home_team", "Teams with last match as home team by booked on", "Every team, with the day of the last match as home team by booked on."]);
    // Set to the other field, it says the other field, to the person and to the model.
    const away = whole({ ...league, views: [{ template: "quiet", thing: "teams", from: "matches", via: "away_team", date: "played_on", days: 7 }] });
    assert.deepEqual(said(away, "quiet_teams_matches_played_on"), ["away_team", "Teams with no match as away team in 7 days", "Teams with no match as away team in the last 7 days, or none at all."]);
    assert.deepEqual(manifestOf(away).views.map((v) => [v.label, v.description]), [["Teams with no match as away team in 7 days", "Teams with no match as away team in the last 7 days, or none at all."]]);
    // One field that points is the whole of it, and nothing more is said.
    const single = structuredClone(league);
    single.things[1]!.fields.splice(1, 1);
    assert.deepEqual(said(whole(single), "quiet_teams_matches_played_on"), ["home_team", "Teams with no match in 30 days", "Teams with no match in the last 30 days, or none at all."]);
  });

  test("an id is the same for the same params, short, and two long ones stay two", () => {
    const params = { template: "quiet" as const, thing: "contacts.people", from: "conversations", via: "person", date: "date" };
    assert.equal(d.viewId(params), "quiet_contacts_people_conversations_date");
    assert.equal(d.viewId({ ...params, days: 60 }), d.viewId({ ...params, days: 30 }), "30 days made 60 is the same view to the model");
    assert.equal(d.viewId({ template: "all", thing: "books", date: "finished" }), "all_books");
    const long = (tail: string) => d.viewId({ template: "last_per", thing: "a".repeat(40), from: "b".repeat(40), via: "v", date: `${"c".repeat(30)}_${tail}` });
    assert.equal(long("one").length <= 64, true);
    assert.match(long("one"), SLUG);
    assert.notEqual(long("one"), long("two"));
    assert.equal(long("one"), long("one"));
  });

  test("what a fresh design starts with: only where the fields leave no doubt", () => {
    const ids = (things: unknown[]) => d.defaultViews(whole({ name: "X", things })).map((v) => v.id);
    const entries = (fields: unknown[]) => [{ singular: "expense", plural: "expenses", calledBy: null, fields }];
    assert.deepEqual(ids(entries([{ label: "Amount", type: "number" }])), ["all_expenses"]);
    assert.deepEqual(ids(entries([{ label: "Day", type: "date" }])), ["all_expenses", "recent_expenses_day"]);
    // One date and one tick say which two a "due" view would mean, never
    // that the date is a day something falls due: it stays a tick.
    assert.deepEqual(ids(entries([{ label: "Day", type: "date" }, { label: "Paid", type: "yes_no" }])), ["all_expenses", "recent_expenses_day"]);
    assert.deepEqual(ids([{ singular: "plant", plural: "plants", calledBy: "name", fields: [{ label: "Name", type: "text" }, { label: "Last watered", type: "date" }, { label: "Needs repotting", type: "yes_no" }] }]), ["all_plants"]);
    assert.deepEqual(ids(entries([{ label: "Day", type: "date" }, { label: "Due", type: "date" }, { label: "Paid", type: "yes_no" }])), ["all_expenses"], "two days: which is meant is the person's to say");
    assert.deepEqual(ids(entries([{ label: "Day", type: "date" }, { label: "Paid", type: "yes_no" }, { label: "Sent", type: "yes_no" }])), ["all_expenses", "recent_expenses_day"]);
    // A named thing is not a log: it is listed by name, not by its date.
    assert.deepEqual(ids([{ singular: "book", plural: "books", calledBy: "title", fields: [{ label: "Title", type: "text" }, { label: "Finished", type: "date" }] }]), ["all_books"]);

    const base = whole(library());
    assert.deepEqual(
      d.defaultViews(base).map((v) => v.id),
      ["all_authors", "all_books", "all_sessions", "all_thoughts", "all_shelves", "recent_sessions_when", "recent_thoughts_day", "last_per_books_sessions_when"],
      "every thing whole first, then what is left room for; a book has two fields that point at an author and two dates, so nothing is guessed about authors",
    );
    // Never more than an app may hold.
    const many = whole({ name: "Many", things: Array.from({ length: 6 }, (_, i) => ({ singular: `log ${i}`, plural: `logs ${i}`, calledBy: null, fields: [{ label: "Day", type: "date" }] })) });
    const defaults = d.defaultViews(many);
    assert.equal(defaults.length, APP_CAPS.views);
    assert.deepEqual(defaults.slice(0, 6).map((v) => v.template), Array(6).fill("all"));
    assert.deepEqual(whole({ ...many, views: defaults }).views, defaults, "and they are views as normalize writes them");
  });
});

describe("the app a design becomes", () => {
  test("every kind of field is the manifest's kind, in the order designed", () => {
    const app = manifestOf(whole(library()));
    const books = app.collections.find((c) => c.id === "books")!;
    assert.deepEqual(
      books.fields.map((f) => [f.id, f.type]),
      [
        ["title", "text"],
        ["author", "reference"],
        ["translator", "reference"],
        ["finished", "date"],
        ["started", "datetime"],
        ["read", "boolean"],
        ["lent", "boolean"],
        ["pages", "number"],
        ["genre", "select"],
        ["tags", "multiSelect"],
        ["notes", "longText"],
        ["lent_to", "reference"],
        ["editor", "text"],
      ],
    );
    const byId = Object.fromEntries(books.fields.map((f) => [f.id, f as Record<string, unknown>]));
    assert.equal(byId.author!.collection, "authors");
    assert.equal(byId.lent_to!.collection, "contacts.people");
    assert.deepEqual(byId.tags!.options, [{ value: "science_fiction", label: "Science fiction" }, { value: "to_reread", label: "To reread" }]);
    assert.deepEqual(app.collections.find((c) => c.id === "authors")!.fields.map((f) => f.type), ["text", "date", "url", "email", "phone"]);
    assert.deepEqual([books.label, books.singular, books.plural], ["Books", "book", "books"]);
  });

  test("a named thing is titled by its name, which is then needed; an entry has no name", () => {
    const design = whole(library());
    const raw = d.compileDesign(design).manifest as { collections: Array<Record<string, unknown> & { id: string; fields: Array<Record<string, unknown>> }> };
    const of = (id: string) => raw.collections.find((c) => c.id === id)!;

    // Named: the title is the field it is called by, required whatever the tick said.
    assert.equal(of("books").titleField, "title");
    assert.equal(field(design, "books", "Title").required, false, "the design did not tick it");
    assert.equal(of("books").fields[0]!.required, true);
    // A named thing's date is a fact about it, not when it was logged.
    assert.equal(of("books").fields.some((f) => "defaultValue" in f), false);

    // Entries: no title at all. With a one-line title, adding a second row
    // that reads like an earlier one is turned into a change to the earlier
    // one (add_record), and the second "Starbucks" would never be saved.
    assert.equal("titleField" in of("sessions"), false);
    assert.deepEqual(of("sessions").fields.filter((f) => f.defaultValue === "now").map((f) => f.id), ["when"], "it happened when it was logged, unless a day is said");
    // Entries with a sentence that has to be there are titled by it: a long
    // text title is exempt from that rule, as the shipped Follow-ups is.
    assert.equal(of("thoughts").titleField, "thought");
    assert.equal(of("thoughts").fields.find((f) => f.id === "thought")!.type, "longText");
    assert.deepEqual(of("thoughts").fields.filter((f) => f.defaultValue === "now").map((f) => f.id), ["day"]);
    assert.equal("titleField" in of("shelves"), false);

    assert.equal("version" in (raw as object), false, "a new app is version 0");
    assert.deepEqual(Object.keys(raw as object), ["id", "name", "description", "icon", "uses", "collections", "views", "words", "example"]);
  });

  test("Contacts is used only by a design that points at a person in it", () => {
    const withPeople = d.compileDesign(whole(library()));
    assert.deepEqual(withPeople.uses, ["contacts"]);
    assert.deepEqual((withPeople.manifest as { uses: unknown }).uses, [{ module: "contacts", access: "readwrite", reason: "Lent to is a person in your Contacts." }]);
    const input = library();
    for (const t of input.things) for (const f of t.fields as Array<{ fromContacts?: boolean }>) delete f.fromContacts;
    const without = d.compileDesign(whole(input));
    assert.deepEqual(without.uses, []);
    assert.equal("uses" in (without.manifest as object), false);
    assert.equal(d.offeredViews(whole(input)).some((o) => o.thing === "contacts.people"), false);
  });

  test("what it is for, when the person did not say", () => {
    assert.equal(manifestOf(whole(library())).description, "Keeps your authors, books, sessions, thoughts and shelves.");
    assert.equal(manifestOf(whole({ ...library(), description: "What I read." })).description, "What I read.");
    assert.equal(manifestOf(whole({ name: "One", things: [{ singular: "book", plural: "books" }] })).description, "Keeps your books.");
    assert.equal("example" in (d.compileDesign(whole({ name: "One" })).manifest as object), false);
  });

  test("the words: what it keeps first, then the person's; what cannot be one is said, not dropped in silence", () => {
    const design = whole({ name: "Coffee", things: [{ singular: "Café", plural: "cafés" }, { singular: "Task", plural: "Tasks" }], words: ["Espresso", "task", "flat white", "3 shots"] });
    const compiled = d.compileDesign(design, { wordOwners: { task: "Tasks", espresso: "Brews", latte: "Brews" } });
    assert.deepEqual((compiled.manifest as { words: string[] }).words, ["task", "tasks", "espresso", "flat white"]);
    const said = compiled.flags.map((f) => f.message);
    assert.deepEqual(said, [
      `"café" cannot be one of the words yet: only plain letters.`,
      `"cafés" cannot be one of the words yet: only plain letters.`,
      `"3 shots" cannot be one of the words yet: only plain letters.`,
      `"task" is also a word of Tasks: you will be asked which app you mean.`,
      `"espresso" is also a word of Brews: you will be asked which app you mean.`,
      `Enio already keeps tasks somewhere else. A message that does not name this app may go there; say "in Coffee".`,
    ]);
    for (const flag of compiled.flags) assert.equal(flag.path, "words");

    // More than fit: the app's own nouns stay, and what was left out is named.
    const wordy = d.compileDesign(whole({ name: "Wordy", things: [{ singular: "book", plural: "books" }], words: Array.from({ length: 14 }, (_, i) => `word ${"abcdefghijklmnop"[i]}`) }));
    const kept = (wordy.manifest as { words: string[] }).words;
    assert.deepEqual([kept.length, kept.slice(0, 2)], [APP_CAPS.words, ["book", "books"]]);
    assert.equal(wordy.flags.length, 1);
    assert.match(wordy.flags[0]!.message, /^Only 12 words fit, so "word k", "word l", "word m" and "word n" were left out\.$/);

    // Every noun another agent's work goes by is in the list, and Contacts is not told it keeps contacts.
    for (const noun of ["todo", "todos", "task", "tasks", "calendar", "event", "events", "appointment", "appointments", "reminder", "reminders", "note", "notes", "email", "emails", "mail", "contact", "contacts"]) {
      assert.equal(typeof d.HOMED_NOUNS[noun], "string", noun);
    }
    const notes = d.compileDesign(whole({ name: "Jottings", things: [{ singular: "note", plural: "notes" }], words: ["contact"] }));
    assert.deepEqual(notes.flags.map((f) => f.message.split(".")[0]), ["Enio already keeps notes somewhere else", "Enio already keeps contacts somewhere else"], "one line for a noun and its plural");
    const contacts = d.compileDesign(whole({ id: "contacts", name: "Contacts", things: [{ singular: "contact", plural: "contacts" }] }, { idFixed: true }));
    assert.deepEqual(contacts.flags, []);
  });

  test("a thing, a field or a word named what every object has is only a name", () => {
    // heldFieldIds, wordOwners and HOMED_NOUNS are looked up by what a
    // person typed, and a plain object answers "constructor" with a function.
    // A thing is under that id only in an app made before ids stepped past
    // it (the next test), so it arrives pinned here, as that app's does.
    const input = { id: "build", name: "Build", things: [{ id: "constructor", singular: "constructor", plural: "constructor", calledBy: null, fields: [{ id: "constructor", label: "Constructor", type: "text" }] }], words: ["constructor"], example: "add a constructor" };
    const pins = { app: "build", things: { constructor: { fields: { constructor: { options: [] } } } } };
    let design = d.emptyDesign();
    assert.doesNotThrow(() => {
      design = whole(input, { pins, heldFieldIds: {}, everHeld: { things: [], fields: {}, options: {} }, resurrect: {}, takenAppIds: [] });
    });
    assert.deepEqual([design.things[0]!.id, design.things[0]!.fields.map((f) => f.id)], ["constructor", ["constructor"]]);
    const compiled = d.compileDesign(design, { wordOwners: {} });
    assert.deepEqual(compiled.flags, [], "no word of an app called function Object()");
    const app = AppManifest.parse(compiled.manifest);
    assert.deepEqual(app.words, ["constructor"]);
    // Held and owned for real, it is still read as held and owned.
    const more = { ...input, things: [{ ...input.things[0]!, fields: [...input.things[0]!.fields, { id: "", label: "Notes", type: "text" }] }] };
    assert.deepEqual(whole(more, { pins, heldFieldIds: { constructor: ["notes"] } }).things[0]!.fields.map((f) => f.id), ["constructor", "notes_2"]);
    assert.deepEqual(d.compileDesign(design, { wordOwners: { constructor: "Builders" } }).flags.map((f) => f.message), [`"constructor" is also a word of Builders: you will be asked which app you mean.`]);
  });

  test("an id is never made that every object answers to: Constructor is constructor_2", () => {
    // A row is a plain object. With nothing under a field whose id is
    // `constructor` it answers with a function, and a person was shown
    // "function Object() { [native code] }" where the value goes.
    const things = (ids: boolean) => [
      {
        ...(ids ? { id: "constructor" } : {}),
        singular: "constructor",
        plural: "constructor",
        calledBy: null,
        fields: [
          { ...(ids ? { id: "constructor" } : {}), label: "Constructor", type: "text" },
          { ...(ids ? { id: "role" } : {}), label: "Role", type: "choice", options: [{ value: ids ? "constructor" : "", label: "Constructor" }, { value: ids ? "driver" : "", label: "Driver" }] },
        ],
      },
    ];
    const input = { name: "Build", things: things(false), example: "add a constructor" };
    const ids = (design: Design) => [design.things[0]!.id, design.things[0]!.fields.map((f) => f.id), design.things[0]!.fields[1]!.options!.map((o) => o.value)];
    const stepped = ["constructor_2", ["constructor_2", "role"], ["constructor_2", "driver"]];
    const first = whole(input);
    assert.deepEqual(ids(first), stepped);
    // The same on the next save and the one after: a second step would move
    // every value a row had been given in between.
    assert.deepEqual(ids(whole(first)), stepped);
    assert.deepEqual(ids(whole(whole(first))), stepped);
    const made = AppManifest.parse(d.compileDesign(first).manifest);
    const collection = made.collections[0]!;
    const role = collection.fields[1]!;
    const given = [collection.id, ...collection.fields.map((f) => f.id), ...(role.type === "select" ? role.options.map((o) => o.value) : [])];
    assert.deepEqual(given, ["constructor_2", "constructor_2", "role", "constructor_2", "driver"]);
    for (const id of given) assert.equal(id in {}, false, id);
    // Arriving with the name is not a reason to keep it, in a draft or with
    // every id held as it was sent: anybody can send an id.
    const sent = { ...input, id: "build", things: things(true) };
    assert.deepEqual(ids(whole(sent)), stepped);
    assert.deepEqual(ids(whole(sent, { idFixed: true })), stepped);
    // Pinned, it is an app made before this, and its rows are under it.
    const pins = { app: "build", things: { constructor: { fields: { constructor: { options: [] }, role: { options: ["constructor", "driver"] } } } } };
    assert.deepEqual(ids(whole(sent, { pins })), ["constructor", ["constructor", "role"], ["constructor", "driver"]]);
  });

  test("the guide fits whole, however much the app keeps", () => {
    const things = Array.from({ length: APP_CAPS.collections }, (_, t) => ({
      singular: `kind of record number ${t}`,
      plural: `kinds of record number ${t}`,
      calledBy: t % 2 === 0 ? null : "the_name_of_field_0_which_is_a_long_one",
      fields: Array.from({ length: APP_CAPS.fields }, (_, f) => ({ label: `The name of field ${f} which is a long one`, type: "text", required: true })),
    }));
    const big = whole({ name: "An app with a great deal in it", things, example: "log something" });
    assert.deepEqual([big.things.length, big.things[5]!.fields.length], [6, 16]);
    const { guide, skill, manifest } = d.compileDesign(big);
    assert.equal(guide.length <= 700, true, String(guide.length));
    assert.equal(AppManifest.safeParse(manifest).success, true);
    // Lines are left off whole, never cut: every line that is there ends where a sentence ends.
    for (const line of guide.split("\n").filter(Boolean)) assert.match(line, /\.$/, line);
    assert.match(guide, /^An app with a great deal in it keeps kinds of record number 0, /);
    assert.match(guide, /Nothing is saved until the user saves the form\.$/);
    // The loader reads it as it reads any app's SKILL.md.
    const read = parseSkill(skill, scratch, "x");
    assert.deepEqual([read.name, read.body], ["an-app-with-a-great-deal-in-it", guide]);

    // And at the far end: names as long as they may be still leave a guide.
    const widest = d.compileDesign(whole({ name: "N".repeat(80), things: Array.from({ length: 6 }, (_, t) => ({ singular: `${t}`.repeat(60), plural: `${t}p`.repeat(30), fields: [{ label: "L".repeat(120), type: "text", required: true }] })) }));
    assert.equal(widest.guide.length > 0 && widest.guide.length <= 700, true);
    for (const line of widest.guide.split("\n").filter(Boolean)) assert.match(line, /\.$/);
  });

  test("the guide says the limits and shows no call", () => {
    const { guide } = d.compileDesign(whole(library()));
    assert.equal(
      guide,
      [
        "Reading log keeps authors, books, sessions, thoughts and shelves. One row is one author, one book, one session, one thought or one shelf.",
        "",
        "An author needs Name.",
        "A book needs Title.",
        "Each session is its own row, even when it looks like an earlier one.",
        "A thought needs Thought. Each thought is its own row, even when it looks like an earlier one.",
        "Each shelf is its own row, even when it looks like an earlier one.",
        "",
        "Fill in only what the user said. Nothing is saved until the user saves the form.",
      ].join("\n"),
    );
    // A guide that showed the call got the example back as the call (CLAUDE.md).
    assert.doesNotMatch(guide, /add_record|change_record|show_view|find_records|[{}]/);
    assert.equal(d.compileDesign(d.emptyDesign()).guide.length > 0, true);
  });
});

/* ───────────────────────────────────────────── run, against real rows ── */

const apps = m.appsDir();
const loaded = (id: string) => {
  const found = m.appById(id);
  assert.ok(found, `${id} is loaded`);
  return found;
};
/** A compiled design, written where an added app lives, and read back by the loader. */
function addBuilt(design: Design) {
  const compiled = d.compileDesign(design);
  const dir = join(apps, design.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "app.json"), JSON.stringify(compiled.manifest, null, 2));
  writeFileSync(join(dir, "SKILL.md"), compiled.skill);
  m.forgetLoadedApps();
  assert.deepEqual(m.loadApps().problems, [], "the loader takes it whole");
  const app = loaded(design.id);
  // The two rules this file writes out again instead of importing: the
  // loader has just read the words and the guide by its own.
  assert.deepEqual(app.manifest.words, (compiled.manifest as { words: string[] }).words);
  assert.equal(app.guide, compiled.guide);
  return app;
}
let tick = 0;
/** A row added the way a saved form adds it, by the labels a person reads,
 *  each a second after the last so that rows with nothing to order them by
 *  come out in the order they went in. */
function add(appId: string, ref: string, values: Record<string, unknown>) {
  const app = loaded(appId);
  const checked = r.checkValues(app, ref, values, { whole: true, now: NOW });
  assert.deepEqual([checked.problems, checked.unresolved], [[], []], JSON.stringify(values));
  const written = r.createRow(app, ref, checked.data, new Date(NOW.getTime() + ++tick * 1000));
  assert.ok(written.ok);
  return written.row;
}

describe("Follow-ups, built from a design, is the Follow-ups that ships", () => {
  const design = whole({
    name: "Followups built",
    icon: "messages-square",
    things: [
      {
        singular: "conversation",
        plural: "conversations",
        calledBy: null,
        fields: [
          { label: "Person", type: "person", fromContacts: true, required: true },
          { label: "Date", type: "date" },
          { label: "Kind", type: "choice", options: [{ label: "Call" }, { label: "Meeting" }, { label: "Email" }, { label: "Message" }] },
          { label: "Summary", type: "long_text", required: true },
          { label: "Next step", type: "text" },
          { label: "Follow up on", type: "date" },
          { label: "Followed up", type: "yes_no" },
        ],
      },
    ],
    views: [
      { template: "recent", thing: "conversations", date: "date" },
      { template: "due", thing: "conversations", date: "follow_up_on", flag: "followed_up" },
      { template: "quiet", thing: "contacts.people", from: "conversations", via: "person", date: "date", days: 30 },
      { template: "last_per", thing: "contacts.people", from: "conversations", via: "person", date: "date" },
    ],
    example: "I talked to Ana today about the quote",
  });

  // 28 November 2026. Thirty days back is 29 October: the edge of "a month".
  const PEOPLE = ["Ana Clair", "Ana Souza", "Tom Reed", "Edge Case", "Old Timer", "Dee Fault", "Nina Never", "Zed Never"];
  const CONVERSATIONS: Array<Record<string, unknown>> = [
    { Person: "Tom Reed", Date: "2026-10-01", Kind: "Call", Summary: "Pricing" },
    { Person: "Ana Clair", Date: "2026-11-25", Summary: "The quote", "Next step": "Send it", "Follow up on": "2026-11-27" },
    { Person: "Ana Souza", Date: "2026-11-20", Summary: "Later", "Follow up on": "2026-12-05" },
    { Person: "Ana Souza", Date: "2026-11-21", Kind: "Meeting", Summary: "Closed", "Follow up on": "2026-11-22", "Followed up": true },
    { Person: "Edge Case", Date: "2026-10-29", Summary: "Thirty days ago" },
    { Person: "Old Timer", Date: "2026-10-28", Summary: "Thirty-one days ago", "Follow up on": "2026-11-28" },
    { Person: "Dee Fault", Summary: "No day said" },
    { Person: "Tom Reed", Date: "2026-09-15", Kind: "Email", Summary: "Before the last", "Follow up on": "2026-09-20" },
  ];

  test("the design is the shipped app's, field for field", () => {
    assert.deepEqual(m.installApp("followups"), { ok: true, added: ["contacts", "followups"] });
    assert.equal(design.id, "followups_built");
    const built = addBuilt(design);
    const shipped = loaded("followups");
    const mine = built.manifest.collections[0]!;
    const theirs = shipped.manifest.collections[0]!;
    assert.deepEqual(mine.fields.map((f) => [f.label, f.type]), theirs.fields.map((f) => [f.label, f.type]));
    assert.deepEqual(mine.fields.map((f) => f.id), ["person", "date", "kind", "summary", "next_step", "follow_up_on", "followed_up"]);
    assert.deepEqual([mine.singular, mine.plural, mine.label, mine.titleField], [theirs.singular, theirs.plural, theirs.label, "summary"]);
    assert.equal(theirs.titleField, "summary", "the shipped app's entries are titled by their required long text too");
    const options = (c: typeof mine) => (c.fields.find((f) => f.label === "Kind") as { options: unknown }).options;
    assert.deepEqual(options(mine), options(theirs));
    assert.deepEqual(built.manifest.uses.map((u) => [u.module, u.access]), shipped.manifest.uses.map((u) => [u.module, u.access]));
    // The formulas, with the two names that differ put back.
    const asShipped = (text: string | undefined) => text?.replaceAll("followed_up", "done").replaceAll("conversations", "interactions").replaceAll("last_date", "last_spoke");
    const view = (app: typeof built, id: string) => app.manifest.views.find((v) => v.id === id)!;
    assert.equal(asShipped(view(built, "due_conversations_follow_up_on").keep), view(shipped, "due").keep);
    assert.equal(asShipped(view(built, "quiet_contacts_people_conversations_date").keep), view(shipped, "quiet").keep);
    assert.equal(asShipped(view(built, "quiet_contacts_people_conversations_date").computed[0]!.expr), view(shipped, "quiet").computed[0]!.expr);
    assert.equal(asShipped(view(built, "last_per_contacts_people_conversations_date").computed[0]!.expr), view(shipped, "people").computed[0]!.expr);
    assert.deepEqual(view(built, "last_per_contacts_people_conversations_date").columns, ["name", "company", "email", "last_date"]);
    assert.deepEqual(view(built, "quiet_contacts_people_conversations_date").columns, ["name", "company", "last_date"]);
  });

  test("given the same rows, its four views list the same rows in the same order", () => {
    add("contacts", "people", { name: PEOPLE[0], company: "Acme", email: "ana@acme.example" });
    for (const name of PEOPLE.slice(1)) add("contacts", "people", { name });
    for (const values of CONVERSATIONS) {
      add("followups", "interactions", values);
      add("followups_built", "conversations", values);
    }
    const shipped = loaded("followups");
    const built = loaded("followups_built");
    const run = (app: typeof shipped, id: string) => r.runQuery(app, app.views.find((v) => v.id === id)!, {}, NOW);
    /** A row's cells by what a person reads at the top of the column. */
    const byLabel = (table: ReturnType<typeof run>) => table.rows.map((row) => Object.fromEntries(table.columns.map((c) => [c.label, row.cells[c.id]])));
    const shared = (a: Array<Record<string, unknown>>, b: Array<Record<string, unknown>>) => {
      const labels = Object.keys(a[0] ?? {}).filter((label) => label in (b[0] ?? {}));
      assert.equal(labels.length >= 2, true, "the two tables have columns in common to compare");
      const pick = (rows: Array<Record<string, unknown>>) => rows.map((row) => Object.fromEntries(labels.map((l) => [l, row[l]])));
      assert.deepEqual(pick(a), pick(b));
    };

    // A conversation is a different row in each app. What it is, is what
    // was said: both title a row by its summary.
    const theirRecent = run(shipped, "recent");
    const myRecent = run(built, "recent_conversations_date");
    assert.deepEqual(myRecent.rows.map((row) => row.title), theirRecent.rows.map((row) => row.title));
    assert.deepEqual(
      myRecent.rows.map((row) => row.title),
      ["No day said", "The quote", "Closed", "Later", "Thirty days ago", "Thirty-one days ago", "Pricing", "Before the last"],
      "newest first, and one with no day said is today's",
    );
    assert.equal(myRecent.total, theirRecent.total);
    shared(byLabel(myRecent), byLabel(theirRecent));
    assert.match(String(myRecent.rows[0]!.cells.date), /2026-11-28/);

    const theirDue = run(shipped, "due");
    const myDue = run(built, "due_conversations_follow_up_on");
    assert.deepEqual(myDue.rows.map((row) => row.title), theirDue.rows.map((row) => row.title));
    assert.deepEqual(myDue.rows.map((row) => row.title), ["Before the last", "The quote", "Thirty-one days ago"], "not the one ticked, not the one for next week, not the ones with no day; today's is due");
    assert.equal(myDue.total, theirDue.total);
    shared(byLabel(myDue), byLabel(theirDue));

    // People are the same rows for both apps: Contacts' own.
    const theirQuiet = run(shipped, "quiet");
    const myQuiet = run(built, "quiet_contacts_people_conversations_date");
    assert.deepEqual(myQuiet.rows.map((row) => row.id), theirQuiet.rows.map((row) => row.id));
    assert.deepEqual(myQuiet.rows.map((row) => row.cells.last_date), theirQuiet.rows.map((row) => row.cells.last_spoke));
    assert.deepEqual(myQuiet.rows.map((row) => row.title), ["Tom Reed", "Old Timer", "Nina Never", "Zed Never"], "31 days is quiet and 30 is not; never spoken to is, and comes last");
    assert.equal(myQuiet.total, theirQuiet.total);

    const theirPeople = run(shipped, "people");
    const myPeople = run(built, "last_per_contacts_people_conversations_date");
    assert.deepEqual(myPeople.rows.map((row) => row.id), theirPeople.rows.map((row) => row.id));
    assert.deepEqual(myPeople.rows.map((row) => row.cells.last_date), theirPeople.rows.map((row) => row.cells.last_spoke));
    assert.deepEqual(myPeople.rows.map((row) => row.title), [...PEOPLE].sort());
    assert.deepEqual(
      myPeople.rows.map((row) => String(row.cells.last_date).replace(/^\S+ (\S+).*$/, "$1")),
      ["2026-11-25", "2026-11-21", "2026-11-28", "2026-10-29", "", "2026-10-28", "2026-10-01", ""],
      "the last of each, by name",
    );
    shared(byLabel(myPeople), byLabel(theirPeople));

    // And the tick moves a row out of what is due in the built one as in the shipped one.
    const quote = (app: typeof shipped, ref: string) => r.listRows(app, ref).find((row) => row.data.summary === "The quote")!;
    assert.ok(r.updateRow(shipped, "interactions", quote(shipped, "interactions").id, { done: true }, NOW).ok);
    assert.ok(r.updateRow(built, "conversations", quote(built, "conversations").id, { followed_up: true }, NOW).ok);
    assert.deepEqual(run(built, "due_conversations_follow_up_on").rows.map((row) => row.title), run(shipped, "due").rows.map((row) => row.title));
    assert.deepEqual(run(built, "due_conversations_follow_up_on").rows.map((row) => row.title), ["Before the last", "Thirty-one days ago"]);
  });

  test("a different number of days is a different month", () => {
    const built = loaded("followups_built");
    const quietAt = (days: number) => {
      const edited = whole({ ...design, views: design.views.map((v) => (v.template === "quiet" ? { ...v, days } : v)) }, { idFixed: true });
      const view = manifestOf(edited).views.find((v) => v.id.startsWith("quiet_"))!;
      return r.runQuery(built, view, {}, NOW).rows.map((row) => row.title);
    };
    assert.deepEqual(quietAt(29), ["Tom Reed", "Old Timer", "Edge Case", "Nina Never", "Zed Never"]);
    assert.deepEqual(quietAt(31), ["Tom Reed", "Nina Never", "Zed Never"]);
    assert.deepEqual(quietAt(3650), ["Nina Never", "Zed Never"]);
  });
});

describe("things of the design that point at each other, run", () => {
  const design = whole({
    ...library(),
    name: "Reading",
    views: [
      { template: "all", thing: "authors" },
      { template: "all", thing: "sessions" },
      { template: "not_yet", thing: "books", flag: "read" },
      { template: "due", thing: "books", date: "finished", flag: "read" },
      { template: "recent", thing: "sessions", date: "when" },
      { template: "last_per", thing: "authors", from: "books", via: "author", date: "finished" },
      { template: "last_per", thing: "books", from: "sessions", via: "book", date: "when" },
      { template: "quiet", thing: "books", from: "sessions", via: "book", date: "when", days: 7 },
    ],
  });

  test("each template answers what its line says it answers", () => {
    assert.equal(design.views.length, 8);
    if (!m.appById("contacts")) assert.ok(m.installApp("contacts").ok);
    const app = addBuilt(design);
    for (const name of ["Ursula Le Guin", "Stanislaw Lem", "Nobody Read"]) add("reading", "authors", { Name: name });
    add("reading", "books", { Title: "Solaris", Author: "Stanislaw Lem", Finished: "2026-11-01", Read: true });
    add("reading", "books", { Title: "The Dispossessed", Author: "Ursula Le Guin", Translator: "Stanislaw Lem", Finished: "2026-11-20", Read: true });
    add("reading", "books", { Title: "The Lathe of Heaven", Author: "Ursula Le Guin" });
    add("reading", "books", { Title: "Fiasco", Author: "Stanislaw Lem", Finished: "2026-12-05" });
    add("reading", "books", { Title: "His Master's Voice", Author: "Stanislaw Lem", Finished: "2026-11-10" });
    add("reading", "sessions", { Book: "Solaris", When: "2026-10-01 07:00", Minutes: 20 });
    add("reading", "sessions", { Book: "The Lathe of Heaven", When: "2026-11-10 08:00", Minutes: 45 });
    add("reading", "sessions", { Book: "Solaris", When: "2026-11-27 21:00", Minutes: 30 });
    const logged = add("reading", "sessions", { Book: "Fiasco", Minutes: 5 });
    assert.equal(logged.data.when, "2026-11-28 14:30", "an entry with no time said happened now");

    const run = (id: string) => r.runQuery(app, app.views.find((v) => v.id === id)!, {}, NOW);
    const titles = (id: string) => run(id).rows.map((row) => row.title);
    const column = (id: string, col: string) => run(id).rows.map((row) => String(row.cells[col]).replace(/^\S+ (\S+).*$/, "$1"));

    assert.deepEqual(titles("all_authors"), ["Nobody Read", "Stanislaw Lem", "Ursula Le Guin"], "named things by name");
    assert.equal(run("all_sessions").total, 4);
    assert.deepEqual(titles("not_yet_books_read"), ["The Lathe of Heaven", "Fiasco", "His Master's Voice"]);
    assert.deepEqual(titles("due_books_finished"), ["His Master's Voice"], "not one that is read, not one for next week, not one with no day");
    assert.deepEqual(run("recent_sessions_when").rows.map((row) => row.cells.book), ["Fiasco", "Solaris", "The Lathe of Heaven", "Solaris"]);

    // The last of each, by the field that points: an author's books, not the ones they translated.
    assert.deepEqual(titles("last_per_authors_books_finished"), ["Nobody Read", "Stanislaw Lem", "Ursula Le Guin"]);
    assert.deepEqual(column("last_per_authors_books_finished", "last_finished"), ["", "2026-12-05", "2026-11-20"]);
    assert.deepEqual(titles("last_per_books_sessions_when"), ["Fiasco", "His Master's Voice", "Solaris", "The Dispossessed", "The Lathe of Heaven"]);
    assert.deepEqual(column("last_per_books_sessions_when", "last_when"), ["2026-11-28", "", "2026-11-27", "", "2026-11-10"]);
    // Gone quiet: nothing in a week, oldest first, and never at all last.
    assert.deepEqual(titles("quiet_books_sessions_when"), ["The Lathe of Heaven", "The Dispossessed", "His Master's Voice"]);
    // A row is shown by what it points at, never by an id.
    for (const view of app.views) {
      for (const row of run(view.id).rows) assert.doesNotMatch(Object.values(row.cells).join(" "), /[0-9a-f]{8}-[0-9a-f]{4}-/, view.id);
    }
  });

  test("a view the person named keeps the name, and the model is told what it shows", () => {
    const named = whole({ ...design, views: design.views.map((v) => (v.template === "quiet" ? { ...v, label: "Gathering dust" } : v)) }, { idFixed: true });
    const views = manifestOf(named).views;
    assert.deepEqual(
      views.map((v) => [v.id, v.label, v.description]),
      [
        ["all_authors", "All authors", "Every author, by name."],
        ["all_sessions", "All sessions", "Every session, in the order they were added."],
        ["due_books_finished", "Books due", "Books whose finished has come or passed and are not read."],
        ["not_yet_books_read", "Books not read", "Books that are not read yet."],
        ["recent_sessions_when", "Recent sessions", "The newest sessions first, by when."],
        ["last_per_authors_books_finished", "Authors with last book as author", "Every author, with the day of the last book as author."],
        ["last_per_books_sessions_when", "Books with last session", "Every book, with the day of the last session."],
        ["quiet_books_sessions_when", "Gathering dust", "Books with no session in the last 7 days, or none at all."],
      ],
    );
  });
});

describe("a tick is never needed", () => {
  const design = whole({
    name: "Spending",
    things: [
      {
        singular: "expense",
        plural: "expenses",
        calledBy: null,
        fields: [
          { label: "Shop", type: "text", required: true },
          { label: "Amount", type: "number" },
          { label: "Paid", type: "yes_no", required: true },
        ],
      },
    ],
    example: "I spent 6 at Starbucks",
  });

  test("ticked as needed, it is not: the design, the manifest and the guide agree", () => {
    assert.equal(field(design, "expenses", "Paid").required, false);
    assert.equal(field(design, "expenses", "Shop").required, true);
    const compiled = d.compileDesign(design);
    const fields = (compiled.manifest as { collections: Array<{ fields: Array<Record<string, unknown>> }> }).collections[0]!.fields;
    assert.deepEqual(fields.map((f) => [f.id, f.type, f.required ?? false]), [["shop", "text", true], ["amount", "number", false], ["paid", "boolean", false]]);
    assert.match(compiled.guide, /An expense needs Shop\.\s/);
    assert.doesNotMatch(compiled.guide, /Paid/);
    assert.deepEqual(d.normalizeDesign(design).design, design);
  });

  test("a row that says nothing of the tick is whole, and its no is a no", () => {
    // Needed, "spent 6 at Starbucks" ended on "Still needed before it can
    // be saved: Paid", and the card's Save stayed off until the box was
    // ticked and unticked.
    const app = addBuilt(design);
    const row = add("spending", "expenses", { Shop: "Starbucks", Amount: 6 });
    assert.notEqual(row.data.paid, true);
    assert.deepEqual(r.checkValues(app, "expenses", { Shop: "Bakery", Paid: false }, { whole: true, now: NOW }).problems, []);
  });
});
