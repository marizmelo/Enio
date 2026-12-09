import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { dayLabel } from "../day-check.js";
import { appById, collectionOf, homeOf, type InstalledApp } from "./manifest.js";
import type { Collection, View } from "./schema/app.js";
import { computeValue } from "./schema/compute.js";
import type { Field } from "./schema/fields.js";

/**
 * An app's rows: one SQLite file in the app's own folder.
 *
 * Three fixed tables, the same in every app, made when the file is first
 * opened. A collection is not a table: its rows are JSON under their
 * collection's name, so adding a field to an app is an edit to app.json
 * and never a migration, and no table is ever made from something a
 * person or a model typed.
 *
 *   records    the rows
 *   changes    each write, with the row before and after, which is Undo
 *   proposals  a form the model filled in and nobody has saved yet
 *
 * No query here is written by the model, and none is assembled from a
 * value. The only SQL is the handful of fixed statements below, selecting
 * by collection and id; which rows a view or a search keeps is decided in
 * JavaScript over the collection's rows, with the field names taken from
 * the app's definition. That is slower than an index and it does not
 * matter at the size one person's contact list is; it is what lets a
 * computed column be filtered and sorted like a stored one.
 *
 * Rollback journal, not WAL: the file is meant to be copied with its
 * folder, and a WAL keeps the newest rows in a second file that a copy of
 * the first would silently lack.
 *
 * A row is read whole and written whole. When a field is taken out of an
 * app its values stay in each row under its id, and that is what lets the
 * field be put back with them: so `getRow`, `listRows`, `updateRow` and
 * `undoLast` never cut a row to the fields the app has today. A change is
 * built on the row as it was read, and a reader that left the old values
 * out would have the first edit of any row write it back without them,
 * with nothing shown and nothing to undo to. What is cut is the copy that
 * leaves: `currentValues`, for the window and for a form card.
 */

