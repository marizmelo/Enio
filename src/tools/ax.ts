import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config.js";

const run = promisify(execFile);

/**
 * Clicking things by name, not by pixel.
 *
 * The reason desktop control stopped at "scripting only" was that pixel
 * automation needs a vision model able to ground coordinates, and small local
 * VLMs cannot. The accessibility tree sidesteps that entirely: macOS already
 * exposes every button, menu item and field of every window *by name*, so
 * "click Save" needs no coordinates and no eyesight at all.
 *
 * That turns the hard problem into the one this project already knows how to
 * solve. Reading the tree produces a short closed list; acting on it is picking
 * a name out of that list and copying it back. Selection is what a ~1B-active
 * model does reliably -- it is the same transformation behind mac_recipe, the
 * router and memory extraction.
 *
 * It also fails in the right direction. A click by coordinate lands on whatever
 * happens to be at those pixels now, which after any scroll or relayout is the
 * wrong control, silently. A click by name either finds that name in the tree
 * or errors -- so a stale plan does nothing rather than something unintended.
 *
 * Two macOS permissions are involved and they are not the same one. Automation
 * (per app, error -1743) is what mac_recipe already needs. Reading the tree
 * additionally needs Accessibility, granted per launching process in System
 * Settings, and refused with error -1719. Neither can be granted from code,
 * which is correct: they are the consent that protects the user's screen.
 */

/** Cached because the recipe list is assembled synchronously in a tool
 *  description, and because probing spawns a process. Null means not yet
 *  asked -- treated as unavailable, so nothing is offered on a guess. */
let granted: boolean | null = null;

export const assistiveAccessGranted = (): boolean => granted === true;

/**
 * Ask macOS whether this process may read the accessibility tree.
 *
 * Checked up front rather than attempted-and-caught, for the same reason OCR
 * checks its language data up front: a tool that can only fail still burns the
 * model's attention deciding to call it, and the failure arrives too late to
 * pick a different approach. Note the probe answers `false` cleanly rather than
 * erroring, which is what makes it usable as a gate.
 */
export async function probeAssistiveAccess(): Promise<boolean> {
  // The direct question first, when the bridge's interpreter is there to ask
  // it: AXIsProcessTrusted() is the exact predicate every AX call is gated
  // on, where the System Events round-trip needs Automation permission just
  // to ask about Accessibility — a probe that could itself be refused for an
  // unrelated reason.
  try {
    if (existsSync(axBridgePath()) && existsSync(axBridgePython())) {
      const { stdout } = await run(
        axBridgePython(),
        [
          "-c",
          "import ApplicationServices as A, sys; sys.stdout.write('granted' if A.AXIsProcessTrusted() else 'denied')",
        ],
        { timeout: 15_000 },
      );
      const answer = stdout.trim();
      if (answer === "granted" || answer === "denied") {
        granted = answer === "granted";
        return granted;
      }
    }
  } catch {
    /* pyobjc missing or broken — the System Events probe below still answers */
  }
  try {
    const { stdout } = await run(
      "osascript",
      ["-e", "tell application \"System Events\" to get UI elements enabled"],
      { timeout: 10_000 },
    );
    granted = stdout.trim() === "true";
  } catch {
    // No Automation access for System Events either, which fails the same way
    // from the model's point of view: the tree cannot be read.
    granted = false;
  }
  return granted;
}

/** macOS refuses a tree read with "not allowed assistive access" and an app
 *  with -1743. Both are permission problems the message alone does not
 *  explain how to fix.
 *
 *  Matched on the phrase, never the bare number: macOS reuses -1719 for
 *  "Invalid index" too, and Calculator -- which hides its window from
 *  scripting entirely -- produced exactly that, misdiagnosed here as a
 *  missing permission the user had already granted. */
export function permissionHint(message: string): string | null {
  if (/not allowed assistive access/.test(message)) {
    granted = false;
    return (
      `macOS has not granted this app Accessibility access, which is what reading ` +
      `or clicking a window's controls needs.\n\n` +
      `Grant it in System Settings → Privacy & Security → Accessibility, for the ` +
      `app running enio, then try again.`
    );
  }
  if (/not authori[sz]ed|-?1743/.test(message)) {
    return (
      `macOS blocked this app's Automation access.\n\n` +
      `Grant it in System Settings → Privacy & Security → Automation.`
    );
  }
  return null;
}

