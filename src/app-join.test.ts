import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A change to an app that has rows, end to end, through everything that
 * was built apart: an app made through a draft and added, rows given to it
 * through the keeper's own tools and the Save route, a field taken out in
 * a working copy and approved through the route, and then what each
 * neighbour makes of the app as it now is.
 *
 * Each of those neighbours passes its own tests with the others stood in
 * for. What breaks is between them, and quietly: the keeper told of a
 * field the app no longer has, or handed its value; a form in a thread
 * read by a label nobody kept; a field put back under another id, with its
 * values left behind; an undo that comes back short of a field. So nothing
 * here is stood in for but the model, which is never asked: where the
 * labels a field used to have come from is whatever tools/records.ts reads
 * when nothing is set, which is the versions an app keeps of itself.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-app-join-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BASE_URL = "http://127.0.0.1:9/v1";
delete process.env.ENIO_BUILTIN_APPS;
delete process.env.ENIO_APPS_DIR;
for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"]) delete process.env[name];
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });

/** Where this file's own server listens. Anything else is a model, and no
 *  model is asked here. */
let base = "";
const asked: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: unknown, init: RequestInit = {}) => {
  if (base && String(url).startsWith(`${base}/`)) return realFetch(String(url), init);
  asked.push(String(url));
  throw new Error(`a model was asked: ${String(url)}`);
}) as typeof fetch;

const { handle } = await import("./routes/apps-routes.js");
const { buildRegistry } = await import("./tools/index.js");
const t = await import("./tools/records.js");
const m = await import("./apps/manifest.js");
const r = await import("./apps/records.js");
const x = await import("./apps/cross-index.js");
const author = await import("./apps/author.js");
const dr = await import("./apps/drafts.js");
const store = await import("./memory/store.js");
const { closeDb } = await import("./memory/db.js");

