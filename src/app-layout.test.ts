import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * How a person arranged an app's window (apps/layout.ts): the columns of a
 * view, what a narrow list says under a row, and the order of a row's page.
 *
 * What breaks quietly: a column the person dragged away going out of what
 * the MODEL reads of the view, so an answer loses a field because a window
 * was tidied; a layout written before the app changed pointing a table at
 * a field that is gone, or refusing to load; a needed field put out of
 * sight, on a form that then asks for it; a view arranged down to no
 * column at all; a layout that names another app's view being kept; a key
 * like "constructor" read off a plain object; and the file taking part in
 * whether the app can be changed.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-app-layout-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BASE_URL = "http://127.0.0.1:9/v1";
process.env.ENIO_BUILTIN_APPS = join(scratch, "no-apps");
delete process.env.ENIO_APPS_DIR;
for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"]) delete process.env[name];
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });

const m = await import("./apps/manifest.js");
const r = await import("./apps/records.js");
const x = await import("./apps/cross-index.js");
const l = await import("./apps/layout.js");
const t = await import("./tools/records.js");
const { handle } = await import("./routes/apps-routes.js");

const NOW = new Date(2026, 11, 9, 14, 30);

type AppDef = Record<string, unknown> & { collections: Array<Record<string, unknown> & { fields: Array<Record<string, unknown>> }> };
const reading = (): AppDef => ({
  id: "reading",
  name: "Reading",
  description: "What I read.",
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
        { id: "shelf_id", label: "Shelf ID", type: "text" },
        { id: "pages", label: "Pages", type: "number" },
        { id: "started", label: "Started", type: "date" },
        { id: "notes", label: "Notes", type: "longText" },
        { id: "inner", label: "Inner", type: "text", hidden: true },
      ],
    },
    { id: "friends", label: "Friends", singular: "friend", plural: "friends", titleField: "name", fields: [{ id: "name", label: "Name", type: "text", required: true }] },
  ],
  views: [
    { id: "all_books", label: "All books", collection: "books", orderBy: { field: "title", direction: "asc" } },
    {
      id: "long_books",
      label: "Long books",
      collection: "books",
      columns: ["title", "pages"],
      computed: [{ id: "thick", label: "Thick", expr: "record.pages > 500" }],
      orderBy: { field: "pages", direction: "desc" },
    },
  ],
});

function write(def: AppDef): void {
  const dir = join(m.appsDir(), String(def.id));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "app.json"), JSON.stringify(def));
  m.forgetLoadedApps();
  assert.deepEqual(m.loadApps().problems, []);
}
const app = () => m.appById("reading")!;
const view = (id: string) => app().views.find((v) => v.id === id)!;
const file = () => join(app().dir, "layout.json");
function add(values: Record<string, unknown>) {
  const checked = r.checkValues(app(), "books", values, { whole: true, now: NOW });
  assert.deepEqual([checked.problems, checked.unresolved], [[], []]);
  const written = r.createRow(app(), "books", checked.data, NOW);
  assert.ok(written.ok);
  return written.row;
}