/* ---------- the direct accessibility bridge ------------------------------ */

/**
 * The same tree, reached without System Events.
 *
 * AppleScript is the obvious door to the accessibility tree and not the only
 * one, and for some apps it is a locked one: Calculator reports zero windows
 * to System Events while sitting on screen, so no click could ever land, and
 * the error it returns shares its code with a missing permission -- a wall
 * that also misdiagnoses itself. The AXUIElement API answers the same
 * question immediately, with every button named and a press that works.
 *
 * So this is not a second way of doing the same thing; it is the ceiling
 * lifting. AppleScript stays as the fallback, because it is what has been
 * tested against every app that already works, and because a capability here
 * degrades rather than fails.
 */
let bridgeReady: boolean | null = null;

export function axBridgePath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "ax_bridge.py");
}

export function axBridgePython(): string {
  return join(config.runtimeDir, ".venv", "bin", "python");
}

export const axBridgeAvailable = (): boolean => bridgeReady === true;

/**
 * Whether the bridge can run at all: an interpreter, pyobjc inside it, and
 * the script itself. Probed once, up front, for the reason OCR is -- a path
 * that can only fail should never be offered, and finding out at call time
 * is finding out too late to choose differently.
 */
export async function probeAxBridge(): Promise<boolean> {
  try {
    if (!existsSync(axBridgePath()) || !existsSync(axBridgePython())) {
      bridgeReady = false;
      return false;
    }
    await promisify(execFile)(axBridgePython(), ["-c", "import ApplicationServices, AppKit"], {
      timeout: 15_000,
    });
    bridgeReady = true;
  } catch {
    bridgeReady = false;
  }
  return bridgeReady;
}

export interface AxBridgeResult {
  ok: boolean;
  rows?: string[];
  truncated?: boolean;
  /** Which window the tree came from, when the window has a title. */
  window?: string | null;
  /** False when a press was dispatched but the app never confirmed it —
   *  usually because the press worked and opened something modal. */
  verified?: boolean;
  note?: string;
  error?: string;
}

/** Run the bridge. Always resolves -- a failure is a result, not a throw,
 *  because every caller has an AppleScript path to fall back to. */
export async function axBridge(args: string[]): Promise<AxBridgeResult> {
  try {
    const { stdout } = await promisify(execFile)(axBridgePython(), [axBridgePath(), ...args], {
      timeout: 30_000,
      maxBuffer: 4_000_000,
    });
    return JSON.parse(stdout) as AxBridgeResult;
  } catch (err) {
    // A non-zero exit still prints JSON on stdout; anything else is the
    // interpreter itself failing.
    const out = (err as { stdout?: string }).stdout;
    if (out) {
      try {
        return JSON.parse(out) as AxBridgeResult;
      } catch {
        /* fall through */
      }
    }
    return { ok: false, error: (err as Error).message };
  }
}

/* ---------- resolving an app name ---------------------------------------- */

/**
 * The apps currently running with a user interface.
 *
 * This is the closed list every UI action is chosen against. Background-only
 * processes are excluded because none of them has a window to click.
 */
