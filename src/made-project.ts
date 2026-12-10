import { existsSync, realpathSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { assetsRoot, editorFolder, listAssets } from "./assets.js";
import { adoptConversation } from "./memory/store.js";
import { CAPS, attachPath, createProject, findProject, listProjects, openProject, type Project } from "./project.js";
import { safePath } from "./tools/fs.js";

/**
 * A code folder Enio made, opened as a project by a person's press.
 *
 * "Build me a todo app" made a folder in the asset store with no project
 * round it, and the evening after it was a list of what a code project
 * already has and that folder did not: where a command runs, what a bare
 * path means, a check after an edit, a router that knows this is code.
 * Each was patched for a folder nobody had declared. This is the
 * declaring: the card under the reply, pressed, makes a code project with
 * that one folder attached and opens it.
 *
 * It is a person's act on an authed route and nothing else reaches it: no
 * tool, turn, automation or schedule makes or opens a project
 * (made-project.test.ts walks the sources for that). The folder is worked
 * out from the path by the store, never taken from the request, and only
 * a folder the store holds as code is accepted, so this cannot be turned
 * into "attach any folder".
 */

/** The files that say "a project starts here", by the toolchain that reads them. */
const PROJECT_FILES = ["package.json", "Cargo.toml", "pyproject.toml", "go.mod", "Gemfile", "pom.xml", "build.gradle", "composer.json", "deno.json"];

/**
 * The folder that is the project a file belongs to: the nearest one above
 * it, inside its asset, that holds a toolchain's file; else the asset's
 * own folder as the editor is given it. The owner's asset held two apps,
 * an abandoned first try at the top and the live one in a folder under
 * it, each with a package.json: the project is the one the file is in.
 */
function projectRoot(abs: string): string | null {
  const whole = editorFolder(abs);
  if (!whole) return null;
  for (let dir = dirname(abs); dir.startsWith(whole + sep) || dir === whole; dir = dirname(dir)) {
    if (PROJECT_FILES.some((f) => existsSync(join(dir, f)))) return dir;
    if (dir === whole) break;
  }
  return whole;
}

/** What the store holds at that path, when it is a code folder Enio made. */
export function madeCode(path: string): { folder: string; assetId: string; title: string; request: string } | null {
  let abs: string;
  try {
    abs = safePath(path);
  } catch {
    return null;
  }
  const folder = projectRoot(abs);
  if (!folder) return null;
  const assetId = relative(assetsRoot(), folder).split(sep)[0] ?? "";
  const asset = listAssets().find((a) => a.id === assetId);
  if (!asset || asset.kind !== "code") return null;
  return { folder, assetId, title: asset.title, request: asset.request };
}

/** The project that folder is attached to, if one is. */
export function projectHolding(folder: string): Project | null {
  let real: string;
  try {
    real = realpathSync(folder);
  } catch {
    return null;
  }
  return listProjects().find((p) => p.attachments.some((a) => a.kind === "folder" && a.path === real)) ?? null;
}

const oneLine = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
};

/** A name nobody has: the same name is the same project to `findProject`. */
function freeName(wanted: string): string {
  const base = oneLine(wanted, CAPS.name - 4) || "Project";
  if (!findProject(base)) return base;
  for (let n = 2; n < 100; n++) if (!findProject(`${base} ${n}`)) return `${base} ${n}`;
  return `${base} ${Date.now() % 1000}`;
}

/**
 * Open the made folder as a project: the one it is already attached to,
 * else a new code project of that one folder. The conversation it was
 * pressed in moves into the project when it belongs to none, so the scope
 * and the conversation stay one thing (the window closes a project when an
 * unowned conversation is opened).
 */