let registry = await buildRegistry();
let server: Server;
before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const rebuildRegistry = async () => {
      registry = await buildRegistry();
    };
    if (!(await handle(req, res, url, { rebuildRegistry }))) {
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
  globalThis.fetch = realFetch;
  t.setRecordScope(null);
  r.closeAppData();
  x.closeIndex();
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => {
  const res = await fetch(`${base}${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
};

type Msg = { role: string; content: string | null; tool_calls?: Array<{ function: { name: string; arguments: string } }>; name?: string };
interface WireField {
  id: string;
  label: string;
  type: string;
  options?: Array<{ value: string; label: string }>;
}
interface WireDesign {
  things: Array<{ id: string; fields: WireField[] }>;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const ID = "library";
const app = () => {
  const found = m.appById(ID);
  assert.ok(found, JSON.stringify(m.loadApps().problems));
  return found;
};
const tool = (name: string) => {
  const found = registry.all.find((one) => one.name === name && one.origin === "builtin");
  assert.ok(found && "run" in found, `${name} is in the registry`);
  return found as unknown as { run: (args: Record<string, unknown>) => Promise<unknown> };
};
const textOf = (out: unknown): string => (typeof out === "string" ? out : (out as { text: string }).text);
/** One of the keeper's tools, run as a turn in this app runs it. */
async function keeper(name: string, args: Record<string, unknown>, sessionId: string | null = null): Promise<{ text: string; form: { id: string; values: Record<string, unknown>; fields: Array<{ id: string }>; changed: string[] } | null }> {
  t.setRecordScope({ app: app(), sessionId, request: null, open: null });
  try {
    const out = await tool(name).run(args);
    const widget = typeof out === "string" ? null : ((out as { widget?: { type: string } }).widget ?? null);
    return { text: textOf(out), form: widget?.type === "form" ? (widget as never) : null };
  } finally {
    t.setRecordScope(null);
  }
}
/** A row as it is stored, by what it is called. */
const raw = (title: string): Record<string, unknown> => {
  const row = r.listRows(app(), "books").find((one) => one.data.title === title);
  assert.ok(row, `${title} is a row`);
  return row.data;
};
const shownRow = async (title: string): Promise<{ values: Record<string, unknown>; fields: Array<{ id: string; label: string; value: string }> }> => {
  const row = r.listRows(app(), "books").find((one) => one.data.title === title)!;
  return (await call("GET", `/apps/${ID}/records/${row.id}?collection=books`)).json.row;
};
const callsIn = (messages: Msg[]): Array<[string, unknown]> => messages.flatMap((msg) => (msg.tool_calls ?? []).map((one): [string, unknown] => [one.function.name, JSON.parse(one.function.arguments)]));
const resultsIn = (messages: Msg[]): string[] => messages.filter((msg) => msg.role === "tool").map((msg) => msg.content ?? "");
const stillText = (messages: Msg[]): string[] => messages.filter((msg) => msg.role === "assistant" && typeof msg.content === "string" && t.isFormAccount(msg.content)).map((msg) => msg.content!);
const read = (messages: Msg[]): Msg[] => t.formsAsCalls(clone(messages), messages.length, app());

/** A change made the way the window makes one: the working copy, a save of
 *  the whole design, the review, and the press that names it. */
async function change(edit: (design: WireDesign) => void): Promise<{ preview: Record<string, any>; done: Record<string, any> }> {
  const copy = (await call("POST", `/apps/${ID}/change`)).json.draft;
  const design = clone(copy.design) as WireDesign;
  edit(design);
  const saved = await call("PUT", `/apps/drafts/${copy.id}`, { rev: copy.rev, design });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.deepEqual(saved.json.draft.issues, []);
  return press(copy.id, saved.json.draft.rev);
}
async function press(draft: string, rev: number): Promise<{ preview: Record<string, any>; done: Record<string, any> }> {
  const seen = await call("GET", `/apps/drafts/${draft}/preview`);
  assert.equal(seen.status, 200, JSON.stringify(seen.json));
  assert.deepEqual(seen.json.preview.refusals, []);
  const done = await call("POST", `/apps/drafts/${draft}/approve`, { rev, digest: seen.json.preview.digest });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  return { preview: seen.json.preview, done: done.json };
}
const fieldRows = (preview: Record<string, any>): Array<[string, string | null, string | null, string | undefined]> =>
  (preview.rows as Array<{ kind: string; status: string; before: string | null; after: string | null; data?: string }>).filter((row) => row.kind === "field" || row.kind === "option").map((row) => [row.status, row.before, row.after, row.data]);

const LIBRARY = {
  name: "Library",
  icon: "book-open",
  things: [
    {
      singular: "book",
      plural: "books",
      calledBy: "title",
      fields: [
        { label: "Title", type: "text" },
        { label: "Pages", type: "number" },
        { label: "Genre", type: "choice", options: ["Novel", "Essays"] },
        { label: "Notes", type: "long_text" },
      ],
    },
  ],
  example: "I finished Solaris last night",
};

let sid = "";
let thread: Msg[] = [];
let waitingForm = "";

test("an app is made through a draft and added, and its rows come through the keeper's own tools and the Save route", async () => {
  const made = await call("POST", "/apps/drafts", { design: LIBRARY });
  assert.deepEqual([made.status, made.json.draft.issues], [200, []]);
  const added = await call("POST", `/apps/drafts/${made.json.draft.id}/add`, { rev: made.json.draft.rev });
  assert.deepEqual([added.status, added.json.app], [200, ID]);
  assert.deepEqual(app().manifest.collections[0]!.fields.map((f) => f.id), ["title", "pages", "genre", "notes"]);

  // Three books, each filled in by add_record and saved by a person's press.
  sid = store.startSession();
  for (const [title, pages, genre] of [["Dune", 412, "Novel"], ["Emma", 474, "Novel"], ["Walden", 352, "Essays"]] as const) {
    const filled = await keeper("add_record", { collection: "books", values: { title, pages, genre } }, sid);
    assert.ok(filled.form, filled.text);
    if (title === "Dune") {
      // The thread of that conversation, as a later turn is given it.
      assert.equal(filled.text, "I filled in a new book for Library. It is not saved yet: check it and press Save.\n\n- Title: Dune\n- Pages: 412\n- Genre: Novel");
      thread = [{ role: "user", content: "add Dune, 412 pages, a novel" }, { role: "assistant", content: filled.text }];
    }
    const saved = await call("POST", `/apps/${ID}/proposals/${filled.form.id}/save`, { values: filled.form.values });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    if (title === "Dune") thread.push({ role: "assistant", content: saved.json.reply }, { role: "user", content: "how long is it?" });
  }
  assert.deepEqual(raw("Dune"), { title: "Dune", pages: 412, genre: "novel" });
  assert.deepEqual(callsIn(read(thread)), [["add_record", { collection: "books", values: { title: "Dune", pages: 412, genre: "novel" } }]]);
  // What the keeper is told of an app nobody has changed: ids, and no name
  // beside any of them. Asked here so that what the versions answer for
  // the app as it is now has been heard once before the app is changed.
  assert.match(t.describeApp(app()), /^- books \(one is a book\): title, pages \(a number\), genre \(novel, essays\), notes$/m);

  // And one more that is filled in and left waiting, in a conversation of its own.
  const waiting = await keeper("add_record", { collection: "books", values: { title: "Solaris", pages: 204 } }, store.startSession());
  assert.ok(waiting.form);
  waitingForm = waiting.form.id;
  assert.equal(r.getProposal(app(), waitingForm)!.status, "pending");
  assert.deepEqual(asked, []);
});

test("a field taken out and a field renamed, approved through the route: the keeper is shown and takes only what the app has now, and the rows keep the rest", async () => {
  const session = r.getProposal(app(), waitingForm)!.sessionId!;
  const { preview, done } = await change((design) => {
    const books = design.things[0]!;
    books.fields = books.fields.filter((f) => f.id !== "pages");
    const genre = books.fields.find((f) => f.id === "genre")!;
    genre.label = "Kind";
    genre.options!.find((o) => o.value === "novel")!.label = "Fiction";
  });
  assert.deepEqual(fieldRows(preview), [
    ["removed", "Pages (a number)", null, "3 books have one. The values are kept, not shown, and come back with Put back."],
    ["changed", "Genre (a choice)", "Kind (a choice)", undefined],
    ["changed", "Novel (an option of Genre)", "Fiction (an option of Kind)", "2 books are Novel, and will read Fiction."],
  ]);
  assert.equal(preview.forms, 1);
  assert.deepEqual([done.version, app().manifest.version], [1, 1]);
  assert.deepEqual(app().manifest.collections[0]!.fields.map((f) => [f.id, f.label]), [["title", "Title"], ["genre", "Kind"], ["notes", "Notes"]]);

  // Not one row was rewritten: the value is where it was, under the id it had.
  assert.deepEqual(raw("Dune"), { title: "Dune", pages: 412, genre: "novel" });
  assert.deepEqual(r.heldKeys(app(), "books").pages, 3);

  // What the keeper is told the app holds. The field and the choice that
  // were renamed keep their ids, so the name each goes by now is beside it:
  // every card, row and request says Kind and Fiction. Read from the
  // versions the app keeps, and read again for the app as it now is: what
  // was heard for it before the change is not what is answered after.
  const told = t.describeApp(app());
  assert.match(told, /^- books \(one is a book\): title, genre "Kind" \(novel "Fiction", essays\), notes$/m);
  assert.doesNotMatch(told, /pages/i);
  // Heard once for the app as it is loaded, not on every turn: with the
  // kept versions out of reach the same app is still told the same.
  const versions = join(app().dir, ".versions");
  renameSync(versions, `${versions}-away`);
  try {
    assert.equal(t.describeApp(app()), told);
  } finally {
    renameSync(`${versions}-away`, versions);
  }

  // What its two reading tools hand it. The value a row keeps under the
  // field that went is not in either, and is not something to find it by.
  const all = await keeper("find_records", { collection: "books" });
  assert.match(all.text, /Dune/);
  assert.doesNotMatch(all.text, /412|474|352|Pages/);
  const one = await keeper("find_records", { collection: "books", query: "Dune" });
  assert.match(one.text, /All of it:\nTitle: Dune\nKind: Fiction/);
  assert.doesNotMatch(one.text, /412|Pages|Genre|Novel/);
  assert.equal((await keeper("find_records", { collection: "books", query: "412" })).text, 'Books matching "412", in Library: no books. Nothing matches; say so.');
  for (const view of app().views) {
    const shown = await keeper("show_view", { view: view.id });
    assert.doesNotMatch(shown.text, /412|474|352|Pages/, view.id);
  }
  const row = await shownRow("Dune");
  assert.deepEqual(row.values, { title: "Dune", genre: "novel" });
  assert.deepEqual(row.fields.map((f) => [f.label, f.value]), [["Title", "Dune"], ["Kind", "Fiction"]]);

  // What its two writing tools take. A value for the field that went is
  // refused, by id and by the name it had, and nothing is filled in for it.
  const before = r.pendingProposals(app()).length;
  for (const key of ["pages", "Pages"]) {
    const refused = await keeper("change_record", { collection: "books", record: "Dune", values: { [key]: 500 } });
    assert.equal(refused.form, null, refused.text);
    assert.match(refused.text, /has no field/);
    const added = await keeper("add_record", { collection: "books", values: { title: "Ubik", [key]: 202 } });
    assert.equal(added.form, null, added.text);
    assert.match(added.text, /has no field/);
  }
  assert.equal(r.pendingProposals(app()).length, before);
  // A field it has is taken by the id it kept, whatever it is called now,
  // and by its new name; the form holds nothing of the one that went.
  const changed = await keeper("change_record", { collection: "books", record: "Dune", values: { Kind: "Essays", notes: "Sand" } });
  assert.ok(changed.form, changed.text);
  assert.equal(changed.text, "I filled in a change to Dune in Library. It is not saved yet: check it and press Save.\n\n- Kind: Fiction → Essays\n- Notes: (empty) → Sand");
  assert.deepEqual(changed.form.values, { title: "Dune", genre: "essays", notes: "Sand" });
  assert.deepEqual(changed.form.fields.map((f) => f.id), ["title", "genre", "notes"]);
  // Saved as the card posts it, the whole row it was given: the row is
  // changed where it was asked to be, and still holds what it held.
  const saved = await call("POST", `/apps/${ID}/proposals/${changed.form.id}/save`, { values: changed.form.values });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.deepEqual(raw("Dune"), { title: "Dune", pages: 412, genre: "essays", notes: "Sand" });

  // A window that read the row before the change still holds all of it,
  // and posts all of it back with the one thing that was typed. What it
  // posts as it is stored is nobody's change: the save is taken, and the
  // value under the field that went is neither refused nor written over.
  const walden = r.listRows(app(), "books").find((one) => one.data.title === "Walden")!;
  const whole = await call("PATCH", `/apps/${ID}/records/${walden.id}`, { collection: "books", values: { title: "Walden", pages: 352, genre: "essays", notes: "By the pond" } });
  assert.equal(whole.status, 200, JSON.stringify(whole.json));
  assert.deepEqual(whole.json.row.values, { title: "Walden", genre: "essays", notes: "By the pond" });
  assert.deepEqual(raw("Walden"), { title: "Walden", pages: 352, genre: "essays", notes: "By the pond" });
  // But a new value for it is a value for a field the app does not have.
  const stray = await call("PATCH", `/apps/${ID}/records/${walden.id}`, { collection: "books", values: { title: "Walden", pages: 400 } });
  assert.equal(stray.status, 400);
  assert.equal(raw("Walden").pages, 352);

  // The form that was waiting held Pages. It was put away, the press said
  // so, and the conversation it was waiting in was told in the same words.
  const line = "Library changed, so the book form that was waiting here was put away: it held Pages, which the app no longer has.";
  assert.deepEqual(done.putAway, [{ session, line }]);
  assert.equal(r.getProposal(app(), waitingForm)!.status, "discarded");
  assert.deepEqual(store.conversationMessages(session).map((msg) => [msg.role, msg.content]), [["assistant", line]]);
  assert.deepEqual(asked, []);
});

test("a form filled in before the change is read back from its thread by the names its fields had, out of the versions the app keeps", () => {
  // Nothing was set: this is tools/records.ts as it ships, reading .versions.
  assert.deepEqual(readdirSync(join(app().dir, ".versions")), ["0"]);
  const seen = read(thread);
  // "- Pages: 412" is the line of a field that is gone, and is dropped;
  // "- Genre: Novel" is the field called Kind and the choice called Fiction.
  assert.deepEqual(callsIn(seen), [["add_record", { collection: "books", values: { title: "Dune", genre: "novel" } }]]);
  assert.deepEqual(resultsIn(seen), ["The form was shown to the user, and they saved it. This is finished."]);
  assert.deepEqual(stillText(seen), [], "nothing is left reading 'not saved yet'");
  // The form that was put away, in its own conversation, is closed by its line.
  const session = r.getProposal(app(), waitingForm)!.sessionId!;
  const away: Msg[] = [
    { role: "user", content: "add Solaris, 204 pages" },
    { role: "assistant", content: "I filled in a new book for Library. It is not saved yet: check it and press Save.\n\n- Title: Solaris\n- Pages: 204" },
    ...store.conversationMessages(session).map((msg) => ({ role: msg.role, content: msg.content })),
    { role: "user", content: "is anything waiting?" },
  ];
  const closed = read(away);
  assert.deepEqual(callsIn(closed), [["add_record", { collection: "books", values: { title: "Solaris" } }]]);
  assert.deepEqual(resultsIn(closed), ["The form was shown to the user, and it was put away unsaved when the app was changed. This is finished."]);
  assert.deepEqual(stillText(closed), []);
});

test("Put back, approved, brings every value back under the field it was, and a new field of that name is another field", async () => {
  // A new field called Pages while the old one is out is not the old one.
  const copy = (await call("POST", `/apps/${ID}/change`)).json.draft;
  assert.deepEqual(copy.removed.map((one: { thing: string; label: string; rows: number; field: { id: string } }) => [one.thing, one.field.id, one.label, one.rows]), [["books", "pages", "Pages", 3]]);
  const design = clone(copy.design) as WireDesign;
  design.things[0]!.fields.push({ id: "", label: "Pages", type: "text" });
  const twin = (await call("PUT", `/apps/drafts/${copy.id}`, { rev: copy.rev, design })).json.draft;
  assert.deepEqual(twin.design.things[0].fields.map((f: WireField) => f.id), ["title", "genre", "notes", "pages_2"]);
  // And with it there, the old one cannot come back beside it under one name.
  const blocked = await call("POST", `/apps/drafts/${copy.id}/put-back`, { rev: twin.rev, thing: "books", field: "pages" });
  assert.deepEqual([blocked.status, blocked.json.error.message], [400, "Books already have a field called Pages. Give that one another name first, then put this one back."]);
  const plain = (await call("PUT", `/apps/drafts/${copy.id}`, { rev: twin.rev, design: copy.design })).json.draft;

  const back = await call("POST", `/apps/drafts/${copy.id}/put-back`, { rev: plain.rev, thing: "books", field: "pages" });
  assert.equal(back.status, 200, JSON.stringify(back.json));
  assert.deepEqual(back.json.draft.design.things[0].fields.map((f: WireField) => [f.id, f.type]), [["title", "text"], ["genre", "choice"], ["notes", "long_text"], ["pages", "number"]]);
  assert.deepEqual(back.json.draft.removed, []);
  // It is the app's own again as far as the editor goes: its kind is not offered.
  assert.deepEqual(back.json.draft.existing, { books: ["title", "genre", "notes", "pages"] });
  // And as far as a save goes: asked to be text, it stays the number its
  // rows hold, and the copy says why.
  const asText = clone(back.json.draft.design) as WireDesign;
  asText.things[0]!.fields.find((f) => f.id === "pages")!.type = "text";
  const kept = (await call("PUT", `/apps/drafts/${copy.id}`, { rev: back.json.draft.rev, design: asText })).json.draft;
  assert.equal(kept.design.things[0].fields.find((f: WireField) => f.id === "pages").type, "number");
  assert.equal(kept.notes.length, 1, JSON.stringify(kept.notes));
  back.json.draft.rev = kept.rev;
  const { preview, done } = await press(copy.id, back.json.draft.rev);
  assert.deepEqual(fieldRows(preview), [["added", null, "Pages (a number)", "3 books get theirs back."]]);
  assert.equal(done.version, 2);

  assert.deepEqual((await shownRow("Dune")).values, { title: "Dune", pages: 412, genre: "essays", notes: "Sand" });
  assert.deepEqual((await shownRow("Emma")).values, { title: "Emma", pages: 474, genre: "novel" });
  assert.match((await keeper("find_records", { collection: "books", query: "Walden" })).text, /Pages: 352/);
  assert.match(t.describeApp(app()), /title, genre "Kind" \(novel "Fiction", essays\), notes, pages \(a number\)/);
  // The thread reads whole again: the field its line names is a field.
  assert.deepEqual(callsIn(read(thread)), [["add_record", { collection: "books", values: { title: "Dune", pages: 412, genre: "novel" } }]]);
});

test("Undo last change takes the field out again, and Undo again puts it back with its values", async () => {
  const listed = async () => (await call("GET", "/apps")).json.apps.find((one: { id: string }) => one.id === ID);
  assert.deepEqual([(await listed()).canUndo, (await listed()).changing], [true, null]);

  const undo = await call("POST", `/apps/${ID}/undo-change`);
  assert.equal(undo.status, 200, JSON.stringify(undo.json));
  assert.deepEqual([undo.json.preview.undo, undo.json.preview.from, undo.json.preview.to, undo.json.preview.refusals], [true, 2, 3, []]);
  assert.deepEqual(fieldRows(undo.json.preview), [["removed", "Pages (a number)", null, "3 books have one. The values are kept, not shown, and come back with Put back."]]);
  // Nothing is undone by asking. It is a working copy like any other.
  assert.equal(app().manifest.version, 2);
  assert.equal((await listed()).changing, undo.json.draft.id);
  const first = await call("POST", `/apps/drafts/${undo.json.draft.id}/approve`, { rev: undo.json.draft.rev, digest: undo.json.preview.digest });
  assert.deepEqual([first.status, first.json.version], [200, 3]);
  assert.deepEqual(app().manifest.collections[0]!.fields.map((f) => f.id), ["title", "genre", "notes"]);
  assert.deepEqual((await shownRow("Dune")).values, { title: "Dune", genre: "essays", notes: "Sand" });
  assert.equal(raw("Dune").pages, 412);

  // Undo again is redo: the field is back as itself, not as a new field of its name.
  const redo = await call("POST", `/apps/${ID}/undo-change`);
  assert.equal(redo.status, 200, JSON.stringify(redo.json));
  assert.deepEqual(fieldRows(redo.json.preview), [["added", null, "Pages (a number)", "3 books get theirs back."]]);
  const second = await call("POST", `/apps/drafts/${redo.json.draft.id}/approve`, { rev: redo.json.draft.rev, digest: redo.json.preview.digest });
  assert.deepEqual([second.status, second.json.version], [200, 4]);
  assert.deepEqual(app().manifest.collections[0]!.fields.map((f) => f.id), ["title", "genre", "notes", "pages"]);
  assert.deepEqual((await shownRow("Dune")).values, { title: "Dune", pages: 412, genre: "essays", notes: "Sand" });
  assert.deepEqual(readdirSync(join(app().dir, ".versions")).sort(), ["0", "1", "2", "3"]);
  // Through all four changes not one row was written by a change.
  assert.deepEqual(r.listRows(app(), "books").map((row) => row.data), [
    { title: "Dune", pages: 412, genre: "essays", notes: "Sand" },
    { title: "Emma", pages: 474, genre: "novel" },
    { title: "Walden", pages: 352, genre: "essays", notes: "By the pond" },
  ]);
  assert.deepEqual(asked, []);
});

test("a field taken out of a working copy and not applied can be put back when the copy is opened again", async () => {
  const copy = (await call("POST", `/apps/${ID}/change`)).json.draft;
  const design = clone(copy.design) as WireDesign;
  design.things[0]!.fields = design.things[0]!.fields.filter((f) => f.id !== "genre");
  design.things[0]!.fields.push({ id: "", label: "Rating", type: "number" });
  const saved = (await call("PUT", `/apps/drafts/${copy.id}`, { rev: copy.rev, design })).json.draft;
  // The editor is closed here, and with it what it remembered taking out.
  const again = (await call("POST", `/apps/${ID}/change`)).json.draft;
  assert.equal(again.id, copy.id);
  assert.deepEqual(again.removed.map((one: { thing: string; label: string; rows: number; pending?: boolean; field: { id: string } }) => [one.thing, one.field.id, one.label, one.rows, one.pending]), [["books", "genre", "Kind", 3, true]]);
  const back = await call("POST", `/apps/drafts/${copy.id}/put-back`, { rev: saved.rev, thing: "books", field: "genre" });
  assert.equal(back.status, 200, JSON.stringify(back.json));
  // Where the app has it, with what else was changed in the copy still there.
  assert.deepEqual(back.json.draft.design.things[0].fields.map((f: WireField) => f.id), ["title", "genre", "notes", "pages", "rating"]);
  assert.deepEqual(back.json.draft.design.things[0].fields[1].options.map((o: { value: string; label: string }) => [o.value, o.label]), [["novel", "Fiction"], ["essays", "Essays"]]);
  assert.deepEqual(back.json.draft.removed, []);
  const seen = (await call("GET", `/apps/drafts/${copy.id}/preview`)).json.preview;
  assert.deepEqual(fieldRows(seen), [["added", null, "Rating (a number)", "The 3 books you have will have none until you fill it in."]]);
  // A field that was never the app's is not one to put back.
  assert.equal((await call("POST", `/apps/drafts/${copy.id}/put-back`, { rev: back.json.draft.rev, thing: "books", field: "rating" })).status, 400);
  assert.equal((await call("DELETE", `/apps/drafts/${copy.id}`)).status, 200);
});

test("no model drafts a whole app over the working copy of one that has rows", async () => {
  const copy = (await call("POST", `/apps/${ID}/change`)).json.draft;
  const sentence = "These are changes to an app you already have, and a new draft would replace all of it. Describe the change instead.";
  // Asked of the author itself, as anything that is not the route would ask it.
  const started = author.startAuthor({ draft: copy.id, rev: copy.rev, by: "enio", description: "a place to keep recipes", replace: true });
  assert.deepEqual(started, { ok: false, code: "is_a_change", reason: sentence });
  assert.equal(author.authorRun(copy.id), null);
  const over = await call("POST", `/apps/drafts/${copy.id}/author`, { rev: copy.rev, by: "enio", description: "a place to keep recipes", replace: true });
  assert.deepEqual([over.status, over.json.error], [400, { message: sentence, code: "is_a_change" }]);
  // And an answer has nowhere to be saved either.
  const saved = dr.applyAuthored(copy.id, copy.rev, { design: dr.getDraft(copy.id)!.design, by: "enio", description: "", notes: [] });
  assert.deepEqual([saved.ok, !saved.ok && saved.code, !saved.ok && saved.reason], [false, "invalid", sentence]);
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual(asked, [], "nothing was sent anywhere");
  assert.equal(dr.getDraft(copy.id)!.rev, copy.rev);
  assert.equal((await call("DELETE", `/apps/drafts/${copy.id}`)).status, 200);
  assert.equal(app().manifest.version, 4);
});

test("of two forms waiting in one conversation, Save on the first is the first's, and a line written after the talk moved on is still its form's", async () => {
  const session = store.startSession();
  const WAITING = "The form was shown to the user. Saving it is theirs to do. This is finished.";
  const SAVED = "The form was shown to the user, and they saved it. This is finished.";
  const DISCARDED = "The form was shown to the user, and they discarded it. This is finished.";
  const ubik = await keeper("add_record", { collection: "books", values: { title: "Ubik", pages: 202 } }, session);
  const kindred = await keeper("add_record", { collection: "books", values: { title: "Kindred" } }, session);
  assert.ok(ubik.form && kindred.form);
  const talk: Msg[] = [
    { role: "user", content: "add Ubik, 202 pages" },
    { role: "assistant", content: ubik.text },
    { role: "user", content: "and Kindred" },
    { role: "assistant", content: kindred.text },
  ];
  assert.deepEqual(resultsIn(read(talk)), [WAITING, WAITING]);

  // The first is saved, by the route, in the words the route writes. Read
  // by nearness it was the second that the keeper was shown as saved.
  const saved = await call("POST", `/apps/${ID}/proposals/${ubik.form.id}/save`, { values: ubik.form.values });
  assert.deepEqual([saved.status, saved.json.reply], [200, "You saved Ubik to Library."]);
  talk.push({ role: "assistant", content: saved.json.reply });
  assert.deepEqual(resultsIn(read(talk)), [SAVED, WAITING]);
  assert.deepEqual(stillText(read(talk)), []);

  // The second is discarded after something else was asked and answered.
  talk.push({ role: "user", content: "how many books is that?" }, { role: "assistant", content: "Four." });
  const dropped = await call("POST", `/apps/${ID}/proposals/${kindred.form.id}/discard`);
  assert.deepEqual([dropped.status, dropped.json.reply], [200, "You discarded the new book. Nothing in Library changed."]);
  talk.push({ role: "assistant", content: dropped.json.reply });
  assert.deepEqual(resultsIn(read(talk)), [SAVED, DISCARDED]);
  assert.deepEqual(stillText(read(talk)), []);
  // And the conversation itself holds those two lines, as the thread above does.
  assert.deepEqual(store.conversationMessages(session).map((msg) => msg.content), [saved.json.reply, dropped.json.reply]);

  // A change, saved the same way, is named by the row it was a change to.
  const again = store.startSession();
  const first = await keeper("change_record", { collection: "books", record: "Emma", values: { notes: "Highbury" } }, again);
  const second = await keeper("change_record", { collection: "books", record: "Walden", values: { notes: "Concord" } }, again);
  assert.ok(first.form && second.form);
  const changes: Msg[] = [
    { role: "user", content: "Emma is set in Highbury" },
    { role: "assistant", content: first.text },
    { role: "user", content: "and Walden in Concord" },
    { role: "assistant", content: second.text },
  ];
  const done = await call("POST", `/apps/${ID}/proposals/${first.form.id}/save`, { values: first.form.values });
  assert.deepEqual([done.status, done.json.reply], [200, "You saved the change to Emma in Library."]);
  changes.push({ role: "assistant", content: done.json.reply });
  assert.deepEqual(resultsIn(read(changes)), [SAVED, WAITING]);
  // And a change discarded is the change's, with a new book filled in since.
  const third = await keeper("add_record", { collection: "books", values: { title: "Orlando" } }, again);
  assert.ok(third.form);
  changes.push({ role: "user", content: "add Orlando" }, { role: "assistant", content: third.text });
  const undone = await call("POST", `/apps/${ID}/proposals/${second.form.id}/discard`);
  assert.deepEqual([undone.status, undone.json.reply], [200, "You discarded the change. Nothing in Library changed."]);
  changes.push({ role: "assistant", content: undone.json.reply });
  assert.deepEqual(resultsIn(read(changes)), [SAVED, DISCARDED, WAITING]);
  assert.equal((await call("POST", `/apps/${ID}/proposals/${third.form.id}/discard`)).status, 200);
  assert.deepEqual(asked, []);
});
