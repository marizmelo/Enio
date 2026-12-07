import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { putAwayLine } from "../tools/records.js";
import { forgetIndexFor } from "./cross-index.js";
import { DESIGN_TYPE_LABELS, compileDesign, type DesignType } from "./design.js";
import { discardDraft, getDraft, startUndoChange, viewDraft, type Draft } from "./drafts.js";
import { appById, forgetLoadedApps, loadApps, type InstalledApp } from "./manifest.js";
import { dataFile, heldKeys, heldOptions, listRows, putAwayForm, waitingFormsHolding, type WaitingForm } from "./records.js";
import { AppManifest, type Collection, type View } from "./schema/app.js";
import type { Field } from "./schema/fields.js";
import { cannotChange, designOf, keptVersions, madeStamp, newestKept } from "./versions.js";

/**
 * A change to an app that has rows: what it would do, and the press that
 * makes it.
 *
 * The working copy (drafts.ts) is what a person, Enio's model, Put back and
 * Undo all edit. None of them changes the app. This file is the one door:
 * it says what the working copy would do to the app as it is (`previewChange`),
 * and it makes the change when a person approves what they were shown
 * (`approveChange`). No tool reaches either, and no model approves.
 *
 * Four things here are deliberate.
 *
 *   The before and after is of the two APPS, not of the edits. The app as it
 *   is (its app.json) is compared with the app the working copy compiles to
 *   (`compare`), and nothing is taken from what was asked for. Compiling
 *   moves things nobody named: take out a date and the view built on it
 *   goes, the columns of another view shift, and new rows are dated by a
 *   different field. Read off the edits, a person would approve "Removed:
 *   Due date" and find the Due view gone.
 *
 *   Every difference is accounted for or the change is refused. Both apps
 *   are walked whole and each path that differs has to be claimed by a row
 *   or by a line under one (`differing`, `claim`). A difference nothing
 *   here knows how to say is not let through unsaid: it is the one refusal
 *   at the bottom of the list. That is the net under the tables below, and
 *   it is why a new key in the schema is refused here until somebody writes
 *   its sentence.
 *
 *   Counts are taken from the rows as they are stored, at the moment of the
 *   preview, and Approve names what it was shown (`digest`). A row saved or
 *   a form filled in while the review was open makes "12 books have one"
 *   untrue, so the press is refused with the review as it is now.
 *
 *   A version is three files together. The three there are (app.json,
 *   SKILL.md, design.json) are filed whole before anything is written; the
 *   new app.json is written last; the app is asked for again and has to
 *   load at the new version; and when it does not, the three are written
 *   back. The rows' file is not part of a change: it is not moved, closed
 *   or written for one, which is the whole of why a change to an app is
 *   never a migration.
 *
 * Rows are never rewritten here. A field taken out leaves its values in
 * each row under its id, unshown (records.ts), and a waiting form is put
 * away only after the new app is known to load.
 */

export type RowStatus = "kept" | "changed" | "added" | "removed";

export interface ChangeRow {
  kind: "thing" | "field" | "option" | "view" | "guide" | "uses";
  /** Where it sits, for the window's grouping: the thing's id, and the
   *  field's for a field or one of its options. Neither for the app's own. */
  thing?: string;
  field?: string;
  status: RowStatus;
  /** One line, as a person would say it: `Pages (a number)`. */
  before: string | null;
  after: string | null;
  /** Counted from the rows at the moment of the preview, when the row touches them. */
  data?: string;
  /** Things this brings that nobody asked for, each a sentence from a closed table. */
  also?: string[];
}

export interface ChangePreview {
  app: string;
  name: string;
  from: number;
  to: number;
  /** What would be added, removed or changed. What stays is only counted. */
  rows: ChangeRow[];
  kept: number;
  /** Non-empty: Approve is not offered. */
  refusals: string[];
  /** Waiting forms that would be put away. */
  forms: number;
  /** The working copy is the app as it is. */
  nothing: boolean;
  /** Of everything above, the forms themselves and the app this would be:
   *  what Approve must name. */
  digest: string;
  undo: boolean;
}

/** A waiting form that could not be saved as it was shown once the change
 *  is made, with what to say of it where it was waiting: the fields it held
 *  that went, the thing of the app's own that went (`gone`, its plural), or
 *  the shared app this one no longer uses (`unused`, as the review names
 *  it). A person filled in from Loans is a form about Contacts, and "the
 *  app no longer has people" was said of an app that never had any. */
export interface PutAway {
  form: WaitingForm;
  singular: string;
  why: { held: string[] } | { gone: string } | { unused: string };
}

/**
 * What the comparison is told that the two manifests do not say: what the
 * rows hold, what is waiting, what the app has been, and the two things
 * about the change that are not in an app.json. Every part has a default
 * that says "nothing", so two manifests can be compared on their own.
 */
export interface CompareContext {
  /** How many rows a thing has. */
  rows: (thing: string) => number;
  /** How many rows hold something under each key of a thing, a field today or not. */
  held: (thing: string) => Record<string, number>;
  /** How many rows hold each option of a field. */
  heldOptions: (thing: string, field: string) => Record<string, number>;
  /** Every form waiting in this app's file. */
  forms: WaitingForm[];
  /** The app.json of each version that was kept, newest first. */
  kept: AppManifest[];
  /** What the app reaches in a shared app (`contacts.people`), for its nouns and labels. */
  reachable: Collection[];
  /** What becomes of SKILL.md: nothing, written again, or left because a person wrote it. */
  guide: "same" | "updated" | "by_hand";
  /** What the checker says of the candidate, each a sentence. */
  issues: string[];
  /** The candidate is the version before: a thing may leave, when it holds nothing. */
  undo: boolean;
}

export interface Comparison {
  rows: ChangeRow[];
  kept: number;
  refusals: string[];
  forms: PutAway[];
  nothing: boolean;
}

/* ───────────────────────────────────────────────────────────── words ── */

const PEOPLE = "contacts.people";
const cap = (text: string): string => (text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : text);
const low = (text: string): string => text.toLowerCase();
const article = (noun: string): string => `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;
const listed = (items: string[], last = "and"): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} ${last} ${items.at(-1)!}`);
const said = (text: string): string => `"${text}"`;
/** `1 book`, `12 books`. */
const count = (n: number, c: { singular: string; plural: string }): string => `${n} ${n === 1 ? c.singular : c.plural}`;
/** How many a table of counts holds for a key: its own entry or none. A
 *  field or an option may be called "constructor", and a plain object
 *  answers that name with a function, which is neither a number nor zero. */
const tally = (counts: Record<string, number>, key: string): number => (Object.hasOwn(counts, key) ? counts[key]! : 0);

/** The one refusal for a difference nothing here can say. */
export const CANNOT_DESCRIBE = "This change does something Enio cannot describe yet, so it was not made.";

/** A stored kind in the editor's word for it. A person kept as a name is
 *  text in an app.json, and is called text here: the comparison reads the
 *  two apps and nothing else. */
const KINDS: Record<Exclude<Field["type"], "reference" | "image" | "file">, DesignType> = {
  text: "text",
  longText: "long_text",
  number: "number",
  boolean: "yes_no",
  date: "date",
  datetime: "date_time",
  select: "choice",
  multiSelect: "choices",
  email: "email",
  url: "web_address",
  phone: "phone",
};
/** Kinds that read as they are in "Notes (long text)": the rest take "a". */
const BARE: ReadonlySet<DesignType> = new Set<DesignType>(["text", "long_text", "yes_no", "choices"]);

