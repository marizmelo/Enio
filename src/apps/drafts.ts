import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { neutralizeControlTokens } from "../sanitize.js";
import { checkManifest, sameAppName } from "./check.js";
import { DESIGN_TYPES, DESIGN_TYPE_LABELS, compileDesign, defaultViews, emptyDesign, normalizeDesign, offeredViews, type Compiled, type Design, type DesignField, type DesignThing, type DesignType, type NormalizeContext } from "./design.js";
import { APP_ICONS } from "./icons.js";
import { RESERVED_APP_IDS, appById, appsDir, forgetLoadedApps, installApp, installedApps, loadApps, shippedManifests, type InstalledApp } from "./manifest.js";
import { APP_CAPS, type AppManifest } from "./schema/app.js";
import { MODULE_IDS } from "./schema/modules.js";
import { heldKeys } from "./records.js";
import { cannotChange, designOf, everHeld, keptField, madeStamp, newestKept, pinsOf, removedFields, type EverHeld, type Pins, type RemovedField } from "./versions.js";

/**
 * An app being made, before it is an app.
 *
 * A draft is a folder of its own under `<appsDir>/.drafts`, holding the
 * DESIGN a person is editing (design.ts) and nothing the loader reads: a
 * dot-folder is Enio's own, so a half-made app is never an app. Add is the
 * one step that makes it one, and it is a person's press on an authed
 * route: no tool reaches this file, the same as installing a shipped app.
 *
 * Three things here are deliberate.
 *
 *   A save names the revision it was made from. The editor saves half a
 *   second after a keystroke, so two windows on one draft, or an answer that
 *   arrived late, would otherwise put an older design over a newer one and
 *   nothing would say so. Add names its revision too: what becomes an app
 *   is the design the person was looking at (the outbox's rule for a send).
 *
 *   The app is written inside the draft's own folder and moved into place
 *   in one rename, so the loader never reads half an app, and a folder
 *   already at that name is never written over. It is then checked as
 *   LOADED, not as written: what was added is what the next turn will read,
 *   and one the loader refuses is moved back with the loader's reason.
 *
 *   Every path is built from an id that matched its pattern first. A draft
 *   id or a removed app's key arrives in a URL; one that is not the shape
 *   this file mints is "not found" and is never joined into a path.
 *
 * A change to an app that exists is a draft too: the working copy, one per
 * app, marked with the app and the version it was started from (`edits`).
 * It is edited by the same saves and shown by the same editor, and it is
 * told apart everywhere it could be mistaken for an app being made: it is
 * not listed among the unfinished ones, Add refuses it, and it becomes the
 * app only through the review in change.ts. What differs underneath is the
 * ids. The app has rows stored under them, so the ones it has are kept
 * whatever a label becomes, none it ever had is given to something new, and
 * what cannot be changed once there are rows is put back on every save
 * (`wholeChange`).
 */

export interface Draft {
  /** Minted here, never taken from a request. */
  id: string;
  /** Starts at 1, one more on every save. */
  rev: number;
  createdAt: number;
  updatedAt: number;
  /** What the person typed to describe the app, when they did (later phases). */
  description: string;
  /** Who last filled the design in: "hand", "enio", or a provider's id. */
  by: string;
  /** Always normalized. */
  design: Design;
  /** What was left out or changed on the way in, at the last save. */
  notes: string[];
  /** What a model's reading left, when a model wrote this. Kept through
   *  every save by hand, and shown ahead of that save's own notes, until
   *  another model writes: the editor saves half a second after a
   *  keystroke, and "Mood was kept as text" is still true after one. */
  authorNotes?: string[];
  /** The app this is the working copy of a change to, and the version of it
   *  the change was started from. Null for an app still being made. `undo`
   *  says it was started as the version before, by Undo. */
  edits: { app: string; version: number; undo?: boolean } | null;
  /** A working copy only: fields put back, per thing. They were the app's
   *  once, so they come back under the id their values are still kept under. */
  resurrect?: Record<string, string[]>;
  /** What the app does by itself, when it does anything: one instruction
   *  and when it runs. Not part of the design, which is what the app keeps
   *  and what a change to an app is reviewed against; on Add this becomes an
   *  automation the app owns (automation.ts). */
  does?: Does;
}

/** One instruction, and a schedule in the form the tasks table stores. */
export interface Does {
  prompt: string;
  cron: string;
}

export const DOES_MAX = 600;
/** Every morning at eight: what a schedule is until the person picks. */
export const DOES_DEFAULT_CRON = "0 8 * * *";
/** The shapes the window's pickers write (lib/schedule.js), and no other:
 *  hourly, daily, weekdays, days of the week, a day of the month. Whether
 *  such a schedule ever fires is asked when it is set (tasks.ts). */
const DOES_CRON = /^(?:0 \* \* \* \*|[0-5]?\d (?:[01]?\d|2[0-3]) (?:\* \* (?:\*|1-5|[0-6](?:,[0-6])*)|(?:[1-9]|[12]\d|3[01]) \* \*))$/;

/** What a draft keeps of "what it does": the instruction as text from
 *  outside (it becomes a step's prompt), and a schedule of a known shape or
 *  the default. Nothing to do is nothing kept. */
export function keptDoes(value: unknown): Does | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const prompt = typeof raw.prompt === "string" ? neutralizeControlTokens(raw.prompt).replace(/\s+/g, " ").trim().slice(0, DOES_MAX).replace(/[\uD800-\uDBFF]$/, "").trimEnd() : "";
  if (!prompt) return null;
  const cron = typeof raw.cron === "string" ? raw.cron.trim().replace(/\s+/g, " ") : "";
  return { prompt, cron: DOES_CRON.test(cron) ? cron : DOES_DEFAULT_CRON };
}

export interface DraftView {
  id: string;
  rev: number;
  createdAt: number;
  updatedAt: number;
  description: string;
  by: string;
  design: Design;
  /** The app this would be: the compiled manifest and guide, for showing. */
  compiled: { manifest: unknown; guide: string };
  /** What stops Add. Empty means it can be added. */
  issues: Array<{ path: string; message: string }>;
  /** What the person should read but may ignore. */
  flags: Array<{ path: string; message: string }>;
  notes: string[];
  /** Views the fields make possible, ticked or not. */
  offers: ReturnType<typeof offeredViews>;
  /** Shared apps Add would add first because they are not there. */
  brings: Array<{ id: string; name: string }>;
  /** For the editor's menus. */
  choices: { icons: readonly string[]; types: Array<{ id: DesignType; label: string }>; caps: typeof APP_CAPS };
  /** What the app does by itself, when it does anything. */
  does?: Does;
  /** From here down, the working copy of a change only. Which app, and from
   *  which version. */
  edits?: { app: string; version: number; undo?: boolean };
  /** What Put back offers: fields taken out by an earlier change that rows
   *  still hold values under and that are not back in this copy, then the
   *  app's own fields this copy leaves out (`pending`: nothing has been
   *  taken out of the app yet, and `rows` may be 0). The second kind is
   *  here because the editor forgets what it took out when it is closed,
   *  and a copy opened again the next day would otherwise have no way back
   *  for one field short of discarding every change in it. */
  removed?: Array<RemovedField & { pending?: true }>;
  /** The app has rows: its name, what its things are called and the kind of
   *  a field it already has stay as they are. */
  locked?: true;
  /** Thing id → the fields of it that are not new (the app's own, and any
   *  put back): the ones whose kind the editor does not offer to change. A
   *  thing that is not a key here is new. */
  existing?: Record<string, string[]>;
  /** The app changed under this copy. `issues` says so, and it can only be
   *  discarded. */
  stale?: true;
}

type Issue = { path: string; message: string };

/** The shape of an id this file mints. Anything else was never a draft. */
export const DRAFT_ID = /^d[a-z0-9]{8,24}$/;
/** The name removeApp gives a folder it keeps: the app's id, then when. */
const REMOVED_KEY = /^[a-z][a-z0-9_]*-[0-9TZ-]+$/;
const APP_ID = /^[a-z][a-z0-9_]{0,63}$/;
/** A design is a page of text. Past this it is not one, and the views it
 *  would offer are worked out pair by pair over everything in it. */
const DESIGN_MAX = 200_000;
const DESCRIPTION_MAX = 2000;
/** What the editor's box for it holds, and what a model is shown of it
 *  (DESCRIPTION_CAP in author.ts, which reads this file and so cannot be
 *  read from it; app-describe.test.ts holds the two together). */
const DESCRIBED_MAX = 600;

/** A description as a draft keeps it. It is a model's prompt and is shown
 *  in the editor, beside labels that go on to be the keeper's prompt. Cut
 *  on a whole character: half of one is not text, and the box it comes
 *  back to would show it as a mark nobody typed. */
const keptDescription = (text: unknown, max: number = DESCRIPTION_MAX): string =>
  neutralizeControlTokens(typeof text === "string" ? text : "").trim().slice(0, max).replace(/[\uD800-\uDBFF]$/, "").trimEnd();

export const draftsDir = (): string => join(appsDir(), ".drafts");
const removedDir = (): string => join(appsDir(), ".removed");
const draftDir = (id: string): string => join(draftsDir(), id);

/** A folder that is really a folder. A link is not followed: what it
 *  points at is somewhere this file was never given. */
