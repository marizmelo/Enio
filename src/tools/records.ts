import { randomUUID } from "node:crypto";
import { config } from "../config.js";
import { appById, collectionOf, homeName, homeOf, appsWithData, installedApps, type InstalledApp } from "../apps/manifest.js";
import {
  cellText,
  checkValues,
  currentValues,
  daysAround,
  describeRow,
  getRow,
  listRows,
  pendingProposals,
  propose,
  resolveReference,
  rowsPointingAt,
  runQuery,
  titleOf,
  type Proposal,
  type Row,
  type Table,
} from "../apps/records.js";
import { unsaid } from "../apps/said.js";
import { formerLabels as keptLabels, formerOptionLabels } from "../apps/versions.js";
import type { Collection } from "../apps/schema/app.js";
import type { Field } from "../apps/schema/fields.js";
import type { BuiltinTool, ToolDef, ToolOutput, Widget } from "../types.js";

/**
 * The four tools every app is used through.
 *
 * An app adds no tool (apps/manifest.ts): a contact list and a follow-ups
 * log are both read with `show_view` and `find_records` and both written
 * with `add_record` and `change_record`. What differs between them is
 * which collections and views the turn is told about, and that is put in
 * by the harness per turn (`forApp`), the way `mac_recipe` is handed the
 * list of what it can read.
 *
 * Two rules these hold.
 *
 *   The harness writes the query. The model names a view, or a collection
 *   and some words; which rows match, in what order, how many, and what
 *   day a date falls on are worked out in records.ts. No argument here is
 *   ever part of a statement.
 *
 *   The model fills, a person saves. `add_record` and `change_record`
 *   write no row. They store the form filled in, the turn ends on the
 *   harness's account of it, and the row is written when the person
 *   presses Save, by an authed route. It is the outbox's rule for a
 *   message (CLAUDE.md, "The model writes a message; a person sends it"),
 *   for the same reason: what the model must not be the one to report is
 *   that a thing was done.
 */

export interface RecordScope {
  app: InstalledApp;
  sessionId: string | null;
  /** The person's words this turn, kept on a filled form so that what it
   *  was for can be said back later. */
  request: string | null;
  /** The row the person has open in the app's window, when they are in it:
   *  what "change her stage" means. */
  open: { ref: string; id: string } | null;
  /** What else the person may be drawing on: the turns just before, and
   *  the rows the harness looked up for this one. A value found there was
   *  said, as far as the check on a filled form goes (apps/said.ts). */
  heard?: string;
}

let scope: RecordScope | null = null;

/** Set by the turn loop for a turn that is in an app, and cleared for
 *  every turn that is not: a tool held by some other agent finds no app. */
export function setRecordScope(next: RecordScope | null): void {
  scope = next;
}
export const recordScope = (): RecordScope | null => scope;

const NO_APP = "No app is open for this turn, so there is nothing to look in.";
const SHOWN = 20;

const article = (noun: string): string => (/^[aeiou]/i.test(noun) ? `an ${noun}` : `a ${noun}`);
const count = (n: number, c: Collection): string => (n === 0 ? `no ${c.plural}` : n === 1 ? `1 ${c.singular}` : `${n} ${c.plural}`);

/** A collection as the model wrote it: its id, or what it is called. */
function findCollection(app: InstalledApp, said: unknown): Collection | null {
  const want = String(said ?? "").trim().toLowerCase();
  return (
    app.collections.find((c) => c.id === want) ??
    app.collections.find((c) => [c.label, c.plural, c.singular, c.id.split(".").pop()!].some((n) => n.toLowerCase() === want)) ??
    (app.collections.length === 1 ? app.collections[0]! : null)
  );
}

const collectionList = (app: InstalledApp): string => app.collections.map((c) => c.id).join(", ");

function rowLine(table: Table, row: Table["rows"][number]): string {
  const rest = table.columns
    .filter((c) => row.cells[c.id] && row.cells[c.id] !== row.title)
    .map((c) => `${c.label}: ${row.cells[c.id]}`)
    .join("; ");
  return rest ? `${row.title} — ${rest}` : row.title;
}

/**
 * A table as the model reads it. The count is said first and in words,
 * and nothing found is said as nothing found: a heading with no rows under
 * it was once answered with the next thing down the page (CLAUDE.md, the
 * reminders reading).
 */
function tableText(app: InstalledApp, heading: string, table: Table): string {
  const collection = collectionOf(app, table.collection)!;
  if (table.total === 0) return `${heading}, in ${app.manifest.name}: ${count(0, collection)}. Nothing matches; say so.`;
  const lines = table.rows.slice(0, SHOWN).map((r, i) => `${i + 1}. ${rowLine(table, r)}`);
  const more = table.total - Math.min(table.rows.length, SHOWN);
  return (
    `${heading}, in ${app.manifest.name}: ${count(table.total, collection)}.\n` +
    lines.join("\n") +
    (more > 0 ? `\n…and ${more} more. The user sees them all in the table under your reply.` : "")
  );
}

/** How many rows of a view a step of an automation writes out. */
const VIEW_STEP_ROWS = 50;

/**
 * A view as a step of an automation hands it on, or null when the app has
 * no such view. The harness's own account, for a person, a notification or
 * the step after: `tableText` is written for the keeper, and tells it what
 * to say and what the person can see under its reply, neither of which is
 * true of a run.
 */
export function viewAccount(app: InstalledApp, viewId: string, now: Date = new Date()): string | null {
  const view = app.views.find((v) => v.id === viewId);
  const collection = view ? collectionOf(app, view.collection) : null;
  if (!view || !collection) return null;
  const table = runQuery(app, view, { limit: VIEW_STEP_ROWS }, now);
  const heading = `${view.label}, in ${app.manifest.name}: ${count(table.total, collection)}.`;
  if (table.total === 0) return heading;
  const more = table.total - table.rows.length;
  return `${heading}\n${table.rows.map((r, i) => `${i + 1}. ${rowLine(table, r)}`).join("\n")}${more > 0 ? `\n…and ${more} more.` : ""}`;
}

function tableWidget(app: InstalledApp, title: string, table: Table, view: string | null): Widget {
  return {
    type: "records",
    app: app.id,
    appName: app.manifest.name,
    view,
    title,
    collection: table.collection,
    columns: table.columns.map((c) => ({ id: c.id, label: c.label })),
    rows: table.rows.slice(0, 12),
    total: table.total,
  };
}

/* ───────────────────────────────────────────────────────────── reading ── */

async function showView(args: Record<string, unknown>): Promise<ToolOutput> {
  if (!scope) return NO_APP;
  const { app } = scope;
  const want = String(args.view ?? "").trim().toLowerCase();
  const view = app.views.find((v) => v.id === want) ?? app.views.find((v) => v.label.toLowerCase() === want);
  if (!view) return `${app.manifest.name} has no view "${String(args.view ?? "")}". Its views: ${app.views.map((v) => v.id).join(", ")}.`;
  const table = runQuery(app, view, {}, new Date());
  return { text: tableText(app, view.label, table), widget: tableWidget(app, view.label, table, view.id) };
}