function kindOf(field: Field, things: Collection[]): string {
  if (field.type === "reference") {
    if (field.collection === PEOPLE) return "a person from your Contacts";
    const to = things.find((c) => c.id === field.collection);
    return to ? `belongs to ${to.plural}` : "belongs to another thing";
  }
  if (field.type === "image") return "an image";
  if (field.type === "file") return "a file";
  const kind = KINDS[field.type];
  const word = low(DESIGN_TYPE_LABELS[kind]);
  return BARE.has(kind) ? word : article(word);
}

const isChoice = (field: Field): field is Extract<Field, { type: "select" | "multiSelect" }> => field.type === "select" || field.type === "multiSelect";

/** `Pages (a number)`, `Author (text, needed)`. `whole` lists a choice's
 *  options too: for a field that is new or going, they are part of it. */
function fieldLine(field: Field, things: Collection[], whole = false): string {
  const options = whole && isChoice(field) && field.options.length > 0 ? `: ${listed(field.options.map((o) => o.label))}` : "";
  return `${field.label} (${kindOf(field, things)}${options}${field.required ? ", needed" : ""})`;
}

function thingLine(thing: Collection): string {
  const title = thing.titleField ? thing.fields.find((f) => f.id === thing.titleField) : undefined;
  return `${thing.label} (one is ${article(thing.singular)}${title ? `, called by its ${title.label}` : ""})`;
}

const optionLine = (label: string, field: Field): string => `${label} (an option of ${field.label})`;

/* ───────────────────────────────────────────────── what differs, whole ── */

const record = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** Sorted keys all the way down: the same thing said in another key order
 *  is the same thing. */
function canonical(value: unknown): string {
  return (
    JSON.stringify(value, (_key, inner: unknown) => {
      const object = record(inner);
      if (!object) return inner;
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(object).sort()) sorted[key] = object[key];
      return sorted;
    }) ?? ""
  );
}

/** The path of a list's order, among the paths of what is in it. An id is
 *  a slug, so this is never one. */
const ORDER = "#order";
const at = (path: string, key: string): string => (path ? `${path}.${key}` : key);

/** What the things in a list are known by, when every one of them is: a
 *  thing, a field and a view by `id`, an option by `value`, a shared app by
 *  `module`. Null for a list of anything else (columns, words, a filter),
 *  which is compared as one value. */
function keyUnder(lists: unknown[][]): string | null {
  const all = lists.flat();
  if (all.length === 0) return null;
  for (const key of ["id", "value", "module"]) {
    const keyed = all.every((item) => typeof record(item)?.[key] === "string");
    if (keyed && lists.every((list) => new Set(list.map((item) => record(item)![key])).size === list.length)) return key;
  }
  return null;
}

/**
 * Every path at which two values differ, down to the leaves. Something in
 * one and not the other is walked as it is against nothing, so each of its
 * own parts is a path: a field that is new differs at its label, its kind
 * and anything else it says, and whoever accounts for it has to account
 * for each. The order of a keyed list is a path of its own, and only the
 * order of what both have: where something new stands is part of its
 * being new.
 */
function walk(a: unknown, b: unknown, path: string, out: Set<string>): void {
  if (canonical(a) === canonical(b)) return;
  const before = out.size;
  const ra = record(a);
  const rb = record(b);
  if ((ra || a === undefined) && (rb || b === undefined)) {
    for (const key of new Set([...Object.keys(ra ?? {}), ...Object.keys(rb ?? {})])) walk(ra?.[key], rb?.[key], at(path, key), out);
  } else if ((Array.isArray(a) || a === undefined) && (Array.isArray(b) || b === undefined)) {
    const la = (a as unknown[] | undefined) ?? [];
    const lb = (b as unknown[] | undefined) ?? [];
    const key = keyUnder([la, lb]);
    if (key) {
      const ma = new Map(la.map((item) => [record(item)![key] as string, item]));
      const mb = new Map(lb.map((item) => [record(item)![key] as string, item]));
      for (const id of new Set([...ma.keys(), ...mb.keys()])) walk(ma.get(id), mb.get(id), at(path, id), out);
      const shared = (mine: Map<string, unknown>, theirs: Map<string, unknown>): string => [...mine.keys()].filter((id) => theirs.has(id)).join("\n");
      if (shared(ma, mb) !== shared(mb, ma)) out.add(at(path, ORDER));
    }
  }
  // Nothing under it was a path, and it differs: it is one itself.
  if (out.size === before) out.add(path);
}

/** The paths at which two apps differ. The version is not one of them: it
 *  is the count of changes, and every change raises it. */
export function differing(installed: AppManifest, candidate: AppManifest): string[] {
  const out = new Set<string>();
  walk(installed, candidate, "", out);
  out.delete("version");
  return [...out];
}

/** Both lists as one, in the order of the second, with what only the first
 *  has put back after what stood before it there. */
function merged(before: string[], after: string[]): string[] {
  const out = [...after];
  before.forEach((id, i) => {
    if (out.includes(id)) return;
    let place = 0;
    for (let k = i - 1; k >= 0; k--) {
      const found = out.indexOf(before[k]!);
      if (found >= 0) {
        place = found + 1;
        break;
      }
    }
    out.splice(place, 0, id);
  });
  return out;
}

/* ─────────────────────────────────────────────────────── the comparison ── */

/** The same stored kind: the type, and for a field that points at a row,
 *  where it points and whether at one or several. */
const sameKind = (a: Field, b: Field): boolean => {
  if (a.type !== b.type) return false;
  return a.type !== "reference" || (b.type === "reference" && a.collection === b.collection && a.many === b.many);
};

/** The field a thing with no name of its own is called by: the first that
 *  reads as words (records.ts, `titleOf`). */
const firstWords = (thing: Collection): Field | undefined => thing.fields.find((f) => !["reference", "boolean", "image", "file", "multiSelect"].includes(f.type));

/** The date a new row takes today for, when no day is said. */
const datedBy = (thing: Collection): Field | undefined => thing.fields.find((f) => (f.type === "date" || f.type === "datetime") && f.defaultValue === "now");

/** `Keeps your books and authors.`: what the harness writes for an app
 *  nobody described (design.ts). An app whose description is that follows
 *  its things; one a person wrote does not move. */
const writtenFor = (app: AppManifest): string => `Keeps your ${listed(app.collections.map((c) => c.plural))}.`;

/**
 * The installed app against the app a change would make it: one row for
 * each thing, field, option and view that is added, removed or changed, in
 * the app's own order, with what the rows hold counted beside it; a line
 * under a row for each thing the change brings that nobody asked for; and
 * every reason it may not be made.
 *
 * Of the two manifests and nothing else. Who asked for what is not known
 * here, so a row is true whoever made the change: a person, a model, Put
 * back or Undo.
 *
 * Each row and each line claims the paths it accounts for. A path that
 * differs and that nothing claimed is the last refusal: see the note at
 * the top of this file.
 */