export interface Row {
  id: string;
  collection: string;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface Proposal {
  id: string;
  /** The app the turn was in: what its access to the collection was. */
  via: string;
  /** The collection as that app names it (`contacts.people`). */
  ref: string;
  /** Set for a change to a row that exists; null for a new one. */
  recordId: string | null;
  values: Record<string, unknown>;
  status: "pending" | "saved" | "discarded";
  sessionId: string | null;
  request: string | null;
  createdAt: string;
  /** The row a saved proposal became. */
  resultId: string | null;
}

const handles = new Map<string, Database.Database>();

export const dataFile = (appId: string): string | null => {
  const app = appById(appId);
  return app ? join(app.dir, "data.db") : null;
};

function open(appId: string): Database.Database {
  const file = dataFile(appId);
  if (!file) throw new Error(`There is no app "${appId}".`);
  const held = handles.get(file);
  // A folder moved away and put back is a new file under an old path: the
  // handle on the one that is gone must not be written to.
  if (held && existsSync(file)) return held;
  if (held) {
    try {
      held.close();
    } catch {
      /* Already gone with its file. */
    }
    handles.delete(file);
  }
  const db = new Database(file);
  db.pragma("journal_mode = DELETE");
  db.exec(`
    CREATE TABLE IF NOT EXISTS records (
      id TEXT PRIMARY KEY,
      collection TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS records_by_collection ON records (collection);
    CREATE TABLE IF NOT EXISTS changes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      record_id TEXT NOT NULL,
      collection TEXT NOT NULL,
      before TEXT,
      after TEXT,
      at TEXT NOT NULL,
      undone INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS proposals (
      id TEXT PRIMARY KEY,
      via TEXT NOT NULL,
      ref TEXT NOT NULL,
      record_id TEXT,
      vals TEXT NOT NULL,
      status TEXT NOT NULL,
      session_id TEXT,
      request TEXT,
      created_at TEXT NOT NULL,
      result_id TEXT
    );
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  handles.set(file, db);
  return db;
}

/** Close every file: a test removing its folder, or an app being moved away. */
export function closeAppData(appId?: string): void {
  for (const [file, db] of handles) {
    if (appId && file !== dataFile(appId)) continue;
    try {
      db.close();
    } catch {
      /* Closing twice is not an error worth a turn. */
    }
    handles.delete(file);
  }
}

/** How many rows an app holds in its own file, for the sentence that says
 *  what deleting it deletes. Never makes the file: an app nobody has
 *  written to has none. */
export function countRows(appId: string): number {
  const file = dataFile(appId);
  if (!file || !existsSync(file)) return 0;
  try {
    return (open(appId).prepare("SELECT COUNT(*) AS n FROM records").get() as { n: number }).n;
  } catch {
    return 0;
  }
}

/**
 * What says an app's rows changed, for the cross-app index (cross-index.ts): a
 * count Enio raises on each of its own writes, and the file's time and
 * size, which change when somebody edits or replaces the file by hand.
 */
export function dataStamp(appId: string): string {
  const file = dataFile(appId);
  if (!file) return "gone";
  if (!existsSync(file)) return "empty";
  const rev = (open(appId).prepare("SELECT value FROM meta WHERE key = 'rev'").get() as { value: string } | undefined)?.value ?? "0";
  const s = statSync(file);
  return `${rev}:${s.mtimeMs}:${s.size}`;
}

const bump = (db: Database.Database): void => {
  db.prepare("INSERT INTO meta (key, value) VALUES ('rev', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1").run();
};

interface StoredRow {
  id: string;
  collection: string;
  data: string;
  created_at: string;
  updated_at: string;
}

/** The row as it is stored, every key of it: see the note on whole rows above. */
const toRow = (r: StoredRow, as: string): Row => ({
  id: r.id,
  collection: as,
  data: JSON.parse(r.data) as Record<string, unknown>,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/** Every row of a collection, oldest first. `ref` is the collection as the
 *  app names it; a module's rows come from the module's own file. */
export function listRows(app: InstalledApp, ref: string): Row[] {
  const home = homeOf(app, ref);
  if (!home) throw new Error(`${app.manifest.name} has no collection "${ref}".`);
  const rows = open(home.appId).prepare("SELECT * FROM records WHERE collection = ? ORDER BY created_at, id").all(home.collection) as StoredRow[];
  return rows.map((r) => toRow(r, ref));
}

export function getRow(app: InstalledApp, ref: string, id: string): Row | null {
  const home = homeOf(app, ref);
  if (!home) return null;
  const r = open(home.appId).prepare("SELECT * FROM records WHERE collection = ? AND id = ?").get(home.collection, id) as StoredRow | undefined;
  return r ? toRow(r, ref) : null;
}

/**
 * A row's values as they are handed out: only what is under a field the
 * collection has now. For the copy that leaves (the window's row, a form
 * card), never for one a write is built on.
 */
export const currentValues = (collection: Collection, data: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const field of collection.fields) if (Object.hasOwn(data, field.id)) out[field.id] = data[field.id];
  return out;
};

/* ─────────────────────────────────────────────────────── what a row says ── */

const two = (n: number): string => String(n).padStart(2, "0");
export const today = (now: Date): string => `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
const dayFrom = (now: Date, n: number): string => today(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n));

/**
 * A day as a field takes it: written out, or one of three words. Nothing
 * else is read. "Last Friday" is arithmetic against the clock, which the
 * model does not do (day-check.ts) and which is not guessed at here
 * either: it is refused with the days it could have meant.
 */
export function readDay(value: unknown, now: Date): string | null {
  const said = String(value ?? "").trim().toLowerCase();
  if (said === "today" || said === "now") return today(now);
  if (said === "yesterday") return dayFrom(now, -1);
  if (said === "tomorrow") return dayFrom(now, 1);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(said);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? said : null;
}

/** The last week and the next, by name, for the model to copy a date from
 *  instead of working one out: the planner's list (daysAhead), looking
 *  both ways, because what is logged in an app is mostly in the past. */
export function daysAround(now: Date): string {
  const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const lines: string[] = [];
  for (let n = -7; n <= 7; n++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);
    const name = names[d.getDay()]!;
    const lead = n === 0 ? `today, ${name}` : n === -1 ? `yesterday, ${name}` : n === 1 ? `tomorrow, ${name}` : n < 0 ? `last ${name}` : `this coming ${name}`;
    lines.push(`${lead}: ${today(d)}`);
  }
  return "Dates near today. To turn a day's name into a date, copy it from this list; do not work it out.\n" + lines.join("\n");
}

/** What a row is called. A collection of entries (expenses, workouts) has
 *  no field that names a row, so the first value that reads as words stands
 *  in. Never a reference, whose value is another row's id: with "Lent to"
 *  first, a saved book was reported as "You saved r8f2c1 to Reading". */
export const titleOf = (collection: Collection, row: Row): string => {
  const unnamed = `(unnamed ${collection.singular})`;
  if (collection.titleField) return String(row.data[collection.titleField] ?? "").trim() || unnamed;
  for (const field of collection.fields) {
    const value = row.data[field.id];
    if (value === null || value === undefined || value === "") continue;
    if (field.type === "reference" || field.type === "boolean" || field.type === "image" || field.type === "file" || field.type === "multiSelect") continue;
    const text = field.type === "select" ? (field.options.find((o) => o.value === value)?.label ?? String(value)) : String(value).trim();
    if (text) return text;
  }
  return unnamed;
};

/** A value as it is shown, to the model and in the table alike: a
 *  reference by the title of what it points at, a choice by its label, a
 *  day with its weekday. The weekday is here for the reason it is beside
 *  every calendar reading: given a date, the model names the wrong day. */
export function cellText(app: InstalledApp, field: Field, value: unknown, now: Date): string {
  if (value === null || value === undefined || value === "") return "";
  switch (field.type) {
    case "reference": {
      const target = collectionOf(app, field.collection);
      const ids = Array.isArray(value) ? value : [value];
      return ids
        .map((id) => {
          const row = target ? getRow(app, field.collection, String(id)) : null;
          return row && target ? titleOf(target, row) : "(gone)";
        })
        .join(", ");
    }
    case "select":
      return field.options.find((o) => o.value === value)?.label ?? String(value);
    case "multiSelect":
      return (Array.isArray(value) ? value : [value]).map((v) => field.options.find((o) => o.value === v)?.label ?? String(v)).join(", ");
    case "boolean":
      return value ? "yes" : "no";
    case "date":
      return dayLabel(String(value), now);
    case "datetime": {
      // dayLabel reads the day and drops what follows it.
      const time = /\d{2}:\d{2}/.exec(String(value).slice(10))?.[0];
      return time ? `${dayLabel(String(value), now)} ${time}` : dayLabel(String(value), now);
    }
    default:
      return Array.isArray(value) ? value.join(", ") : String(value);
  }
}

/* ───────────────────────────────────────────────── checking what is given ── */

export type RefAnswer = { id: string } | { none: string } | { several: string; titles: string[] };

/**
 * A reference as somebody wrote it: the title of the row it means. Exactly
 * one row is an answer. None, or more than one, is said back as it is and
 * never settled by taking the first: a note logged against the wrong Ana
 * looks exactly like one logged against the right one.
 */
export function resolveReference(app: InstalledApp, field: Extract<Field, { type: "reference" }>, said: unknown): RefAnswer {
  const target = collectionOf(app, field.collection);
  const text = String(said ?? "").trim();
  if (!target || !text) return { none: text };
  const rows = listRows(app, field.collection);
  if (rows.some((r) => r.id === text)) return { id: text };
  const want = text.toLowerCase();
  const titled = rows.map((r) => ({ id: r.id, title: titleOf(target, r) }));
  const exact = titled.filter((r) => r.title.toLowerCase() === want);
  if (exact.length === 1) return { id: exact[0]!.id };
  // "Ana" for "Ana Clair": every word given is a word of the title.
  const words = want.split(/\s+/);
  const loose = exact.length > 1 ? exact : titled.filter((r) => words.every((w) => r.title.toLowerCase().split(/\s+/).includes(w)));
  if (loose.length === 1) return { id: loose[0]!.id };
  if (loose.length === 0) return { none: text };
  return { several: text, titles: loose.map((r) => r.title) };
}

export interface Checked {
  data: Record<string, unknown>;
  /** What could not be taken, each a sentence the model or the form can show. */
  problems: string[];
  /** A reference that named nobody, or more than one: a question for the person. */
  unresolved: Array<{ field: string; answer: Exclude<RefAnswer, { id: string }> }>;
}

/** Two stored values that are the same value: JSON's kinds, and nothing looser. */
const sameStored = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameStored(v, b[i]));
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && sameStored((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
};

/**
 * Values for a row, held to the collection: only its fields, each in its
 * own type. `whole` is a new row, where what is required must be there and
 * defaults are filled in; without it the values are a change and only what
 * is named is touched.
 *
 * `stored` is the row being changed, as it is kept, when the values come
 * from a person's form. The window and a form card post the whole row
 * back, so most of what arrives is what was already there, and some of
 * that the app would no longer take: a value under a field that has been
 * removed, a choice that is no longer on the list, a reference to a row
 * that has gone. A value posted back exactly as it is stored is nobody's
 * change, so it is passed over: not checked, and not written. Without
 * this, one such value in a row stopped every other field of it from
 * being changed. Never given for what the model passes: there a field the
 * app no longer has is rightly refused by name.
 *
 * `byId` is for values that come from a person's form, which names every
 * field by its id. Without it a key that is no field's id is tried as a
 * label, because the model writes "Company" for company. From a form that
 * reading files a value where nobody put it: Pages is removed, another
 * field is added and called Pages, and a window still holding the old row
 * posts `pages`. That is no field now, it is the new field's label, and
 * the number went under the new field as text with nothing said. And what
 * is refused under it is said for the person the form shows it to, with
 * no id in it.
 */
export function checkValues(app: InstalledApp, ref: string, input: Record<string, unknown>, opts: { whole: boolean; now: Date; stored?: Record<string, unknown>; byId?: boolean }): Checked {
  const collection = collectionOf(app, ref);
  if (!collection) throw new Error(`${app.manifest.name} has no collection "${ref}".`);
  const data: Record<string, unknown> = {};
  const problems: string[] = [];
  const unresolved: Checked["unresolved"] = [];
  const known = new Map(collection.fields.map((f) => [f.id, f]));
  // The model writes a label as readily as an id ("Company" for company).
  const byLabel = new Map(collection.fields.map((f) => [f.label.toLowerCase(), f]));

  // Only for a change: a new row has nothing stored, and what it is
  // required to hold is asked of the values themselves.
  const stored = opts.whole ? undefined : opts.stored;

  for (const [key, raw] of Object.entries(input)) {
    if (stored && Object.hasOwn(stored, key) && sameStored(raw, stored[key])) continue;
    const field = known.get(key) ?? (opts.byId ? undefined : byLabel.get(key.toLowerCase()));
    if (!field) {
      const said = opts.byId
        ? `${collection.label} no longer have a field this form holds. Close it and open it again.`
        : `${collection.label} has no field "${key}". Its fields: ${collection.fields.map((f) => f.id).join(", ")}.`;
      // Once, however many such keys a form holds: it is one thing to do.
      if (!problems.includes(said)) problems.push(said);
      continue;
    }
    if (raw === null || raw === undefined || raw === "") {
      if (!opts.whole) data[field.id] = null;
      continue;
    }
    switch (field.type) {
      case "text":
      case "longText":
      case "url":
      case "phone":
      case "image":
      case "file": {
        const text = String(Array.isArray(raw) ? raw.join(", ") : raw).trim();
        if (field.type === "text" && field.maxLength && text.length > field.maxLength) problems.push(`${field.label} is at most ${field.maxLength} characters.`);
        else data[field.id] = text;
        break;
      }
      case "email": {
        const text = String(raw).trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) problems.push(`${field.label}: "${text}" is not an email address.`);
        else data[field.id] = text;
        break;
      }
      case "number": {
        const n = typeof raw === "number" ? raw : Number(String(raw).replace(/,/g, ""));
        if (!Number.isFinite(n)) problems.push(`${field.label}: "${String(raw)}" is not a number.`);
        else if (field.integer && !Number.isInteger(n)) problems.push(`${field.label} is a whole number.`);
        else if (field.min !== undefined && n < field.min) problems.push(`${field.label} is at least ${field.min}.`);
        else if (field.max !== undefined && n > field.max) problems.push(`${field.label} is at most ${field.max}.`);
        else data[field.id] = n;
        break;
      }
      case "boolean":
        data[field.id] = raw === true || /^(?:true|yes|y|1|done)$/i.test(String(raw).trim());
        break;
      case "date": {
        const day = readDay(raw, opts.now);
        if (!day) problems.push(`${field.label}: write the date as YYYY-MM-DD, or today, yesterday or tomorrow. "${String(raw)}" is none of those.`);
        else data[field.id] = day;
        break;
      }
      case "datetime": {
        const said = String(raw).trim();
        const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})/.exec(said);
        if (said.toLowerCase() === "now") data[field.id] = `${today(opts.now)} ${two(opts.now.getHours())}:${two(opts.now.getMinutes())}`;
        else if (m && readDay(m[1], opts.now)) data[field.id] = `${m[1]} ${m[2]}:${m[3]}`;
        else problems.push(`${field.label}: write the time as YYYY-MM-DD HH:MM. "${said}" is not that.`);
        break;
      }
      case "select": {
        const said = String(raw).trim().toLowerCase();
        const hit = field.options.find((o) => o.value === said || o.label.toLowerCase() === said);
        if (!hit) problems.push(`${field.label} is one of: ${field.options.map((o) => o.value).join(", ")}. "${String(raw)}" is not.`);
        else data[field.id] = hit.value;
        break;
      }
      case "multiSelect": {
        const list = (Array.isArray(raw) ? raw : String(raw).split(",")).map((v) => String(v).trim().toLowerCase()).filter(Boolean);
        const hits = list.map((v) => field.options.find((o) => o.value === v || o.label.toLowerCase() === v));
        if (hits.some((h) => !h)) problems.push(`${field.label} takes: ${field.options.map((o) => o.value).join(", ")}.`);
        else data[field.id] = hits.map((h) => h!.value);
        break;
      }
      case "reference": {
        const given = field.many ? (Array.isArray(raw) ? raw : String(raw).split(",")) : [raw];
        const ids: string[] = [];
        for (const one of given) {
          const answer = resolveReference(app, field, one);
          if ("id" in answer) ids.push(answer.id);
          else unresolved.push({ field: field.id, answer });
        }
        if (ids.length === given.length) data[field.id] = field.many ? ids : ids[0];
        break;
      }
    }
  }

  if (opts.whole) {
    for (const field of collection.fields) {
      if (data[field.id] !== undefined) continue;
      if ((field.type === "date" || field.type === "datetime") && field.defaultValue === "now") {
        data[field.id] = field.type === "date" ? today(opts.now) : `${today(opts.now)} ${two(opts.now.getHours())}:${two(opts.now.getMinutes())}`;
      } else if ("defaultValue" in field && field.defaultValue !== undefined && !(Array.isArray(field.defaultValue) && field.defaultValue.length === 0) && field.type !== "boolean") {
        data[field.id] = field.defaultValue;
      }
    }
    for (const field of collection.fields) {
      const waiting = unresolved.some((u) => u.field === field.id);
      if (field.required && !waiting && (data[field.id] === undefined || data[field.id] === "")) problems.push(`${field.label} is needed.`);
    }
  }
  return { data, problems, unresolved };
}

