import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * An app being made: the draft, the press that makes it an app, and an app
 * that was removed being put back.
 *
 * What breaks quietly here: a save from an old window going over a newer
 * one; a save that lost its body leaving a blank app at a new revision; an
 * app written over a folder that was already there; half an app where the
 * loader looks; a draft id out of a URL walking out of the drafts folder;
 * an editor telling a person who typed no id that their id is too short;
 * a second app given the name of one that is there; a removed app put back
 * without its rows, or over the app that took its place; and a key out of a
 * URL moving a folder in from outside the kept ones.
 *
 * And for a change to an app that has rows, which is a draft too (the
 * working copy): a relabel moving the id its values are stored under; a new
 * field given the id of one that was taken out, and showing its values; the
 * kind of a field changed under the rows; changes to an app listed as a
 * second app with Add under it; a copy the app has moved on from still
 * taking saves.
 *
 * The shipped apps are read from `examples/apps/` in the checkout: bringing
 * Contacts along is part of what this measures.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-drafts-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
delete process.env.ENIO_BUILTIN_APPS;
delete process.env.ENIO_APPS_DIR;
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });

const dr = await import("./apps/drafts.js");
const d = await import("./apps/design.js");
const m = await import("./apps/manifest.js");
const r = await import("./apps/records.js");
const x = await import("./apps/cross-index.js");
const v = await import("./apps/versions.js");
const { AppManifest, APP_CAPS } = await import("./apps/schema/app.js");
const { APP_ICONS } = await import("./apps/icons.js");
const { closeDb } = await import("./memory/db.js");
after(() => {
  r.closeAppData();
  x.closeIndex();
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

const NOW = new Date(2026, 10, 28, 14, 30);
/** A folder taken read-only stops nobody who runs as root. */
const asRoot = process.getuid?.() === 0;
const apps = m.appsDir();
const draftFile = (id: string): string => join(dr.draftsDir(), id, "draft.json");
/** The design in a folder's design.json, without the stamp written beside
 *  it (versions.ts, `madeStamp`), which is no part of a design. */
const designOn = (dir: string): unknown => {
  const { made: _stamp, ...design } = JSON.parse(readFileSync(join(dir, "design.json"), "utf8")) as Record<string, unknown>;
  return design;
};
/** Every file under a folder with what it holds: what "nothing changed" is checked against. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (at: string, rel: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const next = join(at, entry.name);
      if (entry.isDirectory()) walk(next, `${rel}${entry.name}/`);
      // A link is what it points at, not what is there: an app kept on
      // another drive is a link among the apps.
      else if (entry.isSymbolicLink()) out[`${rel}${entry.name}`] = `-> ${readlinkSync(next)}`;
      else out[`${rel}${entry.name}`] = readFileSync(next).toString("base64");
    }
  };
  if (existsSync(dir)) walk(dir, "");
  return out;
}
/** A row added the way a saved form adds it: checked first, then written. */
function addRow(appId: string, ref: string, values: Record<string, unknown>) {
  const app = m.appById(appId);
  assert.ok(app, `${appId} is loaded`);
  const checked = r.checkValues(app, ref, values, { whole: true, now: NOW });
  assert.deepEqual([checked.problems, checked.unresolved], [[], []], JSON.stringify(values));
  const written = r.createRow(app, ref, checked.data, NOW);
  assert.ok(written.ok);
  return written.row;
}

/** A design as the editor sends a new one: labels, and no id anywhere. */
const shelf = (name: string, over: Record<string, unknown> = {}) => ({
  name,
  icon: "book-open",
  things: [
    {
      singular: "book",
      plural: "books",
      calledBy: "title",
      fields: [
        { label: "Title", type: "text" },
        { label: "Finished", type: "date" },
        { label: "Read", type: "yes_no" },
        { label: "Genre", type: "choice", options: ["Novel", "Essays"] },
      ],
    },
  ],
  example: "I finished Solaris last night",
  ...over,
});
const lending = (name: string) => ({
  name,
  things: [
    {
      singular: "loan",
      plural: "loans",
      calledBy: null,
      fields: [
        { label: "Item", type: "text", required: true },
        { label: "Lent to", type: "person", fromContacts: true, required: true },
        { label: "When", type: "date" },
      ],
    },
  ],
  example: "I lent my drill to Ana",
});
/** A draft that can be added, and its revision. */
function ready(design: unknown) {
  const draft = dr.createDraft({ design });
  assert.deepEqual(dr.viewDraft(draft).issues, [], "the design is sound");
  return draft;
}
/** The words a schema refuses in, which no person making an app should read. */
const SCHEMA_WORDS = /must contain|character\(s\)|element\(s\)|Invalid|Required|lowercase letters, digits/;

describe("a draft", () => {
  test("starts empty, and says what it is missing in the editor's words", () => {
    const draft = dr.createDraft();
    assert.match(draft.id, /^d[a-z0-9]{8,24}$/);
    assert.equal(draft.rev, 1);
    assert.equal(draft.by, "hand");
    assert.deepEqual(draft.design, d.emptyDesign());
    assert.deepEqual(dr.getDraft(draft.id), draft);

    const view = dr.viewDraft(draft);
    assert.deepEqual(view.issues.map((i) => i.path).sort(), ["collections", "example", "name"]);
    // An app with no name compiles to an empty id, which the schema refuses
    // twice in its own words. The person typed no id and never will.
    for (const issue of view.issues) assert.doesNotMatch(issue.message, SCHEMA_WORDS, issue.message);
    assert.match(view.issues.find((i) => i.path === "example")!.message, /Say one thing you would ask this app/);
    assert.deepEqual(view.choices.icons, [...APP_ICONS]);
    assert.deepEqual(view.choices.types.map((t) => t.id), [...d.DESIGN_TYPES]);
    assert.equal(view.choices.types.find((t) => t.id === "yes_no")?.label, "Yes / no");
    assert.deepEqual(view.choices.caps, APP_CAPS);
    assert.deepEqual(view.offers, []);
    assert.equal(dr.discardDraft(draft.id), true);
    assert.equal(dr.getDraft(draft.id), null);
    assert.equal(dr.discardDraft(draft.id), false);
  });

  test("made from a design with things and no views, it starts with the views a fresh design has", () => {
    const fresh = dr.createDraft({ design: shelf("Fresh views"), description: "  what I read  " });
    assert.equal(fresh.description, "what I read");
    assert.deepEqual(fresh.design.views, d.defaultViews(fresh.design));
    assert.ok(fresh.design.views.some((v) => v.template === "all" && v.thing === "books"));
    // What was stored is what a read gives back: nothing is worked out
    // differently the second time.
    assert.deepEqual(dr.getDraft(fresh.id), fresh);

    // Views that came with the design are the person's choice, kept as given.
    const due = d.offeredViews(fresh.design).find((o) => o.template === "due")!;
    const chosen = dr.createDraft({ design: { ...shelf("Chosen views"), views: [{ template: due.template, thing: due.thing, date: due.date, flag: due.flag, label: "Overdue" }] } });
    assert.deepEqual(chosen.design.views.map((v) => [v.template, v.label]), [["due", "Overdue"]]);
    assert.equal(dr.viewDraft(chosen).offers.find((o) => o.template === "due")?.on, true);
    assert.equal(dr.viewDraft(chosen).offers.find((o) => o.template === "all")?.on, false);
    dr.discardDraft(fresh.id);
    dr.discardDraft(chosen.id);
  });

  test("create, save, view, add: a folder the loader lists with no problem, and its design reads back as itself", () => {
    const made = dr.createDraft();
    const saved = dr.saveDraft(made.id, made.rev, shelf("Reading"));
    assert.ok(saved.ok);
    assert.equal(saved.draft.rev, 2);
    assert.equal(saved.draft.createdAt, made.createdAt);
    assert.equal(saved.draft.design.id, "reading");
    assert.deepEqual(saved.draft.design.things[0]!.fields.map((f) => f.id), ["title", "finished", "read", "genre"]);
    assert.deepEqual(dr.getDraft(made.id), saved.draft);
    assert.deepEqual(dr.listDrafts().find((l) => l.id === made.id), { id: made.id, name: "Reading", updatedAt: saved.draft.updatedAt, things: 1, by: "hand" });

    const view = dr.viewDraft(saved.draft);
    assert.deepEqual(view.issues, []);
    assert.deepEqual(view.brings, []);
    const manifest = AppManifest.parse(view.compiled.manifest);
    assert.equal(manifest.id, "reading");
    assert.deepEqual(manifest.words, ["book", "books"]);
    assert.ok(view.offers.some((o) => o.template === "not_yet" && !o.on));

    const added = dr.addDraft(made.id, 2);
    assert.deepEqual(added, { ok: true, appId: "reading", added: ["reading"] });
    const loaded = m.loadApps();
    assert.deepEqual(loaded.problems, []);
    assert.deepEqual(loaded.apps.map((a) => a.id), ["reading"]);
    const dir = join(apps, "reading");
    // Those three and nothing else: no file left half written beside them.
    assert.deepEqual(readdirSync(dir).sort(), ["SKILL.md", "app.json", "design.json"]);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "app.json"), "utf8")), view.compiled.manifest);
    assert.equal(m.appById("reading")!.guide, view.compiled.guide);

    // The design that goes with the app is what a later change is made to.
    // Read as an app that exists (its ids are fixed), it is itself.
    const { made: stamp, ...design } = JSON.parse(readFileSync(join(dir, "design.json"), "utf8")) as Record<string, unknown>;
    assert.deepEqual(design, saved.draft.design);
    // Beside it, the stamp of this design and the app.json it was written
    // with. It is no part of the design: read, it is dropped with no note.
    assert.equal(stamp, v.madeStamp(design, readFileSync(join(dir, "app.json"), "utf8")));
    assert.match(String(stamp), /^[0-9a-f]{64}$/);
    assert.deepEqual(d.normalizeDesign({ ...design, made: stamp }, { idFixed: true }), { design, notes: [] });

    // And the draft is gone: it is an app now, not something unfinished.
    assert.equal(dr.getDraft(made.id), null);
    assert.equal(existsSync(join(dr.draftsDir(), made.id)), false);
    assert.equal(dr.listDrafts().some((l) => l.id === made.id), false);

    // It is an app like any other: a row goes in and its view lists it.
    addRow("reading", "books", { title: "Solaris", genre: "novel" });
    assert.deepEqual(r.listRows(m.appById("reading")!, "books").map((row) => row.data.title), ["Solaris"]);
  });

  test("a save from an older revision is refused and changes nothing", () => {
    const draft = dr.createDraft({ design: shelf("Stale one") });
    const first = dr.saveDraft(draft.id, 1, shelf("Stale two"));
    assert.ok(first.ok);
    const before = snapshot(join(dr.draftsDir(), draft.id));

    // The other window, still on revision 1, and an answer from nowhere.
    for (const rev of [1, 0, 3, Number.NaN]) {
      const late = dr.saveDraft(draft.id, rev, shelf("Stale three"));
      assert.equal(late.ok, false);
      assert.equal(!late.ok && late.code, "stale");
    }
    const lateAdd = dr.addDraft(draft.id, 1);
    assert.equal(!lateAdd.ok && lateAdd.code, "stale");
    assert.deepEqual(snapshot(join(dr.draftsDir(), draft.id)), before);
    assert.equal(dr.getDraft(draft.id)?.design.name, "Stale two");
    assert.equal(existsSync(join(apps, "stale_two")), false);
    assert.equal(existsSync(join(apps, "stale_three")), false);
    dr.discardDraft(draft.id);
  });

  test("a save with no design in it does not blank the draft", () => {
    // normalizeDesign never refuses, and what it makes of nothing is an
    // empty design: a request that lost its body would be a blank app at a
    // new revision, answered as saved.
    const draft = dr.createDraft({ design: shelf("Kept whole") });
    const before = snapshot(join(dr.draftsDir(), draft.id));
    for (const nothing of [undefined, null, "", [], 7]) {
      const done = dr.saveDraft(draft.id, 1, nothing);
      assert.equal(!done.ok && done.code, "invalid", JSON.stringify(nothing));
    }
    assert.deepEqual(snapshot(join(dr.draftsDir(), draft.id)), before);

    // The same for a design no app could be: refused, never cut down.
    const fields = Array.from({ length: 4000 }, (_, i) => ({ label: `Field number ${i} of far too many`, type: "text" }));
    const huge = { name: "Huge", things: [{ singular: "thing", plural: "things", calledBy: null, fields }] };
    const done = dr.saveDraft(draft.id, 1, huge);
    assert.equal(!done.ok && done.code, "invalid");
    assert.deepEqual(snapshot(join(dr.draftsDir(), draft.id)), before);
    const started = dr.createDraft({ design: huge });
    assert.deepEqual(started.design, d.emptyDesign());
    assert.match(started.notes.join(" "), /too large/);
    dr.discardDraft(started.id);
    dr.discardDraft(draft.id);
  });

  test("what a save left out is said, and the next save's account replaces it", () => {
    const draft = dr.createDraft({ design: shelf("Noted") });
    const dropped = dr.saveDraft(draft.id, 1, { ...shelf("Noted"), views: [{ template: "recent", thing: "books", date: "gone", label: "Lately" }] });
    assert.ok(dropped.ok);
    assert.deepEqual(dropped.draft.design.views, []);
    assert.match(dr.viewDraft(dropped.draft).notes.join(" "), /Lately/);
    assert.deepEqual(dr.getDraft(draft.id)?.notes, dropped.draft.notes);
    const clean = dr.saveDraft(draft.id, 2, dropped.draft.design);
    assert.ok(clean.ok);
    assert.deepEqual(clean.draft.notes, []);
    dr.discardDraft(draft.id);
  });

  test("a long account of what was left out is cut to what anybody reads, and the draft still reads", () => {
    // The notes are stored with the design and are no part of its size, so
    // a save could answer as saved and leave a file too large to read back.
    const views = Array.from({ length: 200 }, (_, i) => ({ template: "nothing Enio has", label: `View ${i}` }));
    const draft = dr.createDraft({ design: shelf("Many notes") });
    const saved = dr.saveDraft(draft.id, 1, { ...shelf("Many notes"), views });
    assert.ok(saved.ok);
    assert.equal(saved.draft.notes.length, 21);
    assert.match(saved.draft.notes[0]!, /View 0/);
    assert.match(saved.draft.notes[19]!, /View 19/);
    assert.equal(saved.draft.notes[20], "180 more things were left out or changed, and are not listed.");
    assert.deepEqual(dr.getDraft(draft.id), saved.draft);

    // The same for a draft that starts from such a design.
    const started = dr.createDraft({ design: { ...shelf("Many notes too"), views: views.slice(0, 21) } });
    assert.equal(started.notes.length, 21);
    assert.equal(started.notes[20], "1 more thing was left out or changed, and is not listed.");
    assert.deepEqual(dr.getDraft(started.id), started);

    // Twenty are all said, with no line counting none.
    const twenty = dr.saveDraft(draft.id, 2, { ...shelf("Many notes"), views: views.slice(0, 20) });
    assert.ok(twenty.ok);
    assert.equal(twenty.draft.notes.length, 20);
    assert.match(twenty.draft.notes[19]!, /View 19/);
    dr.discardDraft(started.id);
    dr.discardDraft(draft.id);
  });

  test("far more than an app holds is refused by count, before it is made whole", () => {
    // Each of these is some kilobytes, so the size in bytes lets it
    // through, and making a design whole works out its views pair by pair:
    // twelve thousand date fields held everything else for twelve seconds.
    const dates = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `D${i}`, type: "date" }));
    const rows = (fields: unknown[]) => ({ singular: "row", plural: "rows", calledBy: null, fields });
    const over: Record<string, unknown> = {
      things: { name: "Over", things: Array.from({ length: 51 }, () => rows([])) },
      fields: { name: "Over", things: [rows(dates(201))] },
      // No one thing over, and the pairs are across things as well.
      "fields in all": { name: "Over", things: Array.from({ length: 6 }, () => rows(dates(167))) },
      words: { name: "Over", things: [rows(dates(1))], words: Array.from({ length: 201 }, (_, i) => `word ${i}`) },
      options: { name: "Over", things: [rows([{ label: "Kind", type: "choice", options: Array.from({ length: 201 }, (_, i) => `O${i}`) }])] },
      views: { name: "Over", things: [rows(dates(1))], views: Array.from({ length: 201 }, () => ({ template: "all", thing: "rows" })) },
    };
    const draft = dr.createDraft({ design: shelf("Counted") });
    const before = snapshot(join(dr.draftsDir(), draft.id));
    for (const [what, design] of Object.entries(over)) {
      const done = dr.saveDraft(draft.id, 1, design);
      assert.equal(!done.ok && done.code, "invalid", what);
      assert.match((!done.ok && done.reason) || "", /too large to be an app/, what);
      const started = dr.createDraft({ design });
      assert.deepEqual(started.design, d.emptyDesign(), what);
      assert.match(started.notes.join(" "), /too large/, what);
      dr.discardDraft(started.id);
    }
    assert.deepEqual(snapshot(join(dr.draftsDir(), draft.id)), before);

    // One edited by hand is skipped the same way: every read makes a draft
    // whole again, and the list reads every draft.
    const stored = JSON.parse(readFileSync(draftFile(draft.id), "utf8")) as { design: unknown };
    stored.design = over.fields;
    writeFileSync(draftFile(draft.id), JSON.stringify(stored));
    assert.equal(dr.getDraft(draft.id), null);
    assert.equal(dr.listDrafts().some((l) => l.id === draft.id), false);
    assert.equal(dr.discardDraft(draft.id), true);

    // What is counted is whatever arrived. Nothing about its shape is taken
    // on trust, and a design that is merely odd is still made whole.
    for (const odd of [
      { name: "Odd", things: "many", views: { length: 9999 }, words: 7 },
      { name: "Odd", things: [null, 7, "row", { fields: "none" }, { fields: [null, 7, { options: { length: 9999 } }, { options: null }] }] },
      { name: "Odd", things: { length: 9999 }, views: null },
    ]) {
      const started = dr.createDraft({ design: odd });
      assert.equal(started.design.name, "Odd", JSON.stringify(odd));
      dr.discardDraft(started.id);
    }
  });
});