export function compare(installed: AppManifest, candidate: AppManifest, context: Partial<CompareContext> = {}): Comparison {
  const ctx: CompareContext = { rows: () => 0, held: () => ({}), heldOptions: () => ({}), forms: [], kept: [], reachable: [], guide: "same", issues: [], undo: false, ...context };
  const was = installed;
  const now = candidate;
  const name = was.name;

  const refusals: string[] = [];
  const claimed: string[] = [];
  const claim = (...paths: string[]): void => void claimed.push(...paths);
  const claimIf = (holds: boolean, path: string): void => void (holds && claimed.push(path));
  /** A refusal accounts for what it refuses, so the net below says only
   *  what nothing else did. */
  const refuse = (sentence: string, ...paths: string[]): void => {
    if (!refusals.includes(sentence)) refusals.push(sentence);
    claimed.push(...paths);
  };
  const also = (row: ChangeRow | undefined, line: string): void => {
    if (!row) return;
    row.also ??= [];
    if (!row.also.includes(line)) row.also.push(line);
  };

  const wasThings = new Map(was.collections.map((c) => [c.id, c]));
  const nowThings = new Map(now.collections.map((c) => [c.id, c]));
  const isOwn = (ref: string): boolean => wasThings.has(ref) || nowThings.has(ref);
  /** Fields of a thing both apps have that only one of them has. */
  const only = (thing: string, mine: Map<string, Collection>, theirs: Map<string, Collection>): Field[] => {
    const a = mine.get(thing);
    const b = theirs.get(thing);
    return a && b ? a.fields.filter((f) => !b.fields.some((g) => g.id === f.id)) : [];
  };
  const addedTo = (thing: string): Field[] => only(thing, nowThings, wasThings);
  const removedFrom = (thing: string): Field[] => only(thing, wasThings, nowThings);

  /* A view that counts the last of something keeps that day in a column of
     its own, named for the date. When the thing it lists gains a field of
     that very name the column steps aside (and steps back when the field
     goes): nothing a person sees moves. Read here as the same view, so
     what is compared below is what would really change. */
  const renames: Array<{ view: View; cause: string; label: string }> = [];
  const wasViews = was.views.map((view): View => {
    const next = now.views.find((v) => v.id === view.id);
    const [a] = view.computed;
    const [b] = next?.computed ?? [];
    if (!next || !a || !b || view.computed.length !== 1 || next.computed.length !== 1 || a.id === b.id || a.expr !== b.expr) return view;
    const cause = addedTo(view.collection).some((f) => f.id === a.id) ? a.id : removedFrom(view.collection).some((f) => f.id === b.id) ? b.id : null;
    if (!cause) return view;
    renames.push({ view: next, cause, label: b.label });
    const moved = (text: string): string => text.replace(new RegExp(`\\bcomputed\\.${a.id}\\b`, "g"), `computed.${b.id}`);
    return {
      ...view,
      computed: [{ ...a, id: b.id }],
      columns: view.columns.map((c) => (c === a.id ? b.id : c)),
      ...(view.keep !== undefined ? { keep: moved(view.keep) } : {}),
      ...(view.orderBy?.field === a.id ? { orderBy: { ...view.orderBy, field: b.id } } : {}),
    };
  });

  const paths = differing({ ...was, views: wasViews }, now);
  const differs = (path: string): boolean => paths.includes(path);

  /** Rows by the thing they sit under, in the app's order; "" is the app's own. */
  const order = merged([...wasThings.keys()], [...nowThings.keys()]);
  const buckets = new Map<string, ChangeRow[]>([...order, ""].map((id) => [id, []]));
  const put = (row: ChangeRow): ChangeRow => {
    buckets.get(row.thing ?? "")!.push(row);
    return row;
  };
  const thingRows = new Map<string, ChangeRow>();
  const fieldRows = new Map<string, ChangeRow>();
  const fieldRow = (thing: string, field: string): ChangeRow | undefined => fieldRows.get(`${thing}.${field}`);
  let kept = 0;

  /** How many rows are under a thing so far: whether anything about it moved. */
  function bucketSize(thing: string): number {
    return buckets.get(thing)?.length ?? 0;
  }

  /**
   * What a new field's line says of it, claimed part by part: its name, its
   * kind, whether it is needed, its options, what it points at. Anything
   * more a field can say (that it is hidden, a limit, a colour, a default)
   * is not in the line, so it is not claimed, and a change that brings one
   * is refused by the net. A design never compiles to those; an app.json
   * somebody wrote can.
   */
  function claimNew(field: Field, fieldAt: string): void {
    claim(`${fieldAt}.id`, `${fieldAt}.label`, `${fieldAt}.type`, `${fieldAt}.required`);
    claimIf(field.hidden === false, `${fieldAt}.hidden`);
    if (isChoice(field)) for (const option of field.options) claim(`${fieldAt}.options.${option.value}.value`, `${fieldAt}.options.${option.value}.label`);
    if (field.type === "multiSelect") claimIf(field.defaultValue.length === 0, `${fieldAt}.defaultValue`);
    if (field.type === "boolean") claimIf(field.defaultValue === false, `${fieldAt}.defaultValue`);
    if (field.type === "number") claimIf(field.integer === false, `${fieldAt}.integer`);
    if (field.type === "reference") claim(`${fieldAt}.collection`);
    if (field.type === "reference" || field.type === "image" || field.type === "file") claimIf(field.many === false, `${fieldAt}.many`);
  }

  /* ── the app's own ── */

  if (differs("id")) refuse(`This would be another app, not a change to ${name}.`, "id");

  const gone = [...wasThings.values()].filter((c) => !nowThings.has(c.id));
  const fresh = [...nowThings.values()].filter((c) => !wasThings.has(c.id));

  // A thing brings its two nouns as words, and takes them when it goes.
  const nounsOf = (things: Collection[]): string[] => things.flatMap((c) => [low(c.singular), low(c.plural)]);
  const gained = now.words.filter((w) => !was.words.includes(w));
  const lost = was.words.filter((w) => !now.words.includes(w));
  const sharedWords = (mine: string[], theirs: string[]): string => mine.filter((w) => theirs.includes(w)).join("\n");
  const wordsFollow = gained.every((w) => nounsOf(fresh).includes(w)) && lost.every((w) => nounsOf(gone).includes(w)) && sharedWords(was.words, now.words) === sharedWords(now.words, was.words);
  const descriptionFollows = was.description === writtenFor(was) && now.description === writtenFor(now);

  const fixed = [
    ...(differs("name") ? ["name"] : []),
    ...(differs("icon") ? ["icon"] : []),
    ...(differs("description") && !descriptionFollows ? ["description"] : []),
    ...(differs("words") && !wordsFollow ? ["words"] : []),
    ...(differs("example") ? ["example"] : []),
  ];
  if (fixed.length > 0) refuse(`${name}'s ${listed(fixed)} cannot be changed here yet.`, ...fixed);

  /* ── thing by thing ── */

  for (const id of order) {
    const a = wasThings.get(id);
    const b = nowThings.get(id);
    const base = `collections.${id}`;

    if (a && !b) {
      const row = put({ kind: "thing", thing: id, status: "removed", before: thingLine(a), after: null });
      thingRows.set(id, row);
      const n = ctx.rows(id);
      const waiting = ctx.forms.filter((f) => f.collection === id).length;
      if (!ctx.undo) refuse(`${cap(a.plural)} cannot be taken out of ${name} here yet.`);
      else if (n > 0) refuse(`${count(n, a)} ${n === 1 ? "has" : "have"} been added since, so this cannot be undone: it would take ${a.plural} out of ${name} with ${n === 1 ? "it" : "them"} still there.`);
      else if (waiting > 0) refuse(`A ${a.singular} form is waiting in a conversation, so this cannot be undone yet: it would take ${a.plural} out of ${name}. Save or discard the form first.`);
      claim(base);
      const mine = nounsOf([a]).filter((w) => lost.includes(w));
      if (wordsFollow && mine.length > 0) also(row, `${listed(mine.map(said))} will no longer be ${mine.length === 1 ? "a word" : "words"} that send a message to ${name}.`);
      continue;
    }

    if (!a && b) {
      const row = put({ kind: "thing", thing: id, status: "added", before: null, after: thingLine(b) });
      thingRows.set(id, row);
      claim(`${base}.id`, `${base}.singular`, `${base}.plural`);
      claimIf(b.label === cap(b.plural), `${base}.label`);
      claimIf(b.fields.some((f) => f.id === b.titleField), `${base}.titleField`);
      // A thing's id is its rows' address: one the app had before may still
      // have rows filed under it, or one a row's own Undo would put back.
      if (ctx.kept.some((m) => m.collections.some((c) => c.id === id)) || ctx.rows(id) > 0) {
        refuse(`${cap(b.plural)} would take the place of something ${name} kept before, and could show its old rows as their own. Give ${b.plural} another name.`);
      }
      if (!now.views.some((v) => v.collection === id)) also(row, `${cap(b.plural)} will open to a list of all of them.`);
      const mine = nounsOf([b]).filter((w) => gained.includes(w));
      if (wordsFollow && mine.length > 0) also(row, `A message that says ${listed(mine.map(said), "or")} will be taken as about ${name}.`);
      for (const field of b.fields) {
        const fieldAt = `${base}.fields.${field.id}`;
        fieldRows.set(`${id}.${field.id}`, put({ kind: "field", thing: id, field: field.id, status: "added", before: null, after: fieldLine(field, now.collections, true) }));
        claimNew(field, fieldAt);
      }
      const dated = datedBy(b);
      if (dated) {
        also(fieldRow(id, dated.id), `A new ${b.singular} takes today as its ${dated.label} when no day is said.`);
        claim(`${base}.fields.${dated.id}.defaultValue`);
      }
      continue;
    }
    if (!a || !b) continue;

    if (a.singular !== b.singular || a.plural !== b.plural) {
      refuse(`${cap(a.plural)} keep their name: what a thing is called cannot be changed once the app has rows.`, `${base}.singular`, `${base}.plural`);
      claimIf(a.label === cap(a.plural) && b.label === cap(b.plural), `${base}.label`);
    }
    // The same name pointing at a field that is no longer there is a title taken out too.
    if (a.titleField !== b.titleField || (a.titleField && !b.fields.some((f) => f.id === a.titleField))) {
      const old = a.fields.find((f) => f.id === a.titleField);
      const next = b.fields.find((f) => f.id === b.titleField);
      const stays = old && b.fields.find((f) => f.id === old.id);
      if (old && !stays) refuse(`${old.label} is what ${a.plural} are called by, so it cannot be taken out.`, `${base}.titleField`);
      else if (old && stays && !next && old.required && !stays.required) refuse(`${old.label} is what ${a.plural} are called by, so it stays needed.`, `${base}.titleField`);
      else if (!old && next && next.type === "longText" && next.required) {
        // A thing with no name of its own is titled by its first needed long
        // text (design.ts, `titleOf`), so a tick on one gives every row a name.
        const had = a.fields.find((f) => f.id === next.id);
        const how = had ? `Leave ${next.label} as it was.` : `Add ${next.label} without making it needed.`;
        refuse(`Every ${a.singular} would be called by its ${next.label}, and what ${a.plural} are called by cannot be changed once the app has rows. ${how}`, `${base}.titleField`);
      } else refuse(`What ${a.plural} are called by cannot be changed once the app has rows.`, `${base}.titleField`);
    }
    if (differs(`${base}.fields.${ORDER}`)) refuse(`The fields of ${a.plural} keep their order: it cannot be changed once the app has rows.`, `${base}.fields.${ORDER}`);

    const held = ctx.held(id);
    const total = ctx.rows(id);
    const before = bucketSize(id);
    for (const fid of merged(a.fields.map((f) => f.id), b.fields.map((f) => f.id))) {
      const fa = a.fields.find((f) => f.id === fid);
      const fb = b.fields.find((f) => f.id === fid);
      const fieldAt = `${base}.fields.${fid}`;

      if (fa && !fb) {
        const n = tally(held, fid);
        const row = put({ kind: "field", thing: id, field: fid, status: "removed", before: fieldLine(fa, was.collections, true), after: null });
        if (n > 0) row.data = `${count(n, a)} ${n === 1 ? "has" : "have"} one. The ${n === 1 ? "value is" : "values are"} kept, not shown, and ${n === 1 ? "comes" : "come"} back with Put back.`;
        fieldRows.set(`${id}.${fid}`, row);
        claim(fieldAt);
        continue;
      }

      if (!fa && fb) {
        const row = put({ kind: "field", thing: id, field: fid, status: "added", before: null, after: fieldLine(fb, now.collections, true) });
        fieldRows.set(`${id}.${fid}`, row);
        claimNew(fb, fieldAt);
        // An id this thing had before is a column of values still in the
        // rows. The field that had it may come back to them; no other may.
        const def = ctx.kept.flatMap((m) => m.collections.find((c) => c.id === id)?.fields.find((f) => f.id === fid) ?? [])[0];
        const n = tally(held, fid);
        if (def && !sameKind(def, fb)) {
          refuse(`${fb.label} would take the place of ${def.label}, a field that was taken out, and show its old values as its own. Put ${def.label} back instead, or give this one another name.`);
        } else if (!def && n > 0) {
          refuse(`${cap(a.plural)} still hold values from before that would show up under ${fb.label} as its own. Give the field another name.`);
        } else if (def && n > 0) {
          row.data = `${count(n, a)} ${n === 1 ? "gets it" : "get theirs"} back.`;
          if (isChoice(fb)) {
            for (const [value, rows] of Object.entries(ctx.heldOptions(id, fid))) {
              if (fb.options.some((o) => o.value === value)) continue;
              const label = (isChoice(def) ? def.options.find((o) => o.value === value)?.label : undefined) ?? value;
              refuse(`${count(rows, a)} ${rows === 1 ? "is" : "are"} ${label}. Change ${rows === 1 ? "that" : "those"} first, or rename the option.`);
            }
          }
        }
        if (!row.data && total > 0) row.data = total === 1 ? `The one ${a.singular} you have will have none until you fill it in.` : `The ${total} ${a.plural} you have will have none until you fill it in.`;
        continue;
      }
      if (!fa || !fb) continue;

      if (!sameKind(fa, fb)) {
        const what = fa.type === "reference" && fb.type === "reference" ? "what it belongs to" : [fa, fb].some((f) => f.type === "reference" && f.collection === PEOPLE) ? "where its people come from" : "its kind";
        refuse(`${fa.label} keeps ${what}: ${what === "its kind" ? "a field's kind" : "that"} cannot be changed once the app has rows. Add a new field instead.`, fieldAt);
        fieldRows.set(`${id}.${fid}`, put({ kind: "field", thing: id, field: fid, status: "changed", before: fieldLine(fa, was.collections), after: fieldLine(fb, now.collections) }));
        continue;
      }

      if (fa.label !== fb.label || fa.required !== fb.required) {
        const row = put({ kind: "field", thing: id, field: fid, status: "changed", before: fieldLine(fa, was.collections), after: fieldLine(fb, now.collections) });
        fieldRows.set(`${id}.${fid}`, row);
        claim(`${fieldAt}.label`, `${fieldAt}.required`);
        const none = total - tally(held, fid);
        if (!fa.required && fb.required && none > 0) row.data = `${count(none, a)} ${none === 1 ? "has" : "have"} none. ${none === 1 ? "It stays as it is" : "They stay as they are"}; a new one will need it.`;
      } else kept++;

      if (!isChoice(fa) || !isChoice(fb)) continue;
      const heldHere = ctx.heldOptions(id, fid);
      for (const value of merged(fa.options.map((o) => o.value), fb.options.map((o) => o.value))) {
        const oa = fa.options.find((o) => o.value === value);
        const ob = fb.options.find((o) => o.value === value);
        const optionAt = `${fieldAt}.options.${value}`;
        const n = tally(heldHere, value);
        if (oa && !ob) {
          put({ kind: "option", thing: id, field: fid, status: "removed", before: optionLine(oa.label, fa), after: null });
          const waiting = ctx.forms.filter((f) => f.collection === id && [f.values[fid]].flat().includes(value)).length;
          if (n > 0) refuse(`${count(n, a)} ${n === 1 ? "is" : "are"} ${oa.label}. Change ${n === 1 ? "that" : "those"} first, or rename the option.`);
          else if (waiting > 0) refuse(`A ${a.singular} form waiting in a conversation is ${oa.label}. Save or discard it first, or rename the option.`);
          claim(optionAt);
        } else if (!oa && ob) {
          put({ kind: "option", thing: id, field: fid, status: "added", before: null, after: optionLine(ob.label, fb) });
          claim(`${optionAt}.value`, `${optionAt}.label`);
          // A value this field had before still means what it meant then
          // to any row that holds it, or that a row's Undo gives it back to.
          if (ctx.kept.some((m) => m.collections.find((c) => c.id === id)?.fields.some((f) => f.id === fid && isChoice(f) && f.options.some((o) => o.value === value))) || n > 0) {
            refuse(`${ob.label} would take the place of an option ${fb.label} had before, and old rows could read as it. Give it another name.`);
          }
        } else if (oa && ob && oa.label !== ob.label) {
          const row = put({ kind: "option", thing: id, field: fid, status: "changed", before: optionLine(oa.label, fa), after: optionLine(ob.label, fb) });
          if (n > 0) row.data = `${count(n, a)} ${n === 1 ? "is" : "are"} ${oa.label}, and will read ${ob.label}.`;
          claim(`${optionAt}.label`);
        } else kept++;
      }
    }

    /* What taking a field out or putting one in moves that nobody named. */

    const added = addedTo(id);
    const removed = removedFrom(id);
    const da = datedBy(a);
    const db = datedBy(b);
    if (da?.id !== db?.id) {
      const stays = da && b.fields.some((f) => f.id === da.id);
      if (db && added.some((f) => f.id === db.id)) {
        also(fieldRow(id, db.id), stays ? `A new ${a.singular} will take today as its ${db.label} when no day is said, where now it does as its ${da.label}.` : `A new ${a.singular} takes today as its ${db.label} when no day is said.`);
        claim(`${base}.fields.${db.id}.defaultValue`);
        if (stays) claim(`${base}.fields.${da.id}.defaultValue`);
      } else if (db && da && !stays) {
        also(fieldRow(id, da.id), `A new ${a.singular} will take today as its ${db.label} instead.`);
        claim(`${base}.fields.${db.id}.defaultValue`);
      }
    }
    if (!a.titleField && !b.titleField) {
      const na = firstWords(a);
      const nb = firstWords(b);
      if (na && na.id !== nb?.id) {
        const cause = removed.some((f) => f.id === na.id) ? fieldRow(id, na.id) : nb && added.some((f) => f.id === nb.id) ? fieldRow(id, nb.id) : undefined;
        also(cause, nb ? `Each ${a.singular} was called by its ${na.label}, and will be called by its ${nb.label}.` : `Each ${a.singular} was called by its ${na.label}, and will have no name of its own.`);
      } else if (na) {
        // A field put back goes after the ones the thing has now, so the
        // rows it used to name keep the name they were given when it went.
        // Taking it out said the names would change; this says they stay.
        for (const f of added) {
          const had = ctx.kept.map((m) => m.collections.find((c) => c.id === id)).find((c) => c?.fields.some((x) => x.id === f.id));
          if (had && !had.titleField && firstWords(had)?.id === f.id) also(fieldRow(id, f.id), `Each ${a.singular} stays called by its ${na.label}: ${f.label} comes back after the fields ${a.plural} have now.`);
        }
      }
    }
    if (bucketSize(id) === before) kept++;
  }

  /* ── what the app uses ── */

  const pointing = (app: AppManifest, module: string): Array<{ thing: Collection; field: Field }> =>
    app.collections.flatMap((thing) => thing.fields.filter((f) => f.type === "reference" && f.collection.startsWith(`${module}.`)).map((field) => ({ thing, field })));
  const reasonOf = (app: AppManifest, module: string, reason: string | undefined): boolean => reason === undefined || pointing(app, module).some(({ field }) => reason === `${field.label} is a person in your ${cap(module)}.`);
  for (const module of merged(was.uses.map((u) => u.module), now.uses.map((u) => u.module))) {
    const a = was.uses.find((u) => u.module === module);
    const b = now.uses.find((u) => u.module === module);
    const base = `uses.${module}`;
    if (!a && b) {
      const line = `${name} will use your ${cap(module)}.`;
      const cause = pointing(now, module).map(({ thing, field }) => fieldRow(thing.id, field.id)).find((row) => row?.status === "added");
      if (cause) also(cause, line);
      else put({ kind: "uses", status: "added", before: null, after: line });
      claim(`${base}.module`);
      claimIf(b.access === "readwrite", `${base}.access`);
      claimIf(reasonOf(now, module, b.reason), `${base}.reason`);
    } else if (a && !b) {
      const line = `${name} will no longer use your ${cap(module)}.`;
      const cause = pointing(was, module).map(({ thing, field }) => fieldRow(thing.id, field.id) ?? thingRows.get(thing.id)).find((row) => row?.status === "removed");
      if (cause) also(cause, line);
      else put({ kind: "uses", status: "removed", before: line, after: null });
      claim(base);
    } else if (a && b && a.reason !== b.reason) {
      // The reason names the first field that points there, by its label.
      const told = [...pointing(was, module), ...pointing(now, module)].some(({ thing, field }) => fieldRow(thing.id, field.id));
      claimIf(told && reasonOf(was, module, a.reason) && reasonOf(now, module, b.reason), `${base}.reason`);
    }
  }

  /* ── views ── */

  const formulasOf = (view: View): string[] => [view.keep ?? "", ...view.computed.map((c) => c.expr)];
  /** The row a view leaves with: the thing it lists or counts, or a field it is built on. */
  const leavesWith = (view: View): ChangeRow | undefined => {
    const formulas = formulasOf(view);
    const reads = (thing: string): boolean => formulas.some((f) => new RegExp(`\\brecords\\.${thing}\\b`).test(f));
    for (const thing of gone) if (view.collection === thing.id || reads(thing.id)) return thingRows.get(thing.id);
    for (const thing of was.collections) {
      for (const field of removedFrom(thing.id)) {
        const mine = view.collection === thing.id && (view.orderBy?.field === field.id || view.where.some((w) => w.field === field.id) || formulas.some((f) => new RegExp(`\\brecord\\.${field.id}\\b`).test(f)));
        if (mine || (reads(thing.id) && formulas.some((f) => f.includes(`'${field.id}'`)))) return fieldRow(thing.id, field.id);
      }
    }
    return undefined;
  };
  const columnLabel = (view: View, column: string): string | undefined =>
    (nowThings.get(view.collection) ?? ctx.reachable.find((c) => c.id === view.collection))?.fields.find((f) => f.id === column)?.label ?? view.computed.find((c) => c.id === column)?.label;
  const viewLine = (view: View, parts: { description: boolean; columns: string[] }): string =>
    `${view.label}${parts.description && view.description ? `: ${view.description}` : ""}${parts.columns.map((c) => `, with the column ${said(view.computed.find((x) => x.id === c)?.label ?? c)}`).join("")}`;
  const plain = new Set<string>();

  for (const id of merged(wasViews.map((v) => v.id), now.views.map((v) => v.id))) {
    const a = wasViews.find((v) => v.id === id);
    const b = now.views.find((v) => v.id === id);
    const base = `views.${id}`;
    const thing = (ref: string): { thing?: string } => (isOwn(ref) ? { thing: ref } : {});

    if (!a && b) {
      put({ kind: "view", ...thing(b.collection), status: "added", before: null, after: viewLine(b, { description: true, columns: [] }) });
      claim(base);
      continue;
    }
    if (a && !b) {
      const cause = leavesWith(a);
      const row = cause ?? put({ kind: "view", ...thing(a.collection), status: "removed", before: a.label, after: null });
      if (cause) also(cause, `The view ${said(a.label)} goes with it.`);
      claim(base);
      // The loader gives a thing with no view a list of everything, so it
      // still opens to something.
      const left = nowThings.get(a.collection);
      if (left && !now.views.some((v) => v.collection === a.collection) && !plain.has(left.id)) {
        plain.add(left.id);
        also(row, `${cap(left.plural)} will open to a plain list of all of them instead.`);
      }
      continue;
    }
    if (!a || !b) continue;

    let touched = false;
    const columns = b.computed.filter((c) => a.computed.some((x) => x.id === c.id && x.label !== c.label)).map((c) => c.id);
    const describedAs = (a.description ?? "") !== (b.description ?? "");
    if (a.label !== b.label || describedAs || columns.length > 0) {
      put({ kind: "view", ...thing(b.collection), status: "changed", before: viewLine(a, { description: describedAs, columns }), after: viewLine(b, { description: describedAs, columns }) });
      claim(`${base}.label`, `${base}.description`, ...columns.map((c) => `${base}.computed.${c}.label`));
      touched = true;
    }

    if (canonical(a.columns) !== canonical(b.columns) && b.columns.length > 0) {
      const moved = [...a.columns.filter((c) => !b.columns.includes(c)), ...b.columns.filter((c) => !a.columns.includes(c))];
      const touching = [...addedTo(b.collection), ...removedFrom(b.collection)];
      const cause = touching.find((f) => moved.includes(f.id)) ?? touching[0];
      const labels = b.columns.map((c) => columnLabel(b, c));
      if (cause && labels.every((label): label is string => Boolean(label))) {
        also(fieldRow(b.collection, cause.id), `The view ${said(b.label)} will show ${listed(labels)}.`);
        claim(`${base}.columns`);
        touched = true;
      }
    }

    // What is due leaves out what is ticked, when the thing has a tick. The
    // tick taken out, the view stands and shows those too.
    if ((a.keep ?? "") !== (b.keep ?? "")) {
      const off = removedFrom(b.collection).find((f) => f.type === "boolean" && a.keep === `!record.${f.id} && ${b.keep ?? ""}`);
      const on = addedTo(b.collection).find((f) => f.type === "boolean" && b.keep === `!record.${f.id} && ${a.keep ?? ""}`);
      if (off) also(fieldRow(b.collection, off.id), `The view ${said(b.label)} will also show the ones that are ${low(off.label)}.`);
      else if (on) also(fieldRow(b.collection, on.id), `The view ${said(b.label)} will leave out the ones that are ${low(on.label)}.`);
      if (off || on) {
        claim(`${base}.keep`);
        touched = true;
      }
    }
    if (!touched && !renames.some((r) => r.view.id === id)) kept++;
  }
  for (const r of renames) {
    also(fieldRow(r.view.collection, r.cause), `The view ${said(r.view.label)} keeps its ${said(r.label)} column under another name inside, and shows the same.`);
  }

  const first = [...fresh, ...gone].map((c) => thingRows.get(c.id)).find(Boolean);
  if (differs("description") && descriptionFollows && first) {
    also(first, `${name} will be described as ${said(now.description)}`);
    claim("description");
  }
  if (differs("words") && wordsFollow) claim("words");

  /* ── the guide ── */

  if (ctx.guide === "updated") put({ kind: "guide", status: "changed", before: null, after: "The guide Enio reads for this app is updated." });
  if (ctx.guide === "by_hand") put({ kind: "guide", status: "kept", before: null, after: "This app's guide was written by hand and is left as it is." });

  for (const issue of ctx.issues) refuse(issue);

  /* ── the net ── */

  const covered = (path: string): boolean => claimed.some((c) => path === c || path.startsWith(`${c}.`));
  if (paths.some((path) => !covered(path))) refuse(CANNOT_DESCRIBE);

  /* ── the forms that could not be saved as they were shown ── */

  const stays = (ref: string): boolean => nowThings.has(ref) || now.uses.some((u) => ref.startsWith(`${u.module}.`));
  const forms: PutAway[] = [];
  for (const form of ctx.forms) {
    const a = wasThings.get(form.collection) ?? ctx.reachable.find((c) => c.id === form.collection);
    const bare = form.collection.slice(form.collection.lastIndexOf(".") + 1).replace(/_/g, " ");
    const singular = a?.singular ?? bare;
    if (!stays(form.collection)) {
      // Not one of the app's own things: it was reached through a shared
      // app, named here as the line under the row names it.
      const shared = wasThings.has(form.collection) ? undefined : was.uses.find((u) => form.collection.startsWith(`${u.module}.`));
      forms.push({ form, singular, why: shared ? { unused: cap(shared.module) } : { gone: a?.plural ?? bare } });
      continue;
    }
    const heldByForm = removedFrom(form.collection)
      .filter((f) => form.keys.includes(f.id))
      .map((f) => f.label);
    if (heldByForm.length > 0) forms.push({ form, singular, why: { held: heldByForm } });
  }

  const rows = [...buckets.values()].flat();
  return { rows, kept, refusals, forms, nothing: paths.length === 0 };
}

