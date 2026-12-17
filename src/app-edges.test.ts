import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Rows, waiting forms and earlier forms in a thread, at the moment an app's
 * definition changes under them.
 *
 * What breaks quietly here: the first edit of a row writing it back
 * without what it held under a removed field, so Put back returns an empty
 * column and Undo has nothing to go back to; a row that can no longer be
 * edited at all, because one value in it is no longer one the app takes; a
 * removed value shown to the model or put on a card to be posted back; a
 * count of what rows hold that misses what is no longer a field; a form
 * put away with a row written, or put away twice; an earlier form the
 * keeper can no longer read left saying "not saved yet" with its "You
 * saved…" taken away; a thread that read one way yesterday reading another
 * way today with no app changed; and names in a message looked up against
 * what rows used to be called.
 *
 * A change to a definition is made here the way Approve leaves it: a new
 * app.json in the same folder, the rows' file not touched. There is no
 * model; the tools are called as a script would call them.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-app-edges-"));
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
const t = await import("./tools/records.js");
after(() => {
  t.setRecordScope(null);
  t.setFormerLabels(null);
  r.closeAppData();
  x.closeIndex();
  rmSync(scratch, { recursive: true, force: true });
});

const NOW = new Date(2026, 10, 28, 14, 30);

type FieldDef = { id: string; label: string; type: string; options?: Array<{ value: string; label: string }> } & Record<string, unknown>;
type ThingDef = { id: string; fields: FieldDef[] } & Record<string, unknown>;
type AppDef = { id: string; collections: ThingDef[]; views?: unknown[] } & Record<string, unknown>;

/** The app these are about, as it is before anything about it is changed. */
const reading = (): AppDef => ({
  id: "reading",
  name: "Reading",
  description: "What I read, and who has it.",
  icon: "box",
  version: 1,
  collections: [
    {
      id: "books",
      label: "Books",
      singular: "book",
      plural: "books",
      titleField: "title",
      fields: [
        { id: "title", label: "Title", type: "text", required: true },
        { id: "pages", label: "Pages", type: "number" },
        {
          id: "status",
          label: "Status",
          type: "select",
          options: [
            { value: "reading", label: "Reading" },
            { value: "done", label: "Done" },
            { value: "lent", label: "Lent" },
          ],
        },
        {
          id: "tags",
          label: "Tags",
          type: "multiSelect",
          options: [
            { value: "fiction", label: "Fiction" },
            { value: "travel", label: "Travel" },
          ],
        },
        { id: "lent_to", label: "Lent to", type: "reference", collection: "friends" },
        { id: "owned", label: "Owned", type: "boolean" },
        { id: "notes", label: "Notes", type: "longText" },
      ],
    },
    { id: "friends", label: "Friends", singular: "friend", plural: "friends", titleField: "name", fields: [{ id: "name", label: "Name", type: "text", required: true }] },
  ],
});

function write(def: AppDef): void {
  const dir = join(m.appsDir(), def.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "app.json"), JSON.stringify(def));
  m.forgetLoadedApps();
  assert.deepEqual(m.loadApps().problems, []);
}
/** The app from nothing: no rows, no forms, the definition it starts with. */
function fresh(): void {
  t.setRecordScope(null);
  r.closeAppData();
  rmSync(join(m.appsDir(), "reading"), { recursive: true, force: true });
  write(reading());
}
/** A change to the definition as Approve leaves it: a new app.json beside
 *  the same rows. */
function redefine(...changes: Array<(def: AppDef) => void>): void {
  const next = reading();
  for (const change of changes) change(next);
  write(next);
}
const books = (def: AppDef): ThingDef => def.collections.find((c) => c.id === "books")!;
const fieldOf = (def: AppDef, id: string): FieldDef => books(def).fields.find((f) => f.id === id)!;
const without =
  (id: string) =>
  (def: AppDef): void => {
    books(def).fields = books(def).fields.filter((f) => f.id !== id);
  };
const withoutChoice =
  (field: string, value: string) =>
  (def: AppDef): void => {
    fieldOf(def, field).options = fieldOf(def, field).options!.filter((o) => o.value !== value);
  };
const relabel =
  (id: string, label: string) =>
  (def: AppDef): void => {
    fieldOf(def, id).label = label;
  };

