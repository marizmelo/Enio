import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Design } from "./apps/design.js";
import type { FormerLabels } from "./tools/records.js";

/**
 * What an app has been: the versions kept beside it, and what is read off
 * them and off its rows before anything about it is changed.
 *
 * What breaks quietly here: an app whose file was edited by hand taken for
 * one that can be compiled again, and losing what the design cannot say; a
 * version folder that does not read stopping the app being opened; an id
 * the app once had handed to a new field because no row holds it today, so
 * that a row's own Undo writes an old number under a field of another kind;
 * a choice's stored value handed to a new choice; a field offered back with
 * the wrong definition or the wrong count; and an old form read by a label
 * its field never had.
 *
 * change.ts is what files a version. Here one is filed by hand, as the
 * three files it is.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-versions-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
delete process.env.ENIO_BUILTIN_APPS;
delete process.env.ENIO_APPS_DIR;
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });

const v = await import("./apps/versions.js");
const dr = await import("./apps/drafts.js");
const d = await import("./apps/design.js");
const m = await import("./apps/manifest.js");
const r = await import("./apps/records.js");
const x = await import("./apps/cross-index.js");
const { closeDb } = await import("./memory/db.js");
after(() => {
  r.closeAppData();
  x.closeIndex();
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

const NOW = new Date(2026, 10, 28, 14, 30);
const pretty = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** An app that is there, made the way a person makes one. */
function added(design: unknown): string {
  const draft = dr.createDraft({ design });
  const done = dr.addDraft(draft.id, draft.rev);
  assert.ok(done.ok, JSON.stringify(done));
  return done.appId;
}
const app = (id: string) => {
  const found = m.appById(id);
  assert.ok(found, `${id} is loaded`);
  return found;
};
function addRow(appId: string, ref: string, values: Record<string, unknown>) {
  const written = r.createRow(app(appId), ref, values, NOW);
  assert.ok(written.ok);
  return written.row;
}
const THREE = ["app.json", "SKILL.md", "design.json"];
/**
 * What approving a change leaves on disk: the three files as they were,
 * filed under the version they were, and the three written again from the
 * changed design at the next version. `back` is fields put back.
 */
function changed(appId: string, change: (design: Design) => void, back: Record<string, string[]> = {}): void {
  const now = app(appId);
  const n = now.manifest.version;
  const kept = join(now.dir, ".versions", String(n));
  mkdirSync(kept, { recursive: true });
  for (const file of THREE) cpSync(join(now.dir, file), join(kept, file));
  const design = clone(v.designOf(now));
  change(design);
  const next = d.normalizeDesign(design, { pins: v.pinsOf(now), everHeld: v.everHeld(now), resurrect: back }).design;
  const compiled = d.compileDesign(next);
  writeFileSync(join(now.dir, "design.json"), pretty(next));
  writeFileSync(join(now.dir, "SKILL.md"), compiled.skill);
  writeFileSync(join(now.dir, "app.json"), pretty({ ...(compiled.manifest as Record<string, unknown>), version: n + 1 }));
  m.forgetLoadedApps();
  assert.equal(app(appId).manifest.version, n + 1, JSON.stringify(m.loadApps().problems));
}
const fieldsOf = (design: Design, thing: string) => design.things.find((t) => t.id === thing)!.fields;

const library = (name: string) => ({
  name,
  things: [
    {
      singular: "book",
      plural: "books",
      calledBy: "title",
      fields: [
        { label: "Title", type: "text" },
        { label: "Pages", type: "number" },
        { label: "Genre", type: "choice", options: ["Novel", "Essays", "Poetry"] },
        { label: "Lent", type: "yes_no" },
      ],
    },
  ],
  example: "I finished Solaris last night",
});