/* ───────────────────────────────────────────────────────────── writing ── */

export type WriteResult = { ok: true; row: Row } | { ok: false; reason: string };

const writable = (app: InstalledApp, ref: string): { appId: string; collection: string } | string => {
  const home = homeOf(app, ref);
  const collection = collectionOf(app, ref);
  if (!home || !collection) return `${app.manifest.name} has no collection "${ref}".`;
  // What an app said it would only read, it only reads: checked here, on
  // the one path every write takes, and not left to whoever calls.
  if (home.access === "read") return `${app.manifest.name} only reads ${collection.plural}; change them in ${appById(home.appId)?.manifest.name ?? home.appId}.`;
  return home;
};

export function createRow(app: InstalledApp, ref: string, data: Record<string, unknown>, now: Date = new Date()): WriteResult {
  const home = writable(app, ref);
  if (typeof home === "string") return { ok: false, reason: home };
  const db = open(home.appId);
  const id = randomUUID();
  const at = now.toISOString();
  const json = JSON.stringify(data);
  db.transaction(() => {
    db.prepare("INSERT INTO records (id, collection, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(id, home.collection, json, at, at);
    db.prepare("INSERT INTO changes (record_id, collection, before, after, at) VALUES (?, ?, NULL, ?, ?)").run(id, home.collection, json, at);
    bump(db);
  })();
  return { ok: true, row: { id, collection: ref, data, createdAt: at, updatedAt: at } };
}

export function updateRow(app: InstalledApp, ref: string, id: string, changes: Record<string, unknown>, now: Date = new Date()): WriteResult {
  const home = writable(app, ref);
  if (typeof home === "string") return { ok: false, reason: home };
  const before = getRow(app, ref, id);
  if (!before) return { ok: false, reason: "That row is no longer there." };
  const data = { ...before.data };
  for (const [k, v] of Object.entries(changes)) {
    if (v === null) delete data[k];
    else data[k] = v;
  }
  const db = open(home.appId);
  const at = now.toISOString();
  db.transaction(() => {
    db.prepare("UPDATE records SET data = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(data), at, id);
    db.prepare("INSERT INTO changes (record_id, collection, before, after, at) VALUES (?, ?, ?, ?, ?)").run(id, home.collection, JSON.stringify(before.data), JSON.stringify(data), at);
    bump(db);
  })();
  return { ok: true, row: { ...before, data, updatedAt: at } };
}

export function deleteRow(app: InstalledApp, ref: string, id: string, now: Date = new Date()): WriteResult {
  const home = writable(app, ref);
  if (typeof home === "string") return { ok: false, reason: home };
  const before = getRow(app, ref, id);
  if (!before) return { ok: false, reason: "That row is no longer there." };
  const db = open(home.appId);
  db.transaction(() => {
    db.prepare("DELETE FROM records WHERE id = ?").run(id);
    db.prepare("INSERT INTO changes (record_id, collection, before, after, at) VALUES (?, ?, ?, NULL, ?)").run(id, home.collection, JSON.stringify(before.data), now.toISOString());
    bump(db);
  })();
  return { ok: true, row: before };
}

export interface Change {
  seq: number;
  collection: string;
  kind: "added" | "changed" | "removed";
  title: string;
  at: string;
}

interface StoredChange {
  seq: number;
  record_id: string;
  collection: string;
  before: string | null;
  after: string | null;
  at: string;
}

/** The newest write to this app's own file that has not been undone. */
export function lastChange(app: InstalledApp): Change | null {
  const c = open(app.id).prepare("SELECT * FROM changes WHERE undone = 0 ORDER BY seq DESC LIMIT 1").get() as StoredChange | undefined;
  if (!c) return null;
  const collection = app.manifest.collections.find((x) => x.id === c.collection);
  const shown = JSON.parse(c.after ?? c.before ?? "{}") as Record<string, unknown>;
  const title = collection ? titleOf(collection, { id: c.record_id, collection: c.collection, data: shown, createdAt: c.at, updatedAt: c.at }) : c.record_id;
  return { seq: c.seq, collection: c.collection, kind: c.before === null ? "added" : c.after === null ? "removed" : "changed", title, at: c.at };
}

/**
 * Take the newest write back. One step at a time and only the newest: an
 * older change may have been built on, and putting an old row back over a
 * newer one is a second mistake, not an undo.
 */
export function undoLast(app: InstalledApp, seq: number): { ok: true; change: Change } | { ok: false; reason: string } {
  const last = lastChange(app);
  if (!last) return { ok: false, reason: "There is nothing to undo." };
  if (last.seq !== seq) return { ok: false, reason: "Something else changed since; that is no longer the newest change." };
  const db = open(app.id);
  const c = db.prepare("SELECT * FROM changes WHERE seq = ?").get(seq) as StoredChange;
  const at = new Date().toISOString();
  db.transaction(() => {
    if (c.before === null) db.prepare("DELETE FROM records WHERE id = ?").run(c.record_id);
    else if (c.after === null) db.prepare("INSERT INTO records (id, collection, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(c.record_id, c.collection, c.before, c.at, at);
    else db.prepare("UPDATE records SET data = ?, updated_at = ? WHERE id = ?").run(c.before, at, c.record_id);
    db.prepare("UPDATE changes SET undone = 1 WHERE seq = ?").run(seq);
    bump(db);
  })();
  return { ok: true, change: last };
}

/* ──────────────────────────────────────────────── what the rows hold ── */

/** Whether a stored value is something: "no" is, an empty list is not. */
const holdsSomething = (value: unknown): boolean => value !== null && value !== undefined && value !== "" && !(Array.isArray(value) && value.length === 0);

/**
 * A collection's rows as they are stored, for counting. Read by the id the
 * rows are filed under, so rows are still counted when the collection
 * they belong to is no longer one the app declares, and never by opening
 * a file that is not there: counting must not be what makes one.
 */
function storedData(app: InstalledApp, ref: string): Array<Record<string, unknown>> {
  const home = homeOf(app, ref) ?? (ref.includes(".") ? null : { appId: app.id, collection: ref });
  const file = home ? dataFile(home.appId) : null;
  if (!home || !file || !existsSync(file)) return [];
  const rows = open(home.appId).prepare("SELECT data FROM records WHERE collection = ?").all(home.collection) as Array<{ data: string }>;
  return rows.map((r) => JSON.parse(r.data) as Record<string, unknown>);
}

/**
 * How many rows of a collection hold something under each key, whether or
 * not the key is a field today. This is where "12 books still have one" is
 * counted, and where the ids a collection has ever used are found: a key
 * that rows hold is not free to be given to a new field.
 *
 * Counted by the table's own entries. A field called "Constructor" is
 * kept under `constructor`, and read off a plain object that is the
 * function every object answers by that name: the first count came to
 * that function with a 1 on the end, a text, and nothing that asks "does
 * any row hold this" (a removed field's count, Put back) took it for a
 * number above none.
 */
export function heldKeys(app: InstalledApp, collectionId: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const data of storedData(app, collectionId)) {
    for (const [key, value] of Object.entries(data)) if (holdsSomething(value)) out[key] = counted(out, key) + 1;
  }
  return out;
}

const counted = (table: Record<string, number>, key: string): number => (Object.hasOwn(table, key) ? table[key]! : 0);

/** How many rows hold each choice under one field; a row that holds
 *  several counts once for each. Read off what is stored, so a choice that
 *  is no longer on the field's list is counted like any other. */
export function heldOptions(app: InstalledApp, collectionId: string, fieldId: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const data of storedData(app, collectionId)) {
    const value = data[fieldId];
    for (const one of new Set(Array.isArray(value) ? value : [value])) if (typeof one === "string" && one !== "") out[one] = counted(out, one) + 1;
  }
  return out;
}

/* ───────────────────────────────────────────────────────────── reading ── */

export interface Query {
  where?: View["where"];
  /** Free text: a row is kept when every word of it is somewhere in the row. */
  search?: string;
  orderBy?: View["orderBy"];
  limit?: number;
}

export interface Table {
  collection: string;
  columns: Array<{ id: string; label: string; type: Field["type"] | "computed" }>;
  rows: Array<{ id: string; title: string; cells: Record<string, string> }>;
  /** How many rows matched, before the limit. */
  total: number;
}

const sameValue = (a: unknown, b: unknown): boolean => a === b || (a !== null && a !== undefined && b !== null && b !== undefined && String(a).toLowerCase() === String(b).toLowerCase());

const rowText = (app: InstalledApp, collection: Collection, row: Row, now: Date): string =>
  collection.fields
    .map((f) => cellText(app, f, row.data[f.id], now))
    .join(" ")
    .toLowerCase();

/** The columns a table shows when a view names none: the title, then the
 *  first few fields a row can show in a cell. */
function defaultColumns(collection: Collection): string[] {
  const title = collection.titleField ?? collection.fields[0]?.id;
  const rest = collection.fields.filter((f) => f.id !== title && !f.hidden && f.type !== "longText" && f.type !== "image" && f.type !== "file").map((f) => f.id);
  return [...(title ? [title] : []), ...rest].slice(0, 5);
}

/** The columns a view shows when nobody arranged it: its own, or with
 *  none declared what its collection leads with and then what the view
 *  works out. One place, so that the window's arranging (layout.ts)
 *  starts from what was on screen. */
export function defaultColumnIds(app: InstalledApp, view: Pick<View, "collection" | "columns" | "computed">): string[] {
  const collection = collectionOf(app, view.collection);
  if (view.columns.length > 0 || !collection) return [...view.columns];
  return [...defaultColumns(collection), ...view.computed.map((c) => c.id)];
}

/**
 * The rows of a view, or of a search: filtered, with the view's computed
 * columns worked out, ordered, cut to the limit, and every value turned
 * into the text it is shown as. All of the arithmetic an answer needs is
 * done here, so what reaches the model is rows to read out and a count,
 * never dates to compare or a list to add up.
 */
export function runQuery(app: InstalledApp, view: Pick<View, "collection" | "columns" | "computed" | "where" | "keep" | "orderBy" | "limit">, extra: Query = {}, now: Date = new Date()): Table {
  const collection = collectionOf(app, view.collection);
  if (!collection) throw new Error(`${app.manifest.name} has no collection "${view.collection}".`);
  const fields = new Map(collection.fields.map((f) => [f.id, f]));
  const loaded = new Map<string, Array<Record<string, unknown>>>();
  const others = (ref: string): Array<Record<string, unknown>> => {
    // A formula reads what the app has now: a value kept under a field
    // that was removed is not shown, so it does not decide what is shown.
    const other = collectionOf(app, ref);
    if (!loaded.has(ref)) loaded.set(ref, other ? listRows(app, ref).map((r) => ({ id: r.id, ...currentValues(other, r.data) })) : []);
    return loaded.get(ref)!;
  };

  const where = [...view.where, ...(extra.where ?? [])];
  const words = (extra.search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  let rows = listRows(app, view.collection).filter((row) => {
    for (const w of where) {
      const value = row.data[w.field];
      if (w.startsWith !== undefined ? !String(value ?? "").toLowerCase().startsWith(w.startsWith.toLowerCase()) : !sameValue(value, w.equals)) return false;
    }
    if (words.length === 0) return true;
    const text = rowText(app, collection, row, now);
    return words.every((w) => text.includes(w));
  });

  const worked = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const computed: Record<string, unknown> = {};
    const scope = (path: string[]): unknown => {
      const [head, ...rest] = path;
      if (head === "today") return today(now);
      if (head === "record") return rest[0] === "id" ? row.id : fields.has(rest[0] ?? "") ? (row.data[rest[0]!] ?? null) : null;
      if (head === "computed") return computed[rest[0] ?? ""] ?? null;
      // records.interactions, or records.contacts.people for a module's.
      if (head === "records") return others(rest.join("."));
      return null;
    };
    for (const c of view.computed) computed[c.id] = computeValue(c.expr, scope);
    worked.set(row.id, computed);
    if (view.keep && !truthy(computeValue(view.keep, scope))) worked.delete(row.id);
  }
  if (view.keep) rows = rows.filter((r) => worked.has(r.id));

  const order = extra.orderBy ?? view.orderBy;
  if (order) {
    const of = (r: Row): unknown => (fields.has(order.field) ? r.data[order.field] : worked.get(r.id)?.[order.field]);
    const dir = order.direction === "desc" ? -1 : 1;
    rows = [...rows].sort((a, b) => {
      const x = of(a);
      const y = of(b);
      // A row with nothing in the column goes last whichever way it is
      // sorted: "never spoken to" is not the earliest date.
      const noX = x === null || x === undefined || x === "";
      const noY = y === null || y === undefined || y === "";
      if (noX || noY) return noX === noY ? 0 : noX ? 1 : -1;
      if (typeof x === "number" && typeof y === "number") return (x - y) * dir;
      return String(x).localeCompare(String(y)) * dir;
    });
  }

  const total = rows.length;
  const limit = extra.limit ?? view.limit;
  if (limit) rows = rows.slice(0, limit);

  const ids = defaultColumnIds(app, view);
  const columns = ids.map((id) => {
    const field = fields.get(id);
    const computed = view.computed.find((c) => c.id === id);
    return { id, label: field?.label ?? computed?.label ?? id, type: field ? field.type : ("computed" as const) };
  });
  return {
    collection: view.collection,
    columns,
    total,
    rows: rows.map((row) => {
      const cells: Record<string, string> = {};
      for (const id of ids) {
        const field = fields.get(id);
        const value = field ? row.data[id] : worked.get(row.id)?.[id];
        cells[id] = field ? cellText(app, field, value, now) : shownComputed(value, now);
      }
      return { id: row.id, title: titleOf(collection, row), cells };
    }),
  };
}

const truthy = (value: unknown): boolean => (typeof value === "string" || Array.isArray(value) ? value.length > 0 : Boolean(value));

const shownComputed = (value: unknown, now: Date): string => {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) return dayLabel(value, now);
  return Array.isArray(value) ? String(value.length) : String(value);
};

