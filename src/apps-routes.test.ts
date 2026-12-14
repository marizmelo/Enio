import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The routes a person's press goes through: adding an app, saving a row,
 * saving the form an agent filled in.
 *
 * Through a real server and the real registry, because what breaks here
 * is in the joins: the first app added and the agent that keeps it not
 * there until a restart; a window packaged before Enio had apps of its
 * own asking this path for the code editors and getting a shape it cannot
 * read; a form saved twice; a save that leaves the conversation saying
 * "not saved yet" for good; a design that did not arrive answered with a
 * blank draft; and an app put back showing the rows of the folder that was
 * at its path before.
 *
 * And a model drafting an app: a refusal the window cannot tell from
 * another because both are 409; a draft that moved answered with a run and
 * no way to see what it moved to; Enio's model failing and a request going
 * to a cloud model that holds a key; the text sent being other than the
 * text the preview answered; a model left writing for a draft that was
 * discarded.
 *
 * And changing an app that has rows: a row handed to the window with what
 * it held under a field that is gone, so that no edit of it saves again; a
 * press that approves something other than what was read, or answers with
 * the app as it was before it; a form put away with its conversation left
 * saying "not saved yet", or one put away for a change that failed; a
 * whole new design drafted over an app that has rows; a described change
 * sent to a cloud model, or a model left working for a copy that is gone;
 * the changes to an app listed as a second app of its name; and an app
 * cut off mid-change called edited by hand for good.
 *
 * And what a change to an app leaves at its edges: a row's Undo pressed
 * after the app changed, putting back what the app no longer has; a value
 * sent under a field that is gone, filed under a newer one of its name; a
 * disk that refuses a write, answered with a path on this computer; an
 * editor left open across a restart told its app was edited by hand; and
 * a form whose conversation was deleted, in the way of a change with
 * nobody able to reach it, or leaving a trace of a conversation that is
 * gone.
 *
 * No model is asked. The local client is given an address nothing listens
 * at, and every request that is not to this file's own server goes to the
 * stand-in below, which refuses one no test scripted.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-apps-routes-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BASE_URL = "http://127.0.0.1:9/v1";
delete process.env.ENIO_BUILTIN_APPS;
delete process.env.ENIO_APPS_DIR;
// A key exported in the developer's shell is not a provider until the person
// says so (setCloudEnv), and a test that says so must not find a real one.
for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY", "XAI_API_KEY"]) delete process.env[name];
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE, { recursive: true });

const LOCAL = "http://127.0.0.1:9/v1/chat/completions";
const ANTHROPIC = "https://api.anthropic.com/v1/messages";
const KEY = "sk-ant-routes-test-0001";

interface Seen {
  url: string;
  messages: Array<{ role: string; content: string }>;
  signal: AbortSignal | undefined;
}
/** Where this file's own server listens. Requests to it are real. */
let base = "";
/** Every request made to a model, in order, and what answers the next one. */
const asked: Seen[] = [];
let answer: ((seen: Seen) => Response | Promise<Response>) | null = null;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: unknown, init: RequestInit = {}) => {
  if (base && String(url).startsWith(`${base}/`)) return realFetch(String(url), init);
  const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  const seen: Seen = { url: String(url), messages: (body.messages as Seen["messages"] | undefined) ?? [], signal: init.signal ?? undefined };
  asked.push(seen);
  if (!answer) throw new Error(`a request nobody scripted: ${seen.url}`);
  return answer(seen);
}) as typeof fetch;

const { handle } = await import("./routes/apps-routes.js");
const { buildRegistry } = await import("./tools/index.js");
const { allSpecialists } = await import("./specialists.js");
const { RECORD_TOOL_NAMES, isFormAccount, setRecordScope } = await import("./tools/records.js");
const m = await import("./apps/manifest.js");
const r = await import("./apps/records.js");
const x = await import("./apps/cross-index.js");
const store = await import("./memory/store.js");
const author = await import("./apps/author.js");
const revise = await import("./apps/revise-app.js");
const dr = await import("./apps/drafts.js");
const c = await import("./apps/change.js");
const v = await import("./apps/versions.js");
const traces = await import("./memory/traces.js");
const cloud = await import("./cloud.js");
const { closeDb, getDb } = await import("./memory/db.js");
// Nothing starts on this import: `serve` is not called. It is here for the
// one thing the server does to a conversation's forms when it deletes it.
const { deleteConversation } = await import("./server.js");

let registry = await buildRegistry();
const held = () => registry.all.map((t) => t.name).filter((n) => (RECORD_TOOL_NAMES as readonly string[]).includes(n)).sort();
let heldAtAnswer: string[] = [];

let server: Server;
before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    res.on("finish", () => {
      heldAtAnswer = held();
    });
    const rebuildRegistry = async () => {
      registry = await buildRegistry();
    };
    try {
      if (!(await handle(req, res, url, { rebuildRegistry }))) {
        res.writeHead(418);
        res.end("not owned");
      }
    } catch (err) {
      // As the server answers a route that threw, so a test reads what a
      // window would be shown and does not wait on a request left open.
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: (err as Error).message } }));
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
});
after(() => {
  server.close();
  globalThis.fetch = realFetch;
  c.setAfterWriteForTest(null);
  r.closeAppData();
  x.closeIndex();
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
};

/**
 * An app taken away the way it was before deleting was for good: its folder
 * moved under `.removed` and kept. Nothing in Enio does this any more; it
 * is how the folders Put back still serves came to be there.
 */
const keptAway = async (id: string): Promise<string> => {
  r.closeAppData(id);
  const done = m.removeApp(id);
  assert.equal(done.ok, true, JSON.stringify(done));
  registry = await buildRegistry();
  return (done as { keptAt: string }).keptAt.split("/").pop()!;
};

test("with no app added: none listed, two to add, and the old window's question still answered", async () => {
  const res = await call("GET", "/apps");
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.apps, []);
  assert.deepEqual(res.json.shipped.map((s: { id: string }) => s.id).sort(), ["contacts", "followups"]);
  assert.deepEqual(res.json.problems, []);
  // A window built before the rename reads `editors` off this path, and
  // maps over it unguarded.
  assert.ok(Array.isArray(res.json.editors));
  assert.deepEqual(held(), []);
  assert.equal(allSpecialists().some((s) => s.name === "keeper"), false);
});

test("adding the first app brings its agent and tools before the answer goes back", async () => {
  const res = await call("POST", "/apps/install", { id: "followups" });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.deepEqual(res.json.added, ["contacts", "followups"]);
  assert.deepEqual(heldAtAnswer, [...RECORD_TOOL_NAMES].sort());
  assert.equal(allSpecialists().some((s) => s.name === "keeper"), true);
  assert.equal((await call("POST", "/apps/install", { id: "followups" })).status, 409);
});

test("an app says what its window may change", async () => {
  const followups = (await call("GET", "/apps/followups")).json.app;
  const access = Object.fromEntries(followups.collections.map((c: { id: string; access: string }) => [c.id, c.access]));
  assert.deepEqual(access, { interactions: "readwrite", "contacts.people": "readwrite" });
  assert.equal((await call("GET", "/apps/nothing")).status, 404);
  assert.equal((await call("GET", "/apps/followups/views/nothing")).status, 404);
});

let ana = "";
test("a row saved by hand: held to the fields, and the newest change can be taken back", async () => {
  const wrong = await call("POST", "/apps/contacts/records", { collection: "people", values: { name: "Ana Clair", shoe_size: 9 } });
  assert.equal(wrong.status, 400);
  // A sentence for the person whose form it was. Which field is not said by
  // its id: a form holds only fields it was given, so one the app does not
  // have is one it had when the form was drawn (records.ts words it).
  assert.match(wrong.json.error.message, /\.$/);
  assert.doesNotMatch(wrong.json.error.message, /shoe_size/);
  assert.equal(r.listRows(m.appById("contacts")!, "people").length, 0, "and nothing was written");

  const made = await call("POST", "/apps/contacts/records", { collection: "people", values: { name: "Ana Clair", company: "Acme" } });
  assert.equal(made.status, 200, JSON.stringify(made.json));
  ana = made.json.row.id;
  assert.equal(made.json.row.title, "Ana Clair");
  assert.deepEqual(made.json.undo.app, "contacts");

  const changed = await call("PATCH", `/apps/contacts/records/${ana}`, { collection: "people", values: { company: "Initech" } });
  assert.equal(changed.json.row.values.company, "Initech");
  assert.equal((await call("POST", "/apps/contacts/undo", { seq: made.json.undo.seq })).status, 409, "not the newest any more");
  assert.equal((await call("POST", "/apps/contacts/undo", { seq: changed.json.undo.seq })).status, 200);
  assert.equal((await call("GET", `/apps/contacts/records/${ana}?collection=people`)).json.row.values.company, "Acme");

  const table = (await call("GET", "/apps/contacts/views/everyone?search=acme")).json.table;
  assert.deepEqual(table.rows.map((row: { title: string }) => row.title), ["Ana Clair"]);
});

test("a row in another app's module is written to the module, and undone there", async () => {
  // Follow-ups changing a person: the row lives in Contacts' file.
  const changed = await call("PATCH", `/apps/followups/records/${ana}`, { collection: "contacts.people", values: { role: "Buyer" } });
  assert.equal(changed.status, 200, JSON.stringify(changed.json));
  assert.equal(changed.json.undo.app, "contacts");
  assert.equal(r.getRow(m.appById("contacts")!, "people", ana)?.data.role, "Buyer");
});

test("a filled form is saved once, and the conversation is told", async () => {
  const followups = m.appById("followups")!;
  const sid = store.startSession();
  setRecordScope({ app: followups, sessionId: sid, request: "I talked to Ana today about the quote", open: null });
  const tool = registry.byName.get("add_record")!;
  const out = (await tool.run({ collection: "interactions", values: { person: "Ana Clair", summary: "The quote", date: "today" } })) as { widget: { id: string; type: string } };
  setRecordScope(null);
  assert.equal(out.widget.type, "form");

  const waiting = await call("GET", `/apps/pending?session=${sid}`);
  assert.deepEqual(waiting.json.forms.map((f: { id: string }) => f.id), [out.widget.id], "the card can be drawn again after a restart");
  assert.deepEqual((await call("GET", "/apps/pending?session=someone-else")).json.forms, []);

  const form = (await call("GET", `/apps/followups/proposals/${out.widget.id}`)).json.form;
  const saved = await call("POST", `/apps/followups/proposals/${out.widget.id}/save`, { values: { ...form.values, next_step: "Send the revised quote" } });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.form.status, "saved");
  assert.equal(saved.json.row.values.next_step, "Send the revised quote", "what the person changed on the card is what is saved");
  // A conversation is titled by its summary, so it is named as what it is.
  assert.equal(saved.json.reply, 'You saved the conversation "The quote" to Follow-ups.');
  assert.equal(saved.json.undo.app, "followups");

  // The thread no longer ends on "not saved yet".
  const thread = store.conversationMessages(sid);
  assert.equal(thread.at(-1)?.content, saved.json.reply);

  const twice = await call("POST", `/apps/followups/proposals/${out.widget.id}/save`, { values: form.values });
  assert.equal(twice.status, 409);
  assert.equal(r.listRows(followups, "interactions").length, 1);
  assert.deepEqual((await call("GET", `/apps/pending?session=${sid}`)).json.forms, []);
});

test("a person filled in from Follow-ups is a person in Contacts, and every sentence says so", async () => {
  // The turn was Follow-ups' (it covers Contacts), the row is Contacts'.
  // The card, its Open button and the outcome all said Follow-ups.
  const followups = m.appById("followups")!;
  const sid = store.startSession();
  setRecordScope({ app: followups, sessionId: sid, request: "add Bruno Dias from Acme", open: null });
  const out = (await registry.byName.get("add_record")!.run({ collection: "contacts.people", values: { name: "Bruno Dias", company: "Acme" } })) as { widget: { id: string; app: string; appName: string; home: string } };
  setRecordScope(null);
  assert.equal(out.widget.app, "followups", "saved through the app whose turn it was");
  assert.equal(out.widget.appName, "Contacts");
  assert.equal(out.widget.home, "contacts");
  const saved = await call("POST", `/apps/followups/proposals/${out.widget.id}/save`, { values: { name: "Bruno Dias", company: "Acme" } });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.reply, "You saved Bruno Dias to Contacts.");
  // Hidden from the keeper's view of the thread from the next turn on.
  assert.equal(isFormAccount(saved.json.reply), true);
  assert.equal(saved.json.undo.app, "contacts");
});

test("a module in use is not removed; the app that uses it is, and takes the agent's reason with it", async () => {
  const refused = await call("DELETE", "/apps/contacts");
  assert.equal(refused.status, 409);
  assert.match(refused.json.error.message, /Follow-ups/);

  // What deleting it would delete is said before the press: its own rows.
  assert.ok((await call("GET", "/apps/contacts")).json.app.records > 0);
  const gone = await call("DELETE", "/apps/followups");
  assert.deepEqual([gone.status, gone.json.removed, gone.json.deleted, gone.json.note], [200, "followups", true, undefined]);
  assert.deepEqual(heldAtAnswer, [...RECORD_TOOL_NAMES].sort(), "Contacts is still an app to keep");
  assert.equal((await call("DELETE", "/apps/contacts")).status, 200);
  assert.deepEqual(heldAtAnswer, []);
  // Deleted, not kept: no folder among the apps and none under what was removed.
  assert.deepEqual([existsSync(join(m.appsDir(), "contacts")), existsSync(join(m.appsDir(), "followups")), dr.removedApps()], [false, false, []]);
  assert.equal(allSpecialists().some((s) => s.name === "keeper"), false);
});

/* ─────────────────────────────────────────────── making an app by hand ── */

const lending = {
  name: "Lending",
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
};

test("the dialog's one call also says what is half made, and a deleted app is not among what was kept", async () => {
  const res = await call("GET", "/apps");
  assert.deepEqual(res.json.apps, []);
  assert.deepEqual(res.json.drafts, []);
  assert.deepEqual(res.json.removed, []);
  assert.ok(Array.isArray(res.json.editors), "and the old window's question is still answered");
});

let draftId = "";
test("a draft is saved by revision, and a late save is answered with the newest", async () => {
  const made = await call("POST", "/apps/drafts", {});
  assert.equal(made.status, 200, JSON.stringify(made.json));
  draftId = made.json.draft.id;
  assert.equal(made.json.draft.rev, 1);
  assert.ok(made.json.draft.issues.length > 0, "an empty app cannot be added, and says why");

  const saved = await call("PUT", `/apps/drafts/${draftId}`, { rev: 1, design: lending });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.draft.rev, 2);
  assert.deepEqual(saved.json.draft.issues, []);
  assert.deepEqual(saved.json.draft.brings, [{ id: "contacts", name: "Contacts" }]);
  assert.equal(saved.json.draft.compiled.manifest.id, "lending");

  // The other window, still on revision 1: refused, and handed what is
  // there now so it can show that in place of what it had.
  const late = await call("PUT", `/apps/drafts/${draftId}`, { rev: 1, design: { name: "Late" } });
  assert.equal(late.status, 409);
  assert.ok(late.json.error.message);
  assert.equal(late.json.draft.rev, 2);
  assert.equal(late.json.draft.design.name, "Lending");

  // A save that lost its design is a refusal, never a blank draft.
  assert.equal((await call("PUT", `/apps/drafts/${draftId}`, { rev: 2 })).status, 400);
  const now = await call("GET", `/apps/drafts/${draftId}`);
  assert.deepEqual([now.json.draft.rev, now.json.draft.design.name], [2, "Lending"]);

  const listed = await call("GET", "/apps/drafts");
  assert.deepEqual(listed.json.drafts.map((d: { id: string; name: string }) => [d.id, d.name]), [[draftId, "Lending"]]);
  assert.equal(listed.json.removed.length, 0);
  // Half made is not added: no app, no agent, no tool.
  assert.deepEqual((await call("GET", "/apps")).json.apps, []);
  assert.deepEqual(held(), []);
});