async function findRecords(args: Record<string, unknown>): Promise<ToolOutput> {
  if (!scope) return NO_APP;
  const { app } = scope;
  const collection = findCollection(app, args.collection);
  if (!collection) return `${app.manifest.name} has no collection "${String(args.collection ?? "")}". It holds: ${collectionList(app)}.`;
  const text = String(args.query ?? "").trim();
  const now = new Date();
  const table = runQuery(app, { collection: collection.id, columns: [], computed: [], where: [] }, { search: text, limit: 50 }, now);
  const heading = text ? `${collection.label} matching "${text}"` : collection.label;
  let out = tableText(app, heading, table);
  // One row found is usually the answer to a question about it, so it is
  // given whole, with what else in the app points at it: a person, and
  // the conversations logged against them.
  if (table.total === 1) {
    const row = getRow(app, collection.id, table.rows[0]!.id);
    if (row) {
      out += `\n\nAll of it:\n${describeRow(app, collection.id, row, now).map((f) => `${f.label}: ${f.value}`).join("\n")}`;
      for (const group of rowsPointingAt(app, collection.id, row.id, now)) {
        out += `\n\n${group.collection.label} for ${titleOf(collection, row)}: ${group.table.total}.\n${group.table.rows.slice(0, 8).map((r, i) => `${i + 1}. ${rowLine(group.table, r)}`).join("\n")}`;
      }
    }
  }
  return { text: out, widget: tableWidget(app, heading, table, null) };
}

/* ───────────────────────────────────────────────────────────── filling ── */

/** A field as a form draws it. The widget carries these whole, so a card
 *  can be drawn by a client that has never asked what the app is. */
function formFields(collection: Collection): Extract<Widget, { type: "form" }>["fields"] {
  return collection.fields
    .filter((f) => !f.hidden)
    .map((f) => ({
      id: f.id,
      label: f.label,
      type: f.type,
      required: f.required,
      ...(f.type === "select" || f.type === "multiSelect" ? { options: f.options.map((o) => ({ value: o.value, label: o.label })) } : {}),
      ...(f.type === "reference" ? { collection: f.collection, many: f.many } : {}),
    }));
}

/** Every reference the values hold, as the title to show for its id. */
function refTitles(app: InstalledApp, collection: Collection, values: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of collection.fields) {
    if (f.type !== "reference") continue;
    const target = collectionOf(app, f.collection);
    for (const id of Array.isArray(values[f.id]) ? (values[f.id] as unknown[]) : [values[f.id]]) {
      const row = target && typeof id === "string" ? getRow(app, f.collection, id) : null;
      if (row && target) out[row.id] = titleOf(target, row);
    }
  }
  return out;
}

export function formWidget(app: InstalledApp, p: Proposal): Extract<Widget, { type: "form" }> | null {
  const collection = collectionOf(app, p.ref);
  if (!collection) return null;
  const row = p.recordId ? getRow(app, p.ref, p.recordId) : null;
  // A change is shown as the whole row with the new values over it, so the
  // card is the row as it will be. Only under the fields the app has now:
  // a row keeps what it held under a field that was removed, and the card
  // has no box to show that in, so it is not handed something to post back.
  const values = currentValues(collection, { ...(row?.data ?? {}), ...p.values });
  for (const [k, v] of Object.entries(values)) if (v === null) delete values[k];
  return {
    type: "form",
    id: p.id,
    app: app.id,
    // The card names the app the row lives in: a person filled in from
    // Follow-ups is a person in Contacts, and the card said Follow-ups.
    appName: homeName(app, p.ref),
    home: homeOf(app, p.ref)?.appId ?? app.id,
    collection: p.ref,
    singular: collection.singular,
    recordId: p.recordId,
    title: row ? titleOf(collection, row) : null,
    status: p.status,
    fields: formFields(collection),
    values,
    titles: refTitles(app, collection, values),
    changed: Object.keys(p.values).filter((k) => collection.fields.some((f) => f.id === k)),
  };
}

const shown = (app: InstalledApp, field: Field, value: unknown, now: Date): string => cellText(app, field, value, now) || "(empty)";

/** Of several rows a name could be, the one the request itself writes out
 *  in full. That is what a "Which person?" button sends ("… (I mean Ana
 *  Souza)"), and the model, asked again, passes "Ana" again. */
function saidInFull(titles: string[], request: string | null): string | null {
  if (!request) return null;
  const said = ` ${request.toLowerCase().replace(/[^\p{L}\p{N}'-]+/gu, " ")} `;
  const there = titles.filter((t) => said.includes(` ${t.toLowerCase()} `));
  return there.length === 1 ? there[0]! : null;
}

/** Settle what the request settles: a reference that is several rows, one
 *  of which the person named whole. */
function settleFromRequest(app: InstalledApp, collection: Collection, checked: ReturnType<typeof checkValues>, request: string | null): void {
  checked.unresolved = checked.unresolved.filter((u) => {
    if (!("several" in u.answer)) return true;
    const field = collection.fields.find((f) => f.id === u.field);
    const title = saidInFull(u.answer.titles, request);
    if (!title || !field || field.type !== "reference" || field.many) return true;
    const one = resolveReference(app, field, title);
    if (!("id" in one)) return true;
    checked.data[u.field] = one.id;
    return false;
  });
}

const spoken = (text: string): string => ` ${text.toLowerCase().replace(/'s\b/g, "").replace(/[^\p{L}\p{N}'-]+/gu, " ")} `;

/**
 * Whether the request is what named this row. The model is shown the rows
 * a message names, and told "I talked to Ana" with two Anas in front of
 * it, it passed "Ana Souza": a row that resolves, chosen by the model.
 * Which Ana is the person's to say. So a row is taken when the request
 * writes its title out, or when the words of its title that the request
 * does hold are nobody else's; a title only heard (the turn before, the
 * row open on screen) is taken when the request names nobody at all.
 */
function warranted(app: InstalledApp, field: Extract<Field, { type: "reference" }>, id: string, request: string, heard: string): { ok: true } | { several: string; titles: string[] } | { unsaid: true } {
  const target = collectionOf(app, field.collection);
  const row = target ? getRow(app, field.collection, id) : null;
  if (!target || !row) return { ok: true };
  const title = titleOf(target, row).toLowerCase();
  const said = spoken(request);
  if (said.includes(` ${title} `)) return { ok: true };
  const words = title.split(/\s+/).filter((w) => w.length >= 3 && said.includes(` ${w} `));
  if (words.length > 0) {
    const answer = resolveReference(app, field, words.join(" "));
    return "several" in answer ? answer : { ok: true };
  }
  return spoken(heard).includes(` ${title} `) ? { ok: true } : { unsaid: true };
}

/**
 * Whether the title a new row came with is the person's, where a row
 * there already has it. A row the model picked is not one the person
 * picked. Told "I ate a banana and 20g of peanut butter" in an app whose
 * one entry was called "1", the model wrote "1" as what was eaten: the
 * new entry became a change to that row, the card put the banana over
 * the pizza, and it was saved. So a name has to be named by the request,
 * as a reference is (warranted), and a title that is a value (a day, an
 * address, a number) has to have been said, as any value is (said.ts):
 * "I ran five kilometres" with today's date filled in was a change to
 * whatever today's row already held.
 *
 * Not said.ts for a name: that reads a name by its share of the words,
 * "1" has no word to count, and "Tom Reed" for "Tom moved to Hooli" is
 * half said and is still Tom. With no request there is nothing to hold
 * it to, and the title counts as before.
 */
function titleIsTheirs(app: InstalledApp, collection: Collection, titleField: Field, row: Row, value: unknown, request: string | null, heard: string, now: Date): boolean {
  if (!request) return true;
  if (titleField.type === "text") {
    const asRef = { id: "record", label: collection.singular, type: "reference" as const, collection: collection.id, many: false, required: true, hidden: false };
    return !("unsaid" in warranted(app, asRef, row.id, request, heard));
  }
  return !unsaid(collection, { [titleField.id]: value }, request, heard, now, true).dropped.includes(titleField.id);
}