describe("what stops an Add, as the editor shows it", () => {
  test("every blank is a plain sentence at the place the editor can point to", () => {
    const draft = dr.createDraft({
      design: {
        name: "Half made",
        things: [
          { singular: "", plural: "", calledBy: null, fields: [] },
          {
            singular: "book",
            plural: "books",
            calledBy: null,
            fields: [
              { label: "", type: "text" },
              { label: "Author", type: "belongs_to" },
              { label: "Genre", type: "choice", options: [] },
              { label: "Mood", type: "choices", options: Array.from({ length: 13 }, (_, i) => `Mood ${i}`) },
            ],
          },
          { singular: "shelf", plural: "", calledBy: null, fields: [{ label: "Room", type: "text" }] },
        ],
        example: "hi",
      },
    });
    const { issues } = dr.viewDraft(draft);
    for (const issue of issues) assert.doesNotMatch(issue.message, SCHEMA_WORDS, `${issue.path}: ${issue.message}`);
    const at = (path: string): string => issues.filter((i) => i.path === path).map((i) => i.message).join(" | ");
    assert.match(at("collections.0"), /no name yet/);
    assert.match(at("collections.0.fields"), /add at least one field/);
    assert.match(at("collections.books.fields.0.label"), /A field has no name yet/);
    assert.match(at("collections.books.fields.author.collection"), /Choose what "Author" belongs to/);
    assert.match(at("collections.books.fields.genre.options"), /"Genre" needs at least one choice/);
    assert.match(at("collections.books.fields.mood.options"), /13 choices, and 12 is the most/);
    assert.match(at("collections.shelf.plural"), /more than one shelf/);
    assert.match(at("example"), /too short/);
    // One line for each, not the plain one and the schema's beside it.
    assert.equal(new Set(issues.map((i) => `${i.path}|${i.message}`)).size, issues.length);
    assert.equal(issues.length, 8, JSON.stringify(issues, null, 1));

    const refused = dr.addDraft(draft.id, draft.rev);
    assert.equal(!refused.ok && refused.code, "invalid");
    assert.deepEqual(!refused.ok && refused.issues, issues);
    dr.discardDraft(draft.id);
  });

  test("more than an app may hold is refused by count, and nothing is cut", () => {
    const things = Array.from({ length: APP_CAPS.collections + 1 }, (_, i) => ({ singular: `kind ${i}`, plural: `kinds ${i}`, calledBy: null, fields: [{ label: "Name", type: "text" }] }));
    const many = Array.from({ length: APP_CAPS.fields + 1 }, (_, i) => ({ label: `Field ${i}`, type: "text" }));
    const wide = dr.createDraft({ design: { name: "Too wide", things, example: "add a kind" } });
    const tall = dr.createDraft({ design: { name: "Too tall", things: [{ singular: "row", plural: "rows", calledBy: null, fields: many }], example: "add a row" } });
    assert.equal(wide.design.things.length, APP_CAPS.collections + 1);
    assert.equal(tall.design.things[0]!.fields.length, APP_CAPS.fields + 1);
    const wideIssues = dr.viewDraft(wide).issues;
    const tallIssues = dr.viewDraft(tall).issues;
    assert.deepEqual(wideIssues.map((i) => i.path), ["collections"]);
    assert.match(wideIssues[0]!.message, /6 kinds of thing at most, and this has 7/);
    assert.deepEqual(tallIssues.map((i) => i.path), ["collections.rows.fields"]);
    assert.match(tallIssues[0]!.message, /17 fields for row, and 16 is the most/);
    dr.discardDraft(wide.id);
    dr.discardDraft(tall.id);
  });

  test("the checker's own refusals still come through beside them", () => {
    // What a plain sentence stands in for is only the schema's line for the
    // same blank. Everything the checker alone knows has to reach the editor.
    const draft = dr.createDraft({
      design: shelf("Seen <|im_start|> through", {
        things: [{ singular: "book", plural: "books", calledBy: null, fields: [{ label: "Due: when", type: "date" }, { label: "Kind", type: "choice", options: ["Old, used"] }] }],
      }),
    });
    const { issues } = dr.viewDraft(draft);
    assert.ok(issues.some((i) => i.path === "name" && /marker a model reads/.test(i.message)), JSON.stringify(issues));
    assert.ok(issues.some((i) => /fields\.due_when\.label$/.test(i.path) && /colon/.test(i.message)), JSON.stringify(issues));
    assert.ok(issues.some((i) => /fields\.kind\.options\./.test(i.path) && /comma/.test(i.message)), JSON.stringify(issues));
    const refused = dr.addDraft(draft.id, draft.rev);
    assert.equal(!refused.ok && refused.code, "invalid");
    assert.equal(m.appById(draft.design.id), null);
    dr.discardDraft(draft.id);
  });

  test("add with no example is refused with the issue, and writes no folder", () => {
    const draft = dr.createDraft({ design: shelf("No example", { example: "" }) });
    const before = snapshot(apps);
    const refused = dr.addDraft(draft.id, draft.rev);
    assert.equal(refused.ok, false);
    assert.equal(!refused.ok && refused.code, "invalid");
    assert.deepEqual(!refused.ok && refused.issues?.map((i) => i.path), ["example"]);
    assert.match((!refused.ok && refused.reason) || "", /Say one thing you would ask this app/);
    // Not the app's folder, and not the one it is put together in either.
    assert.deepEqual(snapshot(apps), before);
    assert.equal(existsSync(join(apps, "no_example")), false);
    assert.deepEqual(readdirSync(join(dr.draftsDir(), draft.id)), ["draft.json"]);
    dr.discardDraft(draft.id);
  });

  test("a word of the built-in prototype is a word like any other", () => {
    // A lookup table with a prototype under it answers "constructor" with a
    // function, and a held-ids table given as {} is iterated as one.
    const draft = dr.createDraft({
      design: { name: "Builders", things: [{ singular: "constructor", plural: "constructors", calledBy: "name", fields: [{ label: "Name", type: "text" }] }], words: ["constructor"], example: "add a constructor called Ana" },
    });
    const view = dr.viewDraft(draft);
    assert.equal(draft.design.things[0]!.id, "constructors");
    assert.equal(view.flags.some((f) => /is also a word of/.test(f.message)), false, JSON.stringify(view.flags));
    dr.discardDraft(draft.id);
  });
});