const app = () => m.appById("reading")!;
const stored = (ref: string, id: string): Record<string, unknown> => r.getRow(app(), ref, id)!.data;
/** A row added the way a saved form adds it: checked first, then written. */
function add(ref: string, values: Record<string, unknown>) {
  const checked = r.checkValues(app(), ref, values, { whole: true, now: NOW });
  assert.deepEqual([checked.problems, checked.unresolved], [[], []], JSON.stringify(values));
  const written = r.createRow(app(), ref, checked.data, NOW);
  assert.ok(written.ok);
  return written.row;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Out = { text: string; widget?: any; final?: unknown };
/** A tool called as the keeper calls it. With no request on the scope the
 *  values are taken as given: what a form may hold of what was said is
 *  another file's test (app-said.test.ts). */
const call = async (name: string, args: Record<string, unknown>): Promise<Out> => {
  t.setRecordScope({ app: app(), sessionId: "s-edges", request: null, open: null });
  const out = await t.buildRecordTools().find((tool) => tool.name === name)!.run(args);
  t.setRecordScope(null);
  return typeof out === "string" ? { text: out } : (out as Out);
};

describe("a field taken out of an app leaves its values in the rows", () => {
  test("a row is read whole; the copy that leaves is cut to the fields there are", () => {
    fresh();
    const dune = add("books", { title: "Dune", pages: 412, status: "reading", notes: "A desert." });
    add("books", { title: "Emma", pages: 474 });
    add("books", { title: "Ulysses", pages: 730 });
    redefine(without("pages"));

    assert.equal(stored("books", dune.id).pages, 412);
    assert.deepEqual(r.listRows(app(), "books").map((row) => row.data.pages).sort(), [412, 474, 730]);
    const now = m.collectionOf(app(), "books")!;
    const out = r.currentValues(now, stored("books", dune.id));
    assert.deepEqual(out, { title: "Dune", status: "reading", notes: "A desert." });
    // Only what the row holds: a field with nothing in it is not a key.
    assert.deepEqual(Object.keys(out).sort(), ["notes", "status", "title"]);
    assert.deepEqual(stored("books", dune.id), { title: "Dune", pages: 412, status: "reading", notes: "A desert." }, "and cutting the copy did not cut the row");
  });

  test("changing another field of such a row keeps what it held, and the change can be undone to it", () => {
    fresh();
    const dune = add("books", { title: "Dune", pages: 412, notes: "A desert." });
    redefine(without("pages"));

    const checked = r.checkValues(app(), "books", { notes: "Arrakis." }, { whole: false, now: NOW });
    assert.deepEqual(checked.problems, []);
    const written = r.updateRow(app(), "books", dune.id, checked.data, NOW);
    assert.ok(written.ok);
    assert.deepEqual(written.row.data, { title: "Dune", pages: 412, notes: "Arrakis." });
    assert.deepEqual(stored("books", dune.id), { title: "Dune", pages: 412, notes: "Arrakis." });

    // The row as it was is what was logged, the removed value with it.
    assert.ok(r.undoLast(app(), r.lastChange(app())!.seq).ok);
    assert.deepEqual(stored("books", dune.id), { title: "Dune", pages: 412, notes: "A desert." });
  });

  test("row Undo goes back to a version that held a value, though it is no field's now", () => {
    fresh();
    const emma = add("books", { title: "Emma", pages: 474 });
    assert.ok(r.updateRow(app(), "books", emma.id, { pages: 480 }, NOW).ok);
    redefine(without("pages"));

    const last = r.lastChange(app())!;
    assert.equal(last.kind, "changed");
    assert.ok(r.undoLast(app(), last.seq).ok);
    assert.equal(stored("books", emma.id).pages, 474);

    // And a row removed after the field went comes back with all it had.
    assert.ok(r.deleteRow(app(), "books", emma.id, NOW).ok);
    assert.equal(r.getRow(app(), "books", emma.id), null);
    assert.ok(r.undoLast(app(), r.lastChange(app())!.seq).ok);
    assert.deepEqual(stored("books", emma.id), { title: "Emma", pages: 474 });
  });
});

describe("a row posted back whole is held to what changed in it", () => {
  /** A book holding three things the app will no longer take: a value
   *  under a removed field, a choice taken off its list, a friend who is
   *  gone. */
  function stale() {
    fresh();
    const ana = add("friends", { name: "Ana" });
    const dune = add("books", { title: "Dune", pages: 412, status: "lent", tags: ["fiction", "travel"], lent_to: "Ana", notes: "A desert." });
    assert.ok(r.deleteRow(app(), "friends", ana.id, NOW).ok);
    redefine(without("pages"), withoutChoice("status", "lent"));
    return { dune, was: stored("books", dune.id) };
  }

  test("what is posted back as it is stored is passed over; without the stored row each is refused", () => {
    const { dune, was } = stale();
    const posted = { ...was, notes: "Arrakis." };

    const bare = r.checkValues(app(), "books", posted, { whole: false, now: NOW });
    assert.match(bare.problems.join(" "), /Books has no field "pages"/);
    assert.match(bare.problems.join(" "), /Status is one of: reading, done\. "lent" is not\./);
    assert.deepEqual(bare.unresolved.map((u) => u.field), ["lent_to"]);

    const held = r.checkValues(app(), "books", posted, { whole: false, now: NOW, stored: was });
    assert.deepEqual([held.problems, held.unresolved, held.data], [[], [], { notes: "Arrakis." }], "only the change is left to write");
    const written = r.updateRow(app(), "books", dune.id, held.data, NOW);
    assert.ok(written.ok);
    assert.deepEqual(stored("books", dune.id), { ...was, notes: "Arrakis." }, "and the row keeps the rest as it was");
  });

  test("only a value that is exactly the stored one is passed over", () => {
    const { was } = stale();
    const check = (input: Record<string, unknown>) => r.checkValues(app(), "books", input, { whole: false, now: NOW, stored: was });

    // Nothing is written under a field the app does not have.
    assert.match(check({ ...was, pages: 500 }).problems.join(" "), /has no field "pages"/);
    assert.match(check({ pages: "412" }).problems.join(" "), /has no field "pages"/, "the number as text is another value");
    assert.match(check({ pages: null }).problems.join(" "), /has no field "pages"/, "and it is not cleared from here either");
    assert.match(check({ shoe_size: 9 }).problems.join(" "), /has no field "shoe_size"/, "a key the row never held is not excused");
    // A choice written another way is a choice to check.
    assert.match(check({ status: "Lent" }).problems.join(" "), /Status is one of/);
    // A list is the same list only in the same order.
    assert.deepEqual(check({ tags: ["fiction", "travel"] }).data, {});
    assert.deepEqual(check({ tags: ["travel", "fiction"] }).data, { tags: ["travel", "fiction"] });
    // What differs is checked as it always was.
    assert.deepEqual(check({ title: "Dune", status: "done" }).data, { status: "done" });
  });

  test("a new row is asked for everything, whatever is passed as stored", () => {
    fresh();
    const whole = r.checkValues(app(), "books", { title: "Dune" }, { whole: true, now: NOW, stored: { title: "Dune" } });
    assert.deepEqual([whole.problems, whole.data], [[], { title: "Dune" }]);
  });

  test("what the model passes is not excused: a removed field is refused by name", async () => {
    const { dune, was } = stale();
    const refused = await call("change_record", { collection: "books", record: "Dune", values: { pages: 412 } });
    assert.match(refused.text, /Books has no field "pages"/);
    assert.equal(refused.widget, undefined);
    assert.deepEqual(stored("books", dune.id), was);
    assert.deepEqual(r.pendingProposals(app()), []);
  });

  test("a change card drawn before the field went still saves, and the row keeps the value", () => {
    fresh();
    const dune = add("books", { title: "Dune", pages: 412, notes: "A desert." });
    const drawn = { ...stored("books", dune.id), notes: "Arrakis." };
    const p = r.propose(app(), { ref: "books", recordId: dune.id, values: { notes: "Arrakis." }, sessionId: "s-card", request: null });
    redefine(without("pages"));

    // The card posts what it was drawn with: the whole row, old key and all.
    const done = r.settleProposal(app(), p.id, { save: drawn }, NOW);
    assert.ok(done.ok, done.ok ? "" : done.reason);
    assert.deepEqual(stored("books", dune.id), { title: "Dune", pages: 412, notes: "Arrakis." });
    assert.deepEqual(done.proposal.values, { notes: "Arrakis." }, "what was saved is what changed");
  });

  /** Pages went, and another field was given its name. */
  const pagesAgain = (def: AppDef): void => {
    books(def).fields = books(def).fields.filter((f) => f.id !== "pages");
    books(def).fields.push({ id: "pages_2", label: "Pages", type: "text" });
  };
  const NO_LONGER = "Books no longer have a field this form holds. Close it and open it again.";

  test("a value from a person's form is placed by its field's id, never by a label", () => {
    fresh();
    const dune = add("books", { title: "Dune", pages: 412 });
    redefine(pagesAgain);
    const was = stored("books", dune.id);

    // The model writes a label where an id goes, and is read so.
    assert.deepEqual(r.checkValues(app(), "books", { pages: 500 }, { whole: false, now: NOW }).data, { pages_2: "500" });
    // A form names a field by its id. `pages` is the id of the field that
    // went, and must not land under the one that has its name.
    const held = r.checkValues(app(), "books", { pages: 500 }, { whole: false, now: NOW, byId: true });
    assert.deepEqual([held.data, held.problems], [{}, [NO_LONGER]]);
    assert.deepEqual(r.checkValues(app(), "books", { Title: "Emma" }, { whole: true, now: NOW, byId: true }).problems, [NO_LONGER, "Title is needed."], "by id only, for a field there is as well");
    // Said once, and with no id in it: this is shown on the form.
    const two = r.checkValues(app(), "books", { pages: 500, shoe_size: 9 }, { whole: false, now: NOW, byId: true });
    assert.deepEqual(two.problems, [NO_LONGER]);
    assert.doesNotMatch(two.problems.join(" "), /pages|shoe_size|pages_2/);
    // What is posted back as it is stored is still nobody's change.
    const whole = r.checkValues(app(), "books", { ...was, title: "Dune Messiah" }, { whole: false, now: NOW, stored: was, byId: true });
    assert.deepEqual([whole.problems, whole.data], [[], { title: "Dune Messiah" }]);
    // And a field's own id is read as ever.
    assert.deepEqual(r.checkValues(app(), "books", { pages_2: "long" }, { whole: false, now: NOW, byId: true }).data, { pages_2: "long" });
  });

  test("a card's Save is a person's form: a box filled in for a field that went is refused, not filed under its namesake", () => {
    fresh();
    add("books", { title: "Dune", pages: 412 });
    const p = r.propose(app(), { ref: "books", recordId: null, values: { title: "Emma" }, sessionId: null, request: null });
    redefine(pagesAgain);
    const refused = r.settleProposal(app(), p.id, { save: { title: "Emma", pages: 474 } }, NOW);
    assert.deepEqual([refused.ok, !refused.ok && refused.code, !refused.ok && refused.reason], [false, "invalid", NO_LONGER]);
    assert.deepEqual(r.listRows(app(), "books").map((row) => row.data), [{ title: "Dune", pages: 412 }], "nothing was written under the new field");
    assert.equal(r.getProposal(app(), p.id)!.status, "pending", "and the form is still there to save");
  });

  test("an empty box for a field that went does not stop a card saving", () => {
    fresh();
    const dune = add("books", { title: "Dune", pages: 412, notes: "A desert." });
    const emma = r.propose(app(), { ref: "books", recordId: null, values: { title: "Emma" }, sessionId: null, request: null });
    const change = r.propose(app(), { ref: "books", recordId: dune.id, values: { notes: "Arrakis." }, sessionId: null, request: null });
    redefine(without("pages"));

    // The card was drawn with a Pages box, and posts it as it was left.
    const added = r.settleProposal(app(), emma.id,{ save: { title: "Emma", pages: "", shelves: [], shoe_size: null } }, NOW);
    assert.ok(added.ok, added.ok ? "" : added.reason);
    assert.deepEqual(added.row!.data, { title: "Emma" });
    // On a change the same: the box emptied is one the app no longer has,
    // so there is nothing to clear and nothing to refuse. The row keeps it.
    const changed = r.settleProposal(app(), change.id, { save: { title: "Dune", pages: "", notes: "" } }, NOW);
    assert.ok(changed.ok, changed.ok ? "" : changed.reason);
    assert.deepEqual(stored("books", dune.id), { title: "Dune", pages: 412 }, "a box emptied for a field there is still clears it");
  });
});

describe("what leaves for the keeper and for a card is the app as it is now", () => {
  test("a removed value is not read out, not found by, and not put on a card", async () => {
    fresh();
    const dune = add("books", { title: "Dune", pages: 412, status: "reading", notes: "A desert." });
    redefine(without("pages"));

    const found = await call("find_records", { collection: "books", query: "Dune" });
    assert.match(found.text, /Dune/);
    // A row's id is random and its third part starts with 4, so about one
    // in a hundred holds "412" inside it: the number is looked for alone.
    assert.doesNotMatch(found.text + JSON.stringify(found.widget), /\b412\b|[Pp]ages/);
    assert.match((await call("find_records", { collection: "books", query: "412" })).text, /no books\. Nothing matches/);
    const view = await call("show_view", { view: app().views.find((v) => v.collection === "books")!.id });
    assert.match(view.text, /Dune/);
    assert.doesNotMatch(view.text + JSON.stringify(view.widget), /\b412\b|[Pp]ages/);
    const row = r.getRow(app(), "books", dune.id)!;
    for (const said of [t.describeApp(app(), NOW), t.openRowNote(app(), row, NOW), t.namedNote(app(), [{ home: "reading", ref: "books", title: "Dune", row, whole: true }], NOW)]) {
      assert.doesNotMatch(said, /\b412\b|[Pp]ages/, said);
    }

    const changed = await call("change_record", { collection: "books", record: "Dune", values: { notes: "Arrakis." } });
    assert.equal(changed.widget?.type, "form", changed.text);
    assert.deepEqual(changed.widget.values, { title: "Dune", status: "reading", notes: "Arrakis." }, "the row as it will be, under the fields there are");
    assert.deepEqual(changed.widget.changed, ["notes"]);
    assert.equal(stored("books", dune.id).pages, 412, "and none of it touched the row");
  });

  test("a form that held a removed field is drawn without it", () => {
    fresh();
    const p = r.propose(app(), { ref: "books", recordId: null, values: { title: "Emma", pages: 474 }, sessionId: null, request: null });
    redefine(without("pages"));
    const widget = t.formWidget(app(), r.getProposal(app(), p.id)!)!;
    assert.deepEqual([widget.values, widget.changed, widget.fields.some((f) => f.id === "pages")], [{ title: "Emma" }, ["title"], false]);
  });

  test("a formula reads the fields there are: a kept value does not decide what a view shows", () => {
    fresh();
    const twins = { id: "twins", label: "As long", expr: "len(filter(records.books, 'pages', 412))" };
    const views = [
      { id: "long", label: "With a length", collection: "books", columns: ["title"], keep: "record.pages" },
      { id: "same", label: "As long as Dune", collection: "books", columns: ["title", "twins"], computed: [twins] },
    ];
    const withViews = (def: AppDef): void => {
      def.views = views;
    };
    redefine(withViews);
    add("books", { title: "Dune", pages: 412 });
    add("books", { title: "Emma", pages: 412 });
    add("books", { title: "Ulysses" });
    const shown = (id: string) => r.runQuery(app(), app().views.find((v) => v.id === id)!, {}, NOW);
    assert.deepEqual(shown("long").rows.map((row) => row.title).sort(), ["Dune", "Emma"]);
    assert.deepEqual(shown("same").rows.map((row) => row.cells.twins), ["2", "2", "2"]);

    // A view left as it was written, over an app that no longer has the field.
    redefine(withViews, without("pages"));
    assert.equal(shown("long").total, 0);
    assert.deepEqual(shown("same").rows.map((row) => row.cells.twins), ["0", "0", "0"]);
  });
});

describe("what the rows and the waiting forms hold is counted off what is stored", () => {
  test("every key some row holds something under, a field today or not", () => {
    fresh();
    add("friends", { name: "Ana" });
    add("books", { title: "Dune", pages: 412, status: "reading", tags: ["fiction", "travel"], owned: false, lent_to: "Ana" });
    add("books", { title: "Emma", pages: 474, status: "reading", tags: ["fiction"] });
    // Written as a file edited by hand might hold it: nothing, three ways.
    assert.ok(r.createRow(app(), "books", { title: "Ulysses", status: "done", pages: null, notes: "", tags: [] }, NOW).ok);
    redefine(without("pages"), withoutChoice("tags", "travel"));

    assert.deepEqual(r.heldKeys(app(), "books"), { title: 3, pages: 2, status: 3, tags: 2, owned: 1, lent_to: 1 }, "a no is something; an empty list is not");
    assert.deepEqual(r.heldOptions(app(), "books", "status"), { reading: 2, done: 1 });
    assert.deepEqual(r.heldOptions(app(), "books", "tags"), { fiction: 2, travel: 1 }, "a choice off the list is counted like any other");
    assert.deepEqual(r.heldOptions(app(), "books", "pages"), {}, "a number is not a choice");
    assert.deepEqual(r.heldKeys(app(), "friends"), { name: 1 });
  });

  test("a field and a choice called Constructor are counted like any other", () => {
    // The one label whose id is a name every object already answers to.
    // Counted into a plain table it came to a function with a 1 on the
    // end, and "does any row hold this" was no for a field two rows held.
    // No new field is given that id any more, so this is an app made before
    // that: the design beside it is what says it was made here, and such
    // an app is loaded with the ids its rows are under.
    mkdirSync(join(m.appsDir(), "teams"), { recursive: true });
    writeFileSync(join(m.appsDir(), "teams", "design.json"), "{}");
    write({
      id: "teams",
      name: "Teams",
      description: "Who builds and who drives.",
      icon: "box",
      version: 1,
      collections: [
        {
          id: "teams",
          label: "Teams",
          singular: "team",
          plural: "teams",
          titleField: "name",
          fields: [
            { id: "name", label: "Name", type: "text", required: true },
            { id: "constructor", label: "Constructor", type: "text" },
            { id: "role", label: "Role", type: "select", options: [{ value: "constructor", label: "Constructor" }, { value: "driver", label: "Driver" }] },
          ],
        },
      ],
    });
    const teams = () => m.appById("teams")!;
    for (const data of [{ name: "McLaren", constructor: "Woking", role: "constructor" }, { name: "Ferrari", constructor: "Maranello", role: "constructor" }, { name: "Senna", role: "driver" }]) {
      assert.ok(r.createRow(teams(), "teams", data, NOW).ok);
    }
    const keys = r.heldKeys(teams(), "teams");
    assert.deepEqual(keys, { name: 3, constructor: 2, role: 3 });
    assert.equal(keys.constructor, 2);
    const choices = r.heldOptions(teams(), "teams", "role");
    assert.deepEqual(choices, { constructor: 2, driver: 1 });
    assert.equal(choices.constructor, 2);
    r.closeAppData();
    rmSync(join(m.appsDir(), "teams"), { recursive: true, force: true });
    m.forgetLoadedApps();
  });

  test("an app written by hand is refused for an id every object answers to, by the label it is under", () => {
    // A row is a plain object: with nothing under `constructor` it answers
    // with a function, and that was shown where the value goes. An app made
    // here is never given such an id; one written by hand is told.
    const dir = join(m.appsDir(), "crew");
    const crew = (change: (thing: ThingDef) => void): AppDef => {
      const thing: ThingDef = {
        id: "people",
        label: "People",
        singular: "person",
        plural: "people",
        titleField: "name",
        fields: [
          { id: "name", label: "Name", type: "text", required: true },
          { id: "built_by", label: "Built by", type: "text" },
          { id: "role", label: "Role", type: "select", options: [{ value: "builder", label: "Constructor" }, { value: "driver", label: "Driver" }] },
        ],
      };
      change(thing);
      return { id: "crew", name: "Crew", description: "Who builds and who drives.", icon: "box", version: 1, collections: [thing] };
    };
    const refusal = (def: AppDef): string => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "app.json"), JSON.stringify(def));
      m.forgetLoadedApps();
      const found = m.loadApps().problems.filter((p) => p.path === dir).map((p) => p.reason);
      assert.equal(m.appById("crew") === null, found.length > 0, "refused whole, or loaded");
      return found.join(" | ");
    };
    assert.equal(refusal(crew(() => {})), "", "as it is, it loads");
    const field = refusal(crew((thing) => (thing.fields[1]!.id = "constructor")));
    assert.equal(field, `the field "Built by" has an id Enio already uses for something else: give it another`);
    const choice = refusal(crew((thing) => (thing.fields[2]!.options![0]!.value = "constructor")));
    assert.equal(choice, `the choice "Constructor" of "Role" has a value Enio already uses for something else: give it another`);
    const thing = refusal(crew((one) => (one.id = "constructor")));
    assert.equal(thing, `"People" has an id Enio already uses for something else: give it another`);
    // The same file with a design beside it was made here before ids
    // stepped past the name. Its rows are under the id, so it still loads.
    writeFileSync(join(dir, "design.json"), "{}");
    assert.equal(refusal(crew((one) => (one.fields[1]!.id = "constructor"))), "");
    rmSync(dir, { recursive: true, force: true });
    m.forgetLoadedApps();
  });

  test("rows of a thing the app no longer declares are still counted, where reading them is refused", () => {
    fresh();
    add("friends", { name: "Ana" });
    redefine(without("lent_to"), (def) => {
      def.collections = def.collections.filter((c) => c.id !== "friends");
    });
    assert.throws(() => r.listRows(app(), "friends"), /has no collection/);
    assert.deepEqual(r.heldKeys(app(), "friends"), { name: 1 });
    assert.deepEqual(r.heldKeys(app(), "nothing_here"), {});
    assert.deepEqual(r.heldKeys(app(), "contacts.people"), {}, "another app's rows are not this one's to count");
  });

  test("counting does not make a file", () => {
    fresh();
    const file = join(app().dir, "data.db");
    assert.deepEqual([r.heldKeys(app(), "books"), r.heldOptions(app(), "books", "status"), r.waitingFormsHolding(app())], [{}, {}, []]);
    assert.equal(r.putAwayForm(app(), "no-such-form").ok, false);
    assert.equal(existsSync(file), false);
  });

  test("waiting forms by what they hold; a form put away writes no row and is put away once", () => {
    fresh();
    const dune = add("books", { title: "Dune", pages: 412 });
    const a = r.propose(app(), { ref: "books", recordId: null, values: { title: "Emma", pages: 474, status: "lent" }, sessionId: "s-a", request: "add Emma" });
    const b = r.propose(app(), { ref: "books", recordId: dune.id, values: { notes: "Arrakis.", tags: ["travel"] }, sessionId: null, request: null });
    const c = r.propose(app(), { ref: "friends", recordId: null, values: { name: "Ana" }, sessionId: "s-c", request: null });
    const settled = r.propose(app(), { ref: "friends", recordId: null, values: { name: "Bo" }, sessionId: null, request: null });
    assert.ok(r.settleProposal(app(), settled.id, { discard: true }).ok);

    const ids = (forms: Array<{ id: string }>): string[] => forms.map((f) => f.id).sort();
    const all = r.waitingFormsHolding(app());
    assert.deepEqual(ids(all), ids([a, b, c]), "one already settled is not waiting");
    const seen = Object.fromEntries(all.map((f) => [f.id, [f.collection, f.recordId, f.session, f.keys]]));
    assert.deepEqual(seen[a.id], ["books", null, "s-a", ["title", "pages", "status"]]);
    assert.deepEqual(seen[b.id], ["books", dune.id, null, ["notes", "tags"]], "a change holds what it changes, not the row's other keys");
    assert.deepEqual(seen[c.id], ["friends", null, "s-c", ["name"]]);

    assert.deepEqual(ids(r.waitingFormsHolding(app(), { keys: ["pages"] })), [a.id]);
    assert.deepEqual(ids(r.waitingFormsHolding(app(), { keys: ["pages", "notes"] })), ids([a, b]));
    assert.deepEqual(ids(r.waitingFormsHolding(app(), { collection: "friends" })), [c.id]);
    assert.deepEqual(ids(r.waitingFormsHolding(app(), { collection: "friends", keys: ["pages"] })), []);
    assert.deepEqual(ids(r.waitingFormsHolding(app(), { collection: "books", option: { field: "status", value: "lent" } })), [a.id]);
    assert.deepEqual(ids(r.waitingFormsHolding(app(), { option: { field: "tags", value: "travel" } })), [b.id], "one of several choices is held");
    assert.deepEqual(ids(r.waitingFormsHolding(app(), { option: { field: "status", value: "done" } })), []);

    // The change: Pages goes, and so does the whole of Friends.
    redefine(without("pages"), without("lent_to"), (def) => {
      def.collections = def.collections.filter((x) => x.id !== "friends");
    });
    const rowsBefore = JSON.stringify([r.listRows(app(), "books"), r.heldKeys(app(), "friends")]);
    assert.equal(t.formWidget(app(), r.getProposal(app(), c.id)!), null, "the card for a thing that is gone cannot be drawn");
    const gone = r.putAwayForm(app(), c.id);
    assert.ok(gone.ok);
    assert.deepEqual([gone.form.id, gone.form.collection, gone.form.session], [c.id, "friends", "s-c"]);
    const held = r.putAwayForm(app(), a.id);
    assert.ok(held.ok);
    assert.deepEqual(held.form.keys, ["title", "pages", "status"]);
    assert.deepEqual([r.getProposal(app(), a.id)?.status, r.getProposal(app(), c.id)?.status], ["discarded", "discarded"]);
    assert.equal(JSON.stringify([r.listRows(app(), "books"), r.heldKeys(app(), "friends")]), rowsBefore, "no row was written");

    // Once: the line saying so is written once, and Save finds it settled.
    assert.equal(r.putAwayForm(app(), a.id).ok, false);
    const late = r.settleProposal(app(), a.id, { save: { title: "Emma" } }, NOW);
    assert.equal(late.ok === false && late.code, "settled");
    // The form that held nothing removed is still there, and saves.
    assert.deepEqual(ids(r.waitingFormsHolding(app())), [b.id]);
    assert.ok(r.settleProposal(app(), b.id, { save: { notes: "Arrakis.", tags: ["travel"] } }, NOW).ok);
    assert.deepEqual(stored("books", dune.id), { title: "Dune", pages: 412, notes: "Arrakis.", tags: ["travel"] });
    assert.equal(r.putAwayForm(app(), b.id).ok, false, "a saved form is not put away after the fact");
  });
});

