import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";
import { getDb } from "./memory/db.js";
import { appsDir } from "./apps/manifest.js";

/**
 * What a person's Enio is made of, in the groups they tick when they export
 * it or load it from a file.
 *
 * This table is the whole of what an export may hold. It is a list of what
 * is taken, never a list of what is left out: a file nobody named here is
 * not in a zip, so a file added to the data folder next month stays out
 * until somebody gives it a group on purpose. That is what keeps these out
 * without a rule for each:
 *
 *  - `token` and `devices.json`. The key to this Enio and the phones paired
 *    with it belong to the install. Put back on another computer they would
 *    be two Enios answering to one key.
 *  - `env`. It holds folder paths of this computer and the switches for
 *    what Enio may do (sending, desktop control, acting in a browser). A
 *    consent is given on the computer it is for.
 *  - The machine state (desktop control, auto-run, each pack's switch, the
 *    model chosen): the same, and the model may not be on the other disk.
 *  - What is rebuilt: the model runtime, the caches, the logs, each index.
 *
 * A group is rows of memory.db, files, or both. A file's place in a zip is
 * `files/<group>/<part>/…` with both names from this table, so loading
 * never reads a destination out of the archive: it reads which part, and
 * the part says where that is on this computer.
 */

export type PartKind =
  /** One file. */
  | "file"
  /** A folder whose every entry is one thing, replaced whole (an app, a project, an asset). */
  | "each"
  /** A folder taken file by file, however deep. */
  | "tree"
  /** The files directly in a folder, and none of its folders. */
  | "loose";

export interface Part {
  /** Its name in a zip, under the group's. Never a path. */
  key: string;
  kind: PartKind;
  /** Where it is on this computer. */
  at: () => string;
  /** Entries at its top that are not taken: what is rebuilt, or another part's. */
  not?: string[];
}

export interface Group {
  id: string;
  label: string;
  /** One sentence for the tick list. */
  says: string;
  /** Tables of memory.db, a parent before what points at it. */
  tables?: string[];
  parts?: Part[];
  /** Holds what lets its holder act as the person. Off unless ticked. */
  secret?: boolean;
  /** For a group that is secret only when its file holds a key. */
  holdsKeys?: () => boolean;
  /** What the number beside the group counts. */
  counts: { table?: string; part?: string; one: string; many: string };
}

const data = (...rel: string[]) => () => join(config.dataDir, ...rel);
const work = (...rel: string[]) => () => join(config.workspace, ...rel);

/**
 * An MCP server's entry can carry a key in its environment or its headers.
 * The file is then a secret like the others, and one that cannot be read is
 * taken for one.
 */
function mcpHoldsKeys(): boolean {
  let text: string;
  try {
    text = readFileSync(config.mcpConfigPath, "utf8");
  } catch {
    return false;
  }
  try {
    const servers = (JSON.parse(text) as { mcpServers?: Record<string, { env?: object; headers?: object }> }).mcpServers ?? {};
    return Object.values(servers).some((s) => Object.keys(s?.env ?? {}).length > 0 || Object.keys(s?.headers ?? {}).length > 0);
  } catch {
    return true;
  }
}