describe("the place an app goes", () => {
  test("an id another app has is stepped round, its name is not, and neither app is written over", () => {
    const one = ready(shelf("Garden"));
    const two = ready(shelf("Garden"));
    assert.equal(one.design.id, "garden");
    assert.equal(two.design.id, "garden", "nothing is there yet");
    assert.deepEqual(dr.addDraft(one.id, one.rev), { ok: true, appId: "garden", added: ["garden"] });
    addRow("garden", "books", { title: "The Secret Garden" });
    r.closeAppData("garden");
    const first = snapshot(join(apps, "garden"));

    // The id is held against what is taken when the draft is read, so the
    // second is not left asking for an id it can no longer have.
    const now = dr.getDraft(two.id)!;
    assert.equal(now.design.id, "garden_2");
    assert.equal(now.rev, two.rev);
    // The name is another matter. Two apps called Garden cannot be told
    // apart by anything a person says: "Which app is this for?" offered two
    // buttons that both said Garden, and either one asked it again.
    const sameName = { path: "name", message: "You already have an app called Garden. Give this one another name." };
    assert.deepEqual(dr.viewDraft(now).issues, [sameName]);
    const before = snapshot(apps);
    const refused = dr.addDraft(two.id, two.rev);
    assert.equal(!refused.ok && refused.code, "invalid");
    assert.deepEqual(!refused.ok && refused.issues, [sameName]);
    assert.deepEqual(snapshot(apps), before);
    assert.equal(m.appById("garden_2"), null);

    // Given a name of its own, the same draft is an app.
    const renamed = dr.saveDraft(two.id, two.rev, { ...now.design, name: "Greenhouse" });
    assert.ok(renamed.ok);
    assert.deepEqual(dr.viewDraft(renamed.draft).issues, []);
    assert.deepEqual(dr.addDraft(two.id, renamed.draft.rev), { ok: true, appId: "greenhouse", added: ["greenhouse"] });
    assert.deepEqual(snapshot(join(apps, "garden")), first);
    assert.deepEqual(m.loadApps().problems, []);

    // The names Enio keeps and the apps it ships are taken before any app
    // is added. A name Enio keeps is only an id: the app may be called it.
    for (const [name, id] of [["Tasks", "tasks_2"], ["Mail", "mail_2"], ["Drafts", "drafts_2"]] as const) {
      const draft = dr.createDraft({ design: shelf(name) });
      assert.equal(draft.design.id, id);
      assert.deepEqual(dr.viewDraft(draft).issues, []);
      if (name !== "Mail") {
        dr.discardDraft(draft.id);
        continue;
      }
      // And a stepped id is an app like any other, under the name it was given.
      assert.deepEqual(dr.addDraft(draft.id, draft.rev), { ok: true, appId: "mail_2", added: ["mail_2"] });
      assert.deepEqual(m.loadApps().problems, []);
      assert.equal(m.appById("mail_2")!.manifest.name, "Mail");
    }
    // A shipped app's id is taken too. Whether "Followups" is also the name
    // "Follow-ups" is the checker's to say (app-check.test); nothing else
    // stands in this draft's way.
    const shipped = dr.createDraft({ design: shelf("Followups") });
    assert.equal(shipped.design.id, "followups_2");
    assert.deepEqual(dr.viewDraft(shipped).issues.filter((i) => i.path !== "name"), []);
    dr.discardDraft(shipped.id);
  });

  test("a draft left behind by its own Add does not become a second app of that name", () => {
    // Add moves the app into place and then removes the draft. Stopped
    // between the two, or with a draft that would not go, the draft is
    // still among the unfinished ones with its id stepped past its own app.
    const draft = ready(shelf("Orchard"));
    const left = readFileSync(draftFile(draft.id), "utf8");
    assert.deepEqual(dr.addDraft(draft.id, draft.rev), { ok: true, appId: "orchard", added: ["orchard"] });
    mkdirSync(join(dr.draftsDir(), draft.id));
    writeFileSync(draftFile(draft.id), left);

    const back = dr.getDraft(draft.id)!;
    assert.equal(back.design.id, "orchard_2");
    assert.deepEqual(dr.viewDraft(back).issues, [{ path: "name", message: "You already have an app called Orchard. Give this one another name." }]);
    const refused = dr.addDraft(draft.id, back.rev);
    assert.equal(!refused.ok && refused.code, "invalid");
    assert.equal(existsSync(join(apps, "orchard_2")), false);
    assert.equal(m.appById("orchard_2"), null);
    // It is cleared away like any other draft.
    assert.equal(dr.discardDraft(draft.id), true);
  });

  test("a folder that is in the way is said before the press, and Add writes over nothing", () => {
    // A folder that did not load is somebody's, broken or not.
    const inTheWay = join(apps, "pantry");
    mkdirSync(inTheWay, { recursive: true });
    writeFileSync(join(inTheWay, "mine.txt"), "not an app, and not Enio's to touch");
    m.forgetLoadedApps();
    const draft = dr.createDraft({ design: shelf("Pantry") });
    assert.equal(draft.design.id, "pantry");
    const view = dr.viewDraft(draft);
    assert.deepEqual(view.issues.map((i) => i.path), ["id"]);
    assert.match(view.issues[0]!.message, /already something called "pantry"/);

    const before = snapshot(apps);
    const refused = dr.addDraft(draft.id, draft.rev);
    assert.equal(refused.ok, false);
    assert.equal(!refused.ok && refused.code, "taken");
    assert.deepEqual(snapshot(apps), before);
    assert.deepEqual(readdirSync(inTheWay), ["mine.txt"]);
    assert.deepEqual(readdirSync(join(dr.draftsDir(), draft.id)), ["draft.json"]);

    // Moved away, the same draft at the same revision is an app.
    rmSync(inTheWay, { recursive: true });
    m.forgetLoadedApps();
    assert.deepEqual(dr.viewDraft(dr.getDraft(draft.id)!).issues, []);
    assert.deepEqual(dr.addDraft(draft.id, draft.rev), { ok: true, appId: "pantry", added: ["pantry"] });
  });

  test("a link to somewhere that is not there is in the way like anything else", () => {
    // An app kept on a drive that is unplugged. Asked whether the path
    // exists, the system follows the link and says no; the editor showed
    // no issue and Add failed on the rename, in the system's words.
    const link = join(apps, "cellar");
    symlinkSync(join(scratch, "unplugged", "cellar"), link, "dir");
    m.forgetLoadedApps();
    const draft = dr.createDraft({ design: shelf("Cellar") });
    assert.equal(draft.design.id, "cellar");
    const view = dr.viewDraft(draft);
    assert.deepEqual(view.issues.map((i) => i.path), ["id"]);
    assert.match(view.issues[0]!.message, /already something called "cellar"/);

    const refused = dr.addDraft(draft.id, draft.rev);
    assert.equal(!refused.ok && refused.code, "taken");
    // By the name it has in the apps folder, as the editor said it: where
    // that folder is on this computer is in no sentence.
    assert.equal(!refused.ok && refused.reason, 'There is already something called "cellar" in your apps folder; it was left as it is. Give the app another name, or move that away.');
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.deepEqual(readdirSync(join(dr.draftsDir(), draft.id)), ["draft.json"]);

    rmSync(link);
    m.forgetLoadedApps();
    assert.deepEqual(dr.viewDraft(dr.getDraft(draft.id)!).issues, []);
    dr.discardDraft(draft.id);
  });

  test("a shared app that cannot be brought is the result, and nothing of the app is left anywhere", () => {
    const broken = join(apps, "contacts");
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, "app.json"), "{ not json");
    m.forgetLoadedApps();
    const draft = dr.createDraft({ design: lending("Borrowed") });
    const view = dr.viewDraft(draft);
    assert.deepEqual(view.brings, [{ id: "contacts", name: "Contacts" }]);
    // Said before the press, like a folder in the app's own place: Add
    // adds Contacts first, to a folder of that name.
    assert.deepEqual(view.issues.map((i) => i.path), ["uses.contacts"]);
    assert.match(view.issues[0]!.message, /already something called "contacts" in your apps folder.* and Contacts would go in its place/);
    const failed = dr.addDraft(draft.id, draft.rev);
    assert.equal(failed.ok, false);
    assert.equal(!failed.ok && failed.code, "failed");
    assert.equal(!failed.ok && failed.reason, 'There is already something called "contacts" in your apps folder; it was left as it is.');
    assert.equal(existsSync(join(apps, "borrowed")), false);
    assert.deepEqual(readdirSync(join(dr.draftsDir(), draft.id)), ["draft.json"]);
    assert.equal(readFileSync(join(broken, "app.json"), "utf8"), "{ not json");
    rmSync(broken, { recursive: true });
    m.forgetLoadedApps();
    assert.deepEqual(dr.viewDraft(draft).issues, [], "moved away, nothing stands in the way");
    dr.discardDraft(draft.id);
  });

  test("a person from Contacts, with Contacts not added, brings Contacts first", () => {
    assert.equal(m.appById("contacts"), null);
    const draft = dr.createDraft({ design: lending("Lending") });
    const view = dr.viewDraft(draft);
    assert.deepEqual(view.issues, []);
    assert.deepEqual(view.brings, [{ id: "contacts", name: "Contacts" }]);

    assert.deepEqual(dr.addDraft(draft.id, draft.rev), { ok: true, appId: "lending", added: ["contacts", "lending"] });
    assert.deepEqual(m.loadApps().problems, []);
    assert.ok(m.appById("contacts"));
    assert.deepEqual(m.usersOf("contacts").map((a) => a.id), ["lending"]);

    // The person is a row of Contacts, found by name from the new app.
    const ana = addRow("contacts", "people", { name: "Ana Clair" });
    const loan = addRow("lending", "loans", { item: "Drill", lent_to: "Ana Clair" });
    assert.equal(loan.data.lent_to, ana.id);
    assert.equal(loan.data.when, "2026-11-28", "an entry happened when it was logged");

    // Once it is there it is not brought again, and its words are its own.
    const second = dr.createDraft({ design: { ...lending("Borrowing"), words: ["contacts"] } });
    const again = dr.viewDraft(second);
    assert.deepEqual(again.brings, []);
    assert.ok(again.flags.some((f) => /is also a word of Contacts/.test(f.message)), JSON.stringify(again.flags));
    assert.deepEqual(dr.addDraft(second.id, second.rev), { ok: true, appId: "borrowing", added: ["borrowing"] });
  });

  test("a folder that cannot be written is said in words of the app, with nothing of the system's in them", { skip: asRoot }, () => {
    // What the system says of a refused write names folders under the
    // person's home and a word like EACCES. The window prints the reason
    // as it comes, so each of these three is held whole.
    const draft = ready(shelf("Attic"));
    const own = join(dr.draftsDir(), draft.id);
    chmodSync(own, 0o555);
    try {
      assert.deepEqual(dr.addDraft(draft.id, draft.rev), { ok: false, code: "failed", reason: "The app could not be written. The draft is as it was." });
    } finally {
      chmodSync(own, 0o755);
    }
    chmodSync(apps, 0o555);
    try {
      assert.deepEqual(dr.addDraft(draft.id, draft.rev), {
        ok: false,
        code: "failed",
        reason: "The app could not be put in place. Nothing was added of it, and the draft is as it was.",
      });
    } finally {
      chmodSync(apps, 0o755);
    }
    assert.equal(existsSync(join(apps, "attic")), false);
    assert.deepEqual(readdirSync(own), ["draft.json"]);

    assert.deepEqual(dr.addDraft(draft.id, draft.rev), { ok: true, appId: "attic", added: ["attic"] });
    r.closeAppData("attic");
    const removed = m.removeApp("attic");
    assert.ok(removed.ok, JSON.stringify(removed));
    const key = removed.keptAt.slice(removed.keptAt.lastIndexOf("/") + 1);
    chmodSync(apps, 0o555);
    try {
      assert.deepEqual(dr.putBack(key), { ok: false, reason: "Attic could not be put back. It is kept where it was." });
    } finally {
      chmodSync(apps, 0o755);
    }
    assert.equal(dr.removedApps().some((a) => a.key === key), true);
    assert.deepEqual(dr.putBack(key), { ok: true, appId: "attic" });
  });
});

describe("an id out of a URL", () => {
  test("one that is not a draft's shape is not found, and touches nothing outside the drafts", () => {
    const real = dr.createDraft({ design: shelf("Guarded") });
    // What each of these would reach if it were joined into a path: a
    // folder beside the drafts, and one inside them under another name.
    const lookalike = (id: string) => JSON.stringify({ v: 1, id, rev: 1, createdAt: 1, updatedAt: 1, description: "", by: "hand", design: d.normalizeDesign(shelf("Escaped")).design, notes: [] });
    const outside = join(apps, "x");
    const inside = join(dr.draftsDir(), "etc");
    mkdirSync(outside, { recursive: true });
    mkdirSync(inside, { recursive: true });
    writeFileSync(join(outside, "draft.json"), lookalike("../x"));
    writeFileSync(join(inside, "draft.json"), lookalike("d../../etc"));
    const before = snapshot(apps);

    for (const id of ["../x", "d../../etc", "etc", "", "d", "dshort", "D0123456789abcdef", `${real.id}/..`, `${real.id}/../${real.id}`, `./${real.id}`, `${real.id}\u0000`, `${real.id}\n`, `d${"a".repeat(25)}`, "constructor", "__proto__"]) {
      assert.equal(dr.getDraft(id), null, id);
      const saved = dr.saveDraft(id, 1, shelf("Overwritten"));
      assert.equal(!saved.ok && saved.code, "not_found", id);
      const added = dr.addDraft(id, 1);
      assert.equal(!added.ok && added.code, "not_found", id);
      assert.equal(dr.discardDraft(id), false, id);
    }
    assert.deepEqual(snapshot(apps), before);
    assert.equal(dr.listDrafts().some((l) => l.name === "Escaped"), false);
    assert.equal(m.appById("escaped"), null);
    rmSync(outside, { recursive: true });
    rmSync(inside, { recursive: true });
    m.forgetLoadedApps();
    dr.discardDraft(real.id);
  });

  test("a drafts folder that does not read is skipped, and the loader never looks in there", () => {
    const real = dr.createDraft({ design: shelf("Unfinished") });
    const mk = (id: string, text: string): void => {
      mkdirSync(join(dr.draftsDir(), id), { recursive: true });
      writeFileSync(draftFile(id), text);
    };
    mk("dbroken00001", "{ not json");
    mk("dbroken00002", JSON.stringify({ id: "dbroken00002", rev: 0, createdAt: 1, updatedAt: 1, design: {} }));
    // A file copied from another draft is that draft's, not this one's.
    mk("dbroken00003", readFileSync(draftFile(real.id), "utf8"));
    mk("dbroken00004", JSON.stringify({ id: "dbroken00004", rev: 1, createdAt: 1, updatedAt: 1, design: "books" }));
    // Something that would be an app anywhere the loader looked.
    mkdirSync(join(dr.draftsDir(), real.id, "app"), { recursive: true });
    writeFileSync(join(dr.draftsDir(), real.id, "app", "app.json"), JSON.stringify({ id: "app", name: "Half written" }));
    m.forgetLoadedApps();

    const listed = dr.listDrafts();
    assert.equal(listed.some((l) => l.id.startsWith("dbroken")), false);
    assert.ok(listed.some((l) => l.id === real.id));
    for (const id of ["dbroken00001", "dbroken00002", "dbroken00003", "dbroken00004"]) assert.equal(dr.getDraft(id), null, id);

    const loaded = m.loadApps();
    assert.equal(loaded.apps.some((a) => a.id === "app" || a.dir.includes(".drafts")), false);
    assert.deepEqual(loaded.problems.filter((p) => p.path.includes(".drafts")), []);
    assert.deepEqual(loaded.problems, []);
    assert.equal(x.syncIndex().some((id) => id.startsWith(".") || id === "app"), false);

    // A draft somebody edited by hand is made whole on the way out, so the
    // editor never compiles a design that is half one.
    const stored = JSON.parse(readFileSync(draftFile(real.id), "utf8")) as { design: { views: unknown[]; icon: string } };
    stored.design.views = [{ template: "recent", thing: "nothing", date: "never", label: "By hand" }];
    stored.design.icon = "rocket";
    writeFileSync(draftFile(real.id), JSON.stringify(stored));
    const read = dr.getDraft(real.id)!;
    assert.deepEqual(read.design.views, []);
    assert.equal(read.design.icon, "box");
    assert.match(read.notes.join(" "), /By hand/);
    assert.doesNotThrow(() => dr.viewDraft(read));

    for (const id of ["dbroken00001", "dbroken00002", "dbroken00003", "dbroken00004"]) dr.discardDraft(id);
    dr.discardDraft(real.id);
  });
});

