/**
 * Enio's own apps, over the agent's API: which are added, what each holds,
 * and its rows. (A program on this computer is lib/computer-apps.js.)
 *
 * Every write here is a person's press: Save on a form, in a card or in
 * the app's window. The agent itself only fills forms in.
 */
const AGENT_BASE = "http://127.0.0.1:8787";

async function call(path, init = {}) {
  const token = await window.maple?.getToken();
  const res = await fetch(`${AGENT_BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // A refusal can carry more than its sentence: a draft saved from an old
    // revision is answered with the draft as it stands, and an app that
    // cannot be added with every reason why.
    const err = new Error(data?.error?.message ?? `HTTP ${res.status}`);
    err.status = res.status;
    err.body = data;
    throw err;
  }
  return data;
}

const enc = encodeURIComponent;
const json = (method, body) => ({ method, body: JSON.stringify(body ?? {}) });

/** { apps, shipped, problems, drafts, removed, changes }: what is added,
 *  what could be, what is half made, what was removed, and the changes to an
 *  app that are not applied yet. Each app says whether it can be changed
 *  here (`canChange`, and `whyNot` when it cannot), the working copy of a
 *  change it has (`changing`), and whether its last change can be undone. */
export const listApps = () => call("/apps");
export const getApp = (id) => call(`/apps/${enc(id)}`).then((d) => d.app);
export const addApp = (id) => call("/apps/install", json("POST", { id }));
export const removeApp = (id) => call(`/apps/${enc(id)}`, { method: "DELETE" });

/** The rows of a view as the window draws them: under the columns the
 *  person arranged, when they arranged any. With the table come `list`
 *  (what a narrow list says under a row's name, or null for every column
 *  after the first), `choices` (everything the view could show as a
 *  column) and `arranged` (whether the columns are the person's). */
export const viewRows = (app, view, search = "") =>
  call(`/apps/${enc(app)}/views/${enc(view)}${search ? `?search=${enc(search)}` : ""}`).then((d) => ({
    ...d.table,
    list: d.list ?? null,
    choices: d.choices ?? [],
    arranged: Boolean(d.arranged),
    // What the view is drawn as, and for a board what it is grouped by. An
    // agent older than this window says neither, and then it is a table.
    as: d.as ?? "table",
    board: d.board ?? null,
    groups: d.groups ?? [],
  }));
/** Keeps how the window of an app is arranged, whole, and answers with it
 *  as kept: what the app no longer has is not in the answer. It changes no
 *  row and nothing about the app (src/apps/layout.ts). */
export const saveLayout = (app, layout) => call(`/apps/${enc(app)}/layout`, json("PUT", { layout })).then((d) => d.layout);
export const collectionRows = (app, collection, search = "") =>
  call(`/apps/${enc(app)}/records?collection=${enc(collection)}${search ? `&search=${enc(search)}` : ""}`).then((d) => d.table);

export const getRecord = (app, collection, id) =>
  call(`/apps/${enc(app)}/records/${enc(id)}?collection=${enc(collection)}`).then((d) => d.row);
export const createRecord = (app, collection, values) => call(`/apps/${enc(app)}/records`, json("POST", { collection, values }));
export const updateRecord = (app, collection, id, values) =>
  call(`/apps/${enc(app)}/records/${enc(id)}`, json("PATCH", { collection, values }));
export const deleteRecord = (app, collection, id) =>
  call(`/apps/${enc(app)}/records/${enc(id)}?collection=${enc(collection)}`, { method: "DELETE" });
/** Takes the newest change to a row back. `version` is the app's version
 *  when that write was answered, as its undo handle gave it: the agent
 *  refuses once the app has been changed since, because what would be put
 *  back was written for the app as it was. */
export const undoChange = (app, seq, version) => call(`/apps/${enc(app)}/undo`, json("POST", { seq, version }));

/** { form, status }: the form as it is now, and whether it is still
 *  waiting. `form` is null for one whose thing has left the app: there are
 *  no fields to draw, and `status` is all there is to learn. */
export const getForm = (app, id) => call(`/apps/${enc(app)}/proposals/${enc(id)}`).then((d) => ({ form: d.form ?? null, status: d.status ?? d.form?.status ?? null }));
export const saveForm = (app, id, values) => call(`/apps/${enc(app)}/proposals/${enc(id)}/save`, json("POST", { values }));
export const discardForm = (app, id) => call(`/apps/${enc(app)}/proposals/${enc(id)}/discard`, json("POST"));
/** Forms filled in for this conversation and not saved: how a card comes
 *  back after a restart. */
export const pendingForms = (session) => call(`/apps/pending?session=${enc(session)}`).then((d) => d.forms ?? []);

/**
 * An app being made, before it is one. A draft holds a design (what the app
 * keeps, in a person's words); the agent works out the rest and answers
 * every save with the app that design would be and what still stops it.
 * `rev` is the revision the window was looking at: a save or an Add from an
 * older one is refused, so two windows cannot write over each other.
 */
/** { drafts, removed }: what is unfinished, and what was removed and kept. */
export const listDrafts = () => call("/apps/drafts");
export const newDraft = (body = {}) => call("/apps/drafts", json("POST", body)).then((d) => d.draft);
export const getDraft = (id) => call(`/apps/drafts/${enc(id)}`).then((d) => d.draft);
export const saveDraft = (id, rev, design) => call(`/apps/drafts/${enc(id)}`, json("PUT", { rev, design })).then((d) => d.draft);
export const discardDraft = (id) => call(`/apps/drafts/${enc(id)}`, { method: "DELETE" });
export const addDraft = (id, rev) => call(`/apps/drafts/${enc(id)}/add`, json("POST", { rev }));
export const putBackApp = (key) => call(`/apps/removed/${enc(key)}/restore`, json("POST"));
/** Deletes for good a folder kept from before deleting an app was for good. */
export const deleteRemoved = (key) => call(`/apps/removed/${enc(key)}`, { method: "DELETE" });

/**
 * A model drafting an app from a description. It fills a draft's design and
 * nothing more: the draft is still only a draft until Add is pressed.
 *
 * Every one of these is a person's press in the editor. Enio's own model is
 * always first on the list; a provider is on it only while it holds a key,
 * and what one would be sent is asked for (`previewAuthor`) and shown before
 * the press that sends it. Nothing here chooses a provider or sends on its
 * own.
 */
/** Who can draft: Enio, then each provider with a key. Never a key. */
export const listAuthors = () => call("/apps/authors").then((d) => d.authors ?? []);
/** Who can write, and who the menu opens on: whoever answers the
 *  conversation. An agent from before `current` says nothing, and that is
 *  Enio. */
export const listWriters = () => call("/apps/authors").then((d) => ({ authors: d.authors ?? [], current: d.current ?? "enio" }));
/** { text, shown }: the exact text drafting with `by` would send off this
 *  computer, and the mark of that text, which the start has to name. Both
 *  are empty for Enio's own model. Sends nothing itself. */
export const previewAuthor = (id, by, description) => call(`/apps/drafts/${enc(id)}/author/preview`, json("POST", { by, description }));
/** `body` is { rev, by, description, replace?, shown? }. `shown` is the mark
 *  the preview gave for the text on screen: a provider is sent nothing
 *  without it. Answers the run it started. A refusal says which it was in
 *  `err.body.error.code`: the draft moved (stale, with the draft beside
 *  it), one is already writing (busy), an answer waits to be used or
 *  discarded (held), there is something to replace and `replace` was not
 *  said (has_content), or the text that would be sent is no longer the one
 *  the mark is of (changed). */
export const startAuthor = (id, body) => call(`/apps/drafts/${enc(id)}/author`, json("POST", body)).then((d) => d.run);
/** { run, draft? }: the run for this draft, null when there is none, and
 *  the draft as it now stands once the run is done. */
export const authorRun = (id) => call(`/apps/drafts/${enc(id)}/author`);
/** Stops one that is writing; forgets one that has finished. */
export const cancelAuthor = (id) => call(`/apps/drafts/${enc(id)}/author`, { method: "DELETE" });
/** Not a hook, whatever the name looks like: puts the answer of a run that
 *  finished after the draft had moved on the draft, at the revision named.
 *  The answer replaces the things the draft has, so over a draft that has
 *  any it is refused (has_content) unless `replace` is said. Refused, the
 *  answer is still held, whatever the refusal. */
export const useAuthored = (id, rev, replace = false) =>
  call(`/apps/drafts/${enc(id)}/author/use`, json("POST", { rev, ...(replace ? { replace: true } : {}) })).then((d) => d.draft);
/** What is typed to describe the app, kept as it is typed. It names no
 *  revision and moves none: it is not a save of the design. */
/** What the app does by itself, kept as it is typed; null takes it away.
 *  Names no revision, like the description. */
export const saveDoes = (id, does) => call(`/apps/drafts/${enc(id)}/does`, json("PUT", { does })).then((d) => d.draft ?? null);
/** Turns on the schedule of what an app does. It is on from Add; this is
 *  the way back after it was turned off. */
export const scheduleApp = (id) => call(`/apps/${enc(id)}/automation/schedule`, json("POST")).then((d) => d.app);
/** Turns it off again. The automation and the schedule picked both stay. */
export const unscheduleApp = (id) => call(`/apps/${enc(id)}/automation/schedule`, { method: "DELETE" }).then((d) => d.app);
export const saveDescription = (id, description) => call(`/apps/drafts/${enc(id)}/description`, json("PUT", { description }));

/**
 * Changing an app that has rows. The change is made on a working copy (a
 * draft that names the app), and the app itself is touched by one press
 * only: Approve, on a before and after the agent worked out from the app as
 * it is and the working copy as it stands. Approve names what was shown
 * (`digest`); if anything moved since, it is refused with the before and
 * after as it is now (`err.body.preview`), and nothing is written.
 */
/** The working copy of a change to this app: the one there is, or a new one. */
export const startChange = (appId) => call(`/apps/${enc(appId)}/change`, json("POST")).then((d) => d.draft);
/** What approving the working copy would do, row by row. Writes nothing. */
export const previewChange = (draftId) => call(`/apps/drafts/${enc(draftId)}/preview`).then((d) => d.preview);
/** { app, version, putAway }. Refused with `err.body.preview` when what was
 *  shown is no longer what would happen. `putAway` is the line written into
 *  each conversation a waiting form was put away in ({ session, line }), so
 *  a thread that is open can show it without being read again. */
export const approveChange = (draftId, rev, digest) => call(`/apps/drafts/${enc(draftId)}/approve`, json("POST", { rev, digest }));
/** A removed field brought back into the working copy, with the id and the
 *  kind it had: the values rows still hold under it are its own again. */
export const putBackField = (draftId, rev, thing, field) =>
  call(`/apps/drafts/${enc(draftId)}/put-back`, json("POST", { rev, thing, field })).then((d) => d.draft);
/** { draft, preview }: a working copy that is the app as it was before its
 *  last change, and what approving that would do. Not `undoChange`, which
 *  takes back the newest change to a row. */
export const undoAppChange = (appId) => call(`/apps/${enc(appId)}/undo-change`, json("POST"));
/** { draft, notes }: the working copy after Enio's own model made the change
 *  that was described. Saved to the working copy and nothing more. `signal`
 *  breaks the request off. */
export const reviseChange = (draftId, rev, instruction, signal, by = "enio") =>
  call(`/apps/drafts/${enc(draftId)}/revise`, { ...json("POST", { rev, instruction, by }), signal }).then((d) => ({ draft: d.draft, notes: d.notes ?? [] }));

/**
 * A form's choices, held to the options its fields have now. A choice that
 * is no longer one of them goes back to what the row holds (`stored`, when
 * that still is one) or to nothing: left in, the box draws empty over a
 * value that is still posted, and Save is refused for something nobody can
 * see. Several choices keep the ones that are still there. Every other key
 * is returned as it came, a value no field draws included.
 */
export const mendChoices = (fields, values, stored = null) => {
  const out = { ...(values ?? {}) };
  for (const field of fields ?? []) {
    if ((field.type !== "select" && field.type !== "multiSelect") || !Array.isArray(field.options)) continue;
    const held = out[field.id];
    if (held === undefined || held === null || held === "") continue;
    const now = new Set(field.options.map((o) => o.value));
    if (Array.isArray(held)) out[field.id] = held.filter((v) => now.has(v));
    else if (!now.has(held)) out[field.id] = stored && now.has(stored[field.id]) ? stored[field.id] : null;
  }
  return out;
};

/** Tell every open view of an app that its rows changed. */
export const rowsChanged = (app) => window.dispatchEvent(new CustomEvent("enio:app-rows", { detail: { app } }));
/** Tell every open view of an app, and every form card for it, that what
 *  the app is changed: its fields, its options, its views. Apart from
 *  `rowsChanged` because the answer is different: rows are read again, a
 *  definition is asked for again and what is on screen fitted to it. */
export const appChanged = (app) => window.dispatchEvent(new CustomEvent("enio:app-changed", { detail: { app } }));
/** Tell every open view of an app that its window was arranged (Apps →
 *  Arrange). Not `appChanged`: the app is as it was, so a form card has
 *  nothing to ask again and an open row nothing to be fitted to. Only how
 *  the view and a row's page are drawn moved. */
export const appArranged = (app) => window.dispatchEvent(new CustomEvent("enio:app-arranged", { detail: { app } }));