const isFolder = (path: string): boolean => {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Whether anything at all is at a path. A link whose target is gone (an
 *  app kept on a drive that is unplugged) is still something in the way:
 *  `existsSync` follows the link and says nothing is there, and the rename
 *  onto it then fails in the system's words. */
const somethingAt = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/** Whole or not at all: a file half written when the window asks for it
 *  would be a draft that does not read, and the list would drop it. */
function writeWhole(file: string, text: string): void {
  const beside = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(beside, text);
    renameSync(beside, file);
  } catch (err) {
    rmSync(beside, { force: true });
    throw err;
  }
}

const pretty = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** A piece of the design quoted in a sentence a person reads. */
const quoted = (text: string): string => {
  const flat = neutralizeControlTokens(text).trim();
  return `"${flat.length > 40 ? `${flat.slice(0, 39)}…` : flat}"`;
};

/* ─────────────────────────────────────────────── what is on this disk ── */

/**
 * The ids a new app may not take. A draft's id is derived from its name on
 * every read, so two drafts both called Books do not meet at Add: the
 * second finds "books" taken and is books_2.
 *
 * A folder among the apps that did not load is NOT in this list. It is
 * somebody's, broken or not, and stepping round it in silence would leave
 * it there unexplained beside a books_2; Add refuses instead and the
 * editor says which folder is in the way (`inTheWay`).
 */
function takenAppIds(installed: AppManifest[], shipped: AppManifest[]): string[] {
  return [...installed.map((a) => a.id), ...shipped.map((a) => a.id), ...RESERVED_APP_IDS, ...MODULE_IDS];
}

interface Disk {
  installed: AppManifest[];
  shipped: AppManifest[];
  taken: string[];
  /** What each app being changed is held to, worked out once for a call:
   *  it reads the app's kept versions and counts through its rows. */
  editing: Map<string, Editing | null>;
}

function disk(): Disk {
  const installed = installedApps().map((a) => a.manifest);
  const shipped = shippedManifests();
  return { installed, shipped, taken: takenAppIds(installed, shipped), editing: new Map() };
}

/* ─────────────────────────────────────── a change to an app that is there ── */

type Edits = NonNullable<Draft["edits"]>;

/** What a working copy is held to: the app as it is now. */
interface Editing {
  app: InstalledApp;
  /** The design the app was compiled from. */
  was: Design;
  pins: Pins;
  ever: EverHeld;
}

const record = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
/** A list as design.ts reads one: whatever in it is not an object is not
 *  there. The two have to agree, because what arrived is matched to what it
 *  was made into by its place in the list. */
const records = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? value.map(record).filter((r): r is Record<string, unknown> => r !== null) : []);
/** A table's own entry: a thing or a field may be called "constructor". */
const own = <T>(table: Record<string, T> | undefined, key: string): T | undefined => (table && Object.hasOwn(table, key) ? table[key] : undefined);
const cap = (text: string): string => (text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : text);
const listed = (items: string[]): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)!}`);

/**
 * Which app a draft.json says it is a change to. Nothing there is an app
 * being made. A marker that is there and does not read is NOT taken for
 * none: the draft would be listed among the unfinished apps, and Add would
 * make a second app out of what were changes to the first. It does not
 * read, like any other draft.json that was damaged.
 */
function editsIn(value: unknown): Edits | null | "unreadable" {
  if (value === undefined || value === null) return null;
  const marker = record(value);
  if (!marker || typeof marker.app !== "string" || !APP_ID.test(marker.app)) return "unreadable";
  if (typeof marker.version !== "number" || !Number.isInteger(marker.version) || marker.version < 0) return "unreadable";
  return { app: marker.app, version: marker.version, ...(marker.undo === true ? { undo: true } : {}) };
}

function resurrectIn(value: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [thing, ids] of Object.entries(record(value) ?? {})) {
    if (!APP_ID.test(thing) || !Array.isArray(ids)) continue;
    const kept = [...new Set(ids.filter((id): id is string => typeof id === "string" && APP_ID.test(id)))];
    if (kept.length > 0) out[thing] = kept;
  }
  return out;
}

/** Null when the copy has nothing to be held to any more: the app is gone,
 *  it is at another version than the copy was started from, or its file was
 *  edited since. Such a copy is stale, and all it can be is discarded. */
function editingOf(edits: Edits, at: Disk): Editing | null {
  let held = at.editing.get(edits.app);
  if (held === undefined) {
    const app = appById(edits.app);
    held = app && cannotChange(app) === null ? { app, was: designOf(app), pins: pinsOf(app), ever: everHeld(app) } : null;
    at.editing.set(edits.app, held);
  }
  return held && held.app.manifest.version === edits.version ? held : null;
}

/** Why a copy is stale, said to the person who has it open. */
function staleWhy(edits: Edits): string {
  const app = appById(edits.app);
  if (!app) return "The app these changes were for is no longer there. Discard them.";
  if (app.manifest.version !== edits.version) return `${app.manifest.name} changed since these changes were started. Discard them and start again.`;
  return `${cannotChange(app) ?? `${app.manifest.name} changed since these changes were started.`} Discard these changes.`;
}

const ONCE_ROWS = "cannot be changed once the app has rows";

/**
 * A field the app already has (or one put back), with what may not change
 * about it put back: its kind, what it belongs to, and whether its people
 * come from Contacts. Its rows hold values of that kind, and a number read
 * as a date, or a name read as the id of a person, is every row wrong at
 * once with nothing shown.
 *
 * Not refused. The editor saves while a person is still choosing, so the
 * value goes back and a note says why; change.ts refuses the same thing
 * again at the review, for whoever did not come through here.
 */
function settledField(field: Record<string, unknown>, now: DesignField, def: DesignField, notes: string[]): Record<string, unknown> {
  const label = now.label || def.label;
  const out: Record<string, unknown> = { ...field, id: now.id, type: def.type };
  if (now.type !== def.type) notes.push(`${label} keeps its kind: a field's kind ${ONCE_ROWS}. Add a new field instead.`);
  else if (def.type === "belongs_to" && now.to !== def.to) notes.push(`${label} keeps what it belongs to: that ${ONCE_ROWS}. Add a new field instead.`);
  else if (def.type === "person" && (now.fromContacts === true) !== (def.fromContacts === true)) notes.push(`${label} keeps where its people come from: that ${ONCE_ROWS}. Add a new field instead.`);
  if (def.to !== undefined) out.to = def.to;
  else delete out.to;
  if (def.fromContacts !== undefined) out.fromContacts = def.fromContacts;
  else delete out.fromContacts;
  // The editor drops the choices of a field whose kind was changed away
  // from a choice. With the kind back they are needed again, and the rows
  // hold them.
  const choice = def.type === "choice" || def.type === "choices";
  if (choice && now.type !== def.type && !(Array.isArray(field.options) && field.options.length > 0)) out.options = (def.options ?? []).map((o) => ({ ...o }));
  return out;
}

/**
 * A thing the app already has, with what may not change about it put back:
 * what one and many are called (a form in a conversation is found again by
 * those words, and a message is sent to the app by them), what a row is
 * called by (the name every row is found, pointed at and changed by), and
 * the order of the fields it has, with new ones after them (a thing called
 * by nothing is named by its first field that holds something).
 */
function settledThing(thing: Record<string, unknown>, now: DesignThing, old: DesignThing, e: Editing, opts: { resurrect: Record<string, string[]>; undo: boolean }, notes: string[]): Record<string, unknown> {
  if (now.singular !== old.singular || now.plural !== old.plural) notes.push(`${cap(old.plural)} keep their name: what a thing is called ${ONCE_ROWS}.`);
  const pinned = own(e.pins.things, old.id)?.fields ?? {};
  const back = own(opts.resurrect, old.id) ?? [];
  const isOwn = (id: unknown): boolean => typeof id === "string" && (Object.hasOwn(pinned, id) || back.includes(id));

  /** `home` is the field's place among the app's own; -1 for one that is new or put back. */
  interface Slot {
    raw: Record<string, unknown>;
    home: number;
  }
  const slots: Slot[] = records(thing.fields).map((field, k) => {
    const at = now.fields[k];
    const id = at?.id ?? "";
    const mine = id !== "" && Object.hasOwn(pinned, id);
    const def = mine ? old.fields.find((f) => f.id === id) : id !== "" && back.includes(id) ? keptField(e.app, old.id, id) : null;
    if (!at || !def) {
      // It arrived with the id of one of the app's own fields and is not
      // that field (the one that is came first). Moved about below, it must
      // not be the one that arrives first with it.
      return { raw: isOwn(field.id) && field.id !== id ? { ...field, id: "" } : field, home: -1 };
    }
    return { raw: settledField(field, at, def, notes), home: mine ? old.fields.findIndex((f) => f.id === id) : -1 };
  });

  const arrived = slots.filter((s) => s.home >= 0);
  if (arrived.some((s, n) => n > 0 && arrived[n - 1]!.home > s.home)) notes.push(`The fields of ${old.plural} keep their order: it ${ONCE_ROWS}.`);
  const mine = [...arrived];
  const named = old.calledBy === null ? undefined : old.fields.find((f) => f.id === old.calledBy);
  const taken = named !== undefined && !arrived.some((s) => s.raw.id === named.id);
  if (named && taken) {
    mine.push({ raw: { ...named }, home: old.fields.indexOf(named) });
    notes.push(`${named.label} is what ${old.plural} are called by, so it cannot be taken out.`);
  } else if (now.calledBy !== old.calledBy) {
    notes.push(named ? `${cap(old.plural)} are still called by ${named.label}: that ${ONCE_ROWS}.` : `${cap(old.plural)} are still entries with no name of their own: that ${ONCE_ROWS}.`);
  }
  mine.sort((a, b) => a.home - b.home);

  let fields: Slot[];
  if (opts.undo && !taken) {
    // Going back to the version before: a field that version had between
    // two the app still has goes back between them. The app's own keep
    // their order in the places they hold.
    const next = [...mine];
    fields = slots.map((s) => (s.home >= 0 ? next.shift()! : s));
  } else {
    const last = slots.findLastIndex((s) => s.home >= 0);
    if (slots.some((s, n) => s.home < 0 && n < last)) notes.push(`New fields of ${old.plural} go after the ones they already have.`);
    fields = [...mine, ...slots.filter((s) => s.home < 0)];
  }
  return { ...thing, id: old.id, singular: old.singular, plural: old.plural, calledBy: old.calledBy, fields: fields.map((s) => s.raw) };
}

