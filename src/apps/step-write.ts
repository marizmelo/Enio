import { appById, collectionOf, homeName, homeOf, usersOf, type InstalledApp } from "./manifest.js";
import { deleteRow, describeRow, getRow, lastChange, listRows, pendingProposals, rowsPointingAt, settleProposal, titleOf, type Proposal, type Row } from "./records.js";
import { wordsSaid } from "./said.js";

/**
 * A row written by a run: the one place a form is saved with nobody
 * pressing Save.
 *
 * In a conversation the model fills a form in and a person saves it
 * (CLAUDE.md). A step of an automation has no card and nobody reading, so
 * for a step in an app that tells the app something the executor is what
 * presses: it takes the form the step's turn filled in and saves it here,
 * or the step fails and says why. Nothing else changed. No tool writes a
 * row; the tools fill in the same form by the same checks, and this file is
 * reached only from the executor (pipelines.ts), which a test holds.
 *
 * What stands in for the person reading the card is that the form was held
 * to words, and to stricter ones than a card is:
 *
 *   The form is the step's. It was filled in under this run's session and
 *   kept the step's own instruction as its request. A form with no request
 *   on it was held to nothing (tools/records.ts skips every check then),
 *   and is refused here whatever it says.
 *
 *   Its values were held to the step's instruction and to what flowed into
 *   the step, field by field (apps/said.ts), and its references to a name
 *   the instruction gives, where the tools filled it in. A day is one the
 *   instruction names; "today" is the day of the run.
 *
 *   A choice has to have been said. On a card a choice is a reading the
 *   person sees ("talked" as a call) and corrects. Here nobody sees it, so
 *   one whose words are not in the step's is left out, and when the row
 *   needs it the step fails.
 *
 *   Nothing is filled in for the person later. A row that lacks something
 *   it needs is not written: the form's "still needed" has nobody to
 *   answer it.
 *
 *   One step, one row. The turn ends on its first form, and a second form
 *   waiting under the same step means something this file does not
 *   understand, so nothing is saved.
 *
 * The account of what was written is assembled from the row, never from
 * the model's reply, and carries the handle the row's own Undo takes
 * (undoLast, by way of the route a person's Undo uses): a run is undone by
 * a person, one row at a time, newest first.
 */

export interface Wrote {
  /** The app the step was in, and the app the row lives in: not the same
   *  when the row is one the step's app shares (Follow-ups adding a person
   *  to Contacts). */
  app: string;
  home: string;
  collection: string;
  row: string;
  title: string;
  kind: "added" | "changed" | "removed";
  /** What the row's Undo takes, or null when the change cannot be found. */
  undo: { app: string; seq: number; version: number } | null;
}

export type StepWrite =
  | { ok: true; reply: string; wrote: Wrote }
  /** `none`: the turn filled in no form. The caller says what it said. */
  | { ok: false; code: "none" | "refused"; reason: string };

const article = (noun: string): string => (/^[aeiou]/i.test(noun) ? `an ${noun}` : `a ${noun}`);
const holds = (v: unknown): boolean => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0);

/** The forms this run's session has waiting in this app. */
const waiting = (app: InstalledApp, sessionId: string): Proposal[] => pendingProposals(app).filter((p) => p.sessionId === sessionId);

/**
 * Puts away every form a run left waiting in an app. Called on every way
 * out of a step: a form waiting under a run's session is in no window, and
 * one left there would block a change to the app with nothing a person
 * could press (CLAUDE.md, the form left in a deleted conversation).
 */
export function discardStepForms(app: InstalledApp, sessionId: string): number {
  let n = 0;
  for (const p of waiting(app, sessionId)) {
    if (settleProposal(app, p.id, { discard: true }).ok) n += 1;
  }
  return n;
}

/**
 * Saves the form a step's turn filled in, or says why not. `said` is the
 * step's own instruction and `heard` what flowed into it, the same two
 * strings the turn was given. `only` is the kind of step when the person
 * picked one: an Add step saves a new row and nothing else. The tool that
 * fills in a new row turns one whose name is already there into a change
 * to that row, which on a card is read before it is saved; picked as "Add
 * a row" and run with nobody reading, it would be a row changed by a step
 * that says it adds.
 */