/* ───────────────────────────────── earlier forms, after the app changed ── */

type Msg = { role: string; content: string | null; tool_calls?: Array<{ function: { name: string; arguments: string } }>; name?: string };
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const callsIn = (messages: Msg[]) => messages.filter((x) => x.tool_calls?.length).map((x) => [x.tool_calls![0]!.function.name, JSON.parse(x.tool_calls![0]!.function.arguments)]);
const resultsIn = (messages: Msg[]) => messages.filter((x) => x.role === "tool").map((x) => String(x.content));
const accountsIn = (messages: Msg[]) => messages.filter((x) => x.role === "assistant" && t.isFormAccount(String(x.content ?? ""))).map((x) => String(x.content));
type Labels = Parameters<typeof t.setFormerLabels>[0] & object;
/** Former labels as the kept versions would give them, and who was asked. */
function kept(fields: Record<string, Record<string, string[]>>, options: Record<string, Record<string, string[]>> = {}): Labels & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    fields: (of, collection) => {
      asked.push(`${of.id}/${collection}`);
      return fields[`${of.id}/${collection}`] ?? {};
    },
    options: (of, collection, field) => options[`${of.id}/${collection}/${field}`] ?? {},
  };
}

describe("an earlier form is still read after its labels changed", () => {
  /** A thread from before the change, written by the tools themselves: a
   *  book added and saved, then a change to it filled in and discarded. */
  async function threadBefore(): Promise<Msg[]> {
    fresh();
    const added = await call("add_record", { collection: "books", values: { title: "Dune", pages: 412, status: "reading", tags: ["fiction", "travel"], notes: "A desert." } });
    assert.equal(
      added.text,
      "I filled in a new book for Reading. It is not saved yet: check it and press Save.\n\n- Title: Dune\n- Pages: 412\n- Status: Reading\n- Tags: Fiction, Travel\n- Notes: A desert.",
    );
    const form = r.pendingProposals(app())[0]!;
    assert.ok(r.settleProposal(app(), form.id, { save: form.values }, NOW).ok);
    const changed = await call("change_record", { collection: "books", record: "Dune", values: { pages: 500 } });
    assert.equal(changed.text, "I filled in a change to Dune in Reading. It is not saved yet: check it and press Save.\n\n- Pages: 412 → 500");
    assert.ok(r.settleProposal(app(), r.pendingProposals(app())[0]!.id, { discard: true }).ok);
    return [
      { role: "user", content: "add Dune, 412 pages, I am reading it" },
      { role: "assistant", content: added.text },
      { role: "assistant", content: "You saved Dune to Reading." },
      { role: "user", content: "Dune has 500 pages" },
      { role: "assistant", content: changed.text },
      { role: "assistant", content: "You discarded the change. Nothing in Reading changed." },
      { role: "user", content: "what am I reading?" },
      { role: "assistant", content: "Dune." },
    ];
  }
  const read = (thread: Msg[], labels?: Labels): Msg[] => (labels ? t.formsAsCalls(copy(thread), thread.length, app(), labels) : t.formsAsCalls(copy(thread), thread.length, app()));

  test("a relabelled field and a renamed choice are read by what they used to be called", async () => {
    const thread = await threadBefore();
    redefine(relabel("pages", "Length"), (def) => {
      fieldOf(def, "status").options![0]!.label = "In progress";
    });
    const labels = kept({ "reading/books": { title: ["Title"], pages: ["Length", "Pages"] } }, { "reading/books/status": { reading: ["In progress", "Reading"], done: ["Done"] } });
    const seen = read(thread, labels);
    assert.deepEqual(callsIn(seen), [
      ["add_record", { collection: "books", values: { title: "Dune", pages: 412, status: "reading", tags: ["fiction", "travel"], notes: "A desert." } }],
      ["change_record", { collection: "books", record: "Dune", values: { pages: 500 } }],
    ]);
    assert.deepEqual(resultsIn(seen), ["The form was shown to the user, and they saved it. This is finished.", "The form was shown to the user, and they discarded it. This is finished."]);
    assert.deepEqual(accountsIn(seen), [], "neither the forms nor what became of them is left as a sentence");
    assert.deepEqual(seen.filter((x) => x.role === "user").length, 3);
    assert.equal(seen.at(-1)?.content, "Dune.");
    assert.ok(labels.asked.includes("reading/books"));
  });

  test("with nowhere to read old labels from, the form stays as it is and so does the line under it", async () => {
    const thread = await threadBefore();
    redefine(relabel("pages", "Length"));
    // The floor: a form reading "not saved yet" with its outcome taken
    // away is the earlier request standing unanswered.
    assert.deepEqual(read(thread), thread);
    // The same for a seam that fails: a thread is read, never a turn ended.
    const broken: Labels = {
      fields: () => {
        throw new Error("no versions");
      },
      options: () => {
        throw new Error("no versions");
      },
    };
    assert.deepEqual(read(thread, broken), thread);
  });

  test("a line whose field is gone is dropped, and the call is made from the rest", async () => {
    const thread = await threadBefore();
    redefine(without("pages"), withoutChoice("tags", "travel"));
    const labels = kept({ "reading/books": { title: ["Title"], pages: ["Pages"] } }, { "reading/books/tags": { fiction: ["Fiction"], travel: ["Travel"] } });
    const seen = read(thread, labels);
    assert.deepEqual(callsIn(seen), [
      ["add_record", { collection: "books", values: { title: "Dune", status: "reading", tags: ["fiction"], notes: "A desert." } }],
      // Its only line was the field that went: still the call it was, so
      // that what became of it has something to be the result of.
      ["change_record", { collection: "books", record: "Dune", values: {} }],
    ]);
    assert.deepEqual(resultsIn(seen).map((s) => /they (saved|discarded) it/.exec(s)?.[1]), ["saved", "discarded"]);
    assert.deepEqual(accountsIn(seen), []);
  });

  test("a label nothing in the app ever had is still another app's form", async () => {
    const thread = await threadBefore();
    redefine(relabel("pages", "Length"));
    const labels = kept({ "reading/books": { pages: ["Length", "Pages"] } });
    const foreign: Msg[] = [
      { role: "user", content: "x" },
      { role: "assistant", content: "I filled in a new book for Reading. It is not saved yet: check it and press Save.\n\n- Title: Dune\n- Shelf: Hall" },
      { role: "assistant", content: "You saved Dune to Reading." },
    ];
    assert.deepEqual(read(foreign, labels), foreign);
    assert.equal(callsIn(read(thread, labels)).length, 2, "where the same labels read the thread that is this app's");
  });

  test("the label a field has now is read before one another field used to have", async () => {
    const thread = await threadBefore();
    // Notes became Remarks, and a new field took the name.
    redefine(relabel("notes", "Remarks"), (def) => {
      books(def).fields.push({ id: "notes_2", label: "Notes", type: "longText" });
    });
    const labels = kept({ "reading/books": { notes: ["Remarks", "Notes"], notes_2: ["Notes"] } });
    // The new book alone: its lead names the thing, and every label in it
    // is one the thing has today.
    const first = callsIn(read(thread.slice(0, 3), labels))[0]![1] as { values: Record<string, unknown> };
    assert.deepEqual([first.values.notes_2, first.values.notes], ["A desert.", undefined]);
    assert.deepEqual(labels.asked, [], "and a form read by today's labels asks for no others");
  });

  test("a label two fields have gone by, and neither goes by now, is nobody's to place", async () => {
    const thread = await threadBefore();
    // Pages was removed, a new field took the name, and was renamed since.
    // Of the two only the new one is a field, and it never held the 412.
    redefine(without("pages"), (def) => {
      books(def).fields.push({ id: "pages_2", label: "Page notes", type: "text" });
    });
    const labels = kept({ "reading/books": { title: ["Title"], pages: ["Pages"], pages_2: ["Page notes", "Pages"] } });
    const seen = read(thread, labels);
    assert.deepEqual(callsIn(seen), [
      ["add_record", { collection: "books", values: { title: "Dune", status: "reading", tags: ["fiction", "travel"], notes: "A desert." } }],
      ["change_record", { collection: "books", record: "Dune", values: {} }],
    ]);
    // Still the calls they were, with what became of them.
    assert.deepEqual(resultsIn(seen).map((s) => /they (saved|discarded) it/.exec(s)?.[1]), ["saved", "discarded"]);
    assert.deepEqual(accountsIn(seen), []);
    // One field alone having gone by it is that field's, as it was.
    const one = callsIn(read(thread, kept({ "reading/books": { title: ["Title"], pages_2: ["Page notes", "Pages"] } })))[0]![1] as { values: Record<string, unknown> };
    assert.equal(one.values.pages_2, "412");
  });

  test("of two things with the label, an old change goes to the one that has the row", async () => {
    fresh();
    const shelf = (id: string, singular: string, notes: string): ThingDef => ({
      id,
      label: `${singular[0]!.toUpperCase()}${singular.slice(1)}s`,
      singular,
      plural: `${singular}s`,
      titleField: "name",
      fields: [
        { id: "name", label: "Name", type: "text", required: true },
        { id: "notes", label: notes, type: "longText" },
      ],
    });
    const library = (authorNotes: string): AppDef => ({ id: "library", name: "Library", description: "Who wrote it and who printed it.", icon: "box", version: 1, collections: [shelf("authors", "author", authorNotes), shelf("publishers", "publisher", "Notes")] });
    write(library("Notes"));
    const lib = () => m.appById("library")!;
    for (const [ref, name] of [["authors", "Ursula Le Guin"], ["publishers", "Penguin"]] as const) assert.ok(r.createRow(lib(), ref, { name, notes: "old" }, NOW).ok);
    const change = (name: string): string => `I filled in a change to ${name} in Library. It is not saved yet: check it and press Save.\n\n- Notes: old → new imprint`;
    const thread: Msg[] = [
      { role: "user", content: "a" },
      { role: "assistant", content: change("Ursula Le Guin") },
      { role: "user", content: "b" },
      { role: "assistant", content: change("Penguin") },
      { role: "user", content: "c" },
      // A row that is in neither, as one renamed since would be.
      { role: "assistant", content: change("Pelican") },
    ];
    const as = (labels?: Labels) => callsIn(labels ? t.formsAsCalls(copy(thread), thread.length, lib(), labels) : t.formsAsCalls(copy(thread), thread.length, lib())).map((c) => (c[1] as { collection: string }).collection);
    assert.deepEqual(as(), ["authors", "publishers", "authors"]);
    // An author's Notes became Remarks. Read by today's labels alone, the
    // change to an author is a change to a publisher: the one thing left
    // with a field called Notes.
    write(library("Remarks"));
    assert.deepEqual(as(), ["publishers", "publishers", "publishers"]);
    // With the old label known the row says which; and where no row does,
    // it is the thing that has the label today before one that used to.
    assert.deepEqual(as(kept({ "library/authors": { name: ["Name"], notes: ["Remarks", "Notes"] } })), ["authors", "publishers", "publishers"]);
    r.closeAppData();
    rmSync(join(m.appsDir(), "library"), { recursive: true, force: true });
    m.forgetLoadedApps();
  });

  test("old labels are asked of the app that keeps the rows", () => {
    fresh();
    assert.ok(m.installApp("followups").ok);
    const followups = m.appById("followups")!;
    const thread: Msg[] = [
      { role: "user", content: "add Bruno Dias from Acme" },
      { role: "assistant", content: "I filled in a new person for Contacts. It is not saved yet: check it and press Save.\n\n- Name: Bruno Dias\n- Employer: Acme" },
      { role: "assistant", content: "You saved Bruno Dias to Contacts." },
    ];
    const labels = kept({ "contacts/people": { company: ["Company", "Employer"] } });
    const seen = t.formsAsCalls(copy(thread), thread.length, followups, labels);
    assert.deepEqual(callsIn(seen), [["add_record", { collection: "contacts.people", values: { name: "Bruno Dias", company: "Acme" } }]]);
    assert.deepEqual(labels.asked, ["contacts/people"], "once, and by the name the rows are kept under");
  });

  test("the turn loop's three-argument call reads through what was set, and through nothing once it is cleared", async () => {
    const thread = await threadBefore();
    redefine(relabel("pages", "Length"));
    t.setFormerLabels(kept({ "reading/books": { pages: ["Length", "Pages"] } }));
    assert.equal(callsIn(t.formsAsCalls(copy(thread), thread.length, app())).length, 2);
    t.setFormerLabels(null);
    assert.deepEqual(t.formsAsCalls(copy(thread), thread.length, app()), thread);
  });
});