/**
 * Make the working copy of a change whole.
 *
 * Its ids are held three ways (design.ts, `assign`): what the app has now
 * keeps its id whatever its label becomes, no id the app has ever had is
 * made for something new, and a field put back comes back under its own.
 * What is new still follows its label until the change is approved.
 *
 * Before that, everything that stays as it is for an app that has rows is
 * put back from the app's own design: its name, icon, description, words
 * and example, and thing by thing what `settledThing` and `settledField`
 * hold. On what ARRIVED, not on what it was made into: a view built on a
 * date is left out the moment the date is made text, and putting the kind
 * back afterwards would not bring the view back.
 *
 * Which arriving thing or field is the app's own is read off a first pass
 * with the same ids (`probe`): the one that holds an id the app has. Place
 * for place it is what arrived, which is the only way to match the two.
 *
 * A thing the app has is not taken out here: it is put back whole. Only an
 * undo may lack one (a thing the change being undone added), and change.ts
 * refuses that while the thing has a row or a form waiting.
 */
function wholeChange(input: unknown, e: Editing, opts: { resurrect: Record<string, string[]>; undo: boolean }): { design: Design; notes: string[]; resurrect: Record<string, string[]> } {
  const ctx: NormalizeContext = { pins: e.pins, everHeld: e.ever, resurrect: opts.resurrect };
  const raw = record(input) ?? {};
  const probe = normalizeDesign(raw, ctx).design;
  const was = e.was;
  const notes: string[] = [];

  const tried = [
    ...(probe.name !== was.name ? ["name"] : []),
    ...(probe.icon !== was.icon ? ["icon"] : []),
    ...(probe.description !== was.description ? ["description"] : []),
    ...(probe.words.join("\n") !== was.words.join("\n") ? ["words"] : []),
    ...(probe.example !== was.example ? ["example"] : []),
  ];
  if (tried.length > 0) {
    const many = tried.length > 1 || tried[0] === "words";
    notes.push(`${was.name}'s ${listed(tried)} cannot be changed here yet, so ${many ? "they are as they were" : "it is as it was"}.`);
  }

  const here = new Set<string>();
  const things = records(raw.things).map((thing, i) => {
    const now = probe.things[i];
    const old = now && own(e.pins.things, now.id) ? was.things.find((t) => t.id === now.id) : undefined;
    if (!now || !old) return thing;
    here.add(old.id);
    return settledThing(thing, now, old, e, opts, notes);
  });
  if (!opts.undo) {
    was.things.forEach((old, place) => {
      if (here.has(old.id)) return;
      things.splice(Math.min(place, things.length), 0, { ...old });
      notes.push(`${cap(old.plural)} are still there: a thing cannot be taken out of an app here yet.`);
    });
  }

  const whole = normalizeDesign({ ...raw, id: was.id, name: was.name, description: was.description, icon: was.icon, words: [...was.words], example: was.example, things }, ctx);
  // A field put back and then taken out again is no longer one that may
  // come back under its old id just by arriving with it.
  const resurrect: Record<string, string[]> = {};
  for (const thing of whole.design.things) {
    const back = (own(opts.resurrect, thing.id) ?? []).filter((id) => thing.fields.some((f) => f.id === id));
    if (back.length > 0) resurrect[thing.id] = back;
  }
  return { design: whole.design, notes: [...notes, ...whole.notes], resurrect };
}

/* ───────────────────────────────────────────────────────── the drafts ── */

