import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A change to an app that has rows, from the review to the press.
 *
 * What breaks quietly here: a removed field's values gone from the rows, or
 * not back when the field is; a relabel moving the id values are kept
 * under; a row that can no longer be edited because of what it still
 * holds; names kept as text read as the ids of people; a choice taken away
 * from under the rows that chose it; a new field, thing or option given an
 * old one's id and showing its values as its own; a count the person read
 * that is no longer true at the press; half a change on disk when the new
 * app does not load, or a form put away for a change that never happened;
 * an undo that cannot be undone; a guide somebody wrote replaced by the
 * harness's; a difference between the two apps that no line of the review
 * says; and names in a message looked up against what rows used to be
 * called.
 *
 * Every app here is made through a draft and added, and every change goes
 * through the working copy, the review and Approve. There is no model: the
 * keeper's tools are called as a script would call them.
 *
 * The shipped apps are read from `examples/apps/` in the checkout: that the
 * two that ship cannot be changed is part of what this measures.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-change-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
delete process.env.ENIO_BUILTIN_APPS;
delete process.env.ENIO_APPS_DIR;
delete process.env.ENIO_ROUTING;
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });

const c = await import("./apps/change.js");
const dr = await import("./apps/drafts.js");
const d = await import("./apps/design.js");
const m = await import("./apps/manifest.js");
const r = await import("./apps/records.js");
const x = await import("./apps/cross-index.js");
const v = await import("./apps/versions.js");
const t = await import("./tools/records.js");
const { AppManifest } = await import("./apps/schema/app.js");
const { closeDb } = await import("./memory/db.js");
after(() => {
  c.setAfterWriteForTest(null);
  t.setRecordScope(null);
  t.setFormerLabels(null);
  r.closeAppData();
  x.closeIndex();
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

const NOW = new Date(2026, 10, 28, 14, 30);
type Made = import("./apps/design.js").Design;
type Manifest = import("./apps/schema/app.js").AppManifest;
type Preview = import("./apps/change.js").ChangePreview;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const pretty = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const THREE = ["app.json", "SKILL.md", "design.json"];
/** Whoever runs as root is not stopped by a folder that cannot be written,
 *  so what a refused write leaves cannot be made to happen. */
const asRoot = process.getuid?.() === 0;

/** Books that are called by their title, and visits that are called by
 *  nothing: between them everything a change is held to. A date two views
 *  are built on, a tick one of them leaves out by, choices, a person kept
 *  as a name, entries dated by their first date, and a field that points
 *  from one thing at the other with a view that counts through it. */
const shelf = (name: string) => ({
  name,
  icon: "book-open",
  things: [
    {
      singular: "book",
      plural: "books",
      calledBy: "title",
      fields: [
        { label: "Title", type: "text" },
        { label: "Pages", type: "number" },
        { label: "Finished", type: "date" },
        { label: "Read", type: "yes_no" },
        { label: "Genre", type: "choice", options: ["Novel", "Essays", "Poetry"] },
        { label: "Lent to", type: "person" },
        { label: "Notes", type: "long_text" },
      ],
    },
    {
      singular: "visit",
      plural: "visits",
      calledBy: null,
      fields: [
        { label: "Place", type: "text" },
        { label: "With", type: "text" },
        { label: "On", type: "date" },
        { label: "Next", type: "date" },
        { label: "Kind", type: "choice", options: ["Coffee", "Lunch"] },
        { label: "Book", type: "belongs_to", to: "books" },
      ],
    },
  ],
  views: [
    { template: "all", thing: "books" },
    { template: "recent", thing: "books", date: "finished" },
    { template: "due", thing: "books", date: "finished", flag: "read" },
    { template: "all", thing: "visits" },
    { template: "recent", thing: "visits", date: "on" },
    { template: "last_per", thing: "books", from: "visits", via: "book", date: "on" },
  ],
  example: "I finished Solaris last night",
});

const loaded = (id: string) => {
  const app = m.appById(id);
  assert.ok(app, `${id} is loaded: ${JSON.stringify(m.loadApps().problems)}`);
  return app;
};
/** A row added the way a saved form adds it: checked first, then written. */
function addRow(appId: string, ref: string, values: Record<string, unknown>) {
  const app = loaded(appId);
  const checked = r.checkValues(app, ref, values, { whole: true, now: NOW });
  assert.deepEqual([checked.problems, checked.unresolved], [[], []], JSON.stringify(values));
  const written = r.createRow(app, ref, checked.data, NOW);
  assert.ok(written.ok);
  return written.row;
}
/** An app that is there, with three books and two visits in it. */
function made(name: string): string {
  const draft = dr.createDraft({ design: shelf(name) });
  assert.deepEqual(dr.viewDraft(draft).issues, [], "the design is sound");
  const done = dr.addDraft(draft.id, draft.rev);
  assert.ok(done.ok, JSON.stringify(done));
  addRow(done.appId, "books", { title: "Dune", pages: 412, finished: "2026-11-01", read: true, genre: "novel", lent_to: "Tom" });
  addRow(done.appId, "books", { title: "Emma", pages: 474, genre: "novel" });
  addRow(done.appId, "books", { title: "Walden", pages: 352, genre: "essays" });
  addRow(done.appId, "visits", { place: "Lisbon", with: "Marta Nunes", on: "2026-11-02", kind: "coffee" });
  addRow(done.appId, "visits", { place: "Porto", with: "Rui Costa", kind: "coffee" });
  return done.appId;
}
/** The working copy after one save, as the editor makes it: the design it
 *  was shown, changed, with every id sent back as it came. */
function edit(appId: string, change: (design: Made) => void) {
  const started = dr.startChange(appId);
  assert.ok(started.ok, JSON.stringify(started));
  const design = clone(started.draft.design);
  change(design);
  const saved = dr.saveDraft(started.draft.id, started.draft.rev, design);
  assert.ok(saved.ok, JSON.stringify(saved));
  return saved.draft;
}
const thingOf = (design: Made, id: string) => design.things.find((thing) => thing.id === id)!;
const fieldOf = (design: Made, thing: string, id: string) => thingOf(design, thing).fields.find((f) => f.id === id)!;
const without = (thing: string, id: string) => (design: Made) => {
  thingOf(design, thing).fields = thingOf(design, thing).fields.filter((f) => f.id !== id);
};
const withField = (thing: string, field: Record<string, unknown>) => (design: Made) => {
  thingOf(design, thing).fields.push({ id: "", required: false, ...field } as Made["things"][number]["fields"][number]);
};

function review(draftId: string): Preview {
  const seen = c.previewChange(draftId);
  assert.ok(seen.ok, JSON.stringify(seen));
  return seen.preview;
}
/** The press, on what the review just showed. */
function approve(draftId: string) {
  const draft = dr.getDraft(draftId);
  assert.ok(draft);
  const preview = review(draftId);
  assert.deepEqual(preview.refusals, [], "nothing stops it");
  const done = c.approveChange(draftId, draft.rev, preview.digest);
  assert.ok(done.ok, JSON.stringify(done));
  return { done, preview };
}
/** A change made and approved in one go. */
const apply = (appId: string, change: (design: Made) => void) => approve(edit(appId, change).id);
/** The review's rows as lines, for reading in an assertion. */
const lines = (preview: Preview): string[] => preview.rows.map((row) => `${row.status} ${row.kind}: ${row.before ?? "-"} > ${row.after ?? "-"}`);
const rowFor = (preview: Preview, kind: string, field?: string) => {
  const row = preview.rows.find((one) => one.kind === kind && (field === undefined || one.field === field));
  assert.ok(row, `a ${kind} row${field ? ` for ${field}` : ""}: ${JSON.stringify(lines(preview))}`);
  return row;
};
/** Every file of an app's definition, its kept versions with them, and
 *  not its rows: what "nothing was written" is checked against. */
function definition(appId: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (at: string, rel: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.name.startsWith("data.db")) continue;
      if (entry.isDirectory()) walk(join(at, entry.name), `${rel}${entry.name}/`);
      else out[`${rel}${entry.name}`] = readFileSync(join(at, entry.name), "utf8");
    }
  };
  walk(loaded(appId).dir, "");
  return out;
}
const row = (appId: string, ref: string, title: string) => {
  const collection = loaded(appId).collections.find((one) => one.id === ref)!;
  const found = r.listRows(loaded(appId), ref).find((one) => r.titleOf(collection, one) === title);
  assert.ok(found, title);
  return found;
};
/** A row as the window is handed it. */
const shown = (appId: string, ref: string, title: string) => r.currentValues(loaded(appId).collections.find((one) => one.id === ref)!, row(appId, ref, title).data);
/** The window's Save on a row: everything it holds posted back, with the
 *  row as it is stored beside it (PATCH /apps/:id/records/:rid). */
function patch(appId: string, ref: string, id: string, values: Record<string, unknown>) {
  const app = loaded(appId);
  const before = r.getRow(app, ref, id);
  const checked = r.checkValues(app, ref, values, { whole: false, now: NOW, stored: before?.data });
  if (checked.problems.length > 0 || checked.unresolved.length > 0) return { ok: false as const, reason: checked.problems.join(" ") };
  return r.updateRow(app, ref, id, checked.data, NOW);
}
const kept = (appId: string): string[] => {
  const dir = join(loaded(appId).dir, ".versions");
  return existsSync(dir) ? readdirSync(dir).sort() : [];
};