describe("a form put away by a change to its app", () => {
  test("the line is the sentence the change writes, and it is read as what became of a form", () => {
    const one = t.putAwayLine("Reading", "book", { held: ["Pages"] });
    assert.equal(one, "Reading changed, so the book form that was waiting here was put away: it held Pages, which the app no longer has.");
    const two = t.putAwayLine("Reading", "book", { held: ["Pages", "Lent to"] });
    assert.match(two, /: it held Pages and Lent to, which the app no longer has\.$/);
    const three = t.putAwayLine("Reading", "book", { held: ["Pages", "Lent to", "Notes"] });
    assert.match(three, /: it held Pages, Lent to and Notes, which the app no longer has\.$/);
    const gone = t.putAwayLine("Reading", "friend", { gone: "friends" });
    assert.equal(gone, "Reading changed, so the friend form that was waiting here was put away: the app no longer has friends.");
    const bare = t.putAwayLine("Reading", "book", { held: [] });
    assert.match(bare, /was put away: it no longer fits the app\.$/, "with no field to name it is still a sentence");
    // A form on a thing of a shared app: Loans never had people of its own.
    const unused = t.putAwayLine("Loans", "person", { unused: "Contacts" });
    assert.equal(unused, "Loans changed, so the person form that was waiting here was put away: Loans no longer uses your Contacts.");
    for (const line of [one, two, three, gone, bare, unused]) assert.equal(t.isFormAccount(line), true, line);
    for (const not of ["Reading changed, so the list is shorter now.", "The book form that was waiting here was put away: it held Pages.", "Dune.\nReading changed, so the book form that was waiting here was put away: it held Pages, which the app no longer has."]) {
      assert.equal(t.isFormAccount(not), false, not);
    }
  });

  test("written under a form, it closes that form for the keeper", async () => {
    fresh();
    const added = await call("add_record", { collection: "books", values: { title: "Emma", pages: 474 } });
    const waiting = r.waitingFormsHolding(app(), { keys: ["pages"] });
    assert.equal(waiting.length, 1);
    redefine(without("pages"));
    assert.ok(r.putAwayForm(app(), waiting[0]!.id).ok);
    const line = t.putAwayLine(app().manifest.name, "book", { held: ["Pages"] });
    const thread: Msg[] = [
      { role: "user", content: "add Emma, 474 pages" },
      { role: "assistant", content: added.text },
      { role: "assistant", content: line },
      { role: "user", content: "what is waiting?" },
    ];
    const seen = t.formsAsCalls(copy(thread), thread.length, app(), kept({ "reading/books": { pages: ["Pages"] } }));
    assert.deepEqual(callsIn(seen), [["add_record", { collection: "books", values: { title: "Emma" } }]]);
    assert.deepEqual(resultsIn(seen), ["The form was shown to the user, and it was put away unsaved when the app was changed. This is finished."]);
    assert.deepEqual(accountsIn(seen), [], "nothing is left saying it is not saved yet");
    // Where the form cannot be read, the line stays under it as it is.
    assert.deepEqual(t.formsAsCalls(copy(thread), thread.length, app()), thread);
    // And with no form above it, it is news of nothing the keeper was shown.
    assert.deepEqual(t.formsAsCalls(copy(thread.slice(2)), 2, app()), thread.slice(3));
  });

  const WAITING = "The form was shown to the user. Saving it is theirs to do. This is finished.";
  const AWAY = "The form was shown to the user, and it was put away unsaved when the app was changed. This is finished.";
  const SAVED = "The form was shown to the user, and they saved it. This is finished.";
  const pagesWent = () => kept({ "reading/books": { title: ["Title"], pages: ["Pages"] } });

  test("the line closes the form that held what went, wherever in the conversation it was, and no other", async () => {
    fresh();
    const solaris = await call("add_record", { collection: "books", values: { title: "Solaris", pages: 204 } });
    const emma = await call("add_record", { collection: "books", values: { title: "Emma" } });
    const ubik = await call("add_record", { collection: "books", values: { title: "Ubik", pages: 202 } });
    redefine(without("pages"));
    const line = t.putAwayLine("Reading", "book", { held: ["Pages"] });
    const read = (thread: Msg[]): Msg[] => t.formsAsCalls(copy(thread), thread.length, app(), pagesWent());

    // The line is written when the app is changed, which is after whatever
    // was filled in or said since: here under a form that held nothing gone.
    const two: Msg[] = [
      { role: "user", content: "add Solaris, 204 pages" },
      { role: "assistant", content: solaris.text },
      { role: "user", content: "and Emma" },
      { role: "assistant", content: emma.text },
      { role: "assistant", content: line },
    ];
    assert.deepEqual(callsIn(read(two)).map((c) => (c[1] as { values: { title: string } }).values.title), ["Solaris", "Emma"]);
    assert.deepEqual(resultsIn(read(two)), [AWAY, WAITING], "the one that held Pages is the one put away");
    // And the form still waiting is still closed by its own line.
    const saved = read([...two, { role: "assistant", content: "You saved Emma to Reading." }]);
    assert.deepEqual(resultsIn(saved), [AWAY, SAVED]);
    assert.deepEqual(accountsIn(saved), [], "no line is left over, and none was dropped unread");

    // Under something the person said since, it is still that form's.
    const later: Msg[] = [...two.slice(0, 2), { role: "user", content: "what is the weather?" }, { role: "assistant", content: "Dry." }, { role: "assistant", content: line }];
    assert.deepEqual(resultsIn(read(later)), [AWAY]);

    // Two put away are two lines, word for word the same, and both forms close.
    const both: Msg[] = [...two.slice(0, 2), { role: "user", content: "and Ubik, 202 pages" }, { role: "assistant", content: ubik.text }, { role: "assistant", content: line }, { role: "assistant", content: line }];
    assert.deepEqual(resultsIn(read(both)), [AWAY, AWAY]);
    assert.deepEqual(accountsIn(read(both)), []);
  });

  test("a line about another app, or another thing, closes no form of this one", async () => {
    fresh();
    const emma = await call("add_record", { collection: "books", values: { title: "Emma" } });
    const under = (line: string): Msg[] => {
      const thread: Msg[] = [{ role: "user", content: "add Emma" }, { role: "assistant", content: emma.text }, { role: "assistant", content: line }];
      return t.formsAsCalls(copy(thread), thread.length, app(), pagesWent());
    };
    // Some other app was changed, and its line landed under this app's form.
    assert.deepEqual(resultsIn(under(t.putAwayLine("Library", "book", { held: ["Pages"] }))), [WAITING]);
    // This app was, and the form put away was for another of its things.
    assert.deepEqual(resultsIn(under(t.putAwayLine("Reading", "friend", { held: ["Phone"] }))), [WAITING]);
    assert.deepEqual(resultsIn(under(t.putAwayLine("Reading", "book", { held: ["Pages"] }))), [AWAY], "where its own line does");
  });

  test("a person's form put away because another app stopped using Contacts is closed wherever it is read", () => {
    fresh();
    if (!m.appById("followups")) assert.ok(m.installApp("followups").ok);
    const person = "I filled in a new person for Contacts. It is not saved yet: check it and press Save.\n\n- Name: Bruno Dias";
    const talk = "I filled in a new conversation for Follow-ups. It is not saved yet: check it and press Save.\n\n- Summary: The renewal";
    const thread: Msg[] = [
      { role: "user", content: "add Bruno Dias" },
      { role: "assistant", content: person },
      { role: "user", content: "we talked about the renewal" },
      { role: "assistant", content: talk },
      { role: "assistant", content: t.putAwayLine("Loans", "person", { unused: "Contacts" }) },
    ];
    for (const id of ["followups", "contacts"]) {
      const seen = t.formsAsCalls(copy(thread), thread.length, m.appById(id)!);
      const results = resultsIn(seen);
      assert.equal(results[0], AWAY, id);
      // The conversation is no person, and is not Contacts's to read at all.
      if (id === "followups") assert.deepEqual(results, [AWAY, WAITING]);
    }
  });
});