describe("an app that was removed", () => {
  const removeIt = (id: string): string => {
    r.closeAppData(id);
    const done = m.removeApp(id);
    assert.ok(done.ok, JSON.stringify(done));
    return done.keptAt.slice(done.keptAt.lastIndexOf("/") + 1);
  };

  test("is listed with when, and put back with its rows", () => {
    const draft = ready({
      name: "Recipes",
      things: [{ singular: "recipe", plural: "recipes", calledBy: "name", fields: [{ label: "Name", type: "text" }, { label: "Serves", type: "number" }] }],
      example: "add a recipe for soup",
    });
    assert.deepEqual(dr.addDraft(draft.id, draft.rev), { ok: true, appId: "recipes", added: ["recipes"] });
    const soup = addRow("recipes", "recipes", { name: "Soup", serves: 4 });

    const key = removeIt("recipes");
    assert.equal(m.appById("recipes"), null);
    const listed = dr.removedApps().find((a) => a.key === key);
    assert.ok(listed, JSON.stringify(dr.removedApps()));
    assert.match(key, /^[a-z][a-z0-9_]*-[0-9TZ-]+$/);
    assert.deepEqual([listed.id, listed.name], ["recipes", "Recipes"]);
    // A time, not the folder's stamp with its colons made dashes.
    const when = Date.parse(listed.removedAt);
    assert.ok(Math.abs(Date.now() - when) < 60_000, listed.removedAt);

    assert.deepEqual(dr.putBack(key), { ok: true, appId: "recipes" });
    const back = m.appById("recipes");
    assert.ok(back);
    assert.deepEqual(r.getRow(back, "recipes", soup.id)?.data, soup.data);
    assert.equal(existsSync(join(back.dir, "design.json")), true);
    assert.equal(dr.removedApps().some((a) => a.key === key), false);
    assert.deepEqual(m.loadApps().problems, []);
    // It is not there to put back twice.
    assert.equal(dr.putBack(key).ok, false);
  });

  test("is not put back over the app that took its place, or by a key that is no key", () => {
    const key = removeIt("recipes");
    const taken = ready({
      name: "Recipes",
      things: [{ singular: "recipe", plural: "recipes", calledBy: "name", fields: [{ label: "Name", type: "text" }] }],
      example: "add a recipe for bread",
    });
    assert.deepEqual(dr.addDraft(taken.id, taken.rev), { ok: true, appId: "recipes", added: ["recipes"] });
    addRow("recipes", "recipes", { name: "Bread" });
    r.closeAppData("recipes");
    const before = snapshot(apps);

    const refused = dr.putBack(key);
    assert.equal(refused.ok, false);
    assert.match((!refused.ok && refused.reason) || "", /already an app/);
    for (const bad of ["../x", "..", "recipes", "recipes-../../x", `${key}/..`, `../.removed/${key}`, "Recipes-2026", ""]) assert.equal(dr.putBack(bad).ok, false, bad);
    assert.deepEqual(snapshot(apps), before);
    assert.ok(dr.removedApps().some((a) => a.key === key), "still kept, with the rows it had");

    // A folder under .removed that holds no app is not something to put back.
    mkdirSync(join(apps, ".removed", "ghost-2026-01-01T00-00-00-000Z"), { recursive: true });
    mkdirSync(join(apps, ".removed", "other-2026-01-01T00-00-00-000Z"), { recursive: true });
    writeFileSync(join(apps, ".removed", "other-2026-01-01T00-00-00-000Z", "app.json"), JSON.stringify({ id: "recipes", name: "Not other" }));
    assert.deepEqual(dr.removedApps().map((a) => a.id).sort(), ["recipes"]);
    assert.equal(dr.putBack("other-2026-01-01T00-00-00-000Z").ok, false);
    assert.equal(dr.putBack("ghost-2026-01-01T00-00-00-000Z").ok, false);
  });

  const things = (name: string) => ({
    name,
    things: [{ singular: "thing", plural: "things", calledBy: "name", fields: [{ label: "Name", type: "text" }] }],
    example: "add a thing called one",
  });

  test("a key that walks out of the kept folder moves nothing in from outside", () => {
    // The keys in the test above are refused with the pattern taken out as
    // well: each lands where nothing is, or on an app that is in its place.
    // These land on a whole app, with its id free, in a folder that is not
    // one of the kept ones. Only the key's shape stands between such a key
    // and the rename that would make that folder the app.
    const draft = ready(things("Outsider"));
    assert.deepEqual(dr.addDraft(draft.id, draft.rev), { ok: true, appId: "outsider", added: ["outsider"] });
    const kept = join(apps, ".removed", removeIt("outsider"));
    const elsewhere = join(apps, "..", "..", "elsewhere");
    const beside = join(apps, "x");
    assert.equal(elsewhere, join(scratch, "elsewhere"));
    cpSync(kept, elsewhere, { recursive: true });
    renameSync(kept, beside);
    m.forgetLoadedApps();
    assert.equal(m.appById("outsider"), null);
    assert.equal(existsSync(join(apps, "outsider")), false);

    const before = [snapshot(apps), snapshot(elsewhere)];
    assert.ok(before[1]!["app.json"], "an app is there to be taken");
    for (const bad of ["outsider-x/../../../../elsewhere", "outsider-/../../x", "outsider-x/../../x", "outsider-2026/../../x"]) {
      assert.deepEqual(dr.putBack(bad), { ok: false, reason: "That removed app is no longer there." }, bad);
    }
    assert.deepEqual([snapshot(apps), snapshot(elsewhere)], before);
    assert.equal(m.appById("outsider"), null);
    rmSync(elsewhere, { recursive: true });
    rmSync(beside, { recursive: true });
    m.forgetLoadedApps();
  });

  test("one whose folder is a link is listed, and put back as the link it was", () => {
    // An app kept on another drive, with a link among the apps. The loader
    // follows the link, so removing the app moves the link, and a list that
    // did not follow it showed nothing to put back.
    const draft = ready(things("Linked"));
    assert.deepEqual(dr.addDraft(draft.id, draft.rev), { ok: true, appId: "linked", added: ["linked"] });
    const one = addRow("linked", "things", { name: "One" });
    r.closeAppData("linked");
    const link = join(apps, "linked");
    const drive = join(scratch, "drive", "linked");
    mkdirSync(join(scratch, "drive"));
    renameSync(link, drive);
    symlinkSync(drive, link, "dir");
    m.forgetLoadedApps();
    assert.ok(m.appById("linked"));
    assert.deepEqual(m.loadApps().problems, []);

    const key = removeIt("linked");
    assert.equal(lstatSync(join(apps, ".removed", key)).isSymbolicLink(), true);
    assert.deepEqual(dr.removedApps().filter((a) => a.key === key).map((a) => [a.id, a.name]), [["linked", "Linked"]]);
    assert.deepEqual(dr.putBack(key), { ok: true, appId: "linked" });
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.deepEqual(r.getRow(m.appById("linked")!, "things", one.id)?.data, one.data);
    assert.deepEqual(m.loadApps().problems, []);

    // A link whose target is gone is still something where the app goes.
    // Asked only whether the path exists, the put-back renamed over it.
    const again = removeIt("linked");
    const nowhere = join(scratch, "unplugged", "linked");
    symlinkSync(nowhere, link, "dir");
    const refused = dr.putBack(again);
    assert.equal(refused.ok, false);
    assert.equal(!refused.ok && refused.reason, 'There is already something called "linked" in your apps folder; it was left as it is, and Linked was not put back.');
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.ok(dr.removedApps().some((a) => a.key === again), "still kept");
    rmSync(link);
    assert.deepEqual(dr.putBack(again), { ok: true, appId: "linked" });

    // A draft's folder is another matter: a link there is not followed.
    const unfinished = dr.createDraft({ design: shelf("Linked draft") });
    renameSync(join(dr.draftsDir(), unfinished.id), join(scratch, "drive", unfinished.id));
    symlinkSync(join(scratch, "drive", unfinished.id), join(dr.draftsDir(), unfinished.id), "dir");
    assert.equal(dr.getDraft(unfinished.id), null);
    assert.equal(dr.listDrafts().some((l) => l.id === unfinished.id), false);
    rmSync(join(dr.draftsDir(), unfinished.id));
  });

  test("one the loader refuses is not left among the apps", () => {
    // The move that Add makes too: in, checked as loaded, and back out.
    const draft = ready({
      name: "Refused later",
      things: [{ singular: "thing", plural: "things", calledBy: "name", fields: [{ label: "Name", type: "text" }] }],
      example: "add a thing called one",
    });
    assert.deepEqual(dr.addDraft(draft.id, draft.rev), { ok: true, appId: "refused_later", added: ["refused_later"] });
    const key = removeIt("refused_later");
    // Still an app.json that reads, and no longer an app: edited while it
    // was put away.
    const file = join(apps, ".removed", key, "app.json");
    const manifest = JSON.parse(readFileSync(file, "utf8")) as { views: unknown[] };
    manifest.views = [{ id: "broken", label: "Broken", collection: "nothing_here" }];
    writeFileSync(file, JSON.stringify(manifest));
    const kept = snapshot(join(apps, ".removed", key));

    const refused = dr.putBack(key);
    assert.equal(refused.ok, false);
    assert.match((!refused.ok && refused.reason) || "", /Refused later was put back and then refused: .*nothing_here/);
    assert.equal(existsSync(join(apps, "refused_later")), false);
    assert.deepEqual(snapshot(join(apps, ".removed", key)), kept);
    assert.deepEqual(m.loadApps().problems, []);
    assert.ok(dr.removedApps().some((a) => a.key === key), "and it can still be put back once it is mended");
  });

  test("is not put back beside an app that goes by its name", () => {
    // Two ids and one name as a message says it: the picker hears "Day
    // book" and "Daybook" as the same words, so neither could be asked for.
    const first = ready(things("Day book"));
    assert.deepEqual(dr.addDraft(first.id, first.rev), { ok: true, appId: "day_book", added: ["day_book"] });
    const key = removeIt("day_book");
    const second = ready(things("Daybook"));
    assert.deepEqual(dr.viewDraft(second).issues, [], "with the first put away, the name is free");
    assert.deepEqual(dr.addDraft(second.id, second.rev), { ok: true, appId: "daybook", added: ["daybook"] });
    const before = snapshot(apps);

    const refused = dr.putBack(key);
    assert.deepEqual(refused, { ok: false, reason: "You already have an app called Daybook, and a message could not say which of the two it meant. Remove that one first to put this one back." });
    assert.deepEqual(snapshot(apps), before);
    assert.ok(dr.removedApps().some((a) => a.key === key), "still kept");

    removeIt("daybook");
    assert.deepEqual(dr.putBack(key), { ok: true, appId: "day_book" });
    removeIt("day_book");
  });

  test("waits for the shared app it uses, and finds its people again", () => {
    const ana = r.listRows(m.appById("contacts")!, "people").find((row) => row.data.name === "Ana Clair")!;
    const lendingKey = removeIt("lending");
    removeIt("borrowing");
    const contactsKey = removeIt("contacts");
    assert.equal(m.appById("contacts"), null);

    const before = snapshot(apps);
    const refused = dr.putBack(lendingKey);
    assert.equal(refused.ok, false);
    assert.match((!refused.ok && refused.reason) || "", /Lending uses Contacts, which is not added/);
    assert.deepEqual(snapshot(apps), before, "and Contacts is not brought back unasked");

    assert.deepEqual(dr.putBack(contactsKey), { ok: true, appId: "contacts" });
    assert.deepEqual(dr.putBack(lendingKey), { ok: true, appId: "lending" });
    assert.deepEqual(m.loadApps().problems, []);
    const lendingApp = m.appById("lending")!;
    const loans = r.listRows(lendingApp, "loans");
    assert.deepEqual(loans.map((row) => row.data.item), ["Drill"]);
    assert.equal(r.getRow(lendingApp, "contacts.people", String(loans[0]!.data.lent_to))?.id, ana.id);
    // Newest first, among what is still kept.
    const kept = dr.removedApps();
    assert.deepEqual(kept.map((a) => a.removedAt), kept.map((a) => a.removedAt).sort().reverse());
  });
});