export function openMadeAsProject(path: string, conversationId?: string | null): Project {
  const made = madeCode(path);
  if (!made) throw new Error("That is not a code folder Enio made, so there is nothing to open as a project.");
  let project = projectHolding(made.folder);
  if (!project) {
    // The folder's own name: an asset can hold two projects, and its
    // title is read off whichever page the store found first.
    const named = basename(made.folder).replace(/^\d{4}-\d{2}-\d{2}-\d{4}-/, "").replace(/[-_]+/g, " ");
    const created = createProject({
      name: freeName(named),
      type: "code",
      description: made.request ? oneLine(`Made by Enio, asked for as: ${made.request}`, CAPS.description) : "Made by Enio.",
    });
    attachPath(created.id, made.folder, "The code Enio made here.");
    project = created;
  }
  const opened = openProject(project.id);
  if (conversationId) adoptConversation(conversationId, opened.id);
  return opened;
}

const SKIPPED = new Set(["node_modules", "dist", "build", "out", "coverage", "target", "__pycache__", "vendor"]);
const NOT_SOURCE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb|Cargo\.lock|poetry\.lock)$|\.(png|jpe?g|gif|webp|ico|svg|woff2?|ttf|eot|mp[34]|mov|pdf|zip|gz|map|lock)$/i;

/**
 * The files a code folder is made of, as paths inside it: names only, in
 * a fixed order, with what is installed, built or binary left out. Names
 * and not sizes, because this goes in the prompt and a line count would
 * change it on every edit (the model server reuses only what is unchanged
 * from the start of a request).
 */
export function sourceFiles(folder: string, max = 60): string[] {
  const out: string[] = [];
  const visit = (dir: string, depth: number): void => {
    if (out.length >= max || depth > 5) return;
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    const folders: string[] = [];
    for (const name of names) {
      if (name.startsWith(".") || SKIPPED.has(name)) continue;
      const full = join(dir, name);
      try {
        if (statSync(full).isDirectory()) folders.push(full);
        else if (!NOT_SOURCE.test(full) && out.length < max) out.push(relative(folder, full).split(sep).join("/"));
      } catch {
        /* Gone between the listing and the look: not listed. */
      }
    }
    for (const f of folders) visit(f, depth + 1);
  };
  visit(folder, 0);
  return out;
}

const CONFIG = /(^|\/)(package\.json|tsconfig[^/]*\.json|[^/]*\.config\.[cm]?[jt]s|[^/]*rc(\.json)?|Cargo\.toml|pyproject\.toml|go\.mod|Makefile|README[^/]*)$/i;

/**
 * The files to put in front of the coder before its first word, newest
 * edit first, whole and within `capChars`: what is being worked on is what
 * was last changed. Configuration is left for the model to ask for. A file
 * that does not fit is passed over and the next one tried, and never cut:
 * half a file read is a file half remembered.
 */
export function filesToReadFirst(folder: string, capChars: number, max = 4): string[] {
  const sized: Array<{ path: string; at: number; chars: number }> = [];
  for (const path of sourceFiles(folder, 200)) {
    if (CONFIG.test(path)) continue;
    try {
      const st = statSync(join(folder, path));
      sized.push({ path, at: st.mtimeMs, chars: st.size });
    } catch {
      /* Not there now. */
    }
  }
  sized.sort((a, b) => b.at - a.at || a.path.localeCompare(b.path));
  const taken: string[] = [];
  let used = 0;
  for (const f of sized) {
    if (taken.length >= max) break;
    if (f.chars === 0 || used + f.chars > capChars) continue;
    taken.push(f.path);
    used += f.chars;
  }
  return taken;
}

/**
 * A message that is a greeting or an acknowledgement and nothing else: the
 * one kind of coder turn in a code project that is not about the code.
 * Closed and short on purpose. Reading the files for "thanks" costs a
 * second; not reading them for "fix it" or "still not loading CSS" is an
 * edit made blind, so anything this does not recognise is read for.
 */
export function onlyGreets(text: string): boolean {
  return /^\s*(?:hi|hello|hey|yo|thanks|thank you|thx|ty|ok|okay|great|nice|cool|good|perfect|awesome|got it|bye|good (?:morning|afternoon|evening|night))(?:\s+(?:there|enio|again|a lot|so much|very much))?\s*[.!]*\s*$/i.test(
    text,
  );
}