/* ───────────────────────────────────────────────────────── the preview ── */

const THREE = ["app.json", "SKILL.md", "design.json"] as const;
const pretty = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const bytesOf = (file: string): Buffer | null => {
  try {
    return readFileSync(file);
  } catch {
    return null;
  }
};

/** Whole or not at all, as a draft is written: the loader reads this
 *  folder on every message, and half a file is an app that does not load. */
function writeWhole(file: string, content: string | Buffer): void {
  const beside = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(beside, content);
    renameSync(beside, file);
  } catch (err) {
    rmSync(beside, { force: true });
    throw err;
  }
}

const versionDir = (app: InstalledApp, n: number): string => join(app.dir, ".versions", String(n));

/** How many rows a thing has, without making the rows' file: an app nobody
 *  has added a row to has none, and a review must not be what makes one. */
function rowCount(app: InstalledApp, thing: string): number {
  const file = dataFile(app.id);
  if (!file || !existsSync(file)) return 0;
  if (app.manifest.collections.some((c) => c.id === thing)) return listRows(app, thing).length;
  // Not one of the app's things: whatever rows are filed under that name
  // can only be counted by what they hold.
  return Math.max(0, ...Object.values(heldKeys(app, thing)));
}

type Changing = Draft & { edits: NonNullable<Draft["edits"]> };