describe("a field taken out and put back", () => {
  test("its values stay in the rows unshown, such a row can still be edited, and Put back brings every one of them back", () => {
    const id = made("Shelf Removal");
    const dune = row(id, "books", "Dune");
    // A card and a window drawn before the change, still on screen after it.
    const card = r.propose(loaded(id), { ref: "books", recordId: dune.id, values: { notes: "A desert." }, sessionId: "s-card", request: null });
    const windowBefore = { ...dune.data };

    const draft = edit(id, without("books", "pages"));
    const preview = review(draft.id);
    const gone = rowFor(preview, "field", "pages");
    assert.deepEqual([gone.status, gone.before, gone.after, gone.thing], ["removed", "Pages (a number)", null, "books"]);
    assert.equal(gone.data, "3 books have one. The values are kept, not shown, and come back with Put back.");
    // What nobody asked for and the change brings: said under the row.
    assert.deepEqual(gone.also, [
      'The view "Recent books" will show Finished, Title, Read, Genre and Lent to.',
      'The view "Books due" will show Finished, Title, Read, Genre and Lent to.',
      'The view "Books with last visit" will show Title, Finished, Read and Last on.',
    ]);
    assert.deepEqual([preview.from, preview.to, preview.forms, preview.nothing, preview.undo], [0, 1, 0, false, false]);
    assert.deepEqual(lines(preview), ["removed field: Pages (a number) > -"]);

    const { done } = approve(draft.id);
    assert.equal(done.version, 1);
    assert.equal(loaded(id).manifest.version, 1);
    assert.equal(loaded(id).collections[0]!.fields.some((f) => f.id === "pages"), false);
    assert.deepEqual(kept(id), ["0"]);
    assert.equal(dr.changeOf(id), null, "the working copy went with the press");

    // Raw, the rows hold what they held.
    assert.deepEqual(r.listRows(loaded(id), "books").map((one) => one.data.pages).sort(), [352, 412, 474]);
    // What leaves does not: the window's row, and a card for a change to it.
    assert.equal("pages" in shown(id, "books", "Dune"), false);
    const widget = t.formWidget(loaded(id), r.getProposal(loaded(id), card.id)!);
    assert.ok(widget);
    assert.equal("pages" in widget.values, false);
    assert.equal(widget.fields.some((f: { id: string }) => f.id === "pages"), false);

    // The window as it is now posts the row it was handed, one field changed.
    const now = patch(id, "books", dune.id, { ...shown(id, "books", "Dune"), lent_to: "Ana" });
    assert.ok(now.ok, JSON.stringify(now));
    // A window still open from before posts the old key back too.
    const old = patch(id, "books", dune.id, { ...windowBefore, lent_to: "Ana", notes: "Arrakis." });
    assert.ok(old.ok, JSON.stringify(old));
    assert.deepEqual([row(id, "books", "Dune").data.pages, row(id, "books", "Dune").data.notes, row(id, "books", "Dune").data.lent_to], [412, "Arrakis.", "Ana"], "the edit was written on the whole row");
    // And the card drawn before saves.
    assert.ok(r.settleProposal(loaded(id), card.id, { save: { ...windowBefore, notes: "A desert." } }, NOW).ok);
    assert.equal(row(id, "books", "Dune").data.pages, 412);

    // Put back: offered with the count, an ordinary change, and nothing is back until it is approved.
    const again = dr.startChange(id);
    assert.ok(again.ok);
    assert.deepEqual(dr.viewDraft(again.draft).removed?.map((one) => [one.thing, one.field.id, one.label, one.rows]), [["books", "pages", "Pages", 3]]);
    const back = dr.putBackField(again.draft.id, again.draft.rev, "books", "pages");
    assert.ok(back.ok, JSON.stringify(back));
    const second = review(back.draft.id);
    const returned = rowFor(second, "field", "pages");
    assert.deepEqual([returned.status, returned.before, returned.after], ["added", null, "Pages (a number)"]);
    assert.equal(returned.data, "3 books get theirs back.");
    assert.equal("pages" in shown(id, "books", "Emma"), false, "not back before the press");
    assert.equal(approve(back.draft.id).done.version, 2);
    assert.deepEqual(
      ["Dune", "Emma", "Walden"].map((title) => shown(id, "books", title).pages),
      [412, 474, 352],
    );
    assert.deepEqual(kept(id), ["0", "1"]);
    assert.equal(v.cannotChange(loaded(id)), null);
    // The design a change writes is stamped with the app.json beside it,
    // as the one Add wrote was: a later Enio tells this pair from an edit by it.
    const written = JSON.parse(readFileSync(join(loaded(id).dir, "design.json"), "utf8")) as Record<string, unknown>;
    assert.equal(written.made, v.madeStamp(written, readFileSync(join(loaded(id).dir, "app.json"), "utf8")));
    assert.equal("made" in v.designOf(loaded(id)), false, "and the stamp is no part of the design");
  });

  test("put back, a field entries were called by comes back last, and the review says their names stay", () => {
    const id = made("Shelf Named");
    // Taking it out says the names change.
    const out = edit(id, without("visits", "place"));
    assert.ok(rowFor(review(out.id), "field", "place").also?.includes("Each visit was called by its Place, and will be called by its With."));
    approve(out.id);
    assert.deepEqual(r.listRows(loaded(id), "visits").map((one) => r.titleOf(loaded(id).collections[1]!, one)).sort(), ["Marta Nunes", "Rui Costa"]);

    // Put back, it goes after the fields there are, so they do not change
    // back. Said, where "2 visits get theirs back" alone read as if they did.
    const again = dr.startChange(id);
    assert.ok(again.ok);
    const back = dr.putBackField(again.draft.id, again.draft.rev, "visits", "place");
    assert.ok(back.ok, JSON.stringify(back));
    const returned = rowFor(review(back.draft.id), "field", "place");
    assert.equal(returned.data, "2 visits get theirs back.");
    assert.ok(returned.also?.includes("Each visit stays called by its With: Place comes back after the fields visits have now."), JSON.stringify(returned.also));
    assert.deepEqual(review(back.draft.id).refusals, []);
    approve(back.draft.id);
    assert.deepEqual(loaded(id).collections[1]!.fields.map((f) => f.id), ["with", "on", "next", "kind", "book", "place"]);
    assert.deepEqual(r.listRows(loaded(id), "visits").map((one) => r.titleOf(loaded(id).collections[1]!, one)).sort(), ["Marta Nunes", "Rui Costa"], "and they did stay");

    // Not said of a field that named nothing, nor of one that is new.
    const other = made("Shelf Named Too");
    apply(other, without("visits", "with"));
    const copy = dr.startChange(other);
    assert.ok(copy.ok);
    const second = dr.putBackField(copy.draft.id, copy.draft.rev, "visits", "with");
    assert.ok(second.ok, JSON.stringify(second));
    const more = dr.saveDraft(second.draft.id, second.draft.rev, (() => { const design = clone(second.draft.design); withField("visits", { label: "Host", type: "text" })(design); return design; })());
    assert.ok(more.ok, JSON.stringify(more));
    const quiet = review(more.draft.id);
    for (const field of ["with", "host"]) assert.equal((rowFor(quiet, "field", field).also ?? []).some((line) => line.includes("stays called by")), false, field);
  });

  test("the review counts what the rows hold, not how many rows there are", () => {
    const id = made("Shelf Counts");
    const one = review(edit(id, without("books", "finished")).id);
    const gone = rowFor(one, "field", "finished");
    assert.equal(gone.data, "1 book has one. The value is kept, not shown, and comes back with Put back.");
    // The views built on that date go with it, and that is said under it.
    assert.deepEqual(gone.also?.slice(0, 2), ['The view "Recent books" goes with it.', 'The view "Books due" goes with it.']);
    assert.equal(one.rows.some((each) => each.kind === "view"), false, "a view that goes with its field is not a row of its own");
    assert.deepEqual(one.refusals, []);
    dr.discardDraft(dr.changeOf(id)!.id);

    // A field nobody filled in: nothing to say about values.
    const two = review(edit(id, without("books", "notes")).id);
    assert.equal(rowFor(two, "field", "notes").data, undefined);
    dr.discardDraft(dr.changeOf(id)!.id);

    // A field put in where there are rows says how many will have none.
    const three = review(edit(id, withField("books", { label: "Rating", type: "number" })).id);
    assert.deepEqual(lines(three), ["added field: - > Rating (a number)"]);
    assert.equal(rowFor(three, "field", "rating").data, "The 3 books you have will have none until you fill it in.");
  });
});

describe("what a change may do to a field the app has", () => {
  test("a relabel keeps the id, and every value is still read", () => {
    const id = made("Shelf Relabel");
    const draft = edit(id, (design) => {
      fieldOf(design, "books", "pages").label = "Length";
    });
    const preview = review(draft.id);
    assert.deepEqual(lines(preview), ["changed field: Pages (a number) > Length (a number)"]);
    assert.equal(preview.rows[0]!.data, undefined, "a relabel touches no row");
    approve(draft.id);
    const field = loaded(id).collections[0]!.fields.find((f) => f.label === "Length");
    assert.equal(field?.id, "pages");
    assert.deepEqual(
      ["Dune", "Emma", "Walden"].map((title) => shown(id, "books", title).pages),
      [412, 474, 352],
    );
    assert.deepEqual(r.heldKeys(loaded(id), "books").pages, 3);
  });

  test("a relabel of a date is followed through the views built on it, and each is a row", () => {
    const id = made("Shelf Dates");
    const preview = review(
      edit(id, (design) => {
        fieldOf(design, "visits", "on").label = "Day";
      }).id,
    );
    assert.deepEqual(lines(preview), [
      'changed view: Books with last visit, with the column "Last on" > Books with last visit, with the column "Last day"',
      "changed field: On (a date) > Day (a date)",
      "changed view: Recent visits: The newest visits first, by on. > Recent visits: The newest visits first, by day.",
    ]);
    assert.deepEqual(preview.refusals, []);
  });

  test("made needed: the rows without it are counted and stay as they are, and such a row still saves another field", () => {
    const id = made("Shelf Needed");
    const draft = edit(id, (design) => {
      fieldOf(design, "books", "lent_to").required = true;
    });
    const preview = review(draft.id);
    const needed = rowFor(preview, "field", "lent_to");
    assert.deepEqual([needed.status, needed.before, needed.after], ["changed", "Lent to (text)", "Lent to (text, needed)"]);
    assert.equal(needed.data, "2 books have none. They stay as they are; a new one will need it.");
    approve(draft.id);

    const emma = row(id, "books", "Emma");
    assert.equal(emma.data.lent_to, undefined);
    const saved = patch(id, "books", emma.id, { ...shown(id, "books", "Emma"), pages: 480 });
    assert.ok(saved.ok, JSON.stringify(saved));
    assert.equal(row(id, "books", "Emma").data.pages, 480);
    // A new one is asked for it.
    assert.deepEqual(r.checkValues(loaded(id), "books", { title: "Ulysses" }, { whole: true, now: NOW }).problems, ["Lent to is needed."]);
  });

  test("names kept as text cannot become people from Contacts: the comparison refuses it, whoever asked", () => {
    const id = made("Shelf People");
    const app = loaded(id);
    // Not through the working copy, which puts the kind back: the two apps
    // as a change by any other road would leave them.
    const design = clone(v.designOf(app));
    fieldOf(design, "books", "lent_to").fromContacts = true;
    const candidate = AppManifest.parse(d.compileDesign(d.normalizeDesign(design, { pins: v.pinsOf(app) }).design).manifest);
    assert.equal(candidate.collections[0]!.fields.find((f) => f.id === "lent_to")?.type, "reference", "the same field, another stored kind");
    const compared = c.compare(app.manifest, candidate);
    assert.deepEqual(compared.refusals, ["Lent to keeps where its people come from: that cannot be changed once the app has rows. Add a new field instead."]);
    assert.deepEqual(
      compared.rows.filter((one) => one.kind === "field").map((one) => [one.before, one.after]),
      [["Lent to (text)", "Lent to (a person from your Contacts)"]],
    );

    // Any other kind, and what a field belongs to, the same way.
    const kinds = clone(app.manifest);
    Object.assign(kinds.collections[0]!.fields[1]!, { type: "text" });
    assert.deepEqual(c.compare(app.manifest, AppManifest.parse(kinds)).refusals, ["Pages keeps its kind: a field's kind cannot be changed once the app has rows. Add a new field instead."]);
    const target = clone(app.manifest);
    Object.assign(target.collections[1]!.fields.find((f) => f.id === "book")!, { collection: "visits" });
    assert.deepEqual(c.compare(app.manifest, AppManifest.parse(target)).refusals, ["Book keeps what it belongs to: that cannot be changed once the app has rows. Add a new field instead."]);

    // And through the working copy the tick does not hold, so there is nothing to review.
    const draft = edit(id, (made) => {
      fieldOf(made, "books", "lent_to").fromContacts = true;
    });
    assert.equal(review(draft.id).nothing, true);
    const pressed = c.approveChange(draft.id, draft.rev, review(draft.id).digest);
    assert.equal(pressed.ok === false && pressed.code, "refused", "a change of nothing is not a version");
    assert.deepEqual(kept(id), []);
  });

  test("what stays as it is for an app with rows is refused by the comparison, each in a sentence", () => {
    const app = loaded(made("Shelf Fixed"));
    const refusalsOf = (change: (manifest: Manifest) => void): string[] => {
      const candidate = clone(app.manifest);
      change(candidate);
      return c.compare(app.manifest, AppManifest.parse(candidate)).refusals;
    };
    assert.deepEqual(
      refusalsOf((a) => (a.collections = a.collections.slice(0, 1))),
      ["Visits cannot be taken out of Shelf Fixed here yet."],
    );
    assert.deepEqual(
      refusalsOf((a) => Object.assign(a.collections[0]!, { singular: "novel", plural: "novels", label: "Novels" })),
      ["Books keep their name: what a thing is called cannot be changed once the app has rows."],
    );
    assert.deepEqual(
      refusalsOf((a) => (a.collections[0]!.titleField = "lent_to")),
      ["What books are called by cannot be changed once the app has rows."],
    );
    assert.deepEqual(
      refusalsOf((a) => (a.collections[0]!.fields = a.collections[0]!.fields.filter((f) => f.id !== "title"))).slice(0, 1),
      ["Title is what books are called by, so it cannot be taken out."],
    );
    assert.deepEqual(
      refusalsOf((a) => a.collections[0]!.fields.reverse()),
      ["The fields of books keep their order: it cannot be changed once the app has rows."],
    );
    assert.deepEqual(
      refusalsOf((a) => Object.assign(a, { name: "Library", icon: "star", example: "what am I reading?" })),
      ["Shelf Fixed's name, icon and example cannot be changed here yet."],
    );
    assert.deepEqual(
      refusalsOf((a) => a.words.push("novels")),
      ["Shelf Fixed's words cannot be changed here yet."],
    );
    assert.deepEqual(
      refusalsOf((a) => (a.description = "Everything I read.")),
      ["Shelf Fixed's description cannot be changed here yet."],
    );
    assert.deepEqual(
      refusalsOf((a) => (a.id = "library")),
      ["This would be another app, not a change to Shelf Fixed."],
    );
    // A long text made needed on entries would give every one of them a name.
    const titled = refusalsOf((a) => {
      a.collections[1]!.fields.push({ id: "remarks", label: "Remarks", type: "longText", required: true, hidden: false });
      a.collections[1]!.titleField = "remarks";
    });
    assert.deepEqual(titled, ["Every visit would be called by its Remarks, and what visits are called by cannot be changed once the app has rows. Add Remarks without making it needed."]);
    // What the checker says of the candidate is a refusal as it is said.
    assert.deepEqual(c.compare(app.manifest, app.manifest, { issues: ["Give the app a name."] }).refusals, ["Give the app a name."]);
  });
});