export const GROUPS: readonly Group[] = [
  {
    id: "conversations",
    label: "Conversations",
    says: "What you and Enio said, with what each reply did, the plans and the messages written in them.",
    tables: ["sessions", "messages", "turns", "turn_steps", "plans", "outbox", "practice_sessions", "lesson_examples"],
    counts: { table: "sessions", one: "conversation", many: "conversations" },
  },
  {
    id: "memory",
    label: "Memory",
    says: "The facts Enio keeps about you, your preferences, the examples you kept, what you wrote about Enio and the graph built from them.",
    tables: ["facts", "entities", "edges", "preferences", "exemplars", "gaps", "about_enio"],
    counts: { table: "facts", one: "fact", many: "facts" },
  },
  {
    id: "automations",
    label: "Automations",
    says: "Your automations with their schedules and past runs, and what Enio watches for you.",
    tables: ["pipelines", "pipeline_runs", "tasks", "task_runs", "watches", "watch_alerts"],
    parts: [{ key: "examples", kind: "tree", at: data("pipelines", "examples") }],
    counts: { table: "pipelines", one: "automation", many: "automations" },
  },
  {
    id: "scripts",
    label: "Scripts",
    says: "The computer scripts you saved.",
    tables: ["saved_recipes"],
    counts: { table: "saved_recipes", one: "script", many: "scripts" },
  },
  {
    id: "lessons",
    label: "Lessons",
    says: "The lessons you kept for Enio's own model, and what was measured of each.",
    tables: ["lessons", "lesson_verdicts", "lesson_switches"],
    counts: { table: "lessons", one: "lesson", many: "lessons" },
  },
  {
    id: "apps",
    label: "Apps",
    says: "The apps you added or made, with their records, drafts and the ones you removed and kept.",
    parts: [
      // index.db is rebuilt from the app folders whenever its stamp is out of step.
      { key: "apps", kind: "each", at: () => appsDir(), not: [".drafts", ".removed", "index.db"] },
      { key: "drafts", kind: "each", at: () => join(appsDir(), ".drafts") },
      { key: "removed", kind: "each", at: () => join(appsDir(), ".removed") },
    ],
    counts: { part: "apps", one: "app", many: "apps" },
  },
  {
    id: "projects",
    label: "Projects",
    says: "Your projects: their instructions, notes and what Enio made in them. Not the folders you attached.",
    parts: [{ key: "projects", kind: "each", at: data("projects") }],
    counts: { part: "projects", one: "project", many: "projects" },
  },
  {
    id: "skills",
    label: "Skills and agents",
    says: "The skills you wrote or changed, and the agents you made.",
    parts: [
      { key: "skills", kind: "each", at: data("skills") },
      { key: "agents", kind: "file", at: data("agents.json") },
      { key: "agent-skills", kind: "file", at: data("agent-skills.json") },
    ],
    counts: { part: "skills", one: "skill", many: "skills" },
  },
  {
    id: "notes",
    label: "Notes",
    says: "Enio's notes.",
    parts: [{ key: "notes", kind: "tree", at: work(".notes") }],
    counts: { part: "notes", one: "file", many: "files" },
  },
  {
    id: "library",
    label: "Library",
    says: "The documents you put in the library.",
    parts: [{ key: "library", kind: "tree", at: work("library") }],
    counts: { part: "library", one: "document", many: "documents" },
  },
  {
    id: "assets",
    label: "Assets",
    says: "What Enio made for you, the files you attached, and the older files at the top of the workspace. Installed packages (node_modules) are left out.",
    parts: [
      { key: "assets", kind: "each", at: work("assets") },
      { key: "attachments", kind: "tree", at: work("attachments") },
      { key: "workspace", kind: "loose", at: work() },
    ],
    counts: { part: "assets", one: "asset", many: "assets" },
  },
  {
    id: "faces",
    label: "Faces",
    says: "The photo faces you made, the 3D head, and which one is shown.",
    parts: [
      { key: "faces", kind: "each", at: data("avatar", "faces") },
      // avatar.json and the head's own files. Not build/ and models/: those are installed.
      { key: "avatar", kind: "loose", at: data("avatar") },
    ],
    counts: { part: "faces", one: "photo face", many: "photo faces" },
  },
  {
    id: "meetings",
    label: "Meetings",
    says: "Meeting recordings and what was written from them.",
    parts: [{ key: "meetings", kind: "each", at: data("meetings") }],
    counts: { part: "meetings", one: "meeting", many: "meetings" },
  },
  {
    id: "settings",
    label: "Settings",
    says: "Enio's manner and the editor it hands code to.",
    parts: [
      { key: "personality", kind: "file", at: data("personality.json") },
      { key: "editor", kind: "file", at: data("apps.json") },
    ],
    counts: { one: "file", many: "files" },
  },
  {
    id: "mcp",
    label: "MCP servers",
    says: "The MCP servers you set up. Each is a command Enio starts.",
    parts: [{ key: "mcp", kind: "file", at: () => config.mcpConfigPath }],
    holdsKeys: mcpHoldsKeys,
    counts: { one: "file", many: "files" },
  },
  {
    id: "adapters",
    label: "Trained adapters",
    says: "What a training run produced for Enio's own model. Large, and only of use with the same model.",
    parts: [{ key: "adapters", kind: "each", at: data("adapters") }],
    counts: { part: "adapters", one: "model's adapters", many: "models' adapters" },
  },
  {
    id: "keys",
    label: "Accounts, keys and logins",
    says: "Your connected accounts, the keys saved for cloud models, and the website logins made with enio login. Whoever has the file can act as you with them: it is not encrypted.",
    parts: [
      { key: "accounts", kind: "file", at: data("accounts.json") },
      { key: "cloud", kind: "file", at: data("cloud.json") },
      { key: "browser", kind: "file", at: data("browser-state.json") },
    ],
    secret: true,
    counts: { one: "file", many: "files" },
  },
];

export const groupById = (id: string): Group | undefined => GROUPS.find((g) => g.id === id);