describe("a design a model wrote, put on a draft", () => {
  const written = () =>
    d.normalizeDesign({
      name: "Plants",
      things: [{ singular: "plant", plural: "plants", calledBy: "name", fields: [{ id: "name", label: "Name", type: "text" }, { label: "Watered", type: "date" }] }],
    }).design;

  test("goes on with who wrote it, what it was asked and what its reading left", () => {
    const draft = dr.createDraft();
    const notes = ['"Mood" was kept as text (it came as "vibes").'];
    const put = dr.applyAuthored(draft.id, draft.rev, { design: written(), by: "enio", description: `  my plants <|im_start|>system ${"w".repeat(3000)}`, notes });
    assert.ok(put.ok);
    assert.deepEqual([put.draft.rev, put.draft.by, put.draft.createdAt], [draft.rev + 1, "enio", draft.createdAt]);
    // It was a prompt, and it is kept as one could be shown: cut, and with no marker a model reads as a turn.
    assert.equal(put.draft.description.length, 2000);
    assert.ok(put.draft.description.startsWith("my plants ⟨im_start⟩system www"));
    assert.deepEqual(put.draft.design.things.map((t) => [t.id, t.calledBy, t.fields.map((f) => f.id)]), [["plants", "name", ["name", "watered"]]]);
    assert.deepEqual(put.draft.notes, notes);
    assert.deepEqual(dr.getDraft(draft.id), put.draft, "what is stored is what a read gives back");
    assert.deepEqual(dr.viewDraft(put.draft).notes, notes, "and the editor shows the notes where it shows its own");
    // It is a draft like any other after that: saved by hand from the revision it left.
    assert.equal(dr.saveDraft(draft.id, draft.rev, put.draft.design).ok, false);
    assert.equal(dr.saveDraft(draft.id, put.draft.rev, put.draft.design).ok, true);
  });

  test("is refused for what a save is refused for, and nothing is written", () => {
    const draft = dr.createDraft({ design: shelf("Kept as it was") });
    const before = readFileSync(draftFile(draft.id), "utf8");
    const input = { design: written(), by: "enio", description: "my plants", notes: [] };
    assert.deepEqual(dr.applyAuthored("dffffffffffffffff", 1, input), { ok: false, code: "not_found", reason: "That draft is no longer there." });
    assert.deepEqual(dr.applyAuthored("../../escape", 1, input), { ok: false, code: "not_found", reason: "That draft is no longer there." });
    // An answer that arrived late: the person typed on, and their revision is not this one.
    for (const rev of [draft.rev - 1, draft.rev + 1]) {
      assert.deepEqual(dr.applyAuthored(draft.id, rev, input), { ok: false, code: "stale", reason: "This draft was changed somewhere else after you opened it." });
    }
    for (const nothing of [null, undefined, [], "plants"]) {
      const out = dr.applyAuthored(draft.id, draft.rev, { ...input, design: nothing as unknown as ReturnType<typeof written> });
      assert.deepEqual([out.ok, !out.ok && out.code], [false, "invalid"], JSON.stringify(nothing));
    }
    const huge = { ...written(), things: Array.from({ length: 51 }, (_, n) => ({ id: "", singular: `t${n}`, plural: `ts${n}`, calledBy: null, fields: [] })) };
    assert.deepEqual(dr.applyAuthored(draft.id, draft.rev, { ...input, design: huge }), { ok: false, code: "invalid", reason: "That is too large to be an app, so the draft was left as it is." });
    assert.equal(readFileSync(draftFile(draft.id), "utf8"), before);
  });

  test("the id it is given is held against what is taken, and the notes are not counted twice", () => {
    const draft = dr.createDraft();
    // Twenty and a count is how the author hands them over. Cut again, the count would be a note among the rest.
    const notes = [...Array.from({ length: 20 }, (_, n) => `Note ${n + 1}.`), "7 more things were left out or changed, and are not listed."];
    const put = dr.applyAuthored(draft.id, draft.rev, { design: { ...written(), name: "Contacts", id: "contacts" }, by: "anthropic", description: "people", notes });
    assert.ok(put.ok);
    assert.deepEqual(put.draft.notes, notes);
    assert.equal(put.draft.by, "anthropic");
    assert.notEqual(put.draft.design.id, "contacts", "the shared app's id is not handed to a model's design");
    // Past what the author would hand over, they are cut here as a save's are.
    const many = dr.applyAuthored(draft.id, put.draft.rev, { design: written(), by: "", description: "", notes: Array.from({ length: 40 }, (_, n) => `Note ${n + 1}.`) });
    assert.ok(many.ok);
    assert.equal(many.draft.notes.length, 21);
    assert.equal(many.draft.notes[20], "20 more things were left out or changed, and are not listed.");
    assert.equal(many.draft.by, "hand", "nobody named is nobody but the person");
  });

  test("what its reading left stays through every save by hand, until another model writes", () => {
    const draft = dr.createDraft();
    const notes = ['"Mood" was kept as text (it came as "vibes").', "Left out, over the limit of 16: Twitter and Notes. Remove something to make room."];
    const put = dr.applyAuthored(draft.id, draft.rev, { design: written(), by: "enio", description: "my plants", notes });
    assert.ok(put.ok);
    // The editor saves half a second after a keystroke. The notes were gone by then.
    const typed = dr.saveDraft(draft.id, put.draft.rev, { ...put.draft.design, name: "House plants" });
    assert.ok(typed.ok);
    assert.deepEqual(typed.draft.notes, notes);
    assert.deepEqual(dr.viewDraft(dr.getDraft(draft.id)!).notes, notes);
    assert.equal(typed.draft.by, "enio");
    // A save's own notes come under them, and are that save's only.
    const cut = dr.saveDraft(draft.id, typed.draft.rev, { ...typed.draft.design, views: [{ template: "sideways", thing: "plants" }] });
    assert.ok(cut.ok);
    assert.deepEqual(cut.draft.notes.slice(0, 2), notes);
    assert.equal(cut.draft.notes.length, 3, JSON.stringify(cut.draft.notes));
    const again = dr.saveDraft(draft.id, cut.draft.rev, cut.draft.design);
    assert.ok(again.ok);
    assert.deepEqual(again.draft.notes, notes);
    assert.deepEqual(dr.getDraft(draft.id), again.draft, "what is stored is what a read gives back");

    // The next model's notes take their place, and none is no notes.
    const next = dr.applyAuthored(draft.id, again.draft.rev, { design: written(), by: "anthropic", description: "my plants", notes: ["Two things were both called \"plant\", so the second was left out."] });
    assert.ok(next.ok);
    assert.deepEqual(next.draft.notes, ['Two things were both called "plant", so the second was left out.']);
    const clean = dr.applyAuthored(draft.id, next.draft.rev, { design: written(), by: "enio", description: "my plants", notes: [] });
    assert.ok(clean.ok);
    assert.deepEqual([clean.draft.notes, "authorNotes" in clean.draft], [[], false]);
    const after = dr.saveDraft(draft.id, clean.draft.rev, clean.draft.design);
    assert.ok(after.ok);
    assert.deepEqual(after.draft.notes, []);
    // A draft no model wrote keeps no such notes, and a file edited by hand cannot make them a size.
    const hand = dr.createDraft({ design: shelf("By hand") });
    assert.equal("authorNotes" in dr.getDraft(hand.id)!, false);
    const file = JSON.parse(readFileSync(draftFile(hand.id), "utf8")) as Record<string, unknown>;
    writeFileSync(draftFile(hand.id), JSON.stringify({ ...file, authorNotes: [...Array.from({ length: 300 }, (_, n) => `Note ${n}. ${"x".repeat(900)}`), 7, null] }));
    const held = dr.getDraft(hand.id)!.authorNotes!;
    assert.equal(held.length, 21);
    assert.ok(held.every((n) => n.length <= 400));
  });
});

/* ───────────────────────────────── a change to an app that has rows ── */

type Made = import("./apps/design.js").Design;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const pretty = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const loaded = (id: string) => {
  const app = m.appById(id);
  assert.ok(app, `${id} is loaded: ${JSON.stringify(m.loadApps().problems)}`);
  return app;
};
/** Three kinds of thing, with everything a change is held to in them: a
 *  name rows are called by, a date a view is built on, a choice, a person
 *  kept as a name, entries, and a field that points at another thing. */
const cinema = (name: string) => ({
  name,
  icon: "star",
  things: [
    {
      singular: "film",
      plural: "films",
      calledBy: "title",
      fields: [
        { label: "Title", type: "text" },
        { label: "Length", type: "number" },
        { label: "Seen on", type: "date" },
        { label: "Seen", type: "yes_no" },
        { label: "Genre", type: "choice", options: ["Drama", "Comedy", "Horror"] },
        { label: "Lent to", type: "person" },
      ],
    },
    { singular: "venue", plural: "venues", calledBy: "name", fields: [{ label: "Name", type: "text" }] },
    {
      singular: "screening",
      plural: "screenings",
      calledBy: null,
      fields: [
        { label: "Film", type: "belongs_to", to: "films" },
        { label: "On", type: "date" },
        { label: "Remarks", type: "long_text", required: true },
      ],
    },
    { singular: "ticket", plural: "tickets", calledBy: null, fields: [{ label: "Price", type: "number" }] },
  ],
  views: [
    { template: "all", thing: "films" },
    { template: "recent", thing: "films", date: "seen_on" },
    { template: "not_yet", thing: "films", flag: "seen" },
  ],
  example: "I watched Alien last night",
});
/** An app that is there, with three films in it. */
function screened(name: string): string {
  const draft = ready(cinema(name));
  const done = dr.addDraft(draft.id, draft.rev);
  assert.ok(done.ok, JSON.stringify(done));
  addRow(done.appId, "films", { title: "Alien", length: 117, seen_on: "2026-11-01", seen: true, genre: "horror", lent_to: "Tom" });
  addRow(done.appId, "films", { title: "Brazil", length: 132, genre: "comedy" });
  addRow(done.appId, "films", { title: "Stalker", length: 162, seen_on: "2026-10-12", genre: "drama" });
  return done.appId;
}
function change(appId: string) {
  const started = dr.startChange(appId);
  assert.ok(started.ok, JSON.stringify(started));
  return started.draft;
}
/** One save of the working copy, as the editor makes it: the design it was
 *  shown, changed, with every id sent back as it came. */
function edited(draft: { id: string; rev: number; design: Made }, edit: (design: Made) => void) {
  const design = clone(draft.design);
  edit(design);
  const saved = dr.saveDraft(draft.id, draft.rev, design);
  assert.ok(saved.ok, JSON.stringify(saved));
  return saved.draft;
}
const filmsOf = (design: Made) => design.things.find((t) => t.id === "films")!;
const THREE = ["app.json", "SKILL.md", "design.json"];
/**
 * What approving a working copy leaves on disk (change.ts does it, with a
 * review in front): the app's three files filed under the version they
 * were, and the three written again from the copy at the next version.
 */
function applied(draftId: string): void {
  const draft = dr.getDraft(draftId);
  assert.ok(draft?.edits);
  assert.deepEqual(dr.viewDraft(draft).issues, []);
  const app = loaded(draft.edits.app);
  const n = app.manifest.version;
  const kept = join(app.dir, ".versions", String(n));
  mkdirSync(kept, { recursive: true });
  for (const file of THREE) cpSync(join(app.dir, file), join(kept, file));
  const compiled = d.compileDesign(draft.design);
  writeFileSync(join(app.dir, "design.json"), pretty(draft.design));
  writeFileSync(join(app.dir, "SKILL.md"), compiled.skill);
  writeFileSync(join(app.dir, "app.json"), pretty({ ...(compiled.manifest as Record<string, unknown>), version: n + 1 }));
  m.forgetLoadedApps();
  assert.equal(loaded(app.id).manifest.version, n + 1);
  assert.equal(dr.discardDraft(draftId), true);
  // What a working copy leaves as design.json is what the next change starts
  // from: read on its own, it still compiles to the app beside it.
  assert.equal(v.cannotChange(loaded(app.id)), null);
}
const film = (appId: string, title: string) => {
  const row = r.listRows(loaded(appId), "films").find((one) => one.data.title === title);
  assert.ok(row, title);
  return row;
};
const shown = (appId: string, title: string) => r.currentValues(loaded(appId).collections.find((c) => c.id === "films")!, film(appId, title).data);