describe("an option of a choice", () => {
  test("one that rows hold cannot be taken away, and the refusal says how many; one nobody holds can", () => {
    const id = made("Shelf Options");
    const before = definition(id);
    const held = edit(id, (design) => {
      const kind = fieldOf(design, "visits", "kind");
      kind.options = kind.options!.filter((o) => o.value !== "coffee");
    });
    const preview = review(held.id);
    assert.deepEqual(preview.refusals, ["2 visits are Coffee. Change those first, or rename the option."]);
    assert.deepEqual(lines(preview), ["removed option: Coffee (an option of Kind) > -"]);
    const pressed = c.approveChange(held.id, held.rev, preview.digest);
    assert.equal(pressed.ok === false && pressed.code, "refused");
    assert.equal(pressed.ok === false && pressed.reason, "2 visits are Coffee. Change those first, or rename the option.");
    assert.deepEqual(definition(id), before, "nothing was written");
    assert.deepEqual(kept(id), []);
    assert.ok(dr.discardDraft(held.id));

    // One row that holds it is one too many, and it is said as one.
    const genre = review(
      edit(id, (design) => {
        const field = fieldOf(design, "books", "genre");
        field.options = field.options!.filter((o) => o.value !== "essays");
      }).id,
    );
    assert.deepEqual(genre.refusals, ["1 book is Essays. Change that first, or rename the option."]);
    dr.discardDraft(dr.changeOf(id)!.id);

    // Nobody holds Lunch: it goes. Coffee is renamed and keeps its rows. Tea is new.
    const free = edit(id, (design) => {
      const kind = fieldOf(design, "visits", "kind");
      kind.options = kind.options!.filter((o) => o.value !== "lunch");
      kind.options[0]!.label = "Espresso";
      kind.options.push({ value: "", label: "Tea" });
    });
    const second = review(free.id);
    assert.deepEqual(lines(second), ["changed option: Coffee (an option of Kind) > Espresso (an option of Kind)", "removed option: Lunch (an option of Kind) > -", "added option: - > Tea (an option of Kind)"]);
    assert.equal(second.rows[0]!.data, "2 visits are Coffee, and will read Espresso.");
    assert.deepEqual([second.rows[1]!.data, second.rows[2]!.data], [undefined, undefined]);
    approve(free.id);
    const kind = loaded(id).collections[1]!.fields.find((f) => f.id === "kind")!;
    assert.deepEqual(kind.type === "select" && kind.options.map((o) => [o.value, o.label]), [["coffee", "Espresso"], ["tea", "Tea"]]);
    assert.deepEqual(r.heldOptions(loaded(id), "visits", "kind"), { coffee: 2 }, "the rows hold the value they held");
  });

  test("a choice put back comes back with every option its rows hold, or not at all", () => {
    const id = made("Shelf Options Back");
    apply(id, without("books", "genre"));
    assert.deepEqual(r.heldOptions(loaded(id), "books", "genre"), { novel: 2, essays: 1 }, "taken out, the rows still hold their choices");
    const started = dr.startChange(id);
    assert.ok(started.ok);
    const back = dr.putBackField(started.draft.id, started.draft.rev, "books", "genre");
    assert.ok(back.ok, JSON.stringify(back));
    assert.equal(rowFor(review(back.draft.id), "field", "genre").data, "3 books get theirs back.");
    assert.deepEqual(review(back.draft.id).refusals, []);

    // Put back with one of its options left off, in the same change.
    const design = clone(back.draft.design);
    const genre = fieldOf(design, "books", "genre");
    genre.options = genre.options!.filter((o) => o.value !== "essays");
    const short = dr.saveDraft(back.draft.id, back.draft.rev, design);
    assert.ok(short.ok, JSON.stringify(short));
    assert.deepEqual(review(short.draft.id).refusals, ["1 book is Essays. Change that first, or rename the option."]);
  });

  test("one that a waiting form holds is as much in use as one a row holds", () => {
    const id = made("Shelf Waiting Option");
    r.propose(loaded(id), { ref: "visits", recordId: null, values: { place: "Faro", kind: "lunch" }, sessionId: "s-lunch", request: null });
    const preview = review(
      edit(id, (design) => {
        const kind = fieldOf(design, "visits", "kind");
        kind.options = kind.options!.filter((o) => o.value !== "lunch");
      }).id,
    );
    assert.deepEqual(preview.refusals, ["A visit form waiting in a conversation is Lunch. Save or discard it first, or rename the option."]);
  });
});

describe("a field and an option called Constructor", () => {
  // Every plain object answers "constructor" with a function. A table of
  // counts read by that name without asking whether the entry is its own
  // counts garbage: a held option was removed with no refusal, and a field's
  // values were never offered back.
  //
  // No new field or option is given that id any more (it is constructor_2),
  // so both tests are about an app made before that, which has it pinned.
  const grid = (name: string) => ({
    name,
    things: [
      {
        singular: "team",
        plural: "teams",
        calledBy: "name",
        fields: [
          { label: "Name", type: "text" },
          { label: "Constructor", type: "text" },
          { label: "Role", type: "choice", options: ["Constructor", "Customer"] },
        ],
      },
    ],
    example: "add the Ferrari team",
  });
  const PINS = { teams: { fields: { name: { options: [] }, constructor: { options: [] }, role: { options: ["constructor", "customer"] } } } };

  test("the comparison reads a count by its own entry: one nobody holds is none, not what an object answers to the name", () => {
    const stepped = d.normalizeDesign(grid("Grid Bare")).design;
    assert.deepEqual(stepped.things[0]!.fields.map((f) => f.id), ["name", "constructor_2", "role"]);
    const before = JSON.parse(JSON.stringify(stepped).replaceAll("constructor_2", "constructor")) as unknown;
    const was = AppManifest.parse(d.compileDesign(d.normalizeDesign(before, { pins: { app: stepped.id, things: PINS } }).design).manifest);
    assert.deepEqual(was.collections[0]!.fields.map((f) => f.id), ["name", "constructor", "role"]);
    const needed = clone(was);
    needed.collections[0]!.fields[1]!.required = true;
    // Three teams, and no row holds a Constructor: the table has no entry for it.
    const compared = c.compare(was, AppManifest.parse(needed), { rows: () => 3, held: () => ({ name: 3 }), heldOptions: () => ({}) });
    assert.deepEqual(compared.refusals, []);
    assert.equal(compared.rows.find((one) => one.field === "constructor")?.data, "3 teams have none. They stay as they are; a new one will need it.");
    // Held by two, it is two.
    const two = c.compare(was, AppManifest.parse(needed), { rows: () => 3, held: () => ({ name: 3, constructor: 2 }) });
    assert.equal(two.rows.find((one) => one.field === "constructor")?.data, "1 team has none. It stays as it is; a new one will need it.");
  });

  test("through the rows: a held option is refused with its count, and a removed field is counted and offered back", () => {
    const draft = dr.createDraft({ design: grid("Grid") });
    assert.deepEqual(dr.viewDraft(draft).issues, []);
    const done = dr.addDraft(draft.id, draft.rev);
    assert.ok(done.ok, JSON.stringify(done));
    const id = done.appId;
    // The three files as an Enio before the step wrote them.
    for (const file of THREE) {
      const path = join(loaded(id).dir, file);
      writeFileSync(path, readFileSync(path, "utf8").replaceAll("constructor_2", "constructor"));
    }
    m.forgetLoadedApps();
    assert.equal(v.cannotChange(loaded(id)), null);
    assert.deepEqual(v.pinsOf(loaded(id)).things, PINS);
    addRow(id, "teams", { name: "Ferrari", constructor: "Scuderia", role: "constructor" });
    addRow(id, "teams", { name: "McLaren", constructor: "Woking", role: "constructor" });
    addRow(id, "teams", { name: "Haas", role: "customer" });

    const option = review(
      edit(id, (design) => {
        const role = fieldOf(design, "teams", "role");
        role.options = role.options!.filter((one) => one.value !== "constructor");
      }).id,
    );
    assert.deepEqual(option.refusals, ["2 teams are Constructor. Change those first, or rename the option."]);
    dr.discardDraft(dr.changeOf(id)!.id);

    const needed = review(
      edit(id, (design) => {
        fieldOf(design, "teams", "constructor").required = true;
      }).id,
    );
    assert.equal(rowFor(needed, "field", "constructor").data, "1 team has none. It stays as it is; a new one will need it.");
    dr.discardDraft(dr.changeOf(id)!.id);

    const gone = edit(id, without("teams", "constructor"));
    assert.equal(rowFor(review(gone.id), "field", "constructor").data, "2 teams have one. The values are kept, not shown, and come back with Put back.");
    approve(gone.id);
    assert.deepEqual(v.removedFields(loaded(id)).map((one) => [one.field.id, one.label, one.rows]), [["constructor", "Constructor", 2]]);
  });

  test("made now, the field is not under that name, and a row with nothing in it shows nothing", async () => {
    // A row is a plain object, and with nothing under `constructor` it
    // answered with a function: the row's page showed "function Object()
    // { [native code] }" for a team with no constructor, and the form the
    // keeper fills in said the same to the model.
    const draft = dr.createDraft({ design: grid("Grid New") });
    assert.deepEqual(dr.viewDraft(draft).issues, []);
    const done = dr.addDraft(draft.id, draft.rev);
    assert.ok(done.ok, JSON.stringify(done));
    const id = done.appId;
    const teams = () => loaded(id).collections.find((one) => one.id === "teams")!;
    assert.deepEqual(teams().fields.map((f) => f.id), ["name", "constructor_2", "role"]);
    const role = teams().fields[2]!;
    assert.deepEqual(role.type === "select" && role.options.map((one) => one.value), ["constructor_2", "customer"]);

    const haas = addRow(id, "teams", { name: "Haas" });
    assert.deepEqual(r.describeRow(loaded(id), "teams", haas, NOW).map((one) => [one.label, one.value]), [["Name", "Haas"]]);
    assert.deepEqual(r.currentValues(teams(), haas.data), { name: "Haas" });

    t.setRecordScope({ app: loaded(id), sessionId: null, request: "add the team Williams", open: null });
    const out = await t.buildRecordTools().find((tool) => tool.name === "add_record")!.run({ collection: "teams", values: { name: "Williams" } });
    t.setRecordScope(null);
    const text = typeof out === "string" ? out : (out as { text: string }).text;
    assert.equal(text, "I filled in a new team for Grid New. It is not saved yet: check it and press Save.\n\n- Name: Williams");

    // And a value given to it is kept and read back under the stepped id.
    const ferrari = addRow(id, "teams", { name: "Ferrari", constructor_2: "Scuderia", role: "constructor_2" });
    assert.deepEqual(r.describeRow(loaded(id), "teams", ferrari, NOW).map((one) => [one.label, one.value]), [["Name", "Ferrari"], ["Constructor", "Scuderia"], ["Role", "Constructor"]]);
    assert.deepEqual(r.heldKeys(loaded(id), "teams"), { name: 2, constructor_2: 1, role: 1 });
  });
});