describe("which apps can be changed here", () => {
  test("one made here can; the two that came with Enio cannot, and each says why in one sentence", () => {
    const shelf = added(library("Shelf"));
    assert.equal(v.cannotChange(app(shelf)), null);
    // The design it was made from, without the stamp written beside it.
    const { made, ...written } = JSON.parse(readFileSync(join(app(shelf).dir, "design.json"), "utf8")) as Record<string, unknown>;
    assert.deepEqual(v.designOf(app(shelf)), written);
    assert.match(String(made), /^[0-9a-f]{64}$/);

    assert.ok(m.installApp("followups").ok);
    assert.equal(v.cannotChange(app("contacts")), "Contacts came with Enio, and apps that came with Enio cannot be changed here yet.");
    assert.equal(v.cannotChange(app("followups")), "Follow-ups came with Enio, and apps that came with Enio cannot be changed here yet.");
    // Asked for the design anyway, there is none to hand over: not an empty one.
    assert.throws(() => v.designOf(app("contacts")), /^Error: Contacts came with Enio, and apps that came with Enio cannot be changed here yet\.$/);
    assert.deepEqual(readdirSync(app("contacts").dir).sort(), ["SKILL.md", "app.json"]);
  });

  test("an app.json that says what its design does not was edited by hand, whatever the edit", () => {
    const id = added(library("Edited"));
    const file = join(app(id).dir, "app.json");
    const original = readFileSync(file, "utf8");
    const byHand = "Edited's file was edited by hand, so it cannot be changed here.";
    const edits: Array<(manifest: { collections: Array<{ fields: Array<Record<string, unknown>> }>; views: Array<Record<string, unknown>>; words: string[] }) => void> = [
      (manifest) => (manifest.collections[0]!.fields[1]!.hidden = true),
      (manifest) => (manifest.collections[0]!.fields[1]!.min = 1),
      (manifest) => (manifest.collections[0]!.fields[1]!.label = "Length"),
      (manifest) => (manifest.views[0]!.where = [{ field: "lent", equals: true }]),
      (manifest) => manifest.words.push("novels"),
      (manifest) => manifest.collections[0]!.fields.reverse(),
    ];
    for (const edit of edits) {
      const manifest = JSON.parse(original) as Parameters<typeof edit>[0];
      edit(manifest);
      writeFileSync(file, pretty(manifest));
      m.forgetLoadedApps();
      assert.equal(v.cannotChange(app(id)), byHand, edit.toString());
    }
    // The version is the one thing a change writes that the design does not say.
    writeFileSync(file, pretty({ ...(JSON.parse(original) as Record<string, unknown>), version: 4 }));
    m.forgetLoadedApps();
    assert.equal(app(id).manifest.version, 4);
    assert.equal(v.cannotChange(app(id)), null);
    // Key order is not an edit either.
    const keys = JSON.parse(original) as Record<string, unknown>;
    writeFileSync(file, pretty(Object.fromEntries(Object.entries(keys).reverse())));
    m.forgetLoadedApps();
    assert.equal(v.cannotChange(app(id)), null);
  });

  test("when the two do not agree, the stamp on the design says which it was: an earlier Enio, a hand, or not known", () => {
    const id = added(library("Stamped"));
    const appFile = join(app(id).dir, "app.json");
    const designFile = join(app(id).dir, "design.json");
    const manifest = JSON.parse(readFileSync(appFile, "utf8")) as Record<string, unknown> & { collections: Array<{ fields: Array<Record<string, unknown>> }> };
    const { made, ...design } = JSON.parse(readFileSync(designFile, "utf8")) as Record<string, unknown>;
    // The stamp is of the design and the app.json written beside it, and of
    // neither the stamp itself nor the version, which every change raises.
    assert.equal(made, v.madeStamp(design, readFileSync(appFile, "utf8")));
    assert.equal(v.madeStamp({ ...design, made: "anything" }, pretty({ ...manifest, version: 9 })), made);
    assert.equal(v.madeStamp(design, pretty(Object.fromEntries(Object.entries(manifest).reverse()))), made, "key order is not a difference");
    assert.notEqual(v.madeStamp(design, pretty({ ...manifest, description: "Holds your books." })), made);
    const put = (appJson: unknown, designJson: unknown): string | null => {
      writeFileSync(appFile, pretty(appJson));
      writeFileSync(designFile, pretty(designJson));
      m.forgetLoadedApps();
      return v.cannotChange(app(id));
    };
    const earlier = "Stamped was made with an earlier Enio, and cannot be changed here yet.";
    const byHand = "Stamped's file was edited by hand, so it cannot be changed here.";
    const unknown = "Stamped's file is not what Enio wrote for it (it was edited by hand, or made with an earlier Enio), so it cannot be changed here.";

    // What an Enio that worded one derived line another way would have
    // written: its own app.json, and its design stamped with it. Nobody
    // touched either, and it is not said that somebody did.
    assert.equal(manifest.description, "Keeps your books.");
    const older = { ...manifest, description: "Holds your books." };
    const stamped = { ...design, made: v.madeStamp(design, pretty(older)) };
    assert.equal(put(older, stamped), earlier);
    assert.equal(put({ ...older, version: 4 }, stamped), earlier, "a change raises the version and nothing else");
    assert.deepEqual(dr.startChange(id), { ok: false, code: "cannot", reason: earlier }, "and it is still not changed here");

    // The same pair, and then a hand in either file: the stamp no longer matches.
    const hidden = clone(older);
    hidden.collections[0]!.fields[1]!.hidden = true;
    assert.equal(put(hidden, stamped), byHand);
    const relabelled = clone(stamped) as unknown as Design & { made: string };
    relabelled.things[0]!.fields[1]!.label = "Length";
    assert.equal(put(older, relabelled), byHand);
    assert.equal(put(older, { ...stamped, made: "0".repeat(64) }), byHand);

    // A design from before there was a stamp cannot say which it was.
    assert.equal(put(older, design), unknown);
    assert.equal(put(older, { ...design, made: 7 }), unknown);

    // And a pair that agrees can be changed, stamped or not, whatever the stamp says.
    assert.equal(put(manifest, { ...design, made }), null);
    assert.equal(put(manifest, design), null);
    assert.equal(put(manifest, { ...design, made: "0".repeat(64) }), null);
  });

  test("a design.json that is gone, broken or not this app's design is the same answer, and none throws", () => {
    const id = added(library("Orphaned"));
    const file = join(app(id).dir, "design.json");
    const original = readFileSync(file, "utf8");
    const design = JSON.parse(original) as Design;
    const byHand = "Orphaned's file was edited by hand, so it cannot be changed here.";
    const others: string[] = [
      "{ not json",
      "[]",
      pretty({ ...design, things: [{ ...design.things[0]!, fields: design.things[0]!.fields.slice(0, 2) }] }),
      // A field's id as its label would make it today is not the id its rows are under.
      pretty({ ...design, things: [{ ...design.things[0]!, fields: design.things[0]!.fields.map((f) => (f.id === "pages" ? { ...f, id: "page_count" } : f)) }] }),
      pretty({ ...design, things: Array.from({ length: 40 }, () => design.things[0]!) }),
    ];
    for (const text of others) {
      writeFileSync(file, text);
      assert.equal(v.cannotChange(app(id)), byHand, text.slice(0, 60));
    }
    // Far past what an app holds, in the way that takes seconds to make whole
    // (every pair of dates is a view that could be offered): it is not made
    // whole to find that out, here or as a kept version.
    const wide = JSON.stringify({ ...design, things: [{ ...design.things[0]!, fields: Array.from({ length: 8000 }, (_, n) => ({ id: `d${n}`, label: `D ${n}`, type: "date", required: false })) }] });
    assert.ok(wide.length < 1_000_000);
    writeFileSync(file, wide);
    mkdirSync(join(app(id).dir, ".versions", "0"), { recursive: true });
    writeFileSync(join(app(id).dir, ".versions", "0", "app.json"), readFileSync(join(app(id).dir, "app.json"), "utf8"));
    writeFileSync(join(app(id).dir, ".versions", "0", "design.json"), wide);
    const began = Date.now();
    assert.equal(v.cannotChange(app(id)), byHand);
    assert.deepEqual(v.keptVersions(app(id)), []);
    assert.ok(Date.now() - began < 1500, `${Date.now() - began} ms`);
    rmSync(join(app(id).dir, ".versions"), { recursive: true });
    rmSync(file);
    // It did not come with Enio, and is not said to have.
    assert.equal(v.cannotChange(app(id)), byHand);
    assert.throws(() => v.designOf(app(id)));
    writeFileSync(file, original);
    assert.equal(v.cannotChange(app(id)), null);
  });
});