test("a draft id out of a URL that is no draft's is not found, and nothing under drafts is read as an app", async () => {
  for (const id of ["nothing", "..%2Fx", "d..%2F..%2Fetc", `${draftId}%2F..`]) {
    assert.equal((await call("GET", `/apps/drafts/${id}`)).status, 404, id);
    assert.equal((await call("PUT", `/apps/drafts/${id}`, { rev: 1, design: lending })).status, 404, id);
    assert.equal((await call("POST", `/apps/drafts/${id}/add`, { rev: 1 })).status, 404, id);
    assert.equal((await call("DELETE", `/apps/drafts/${id}`)).status, 404, id);
  }
  // "drafts" and "removed" are not apps: a path this file does not know
  // under either is nobody's, not a 404 about an app called drafts.
  assert.equal((await call("GET", `/apps/drafts/${draftId}/views/all`)).status, 418);
  assert.equal((await call("PATCH", "/apps/drafts")).status, 418);
  assert.equal((await call("GET", "/apps/removed")).status, 418);
  assert.equal((await call("GET", `/apps/drafts/${draftId}`)).json.draft.rev, 2, "and the real one was not touched");
});

test("Add is refused for what the editor listed, for an old revision, and for a folder in the way", async () => {
  const blank = (await call("POST", "/apps/drafts", { design: { ...lending, name: "No example", example: "" } })).json.draft;
  const invalid = await call("POST", `/apps/drafts/${blank.id}/add`, { rev: blank.rev });
  assert.equal(invalid.status, 400);
  assert.deepEqual(invalid.json.issues.map((i: { path: string }) => i.path), ["example"]);
  assert.deepEqual(invalid.json.issues, blank.issues, "the same list the editor was showing");

  const stale = await call("POST", `/apps/drafts/${draftId}/add`, { rev: 1 });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.draft.rev, 2);

  const inTheWay = join(m.appsDir(), "no_example");
  mkdirSync(inTheWay, { recursive: true });
  const fixed = (await call("PUT", `/apps/drafts/${blank.id}`, { rev: blank.rev, design: { ...blank.design, example: "I lent my saw to Tom" } })).json.draft;
  assert.deepEqual(fixed.issues.map((i: { path: string }) => i.path), ["id"], "said before the press");
  const taken = await call("POST", `/apps/drafts/${blank.id}/add`, { rev: fixed.rev });
  assert.equal(taken.status, 409);
  assert.equal(taken.json.error.message, 'There is already something called "no_example" in your apps folder; it was left as it is. Give the app another name, or move that away.');
  rmSync(inTheWay, { recursive: true });
  m.forgetLoadedApps();

  // Discarding twice is one discard and a press that changed nothing.
  assert.deepEqual((await call("DELETE", `/apps/drafts/${blank.id}`)).json, { discarded: blank.id });
  assert.equal((await call("DELETE", `/apps/drafts/${blank.id}`)).status, 200);
  assert.equal((await call("GET", `/apps/drafts/${blank.id}`)).status, 404);
  assert.deepEqual((await call("GET", "/apps")).json.apps, [], "none of that added anything");
  assert.deepEqual(held(), []);
});

test("Add makes the draft an app, brings Contacts, and the agent and its tools are there before the answer", async () => {
  const added = await call("POST", `/apps/drafts/${draftId}/add`, { rev: 2 });
  assert.equal(added.status, 200, JSON.stringify(added.json));
  assert.equal(added.json.app, "lending");
  assert.deepEqual(added.json.added, ["contacts", "lending"]);
  assert.deepEqual(added.json.apps.map((a: { id: string }) => a.id).sort(), ["contacts", "lending"]);
  assert.deepEqual(heldAtAnswer, [...RECORD_TOOL_NAMES].sort());
  assert.equal(allSpecialists().some((s) => s.name === "keeper"), true);
  assert.equal((await call("GET", `/apps/drafts/${draftId}`)).status, 404, "it is an app now, not a draft");
  assert.equal((await call("POST", `/apps/drafts/${draftId}/add`, { rev: 2 })).status, 404);

  const all = await call("GET", "/apps");
  assert.deepEqual(all.json.problems, []);
  assert.deepEqual(all.json.drafts, []);

  // An app like any other from here: a person in Contacts, a loan to them.
  const tom = await call("POST", "/apps/contacts/records", { collection: "people", values: { name: "Tom Reed" } });
  assert.equal(tom.status, 200, JSON.stringify(tom.json));
  const loan = await call("POST", "/apps/lending/records", { collection: "loans", values: { item: "Drill", lent_to: "Tom Reed" } });
  assert.equal(loan.status, 200, JSON.stringify(loan.json));
  assert.equal(loan.json.row.values.lent_to, tom.json.row.id);
  // And a name in a message is found from the new app, in the shared one.
  assert.deepEqual(x.namedIn("did Tom Reed bring it back?", m.appById("lending")!).map((n) => n.title), ["Tom Reed"]);
});

test("an app kept from before deleting was for good is put back over a route, with its rows", async () => {
  const key = await keptAway("lending");
  const kept = (await call("GET", "/apps/drafts")).json.removed;
  assert.equal(kept[0].key, key, "newest first");
  assert.deepEqual([kept[0].id, kept[0].name], ["lending", "Lending"]);
  assert.ok(!Number.isNaN(Date.parse(kept[0].removedAt)), kept[0].removedAt);

  for (const bad of ["..%2Fx", "lending", "nothing-2026-01-01T00-00-00-000Z"]) assert.equal((await call("POST", `/apps/removed/${bad}/restore`)).status, 409, bad);
  assert.equal((await call("GET", `/apps/removed/${key}/restore`)).status, 418);

  const back = await call("POST", `/apps/removed/${key}/restore`);
  assert.equal(back.status, 200, JSON.stringify(back.json));
  assert.equal(back.json.restored, "lending");
  assert.deepEqual(back.json.apps.map((a: { id: string }) => a.id).sort(), ["contacts", "lending"]);
  assert.deepEqual(heldAtAnswer, [...RECORD_TOOL_NAMES].sort());
  const loans = (await call("GET", "/apps/lending/records?collection=loans")).json.table;
  assert.equal(loans.rows.length, 1);
  assert.equal((await call("POST", `/apps/removed/${key}/restore`)).status, 409, "it is not there to put back twice");
  assert.equal((await call("GET", "/apps")).json.removed.some((a: { key: string }) => a.key === key), false);
});

test("an app put back where another of its id stood shows its own rows, and takes a save", async () => {
  // The older Lending, kept with its one loan.
  const older = await keptAway("lending");
  // A new Lending in its place, used in this session: its file is held open.
  const draft = (await call("POST", "/apps/drafts", { design: lending })).json.draft;
  assert.equal((await call("POST", `/apps/drafts/${draft.id}/add`, { rev: draft.rev })).status, 200);
  const saw = await call("POST", "/apps/lending/records", { collection: "loans", values: { item: "Saw", lent_to: "Tom Reed" } });
  assert.equal(saw.status, 200, JSON.stringify(saw.json));
  // Moved away outside Enio, the way a folder is dragged to the Trash. No
  // route was told, so nothing closed the file.
  renameSync(join(m.appsDir(), "lending"), join(scratch, "trashed-lending"));
  assert.deepEqual((await call("GET", "/apps")).json.apps.map((a: { id: string }) => a.id), ["contacts"]);

  // Put back, the older folder stands at the path the open file was held
  // for. Its rows are the ones to show, and the ones a save is added to.
  const back = await call("POST", `/apps/removed/${older}/restore`);
  assert.equal(back.status, 200, JSON.stringify(back.json));
  const items = async () => (await call("GET", "/apps/lending/records?collection=loans")).json.table.rows.map((row: { cells: { item: string } }) => row.cells.item).sort();
  assert.deepEqual(await items(), ["Drill"]);
  const lent = await call("POST", "/apps/lending/records", { collection: "loans", values: { item: "Ladder", lent_to: "Tom Reed" } });
  assert.equal(lent.status, 200, JSON.stringify(lent.json));
  assert.deepEqual(await items(), ["Drill", "Ladder"]);
});