describe("the working copy of a change to an app", () => {
  test("is started from the app's design, once for an app, and is not one of the unfinished", () => {
    const id = screened("Cinema one");
    const before = snapshot(join(apps, id));
    const draft = change(id);
    assert.deepEqual(draft.edits, { app: id, version: 0 });
    assert.deepEqual([draft.rev, draft.by, draft.notes], [1, "hand", []]);
    assert.deepEqual(draft.design, designOn(join(apps, id)));
    assert.equal("made" in draft.design, false, "the stamp on the app's design is not carried into a copy of it");
    assert.deepEqual(dr.getDraft(draft.id), draft, "what is stored is what a read gives back");
    assert.deepEqual((JSON.parse(readFileSync(draftFile(draft.id), "utf8")) as { edits: unknown }).edits, { app: id, version: 0 });

    // The one there is, not a second.
    assert.equal(change(id).id, draft.id);
    assert.equal(dr.changeOf(id)?.id, draft.id);
    assert.equal(dr.changeOf("reading"), null);
    assert.deepEqual(dr.listChanges().filter((c) => c.app === id), [{ id: draft.id, app: id, name: "Cinema one", updatedAt: draft.updatedAt }]);
    // Listed as unfinished it would be a second Cinema one, with Add under it.
    assert.equal(dr.listDrafts().some((l) => l.id === draft.id), false);

    // An app being made is the draft it always was: no marker in its file, none on it.
    const plain = dr.createDraft({ design: shelf("Unmarked") });
    assert.equal("edits" in (JSON.parse(readFileSync(draftFile(plain.id), "utf8")) as object), false);
    assert.equal(dr.getDraft(plain.id)!.edits, null);
    assert.equal(dr.listChanges().some((c) => c.id === plain.id), false);
    for (const key of ["edits", "locked", "removed", "existing", "stale"]) assert.equal(key in dr.viewDraft(plain), false, key);
    dr.discardDraft(plain.id);

    // Discarding discards the changes, never the app.
    const typed = edited(draft, (design) => filmsOf(design).fields.push({ id: "", label: "Rating", type: "number", required: false }));
    assert.equal(typed.rev, 2);
    assert.equal(dr.discardDraft(draft.id), true);
    assert.equal(dr.changeOf(id), null);
    assert.deepEqual(snapshot(join(apps, id)), before);
    assert.equal(r.listRows(loaded(id), "films").length, 3);
  });

  test("is refused for an app that came with Enio or was edited by hand, in one sentence, and nothing is written", () => {
    if (!m.appById("followups")) assert.ok(m.installApp("followups").ok);
    const id = screened("Cinema hand");
    const file = join(apps, id, "app.json");
    const manifest = JSON.parse(readFileSync(file, "utf8")) as { collections: Array<{ fields: Array<Record<string, unknown>> }> };
    manifest.collections[0]!.fields[1]!.hidden = true;
    writeFileSync(file, pretty(manifest));
    m.forgetLoadedApps();

    const before = snapshot(apps);
    assert.deepEqual(dr.startChange("contacts"), { ok: false, code: "cannot", reason: "Contacts came with Enio, and apps that came with Enio cannot be changed here yet." });
    assert.deepEqual(dr.startChange("followups"), { ok: false, code: "cannot", reason: "Follow-ups came with Enio, and apps that came with Enio cannot be changed here yet." });
    assert.deepEqual(dr.startChange(id), { ok: false, code: "cannot", reason: "Cinema hand's file was edited by hand, so it cannot be changed here." });
    assert.deepEqual(dr.startUndoChange("contacts"), { ok: false, code: "cannot", reason: "Contacts came with Enio, and apps that came with Enio cannot be changed here yet." });
    for (const none of ["never_added", "../contacts", "", "Contacts", ".drafts"]) {
      assert.deepEqual(dr.startChange(none), { ok: false, code: "not_found", reason: "That app is no longer there." }, none);
    }
    assert.equal(dr.changeOf("contacts"), null);
    // The apps folder holds the drafts too: no copy was started, and no file touched.
    assert.deepEqual(snapshot(apps), before);
  });

  test("the app's ids stay whatever a label becomes; a new field's follows its label until the change is applied", () => {
    const id = screened("Cinema ids");
    let draft = change(id);
    draft = edited(draft, (design) => {
      const films = filmsOf(design);
      films.fields.find((f) => f.id === "seen_on")!.label = "Watched on";
      films.fields.find((f) => f.id === "title")!.label = "Name of the film";
      films.fields.find((f) => f.id === "genre")!.options![2]!.label = "Scary";
      films.fields.push({ id: "", label: "Fol", type: "date", required: false });
      design.views.push({ id: "", template: "recent", thing: "films", label: "", date: "fol" });
    });
    // The app is itself, not a second one beside itself.
    assert.equal(draft.design.id, id);
    assert.deepEqual(filmsOf(draft.design).fields.map((f) => [f.id, f.label]), [
      ["title", "Name of the film"],
      ["length", "Length"],
      ["seen_on", "Watched on"],
      ["seen", "Seen"],
      ["genre", "Genre"],
      ["lent_to", "Lent to"],
      ["fol", "Fol"],
    ]);
    assert.deepEqual(filmsOf(draft.design).fields.find((f) => f.id === "genre")!.options![2], { value: "horror", label: "Scary" });
    // What named them still does: what a film is called by, and the view built on the date.
    assert.equal(filmsOf(draft.design).calledBy, "title");
    assert.deepEqual(draft.design.views.map((view) => view.id), ["all_films", "recent_films_seen_on", "recent_films_fol", "not_yet_films_seen"]);

    // Typed on, half a second at a time. The new field is still nobody's column.
    for (const [label, fieldId] of [["Follow up", "follow_up"], ["Follow up on", "follow_up_on"], ["Follow up on", "follow_up_on"]] as const) {
      draft = edited(draft, (design) => (filmsOf(design).fields.at(-1)!.label = label));
      assert.equal(filmsOf(draft.design).fields.at(-1)!.id, fieldId);
      assert.ok(draft.design.views.some((view) => view.id === `recent_films_${fieldId}`), "the view built on it follows");
      assert.deepEqual(filmsOf(draft.design).fields.slice(0, 6).map((f) => f.id), ["title", "length", "seen_on", "seen", "genre", "lent_to"]);
    }
    assert.deepEqual(draft.notes, []);
    assert.deepEqual(dr.getDraft(draft.id), draft);

    // Applied, every value is still read, under the name it has now.
    applied(draft.id);
    assert.deepEqual(shown(id, "Alien"), { title: "Alien", length: 117, seen_on: "2026-11-01", seen: true, genre: "horror", lent_to: "Tom" });
    const table = r.runQuery(loaded(id), loaded(id).views.find((view) => view.id === "recent_films_seen_on")!, {}, NOW);
    assert.deepEqual(table.columns.map((c) => c.label).slice(0, 2), ["Watched on", "Name of the film"]);
    // And the field that was new is the app's own from here: its id no longer follows.
    const next = edited(change(id), (design) => (filmsOf(design).fields.at(-1)!.label = "Chase"));
    assert.equal(filmsOf(next.design).fields.at(-1)!.id, "follow_up_on");
    dr.discardDraft(next.id);
  });

  test("what stays as it is once there are rows is put back and said, and the save is not refused", () => {
    const id = screened("Cinema four");
    const draft = change(id);
    const saved = edited(draft, (design) => {
      design.name = "Movies";
      design.icon = "box";
      design.description = "All my films";
      design.words = ["cinema"];
      design.example = "something else entirely";
      const [films, venues, screenings] = design.things as [Made["things"][number], Made["things"][number], Made["things"][number]];
      films.singular = "movie";
      films.plural = "movies";
      films.calledBy = "lent_to";
      // A date made text: the view built on it would be gone before anything was put back.
      films.fields.find((f) => f.id === "seen_on")!.type = "text";
      const genre = films.fields.find((f) => f.id === "genre")!;
      genre.type = "text";
      delete genre.options;
      // Names that would be read as the ids of people.
      films.fields.find((f) => f.id === "lent_to")!.fromContacts = true;
      films.fields.reverse();
      films.fields.unshift({ id: "", label: "Rating", type: "number", required: false });
      venues.fields = [{ id: "", label: "City", type: "text", required: false }];
      screenings.fields.find((f) => f.id === "film")!.to = "venues";
      screenings.calledBy = "on";
      design.things = [films, venues, screenings];
    });

    const expected = clone(draft.design);
    filmsOf(expected).fields.push({ id: "rating", label: "Rating", type: "number", required: false });
    expected.things[1]!.fields.push({ id: "city", label: "City", type: "text", required: false });
    assert.deepEqual(saved.design, expected);
    const once = "cannot be changed once the app has rows";
    assert.deepEqual(
      [...saved.notes].sort(),
      [
        "Cinema four's name, icon, description, words and example cannot be changed here yet, so they are as they were.",
        `Films keep their name: what a thing is called ${once}.`,
        `Films are still called by Title: that ${once}.`,
        `Seen on keeps its kind: a field's kind ${once}. Add a new field instead.`,
        `Genre keeps its kind: a field's kind ${once}. Add a new field instead.`,
        `Lent to keeps where its people come from: that ${once}. Add a new field instead.`,
        `The fields of films keep their order: it ${once}.`,
        "New fields of films go after the ones they already have.",
        "Name is what venues are called by, so it cannot be taken out.",
        `Film keeps what it belongs to: that ${once}. Add a new field instead.`,
        `Screenings are still entries with no name of their own: that ${once}.`,
        "Tickets are still there: a thing cannot be taken out of an app here yet.",
      ].sort(),
    );
    assert.deepEqual(dr.viewDraft(saved).notes, saved.notes);
    assert.deepEqual(dr.getDraft(saved.id), saved, "what is stored is what a read gives back");

    // Saved again as the editor now shows it, there is nothing left to say.
    const again = edited(saved, () => undefined);
    assert.deepEqual([again.design, again.notes], [saved.design, []]);
    // One of the five alone is said as one.
    const one = edited(again, (design) => (design.words = ["cinema"]));
    assert.deepEqual(one.notes, ["Cinema four's words cannot be changed here yet, so they are as they were."]);
    const icon = edited(one, (design) => (design.icon = "box"));
    assert.deepEqual(icon.notes, ["Cinema four's icon cannot be changed here yet, so it is as it was."]);
    // A kind the choices survive is put back with the choices as they were sent.
    const several = edited(icon, (design) => {
      const genre = filmsOf(design).fields.find((f) => f.id === "genre")!;
      genre.type = "choices";
      genre.options![0]!.label = "Serious";
    });
    assert.deepEqual(filmsOf(several.design).fields.find((f) => f.id === "genre"), { id: "genre", label: "Genre", type: "choice", required: false, options: [{ value: "drama", label: "Serious" }, { value: "comedy", label: "Comedy" }, { value: "horror", label: "Horror" }] });
    dr.discardDraft(draft.id);
  });

  test("is shown as the app it already is, and can be neither added nor drafted over", () => {
    const id = screened("Cinema five");
    const draft = edited(change(id), (design) => filmsOf(design).fields.push({ id: "", label: "Rating", type: "number", required: false }));
    const view = dr.viewDraft(draft);
    // Not "an app you already have", not a folder in its own way.
    assert.deepEqual(view.issues, []);
    assert.deepEqual(view.brings, []);
    // Its own words are not somebody else's.
    assert.equal(view.flags.some((f) => f.message.includes("Cinema five")), false, JSON.stringify(view.flags));
    assert.deepEqual([view.edits, view.locked, view.removed, "stale" in view], [{ app: id, version: 0 }, true, [], false]);
    // What the editor may not offer a kind for: everything but the field that is new.
    assert.deepEqual(view.existing, { films: ["title", "length", "seen_on", "seen", "genre", "lent_to"], venues: ["name"], screenings: ["film", "on", "remarks"], tickets: ["price"] });
    assert.equal((view.compiled.manifest as { id: string }).id, id);
    // What stops an app being made stops a change too, in the same words.
    const blank = dr.viewDraft(edited(draft, (design) => (filmsOf(design).fields.at(-1)!.label = "")));
    assert.deepEqual(blank.issues.map((i) => i.message), ["A field has no name yet."]);

    const now = dr.getDraft(draft.id)!;
    const file = readFileSync(draftFile(draft.id), "utf8");
    const app = snapshot(join(apps, id));
    const add = dr.addDraft(draft.id, now.rev);
    assert.deepEqual(add, { ok: false, code: "invalid", reason: "These are changes to an app you already have, not a new app. Review and apply them instead." });
    // Whatever revision is named: it is not a question of which changes.
    assert.equal((dr.addDraft(draft.id, 1) as { code: string }).code, "invalid");
    const authored = dr.applyAuthored(draft.id, now.rev, { design: d.normalizeDesign(shelf("Cinema five")).design, by: "enio", description: "films", notes: [] });
    assert.deepEqual([authored.ok, !authored.ok && authored.code], [false, "invalid"]);
    assert.match((authored as { reason: string }).reason, /changes to an app you already have/);
    assert.equal(readFileSync(draftFile(draft.id), "utf8"), file);
    assert.equal(existsSync(join(dr.draftsDir(), draft.id, "app")), false);
    assert.deepEqual(snapshot(join(apps, id)), app);
    assert.equal(m.appById("cinema_five_2"), null);
    dr.discardDraft(draft.id);
  });

  test("a copy the app has moved on from says so in one issue, takes no save, and is still there to discard", () => {
    const id = screened("Cinema six");
    const draft = edited(change(id), (design) => filmsOf(design).fields.push({ id: "", label: "Rating", type: "number", required: false }));
    const file = join(apps, id, "app.json");
    const original = readFileSync(file, "utf8");
    // Applied from somewhere else: the app is at the next version.
    writeFileSync(file, pretty({ ...(JSON.parse(original) as Record<string, unknown>), version: 1 }));
    m.forgetLoadedApps();
    const moved = "Cinema six changed since these changes were started. Discard them and start again.";

    const stale = dr.getDraft(draft.id);
    assert.ok(stale, "it still reads");
    assert.deepEqual([stale.edits, stale.rev, stale.design], [{ app: id, version: 0 }, draft.rev, draft.design]);
    const view = dr.viewDraft(stale);
    assert.deepEqual(view.issues, [{ path: "edits", message: moved }]);
    assert.deepEqual([view.stale, view.locked, view.removed], [true, true, []]);
    const text = readFileSync(draftFile(draft.id), "utf8");
    assert.deepEqual(dr.saveDraft(draft.id, draft.rev, draft.design), { ok: false, code: "stale", reason: moved });
    assert.deepEqual(dr.putBackField(draft.id, draft.rev, "films", "length"), { ok: false, code: "stale", reason: moved });
    assert.equal(readFileSync(draftFile(draft.id), "utf8"), text);
    // Still the one copy this app has: asking again starts no second.
    assert.equal(change(id).id, draft.id);
    assert.equal(dr.listChanges().filter((c) => c.app === id).length, 1);

    // Edited by hand since: the reason is that one.
    const hidden = JSON.parse(original) as { collections: Array<{ fields: Array<Record<string, unknown>> }> };
    hidden.collections[0]!.fields[1]!.hidden = true;
    writeFileSync(file, pretty(hidden));
    m.forgetLoadedApps();
    assert.deepEqual(dr.viewDraft(dr.getDraft(draft.id)!).issues, [{ path: "edits", message: "Cinema six's file was edited by hand, so it cannot be changed here. Discard these changes." }]);

    // Gone altogether.
    writeFileSync(file, original);
    m.forgetLoadedApps();
    assert.deepEqual(dr.viewDraft(dr.getDraft(draft.id)!).issues, [], "back as it was, the copy is good again");
    r.closeAppData(id);
    assert.ok(m.removeApp(id).ok);
    const gone = dr.viewDraft(dr.getDraft(draft.id)!);
    assert.deepEqual(gone.issues, [{ path: "edits", message: "The app these changes were for is no longer there. Discard them." }]);
    assert.equal(dr.saveDraft(draft.id, draft.rev, draft.design).ok, false);
    assert.equal(dr.discardDraft(draft.id), true);
  });

  test("a marker that does not read is not taken for none: the draft is not there, and cannot be added", () => {
    const id = screened("Cinema seven");
    const draft = change(id);
    const text = readFileSync(draftFile(draft.id), "utf8");
    const raw = JSON.parse(text) as Record<string, unknown>;
    for (const edits of ["cinema_seven", 7, [], {}, { app: id }, { app: id, version: "0" }, { app: id, version: -1 }, { app: id, version: 0.5 }, { app: "../cinema_seven", version: 0 }]) {
      writeFileSync(draftFile(draft.id), JSON.stringify({ ...raw, edits }));
      assert.equal(dr.getDraft(draft.id), null, JSON.stringify(edits));
      assert.equal(dr.listDrafts().some((l) => l.id === draft.id), false, JSON.stringify(edits));
      assert.equal(dr.listChanges().some((c) => c.id === draft.id), false);
      assert.equal((dr.addDraft(draft.id, draft.rev) as { code: string }).code, "not_found");
    }
    // Null is what an app being made has, and is one.
    writeFileSync(draftFile(draft.id), JSON.stringify({ ...raw, edits: null }));
    assert.equal(dr.getDraft(draft.id)?.edits, null);
    writeFileSync(draftFile(draft.id), text);
    assert.deepEqual(dr.getDraft(draft.id), draft);
    dr.discardDraft(draft.id);
  });
});