interface Seen {
  preview: ChangePreview;
  app: InstalledApp;
  /** What would be written. */
  manifest: unknown;
  skill: string;
  guide: CompareContext["guide"];
  forms: PutAway[];
}

/**
 * The review of a working copy, with what Approve needs beside it. Worked
 * out from the disk every time: it is read once to be shown and once more
 * at the press, and the second reading is what decides.
 */
function look(draft: Changing): { ok: true; seen: Seen } | { ok: false; reason: string } {
  const view = viewDraft(draft);
  const app = appById(draft.edits.app);
  if (view.stale || !app) return { ok: false, reason: view.issues[0]?.message ?? "The app these changes were for is no longer there. Discard them." };

  const compiled = compileDesign(draft.design);
  const candidate = AppManifest.safeParse(compiled.manifest);
  const issues = view.issues.map((issue) => issue.message);
  // The guide is the harness's until a person writes in it. Theirs is not
  // written over by a change that looked unrelated.
  const guideWas = compileDesign(designOf(app)).skill;
  const onDisk = bytesOf(join(app.dir, "SKILL.md"))?.toString("utf8") ?? null;
  const guide: CompareContext["guide"] = compiled.skill === guideWas ? "same" : onDisk === guideWas ? "updated" : "by_hand";
  const undo = draft.edits.undo === true;

  const own = new Set(app.manifest.collections.map((c) => c.id));
  const compared: Comparison = candidate.success
    ? compare(app.manifest, candidate.data, {
        rows: (thing) => rowCount(app, thing),
        held: (thing) => heldKeys(app, thing),
        heldOptions: (thing, field) => heldOptions(app, thing, field),
        forms: waitingFormsHolding(app),
        kept: keptVersions(app)
          .reverse()
          .map((version) => version.manifest),
        reachable: app.collections.filter((c) => !own.has(c.id)),
        guide,
        issues,
        undo,
      })
    : // Not an app at all yet: there is nothing to set beside the one there is.
      { rows: [], kept: 0, refusals: issues.length > 0 ? issues : [CANNOT_DESCRIBE], forms: [], nothing: false };

  const from = app.manifest.version;
  const shown = { app: app.id, name: app.manifest.name, from, to: from + 1, rows: compared.rows, kept: compared.kept, refusals: compared.refusals, forms: compared.forms.length, nothing: compared.nothing, undo };
  const digest = createHash("sha256")
    .update(canonical({ shown, forms: compared.forms.map((f) => f.form.id).sort(), guide, candidate: candidate.success ? candidate.data : null }))
    .digest("hex");
  return { ok: true, seen: { preview: { ...shown, digest }, app, manifest: compiled.manifest, skill: compiled.skill, guide, forms: compared.forms } };
}