describe("the versions kept beside an app", () => {
  test("none is none; they are read oldest first by number; one that does not read is skipped", () => {
    const id = added(library("Kept"));
    assert.deepEqual(v.keptVersions(app(id)), []);
    assert.equal(v.newestKept(app(id)), null);

    changed(id, (design) => (fieldsOf(design, "books")[1]!.label = "Page count"));
    changed(id, (design) => (fieldsOf(design, "books")[1]!.label = "Length"));
    const dir = join(app(id).dir, ".versions");
    assert.deepEqual(readdirSync(dir).sort(), ["0", "1"]);
    // Ten is after two, which a list of names does not say.
    cpSync(join(dir, "1"), join(dir, "10"), { recursive: true });
    cpSync(join(dir, "0"), join(dir, "2"), { recursive: true });

    // Everything that is not a version, each a way a folder goes wrong.
    mkdirSync(join(dir, "3"));
    writeFileSync(join(dir, "3", "app.json"), "{ half written");
    cpSync(join(dir, "1"), join(dir, "4"), { recursive: true });
    rmSync(join(dir, "4", "design.json"));
    cpSync(join(dir, "1"), join(dir, "5"), { recursive: true });
    writeFileSync(join(dir, "5", "app.json"), pretty({ ...(JSON.parse(readFileSync(join(dir, "5", "app.json"), "utf8")) as Record<string, unknown>), id: "another" }));
    cpSync(join(dir, "1"), join(dir, "6"), { recursive: true });
    writeFileSync(join(dir, "6", "design.json"), `{"padding":"${"x".repeat(1_000_001)}"}`);
    cpSync(join(dir, "1"), join(dir, "7.tmp"), { recursive: true });
    // Eight is there once, however many ways a folder can spell it.
    cpSync(join(dir, "1"), join(dir, "8"), { recursive: true });
    cpSync(join(dir, "1"), join(dir, "08"), { recursive: true });
    cpSync(join(dir, "1"), join(dir, "8.0"), { recursive: true });
    writeFileSync(join(dir, "9"), "a file where a folder goes");
    symlinkSync(join(dir, "1"), join(dir, "11"));

    const kept = v.keptVersions(app(id));
    assert.deepEqual(kept.map((k) => k.n), [0, 1, 2, 8, 10]);
    assert.deepEqual(kept.map((k) => k.manifest.collections[0]!.fields[1]!.label), ["Pages", "Page count", "Pages", "Page count", "Page count"]);
    assert.deepEqual(kept.map((k) => fieldsOf(k.design, "books")[1]!.label), ["Pages", "Page count", "Pages", "Page count", "Page count"]);
    assert.equal(kept[1]!.skill, readFileSync(join(dir, "1", "SKILL.md"), "utf8"));
    assert.equal(v.newestKept(app(id))?.n, 10);
    // The newest that reads, not the highest number there is a folder for.
    mkdirSync(join(dir, "12"));
    assert.equal(v.newestKept(app(id))?.n, 10);

    // A version with no guide is still a version.
    rmSync(join(dir, "10", "SKILL.md"));
    assert.equal(v.newestKept(app(id))?.skill, "");
  });

  test("a version keeps the ids it had, whatever its labels say now", () => {
    const id = added(library("Renamed"));
    changed(id, (design) => {
      fieldsOf(design, "books")[1]!.label = "Page count";
      fieldsOf(design, "books")[2]!.options![0]!.label = "Fiction";
    });
    changed(id, (design) => (fieldsOf(design, "books")[3]!.label = "Out on loan"));
    // The version filed second holds the first change: a field called Page count under `pages`.
    const one = v.keptVersions(app(id))[1]!;
    assert.deepEqual(fieldsOf(one.design, "books").map((f) => [f.id, f.label]), [["title", "Title"], ["pages", "Page count"], ["genre", "Genre"], ["lent", "Lent"]]);
    assert.deepEqual(fieldsOf(one.design, "books")[2]!.options, [{ value: "novel", label: "Fiction" }, { value: "essays", label: "Essays" }, { value: "poetry", label: "Poetry" }]);
    // And the app itself is still what its design compiles to after both.
    assert.equal(v.cannotChange(app(id)), null);
    assert.deepEqual(fieldsOf(v.designOf(app(id)), "books").map((f) => f.id), ["title", "pages", "genre", "lent"]);
  });

  test("a .versions that is not a folder is no versions, and nothing throws", () => {
    const id = added(library("Blocked"));
    writeFileSync(join(app(id).dir, ".versions"), "not a folder");
    assert.deepEqual(v.keptVersions(app(id)), []);
    assert.equal(v.newestKept(app(id)), null);
    assert.deepEqual(v.removedFields(app(id)), []);
    assert.deepEqual(v.everHeld(app(id)).things, ["books"]);
    assert.deepEqual(v.formerLabels(app(id), "books"), { title: ["Title"], pages: ["Pages"], genre: ["Genre"], lent: ["Lent"] });
  });
});

