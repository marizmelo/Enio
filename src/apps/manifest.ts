import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { config, projectRoot } from "../config.js";
import { parseSkill } from "../skills.js";
import { AppManifest, validateApp, type Collection, type View } from "./schema/app.js";
import { MODULE_CONTRACTS, MODULE_IDS, parseCollectionRef, type ModuleId } from "./schema/modules.js";

/**
 * Enio's own apps, as folders.
 *
 * An app is data, the views of it, and how it is meant to be used: a
 * contact list, a follow-ups log. Notes, the outbox, assets and reminders
 * were each built that way by hand, with a table and a card and a guide of
 * their own; this is the same thing said once, so the next one is a folder
 * and not a feature.
 *
 *   <dataDir>/apps/<id>/
 *     app.json     what it holds and how it is shown (schema/app.ts)
 *     SKILL.md     optional: how to use it, in the skill format
 *     data.db      its rows (records.ts)
 *
 * The folder is the app, rows included. Copy it to back it up or hand it
 * to someone; move it away and the app is gone. That is why an app's rows
 * are not in Enio's memory database: they are the person's data, like
 * their notes and the files Enio made, and those are files of their own.
 *
 * Three rules, each one this codebase's already.
 *
 *   An app adds no tool and no agent. A model this size picks badly past a
 *   handful of either (CLAUDE.md, the 16-tool ceiling), so every app is
 *   served by the same four record tools and reached through one agent;
 *   which app a turn is about is picked by the harness (app-pick.ts).
 *
 *   Installing is a person's act. No tool creates an app, adds a field or
 *   removes one: an app arrives by the window or the CLI copying a folder
 *   in, the way a project is opened.
 *
 *   A folder that does not check is refused whole, with its reason, and
 *   never loaded in part. Everything in a manifest is shown to the model
 *   on a turn in that app, so a field too many is a refusal, not a cut.
 */

export interface InstalledApp {
  id: string;
  manifest: AppManifest;
  dir: string;
  /** The body of SKILL.md: how the app is used, shown on a turn in it. */
  guide: string | null;
  /** Its own collections and the ones it reaches through `uses`, the
   *  latter carrying their `module.collection` ids. */
  collections: Collection[];
  /** Views as declared, and one of every row for a collection that has none. */
  views: View[];
}

export interface AppProblem {
  path: string;
  reason: string;
}

/** Ids that would be read as something else: a route under /apps, or an
 *  agent's name after an @. */
export const RESERVED_APP_IDS = new Set([
  "editor",
  "open",
  "shipped",
  "install",
  "index",
  "computer",
  "enio",
  "keeper",
  "researcher",
  "coder",
  "librarian",
  "mail",
  "planner",
  "operator",
  "generalist",
  // After an @ this is the document pinned in the window (mentions.ts),
  // read before any app is looked for: the message goes to the coder with
  // the file's path where the app was named.
  "canvas",
  // Each of these is a route segment under /apps: an app of that id would
  // be answered by the route and never opened.
  "pending",
  "drafts",
  "removed",
  "authors",
]);

/** How long an app's guide may be: it is in the prompt whole on every turn
 *  in the app. */
export const GUIDE_CAP = 700;

/** One of an app's `words`: a lowercase word or a short phrase. The message
 *  is matched against these as whole words, so anything else never matches
 *  and says nothing about it. */
