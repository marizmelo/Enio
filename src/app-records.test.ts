import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";

/**
 * Enio's own apps: an app as a folder, its rows, and the index across them.
 *
 * What breaks quietly here: a manifest that is half wrong being loaded
 * anyway, cut down to what fits; a value the model or a person wrote ending
 * up as SQL; a name that is nobody, or two people, being written to one of
 * them; an app that said it only reads another's rows writing them; a form
 * saved twice adding the same person twice; a date sum done on the wrong
 * side of midnight; and the index across apps answering from before a
 * folder was copied in, changed or removed by hand.
 *
 * The shipped apps are read from `examples/apps/` in the checkout, which is
 * part of what this measures. A made-up app is written straight into the
 * scratch apps folder.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-apps-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
delete process.env.ENIO_BUILTIN_APPS;
delete process.env.ENIO_APPS_DIR;
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });

const m = await import("./apps/manifest.js");
const r = await import("./apps/records.js");
const x = await import("./apps/cross-index.js");
const { parseExpr, computeValue } = await import("./apps/schema/compute.js");
const { APP_CAPS } = await import("./apps/schema/app.js");
const { closeDb } = await import("./memory/db.js");
after(() => {
  r.closeAppData();
  x.closeIndex();
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

const NOW = new Date(2026, 10, 28, 14, 30); // Saturday 28 November 2026
const apps = m.appsDir();
const app = (id: string) => {
  const found = m.appById(id);
  assert.ok(found, `${id} is loaded`);
  return found;
};
/** A row added the way a saved form adds it: checked first, then written. */
function add(appId: string, ref: string, values: Record<string, unknown>) {
  const a = app(appId);
  const checked = r.checkValues(a, ref, values, { whole: true, now: NOW });
  assert.deepEqual([checked.problems, checked.unresolved], [[], []], JSON.stringify(values));
  const written = r.createRow(a, ref, checked.data, NOW);
  assert.ok(written.ok);
  return written.row;
}
/** A made-up app, written where an added one lives. */
function writeApp(folder: string, manifest: Record<string, unknown>): string {
  const dir = join(apps, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "app.json"), JSON.stringify(manifest, null, 2));
  m.forgetLoadedApps();
  return dir;
}
const book = (over: Record<string, unknown> = {}) => ({
  id: "books",
  name: "Books",
  description: "What I have read.",
  icon: "book-open",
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
        { id: "finished", label: "Finished", type: "date" },
      ],
    },
  ],
  ...over,
});

describe("adding and removing", () => {
  test("nothing is added until a person adds it, and the shipped ones are whole", () => {
    assert.deepEqual(m.installedApps(), []);
    const shipped = m.shippedApps();
    assert.deepEqual(shipped.problems, []);
    assert.deepEqual(shipped.apps.map((a) => [a.id, a.installed]).sort(), [["contacts", false], ["followups", false]]);
  });

  test("an app that uses a module brings the module, and neither is written over", () => {
    const done = m.installApp("followups");
    assert.deepEqual(done, { ok: true, added: ["contacts", "followups"] });
    assert.deepEqual(m.loadApps().problems, []);
    assert.deepEqual(m.installedApps().map((a) => a.id).sort(), ["contacts", "followups"]);
    // Rows live in the folder, so adding twice must not be a fresh copy over them.
    add("contacts", "people", { name: "Kept Person" });
    const again = m.installApp("followups");
    assert.equal(again.ok, false);
    assert.equal(m.installApp("contacts").ok, false);
    assert.equal(r.listRows(app("contacts"), "people").length, 1);
    assert.equal(m.installApp("nothing").ok, false);
  });

  test("a module in use is not removed, and what is removed is kept", () => {
    const refused = m.removeApp("contacts");
    assert.equal(refused.ok, false);
    assert.match((refused as { reason: string }).reason, /Follow-ups/);
    assert.ok(existsSync(join(apps, "contacts", "app.json")));

    r.closeAppData("followups");
    const gone = m.removeApp("followups");
    assert.ok(gone.ok);
    assert.ok(existsSync(join(gone.keptAt, "app.json")), "the folder is moved aside, not deleted");
    assert.equal(m.appById("followups"), null);
    // Put back for the rest of the file.
    assert.ok(m.installApp("followups").ok);
  });
});