function read(id: string, at: Disk, only?: (edits: Edits | null) => boolean): Draft | null {
  if (!DRAFT_ID.test(id)) return null;
  const dir = draftDir(id);
  if (!isFolder(dir)) return null;
  let raw: Record<string, unknown>;
  try {
    const file = join(dir, "draft.json");
    if (statSync(file).size > DESIGN_MAX * 4) return null;
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    raw = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const { rev, createdAt, updatedAt } = raw;
  if (raw.id !== id || typeof rev !== "number" || !Number.isInteger(rev) || rev < 1) return null;
  if (typeof createdAt !== "number" || !Number.isFinite(createdAt) || typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) return null;
  if (raw.design === null || typeof raw.design !== "object" || Array.isArray(raw.design)) return null;
  const edits = editsIn(raw.edits);
  // Asked before the costly step: a list of one kind reads past the other.
  if (edits === "unreadable" || (only && !only(edits))) return null;
  // A draft.json edited by hand is made whole on every read, and the list
  // reads every draft: one with too much in it is skipped like one too
  // large, before the costly step.
  if (tooMany(raw.design)) return null;
  // Normalized again on the way out. For a design this file wrote it
  // changes one thing only, and that is the point: the app's id is held
  // against what is taken TODAY, so a draft left overnight does not come
  // back asking for a name another app took meanwhile. It is also what
  // makes a draft.json somebody edited by hand safe to compile.
  let whole: { design: Design; notes: string[] };
  let resurrect: Record<string, string[]> = {};
  if (!edits) whole = normalizeDesign(raw.design, { takenAppIds: at.taken });
  else {
    const editing = editingOf(edits, at);
    resurrect = resurrectIn(raw.resurrect);
    if (editing) {
      const made = wholeChange(raw.design, editing, { resurrect, undo: edits.undo === true });
      whole = made;
      resurrect = made.resurrect;
    } else {
      // Stale: there is nothing left to hold it to. Read with every id as
      // it was stored, so what is shown is what would be discarded.
      whole = normalizeDesign(raw.design, { idFixed: true });
    }
  }
  const kept = Array.isArray(raw.notes) ? raw.notes.filter((n): n is string => typeof n === "string") : [];
  const authorNotes = heldNotes(raw.authorNotes);
  // An app being made only: a change to an app does not reach what it does.
  const does = edits ? null : keptDoes(raw.does);
  return {
    id,
    rev,
    createdAt,
    updatedAt,
    description: typeof raw.description === "string" ? raw.description : "",
    by: typeof raw.by === "string" && raw.by ? raw.by : "hand",
    design: whole.design,
    notes: [...kept, ...whole.notes.filter((n) => !kept.includes(n))],
    ...(authorNotes.length > 0 ? { authorNotes } : {}),
    edits,
    ...(Object.keys(resurrect).length > 0 ? { resurrect } : {}),
    ...(does ? { does } : {}),
  };
}

function write(draft: Draft): void {
  mkdirSync(draftDir(draft.id), { recursive: true });
  // The marker is written only where there is one: an app being made is
  // the file it always was.
  const { edits, ...rest } = draft;
  writeWhole(join(draftDir(draft.id), "draft.json"), pretty({ v: 1, ...rest, ...(edits ? { edits } : {}) }));
}

/** Asked of what arrived before it is normalized, at twice the size, and
 *  of the design after: making a design whole is the costly step, and it is
 *  not done to something that could never be kept. */
const tooLarge = (value: unknown, max = DESIGN_MAX): boolean => {
  try {
    return (JSON.stringify(value) ?? "").length > max;
  } catch {
    return true;
  }
};

/**
 * Counted before anything is made whole, beside the size in bytes. The
 * views a design offers are worked out pair by pair, so the bytes say
 * little about the work: twelve thousand date fields fit under the limit
 * and held every other request for twelve seconds before the design was
 * refused for its size. Fifty things of two hundred fields, half dates and
 * half pointing at another thing, held it for five, which is why the
 * fields are counted in all as well as thing by thing; at a thousand the
 * same mix takes a tenth of a second. Words are counted because each is
 * looked for among the ones before it.
 *
 * All of these are far past what an app may hold (APP_CAPS). A design a
 * little over is still made whole, and the editor says so by count; one
 * this far over was never typed by anybody.
 */
const COUNT_MAX = { things: 50, fields: 200, allFields: 1000, options: 200, views: 200, words: 200 } as const;

/** Asked of what arrived as it arrived, so nothing about its shape is
 *  taken on trust: anything may be anywhere in it. */
function tooMany(input: unknown): boolean {
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const part = (value: unknown, key: string): unknown => (value !== null && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined);
  try {
    const things = list(part(input, "things"));
    if (things.length > COUNT_MAX.things || list(part(input, "views")).length > COUNT_MAX.views || list(part(input, "words")).length > COUNT_MAX.words) return true;
    let all = 0;
    return things.some((thing) => {
      const fields = list(part(thing, "fields"));
      all += fields.length;
      return fields.length > COUNT_MAX.fields || all > COUNT_MAX.allFields || fields.some((field) => list(part(field, "options")).length > COUNT_MAX.options);
    });
  } catch {
    return true;
  }
}

const NOTES_MAX = 20;

/**
 * The notes that are kept with a draft. They are stored beside the design
 * and are not part of its size: a save whose every view was left out with
 * a note was answered as saved and left a file too large to be read back.
 * Twenty are as many as anybody reads, and the rest are counted.
 */
function keptNotes(notes: string[]): string[] {
  if (notes.length <= NOTES_MAX) return notes;
  const more = notes.length - NOTES_MAX;
  return [...notes.slice(0, NOTES_MAX), `${more} more ${more === 1 ? "thing was" : "things were"} left out or changed, and ${more === 1 ? "is" : "are"} not listed.`];
}

/** A model's notes as they are stored: the author hands over twenty and a
 *  count, so one more than a save keeps, and no line longer than a note is. */
function heldNotes(notes: unknown): string[] {
  const said = (Array.isArray(notes) ? notes : []).filter((n): n is string => typeof n === "string" && n !== "").map((n) => n.slice(0, 400));
  // Cut again at twenty, the author's own count would be counted as a note
  // and replaced by a smaller one.
  return said.length <= NOTES_MAX + 1 ? said : keptNotes(said);
}

/** A model's notes first, then a save's own, each said once. */
const underAuthor = (authored: string[], notes: string[]): string[] => [...authored, ...notes.filter((n) => !authored.includes(n))];

/** Every draft of one kind, newest first. */
function drafts(at: Disk, only: (edits: Edits | null) => boolean): Draft[] {
  let folders: string[];
  try {
    folders = readdirSync(draftsDir());
  } catch {
    return [];
  }
  return folders.flatMap((folder) => read(folder, at, only) ?? []).sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}

/** Newest first. A folder that does not read is skipped: it is shown
 *  nowhere, and nothing here removes it. The working copy of a change to
 *  an app is not one of these: listed here it would be a second app of the
 *  same name, with Add under it. */
export function listDrafts(): Array<{ id: string; name: string; updatedAt: number; things: number; by: string }> {
  return drafts(disk(), (edits) => edits === null).map((d) => ({ id: d.id, name: d.design.name, updatedAt: d.updatedAt, things: d.design.things.length, by: d.by }));
}

/** The changes that are started and not applied, newest first, each with
 *  the app it is a change to. The name is the app's as it is today. */
export function listChanges(): Array<{ id: string; app: string; name: string; updatedAt: number }> {
  return drafts(disk(), (edits) => edits !== null).map((d) => ({ id: d.id, app: d.edits!.app, name: appById(d.edits!.app)?.manifest.name ?? d.design.name, updatedAt: d.updatedAt }));
}

/** The working copy of a change to this app, or null. One per app: were a
 *  folder copied by hand to make two, it is the one touched last. */
export function changeOf(appId: string): Draft | null {
  return drafts(disk(), (edits) => edits?.app === appId)[0] ?? null;
}

function mint(): string {
  let id = "";
  do id = `d${randomBytes(8).toString("hex")}`;
  while (existsSync(draftDir(id)));
  return id;
}

/** A new working copy, from a design that is the app's or was. */
function newChange(editing: Editing, design: unknown, undo: boolean, resurrect: Record<string, string[]> = {}): Draft {
  const made = wholeChange(design, editing, { resurrect, undo });
  const now = Date.now();
  const draft: Draft = {
    id: mint(),
    rev: 1,
    createdAt: now,
    updatedAt: now,
    description: "",
    by: "hand",
    design: made.design,
    notes: keptNotes(made.notes),
    edits: { app: editing.app.id, version: editing.app.manifest.version, ...(undo ? { undo: true } : {}) },
    ...(Object.keys(made.resurrect).length > 0 ? { resurrect: made.resurrect } : {}),
  };
  write(draft);
  return draft;
}

type StartResult = { ok: true; draft: Draft } | { ok: false; code: "not_found" | "cannot"; reason: string };

function changeable(appId: string, at: Disk): { ok: true; editing: Editing } | { ok: false; code: "not_found" | "cannot"; reason: string } {
  const app = APP_ID.test(appId) ? appById(appId) : null;
  if (!app) return { ok: false, code: "not_found", reason: "That app is no longer there." };
  const why = cannotChange(app);
  if (why) return { ok: false, code: "cannot", reason: why };
  const editing = editingOf({ app: app.id, version: app.manifest.version }, at);
  return editing ? { ok: true, editing } : { ok: false, code: "not_found", reason: "That app is no longer there." };
}

/**
 * The working copy of a change to `appId`: the one there is, or a new one
 * from the app's design.
 *
 * The one there is comes back as it is, stale or not. Changes somebody
 * made and has not applied are theirs to discard, and a second copy beside
 * them would be two reviews of one app with one of them out of date.
 */
export function startChange(appId: string): StartResult {
  const at = disk();
  const can = changeable(appId, at);
  if (!can.ok) return can;
  const there = changeOf(appId);
  if (there) return { ok: true, draft: there };
  return { ok: true, draft: newChange(can.editing, can.editing.was, false) };
}

/**
 * For Undo (change.ts, `startUndo`): a working copy that is the design of
 * the version before, to be reviewed and approved like any other change.
 *
 * A field that version had and the app no longer has comes back under its
 * own id, with the values the rows still hold: it was the app's, which is
 * what no id arriving in a request can show. A thing or a choice that
 * comes back is new (design.ts keeps no old id for those), which is safe
 * because neither can have been taken out while anything held it.
 *
 * A field that belongs to a thing that comes back as new is new too. Held
 * to its old id, it was held to what it used to belong to as well
 * (`settledField`), and that is an id nothing has any more: the second
 * Undo of "add a thing and a field that belongs to it" was a review with
 * one refusal and nothing to approve. Its old values could only point at
 * rows that had to be gone before the first Undo was allowed.
 *
 * Refused when there is no version before, and when changes that are not
 * applied are in the way. A copy nobody has changed since it was opened is
 * not in the way and is replaced; one that is already this undo is handed
 * back, however many times it was saved: an undo copy that is edited stops
 * being one (`saveChange`), so the mark alone says it is still the undo.
 * Whether the undo would take away a thing that has a row or a waiting
 * form is the caller's to refuse before this is called: forms are not this
 * file's to count.
 */
export function startUndoChange(appId: string): StartResult {
  const at = disk();
  const can = changeable(appId, at);
  if (!can.ok) return can;
  const { app, was, pins, ever } = can.editing;
  const before = newestKept(app);
  if (!before) return { ok: false, code: "cannot", reason: `${app.manifest.name} has not been changed yet, so there is nothing to undo.` };
  const there = changeOf(appId);
  if (there) {
    const fresh = there.edits?.version === app.manifest.version;
    if (fresh && there.edits?.undo === true) return { ok: true, draft: there };
    const untouched = fresh && !there.resurrect && JSON.stringify(there.design) === JSON.stringify(was);
    if (!untouched) return { ok: false, code: "cannot", reason: `${app.manifest.name} has changes that are not applied yet. Apply or discard them first.` };
    discardDraft(there.id);
  }
  const resurrect: Record<string, string[]> = {};
  for (const thing of before.design.things) {
    const now = own(pins.things, thing.id)?.fields;
    if (!now) continue;
    const had = own(ever.fields, thing.id) ?? [];
    const back = thing.fields
      .filter((f) => !(f.type === "belongs_to" && !Object.hasOwn(pins.things, f.to ?? "")))
      .map((f) => f.id)
      .filter((id) => id !== "" && !Object.hasOwn(now, id) && had.includes(id));
    if (back.length > 0) resurrect[thing.id] = back;
  }
  return { ok: true, draft: newChange(can.editing, before.design, true, resurrect) };
}

/**
 * A new draft: empty, or from a design somebody already has. One that
 * arrives with things and no views is given the views a fresh design
 * starts with (design.ts, `defaultViews`), so the first thing the editor
 * shows is an app that opens to something.
 */
export function createDraft(input: { design?: unknown; description?: string } = {}): Draft {
  const at = disk();
  const made = tooLarge(input.design, DESIGN_MAX * 2) || tooMany(input.design) ? null : normalizeDesign(input.design, { takenAppIds: at.taken });
  let { design, notes } = made && !tooLarge(made.design) ? made : { design: emptyDesign(), notes: ["That was too large to be an app, so this starts empty."] };
  const raw = input.design !== null && typeof input.design === "object" ? (input.design as Record<string, unknown>) : {};
  if (design.things.length > 0 && !(Array.isArray(raw.views) && raw.views.length > 0)) {
    // Through normalize again, so what is stored is what normalize makes of
    // it and a read gives back the same design.
    design = normalizeDesign({ ...design, views: defaultViews(design) }, { takenAppIds: at.taken }).design;
  }
  const now = Date.now();
  const draft: Draft = {
    id: mint(),
    rev: 1,
    createdAt: now,
    updatedAt: now,
    description: typeof input.description === "string" ? input.description.trim().slice(0, DESCRIPTION_MAX) : "",
    by: "hand",
    design,
    notes: keptNotes(notes),
    edits: null,
  };
  write(draft);
  return draft;
}

export function getDraft(id: string): Draft | null {
  return read(id, disk());
}

export type SaveResult = { ok: true; draft: Draft } | { ok: false; code: "not_found" | "stale" | "invalid"; reason: string };

const STALE = "This draft was changed somewhere else after you opened it.";
/** The same of changes to an app, in the words change.ts and revise-app.ts
 *  say it: the person changing an app was never told there is a draft. */
const STALE_CHANGES = "These changes were edited somewhere else after you opened them.";

/** Said to anything that would draft a whole app over the working copy of
 *  one that has rows: every field the draft did not think of would be a
 *  field taken out. Said before a model is asked (author.ts, the routes)
 *  and again where its answer would be saved (`applyAuthored`). */
export const NOT_OVER_A_CHANGE = "These are changes to an app you already have, and a new draft would replace all of it. Describe the change instead.";

/**
 * `rev` is the revision the caller was looking at. A save from an older
 * one is refused: two windows, or an answer that arrived late.
 *
 * A save with no design in it is refused too. `normalizeDesign` never
 * refuses, and what it makes of nothing is an empty design: a request that
 * lost its body would otherwise replace everything the person had typed
 * with a blank app, at a new revision, and answer 200.
 */
export function saveDraft(id: string, rev: number, design: unknown): SaveResult {
  const at = disk();
  const draft = read(id, at);
  if (!draft) return { ok: false, code: "not_found", reason: "That draft is no longer there." };
  if (rev !== draft.rev) return { ok: false, code: "stale", reason: draft.edits ? STALE_CHANGES : STALE };
  if (design === null || typeof design !== "object" || Array.isArray(design)) {
    return { ok: false, code: "invalid", reason: "There was no design in that save, so the draft was left as it is." };
  }
  const large: SaveResult = { ok: false, code: "invalid", reason: "That is too large to be an app, so the draft was left as it is." };
  if (tooLarge(design, DESIGN_MAX * 2) || tooMany(design)) return large;
  if (draft.edits) return saveChange(draft, design, draft.resurrect ?? {}, at);
  // A draft's ids follow its labels (design.ts, `assign`): nothing is stored
  // under them yet. The working copy of a change to an app is the other
  // case, just above: there the ids the app has are kept.
  const whole = normalizeDesign(design, { takenAppIds: at.taken });
  if (tooLarge(whole.design)) return large;
  const next: Draft = { ...draft, rev: draft.rev + 1, updatedAt: Date.now(), design: whole.design, notes: underAuthor(draft.authorNotes ?? [], keptNotes(whole.notes)) };
  write(next);
  return { ok: true, draft: next };
}

/**
 * A save to the working copy of a change. A copy the app has moved on from
 * takes no more saves: whatever it was held to is not there.
 *
 * An undo copy that is saved as anything but itself stops being an undo.
 * The mark is what lets a thing leave the app and a field go back between
 * two others, and it is what heads the review "Undoing the last change"
 * and says afterwards that the app is as it was. Kept through an edit, it
 * let a save take out any empty thing, and said those two sentences of an
 * app that was at a new version nobody had seen before. So the copy is made
 * again as an ordinary change: a thing the undo took out is back with its
 * note, and the review is headed as any other. Saved back as it is, it
 * stays the undo, which is what makes Undo twice redo.
 */
function saveChange(draft: Draft, design: unknown, resurrect: Record<string, string[]>, at: Disk): SaveResult {
  const editing = draft.edits ? editingOf(draft.edits, at) : null;
  if (!draft.edits || !editing) return { ok: false, code: "stale", reason: draft.edits ? staleWhy(draft.edits) : STALE };
  let edits: Edits = draft.edits;
  let made = wholeChange(design, editing, { resurrect, undo: edits.undo === true });
  if (edits.undo === true && JSON.stringify(made.design) !== JSON.stringify(draft.design)) {
    edits = { app: edits.app, version: edits.version };
    made = wholeChange(design, editing, { resurrect, undo: false });
  }
  if (tooLarge(made.design)) return { ok: false, code: "invalid", reason: "That is too large to be an app, so the changes were left as they are." };
  const { resurrect: _before, ...kept } = draft;
  const next: Draft = {
    ...kept,
    edits,
    rev: draft.rev + 1,
    updatedAt: Date.now(),
    design: made.design,
    notes: keptNotes(made.notes),
    ...(Object.keys(made.resurrect).length > 0 ? { resurrect: made.resurrect } : {}),
  };
  write(next);
  return { ok: true, draft: next };
}

/**
 * Put back a field that was taken out of a thing, with the values its rows
 * still hold: the definition it had (the newest kept version that has it),
 * under the id it had, after the fields the thing has now. One of the
 * app's own that this copy took out comes back the same way, as the app
 * has it and in the place it has there.
 *
 * It only changes the working copy. The review shows it like any other
 * change, with how many rows get theirs back, and nothing is back until
 * that is approved.
 *
 * Refused when a field the thing has now goes by its name: two fields of
 * one name is an app that will not load, and which of them a sentence means
 * could not be told. And when what it pointed at is gone, where it would
 * come back pointing at nothing.
 */
export function putBackField(draftId: string, rev: number, thing: string, fieldId: string): SaveResult {
  const at = disk();
  const draft = read(draftId, at);
  if (!draft) return { ok: false, code: "not_found", reason: "Those changes are no longer there." };
  if (!draft.edits) return { ok: false, code: "invalid", reason: "This is an app still being made: nothing has been taken out of it that could be put back." };
  if (rev !== draft.rev) return { ok: false, code: "stale", reason: STALE_CHANGES };
  const editing = editingOf(draft.edits, at);
  if (!editing) return { ok: false, code: "stale", reason: staleWhy(draft.edits) };
  const refuse = (reason: string): SaveResult => ({ ok: false, code: "invalid", reason });

  const into = draft.design.things.find((t) => t.id === thing);
  // Taken out by an earlier change, or the app's own and taken out in this
  // copy. The second needs no leave to come back under its id: the app
  // still has it, so it is pinned (design.ts) and goes to its own place.
  const before = removedFields(editing.app).find((r) => r.thing === thing && r.field.id === fieldId);
  const gone = before ?? leftOut(draft.design, editing).find((r) => r.thing === thing && r.field.id === fieldId);
  if (!into || !gone) return refuse("That field is not one that can be put back.");
  const label = gone.label || "That field";
  if (into.fields.some((f) => f.id === fieldId)) return refuse(`${label} is already back.`);
  const said = gone.label.trim().toLowerCase();
  if (said && into.fields.some((f) => f.label.trim().toLowerCase() === said)) {
    return refuse(`${cap(into.plural)} already have a field called ${gone.label}. Give that one another name first, then put this one back.`);
  }
  if (gone.field.type === "belongs_to" && !draft.design.things.some((t) => t.id !== "" && t.id === gone.field.to)) {
    return refuse(`${label} cannot be put back: what it belonged to is no longer in the app.`);
  }
  if (gone.field.type === "person" && gone.field.fromContacts === true && !at.installed.some((a) => a.module === "contacts")) {
    return refuse(`${label} cannot be put back yet: it is a person from your Contacts, and Contacts is not added.`);
  }

  const design = {
    ...draft.design,
    things: draft.design.things.map((t) => (t === into ? { ...t, fields: [...t.fields, { ...gone.field, options: gone.field.options?.map((o) => ({ ...o })) }] } : t)),
  };
  const resurrect = before ? { ...(draft.resurrect ?? {}), [thing]: [...new Set([...(own(draft.resurrect, thing) ?? []), fieldId])] } : (draft.resurrect ?? {});
  const saved = saveChange(draft, design, resurrect, at);
  // Held to what was asked: back under its own id, or not at all.
  if (saved.ok && !saved.draft.design.things.find((t) => t.id === thing)?.fields.some((f) => f.id === fieldId)) {
    write(draft);
    return refuse(`${label} could not be put back.`);
  }
  return saved;
}

/**
 * A model's design put on a draft: the design, who wrote it, what it was
 * asked, and the notes its reading left. Same refusals as saveDraft.
 *
 * It names a revision for saveDraft's reason, and here the late answer is
 * the common case: a model takes seconds and the editor is not locked
 * while it writes. Whoever calls this (author.ts) holds an answer for a
 * draft that moved and asks the person before it goes over their typing.
 *
 * The design is made whole again here whoever made it, so what is stored
 * is what a read gives back, and the app's id is held against what is
 * taken today.
 */
export function applyAuthored(id: string, rev: number, input: { design: Design; by: string; description: string; notes: string[]; does?: Does | null }): SaveResult {
  const at = disk();
  const draft = read(id, at);
  if (!draft) return { ok: false, code: "not_found", reason: "That draft is no longer there." };
  if (rev !== draft.rev) return { ok: false, code: "stale", reason: STALE };
  // A drafted app is a whole design written from a description. Put over
  // the working copy of an app that has rows, every field it did not think
  // of would be one taken out. A change is described through revise-app.ts,
  // which names what to change and leaves the rest.
  if (draft.edits) return { ok: false, code: "invalid", reason: NOT_OVER_A_CHANGE };
  const design: unknown = input.design;
  if (design === null || typeof design !== "object" || Array.isArray(design)) {
    return { ok: false, code: "invalid", reason: "There was nothing in that answer to draft from, so the draft was left as it is." };
  }
  const large: SaveResult = { ok: false, code: "invalid", reason: "That is too large to be an app, so the draft was left as it is." };
  if (tooLarge(design, DESIGN_MAX * 2) || tooMany(design)) return large;
  const whole = normalizeDesign(design, { takenAppIds: at.taken });
  if (tooLarge(whole.design)) return large;
  const authored = heldNotes(input.notes);
  // The notes of the model before go with its design.
  // What it does goes with the answer when the answer says: a draft of
  // something that happens replaces the one before, and a draft of records
  // alone leaves what the person set up by hand.
  const { authorNotes: _replaced, does: wasDoing, ...kept } = draft;
  const doing = input.does === undefined ? wasDoing : keptDoes(input.does);
  const next: Draft = {
    ...kept,
    ...(doing ? { does: doing } : {}),
    rev: draft.rev + 1,
    updatedAt: Date.now(),
    description: keptDescription(input.description),
    by: (typeof input.by === "string" ? input.by.trim().slice(0, 40) : "") || "hand",
    design: whole.design,
    notes: underAuthor(authored, keptNotes(whole.notes)),
    ...(authored.length > 0 ? { authorNotes: authored } : {}),
  };
  write(next);
  return { ok: true, draft: next };
}

/**
 * What the person typed to describe the app, kept as it is typed. Until
 * this, the text lived only in the editor's box until a model's answer was
 * applied: leaving, a draft that failed, and reopening while one was being
 * written or waited to be used all came back to an empty box.
 *
 * It names no revision and moves none. The revision is what a save of the
 * design and a model's answer are held to, and the text in the box is in
 * neither: a key typed there while a model writes must not make its answer
 * late, and must not refuse the next save of what is below.
 *
 * Kept as applyAuthored keeps it, cut where the box and the model's prompt
 * cut it. Refused for the working copy of an app: an app that exists keeps
 * its description, and a change to it is described somewhere else.
 */
export function saveDescription(id: string, text: string): { ok: true } | { ok: false; code: "not_found" | "invalid"; reason: string } {
  const draft = read(id, disk());
  if (!draft) return { ok: false, code: "not_found", reason: "That draft is no longer there." };
  if (draft.edits) return { ok: false, code: "invalid", reason: "These are changes to an app you already have, and it keeps the description it has." };
  const description = keptDescription(text, DESCRIBED_MAX);
  // Nothing new is nothing to write: the list is in order of last change,
  // and a box that was only looked at is not one.
  if (description !== draft.description) write({ ...draft, description, updatedAt: Date.now() });
  return { ok: true };
}

/**
 * What the app does, saved as it is typed, or taken away with null. Like the
 * description it names no revision and moves none: it is not part of the
 * design, and a save of the design that was on its way must not be refused
 * for a schedule picked meanwhile.
 */
export function saveDoes(id: string, value: unknown): { ok: true; does: Does | null } | { ok: false; code: "not_found" | "invalid"; reason: string } {
  const draft = read(id, disk());
  if (!draft) return { ok: false, code: "not_found", reason: "That draft is no longer there." };
  if (draft.edits) return { ok: false, code: "invalid", reason: "What an app does is changed under Automations once the app is added." };
  const does = keptDoes(value);
  const { does: _was, ...rest } = draft;
  if (JSON.stringify(does) !== JSON.stringify(draft.does ?? null)) write({ ...rest, ...(does ? { does } : {}), updatedAt: Date.now() });
  return { ok: true, does };
}

export function discardDraft(id: string): boolean {
  if (!DRAFT_ID.test(id) || !isFolder(draftDir(id))) return false;
  rmSync(draftDir(id), { recursive: true, force: true });
  return true;
}

/* ──────────────────────────────────────────────── what stops an Add ── */

/** One thing a design is missing, and the checker's lines it stands in for. */
interface Said {
  issue: Issue;
  /** Paths of the compiled manifest this is the plain account of. */
  exact: string[];
  /** The same, with everything under them. */
  under?: string[];
}

/**
 * What a half-made design is missing, in the editor's own words.
 *
 * The checker (check.ts) reads the compiled manifest, and a design with a
 * blank in it compiles to a manifest the schema refuses in the schema's
 * words: an app with no name yet is `id: String must contain at least 1
 * character(s)`, twice, to a person who typed no id and never will. Every
 * blank a design can have is said here instead, with the path the checker
 * would have used so the editor points at the same place, and the checker's
 * own line for it is left out (`exact`, `under`).
 *
 * The three that are no fault in a manifest are here too, because they
 * are a fault in an app somebody means to use: nothing kept, a thing with
 * no field, and no example. An agent with no example in the router's
 * prompt is unreachable for anything ambiguous (CLAUDE.md), and an app is
 * reached the same way.
 */
function blanks(design: Design): Said[] {
  const out: Said[] = [];
  const say = (path: string, message: string, exact: string[] = [], under: string[] = []): void => {
    out.push({ issue: { path, message }, exact, under });
  };

  // The id is made from the name, so no name is no id.
  if (!design.name) say("name", "Give the app a name.", ["name", "id"]);

  if (design.things.length === 0) say("collections", "Say what the app keeps: add at least one kind of thing.");
  if (design.things.length > APP_CAPS.collections) {
    say("collections", `An app keeps ${APP_CAPS.collections} kinds of thing at most, and this has ${design.things.length}.`, ["collections"]);
  }

  design.things.forEach((thing, i) => {
    const at = `collections.${thing.id || i}`;
    const one = thing.singular || "one of these";
    const nouns = [`${at}.id`, `${at}.label`, `${at}.singular`, `${at}.plural`];
    if (!thing.singular && !thing.plural) say(at, "Something the app keeps has no name yet: say what one is called, and what many are called.", nouns);
    else if (!thing.singular) say(`${at}.singular`, `Say what one of the ${thing.plural} is called.`, nouns);
    else if (!thing.plural) say(`${at}.plural`, `Say what more than one ${thing.singular} is called.`, nouns);

    if (thing.fields.length === 0) say(`${at}.fields`, `There is nothing to fill in for ${one} yet: add at least one field.`);
    if (thing.fields.length > APP_CAPS.fields) {
      say(`${at}.fields`, `There are ${thing.fields.length} fields for ${one}, and ${APP_CAPS.fields} is the most.`, [`${at}.fields`]);
    }

    thing.fields.forEach((field, k) => {
      const fieldAt = `${at}.fields.${field.id || k}`;
      if (!field.label) {
        say(`${fieldAt}.label`, "A field has no name yet.", [`${fieldAt}.id`, `${fieldAt}.label`]);
      }
      const name = field.label ? quoted(field.label) : "A field";
      if (field.type === "belongs_to" && !field.to) say(`${fieldAt}.collection`, `Choose what ${field.label ? quoted(field.label) : "the field"} belongs to.`, [`${fieldAt}.collection`]);
      if (field.type !== "choice" && field.type !== "choices") return;
      const options = field.options ?? [];
      if (options.length === 0) say(`${fieldAt}.options`, `${name} needs at least one choice to pick from.`, [`${fieldAt}.options`]);
      // The whole app's check says this one as "At most 12 options.", at the field.
      if (options.length > APP_CAPS.options) say(`${fieldAt}.options`, `${name} has ${options.length} choices, and ${APP_CAPS.options} is the most.`, [fieldAt]);
      const empty = options.flatMap((o, n) => (o.label ? [] : [`${fieldAt}.options.${o.value || n}`]));
      // An option with no text and an old value is a choice the schema
      // accepts and a form shows as a blank line.
      if (empty.length > 0) say(`${fieldAt}.options`, `${name} has a choice with nothing written in it.`, empty, empty);
    });
  });

  if (design.views.length > APP_CAPS.views) {
    const over = design.views.length - APP_CAPS.views;
    say("views", `An app has ${APP_CAPS.views} views at most, and ${design.views.length} are ticked. Untick ${over}.`, ["views"]);
  }

  if (!design.example) say("example", "Say one thing you would ask this app: it is how Enio learns to send such a message to it.");
  // Four characters is the schema's floor, and nothing that short is a request.
  else if (design.example.length < 4) say("example", "That example is too short to be something you would ask. Write it the way you would say it.", ["example"]);

  return out;
}

/** Everything that stops this design being an app, apart from a folder
 *  being in its place, which is Add's own refusal. */
function issuesOf(design: Design, compiled: Compiled, at: Disk, existingId: string | null = null): Issue[] {
  const said = blanks(design);
  const exact = new Set(said.flatMap((s) => s.exact));
  const under = said.flatMap((s) => s.under ?? []);
  const checked = checkManifest(compiled.manifest, compiled.guide, { installed: at.installed, shipped: at.shipped, existingId });
  const rest = checked.issues.filter((i) => !exact.has(i.path) && !under.some((u) => i.path.startsWith(`${u}.`)));
  const all = [...said.map((s) => s.issue), ...rest];
  return all.filter((issue, n) => all.findIndex((other) => other.path === issue.path && other.message === issue.message) === n);
}

/** A folder where the app would go that is no app Enio has loaded: one
 *  that was copied in and refused, or anything else left there. */
function inTheWay(design: Design, at: Disk): Issue | null {
  if (!APP_ID.test(design.id) || at.installed.some((a) => a.id === design.id)) return null;
  if (!somethingAt(join(appsDir(), design.id))) return null;
  return {
    path: "id",
    message: `There is already something called "${design.id}" in your apps folder that is not an app Enio could read, and this app would go in its place. Give the app another name, or move that away.`,
  };
}

/** The same for a shared app this one brings along: Add adds it first, to
 *  the folder of its own id, and refuses when something is there. Said in
 *  the editor so that "nothing stops this" is not followed by a refusal. */
function bringsInTheWay(brings: Array<{ id: string; name: string }>, at: Disk): Issue[] {
  return brings.flatMap((shared) => {
    if (!APP_ID.test(shared.id) || at.installed.some((a) => a.id === shared.id) || !somethingAt(join(appsDir(), shared.id))) return [];
    return [
      {
        path: `uses.${shared.id}`,
        message: `There is already something called "${shared.id}" in your apps folder that is not an app Enio could read, and ${shared.name} would go in its place. This app uses ${shared.name}, so move that away first.`,
      },
    ];
  });
}

/** Whose word each word of an added app is. No prototype under it: a
 *  thing called "constructor" is a word like any other. */
function wordOwners(installed: AppManifest[]): Record<string, string> {
  const owners: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const app of installed) for (const word of app.words) owners[word] ??= app.name;
  return owners;
}