export const WORD = /^[a-z][a-z' -]{1,39}$/;

export const appsDir = (): string => process.env.ENIO_APPS_DIR ?? join(config.dataDir, "apps");
/** The apps that ship with Enio, to be added. A test that makes one up
 *  points this at its own folder. */
export const shippedAppsDir = (): string => process.env.ENIO_BUILTIN_APPS ?? join(projectRoot, "examples", "apps");

/**
 * What a module's own app must hold, as every reason it does not. The
 * loader refuses on the first; a manifest being checked as a value
 * (check.ts) is told all of them. Empty for an app that is no module.
 */
export function contractIssues(manifest: AppManifest): string[] {
  if (!manifest.module) return [];
  const issues: string[] = [];
  if (manifest.module !== manifest.id) issues.push(`the ${manifest.module} module's app has the module's id`);
  const contract = MODULE_CONTRACTS[manifest.module];
  if (!contract) return [...issues, `the ${manifest.module} module is not shipped yet`];
  // The contract is what every app that uses the module was written
  // against. A field added is fine; one gone or retyped breaks them all.
  for (const [collectionId, fields] of Object.entries(contract.collections)) {
    const collection = manifest.collections.find((c) => c.id === collectionId);
    if (!collection) {
      issues.push(`the ${manifest.module} module needs its "${collectionId}" collection`);
      continue;
    }
    for (const [fieldId, type] of Object.entries(fields)) {
      const field = collection.fields.find((f) => f.id === fieldId);
      if (!field || field.type !== type) issues.push(`the ${manifest.module} module needs ${collectionId}.${fieldId} as ${type}`);
    }
  }
  if (manifest.uses.length > 0) issues.push(`a module does not use another module`);
  return issues;
}

const PLAIN = {};
/** A label inside a reason: on one line, and short. */
const called = (label: string): string => {
  const flat = label.replace(/\s+/g, " ").trim();
  return `"${flat.length > 40 ? `${flat.slice(0, 39)}…` : flat}"`;
};

/**
 * Why an app that was written by hand cannot be loaded for an id it gives,
 * or null: a thing, a field or a choice under a name every object answers
 * to (`constructor`). A row is a plain object, so one that holds nothing
 * under such a field still answers with a function, and that is what was
 * shown where its value goes. Said by the label, which is what the person
 * who wrote the file can find in it.
 *
 * Asked only of an app with no design.json. One made here never gets such
 * an id now (design.ts steps past it), and one made before that has its
 * rows under the id: refused, it would be an app with rows that is gone
 * from the list.
 */
function idAnsweredByAll(manifest: AppManifest): string | null {
  const inherited = (id: string): boolean => id in PLAIN;
  const another = "Enio already uses for something else: give it another";
  for (const collection of manifest.collections) {
    if (inherited(collection.id)) return `${called(collection.label)} has an id ${another}`;
    for (const field of collection.fields) {
      if (inherited(field.id)) return `the field ${called(field.label)} has an id ${another}`;
      if (field.type !== "select" && field.type !== "multiSelect") continue;
      const option = field.options.find((one) => inherited(one.value));
      if (option) return `the choice ${called(option.label)} of ${called(field.label)} has a value ${another}`;
    }
  }
  return null;
}

function readManifest(dir: string, folder: string): { manifest: AppManifest; guide: string | null } {
  const raw: unknown = JSON.parse(readFileSync(join(dir, "app.json"), "utf8"));
  const parsed = AppManifest.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0]!;
    throw new Error(`app.json: ${first.path.join(".") || "(top)"}: ${first.message}`);
  }
  const manifest = parsed.data;
  if (manifest.id !== folder) throw new Error(`id "${manifest.id}" is not its folder's name, "${folder}"`);
  if (RESERVED_APP_IDS.has(manifest.id)) throw new Error(`"${manifest.id}" is a name Enio already uses`);
  // The five module names are spoken for whether or not the module ships
  // yet: an app called "tasks" today would be in the way of the shared one,
  // and every `tasks.<collection>` another app wrote would read its rows.
  if ((MODULE_IDS as readonly string[]).includes(manifest.id) && manifest.module !== manifest.id) {
    throw new Error(`"${manifest.id}" is kept for the shared ${manifest.id.charAt(0).toUpperCase()}${manifest.id.slice(1)} app`);
  }
  if (manifest.words.some((w) => !WORD.test(w))) throw new Error(`"words" are lowercase words or short phrases`);

  const broken = contractIssues(manifest)[0];
  if (broken) throw new Error(broken);
  if (!existsSync(join(dir, "design.json"))) {
    const named = idAnsweredByAll(manifest);
    if (named) throw new Error(named);
  }

  let guide: string | null = null;
  const skill = join(dir, "SKILL.md");
  if (existsSync(skill)) {
    const name = manifest.id.replace(/_/g, "-");
    const read = parseSkill(readFileSync(skill, "utf8"), dir, name);
    if (read.name !== name) throw new Error(`SKILL.md is named "${read.name}"; an app's skill has the app's id, "${name}"`);
    if (!read.body || read.body.length > GUIDE_CAP) throw new Error(`SKILL.md's text is needed, up to ${GUIDE_CAP} characters: it is in the prompt whole`);
    guide = read.body;
  }
  return { manifest, guide };
}

/** One of every row, for a collection the app declared no view of: an app
 *  that is only a table still opens to something. */
function defaultView(collection: Collection): View {
  return {
    id: `all_${collection.id.replace(/\./g, "_")}`,
    label: collection.label,
    type: "table",
    collection: collection.id,
    columns: [],
    computed: [],
    where: [],
    ...(collection.titleField ? { orderBy: { field: collection.titleField, direction: "asc" as const } } : {}),
  };
}

function readFolders(root: string): { found: Array<{ dir: string; manifest: AppManifest; guide: string | null }>; problems: AppProblem[] } {
  const found: Array<{ dir: string; manifest: AppManifest; guide: string | null }> = [];
  const problems: AppProblem[] = [];
  if (!existsSync(root)) return { found, problems };
  let folders: string[];
  try {
    folders = readdirSync(root).sort();
  } catch (err) {
    return { found, problems: [{ path: root, reason: (err as Error).message }] };
  }
  for (const folder of folders) {
    // Dot-folders are Enio's own: where a removed app is kept.
    if (folder.startsWith(".")) continue;
    const dir = join(root, folder);
    try {
      if (!statSync(dir).isDirectory()) continue;
      if (!existsSync(join(dir, "app.json"))) {
        problems.push({ path: dir, reason: "no app.json" });
        continue;
      }
      found.push({ dir, ...readManifest(dir, folder) });
    } catch (err) {
      problems.push({ path: dir, reason: (err as Error).message });
    }
  }
  return { found, problems };
}