describe("an id is never given out twice", () => {
  test("a new field named like one that was taken out gets another id, and a row's own Undo cannot land an old value under it", () => {
    const id = made("Shelf Ids");
    // One row's Pages is cleared, which the row's own Undo can give back.
    for (const title of ["Emma", "Walden"]) assert.ok(r.deleteRow(loaded(id), "books", row(id, "books", title).id, NOW).ok);
    const dune = row(id, "books", "Dune");
    assert.ok(r.updateRow(loaded(id), "books", dune.id, { pages: null }, NOW).ok);
    const cleared = r.lastChange(loaded(id))!;
    assert.deepEqual(r.heldKeys(loaded(id), "books").pages, undefined, "no row holds Pages now");

    apply(id, without("books", "pages"));
    const added = edit(id, withField("books", { label: "Pages", type: "text" }));
    const pages = thingOf(added.design, "books").fields.find((f) => f.label === "Pages")!;
    assert.equal(pages.id, "pages_2", "the version that had Pages still knows the id was used");
    assert.deepEqual(lines(review(added.id)), ["added field: - > Pages (text)"]);
    approve(added.id);

    assert.ok(r.undoLast(loaded(id), cleared.seq).ok);
    assert.equal(row(id, "books", "Dune").data.pages, 412, "the number is back where it was");
    const seen = shown(id, "books", "Dune");
    assert.deepEqual(["pages" in seen, "pages_2" in seen], [false, false], "and is not a value of the new field");
  });

  test("the same for an option, and for a thing that an undo took out", () => {
    const id = made("Shelf Ids Two");
    apply(id, (design) => {
      const kind = fieldOf(design, "visits", "kind");
      kind.options = kind.options!.filter((o) => o.value !== "lunch");
    });
    const option = edit(id, (design) => {
      fieldOf(design, "visits", "kind").options!.push({ value: "", label: "Lunch" });
    });
    assert.deepEqual(fieldOf(option.design, "visits", "kind").options!.map((o) => o.value), ["coffee", "lunch_2"]);
    approve(option.id);

    const shelves = { id: "", singular: "shelf", plural: "shelves", calledBy: "name", fields: [{ id: "", label: "Name", type: "text", required: false }] };
    apply(id, (design) => void design.things.push(clone(shelves) as Made["things"][number]));
    assert.ok(loaded(id).manifest.collections.some((one) => one.id === "shelves"));
    const undo = c.startUndo(id);
    assert.ok(undo.ok, JSON.stringify(undo));
    approve(undo.draft.id);
    assert.equal(loaded(id).manifest.collections.some((one) => one.id === "shelves"), false);
    const again = edit(id, (design) => void design.things.push(clone(shelves) as Made["things"][number]));
    assert.deepEqual(again.design.things.map((thing) => thing.id), ["books", "visits", "shelves_2"]);
    assert.deepEqual(review(again.id).refusals, []);
  });

  test("an id that comes back by any other road is refused by the comparison", () => {
    const id = made("Shelf Forged");
    apply(id, without("books", "pages"));
    apply(id, (design) => {
      const kind = fieldOf(design, "visits", "kind");
      kind.options = kind.options!.filter((o) => o.value !== "lunch");
    });
    const app = loaded(id);
    const context = { kept: v.keptVersions(app).reverse().map((one) => one.manifest), held: (thing: string) => r.heldKeys(app, thing), heldOptions: (thing: string, field: string) => r.heldOptions(app, thing, field) };
    const refusalsOf = (change: (manifest: Manifest) => void, ctx: Parameters<typeof c.compare>[2] = context): string[] => {
      const candidate = clone(app.manifest);
      change(candidate);
      return c.compare(app.manifest, AppManifest.parse(candidate), ctx).refusals;
    };
    const text = { id: "pages", label: "Pages", type: "text" as const, required: false, hidden: false };
    // The field that was taken out, as another kind.
    assert.deepEqual(
      refusalsOf((a) => void a.collections[0]!.fields.push(text)),
      ["Pages would take the place of Pages, a field that was taken out, and show its old values as its own. Put Pages back instead, or give this one another name."],
    );
    // As the kind it was, it is that field put back.
    assert.deepEqual(
      refusalsOf((a) => void a.collections[0]!.fields.push({ ...text, type: "number", integer: false })),
      [],
    );
    // Values the rows hold that no version says the kind of.
    assert.deepEqual(
      refusalsOf((a) => void a.collections[0]!.fields.push(text), { ...context, kept: [] }),
      ["Books still hold values from before that would show up under Pages as its own. Give the field another name."],
    );
    // An option under the value another one had.
    assert.deepEqual(
      refusalsOf((a) => {
        const kind = a.collections[1]!.fields.find((f) => f.id === "kind")!;
        if (kind.type === "select") kind.options.push({ value: "lunch", label: "Late lunch" });
      }),
      ["Late lunch would take the place of an option Kind had before, and old rows could read as it. Give it another name."],
    );
    // A thing under the id another one had.
    const old = clone(app.manifest);
    old.collections.push({ id: "shelves", label: "Shelves", singular: "shelf", plural: "shelves", fields: [{ id: "name", label: "Name", type: "text", required: false, hidden: false }] });
    assert.deepEqual(
      refusalsOf((a) => void a.collections.push({ id: "shelves", label: "Racks", singular: "rack", plural: "racks", fields: [{ id: "name", label: "Name", type: "text", required: false, hidden: false }] }), { kept: [AppManifest.parse(old)] }).slice(0, 1),
      ["Racks would take the place of something Shelf Forged kept before, and could show its old rows as their own. Give racks another name."],
    );
  });
});