describe("the ids an app has, and has ever had", () => {
  test("what it has now is pinned: things, fields, and a choice's values", () => {
    const id = added({
      name: "Pinned",
      things: [
        { singular: "constructor", plural: "constructors", calledBy: "name", fields: [{ label: "Name", type: "text" }, { label: "Kind", type: "choices", options: ["Steel", "Timber"] }] },
        { singular: "site", plural: "sites", calledBy: null, fields: [{ label: "Constructor", type: "belongs_to", to: "constructors" }, { label: "Opened", type: "date" }] },
      ],
      example: "add a site for Arup",
    });
    // No new field is given the id `constructor` any more, and this is about
    // an app that has it: the same three files as an Enio before that wrote
    // them, with the plain id where the stepped one is.
    assert.deepEqual(app(id).collections.find((one) => one.id === "sites")!.fields.map((f) => f.id), ["constructor_2", "opened"]);
    for (const file of THREE) {
      const path = join(app(id).dir, file);
      writeFileSync(path, readFileSync(path, "utf8").replaceAll("constructor_2", "constructor"));
    }
    m.forgetLoadedApps();
    assert.equal(v.cannotChange(app(id)), null, "pinned, the id is kept, and the app can still be changed");
    assert.deepEqual(v.designOf(app(id)).things[1]!.fields.map((f) => f.id), ["constructor", "opened"]);
    assert.deepEqual(v.pinsOf(app(id)), {
      app: "pinned",
      things: {
        constructors: { fields: { name: { options: [] }, kind: { options: ["steel", "timber"] } } },
        sites: { fields: { constructor: { options: [] }, opened: { options: [] } } },
      },
    });
    // A field called "constructor" is an entry of its own, not the table's.
    assert.ok(Object.hasOwn(v.pinsOf(app(id)).things.sites!.fields, "constructor"));
  });

  test("ever held is the app, every kept version and the rows, and none of the three alone", () => {
    const id = added(library("Held"));
    const solaris = addRow(id, "books", { title: "Solaris", pages: 204, genre: "novel" });
    addRow(id, "books", { title: "Ubik", pages: 202, genre: "poetry" });
    assert.deepEqual(v.everHeld(app(id)), {
      things: ["books"],
      fields: { books: ["genre", "lent", "pages", "title"] },
      options: { "books.genre": ["essays", "novel", "poetry"] },
    });

    // Taken out with rows holding it: the rows say so, and so does the version.
    changed(id, (design) => {
      const books = design.things[0]!;
      books.fields = books.fields.filter((f) => f.id !== "pages");
      // A choice no row holds may go; one that rows hold is another matter (change.ts).
      fieldsOf(design, "books").find((f) => f.id === "genre")!.options = [{ value: "novel", label: "Novel" }, { value: "poetry", label: "Poetry" }];
    });
    let held = v.everHeld(app(id));
    assert.deepEqual(held.fields.books, ["genre", "lent", "pages", "title"]);
    // "essays" is in no row and not on the list now. The version that had it still knows.
    assert.deepEqual(held.options["books.genre"], ["essays", "novel", "poetry"]);

    // Every row's Pages cleared: the rows no longer say `pages` was ever used.
    const now = app(id);
    for (const row of r.listRows(now, "books")) assert.ok(r.updateRow(now, "books", row.id, { pages: null }, NOW).ok);
    assert.equal(Object.hasOwn(r.heldKeys(now, "books"), "pages"), false);
    held = v.everHeld(app(id));
    assert.ok(held.fields.books!.includes("pages"), "the kept version is what remembers");

    // A key in a row that no version ever had as a field is still an id that was used.
    assert.ok(r.updateRow(now, "books", solaris.id, { rating: 5, shelf: "" }, NOW).ok);
    held = v.everHeld(app(id));
    assert.ok(held.fields.books!.includes("rating"));
    // Nothing held under it is nothing to protect.
    assert.equal(held.fields.books!.includes("shelf"), false);

    // A choice a row holds that no list ever had (a file edited by hand).
    assert.ok(r.updateRow(now, "books", solaris.id, { genre: "memoir" }, NOW).ok);
    assert.deepEqual(v.everHeld(app(id)).options["books.genre"], ["essays", "memoir", "novel", "poetry"]);

    // A whole choice field taken out: its values stay listed under where it was.
    changed(id, (design) => (design.things[0]!.fields = design.things[0]!.fields.filter((f) => f.id !== "genre")));
    held = v.everHeld(app(id));
    assert.ok(held.fields.books!.includes("genre"));
    assert.deepEqual(held.options["books.genre"], ["essays", "memoir", "novel", "poetry"]);
    // A text field's values are not choices, whatever is written in them.
    assert.equal(Object.hasOwn(held.options, "books.title"), false);
  });

  test("handed to design.ts, they keep what the app has and step past everything it had", () => {
    const id = added(library("Stepped"));
    addRow(id, "books", { title: "Solaris", pages: 204, genre: "essays", lent: true });
    changed(id, (design) => {
      const books = design.things[0]!;
      books.fields = books.fields.filter((f) => f.id !== "pages");
      books.fields.find((f) => f.id === "genre")!.options = [{ value: "novel", label: "Novel" }, { value: "essays", label: "Essays" }];
      design.things.push({ id: "", singular: "shelf", plural: "shelves", calledBy: null, fields: [{ id: "", label: "Room", type: "text", required: false }] });
    });
    // The thing that change added is taken out again, as an undo would: only the version has it now.
    changed(id, (design) => (design.things = design.things.filter((t) => t.id !== "shelves")));
    const now = app(id);
    const ctx = { pins: v.pinsOf(now), everHeld: v.everHeld(now) };
    assert.deepEqual(ctx.everHeld.things, ["books", "shelves"]);

    const design = clone(v.designOf(now));
    const books = design.things[0]!;
    // Relabelled, the app's own keep their ids.
    books.fields.find((f) => f.id === "lent")!.label = "Out on loan";
    books.fields.find((f) => f.id === "genre")!.options![0]!.label = "Fiction";
    // New, each labelled like something the app once had.
    books.fields.push({ id: "", label: "Pages", type: "text", required: false });
    books.fields.find((f) => f.id === "genre")!.options!.push({ value: "", label: "Poetry" });
    design.things.push({ id: "", singular: "shelf", plural: "shelves", calledBy: null, fields: [{ id: "", label: "Room", type: "text", required: false }] });

    let made = d.normalizeDesign(design, ctx).design;
    for (let save = 0; save < 3; save++) {
      assert.equal(made.id, "stepped");
      assert.deepEqual(made.things.map((t) => t.id), ["books", "shelves_2"], `save ${save}`);
      assert.deepEqual(fieldsOf(made, "books").map((f) => [f.id, f.label]), [["title", "Title"], ["genre", "Genre"], ["lent", "Out on loan"], ["pages_2", "Pages"]]);
      assert.deepEqual(fieldsOf(made, "books")[1]!.options, [{ value: "novel", label: "Fiction" }, { value: "essays", label: "Essays" }, { value: "poetry_2", label: "Poetry" }]);
      made = d.normalizeDesign(clone(made), ctx).design;
    }
    // The old number is still in the row, under the id no field has: not shown as the new field's.
    const row = r.listRows(now, "books")[0]!;
    assert.equal(row.data.pages, 204);
    assert.equal(Object.hasOwn(row.data, "pages_2"), false);
  });
});