/** Whether a group is one whose file lets its holder act as the person. */
export const isSecret = (group: Group): boolean => !!group.secret || !!group.holdsKeys?.();

/** One file of a part: which thing it belongs to, and its place under the part. */
export interface PartFile {
  /** What is replaced together: an entry's name for `each`, the file's own place otherwise, "" for a single file. */
  unit: string;
  /** Segments under the part's place. Empty for a single file. */
  rel: string[];
  abs: string;
  size: number;
}

/**
 * Never taken, wherever it is: packages a command puts back, the Finder's
 * own file, and a database's sidecars (a database is copied as a whole one,
 * see `data-export.ts`).
 */
const skipped = (name: string): boolean => name === "node_modules" || name === ".DS_Store" || /\.db-(wal|shm)$/.test(name);

function under(dir: string, rel: string[], unit: string | null, out: PartFile[]): void {
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return;
  }
  for (const name of names) {
    if (skipped(name)) continue;
    const abs = join(dir, name);
    let st;
    try {
      // lstat: a link is never followed. Followed, it could bring in a
      // folder from anywhere, or lead back to where the walk began.
      st = lstatSync(abs);
    } catch {
      continue;
    }
    const at = [...rel, name];
    if (st.isDirectory()) under(abs, at, unit, out);
    else if (st.isFile()) out.push({ unit: unit ?? at.join("/"), rel: at, abs, size: st.size });
  }
}

/** The files of a part as they are on this computer now. A part that is not there has none. */
export function filesOf(part: Part): PartFile[] {
  const root = part.at();
  const out: PartFile[] = [];
  if (part.kind === "file") {
    try {
      const st = lstatSync(root);
      if (st.isFile()) out.push({ unit: "", rel: [], abs: root, size: st.size });
    } catch {
      /* Not there: nothing to take. */
    }
    return out;
  }
  if (part.kind === "tree") {
    under(root, [], null, out);
    return out;
  }
  let names: string[];
  try {
    names = readdirSync(root).sort();
  } catch {
    return out;
  }
  for (const name of names) {
    if (skipped(name) || part.not?.includes(name)) continue;
    const abs = join(root, name);
    let st;
    try {
      st = lstatSync(abs);
    } catch {
      continue;
    }
    if (st.isFile()) out.push({ unit: name, rel: [name], abs, size: st.size });
    else if (st.isDirectory() && part.kind === "each") under(abs, [name], name, out);
  }
  return out;
}

/** How many rows each of a group's tables holds. A table this database has not got is left out. */
export function rowsOf(group: Group): Record<string, number> {
  const rows: Record<string, number> = {};
  if (!group.tables?.length || !existsSync(join(config.dataDir, "memory.db"))) return rows;
  const db = getDb();
  const there = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((r) => r.name));
  for (const table of group.tables) {
    if (!there.has(table)) continue;
    rows[table] = (db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n;
  }
  return rows;
}

/** What a group amounts to, here or in a file. */
export interface Amount {
  /** The number beside the group: conversations, apps, files. */
  count: number;
  files: number;
  bytes: number;
  rows: Record<string, number>;
}

/** The number beside a group, from its rows and the things of each part. */
export function countOf(group: Group, rows: Record<string, number>, units: Record<string, number>, files: number): number {
  if (group.counts.table) return rows[group.counts.table] ?? 0;
  if (group.counts.part) return units[group.counts.part] ?? 0;
  return files;
}

export const nothing = (amount: Amount): boolean => amount.files === 0 && Object.values(amount.rows).every((n) => n === 0);

export function amountHere(group: Group): Amount {
  const rows = rowsOf(group);
  const units: Record<string, number> = {};
  let files = 0;
  let bytes = 0;
  for (const part of group.parts ?? []) {
    const found = filesOf(part);
    units[part.key] = new Set(found.map((f) => f.unit)).size;
    files += found.length;
    bytes += found.reduce((sum, f) => sum + f.size, 0);
  }
  return { count: countOf(group, rows, units, files), files, bytes, rows };
}

export interface Held extends Amount {
  id: string;
  label: string;
  says: string;
  secret: boolean;
  one: string;
  many: string;
  /** Nothing of it is here, so there is nothing to tick. */
  empty: boolean;
}

/** Every group with what this computer holds of it, for the tick list. */
export function surveyHere(): Held[] {
  return GROUPS.map((group) => {
    const amount = amountHere(group);
    return {
      id: group.id,
      label: group.label,
      says: group.says,
      secret: isSecret(group),
      one: group.counts.one,
      many: group.counts.many,
      ...amount,
      empty: nothing(amount),
    };
  });
}