/** The manifests of the apps that ship, added or not. Each is read the way
 *  the loader reads a folder, so one that would be refused is not here. */
export const shippedManifests = (): AppManifest[] => readFolders(shippedAppsDir()).found.map((f) => f.manifest);

/** Second pass: what only makes sense across apps. A module an app uses
 *  must be there, and then the whole app is checked with what it reaches. */
function assemble(read: ReturnType<typeof readFolders>): { apps: InstalledApp[]; problems: AppProblem[] } {
  const problems = [...read.problems];
  const modules = new Map<ModuleId, AppManifest>();
  for (const f of read.found) if (f.manifest.module) modules.set(f.manifest.module, f.manifest);
  const apps: InstalledApp[] = [];
  for (const f of read.found) {
    const reachable: Collection[] = [];
    const missing = f.manifest.uses.find((u) => !modules.has(u.module));
    if (missing) {
      problems.push({ path: f.dir, reason: `it uses ${missing.module}, which is not installed` });
      continue;
    }
    for (const use of f.manifest.uses) {
      for (const c of modules.get(use.module)!.collections) reachable.push({ ...c, id: `${use.module}.${c.id}` });
    }
    const issues = validateApp(f.manifest, reachable);
    if (issues.length > 0) {
      problems.push({ path: f.dir, reason: `${issues[0]!.path}: ${issues[0]!.message}` });
      continue;
    }
    const collections = [...f.manifest.collections, ...reachable];
    const viewed = new Set(f.manifest.views.map((v) => v.collection));
    const views = [...f.manifest.views, ...f.manifest.collections.filter((c) => !viewed.has(c.id)).map(defaultView)];
    apps.push({ id: f.manifest.id, manifest: f.manifest, dir: f.dir, guide: f.guide, collections, views });
  }
  return { apps, problems };
}

/**
 * Read fresh when a folder changed, like skills and packs: an app.json
 * edited by hand is the app on the next message. The stamp is the folders'
 * own listing and the two files' times, which is a handful of stats; what
 * it saves is parsing every manifest on each of the dozen places a turn
 * asks which agents exist.
 */
let cached: { stamp: string; value: { apps: InstalledApp[]; problems: AppProblem[] } } | null = null;

function stampOf(root: string): string {
  if (!existsSync(root)) return "none";
  const parts: string[] = [root];
  try {
    for (const folder of readdirSync(root).sort()) {
      if (folder.startsWith(".")) continue;
      for (const file of ["app.json", "SKILL.md"]) {
        try {
          const s = statSync(join(root, folder, file));
          parts.push(`${folder}/${file}:${s.mtimeMs}:${s.size}`);
        } catch {
          /* A folder without the file is part of the stamp by its absence. */
        }
      }
    }
  } catch {
    return "unreadable";
  }
  return parts.join("|");
}

export function loadApps(): { apps: InstalledApp[]; problems: AppProblem[] } {
  const root = appsDir();
  const stamp = stampOf(root);
  if (cached?.stamp === stamp) return cached.value;
  const value = assemble(readFolders(root));
  cached = { stamp, value };
  return value;
}

export const installedApps = (): InstalledApp[] => loadApps().apps;
/** The apps that hold rows: the ones a turn can be about. An app may hold
 *  none at all and only do something on a schedule (automation.ts), and
 *  such an app has no row to add, find or change, so the keeper, the
 *  picker and the record tools are told nothing of it. */
export const appsWithData = (): InstalledApp[] => installedApps().filter((a) => a.manifest.collections.length > 0);
export const appById = (id: string): InstalledApp | null => installedApps().find((a) => a.id === id) ?? null;

/** Where a collection's rows live, and whether this app may change them.
 *  A module's rows are in the module's own app; that is the whole of how
 *  two apps share anything. */
export function homeOf(app: InstalledApp, ref: string): { appId: string; collection: string; access: "read" | "readwrite" } | null {
  if (app.manifest.collections.some((c) => c.id === ref)) return { appId: app.id, collection: ref, access: "readwrite" };
  const parsed = parseCollectionRef(ref);
  const use = parsed ? app.manifest.uses.find((u) => u.module === parsed.module) : undefined;
  if (!parsed || !use) return null;
  const home = appById(parsed.module);
  if (!home?.manifest.collections.some((c) => c.id === parsed.collection)) return null;
  return { appId: home.id, collection: parsed.collection, access: use.access };
}