describe("fields that were taken out and still hold values", () => {
  test("each is listed with the definition it last had and how many rows hold one", () => {
    const id = added(library("Removed"));
    addRow(id, "books", { title: "Solaris", pages: 204, genre: "novel", lent: false });
    addRow(id, "books", { title: "Ubik", pages: 202, genre: "essays" });
    addRow(id, "books", { title: "Emma", pages: 474 });
    addRow(id, "books", { title: "No count", pages: null });
    addRow(id, "books", { title: "Blank", pages: "" });
    assert.deepEqual(v.removedFields(app(id)), [], "nothing was taken out yet");

    // Renamed first, so two versions define it and the newer is the one it went by last.
    changed(id, (design) => (fieldsOf(design, "books")[1]!.label = "Page count"));
    changed(id, (design) => {
      const books = design.things[0]!;
      books.fields = books.fields.filter((f) => !["pages", "genre", "lent"].includes(f.id));
    });
    assert.deepEqual(v.removedFields(app(id)), [
      { thing: "books", field: { id: "pages", label: "Page count", type: "number", required: false }, label: "Page count", rows: 3 },
      { thing: "books", field: { id: "genre", label: "Genre", type: "choice", required: false, options: [{ value: "novel", label: "Novel" }, { value: "essays", label: "Essays" }, { value: "poetry", label: "Poetry" }] }, label: "Genre", rows: 2 },
      // A "no" that was filled in is something a row holds.
      { thing: "books", field: { id: "lent", label: "Lent", type: "yes_no", required: false }, label: "Lent", rows: 1 },
    ]);
    assert.deepEqual(v.keptField(app(id), "books", "pages"), { id: "pages", label: "Page count", type: "number", required: false });
    assert.equal(v.keptField(app(id), "books", "never"), null);
    assert.equal(v.keptField(app(id), "shelves", "pages"), null);

    // One put back is no longer one that was taken out.
    changed(id, (design) => design.things[0]!.fields.push(v.keptField(app(id), "books", "pages")!), { books: ["pages"] });
    assert.deepEqual(fieldsOf(v.designOf(app(id)), "books").map((f) => f.id), ["title", "pages"]);
    assert.deepEqual(v.removedFields(app(id)).map((gone) => gone.field.id), ["genre", "lent"]);
    assert.equal(r.currentValues(app(id).collections[0]!, r.listRows(app(id), "books").find((row) => row.data.title === "Solaris")!.data).pages, 204, "and its values are read again");
  });

  test("one no row holds is not offered, nor a key no version ever defined", () => {
    const id = added(library("Unheld"));
    const row = addRow(id, "books", { title: "Solaris", genre: "novel" });
    changed(id, (design) => {
      const books = design.things[0]!;
      books.fields = books.fields.filter((f) => f.id !== "pages" && f.id !== "genre");
    });
    assert.deepEqual(v.removedFields(app(id)).map((gone) => [gone.field.id, gone.rows]), [["genre", 1]]);
    // Written into the file by hand: held, and with no label or kind to come back as.
    assert.ok(r.updateRow(app(id), "books", row.id, { rating: 5 }, NOW).ok);
    assert.equal(r.heldKeys(app(id), "books").rating, 1);
    assert.deepEqual(v.removedFields(app(id)).map((gone) => gone.field.id), ["genre"]);
  });

  test("one that belonged to a thing the app no longer has is not offered: there is nothing for it to belong to again", () => {
    const id = added({
      ...library("Shelved"),
      things: [
        ...library("Shelved").things,
        { singular: "shelf", plural: "shelves", calledBy: "name", fields: [{ label: "Name", type: "text" }] },
        { singular: "room", plural: "rooms", calledBy: "name", fields: [{ label: "Name", type: "text" }] },
      ],
    });
    changed(id, (design) => {
      fieldsOf(design, "books").push({ id: "", label: "Shelf", type: "belongs_to", required: false, to: "shelves" });
      fieldsOf(design, "books").push({ id: "", label: "Room", type: "belongs_to", required: false, to: "rooms" });
    });
    addRow(id, "books", { title: "Solaris", shelf: "a-shelf", room: "a-room" });
    // Both fields out, and the thing one of them belonged to with them.
    changed(id, (design) => {
      const books = design.things[0]!;
      books.fields = books.fields.filter((f) => f.id !== "shelf" && f.id !== "room");
      design.things = design.things.filter((t) => t.id !== "shelves");
    });
    assert.deepEqual([r.heldKeys(app(id), "books").shelf, r.heldKeys(app(id), "books").room], [1, 1], "the rows hold both");
    assert.deepEqual(v.removedFields(app(id)).map((gone) => [gone.field.id, gone.field.to, gone.rows]), [["room", "rooms", 1]]);
    // The version that had it still knows it, for whoever asks by name.
    assert.equal(v.keptField(app(id), "books", "shelf")?.to, "shelves");
  });
});

describe("every label a field has gone by", () => {
  test("newest first, each once, with a field or a choice that is gone under the id it had", () => {
    const id = added(library("Labels"));
    // With no version kept there is nothing but today's.
    assert.deepEqual(v.formerLabels(app(id), "books"), { title: ["Title"], pages: ["Pages"], genre: ["Genre"], lent: ["Lent"] });
    assert.deepEqual(v.formerOptionLabels(app(id), "books", "genre"), { novel: ["Novel"], essays: ["Essays"], poetry: ["Poetry"] });

    changed(id, (design) => {
      fieldsOf(design, "books")[1]!.label = "Page count";
      fieldsOf(design, "books")[2]!.options![0]!.label = "Fiction";
    });
    changed(id, (design) => {
      fieldsOf(design, "books")[1]!.label = "Length";
      const genre = fieldsOf(design, "books")[2]!;
      genre.options = genre.options!.filter((o) => o.value !== "poetry");
    });
    // Back to a name it had: said once, where it is newest.
    changed(id, (design) => (fieldsOf(design, "books")[1]!.label = "Pages"));
    changed(id, (design) => (design.things[0]!.fields = design.things[0]!.fields.filter((f) => f.id !== "lent")));

    assert.deepEqual(v.formerLabels(app(id), "books"), { title: ["Title"], pages: ["Pages", "Length", "Page count"], genre: ["Genre"], lent: ["Lent"] });
    assert.deepEqual(v.formerOptionLabels(app(id), "books", "genre"), { novel: ["Fiction", "Novel"], essays: ["Essays"], poetry: ["Poetry"] });
    // Asked of what is not a choice, or not there: nothing, and no throw.
    assert.deepEqual(v.formerOptionLabels(app(id), "books", "pages"), {});
    assert.deepEqual(v.formerOptionLabels(app(id), "books", "never"), {});
    assert.deepEqual(v.formerLabels(app(id), "shelves"), {});
    assert.deepEqual(v.formerLabels(app(id), "contacts.people"), {});

    // They are the two halves of what a thread's old forms are read with.
    const seam: FormerLabels = { fields: v.formerLabels, options: v.formerOptionLabels };
    assert.deepEqual(seam.fields(app(id), "books").lent, ["Lent"]);
  });
});