const NOT_THERE = "Those changes are no longer there.";

/** What approving this working copy would do to its app. Nothing is
 *  written, and nothing about it is kept: it is worked out again at the press. */
export function previewChange(draftId: string): { ok: true; preview: ChangePreview } | { ok: false; code: "not_found" | "not_a_change" | "stale"; reason: string } {
  let draft = getDraft(draftId);
  if (!draft) return { ok: false, code: "not_found", reason: NOT_THERE };
  if (!draft.edits) return { ok: false, code: "not_a_change", reason: "This is an app still being made, so there is nothing to set it beside. Add it instead." };
  if (mendInterrupted(draft.edits.app)) draft = getDraft(draftId) ?? draft;
  const looked = look(draft as Changing);
  return looked.ok ? { ok: true, preview: looked.seen.preview } : { ok: false, code: "stale", reason: looked.reason };
}

/* ───────────────────────────────────────────────────────────── approve ── */

export type ApproveResult =
  | { ok: true; app: InstalledApp; version: number; discarded: Array<{ session: string | null; line: string }> }
  | { ok: false; code: "not_found" | "stale" | "moved" | "refused" | "failed"; reason: string; preview?: ChangePreview };

let afterWrite: ((dir: string) => void) | null = null;

/**
 * FOR THE TEST of a load that fails, and nothing else: run this once the
 * three files are written and before the app is asked for again, so a test
 * can spoil what was written and see everything put back. Null takes it
 * away. Nothing that ships sets it.
 */