/** Every reference in the values, held to the request (warranted). One
 *  that could be several rows becomes a question; one nobody named is
 *  left out. */
function holdReferences(app: InstalledApp, collection: Collection, checked: ReturnType<typeof checkValues>, request: string | null, heard: string): void {
  if (!request) return;
  for (const f of collection.fields) {
    const id = checked.data[f.id];
    if (f.type !== "reference" || f.many || typeof id !== "string") continue;
    const answer = warranted(app, f, id, request, heard);
    if ("ok" in answer) continue;
    delete checked.data[f.id];
    if ("several" in answer) checked.unresolved.push({ field: f.id, answer });
  }
}

/* ───────────────────────────────── earlier forms, as the keeper sees them ── */

const NOT_SAVED = "It is not saved yet: check it and press Save.";
// How the two replies end that say there was nothing to write: the row is
// there already, or already says that. Written below and read by the
// executor (nothingToWrite), from the same two pieces: for a step of an
// automation that is the work found done, not a step that failed.
const NOTHING_ADDED = "nothing was added.";
const NOTHING_CHANGES = "nothing would change.";
export const nothingToWrite = (reply: string): boolean => {
  const said = reply.trimEnd();
  return said.endsWith(`; ${NOTHING_ADDED}`) || said.endsWith(`; ${NOTHING_CHANGES}`);
};
const SAVED_LEAD = /^You saved /;
const DISCARDED_LEAD = /^You discarded the /;
// The line for a form put away by a change to its app. Written here
// (putAwayLine) and read here, from the same two pieces, so that what is
// written into a thread is always something the reading below knows.
const PUT_AWAY_CHANGED = " changed, so the ";
const PUT_AWAY_FORM = " form that was waiting here was put away: ";
const PUT_AWAY_UNUSED = " no longer uses your ";

/** What a put-away line says of itself: the app that was changed, the
 *  thing the form was for, and the shared app the changed one stopped
 *  using when that is the reason given. Null for any other line. */
function putAwayOf(said: string): { app: string; singular: string; unused: string | null } | null {
  const line = said.split("\n", 1)[0]!;
  const changed = line.indexOf(PUT_AWAY_CHANGED);
  const form = changed > 0 ? line.indexOf(PUT_AWAY_FORM, changed + PUT_AWAY_CHANGED.length) : -1;
  if (form <= 0) return null;
  const app = line.slice(0, changed);
  const reason = line.slice(form + PUT_AWAY_FORM.length);
  const lead = `${app}${PUT_AWAY_UNUSED}`;
  return { app, singular: line.slice(changed + PUT_AWAY_CHANGED.length, form), unused: reason.startsWith(lead) && reason.endsWith(".") ? reason.slice(lead.length, -1) : null };
}
const isPutAway = (said: string): boolean => putAwayOf(said) !== null;

const listed = (names: string[]): string => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/**
 * What is written into a conversation when a change to an app puts away a
 * form that was waiting there. The person discarded nothing, so it is not
 * "You discarded…"; and the form's own account above it still reads "not
 * saved yet", so it has to be a line the keeper's view of the thread
 * closes that form with (formsAsCalls), or the form reads as waiting for
 * the rest of the thread. Nothing is looked up here: the labels are the
 * ones the fields had, which the app as it is now can no longer give.
 *
 * `held` names the fields the form held that the app no longer has;
 * `gone` is for a form whose whole thing left, and is its plural. With
 * neither to say, it still says a whole sentence.
 *
 * `unused` is for a form on a thing of a shared app that this app no
 * longer uses, and is that shared app's name. A person filled in from
 * Loans is a row for Contacts; when Loans lost its one field that pointed
 * at a person, the line said "the app no longer has people" of an app that
 * never had any, about a card that says Contacts.
 */
export function putAwayLine(app: string, singular: string, why: { held: string[] } | { gone: string } | { unused: string }): string {
  const reason =
    "unused" in why
      ? `${app}${PUT_AWAY_UNUSED}${why.unused}.`
      : "gone" in why
        ? `the app no longer has ${why.gone}.`
        : why.held.length > 0
          ? `it held ${listed(why.held)}, which the app no longer has.`
          : "it no longer fits the app.";
  return `${app}${PUT_AWAY_CHANGED}${singular}${PUT_AWAY_FORM}${reason}`;
}

/** The harness's own account of a form, or of what became of one
 *  (routes/apps-routes.ts writes the second kind under the first). */
export const isFormAccount = (text: string): boolean => {
  const said = text.trimStart();
  return (said.startsWith("I filled in ") && said.includes(NOT_SAVED)) || SAVED_LEAD.test(said) || DISCARDED_LEAD.test(said) || isPutAway(said);
};

/** What a line under a form says became of it, or null for the form itself. */
const becameOf = (said: string): string | null =>
  SAVED_LEAD.test(said) ? "they saved it" : DISCARDED_LEAD.test(said) ? "they discarded it" : isPutAway(said) ? "it was put away unsaved when the app was changed" : null;

/**
 * Every label the fields and choices of a collection have gone by.
 *
 * An earlier form is read back off its own text, by label, and a label is
 * the one thing about a field a person can change. After "Pages" became
 * "Length", every form in every thread that said "- Pages: 300" could no
 * longer be read: it stayed as "I filled in… It is not saved yet", and the
 * model did the earlier request again. So a label that is no field's now
 * is looked for among the ones the fields used to have.
 *
 * Where those are kept is not this file's to know (the kept versions of an
 * app), so they come through here. `fields` answers field id → labels and
 * `options` choice value → labels, newest first, for a collection of the
 * app that keeps it; a field or a choice that is gone is in the answer
 * too, under the id it had. Set to nothing there are no former labels, and
 * every thread reads exactly as it did before there could be any; so does
 * the thread of an app that was never changed.
 */
export interface FormerLabels {
  fields: (app: InstalledApp, collection: string) => Record<string, string[]>;
  options: (app: InstalledApp, collection: string, field: string) => Record<string, string[]>;
}

const NO_FORMER_LABELS: FormerLabels = { fields: () => ({}), options: () => ({}) };

/**
 * What the kept versions answered, held for as long as the app stays
 * loaded. Each asking reads every version the app has kept off the disk,
 * versions are never pruned, and the keeper is told what its app holds on
 * every turn in it (describeApp): unheld, a turn's cost grew with every
 * change ever approved. Held against the loaded app itself and nothing
 * else: writing a change gives the app a new app.json, which is what makes
 * it be loaded again (apps/manifest.ts), so the answers for the app as it
 * was go with the app as it was and the first asking after an approve
 * reads the versions again. An asking that throws is not held.
 */
const keptAnswers = new WeakMap<InstalledApp, Map<string, Record<string, string[]>>>();
function askedOnce(app: InstalledApp, key: string, read: () => Record<string, string[]>): Record<string, string[]> {
  let held = keptAnswers.get(app);
  if (!held) keptAnswers.set(app, (held = new Map()));
  let found = held.get(key);
  if (!found) held.set(key, (found = read()));
  return found;
}
/** From the versions an app keeps of itself (apps/versions.ts), which for
 *  an app that was never changed holds nothing beyond the labels it has. */
const FROM_KEPT_VERSIONS: FormerLabels = {
  fields: (app, collection) => askedOnce(app, collection, () => keptLabels(app, collection)),
  options: (app, collection, field) => askedOnce(app, `${collection}\n${field}`, () => formerOptionLabels(app, collection, field)),
};
let formerLabels: FormerLabels = FROM_KEPT_VERSIONS;