/** The app a collection's rows live in, by the name the person knows:
 *  from Follow-ups, a person is filled in for Contacts, saved to Contacts
 *  and asked about as one of two in Contacts. Every sentence a person
 *  reads about a row uses this, never the name of the app whose turn it
 *  was. */
export function homeName(app: InstalledApp, ref: string): string {
  const home = homeOf(app, ref);
  return (home ? appById(home.appId)?.manifest.name : null) ?? app.manifest.name;
}

export const collectionOf = (app: InstalledApp, ref: string): Collection | null => app.collections.find((c) => c.id === ref) ?? null;

/** The apps that keep this one from being removed: the ones that use it. */
export const usersOf = (id: string): InstalledApp[] => installedApps().filter((a) => a.manifest.uses.some((u) => u.module === id));

/* ─────────────────────────────────────────────── adding and removing ── */

export interface ShippedApp {
  id: string;
  name: string;
  description: string;
  icon: string;
  uses: Array<{ module: string; access: string; reason: string | null }>;
  installed: boolean;
}

/** What can be added: the apps in the checkout. Checked the way an
 *  installed one is, apart from whether what they use is installed yet,
 *  since adding one adds those too. */
export function shippedApps(): { apps: ShippedApp[]; problems: AppProblem[] } {
  const read = readFolders(shippedAppsDir());
  const have = new Set(installedApps().map((a) => a.id));
  return {
    apps: read.found.map((f) => ({
      id: f.manifest.id,
      name: f.manifest.name,
      description: f.manifest.description,
      icon: f.manifest.icon,
      uses: f.manifest.uses.map((u) => ({ module: u.module, access: u.access, reason: u.reason ?? null })),
      installed: have.has(f.manifest.id),
    })),
    problems: read.problems,
  };
}

/**
 * Add a shipped app: its folder is copied in, and so is each module it
 * uses that is not there yet. Copied, not linked: the installed app is the
 * person's from then on, and an update to the checkout must not change the
 * fields under rows they already have.
 */
export function installApp(id: string): { ok: true; added: string[] } | { ok: false; reason: string } {
  const read = readFolders(shippedAppsDir());
  const wanted = read.found.find((f) => f.manifest.id === id);
  if (!wanted) return { ok: false, reason: `There is no app "${id}" to add.` };
  if (appById(id)) return { ok: false, reason: `${wanted.manifest.name} is already added.` };
  const order: typeof read.found = [];
  for (const use of wanted.manifest.uses) {
    if (appById(use.module)) continue;
    const module = read.found.find((f) => f.manifest.module === use.module);
    if (!module) return { ok: false, reason: `${wanted.manifest.name} uses ${use.module}, which Enio does not ship yet.` };
    order.push(module);
  }
  order.push(wanted);
  mkdirSync(appsDir(), { recursive: true });
  const added: string[] = [];
  for (const f of order) {
    const to = join(appsDir(), f.manifest.id);
    // A folder already there that did not load is the person's, broken or
    // not: it is never written over. Named as it is called in the apps
    // folder, never by where that is on this computer: the window shows
    // this sentence.
    if (existsSync(to)) return { ok: false, reason: `There is already something called "${f.manifest.id}" in your apps folder; it was left as it is.` };
    cpSync(f.dir, to, { recursive: true });
    added.push(f.manifest.id);
  }
  cached = null;
  // Checked as loaded, not as copied: what was added is what the next turn
  // will read.
  const failed = added.find((a) => !appById(a));
  if (failed) {
    const why = loadApps().problems.find((p) => p.path.endsWith(`/${failed}`))?.reason ?? "it did not load";
    return { ok: false, reason: `${failed} was copied in and then refused: ${why}.` };
  }
  return { ok: true, added };
}

/**
 * Take an app away. Its folder, rows included, is moved under `.removed`
 * and not deleted: removing is a click, and the rows are the person's. A
 * module stays while an app uses it, and the refusal names the apps.
 */
export function removeApp(id: string): { ok: true; keptAt: string } | { ok: false; reason: string } {
  const app = appById(id);
  if (!app) return { ok: false, reason: `There is no app "${id}".` };
  const users = usersOf(id);
  if (users.length > 0) {
    return { ok: false, reason: `${app.manifest.name} is used by ${users.map((u) => u.manifest.name).join(" and ")}. Remove ${users.length > 1 ? "those" : "that"} first.` };
  }
  const kept = join(appsDir(), ".removed");
  mkdirSync(kept, { recursive: true });
  const keptAt = join(kept, `${id}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  renameSync(app.dir, keptAt);
  cached = null;
  return { ok: true, keptAt };
}

/** For tests, and for a route that just changed a folder. */
export function forgetLoadedApps(): void {
  cached = null;
}