function seen(draft: Draft, at: Disk): { compiled: Compiled; issues: Issue[]; brings: Array<{ id: string; name: string }> } {
  const compiled = compileDesign(draft.design, { wordOwners: wordOwners(at.installed) });
  // A shared app the design uses that is neither added nor shipped brings
  // nothing: the checker says it cannot be used at all.
  const brings = compiled.uses.flatMap((module) => {
    if (at.installed.some((a) => a.module === module)) return [];
    const comes = at.shipped.find((a) => a.module === module);
    return comes ? [{ id: comes.id, name: comes.name }] : [];
  });
  const issues = issuesOf(draft.design, compiled, at);
  // An app that does something and keeps nothing is an app: it has no rows
  // to be asked about, so neither a thing nor a way of asking is missing.
  const only = Boolean(draft.does) && draft.design.things.length === 0;
  return { compiled, issues: only ? issues.filter((i) => i.path !== "collections" && i.path !== "example") : issues, brings };
}

/** The draft as the editor shows it: the app it would be, and everything
 *  that is worked out from the design and from what is on this computer. */
export function viewDraft(draft: Draft): DraftView {
  const at = disk();
  if (draft.edits) return viewChange(draft, draft.edits, at);
  const { compiled, issues, brings } = seen(draft, at);
  const own = inTheWay(draft.design, at);
  const blocked = [...(own ? [own] : []), ...bringsInTheWay(brings, at)];
  return {
    id: draft.id,
    rev: draft.rev,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
    description: draft.description,
    by: draft.by,
    design: draft.design,
    compiled: { manifest: compiled.manifest, guide: compiled.guide },
    issues: [...issues, ...blocked],
    flags: compiled.flags,
    notes: draft.notes,
    offers: offeredViews(draft.design),
    brings,
    choices: { icons: APP_ICONS, types: DESIGN_TYPES.map((id) => ({ id, label: DESIGN_TYPE_LABELS[id] })), caps: APP_CAPS },
    ...(draft.does ? { does: draft.does } : {}),
  };
}