/** Say where former labels come from; null for nowhere. For a test: what
 *  ships reads the kept versions. */
export function setFormerLabels(next: FormerLabels | null): void {
  formerLabels = next ?? NO_FORMER_LABELS;
}

/** The former labels as one reading of a thread asks for them: once per
 *  collection however many forms the thread holds, from the app the rows
 *  are kept in (a person filled in from Follow-ups is read by the labels
 *  Contacts has had), and never a reason for a turn to end. */
interface Former {
  fields: (collection: Collection) => Record<string, string[]>;
  options: (collection: Collection, field: string) => Record<string, string[]>;
}

function formerFor(app: InstalledApp, from: FormerLabels): Former {
  const asked = new Map<string, Record<string, string[]>>();
  const once = (key: string, read: (kept: InstalledApp, collection: string) => Record<string, string[]>, ref: string): Record<string, string[]> => {
    if (!asked.has(key)) {
      let found: Record<string, string[]> = {};
      try {
        const home = homeOf(app, ref);
        const kept = !home ? null : home.appId === app.id ? app : appById(home.appId);
        if (home && kept) found = read(kept, home.collection) ?? {};
      } catch {
        /* A version that will not read is a thread read by today's labels. */
      }
      asked.set(key, found);
    }
    return asked.get(key)!;
  };
  return {
    fields: (collection) => once(collection.id, from.fields, collection.id),
    options: (collection, field) => once(`${collection.id}\n${field}`, (kept, id) => from.options(kept, id, field), collection.id),
  };
}

/** Which of the ids in `had` went by this label and is still there (`has`),
 *  the one that went by it most lately if several did; "gone" when only
 *  ids that are no longer there did; null when nothing ever did. */
function onceCalled(had: Record<string, string[]>, label: string, has: (id: string) => boolean): string | "gone" | null {
  let best: { id: string; at: number } | null = null;
  let gone = false;
  for (const [id, labels] of Object.entries(had)) {
    const at = Array.isArray(labels) ? labels.indexOf(label) : -1;
    if (at < 0) continue;
    if (!has(id)) gone = true;
    else if (!best || at < best.at) best = { id, at };
  }
  return best ? best.id : gone ? "gone" : null;
}

/** A choice as an account wrote it, back as its value: by the label it has
 *  now, then by one it used to have. A choice that has been taken off the
 *  list is left out (undefined); text that was never a choice's label is
 *  passed as it is, as it always was. */
function choiceOf(field: Extract<Field, { type: "select" | "multiSelect" }>, said: string, had: () => Record<string, string[]>): string | undefined {
  const now = field.options.find((o) => o.label === said);
  if (now) return now.value;
  const was = onceCalled(had(), said, (value) => field.options.some((o) => o.value === value));
  return was === "gone" ? undefined : (was ?? said);
}

/** A value as a form account writes it (cellText), back as an argument. */
function argumentOf(field: Field, text: string, had: () => Record<string, string[]>): unknown {
  const said = text.trim();
  if (!said || said === "(empty)" || said === "(gone)") return undefined;
  switch (field.type) {
    case "date":
    case "datetime":
      return /\d{4}-\d{2}-\d{2}/.exec(said)?.[0];
    case "boolean":
      return said === "yes";
    case "number":
      return Number.isFinite(Number(said)) ? Number(said) : undefined;
    case "select":
      return choiceOf(field, said, had);
    case "multiSelect":
      return said.split(", ").flatMap((part) => choiceOf(field, part, had) ?? []);
    default:
      // A reference is given by title, which is how the model passes one.
      return said;
  }
}

/** A form account as the call it stands for, with what else the reading of
 *  a thread needs of it: the collection it was read as, and whether a line
 *  of it was left out because its field is not one the app has. */
interface FormCall {
  name: "add_record" | "change_record";
  args: { collection: string; record?: string; values: Record<string, unknown> };
  collection: Collection;
  dropped: boolean;
}

/** The call a form account stands for, read back off its own text. */
function callOf(app: InstalledApp, account: string, former: Former): FormCall | null {
  const [lead = "", ...rest] = account.trimStart().split("\n");
  const lines = rest.map((l) => /^- ([^:]+): (.*)$/.exec(l)).filter((m): m is RegExpExecArray => m !== null);
  type Reading = { collection: Collection; record: string; values: Record<string, unknown>; exact: boolean; read: number; dropped: boolean };
  // A form whose labels are not all the collection's today, read by what
  // its fields used to be called. Kept apart from the ones read exactly:
  // a label one collection has now is that collection's before it is a
  // label another one used to have.
  const loose: { added: Reading[]; changed: Reading[] } = { added: [], changed: [] };
  const changes: Reading[] = [];
  for (const collection of app.collections) {
    const home = homeName(app, collection.id);
    const added = lead.startsWith(`I filled in ${article(`new ${collection.singular}`)} for ${home}. `);
    const changedAt = lead.startsWith("I filled in a change to ") ? lead.indexOf(` in ${home}. ${NOT_SAVED}`) : -1;
    if (!added && changedAt < 0) continue;
    const now = lines.map((m) => ({ field: collection.fields.find((f) => f.label === m[1]) as Field | "gone" | undefined, label: m[1]!, text: m[2]! }));
    const exact = now.every((x) => x.field);
    // Two collections can share a home and a noun; the labels say which.
    // A label that is no field's now may be one a field used to have (the
    // line is read as that field's), or one a removed field had (the line
    // is dropped, and the call is made from the rest); a label nothing in
    // the collection ever had means it is some other collection's form.
    //
    // And a label that two of the collection's fields have gone by, when
    // neither goes by it now, is nobody's to place. Pages was removed, a
    // new field was called Pages and later renamed: the old form's
    // "- Pages: 412" was shown to the keeper as a value under the new
    // field, which no row ever held there, because of the two only the new
    // one was still a field. The text cannot say which was meant, so the
    // line is dropped like a removed field's. A label a field has NOW is
    // read as that field's before any of this is asked, as it always was.
    const fields = exact
      ? now
      : now.map((x) => {
          if (x.field) return x;
          const had = former.fields(collection);
          if (Object.values(had).filter((labels) => Array.isArray(labels) && labels.includes(x.label)).length > 1) return { ...x, field: "gone" as const };
          const was = onceCalled(had, x.label, (id) => collection.fields.some((f) => f.id === id));
          return { ...x, field: was === "gone" ? ("gone" as const) : collection.fields.find((f) => f.id === was) };
        });
    if (fields.some((x) => !x.field)) continue;
    const values: Record<string, unknown> = {};
    let read = 0;
    for (const { field, text } of fields) {
      if (!field || field === "gone") continue;
      read += 1;
      const value = argumentOf(field, added ? text : text.slice(text.lastIndexOf(" → ") + 3), () => former.options(collection, field.id));
      if (value !== undefined) values[field.id] = value;
    }
    const dropped = fields.some((x) => x.field === "gone");
    const reading: Reading = { collection, record: added ? "" : lead.slice("I filled in a change to ".length, changedAt), values, exact, read, dropped };
    if (added && exact) return { name: "add_record", args: { collection: collection.id, values }, collection, dropped };
    if (added) loose.added.push(reading);
    else if (exact) changes.push(reading);
    else loose.changed.push(reading);
  }
  // Of several read by former labels, the one more of whose lines are
  // fields it still has; the first of them when that does not say.
  const most = (readings: Reading[]): Reading[] => [...readings].sort((a, b) => b.read - a.read);
  if (loose.added.length > 0) {
    const added = most(loose.added)[0]!;
    return { name: "add_record", args: { collection: added.collection.id, values: added.values }, collection: added.collection, dropped: added.dropped };
  }
  changes.push(...most(loose.changed));
  // A change's lead names the row and the app it is kept in, and no
  // collection. Two collections of one app can share every label that was
  // changed (authors and publishers, each with Notes), and with the first
  // of them taken a change to the publisher Penguin was shown to the
  // keeper as a change to an author. The row says which: the collection
  // that has one called that, or, when the change was to the name itself
  // and has been saved, one called what it was changed to. With neither
  // (renamed again since, or removed), or with rows that cannot be read,
  // it is the first, as it was: this runs on the way to every keeper turn
  // in the thread and must not end one.
  const has = (c: (typeof changes)[number], title: unknown): boolean => {
    if (typeof title !== "string" || !title) return false;
    try {
      return listRows(app, c.collection.id).some((row) => titleOf(c.collection, row) === title);
    } catch {
      return false;
    }
  };
  const renamedTo = (c: (typeof changes)[number]): unknown => (c.collection.titleField ? c.values[c.collection.titleField] : undefined);
  const change = (changes.length > 1 ? (changes.find((c) => has(c, c.record)) ?? changes.find((c) => has(c, renamedTo(c)))) : undefined) ?? changes[0];
  return change ? { name: "change_record", args: { collection: change.collection.id, record: change.record, values: change.values }, collection: change.collection, dropped: change.dropped } : null;
}