describe("the press", () => {
  test("names what was read: a row added while the review was open is a new review, and nothing is written", () => {
    const id = made("Shelf Moved");
    const draft = edit(id, without("books", "pages"));
    const read = review(draft.id);
    assert.equal(rowFor(read, "field", "pages").data, "3 books have one. The values are kept, not shown, and come back with Put back.");
    const before = definition(id);

    addRow(id, "books", { title: "Ulysses", pages: 730 });
    const pressed = c.approveChange(draft.id, draft.rev, read.digest);
    assert.equal(pressed.ok, false);
    assert.equal(pressed.ok === false && pressed.code, "moved");
    assert.ok(pressed.ok === false && pressed.preview);
    assert.equal(rowFor(pressed.preview, "field", "pages").data, "4 books have one. The values are kept, not shown, and come back with Put back.");
    assert.notEqual(pressed.preview.digest, read.digest);
    assert.deepEqual(definition(id), before, "nothing was written");
    assert.deepEqual(kept(id), []);
    assert.equal(loaded(id).manifest.version, 0);
    assert.equal(dr.getDraft(draft.id)?.rev, draft.rev, "the working copy is as it was");

    // Read again, it goes through.
    const done = c.approveChange(draft.id, draft.rev, pressed.preview.digest);
    assert.ok(done.ok, JSON.stringify(done));
  });

  test("a row the review did not count leaves it as it was read; a copy edited since does not", () => {
    const id = made("Shelf Unmoved");
    const draft = edit(id, (design) => {
      fieldOf(design, "books", "pages").label = "Length";
    });
    const read = review(draft.id);
    addRow(id, "books", { title: "Ulysses", pages: 730 });
    assert.equal(review(draft.id).digest, read.digest, "a relabel counts no row");

    const edited = dr.saveDraft(draft.id, draft.rev, clone(draft.design));
    assert.ok(edited.ok);
    const stale = c.approveChange(draft.id, draft.rev, read.digest);
    assert.equal(stale.ok === false && stale.code, "stale");
    assert.equal(loaded(id).manifest.version, 0);
    assert.ok(c.approveChange(draft.id, edited.draft.rev, read.digest).ok);
  });

  test("a form filled in while the review was open is a new review too", () => {
    const id = made("Shelf Form Moved");
    const draft = edit(id, without("books", "pages"));
    const read = review(draft.id);
    assert.equal(read.forms, 0);
    r.propose(loaded(id), { ref: "books", recordId: null, values: { title: "Ulysses", pages: 730 }, sessionId: "s-late", request: null });
    const pressed = c.approveChange(draft.id, draft.rev, read.digest);
    assert.equal(pressed.ok === false && pressed.code, "moved");
    assert.equal(pressed.ok === false && pressed.preview?.forms, 1);
  });

  test("when the new app does not load, the three files are back, no version is kept, the changes are still there and no form was put away", () => {
    const id = made("Shelf Failing");
    const form = r.propose(loaded(id), { ref: "books", recordId: null, values: { title: "Ulysses", pages: 730 }, sessionId: "s-held", request: null });
    // The guide is rewritten by this change too, so all three are at stake.
    const draft = edit(id, (design) => {
      without("books", "pages")(design);
      fieldOf(design, "books", "lent_to").required = true;
    });
    const read = review(draft.id);
    assert.equal(read.forms, 1);
    assert.ok(read.rows.some((one) => one.kind === "guide" && one.status === "changed"));
    const before = definition(id);

    let ran = 0;
    c.setAfterWriteForTest((dir) => {
      ran++;
      // The three are written, and nothing that follows a good load has happened yet.
      assert.equal(JSON.parse(readFileSync(join(dir, "app.json"), "utf8")).version, 1);
      assert.notEqual(readFileSync(join(dir, "SKILL.md"), "utf8"), before["SKILL.md"]);
      assert.equal(r.getProposal(loaded(id), form.id)?.status, "pending", "the form waits until the app is known to load");
      writeFileSync(join(dir, "app.json"), "{ this is not an app");
    });
    const pressed = c.approveChange(draft.id, draft.rev, read.digest);
    c.setAfterWriteForTest(null);
    assert.equal(ran, 1);
    assert.equal(pressed.ok, false);
    assert.equal(pressed.ok === false && pressed.code, "failed");
    assert.match(pressed.ok === false ? pressed.reason : "", /^The change was written and then refused: .+\. Shelf Failing is as it was, and your changes are still here\.$/);

    assert.deepEqual(definition(id), before, "app.json, SKILL.md and design.json are what they were, and nothing else is left");
    assert.deepEqual(kept(id), [], "the version folder is gone");
    assert.equal(loaded(id).manifest.version, 0);
    assert.equal(v.cannotChange(loaded(id)), null);
    assert.equal(dr.getDraft(draft.id)?.rev, draft.rev, "the working copy is kept");
    assert.equal(r.getProposal(loaded(id), form.id)?.status, "pending", "no form was put away");
    assert.deepEqual(r.listRows(loaded(id), "books").map((one) => one.data.pages).sort(), [352, 412, 474]);

    // An app the loader reads and refuses for what is in it is the same.
    c.setAfterWriteForTest((dir) => {
      const written = JSON.parse(readFileSync(join(dir, "app.json"), "utf8")) as { views: Array<{ columns: string[] }> };
      written.views[1]!.columns = ["no_such_field"];
      writeFileSync(join(dir, "app.json"), JSON.stringify(written));
    });
    const refused = c.approveChange(draft.id, draft.rev, read.digest);
    c.setAfterWriteForTest(null);
    assert.equal(refused.ok === false && refused.code, "failed");
    assert.match(refused.ok === false ? refused.reason : "", /Unknown column "no_such_field"/);
    assert.deepEqual(definition(id), before);
    assert.deepEqual(kept(id), []);

    // An app that loads and is not the one that was written: the old
    // app.json back under the new design, or the new one over the old design.
    const spoiled: Array<[string, RegExp]> = [
      ["app.json", /^The change was written and the app did not come back as the new version\. Shelf Failing is as it was/],
      ["design.json", /^The change was written and could not be read back as it was made\. Shelf Failing is as it was/],
    ];
    for (const [file, reason] of spoiled) {
      c.setAfterWriteForTest((dir) => writeFileSync(join(dir, file), before[file]!));
      const half = c.approveChange(draft.id, draft.rev, read.digest);
      c.setAfterWriteForTest(null);
      assert.equal(half.ok === false && half.code, "failed", file);
      assert.match(half.ok === false ? half.reason : "", reason);
      assert.deepEqual(definition(id), before, file);
      assert.deepEqual(kept(id), [], file);
      assert.equal(r.getProposal(loaded(id), form.id)?.status, "pending", file);
    }

    // With nothing in the way, the same press goes through.
    const done = c.approveChange(draft.id, draft.rev, read.digest);
    assert.ok(done.ok, JSON.stringify(done));
    assert.equal(done.discarded.length, 1);
  });

  test("a change cut off between its files is put right, and an app that was changed whole is left alone", () => {
    const id = made("Shelf Cut Off");
    const app = loaded(id);
    const before = definition(id);
    // What a press leaves when it dies after design.json and before app.json.
    const filed = join(app.dir, ".versions", "0");
    mkdirSync(filed, { recursive: true });
    for (const file of THREE) cpSync(join(app.dir, file), join(filed, file));
    // The new design, stamped with the app.json that was about to be written
    // beside it and never was.
    const design = clone(v.designOf(app));
    without("books", "pages")(design);
    const unwritten = pretty({ ...(d.compileDesign(design).manifest as Record<string, unknown>), version: 1 });
    writeFileSync(join(app.dir, "design.json"), pretty({ ...design, made: v.madeStamp(design, unwritten) }));
    m.forgetLoadedApps();
    assert.equal(v.cannotChange(loaded(id)), "Shelf Cut Off's file was edited by hand, so it cannot be changed here.", "which is what it would be called for ever");

    assert.equal(c.mendInterrupted(id), true);
    assert.deepEqual(definition(id), before);
    assert.equal(v.cannotChange(loaded(id)), null);
    assert.equal(c.mendInterrupted(id), false, "once");

    // After a change that went through, the kept version is older than the app: not this.
    apply(id, without("books", "pages"));
    const changed = definition(id);
    assert.equal(c.mendInterrupted(id), false);
    assert.deepEqual(definition(id), changed);
    assert.equal(c.mendInterrupted("no_such_app"), false);
  });

  test("a review of an app nobody has added a row to does not make its rows' file, and neither does the press", () => {
    const draft = dr.createDraft({ design: shelf("Shelf Empty") });
    const done = dr.addDraft(draft.id, draft.rev);
    assert.ok(done.ok);
    const id = done.appId;
    const file = r.dataFile(id)!;
    assert.equal(existsSync(file), false, "an app just added has no rows' file");
    const change = edit(id, (design) => {
      without("books", "pages")(design);
      design.things.push({ id: "", singular: "shelf", plural: "shelves", calledBy: "name", fields: [{ id: "", label: "Name", type: "text", required: false }] });
    });
    const preview = review(change.id);
    assert.equal(preview.rows.some((one) => one.data), false, "with no rows there is nothing to count");
    assert.equal(existsSync(file), false, "reading did not make it");
    approve(change.id);
    const undo = c.startUndo(id);
    assert.ok(undo.ok, JSON.stringify(undo));
    approve(undo.draft.id);
    assert.equal(existsSync(file), false, "nor did the press, nor the undo");
    assert.equal(loaded(id).manifest.version, 2);
  });

  test("a version already kept under the app's number is never written over", () => {
    const id = made("Shelf Kept Twice");
    const app = loaded(id);
    const filed = join(app.dir, ".versions", "0");
    mkdirSync(filed, { recursive: true });
    writeFileSync(join(filed, "app.json"), "{}\n");
    const before = definition(id);
    assert.equal(c.mendInterrupted(id), false, "it is not this app cut off: the app is not what is filed there");
    const draft = edit(id, without("books", "pages"));
    const read = review(draft.id);
    const pressed = c.approveChange(draft.id, draft.rev, read.digest);
    assert.equal(pressed.ok === false && pressed.code, "failed");
    assert.equal(pressed.ok === false && pressed.reason, "A version 0 of Shelf Kept Twice is already kept, and it is not the app as it is now. Nothing was changed.");
    assert.deepEqual(definition(id), before);
    assert.equal(loaded(id).manifest.version, 0);
    assert.ok(dr.getDraft(draft.id), "the changes are still there");
  });

  /** What the system says of a write it refused: its own word for it, and
   *  where on this computer. Neither is for the person. */
  const noErrno = (reason: string): void => {
    assert.equal(/EACCES|ENOSPC|EPERM|EROFS|permission denied|\bopen '|\bmkdir '/.test(reason), false, reason);
    assert.equal(reason.includes(scratch) || reason.includes(tmpdir()) || reason.includes("/apps/"), false, reason);
  };

  test("a folder that cannot be written: the answer says what it means for the app, and holds no word or place of the system's", { skip: asRoot }, () => {
    const id = made("Shelf Locked");
    const dir = loaded(id).dir;
    const draft = edit(id, without("books", "pages"));
    const read = review(draft.id);
    const before = definition(id);
    const errors: string[] = [];
    const error = console.error;
    console.error = (...said: unknown[]) => void errors.push(said.map(String).join(" "));
    try {
      // Nothing can be filed: the app's folder takes no new folder.
      chmodSync(dir, 0o555);
      const pressed = c.approveChange(draft.id, draft.rev, read.digest);
      assert.equal(pressed.ok === false && pressed.code, "failed");
      const reason = pressed.ok === false ? pressed.reason : "";
      assert.equal(reason, "The app as it is could not be kept first, so nothing was changed. Shelf Locked is as it was, and your changes are still here.");
      noErrno(reason);
      // What was thrown is kept, for whoever reads the log.
      assert.equal(errors.length, 1);
      assert.match(errors[0]!, /^\[apps\] shelf_locked: .*EACCES/);
      chmodSync(dir, 0o755);
      assert.deepEqual(definition(id), before);
      assert.ok(dr.getDraft(draft.id));

      // Written, refused by the loader, and then not to be put back: where
      // the three are kept is said from the app's own folder, and no further.
      errors.length = 0;
      c.setAfterWriteForTest((at) => {
        writeFileSync(join(at, "app.json"), "{ this is not an app");
        chmodSync(at, 0o555);
      });
      const stuck = c.approveChange(draft.id, draft.rev, read.digest);
      c.setAfterWriteForTest(null);
      const why = stuck.ok === false ? stuck.reason : "";
      assert.match(why, /^The change was written and then refused: .+, and Shelf Locked could not be put back as it was: its three files as they were are kept inside its folder, under \.versions\/0\.$/);
      noErrno(why);
      assert.ok(errors.some((line) => line.includes(join(dir, ".versions", "0")) && /EACCES/.test(line)), "the log has the whole of it");
      // By hand, as that sentence says: the three are there, whole.
      chmodSync(dir, 0o755);
      for (const file of THREE) cpSync(join(dir, ".versions", "0", file), join(dir, file));
      rmSync(join(dir, ".versions", "0"), { recursive: true });
      m.forgetLoadedApps();
      assert.deepEqual(definition(id), before);
      assert.equal(v.cannotChange(loaded(id)), null);
    } finally {
      console.error = error;
      c.setAfterWriteForTest(null);
      chmodSync(dir, 0o755);
    }
  });

  test("a press that could file the app and write nothing has changed nothing: it says so, keeps no version, and Undo is what it was", { skip: asRoot }, () => {
    const id = made("Shelf Unwritten");
    apply(id, (design) => {
      fieldOf(design, "books", "genre").label = "Kind";
    });
    const dir = loaded(id).dir;
    const draft = edit(id, without("books", "pages"));
    const read = review(draft.id);
    const before = definition(id);
    const error = console.error;
    console.error = () => undefined;
    try {
      // The app's folder takes no write; the folder its versions are kept in does.
      chmodSync(dir, 0o555);
      const pressed = c.approveChange(draft.id, draft.rev, read.digest);
      assert.equal(pressed.ok === false && pressed.code, "failed");
      const reason = pressed.ok === false ? pressed.reason : "";
      assert.equal(reason, "The change could not be written. Shelf Unwritten is as it was, and your changes are still here.");
      assert.doesNotMatch(reason, /could not be put back/);
      noErrno(reason);
      assert.deepEqual(kept(id), ["0"], "the app was not left filed as its own version before");
      assert.deepEqual(definition(id), before);

      // Pressed again it is the same true answer, not "a version 1 is already kept".
      const again = c.approveChange(draft.id, draft.rev, read.digest);
      assert.equal(again.ok === false && again.reason, reason);
      assert.deepEqual(kept(id), ["0"]);
    } finally {
      console.error = error;
      chmodSync(dir, 0o755);
    }
    // Undo still goes back to the version before, with something to show.
    dr.discardDraft(draft.id);
    const undo = c.startUndo(id);
    assert.ok(undo.ok, JSON.stringify(undo));
    const preview = review(undo.draft.id);
    assert.deepEqual([preview.nothing, lines(preview)], [false, ["changed field: Kind (a choice) > Genre (a choice)"]]);
    dr.discardDraft(undo.draft.id);

    // The same when it is found afterwards (the process died after filing):
    // the folder is taken away, and nothing is written to do it.
    const filed = join(dir, ".versions", "1");
    mkdirSync(filed);
    for (const file of THREE) cpSync(join(dir, file), join(filed, file));
    const stamps = THREE.map((file) => statSync(join(dir, file)).mtimeMs);
    assert.equal(c.mendInterrupted(id), true);
    assert.deepEqual(kept(id), ["0"]);
    assert.deepEqual(THREE.map((file) => statSync(join(dir, file)).mtimeMs), stamps, "the app's own three were not written again");
    assert.deepEqual(definition(id), before);
  });

  test("is only for the working copy of a change, and only for one that is there", () => {
    assert.equal(c.previewChange("d0000000000000000").ok, false);
    const gone = c.approveChange("d0000000000000000", 1, "x");
    assert.equal(gone.ok === false && gone.code, "not_found");
    const draft = dr.createDraft({ design: shelf("Shelf Unmade") });
    const seen = c.previewChange(draft.id);
    assert.equal(seen.ok === false && seen.code, "not_a_change");
    const pressed = c.approveChange(draft.id, draft.rev, "x");
    assert.equal(pressed.ok === false && pressed.code, "refused");
    assert.equal(m.appById("shelf_unmade"), null, "and it did not become an app that way");
    dr.discardDraft(draft.id);

    // A copy the app has moved on from is stale to both.
    const id = made("Shelf Stale");
    const first = edit(id, without("books", "notes"));
    const copy = join(scratch, "copy-of-draft");
    cpSync(join(dr.draftsDir(), first.id), copy, { recursive: true });
    approve(first.id);
    cpSync(copy, join(dr.draftsDir(), first.id), { recursive: true });
    const late = c.previewChange(first.id);
    assert.equal(late.ok === false && late.code, "stale");
    assert.match(late.ok === false ? late.reason : "", /^Shelf Stale changed since these changes were started\./);
    const press = c.approveChange(first.id, first.rev, "x");
    assert.equal(press.ok === false && press.code, "stale");
    assert.equal(loaded(id).manifest.version, 1);
  });
});

