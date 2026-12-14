import { chmodSync, createWriteStream, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { finished } from "node:stream/promises";
import Database from "better-sqlite3";
import yazl from "yazl";
import { config, dbPath, projectRoot } from "./config.js";
import { getDb } from "./memory/db.js";
import { GROUPS, countOf, filesOf, groupById, isSecret, type Group } from "./data-groups.js";

/**
 * Writes what a person ticked into one zip.
 *
 * Reached by a person's press and nothing else: the authed route and the
 * terminal's `enio export`. No tool, turn, automation or schedule exports
 * anything; `data-export.test.ts` walks the sources for it. The file can
 * hold every conversation and, when its group was ticked, the keys.
 *
 * Three things not to undo.
 *
 * The rows are copied into a new database, table by table, and never taken
 * as a copy of memory.db with the other tables emptied. Rows deleted from a
 * copy are still in its free pages: an export of "automations only" would
 * have carried every conversation to whoever opened it with the right tool.
 *
 * A database among the files (an app's records) is taken as SQLite's own
 * copy of it and never as the bytes on disk, which are half of the truth
 * while the file is open and has a log beside it.
 *
 * And the zip is written under another name and renamed when it is whole,
 * owner-only. A half-written export is not a file somebody later loads.
 */

/** The file a zip opens with: what is in it, and which Enio wrote it. */
export const MANIFEST = "enio-export.json";
/** The rows, as one database of plain tables. */
export const ROWS = "db/memory.db";
export const FORMAT = 1;

export interface ManifestGroup {
  label: string;
  count: number;
  files: number;
  bytes: number;
  rows: Record<string, number>;
  secret?: true;
}

export interface Manifest {
  enio: "export";
  format: number;
  made: string;
  version: string;
  groups: Record<string, ManifestGroup>;
}

export interface ExportOptions {
  /** Take only these things of a part. For the copy kept before a load. */
  only?: (group: string, part: string, unit: string) => boolean;
  /** Bytes of the zip written so far. */
  onProgress?: (written: number) => void;
}

export interface Exported {
  file: string;
  bytes: number;
  groups: Record<string, ManifestGroup>;
}

export function enioVersion(): string {
  try {
    return String((JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8")) as { version?: unknown }).version ?? "");
  } catch {
    return "";
  }
}

/** The name an export is offered under. */
export function suggestedName(now = new Date()): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `enio-export-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}.zip`;
}

/** What is ticked when nobody chose: every group but the ones that hold keys. */
export const defaultGroups = (): string[] => GROUPS.filter((g) => !isSecret(g)).map((g) => g.id);

/**
 * The chosen groups' tables, copied into a new database in one read of the
 * live one, so a turn that ends meanwhile is wholly in or wholly out.
 */
function copyRows(groups: Group[], out: string): Record<string, number> {
  getDb(); // Made and brought up to date before it is read from beside.
  const copy = new Database(out);
  const counts: Record<string, number> = {};
  try {
    copy.prepare("ATTACH DATABASE ? AS live").run(dbPath());
    const there = new Set((copy.prepare("SELECT name FROM live.sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((r) => r.name));
    copy.exec("BEGIN");
    for (const table of groups.flatMap((g) => g.tables ?? [])) {
      if (!there.has(table)) continue;
      copy.exec(`CREATE TABLE main."${table}" AS SELECT * FROM live."${table}"`);
      counts[table] = (copy.prepare(`SELECT COUNT(*) AS n FROM main."${table}"`).get() as { n: number }).n;
    }
    copy.exec("COMMIT");
    copy.exec("DETACH DATABASE live");
  } finally {
    copy.close();
  }
  return counts;
}

/** SQLite's own copy of a database file, or null when the file is not one. */
function wholeCopy(file: string, out: string): string | null {
  let db: Database.Database | null = null;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
    db.prepare("VACUUM INTO ?").run(out);
    return out;
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      /* Never opened. */
    }
  }
}

export class NothingToExport extends Error {}

export async function exportTo(file: string, groupIds: string[], opts: ExportOptions = {}): Promise<Exported> {
  const groups = [...new Set(groupIds)].map((id) => {
    const group = groupById(id);
    if (!group) throw new Error(`There is no group called ${id}.`);
    return group;
  });

  mkdirSync(config.dataDir, { recursive: true });
  const scratch = mkdtempSync(join(config.dataDir, ".export-"));
  const partial = `${file}.partial`;
  try {
    const withRows = groups.filter((g) => g.tables?.length);
    const rows = withRows.length ? copyRows(withRows, join(scratch, "memory.db")) : {};

    const manifest: Manifest = { enio: "export", format: FORMAT, made: new Date().toISOString(), version: enioVersion(), groups: {} };
    const entries: Array<{ abs: string; name: string }> = [];
    let copies = 0;
    for (const group of groups) {
      const mine: Record<string, number> = {};
      for (const table of group.tables ?? []) if (table in rows) mine[table] = rows[table]!;
      const units: Record<string, number> = {};
      let files = 0;
      let bytes = 0;
      for (const part of group.parts ?? []) {
        const found = filesOf(part).filter((f) => !opts.only || opts.only(group.id, part.key, f.unit));
        units[part.key] = new Set(found.map((f) => f.unit)).size;
        for (const f of found) {
          const abs = f.abs.endsWith(".db") ? wholeCopy(f.abs, join(scratch, `copy-${copies++}.db`)) ?? f.abs : f.abs;
          entries.push({ abs, name: ["files", group.id, part.key, ...f.rel].join("/") });
          files += 1;
          bytes += statSync(abs).size;
        }
      }
      const held = files > 0 || Object.values(mine).some((n) => n > 0);
      // A group with nothing here is left out of the file: loaded, an empty
      // group would replace what the other computer holds with nothing.
      if (!held) continue;
      manifest.groups[group.id] = {
        label: group.label,
        count: countOf(group, mine, units, files),
        files,
        bytes,
        rows: mine,
        ...(isSecret(group) ? { secret: true as const } : {}),
      };
    }
    if (!Object.keys(manifest.groups).length) throw new NothingToExport("There is nothing to export in what was chosen.");

    mkdirSync(dirname(file), { recursive: true });
    const zip = new yazl.ZipFile();
    const out = createWriteStream(partial, { mode: 0o600 });
    let written = 0;
    zip.outputStream.on("data", (chunk: Buffer) => {
      written += chunk.length;
      opts.onProgress?.(written);
    });
    const failed = new Promise<never>((_, reject) => {
      zip.on("error", reject);
      zip.outputStream.on("error", reject);
    });
    zip.outputStream.pipe(out);
    zip.addBuffer(Buffer.from(JSON.stringify(manifest, null, 2) + "\n"), MANIFEST);
    const keptRows = Object.values(manifest.groups).some((g) => Object.keys(g.rows).length > 0);
    if (keptRows) zip.addFile(join(scratch, "memory.db"), ROWS);
    for (const entry of entries) zip.addFile(entry.abs, entry.name);
    zip.end();
    await Promise.race([finished(out), failed]);

    // The mode above is not applied when a .partial was already there.
    chmodSync(partial, 0o600);
    renameSync(partial, file);
    return { file, bytes: statSync(file).size, groups: manifest.groups };
  } catch (err) {
    rmSync(partial, { force: true });
    throw err;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
