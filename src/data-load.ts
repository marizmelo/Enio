import { createHash } from "node:crypto";
import { chmodSync, cpSync, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import yauzl from "yauzl";
import { config } from "./config.js";
import { getDb } from "./memory/db.js";
import { closeAppData } from "./apps/records.js";
import { closeIndex as closeAppIndex } from "./apps/cross-index.js";
import { closeIndex as closeProjectIndex } from "./project-index.js";
import { FORMAT, MANIFEST, ROWS, exportTo, type Manifest } from "./data-export.js";
import { GROUPS, amountHere, groupById, isSecret, rowsOf, type Group, type Part } from "./data-groups.js";

/**
 * Puts back what an export holds: the review of a file, and the load.
 *
 * Reached by a person's press and nothing else, as the export is. Three
 * things not to undo.
 *
 * Nothing in the archive is a destination. An entry is
 * `files/<group>/<part>/…`; the group and the part are looked up in the
 * closed table and the part says where it lives on this computer. What
 * comes after is held to plain names, written into a scratch folder first,
 * and moved to a place that is checked to be inside the part's own folder
 * with links resolved. An entry that fits no part is passed over.
 *
 * What a load replaces is exported first, by the same code, to
 * `<data folder>/exports/before-load-….zip`. Loading that file is the way
 * back, so there is no second engine for undoing one.
 *
 * And a load replaces by the thing, never by the file: a group's rows go
 * and the file's rows take their place (the ids are the database's own
 * numbers, so two computers' rows cannot be merged); an app, a project or
 * an asset the file holds replaces the one of that name whole, and the ones
 * the file does not hold stay.
 */

export interface ReviewGroup {
  id: string;
  label: string;
  says: string;
  secret: boolean;
  one: string;
  many: string;
  /** What the file holds of it. */
  count: number;
  files: number;
  bytes: number;
  /** What this computer holds of it now. */
  here: number;
  /** How many things here would be replaced. */
  replaces: number;
  /** Whether anything here would be replaced at all, counted above or not (a group's second file). */
  touches: boolean;
  /** For a group of rows: everything here goes, not only what the file names. */
  whole: boolean;
}

export interface Review {
  file: string;
  made: string;
  version: string;
  /** Names the file as it was reviewed. A load names it back. */
  mark: string;
  groups: ReviewGroup[];
  /** Groups in the file that this Enio has no name for. They are not loaded. */
  unknown: string[];
}

export class NotAnExport extends Error {}
export class FileMoved extends Error {}

interface Entry {
  entry: yauzl.Entry;
  group: Group;
  part: Part;
  rel: string[];
}

function openZip(file: string): Promise<yauzl.ZipFile> {
  return new Promise((done, fail) => {
    yauzl.open(file, { lazyEntries: true, autoClose: false }, (err, zip) => (err || !zip ? fail(err ?? new Error("unreadable")) : done(zip)));
  });
}

function entriesOf(zip: yauzl.ZipFile): Promise<yauzl.Entry[]> {
  return new Promise((done, fail) => {
    const all: yauzl.Entry[] = [];
    zip.on("entry", (entry: yauzl.Entry) => {
      all.push(entry);
      zip.readEntry();
    });
    zip.on("end", () => done(all));
    zip.on("error", fail);
    zip.readEntry();
  });
}

function streamOf(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Readable> {
  return new Promise((done, fail) => zip.openReadStream(entry, (err, stream) => (err || !stream ? fail(err ?? new Error("unreadable")) : done(stream))));
}

async function textOf(zip: yauzl.ZipFile, entry: yauzl.Entry, limit: number): Promise<string> {
  if (entry.uncompressedSize > limit) throw new NotAnExport("This is not a file Enio exported.");
  const chunks: Buffer[] = [];
  for await (const chunk of await streamOf(zip, entry)) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** A name a file or folder may have: no way up, no separator, nothing a path could hide in. */
const plain = (segment: string): boolean =>
  segment.length > 0 && segment.length <= 255 && segment !== "." && segment !== ".." && !/[\\/\0]/.test(segment);

/** A link in the archive is a path somebody else chose. */
const isLink = (entry: yauzl.Entry): boolean => ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000;

/** Which part an entry belongs to, or null for one that is nobody's. */
function placed(entry: yauzl.Entry): Entry | null {
  const name = entry.fileName;
  if (name.endsWith("/") || isLink(entry)) return null;
  const [top, groupId, partKey, ...rel] = name.split("/");
  if (top !== "files" || !groupId || !partKey) return null;
  const group = groupById(groupId);
  const part = group?.parts?.find((p) => p.key === partKey);
  if (!group || !part || !rel.every(plain)) return null;
  if (part.kind === "file" ? rel.length !== 0 : rel.length < 1) return null;
  if (part.kind === "loose" && rel.length !== 1) return null;
  // What a part never takes it never receives either: a rebuilt index, or
  // a folder that is another part's.
  if (part.kind !== "file" && part.not?.includes(rel[0]!)) return null;
  if (rel.some((s) => s === "node_modules" || /\.db-(wal|shm)$/.test(s))) return null;
  return { entry, group, part, rel };
}

const unitOf = (e: Entry): string => (e.part.kind === "file" ? "" : e.part.kind === "each" ? e.rel[0]! : e.rel.join("/"));

function readManifest(text: string): Manifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new NotAnExport("This is not a file Enio exported.");
  }
  const m = parsed as Partial<Manifest>;
  if (!m || m.enio !== "export" || typeof m.format !== "number" || typeof m.groups !== "object" || !m.groups) {
    throw new NotAnExport("This is not a file Enio exported.");
  }
  if (m.format > FORMAT) throw new NotAnExport("This file was exported by a newer Enio. Update Enio, then load it.");
  return { enio: "export", format: m.format, made: String(m.made ?? ""), version: String(m.version ?? ""), groups: m.groups };
}

interface Opened {
  zip: yauzl.ZipFile;
  manifest: Manifest;
  rows: yauzl.Entry | null;
  entries: Entry[];
  mark: string;
}

async function open(file: string): Promise<Opened> {
  let st;
  try {
    st = statSync(file);
  } catch {
    throw new NotAnExport("That file cannot be found.");
  }
  if (!st.isFile()) throw new NotAnExport("That is not a file.");
  let zip: yauzl.ZipFile;
  let all: yauzl.Entry[];
  try {
    zip = await openZip(file);
  } catch {
    throw new NotAnExport("This is not a file Enio exported.");
  }
  try {
    all = await entriesOf(zip);
    const first = all.find((e) => e.fileName === MANIFEST);
    if (!first) throw new NotAnExport("This is not a file Enio exported.");
    const manifest = readManifest(await textOf(zip, first, 1_000_000));
    const mark = createHash("sha256").update(`${manifest.made}\n${st.size}\n${st.mtimeMs}`).digest("hex").slice(0, 24);
    return {
      zip,
      manifest,
      rows: all.find((e) => e.fileName === ROWS) ?? null,
      entries: all.map(placed).filter((e): e is Entry => e !== null),
      mark,
    };
  } catch (err) {
    zip.close();
    throw err instanceof NotAnExport ? err : new NotAnExport("This file could not be read. It may be cut short.");
  }
}

/** Whether a thing of a part is on this computer now. */
function isHere(part: Part, unit: string): boolean {
  try {
    lstatSync(unit ? join(part.at(), ...unit.split("/")) : part.at());
    return true;
  } catch {
    return false;
  }
}

function reviewOf(opened: Opened, file: string): Review {
  const groups: ReviewGroup[] = [];
  const unknown: string[] = [];
  for (const [id, held] of Object.entries(opened.manifest.groups)) {
    const group = groupById(id);
    if (!group) {
      unknown.push(String(held?.label ?? id));
      continue;
    }
    const mine = opened.entries.filter((e) => e.group === group);
    const here = amountHere(group);
    const units = new Map<string, Part>();
    for (const e of mine) units.set(`${e.part.key}\n${unitOf(e)}`, e.part);
    const landsOn = [...units].filter(([key, part]) => isHere(part, key.slice(key.indexOf("\n") + 1)));
    // Counted in the part the number beside the group counts: four apps are four, with or without their drafts.
    const counted = group.counts.part ? landsOn.filter(([, part]) => part.key === group.counts.part) : landsOn;
    const hasRows = !!group.tables?.length && Object.keys(held.rows ?? {}).length > 0;
    groups.push({
      id,
      label: group.label,
      says: group.says,
      // What the file says of itself, or what this Enio knows of the group: either makes it one to tick on purpose.
      secret: held.secret === true || isSecret(group),
      one: group.counts.one,
      many: group.counts.many,
      count: Number(held.count) || 0,
      files: mine.length,
      bytes: mine.reduce((sum, e) => sum + e.entry.uncompressedSize, 0),
      here: here.count,
      replaces: hasRows ? here.count : counted.length,
      touches: landsOn.length > 0 || (hasRows && Object.values(here.rows).some((n) => n > 0)),
      whole: hasRows,
    });
  }
  groups.sort((a, b) => GROUPS.findIndex((g) => g.id === a.id) - GROUPS.findIndex((g) => g.id === b.id));
  return { file, made: opened.manifest.made, version: opened.manifest.version, mark: opened.mark, groups, unknown };
}

/** What a file holds, set beside what is here. Reads the file and changes nothing. */
export async function reviewFile(file: string): Promise<Review> {
  const opened = await open(file);
  try {
    return reviewOf(opened, file);
  } finally {
    opened.zip.close();
  }
}

/** The real place of a path, through whatever of it exists yet. */
function realOf(path: string): string {
  const missing: string[] = [];
  let at = resolve(path);
  for (;;) {
    try {
      return join(realpathSync(at), ...missing.reverse());
    } catch {
      const up = dirname(at);
      if (up === at) return path;
      missing.push(at.slice(up.length).replace(/^[\\/]/, ""));
      at = up;
    }
  }
}

/** Refuses a destination that a link somewhere above it leads out of the part's own folder. */
function inside(root: string, dest: string): boolean {
  const realRoot = realOf(root);
  const realDest = realOf(dest);
  return realDest === realRoot || realDest.startsWith(realRoot + sep);
}

function move(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch (err) {
    // The workspace can be on another disk than the data folder.
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    cpSync(from, to, { recursive: true });
    rmSync(from, { recursive: true, force: true });
  }
}

/** The group's rows here go, and the file's take their place, in the one transaction its caller holds. */
function replaceRows(group: Group, inFile: Set<string>): void {
  const db = getDb();
  const mine = new Set(Object.keys(rowsOf(group)));
  const tables = (group.tables ?? []).filter((t) => mine.has(t));
  // Whatever points at a row goes before the row.
  for (const table of [...tables].reverse()) db.exec(`DELETE FROM main."${table}"`);
  for (const table of tables) {
    if (!inFile.has(table)) continue;
    const cols = (name: string, schema: string) =>
      (db.prepare("SELECT name FROM pragma_table_info(?, ?)").all(name, schema) as Array<{ name: string }>).map((c) => c.name);
    const theirs = new Set(cols(table, "loaded"));
    // By the columns both have: a file from an older Enio lacks the newest, which then take their defaults.
    const shared = cols(table, "main").filter((c) => theirs.has(c)).map((c) => `"${c}"`).join(", ");
    if (shared) db.exec(`INSERT INTO main."${table}" (${shared}) SELECT ${shared} FROM loaded."${table}"`);
  }
}

export interface LoadOptions {
  onProgress?: (done: number, total: number) => void;
}

export interface Loaded {
  loaded: Array<{ id: string; label: string; count: number; one: string; many: string }>;
  /** The export of what was replaced, or null when nothing was. */
  kept: string | null;
}

/** Where the copy of what a load replaces is written. */
export function keptName(now = new Date()): string {
  const stamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return join(config.dataDir, "exports", `before-load-${stamp}.zip`);
}

export async function loadFrom(file: string, groupIds: string[], mark: string, opts: LoadOptions = {}): Promise<Loaded> {
  const opened = await open(file);
  const scratch = mkdtempSync(join(config.dataDir, ".loading-"));
  let attached = false;
  try {
    if (opened.mark !== mark) throw new FileMoved("The file changed since it was looked at. Look at it again.");
    const review = reviewOf(opened, file);
    const chosen = [...new Set(groupIds)].map((id) => {
      const group = groupById(id);
      if (!group || !review.groups.some((g) => g.id === id)) throw new Error(`The file holds nothing called ${id}.`);
      return group;
    });
    if (!chosen.length) throw new Error("Nothing was chosen to load.");
    const picked = new Set(chosen);
    const entries = opened.entries.filter((e) => picked.has(e.group));
    const withRows = chosen.filter((g) => g.tables?.length && Object.keys(opened.manifest.groups[g.id]?.rows ?? {}).length > 0);

    // 1. What is about to be replaced is exported first.
    const replaced = new Set(entries.filter((e) => isHere(e.part, unitOf(e))).map((e) => `${e.group.id}\n${e.part.key}\n${unitOf(e)}`));
    const rowsHere = withRows.filter((g) => Object.values(rowsOf(g)).some((n) => n > 0));
    const toKeep = chosen.filter((g) => rowsHere.includes(g) || [...replaced].some((k) => k.startsWith(`${g.id}\n`)));
    let kept: string | null = null;
    if (toKeep.length) {
      kept = keptName();
      // Only what goes: a group's rows when its rows go, and the things the file would land on.
      await exportTo(kept, toKeep.map((g) => g.id), { only: (g, p, unit) => replaced.has(`${g}\n${p}\n${unit}`) });
    }

    // 2. Everything out of the archive into a scratch folder, before anything here is touched.
    const total = entries.length + (withRows.length && opened.rows ? 1 : 0);
    let done = 0;
    const staged = (e: Entry) => join(scratch, "files", e.group.id, e.part.key, ...e.rel);
    for (const e of entries) {
      const to = staged(e);
      mkdirSync(dirname(to), { recursive: true });
      await pipeline(await streamOf(opened.zip, e.entry), createWriteStream(to, { mode: isSecret(e.group) ? 0o600 : 0o644 }));
      opts.onProgress?.(++done, total);
    }
    const rowsFile = join(scratch, "memory.db");
    if (withRows.length && opened.rows) {
      await pipeline(await streamOf(opened.zip, opened.rows), createWriteStream(rowsFile, { mode: 0o600 }));
      opts.onProgress?.(++done, total);
    }

    // 3. The files, a thing at a time. Open databases are let go of first:
    //    a folder moved away under an open file is the "readonly database" bug.
    if (picked.has(groupById("apps")!)) {
      closeAppData();
      closeAppIndex();
    }
    const landed = new Set<string>();
    for (const e of entries) {
      const unit = unitOf(e);
      const key = `${e.group.id}\n${e.part.key}\n${unit}`;
      if (landed.has(key)) continue;
      landed.add(key);
      const root = e.part.at();
      const dest = unit ? join(root, ...unit.split("/")) : root;
      if (!inside(e.part.kind === "file" ? dirname(root) : root, dest)) continue;
      if (e.group.id === "projects") closeProjectIndex(unit);
      const from = e.part.kind === "each" ? join(scratch, "files", e.group.id, e.part.key, unit) : staged(e);
      rmSync(dest, { recursive: true, force: true });
      move(from, dest);
      if (isSecret(e.group) && e.part.kind === "file") chmodSync(dest, 0o600);
    }

    // 4. The rows, all of them or none.
    if (withRows.length && existsSync(rowsFile)) {
      const db = getDb();
      db.prepare("ATTACH DATABASE ? AS loaded").run(rowsFile);
      attached = true;
      const inFile = new Set((db.prepare("SELECT name FROM loaded.sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((r) => r.name));
      db.transaction(() => {
        // Checked when the transaction ends: within it a message can be there before its conversation.
        db.pragma("defer_foreign_keys = ON");
        for (const group of withRows) replaceRows(group, inFile);
      })();
    }

    return {
      loaded: chosen.map((g) => {
        const r = review.groups.find((x) => x.id === g.id)!;
        return { id: g.id, label: g.label, count: r.count, one: r.one, many: r.many };
      }),
      kept,
    };
  } finally {
    if (attached) {
      try {
        getDb().exec("DETACH DATABASE loaded");
      } catch {
        /* Detached with the connection. */
      }
    }
    opened.zip.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}
