import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { compileDesign, normalizeDesign, type Design, type DesignField, type EverHeld, type Pins } from "./design.js";
import { shippedManifests, type InstalledApp } from "./manifest.js";
import { heldKeys, heldOptions } from "./records.js";
import { APP_CAPS, AppManifest } from "./schema/app.js";

/**
 * What an app has been, for changing what it is.
 *
 * An app that has rows cannot be changed like a draft. Its rows are stored
 * under the ids its fields have, so an id that moved is a column of values
 * nobody can see, and an id handed out twice is one field showing another's
 * values as its own. Everything a change needs to know to avoid both is
 * read here, off three places and nowhere else:
 *
 *   the app as it is       app.json, and the design.json it was compiled from
 *   the versions kept      <app>/.versions/<n>/{app.json,SKILL.md,design.json},
 *                          one folder for each version the app has been,
 *                          filed whole before a change is written (change.ts)
 *   the rows               the keys they hold values under, counted raw
 *
 * Nothing here writes. A kept version is never pruned: it is where a field
 * that was taken out gets its definition back from, and where an old form
 * in a conversation is read by the label its field had that day.
 *
 * Only an app that is still what its design.json compiles to can be changed
 * here (`cannotChange`). There is no way back from a manifest to a design,
 * so for the apps that ship, and for an app.json somebody edited, compiling
 * again would quietly drop whatever the design cannot say.
 */

export type { EverHeld, Pins } from "./design.js";

/** Kept versions of an app: <app.dir>/.versions/<n>/{app.json,SKILL.md,design.json}. Never pruned. */
export interface KeptVersion {
  n: number;
  manifest: AppManifest;
  design: Design;
  /** SKILL.md as it was, whole; "" when that version had none. */
  skill: string;
}

/** Fields no longer in a collection that rows still hold values under, with
 *  the definition they had (from the newest kept version that has them). */
export interface RemovedField {
  thing: string;
  field: DesignField;
  label: string;
  rows: number;
}

const versionsDir = (app: InstalledApp): string => join(app.dir, ".versions");
/** A version's folder is its number and nothing else: a folder half filed
 *  under another name (change.ts files into one, then renames) is not one. */
const NUMBER = /^(0|[1-9][0-9]{0,8})$/;
/** Far more than three files of an app hold. Past it the folder is not one
 *  this wrote, and it is skipped before anything is parsed. */
const FILE_MAX = 1_000_000;