describe("nothing here writes", () => {
  test("asking everything of an app leaves its folder as it was, and makes no data file", () => {
    const id = added(library("Untouched"));
    changed(id, (design) => (fieldsOf(design, "books")[1]!.label = "Page count"));
    const files = (dir: string): string[] => readdirSync(dir, { recursive: true }).map(String).sort();
    const before = files(app(id).dir);
    assert.equal(existsSync(join(app(id).dir, "data.db")), false);
    v.keptVersions(app(id));
    v.newestKept(app(id));
    v.cannotChange(app(id));
    v.designOf(app(id));
    v.pinsOf(app(id));
    v.everHeld(app(id));
    v.removedFields(app(id));
    v.keptField(app(id), "books", "pages");
    v.formerLabels(app(id), "books");
    v.formerOptionLabels(app(id), "books", "genre");
    assert.deepEqual(files(app(id).dir), before);
  });
});

/* ───────────────────────────── apps that were made before today's compiler ── */

/*
 * Two apps exactly as Enio wrote them: the text of design.json and of
 * app.json, byte for byte, pasted here and never made again by a test.
 * Every other test in the suite compiles its app with the compiler it then
 * asks, so none of them can see the compiler change what it makes of a
 * design that is already an app. That is not a risk in theory: between two
 * builds a few hours apart a needed tick stopped being written as needed
 * and a view over two links gained "as lender", and every app holding
 * either read "edited by hand" with nobody having touched it.
 *
 * Between them: every kind of field, a person from Contacts, a thing called
 * by nothing, two fields that belong to one thing with the views that count
 * through one of them, and every kind of view.
 */