test("a design that did not arrive starts nothing, and no body at all starts an empty draft", async () => {
  const drafts = async (): Promise<number> => (await call("GET", "/apps/drafts")).json.drafts.length;
  const post = (body?: string) => fetch(`${base}/apps/drafts`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
  const before = await drafts();

  // Cut off on the way: read as no body, it was a blank draft answered 200.
  const cut = await post('{"design":{"name":"Lending","things":[{"singular":"lo');
  assert.equal(cut.status, 400);
  assert.equal(((await cut.json()) as { error: { message: string } }).error.message, "That design could not be read, so nothing was started.");
  // Past the read limit the request is dropped as it arrives, so the caller
  // may see the connection close in place of the answer.
  const large = await post(JSON.stringify({ design: { ...lending, description: "x".repeat(4_100_000) } })).catch(() => null);
  if (large) assert.equal(large.status, 400);
  assert.equal(await drafts(), before, "neither left a draft behind");

  // The New button sends nothing, and that is a request for an empty draft.
  for (const nothing of [undefined, "", "  "]) {
    const made = await post(nothing);
    assert.equal(made.status, 200, JSON.stringify(nothing));
    const { draft } = (await made.json()) as { draft: { id: string; design: { name: string; things: unknown[] } } };
    assert.deepEqual([draft.design.name, draft.design.things], ["", []]);
    assert.equal((await call("DELETE", `/apps/drafts/${draft.id}`)).status, 200);
  }
  assert.equal(await drafts(), before);
});

/* ───────────────────────────────────────────────── a model drafts an app ── */

const SAID = "the books I read, when I finished each and what I thought of it";
const SHELF = JSON.stringify({
  name: "Reading",
  things: [
    {
      one: "book",
      many: "books",
      called_by: "Title",
      fields: [
        { label: "Title", type: "text" },
        { label: "Status", type: "choice", options: ["To read", "Reading", "Read"] },
        { label: "Finished on", type: "date" },
      ],
    },
  ],
});

/** Enio's model answering: one streamed reply. */
const local = (content: string): Response => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`, { status: 200 });
/** A provider answering, in Anthropic's stream. */
const provider = (text: string): Response =>
  new Response(
    [{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }, { type: "message_delta", delta: { stop_reason: "end_turn" } }].map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
    { status: 200 },
  );
/** Enio's model, reply by reply. A request anywhere else fails the test. */
function script(replies: string[]): void {
  const queue = [...replies];
  answer = (seen) => {
    assert.equal(seen.url, LOCAL, "only Enio's model is asked");
    const next = queue.shift();
    assert.ok(next !== undefined, "the model was asked more often than the test expected");
    return local(next);
  };
}
/** A reply that waits to be let go, and that a cancel breaks off. */
function waiting(reply: () => Response = () => local(SHELF)): { go(): void; arrived: Promise<void>; signals: AbortSignal[] } {
  let go!: () => void;
  let here!: () => void;
  const arrived = new Promise<void>((res) => (here = res));
  const signals: AbortSignal[] = [];
  answer = (seen) =>
    new Promise<Response>((res, rej) => {
      if (seen.signal) signals.push(seen.signal);
      go = () => res(reply());
      seen.signal?.addEventListener("abort", () => rej(new DOMException("This operation was aborted", "AbortError")));
      here();
    });
  return { go: () => go(), arrived, signals };
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const newDraft = async (design?: unknown): Promise<any> => (await call("POST", "/apps/drafts", design ? { design } : {})).json.draft;
const stored = (id: string) => dr.getDraft(id);
/** Asked the way the window asks, until the run is no longer writing. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function settled(id: string): Promise<any> {
  for (let i = 0; i < 600; i++) {
    const res = await call("GET", `/apps/drafts/${id}/author`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    if (res.json.run && res.json.run.status !== "running") return res.json;
    await new Promise((done) => setTimeout(done, 5));
  }
  return assert.fail("the run never ended");
}

test("who can draft: Enio, and a cloud model only once it holds a key, and never the key", async () => {
  const at = asked.length;
  const alone = await call("GET", "/apps/authors");
  assert.equal(alone.status, 200, JSON.stringify(alone.json));
  assert.deepEqual(Object.keys(alone.json), ["authors", "current"], "the list, and not an app called authors");
  assert.deepEqual(alone.json.authors, [{ id: "enio", name: "Enio", model: author.authors()[0]!.model, kind: "local" }]);
  assert.ok(alone.json.authors[0].model);
  assert.equal(alone.json.current, "enio");

  cloud.setCloudKey("anthropic", KEY);
  const two = await call("GET", "/apps/authors");
  assert.deepEqual(two.json.authors.map((w: { id: string; name: string; kind: string }) => [w.id, w.name, w.kind]), [["enio", "Enio", "local"], ["anthropic", "Claude API", "api"]]);
  assert.ok(two.json.authors[1].model);
  assert.ok(!JSON.stringify(two.json).includes(KEY));
  // A key alone moves nothing: the menu opens on who answers the
  // conversation, and that is Enio until a person turns a cloud model on.
  assert.equal(two.json.current, "enio");
  cloud.setCloudChat("anthropic");
  assert.equal((await call("GET", "/apps/authors")).json.current, "anthropic");
  cloud.setCloudChat(null);
  assert.equal((await call("GET", "/apps/authors")).json.current, "enio", "and back with it turned off");

  assert.equal((await call("POST", "/apps/authors", {})).status, 418);
  assert.equal((await call("GET", "/apps/authors/enio")).status, 418);
  assert.equal(asked.length, at, "asking who can write asks no model");
});

test("the preview answers what would leave this computer, and sends nothing", async () => {
  const draft = await newDraft();
  const at = asked.length;
  answer = null;
  const preview = (body: unknown, id = draft.id) => call("POST", `/apps/drafts/${id}/author/preview`, body);

  const enio = await preview({ by: "enio", description: SAID });
  assert.equal(enio.status, 200, JSON.stringify(enio.json));
  // Nothing to show for Enio's model, so no mark to name. The answer makes
  // no claim about where that model is.
  assert.deepEqual(enio.json, { text: "", shown: "" });

  const claude = await preview({ by: "anthropic", description: SAID });
  assert.equal(claude.status, 200, JSON.stringify(claude.json));
  assert.deepEqual(Object.keys(claude.json).sort(), ["shown", "text"]);
  assert.equal(claude.json.text, author.cloudText(SAID));
  // The mark the press has to name: short, and of this text only.
  assert.match(claude.json.shown, /^[0-9a-f]{16}$/);
  assert.equal(claude.json.shown, (await preview({ by: "anthropic", description: SAID })).json.shown);
  assert.notEqual(claude.json.shown, (await preview({ by: "anthropic", description: `${SAID}.` })).json.shown);
  assert.ok(claude.json.text.includes(SAID));
  // Contacts is added and holds people by now. What it keeps is named; who is in it is not.
  assert.ok(claude.json.text.includes("Contacts keeps"));
  for (const row of ["Tom Reed", "Ana Clair", "Drill", KEY, scratch]) assert.ok(!claude.json.text.includes(row), row);

  for (const [body, message] of [
    [{ by: "wizard", description: SAID }, "That is not something that can draft an app."],
    [{ by: "openai", description: SAID }, "No key is saved for that model. Add one under Connections, AI Models."],
    // Nobody named is nobody, not the first on the list.
    [{ description: SAID }, "That is not something that can draft an app."],
    [{ by: 7, description: SAID }, "That is not something that can draft an app."],
  ] as const) {
    const refused = await preview(body);
    assert.equal(refused.status, 400, JSON.stringify(body));
    assert.deepEqual(refused.json, { error: { message, code: "no_author" } });
  }
  for (const id of ["dffffffffffffffff", "nothing", "..%2Fx"]) {
    const gone = await preview({ by: "enio", description: SAID }, id);
    assert.equal(gone.status, 404, id);
    assert.equal(gone.json.error.code, "not_found");
  }
  assert.equal((await call("GET", `/apps/drafts/${draft.id}/author/preview`)).status, 418);

  assert.equal(asked.length, at, "looking sends nothing");
  assert.deepEqual((await call("GET", `/apps/drafts/${draft.id}/author`)).json, { run: null }, "and starts nothing");
  assert.equal(stored(draft.id)!.rev, draft.rev);
});

test("a start is refused before any model is asked, and each refusal says which it is", async () => {
  const draft = await newDraft();
  const filled = await newDraft(lending);
  const at = asked.length;
  answer = null;
  const start = (body: unknown, id = draft.id) => call("POST", `/apps/drafts/${id}/author`, body);
  const ask = { rev: draft.rev, by: "enio", description: SAID };

  for (const id of ["dffffffffffffffff", "nothing", "..%2Fx"]) {
    const gone = await start(ask, id);
    assert.deepEqual([gone.status, gone.json.error.code], [404, "not_found"], id);
  }
  for (const [body, status, code] of [
    [{ ...ask, by: "wizard" }, 400, "no_author"],
    [{ ...ask, by: "openai" }, 400, "no_author"],
    [{ rev: draft.rev, description: SAID }, 400, "no_author"],
    [{ ...ask, description: "  \n " }, 400, "empty"],
    [{ rev: draft.rev, by: "enio" }, 400, "empty"],
    [{ ...ask, description: { text: SAID } }, 400, "empty"],
    [{ ...ask, rev: draft.rev + 1 }, 409, "stale"],
    [{ by: "enio", description: SAID }, 409, "stale"],
  ] as const) {
    const refused = await start(body);
    assert.deepEqual([refused.status, refused.json.error.code], [status, code], JSON.stringify(body));
    assert.ok(refused.json.error.message.endsWith("."), "a sentence for the person");
    // Only a draft that moved is answered with the draft: that is the one the window has to show again.
    assert.equal(refused.json.draft?.rev, code === "stale" ? draft.rev : undefined, JSON.stringify(body));
  }

  // Something is there already. The window asks, and sends the same again with the person's yes.
  for (const replace of [undefined, false, "true", 1]) {
    const refused = await start({ ...ask, rev: filled.rev, replace }, filled.id);
    assert.deepEqual(refused.json, { error: { message: "This draft already has something in it, and drafting replaces it.", code: "has_content" } }, String(replace));
    assert.equal(refused.status, 409);
  }

  assert.equal(asked.length, at, "nothing was asked of any model");
  for (const id of [draft.id, filled.id]) assert.deepEqual((await call("GET", `/apps/drafts/${id}/author`)).json, { run: null });
  assert.equal(stored(draft.id)!.rev, draft.rev);
  assert.deepEqual(stored(filled.id)!.design.things.map((t) => t.plural), ["loans"]);

  script([SHELF]);
  const yes = await start({ ...ask, rev: filled.rev, replace: true }, filled.id);
  assert.equal(yes.status, 202, JSON.stringify(yes.json));
  const done = await settled(filled.id);
  assert.equal(done.run.status, "done", done.run.error);
  assert.deepEqual(done.draft.design.things.map((t: { plural: string }) => t.plural), ["books"], "what was there is replaced");
  assert.equal(done.draft.design.name, "Lending", "but not the name the person typed");
});

test("a start is accepted at once, read while it writes, and answered with the draft when it is done", async () => {
  const draft = await newDraft();
  const at = asked.length;
  const model = waiting();
  const path = `/apps/drafts/${draft.id}/author`;

  const started = await call("POST", path, { rev: draft.rev, by: "enio", description: SAID });
  assert.equal(started.status, 202, JSON.stringify(started.json));
  assert.deepEqual(Object.keys(started.json), ["run"]);
  const { startedAt, ...run } = started.json.run;
  assert.deepEqual(run, { draft: draft.id, by: "enio", name: "Enio", rev: draft.rev, status: "running" });
  assert.equal(typeof startedAt, "number");

  await model.arrived;
  // One writer for a draft. The second press is told so, and asks nothing.
  const busy = await call("POST", path, { rev: draft.rev, by: "enio", description: SAID });
  assert.deepEqual([busy.status, busy.json.error.code], [409, "busy"]);
  assert.equal(busy.json.draft, undefined);
  const during = await call("GET", path);
  assert.deepEqual([during.json.run.status, "draft" in during.json], ["running", false]);
  assert.equal(stored(draft.id)!.rev, draft.rev, "nothing is on the draft until the answer is");
  // The editor is not locked meanwhile, and the draft is read as ever.
  assert.equal((await call("GET", `/apps/drafts/${draft.id}`)).json.draft.rev, draft.rev);

  model.go();
  const done = await settled(draft.id);
  assert.deepEqual(Object.keys(done).sort(), ["draft", "run"]);
  assert.equal(done.run.status, "done", done.run.error);
  assert.deepEqual(done.run.notes, []);
  assert.equal(done.run.proposal, undefined);
  assert.deepEqual([done.draft.id, done.draft.rev, done.draft.design.name], [draft.id, draft.rev + 1, "Reading"]);
  assert.deepEqual(done.draft.design.things.map((t: { plural: string; fields: Array<{ label: string }> }) => [t.plural, t.fields.map((f) => f.label)]), [["books", ["Title", "Status", "Finished on"]]]);
  // A draft like any other, and one that can be added as it came.
  assert.deepEqual(done.draft.issues.map((i: { path: string }) => i.path), []);
  assert.deepEqual(done.draft, (await call("GET", `/apps/drafts/${draft.id}`)).json.draft);

  const requests = asked.slice(at);
  assert.equal(requests.length, 1);
  assert.equal(requests[0]!.url, LOCAL);
  assert.deepEqual(requests[0]!.messages, [
    { role: "system", content: author.OUTLINE_SYSTEM },
    { role: "user", content: `The description:\n${SAID}` },
  ]);
  // Drafted is not added: no app, and nothing new for any agent.
  assert.equal((await call("GET", "/apps")).json.apps.some((a: { id: string }) => a.id === "reading"), false);

  // Read until it is put away. Putting away twice is one press that changed nothing.
  assert.equal((await call("GET", path)).json.run.status, "done");
  assert.deepEqual((await call("DELETE", path)).json, { ok: true });
  assert.deepEqual((await call("GET", path)).json, { run: null });
  const again = await call("DELETE", path);
  assert.deepEqual([again.status, again.json], [200, { ok: true }]);
  assert.equal(stored(draft.id)!.rev, draft.rev + 1, "forgetting the run leaves what it wrote");

  for (const id of ["nothing", "..%2Fx"]) {
    assert.equal((await call("GET", `/apps/drafts/${id}/author`)).status, 404, id);
    assert.equal((await call("DELETE", `/apps/drafts/${id}/author`)).status, 404, id);
  }
  assert.equal((await call("GET", "/apps/drafts/dffffffffffffffff/author")).status, 404, "no draft, so no run to ask about");
  assert.equal((await call("PUT", path, {})).status, 418);
  assert.equal((await call("POST", `${path}/else`, {})).status, 418);
  assert.equal((await call("POST", `${path}/use/now`, {})).status, 418);
});

test("Cancel stops the model, leaves the draft as it was, and the next start is not held up", async () => {
  const draft = await newDraft();
  const model = waiting();
  const path = `/apps/drafts/${draft.id}/author`;
  assert.equal((await call("POST", path, { rev: draft.rev, by: "enio", description: SAID })).status, 202);
  await model.arrived;

  const cancelled = await call("DELETE", path);
  assert.deepEqual([cancelled.status, cancelled.json], [200, { ok: true }]);
  assert.deepEqual(model.signals.map((s) => s.aborted), [true], "the request is broken off, not left to finish");
  // Still there to be read, so a window that asks next sees why nothing came.
  const seen = await call("GET", path);
  assert.deepEqual([seen.json.run.status, "draft" in seen.json], ["cancelled", false]);
  // An answer that got out before the cancel landed goes nowhere.
  model.go();
  await new Promise((done) => setTimeout(done, 20));
  assert.equal((await call("GET", path)).json.run.status, "cancelled");
  assert.equal(stored(draft.id)!.rev, draft.rev);
  assert.deepEqual(stored(draft.id)!.design.things, []);

  script([SHELF]);
  assert.equal((await call("POST", path, { rev: draft.rev, by: "enio", description: SAID })).status, 202);
  assert.equal((await settled(draft.id)).run.status, "done");
});

test("an answer for a draft that moved meanwhile is held, and goes on only at the press that says so", async () => {
  const draft = await newDraft();
  const model = waiting();
  const path = `/apps/drafts/${draft.id}/author`;
  assert.equal((await call("POST", path, { rev: draft.rev, by: "enio", description: SAID })).status, 202);
  await model.arrived;
  // The person kept typing.
  const typed = (await call("PUT", `/apps/drafts/${draft.id}`, { rev: draft.rev, design: { name: "My shelf" } })).json.draft;
  assert.equal(typed.rev, draft.rev + 1);
  model.go();

  const held = await settled(draft.id);
  assert.equal(held.run.status, "held");
  assert.equal("draft" in held, false, "the draft is theirs, and it did not change");
  assert.deepEqual(held.run.proposal.design.things.map((t: { plural: string }) => t.plural), ["books"]);
  assert.deepEqual([stored(draft.id)!.rev, stored(draft.id)!.design.name, stored(draft.id)!.design.things], [typed.rev, "My shelf", []]);

  const use = (rev: unknown, id = draft.id) => call("POST", `/apps/drafts/${id}/author/use`, rev === undefined ? {} : { rev });
  // From the revision the run started at, or from none: refused, shown the newest, and still held.
  for (const rev of [draft.rev, undefined]) {
    const late = await use(rev);
    assert.deepEqual([late.status, late.json.error.code, late.json.draft.rev], [409, "stale", typed.rev], String(rev));
    assert.equal(late.json.draft.design.name, "My shelf");
  }
  assert.equal((await call("GET", path)).json.run.status, "held");
  assert.deepEqual(stored(draft.id)!.design.things, []);

  // An answer that waits is not written over by a new start: asked for, and
  // maybe paid for, it goes only by Use or Discard.
  for (const body of [{ rev: typed.rev, by: "enio", description: SAID }, { rev: typed.rev, by: "enio", description: SAID, replace: true }, { rev: draft.rev, by: "enio", description: SAID }]) {
    const over = await call("POST", path, body);
    assert.equal(over.status, 409, JSON.stringify(body));
    assert.deepEqual(over.json, { error: { message: "An answer is waiting for this draft. Use it or discard it first.", code: "held" } });
  }
  assert.equal((await call("GET", path)).json.run.status, "held");

  const used = await use(typed.rev);
  assert.equal(used.status, 200, JSON.stringify(used.json));
  assert.deepEqual(Object.keys(used.json), ["draft"]);
  assert.deepEqual([used.json.draft.rev, used.json.draft.design.name], [typed.rev + 1, "My shelf"]);
  assert.deepEqual(used.json.draft.design.things.map((t: { plural: string }) => t.plural), ["books"]);
  const after = await call("GET", path);
  assert.deepEqual([after.json.run.status, after.json.draft.rev, after.json.run.proposal], ["done", typed.rev + 1, undefined]);

  // Nothing is held now, nor for a draft no model wrote for, nor for no draft.
  const other = await newDraft();
  for (const [rev, id] of [[typed.rev + 1, draft.id], [other.rev, other.id], [1, "dffffffffffffffff"], [1, "nothing"]] as const) {
    const none = await use(rev, id);
    assert.deepEqual([none.status, none.json.error.code], [404, "not_found"], id);
    assert.equal(none.json.draft, undefined);
  }
  assert.equal(stored(draft.id)!.rev, typed.rev + 1);
  assert.equal(stored(other.id)!.rev, other.rev);

  // "Discard it" is the same press as Cancel: the held answer is forgotten.
  const second = waiting();
  assert.equal((await call("POST", `/apps/drafts/${other.id}/author`, { rev: other.rev, by: "enio", description: SAID })).status, 202);
  await second.arrived;
  const moved = (await call("PUT", `/apps/drafts/${other.id}`, { rev: other.rev, design: { name: "Mine" } })).json.draft;
  second.go();
  assert.equal((await settled(other.id)).run.status, "held");
  assert.deepEqual((await call("DELETE", `/apps/drafts/${other.id}/author`)).json, { ok: true });
  assert.deepEqual((await call("GET", `/apps/drafts/${other.id}/author`)).json, { run: null });
  assert.equal((await use(moved.rev, other.id)).status, 404);
  assert.deepEqual([stored(other.id)!.rev, stored(other.id)!.design.things], [moved.rev, []]);
});

test("using an answer over things made meanwhile is refused until the press says it replaces them", async () => {
  const draft = await newDraft();
  const model = waiting();
  const path = `/apps/drafts/${draft.id}/author`;
  assert.equal((await call("POST", path, { rev: draft.rev, by: "enio", description: SAID })).status, 202);
  await model.arrived;
  // A thing made by hand while the model wrote.
  const typed = (await call("PUT", `/apps/drafts/${draft.id}`, { rev: draft.rev, design: lending })).json.draft;
  assert.deepEqual(typed.design.things.map((t: { plural: string }) => t.plural), ["loans"]);
  model.go();
  assert.equal((await settled(draft.id)).run.status, "held");

  const use = (body: unknown) => call("POST", `${path}/use`, body);
  for (const body of [{ rev: typed.rev }, { rev: typed.rev, replace: false }, { rev: typed.rev, replace: "true" }, { rev: typed.rev, replace: 1 }]) {
    const refused = await use(body);
    assert.equal(refused.status, 409, JSON.stringify(body));
    assert.deepEqual(refused.json, { error: { message: "This draft has something in it now, and the answer replaces it.", code: "has_content" } });
  }
  assert.deepEqual(stored(draft.id)!.design.things.map((t) => t.plural), ["loans"], "what was made by hand is still there");
  assert.equal(stored(draft.id)!.rev, typed.rev);
  assert.equal((await call("GET", path)).json.run.status, "held", "and so is the answer");

  // From an older revision the newest comes back first, whatever was said of replacing.
  const late = await use({ rev: draft.rev, replace: true });
  assert.deepEqual([late.status, late.json.error.code, late.json.draft.rev], [409, "stale", typed.rev]);

  const used = await use({ rev: typed.rev, replace: true });
  assert.equal(used.status, 200, JSON.stringify(used.json));
  assert.deepEqual(used.json.draft.design.things.map((t: { plural: string }) => t.plural), ["books"]);
  assert.equal(used.json.draft.design.name, "Lending", "the name typed meanwhile is kept");
});

test("Enio's model failing ends on its own sentence, with a key held and nothing sent with it", async () => {
  assert.ok(cloud.apiProviders().some((p) => p.id === "anthropic"), "a key is held: failing is not a reason to use it");
  const draft = await newDraft();
  const at = asked.length;
  script(["Sure! What would you like the app to do?", "I can only help with questions."]);
  assert.equal((await call("POST", `/apps/drafts/${draft.id}/author`, { rev: draft.rev, by: "enio", description: SAID })).status, 202);

  const failed = await settled(draft.id);
  assert.deepEqual(Object.keys(failed), ["run"], "nothing changed, so no draft comes back");
  assert.equal(failed.run.status, "failed");
  assert.equal(failed.run.error, "Enio's model could not draft this. Enter the details manually, or pick a bigger model and draft again.");
  assert.equal(failed.run.error, author.FLOOR);
  assert.equal(failed.run.by, "enio");
  assert.deepEqual(asked.slice(at).map((q) => q.url), [LOCAL, LOCAL], "asked both ways, and nobody else");
  assert.deepEqual([stored(draft.id)!.rev, stored(draft.id)!.design.things], [draft.rev, []]);
});

test("a cloud model is sent the text the preview answered, once, and only when it was named", async () => {
  const draft = await newDraft();
  const seen = (await call("POST", `/apps/drafts/${draft.id}/author/preview`, { by: "anthropic", description: SAID })).json;
  const shown = seen.text;
  const at = asked.length;
  answer = (seen) => {
    assert.equal(seen.url, ANTHROPIC);
    return provider(SHELF);
  };
  // A press that does not name the text that was shown sends nothing: no
  // mark, another text's, the text itself, or something that is not a mark.
  const other = (await call("POST", `/apps/drafts/${draft.id}/author/preview`, { by: "anthropic", description: "my plants" })).json.shown;
  for (const mark of [undefined, "", other, shown, 7, null]) {
    const refused = await call("POST", `/apps/drafts/${draft.id}/author`, { rev: draft.rev, by: "anthropic", description: SAID, shown: mark });
    assert.equal(refused.status, 409, JSON.stringify(mark));
    assert.deepEqual(refused.json, { error: { message: "The text that would be sent is not the text that was shown. Read it again, then draft.", code: "changed" } }, JSON.stringify(mark));
  }
  assert.equal(asked.length, at, "and nothing was sent for any of them");
  assert.deepEqual((await call("GET", `/apps/drafts/${draft.id}/author`)).json, { run: null });
  const started = await call("POST", `/apps/drafts/${draft.id}/author`, { rev: draft.rev, by: "anthropic", description: SAID, shown: seen.shown });
  assert.equal(started.status, 202, JSON.stringify(started.json));
  assert.deepEqual([started.json.run.by, started.json.run.name], ["anthropic", "Claude API"]);
  const done = await settled(draft.id);
  assert.equal(done.run.status, "done", done.run.error);
  assert.deepEqual(done.draft.design.things.map((t: { plural: string }) => t.plural), ["books"]);
  assert.ok(!JSON.stringify([started.json, done]).includes(KEY));

  const requests = asked.slice(at);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0]!.messages, [{ role: "user", content: shown }], "what was read is what left");

  // The provider refusing is said, scrubbed of the key, and Enio's model is not asked in its place.
  const next = await newDraft();
  const from = asked.length;
  answer = () => new Response(`key ${KEY} is over quota`, { status: 429 });
  assert.equal((await call("POST", `/apps/drafts/${next.id}/author`, { rev: next.rev, by: "anthropic", description: SAID, shown: seen.shown })).status, 202);
  const failed = await settled(next.id);
  assert.equal(failed.run.status, "failed");
  assert.ok(failed.run.error && !JSON.stringify(failed).includes(KEY), failed.run.error);
  assert.equal("draft" in failed, false);
  assert.deepEqual(asked.slice(from).map((q) => q.url), [ANTHROPIC]);
  assert.equal(stored(next.id)!.rev, next.rev);
});

test("a draft that is discarded or added takes its writer with it", async () => {
  const draft = await newDraft();
  const model = waiting();
  assert.equal((await call("POST", `/apps/drafts/${draft.id}/author`, { rev: draft.rev, by: "enio", description: SAID })).status, 202);
  await model.arrived;
  assert.equal((await call("DELETE", `/apps/drafts/${draft.id}`)).status, 200);
  assert.deepEqual(model.signals.map((s) => s.aborted), [true], "nobody is left writing for a draft that is gone");
  assert.equal(author.authorRun(draft.id), null);
  assert.equal((await call("GET", `/apps/drafts/${draft.id}/author`)).status, 404);

  // Add pressed while a model is still writing over the same draft.
  const whole = await newDraft({ ...lending, name: "Borrowed" });
  assert.deepEqual(whole.issues, []);
  const second = waiting();
  assert.equal((await call("POST", `/apps/drafts/${whole.id}/author`, { rev: whole.rev, by: "enio", description: SAID, replace: true })).status, 202);
  await second.arrived;
  const added = await call("POST", `/apps/drafts/${whole.id}/add`, { rev: whole.rev });
  assert.equal(added.status, 200, JSON.stringify(added.json));
  assert.deepEqual(second.signals.map((s) => s.aborted), [true]);
  assert.equal(author.authorRun(whole.id), null);
  second.go();
  await new Promise((done) => setTimeout(done, 20));
  // The app is what the person added, and not what the model was about to say.
  assert.deepEqual(m.appById("borrowed")!.manifest.collections.map((c) => c.id), ["loans"]);
});

/* ─────────────────────────────────────── changing an app that has rows ── */

/** Books called by their title, with a number, a choice and some prose:
 *  enough to take a field out of, put it back, and add one beside it. */
const shelf = (name: string, singular = "book", plural = "books") => ({
  name,
  things: [
    {
      singular,
      plural,
      calledBy: "title",
      fields: [
        { label: "Title", type: "text" },
        { label: "Pages", type: "number" },
        { label: "Genre", type: "choice", options: ["Novel", "Essays"] },
        { label: "Notes", type: "long_text" },
      ],
    },
  ],
  example: `I finished a ${singular} last night`,
});
type Shelved = { things: Array<{ id: string; fields: Array<{ id: string; label: string }> }> };
/** An app made and added over the routes, with rows in its one thing. */
async function madeApp(design: ReturnType<typeof shelf>, rows: Array<Record<string, unknown>> = []): Promise<string> {
  const draft = await newDraft(design);
  assert.deepEqual(draft.issues, [], JSON.stringify(draft.issues));
  const added = await call("POST", `/apps/drafts/${draft.id}/add`, { rev: draft.rev });
  assert.equal(added.status, 200, JSON.stringify(added.json));
  for (const values of rows) {
    const made = await call("POST", `/apps/${added.json.app}/records`, { collection: design.things[0]!.plural, values });
    assert.equal(made.status, 200, JSON.stringify(made.json));
  }
  return added.json.app as string;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const listed = async (id: string): Promise<any> => (await call("GET", "/apps")).json.apps.find((a: { id: string }) => a.id === id);
const without = <D extends Shelved>(design: D, field: string): D => ({ ...design, things: design.things.map((t) => ({ ...t, fields: t.fields.filter((f) => f.id !== field) })) });
const keptAt = (id: string): string => join(m.appsDir(), id, ".versions");
const shelfApp = () => m.appById("shelf")!;
const fieldsOf = (app: { collections: Array<{ fields: Array<{ id: string }> }> }): string[] => app.collections[0]!.fields.map((f) => f.id);
const CAME_WITH = "Contacts came with Enio, and apps that came with Enio cannot be changed here yet.";
const OVER_A_CHANGE = "These are changes to an app you already have, and a new draft would replace all of it. Describe the change instead.";
const RATING = JSON.stringify({ ops: [{ op: "add_field", thing: "books", label: "Rating", type: "number" }] });

test("the list says which apps can be changed here, and one that cannot is refused with its sentence", async () => {
  assert.equal(
    await madeApp(shelf("Shelf"), [
      { title: "Dune", pages: 412, genre: "novel" },
      { title: "Emma", pages: 474, genre: "novel" },
      { title: "Walden", pages: 352, genre: "essays" },
    ]),
    "shelf",
  );
  const all = (await call("GET", "/apps")).json;
  const said = (id: string) => {
    const app = all.apps.find((a: { id: string }) => a.id === id);
    return [app.canChange, app.whyNot, app.changing, app.canUndo];
  };
  assert.deepEqual(said("shelf"), [true, null, null, false]);
  assert.deepEqual(said("contacts"), [false, CAME_WITH, null, false]);
  assert.equal(all.apps.find((a: { id: string }) => a.id === "shelf").version, 0);
  assert.deepEqual(all.changes, []);
  assert.equal((await call("GET", "/apps/shelf")).json.app.version, 0, "the app's own window is told which version it drew");

  for (const press of ["change", "undo-change"]) {
    const refused = await call("POST", `/apps/contacts/${press}`);
    assert.deepEqual([refused.status, refused.json], [409, { error: { message: CAME_WITH, code: "cannot" } }], press);
    assert.equal((await call("POST", `/apps/nothing/${press}`)).status, 404, press);
    // Neither is a thing to read, and nothing sits under either.
    assert.equal((await call("GET", `/apps/shelf/${press}`)).status, 418, press);
    assert.equal((await call("POST", `/apps/shelf/${press}/now`)).status, 418, press);
  }
  const never = await call("POST", "/apps/shelf/undo-change");
  assert.deepEqual([never.status, never.json], [409, { error: { message: "Shelf has not been changed yet, so there is nothing to undo.", code: "cannot" } }]);

  assert.deepEqual((await call("GET", "/apps")).json.changes, [], "no refusal started a change");
  for (const id of ["contacts", "shelf"]) assert.equal(existsSync(keptAt(id)), false, id);
});

test("Change opens one working copy, which is no draft: not listed as one, not added, not drafted over, and discarding it leaves the app", async () => {
  const at = asked.length;
  answer = null;
  const first = await call("POST", "/apps/shelf/change");
  assert.equal(first.status, 200, JSON.stringify(first.json));
  const copy = first.json.draft;
  assert.deepEqual([copy.rev, copy.locked, copy.edits], [1, true, { app: "shelf", version: 0 }]);
  assert.deepEqual(copy.design.things[0].fields.map((f: { id: string }) => f.id), ["title", "pages", "genre", "notes"]);
  // Continue is the same press, and it is the same copy.
  assert.equal((await call("POST", "/apps/shelf/change")).json.draft.id, copy.id);

  const all = (await call("GET", "/apps")).json;
  assert.equal(all.apps.find((a: { id: string }) => a.id === "shelf").changing, copy.id);
  assert.deepEqual(all.changes.map((ch: { id: string; app: string; name: string }) => [ch.id, ch.app, ch.name]), [[copy.id, "shelf", "Shelf"]]);
  // Listed as a draft it would be a second Shelf with Add under it.
  assert.equal(all.drafts.some((d: { id: string }) => d.id === copy.id), false);
  assert.equal((await call("GET", "/apps/drafts")).json.drafts.some((d: { id: string }) => d.id === copy.id), false);
  const add = await call("POST", `/apps/drafts/${copy.id}/add`, { rev: copy.rev });
  assert.equal(add.status, 400, JSON.stringify(add.json));

  // A whole new design over an app that has rows takes out every field it
  // did not think of. Refused before any model is asked, whoever is named.
  for (const [path, body] of [
    ["author", { rev: copy.rev, by: "enio", description: SAID, replace: true }],
    ["author/preview", { by: "anthropic", description: SAID }],
    ["author/use", { rev: copy.rev, replace: true }],
  ] as const) {
    const refused = await call("POST", `/apps/drafts/${copy.id}/${path}`, body);
    assert.deepEqual([refused.status, refused.json], [400, { error: { message: OVER_A_CHANGE, code: "is_a_change" } }], path);
  }
  assert.equal(asked.length, at, "nothing was asked of any model");
  assert.equal(author.authorRun(copy.id), null);

  // A copy that changes nothing has a review that says so, and no press.
  const seen = (await call("GET", `/apps/drafts/${copy.id}/preview`)).json.preview;
  assert.deepEqual([seen.nothing, seen.rows, seen.refusals], [true, [], []]);
  const nothing = await call("POST", `/apps/drafts/${copy.id}/approve`, { rev: copy.rev, digest: seen.digest });
  assert.deepEqual([nothing.status, nothing.json.error], [400, { message: "This would change nothing in Shelf.", code: "refused" }]);
  assert.deepEqual(nothing.json.preview, seen, "and the review goes back with the refusal");
  assert.equal(stored(copy.id)!.rev, copy.rev);

  // Discard changes: the changes go, and never the app.
  assert.deepEqual((await call("DELETE", `/apps/drafts/${copy.id}`)).json, { discarded: copy.id });
  const after = (await call("GET", "/apps")).json;
  assert.equal(after.apps.find((a: { id: string }) => a.id === "shelf").changing, null);
  assert.deepEqual(after.changes, []);
  assert.equal((await call("GET", "/apps/shelf/records?collection=books")).json.table.total, 3);
  assert.equal(shelfApp().manifest.version, 0);
  assert.equal(existsSync(keptAt("shelf")), false);
});

test("each press on a change is refused for a copy that is gone and for an app still being made, with its status and which it was", async () => {
  const at = asked.length;
  answer = null;
  const plain = await newDraft(lending);
  const presses = [
    ["GET", "preview", undefined, 409, "not_a_change"],
    ["POST", "approve", { rev: plain.rev, digest: "0".repeat(64) }, 400, "refused"],
    ["POST", "put-back", { rev: plain.rev, thing: "loans", field: "when" }, 400, "invalid"],
    ["POST", "revise", { rev: plain.rev, instruction: "add a rating" }, 409, "not_a_change"],
  ] as const;
  for (const [method, path, body] of presses) {
    for (const id of ["dffffffffffffffff", "nothing", "..%2Fx"]) {
      const gone = await call(method, `/apps/drafts/${id}/${path}`, body);
      assert.deepEqual([gone.status, gone.json.error.code], [404, "not_found"], `${path} ${id}`);
    }
  }
  for (const [method, path, body, status, code] of presses) {
    const refused = await call(method, `/apps/drafts/${plain.id}/${path}`, body);
    assert.deepEqual([refused.status, refused.json.error.code], [status, code], path);
    assert.ok(refused.json.error.message.endsWith("."), "a sentence for the person");
    assert.deepEqual(Object.keys(refused.json), ["error"], path);
  }
  for (const [method, path] of [["POST", "preview"], ["GET", "approve"], ["PUT", "approve"], ["GET", "put-back"], ["GET", "revise"], ["POST", "approve/now"], ["POST", "revise/again"]] as const) {
    assert.equal((await call(method, `/apps/drafts/${plain.id}/${path}`, method === "GET" ? undefined : {})).status, 418, `${method} ${path}`);
  }
  assert.equal(asked.length, at, "nothing was asked of any model");
  assert.equal(stored(plain.id)!.rev, plain.rev);
  assert.equal((await call("DELETE", `/apps/drafts/${plain.id}`)).status, 200);
});

test("a field is removed by one press that names what was shown, and the rows keep what they held", async () => {
  const dune = r.listRows(shelfApp(), "books").find((row) => row.data.title === "Dune")!;
  const row = async () => (await call("GET", `/apps/shelf/records/${dune.id}?collection=books`)).json.row;
  const raw = () => r.getRow(shelfApp(), "books", dune.id)!.data;
  // A window open on Dune since before the change: it holds the whole row.
  const open = await row();
  assert.deepEqual(open.values, { title: "Dune", pages: 412, genre: "novel" });

  // Two forms waiting in two conversations. One holds a value for the
  // field that is about to go; the other is a change to Dune's notes.
  const sid = store.startSession();
  const other = store.startSession();
  const holds = r.propose(shelfApp(), { ref: "books", recordId: null, values: { title: "Solaris", pages: 204 }, sessionId: sid, request: "add Solaris, 204 pages" });
  const fits = r.propose(shelfApp(), { ref: "books", recordId: dune.id, values: { notes: "Reread it" }, sessionId: other, request: "note on Dune: reread it" });

  const copy = (await call("POST", "/apps/shelf/change")).json.draft;
  const saved = (await call("PUT", `/apps/drafts/${copy.id}`, { rev: copy.rev, design: without(copy.design, "pages") })).json.draft;
  assert.deepEqual([saved.rev, saved.issues], [copy.rev + 1, []]);
  const preview = `/apps/drafts/${copy.id}/preview`;
  const approve = `/apps/drafts/${copy.id}/approve`;
  const first = await call("GET", preview);
  assert.equal(first.status, 200, JSON.stringify(first.json));
  assert.deepEqual(Object.keys(first.json), ["preview"]);
  const shown = first.json.preview;
  assert.deepEqual([shown.app, shown.name, shown.from, shown.to, shown.forms, shown.refusals, shown.nothing, shown.undo], ["shelf", "Shelf", 0, 1, 1, [], false, false]);
  assert.deepEqual(
    shown.rows.filter((one: { kind: string }) => one.kind === "field").map((one: { status: string; before: string; data: string }) => [one.status, one.before, one.data]),
    [["removed", "Pages (a number)", "3 books have one. The values are kept, not shown, and come back with Put back."]],
  );

  // From the revision before the last save: the copy goes back with the refusal.
  const late = await call("POST", approve, { rev: copy.rev, digest: shown.digest });
  assert.deepEqual([late.status, late.json.error.code, late.json.draft.rev, "preview" in late.json], [409, "stale", saved.rev, false]);
  // A press that names no review, or another one, is shown this one.
  for (const digest of [undefined, "", 7, "0".repeat(64)]) {
    const unnamed = await call("POST", approve, { rev: saved.rev, digest });
    assert.deepEqual([unnamed.status, unnamed.json.error.code, unnamed.json.preview], [409, "moved", shown], JSON.stringify(digest));
  }
  // A book saved while the review was open: "3 books have one" is no longer true.
  assert.equal((await call("POST", "/apps/shelf/records", { collection: "books", values: { title: "Persuasion", pages: 249 } })).status, 200);
  const moved = await call("POST", approve, { rev: saved.rev, digest: shown.digest });
  assert.deepEqual([moved.status, moved.json.error], [409, { message: "Something changed while you were reading. Here it is again.", code: "moved" }]);
  const fresh = moved.json.preview;
  assert.notEqual(fresh.digest, shown.digest);
  assert.match(fresh.rows.find((one: { kind: string }) => one.kind === "field").data, /^4 books have one\./);
  assert.deepEqual(fresh, (await call("GET", preview)).json.preview, "the review as it is now, with no second request to fall behind in");
  // None of those wrote anything.
  assert.equal(shelfApp().manifest.version, 0);
  assert.equal(existsSync(keptAt("shelf")), false);
  assert.equal(stored(copy.id)!.rev, saved.rev);
  assert.equal(r.getProposal(shelfApp(), holds.id)!.status, "pending");
  assert.deepEqual(store.conversationMessages(sid), []);

  const tools = registry;
  const done = await call("POST", approve, { rev: saved.rev, digest: fresh.digest });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.deepEqual(Object.keys(done.json).sort(), ["app", "putAway", "version"]);
  assert.equal(done.json.version, 1);
  // The app as it is after the press, with what the list says of it.
  assert.deepEqual([done.json.app.id, done.json.app.version, done.json.app.canChange, done.json.app.changing, done.json.app.canUndo], ["shelf", 1, true, null, true]);
  assert.deepEqual(fieldsOf(done.json.app), ["title", "genre", "notes"]);
  assert.equal(registry, tools, "no tool depends on what an app keeps, so none is built again");
  assert.deepEqual(readdirSync(keptAt("shelf")), ["0"]);
  // The working copy went with the change it was.
  assert.equal((await call("GET", `/apps/drafts/${copy.id}`)).status, 404);
  assert.equal((await call("POST", approve, { rev: saved.rev, digest: fresh.digest })).status, 404);
  assert.deepEqual((await call("GET", "/apps")).json.changes, []);

  // The row leaves with the fields the app has now, and keeps the rest.
  const now = await row();
  assert.deepEqual(now.values, { title: "Dune", genre: "novel" });
  assert.equal(now.fields.some((f: { id: string }) => f.id === "pages"), false);
  assert.equal(raw().pages, 412, "not rewritten: this is what Put back brings back");
  // The window that was open posts the whole row it was given, pages and all.
  const patched = await call("PATCH", `/apps/shelf/records/${dune.id}`, { collection: "books", values: { ...open.values, notes: "Sand" } });
  assert.equal(patched.status, 200, JSON.stringify(patched.json));
  assert.deepEqual(patched.json.row.values, { title: "Dune", genre: "novel", notes: "Sand" });
  assert.equal(raw().pages, 412);
  // Posted unchanged is what is passed over. Another value under a field
  // the app no longer has is a write to it, and is refused.
  const forged = await call("PATCH", `/apps/shelf/records/${dune.id}`, { collection: "books", values: { pages: 1 } });
  assert.equal(forged.status, 400);
  assert.equal(raw().pages, 412);

  // The form that held Pages was put away, and its conversation was told.
  const line = "Shelf changed, so the book form that was waiting here was put away: it held Pages, which the app no longer has.";
  assert.deepEqual(store.conversationMessages(sid).map((msg) => [msg.role, msg.content]), [["assistant", line]]);
  // The press answers with the same line, for a thread that is open to show at once.
  assert.deepEqual(done.json.putAway, [{ session: sid, line }]);
  assert.equal(isFormAccount(line), true, "a line the keeper's view of the thread closes the form with");
  // On record as something done, so a typed "try again" is not the request before it asked twice.
  assert.deepEqual(traces.lastTurnsCalled(sid, 1), [{ question: "(changed the app)", steps: [{ kind: "harness", name: "app_change" }] }]);
  assert.deepEqual(store.conversationMessages(other), [], "and no other conversation was");
  const away = await call("GET", `/apps/shelf/proposals/${holds.id}`);
  assert.deepEqual([away.json.status, away.json.form.status], ["discarded", "discarded"]);
  assert.equal((await call("POST", `/apps/shelf/proposals/${holds.id}/save`, { values: { title: "Solaris" } })).status, 409);
  assert.deepEqual((await call("GET", `/apps/pending?session=${sid}`)).json.forms, []);
  // The one that held nothing of it still waits. Its card was drawn before
  // the change, and saves the row as it was given it.
  assert.deepEqual((await call("GET", `/apps/pending?session=${other}`)).json.forms.map((f: { id: string }) => f.id), [fits.id]);
  const card = await call("POST", `/apps/shelf/proposals/${fits.id}/save`, { values: { ...open.values, notes: "Reread it" } });
  assert.equal(card.status, 200, JSON.stringify(card.json));
  assert.deepEqual(card.json.row.values, { title: "Dune", genre: "novel", notes: "Reread it" });
  assert.equal(raw().pages, 412);
});

test("a change that will not load is answered as failed: the app is as it was, the copy is kept, and no conversation is told anything", async () => {
  const sid = store.startSession();
  const form = r.propose(shelfApp(), { ref: "books", recordId: null, values: { title: "Ubik", notes: "Borrowed" }, sessionId: sid, request: "add Ubik, borrowed" });
  const copy = (await call("POST", "/apps/shelf/change")).json.draft;
  const saved = (await call("PUT", `/apps/drafts/${copy.id}`, { rev: copy.rev, design: without(copy.design, "notes") })).json.draft;
  const shown = (await call("GET", `/apps/drafts/${copy.id}/preview`)).json.preview;
  assert.equal(shown.forms, 1);
  const tools = registry;
  let ran = 0;
  c.setAfterWriteForTest((dir) => {
    ran++;
    writeFileSync(join(dir, "app.json"), "{ this is not an app");
  });
  const failed = await call("POST", `/apps/drafts/${copy.id}/approve`, { rev: saved.rev, digest: shown.digest }).finally(() => c.setAfterWriteForTest(null));
  assert.equal(ran, 1);
  assert.deepEqual([failed.status, failed.json.error.code, Object.keys(failed.json)], [500, "failed", ["error"]]);
  assert.match(failed.json.error.message, /Shelf is as it was, and your changes are still here\.$/);
  assert.deepEqual([shelfApp().manifest.version, fieldsOf(shelfApp())], [1, ["title", "genre", "notes"]]);
  assert.deepEqual(readdirSync(keptAt("shelf")), ["0"]);
  assert.equal(registry, tools);
  // A form put away for a change that did not happen would be a form lost.
  assert.equal(r.getProposal(shelfApp(), form.id)!.status, "pending");
  assert.deepEqual(store.conversationMessages(sid), []);
  assert.equal((await listed("shelf")).changing, copy.id);
  assert.equal(stored(copy.id)!.rev, saved.rev);

  assert.equal((await call("DELETE", `/apps/drafts/${copy.id}`)).status, 200);
  assert.equal((await call("POST", `/apps/shelf/proposals/${form.id}/discard`)).status, 200);
});

test("a field taken out is put back in the working copy, and its values are back at the press", async () => {
  const copy = (await call("POST", "/apps/shelf/change")).json.draft;
  assert.deepEqual(copy.edits, { app: "shelf", version: 1 });
  assert.deepEqual(copy.removed.map((gone: { thing: string; field: { id: string }; label: string; rows: number }) => [gone.thing, gone.field.id, gone.label, gone.rows]), [["books", "pages", "Pages", 4]]);
  const put = (body: unknown) => call("POST", `/apps/drafts/${copy.id}/put-back`, body);

  const late = await put({ rev: copy.rev + 1, thing: "books", field: "pages" });
  assert.deepEqual([late.status, late.json.error.code, late.json.draft.rev], [409, "stale", copy.rev]);
  for (const body of [{ rev: copy.rev, thing: "books", field: "weight" }, { rev: copy.rev, thing: "shelves", field: "pages" }, { rev: copy.rev, thing: "books" }, { rev: copy.rev, thing: ["books"], field: { id: "pages" } }]) {
    const refused = await put(body);
    assert.deepEqual([refused.status, refused.json], [400, { error: { message: "That field is not one that can be put back.", code: "invalid" } }], JSON.stringify(body));
  }
  assert.equal(stored(copy.id)!.rev, copy.rev);

  const back = await put({ rev: copy.rev, thing: "books", field: "pages" });
  assert.equal(back.status, 200, JSON.stringify(back.json));
  assert.deepEqual(Object.keys(back.json), ["draft"]);
  assert.deepEqual([back.json.draft.rev, back.json.draft.removed, back.json.draft.issues], [copy.rev + 1, [], []]);
  assert.deepEqual(back.json.draft.design.things[0].fields.map((f: { id: string; type: string }) => [f.id, f.type]).at(-1), ["pages", "number"], "under the id its values are kept under, after the fields there are");
  const twice = await put({ rev: copy.rev + 1, thing: "books", field: "pages" });
  assert.deepEqual([twice.status, twice.json.error.code], [400, "invalid"]);
  // Back in the copy is not back in the app.
  assert.deepEqual(fieldsOf(shelfApp()), ["title", "genre", "notes"]);

  const shown = (await call("GET", `/apps/drafts/${copy.id}/preview`)).json.preview;
  assert.deepEqual(shown.rows.filter((one: { kind: string }) => one.kind === "field").map((one: { status: string; data: string }) => [one.status, one.data]), [["added", "4 books get theirs back."]]);
  const done = await call("POST", `/apps/drafts/${copy.id}/approve`, { rev: copy.rev + 1, digest: shown.digest });
  assert.deepEqual([done.status, done.json.version], [200, 2]);
  const dune = r.listRows(shelfApp(), "books").find((row) => row.data.title === "Dune")!;
  assert.equal((await call("GET", `/apps/shelf/records/${dune.id}?collection=books`)).json.row.values.pages, 412);
});

test("Undo last change answers a working copy and its review in one, and waits for changes that are not applied", async () => {
  // Changes somebody made and has not applied are in the way.
  const copy = (await call("POST", "/apps/shelf/change")).json.draft;
  const design = { ...copy.design, things: copy.design.things.map((t: Shelved["things"][number]) => ({ ...t, fields: t.fields.map((f) => (f.id === "genre" ? { ...f, label: "Kind" } : f)) })) };
  const typed = (await call("PUT", `/apps/drafts/${copy.id}`, { rev: copy.rev, design })).json.draft;
  const inTheWay = await call("POST", "/apps/shelf/undo-change");
  assert.deepEqual([inTheWay.status, inTheWay.json], [409, { error: { message: "Shelf has changes that are not applied yet. Apply or discard them first.", code: "cannot" } }]);
  assert.equal(stored(copy.id)!.rev, typed.rev, "and they are still there");
  assert.equal((await call("DELETE", `/apps/drafts/${copy.id}`)).status, 200);

  const undo = await call("POST", "/apps/shelf/undo-change");
  assert.equal(undo.status, 200, JSON.stringify(undo.json));
  assert.deepEqual(Object.keys(undo.json).sort(), ["draft", "preview"]);
  const { draft, preview } = undo.json;
  assert.deepEqual([draft.locked, draft.edits], [true, { app: "shelf", version: 2, undo: true }]);
  assert.deepEqual([preview.app, preview.from, preview.to, preview.undo, preview.refusals], ["shelf", 2, 3, true, []]);
  assert.deepEqual(preview.rows.filter((one: { kind: string }) => one.kind === "field").map((one: { status: string; before: string }) => [one.status, one.before]), [["removed", "Pages (a number)"]]);
  // The review the editor would be given, with no second request.
  assert.deepEqual(preview, (await call("GET", `/apps/drafts/${draft.id}/preview`)).json.preview);
  // Nothing is undone yet: it is a change like any other, and the press is the same press.
  assert.deepEqual([shelfApp().manifest.version, fieldsOf(shelfApp())], [2, ["title", "genre", "notes", "pages"]]);
  assert.equal((await listed("shelf")).changing, draft.id);

  const done = await call("POST", `/apps/drafts/${draft.id}/approve`, { rev: draft.rev, digest: preview.digest });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.deepEqual([done.json.version, fieldsOf(done.json.app), done.json.app.canUndo], [3, ["title", "genre", "notes"], true]);
});

test("a change described in words is worked out by whoever the press named, saved to the working copy, and nothing more", async () => {
  assert.ok(cloud.apiProviders().some((p) => p.id === "anthropic"), "a key is held, and is no reason to use it");
  const copy = (await call("POST", "/apps/shelf/change")).json.draft;
  const path = `/apps/drafts/${copy.id}/revise`;
  const at = asked.length;

  // Refused before the model is asked.
  answer = null;
  const late = await call("POST", path, { rev: copy.rev + 1, instruction: "add a rating" });
  assert.deepEqual([late.status, late.json.error.code, late.json.draft.rev], [409, "stale", copy.rev]);
  for (const [body, code, message] of [
    [{ rev: copy.rev, instruction: "turn notes into a date" }, "cannot", "A field's kind cannot be changed. Add a new field of the kind you want; the old one and its values stay."],
    [{ rev: copy.rev }, "empty", "Say what to change."],
    [{ rev: copy.rev, instruction: { text: "add a rating" } }, "empty", "Say what to change."],
  ] as const) {
    const refused = await call("POST", path, body);
    assert.deepEqual([refused.status, refused.json], [422, { error: { message, code } }], JSON.stringify(body));
  }
  assert.equal(asked.length, at, "none of those asked a model");

  // A provider the press names with no key saved: nothing is sent, and
  // Enio's model is not asked in its place.
  const keyless = await call("POST", path, { rev: copy.rev, instruction: "add a rating", by: "openai" });
  assert.deepEqual([keyless.status, keyless.json.error.code], [422, "no_key"]);
  assert.equal(asked.length, at, "nobody was asked");

  // A provider that fails ends the press on its own sentence. Nothing is
  // saved, the key is in none of it, and nobody else is asked.
  answer = (seen) => {
    assert.equal(seen.url, ANTHROPIC);
    return new Response(JSON.stringify({ error: { message: `overloaded (key ${KEY})` } }), { status: 529 });
  };
  const failed = await call("POST", path, { rev: copy.rev, instruction: "add a rating", by: "anthropic" });
  assert.deepEqual([failed.status, failed.json.error.code], [422, "errored"], JSON.stringify(failed.json));
  assert.match(failed.json.error.message, /^Claude API did not work the change out: .*\. Nothing was changed, and Enio's own model was not asked instead\.$/);
  assert.ok(!JSON.stringify(failed.json).includes(KEY));
  assert.equal(stored(copy.id)!.rev, copy.rev);
  assert.deepEqual(asked.slice(at).map((q) => q.url), [ANTHROPIC]);

  // A reply that is no change is not asked for again: a second ask of a
  // provider is a second billed request nobody pressed for.
  answer = () => provider("I would add a rating field.");
  const unread = await call("POST", path, { rev: copy.rev, instruction: "add a rating", by: "anthropic" });
  assert.deepEqual([unread.status, unread.json.error], [422, { message: "Claude API did not answer with a change this app can take. Say it another way, or make it by hand below.", code: "floor" }]);
  assert.deepEqual(asked.slice(at).map((q) => q.url), [ANTHROPIC, ANTHROPIC]);

  // Turned on for chat is where the window's menu opens, and picks nothing
  // here: a press that names nobody, or Enio, is Enio's model.
  cloud.setCloudChat("anthropic");
  for (const by of [undefined, "enio"]) {
    script(["no", "no"]);
    const own = await call("POST", path, { rev: copy.rev, instruction: "add a shelf mark", ...(by ? { by } : {}) });
    assert.deepEqual([own.status, own.json.error.code], [422, "floor"], String(by));
  }
  cloud.setCloudChat(null);
  assert.deepEqual(asked.slice(at).map((q) => q.url), [ANTHROPIC, ANTHROPIC, LOCAL, LOCAL, LOCAL, LOCAL]);
  const before = asked.length;

  // Named, a provider is sent one text once: the fixed instructions, the
  // names of what the app keeps, and the request. What it answers is held
  // to the handles and saved like Enio's.
  const was = stored(copy.id)!.design;
  answer = (seen) => {
    assert.equal(seen.url, ANTHROPIC);
    return provider(RATING);
  };
  const cloudy = await call("POST", path, { rev: copy.rev, instruction: "add a rating", by: "anthropic" });
  assert.equal(cloudy.status, 200, JSON.stringify(cloudy.json));
  assert.deepEqual(asked.slice(before).map((q) => q.url), [ANTHROPIC]);
  const design = stored(copy.id)!;
  // The whole of what left, and it is the one function's text.
  assert.deepEqual(asked[before]!.messages, [{ role: "user", content: revise.changeText(was, "add a rating") }]);
  const sent = asked[before]!.messages[0]!.content;
  assert.ok(sent.endsWith("\n\nRequest: add a rating"), "the request, as typed, is the last of it");
  assert.match(sent, /books\.title — "Title"/);
  assert.match(sent, /^You change a small app that keeps records by listing changes to it\./);
  assert.ok(!sent.includes("Dune") && !sent.includes(KEY), "no row and no key");
  assert.deepEqual([design.rev, design.design.things[0]!.fields.map((f: { label: string }) => f.label)], [copy.rev + 1, ["Title", "Genre", "Notes", "Rating"]]);
  const done = cloudy;
  assert.deepEqual(Object.keys(done.json).sort(), ["draft", "notes"]);
  assert.ok(Array.isArray(done.json.notes));
  assert.deepEqual([done.json.draft.rev, done.json.draft.locked], [copy.rev + 1, true]);
  assert.deepEqual(done.json.draft.design.things[0].fields.map((f: { label: string }) => f.label), ["Title", "Genre", "Notes", "Rating"]);
  // Saved to the copy is not approved: the app is as it was.
  assert.deepEqual([shelfApp().manifest.version, fieldsOf(shelfApp())], [3, ["title", "genre", "notes"]]);
  assert.deepEqual(readdirSync(keptAt("shelf")).sort(), ["0", "1", "2"]);

  // A change the model could not work out saves nothing, and says so.
  script(["no", "still no"]);
  const floor = await call("POST", path, { rev: copy.rev + 1, instruction: "add a shelf mark" });
  assert.deepEqual([floor.status, floor.json], [422, { error: { message: "Enio's model could not work out that change. Make it by hand below.", code: "floor" } }]);
  assert.equal(stored(copy.id)!.rev, copy.rev + 1);
  assert.deepEqual(asked.slice(before + 1).map((q) => q.url), [LOCAL, LOCAL], "and nobody else was asked in its place");
});

test("the model is not left working out a change for a window that let go, or for a copy that was applied or discarded", async () => {
  const copy = stored((await listed("shelf")).changing)!;
  const path = `/apps/drafts/${copy.id}/revise`;
  const ask = { rev: copy.rev, instruction: "add who lent it to me" };
  const stopped = async (model: { signals: AbortSignal[] }) => {
    for (let i = 0; i < 400 && !model.signals[0]?.aborted; i++) await new Promise((done) => setTimeout(done, 5));
    assert.deepEqual(model.signals.map((s) => s.aborted), [true], "broken off, and not asked a second time");
  };

  // Cancel in the window breaks the request off and tells nobody else.
  const first = waiting(() => local(RATING));
  const stop = new AbortController();
  const sent = fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ask), signal: stop.signal }).catch(() => null);
  await first.arrived;
  stop.abort();
  await stopped(first);
  await sent;
  assert.equal(stored(copy.id)!.rev, copy.rev, "and nothing was saved");

  // Approved while the model is still writing: the copy went with the change.
  const second = waiting(() => local(RATING));
  const going = call("POST", path, ask);
  await second.arrived;
  const shown = (await call("GET", `/apps/drafts/${copy.id}/preview`)).json.preview;
  const done = await call("POST", `/apps/drafts/${copy.id}/approve`, { rev: copy.rev, digest: shown.digest });
  assert.deepEqual([done.status, done.json.version, fieldsOf(done.json.app)], [200, 4, ["title", "genre", "notes", "rating"]]);
  await stopped(second);
  const nowhere = await going;
  assert.deepEqual([nowhere.status, nowhere.json.error.code], [422, "cancelled"]);

  // Discarded while the model is still writing.
  const next = (await call("POST", "/apps/shelf/change")).json.draft;
  const third = waiting(() => local(RATING));
  const still = call("POST", `/apps/drafts/${next.id}/revise`, { rev: next.rev, instruction: "add who lent it to me" });
  await third.arrived;
  assert.equal((await call("DELETE", `/apps/drafts/${next.id}`)).status, 200);
  await stopped(third);
  assert.equal((await still).status, 422);
  assert.deepEqual((await call("GET", "/apps")).json.changes, []);
  assert.equal(shelfApp().manifest.version, 4);
});

test("a working copy the app has moved on from is answered with the copy on every press, and can still be discarded", async () => {
  const at = asked.length;
  answer = null;
  const copy = (await call("POST", "/apps/shelf/change")).json.draft;
  // As it reads once the app was changed some other way: started from a version the app is no longer at.
  const file = join(dr.draftsDir(), copy.id, "draft.json");
  writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>), edits: { app: "shelf", version: 2 } }));
  for (const [method, path, body] of [
    ["GET", "preview", undefined],
    ["POST", "approve", { rev: copy.rev, digest: "0".repeat(64) }],
    ["POST", "put-back", { rev: copy.rev, thing: "books", field: "pages" }],
    ["POST", "revise", { rev: copy.rev, instruction: "add a rating" }],
  ] as const) {
    const refused = await call(method, `/apps/drafts/${copy.id}/${path}`, body);
    assert.deepEqual([refused.status, refused.json.error.code, refused.json.draft?.id, refused.json.draft?.stale], [409, "stale", copy.id, true], path);
    assert.match(refused.json.error.message, /^Shelf changed since these changes were started\./, path);
  }
  const save = await call("PUT", `/apps/drafts/${copy.id}`, { rev: copy.rev, design: copy.design });
  assert.deepEqual([save.status, save.json.draft.stale], [409, true]);
  assert.equal(asked.length, at, "no model was asked about changes that can only be discarded");
  assert.equal(shelfApp().manifest.version, 4);
  assert.deepEqual((await call("DELETE", `/apps/drafts/${copy.id}`)).json, { discarded: copy.id });
  assert.equal((await listed("shelf")).changing, null);
});

/**
 * What a press that died after design.json and before app.json leaves in
 * an app that was never changed: the three filed under the version the
 * app still has, and a design that app.json was not made from.
 */
function cutOffIn(dir: string): void {
  mkdirSync(join(dir, ".versions", "0"), { recursive: true });
  for (const file of ["app.json", "SKILL.md", "design.json"]) writeFileSync(join(dir, ".versions", "0", file), readFileSync(join(dir, file)));
  const design = JSON.parse(readFileSync(join(dir, "design.json"), "utf8")) as Shelved;
  design.things[0]!.fields[1]!.label = "Length";
  writeFileSync(join(dir, "design.json"), JSON.stringify(design));
}

test("an app cut off in the middle of a change is put right before the list calls it edited by hand", async () => {
  const id = await madeApp(shelf("Ledger", "bill", "bills"), [{ title: "Rent", pages: 2 }]);
  const dir = join(m.appsDir(), id);
  const cutOff = (): void => cutOffIn(dir);
  cutOff();
  assert.equal(v.cannotChange(m.appById(id)!), "Ledger's file was edited by hand, so it cannot be changed here.", "what it would be called, for ever");
  const mended = await listed(id);
  assert.deepEqual([mended.canChange, mended.whyNot, mended.canUndo], [true, null, false]);
  assert.equal(existsSync(join(dir, ".versions", "0")), false);

  cutOff();
  const started = await call("POST", `/apps/${id}/change`);
  assert.equal(started.status, 200, JSON.stringify(started.json));
  assert.equal(started.json.draft.design.things[0].fields[1].label, "Pages", "the copy is of the app as it was before the press that died");
  assert.equal(existsSync(join(dir, ".versions", "0")), false);
});

test("removing an app takes the changes that were not applied with it", async () => {
  const copy = (await listed("ledger")).changing;
  assert.ok(stored(copy));
  const removed = await call("DELETE", "/apps/ledger");
  assert.equal(removed.status, 200, JSON.stringify(removed.json));
  // Left behind, they would be the changes of whatever app is next called ledger.
  assert.equal(stored(copy), null);
  assert.deepEqual((await call("GET", "/apps")).json.changes, []);
  // And the app with its rows is gone for good: nothing to put back.
  assert.equal(removed.json.deleted, true);
  assert.deepEqual([m.appById("ledger"), existsSync(join(m.appsDir(), "ledger")), dr.removedApps().some((a) => a.id === "ledger")], [null, false, false]);
});

/* ─────────────────────────────────── what a change leaves at its edges ── */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Answer = { status: number; json: any };
/** A change made the way the window makes one: started, edited, saved,
 *  reviewed, and approved unless the review refuses it (`done` is null). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function changeTo(id: string, edit: (design: any) => void): Promise<{ copy: any; preview: any; done: Answer | null }> {
  const started = await call("POST", `/apps/${id}/change`);
  assert.equal(started.status, 200, JSON.stringify(started.json));
  const design = JSON.parse(JSON.stringify(started.json.draft.design));
  edit(design);
  const saved = await call("PUT", `/apps/drafts/${started.json.draft.id}`, { rev: started.json.draft.rev, design });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  const copy = saved.json.draft;
  const seen = await call("GET", `/apps/drafts/${copy.id}/preview`);
  assert.equal(seen.status, 200, JSON.stringify(seen.json));
  const preview = seen.json.preview;
  const done = preview.refusals.length > 0 ? null : await call("POST", `/apps/drafts/${copy.id}/approve`, { rev: copy.rev, digest: preview.digest });
  return { copy, preview, done };
}
type Fielded = { things: Array<{ fields: Array<{ id: string; label: string; type: string; options?: Array<{ value: string; label: string }> }> }> };
const turnsOf = (session: string): number => (getDb().prepare("SELECT count(*) AS n FROM turns WHERE session_id = ?").get(session) as { n: number }).n;

test("a row's Undo names the version of the app it was handed out at, and is refused once the app was changed", async () => {
  const id = await madeApp(shelf("Tapes", "tape", "tapes"), [{ title: "Low", genre: "novel" }]);
  const tapes = () => m.appById(id)!;
  const tape = r.listRows(tapes(), "tapes")[0]!;
  const genre = (): unknown => r.getRow(tapes(), "tapes", tape.id)!.data.genre;
  const save = (value: string) => call("PATCH", `/apps/${id}/records/${tape.id}`, { collection: "tapes", values: { genre: value } });

  // The window saves the tape as Essays, and its Undo bar holds this.
  const saved = await save("essays");
  assert.deepEqual(saved.json.undo, { app: id, seq: saved.json.undo.seq, version: 0 });

  // Novel leaves the app while the bar is still on screen: no tape is one.
  const noNovel = await changeTo(id, (design: Fielded) => {
    const field = design.things[0]!.fields.find((f) => f.id === "genre")!;
    field.options = field.options!.filter((o) => o.value !== "novel");
  });
  assert.equal(noNovel.done?.status, 200, JSON.stringify(noNovel.done?.json ?? noNovel.preview.refusals));
  assert.equal(tapes().manifest.version, 1);

  // Pressed now it would put Novel back into a row of an app that no longer lists it.
  const late = await call("POST", `/apps/${id}/undo`, saved.json.undo);
  assert.deepEqual([late.status, late.json], [409, { error: { message: "Tapes was changed since, so that can no longer be undone." } }]);
  assert.equal(genre(), "essays", "and nothing was written");
  assert.equal(r.lastChange(tapes())!.seq, saved.json.undo.seq, "the change is still the newest, not undone");

  // A write answered since the change names the version the app is at, and is taken back.
  const again = await save("");
  assert.deepEqual([again.status, again.json.undo.version], [200, 1]);
  assert.equal((await call("POST", `/apps/${id}/undo`, again.json.undo)).status, 200);
  assert.equal(genre(), "essays");
  // A press that names no version is taken as it always was.
  const plain = await save("");
  assert.equal((await call("POST", `/apps/${id}/undo`, { seq: plain.json.undo.seq })).status, 200);
  assert.equal(genre(), "essays");
  // Adding and deleting a row hand out the same.
  const made = await call("POST", `/apps/${id}/records`, { collection: "tapes", values: { title: "Heroes" } });
  assert.equal(made.json.undo.version, 1);
  assert.equal((await call("DELETE", `/apps/${id}/records/${made.json.row.id}?collection=tapes`)).json.undo.version, 1);
});

test("a value sent under the id of a field that was taken out is refused, not filed under a newer field of its name", async () => {
  const id = await madeApp(shelf("Cards", "card", "cards"), [{ title: "Ace", pages: 412 }]);
  const cards = () => m.appById(id)!;
  const ace = r.listRows(cards(), "cards")[0]!;
  const raw = () => r.getRow(cards(), "cards", ace.id)!.data;
  // Pages, a number, is taken out; later a Pages that is a line of text is added.
  assert.equal((await changeTo(id, (design: Fielded) => void (design.things[0]!.fields = design.things[0]!.fields.filter((f) => f.id !== "pages")))).done?.status, 200);
  assert.equal((await changeTo(id, (design: Fielded) => void design.things[0]!.fields.push({ id: "", label: "Pages", type: "text" }))).done?.status, 200);
  assert.deepEqual(fieldsOf(cards()), ["title", "genre", "notes", "pages_2"], "an id is not given out a second time");

  // A window that drew the card before either change still holds `pages`.
  const patched = await call("PATCH", `/apps/${id}/records/${ace.id}`, { collection: "cards", values: { pages: 500 } });
  assert.equal(patched.status, 400, JSON.stringify(patched.json));
  assert.deepEqual(raw(), { title: "Ace", pages: 412 }, "the row is as it was: nothing under the newer field");
  const posted = await call("POST", `/apps/${id}/records`, { collection: "cards", values: { title: "Two", pages: 474 } });
  assert.equal(posted.status, 400, JSON.stringify(posted.json));
  assert.equal(r.listRows(cards(), "cards").length, 1);
  // By the label neither: that reading is for a model's call, never for a form.
  assert.equal((await call("PATCH", `/apps/${id}/records/${ace.id}`, { collection: "cards", values: { Pages: "500" } })).status, 400);
  assert.deepEqual(raw(), { title: "Ace", pages: 412 });

  // Posted back as it is stored is still passed over, and the newer field takes a value under its own id.
  const whole = await call("PATCH", `/apps/${id}/records/${ace.id}`, { collection: "cards", values: { title: "Ace", pages: 412, pages_2: "500" } });
  assert.equal(whole.status, 200, JSON.stringify(whole.json));
  assert.deepEqual(raw(), { title: "Ace", pages: 412, pages_2: "500" });
});

test("a write the disk refuses is answered in fixed words, and what was thrown goes to the log", { skip: process.getuid?.() === 0 ? "root writes where it likes" : false }, async () => {
  const id = await madeApp(shelf("Charts", "chart", "charts"), [{ title: "Peru", pages: 2 }]);
  const CHANGES = "The changes could not be written.";
  const logged: string[] = [];
  const realError = console.error;
  console.error = (...said: unknown[]): void => void logged.push(said.map(String).join(" "));
  const locked: string[] = [];
  const lock = (dir: string): void => {
    chmodSync(dir, 0o555);
    locked.push(dir);
  };
  const unlock = (): void => {
    for (const dir of locked.splice(0)) chmodSync(dir, 0o755);
  };
  /** The whole answer: a sentence and its code, with no room for a path. */
  const refused = (res: Answer, words: string, what: string): void => assert.deepEqual([res.status, res.json], [500, { error: { message: words, code: "failed" } }], what);
  try {
    const copy = (await call("POST", `/apps/${id}/change`)).json.draft;
    const saved = (await call("PUT", `/apps/drafts/${copy.id}`, { rev: copy.rev, design: without(copy.design, "pages") })).json.draft;

    // The working copy's own folder.
    lock(join(dr.draftsDir(), copy.id));
    refused(await call("PUT", `/apps/drafts/${copy.id}`, { rev: saved.rev, design: copy.design }), CHANGES, "a save");
    refused(await call("POST", `/apps/drafts/${copy.id}/put-back`, { rev: saved.rev, thing: "charts", field: "pages" }), CHANGES, "a field put back");
    // A change described in words is saved to the same folder: the model
    // answers, and its answer has nowhere to be kept.
    const at = asked.length;
    script([JSON.stringify({ ops: [{ op: "add_field", thing: "charts", label: "Rating", type: "number" }] })]);
    refused(await call("POST", `/apps/drafts/${copy.id}/revise`, { rev: saved.rev, instruction: "add a rating" }), CHANGES, "a change described in words");
    assert.equal(asked.length, at + 1, "the model was asked, so it was the save that failed");
    unlock();
    assert.equal(stored(copy.id)!.rev, saved.rev, "and the copy is as it was");

    // An app still being made is not "the changes".
    const plain = await newDraft(shelf("Globes", "globe", "globes"));
    lock(join(dr.draftsDir(), plain.id));
    refused(await call("PUT", `/apps/drafts/${plain.id}`, { rev: plain.rev, design: plain.design }), "The draft could not be written.", "a draft's save");
    unlock();
    assert.equal((await call("DELETE", `/apps/drafts/${plain.id}`)).status, 200);

    // A new working copy with nowhere to be written, for a change and for an undo.
    const shown = (await call("GET", `/apps/drafts/${copy.id}/preview`)).json.preview;
    assert.equal((await call("POST", `/apps/drafts/${copy.id}/approve`, { rev: saved.rev, digest: shown.digest })).status, 200);
    lock(dr.draftsDir());
    refused(await call("POST", `/apps/${id}/change`), CHANGES, "Change");
    refused(await call("POST", `/apps/${id}/undo-change`), CHANGES, "Undo last change");
    unlock();
    assert.equal((await listed(id)).changing, null, "nothing was started");
  } finally {
    unlock();
    console.error = realError;
  }
  // What the system said, with the file it could not write, is in the log and nowhere else.
  assert.equal(logged.length, 6, logged.join("\n"));
  for (const line of logged) assert.match(line, /^\[apps\] .*(EACCES|EPERM)/);
  assert.ok(logged.every((line) => line.includes(dr.draftsDir())), "the log names the file");
});

test("with the apps folder itself not writable, adding and removing say what happened in words, and what was thrown goes to the log", { skip: process.getuid?.() === 0 ? "root writes where it likes" : false }, async () => {
  // Three presses the test above does not reach, each of which answered
  // with the system's own line: an Add whose reason was already worked out
  // and then lost to the index ("attempt to write a readonly database"),
  // and an app added or removed whose copy or move threw with the place on
  // this computer in it.
  const id = await madeApp(shelf("Stamps", "stamp", "stamps"), [{ title: "Penny Black", pages: 1 }]);
  const plain = await newDraft(shelf("Kites", "kite", "kites"));
  // An app that comes with Enio and is not added yet: made up, and shipped
  // from a folder of its own for as long as the press takes.
  const shippedFrom = mkdtempSync(join(tmpdir(), "enio-shipped-"));
  mkdirSync(join(shippedFrom, "almanac"));
  const almanac = { id: "almanac", name: "Almanac", description: "What happened when.", icon: "box", version: 1, collections: [{ id: "entries", label: "Entries", singular: "entry", plural: "entries", titleField: "what", fields: [{ id: "what", label: "What", type: "text", required: true }] }] };
  writeFileSync(join(shippedFrom, "almanac", "app.json"), JSON.stringify(almanac));
  const shippedWas = process.env.ENIO_BUILTIN_APPS;
  const logged: string[] = [];
  const realError = console.error;
  console.error = (...said: unknown[]): void => void logged.push(said.map(String).join(" "));
  chmodSync(m.appsDir(), 0o555);
  try {
    const add = await call("POST", `/apps/drafts/${plain.id}/add`, { rev: plain.rev });
    assert.deepEqual([add.status, add.json], [500, { error: { message: "The app could not be put in place. Nothing was added of it, and the draft is as it was." } }]);

    process.env.ENIO_BUILTIN_APPS = shippedFrom;
    const brought = await call("POST", "/apps/install", { id: "almanac" });
    assert.deepEqual([brought.status, brought.json], [500, { error: { message: "The app could not be added.", code: "failed" } }]);
    if (shippedWas === undefined) delete process.env.ENIO_BUILTIN_APPS;
    else process.env.ENIO_BUILTIN_APPS = shippedWas;

    const removed = await call("DELETE", `/apps/${id}`);
    assert.deepEqual([removed.status, removed.json], [500, { error: { message: "Stamps could not be deleted. It is as it was.", code: "failed" } }]);
  } finally {
    chmodSync(m.appsDir(), 0o755);
    if (shippedWas === undefined) delete process.env.ENIO_BUILTIN_APPS;
    else process.env.ENIO_BUILTIN_APPS = shippedWas;
    console.error = realError;
    rmSync(shippedFrom, { recursive: true, force: true });
  }
  // What the system said is in the log, each line with what could not be written.
  assert.ok(logged.length >= 4, logged.join("\n"));
  for (const line of logged) assert.match(line, /^\[apps\] .*(EACCES|EPERM|readonly)/);
  assert.ok(logged.some((line) => line.includes(m.appsDir())), "the log names the place");

  // Nothing was added, nothing was taken away, and the same presses go
  // through once the folder can be written.
  assert.deepEqual([m.appById("almanac"), existsSync(join(m.appsDir(), "almanac")), existsSync(join(m.appsDir(), "kites"))], [null, false, false]);
  assert.equal(stored(plain.id)!.rev, plain.rev, "the draft is as it was");
  assert.equal(r.listRows(m.appById(id)!, "stamps").length, 1);
  const added = await call("POST", `/apps/drafts/${plain.id}/add`, { rev: plain.rev });
  assert.deepEqual([added.status, added.json.app], [200, "kites"]);
  for (const one of [id, "kites"]) assert.equal((await call("DELETE", `/apps/${one}`)).status, 200);
});

test("a working copy left open across a press that was cut off is read against the app put right", async () => {
  const id = await madeApp(shelf("Atlas", "map", "maps"), [{ title: "Peru", pages: 2 }]);
  const dir = join(m.appsDir(), id);
  const kept = join(dir, ".versions", "0");
  const copy = (await call("POST", `/apps/${id}/change`)).json.draft;
  const at = asked.length;
  answer = null;

  // The editor stayed open across the restart, and nothing has asked for the list since.
  cutOffIn(dir);
  assert.match(v.cannotChange(m.appById(id)!) ?? "", /cannot be changed here\.$/, "what the copy would be held against, unmended");
  const read = await call("GET", `/apps/drafts/${copy.id}`);
  assert.deepEqual([read.status, read.json.draft.stale, read.json.draft.issues], [200, undefined, []]);
  assert.equal(existsSync(kept), false, "the app was put right first");

  cutOffIn(dir);
  const saved = await call("PUT", `/apps/drafts/${copy.id}`, { rev: copy.rev, design: copy.design });
  assert.deepEqual([saved.status, saved.json.draft?.rev, saved.json.draft?.stale], [200, copy.rev + 1, undefined], JSON.stringify(saved.json.error));

  // Refused for what was asked, not for an app "edited by hand".
  cutOffIn(dir);
  const put = await call("POST", `/apps/drafts/${copy.id}/put-back`, { rev: copy.rev + 1, thing: "maps", field: "weight" });
  assert.deepEqual([put.status, put.json.error.code], [400, "invalid"]);

  // And the model is asked about a copy that can take its answer.
  cutOffIn(dir);
  script([JSON.stringify({ ops: [{ op: "add_field", thing: "maps", label: "Rating", type: "number" }] })]);
  const revised = await call("POST", `/apps/drafts/${copy.id}/revise`, { rev: copy.rev + 1, instruction: "add a rating" });
  assert.equal(revised.status, 200, JSON.stringify(revised.json));
  assert.deepEqual(revised.json.draft.design.things[0].fields.map((f: { label: string }) => f.label), ["Title", "Pages", "Genre", "Notes", "Rating"]);
  assert.deepEqual(asked.slice(at).map((q) => q.url), [LOCAL]);
  assert.equal(existsSync(kept), false);
  assert.equal((JSON.parse(readFileSync(join(dir, "design.json"), "utf8")) as Shelved).things[0]!.fields[1]!.label, "Pages", "the app is as it was before the press that died");
  assert.equal((await call("DELETE", `/apps/drafts/${copy.id}`)).status, 200);
});

const coins = () => m.appById("coins")!;
const formIn = (session: string, values: Record<string, unknown>, ref = "coins") => r.propose(coins(), { ref, recordId: null, values, sessionId: session, request: null });
const statusOf = (form: { id: string }): string => r.getProposal(coins(), form.id)!.status;
/**
 * A form whose conversation was deleted from under it and left it waiting:
 * what every such form was before a conversation took its forms with it,
 * and what a card still on screen is when its conversation is deleted
 * somewhere else. Deleted by the store alone, which knows nothing of forms.
 */
const leftBehind = (values: Record<string, unknown>, ref = "coins") => {
  const session = store.startSession();
  const left = formIn(session, values, ref);
  store.discardConversation(session, { keepFacts: false });
  assert.equal(statusOf(left), "pending");
  return { id: left.id, session };
};
const putAwayFor = (label: string): string => `Coins changed, so the coin form that was waiting here was put away: it held ${label}, which the app no longer has.`;

test("a conversation that is deleted takes its waiting forms with it", async () => {
  assert.equal(await madeApp(shelf("Coins", "coin", "coins"), [{ title: "Penny", pages: 1, genre: "novel" }]), "coins");
  // Deleted the way the window deletes one: the form goes first, unsaved.
  const here = store.startSession();
  const elsewhere = store.startSession();
  store.logMessage(here, "user", "add a dime");
  const mine = formIn(here, { title: "Dime" });
  const theirs = formIn(elsewhere, { title: "Nickel" });
  assert.equal(store.conversationExists(here), true);
  const gone = deleteConversation(here, { keepFacts: false });
  assert.deepEqual([gone.discarded, gone.deletedMessages, store.conversationExists(here)], [here, 1, false]);
  assert.deepEqual([statusOf(mine), statusOf(theirs)], ["discarded", "pending"], "and no other conversation's");
  assert.equal(r.listRows(coins(), "coins").length, 1, "put away, not saved");
  assert.equal(turnsOf(here), 0);
  // A conversation that is not there is deleted like any other: nothing here can fail it.
  assert.equal(deleteConversation(here, { keepFacts: false }).deletedMessages, 0);
  assert.equal((await call("POST", `/apps/coins/proposals/${theirs.id}/discard`)).status, 200);
});

test("a form put away for a conversation that is gone tells nobody, and nothing is on record for that conversation", async () => {
  const live = store.startSession();
  const stays = formIn(live, { title: "Nickel", pages: 5 });
  const lost = leftBehind({ title: "Franc", pages: 9 });

  const pages = await changeTo("coins", (design: Fielded) => void (design.things[0]!.fields = design.things[0]!.fields.filter((f) => f.id !== "pages")));
  assert.equal(pages.done?.status, 200, JSON.stringify(pages.done?.json ?? pages.preview.refusals));
  assert.equal(turnsOf(lost.session), 0, "a turn would be a record of a conversation the person deleted");
  assert.deepEqual(pages.done!.json.putAway, [{ session: live, line: putAwayFor("Pages") }], "only a line that was written is answered");
  assert.deepEqual(store.conversationMessages(live).map((msg) => msg.content), [putAwayFor("Pages")]);
  assert.deepEqual([statusOf(lost), statusOf(stays)], ["discarded", "discarded"]);
  assert.equal(pages.preview.forms, 1, "and the review counted the one form somebody can still reach");

  // A conversation deleted while the review is open. The press is shown
  // the review again, one form fewer, and then tells the conversation
  // that is there and no other.
  const soon = store.startSession();
  const late = formIn(soon, { title: "Lira", notes: "Worn" });
  const also = formIn(live, { title: "Mark", notes: "Mint" });
  const copy = (await call("POST", "/apps/coins/change")).json.draft;
  const saved = (await call("PUT", `/apps/drafts/${copy.id}`, { rev: copy.rev, design: without(copy.design, "notes") })).json.draft;
  const shown = (await call("GET", `/apps/drafts/${copy.id}/preview`)).json.preview;
  assert.equal(shown.forms, 2);
  store.discardConversation(soon, { keepFacts: false });
  const moved = await call("POST", `/apps/drafts/${copy.id}/approve`, { rev: saved.rev, digest: shown.digest });
  assert.deepEqual([moved.status, moved.json.error.code, moved.json.preview.forms], [409, "moved", 1]);
  const done = await call("POST", `/apps/drafts/${copy.id}/approve`, { rev: saved.rev, digest: moved.json.preview.digest });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.deepEqual(done.json.putAway, [{ session: live, line: putAwayFor("Notes") }]);
  assert.deepEqual([statusOf(late), statusOf(also)], ["discarded", "discarded"]);
  assert.deepEqual([turnsOf(soon), turnsOf(live)], [0, 2]);
});

test("a form left waiting by a deleted conversation is in nobody's way: an option can go, and the last change can be undone", async () => {
  // It alone holds Essays. Left counted, Essays could not be taken out:
  // "save or discard it first", with no way to do either.
  const essays = leftBehind({ title: "Franc", genre: "essays" });
  const noEssays = await changeTo("coins", (design: Fielded) => {
    const field = design.things[0]!.fields.find((f) => f.id === "genre")!;
    field.options = field.options!.filter((o) => o.value !== "essays");
  });
  assert.deepEqual([noEssays.preview.refusals, noEssays.preview.forms, noEssays.done?.status], [[], 0, 200]);
  assert.equal(statusOf(essays), "discarded");

  // The same for Undo of a thing that was added, which a form for it refuses.
  assert.equal((await changeTo("coins", (design: Fielded) => void design.things.push({ singular: "tray", plural: "trays", calledBy: "name", fields: [{ label: "Name", type: "text" }] } as never))).done?.status, 200);
  const tray = leftBehind({ name: "Oak" }, coins().collections.find((one) => one.singular === "tray")!.id);
  const undo = await call("POST", "/apps/coins/undo-change");
  assert.equal(undo.status, 200, JSON.stringify(undo.json.error));
  assert.deepEqual(undo.json.preview.refusals, []);
  assert.equal(statusOf(tray), "discarded");
  assert.equal((await call("DELETE", `/apps/drafts/${undo.json.draft.id}`)).status, 200);
  // Put away with nothing said, there being nowhere to say it.
  for (const session of [essays.session, tray.session]) assert.equal(turnsOf(session), 0);
});

test("a form saved or discarded after its conversation was deleted is answered as what happened, and leaves no trace of the conversation", async () => {
  // A card still on screen when its conversation is deleted somewhere else.
  const kept = leftBehind({ title: "Lira" });
  const dropped = leftBehind({ title: "Mark" });

  // A conversation that is gone is looked for, not found out by a message
  // the store refuses: nothing here is a fault, so nothing is logged as one.
  const logged: string[] = [];
  const realError = console.error;
  console.error = (...said: unknown[]): void => void logged.push(said.map(String).join(" "));
  try {
    const saved = await call("POST", `/apps/coins/proposals/${kept.id}/save`, { values: { title: "Lira" } });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    assert.deepEqual([saved.json.form.status, saved.json.reply, saved.json.row.title], ["saved", "You saved Lira to Coins.", "Lira"]);
    assert.equal(r.listRows(coins(), "coins").filter((row) => row.data.title === "Lira").length, 1);
    const discarded = await call("POST", `/apps/coins/proposals/${dropped.id}/discard`);
    assert.equal(discarded.status, 200, JSON.stringify(discarded.json));
    assert.deepEqual([discarded.json.form.status, discarded.json.reply], ["discarded", "You discarded the new coin. Nothing in Coins changed."]);
  } finally {
    console.error = realError;
  }
  assert.deepEqual(logged, [], "asked whether the conversation was there, and written to only then");

  for (const session of [kept.session, dropped.session]) {
    assert.equal(turnsOf(session), 0);
    assert.deepEqual(store.conversationMessages(session), []);
  }
});

test("an app that keeps nothing is added with the automation it owns, scheduled as picked, and the schedule is a switch no run has a say in", async () => {
  const pipelines = await import("./pipelines.js");
  const tasks = await import("./tasks.js");
  // The person's own automation of the same name: saving another under it
  // would be saving over it.
  const theirs = pipelines.savePipeline({ name: "Good morning", description: "", nodes: [{ id: "n1", abilityId: "prompt", prompt: "theirs" }], edges: [] });

  const draft = await newDraft({ name: "Good morning", things: [] });
  assert.ok(draft.issues.length > 0, "with nothing kept and nothing done there is no app to add");
  const kept = await call("PUT", `/apps/drafts/${draft.id}/does`, { does: { prompt: "Say good morning in a randomly chosen language.", cron: "30 7 * * 1-5" } });
  assert.equal(kept.status, 200, JSON.stringify(kept.json));
  assert.deepEqual(kept.json.draft.issues, [], JSON.stringify(kept.json.draft.issues));
  assert.equal(kept.json.draft.rev, draft.rev, "what it does is no part of the design and moves no revision");
  // A schedule the window's pickers could not have written is not kept.
  const odd = await call("PUT", `/apps/drafts/${draft.id}/does`, { does: { prompt: "x", cron: "*/1 * * * *" } });
  assert.equal(odd.json.does?.cron, "0 8 * * *");
  await call("PUT", `/apps/drafts/${draft.id}/does`, { does: { prompt: "Say good morning in a randomly chosen language.", cron: "30 7 * * 1-5" } });

  const before = held();
  const added = await call("POST", `/apps/drafts/${draft.id}/add`, { rev: draft.rev });
  assert.equal(added.status, 200, JSON.stringify(added.json));
  assert.equal(added.json.note, undefined);
  const id = added.json.app as string;
  assert.deepEqual(heldAtAnswer, before, "an app with no rows brings no tool");

  const app = (await call("GET", `/apps/${id}`)).json.app;
  const own = app.automation;
  assert.ok(own, JSON.stringify(app));
  assert.equal(own.prompt, "Say good morning in a randomly chosen language.");
  assert.equal(own.cron, "30 7 * * 1-5");
  // On from Add: the person picked when, and pressed Add on it. No run comes first.
  assert.equal(own.scheduled, true);
  assert.equal(own.ran, false);
  assert.notEqual(own.pipeline, theirs.id);
  assert.equal(own.name, "Good morning 2");
  assert.equal(pipelines.getPipeline(theirs.id)?.nodes[0]?.prompt, "theirs", "the person's own automation is as it was");
  assert.deepEqual(JSON.parse(readFileSync(join(m.appsDir(), id, "automation.json"), "utf8")), { pipeline: own.pipeline, cron: "30 7 * * 1-5" });

  // It is never the app a turn is in: there is nothing in it to ask about.
  assert.equal(m.appsWithData().some((a) => a.id === id), false);

  const first = tasks.getTask(`auto-${own.pipeline}`);
  assert.deepEqual([first?.schedule, first?.enabled, first?.pipeline], ["30 7 * * 1-5", true, "Good morning 2"]);

  getDb()
    .prepare(`INSERT INTO pipeline_runs (id, pipeline_id, started_at, finished_at, status, node_results) VALUES (?, ?, ?, ?, 'succeeded', ?)`)
    .run("run-good-morning", own.pipeline, 1000, 2000, JSON.stringify([{ nodeId: "n1", status: "succeeded", reply: "Bom dia! (Portuguese)" }]));
  // A run is shown, and changes nothing about the schedule either way.
  const ran = (await call("GET", `/apps/${id}`)).json.app.automation;
  assert.deepEqual([ran.ran, ran.scheduled], [true, true]);
  assert.deepEqual(ran.runs.map((run: { replies: string[] }) => run.replies), [["Bom dia! (Portuguese)"]]);
  const task = tasks.getTask(`auto-${own.pipeline}`);
  assert.equal(task?.schedule, "30 7 * * 1-5");
  assert.equal(task?.enabled, true);

  // When it runs on its schedule the person is told what it said, under the
  // app's name, by the harness. An automation no app owns tells nobody.
  const said: Array<[string, string]> = [];
  const tell = async (title: string, body: string): Promise<void> => void said.push([title, body]);
  answer = () => local("Bom dia!\n(Portuguese)");
  const fired = await tasks.runTask(tasks.getTask(`auto-${own.pipeline}`)!, () => {}, tell);
  assert.equal(fired.status, "ok", fired.error ?? "");
  assert.deepEqual(said, [["Good morning", "Bom dia! (Portuguese)"]]);
  tasks.addTask({ name: "theirs-daily", pipeline: "Good morning", schedule: "0 9 * * *" });
  assert.equal((await tasks.runTask(tasks.getTask("theirs-daily")!, () => {}, tell)).status, "ok");
  assert.equal(said.length, 1, "the person's own automation is as quiet as it was");
  // A run that did not work says so, under the same name.
  answer = () => new Response("no", { status: 500 });
  const broke = await tasks.runTask(tasks.getTask(`auto-${own.pipeline}`)!, () => {}, tell);
  assert.equal(broke.status, "error");
  assert.equal(said.length, 2);
  assert.deepEqual([said[1]![0], said[1]![1].startsWith("It did not work this time:")], ["Good morning", true], said[1]![1]);
  answer = null;
  tasks.removeTask("theirs-daily");

  // Asked for by name in the conversation, it runs as Run now does: the
  // harness reads the request, runs the app's own automation and writes
  // what it said into the thread. The person has an automation of the same
  // name, so the app is run only when "app" is said.
  const { runTurn } = await import("./agent.js");
  const chat = store.startSession();
  const labels: Array<{ id: string; name: string }> = [];
  const shown: string[] = [];
  const runsBefore = pipelines.listRuns(own.pipeline).length;
  const theirsBefore = pipelines.listRuns(theirs.id).length;
  answer = () => local("Buongiorno!\n(Italian)");
  const history: Array<{ role: string; content: string }> = [];
  const turn = await runTurn("Run the Good morning app now", history as never, registry, chat, {
    onApp: (app) => void labels.push(app),
    onContent: (text) => void shown.push(text),
  });
  assert.equal(turn.reply, "I ran Good morning. It said:\n\nBuongiorno!\n(Italian)");
  assert.equal(shown.join(""), turn.reply, "only the harness's account is shown: a step's stream is not the reply");
  assert.deepEqual(labels, [{ id, name: "Good morning" }], "the reply is the app's");
  assert.equal(pipelines.listRuns(own.pipeline).length, runsBefore + 1);
  assert.equal(pipelines.listRuns(theirs.id).length, theirsBefore, "the person's own automation of that name did not run");
  assert.equal(tasks.getTask(`auto-${own.pipeline}`)?.enabled, true, "a run asked for changes nothing about the schedule");
  assert.deepEqual(history.map((h) => h.role), ["user", "assistant"]);
  // Reopened, the reply is still labelled with the app.
  const reopened = store.conversationMessages(chat).filter((msg) => msg.role === "assistant");
  assert.deepEqual(reopened.at(-1)?.app, { id, name: "Good morning" });
  // A run that did not work is said not to have, in the same place.
  answer = () => new Response("no", { status: 500 });
  const brokeHere = await runTurn("run the Good morning app", [], registry, chat, {});
  assert.match(brokeHere.reply, /^I ran Good morning and it did not work/);
  assert.ok(!/It said/.test(brokeHere.reply));
  answer = null;

  // Off again from the same place, with what was picked kept, and on again.
  const off = await call("DELETE", `/apps/${id}/automation/schedule`);
  assert.equal(off.status, 200, JSON.stringify(off.json));
  assert.deepEqual([off.json.app.automation.scheduled, off.json.app.automation.cron], [false, "30 7 * * 1-5"]);
  assert.equal(tasks.getTask(`auto-${own.pipeline}`), null);
  assert.equal((await call("POST", `/apps/${id}/automation/schedule`)).json.app.automation.scheduled, true);

  // Deleted: the automation it owns goes with it, its schedule and its runs
  // too, and the person's own automation of the same name is not touched.
  const removed = await call("DELETE", `/apps/${id}`);
  assert.equal(removed.status, 200, JSON.stringify(removed.json));
  assert.equal(tasks.getTask(`auto-${own.pipeline}`), null);
  assert.equal(pipelines.getPipeline(own.pipeline), null, "the automation does not outlive its app");
  assert.deepEqual(pipelines.listRuns(own.pipeline), []);
  assert.equal(pipelines.getPipeline(theirs.id)?.nodes[0]?.prompt, "theirs");
  assert.equal(existsSync(join(m.appsDir(), id)), false);

  // An app that is not there, and one with nothing of its own to run.
  assert.equal((await call("POST", `/apps/${id}/automation/schedule`)).status, 404);
  assert.equal((await call("POST", "/apps/contacts/automation/schedule")).status, 404);
});

test("what an app does is not kept for a change to an app, and an app that keeps things can do something too", async () => {
  const draft = await newDraft({ name: "Plants", things: [{ singular: "plant", plural: "plants", calledBy: "Name", fields: [{ label: "Name", type: "text", required: true }] }], example: "Add a new plant" });
  assert.deepEqual(draft.issues, [], JSON.stringify(draft.issues));
  await call("PUT", `/apps/drafts/${draft.id}/does`, { does: { prompt: "Tell me which plants to water.", cron: "0 8 * * *" } });
  const added = await call("POST", `/apps/drafts/${draft.id}/add`, { rev: draft.rev });
  assert.equal(added.status, 200, JSON.stringify(added.json));
  const id = added.json.app as string;
  assert.equal((await call("GET", `/apps/${id}`)).json.app.automation.prompt, "Tell me which plants to water.");
  assert.equal(m.appsWithData().some((a) => a.id === id), true);

  const copy = (await call("POST", `/apps/${id}/change`)).json.draft;
  const refused = await call("PUT", `/apps/drafts/${copy.id}/does`, { does: { prompt: "Something else.", cron: "0 8 * * *" } });
  assert.equal(refused.json.does ?? null, null, JSON.stringify(refused.json));
  await call("DELETE", `/apps/drafts/${copy.id}`);

  // A folder kept from before deleting was for good is deleted for good
  // from the list of what was removed, and its automation with it.
  const pipelines = await import("./pipelines.js");
  const owned = (await call("GET", `/apps/${id}`)).json.app.automation.pipeline as string;
  const key = await keptAway(id);
  assert.ok(pipelines.getPipeline(owned));
  for (const bad of ["..%2Fx", id, "nothing-2026-01-01T00-00-00-000Z"]) assert.equal((await call("DELETE", `/apps/removed/${bad}`)).status, 404, bad);
  const gone = await call("DELETE", `/apps/removed/${key}`);
  assert.deepEqual([gone.status, gone.json.deleted], [200, key], JSON.stringify(gone.json));
  assert.deepEqual([pipelines.getPipeline(owned), dr.removedApps().some((a) => a.key === key), existsSync(join(m.appsDir(), ".removed", key))], [null, false, false]);
  assert.equal((await call("DELETE", `/apps/removed/${key}`)).status, 404, "it is not there to delete twice");
});

test("the presses that change an app are this file's alone, so the token that holds its routes holds them", () => {
  // As the test below: `handle` asks for no token, and what holds one is
  // where it is mounted. That test holds the mounting. This one holds that
  // there is no way round it: the doors behind these routes are named by
  // no file but this one, and this file hands out nothing but `handle`.
  const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name));
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) files.push(relative(SRC, join(dir, entry.name)).split("\\").join("/"));
    }
  };
  walk(SRC);
  assert.ok(files.length > 100, `${files.length} files under ${SRC}`);
  const source = (file: string): string => readFileSync(join(SRC, file), "utf8");
  const naming = (pattern: RegExp): string[] => files.filter((file) => pattern.test(source(file))).sort();
  /** Files that take any of these names from a module, in an import. One
   *  that takes the whole module under a name of its own takes them all. */
  const taking = (module: string, names: string[]): string[] =>
    files
      .filter(
        (file) =>
          [...source(file).matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["'`]([^"'`]+)["'`]/g)].some(
            (hit) => hit[2]!.endsWith(`/${module}.js`) && hit[1]!.split(",").some((name) => names.includes(name.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]!)),
          ) || [...source(file).matchAll(/import\s*(?:type\s*)?\*\s*as\s+\w+\s*from\s*["'`]([^"'`]+)["'`]/g)].some((hit) => hit[1]!.endsWith(`/${module}.js`)),
      )
      .sort();

  const ROUTES = "routes/apps-routes.ts";
  // The review and the press, and a change by describing: nobody else's.
  // A name in backticks counts: that is how an import worked out as it
  // runs would be written, and the two quotes alone let it by.
  assert.deepEqual(naming(/["'`][^"'`]*\/change\.js["'`]/), [ROUTES]);
  assert.deepEqual(naming(/["'`][^"'`]*\/revise-app\.js["'`]/), [ROUTES]);
  // And a module named by something built as it runs is not read by any
  // of this at all, so there is to be none: the one file that has it
  // loads a browser, and a second fails here by being new.
  assert.deepEqual(naming(/\bimport\s*\((?!\s*["'`])/), ["tools/browser.ts"]);
  // Starting a working copy and putting a field back in one. change.ts
  // starts the copy an undo is, and is reached only from here.
  assert.deepEqual(taking("drafts", ["startChange", "putBackField"]), [ROUTES]);
  assert.deepEqual(taking("drafts", ["startUndoChange"]), ["apps/change.ts"]);
  const routes = source(ROUTES);
  for (const door of ["approveChange", "previewChange", "startUndo", "mendInterrupted", "startChange", "putBackField", "reviseApp"]) assert.match(routes, new RegExp(`\\b${door}\\(`), door);
  assert.deepEqual([...routes.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|var|class)\s+(\w+)/gm)].map((hit) => hit[1]), ["handle"]);
  assert.doesNotMatch(routes, /^export\s*(?:\{|\*|default)/m);
});