/**
 * The lines the harness would write under this form were it saved or
 * discarded as it was filled in (recordOutcome, routes/apps-routes.ts),
 * word for word. They are how a line is known to be this form's and not
 * just the nearest one's. A form whose name was changed on the card before
 * it was saved is not among them, and is read as it was before there was
 * anything to compare.
 */
function outcomesOf(app: InstalledApp, call: FormCall): string[] {
  const { collection } = call;
  const home = homeName(app, collection.id);
  const prose = collection.fields.find((f) => f.id === collection.titleField)?.type === "longText";
  const named = (title: string): string => (prose ? `the ${collection.singular} "${title.length > 60 ? `${title.slice(0, 60)}…` : title}"` : title);
  if (call.name === "add_record") {
    const title = titleOf(collection, { id: "", collection: collection.id, data: call.args.values, createdAt: "", updatedAt: "" });
    return [`You saved ${named(title)} to ${home}.`, `You discarded the new ${collection.singular}. Nothing in ${home} changed.`];
  }
  // A change is named by what its row is called once saved: what it was
  // called when the form was filled in, or what the change itself calls it.
  const renamed = collection.titleField ? call.args.values[collection.titleField] : undefined;
  const titles = [call.args.record ?? "", ...(typeof renamed === "string" && renamed ? [renamed] : [])];
  return [...titles.map((title) => `You saved the change to ${named(title)} in ${home}.`), `You discarded the change. Nothing in ${home} changed.`];
}

/**
 * The thread as the keeper is shown it: an earlier form as the call it
 * was, with what became of it as that call's result.
 *
 * A thread reaches a turn as text, so a form that was filled in is a
 * reply that reads "I filled in a new person for Contacts…", and under it
 * "You saved Bruno Dias to Contacts." To a model that is two examples of
 * the work being done by saying so. In the window the next thing told was
 * answered in those words with nothing called, taken back, and asked for
 * again; replayed (scripts/app-bench.mjs, the cases in a thread), three
 * told requests of four needed the correction, one of those then ended on
 * the floor reply, and one said "the record is now in the app".
 *
 * Taking the two lines out of view was tried first and is worse: with the
 * earlier request standing unanswered the model did it again, a second
 * Bruno Dias beside the Mara Voss that was asked for. So they are shown
 * as what happened: the call, and a result that says it is finished. Read
 * back off the harness's own text, which this file writes, so a thread
 * restored from the window and one still in memory are the same thing.
 *
 * Only for turns before this one (`before`): a reply of this turn that
 * copies the wording is the failure itself, not a call that was made. An
 * account this cannot read (another app's, or a collection that has since
 * gone) is left as the text it is, and so is the line under it that says
 * what became of it: a form left reading "not saved yet" with its "You
 * saved…" taken away is the earlier request standing unanswered again.
 *
 * Which form a line is about is not always the one above it. A line is
 * written when the thing happens, at the end of the conversation as it
 * then is, and a conversation can hold two forms that are both waiting.
 * Read by nearness alone, Save on the first of two was shown as the
 * second's, and a form put away by a change to the app, a line that is
 * always written late and names no row, closed whichever form was last:
 * the keeper was told the put-away form was waiting and the waiting one
 * put away, and the waiting one's own "You saved…" then had nothing left
 * to close. So every form shown as a call is kept for the whole reading,
 * and a line goes to the form it names: for a saved or discarded line,
 * the one waiting form whose own outcome it is word for word; for a
 * put-away line, a waiting form of the thing it names, in the app it
 * names, one that held something the app no longer has before one that
 * did not. A saved or discarded line that names no one form is read by
 * nearness, as it was.
 *
 * `labels` is where the labels fields used to have come from; left out,
 * it is whatever setFormerLabels was given.
 */