/**
 * The working copy of a change, as the editor shows it.
 *
 * Checked as the app it already is: its own id is not "taken", its own
 * words are not somebody else's, and its folder is not in the way of
 * itself. What stops the review is listed the way it is for an app being
 * made. Whether the change may be made to an app that has rows is not asked
 * here: that is the comparison with the app as it is, in change.ts, and it
 * is asked again at the press.
 *
 * A shared app the change would need and that is not added is an issue
 * here, where for a new app it is something Add brings along. Approving a
 * change writes three files of one app and adds nothing.
 */
function viewChange(draft: Draft, edits: Edits, at: Disk): DraftView {
  const editing = editingOf(edits, at);
  const compiled = compileDesign(draft.design, { wordOwners: wordOwners(at.installed.filter((a) => a.id !== edits.app)) });
  const view: DraftView = {
    id: draft.id,
    rev: draft.rev,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
    description: draft.description,
    by: draft.by,
    design: draft.design,
    compiled: { manifest: compiled.manifest, guide: compiled.guide },
    issues: [],
    flags: compiled.flags,
    notes: draft.notes,
    offers: offeredViews(draft.design),
    brings: [],
    choices: { icons: APP_ICONS, types: DESIGN_TYPES.map((id) => ({ id, label: DESIGN_TYPE_LABELS[id] })), caps: APP_CAPS },
    edits,
    removed: [],
    locked: true,
    existing: {},
  };
  if (!editing) return { ...view, issues: [{ path: "edits", message: staleWhy(edits) }], flags: [], stale: true };

  const missing = compiled.uses.flatMap((module) => {
    if (at.installed.some((a) => a.module === module)) return [];
    // One that does not ship either is the checker's to say.
    const comes = at.shipped.find((a) => a.module === module);
    return comes ? [{ path: `uses.${module}`, message: `This would use ${comes.name}, which is not added. Add ${comes.name} first, then make this change.` }] : [];
  });
  const existing: Record<string, string[]> = {};
  for (const thing of draft.design.things) {
    const now = own(editing.pins.things, thing.id)?.fields;
    if (!now) continue;
    const back = own(draft.resurrect, thing.id) ?? [];
    existing[thing.id] = thing.fields.map((f) => f.id).filter((id) => Object.hasOwn(now, id) || back.includes(id));
  }
  const has = (thing: string, field: string): boolean => draft.design.things.some((t) => t.id === thing && t.fields.some((f) => f.id === field));
  return {
    ...view,
    issues: [...issuesOf(draft.design, compiled, at, edits.app), ...missing],
    removed: [...removedFields(editing.app).filter((r) => !has(r.thing, r.field.id)), ...leftOut(draft.design, editing)],
    existing,
  };
}