test("the routes that start a model are reached only from behind the token", () => {
  // `handle` asks for no token itself, and every test above calls it bare.
  // What holds the token is where it is mounted, so that is what is read:
  // one module names this file, one server walks that module's list, and
  // the walk comes after the gate. Found from src/, since this runs from a
  // build folder.
  const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(dir, entry.name));
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) files.push(relative(SRC, join(dir, entry.name)).split("\\").join("/"));
    }
  };
  walk(SRC);
  assert.ok(files.length > 100, `${files.length} files under ${SRC}`);
  const source = (file: string): string => readFileSync(join(SRC, file), "utf8");
  const naming = (pattern: RegExp): string[] => files.filter((file) => pattern.test(source(file))).sort();

  assert.deepEqual(naming(/["'][^"']*\/apps-routes\.js["']/), ["routes/index.ts"]);
  assert.match(source("routes/index.ts"), /FEATURE_ROUTES: FeatureRoute\[\] = \[[^\]]*\bapps\b[^\]]*\]/);
  assert.deepEqual(naming(/\bFEATURE_ROUTES\b/), ["routes/index.ts", "server.ts"]);
  const server = source("server.ts");
  // The gate takes Enio's own key or a paired device's (auth.ts): whoAsks
  // answers null for anybody else, and that is what stops here.
  const gate = server.indexOf("const caller = whoAsks(req, token);\n  if (!caller) {");
  assert.equal(server.indexOf("whoAsks(", gate + 20), -1, "the key is asked about in one place");
  const routes = server.indexOf("of FEATURE_ROUTES)");
  assert.ok(gate > 0 && routes > gate, "the list is walked after the gate");
  assert.equal(server.indexOf("of FEATURE_ROUTES)", routes + 1), -1, "and in one place");
  // The gate answers and stops: nothing below it runs for a caller with no token.
  assert.match(server.slice(gate, gate + 700), /sendJson\(res, 401, \{[\s\S]*?\}\);\s*return;\s*\}/);
});