const CHORES_DESIGN = `{
  "v": 1,
  "id": "chores",
  "name": "Chores",
  "description": "",
  "icon": "box",
  "things": [
    {
      "id": "chores",
      "singular": "chore",
      "plural": "chores",
      "calledBy": "name",
      "fields": [
        {
          "id": "name",
          "label": "Name",
          "type": "text",
          "required": false
        },
        {
          "id": "notes",
          "label": "Notes",
          "type": "long_text",
          "required": false
        },
        {
          "id": "minutes",
          "label": "Minutes",
          "type": "number",
          "required": false
        },
        {
          "id": "done",
          "label": "Done",
          "type": "yes_no",
          "required": false
        },
        {
          "id": "due",
          "label": "Due",
          "type": "date",
          "required": false
        },
        {
          "id": "started",
          "label": "Started",
          "type": "date_time",
          "required": false
        },
        {
          "id": "room",
          "label": "Room",
          "type": "choice",
          "required": false,
          "options": [
            {
              "value": "kitchen",
              "label": "Kitchen"
            },
            {
              "value": "hall",
              "label": "Hall"
            }
          ]
        },
        {
          "id": "tags",
          "label": "Tags",
          "type": "choices",
          "required": false,
          "options": [
            {
              "value": "indoor",
              "label": "Indoor"
            },
            {
              "value": "outdoor",
              "label": "Outdoor"
            }
          ]
        },
        {
          "id": "email",
          "label": "Email",
          "type": "email",
          "required": false
        },
        {
          "id": "link",
          "label": "Link",
          "type": "web_address",
          "required": false
        },
        {
          "id": "phone",
          "label": "Phone",
          "type": "phone",
          "required": false
        },
        {
          "id": "helper",
          "label": "Helper",
          "type": "person",
          "required": false,
          "fromContacts": false
        },
        {
          "id": "owner",
          "label": "Owner",
          "type": "person",
          "required": false,
          "fromContacts": true
        }
      ]
    },
    {
      "id": "visits",
      "singular": "visit",
      "plural": "visits",
      "calledBy": null,
      "fields": [
        {
          "id": "chore",
          "label": "Chore",
          "type": "belongs_to",
          "required": false,
          "to": "chores"
        },
        {
          "id": "on",
          "label": "On",
          "type": "date",
          "required": false
        },
        {
          "id": "what_happened",
          "label": "What happened",
          "type": "long_text",
          "required": true
        }
      ]
    }
  ],
  "views": [
    {
      "id": "all_chores",
      "template": "all",
      "thing": "chores",
      "label": ""
    },
    {
      "id": "all_visits",
      "template": "all",
      "thing": "visits",
      "label": ""
    },
    {
      "id": "recent_chores_due",
      "template": "recent",
      "thing": "chores",
      "label": "",
      "date": "due"
    },
    {
      "id": "due_chores_due",
      "template": "due",
      "thing": "chores",
      "label": "",
      "date": "due",
      "flag": "done"
    },
    {
      "id": "not_yet_chores_done",
      "template": "not_yet",
      "thing": "chores",
      "label": "",
      "flag": "done"
    },
    {
      "id": "recent_visits_on",
      "template": "recent",
      "thing": "visits",
      "label": "",
      "date": "on"
    },
    {
      "id": "last_per_chores_visits_on",
      "template": "last_per",
      "thing": "chores",
      "label": "",
      "date": "on",
      "from": "visits",
      "via": "chore"
    },
    {
      "id": "quiet_chores_visits_on",
      "template": "quiet",
      "thing": "chores",
      "label": "",
      "date": "on",
      "from": "visits",
      "via": "chore",
      "days": 30
    }
  ],
  "words": [],
  "example": "I took out the bins",
  "made": "18cea155bf61814a0c5bb669086c7e5d6d7470ed00e8e16bfaabaefd4cf8b253"
}
`;
const CHORES_APP = `{
  "id": "chores",
  "name": "Chores",
  "description": "Keeps your chores and visits.",
  "icon": "box",
  "uses": [
    {
      "module": "contacts",
      "access": "readwrite",
      "reason": "Owner is a person in your Contacts."
    }
  ],
  "collections": [
    {
      "id": "chores",
      "label": "Chores",
      "singular": "chore",
      "plural": "chores",
      "titleField": "name",
      "fields": [
        {
          "id": "name",
          "label": "Name",
          "type": "text",
          "required": true
        },
        {
          "id": "notes",
          "label": "Notes",
          "type": "longText"
        },
        {
          "id": "minutes",
          "label": "Minutes",
          "type": "number"
        },
        {
          "id": "done",
          "label": "Done",
          "type": "boolean"
        },
        {
          "id": "due",
          "label": "Due",
          "type": "date"
        },
        {
          "id": "started",
          "label": "Started",
          "type": "datetime"
        },
        {
          "id": "room",
          "label": "Room",
          "type": "select",
          "options": [
            {
              "value": "kitchen",
              "label": "Kitchen"
            },
            {
              "value": "hall",
              "label": "Hall"
            }
          ]
        },
        {
          "id": "tags",
          "label": "Tags",
          "type": "multiSelect",
          "options": [
            {
              "value": "indoor",
              "label": "Indoor"
            },
            {
              "value": "outdoor",
              "label": "Outdoor"
            }
          ]
        },
        {
          "id": "email",
          "label": "Email",
          "type": "email"
        },
        {
          "id": "link",
          "label": "Link",
          "type": "url"
        },
        {
          "id": "phone",
          "label": "Phone",
          "type": "phone"
        },
        {
          "id": "helper",
          "label": "Helper",
          "type": "text"
        },
        {
          "id": "owner",
          "label": "Owner",
          "type": "reference",
          "collection": "contacts.people"
        }
      ]
    },
    {
      "id": "visits",
      "label": "Visits",
      "singular": "visit",
      "plural": "visits",
      "titleField": "what_happened",
      "fields": [
        {
          "id": "chore",
          "label": "Chore",
          "type": "reference",
          "collection": "chores"
        },
        {
          "id": "on",
          "label": "On",
          "type": "date",
          "defaultValue": "now"
        },
        {
          "id": "what_happened",
          "label": "What happened",
          "type": "longText",
          "required": true
        }
      ]
    }
  ],
  "views": [
    {
      "id": "all_chores",
      "label": "All chores",
      "description": "Every chore, by name.",
      "collection": "chores",
      "orderBy": {
        "field": "name",
        "direction": "asc"
      }
    },
    {
      "id": "all_visits",
      "label": "All visits",
      "description": "Every visit, in the order they were added.",
      "collection": "visits"
    },
    {
      "id": "recent_chores_due",
      "label": "Recent chores",
      "description": "The newest chores first, by due.",
      "collection": "chores",
      "columns": [
        "due",
        "name",
        "minutes",
        "done",
        "started"
      ],
      "orderBy": {
        "field": "due",
        "direction": "desc"
      },
      "limit": 50
    },
    {
      "id": "due_chores_due",
      "label": "Chores due",
      "description": "Chores whose due has come or passed and are not done.",
      "collection": "chores",
      "columns": [
        "due",
        "name",
        "minutes",
        "done",
        "started"
      ],
      "keep": "!record.done && record.due && days(record.due, today) >= 0",
      "orderBy": {
        "field": "due",
        "direction": "asc"
      }
    },
    {
      "id": "not_yet_chores_done",
      "label": "Chores not done",
      "description": "Chores that are not done yet.",
      "collection": "chores",
      "keep": "!record.done"
    },
    {
      "id": "recent_visits_on",
      "label": "Recent visits",
      "description": "The newest visits first, by on.",
      "collection": "visits",
      "columns": [
        "on",
        "what_happened",
        "chore"
      ],
      "orderBy": {
        "field": "on",
        "direction": "desc"
      },
      "limit": 50
    },
    {
      "id": "last_per_chores_visits_on",
      "label": "Chores with last visit",
      "description": "Every chore, with the day of the last visit.",
      "collection": "chores",
      "columns": [
        "name",
        "minutes",
        "done",
        "last_on"
      ],
      "computed": [
        {
          "id": "last_on",
          "label": "Last on",
          "expr": "latest(filter(records.visits, 'chore', record.id), 'on')"
        }
      ],
      "orderBy": {
        "field": "name",
        "direction": "asc"
      }
    },
    {
      "id": "quiet_chores_visits_on",
      "label": "Chores with no visit in 30 days",
      "description": "Chores with no visit in the last 30 days, or none at all.",
      "collection": "chores",
      "columns": [
        "name",
        "minutes",
        "last_on"
      ],
      "computed": [
        {
          "id": "last_on",
          "label": "Last on",
          "expr": "latest(filter(records.visits, 'chore', record.id), 'on')"
        }
      ],
      "keep": "!computed.last_on || days(computed.last_on, today) > 30",
      "orderBy": {
        "field": "last_on",
        "direction": "asc"
      }
    }
  ],
  "words": [
    "chore",
    "chores",
    "visit",
    "visits"
  ],
  "example": "I took out the bins"
}
`;
const LOANS_DESIGN = `{
  "v": 1,
  "id": "loans",
  "name": "Loans",
  "description": "",
  "icon": "box",
  "things": [
    {
      "id": "friends",
      "singular": "friend",
      "plural": "friends",
      "calledBy": "name",
      "fields": [
        {
          "id": "name",
          "label": "Name",
          "type": "text",
          "required": false
        }
      ]
    },
    {
      "id": "loans",
      "singular": "loan",
      "plural": "loans",
      "calledBy": null,
      "fields": [
        {
          "id": "lender",
          "label": "Lender",
          "type": "belongs_to",
          "required": false,
          "to": "friends"
        },
        {
          "id": "borrower",
          "label": "Borrower",
          "type": "belongs_to",
          "required": false,
          "to": "friends"
        },
        {
          "id": "when",
          "label": "When",
          "type": "date",
          "required": false
        },
        {
          "id": "note",
          "label": "Note",
          "type": "text",
          "required": false
        }
      ]
    }
  ],
  "views": [
    {
      "id": "all_friends",
      "template": "all",
      "thing": "friends",
      "label": ""
    },
    {
      "id": "all_loans",
      "template": "all",
      "thing": "loans",
      "label": ""
    },
    {
      "id": "recent_loans_when",
      "template": "recent",
      "thing": "loans",
      "label": "",
      "date": "when"
    },
    {
      "id": "last_per_friends_loans_when",
      "template": "last_per",
      "thing": "friends",
      "label": "",
      "date": "when",
      "from": "loans",
      "via": "lender"
    },
    {
      "id": "quiet_friends_loans_when",
      "template": "quiet",
      "thing": "friends",
      "label": "",
      "date": "when",
      "from": "loans",
      "via": "lender",
      "days": 30
    }
  ],
  "words": [],
  "example": "Ana lent Tom ten",
  "made": "6405c90682e6ea9b4ea9cce476e719fd22b6b793ded3db9c78930f5f758b675c"
}
`;
const LOANS_APP = `{
  "id": "loans",
  "name": "Loans",
  "description": "Keeps your friends and loans.",
  "icon": "box",
  "collections": [
    {
      "id": "friends",
      "label": "Friends",
      "singular": "friend",
      "plural": "friends",
      "titleField": "name",
      "fields": [
        {
          "id": "name",
          "label": "Name",
          "type": "text",
          "required": true
        }
      ]
    },
    {
      "id": "loans",
      "label": "Loans",
      "singular": "loan",
      "plural": "loans",
      "fields": [
        {
          "id": "lender",
          "label": "Lender",
          "type": "reference",
          "collection": "friends"
        },
        {
          "id": "borrower",
          "label": "Borrower",
          "type": "reference",
          "collection": "friends"
        },
        {
          "id": "when",
          "label": "When",
          "type": "date",
          "defaultValue": "now"
        },
        {
          "id": "note",
          "label": "Note",
          "type": "text"
        }
      ]
    }
  ],
  "views": [
    {
      "id": "all_friends",
      "label": "All friends",
      "description": "Every friend, by name.",
      "collection": "friends",
      "orderBy": {
        "field": "name",
        "direction": "asc"
      }
    },
    {
      "id": "all_loans",
      "label": "All loans",
      "description": "Every loan, in the order they were added.",
      "collection": "loans"
    },
    {
      "id": "recent_loans_when",
      "label": "Recent loans",
      "description": "The newest loans first, by when.",
      "collection": "loans",
      "columns": [
        "when",
        "lender",
        "borrower",
        "note"
      ],
      "orderBy": {
        "field": "when",
        "direction": "desc"
      },
      "limit": 50
    },
    {
      "id": "last_per_friends_loans_when",
      "label": "Friends with last loan as lender",
      "description": "Every friend, with the day of the last loan as lender.",
      "collection": "friends",
      "columns": [
        "name",
        "last_when"
      ],
      "computed": [
        {
          "id": "last_when",
          "label": "Last when",
          "expr": "latest(filter(records.loans, 'lender', record.id), 'when')"
        }
      ],
      "orderBy": {
        "field": "name",
        "direction": "asc"
      }
    },
    {
      "id": "quiet_friends_loans_when",
      "label": "Friends with no loan as lender in 30 days",
      "description": "Friends with no loan as lender in the last 30 days, or none at all.",
      "collection": "friends",
      "columns": [
        "name",
        "last_when"
      ],
      "computed": [
        {
          "id": "last_when",
          "label": "Last when",
          "expr": "latest(filter(records.loans, 'lender', record.id), 'when')"
        }
      ],
      "keep": "!computed.last_when || days(computed.last_when, today) > 30",
      "orderBy": {
        "field": "last_when",
        "direction": "asc"
      }
    }
  ],
  "words": [
    "friend",
    "friends",
    "loan",
    "loans"
  ],
  "example": "Ana lent Tom ten"
}
`;