export async function runningApps(): Promise<string[]> {
  const stdout = await processNames();
  return stdout
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** System Events' list, asked again when a process ended while it was
 *  being read: that is "Invalid index" (-1719), and a plan was refused
 *  whole with "Could not list running apps" for it while a test suite
 *  started and ended processes beside it. Matched by the phrase, never
 *  the number, which also means no Accessibility grant. */
async function processNames(): Promise<string> {
  for (let tries = 1; ; tries++) {
    try {
      const { stdout } = await run(
        "osascript",
        [
          "-e",
          "tell application \"System Events\" to get name of every process whose background only is false",
        ],
        { timeout: 15_000 },
      );
      return stdout;
    } catch (err) {
      const said = `${(err as { stderr?: string }).stderr ?? ""} ${(err as Error).message}`;
      if (tries >= 3 || !/Invalid index/.test(said)) throw err;
    }
  }
}

/**
 * The running app the model meant, or an error naming the real options.
 *
 * Substring and prefix matching rather than edit distance, which is the right
 * algorithm here and not a shortcut: the model says "Chrome" for "Google
 * Chrome" and "Code" for "VSCodium", and those are seven and six edits away
 * respectively while being unambiguous as substrings. Ambiguity is refused
 * rather than guessed -- picking the wrong window to click in is precisely the
 * mistake that is expensive to undo.
 *
 * A name the word BEGINS and a name that holds it as a whole word are the
 * same strength of match. Ranked apart, with the prefix first, "Chrome" on a
 * machine with Google Chrome and Chrome Remote Desktop Host Uninstaller
 * found one name beginning with it and stopped there: asked to open Chrome,
 * Enio opened the uninstaller, and the person got its "remove Remote
 * Desktop?" alert. Between such matches an app whose name says it is a
 * tool FOR an app (an uninstaller, an updater, a helper) gives way to the
 * app itself, and is never the answer to a word that did not ask for one.
 * Only then: two apps that are both apps are still a question.
 *
 * Only the *resolved* name is ever interpolated into a script. That preserves
 * what makes mac_recipe safe: the string reaching AppleScript comes from the
 * system's own process list, never from the model, so a recipe cannot be
 * talked into running something else by text the model read in a file.
 */
// Only the words that mean "a tool for another app". The first list also
// had host, agent, setup, update, migration, diagnostics and cleaner, which
// are parts of real apps' names: it set Migration Assistant aside so that
// "assistant" silently became Boot Camp Assistant, and refused "midi"
// because Audio MIDI Setup was "not the app itself".
const UTILITY = /\b(?:uninstaller|installer|updater|helper|handler|remover|daemon)\b/i;
/** With a run-together name read as its words: "ZoomUpdater". */
const words = (name: string) => name.replace(/([a-z])([A-Z])/g, "$1 $2");
const isUtility = (name: string) => UTILITY.test(words(name));
/** Whether the request itself asked for that tool: one of the tool words,
 *  as a whole word of the candidate. "installer" is inside "Uninstaller"
 *  and did not ask for it. */
const askedForTool = (want: string, candidate: string) =>
  (want.match(new RegExp(UTILITY.source, "gi")) ?? []).some((word) =>
    new RegExp(`\\b${word}\\b`, "i").test(words(candidate)),
  );

export function resolveApp(
  raw: string,
  apps: string[],
  /** What the list is a list of — "running" for the process list, "installed"
   *  when resolving against what is on disk. Only the error wording changes. */
  what: "running" | "installed" = "running",
): { ok: true; name: string } | { ok: false; reason: string } {
  const want = raw.trim().toLowerCase();
  const listed = `${what === "running" ? "Running" : "Installed"} apps: ${apps.join(", ")}`;
  if (!want) return { ok: false, reason: `Which app? ${listed}` };

  const exact = apps.filter((a) => a.toLowerCase() === want);
  if (exact.length === 1) return { ok: true, name: exact[0]! };

  let onlyTool: string | undefined;
  const escaped = want.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const wholeWord = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`);
  for (const test of [
    (a: string) => a.toLowerCase().startsWith(want) || wholeWord.test(a.toLowerCase()),
    (a: string) => a.toLowerCase().includes(want),
  ]) {
    const all = apps.filter(test);
    if (all.length === 0) continue;
    const proper = all.filter((a) => !isUtility(a));
    const hits = proper.length > 0 ? proper : all;
    if (hits.length > 1) {
      return { ok: false, reason: `"${raw}" matches ${hits.join(", ")}. Which one?` };
    }
    // The only thing by that name here is a tool for an app. Not the
    // answer to a word that did not ask for one: a looser match may still
    // find the app, and if none does the refusal below says what was seen.
    if (proper.length === 0 && !askedForTool(want, hits[0]!)) {
      onlyTool ??= hits[0]!;
      continue;
    }
    return { ok: true, name: hits[0]! };
  }

  return {
    ok: false,
    reason: onlyTool
      ? `"${raw}" is not ${what}. The only match is ${onlyTool}, which is not the app itself; say its full name to mean it. ${listed}`
      : `"${raw}" is not ${what}. ${listed}`,
  };
}

/**
 * The apps in the folders apps are installed in, by the name `open -a`
 * accepts, and nothing else. No process list: that is a question put to
 * System Events, which macOS answers with a permission prompt the first
 * time, and a list a person picks from (a step of an automation in an app
 * on this computer) must not raise one by being opened.
 */
export async function appsOnDisk(): Promise<string[]> {
  const { readdirSync } = await import("node:fs");
  const { homedir } = await import("node:os");
  const names = new Set<string>();
  // Utilities too: Terminal, Activity Monitor and Screenshot live a folder
  // down, and "open Terminal" was answered "not installed".
  for (const dir of [
    "/Applications",
    "/Applications/Utilities",
    "/System/Applications",
    "/System/Applications/Utilities",
    `${homedir()}/Applications`,
  ]) {
    try {
      for (const entry of readdirSync(dir)) {
        if (entry.endsWith(".app")) names.add(entry.slice(0, -4));
      }
    } catch {
      /* A missing directory contributes nothing. */
    }
  }
  return [...names].sort();
}

/**
 * Every app on disk, by the name `open -a` accepts.
 *
 * The closed list open_app chooses from. Scanned rather than typed for the
 * same reason the model-switch list is: a name with a typo in it should be
 * refused against what actually exists, not attempted. The running-process
 * list is folded in because an app launched from a non-standard location is
 * still openable by name once running.
 */
export async function installedApps(): Promise<string[]> {
  const names = new Set<string>(await appsOnDisk());
  try {
    for (const name of await runningApps()) names.add(name);
  } catch {
    /* Automation may be ungranted; the disk scan alone is still a list. */
  }
  return [...names].sort();
}

/* ---------- compiling an action into a script ---------------------------- */

/**
 * Escape for an AppleScript string literal.
 *
 * The characters with escape sequences get them rather than being dropped: a
 * raw newline would end the literal and change what the rest of the script
 * means, and the user is approving that text. The remaining control characters
 * have no sequence and no business in a name, so they go -- an invisible
 * character in an approval sheet is text that reads as one thing and runs as
 * another.
 */
function esc(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")
    // Anything else in the control range has no escape sequence and no
    // business in a control name; leaving it in would put invisible
    // characters into text the user is being asked to approve.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "");
}

/**
 * Keys that can be pressed by name.
 *
 * Deliberately no modifier combinations. Anything worth reaching with a
 * shortcut has a menu item, and clicking the menu item is both more reliable
 * and readable in an approval sheet -- "File > Save" says what will happen in a
 * way "cmd+s" does not. This list is only the keys with no menu equivalent:
 * dismissing a dialog, moving between fields, confirming a sheet.
 */
export const KEY_CODES: Record<string, number> = {
  return: 36,
  enter: 76,
  tab: 48,
  space: 49,
  delete: 51,
  escape: 53,
  left: 123,
  right: 124,
  down: 125,
  up: 126,
};

export type ActionKind = "click" | "menu" | "type" | "key" | "open";

/**
 * How many levels down the accessibility tree to walk.
 *
 * Shared by the click compiler and the window_controls recipe so the thing you
 * can *see* and the thing you can *act on* are the same set — a control listed
 * but unreachable, or reachable but never listed, would be worse than either
 * limit alone. Bounded because a browser's tree is effectively unbounded, and
 * anything nested deeper than this is not something a person names out loud.
 */
export const AX_DEPTH = 8;

/** How many parents a walk may expand, and how many rows it may return.
 *  Budgets, not tuning: a real window can hold thousands of elements, and an
 *  unbudgeted walk does not come back slow, it comes back never -- the shell
 *  timeout kills it and the tool reports an empty error. A truncated list
 *  still says what is truncated; a dead tool says nothing. */
export const AX_PARENT_BUDGET = 150;
export const AX_ROW_BUDGET = 250;

/**
 * Turn a named action into the AppleScript that performs it.
 *
 * Compiled when the plan is *proposed*, not when it is approved, so what gets
 * stored and shown in the approval sheet is the exact text that will run. The
 * alternative -- storing the action and building the script at approval time --
 * would mean the user consents to a description of a script rather than to the
 * script, and this codebase already decided that distinction matters.
 */
const OPEN_FRONT = `do shell script "open -a " & quoted form of "`;
const OPEN_BEHIND = `do shell script "open -g -a " & quoted form of "`;
// What follows either prefix in a step compileAction wrote: the escaped
// name and the quote that closes it, with no unescaped quote between, so
// nothing was added after the name.
const ESCAPED_NAME = /^(?:[^"\\]|\\.)+"$/;

/**
 * An open step as compileAction writes one, made to launch the app behind
 * the person's windows (`open -g`), or null for any other script.
 *
 * Only the harness's own shape: a model's script that says `open` is not
 * rewritten, because the approval sheet shows the text that runs and the
 * person may have read a script the harness did not write. Which plans
 * get this is plan-front.ts's to say.
 */
export function openedBehind(script: string): string | null {
  if (!script.startsWith(OPEN_FRONT)) return null;
  const rest = script.slice(OPEN_FRONT.length);
  return ESCAPED_NAME.test(rest) ? OPEN_BEHIND + rest : null;
}

/** Whether a script is an open step as compileAction writes one, in
 *  front or behind. */
export function isOpenStep(script: string): boolean {
  const rest = script.startsWith(OPEN_FRONT)
    ? script.slice(OPEN_FRONT.length)
    : script.startsWith(OPEN_BEHIND)
      ? script.slice(OPEN_BEHIND.length)
      : null;
  return rest !== null && ESCAPED_NAME.test(rest);
}

export function compileAction(
  kind: ActionKind,
  app: string,
  value: string,
): { ok: true; script: string } | { ok: false; reason: string } {
  const target = value.trim();
  if (!target) return { ok: false, reason: `A ${kind} step needs something to act on.` };

  const a = esc(app);

  if (kind === "open") {
    // The one action whose app need not be running -- opening is how it gets
    // that way -- so the name cannot come from the process list and is model
    // text. esc() keeps it inside the AppleScript literal and `quoted form
    // of` makes it one shell word, so it cannot become a second command.
    //
    // Launched through `open -a` rather than `tell application to activate`,
    // which reads like the obvious way and fails with -600 ("Application
    // isn't running" -- from the verb whose whole job is to change that) in
    // any context not allowed to launch via Apple Events: sandboxed shells,
    // SSH sessions, some LaunchAgents. LaunchServices works in all of them.
    return { ok: true, script: OPEN_FRONT + esc(target) + '"' };
  }

  if (kind === "menu") {
    // "File > Save" is the shape the menu_items recipe prints, so the model
    // copies a line it was just shown rather than composing the two halves.
    const parts = target.split(">").map((p) => p.trim()).filter(Boolean);
    if (parts.length !== 2) {
      return { ok: false, reason: `A menu step looks like "File > Save". Got "${target}".` };
    }
    const [menu, item] = parts as [string, string];
    // The Apple menu is the system's, the same in every app, and where
    // Shut Down and Log Out live. menu_items never lists it and the bridge
    // never presses it, so a step that names it was not copied from the
    // list; refused here, where the plan is still a proposal, rather than
    // left to fail when it runs.
    if (menu.toLowerCase() === "apple") {
      return { ok: false, reason: `The Apple menu is not ${app}'s, and a plan does not choose from it. To open an app, use an "open" step.` };
    }
    // Through the bridge when it is available: AXPress on the menu item
    // runs the command with the app left where it is, so the person's
    // keyboard stays with what they were doing. Tried on a real machine
    // before it was written: Calculator's View > Scientific and TextEdit's
    // File > New both took effect while another app stayed in front.
    // System Events has to bring the app forward to choose from its menu,
    // which is the path left for a Mac without the bridge.
    if (axBridgeAvailable()) {
      const q = (v: string) => `quoted form of "${esc(v)}"`;
      return {
        ok: true,
        script:
          `do shell script ${q(axBridgePython())} & " " & ${q(axBridgePath())} & ` +
          `" menu " & ${q(app)} & " " & ${q(`${menu} > ${item}`)}`,
      };
    }
    return {
      ok: true,
      script:
        `tell application "System Events" to tell process "${a}"\n` +
        `\tset frontmost to true\n` +
        `\tclick menu item "${esc(item)}" of menu "${esc(menu)}" ` +
        `of menu bar item "${esc(menu)}" of menu bar 1\n` +
        `end tell`,
    };
  }

  if (kind === "click") {
    // Through the bridge when it is available, because System Events cannot
    // reach some apps at all -- and still as a *script*, so the approval
    // sheet keeps the property that matters: the text shown is the text that
    // runs. `quoted form of` keeps the app and control names as single shell
    // words, so a name is an argument and can never be a second command. A
    // control that is not there exits non-zero and the step fails, which is
    // the same honest failure the AppleScript walk gives.
    if (axBridgeAvailable()) {
      const q = (v: string) => `quoted form of "${esc(v)}"`;
      return {
        ok: true,
        script:
          `do shell script ${q(axBridgePython())} & " " & ${q(axBridgePath())} & ` +
          `" press " & ${q(a)} & " " & ${q(target)}`,
      };
    }

    // Walked level by level, for the reason recorded on the window_controls
    // recipe: `entire contents` looks like the way to search a whole window
    // and answers with an empty list on real ones, while a whose-clause sees
    // direct children only and every real control is nested. Batched per
    // parent and budgeted for the same reason as the recipe too -- an
    // unbudgeted per-element walk of a real window dies on the timeout.
    // Not finding the name is an explicit error: a click that matched nothing
    // would otherwise report success for having done nothing.
    return {
      ok: true,
      script:
        `tell application "System Events" to tell process "${a}"\n` +
        `\tset frontmost to true\n` +
        `\tset match to missing value\n` +
        `\tset frontier to {window 1}\n` +
        `\tset visited to 0\n` +
        `\trepeat ${AX_DEPTH} times\n` +
        `\t\tset nextF to {}\n` +
        `\t\trepeat with p in frontier\n` +
        `\t\t\tset visited to visited + 1\n` +
        `\t\t\tif visited > ${AX_PARENT_BUDGET} then exit repeat\n` +
        `\t\t\ttry\n` +
        `\t\t\t\tset kids to UI elements of p\n` +
        `\t\t\t\tset kidNames to name of every UI element of p\n` +
        `\t\t\t\trepeat with i from 1 to count of kids\n` +
        `\t\t\t\t\ttry\n` +
        `\t\t\t\t\t\tif item i of kidNames is "${esc(target)}" then\n` +
        `\t\t\t\t\t\t\tset match to item i of kids\n` +
        `\t\t\t\t\t\t\texit repeat\n` +
        `\t\t\t\t\t\tend if\n` +
        `\t\t\t\t\tend try\n` +
        `\t\t\t\t\tset end of nextF to item i of kids\n` +
        `\t\t\t\tend repeat\n` +
        `\t\t\tend try\n` +
        `\t\t\tif match is not missing value then exit repeat\n` +
        `\t\tend repeat\n` +
        `\t\tif match is not missing value then exit repeat\n` +
        `\t\tif visited > ${AX_PARENT_BUDGET} then exit repeat\n` +
        `\t\tset frontier to nextF\n` +
        `\t\tif (count of frontier) is 0 then exit repeat\n` +
        `\tend repeat\n` +
        `\tif match is missing value then error "No control named ${esc(target)} in the front window of ${a}"\n` +
        `\tclick match\n` +
        `end tell`,
    };
  }

  if (kind === "key") {
    const code = KEY_CODES[target.toLowerCase()];
    if (code === undefined) {
      return {
        ok: false,
        reason:
          `"${target}" is not a key this can press. One of: ` +
          `${Object.keys(KEY_CODES).join(", ")}. For anything else, use a menu item.`,
      };
    }
    return {
      ok: true,
      script:
        `tell application "System Events"\n` +
        `\ttell process "${a}" to set frontmost to true\n` +
        `\tdelay 0.2\n` +
        `\tkey code ${code}\n` +
        `end tell`,
    };
  }

  // type. Through the bridge when it is available: setting the field's
  // selected text types at the cursor in the named app whether or not it is
  // frontmost, and structurally refuses password fields — the keystroke
  // path can do neither. Still a script, same reason as click: the approval
  // sheet shows the text that runs.
  if (axBridgeAvailable()) {
    const q = (v: string) => `quoted form of "${esc(v)}"`;
    return {
      ok: true,
      script:
        `do shell script ${q(axBridgePython())} & " " & ${q(axBridgePath())} & ` +
        `" settext " & ${q(a)} & " " & ${q(target)}`,
    };
  }

  // The delay is not superstition: bringing an app forward is asynchronous,
  // and keystrokes sent before it has focus land in whatever was in front a
  // moment ago -- which is the worst possible failure for typing.
  return {
    ok: true,
    script:
      `tell application "System Events"\n` +
      `\ttell process "${a}" to set frontmost to true\n` +
      `\tdelay 0.2\n` +
      `\tkeystroke "${esc(target)}"\n` +
      `end tell`,
  };
}