/** One row in full: every field that holds something, as it is shown. */
export function describeRow(app: InstalledApp, ref: string, row: Row, now: Date = new Date()): Array<{ id: string; label: string; value: string; type: Field["type"] }> {
  const collection = collectionOf(app, ref);
  if (!collection) return [];
  return collection.fields
    .filter((f) => !f.hidden)
    .map((f) => ({ id: f.id, label: f.label, value: cellText(app, f, row.data[f.id], now), type: f.type }))
    .filter((f) => f.value !== "");
}

/** The rows elsewhere in the app that point at this one: a person's
 *  interactions, under the person. Only what this app can see. */
export function rowsPointingAt(app: InstalledApp, ref: string, id: string, now: Date = new Date()): Array<{ collection: Collection; field: string; table: Table }> {
  const out: Array<{ collection: Collection; field: string; table: Table }> = [];
  for (const collection of app.collections) {
    for (const field of collection.fields) {
      if (field.type !== "reference" || field.collection !== ref) continue;
      const all = runQuery(app, { collection: collection.id, columns: [], computed: [], where: [] }, {}, now);
      const pointing = new Set(listRows(app, collection.id).filter((r) => (Array.isArray(r.data[field.id]) ? (r.data[field.id] as unknown[]).includes(id) : r.data[field.id] === id)).map((r) => r.id));
      const rows = all.rows.filter((r) => pointing.has(r.id));
      if (rows.length > 0) out.push({ collection, field: field.id, table: { ...all, columns: all.columns.filter((c) => c.id !== field.id), rows, total: rows.length } });
    }
  }
  return out;
}

