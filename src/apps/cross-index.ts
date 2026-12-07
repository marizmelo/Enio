import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { appsDir, installedApps, type InstalledApp } from "./manifest.js";
import { dataStamp, listRows, titleOf, type Row } from "./records.js";

/**
 * One index across every app: the title of each row, and which app holds
 * it. It exists for a single question the harness asks on a turn, "is
 * anyone this message names in one of the apps", which would otherwise
 * open every app's file on every message.
 *
 * It is derived, and it is never the truth. Each app's rows live in the
 * app's own folder (records.ts), so a folder copied in by hand, edited
 * with another program, or moved away is all still correct; what goes
 * stale is this file, and it notices. Every app's file carries a stamp
 * (a count Enio raises on each write, and the file's time and size). When
 * an app's stamp is not the one recorded here, that app's titles are read
 * again from its file; an app that is no longer installed has its titles
 * dropped. Deleting this file costs one rebuild and nothing else, which is
 * the test of whether something is an index.
 */

let handle: { file: string; db: Database.Database } | null = null;

function open(): Database.Database {
  const file = join(appsDir(), "index.db");
  if (handle?.file === file && existsSync(file)) return handle.db;
  if (handle) {
    try {
      handle.db.close();
    } catch {
      /* Its file went with a folder that was moved. */
    }
  }
  mkdirSync(appsDir(), { recursive: true });
  const db = new Database(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS titles (
      app TEXT NOT NULL,
      collection TEXT NOT NULL,
      record_id TEXT NOT NULL,
      title TEXT NOT NULL,
      PRIMARY KEY (app, record_id)
    );
    CREATE TABLE IF NOT EXISTS stamps (app TEXT PRIMARY KEY, stamp TEXT NOT NULL);
  `);
  handle = { file, db };
  return db;
}

export function closeIndex(): void {
  try {
    handle?.db.close();
  } catch {
    /* Closing twice is not an error worth a turn. */
  }
  handle = null;
}

/** Bring the index in step with the app folders. Cheap when nothing
 *  changed: a stat and one small read per app. Returns the apps that were
 *  read again, which is what the test of this asks. */
export function syncIndex(): string[] {
  const db = open();
  const apps = installedApps();
  const recorded = new Map((db.prepare("SELECT app, stamp FROM stamps").all() as Array<{ app: string; stamp: string }>).map((r) => [r.app, r.stamp]));
  const rebuilt: string[] = [];
  for (const app of apps) {
    let stamp: string;
    try {
      stamp = dataStamp(app.id);
    } catch {
      // A file that will not open is an app with no titles, not a turn
      // that fails.
      stamp = "unreadable";
    }
    if (recorded.get(app.id) === stamp) continue;
    const rows: Array<{ collection: string; id: string; title: string }> = [];
    if (stamp !== "unreadable") {
      for (const collection of app.manifest.collections) {
        for (const row of listRows(app, collection.id)) rows.push({ collection: collection.id, id: row.id, title: titleOf(collection, row) });
      }
    }
    db.transaction(() => {
      db.prepare("DELETE FROM titles WHERE app = ?").run(app.id);
      const add = db.prepare("INSERT OR REPLACE INTO titles (app, collection, record_id, title) VALUES (?, ?, ?, ?)");
      for (const r of rows) add.run(app.id, r.collection, r.id, r.title);
      db.prepare("INSERT INTO stamps (app, stamp) VALUES (?, ?) ON CONFLICT(app) DO UPDATE SET stamp = excluded.stamp").run(app.id, stamp);
    })();
    rebuilt.push(app.id);
  }
  const have = new Set(apps.map((a) => a.id));
  for (const app of recorded.keys()) {
    if (have.has(app)) continue;
    db.prepare("DELETE FROM titles WHERE app = ?").run(app);
    db.prepare("DELETE FROM stamps WHERE app = ?").run(app);
    rebuilt.push(app);
  }
  return rebuilt;
}

/**
 * Have one app's titles read again on the next look. What a row is called
 * comes from the app's definition as much as from its rows (which field
 * names it, and for a thing called by nothing, the first field that holds
 * words), and the stamp above is the rows' file alone: after a change to
 * the definition the index would go on answering with what rows used to be
 * called, until some row happened to be written. Whoever changes a
 * definition calls this. The titles themselves are left for syncIndex to
 * replace, in one step with the new stamp.
 *
 * It does not throw: it is the last step of a change that has already been
 * made, and an index that will not open is a lookup that finds nobody, not
 * a change that failed.
 */
export function forgetIndexFor(appId: string): void {
  try {
    open().prepare("DELETE FROM stamps WHERE app = ?").run(appId);
  } catch {
    closeIndex();
  }
}

export interface Named {
  /** The app whose file holds the row. */
  home: string;
  /** The collection as the asking app names it (`contacts.people`). */
  ref: string;
  title: string;
  row: Row;
  /** The whole title was in the message, not only one word of it. */
  whole: boolean;
}

/** Words that open a sentence with a capital and are also names: "Will
 *  you…", "May I…". A first word is taken for a name only when it is none
 *  of these. */
const NOT_A_NAME = new Set(["will", "may", "mark", "can", "bill", "sue", "pat", "rob", "art", "grant", "faith", "hope", "june", "april", "august", "rose", "drew", "chase", "josh"]);

/**
 * The rows this message names, among the collections the app can see: its
 * own, and the modules it uses. A whole title found in the message is a
 * match however it is written; one word of a title is a match only when
 * the person wrote it with a capital, which is how a name is told from
 * the same word used as a word. More than a few rows for one word is not a
 * lookup any more, and is left out: the model can search.
 */
export function namedIn(message: string, app: InstalledApp): Named[] {
  syncIndex();
  const db = open();
  const reach: Array<{ home: string; collection: string; ref: string }> = [
    ...app.manifest.collections.map((c) => ({ home: app.id, collection: c.id, ref: c.id })),
    ...app.manifest.uses.flatMap((u) =>
      app.collections.filter((c) => c.id.startsWith(`${u.module}.`)).map((c) => ({ home: u.module as string, collection: c.id.slice(u.module.length + 1), ref: c.id })),
    ),
  ];
  const said = ` ${message.toLowerCase().replace(/[^\p{L}\p{N}'@.-]+/gu, " ")} `;
  const typed = message.split(/[^\p{L}\p{N}'-]+/u).filter(Boolean);
  const capitals = new Set(typed.filter((w, i) => /^\p{Lu}/u.test(w) && w.length >= 3 && !(i === 0 && NOT_A_NAME.has(w.toLowerCase()))).map((w) => w.toLowerCase()));

  const out: Named[] = [];
  for (const r of reach) {
    const titles = db.prepare("SELECT record_id, title FROM titles WHERE app = ? AND collection = ?").all(r.home, r.collection) as Array<{ record_id: string; title: string }>;
    const whole = titles.filter((t) => t.title.length >= 3 && said.includes(` ${t.title.toLowerCase()} `));
    // A word of a name that was written out in full is that name's, and
    // does not also call up everyone else who shares it: "Ana Clair" is
    // not a mention of Ana Souza.
    const spoken = new Set(whole.flatMap((t) => t.title.toLowerCase().split(/\s+/)));
    const loose = [...capitals].filter((w) => !spoken.has(w));
    let partial = titles.filter((t) => !whole.includes(t) && t.title.toLowerCase().split(/\s+/).some((w) => loose.includes(w)));
    if (partial.length > 3) partial = [];
    for (const t of [...whole, ...partial]) {
      const row = listRows(app, r.ref).find((x) => x.id === t.record_id);
      if (row) out.push({ home: r.home, ref: r.ref, title: t.title, row, whole: whole.includes(t) });
    }
  }
  return out.slice(0, 6);
}