export function formsAsCalls<M extends { role: string; content: string | null; tool_calls?: unknown[] }>(messages: M[], before: number, app: InstalledApp, labels: FormerLabels = formerLabels): M[] {
  const out: M[] = [];
  const former = formerFor(app, labels);
  interface Shown {
    result: M;
    pending: boolean;
    /** A line of it was for a field the app does not have. */
    dropped: boolean;
    singular: string;
    /** The app its rows are kept in, by name and by id, lowercased. */
    homes: string[];
    outcomes: string[];
  }
  // The form last shown as a call, until the person next speaks.
  let open: Shown | null = null;
  // Every form shown as a call in this reading, whoever spoke since.
  const shown: Shown[] = [];
  // Forms left as text that nothing under them has yet closed.
  let unread = 0;
  const putAwayFrom = (line: NonNullable<ReturnType<typeof putAwayOf>>): Shown | null => {
    const waiting = shown
      .filter((form) => form.pending && form.singular === line.singular && (line.unused !== null ? form.homes.includes(line.unused.toLowerCase()) : line.app === app.manifest.name))
      .reverse();
    return waiting.find((form) => form.dropped) ?? waiting[0] ?? null;
  };
  const namedBy = (line: string): Shown | null => {
    const fits = shown.filter((form) => form.pending && form.outcomes.includes(line));
    return fits.length === 1 ? fits[0]! : null;
  };
  messages.forEach((m, at) => {
    const text = m.role === "assistant" && typeof m.content === "string" && !m.tool_calls?.length ? m.content.trimStart() : null;
    if (at >= before || text === null || !isFormAccount(text)) {
      if (m.role === "user") open = null;
      out.push(m);
      return;
    }
    const became = becameOf(text);
    if (became) {
      // What became of a form. Said as that call's result when the form
      // was shown as a call; kept as the line it is under a form that was
      // left as text; and with no form for it to be about, it is news of
      // nothing the model was shown, and is left out.
      const away = putAwayOf(text);
      const about: Shown | null = away ? putAwayFrom(away) : (namedBy(text.trimEnd()) ?? (open?.pending ? open : null));
      if (about) {
        about.result.content = `The form was shown to the user, and ${became}. This is finished.`;
        about.pending = false;
      } else if (unread > 0) {
        unread -= 1;
        out.push(m);
      }
      return;
    }
    const call = callOf(app, text, former);
    if (!call) {
      unread += 1;
      out.push(m);
      return;
    }
    const id = `form_${at}`;
    const result = { role: "tool", tool_call_id: id, name: call.name, content: "The form was shown to the user. Saving it is theirs to do. This is finished." } as unknown as M;
    out.push({ role: "assistant", content: "", tool_calls: [{ id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] } as unknown as M, result);
    let outcomes: string[] = [];
    try {
      outcomes = outcomesOf(app, call);
    } catch {
      /* Then no line names it, and it is read by nearness: never a turn ended. */
    }
    open = { result, pending: true, dropped: call.dropped, singular: call.collection.singular, homes: [homeName(app, call.collection.id), homeOf(app, call.collection.id)?.appId ?? ""].map((name) => name.toLowerCase()), outcomes };
    shown.push(open);
  });
  return out;
}

/** What stands in the way of a reference, as a reply to the person: the
 *  harness's, because the model's next move on "nobody called Ana" was to
 *  add one. */
function unresolvedReply(app: InstalledApp, collection: Collection, checked: ReturnType<typeof checkValues>, request: string | null): { text: string; widget?: Widget } {
  const first = checked.unresolved[0]!;
  const field = collection.fields.find((f) => f.id === first.field) as Extract<Field, { type: "reference" }>;
  const target = collectionOf(app, field.collection)!;
  if ("several" in first.answer) {
    const { several, titles } = first.answer;
    const text = `"${several}" is more than one ${target.singular} in ${homeName(app, field.collection)}: ${titles.join(", ")}. Which one?`;
    return {
      text,
      ...(request
        ? {
            widget: {
              type: "choice" as const,
              id: randomUUID(),
              question: `Which ${target.singular}?`,
              // Sent as the person's own next message, with the name
              // written out: nothing is kept between the two turns.
              options: titles.slice(0, 6).map((t) => ({ label: t, send: `${request.replace(/[.?!\s]+$/, "")} (I mean ${t})` })),
            },
          }
        : {}),
    };
  }
  const name = first.answer.none;
  // Filled in a moment ago and not saved is the usual reason: the card is
  // still up, and the row does not exist until Save is pressed.
  const waiting = pendingProposals(app).find((p) => p.ref === field.collection && !p.recordId && String(p.values[target.titleField ?? ""] ?? "").toLowerCase().includes(name.toLowerCase()));
  if (waiting) {
    return { text: `${String(waiting.values[target.titleField ?? ""])} is filled in and not saved yet, so there is nobody to put this against. Press Save on that card, then ask again.` };
  }
  const inApp = homeName(app, field.collection);
  return {
    text: `There is no ${target.singular} called "${name}" in ${inApp}, so there is nobody to put this against. Add them first, then ask again.`,
    // The way forward as a button, said in words like every other answer
    // here. Only for a name: a card for "the plumber" would be a person
    // called that.
    ...(request && /^\p{Lu}/u.test(name) && name.length <= 60
      ? { widget: { type: "choice" as const, id: randomUUID(), question: `Add ${name}?`, options: [{ label: `Add ${name}`, send: `add ${name}, in ${inApp}` }] } }
      : {}),
  };
}

/**
 * A choice that is not one of the field's, on a field that need not be
 * filled in, is left out and not sent back. "Had coffee with Nina" came
 * with kind "coffee"; refused, the model's next call was a change to a
 * row called "interactions-1", and the turn ended on that. The person
 * picks from the list on the card, which is what the list is for.
 */
function withoutStrayChoices(collection: Collection, values: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) {
    const k = key.trim().toLowerCase();
    const field = collection.fields.find((f) => f.id === k) ?? collection.fields.find((f) => f.label.toLowerCase() === k);
    if (field && !field.required && field.type === "select" && typeof value === "string") {
      const v = value.trim().toLowerCase();
      if (!field.options.some((o) => o.value.toLowerCase() === v || o.label.toLowerCase() === v)) continue;
    }
    out[key] = value;
  }
  return out;
}

async function addRecord(args: Record<string, unknown>): Promise<ToolOutput> {
  if (!scope) return NO_APP;
  const { app } = scope;
  const collection = findCollection(app, args.collection);
  if (!collection) return `${app.manifest.name} has no collection "${String(args.collection ?? "")}". It holds: ${collectionList(app)}.`;
  const values = args.values && typeof args.values === "object" && !Array.isArray(args.values) ? (args.values as Record<string, unknown>) : null;
  if (!values || Object.keys(values).length === 0) return `Put what you know in "values", as field: value. The fields of ${collection.id}: ${collection.fields.map((f) => f.id).join(", ")}.`;
  const now = new Date();
  let checked = checkValues(app, collection.id, withoutStrayChoices(collection, values), { whole: true, now });
  holdReferences(app, collection, checked, scope.request, scope.heard ?? "");
  settleFromRequest(app, collection, checked, scope.request);
  if (checked.unresolved.length > 0) {
    const said = unresolvedReply(app, collection, checked, scope.request);
    return { text: said.text, final: said.text, ...(said.widget ? { widget: said.widget } : {}) };
  }
  // Something the collection will not take is the model's to put right,
  // so it goes back as an ordinary result. What is only MISSING is not:
  // the person fills that in on the card, which is what a form is for.
  const wrong = checked.problems.filter((p) => !/ is needed\.$/.test(p));
  if (wrong.length > 0) return wrong.join(" ");
  // Held to what the person said (apps/said.ts): what nobody said is left
  // out, and the values are read again so that a field left out falls
  // back to its default (a conversation with no day said is today's).
  // A new row called what a row there is already called is a change to
  // that row. "Tom Reed moved to Hooli" came as a new person named Tom
  // Reed at Hooli, and saved it would have been two of him. For a title
  // of any kind that is written on one line: a thing called by its email,
  // number or day is told apart by that as a person is by a name, and
  // "ana@acme.example moved to the paid plan" was filled in as a second
  // subscriber while the rule read only text. Not for long text: two
  // conversations may well have the same summary. And only when the
  // title is the person's (titleIsTheirs): one the model made up names
  // no row, and what it came with is a new row to be read on its card.
  const titleField = collection.fields.find((f) => f.id === collection.titleField);
  const called = titleField && titleField.type !== "longText" ? String(checked.data[titleField.id] ?? "").trim().toLowerCase() : "";
  const there = called ? listRows(app, collection.id).find((row) => titleOf(collection, row).trim().toLowerCase() === called) : null;
  if (there && titleField && titleIsTheirs(app, collection, titleField, there, checked.data[titleField.id], scope.request, scope.heard ?? "", now)) {
    const rest = Object.fromEntries(Object.entries(checked.data).filter(([k, v]) => k !== titleField.id && JSON.stringify(there.data[k] ?? null) !== JSON.stringify(v)));
    if (Object.keys(rest).length === 0) {
      const text = `${titleOf(collection, there)} is already in ${homeName(app, collection.id)}; ${NOTHING_ADDED}`;
      return { text, final: text };
    }
    return changeRecord({ collection: collection.id, record: there.id, values: rest });
  }
  if (scope.request) {
    const not = unsaid(collection, checked.data, scope.request, scope.heard ?? "", now, true);
    if (not.dropped.length > 0 || Object.keys(not.replaced).length > 0) {
      const kept = Object.fromEntries(Object.entries({ ...checked.data, ...not.replaced }).filter(([k]) => !not.dropped.includes(k)));
      checked = checkValues(app, collection.id, kept, { whole: true, now });
    }
  }

  const proposal = propose(app, { ref: collection.id, recordId: null, values: checked.data, sessionId: scope.sessionId, request: scope.request });
  const widget = formWidget(app, proposal)!;
  const lines = collection.fields.filter((f) => checked.data[f.id] !== undefined).map((f) => `- ${f.label}: ${shown(app, f, checked.data[f.id], now)}`);
  const missing = collection.fields.filter((f) => f.required && checked.data[f.id] === undefined).map((f) => f.label);
  const final =
    `I filled in ${article(`new ${collection.singular}`)} for ${homeName(app, collection.id)}. ${NOT_SAVED}\n\n${lines.join("\n")}` +
    (missing.length > 0 ? `\n\nStill needed before it can be saved: ${missing.join(", ")}.` : "");
  return { text: final, widget, final };
}