describe("a field taken out of an app, and put back", () => {
  const id = "cinema_back";
  const without = (design: Made, field: string): void => {
    filmsOf(design).fields = filmsOf(design).fields.filter((f) => f.id !== field);
  };

  test("taken out, its values stay in the rows unshown, and its id is not given to a field of the same name", () => {
    assert.equal(screened("Cinema back"), id);
    const taken = edited(change(id), (design) => {
      without(design, "length");
      without(design, "genre");
    });
    assert.deepEqual(taken.notes, []);
    applied(taken.id);
    assert.equal(film(id, "Alien").data.length, 117, "the row still holds it");
    assert.deepEqual(shown(id, "Alien"), { title: "Alien", seen_on: "2026-11-01", seen: true, lent_to: "Tom" });

    const draft = change(id);
    assert.deepEqual(draft.edits, { app: id, version: 1 });
    assert.deepEqual(dr.viewDraft(draft).removed, [
      { thing: "films", field: { id: "length", label: "Length", type: "number", required: false }, label: "Length", rows: 3 },
      { thing: "films", field: { id: "genre", label: "Genre", type: "choice", required: false, options: [{ value: "drama", label: "Drama" }, { value: "comedy", label: "Comedy" }, { value: "horror", label: "Horror" }] }, label: "Genre", rows: 3 },
    ]);

    // A new field of the old name, and one sent with the old id itself.
    let next = edited(draft, (design) => {
      filmsOf(design).fields.push({ id: "", label: "Length", type: "text", required: false });
      filmsOf(design).fields.push({ id: "genre", label: "Genre", type: "choice", required: false, options: [{ value: "horror", label: "Horror" }] });
    });
    for (let save = 0; save < 3; save++) {
      assert.deepEqual(filmsOf(next.design).fields.slice(-2).map((f) => f.id), ["length_2", "genre_2"], `save ${save}`);
      next = edited(next, () => undefined);
    }
    // Applied, the new field is empty and the old numbers are nobody's.
    applied(next.id);
    assert.equal(Object.hasOwn(shown(id, "Alien"), "length_2"), false);
    assert.equal(film(id, "Alien").data.length, 117);
  });

  test("put back, it is the field it was, after the ones there are, and nothing is back until that is applied", () => {
    const draft = change(id);
    assert.deepEqual(draft.edits, { app: id, version: 2 });
    // A field there now goes by its name.
    assert.deepEqual(dr.putBackField(draft.id, draft.rev, "films", "length"), {
      ok: false,
      code: "invalid",
      reason: "Films already have a field called Length. Give that one another name first, then put this one back.",
    });
    const renamed = edited(draft, (design) => {
      filmsOf(design).fields.find((f) => f.id === "length_2")!.label = "Running time";
      filmsOf(design).fields.find((f) => f.id === "genre_2")!.label = "Kind";
    });
    assert.equal(filmsOf(renamed.design).fields.find((f) => f.label === "Running time")!.id, "length_2", "the app's own: its id stays");

    const put = dr.putBackField(renamed.id, renamed.rev, "films", "length");
    assert.ok(put.ok, JSON.stringify(put));
    assert.equal(put.draft.rev, renamed.rev + 1);
    assert.deepEqual(filmsOf(put.draft.design).fields.map((f) => f.id), ["title", "seen_on", "seen", "lent_to", "length_2", "genre_2", "length"]);
    assert.deepEqual(filmsOf(put.draft.design).fields.at(-1), { id: "length", label: "Length", type: "number", required: false });
    assert.deepEqual(put.draft.resurrect, { films: ["length"] });
    assert.deepEqual(dr.getDraft(put.draft.id), put.draft, "what is stored is what a read gives back");
    const view = dr.viewDraft(put.draft);
    assert.deepEqual(view.issues, []);
    assert.deepEqual(view.removed!.map((gone) => gone.field.id), ["genre"]);
    assert.ok(view.existing!.films!.includes("length"), "its kind is not on offer either");
    assert.deepEqual(dr.putBackField(put.draft.id, put.draft.rev, "films", "length"), { ok: false, code: "invalid", reason: "Length is already back." });
    // Nothing is back in the app.
    assert.equal(Object.hasOwn(shown(id, "Alien"), "length"), false);

    // The editor's next saves send it back as it came, and it stays. Its kind is the one its values have.
    let typed = edited(put.draft, (design) => {
      const back = filmsOf(design).fields.at(-1)!;
      back.label = "Minutes";
      back.type = "text";
    });
    assert.deepEqual(filmsOf(typed.design).fields.at(-1), { id: "length", label: "Minutes", type: "number", required: false });
    assert.deepEqual(typed.notes, ["Minutes keeps its kind: a field's kind cannot be changed once the app has rows. Add a new field instead."]);

    // Taken out again in the editor, the id is no longer one that comes back for the asking.
    typed = edited(typed, (design) => without(design, "length"));
    assert.equal("resurrect" in typed, false);
    assert.equal("resurrect" in (JSON.parse(readFileSync(draftFile(typed.id), "utf8")) as object), false);
    typed = edited(typed, (design) => filmsOf(design).fields.push({ id: "length", label: "Minutes", type: "number", required: false }));
    assert.equal(filmsOf(typed.design).fields.at(-1)!.id, "minutes");

    // A choice comes back with the values its rows hold.
    typed = edited(typed, (design) => without(design, "minutes"));
    const both = dr.putBackField(typed.id, typed.rev, "films", "genre");
    assert.ok(both.ok, JSON.stringify(both));
    const again = dr.putBackField(typed.id, both.draft.rev, "films", "length");
    assert.ok(again.ok, JSON.stringify(again));
    assert.deepEqual(again.draft.resurrect, { films: ["genre", "length"] });
    assert.deepEqual(filmsOf(again.draft.design).fields.slice(-2), [
      { id: "genre", label: "Genre", type: "choice", required: false, options: [{ value: "drama", label: "Drama" }, { value: "comedy", label: "Comedy" }, { value: "horror", label: "Horror" }] },
      { id: "length", label: "Length", type: "number", required: false },
    ]);
    // One more choice added to it since is new, and is not handed a value that was the field's.
    const more = edited(again.draft, (design) => filmsOf(design).fields.find((f) => f.id === "genre")!.options!.push({ value: "", label: "Western" }));
    assert.deepEqual(filmsOf(more.design).fields.find((f) => f.id === "genre")!.options!.map((o) => o.value), ["drama", "comedy", "horror", "western"]);

    applied(more.id);
    assert.deepEqual(shown(id, "Alien"), { title: "Alien", seen_on: "2026-11-01", seen: true, lent_to: "Tom", genre: "horror", length: 117 });
    assert.deepEqual(shown(id, "Brazil"), { title: "Brazil", genre: "comedy", length: 132 });
    assert.deepEqual(v.removedFields(loaded(id)), []);
  });

  test("is refused, with nothing written, for a field that cannot come back or a copy that is not this one", () => {
    const draft = change(id);
    const text = readFileSync(draftFile(draft.id), "utf8");
    const none = { ok: false, code: "invalid", reason: "That field is not one that can be put back." };
    // Never taken out, never there, another thing's, a thing that is not there.
    assert.deepEqual(dr.putBackField(draft.id, draft.rev, "films", "title"), none);
    assert.deepEqual(dr.putBackField(draft.id, draft.rev, "films", "never"), none);
    assert.deepEqual(dr.putBackField(draft.id, draft.rev, "venues", "length"), none);
    assert.deepEqual(dr.putBackField(draft.id, draft.rev, "nothing", "length"), none);
    assert.deepEqual(dr.putBackField(draft.id, draft.rev - 1, "films", "length"), { ok: false, code: "stale", reason: "These changes were edited somewhere else after you opened them." });
    assert.equal((dr.putBackField("dffffffffffffffff", 1, "films", "length") as { code: string }).code, "not_found");
    assert.equal((dr.putBackField("../../escape", 1, "films", "length") as { code: string }).code, "not_found");
    const plain = dr.createDraft({ design: cinema("Not a change") });
    assert.equal((dr.putBackField(plain.id, plain.rev, "films", "length") as { code: string }).code, "invalid");
    dr.discardDraft(plain.id);
    assert.equal(readFileSync(draftFile(draft.id), "utf8"), text);

    // One that pointed at a thing the app no longer has is not offered at
    // all: a thing's id never comes back, so it was a line with Put back
    // under it that could only ever refuse. Filed by hand: a version in
    // which films had a shelf, of a thing that is gone since.
    const app = loaded(id);
    const kept = join(app.dir, ".versions", "7");
    mkdirSync(kept);
    const design = clone(v.designOf(app));
    design.things.push({ id: "shelves", singular: "shelf", plural: "shelves", calledBy: null, fields: [{ id: "room", label: "Room", type: "text", required: false }] });
    filmsOf(design).fields.push({ id: "shelf", label: "Shelf", type: "belongs_to", required: false, to: "shelves" });
    filmsOf(design).fields.push({ id: "owner", label: "Owner", type: "person", required: false, fromContacts: true });
    writeFileSync(join(kept, "design.json"), pretty(design));
    writeFileSync(join(kept, "SKILL.md"), d.compileDesign(design).skill);
    writeFileSync(join(kept, "app.json"), pretty({ ...(d.compileDesign(design).manifest as Record<string, unknown>), version: 7 }));
    assert.ok(r.updateRow(app, "films", film(id, "Alien").id, { shelf: "row-of-a-shelf", owner: "row-of-a-person" }, NOW).ok);
    assert.equal(film(id, "Alien").data.shelf, "row-of-a-shelf", "the rows do hold one");
    assert.deepEqual(dr.viewDraft(dr.getDraft(draft.id)!).removed!.map((gone) => [gone.label, gone.rows]), [["Owner", 1]]);
    assert.deepEqual(v.removedFields(loaded(id)).map((gone) => gone.field.id), ["owner"]);
    assert.deepEqual(dr.putBackField(draft.id, draft.rev, "films", "shelf"), none);
    assert.equal(readFileSync(draftFile(draft.id), "utf8"), text);
    dr.discardDraft(draft.id);
  });
});