/** The app's own fields that a working copy leaves out, each as the app
 *  has it and with how many rows hold something under it. A thing the copy
 *  lacks altogether (an undo of the change that added it) is not gone
 *  through field by field. */
function leftOut(design: Design, editing: Editing): Array<RemovedField & { pending: true }> {
  return editing.was.things.flatMap((old) => {
    const now = design.things.find((t) => t.id === old.id);
    const gone = now ? old.fields.filter((f) => f.id !== "" && !now.fields.some((g) => g.id === f.id)) : [];
    if (gone.length === 0) return [];
    const held = heldKeys(editing.app, old.id);
    return gone.map((field) => ({ thing: old.id, field, label: field.label, rows: own(held, field.id) ?? 0, pending: true as const }));
  });
}

/* ──────────────────────────────────────────────────────────────── add ── */

export type AddResult =
  | { ok: true; appId: string; added: string[] }
  | { ok: false; code: "not_found" | "stale" | "invalid" | "taken" | "failed"; reason: string; issues?: Issue[] };

/**
 * Move a folder to where the app of this id lives, and check it as LOADED,
 * not as moved: what is there is what the next turn will read. A folder
 * the loader refuses goes back where it came from, so nothing refused is
 * ever left among the apps, and the loader's own reason is the answer.
 * `refused` says the folder was whole and the loader would not have it.
 */
function moveIn(from: string, id: string): { ok: true } | { ok: false; refused: boolean; why: string } {
  const target = join(appsDir(), id);
  try {
    renameSync(from, target);
  } catch (err) {
    // What the system said names two folders on this computer. It is for
    // the log; the caller says what did not happen, and `why` is only ever
    // the loader's reason.
    console.error(`[apps] ${id} could not be moved into place: ${(err as Error).message}`);
    return { ok: false, refused: false, why: "" };
  }
  forgetLoadedApps();
  if (appById(id)) return { ok: true };
  const why = loadApps().problems.find((p) => p.path === target)?.reason ?? "it did not load";
  renameSync(target, from);
  forgetLoadedApps();
  return { ok: false, refused: true, why };
}

/**
 * Make the draft an app.
 *
 * Checked as a value first, with everything the editor showed: what stops
 * Add here is what the editor listed, worked out again because an app may
 * have been added since. Then the app is written inside the draft's own
 * folder, a shared app it uses and that is not added is added (through
 * `installApp`, whose failure is the result), and the folder is moved into
 * place in one rename. The order is for what a failure leaves behind:
 * nothing is added until the app's own files were written, and no half of
 * an app is ever where the loader looks.
 *
 * `added` is the shared apps brought first, then the app.
 */