describe("a waiting form, when the app changes under it", () => {
  test("one that holds a field that went is put away with its line; one that does not is still there and saves", () => {
    const id = made("Shelf Forms");
    const holds = r.propose(loaded(id), { ref: "books", recordId: null, values: { title: "Ulysses", pages: 730, notes: "Long." }, sessionId: "s-one", request: "add Ulysses" });
    const clears = r.propose(loaded(id), { ref: "books", recordId: row(id, "books", "Emma").id, values: { pages: null }, sessionId: null, request: null });
    const free = r.propose(loaded(id), { ref: "books", recordId: null, values: { title: "Middlemarch" }, sessionId: "s-two", request: null });
    const other = r.propose(loaded(id), { ref: "visits", recordId: null, values: { place: "Faro" }, sessionId: "s-three", request: null });

    const draft = edit(id, without("books", "pages"));
    const preview = review(draft.id);
    assert.equal(preview.forms, 2, "the two that hold Pages, one of them only to clear it");
    const { done } = approve(draft.id);
    const line = "Shelf Forms changed, so the book form that was waiting here was put away: it held Pages, which the app no longer has.";
    assert.deepEqual(
      done.discarded.sort((a, b) => String(a.session).localeCompare(String(b.session))),
      [
        { session: null, line },
        { session: "s-one", line },
      ],
    );
    assert.equal(t.isFormAccount(line), true, "a line the keeper's reading of a thread closes the form with");
    const status = (form: { id: string }) => r.getProposal(loaded(id), form.id)?.status;
    assert.deepEqual([status(holds), status(clears), status(free), status(other)], ["discarded", "discarded", "pending", "pending"]);
    assert.equal(r.listRows(loaded(id), "books").length, 3, "putting a form away writes no row");

    const saved = r.settleProposal(loaded(id), free.id, { save: { title: "Middlemarch" } }, NOW);
    assert.ok(saved.ok, JSON.stringify(saved));
    assert.equal(row(id, "books", "Middlemarch").data.title, "Middlemarch");
  });
});