describe("an app Enio made before today's compiler", () => {
  test("is still what its design compiles to: the two files as they were written, never made again here", () => {
    const drifted =
      "compileDesign or normalizeDesign now derive something else for an app already made; every such app would read as edited by hand. Do not update this fixture: give made apps a way across first.";
    if (!m.appById("contacts")) assert.ok(m.installApp("contacts").ok);
    const kinds = new Set<string>();
    const templates = new Set<string>();
    const pairs: Array<[string, string, string]> = [
      ["chores", CHORES_DESIGN, CHORES_APP],
      ["loans", LOANS_DESIGN, LOANS_APP],
    ];
    for (const [id, designText, appText] of pairs) {
      const dir = join(m.appsDir(), id);
      mkdirSync(dir);
      writeFileSync(join(dir, "design.json"), designText);
      writeFileSync(join(dir, "app.json"), appText);
      m.forgetLoadedApps();
      assert.equal(v.cannotChange(app(id)), null, drifted);
      const { made, ...written } = JSON.parse(designText) as Record<string, unknown>;
      assert.deepEqual(v.designOf(app(id)), written, drifted);
      // The stamp is held too. Worked out another way, a pair nobody touched
      // would stop matching its own, and be called edited by hand the day
      // the compiler did move.
      assert.equal(v.madeStamp(written, appText), made, "madeStamp no longer gives the stamp an app already made carries. Do not update this fixture: an app stamped the old way has to go on matching.");
      const design = written as unknown as Design;
      for (const thing of design.things) for (const field of thing.fields) kinds.add(field.type);
      for (const view of design.views) templates.add(view.template);
    }
    // A kind or a view added later is held by adding an app here, written by
    // the build that added it. These two stay as they are.
    assert.deepEqual([d.DESIGN_TYPES.filter((kind) => !kinds.has(kind)), d.TEMPLATES.filter((template) => !templates.has(template))], [[], []]);
    const loans = app("loans").manifest.collections.find((c) => c.id === "loans")!;
    assert.deepEqual([loans.titleField, loans.fields.filter((f) => f.type === "reference" && f.collection === "friends").length], [undefined, 2]);
    assert.deepEqual(app("chores").manifest.uses.map((use) => use.module), ["contacts"]);
  });
});