/* ─────────────────────────────────────────────────────────── proposals ── */

interface StoredProposal {
  id: string;
  via: string;
  ref: string;
  record_id: string | null;
  vals: string;
  status: Proposal["status"];
  session_id: string | null;
  request: string | null;
  created_at: string;
  result_id: string | null;
}

const toProposal = (p: StoredProposal): Proposal => ({
  id: p.id,
  via: p.via,
  ref: p.ref,
  recordId: p.record_id,
  values: JSON.parse(p.vals) as Record<string, unknown>,
  status: p.status,
  sessionId: p.session_id,
  request: p.request,
  createdAt: p.created_at,
  resultId: p.result_id,
});

/**
 * A form filled in and not saved. Kept in the file of the app the turn was
 * in, so the card can be drawn again after a restart and so a second Save
 * finds it settled. Writing one changes no row.
 */
export function propose(app: InstalledApp, input: { ref: string; recordId: string | null; values: Record<string, unknown>; sessionId: string | null; request: string | null }): Proposal {
  const id = randomUUID();
  const at = new Date().toISOString();
  open(app.id)
    .prepare("INSERT INTO proposals (id, via, ref, record_id, vals, status, session_id, request, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)")
    .run(id, app.id, input.ref, input.recordId, JSON.stringify(input.values), input.sessionId, input.request, at);
  return { id, via: app.id, ref: input.ref, recordId: input.recordId, values: input.values, status: "pending", sessionId: input.sessionId, request: input.request, createdAt: at, resultId: null };
}