export function setAfterWriteForTest(hook: ((dir: string) => void) | null): void {
  afterWrite = hook;
}

/** The three files of a kept version, written over the app's own, app.json
 *  last. One the version did not have (an app with no guide) is taken away. */
function writeBack(app: InstalledApp, from: string): void {
  for (const file of ["design.json", "SKILL.md", "app.json"] as const) {
    const was = bytesOf(join(from, file));
    if (was) writeWhole(join(app.dir, file), was);
    else rmSync(join(app.dir, file), { force: true });
  }
}

/**
 * Whether the app's three files are, byte for byte, the three filed in a
 * folder. Asked before anything is written back from one. A press that
 * filed the app and then could not write its first file has changed
 * nothing, and the reason it could not write is the reason writing back
 * cannot either: tried anyway, it failed, the answer was "could not be put
 * back" about an app nothing had touched, and the folder stayed, filed
 * under the app's own number, where Undo took it for the version before.
 * When the three are the same, taking the folder away is the app as it was.
 */
const sameThree = (app: InstalledApp, from: string): boolean =>
  THREE.every((file) => {
    const was = bytesOf(join(from, file));
    const is = bytesOf(join(app.dir, file));
    return was === null ? is === null : is !== null && was.equals(is);
  });

/**
 * Put right an app whose change was cut off between its files: the power
 * went, or the process was killed, after the new design.json was written
 * and before the new app.json was.
 *
 * What that leaves is an app.json of the old version beside a design that
 * no longer compiles to it, which every later look would call "edited by
 * hand" and refuse to change, for ever and for a reason that is not true.
 * It is told apart exactly: the old three are filed under the number the
 * app still has, and a kept version is otherwise always older than the
 * app. Then the other two are written back from there and the folder is
 * taken away, which is the app as it was before the press.
 *
 * True when something was put right.
 */
export function mendInterrupted(appId: string): boolean {
  const app = appById(appId);
  if (!app) return false;
  const filed = versionDir(app, app.manifest.version);
  const was = bytesOf(join(filed, "app.json"));
  const is = bytesOf(join(app.dir, "app.json"));
  if (!was || !is || !was.equals(is)) return false;
  try {
    if (!sameThree(app, filed)) writeBack(app, filed);
    rmSync(filed, { recursive: true, force: true });
  } catch {
    return false;
  }
  forgetLoadedApps();
  return true;
}

/**
 * Make the change a person was shown.
 *
 * `rev` is the working copy's revision and `digest` the review's: both are
 * what the person was looking at. Nothing is written before every check has
 * passed, and the checks are made on the disk as it is at the press, never
 * on what was sent earlier. If anything moved since (a row saved, a form
 * filled in, the copy edited in another window) the answer is the review as
 * it is now, to be read again.
 *
 * Then, in this order, and each step is where it is for what a failure
 * would leave behind:
 *
 *   1. the app's three files are filed under its version, in a folder made
 *      under another name and renamed, so a version is there whole or not;
 *   2. design.json, then SKILL.md (when the one there is the harness's
 *      own), then app.json with the next version. app.json last: until it
 *      is written the loader still reads the old app;
 *   3. the app is asked for again and has to load at the new version. When
 *      it does not, the three are written back, the kept folder is taken
 *      away and the loader's reason is the answer;
 *   4. only now are the forms that can no longer be saved put away. Before
 *      the load is known they would be forms lost for a change that did
 *      not happen;
 *   5. the index of row names is told to read this app again, and the
 *      working copy is deleted.
 *
 * The line for each form put away is returned, not written: the route
 * writes it into the conversation the form was waiting in.
 */