export function saveStepForm(app: InstalledApp, sessionId: string, said: string, heard: string, now: Date = new Date(), only?: "added" | "changed"): StepWrite {
  const forms = waiting(app, sessionId);
  if (forms.length === 0) return { ok: false, code: "none", reason: "" };
  const refuse = (reason: string): StepWrite => {
    discardStepForms(app, sessionId);
    return { ok: false, code: "refused", reason: `Nothing was written. ${reason}` };
  };
  if (forms.length > 1) return refuse("The step filled in more than one form, and a step writes one row.");
  const p = forms[0]!;
  if (!said.trim() || p.request !== said) return refuse("The form was not held to the step's own words, so it was not saved.");
  const collection = collectionOf(app, p.ref);
  if (!collection) return refuse("What the form was for is no longer in the app.");
  const home = homeName(app, p.ref);
  if (only === "added" && p.recordId !== null) {
    const there = getRow(app, p.ref, p.recordId);
    return refuse(`${there ? titleOf(collection, there) : `That ${collection.singular}`} is already in ${home}, and this step adds a row. A "Change a row" step changes one.`);
  }
  if (only === "changed" && p.recordId === null) return refuse(`This step changes a row, and what it filled in is a new ${collection.singular}. An "Add a row" step adds one.`);

  // A choice has to have been said (the header). The field's own default
  // on a new row says nothing and stays.
  const values: Record<string, unknown> = { ...p.values };
  const words = `${said}\n${heard}`;
  for (const f of collection.fields) {
    if ((f.type !== "select" && f.type !== "multiSelect") || !holds(values[f.id])) continue;
    if (p.recordId === null && JSON.stringify(values[f.id]) === JSON.stringify(f.defaultValue)) continue;
    const chosen = Array.isArray(values[f.id]) ? (values[f.id] as unknown[]) : [values[f.id]];
    const wasSaid = chosen.every((v) => {
      const option = f.options.find((o) => o.value === v);
      return wordsSaid(String(v), words) || (option ? wordsSaid(option.label, words) : false);
    });
    if (wasSaid) continue;
    if (f.required && p.recordId === null) return refuse(`The step does not say the ${f.label.toLowerCase()} of the ${collection.singular}, and it needs one: ${f.options.map((o) => o.label).join(", ")}.`);
    delete values[f.id];
  }
  if (p.recordId !== null && Object.keys(values).length === 0) return refuse("Nothing in the step says what to change.");

  const before = p.recordId ? getRow(app, p.ref, p.recordId) : null;
  if (p.recordId && !before) return refuse(`That ${collection.singular} is no longer there.`);
  const was = before ? describeRow(app, p.ref, before, now) : [];
  // A change is posted the way its card posts it: the row, with the change in it.
  const done = settleProposal(app, p.id, { save: before ? { ...before.data, ...values } : values }, now);
  if (!done.ok || !done.row) {
    // "Name is needed." is the form asking for what nobody is here to give.
    return refuse(`${done.ok ? "The row could not be read back." : done.reason} A step has nobody to fill a form in, so everything the row needs has to be in the step.`);
  }

  const row: Row = done.row;
  const title = titleOf(collection, row);
  const now_ = describeRow(app, p.ref, row, now);
  const lines = before
    ? now_.filter((f) => was.find((w) => w.id === f.id)?.value !== f.value).map((f) => `- ${f.label}: ${was.find((w) => w.id === f.id)?.value || "(empty)"} → ${f.value || "(empty)"}`)
    : now_.filter((f) => f.value).map((f) => `- ${f.label}: ${f.value}`);
  const reply = (before ? `Changed ${title} in ${home}:` : `Added ${article(collection.singular)} to ${home}:`) + (lines.length > 0 ? `\n${lines.join("\n")}` : "");

  const at = homeOf(app, p.ref);
  const homeApp = at ? appById(at.appId) : null;
  let undo: Wrote["undo"] = null;
  try {
    const change = homeApp ? lastChange(homeApp) : null;
    if (homeApp && change) undo = { app: homeApp.id, seq: change.seq, version: homeApp.manifest.version };
  } catch {
    /* The row is written; an Undo that cannot be offered is not a failure of the step. */
  }
  return { ok: true, reply, wrote: { app: app.id, home: homeApp?.id ?? app.id, collection: p.ref, row: row.id, title, kind: before ? "changed" : "added", undo } };
}

/** The newest change to the file a row lives in, as its Undo takes it. */
function undoOf(app: InstalledApp, ref: string): Wrote["undo"] {
  try {
    const at = homeOf(app, ref);
    const homeApp = at ? appById(at.appId) : null;
    const change = homeApp ? lastChange(homeApp) : null;
    return homeApp && change ? { app: homeApp.id, seq: change.seq, version: homeApp.manifest.version } : null;
  } catch {
    return null;
  }
}