export function getProposal(app: InstalledApp, id: string): Proposal | null {
  const p = open(app.id).prepare("SELECT * FROM proposals WHERE id = ?").get(id) as StoredProposal | undefined;
  return p ? toProposal(p) : null;
}

export function pendingProposals(app: InstalledApp): Proposal[] {
  return (open(app.id).prepare("SELECT * FROM proposals WHERE status = 'pending' ORDER BY created_at").all() as StoredProposal[]).map(toProposal);
}

/**
 * Settle a proposal: Save writes the row from the values the person was
 * looking at (the form's, which they may have changed), Discard writes
 * nothing. One-shot, like a plan's approval: a settled one is refused, so
 * a card pressed twice, or pressed again after a restart drew it afresh,
 * does not add the same person twice.
 */
export function settleProposal(
  app: InstalledApp,
  id: string,
  how: { save: Record<string, unknown> } | { discard: true },
  now: Date = new Date(),
): { ok: true; proposal: Proposal; row: Row | null } | { ok: false; code: "not_found" | "settled" | "invalid"; reason: string } {
  const p = getProposal(app, id);
  if (!p) return { ok: false, code: "not_found", reason: "That form is no longer there." };
  if (p.status !== "pending") return { ok: false, code: "settled", reason: p.status === "saved" ? "That was already saved." : "That was discarded." };
  const db = open(app.id);
  if ("discard" in how) {
    db.prepare("UPDATE proposals SET status = 'discarded' WHERE id = ?").run(id);
    return { ok: true, proposal: { ...p, status: "discarded" }, row: null };
  }
  // A change card posts the row back with the change in it (formWidget).
  const stored = p.recordId ? getRow(app, p.ref, p.recordId)?.data : undefined;
  // A card drawn before the app changed still has a box for a field that
  // has since been removed, and posts it back empty. Nothing was put in
  // it, so there is nothing to refuse: the key is left out before the
  // check. A box somebody did fill in is still refused there.
  const collection = collectionOf(app, p.ref);
  const posted = collection ? Object.fromEntries(Object.entries(how.save).filter(([key, value]) => holdsSomething(value) || collection.fields.some((f) => f.id === key))) : how.save;
  const checked = checkValues(app, p.ref, posted, { whole: p.recordId === null, now, stored, byId: true });
  const stuck = [...checked.problems, ...checked.unresolved.map((u) => ("none" in u.answer ? `Nobody called "${u.answer.none}" was found.` : `"${u.answer.several}" is more than one: ${u.answer.titles.join(", ")}.`))];
  if (stuck.length > 0) return { ok: false, code: "invalid", reason: stuck.join(" ") };
  const written = p.recordId ? updateRow(app, p.ref, p.recordId, checked.data, now) : createRow(app, p.ref, checked.data, now);
  if (!written.ok) return { ok: false, code: "invalid", reason: written.reason };
  db.prepare("UPDATE proposals SET status = 'saved', result_id = ?, vals = ? WHERE id = ?").run(written.row.id, JSON.stringify(checked.data), id);
  return { ok: true, proposal: { ...p, status: "saved", values: checked.data, resultId: written.row.id }, row: written.row };
}