const record = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** A table's own entry: a thing or a field may be called "constructor". */
const own = <T>(table: Record<string, T>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

function readText(file: string): string | null {
  try {
    if (statSync(file).size > FILE_MAX) return null;
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * A design.json as it is read off the disk, or null. Held to what an app
 * may hold before it is made whole: making a design whole works its views
 * out pair by pair (drafts.ts, COUNT_MAX), and a design that compiled to an
 * app was never past the app's own caps.
 */
function readDesign(file: string): Record<string, unknown> | null {
  const text = readText(file);
  if (text === null) return null;
  try {
    const raw = record(JSON.parse(text));
    if (!raw) return null;
    const things = list(raw.things);
    if (things.length > APP_CAPS.collections || things.some((thing) => list(record(thing)?.fields).length > APP_CAPS.fields)) return null;
    // Views and words are cut or flagged at compile, not refused, so a
    // design may hold more of them than its app; these are drafts.ts's limits.
    if (list(raw.views).length > 200 || list(raw.words).length > 200) return null;
    return raw;
  } catch {
    return null;
  }
}

/** The ids a manifest has: its own, each collection's, each field's, and
 *  each choice's value. */
function pinsFrom(manifest: AppManifest): Pins {
  const things: Pins["things"] = {};
  for (const collection of manifest.collections) {
    const fields: Record<string, { options: string[] }> = {};
    for (const field of collection.fields) {
      fields[field.id] = { options: field.type === "select" || field.type === "multiSelect" ? field.options.map((o) => o.value) : [] };
    }
    things[collection.id] = { fields };
  }
  return { app: manifest.id, things };
}

function readKept(app: InstalledApp, folder: string): KeptVersion | null {
  if (!NUMBER.test(folder)) return null;
  const dir = join(versionsDir(app), folder);
  try {
    // A link is not followed: what it points at was never this app's.
    if (!lstatSync(dir).isDirectory()) return null;
    const text = readText(join(dir, "app.json"));
    const raw = readDesign(join(dir, "design.json"));
    if (text === null || raw === null) return null;
    const parsed = AppManifest.safeParse(JSON.parse(text));
    // Another app's version, copied in, says nothing about this one's ids.
    if (!parsed.success || parsed.data.id !== app.id) return null;
    // Read with the ids that version had, so each of its things and fields
    // is still under the id its rows were written under.
    const design = normalizeDesign(raw, { pins: pinsFrom(parsed.data) }).design;
    return { n: Number(folder), manifest: parsed.data, design, skill: readText(join(dir, "SKILL.md")) ?? "" };
  } catch {
    return null;
  }
}

/** The numbers there are folders for, lowest first. */
function keptNumbers(app: InstalledApp): number[] {
  try {
    return readdirSync(versionsDir(app))
      .filter((folder) => NUMBER.test(folder))
      .map(Number)
      .sort((a, b) => a - b);
  } catch {
    return [];
  }
}

/** Oldest first. A folder that does not read is skipped: what it held is
 *  not known, and that must not be what stops the app being opened. */
export function keptVersions(app: InstalledApp): KeptVersion[] {
  return keptNumbers(app).flatMap((n) => readKept(app, String(n)) ?? []);
}

/** The version before this one, which is what Undo goes back to. */
export function newestKept(app: InstalledApp): KeptVersion | null {
  for (const n of keptNumbers(app).reverse()) {
    const kept = readKept(app, String(n));
    if (kept) return kept;
  }
  return null;
}

/** Sorted keys all the way down: two manifests that say the same thing in
 *  another key order are the same manifest. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => {
    const object = record(inner);
    if (!object) return inner;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(object).sort()) sorted[key] = object[key];
    return sorted;
  });
}

const withoutVersion = (manifest: AppManifest): Omit<AppManifest, "version"> => {
  const { version: _version, ...rest } = manifest;
  return rest;
};

/** Ids the installed app has now: these arrive pinned. */
export function pinsOf(app: InstalledApp): Pins {
  return pinsFrom(app.manifest);
}

/**
 * What a design.json is stamped with when Enio writes it (its `made` key):
 * a digest of the design and of the app.json written beside it, the version
 * number apart.
 *
 * `cannotChange` asks today's compiler whether an app.json is what its
 * design compiles to, and nothing else recorded what the Enio that wrote
 * the pair made of it. So the day the compiler words one derived line
 * another way, every app holding that line reads "edited by hand", which
 * is not true, and nothing can tell it from an app that was. The stamp is
 * what tells them apart: it still matches a pair nobody touched, whatever
 * today's compiler would make of the design.
 *
 * Taken from the two files as they are written, not from what a schema
 * makes of them: a default the schema gains later must not move it. The
 * stamp is not part of a design, and no reading of one keeps it
 * (`normalizeDesign` drops what it does not know).
 */
export function madeStamp(design: unknown, appJsonText: string): string {
  const { made: _made, ...plan } = record(design) ?? {};
  const { version: _version, ...written } = record(JSON.parse(appJsonText)) ?? {};
  return createHash("sha256").update(`${canonical(plan)}\n${canonical(written)}`).digest("hex");
}

/**
 * Why this app cannot be changed here, or null.
 *
 * It can when its app.json is what its design.json compiles to, the version
 * number apart: then compiling a changed design changes only what was
 * changed. An app with no design.json was not made here, and one whose
 * app.json says anything its design does not (a field somebody hid, a
 * filter, a module) would lose that on the first change with nothing said.
 *
 * When the two do not agree, which of two things happened is read off the
 * design's stamp (`madeStamp`) and said as what it was: a pair still as
 * Enio wrote it was made by an Enio that compiled otherwise, and a pair
 * that is not was edited. A design from before there was a stamp cannot
 * say which, and is not said to have been edited by hand.
 */
export function cannotChange(app: InstalledApp): string | null {
  const name = app.manifest.name;
  const byHand = `${name}'s file was edited by hand, so it cannot be changed here.`;
  const raw = readDesign(join(app.dir, "design.json"));
  if (!raw) {
    const shipped = app.manifest.module !== undefined || shippedManifests().some((m) => m.id === app.id);
    return shipped ? `${name} came with Enio, and apps that came with Enio cannot be changed here yet.` : byHand;
  }
  const compiled = AppManifest.safeParse(compileDesign(normalizeDesign(raw, { pins: pinsOf(app) }).design).manifest);
  if (compiled.success && canonical(withoutVersion(compiled.data)) === canonical(withoutVersion(app.manifest))) return null;
  if (typeof raw.made !== "string") return `${name}'s file is not what Enio wrote for it (it was edited by hand, or made with an earlier Enio), so it cannot be changed here.`;
  let asWritten = false;
  try {
    const text = readText(join(app.dir, "app.json"));
    asWritten = text !== null && raw.made === madeStamp(raw, text);
  } catch {
    // An app.json that does not read is not the one that was stamped.
  }
  return asWritten ? `${name} was made with an earlier Enio, and cannot be changed here yet.` : byHand;
}

/** The design the app was compiled from (design.json), when cannotChange is
 *  null. Asked of any other app it throws: an empty design handed back for
 *  an app that has rows would be a change that removes everything. */
export function designOf(app: InstalledApp): Design {
  const raw = readDesign(join(app.dir, "design.json"));
  if (!raw) throw new Error(cannotChange(app) ?? `${app.manifest.name} cannot be changed here.`);
  return normalizeDesign(raw, { pins: pinsOf(app) }).design;
}

/**
 * Every id this app has ever had and may not hand to something new: from
 * the installed manifest, every kept version, and the keys of raw rows.
 *
 * The rows alone are not enough. A row's Pages is cleared, the field is
 * taken out with no row holding it, and a new "Pages" of another kind is
 * given `pages`: the row's own Undo then writes the old number back under
 * it. The version that had the field is what still knows the id was used.
 * A choice's values are read the same way, for every field that is or was a
 * choice, the ones taken out included: a field put back has to find the
 * values its rows hold still listed as its own.
 */
export function everHeld(app: InstalledApp): EverHeld {
  const things = new Set<string>();
  const fields = new Map<string, Set<string>>();
  const options = new Map<string, Set<string>>();
  const into = (table: Map<string, Set<string>>, key: string): Set<string> => {
    let set = table.get(key);
    if (!set) table.set(key, (set = new Set()));
    return set;
  };
  const take = (manifest: AppManifest): void => {
    for (const collection of manifest.collections) {
      things.add(collection.id);
      const ids = into(fields, collection.id);
      for (const field of collection.fields) {
        ids.add(field.id);
        if (field.type !== "select" && field.type !== "multiSelect") continue;
        const values = into(options, `${collection.id}.${field.id}`);
        for (const option of field.options) values.add(option.value);
      }
    }
  };
  take(app.manifest);
  for (const kept of keptVersions(app)) take(kept.manifest);

  for (const thing of things) {
    const ids = into(fields, thing);
    for (const key of Object.keys(heldKeys(app, thing))) ids.add(key);
  }
  for (const [key, values] of options) {
    const dot = key.indexOf(".");
    for (const value of Object.keys(heldOptions(app, key.slice(0, dot), key.slice(dot + 1)))) values.add(value);
  }
  const sorted = (table: Map<string, Set<string>>): Record<string, string[]> => Object.fromEntries([...table].map(([key, set]) => [key, [...set].sort()]));
  return { things: [...things].sort(), fields: sorted(fields), options: sorted(options) };
}

/** A field a thing used to have, as the newest kept version that has it
 *  defined it. Null when no kept version has it. */
export function keptField(app: InstalledApp, thing: string, field: string): DesignField | null {
  for (const kept of keptVersions(app).reverse()) {
    const found = kept.design.things.find((t) => t.id === thing)?.fields.find((f) => f.id === field);
    if (found) return found;
  }
  return null;
}

/**
 * The fields that were taken out of a thing the app still has, and that
 * rows still hold something under: what Put back offers, each with how many
 * rows would get theirs back.
 *
 * A key the rows hold that no kept version defines is not listed. There is
 * nothing to put back for it (no label, no kind), and all there would be to
 * show is an id, which is nothing a person named.
 *
 * Nor is a field that belonged to a thing the app no longer has. A thing's
 * id never comes back, so there is nothing for it to belong to again: it
 * was offered for good, and Put back could only refuse.
 */
export function removedFields(app: InstalledApp): RemovedField[] {
  const kept = keptVersions(app).reverse();
  if (kept.length === 0) return [];
  const things = new Set(app.manifest.collections.map((c) => c.id));
  const out: RemovedField[] = [];
  for (const collection of app.manifest.collections) {
    const now = new Set(collection.fields.map((f) => f.id));
    const held = heldKeys(app, collection.id);
    const seen = new Set<string>();
    for (const version of kept) {
      for (const field of version.design.things.find((t) => t.id === collection.id)?.fields ?? []) {
        if (!field.id || now.has(field.id) || seen.has(field.id)) continue;
        seen.add(field.id);
        if (field.type === "belongs_to" && !things.has(field.to ?? "")) continue;
        const rows = own(held, field.id) ?? 0;
        if (rows > 0) out.push({ thing: collection.id, field, label: field.label, rows });
      }
    }
  }
  return out;
}

/** Each key's texts, newest first, each said once. */
function gathered(pairs: Array<[string, string]>): Record<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [key, text] of pairs) {
    if (!text) continue;
    const texts = out.get(key) ?? [];
    if (!texts.includes(text)) texts.push(text);
    out.set(key, texts);
  }
  return Object.fromEntries(out);
}

/** The app as it is, then each version it has been, newest first. */
const manifestsOf = (app: InstalledApp): AppManifest[] => [app.manifest, ...keptVersions(app).reverse().map((kept) => kept.manifest)];

/**
 * Every label a field has gone by, newest first (current, then kept
 * versions): field id → labels, a field that is gone under the id it had.
 * For reading old forms back (tools/records.ts): a form filled in before a
 * field was renamed says the old label, and is still that field's.
 */
export function formerLabels(app: InstalledApp, collection: string): Record<string, string[]> {
  return gathered(manifestsOf(app).flatMap((manifest) => (manifest.collections.find((c) => c.id === collection)?.fields ?? []).map((field): [string, string] => [field.id, field.label])));
}

/** The same for the choices of one field: value → every label it has had. */
export function formerOptionLabels(app: InstalledApp, collection: string, field: string): Record<string, string[]> {
  return gathered(
    manifestsOf(app).flatMap((manifest) => {
      const found = manifest.collections.find((c) => c.id === collection)?.fields.find((f) => f.id === field);
      return found && (found.type === "select" || found.type === "multiSelect") ? found.options.map((option): [string, string] => [option.value, option.label]) : [];
    }),
  );
}