describe("a manifest that is wrong is refused whole", () => {
  const refusedFor = (folder: string) => m.loadApps().problems.filter((p) => p.path.endsWith(folder));
  const cases: Array<[string, Record<string, unknown>]> = [
    ["an id that is an agent's name", book({ id: "keeper" })],
    ["an id that is a route", book({ id: "install" })],
    ["a view of a collection that is not there", book({ views: [{ id: "all", label: "All", type: "table", collection: "films" }] })],
    ["a view with a column the collection lacks", book({ views: [{ id: "all", label: "All", type: "table", collection: "books", columns: ["title", "author"] }] })],
    ["a formula that does not parse", book({ views: [{ id: "all", label: "All", type: "table", collection: "books", keep: "record.pages >" }] })],
    ["a field type nobody draws", book({ collections: [{ ...book().collections[0], fields: [{ id: "title", label: "Title", type: "location" }] }] })],
    ["a field called id", book({ collections: [{ ...book().collections[0], fields: [{ id: "id", label: "Id", type: "text" }] }] })],
    ["a module nobody added", book({ uses: [{ module: "calendar", access: "read", reason: "to see the day" }] })],
    [
      "a reference to a module it never said it uses",
      book({ collections: [{ ...book().collections[0], fields: [...book().collections[0]!.fields, { id: "lent_to", label: "Lent to", type: "reference", collection: "contacts.people" }] }] }),
    ],
  ];
  for (const [what, manifest] of cases) {
    test(what, () => {
      const dir = writeApp("wrong", manifest);
      try {
        assert.equal(m.installedApps().some((a) => a.dir === dir), false, "not loaded");
        assert.equal(refusedFor("wrong").length > 0, true, "and said why");
      } finally {
        rmSync(dir, { recursive: true, force: true });
        m.forgetLoadedApps();
      }
    });
  }

  test("more fields than fit is a refusal, never the first sixteen", () => {
    const fields = Array.from({ length: APP_CAPS.fields + 1 }, (_, i) => ({ id: `f${i}`, label: `F ${i}`, type: "text" }));
    const dir = writeApp("wide", book({ id: "wide", collections: [{ ...book().collections[0], id: "wide", titleField: "f0", fields }] }));
    try {
      assert.equal(m.appById("wide"), null);
      assert.equal(refusedFor("wide").length > 0, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      m.forgetLoadedApps();
    }
  });

  test("a contacts module that renamed a field every other app reads", () => {
    r.closeAppData();
    const kept = join(scratch, "contacts-kept.json");
    const file = join(apps, "contacts", "app.json");
    const original = readFileSync(file, "utf8");
    writeFileSync(kept, original);
    const changed = JSON.parse(original) as { collections: Array<{ fields: Array<{ id: string }> }> };
    changed.collections[0]!.fields = changed.collections[0]!.fields.map((f) => (f.id === "email" ? { ...f, id: "mail" } : f));
    writeFileSync(file, JSON.stringify(changed));
    m.forgetLoadedApps();
    try {
      assert.equal(m.appById("contacts"), null);
      // And what leans on it goes with it, said and not silent.
      assert.equal(m.appById("followups"), null);
      assert.equal(m.loadApps().problems.length >= 2, true);
    } finally {
      writeFileSync(file, original);
      m.forgetLoadedApps();
    }
    assert.ok(m.appById("followups"));
  });

  test("a well-formed app written by hand is an app on the next read", () => {
    const dir = writeApp("books", book());
    assert.deepEqual(m.loadApps().problems, []);
    const books = app("books");
    // A collection with no view declared still has one to open.
    assert.deepEqual(books.views.map((v) => v.collection), ["books"]);
    rmSync(dir, { recursive: true, force: true });
    m.forgetLoadedApps();
  });
});

describe("values are held to the schema", () => {
  test("a field the collection does not have is a problem, by id or by label", () => {
    const contacts = app("contacts");
    const checked = r.checkValues(contacts, "people", { name: "Lena Park", Company: "Acme", shoe_size: 9 }, { whole: true, now: NOW });
    assert.equal(checked.data.company, "Acme", "a label is read as its field");
    assert.equal("shoe_size" in checked.data, false);
    assert.equal(checked.problems.length, 1);
    assert.match(checked.problems[0]!, /shoe_size/);
  });

  test("what is required is asked for on a new row and not on a change", () => {
    const contacts = app("contacts");
    assert.equal(r.checkValues(contacts, "people", { company: "Acme" }, { whole: true, now: NOW }).problems.length, 1);
    assert.deepEqual(r.checkValues(contacts, "people", { company: "Acme" }, { whole: false, now: NOW }).problems, []);
  });

  test("a value is a value: quotes and SQL in a name come back as typed", () => {
    const contacts = app("contacts");
    const before = r.listRows(contacts, "people").length;
    const names = [`Robert'); DROP TABLE records;--`, `Ana "the quote" O'Neil`, `50% \\ back_slash`, `x' OR '1'='1`];
    for (const name of names) {
      const row = add("contacts", "people", { name, notes: name });
      assert.equal(r.getRow(contacts, "people", row.id)?.data.name, name);
    }
    assert.equal(r.listRows(contacts, "people").length, before + names.length);
    // The same through search and a filter, which is where a value is
    // closest to a query.
    const all = { collection: "people", columns: ["name"], computed: [], where: [], orderBy: [] } as never;
    assert.equal(r.runQuery(contacts, all, { search: `' OR '1'='1` }, NOW).total, 1);
    assert.equal(r.runQuery(contacts, all, { search: `%` }, NOW).total, 1);
    assert.equal(r.runQuery(contacts, all, { where: [{ field: "name", equals: `x' OR '1'='1` }] }, NOW).total, 1);
    assert.equal(r.runQuery(contacts, all, { where: [{ field: "name", equals: `nobody' OR 1=1 --` }] }, NOW).total, 0);
    for (const row of r.listRows(contacts, "people")) if (names.includes(String(row.data.name))) r.deleteRow(contacts, "people", row.id, NOW);
  });

  test("a day is read from the few words the harness knows, and nothing else", () => {
    assert.equal(r.readDay("2026-12-01", NOW), "2026-12-01");
    assert.equal(r.readDay("today", NOW), "2026-11-28");
    assert.equal(r.readDay("Yesterday", NOW), "2026-11-27");
    assert.equal(r.readDay("tomorrow", NOW), "2026-11-29");
    for (const not of ["next Friday", "soon", "30/11/2026", "", 5]) assert.equal(r.readDay(not, NOW), null, String(not));
  });

  test("today is the day on this computer's clock, late at night too", () => {
    // 23:30 local is already tomorrow in Greenwich for anyone west of it.
    assert.equal(r.today(new Date(2026, 10, 28, 23, 30)), "2026-11-28");
    assert.equal(r.today(new Date(2026, 10, 28, 0, 5)), "2026-11-28");
  });
});

describe("a name is one row, or it is a question", () => {
  test("nobody, one, and more than one", () => {
    add("contacts", "people", { name: "Ana Clair", company: "Acme", email: "ana@acme.example" });
    add("contacts", "people", { name: "Ana Souza", company: "Initech" });
    const tom = add("contacts", "people", { name: "Tom Reed", company: "Globex" });
    const followups = app("followups");
    const person = followups.collections.find((c) => c.id === "interactions")!.fields.find((f) => f.id === "person")! as never;

    assert.deepEqual(r.resolveReference(followups, person, "Tom Reed"), { id: tom.id });
    assert.deepEqual(r.resolveReference(followups, person, "tom"), { id: tom.id }, "one word of a name that is nobody else's");
    assert.deepEqual(r.resolveReference(followups, person, tom.id), { id: tom.id }, "an id is itself");
    assert.deepEqual(r.resolveReference(followups, person, "Zed"), { none: "Zed" });
    const two = r.resolveReference(followups, person, "Ana") as { several: string; titles: string[] };
    assert.equal(two.several, "Ana");
    assert.deepEqual([...two.titles].sort(), ["Ana Clair", "Ana Souza"]);
    assert.ok("id" in r.resolveReference(followups, person, "Ana Clair"), "the whole name is one of them");
  });

  test("a row is not written for a name that did not resolve", () => {
    const followups = app("followups");
    const checked = r.checkValues(followups, "interactions", { person: "Ana", summary: "The quote" }, { whole: true, now: NOW });
    assert.equal(checked.unresolved.length, 1);
    assert.equal(checked.unresolved[0]!.field, "person");
    assert.equal("person" in checked.data, false);
  });
});

describe("what a view shows is worked out, not stored", () => {
  test("the interpreter does sums on days and runs nothing else", () => {
    const none = () => undefined;
    assert.equal(computeValue("days('2026-11-01', '2026-11-28')", none), 27);
    assert.equal(computeValue("days('2026-11-28', '2026-11-01')", none), -27);
    // Across a clock change the answer is still whole days.
    assert.equal(computeValue("days('2026-03-07', '2026-03-09')", none), 2);
    assert.equal(computeValue("days('2026-10-31', '2026-11-02')", none), 2);
    for (const not of ["process.exit(1)", `constructor.constructor("return 1")()`, "require('fs')", "1 +", "a = 1"]) {
      assert.throws(() => parseExpr(not), Error, not);
      assert.equal(computeValue(not, none), null, not);
    }
  });

  test("who has gone quiet, and what is due, on a fixed day", () => {
    const followups = app("followups");
    add("contacts", "people", { name: "Nina Never" });
    add("followups", "interactions", { person: "Tom Reed", date: "2026-10-01", kind: "call", summary: "Pricing" });
    add("followups", "interactions", { person: "Ana Clair", date: "2026-11-25", summary: "The quote", follow_up_on: "2026-11-27" });
    add("followups", "interactions", { person: "Ana Souza", date: "2026-11-20", summary: "Later", follow_up_on: "2026-12-05" });
    add("followups", "interactions", { person: "Ana Souza", date: "2026-11-21", summary: "Closed", follow_up_on: "2026-11-22", done: true });
    const view = (id: string) => followups.views.find((v) => v.id === id)!;

    const quiet = r.runQuery(followups, view("quiet"), {}, NOW);
    assert.deepEqual(quiet.rows.map((row) => row.title).sort(), ["Kept Person", "Nina Never", "Tom Reed"]);
    assert.equal(quiet.total, 3);
    const tom = quiet.rows.find((row) => row.title === "Tom Reed")!;
    assert.match(Object.values(tom.cells).join(" "), /2026-10-01|1 Oct|Oct(?:ober)? 1/, "the day they last spoke is shown, worked out");

    const due = r.runQuery(followups, view("due"), {}, NOW);
    assert.deepEqual(due.rows.map((row) => row.cells.person), ["Ana Clair"], "not the one that is done, not the one not due yet");

    // A row that points at a person shows the person, never the id.
    const recent = r.runQuery(followups, view("recent"), {}, NOW);
    assert.equal(recent.rows.every((row) => !/[0-9a-f]{8}-[0-9a-f]{4}/.test(Object.values(row.cells).join(" "))), true);
  });

  test("a date is shown with its weekday, and today is called today", () => {
    const followups = app("followups");
    const collection = followups.collections.find((c) => c.id === "interactions")!;
    const field = collection.fields.find((f) => f.id === "follow_up_on")!;
    assert.match(r.cellText(followups, field, "2026-11-27", NOW), /Fri/);
    assert.match(r.cellText(followups, field, "2026-11-28", NOW), /today/);
  });
});

describe("an app that only reads another's rows does not write them", () => {
  test("refused on the one path every write takes", () => {
    writeApp("mailbook", {
      id: "mailbook",
      name: "Mailbook",
      description: "Who wrote.",
      icon: "users",
      version: 1,
      uses: [{ module: "contacts", access: "read", reason: "to put a name to an address" }],
      collections: [{ id: "letters", label: "Letters", singular: "letter", plural: "letters", titleField: "subject", fields: [{ id: "subject", label: "Subject", type: "text", required: true }] }],
    });
    assert.deepEqual(m.loadApps().problems, []);
    const mailbook = app("mailbook");
    const tom = r.listRows(mailbook, "contacts.people").find((row) => row.data.name === "Tom Reed");
    assert.ok(tom, "it reads them");

    const created = r.createRow(mailbook, "contacts.people", { name: "Written Anyway" }, NOW);
    assert.equal(created.ok, false);
    assert.match((created as { reason: string }).reason, /only reads/);
    assert.equal(r.updateRow(mailbook, "contacts.people", tom.id, { company: "Changed" }, NOW).ok, false);
    assert.equal(r.deleteRow(mailbook, "contacts.people", tom.id, NOW).ok, false);
    // A form filled in for it does not get round the same check.
    const p = r.propose(mailbook, { ref: "contacts.people", recordId: null, values: { name: "By Form" }, sessionId: "s", request: null });
    assert.equal(r.settleProposal(mailbook, p.id, { save: { name: "By Form" } }, NOW).ok, false);

    const contacts = app("contacts");
    assert.equal(r.getRow(contacts, "people", tom.id)?.data.company, "Globex");
    assert.equal(r.listRows(contacts, "people").some((row) => /Written Anyway|By Form/.test(String(row.data.name))), false);
    // Its own rows it writes.
    assert.ok(r.createRow(mailbook, "letters", { subject: "Hello" }, NOW).ok);

    r.closeAppData("mailbook");
    assert.ok(m.removeApp("mailbook").ok);
  });
});

describe("the newest change can be taken back, and only the newest", () => {
  test("an addition, a change and a removal", () => {
    const contacts = app("contacts");
    const count = () => r.listRows(contacts, "people").length;
    const before = count();

    const added = r.createRow(contacts, "people", { name: "Undo Me" }, NOW);
    assert.ok(added.ok);
    assert.ok(r.undoLast(contacts, r.lastChange(contacts)!.seq).ok);
    assert.equal(count(), before);

    const kept = r.createRow(contacts, "people", { name: "Stays", company: "One" }, NOW);
    assert.ok(kept.ok);
    const older = r.lastChange(contacts)!.seq;
    assert.ok(r.updateRow(contacts, "people", kept.row.id, { company: "Two" }, NOW).ok);
    assert.equal(r.undoLast(contacts, older).ok, false, "an older change is not the one to take back");
    assert.equal(r.getRow(contacts, "people", kept.row.id)?.data.company, "Two");
    assert.ok(r.undoLast(contacts, r.lastChange(contacts)!.seq).ok);
    assert.equal(r.getRow(contacts, "people", kept.row.id)?.data.company, "One");

    assert.ok(r.deleteRow(contacts, "people", kept.row.id, NOW).ok);
    assert.equal(r.getRow(contacts, "people", kept.row.id), null);
    assert.ok(r.undoLast(contacts, r.lastChange(contacts)!.seq).ok);
    assert.equal(r.getRow(contacts, "people", kept.row.id)?.data.name, "Stays");
    assert.ok(r.deleteRow(contacts, "people", kept.row.id, NOW).ok);
  });
});

describe("a filled form is saved once", () => {
  test("pressed twice, the second is refused and there is one row", () => {
    const contacts = app("contacts");
    const before = r.listRows(contacts, "people").length;
    const p = r.propose(contacts, { ref: "people", recordId: null, values: { name: "Once Only" }, sessionId: "s1", request: "add Once Only" });
    assert.equal(r.listRows(contacts, "people").length, before, "filling a form writes no row");
    assert.deepEqual(r.pendingProposals(contacts).map((q) => q.id), [p.id]);

    const first = r.settleProposal(contacts, p.id, { save: { name: "Once Only", company: "Edited On The Card" } }, NOW);
    assert.ok(first.ok);
    assert.equal(first.row?.data.company, "Edited On The Card", "what is saved is what the person was shown and changed");
    const second = r.settleProposal(contacts, p.id, { save: { name: "Once Only" } }, NOW);
    assert.deepEqual([second.ok, (second as { code: string }).code], [false, "settled"]);
    assert.equal(r.listRows(contacts, "people").length, before + 1);
    assert.deepEqual(r.pendingProposals(contacts), []);
    r.deleteRow(contacts, "people", first.row!.id, NOW);
  });

  test("discarded is settled too, and a form that cannot be saved stays open", () => {
    const contacts = app("contacts");
    const dropped = r.propose(contacts, { ref: "people", recordId: null, values: { name: "Never" }, sessionId: "s1", request: null });
    assert.ok(r.settleProposal(contacts, dropped.id, { discard: true }).ok);
    assert.equal((r.settleProposal(contacts, dropped.id, { save: { name: "Never" } }, NOW) as { code: string }).code, "settled");

    const empty = r.propose(contacts, { ref: "people", recordId: null, values: {}, sessionId: "s1", request: null });
    assert.equal((r.settleProposal(contacts, empty.id, { save: {} }, NOW) as { code: string }).code, "invalid");
    assert.equal(r.getProposal(contacts, empty.id)?.status, "pending");
    assert.equal((r.settleProposal(contacts, "no-such-form", { discard: true }) as { code: string }).code, "not_found");
    r.settleProposal(contacts, empty.id, { discard: true });
  });
});

describe("the index across apps is derived, and catches up", () => {
  const titles = (text: string, appId = "followups") => x.namedIn(text, app(appId)).map((n) => [n.title, n.whole]);

  test("a name in a message is found among what the app can see", () => {
    assert.deepEqual(titles("I talked to Tom today about Ana Clair").sort(), [["Ana Clair", true], ["Tom Reed", false]]);
    assert.deepEqual(titles("what did ana clair say?"), [["Ana Clair", true]], "a whole name, however it is typed");
    assert.deepEqual(titles("tom thumb is a story"), [], "one word of a name counts only with its capital");
    // "Ana" alone is two people here: both are handed over, and which was
    // meant is the reference's question, not the index's.
    assert.deepEqual(titles("I spoke to Ana").map((t) => t[0]).sort(), ["Ana Clair", "Ana Souza"]);
  });

  test("nothing is read again when nothing changed", () => {
    x.syncIndex();
    assert.deepEqual(x.syncIndex(), []);
  });

  test("a row written is in the index on the next message", () => {
    const row = add("contacts", "people", { name: "Zofia Wren" });
    assert.deepEqual(x.syncIndex(), ["contacts"]);
    assert.deepEqual(titles("ask Zofia Wren"), [["Zofia Wren", true]]);
    r.deleteRow(app("contacts"), "people", row.id, NOW);
    assert.deepEqual(titles("ask Zofia Wren"), []);
  });

  test("a file changed by hand, under Enio", () => {
    x.syncIndex();
    r.closeAppData("contacts");
    const file = r.dataFile("contacts");
    assert.ok(file);
    const db = new Database(file);
    const tom = db.prepare("SELECT id, data FROM records WHERE json_extract(data, '$.name') = 'Tom Reed'").get() as { id: string; data: string };
    db.prepare("UPDATE records SET data = ? WHERE id = ?").run(JSON.stringify({ ...JSON.parse(tom.data), name: "Thomas Reed" }), tom.id);
    db.close();
    assert.deepEqual(x.syncIndex(), ["contacts"]);
    assert.deepEqual(titles("call Thomas Reed"), [["Thomas Reed", true]]);
    assert.deepEqual(titles("call Tom"), [], "the name it used to have is nobody now");
    assert.ok(r.updateRow(app("contacts"), "people", tom.id, { name: "Tom Reed" }, NOW).ok);
  });

  test("a folder copied in by hand, and one deleted by hand", () => {
    // Somebody's app, with its rows, dropped into the apps folder.
    const from = join(scratch, "elsewhere", "books");
    mkdirSync(from, { recursive: true });
    writeFileSync(join(from, "app.json"), JSON.stringify(book()));
    const dir = join(apps, "books");
    cpSync(from, dir, { recursive: true });
    m.forgetLoadedApps();
    assert.ok(r.createRow(app("books"), "books", { title: "Solaris" }, NOW).ok);
    r.closeAppData("books");
    x.closeIndex();
    rmSync(join(apps, "index.db"), { force: true });
    for (const f of readdirSync(apps)) if (f.startsWith("index.db")) rmSync(join(apps, f), { force: true });

    // The index was thrown away entirely: it comes back from the folders.
    assert.deepEqual(x.syncIndex().sort(), ["books", "contacts", "followups"]);
    assert.deepEqual(titles("have I read Solaris?", "books"), [["Solaris", true]]);
    assert.deepEqual(titles("what did Ana Clair say?"), [["Ana Clair", true]]);

    r.closeAppData("books");
    rmSync(dir, { recursive: true, force: true });
    m.forgetLoadedApps();
    assert.equal(m.appById("books"), null);
    assert.deepEqual(x.syncIndex(), ["books"], "its titles go with it");
    assert.deepEqual(x.syncIndex(), []);
  });
});