describe("what the keeper is told an app holds, after its labels changed", () => {
  const line = (): string => t.describeApp(app(), NOW).split("\n").find((l) => l.startsWith("- books "))!;

  test("a field or a choice that was renamed has its name beside its id; one that was not reads as it did", () => {
    fresh();
    t.setFormerLabels(null);
    const plain = "- books (one is a book): title, pages (a number), status (reading, done, lent), tags (fiction, travel), lent_to (a friend, by name), owned (yes or no), notes";
    assert.equal(line(), plain);

    // Pages became Length, Reading became In progress, Notes became Review,
    // and a new field took the name Notes.
    redefine(relabel("pages", "Length"), relabel("notes", "Review"), (def) => {
      fieldOf(def, "status").options![0]!.label = "In progress";
      books(def).fields.push({ id: "notes_2", label: "Notes", type: "longText" });
    });
    // With nowhere to read former labels from, ids alone: `notes` for the
    // field every card calls Review, and `notes_2` for the one called Notes.
    assert.equal(line(), `${plain}, notes_2`);
    const former = kept(
      { "reading/books": { title: ["Title"], pages: ["Length", "Pages"], status: ["Status"], tags: ["Tags"], lent_to: ["Lent to"], owned: ["Owned"], notes: ["Review", "Notes"], notes_2: ["Notes"] } },
      { "reading/books/status": { reading: ["In progress", "Reading"], done: ["Done"], lent: ["Lent"] }, "reading/books/tags": { fiction: ["Fiction"], travel: ["Travel"] } },
    );
    t.setFormerLabels(former);
    assert.equal(
      line(),
      '- books (one is a book): title, pages "Length" (a number), status (reading "In progress", done, lent), tags (fiction, travel), lent_to (a friend, by name), owned (yes or no), notes "Review", notes_2 "Notes"',
    );
    // What is shown can be passed back: the id, or the name beside it.
    const checked = r.checkValues(app(), "books", { title: "Emma", Length: 474, notes: "a gift", Notes: "second shelf", status: "In progress" }, { whole: true, now: NOW });
    assert.deepEqual([checked.problems, checked.data], [[], { title: "Emma", pages: 474, notes: "a gift", notes_2: "second shelf", status: "reading" }]);
    t.setFormerLabels(null);
  });

  test("a new field given the name of one that was removed has its name beside its id", () => {
    fresh();
    redefine(without("pages"), (def) => {
      books(def).fields.push({ id: "pages_2", label: "Pages", type: "text" });
    });
    t.setFormerLabels(kept({ "reading/books": { title: ["Title"], pages: ["Pages"], pages_2: ["Pages"] } }));
    assert.match(line(), /, notes, pages_2 "Pages"$/);
    t.setFormerLabels(null);
  });

  test("an app whose labels are the ones it began with reads byte for byte as with nothing kept", () => {
    fresh();
    t.setFormerLabels(null);
    const plain = t.describeApp(app(), NOW);
    // What the kept versions answer for an app that was never changed: each
    // field and each choice under the one label it has. And a table whose
    // answer cannot be read at all.
    t.setFormerLabels({
      fields: (of, collection) => Object.fromEntries((of.manifest.collections.find((c) => c.id === collection)?.fields ?? []).map((f) => [f.id, [f.label]])),
      options: (of, collection, field) => {
        const f = of.manifest.collections.find((c) => c.id === collection)?.fields.find((one) => one.id === field);
        return Object.fromEntries((f && (f.type === "select" || f.type === "multiSelect") ? f.options : []).map((o) => [o.value, [o.label]]));
      },
    });
    assert.equal(t.describeApp(app(), NOW), plain);
    t.setFormerLabels({
      fields: () => {
        throw new Error("no versions");
      },
      options: () => {
        throw new Error("no versions");
      },
    });
    assert.equal(t.describeApp(app(), NOW), plain, "and being told what the app holds is never what ends a turn");
    t.setFormerLabels(null);
  });
});