export function addDraft(id: string, rev: number): AddResult {
  const at = disk();
  const draft = read(id, at);
  if (!draft) return { ok: false, code: "not_found", reason: "That draft is no longer there." };
  // Before anything else, whatever revision was named: changes to an app
  // are applied through their review (change.ts), never added as an app.
  if (draft.edits) return { ok: false, code: "invalid", reason: "These are changes to an app you already have, not a new app. Review and apply them instead." };
  if (rev !== draft.rev) return { ok: false, code: "stale", reason: STALE };

  const { compiled, issues, brings } = seen(draft, at);
  if (issues.length > 0) {
    return { ok: false, code: "invalid", reason: issues.length === 1 ? issues[0]!.message : `${issues.length} things need fixing before this can be an app.`, issues };
  }
  const appId = draft.design.id;
  // The checker held the id to a slug; this is the line a path is built on.
  if (!APP_ID.test(appId)) return { ok: false, code: "invalid", reason: "The app has no name it can be kept under." };
  const target = join(appsDir(), appId);
  // Said as the editor says it before the press (`inTheWay`): by the name
  // it has in the apps folder, which is enough to find it and move it.
  // Where that folder is on this computer is not for a sentence.
  const inPlace = `There is already something called "${appId}" in your apps folder; it was left as it is. Give the app another name, or move that away.`;
  if (somethingAt(target)) return { ok: false, code: "taken", reason: inPlace };

  // Whatever an Add that died half way left here is only what a design
  // compiles to, and is written again.
  const staged = join(draftDir(draft.id), "app");
  const unstage = (): void => rmSync(staged, { recursive: true, force: true });
  try {
    unstage();
    mkdirSync(staged);
    const written = pretty(compiled.manifest);
    writeFileSync(join(staged, "app.json"), written);
    writeFileSync(join(staged, "SKILL.md"), compiled.skill);
    // The design goes with the app: it is what a later change to the app is
    // made to, and the manifest cannot be turned back into it. Stamped with
    // the app.json beside it, so an Enio that compiles otherwise can tell
    // this pair from one somebody edited (versions.ts, `madeStamp`).
    writeFileSync(join(staged, "design.json"), pretty({ ...draft.design, made: madeStamp(draft.design, written) }));
  } catch (err) {
    // What the system said names a folder on this computer: for the log.
    console.error(`[apps] the app of draft ${draft.id} could not be written: ${(err as Error).message}`);
    try {
      unstage();
    } catch {
      // Whatever is left is written over by the next Add.
    }
    return { ok: false, code: "failed", reason: "The app could not be written. The draft is as it was." };
  }

  const added: string[] = [];
  const kept = (): string => (added.length > 0 ? ` ${added.map((a) => appById(a)?.manifest.name ?? a).join(" and ")} was added and is still there.` : "");
  for (const shared of brings) {
    const done = installApp(shared.id);
    if (!done.ok) {
      unstage();
      return { ok: false, code: "failed", reason: `${done.reason}${kept()}` };
    }
    added.push(...done.added);
  }

  // Looked at again at the last moment: renaming a folder onto an empty
  // one replaces it and says nothing.
  if (somethingAt(target)) {
    unstage();
    return { ok: false, code: "taken", reason: `${inPlace}${kept()}` };
  }
  const moved = moveIn(staged, appId);
  if (!moved.ok) {
    // A folder the loader refused is kept in the draft, where it can be
    // read for why; the next Add writes it again.
    if (!moved.refused) unstage();
    const what = moved.refused ? `The app was written and then refused: ${moved.why}` : "The app could not be put in place";
    return { ok: false, code: "failed", reason: `${what}. Nothing was added of it, and the draft is as it was.${kept()}` };
  }
  try {
    rmSync(draftDir(draft.id), { recursive: true, force: true });
  } catch {
    // The app is added, and that is the answer. A draft that would not go
    // stays among the unfinished ones, where it can be discarded.
  }
  return { ok: true, appId, added: [...added, appId] };
}

/* ─────────────────────────────────────────────────────────── removed ── */

export interface RemovedApp {
  /** The folder's name under `.removed`: what a put-back names. */
  key: string;
  id: string;
  name: string;
  removedAt: string;
}

interface Kept {
  app: RemovedApp;
  dir: string;
  uses: string[];
}

function readRemoved(key: string): Kept | null {
  if (!REMOVED_KEY.test(key)) return null;
  const dir = join(removedDir(), key);
  // A link is followed here, where a draft's is not. The loader follows
  // one (an app kept on another drive, with a link among the apps), so
  // removing such an app moves the link in here, and one that was not read
  // could never be put back. The key matched its pattern, so this is an
  // entry directly under `.removed`, and putting it back only renames it.
  try {
    if (!statSync(dir).isDirectory()) return null;
  } catch {
    return null;
  }
  const id = key.slice(0, key.indexOf("-"));
  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dir, "app.json"), "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    raw = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  // The folder is put back under the id its app.json says, and the loader
  // refuses a folder that is not named for its app: the two have to agree
  // here or putting it back could only fail.
  if (raw.id !== id || !APP_ID.test(id) || typeof raw.name !== "string" || !raw.name.trim()) return null;
  // removeApp writes the time with its colons and its dot made dashes.
  const stamp = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(key.slice(id.length + 1));
  let removedAt = stamp ? `${stamp[1]}T${stamp[2]}:${stamp[3]}:${stamp[4]}.${stamp[5]}Z` : "";
  if (!removedAt || Number.isNaN(Date.parse(removedAt))) {
    try {
      removedAt = statSync(dir).mtime.toISOString();
    } catch {
      return null;
    }
  }
  const uses = (Array.isArray(raw.uses) ? raw.uses : []).flatMap((u) => {
    const module: unknown = u !== null && typeof u === "object" ? (u as Record<string, unknown>).module : null;
    return typeof module === "string" ? [module] : [];
  });
  return { app: { key, id, name: raw.name.trim().slice(0, 80), removedAt }, dir, uses };
}

/** What was removed and kept, newest first: the folders under `.removed`
 *  that still hold an app.json that reads. The same app removed twice is
 *  there twice, each with the rows it had then. */
export function removedApps(): RemovedApp[] {
  let folders: string[];
  try {
    folders = readdirSync(removedDir());
  } catch {
    return [];
  }
  return folders
    .flatMap((folder) => readRemoved(folder)?.app ?? [])
    .sort((a, b) => b.removedAt.localeCompare(a.removedAt) || a.key.localeCompare(b.key));
}

/**
 * Delete a folder kept under `.removed`, for good. Deleting an app is for
 * good now and leaves nothing here; this is for what was removed while
 * removing still kept the folder, and for a delete that could not finish.
 * Answers where the folder was, so that what it owned can be read first.
 */
export function removedDirOf(key: string): string | null {
  return readRemoved(key)?.dir ?? null;
}
export function deleteRemoved(key: string): { ok: true; app: RemovedApp } | { ok: false; reason: string } {
  const kept = readRemoved(key);
  if (!kept) return { ok: false, reason: "That removed app is no longer there." };
  // A link among the removed (an app kept on another drive) is unlinked,
  // and what it points at is left: rmSync does not follow one.
  rmSync(kept.dir, { recursive: true, force: true });
  return { ok: true, app: kept.app };
}

/**
 * Move a removed app back, rows and all. Refused when an app or a folder
 * of that id is there (neither is written over), when an app there goes by
 * the same name, and when a shared app it
 * uses is not added: that one is put back or added first, by the person,
 * because bringing back somebody's Contacts from a week ago to satisfy
 * another app is not a thing to do unasked. Checked as loaded, and moved
 * back under `.removed` when the loader refuses it.
 */
export function putBack(key: string): { ok: true; appId: string } | { ok: false; reason: string } {
  const kept = readRemoved(key);
  if (!kept) return { ok: false, reason: "That removed app is no longer there." };
  const { id, name } = kept.app;
  const here = appById(id);
  if (here) return { ok: false, reason: `There is already an app with ${name}'s place, ${here.manifest.name}. Remove that one first to put this one back.` };
  // Its name is held against the apps that are there, as a new app's is
  // (nameIssues in check.ts). "Follow ups" was removed, "Followups" made,
  // and the first put back beside it: two ids, and one name as a message
  // says it, so the question of which app has a button that asks it again.
  const namesake = installedApps().find((a) => sameAppName(a.manifest.name, name));
  if (namesake) return { ok: false, reason: `You already have an app called ${namesake.manifest.name}, and a message could not say which of the two it meant. Remove that one first to put this one back.` };
  const target = join(appsDir(), id);
  if (somethingAt(target)) return { ok: false, reason: `There is already something called "${id}" in your apps folder; it was left as it is, and ${name} was not put back.` };
  const missing = kept.uses.filter((module) => !appById(module));
  if (missing.length > 0) {
    const shipped = shippedManifests();
    const names = missing.map((module) => shipped.find((a) => a.module === module)?.name ?? module);
    return { ok: false, reason: `${name} uses ${names.join(" and ")}, which ${names.length > 1 ? "are" : "is"} not added. Add ${names.length > 1 ? "those" : "that"} first.` };
  }
  const moved = moveIn(kept.dir, id);
  if (!moved.ok) return { ok: false, reason: `${name} ${moved.refused ? `was put back and then refused: ${moved.why}` : "could not be put back"}. It is kept where it was.` };
  return { ok: true, appId: id };
}