describe("undoing the last change", () => {
  test("proposes the version before as a change, is a new version when approved, and undone again is the change back", () => {
    const id = made("Shelf Undo");
    const none = c.startUndo(id);
    assert.equal(none.ok === false && none.reason, "Shelf Undo has not been changed yet, so there is nothing to undo.");

    const original = clone(loaded(id).manifest);
    apply(id, (design) => {
      without("books", "pages")(design);
      withField("books", { label: "Rating", type: "number" })(design);
    });
    const changed = clone(loaded(id).manifest);
    const dune = row(id, "books", "Dune");
    assert.ok(patch(id, "books", dune.id, { rating: 5 }).ok);

    const undo = c.startUndo(id);
    assert.ok(undo.ok, JSON.stringify(undo));
    assert.deepEqual(undo.draft.edits, { app: id, version: 1, undo: true });
    const first = review(undo.draft.id);
    assert.equal(first.undo, true);
    assert.deepEqual(lines(first).sort(), ["added field: - > Pages (a number)", "removed field: Rating (a number) > -"]);
    assert.equal(rowFor(first, "field", "pages").data, "3 books get theirs back.");
    assert.equal(rowFor(first, "field", "rating").data, "1 book has one. The value is kept, not shown, and comes back with Put back.");
    assert.equal(loaded(id).manifest.version, 1, "nothing is undone until it is approved");
    assert.equal(approve(undo.draft.id).done.version, 2);
    assert.deepEqual({ ...loaded(id).manifest, version: 0 }, original, "the app is what it was, at a new version");
    assert.deepEqual(kept(id), ["0", "1"]);
    assert.equal(shown(id, "books", "Dune").pages, 412);
    assert.equal(row(id, "books", "Dune").data.rating, 5, "what was entered since is kept, unshown");

    // Undo again: the newest kept version is the change that was undone.
    const redo = c.startUndo(id);
    assert.ok(redo.ok, JSON.stringify(redo));
    const second = review(redo.draft.id);
    assert.equal(rowFor(second, "field", "rating").data, "1 book gets it back.");
    assert.equal(approve(redo.draft.id).done.version, 3);
    assert.deepEqual({ ...loaded(id).manifest, version: 1 }, changed, "and that is the change again");
    assert.equal(shown(id, "books", "Dune").rating, 5);
    assert.equal("pages" in shown(id, "books", "Dune"), false);
  });

  test("is refused while it would take away a thing that has a row or a waiting form, and while changes are waiting", () => {
    const id = made("Shelf Undo Thing");
    apply(id, (design) => void design.things.push({ id: "", singular: "shelf", plural: "shelves", calledBy: "name", fields: [{ id: "", label: "Name", type: "text", required: false }] }));
    const before = definition(id);

    const form = r.propose(loaded(id), { ref: "shelves", recordId: null, values: { name: "Hall" }, sessionId: null, request: null });
    const waiting = c.startUndo(id);
    assert.equal(waiting.ok === false && waiting.reason, "A shelf form is waiting in a conversation, and undoing the last change would take shelves out of the app. Save or discard the form first.");
    assert.ok(r.settleProposal(loaded(id), form.id, { save: { name: "Hall" } }, NOW).ok);

    const refused = c.startUndo(id);
    assert.equal(refused.ok, false);
    assert.equal(refused.ok === false && refused.reason, "Shelf Undo Thing has 1 shelf now, and undoing the last change would take shelves out of the app. Remove it first, or keep the change.");
    assert.equal(dr.changeOf(id), null, "no working copy was started");
    assert.deepEqual(definition(id), before);

    // An app that cannot be changed is told that, not sent to remove its rows.
    const file = join(loaded(id).dir, "app.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(before["app.json"]!), description: "Mine." }));
    m.forgetLoadedApps();
    const byHand = c.startUndo(id);
    assert.equal(byHand.ok === false && byHand.reason, "Shelf Undo Thing's file was edited by hand, so it cannot be changed here.");
    writeFileSync(file, before["app.json"]!);
    m.forgetLoadedApps();

    // The row removed, the thing is empty and may go.
    assert.ok(r.deleteRow(loaded(id), "shelves", r.listRows(loaded(id), "shelves")[0]!.id, NOW).ok);
    const undo = c.startUndo(id);
    assert.ok(undo.ok, JSON.stringify(undo));
    const preview = review(undo.draft.id);
    const gone = rowFor(preview, "thing");
    assert.deepEqual([gone.status, gone.before], ["removed", "Shelves (one is a shelf, called by its Name)"]);
    assert.deepEqual(gone.also, ['"shelf" and "shelves" will no longer be words that send a message to Shelf Undo Thing.', 'Shelf Undo Thing will be described as "Keeps your books and visits."']);
    // A form filled in after the review was read stops the press.
    const late = r.propose(loaded(id), { ref: "shelves", recordId: null, values: { name: "Attic" }, sessionId: null, request: null });
    const held = c.approveChange(undo.draft.id, undo.draft.rev, preview.digest);
    assert.equal(held.ok === false && held.code, "moved");
    assert.deepEqual(held.ok === false && held.preview?.refusals, ["A shelf form is waiting in a conversation, so this cannot be undone yet: it would take shelves out of Shelf Undo Thing. Save or discard the form first."]);
    assert.ok(r.settleProposal(loaded(id), late.id, { discard: true }, NOW).ok);
    // A row added after the review was read stops the press, whatever was shown.
    addRow(id, "shelves", { name: "Study" });
    const pressed = c.approveChange(undo.draft.id, undo.draft.rev, preview.digest);
    assert.equal(pressed.ok === false && pressed.code, "moved");
    assert.deepEqual(pressed.ok === false && pressed.preview?.refusals, ["1 shelf has been added since, so this cannot be undone: it would take shelves out of Shelf Undo Thing with it still there."]);
    assert.ok(loaded(id).manifest.collections.some((one) => one.id === "shelves"));
    dr.discardDraft(undo.draft.id);
    assert.ok(r.deleteRow(loaded(id), "shelves", row(id, "shelves", "Study").id, NOW).ok);

    // Changes that are not applied are in the way of an undo.
    edit(id, without("books", "notes"));
    const busy = c.startUndo(id);
    assert.equal(busy.ok === false && busy.reason, "Shelf Undo Thing has changes that are not applied yet. Apply or discard them first.");
  });

  test("of a thing added with a field that belongs to it: undone twice is the change again, and a third time is the undo", () => {
    const id = made("Shelf Undo Linked");
    apply(id, (design) => {
      design.things.push({ id: "", singular: "shelf", plural: "shelves", calledBy: "name", fields: [{ id: "", label: "Name", type: "text", required: false }] });
      withField("books", { label: "Shelf", type: "belongs_to", to: "shelves" })(design);
      withField("books", { label: "Rating", type: "number" })(design);
    });
    assert.ok(patch(id, "books", row(id, "books", "Dune").id, { rating: 5 }).ok);
    /** Each thing with the fields it did not start with, and what one that belongs points at. */
    const began = new Set(d.normalizeDesign(shelf("x")).design.things.flatMap((thing) => thing.fields.map((f) => f.id)));
    const shape = () =>
      loaded(id).manifest.collections.map((one) => {
        const since = one.fields.filter((f) => one.id.startsWith("shelves") || !began.has(f.id));
        return `${one.id}(${since.map((f) => (f.type === "reference" ? `${f.id}>${f.collection}` : f.id)).join(",")})`;
      });
    assert.deepEqual(shape(), ["books(shelf>shelves,rating)", "visits()", "shelves(name)"]);

    // Each Undo is reviewed, read again off the disk, and approved.
    const undone = (): Preview => {
      const undo = c.startUndo(id);
      assert.ok(undo.ok, JSON.stringify(undo));
      const preview = review(undo.draft.id);
      assert.deepEqual(preview.refusals, [], "there is something to approve, not only something to refuse");
      const reread = dr.getDraft(undo.draft.id)!;
      assert.deepEqual(dr.viewDraft(reread).issues, []);
      assert.equal(review(undo.draft.id).digest, preview.digest, "and it is the same review the second time it is read");
      approve(undo.draft.id);
      return preview;
    };

    undone();
    assert.deepEqual(shape(), ["books()", "visits()"]);
    assert.equal(row(id, "books", "Dune").data.rating, 5, "kept, unshown");
    // The field that belonged to the thing that left is not offered: it has nothing to come back to.
    assert.deepEqual(v.removedFields(loaded(id)).map((one) => one.field.id), ["rating"]);

    // Again: the change is back. The thing is a new one, and the field that
    // belongs to it is new with it and points at it; the plain field is the
    // app's own come back, with its value.
    const redo = undone();
    assert.deepEqual(shape(), ["books(shelf_2>shelves_2,rating)", "visits()", "shelves_2(name)"]);
    assert.equal(rowFor(redo, "field", "rating").data, "1 book gets it back.");
    assert.equal(rowFor(redo, "field", "shelf_2").after, "Shelf (belongs to shelves)");
    assert.equal(shown(id, "books", "Dune").rating, 5);

    // And a third time is the undo again.
    undone();
    assert.deepEqual(shape(), ["books()", "visits()"]);
    assert.equal(loaded(id).manifest.version, 4);
  });

  test("an undo that was edited is reviewed as a change like any other, and takes no thing out of the app", () => {
    const id = made("Shelf Undo Edited");
    apply(id, (design) => void design.things.push({ id: "", singular: "shelf", plural: "shelves", calledBy: "name", fields: [{ id: "", label: "Name", type: "text", required: false }] }));
    apply(id, (design) => {
      fieldOf(design, "books", "genre").label = "Kind";
    });
    const undo = c.startUndo(id);
    assert.ok(undo.ok, JSON.stringify(undo));
    const asUndo = review(undo.draft.id);
    assert.deepEqual([asUndo.undo, lines(asUndo)], [true, ["changed field: Kind (a choice) > Genre (a choice)"]]);

    // Saved with more in it than the undo: a thing left out, which only an
    // undo of "add a thing" may do, and which this undo is not.
    const design = clone(undo.draft.design);
    design.things = design.things.filter((thing) => thing.id !== "shelves");
    withField("books", { label: "Rating", type: "number" })(design);
    const saved = dr.saveDraft(undo.draft.id, undo.draft.rev, design);
    assert.ok(saved.ok, JSON.stringify(saved));
    const edited = review(saved.draft.id);
    assert.equal(edited.undo, false, "it is not headed as the undo");
    assert.deepEqual(lines(edited), ["changed field: Kind (a choice) > Genre (a choice)", "added field: - > Rating (a number)"]);
    assert.equal(edited.rows.some((one) => one.kind === "thing"), false, "and no thing leaves");
    assert.deepEqual(edited.refusals, []);
    approve(saved.draft.id);
    assert.ok(loaded(id).manifest.collections.some((one) => one.id === "shelves"));
  });
});

describe("the guide", () => {
  test("the harness's own is written again with the app; one a person wrote is left as it is, and the review says so", () => {
    const needed = (design: Made): void => {
      fieldOf(design, "books", "lent_to").required = true;
    };
    const own = made("Shelf Guide");
    const first = edit(own, needed);
    assert.deepEqual(rowFor(review(first.id), "guide").after, "The guide Enio reads for this app is updated.");
    approve(first.id);
    const skill = readFileSync(join(loaded(own).dir, "SKILL.md"), "utf8");
    assert.equal(skill, d.compileDesign(v.designOf(loaded(own))).skill);
    assert.match(skill, /A book needs Title and Lent to\./);

    const id = made("Shelf Guide By Hand");
    const file = join(loaded(id).dir, "SKILL.md");
    const written = `${readFileSync(file, "utf8").split("\n\n")[0]!}\n\nBooks I have read. Never guess the pages.\n`;
    writeFileSync(file, written);
    m.forgetLoadedApps();
    assert.equal(loaded(id).guide, "Books I have read. Never guess the pages.");
    assert.equal(v.cannotChange(loaded(id)), null, "a guide written by hand does not stop a change");

    // A change that would not have touched the guide says nothing about it.
    const quiet = edit(id, (design) => {
      fieldOf(design, "books", "pages").label = "Length";
    });
    assert.equal(review(quiet.id).rows.some((one) => one.kind === "guide"), false);
    approve(quiet.id);
    assert.equal(readFileSync(file, "utf8"), written);

    const draft = edit(id, needed);
    const guide = rowFor(review(draft.id), "guide");
    assert.deepEqual([guide.status, guide.after], ["kept", "This app's guide was written by hand and is left as it is."]);
    approve(draft.id);
    assert.equal(readFileSync(file, "utf8"), written, "left alone");
    assert.equal(loaded(id).guide, "Books I have read. Never guess the pages.");
    assert.equal(readFileSync(join(loaded(id).dir, ".versions", "1", "SKILL.md"), "utf8"), written, "and kept with the version as it was");
  });
});

describe("what a change brings that nobody asked for is said under the row that brings it", () => {
  test("a tick a view left out by, the day a new row is dated by, what a row is called, a link a view counted through", () => {
    const id = made("Shelf Also");
    const read = review(edit(id, without("books", "read")).id);
    assert.ok(rowFor(read, "field", "read").also?.includes('The view "Books due" will also show the ones that are read.'));
    assert.ok(lines(read).includes("changed view: Books due: Books whose finished has come or passed and are not read. > Books due: Books whose finished is today or earlier."));
    assert.deepEqual(read.refusals, []);
    dr.discardDraft(dr.changeOf(id)!.id);

    const on = review(edit(id, without("visits", "on")).id);
    assert.deepEqual(rowFor(on, "field", "on").also, ["A new visit will take today as its Next instead.", 'The view "Recent visits" goes with it.', 'The view "Books with last visit" goes with it.']);
    assert.deepEqual(on.refusals, []);
    dr.discardDraft(dr.changeOf(id)!.id);

    const place = review(edit(id, without("visits", "place")).id);
    assert.deepEqual(rowFor(place, "field", "place").also, ["Each visit was called by its Place, and will be called by its With.", 'The view "Recent visits" will show On, With, Next, Kind and Book.']);
    dr.discardDraft(dr.changeOf(id)!.id);

    const link = review(edit(id, without("visits", "book")).id);
    assert.deepEqual(rowFor(link, "field", "book").also, ['The view "Books with last visit" goes with it.']);
    dr.discardDraft(dr.changeOf(id)!.id);

    // A column a view works out is named for its date. A field of that
    // name steps it aside, and nothing a person sees moves.
    const named = review(edit(id, withField("books", { label: "Last on", type: "date" })).id);
    assert.deepEqual(rowFor(named, "field", "last_on").also, ['The view "Books with last visit" keeps its "Last on" column under another name inside, and shows the same.']);
    assert.deepEqual(named.refusals, []);
    dr.discardDraft(dr.changeOf(id)!.id);

    // A view somebody unticked is a row of its own, and one ticked is too.
    const views = review(
      edit(id, (design) => {
        design.views = design.views.filter((view) => !(view.template === "recent" && view.thing === "books"));
        design.views.push({ id: "", label: "", template: "not_yet", thing: "books", flag: "read" });
      }).id,
    );
    assert.deepEqual(lines(views), ["removed view: Recent books > -", "added view: - > Books not read: Books that are not read yet."]);
    assert.deepEqual(views.refusals, []);
  });

  test("a day where a thing had none is the day a new row takes, and that is said under it", () => {
    const id = made("Shelf Days");
    apply(id, (design) => {
      without("visits", "on")(design);
      without("visits", "next")(design);
    });
    const draft = edit(id, (design) => {
      withField("visits", { label: "When", type: "date" })(design);
      design.things.push({
        id: "",
        singular: "walk",
        plural: "walks",
        calledBy: null,
        fields: [
          { id: "", label: "Where", type: "text", required: false },
          { id: "", label: "Day", type: "date", required: false },
        ],
      });
    });
    const preview = review(draft.id);
    assert.deepEqual(rowFor(preview, "field", "when").also, ["A new visit takes today as its When when no day is said."]);
    assert.deepEqual(rowFor(preview, "field", "day").also, ["A new walk takes today as its Day when no day is said."]);
    assert.deepEqual(preview.refusals, []);
    approve(draft.id);
    const walk = r.checkValues(loaded(id), "walks", { where: "The river" }, { whole: true, now: NOW });
    assert.equal(walk.data.day, "2026-11-28", "and it does");
  });

  test("a new thing: its fields, the words it brings, how the app is described, and what it opens to", () => {
    const id = made("Shelf Thing");
    const draft = edit(id, (design) => {
      design.things.push({
        id: "",
        singular: "shelf",
        plural: "shelves",
        calledBy: "name",
        fields: [
          { id: "", label: "Name", type: "text", required: false },
          { id: "", label: "Room", type: "choice", required: false, options: [{ value: "", label: "Study" }, { value: "", label: "Hall" }] },
        ],
      });
    });
    const preview = review(draft.id);
    assert.deepEqual(lines(preview), [
      "added thing: - > Shelves (one is a shelf, called by its Name)",
      "added field: - > Name (text, needed)",
      "added field: - > Room (a choice: Study and Hall)",
      "changed guide: - > The guide Enio reads for this app is updated.",
    ]);
    assert.deepEqual(rowFor(preview, "thing").also, ["Shelves will open to a list of all of them.", 'A message that says "shelf" or "shelves" will be taken as about Shelf Thing.', 'Shelf Thing will be described as "Keeps your books, visits and shelves."']);
    assert.deepEqual(preview.rows.map((one) => one.thing), ["shelves", "shelves", "shelves", undefined]);
    assert.equal(preview.rows.some((one) => one.data), false, "a thing with no rows has nothing to count");
    assert.deepEqual(preview.refusals, []);
    assert.equal(preview.kept, 26, "everything the app had is counted as staying");
    approve(draft.id);
    assert.deepEqual(loaded(id).manifest.words, ["book", "books", "visit", "visits", "shelf", "shelves"]);
    assert.ok(loaded(id).views.some((view) => view.collection === "shelves"));
  });
});

describe("the net under the review", () => {
  const base = (): Manifest => AppManifest.parse(d.compileDesign(d.normalizeDesign(shelf("Shelf Net")).design).manifest);
  const view = (manifest: Manifest, id: string) => manifest.views.find((one) => one.id === id)!;
  const compared = (change: (manifest: Manifest) => void) => {
    const candidate = clone(base());
    change(candidate);
    return c.compare(base(), AppManifest.parse(candidate));
  };

  test("two apps that say the same are no change, whatever order their keys are in", () => {
    const same = c.compare(base(), AppManifest.parse(Object.fromEntries(Object.entries(base()).reverse())));
    assert.deepEqual([same.rows, same.refusals, same.nothing], [[], [], true]);
    assert.deepEqual(c.differing(base(), { ...base(), version: 7 }), [], "the version is the count of changes, not one of them");
  });

  test("a difference no row says is the one refusal, and the change is not made", () => {
    const unsaid: Array<[string, (manifest: Manifest) => void]> = [
      ["a field's description", (a) => (a.collections[0]!.fields[1]!.description = "How long it is.")],
      ["a field hidden", (a) => (a.collections[0]!.fields[1]!.hidden = true)],
      ["a view's limit", (a) => (view(a, "recent_books_finished").limit = 5)],
      ["a formula's text", (a) => (view(a, "due_books_finished").keep = "record.finished && days(record.finished, today) >= 0")],
      ["a formula where there was none", (a) => (view(a, "all_books").keep = "record.read")],
      ["a view's filter", (a) => (view(a, "all_books").where = [{ field: "read", equals: true }])],
      ["a view's order", (a) => (view(a, "recent_books_finished").orderBy = { field: "finished", direction: "asc" })],
      ["a view listing another thing", (a) => (view(a, "all_visits").collection = "books")],
      ["a view's columns with no field behind the move", (a) => view(a, "recent_books_finished").columns!.reverse()],
      ["what a view works out", (a) => (view(a, "last_per_books_visits_on").computed[0]!.expr = "count(filter(records.visits, 'book', record.id))")],
      ["the views in another order", (a) => a.views.reverse()],
      ["the things in another order", (a) => a.collections.reverse()],
      ["the options in another order", (a) => { const genre = a.collections[0]!.fields[4]!; if (genre.type === "select") genre.options.reverse(); }],
      ["an option's colour", (a) => { const genre = a.collections[0]!.fields[4]!; if (genre.type === "select") genre.options[0]!.color = "red"; }],
      ["a limit on a number", (a) => Object.assign(a.collections[0]!.fields[1]!, { max: 10 })],
      ["a thing's description", (a) => (a.collections[0]!.description = "What I read.")],
      ["a thing's label alone", (a) => (a.collections[0]!.label = "Library")],
      ["being a shared app", (a) => (a.module = "notes")],
      ["a day no longer defaulting to today", (a) => Object.assign(a.collections[1]!.fields[2]!, { defaultValue: undefined })],
      ["a new field that is hidden", (a) => void a.collections[0]!.fields.push({ id: "secret", label: "Secret", type: "text", required: false, hidden: true })],
      ["a new field with a limit", (a) => void a.collections[0]!.fields.push({ id: "stars", label: "Stars", type: "number", required: false, hidden: false, integer: false, max: 5 })],
      ["a new thing with a description", (a) => void a.collections.push({ id: "shelves", label: "Shelves", singular: "shelf", plural: "shelves", description: "Where they stand.", fields: [] })],
    ];
    for (const [what, change] of unsaid) {
      const result = compared(change);
      assert.equal(result.nothing, false, what);
      assert.ok(result.refusals.includes(c.CANNOT_DESCRIBE), `${what}: ${JSON.stringify(result.refusals)}`);
    }
    assert.equal(c.CANNOT_DESCRIBE, "This change does something Enio cannot describe yet, so it was not made.");
  });

  test("what a row does say is not held against it: a relabel is the label and nothing beside it", () => {
    const relabel = compared((a) => (a.collections[0]!.fields[1]!.label = "Length"));
    assert.deepEqual(relabel.refusals, []);
    // The same row, with something under it that the row does not say.
    const more = compared((a) => {
      a.collections[0]!.fields[1]!.label = "Length";
      a.collections[0]!.fields[1]!.description = "How long it is.";
    });
    assert.deepEqual(more.refusals, [c.CANNOT_DESCRIBE]);
    assert.deepEqual(
      c.differing(base(), (() => { const a = clone(base()); a.collections[0]!.fields[1]!.label = "Length"; a.collections[0]!.fields[1]!.description = "How long it is."; return AppManifest.parse(a); })()).sort(),
      ["collections.books.fields.pages.description", "collections.books.fields.pages.label"],
    );
    // A view under another name is a row, and that row says the name and no more.
    assert.deepEqual(compared((a) => (view(a, "recent_books_finished").label = "Lately")).refusals, []);
    const renamed = compared((a) => {
      view(a, "recent_books_finished").label = "Lately";
      view(a, "recent_books_finished").limit = 5;
    });
    assert.deepEqual(renamed.refusals, [c.CANNOT_DESCRIBE]);
    // A new plain field is all said by its row; so is one taken out, whatever it held.
    assert.deepEqual(compared((a) => void a.collections[0]!.fields.push({ id: "stars", label: "Stars", type: "number", required: true, hidden: false, integer: false })).refusals, []);
    assert.deepEqual(compared((a) => void a.collections[0]!.fields.pop()).refusals, []);
  });
});

describe("the apps that came with Enio", () => {
  test("cannot be changed: one sentence says why, no working copy is started, and nothing is written", () => {
    assert.ok(m.installApp("followups").ok);
    const snapshot = () => Object.fromEntries(["contacts", "followups"].map((id) => [id, definition(id)]));
    const before = snapshot();
    const drafts = existsSync(dr.draftsDir()) ? readdirSync(dr.draftsDir()).sort() : [];
    for (const [id, name] of [["contacts", "Contacts"], ["followups", "Follow-ups"]] as const) {
      const sentence = `${name} came with Enio, and apps that came with Enio cannot be changed here yet.`;
      assert.equal(v.cannotChange(loaded(id)), sentence);
      const started = dr.startChange(id);
      assert.deepEqual(started, { ok: false, code: "cannot", reason: sentence });
      assert.deepEqual(c.startUndo(id), { ok: false, code: "cannot", reason: sentence });
      assert.equal(dr.changeOf(id), null);
    }
    assert.deepEqual(snapshot(), before);
    assert.deepEqual(existsSync(dr.draftsDir()) ? readdirSync(dr.draftsDir()).sort() : [], drafts);
    assert.equal(c.startUndo("no_such_app").ok, false);
  });

  test("an app that begins to use Contacts says so, and when it stops a form for a person is put away for that, not as a thing the app had", () => {
    assert.ok(m.appById("contacts"), "Contacts was added by the test before");
    const id = made("Shelf Borrowers");
    const draft = edit(id, withField("books", { label: "Borrower", type: "person", fromContacts: true }));
    const preview = review(draft.id);
    assert.deepEqual(lines(preview), ["added field: - > Borrower (a person from your Contacts)"]);
    assert.deepEqual(rowFor(preview, "field", "borrower").also, ["Shelf Borrowers will use your Contacts."]);
    approve(draft.id);
    assert.deepEqual(loaded(id).manifest.uses.map((use) => use.module), ["contacts"]);

    // Why the app uses Contacts is said by the field's name, and follows it.
    const relabel = review(
      edit(id, (design) => {
        fieldOf(design, "books", "borrower").label = "Lent out to";
      }).id,
    );
    assert.deepEqual(lines(relabel), ["changed field: Borrower (a person from your Contacts) > Lent out to (a person from your Contacts)"]);
    assert.deepEqual(relabel.refusals, []);
    dr.discardDraft(dr.changeOf(id)!.id);

    const person = r.propose(loaded(id), { ref: "contacts.people", recordId: null, values: { name: "Ana Souza" }, sessionId: "s-ana", request: null });
    const stop = edit(id, without("books", "borrower"));
    const second = review(stop.id);
    assert.deepEqual(rowFor(second, "field", "borrower").also, ["Shelf Borrowers will no longer use your Contacts."]);
    assert.equal(second.forms, 1);
    const using = clone(loaded(id).manifest);
    const people = loaded(id).collections.filter((one) => one.id === "contacts.people");
    assert.equal(people.length, 1, "what the app reached in Contacts while it used it");
    const { done } = approve(stop.id);
    // The form was for a person in Contacts. The app never had people, and
    // is not said to have lost them: it no longer uses Contacts, in the
    // words the line under the row said it.
    const line = "Shelf Borrowers changed, so the person form that was waiting here was put away: Shelf Borrowers no longer uses your Contacts.";
    assert.deepEqual(done.discarded, [{ session: "s-ana", line }]);
    assert.equal(t.isFormAccount(line), true, "a line the keeper's reading of a thread closes the form with");
    assert.equal(r.getProposal(loaded(id), person.id)?.status, "discarded");
    assert.deepEqual(loaded(id).manifest.uses, []);

    // The reason as the comparison gives it, for whoever words the line.
    const waiting = (collection: string) => ({ id: "f1", collection, recordId: null, session: "s-ana", keys: ["name"], values: { name: "Ana Souza" } });
    const unused =c.compare(using, loaded(id).manifest, { forms: [waiting("contacts.people")], reachable: people });
    assert.deepEqual(unused.forms.map((away) => [away.singular, away.why]), [["person", { unused: "Contacts" }]]);
    // A thing of the app's own that leaves (an undo of the change that added it) is still gone.
    const visits = AppManifest.parse({ ...using, collections: using.collections.filter((one) => one.id !== "visits"), views: using.views.filter((view) => view.collection !== "visits" && !/visits/.test(JSON.stringify(view))), words: using.words.filter((word) => !word.startsWith("visit")) });
    const gone = c.compare(using, visits, { forms: [waiting("visits")], undo: true });
    assert.deepEqual(gone.forms.map((away) => [away.singular, away.why]), [["visit", { gone: "visits" }]]);
  });
});

/* ───────────────────────────── earlier forms in a thread, after a change ── */

type Msg = { role: string; content: string | null; tool_calls?: Array<{ function: { name: string; arguments: string } }> };
const callsIn = (messages: Msg[]) => messages.filter((one) => one.tool_calls?.length).map((one) => [one.tool_calls![0]!.function.name, JSON.parse(one.tool_calls![0]!.function.arguments)]);
const resultsIn = (messages: Msg[]) => messages.filter((one) => one.role === "tool").map((one) => String(one.content));
const accountsIn = (messages: Msg[]) => messages.filter((one) => one.role === "assistant" && t.isFormAccount(String(one.content ?? ""))).map((one) => String(one.content));

describe("an earlier form in a thread, after the app was changed", () => {
  /** A book filled in by the keeper's own tool and saved, as a thread holds it. */
  async function thread(id: string): Promise<Msg[]> {
    t.setRecordScope({ app: loaded(id), sessionId: "s-thread", request: null, open: null });
    const out = await t.buildRecordTools().find((tool) => tool.name === "add_record")!.run({ collection: "books", values: { title: "Ulysses", pages: 730, genre: "novel" } });
    t.setRecordScope(null);
    const text = typeof out === "string" ? out : (out as { text: string }).text;
    assert.equal(text, `I filled in a new book for ${loaded(id).manifest.name}. It is not saved yet: check it and press Save.\n\n- Title: Ulysses\n- Pages: 730\n- Genre: Novel`);
    const form = r.pendingProposals(loaded(id)).at(-1)!;
    assert.ok(r.settleProposal(loaded(id), form.id, { save: form.values }, NOW).ok);
    return [
      { role: "user", content: "add Ulysses, 730 pages, a novel" },
      { role: "assistant", content: text },
      { role: "assistant", content: `You saved Ulysses to ${loaded(id).manifest.name}.` },
      { role: "user", content: "how long is it?" },
    ];
  }
  const read = (id: string, messages: Msg[]): Msg[] => t.formsAsCalls(clone(messages), messages.length, loaded(id));
  const SAVED = "The form was shown to the user, and they saved it. This is finished.";
  /** Where former labels come from once this is joined (tools/records.ts): the kept versions. */
  const fromVersions = { fields: v.formerLabels, options: v.formerOptionLabels };

  test("after a relabel and after a removal it is still the call it was, under the id the field has, with what became of it", async () => {
    t.setFormerLabels(fromVersions);
    const id = made("Shelf Thread");
    const messages = await thread(id);
    const asCall = [["add_record", { collection: "books", values: { title: "Ulysses", pages: 730, genre: "novel" } }]];
    assert.deepEqual(callsIn(read(id, messages)), asCall);

    apply(id, (design) => {
      fieldOf(design, "books", "pages").label = "Length";
      fieldOf(design, "books", "genre").options![0]!.label = "Fiction";
    });
    const relabelled = read(id, messages);
    assert.deepEqual(callsIn(relabelled), asCall, "Pages is read as the field that is called Length now, and Novel as the choice it was");
    assert.deepEqual(resultsIn(relabelled), [SAVED]);
    assert.deepEqual(accountsIn(relabelled), [], "nothing is left reading 'not saved yet'");

    apply(id, without("books", "pages"));
    const removed = read(id, messages);
    assert.deepEqual(callsIn(removed), [["add_record", { collection: "books", values: { title: "Ulysses", genre: "novel" } }]], "the line of the field that went is dropped, and the call is made from the rest");
    assert.deepEqual(resultsIn(removed), [SAVED], "the outcome stays");
    assert.deepEqual(accountsIn(removed), []);

    // Without the kept versions to read from, the floor: the form stays a
    // sentence, and so does the line under it.
    t.setFormerLabels(null);
    assert.deepEqual(read(id, messages), messages);
    t.setFormerLabels(fromVersions);
  });

  test("with no kept version the thread reads byte for byte as it did before there could be one", async () => {
    const id = made("Shelf Thread Plain");
    const messages = await thread(id);
    assert.deepEqual(kept(id), []);
    t.setFormerLabels(null);
    const plain = JSON.stringify(read(id, messages));
    t.setFormerLabels(fromVersions);
    assert.equal(JSON.stringify(read(id, messages)), plain);
    assert.deepEqual(callsIn(read(id, messages)), [["add_record", { collection: "books", values: { title: "Ulysses", pages: 730, genre: "novel" } }]]);
    t.setFormerLabels(null);
  });

  test("the line for a form put away closes that form in the thread", async () => {
    t.setFormerLabels(fromVersions);
    const id = made("Shelf Thread Away");
    t.setRecordScope({ app: loaded(id), sessionId: "s-away", request: null, open: null });
    const out = await t.buildRecordTools().find((tool) => tool.name === "add_record")!.run({ collection: "books", values: { title: "Ulysses", pages: 730 } });
    t.setRecordScope(null);
    const text = typeof out === "string" ? out : (out as { text: string }).text;
    const { done } = apply(id, without("books", "pages"));
    assert.deepEqual(done.discarded.map((one) => one.session), ["s-away"]);
    const messages: Msg[] = [
      { role: "user", content: "add Ulysses, 730 pages" },
      { role: "assistant", content: text },
      { role: "assistant", content: done.discarded[0]!.line },
      { role: "user", content: "is anything waiting?" },
    ];
    const seen = read(id, messages);
    assert.deepEqual(callsIn(seen), [["add_record", { collection: "books", values: { title: "Ulysses" } }]]);
    assert.deepEqual(resultsIn(seen), ["The form was shown to the user, and it was put away unsaved when the app was changed. This is finished."]);
    assert.deepEqual(accountsIn(seen), []);
    t.setFormerLabels(null);
  });
});

describe("names in a message, after a change to what rows are called", () => {
  test("a visit is found by what it is called now, as soon as the change is approved", () => {
    const id = made("Shelf Names");
    const named = (words: string): string[] => x.namedIn(words, loaded(id)).map((one) => one.title);
    assert.deepEqual(named("what about Lisbon?"), ["Lisbon"]);
    assert.deepEqual(named("I saw Marta Nunes again"), []);

    // Visits are called by nothing, so each goes by the first thing it says.
    apply(id, without("visits", "place"));
    assert.deepEqual(named("I saw Marta Nunes again"), ["Marta Nunes"]);
    assert.deepEqual(named("what about Lisbon?"), [], "and no longer by what it used to be called");
  });
});