async function changeRecord(args: Record<string, unknown>): Promise<ToolOutput> {
  if (!scope) return NO_APP;
  const { app } = scope;
  const collection = findCollection(app, args.collection ?? scope.open?.ref);
  if (!collection) return `${app.manifest.name} has no collection "${String(args.collection ?? "")}". It holds: ${collectionList(app)}.`;
  const values = args.values && typeof args.values === "object" && !Array.isArray(args.values) ? (args.values as Record<string, unknown>) : null;
  if (!values || Object.keys(values).length === 0) return `Put what changes in "values", as field: new value. The fields of ${collection.id}: ${collection.fields.map((f) => f.id).join(", ")}.`;

  // Which row: the one named, or with nothing named the one open in the
  // window. Found by its title, the way a reference is, and never guessed
  // between two.
  const named = String(args.record ?? "").trim();
  let row: Row | null = null;
  if (!named || /^(?:this|it|that|him|her|them|the open (?:one|row))$/i.test(named)) {
    row = scope.open && scope.open.ref === collection.id ? getRow(app, collection.id, scope.open.id) : null;
    if (!row) return `Say which ${collection.singular} in "record", by its ${collection.titleField ?? "name"}.`;
  } else {
    const asRef = { id: "record", label: collection.singular, type: "reference" as const, collection: collection.id, many: false, required: true, hidden: false };
    let answer = resolveReference(app, asRef, named);
    // Which row is the person's to say, as for a reference (warranted).
    if ("id" in answer && scope.request) {
      const held = warranted(app, asRef, answer.id, scope.request, scope.heard ?? "");
      if ("several" in held) answer = held;
    }
    const meant = "several" in answer ? saidInFull(answer.titles, scope.request) : null;
    if (meant) answer = resolveReference(app, asRef, meant);
    if ("several" in answer) {
      const text = `"${answer.several}" is more than one ${collection.singular} in ${homeName(app, collection.id)}: ${answer.titles.join(", ")}. Which one?`;
      const request = scope.request;
      return {
        text,
        final: text,
        ...(request
          ? {
              widget: {
                type: "choice" as const,
                id: randomUUID(),
                question: `Which ${collection.singular}?`,
                options: answer.titles.slice(0, 6).map((t) => ({ label: t, send: `${request.replace(/[.?!\s]+$/, "")} (I mean ${t})` })),
              },
            }
          : {}),
      };
    }
    if ("none" in answer) {
      const text = `There is no ${collection.singular} called "${named}" in ${app.manifest.name}, so nothing was changed.`;
      return { text, final: text };
    }
    row = getRow(app, collection.id, answer.id);
    if (!row) return `That ${collection.singular} is no longer there.`;
  }

  const now = new Date();
  const checked = checkValues(app, collection.id, values, { whole: false, now });
  holdReferences(app, collection, checked, scope.request, scope.heard ?? "");
  settleFromRequest(app, collection, checked, scope.request);
  if (checked.unresolved.length > 0) {
    const said = unresolvedReply(app, collection, checked, scope.request);
    return { text: said.text, final: said.text, ...(said.widget ? { widget: said.widget } : {}) };
  }
  if (checked.problems.length > 0) return checked.problems.join(" ");
  // A change nobody asked for is not made (apps/said.ts).
  if (scope.request) {
    const not = unsaid(collection, checked.data, scope.request, scope.heard ?? "", now, false);
    for (const id of not.dropped) delete checked.data[id];
  }
  // Told to set a field to what it already is: there is no change to save,
  // and a card saying so would be a form with nothing in it.
  const differs = Object.entries(checked.data).filter(([k, v]) => JSON.stringify(row!.data[k] ?? null) !== JSON.stringify(v));
  if (differs.length === 0) {
    const text = `${titleOf(collection, row)} already says that; ${NOTHING_CHANGES}`;
    return { text, final: text };
  }
  const changes = Object.fromEntries(differs);
  const proposal = propose(app, { ref: collection.id, recordId: row.id, values: changes, sessionId: scope.sessionId, request: scope.request });
  const widget = formWidget(app, proposal)!;
  const lines = collection.fields
    .filter((f) => f.id in changes)
    .map((f) => `- ${f.label}: ${shown(app, f, row!.data[f.id], now)} → ${shown(app, f, changes[f.id], now)}`);
  const final = `I filled in a change to ${titleOf(collection, row)} in ${homeName(app, collection.id)}. ${NOT_SAVED}\n\n${lines.join("\n")}`;
  return { text: final, widget, final };
}

/* ──────────────────────────────────────────────────────── the four tools ── */

const SHOW_VIEW: BuiltinTool = {
  name: "show_view",
  origin: "builtin",
  description: "Open one of the app's ready-made views and read its rows. Use it when a view is what was asked for.",
  parameters: { type: "object", properties: { view: { type: "string", description: "The view's id." } }, required: ["view"] },
  run: showView,
};

const FIND_RECORDS: BuiltinTool = {
  name: "find_records",
  origin: "builtin",
  description: "Look in one collection of the app: rows with the given words in them, or every row when query is left out.",
  parameters: {
    type: "object",
    properties: {
      collection: { type: "string", description: "Which collection to look in." },
      query: { type: "string", description: "Words to look for, like a name or a company. Leave out to list everything." },
    },
    required: ["collection"],
  },
  run: findRecords,
};

const ADD_RECORD: BuiltinTool = {
  name: "add_record",
  origin: "builtin",
  description: "Fill in a new row for the user to check and save. It saves nothing itself. Put only what the user said into values.",
  parameters: {
    type: "object",
    properties: {
      collection: { type: "string", description: "Which collection the new row is for." },
      values: { type: "object", description: "What is known, as field: value.", properties: {} },
    },
    required: ["collection", "values"],
  },
  run: addRecord,
};

const CHANGE_RECORD: BuiltinTool = {
  name: "change_record",
  origin: "builtin",
  description: "Fill in a change to a row that exists, for the user to check and save. It saves nothing itself.",
  parameters: {
    type: "object",
    properties: {
      collection: { type: "string", description: "Which collection the row is in." },
      record: { type: "string", description: "Which row, by its name as the app has it." },
      values: { type: "object", description: "Only what changes, as field: new value.", properties: {} },
    },
    required: ["collection", "record", "values"],
  },
  run: changeRecord,
};

export const RECORD_TOOL_NAMES = ["show_view", "find_records", "add_record", "change_record"] as const;

/**
 * Withheld until there is an app to use them on, and where there is no
 * routing: the agent that holds them exists only with routing on, and in
 * single-agent mode four more definitions would push the web tools off the
 * end of a sixteen-tool list for something nothing there can scope.
 */