describe("a thread in an app nobody has changed reads as it always did", () => {
  // What formsAsCalls answered for the threaded cases of app-pick.test.ts
  // before a label could have a former one: taken from the function as it
  // was then, message for message, with the accounts as the tools wrote
  // them. Not to be brought up to date with the code: this is the reading
  // the keeper was measured on (scripts/app-bench.mjs, the cases in a
  // thread), and a byte of difference here is a difference in every thread
  // of every app, changed or not.
  const PINNED: Record<string, { app: string; before: number; thread: Msg[]; seen: unknown[] }> = {
    saved_discarded_and_waiting: {
      app: "followups",
      before: 10,
      thread: [
        {"role": "user", "content": "add Bruno Dias from Acme, bruno@acme.example"},
        {"role": "assistant", "content": "I filled in a new person for Contacts. It is not saved yet: check it and press Save.\n\n- Name: Bruno Dias\n- Email: bruno@acme.example\n- Company: Acme"},
        {"role": "assistant", "content": "You saved Bruno Dias to Contacts."},
        {"role": "user", "content": "I talked to Tom Reed today about the renewal"},
        {"role": "assistant", "content": "I filled in a new conversation for Follow-ups. It is not saved yet: check it and press Save.\n\n- Person: Tom Reed\n- Date: Sunday 2026-12-06 (today)\n- Kind: Call\n- Summary: The renewal"},
        {"role": "assistant", "content": "You discarded the new conversation. Nothing in Follow-ups changed."},
        {"role": "user", "content": "Tom Reed moved to Hooli"},
        {"role": "assistant", "content": "I filled in a change to Tom Reed in Contacts. It is not saved yet: check it and press Save.\n\n- Company: Globex → Hooli"},
        {"role": "user", "content": "which Ana is at Umbrella?"},
        {"role": "assistant", "content": "Ana Souza is at Umbrella."},
      ],
      seen: [
        {"role": "user", "content": "add Bruno Dias from Acme, bruno@acme.example"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "form_1", "type": "function", "function": {"name": "add_record", "arguments": "{\"collection\":\"contacts.people\",\"values\":{\"name\":\"Bruno Dias\",\"email\":\"bruno@acme.example\",\"company\":\"Acme\"}}"}}]},
        {"role": "tool", "tool_call_id": "form_1", "name": "add_record", "content": "The form was shown to the user, and they saved it. This is finished."},
        {"role": "user", "content": "I talked to Tom Reed today about the renewal"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "form_4", "type": "function", "function": {"name": "add_record", "arguments": "{\"collection\":\"interactions\",\"values\":{\"person\":\"Tom Reed\",\"date\":\"2026-12-06\",\"kind\":\"call\",\"summary\":\"The renewal\"}}"}}]},
        {"role": "tool", "tool_call_id": "form_4", "name": "add_record", "content": "The form was shown to the user, and they discarded it. This is finished."},
        {"role": "user", "content": "Tom Reed moved to Hooli"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "form_7", "type": "function", "function": {"name": "change_record", "arguments": "{\"collection\":\"contacts.people\",\"record\":\"Tom Reed\",\"values\":{\"company\":\"Hooli\"}}"}}]},
        {"role": "tool", "tool_call_id": "form_7", "name": "change_record", "content": "The form was shown to the user. Saving it is theirs to do. This is finished."},
        {"role": "user", "content": "which Ana is at Umbrella?"},
        {"role": "assistant", "content": "Ana Souza is at Umbrella."},
      ],
    },
    a_reply_of_this_turn: {
      app: "followups",
      before: 10,
      thread: [
        {"role": "user", "content": "add Bruno Dias from Acme, bruno@acme.example"},
        {"role": "assistant", "content": "I filled in a new person for Contacts. It is not saved yet: check it and press Save.\n\n- Name: Bruno Dias\n- Email: bruno@acme.example\n- Company: Acme"},
        {"role": "assistant", "content": "You saved Bruno Dias to Contacts."},
        {"role": "user", "content": "I talked to Tom Reed today about the renewal"},
        {"role": "assistant", "content": "I filled in a new conversation for Follow-ups. It is not saved yet: check it and press Save.\n\n- Person: Tom Reed\n- Date: Sunday 2026-12-06 (today)\n- Kind: Call\n- Summary: The renewal"},
        {"role": "assistant", "content": "You discarded the new conversation. Nothing in Follow-ups changed."},
        {"role": "user", "content": "Tom Reed moved to Hooli"},
        {"role": "assistant", "content": "I filled in a change to Tom Reed in Contacts. It is not saved yet: check it and press Save.\n\n- Company: Globex → Hooli"},
        {"role": "user", "content": "which Ana is at Umbrella?"},
        {"role": "assistant", "content": "Ana Souza is at Umbrella."},
        {"role": "user", "content": "add Mara"},
        {"role": "assistant", "content": "I filled in a new person for Contacts. It is not saved yet: check it and press Save.\n\n- Name: Bruno Dias\n- Email: bruno@acme.example\n- Company: Acme"},
      ],
      seen: [
        {"role": "user", "content": "add Bruno Dias from Acme, bruno@acme.example"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "form_1", "type": "function", "function": {"name": "add_record", "arguments": "{\"collection\":\"contacts.people\",\"values\":{\"name\":\"Bruno Dias\",\"email\":\"bruno@acme.example\",\"company\":\"Acme\"}}"}}]},
        {"role": "tool", "tool_call_id": "form_1", "name": "add_record", "content": "The form was shown to the user, and they saved it. This is finished."},
        {"role": "user", "content": "I talked to Tom Reed today about the renewal"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "form_4", "type": "function", "function": {"name": "add_record", "arguments": "{\"collection\":\"interactions\",\"values\":{\"person\":\"Tom Reed\",\"date\":\"2026-12-06\",\"kind\":\"call\",\"summary\":\"The renewal\"}}"}}]},
        {"role": "tool", "tool_call_id": "form_4", "name": "add_record", "content": "The form was shown to the user, and they discarded it. This is finished."},
        {"role": "user", "content": "Tom Reed moved to Hooli"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "form_7", "type": "function", "function": {"name": "change_record", "arguments": "{\"collection\":\"contacts.people\",\"record\":\"Tom Reed\",\"values\":{\"company\":\"Hooli\"}}"}}]},
        {"role": "tool", "tool_call_id": "form_7", "name": "change_record", "content": "The form was shown to the user. Saving it is theirs to do. This is finished."},
        {"role": "user", "content": "which Ana is at Umbrella?"},
        {"role": "assistant", "content": "Ana Souza is at Umbrella."},
        {"role": "user", "content": "add Mara"},
        {"role": "assistant", "content": "I filled in a new person for Contacts. It is not saved yet: check it and press Save.\n\n- Name: Bruno Dias\n- Email: bruno@acme.example\n- Company: Acme"},
      ],
    },
    two_things_with_one_label: {
      app: "library",
      before: 6,
      thread: [
        {"role": "user", "content": "change Penguin's notes to new imprint"},
        {"role": "assistant", "content": "I filled in a change to Penguin in Library. It is not saved yet: check it and press Save.\n\n- Notes: old → new imprint"},
        {"role": "user", "content": "change Ursula Le Guin's notes to new imprint"},
        {"role": "assistant", "content": "I filled in a change to Ursula Le Guin in Library. It is not saved yet: check it and press Save.\n\n- Notes: old → new imprint"},
        {"role": "user", "content": "change Pelican's notes to new imprint"},
        {"role": "assistant", "content": "I filled in a change to Pelican in Library. It is not saved yet: check it and press Save.\n\n- Notes: old → new imprint"},
      ],
      seen: [
        {"role": "user", "content": "change Penguin's notes to new imprint"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "form_1", "type": "function", "function": {"name": "change_record", "arguments": "{\"collection\":\"publishers\",\"record\":\"Penguin\",\"values\":{\"notes\":\"new imprint\"}}"}}]},
        {"role": "tool", "tool_call_id": "form_1", "name": "change_record", "content": "The form was shown to the user. Saving it is theirs to do. This is finished."},
        {"role": "user", "content": "change Ursula Le Guin's notes to new imprint"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "form_3", "type": "function", "function": {"name": "change_record", "arguments": "{\"collection\":\"authors\",\"record\":\"Ursula Le Guin\",\"values\":{\"notes\":\"new imprint\"}}"}}]},
        {"role": "tool", "tool_call_id": "form_3", "name": "change_record", "content": "The form was shown to the user. Saving it is theirs to do. This is finished."},
        {"role": "user", "content": "change Pelican's notes to new imprint"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "form_5", "type": "function", "function": {"name": "change_record", "arguments": "{\"collection\":\"authors\",\"record\":\"Pelican\",\"values\":{\"notes\":\"new imprint\"}}"}}]},
        {"role": "tool", "tool_call_id": "form_5", "name": "change_record", "content": "The form was shown to the user. Saving it is theirs to do. This is finished."},
      ],
    },
  };

  test("with no former labels, and with labels that only know today's, byte for byte", () => {
    fresh();
    if (!m.appById("followups")) assert.ok(m.installApp("followups").ok);
    const named = { id: "name", label: "Name", type: "text", required: true };
    const shelf = (id: string, singular: string): ThingDef => ({ id, label: `${singular[0]!.toUpperCase()}${singular.slice(1)}s`, singular, plural: `${singular}s`, titleField: "name", fields: [named, { id: "notes", label: "Notes", type: "longText" }] });
    write({ id: "library", name: "Library", description: "Who wrote it and who printed it.", icon: "box", version: 1, collections: [shelf("authors", "author"), shelf("publishers", "publisher")] });
    // Which of the two a change was to is read off the rows.
    const library = m.appById("library")!;
    assert.ok(r.createRow(library, "authors", { name: "Ursula Le Guin", notes: "old" }, NOW).ok);
    assert.ok(r.createRow(library, "publishers", { name: "Penguin", notes: "old" }, NOW).ok);

    // What the kept versions answer for an app that has none: each field
    // and each choice under the one label it has.
    const todays: Labels = {
      fields: (of, collection) => Object.fromEntries((of.manifest.collections.find((c) => c.id === collection)?.fields ?? []).map((f) => [f.id, [f.label]])),
      options: (of, collection, field) => {
        const f = of.manifest.collections.find((c) => c.id === collection)?.fields.find((one) => one.id === field);
        return Object.fromEntries((f && (f.type === "select" || f.type === "multiSelect") ? f.options : []).map((o) => [o.value, [o.label]]));
      },
    };
    for (const [name, pinned] of Object.entries(PINNED)) {
      const of = m.appById(pinned.app)!;
      const was = JSON.stringify(pinned.seen);
      assert.equal(JSON.stringify(t.formsAsCalls(copy(pinned.thread), pinned.before, of)), was, name);
      assert.equal(JSON.stringify(t.formsAsCalls(copy(pinned.thread), pinned.before, of, todays)), was, `${name}, with today's labels`);
    }
    assert.equal(callsIn(PINNED.saved_discarded_and_waiting!.seen as Msg[]).length, 3, "and what is pinned is the forms as calls, not a thread left alone");
    r.closeAppData();
    rmSync(join(m.appsDir(), "library"), { recursive: true, force: true });
    m.forgetLoadedApps();
  });
});