export function approveChange(draftId: string, rev: number, digest: string): ApproveResult {
  let draft = getDraft(draftId);
  if (!draft) return { ok: false, code: "not_found", reason: NOT_THERE };
  if (!draft.edits) return { ok: false, code: "refused", reason: "This is an app still being made, not a change to one. Add it instead." };
  if (mendInterrupted(draft.edits.app)) draft = getDraft(draftId) ?? draft;
  if (rev !== draft.rev) return { ok: false, code: "stale", reason: "These changes were edited somewhere else after you read them. Read them again." };
  const looked = look(draft as Changing);
  if (!looked.ok) return { ok: false, code: "stale", reason: looked.reason };
  const { preview, app, manifest, skill, guide, forms } = looked.seen;
  if (preview.digest !== digest) return { ok: false, code: "moved", reason: "Something changed while you were reading. Here it is again.", preview };
  if (preview.refusals.length > 0) {
    return { ok: false, code: "refused", reason: preview.refusals.length === 1 ? preview.refusals[0]! : `${preview.refusals.length} things stop this change.`, preview };
  }
  if (preview.nothing) return { ok: false, code: "refused", reason: `This would change nothing in ${preview.name}.`, preview };

  const name = app.manifest.name;
  const n = app.manifest.version;
  const filed = versionDir(app, n);
  const asItWas = `${name} is as it was, and your changes are still here.`;
  // A kept version is never written over: it is where a field taken out
  // gets its definition back from.
  if (existsSync(filed)) return { ok: false, code: "failed", reason: `A version ${n} of ${name} is already kept, and it is not the app as it is now. Nothing was changed.` };

  const staging = join(app.dir, ".versions", `.${n}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    mkdirSync(staging, { recursive: true });
    for (const file of THREE) {
      const is = bytesOf(join(app.dir, file));
      if (is) writeFileSync(join(staging, file), is);
    }
    renameSync(staging, filed);
  } catch (err) {
    // What the system said names a folder on this computer, and is for
    // whoever reads the log. The person is told what it means for the app.
    console.error(`[apps] ${app.id}: the app as it is could not be kept before a change: ${(err as Error).message}`);
    try {
      rmSync(staging, { recursive: true, force: true });
    } catch {
      // Half a folder under a name no version has: nothing reads it.
    }
    return { ok: false, code: "failed", reason: `The app as it is could not be kept first, so nothing was changed. ${asItWas}` };
  }

  const back = (): boolean => {
    try {
      // Nothing written is nothing to write back (`sameThree`).
      if (!sameThree(app, filed)) writeBack(app, filed);
      rmSync(filed, { recursive: true, force: true });
      forgetLoadedApps();
      return true;
    } catch (err) {
      console.error(`[apps] ${app.id}: could not be put back as it was, and its three files are kept in ${filed}: ${(err as Error).message}`);
      forgetLoadedApps();
      return false;
    }
  };
  const failed = (what: string): ApproveResult => {
    const undone = back();
    // Where the three are is said, because it is the way back by hand, and
    // said from the app's own folder: the rest of the way there is the log's.
    return { ok: false, code: "failed", reason: undone ? `${what}. ${asItWas}` : `${what}, and ${name} could not be put back as it was: its three files as they were are kept inside its folder, under .versions/${n}.` };
  };

  try {
    // The design is stamped with the app.json written beside it (versions.ts, `madeStamp`).
    const written = pretty({ ...(manifest as Record<string, unknown>), version: n + 1 });
    writeWhole(join(app.dir, "design.json"), pretty({ ...draft.design, made: madeStamp(draft.design, written) }));
    if (guide === "updated") writeWhole(join(app.dir, "SKILL.md"), skill);
    writeWhole(join(app.dir, "app.json"), written);
    afterWrite?.(app.dir);
  } catch (err) {
    console.error(`[apps] ${app.id}: the change could not be written: ${(err as Error).message}`);
    return failed("The change could not be written");
  }

  // Checked as LOADED, not as written (drafts.ts, `moveIn`): what is there
  // is what the next message will read.
  forgetLoadedApps();
  const next = appById(app.id);
  if (!next) {
    const why = loadApps().problems.find((p) => p.path === app.dir)?.reason ?? "it did not load";
    return failed(`The change was written and then refused: ${why}`);
  }
  if (next.manifest.version !== n + 1) return failed("The change was written and the app did not come back as the new version");
  // And as an app that can be changed again: its design is what it was made from.
  const stuck = cannotChange(next);
  if (stuck) return failed("The change was written and could not be read back as it was made");

  const discarded: Array<{ session: string | null; line: string }> = [];
  for (const away of forms) {
    try {
      // The nouns and labels are the app's as it WAS: the new one no longer has them.
      if (putAwayForm(next, away.form.id).ok) discarded.push({ session: away.form.session, line: putAwayLine(name, away.singular, away.why) });
    } catch {
      // The change is made. A form that would not be put away stays
      // waiting, where Discard still reaches it.
    }
  }

  forgetIndexFor(app.id);
  try {
    discardDraft(draft.id);
  } catch {
    // It reads as changes the app has moved on from, and can be discarded.
  }
  return { ok: true, app: next, version: n + 1, discarded };
}

/* ──────────────────────────────────────────────────────────────── undo ── */

/**
 * Undo the last change to an app: a working copy that is the design of the
 * newest kept version, to be reviewed and approved like any other change.
 * Approving it writes a NEW version, so the newest kept version is then
 * the change that was undone, and Undo again is redo with nothing added.
 *
 * Refused when there is no version before, when changes that are not
 * applied are in the way (both drafts.ts, `startUndoChange`), and when it
 * would take a thing out of the app that has a row or a waiting form.
 * There is no way to take a thing out here, because its rows would be
 * filed under a name the app no longer has, where nothing reads them and a
 * later thing of that name would show them as its own. Undoing "add a
 * thing" is the one way a thing leaves, and only an empty one does.
 */
export function startUndo(appId: string): { ok: true; draft: Draft } | { ok: false; code: string; reason: string } {
  mendInterrupted(appId);
  const app = appById(appId);
  if (!app) return { ok: false, code: "not_found", reason: "That app is no longer there." };
  const why = cannotChange(app);
  if (why) return { ok: false, code: "cannot", reason: why };
  const before = newestKept(app);
  for (const thing of before ? app.manifest.collections : []) {
    if (before!.manifest.collections.some((c) => c.id === thing.id)) continue;
    const n = rowCount(app, thing.id);
    if (n > 0) {
      return { ok: false, code: "cannot", reason: `${app.manifest.name} has ${count(n, thing)} now, and undoing the last change would take ${thing.plural} out of the app. Remove ${n === 1 ? "it" : "them"} first, or keep the change.` };
    }
    if (waitingFormsHolding(app, { collection: thing.id }).length > 0) {
      return { ok: false, code: "cannot", reason: `A ${thing.singular} form is waiting in a conversation, and undoing the last change would take ${thing.plural} out of the app. Save or discard the form first.` };
    }
  }
  return startUndoChange(appId);
}