export function buildRecordTools(): BuiltinTool[] {
  if (!config.routingEnabled || appsWithData().length === 0) return [];
  return [SHOW_VIEW, FIND_RECORDS, ADD_RECORD, CHANGE_RECORD];
}

/**
 * An id as the keeper is shown it. An id is made from its label, so the
 * id alone says what the field is, except where the label has no Latin
 * letter or digit to make one from: 店, 金額 and 日付 are then field,
 * field_2 and field_3, their choices option and option_2, and that was the
 * whole of what the keeper was told of the app. There the label goes
 * beside the id. checkValues takes a label for a field and an option's
 * label for its value, so either one copied into a call is read.
 *
 * Only there. Every other field is shown as it was when the keeper was
 * measured on the shipped apps (scripts/app-bench.mjs), where an id and
 * its label can differ in words: `done` is labelled "Followed up".
 */
const hinted = (id: string, label: string): string => (/[a-z0-9]/i.test(label.normalize("NFD")) ? id : `${id} "${label}"`);

/** A table's own entry: a field's id may be `constructor`. */
const labelsOf = (had: Record<string, string[]>, key: string): string[] => (Object.hasOwn(had, key) && Array.isArray(had[key]) ? had[key]! : []);

/**
 * The other place an id stops saying what its field is: an app that was
 * changed after it had rows. A field keeps its id for the app's life, so
 * once Notes has been renamed Review its id is still `notes`, and when a
 * new field is then called Notes it is `notes_2`. Shown ids alone, the
 * keeper was told `notes, notes_2` of an app whose every card, row and
 * request says Review and Notes: the name the person uses was nowhere in
 * what it was given, and a value passed under the id it was shown landed
 * under the renamed field. So a field that has gone by another label, or
 * whose label another field of the thing has gone by, has its label
 * beside its id, and so has a choice that was renamed.
 *
 * Asked of the labels fields used to have (`former`), which for an app
 * that was never changed, and for the ones that ship, holds one label for
 * each: those read exactly as they did when the keeper was measured.
 */
const fieldHint = (app: InstalledApp, c: Collection, f: Field, former: Former): string => {
  const had = former.fields(c);
  const renamed = labelsOf(had, f.id).length > 1 || Object.keys(had).some((id) => id !== f.id && labelsOf(had, id).includes(f.label));
  const id = renamed ? `${f.id} "${f.label}"` : hinted(f.id, f.label);
  switch (f.type) {
    case "reference": {
      const target = collectionOf(app, f.collection);
      return `${id} (${target ? article(target.singular) : "a row"}, by name)`;
    }
    case "select":
    case "multiSelect": {
      const choices = former.options(c, f.id);
      return `${id} (${f.options.map((o) => (labelsOf(choices, o.value).length > 1 ? `${o.value} "${o.label}"` : hinted(o.value, o.label))).join(", ")})`;
    }
    case "date":
      return `${id} (a date)`;
    case "datetime":
      return `${id} (a date and time)`;
    case "number":
      return `${id} (a number)`;
    case "boolean":
      return `${id} (yes or no)`;
    default:
      return id;
  }
};

/**
 * The app a turn is in, as its agent is told it: what it holds, field by
 * field, and the views it can open. This is the whole of what makes the
 * one agent this app's agent for the turn. It goes after the role and
 * does not change between two turns in the same app, so the model server
 * still reuses the request up to it (CLAUDE.md, the minute in the system
 * message).
 */
export function describeApp(app: InstalledApp, now: Date = new Date()): string {
  const lines: string[] = [`You are working in the user's app "${app.manifest.name}"${app.manifest.description ? `: ${app.manifest.description}` : "."}`, "", "What it holds:"];
  const former = formerFor(app, formerLabels);
  for (const c of app.collections) {
    const home = c.id.includes(".") ? `, kept in ${installedApps().find((a) => a.id === c.id.split(".")[0])?.manifest.name ?? c.id.split(".")[0]}` : "";
    lines.push(`- ${c.id} (one is ${article(c.singular)}${home}): ${c.fields.filter((f) => !f.hidden).map((f) => fieldHint(app, c, f, former)).join(", ")}`);
  }
  lines.push("", "Its views:");
  for (const v of app.views) lines.push(`- ${v.id}: ${v.label}${v.description ? `. ${v.description}` : ""}`);
  const dated = app.collections.some((c) => c.fields.some((f) => f.type === "date" || f.type === "datetime"));
  if (dated) lines.push("", daysAround(now));
  if (app.guide) lines.push("", app.guide);
  return lines.join("\n");
}

/**
 * The tools as this turn's app has them: the same four, with the
 * collections and views of the one app written into what the model may
 * choose from. A closed list in the schema is the difference between
 * picking a view and inventing one.
 */
export function forApp(tools: ToolDef[], app: InstalledApp): ToolDef[] {
  const collections = app.collections.map((c) => c.id);
  const views = app.views.map((v) => v.id);
  return tools.map((tool) => {
    if (tool.origin !== "builtin" || !(RECORD_TOOL_NAMES as readonly string[]).includes(tool.name)) return tool;
    const properties = { ...(tool.parameters.properties as Record<string, Record<string, unknown>>) };
    if (properties.collection) properties.collection = { ...properties.collection, enum: collections };
    if (properties.view) properties.view = { ...properties.view, enum: views };
    return { ...tool, parameters: { ...tool.parameters, properties } };
  });
}

/** The rows a message names, said on the message itself. Used by the turn
 *  loop; here because it is the same wording as a tool's result. */
export function namedNote(app: InstalledApp, named: Array<{ home: string; ref: string; title: string; row: Row; whole?: boolean }>, now: Date = new Date(), asked = true): string {
  if (named.length === 0) return "";
  // One row, named in full, is usually what the message is about: what
  // else in the app points at it goes along (a person's conversations),
  // which is what find_records would have returned for the name.
  // Not on a turn that tells the app something: shown Tom's last
  // conversation while logging a new one, the model copied its summary.
  const about = asked && named.length === 1 && named[0]!.whole ? named[0]! : null;
  const related = about
    ? rowsPointingAt(app, about.ref, about.row.id, now)
        .filter((g) => g.table.total > 0)
        .map((g) => `${g.collection.label} for ${about.title}: ${g.table.total}.\n${g.table.rows.slice(0, 5).map((r, i) => `${i + 1}. ${rowLine(g.table, r)}`).join("\n")}`)
    : [];
  const lines = named.map((n) => {
    const collection = collectionOf(app, n.ref);
    const home = installedApps().find((a) => a.id === n.home)?.manifest.name ?? n.home;
    const rest = describeRow(app, n.ref, n.row, now)
      .filter((f) => f.value !== n.title)
      .map((f) => `${f.label}: ${f.value}`)
      .join("; ");
    return `- ${n.title} (${article(collection?.singular ?? "row")} in ${home})${rest ? ` — ${rest}` : ""}`;
  });
  return `(Already in the user's apps, looked up for you by name:\n${lines.join("\n")}${related.length > 0 ? `\n${related.join("\n")}` : ""})`;
}

/** The row open in the app's window, said on the message: what "this",
 *  "her" or "it" means when the person is looking at one. */
export function openRowNote(app: InstalledApp, row: Row, now: Date = new Date()): string {
  const collection = collectionOf(app, row.collection);
  if (!collection) return "";
  const all = describeRow(app, row.collection, row, now)
    .map((f) => `${f.label}: ${f.value}`)
    .join("; ");
  return `(Open on the user's screen now, and what "this", "it", "him" or "her" means: the ${collection.singular} ${titleOf(collection, row)} — ${all})`;
}