let server: Server;
let base = "";
before(async () => {
  write(reading());
  add({ title: "Dune", shelf_id: "A-12", pages: 612, started: "2026-11-02", notes: "A desert." });
  add({ title: "Emma", shelf_id: "B-03", pages: 474 });
  add({ title: "Ulysses", shelf_id: "A-01", pages: 730, notes: "Long." });
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (!(await handle(req, res, url, { rebuildRegistry: async () => {} }))) {
      res.writeHead(418);
      res.end("not owned");
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
after(() => {
  server.close();
  t.setRecordScope(null);
  r.closeAppData();
  x.closeIndex();
  rmSync(scratch, { recursive: true, force: true });
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (method: string, path: string, body?: unknown, raw?: string): Promise<{ status: number; json: any }> => {
  const res = await fetch(`${base}${path}`, { method, headers: { "Content-Type": "application/json" }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const clear = () => l.writeLayout(app(), {});

describe("a layout is fitted to the app as it is", () => {
  test("only what the app has, once each, under the caps", () => {
    const fitted = l.fitLayout(app(), {
      v: 7,
      views: {
        all_books: { columns: ["pages", "title", "pages", "nope", 4, "inner"], list: ["shelf_id", "gone"] },
        long_books: { columns: ["thick", "title"] },
        somebody_elses: { columns: ["title"] },
      },
      pages: {
        books: { order: ["notes", "title", "ghost", "notes"], hidden: ["shelf_id", "title", "ghost"] },
        elsewhere: { order: ["x"], hidden: [] },
      },
    });
    assert.deepEqual(fitted, {
      v: 1,
      views: { all_books: { columns: ["pages", "title"], list: ["shelf_id"] }, long_books: { columns: ["thick", "title"] } },
      // Title is needed: a new book cannot be saved without it, so it is
      // not put out of the way.
      pages: { books: { order: ["notes", "title"], hidden: ["shelf_id"] } },
    });
  });

  test("a view left with no column has its own again, and a list of none is kept", () => {
    assert.deepEqual(l.fitLayout(app(), { views: { all_books: { columns: [] } } }).views, {});
    assert.deepEqual(l.fitLayout(app(), { views: { all_books: { columns: ["gone"] } } }).views, {});
    assert.deepEqual(l.fitLayout(app(), { views: { all_books: { list: [] } } }).views, { all_books: { list: [] } }, "nothing under the name is something a person can pick");
  });

  test("what was sent is whatever was sent", () => {
    for (const sent of [null, undefined, 3, "x", [], { views: [] }, { views: { all_books: "x" } }, { views: { all_books: { columns: "title" } } }, { pages: { books: [] } }]) {
      assert.deepEqual(l.fitLayout(app(), sent), { v: 1, views: {}, pages: {} }, JSON.stringify(sent));
    }
    // A name every plain object answers to is not a view of anybody's.
    assert.deepEqual(l.fitLayout(app(), JSON.parse('{"views":{"constructor":{"columns":["title"]},"__proto__":{"columns":["title"]}}}')).views, {});
  });

  test("more columns than fit: the first are kept", () => {
    const eight = ["title", "shelf_id", "pages", "started", "notes"];
    assert.equal(l.fitLayout(app(), { views: { all_books: { columns: eight } } }).views.all_books!.columns!.length, 5);
    assert.equal(l.LAYOUT_CAPS.columns, 8);
    assert.deepEqual(l.fitLayout(app(), { views: { all_books: { list: eight } } }).views.all_books!.list, eight.slice(0, 4));
  });
});

describe("kept beside the app, whole or not at all", () => {
  test("written, read back, and gone when it arranges nothing", () => {
    clear();
    assert.equal(existsSync(file()), false);
    const kept = l.writeLayout(app(), { views: { all_books: { columns: ["pages", "title"] } }, pages: { books: { order: ["notes"], hidden: ["shelf_id"] } } });
    assert.deepEqual(l.readLayout(app()), kept);
    assert.deepEqual(JSON.parse(readFileSync(file(), "utf8")), kept);
    assert.deepEqual(readdirSync(app().dir).filter((name) => name.includes("writing")), [], "nothing is left beside it");
    clear();
    assert.equal(existsSync(file()), false, "Reset is no file");
  });

  test("a file that cannot be read is no layout, and the window is drawn as declared", () => {
    writeFileSync(file(), "{ not json");
    assert.deepEqual(l.readLayout(app()), { v: 1, views: {}, pages: {} });
    assert.deepEqual(l.arrangedTable(app(), view("all_books"), {}, NOW).table, r.runQuery(app(), view("all_books"), {}, NOW));
    clear();
  });
});

describe("a view drawn under the columns a person arranged", () => {
  test("with nothing arranged it is the view as declared, to the byte", () => {
    clear();
    for (const id of ["all_books", "long_books"]) {
      const drawn = l.arrangedTable(app(), view(id), {}, NOW);
      assert.deepEqual(drawn.table, r.runQuery(app(), view(id), {}, NOW), id);
      assert.deepEqual([drawn.list, drawn.arranged], [null, false]);
    }
    assert.deepEqual(l.arrangedTable(app(), view("long_books"), {}, NOW).choices.map((c) => c.id), ["title", "shelf_id", "pages", "started", "notes", "thick"], "a field no window is shown is not a choice");
  });

  test("the columns are the person's, in their order; the rows and their order are the view's", () => {
    l.writeLayout(app(), { views: { long_books: { columns: ["thick", "shelf_id", "title"] } } });
    const drawn = l.arrangedTable(app(), view("long_books"), {}, NOW);
    assert.deepEqual(drawn.table.columns.map((c) => [c.id, c.label]), [["thick", "Thick"], ["shelf_id", "Shelf ID"], ["title", "Title"]]);
    assert.deepEqual(drawn.table.rows.map((row) => row.title), ["Ulysses", "Dune", "Emma"], "still by pages, most first");
    assert.deepEqual(drawn.table.rows[0]!.cells, { thick: "yes", shelf_id: "A-01", title: "Ulysses" });
    assert.equal(drawn.arranged, true);
    // A search is the view's too.
    assert.deepEqual(l.arrangedTable(app(), view("long_books"), { search: "desert" }, NOW).table.rows.map((row) => row.title), ["Dune"]);
    clear();
  });

  test("what the narrow list names is worked out for it, and is not a column of the table", () => {
    l.writeLayout(app(), { views: { all_books: { columns: ["title", "pages"], list: ["shelf_id", "pages"] } } });
    const drawn = l.arrangedTable(app(), view("all_books"), {}, NOW);
    assert.deepEqual(drawn.table.columns.map((c) => c.id), ["title", "pages"]);
    assert.deepEqual(drawn.list, ["shelf_id", "pages"]);
    assert.equal(drawn.table.rows.find((row) => row.title === "Dune")!.cells.shelf_id, "A-12");
    // The list alone, over the view's own columns.
    l.writeLayout(app(), { views: { all_books: { list: ["notes"] } } });
    const listed = l.arrangedTable(app(), view("all_books"), {}, NOW);
    assert.deepEqual(listed.table.columns, r.runQuery(app(), view("all_books"), {}, NOW).columns);
    assert.deepEqual([listed.list, listed.arranged], [["notes"], false]);
    assert.equal(listed.table.rows.find((row) => row.title === "Dune")!.cells.notes, "A desert.");
    clear();
  });
});

describe("what the model reads of a view does not move", () => {
  const shown = async (id: string): Promise<string> => {
    t.setRecordScope({ app: app(), sessionId: "s-layout", request: null, open: null });
    const out = await t.buildRecordTools().find((tool) => tool.name === "show_view")!.run({ view: id });
    t.setRecordScope(null);
    return typeof out === "string" ? out : (out as { text: string }).text;
  };
  test("show_view and find_records answer the same with a layout and without", async () => {
    clear();
    const find = async (): Promise<string> => {
      t.setRecordScope({ app: app(), sessionId: "s-layout", request: null, open: null });
      const out = await t.buildRecordTools().find((tool) => tool.name === "find_records")!.run({ collection: "books", search: "dune" });
      t.setRecordScope(null);
      return typeof out === "string" ? out : (out as { text: string }).text;
    };
    const before = [await shown("all_books"), await shown("long_books"), await find()];
    assert.match(before[0]!, /Pages: 612/);
    l.writeLayout(app(), {
      views: { all_books: { columns: ["shelf_id"], list: [] }, long_books: { columns: ["notes"] } },
      pages: { books: { order: ["notes"], hidden: ["pages", "shelf_id", "started", "notes"] } },
    });
    assert.deepEqual([await shown("all_books"), await shown("long_books"), await find()], before);
    assert.equal(t.describeApp(app(), NOW).includes("layout"), false);
    clear();
  });
});

describe("the app changes under a layout", () => {
  test("a field that left is passed over, and the rest of what was arranged stands", () => {
    l.writeLayout(app(), { views: { all_books: { columns: ["shelf_id", "pages", "title"], list: ["shelf_id"] } }, pages: { books: { order: ["shelf_id", "notes"], hidden: ["shelf_id", "pages"] } } });
    const without = reading();
    without.collections[0]!.fields = without.collections[0]!.fields.filter((f) => f.id !== "shelf_id");
    without.collections[0]!.fields.push({ id: "rating", label: "Rating", type: "number" });
    write(without);
    assert.deepEqual(l.readLayout(app()), { v: 1, views: { all_books: { columns: ["pages", "title"], list: [] } }, pages: { books: { order: ["notes"], hidden: ["pages"] } } });
    assert.deepEqual(l.arrangedTable(app(), view("all_books"), {}, NOW).table.columns.map((c) => c.id), ["pages", "title"]);
    // The file is as the person left it: put back, the field is where it was.
    assert.deepEqual(JSON.parse(readFileSync(file(), "utf8")).views.all_books.columns, ["shelf_id", "pages", "title"]);
    write(reading());
    assert.deepEqual(l.readLayout(app()).views.all_books, { columns: ["shelf_id", "pages", "title"], list: ["shelf_id"] });
    clear();
  });

  test("a view that left takes its arrangement with it, and nothing fails", () => {
    l.writeLayout(app(), { views: { long_books: { columns: ["thick"] } } });
    const without = reading();
    (without.views as unknown[]).pop();
    write(without);
    assert.deepEqual(l.readLayout(app()).views, {});
    write(reading());
    clear();
  });
});

describe("over the routes", () => {
  test("the app says how it is arranged, and a press keeps what was sent, fitted", async () => {
    clear();
    assert.deepEqual((await call("GET", "/apps/reading")).json.app.layout, { v: 1, views: {}, pages: {} });
    const put = await call("PUT", "/apps/reading/layout", { layout: { views: { all_books: { columns: ["pages", "nope", "title"] } }, pages: { books: { order: [], hidden: ["title", "notes"] } } } });
    assert.equal(put.status, 200);
    const kept = { v: 1, views: { all_books: { columns: ["pages", "title"] } }, pages: { books: { order: [], hidden: ["notes"] } } };
    assert.deepEqual(put.json.layout, kept, "answered as kept: what was passed over is not in it");
    assert.deepEqual((await call("GET", "/apps/reading/layout")).json.layout, kept);
    assert.deepEqual((await call("GET", "/apps/reading")).json.app.layout, kept);

    const drawn = (await call("GET", "/apps/reading/views/all_books")).json;
    assert.deepEqual(drawn.table.columns.map((c: { id: string }) => c.id), ["pages", "title"]);
    assert.deepEqual([drawn.list, drawn.arranged], [null, true]);
    assert.deepEqual(drawn.choices.map((c: { id: string }) => c.id), ["title", "shelf_id", "pages", "started", "notes"]);
    // A row is sent whole: the page is arranged by the window, from the
    // layout it was sent, and nothing is cut from what an edit posts back.
    const dune = drawn.table.rows.find((row: { title: string }) => row.title === "Dune");
    const row = (await call("GET", `/apps/reading/records/${dune.id}?collection=books`)).json.row;
    assert.deepEqual(Object.keys(row.values).sort(), ["notes", "pages", "shelf_id", "started", "title"]);
  });

  test("a body that cannot be read keeps nothing and changes nothing", async () => {
    const before = readFileSync(file(), "utf8");
    const bad = await call("PUT", "/apps/reading/layout", undefined, "{ not json");
    assert.equal(bad.status, 400);
    assert.equal(readFileSync(file(), "utf8"), before);
    assert.equal((await call("PUT", "/apps/nobody/layout", { layout: {} })).status, 404);
    assert.equal((await call("POST", "/apps/reading/layout", { layout: {} })).status, 418, "only read and kept whole");
  });

  test("sent with nothing in it, the arrangement is gone", async () => {
    const reset = await call("PUT", "/apps/reading/layout", { layout: {} });
    assert.deepEqual(reset.json.layout, { v: 1, views: {}, pages: {} });
    assert.equal(existsSync(file()), false);
    assert.equal((await call("GET", "/apps/reading/views/all_books")).json.arranged, false);
  });
});

// The window's half. It is plain JavaScript the bundle is built from, and
// it decides what is drawn before the agent answers, so a mistake here is
// a table that shows one thing and keeps another.
const LIB = "../desktop/renderer/src/lib/app-layout.js";
const w = (await import(LIB)) as {
  LAYOUT_CAPS: { columns: number; list: number };
  emptyLayout(): unknown;
  moved<T>(list: T[], from: number, to: number): T[];
  withView(layout: unknown, view: string, patch: Record<string, unknown>): { views: Record<string, unknown>; pages: Record<string, unknown> };
  withPage(layout: unknown, ref: string, page: { order: string[]; hidden: string[] }): { views: Record<string, unknown>; pages: Record<string, unknown> };
  withoutView(layout: unknown, view: string, ref: string): unknown;
  isArranged(layout: unknown, view: string, ref: string): boolean;
  pageFields(fields: { id: string; required?: boolean }[], page: unknown): { shown: { id: string }[]; tucked: { id: string }[] };
  listColumns(table: unknown): { id: string }[];
};

describe("the window's own arithmetic on a layout", () => {
  test("the window and the agent agree on how many", () => {
    assert.deepEqual(w.LAYOUT_CAPS, l.LAYOUT_CAPS);
  });

  test("a move puts one item where another is, and a drop that lands nowhere moves nothing", () => {
    const list = ["a", "b", "c", "d"];
    assert.deepEqual(w.moved(list, 3, 1), ["a", "d", "b", "c"]);
    assert.deepEqual(w.moved(list, 0, 2), ["b", "c", "a", "d"]);
    for (const [from, to] of [[1, 1], [-1, 2], [2, 9], [9, 0]] as [number, number][]) assert.equal(w.moved(list, from, to), list);
    assert.deepEqual(list, ["a", "b", "c", "d"], "the list on screen is not the one changed");
  });

  test("what is set is a new layout, and a key set to nothing is taken away", () => {
    const start = { v: 1, views: { all_books: { columns: ["title"] } }, pages: {} };
    const listed = w.withView(start, "all_books", { list: ["pages"] });
    assert.deepEqual(listed.views, { all_books: { columns: ["title"], list: ["pages"] } });
    assert.deepEqual(start.views, { all_books: { columns: ["title"] } }, "what was given is as it was");
    const bare = w.withView(w.withView(listed, "all_books", { list: undefined }), "all_books", { columns: undefined });
    assert.deepEqual(bare.views, {}, "a view with nothing arranged is not in it");
    // An empty list is a choice (nothing under the name), not the absence of one.
    assert.deepEqual(w.withView(start, "all_books", { list: [] }).views.all_books, { columns: ["title"], list: [] });
    assert.deepEqual(w.withView(null, "all_books", { columns: ["title"] }), { v: 1, views: { all_books: { columns: ["title"] } }, pages: {} });
  });

  test("a page that orders nothing and hides nothing is not kept, and Reset takes the view and its page", () => {
    const paged = w.withPage(null, "books", { order: ["notes"], hidden: ["pages"] });
    assert.deepEqual(paged.pages, { books: { order: ["notes"], hidden: ["pages"] } });
    assert.deepEqual(w.withPage(paged, "books", { order: [], hidden: [] }).pages, {});
    const both = w.withView(paged, "all_books", { columns: ["title"] });
    assert.equal(w.isArranged(both, "all_books", "books"), true);
    assert.equal(w.isArranged(paged, "long_books", "books"), true, "the page is of the thing: every view of it is arranged");
    assert.deepEqual(w.withoutView(both, "all_books", "books"), w.emptyLayout());
    assert.equal(w.isArranged(w.emptyLayout(), "all_books", "books"), false);
    assert.equal(w.isArranged(null, "all_books", "books"), false);
  });

  test("a row's page is the person's order, then the app's, and a needed field is never out of the way", () => {
    const fields = [{ id: "title", required: true }, { id: "shelf_id" }, { id: "author" }, { id: "pages" }, { id: "notes" }];
    const ids = (page: unknown) => { const p = w.pageFields(fields, page); return [p.shown.map((f) => f.id), p.tucked.map((f) => f.id)]; };
    assert.deepEqual(ids(null), [["title", "shelf_id", "author", "pages", "notes"], []]);
    assert.deepEqual(ids({ order: ["notes", "title"], hidden: ["shelf_id", "title"] }), [["notes", "title", "author", "pages"], ["shelf_id"]]);
    // A field the app gained since the page was ordered is at the end, shown.
    assert.deepEqual(ids({ order: ["pages", "author", "shelf_id", "title"], hidden: [] })[0], ["pages", "author", "shelf_id", "title", "notes"]);
    // An id the app no longer has orders nothing.
    assert.deepEqual(ids({ order: ["gone", "notes"], hidden: ["gone"] }), [["notes", "title", "shelf_id", "author", "pages"], []]);
  });

  test("under a row's name: what was ticked, or every column after the first", () => {
    const columns = [{ id: "title", label: "Title" }, { id: "author", label: "Author" }, { id: "pages", label: "Pages" }];
    const choices = [...columns, { id: "shelf_id", label: "Shelf ID" }];
    const ids = (table: unknown) => w.listColumns(table).map((c) => c.id);
    assert.deepEqual(ids({ columns, choices, list: null }), ["author", "pages"]);
    assert.deepEqual(ids({ columns, choices, list: ["shelf_id", "nope", "pages"] }), ["shelf_id", "pages"], "found among everything the view can show");
    assert.deepEqual(ids({ columns, choices, list: [] }), [], "nothing ticked is nothing under the name");
    assert.deepEqual(ids(null), []);
  });
});

/**
 * What a view is drawn as: a table, a list, cards or a board. The window's
 * again, kept in the same file, and held to the same things: the app does
 * not say it and the model is not shown it.
 *
 * What breaks quietly: a board kept with nothing to be grouped by, which
 * is a view with no column to put a row under; a kind this Enio does not
 * draw kept as if it did; a board whose field was removed refusing to
 * load, or forgetting itself so that Put back does not bring it back; the
 * field a board goes by turning up as a column nobody asked for; a kind
 * picked in the window changing what `show_view` hands the keeper; a row
 * that holds no option falling off the board; and the two lists of kinds,
 * the agent's and the window's, drifting apart.
 */
const withStatus = (): AppDef => {
  const def = reading();
  def.collections[0]!.fields.push(
    {
      id: "status",
      label: "Status",
      type: "select",
      options: [
        { value: "reading", label: "Reading" },
        { value: "done", label: "Done" },
        { value: "dropped", label: "Dropped" },
      ],
    },
    { id: "format", label: "Format", type: "select", options: [{ value: "paper", label: "Paper" }, { value: "audio", label: "Audio" }] },
    { id: "moods", label: "Moods", type: "multiSelect", options: [{ value: "calm", label: "Calm" }] },
    { id: "secret", label: "Secret", type: "select", hidden: true, options: [{ value: "a", label: "A" }] },
  );
  return def;
};

describe("what a view is drawn as", () => {
  const idOf = (title: string): string => r.runQuery(app(), view("all_books"), {}, NOW).rows.find((row) => row.title === title)!.id;
  before(() => {
    write(withStatus());
    assert.ok(r.updateRow(app(), "books", idOf("Dune"), { status: "done" }, NOW).ok);
    assert.ok(r.updateRow(app(), "books", idOf("Emma"), { status: "reading", format: "audio" }, NOW).ok);
    clear();
  });
  after(() => {
    clear();
    write(reading());
  });

  test("the kinds are a closed list, and a table is the one with nothing kept", () => {
    assert.deepEqual([...l.VIEW_KINDS], ["table", "list", "cards", "board"]);
    const fitted = l.fitLayout(app(), {
      views: {
        all_books: { as: "list", by: "status" },
        long_books: { as: "cards" },
      },
    });
    assert.deepEqual(fitted.views, { all_books: { as: "list" }, long_books: { as: "cards" } }, "a kind alone is an arrangement, and only a board goes by a field");
    for (const as of ["table", "gallery", "Board", "", 3, null, ["board"], { board: true }, "constructor"]) {
      assert.deepEqual(l.fitLayout(app(), { views: { all_books: { as, by: "status" } } }).views, {}, `${JSON.stringify(as)} is not a kind to keep`);
    }
  });

  test("a board is kept only with a choice field to go by", () => {
    assert.deepEqual(l.fitLayout(app(), { views: { all_books: { as: "board", by: "status" } } }).views, { all_books: { as: "board", by: "status" } });
    assert.deepEqual(
      l.boardChoices(app(), view("all_books")).map((f) => [f.id, f.options]),
      [
        ["status", ["Reading", "Done", "Dropped"]],
        ["format", ["Paper", "Audio"]],
      ],
      "one choice of one: not a number, not a choice of many, not a field no window is shown",
    );
    // Each of these is a board with no column to put a row under.
    for (const by of [undefined, "pages", "title", "moods", "secret", "nope", "name", 4, ["status"], "constructor"]) {
      assert.deepEqual(l.fitLayout(app(), { views: { all_books: { as: "board", by } } }).views, {}, `${JSON.stringify(by)} is nothing to group by`);
    }
    // What else was arranged for the view stands: the kind is passed over alone.
    assert.deepEqual(l.fitLayout(app(), { views: { all_books: { as: "board", by: "pages", columns: ["pages", "title"] } } }).views, { all_books: { columns: ["pages", "title"] } });
  });

  test("as declared, a view is a table and says what a board could go by", () => {
    const plain = l.arrangedTable(app(), view("all_books"), {}, NOW);
    assert.deepEqual([plain.as, plain.board, plain.arranged], ["table", null, false]);
    assert.deepEqual(plain.groups.map((g) => g.id), ["status", "format"]);
    assert.deepEqual(plain.table, r.runQuery(app(), view("all_books"), {}, NOW));
    // Friends have no choice field: nothing to offer, and nothing fails.
    const friends = { ...view("all_books"), id: "all_books", collection: "friends", columns: [], computed: [] };
    assert.deepEqual(l.boardChoices(app(), friends), []);
  });

  test("a list and cards are the same rows under the same columns", () => {
    const plain = r.runQuery(app(), view("long_books"), {}, NOW);
    for (const as of ["list", "cards"] as const) {
      l.writeLayout(app(), { views: { long_books: { as } } });
      const drawn = l.arrangedTable(app(), view("long_books"), {}, NOW);
      assert.deepEqual([drawn.as, drawn.board, drawn.arranged], [as, null, false], "a kind is not an arrangement of the columns");
      assert.deepEqual(drawn.table, plain);
    }
    clear();
  });

  test("a board holds the cell it goes by in every row, and it is not a column", () => {
    l.writeLayout(app(), { views: { long_books: { as: "board", by: "status" } } });
    const drawn = l.arrangedTable(app(), view("long_books"), {}, NOW);
    assert.equal(drawn.as, "board");
    assert.deepEqual(drawn.board, { id: "status", label: "Status", options: ["Reading", "Done", "Dropped"] });
    assert.deepEqual(drawn.table.columns, r.runQuery(app(), view("long_books"), {}, NOW).columns, "the view's own columns, and not the field it is grouped by");
    assert.deepEqual(drawn.table.columns.map((c) => c.id), ["title", "pages"]);
    // In the view's order (pages, most first), each with what it holds.
    assert.deepEqual(drawn.table.rows.map((row) => [row.title, row.cells.status ?? ""]), [["Ulysses", ""], ["Dune", "Done"], ["Emma", "Reading"]]);
    // Grouped by a field that is also a column, it is a column once.
    l.writeLayout(app(), { views: { long_books: { as: "board", by: "status", columns: ["status", "title"], list: ["status", "pages"] } } });
    const both = l.arrangedTable(app(), view("long_books"), {}, NOW);
    assert.deepEqual(both.table.columns.map((c) => c.id), ["status", "title"]);
    assert.deepEqual(Object.keys(both.table.rows[0]!.cells).sort(), ["pages", "status", "title"]);
    clear();
  });

  test("the field a board goes by leaves: the view is a table, and a board again when it is back", () => {
    l.writeLayout(app(), { views: { all_books: { as: "board", by: "status", list: ["pages"] } } });
    const kept = readFileSync(file(), "utf8");
    write(reading());
    assert.deepEqual(l.readLayout(app()).views, { all_books: { list: ["pages"] } }, "the kind goes with the field; the rest stands");
    const drawn = l.arrangedTable(app(), view("all_books"), {}, NOW);
    assert.deepEqual([drawn.as, drawn.board, drawn.groups], ["table", null, []]);
    assert.equal(readFileSync(file(), "utf8"), kept, "the file is as the person left it");
    write(withStatus());
    assert.deepEqual(l.readLayout(app()).views.all_books, { list: ["pages"], as: "board", by: "status" });
    assert.equal(l.arrangedTable(app(), view("all_books"), {}, NOW).as, "board");
    clear();
  });

  test("what the model reads of a view is the same under every kind", async () => {
    const read = async (name: string, args: Record<string, unknown>): Promise<string> => {
      t.setRecordScope({ app: app(), sessionId: "s-kinds", request: null, open: null });
      const out = await t.buildRecordTools().find((tool) => tool.name === name)!.run(args);
      t.setRecordScope(null);
      return typeof out === "string" ? out : (out as { text: string }).text;
    };
    const all = async () => [await read("show_view", { view: "all_books" }), await read("show_view", { view: "long_books" }), await read("find_records", { collection: "books", search: "dune" }), t.describeApp(app(), NOW)];
    clear();
    const before = await all();
    assert.match(before[0]!, /Dune/);
    for (const mine of [{ as: "list" }, { as: "cards" }, { as: "board", by: "status" }, { as: "board", by: "format", columns: ["notes"], list: [] }]) {
      l.writeLayout(app(), { views: { all_books: mine, long_books: mine } });
      assert.deepEqual(await all(), before, `drawn as ${mine.as}`);
    }
    // And the app is declared as it was: a kind is not written into it.
    assert.deepEqual([...new Set(app().views.map((v) => v.type))], ["table"]);
    assert.equal(readFileSync(join(app().dir, "app.json"), "utf8").includes("board"), false);
    clear();
  });

  test("the route says the kind, what a board goes by and what it could", async () => {
    clear();
    const plain = (await call("GET", "/apps/reading/views/all_books")).json;
    assert.deepEqual([plain.as, plain.board, plain.groups.map((g: { id: string }) => g.id)], ["table", null, ["status", "format"]]);
    const put = await call("PUT", "/apps/reading/layout", { layout: { views: { all_books: { as: "board", by: "format" }, long_books: { as: "board", by: "pages" } } } });
    assert.deepEqual(put.json.layout.views, { all_books: { as: "board", by: "format" } }, "answered as kept: a board with nothing to go by is not in it");
    const drawn = (await call("GET", "/apps/reading/views/all_books")).json;
    assert.deepEqual([drawn.as, drawn.board], ["board", { id: "format", label: "Format", options: ["Paper", "Audio"] }]);
    assert.equal(drawn.table.rows.find((row: { title: string }) => row.title === "Emma").cells.format, "Audio");
    assert.equal((await call("GET", "/apps/reading/views/long_books")).json.as, "table");
    // A search narrows a board as it does a table.
    const found = (await call("GET", "/apps/reading/views/all_books?search=emma")).json;
    assert.deepEqual([found.as, found.table.rows.map((row: { title: string }) => row.title)], ["board", ["Emma"]]);
    clear();
  });
});

describe("the window's own reading of a kind", () => {
  const k = w as unknown as {
    VIEW_KINDS: string[];
    withView(layout: unknown, view: string, patch: Record<string, unknown>): { views: Record<string, unknown> };
    groupRows(table: unknown): Array<{ label: string; rows: Array<{ id: string }>; none: boolean }>;
  };
  const row = (id: string, status?: string) => ({ id, title: id, cells: { title: id, ...(status === undefined ? {} : { status }) } });
  const board = { id: "status", label: "Status", options: ["Reading", "Done", "Dropped"] };
  const said = (table: unknown) => k.groupRows(table).map((g) => [g.label, g.rows.map((x) => x.id), g.none]);

  test("the window and the agent know the same kinds", () => {
    assert.deepEqual(k.VIEW_KINDS, [...l.VIEW_KINDS]);
  });

  test("a kind is set and taken away like anything else about a view", () => {
    const boarded = k.withView(null, "all_books", { as: "board", by: "status" });
    assert.deepEqual(boarded.views, { all_books: { as: "board", by: "status" } });
    assert.deepEqual(k.withView(boarded, "all_books", { as: "cards", by: undefined }).views, { all_books: { as: "cards" } });
    assert.deepEqual(k.withView(boarded, "all_books", { as: undefined, by: undefined }).views, {}, "a table is no key at all");
    assert.equal(w.isArranged(boarded, "all_books", "books"), true, "so Reset is offered for a kind alone");
  });

  test("a column for each option in the app's order, an empty one still there", () => {
    const table = { board, rows: [row("d", "Done"), row("a", "Reading"), row("c", "Done"), row("b", "Reading")] };
    assert.deepEqual(said(table), [
      ["Reading", ["a", "b"], false],
      ["Done", ["d", "c"], false],
      ["Dropped", [], false],
    ]);
    assert.deepEqual(table.rows.map((x) => x.id), ["d", "a", "c", "b"], "the rows given are not the ones moved");
  });

  test("a row that holds none of the options is on the board, under a last column of its own", () => {
    const table = { board, rows: [row("blank"), row("d", "Done"), row("empty", ""), row("old", "Lent out"), row("lower", "done")] };
    assert.deepEqual(said(table), [
      ["Reading", [], false],
      ["Done", ["d"], false],
      ["Dropped", [], false],
      ["No Status", ["blank", "empty", "old", "lower"], true],
    ]);
    const counted = k.groupRows(table).reduce((n, g) => n + g.rows.length, 0);
    assert.equal(counted, table.rows.length, "every row is under exactly one column");
  });

  test("options keyed like a plain object's own names, the same label twice, and no board at all", () => {
    const odd = { id: "kind", label: "Kind", options: ["constructor", "toString", "constructor"] };
    const rows = [{ id: "x", title: "x", cells: { kind: "constructor" } }, { id: "y", title: "y", cells: { kind: "toString" } }, { id: "z", title: "z", cells: {} }];
    assert.deepEqual(said({ board: odd, rows }), [
      ["constructor", ["x"], false],
      ["toString", ["y"], false],
      ["No Kind", ["z"], true],
    ]);
    assert.deepEqual(k.groupRows({ rows }), []);
    assert.deepEqual(k.groupRows(null), []);
    assert.deepEqual(said({ board, rows: undefined }), [["Reading", [], false], ["Done", [], false], ["Dropped", [], false]]);
  });
});