/** A form that is waiting, as whoever changes the app needs to see it. */
export interface WaitingForm {
  id: string;
  /** The collection as the app names it. */
  collection: string;
  /** The row it is a change to; null for a new one. */
  recordId: string | null;
  /** The conversation it was filled in for, when it was filled in for one. */
  session: string | null;
  /** Every key the form holds, a field today or not. "Clear this" is held too. */
  keys: string[];
  values: Record<string, unknown>;
}

const asWaiting = (p: Proposal): WaitingForm => ({ id: p.id, collection: p.ref, recordId: p.recordId, session: p.sessionId, keys: Object.keys(p.values), values: p.values });

/**
 * The forms waiting in this app's file, cut down by what they hold: forms
 * for one collection, forms that hold any of some keys, forms that hold
 * one choice under a field. Everything named has to be true of a form;
 * with nothing named it is every waiting form.
 *
 * For a change to the app: a form that holds a removed field's key can
 * never be saved as it was shown, and a choice a form holds is as much in
 * use as one a row holds. Counted off what the form itself stores, never
 * the row it would change. Only this app's file is read: a form for one
 * app's rows waits in another app's file only when the first is used by
 * the second, and an app that is used by others cannot be changed.
 */
export function waitingFormsHolding(app: InstalledApp, what: { collection?: string; keys?: string[]; option?: { field: string; value: string } } = {}): WaitingForm[] {
  const file = dataFile(app.id);
  if (!file || !existsSync(file)) return [];
  return pendingProposals(app)
    .map(asWaiting)
    .filter((form) => {
      if (what.collection !== undefined && form.collection !== what.collection) return false;
      if (what.keys && !what.keys.some((k) => Object.hasOwn(form.values, k))) return false;
      if (what.option) {
        const value = form.values[what.option.field];
        if (!(Array.isArray(value) ? value : [value]).includes(what.option.value)) return false;
      }
      return true;
    });
}

/**
 * Put a waiting form away because the app changed under it. No row is
 * written and nothing about the form is checked, so it works for a form
 * whose collection the app no longer has, which Save and the card cannot
 * reach. One-shot like any settling: a form already saved, discarded or
 * put away is refused, so the line saying it was put away is written once.
 * It is kept as discarded: that is what a card drawn again shows, and what
 * happened to it is said in the conversation (putAwayLine, tools/records.ts).
 */
export function putAwayForm(app: InstalledApp, id: string): { ok: true; form: WaitingForm } | { ok: false; reason: string } {
  const file = dataFile(app.id);
  const p = file && existsSync(file) ? getProposal(app, id) : null;
  if (!p) return { ok: false, reason: "That form is no longer there." };
  if (p.status !== "pending") return { ok: false, reason: p.status === "saved" ? "That was already saved." : "That was discarded." };
  open(app.id).prepare("UPDATE proposals SET status = 'discarded' WHERE id = ? AND status = 'pending'").run(id);
  return { ok: true, form: asWaiting(p) };
}