/**
 * Deletes the one row a step names, with no model asked.
 *
 * Which row is never a model's to say: shown two Anas it picked one
 * (tools/records.ts, `warranted`). So the row is the one whose whole name
 * the step's own instruction writes out, found by the lookup a message
 * gets (cross-index.ts), and what flowed into the step names nothing: a
 * page or an inbox read by the step before must not be what chooses a row
 * to delete. One name, one row; a name two rows share, two names, or none,
 * and nothing is deleted.
 *
 * A row that other rows point at is left: a person with conversations
 * logged against them is deleted in the app, where those are in view. The
 * apps that use this one are asked too, since their rows point here.
 *
 * It is taken back the way a row deleted in the window is, by the same
 * handle, newest first.
 */
export function deleteNamedRow(app: InstalledApp, said: string, now: Date = new Date()): StepWrite {
  const refuse = (reason: string): StepWrite => ({ ok: false, code: "refused", reason: `Nothing was deleted. ${reason}` });
  // Its own lookup, over every row the app can see, and not the one a
  // message gets (cross-index.ts): that one keeps a full stop as part of a
  // word, so "Delete Zed Moss." named nobody in full, and it gives up on a
  // word that more than three rows share. Here a name is written out or it
  // is not. A name that is part of a longer one also written out is not a
  // second row: "Ana Lima Costa" does not name Ana Lima.
  const plain = (text: string): string => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}'@-]+/gu, " ").trim()} `;
  const words = plain(said);
  const found: Array<{ ref: string; row: Row; title: string; as: string }> = [];
  for (const c of app.collections) {
    for (const row of listRows(app, c.id)) {
      const title = titleOf(c, row);
      const as = plain(title);
      if (as.trim().length >= 3 && words.includes(as)) found.push({ ref: c.id, row, title, as });
    }
  }
  const named = found
    .filter((n) => !found.some((other) => other !== n && other.as !== n.as && other.as.includes(n.as)))
    .sort((a, b) => words.indexOf(a.as) - words.indexOf(b.as));
  if (named.length === 0) return refuse(`The step has to write out the whole name of the row to delete, and it names none that ${app.manifest.name} holds.`);
  if (named.length > 1) {
    return refuse(`The step names more than one row (${named.slice(0, 4).map((n) => n.title).join(", ")}${named.length > 4 ? "…" : ""}), and a step deletes one.`);
  }
  const { ref, row, title } = named[0]!;
  const collection = collectionOf(app, ref);
  const at = homeOf(app, ref);
  if (!collection || !at) return refuse("What the step names is no longer in the app.");
  // Every app that can see the row: this one, and the ones that use the
  // app it lives in, where the same row goes by "<app>.<thing>".
  const lookers: Array<{ app: InstalledApp; ref: string }> = [{ app, ref }];
  const homeApp = appById(at.appId);
  if (homeApp && homeApp.id !== app.id) lookers.push({ app: homeApp, ref: at.collection });
  for (const user of usersOf(at.appId)) if (user.id !== app.id) lookers.push({ app: user, ref: `${at.appId}.${at.collection}` });
  for (const looker of lookers) {
    let pointing: ReturnType<typeof rowsPointingAt> = [];
    try {
      pointing = rowsPointingAt(looker.app, looker.ref, row.id, now);
    } catch {
      return refuse(`Whether anything in ${looker.app.manifest.name} points at ${title} could not be read.`);
    }
    const first = pointing[0];
    if (first) {
      const n = pointing.reduce((sum, g) => sum + g.table.total, 0);
      return refuse(`${n === 1 ? `1 ${first.collection.singular}` : `${n} ${first.collection.plural}`} in ${looker.app.manifest.name} ${n === 1 ? "points" : "point"} at ${title}. Delete it in the app, where you can see ${n === 1 ? "it" : "them"}.`);
    }
  }
  const done = deleteRow(app, ref, row.id, now);
  if (!done.ok) return refuse(done.reason);
  const home = homeName(app, ref);
  return {
    ok: true,
    reply: `Deleted ${article(collection.singular)} from ${home}: ${title}.`,
    wrote: { app: app.id, home: at.appId, collection: ref, row: row.id, title, kind: "removed", undo: undoOf(app, ref) },
  };
}