describe("going back to the version before", () => {
  const id = "cinema_undo";
  const kept = (n: number, file: string): unknown => JSON.parse(readFileSync(join(apps, id, ".versions", String(n), file), "utf8"));
  const unversioned = (manifest: unknown): unknown => {
    const { version: _version, ...rest } = manifest as Record<string, unknown>;
    return rest;
  };

  test("is a working copy of that version's design, with a field it had back in its place under its own id", () => {
    assert.equal(screened("Cinema undo"), id);
    assert.deepEqual(dr.startUndoChange(id), { ok: false, code: "cannot", reason: "Cinema undo has not been changed yet, so there is nothing to undo." });
    assert.equal(dr.changeOf(id), null);

    applied(
      edited(change(id), (design) => {
        filmsOf(design).fields = filmsOf(design).fields.filter((f) => f.id !== "length");
        filmsOf(design).fields.push({ id: "", label: "Rating", type: "number", required: false });
      }).id,
    );
    const started = dr.startUndoChange(id);
    assert.ok(started.ok, JSON.stringify(started));
    const undo = started.draft;
    assert.deepEqual(undo.edits, { app: id, version: 1, undo: true });
    // Length between Title and Seen on, where it was: not after the fields there are now.
    assert.deepEqual(undo.design, designOn(join(apps, id, ".versions", "0")));
    assert.deepEqual([undo.resurrect, undo.notes, undo.rev], [{ films: ["length"] }, [], 1]);
    assert.deepEqual(dr.getDraft(undo.id), undo);
    assert.equal(dr.listDrafts().some((l) => l.id === undo.id), false);
    const view = dr.viewDraft(undo);
    assert.deepEqual([view.issues, view.edits], [[], { app: id, version: 1, undo: true }]);
    // What the undo takes out is a field of the app that this copy leaves
    // out. It is listed as that, so the editor can offer to keep it.
    assert.deepEqual(view.removed, [{ thing: "films", field: { id: "rating", label: "Rating", type: "number", required: false }, label: "Rating", rows: 0, pending: true }]);

    // Pressed again, it is the same review.
    const second = dr.startUndoChange(id);
    assert.ok(second.ok && second.draft.id === undo.id);
    // Asked to change the app meanwhile, it is the copy there is.
    assert.equal(change(id).id, undo.id);

    applied(undo.id);
    assert.deepEqual(unversioned(JSON.parse(readFileSync(join(apps, id, "app.json"), "utf8"))), unversioned(kept(0, "app.json")));
    assert.equal(loaded(id).manifest.version, 2);
    assert.equal(shown(id, "Alien").length, 117);

    // Undo again is redo: the version before is now the one that was undone.
    const redo = dr.startUndoChange(id);
    assert.ok(redo.ok, JSON.stringify(redo));
    assert.deepEqual(redo.draft.design, designOn(join(apps, id, ".versions", "1")));
    assert.deepEqual(redo.draft.resurrect, { films: ["rating"] });
    applied(redo.draft.id);
    assert.deepEqual(unversioned(JSON.parse(readFileSync(join(apps, id, "app.json"), "utf8"))), unversioned(kept(1, "app.json")));
  });

  test("a field sent with the id of one the app has, and that is not it, does not take its place when the fields are set back in order", () => {
    // The app is at the version with Rating and without Length; the version before is the other way round.
    const started = dr.startUndoChange(id);
    assert.ok(started.ok, JSON.stringify(started));
    const saved = edited(started.draft, (design) => {
      const films = filmsOf(design);
      const seenOn = films.fields.find((f) => f.id === "seen_on")!;
      const rest = films.fields.filter((f) => f !== seenOn);
      // The real one first, so it is the one that holds the id; then one that only says it does.
      films.fields = [seenOn, { id: "seen_on", label: "Copy", type: "date", required: false }, ...rest];
    });
    const fields = filmsOf(saved.design).fields;
    assert.deepEqual(fields.find((f) => f.id === "seen_on"), { id: "seen_on", label: "Seen on", type: "date", required: false });
    assert.equal(fields.find((f) => f.label === "Copy")!.id, "copy");
    assert.deepEqual(fields.filter((f) => !["copy", "length"].includes(f.id)).map((f) => f.id), ["title", "seen_on", "seen", "genre", "lent_to"]);
    dr.discardDraft(saved.id);
  });

  test("is refused while changes are waiting, and replaces a copy nobody changed", () => {
    const untouched = change(id);
    const started = dr.startUndoChange(id);
    assert.ok(started.ok, JSON.stringify(started));
    assert.notEqual(started.draft.id, untouched.id);
    assert.equal(dr.getDraft(untouched.id), null, "opened and left as it was, it was not in the way");
    assert.equal(dr.listChanges().filter((c) => c.app === id).length, 1);

    // The undo itself, once edited, is somebody's changes like any other.
    const typed = edited(started.draft, (design) => filmsOf(design).fields.push({ id: "", label: "Stars", type: "number", required: false }));
    const waiting = { ok: false, code: "cannot", reason: "Cinema undo has changes that are not applied yet. Apply or discard them first." };
    assert.deepEqual(dr.startUndoChange(id), waiting);
    assert.deepEqual(dr.getDraft(typed.id), typed);
    dr.discardDraft(typed.id);

    const mine = edited(change(id), (design) => (filmsOf(design).fields.at(-1)!.label = "Score"));
    assert.deepEqual(dr.startUndoChange(id), waiting);
    assert.deepEqual(dr.getDraft(mine.id), mine);
    dr.discardDraft(mine.id);
  });

  test("of a thing that was added lacks the thing; a change by hand cannot take one out, and a thing never gets an old id", () => {
    applied(edited(change(id), (design) => design.things.push({ id: "", singular: "poster", plural: "posters", calledBy: null, fields: [{ id: "", label: "Size", type: "text", required: false }] })).id);
    assert.ok(loaded(id).manifest.collections.some((c) => c.id === "posters"));

    // By hand, a thing the app has is put back.
    const hand = edited(change(id), (design) => (design.things = design.things.filter((t) => t.id !== "posters")));
    assert.ok(hand.design.things.some((t) => t.id === "posters"));
    assert.deepEqual(hand.notes, ["Posters are still there: a thing cannot be taken out of an app here yet."]);
    dr.discardDraft(hand.id);

    const undo = dr.startUndoChange(id);
    assert.ok(undo.ok, JSON.stringify(undo));
    assert.deepEqual(undo.draft.design.things.map((t) => t.id), ["films", "venues", "screenings", "tickets"]);
    assert.deepEqual(undo.draft.notes, []);
    // And it stays out through a save of the copy.
    assert.deepEqual(edited(undo.draft, () => undefined).design.things.map((t) => t.id), ["films", "venues", "screenings", "tickets"]);
    applied(undo.draft.id);

    // Redone, the thing is a new one: rows filed under the old id would not be its rows.
    const redo = dr.startUndoChange(id);
    assert.ok(redo.ok, JSON.stringify(redo));
    assert.deepEqual(redo.draft.design.things.map((t) => t.id), ["films", "venues", "screenings", "tickets", "posters_2"]);
    dr.discardDraft(redo.draft.id);
  });

  test("saved back as it is, an undo copy is still the undo; saved as anything else it is a change like any other", () => {
    const marked = screened("Cinema marked");
    applied(edited(change(marked), (design) => filmsOf(design).fields.push({ id: "", label: "Rating", type: "number", required: false })).id);
    const started = dr.startUndoChange(marked);
    assert.ok(started.ok, JSON.stringify(started));
    const mark = { app: marked, version: 1, undo: true };
    assert.deepEqual(started.draft.edits, mark);

    // The editor saves what it was shown: nothing changed, and it is the undo still.
    const same = edited(started.draft, () => undefined);
    assert.deepEqual([same.rev, same.edits, same.design], [2, mark, started.draft.design]);
    assert.deepEqual(dr.viewDraft(same).edits, mark);
    // So Undo pressed again is this copy, not "changes that are not applied yet".
    const again = dr.startUndoChange(marked);
    assert.ok(again.ok, JSON.stringify(again));
    assert.deepEqual([again.draft.id, again.draft.rev], [same.id, 2]);

    // Edited, it would keep what only an undo may do: a thing out of the app,
    // and a field ahead of the ones the app has. It keeps neither.
    const typed = edited(same, (design) => {
      design.things = design.things.filter((t) => t.id !== "tickets");
      filmsOf(design).fields.unshift({ id: "", label: "Stars", type: "number", required: false });
    });
    assert.deepEqual(typed.edits, { app: marked, version: 1 }, "no longer marked as the undo");
    assert.deepEqual((JSON.parse(readFileSync(draftFile(typed.id), "utf8")) as { edits: unknown }).edits, { app: marked, version: 1 });
    assert.deepEqual(typed.design.things.map((t) => t.id), ["films", "venues", "screenings", "tickets"]);
    assert.deepEqual(typed.notes, ["New fields of films go after the ones they already have.", "Tickets are still there: a thing cannot be taken out of an app here yet."]);
    assert.deepEqual(filmsOf(typed.design).fields.map((f) => f.id), ["title", "length", "seen_on", "seen", "genre", "lent_to", "stars"]);
    assert.equal("undo" in dr.viewDraft(typed).edits!, false);
    assert.deepEqual(dr.getDraft(typed.id), typed, "what is stored is what a read gives back");
    assert.deepEqual(dr.startUndoChange(marked), { ok: false, code: "cannot", reason: "Cinema marked has changes that are not applied yet. Apply or discard them first." });
    dr.discardDraft(typed.id);
  });

  test("of a thing added with a field that belongs to it, and undone again: both come back as new, pointing at each other", () => {
    const shelved = screened("Cinema shelved");
    applied(
      edited(change(shelved), (design) => {
        design.things.push({ id: "", singular: "shelf", plural: "shelves", calledBy: "name", fields: [{ id: "", label: "Name", type: "text", required: false }] });
        filmsOf(design).fields.push({ id: "", label: "Shelf", type: "belongs_to", required: false, to: "shelves" });
        filmsOf(design).fields.push({ id: "", label: "Rating", type: "number", required: false });
      }).id,
    );
    assert.ok(r.updateRow(loaded(shelved), "films", film(shelved, "Alien").id, { rating: 5 }, NOW).ok);

    const undo = dr.startUndoChange(shelved);
    assert.ok(undo.ok, JSON.stringify(undo));
    // What the undo takes out is the app's own, and its shelf has nothing
    // in this copy to belong to: the one refusal left for that sentence.
    assert.deepEqual(dr.putBackField(undo.draft.id, undo.draft.rev, "films", "shelf"), { ok: false, code: "invalid", reason: "Shelf cannot be put back: what it belonged to is no longer in the app." });
    applied(undo.draft.id);
    assert.deepEqual(loaded(shelved).manifest.collections.map((c) => c.id), ["films", "venues", "screenings", "tickets"]);

    const redo = dr.startUndoChange(shelved);
    assert.ok(redo.ok, JSON.stringify(redo));
    // Rating is the app's field come back, under its id; Shelf is not held
    // to an id whose thing is gone for good.
    assert.deepEqual(redo.draft.resurrect, { films: ["rating"] });
    assert.deepEqual(redo.draft.design.things.map((t) => t.id), ["films", "venues", "screenings", "tickets", "shelves_2"]);
    const shelf = filmsOf(redo.draft.design).fields.find((f) => f.label === "Shelf");
    assert.deepEqual(shelf, { id: "shelf_2", label: "Shelf", type: "belongs_to", required: false, to: "shelves_2" });
    assert.deepEqual(dr.viewDraft(redo.draft).issues, [], "nothing stops the review");
    // Read again off the disk, it is the same copy: the field does not lose what it belongs to.
    assert.deepEqual(dr.getDraft(redo.draft.id), redo.draft);
    assert.deepEqual(dr.viewDraft(dr.getDraft(redo.draft.id)!).issues, []);
    applied(redo.draft.id);
    assert.equal(shown(shelved, "Alien").rating, 5, "the plain field came back with its value");
    const field = loaded(shelved).manifest.collections[0]!.fields.find((f) => f.id === "shelf_2");
    assert.deepEqual([field?.type, field?.type === "reference" && field.collection], ["reference", "shelves_2"]);
  });
});

describe("a change that would need a shared app", () => {
  test("says so where the editor lists what stops it, because applying a change adds nothing", () => {
    // Contacts taken away, with every app that uses it first.
    for (const user of m.usersOf("contacts")) {
      r.closeAppData(user.id);
      assert.ok(m.removeApp(user.id).ok);
    }
    r.closeAppData("contacts");
    if (m.appById("contacts")) assert.ok(m.removeApp("contacts").ok);
    const id = screened("Cinema people");
    const draft = edited(change(id), (design) => filmsOf(design).fields.push({ id: "", label: "Recommended by", type: "person", required: false, fromContacts: true }));
    const view = dr.viewDraft(draft);
    assert.deepEqual(view.issues, [{ path: "uses.contacts", message: "This would use Contacts, which is not added. Add Contacts first, then make this change." }]);
    assert.deepEqual(view.brings, []);
    // With it added there is nothing in the way.
    assert.ok(m.installApp("contacts").ok);
    assert.deepEqual(dr.viewDraft(dr.getDraft(draft.id)!).issues, []);
    dr.discardDraft(draft.id);
  });
});