describe("names in a message, after what rows are called changed", () => {
  test("the titles are read again once the app is forgotten, and not before", () => {
    const travel = (fields: FieldDef[]): AppDef => ({ id: "travel", name: "Travel", description: "Where I went.", icon: "box", version: 1, collections: [{ id: "trips", label: "Trips", singular: "trip", plural: "trips", fields }] });
    const place = { id: "place", label: "Place", type: "text" };
    const companion = { id: "companion", label: "With", type: "text" };
    write(travel([place, companion]));
    const trips = () => m.appById("travel")!;
    // Called by nothing, so a trip goes by the first thing it says.
    assert.ok(r.createRow(trips(), "trips", { place: "Lisbon", companion: "Marta Nunes" }, NOW).ok);
    const named = (said: string): string[] => x.namedIn(said, trips()).map((n) => n.title);
    assert.deepEqual(named("what about Lisbon?"), ["Lisbon"]);

    write(travel([companion]));
    assert.equal(x.syncIndex().includes("travel"), false, "nothing about the rows' file moved, so they are not read again");
    assert.deepEqual(named("what about Lisbon?"), ["Lisbon"], "and the trip still answers to what it used to be called");

    x.forgetIndexFor("travel");
    assert.deepEqual(named("what about Lisbon?"), []);
    assert.deepEqual(named("I saw Marta Nunes again"), ["Marta Nunes"]);
    assert.equal(x.syncIndex().includes("travel"), false, "read once, not on every look");
    assert.doesNotThrow(() => x.forgetIndexFor("no_such_app"));
    r.closeAppData();
    rmSync(join(m.appsDir(), "travel"), { recursive: true, force: true });
    m.forgetLoadedApps();
  });
});
