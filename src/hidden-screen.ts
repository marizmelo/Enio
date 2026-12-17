import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { openAsked } from "./open-asked.js";
import type { PlanKind } from "./plans.js";
import { pressesInApp, takesKeyboard } from "./plan-front.js";
import { axBridgePython } from "./tools/ax.js";

/**
 * Where Enio does its work on this computer: on the person's screen, as it
 * always has, or on a hidden screen of its own that no monitor shows.
 *
 * The owner asked (15 December 2026) for Enio's work to stop landing on
 * their screens, for a sign of what is on the hidden one, for a way to
 * bring it to them, and for all of it by voice too. The screen is a
 * display made with a private CoreGraphics class and held by a helper
 * process (scripts/hidden_screen.py, which says how and what was
 * measured); this file is the setting, that process's life, and what a
 * plan's run tells it.
 *
 * What goes there is decided here, by the harness, never by a model: an
 * app a run names (planApps), that was not running when the run began,
 * that the person did not ask to see (openAsked on the request the plan
 * was written for, and on the reply before it when the plan was
 * proposed), and that starts while the run goes on. An app the
 * person had open stays where it is, and a plan of nothing but opens is
 * an app the person approved opening, so it opens on their screen: one
 * an earlier run kept comes back to them, and so does one they ask
 * open_app for.
 *
 * It is the person's setting and nothing else's. Only a press in the
 * window, the person's own words read by a closed grammar
 * (screen-ask.ts), or a request to the authed route changes it; no tool,
 * turn of a model, automation or schedule does (hidden-screen.test.ts
 * walks the sources for it). Machine state, like
 * desktop control: it says how this computer behaves, so it is not
 * exported and not loaded.
 *
 * One process holds it: `enio serve`, the agent the window talks to, and
 * only the first of those on its state folder (holdScreenHere), which is
 * the computer's own unless something points it elsewhere, as every test
 * suite does with ENIO_MACHINE_STATE_DIR. A plan run
 * anywhere else (the terminal's chat, a schedule fired by `enio daemon`,
 * a second `enio serve`) works on the person's screen whatever the
 * setting says, and the words that switch it point to the app or say
 * another Enio holds it.
 *
 * Everything degrades. On a Mac that cannot make the screen, or before it
 * has started, or after its helper has gone, a run works on the person's
 * screen as before, and the reason is kept for the window to say. Nothing
 * here can fail a plan.
 */

export type ScreenWhere = "mine" | "hidden";
export type ScreenStatus = "off" | "starting" | "on" | "failed";

export interface ScreenApp {
  /** The name its bundle has, when another than the one it calls itself:
   *  "Visual Studio Code" for an app whose menu bar says Code. The one a
   *  person says, and the one `open -a` takes. */
  full?: string;
  pid: number;
  name: string;
  windows: number;
}

export interface ScreenState {
  where: ScreenWhere;
  status: ScreenStatus;
  /** Why it is not on when it should be, or why it cannot be, in a sentence. */
  reason: string | null;
  /** Whether this computer can have one at all; `reason` says why not. */
  can: boolean;
  apps: ScreenApp[];
  /** A plan is running on it now. */
  working: boolean;
  /** Another Enio on this computer holds it: this one asks again every
   *  few seconds and may take it over, so a window looks often too. */
  elsewhere: boolean;
}

/** A plan step, as much of one as this needs. */
export interface ScreenStep {
  script: string;
  kind?: PlanKind;
}

const SETTING_FILE = "screen.json";

export function screenWhere(): ScreenWhere {
  try {
    const parsed = JSON.parse(readFileSync(join(config.machineStateDir, SETTING_FILE), "utf8")) as { where?: unknown };
    return parsed && parsed.where === "hidden" ? "hidden" : "mine";
  } catch {
    return "mine";
  }
}

function storeWhere(where: ScreenWhere): void {
  mkdirSync(config.machineStateDir, { recursive: true });
  writeFileSync(join(config.machineStateDir, SETTING_FILE), JSON.stringify({ where }, null, 2) + "\n");
}

/* ---------- which apps a plan names ----------------------------------- */

const unescaped = (s: string) => s.replace(/\\(.)/g, "$1");
// An app is named by its name or by the path to its bundle, which `open
// -a`, `tell application` and JXA all take, so each of these reads as far
// as a path can run. Cut at 80, a quoted path was no app at all and a bare
// one was its first 80 characters, another name. `bundleName` is where a
// path becomes the name, and `uniq` where a name is held to its length.
const AS_APP = /\b(?:application|process)\s+"((?:[^"\\]|\\.){1,1024})"/g;
const JXA_APP = /\bApplication\(\s*["']([^"'\n]{1,1024})["']\s*\)/g;
// The bridge's own commands, as compileAction writes them: the app is the
// first word handed over after the command.
const BRIDGE_APP = /& " (?:press|menu|settext|tree) " & quoted form of "((?:[^"\\]|\\.){1,80})"/g;
// The harness's open step, in front or behind (tools/ax.ts), one line of
// it: a saved script or a greenlit one is its steps joined by line ends.
const HARNESS_OPEN = /^do shell script "open (?:-g )?-a " & quoted form of "((?:[^"\\]|\\.)+)"$/gm;
// A shell `open -a <app>`, wherever it stands: a shell step, a `do shell
// script` string, a Python string.
const SHELL_OPEN = /(?:^|[\s;&|(`'"])open\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*a\s+(?:"([^"\n]{1,1024})"|'([^'\n]{1,1024})'|([^\s;&|"'\\)]{1,1024}))/g;
// A shell step that is one `open -a <app>` and nothing else, with at most
// the one thing it opens in the app: the harness's step that goes to a
// page (`open -a 'Safari' 'https://…'`, tools/desktop.ts) is this.
const WORD = String.raw`(?:'[^'\n]*'|"[^"\n$\x60\\]*"|[^\s'"$\x60;&|<>()\\]+)`;
const ONLY_OPEN = new RegExp(String.raw`^\s*open(?:\s+-[a-zA-Z]+)*\s+-[a-zA-Z]*a\s+(${WORD})(?:\s+${WORD})?\s*$`);
// The same as a Python argument list: ["open", "-g", "-a", "Notes"].
const PY_ARGV = /\[\s*["']open["']\s*,([^\]]*)\]/g;
const PY_ARGV_APP = /["']-[a-zA-Z]*a["']\s*,\s*["']([^"'\n]{1,1024})["']/;

const unquoted = (word: string) => (/^(['"]).*\1$/s.test(word) ? word.slice(1, -1) : word);

/**
 * The apps a step opens when opening them is all it does, or null: the
 * harness's own open (every line of it, for a script of several), and a
 * shell `open -a` with at most one thing to open in the app, which is how
 * the harness goes to a page. A model's shell step that only opens an app
 * is the same act and is read the same.
 */
export function opensOnly(step: ScreenStep): string[] | null {
  const script = step.script ?? "";
  if ((step.kind ?? "applescript") === "applescript") {
    const lines = script.split("\n").filter((line) => line.trim());
    if (lines.length === 0) return null;
    const names: string[] = [];
    for (const line of lines) {
      const m = /^do shell script "open (?:-g )?-a " & quoted form of "((?:[^"\\]|\\.)+)"$/.exec(line.trim());
      if (!m) return null;
      names.push(unescaped(m[1]!));
    }
    return uniq(names);
  }
  if (step.kind !== "shell") return null;
  const m = ONLY_OPEN.exec(script);
  return m ? uniq([unquoted(m[1]!)]) : null;
}

/**
 * An app by the name its bundle has, however a step named it: "TextEdit",
 * "/Applications/TextEdit.app". The helper knows a process by that name
 * and reads what it is told the same way (`app_name` in
 * scripts/hidden_screen.py), and whether the person asked for an app is
 * read off its name (`openAsked`): read off a path, "open my applications
 * folder" asked for every app in it. A path was passed on whole and held
 * to a name's 80 characters, so an app opened from a folder deep enough
 * was no app of the run's and stayed on the person's screen. The real
 * helper's own test opens one from the temp folder, a path of 103.
 */
function bundleName(raw: string): string {
  const name = raw.trim().replace(/\/+$/, "");
  return name
    .slice(name.lastIndexOf("/") + 1)
    .replace(/\.app$/i, "")
    .trim();
}

function uniq(names: string[]): string[] {
  const seen = new Map<string, string>();
  for (const raw of names) {
    if (/[\n\r]/.test(raw)) continue;
    const name = bundleName(raw);
    if (!name || name.length > 80) continue;
    if (!seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  }
  return [...seen.values()];
}

/** The apps a step opens with `open -a`, the harness's open step included:
 *  `open` returns before the app has started, so the helper waits for them. */
export function appsOpenedBy(step: ScreenStep): string[] {
  const script = step.script ?? "";
  const applescript = (step.kind ?? "applescript") === "applescript";
  const out: string[] = [];
  // The harness's open lines are read whole and taken out first: read as a
  // shell `open` inside a joined script, the name came out as the words
  // after its quote, "& quoted form of".
  const rest = applescript
    ? script.replace(HARNESS_OPEN, (_line, name: string) => {
        out.push(unescaped(name));
        return "";
      })
    : script;
  const text = applescript ? rest.replace(/\\"/g, '"') : rest;
  for (const m of text.matchAll(SHELL_OPEN)) {
    const name = m[1] ?? m[2] ?? m[3] ?? "";
    if (!name.trimStart().startsWith("&")) out.push(name);
  }
  for (const m of text.matchAll(PY_ARGV)) {
    const app = PY_ARGV_APP.exec(m[1] ?? "");
    if (app) out.push(app[1]!);
  }
  return uniq(out);
}

/**
 * Every app a plan names: the ones it opens, the ones its AppleScript or
 * JXA tells, the ones the bridge acts in. Read off the text, which is what
 * runs. A name this misses is an app left on the person's screen, which is
 * where every app went before the hidden screen, so a miss is never worse
 * than that.
 */
export function planApps(steps: ScreenStep[]): string[] {
  const out: string[] = [];
  for (const step of steps) {
    const script = step.script ?? "";
    out.push(...appsOpenedBy(step));
    for (const m of script.matchAll(BRIDGE_APP)) out.push(unescaped(m[1]!));
    for (const m of script.matchAll(AS_APP)) out.push(unescaped(m[1]!));
    for (const m of script.matchAll(JXA_APP)) out.push(m[1]!);
  }
  return uniq(out).filter((name) => name.toLowerCase() !== "system events");
}

/** What a run is told besides its steps. `also`: apps the caller knows
 *  the run is for that its text may not name (the app picked on an
 *  automation's computer step). `asked`: apps the harness read as asked
 *  for when the plan was proposed, with the reply before the request in
 *  view ("ok, open it" after "I can open Notes"), which the request alone
 *  no longer says. `watched`: the person is watching this run (a step
 *  tested in the editor, a script tried before it is saved), so it runs
 *  where they are and every app it names is theirs. */
export interface ScreenRunFor {
  also?: string[];
  asked?: string[];
  watched?: boolean;
}

/**
 * What a run may keep on the hidden screen, and what it may not: the
 * apps the person asked to see ("open Notes and add milk") are theirs.
 * A plan of nothing but opens keeps nothing, and every app it opens is
 * asked for: approving it was approving that the app opens where the
 * person is, so a run going on beside it cannot keep that app either, and
 * one an earlier run kept comes back to them. That includes the harness's
 * step that goes to a page, whose request often names no browser at all
 * ("go to apple.com").
 */
export function keptFor(steps: ScreenStep[], request: string | null, run: ScreenRunFor = {}): { names: string[]; asked: string[] } {
  const opened = steps.map(opensOnly);
  if (steps.length > 0 && opened.every((names) => names !== null)) return { names: [], asked: uniq(opened.flatMap((names) => names ?? [])) };
  const names = uniq([...planApps(steps), ...(run.also ?? [])]);
  if (run.watched) return { names, asked: names };
  const before = new Set((run.asked ?? []).map((app) => app.toLowerCase()));
  const asked = names.filter((app) => before.has(app.toLowerCase()) || (request ? openAsked(request, app) : false));
  return { names, asked };
}

/* ---------- the helper that holds the screen --------------------------- */

export function helperPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "hidden_screen.py");
}

let helperOverride: { command: string; args: string[]; wait?: number } | null = null;

/** A stand-in for the helper, for a test: anything that speaks the same
 *  lines, and how long at most to wait for each answer. Null puts the
 *  real one back. */
export function useScreenHelper(helper: { command: string; args: string[]; wait?: number } | null): void {
  helperOverride = helper;
  cannotMake = null;
}

/** Why a process cannot have the screen when another holds it. */
export const HELD_ELSEWHERE = "another Enio running on this computer holds it";

let holder = false;
let elsewhere = false;
/** The lease while this process holds it: the state folder, opened with
 *  the kernel's lock on it. */
let lease: number | null = null;
/** Why this process holds the screen with no lease, said once in the log:
 *  the fallback is right, and must not be silent. */
let leaseless: string | null = null;
/** Asking again for the lease while another Enio holds it, or looking at
 *  it now and then while this one does. */
let leaseTimer: NodeJS.Timeout | null = null;
/** Moves on every holdScreenHere: an ask in flight from before is nobody's. */
let leaseTurn = 0;
/** Why this Mac cannot make the screen, said by a helper that tried: the
 *  same at every try, so nothing offers to try again. */
let cannotMake: string | null = null;

/** How long between asking again for a lease another Enio holds, and
 *  between looks at one held. A test makes them short. */
export interface LeaseTiming {
  retry: number;
  check: number;
}
const LEASE_TIMING: LeaseTiming = { retry: 5_000, check: 5_000 };
let leaseTiming: LeaseTiming = { ...LEASE_TIMING };

// macOS's O_EXLOCK (<fcntl.h>): an flock(2) lock taken by the open itself,
// so there is no moment when the folder is this process's and not locked.
const O_EXLOCK = 0x20;
// O_SEARCH (O_EXEC | O_DIRECTORY): the folder opened to be searched and
// not read, so the lock asks for what reading the setting in it asks for
// and no more. Opened for reading, a folder a person had made searchable
// only could not be locked while its setting could still be read, and a
// second Enio held a screen beside the first.
const O_SEARCH = 0x40000000 | constants.O_DIRECTORY;

/** The folder opened with its lock, to be searched; opened for reading
 *  where the kernel refuses the flag, which an older macOS than the one
 *  that documents it may do (nobody has run one). */
function lockedOpen(path: string): number {
  try {
    return openSync(path, O_SEARCH | O_EXLOCK | constants.O_NONBLOCK);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EINVAL") throw err;
    return openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | O_EXLOCK | constants.O_NONBLOCK);
  }
}

/** Where the lease is: this computer's state folder itself, where the
 *  setting is kept, so every process that shares the setting asks for the
 *  same lease, by whatever path it reaches the folder. */
function leasePath(): string {
  return config.machineStateDir;
}

/**
 * Take the lease, or learn that another process has it: the state folder,
 * opened with the kernel's lock on it. The kernel gives the lock to one
 * process at a time, in the open itself, and takes it back when that
 * process ends, however it ends, and not when a program it started goes
 * on running (what Node opens is closed on exec). "none", with the
 * system's reason, where no lock could be had: a folder this process is
 * shut out of or that is not there, a file system with no locks, no
 * descriptors left.
 *
 * The folder is made only when `make` says so, at boot. A look or an ask
 * that made it again put an empty folder where a person had just moved
 * theirs away, and the person's own, moved back with mv, went inside it.
 *
 * It was a socket in the temp folder, and then a file in this folder, and
 * every way those went wrong was a file outliving or overtaking a
 * process: two Enios that found the same stale socket held the screen for
 * good, a temp folder of another name was another lease, a lock file left
 * read-only let every Enio hold one, and one removed by hand let a second
 * Enio in while the first went on holding the one it had (DECISIONS.md,
 * "A fifth review" and the two after it).
 */
function takeLease(path: string, make = false): { got: "held"; fd: number } | { got: "elsewhere" } | { got: "none"; why: string } {
  try {
    if (make) mkdirSync(path, { recursive: true });
    return { got: "held", fd: lockedOpen(path) };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? "an unknown error";
    return code === "EAGAIN" ? { got: "elsewhere" } : { got: "none", why: code };
  }
}

/** The lease given back: the lock goes when the folder is closed. */
function letGo(fd: number): void {
  try {
    closeSync(fd);
  } catch {
    /* Closed already. */
  }
}

/** Held with no lease, and said so in the log once: the first time, and
 *  again only after a lease was had in between. */
function heldWithout(why: string): void {
  if (leaseless === null) console.log(`  hidden screen: held here with no lease (${why}); asked for again every few seconds`);
  leaseless = why;
}

/** Whether the lease's path still names the folder this process holds
 *  the lock on: moved away and made again, it is a folder another
 *  process can lock. */
function stillAtPath(path: string, fd: number): boolean {
  try {
    const at = statSync(path);
    const held = fstatSync(fd);
    return at.ino === held.ino && at.dev === held.dev;
  } catch {
    return false;
  }
}

/** Whether another folder than the one this process holds the lock on is
 *  at the lease's path: false when its own is there, and when none is. A
 *  lock met there is somebody else's only then. A folder moved away and
 *  back between a look's two questions is its own lock met again: asked
 *  once more just after, it was let go ten times in six seconds of that,
 *  because the folder could be away again by then.
 *
 *  A path that will not say what is at it is no folder only when that is
 *  what it says. A folder can be locked, and its setting read, while
 *  nothing may read its attributes (an ACL that denies that): put where
 *  the held one was and locked by another Enio, it was read as no folder,
 *  and the holder kept its screen beside that one's for as long as both
 *  ran. So a refusal is another's folder when the held one can still be
 *  asked about, which its own refusing the same way could not be. */
function anotherAtPath(path: string, fd: number): boolean {
  let at;
  try {
    at = statSync(path);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    try {
      fstatSync(fd);
      return true;
    } catch {
      return false;
    }
  }
  try {
    const held = fstatSync(fd);
    return at.ino !== held.ino || at.dev !== held.dev;
  } catch {
    return true;
  }
}

/** The lease's comings and goings, one at a time: a retry in flight when
 *  a test lets go, or a look at it while it is taken again, would each
 *  act on the other's lease. */
let leaseLine: Promise<unknown> = Promise.resolve();
function leaseInLine<T>(act: () => Promise<T>): Promise<T> {
  const next = leaseLine.then(act, act);
  leaseLine = next.catch(() => undefined);
  return next;
}

function stopWatching(): void {
  if (leaseTimer) clearTimeout(leaseTimer);
  leaseTimer = null;
}

/** Looked at every few seconds while it is held (lookAtLease), with a
 *  lease or without one. */
function watchLease(path: string, turn: number): void {
  stopWatching();
  leaseTimer = setTimeout(() => {
    leaseTimer = null;
    void leaseInLine(() => lookAtLease(path, turn)).then(() => {
      if (turn === leaseTurn && holder && !leaseTimer) watchLease(path, turn);
    });
  }, leaseTiming.check);
  leaseTimer.unref();
}

/** Held now: at the start, or taken over from an Enio that quit. A screen
 *  the person chose is made, as the boot would have made it. */
function nowHolding(path: string, turn: number): void {
  holder = true;
  elsewhere = false;
  watchLease(path, turn);
  makeIfChosen();
}

/** The screen made when the setting asks for it and none is on or being
 *  made: at the start, at a takeover, and when a look takes the lock of
 *  the folder now at the path, whose setting this process may never have
 *  read (it could not be read at boot, or the folder was made again). One
 *  that failed is not made again here: Try again is the person's. */
function makeIfChosen(): void {
  if (screenWhere() !== "hidden" || status !== "off") return;
  void startHiddenScreen().then((on) => {
    if (!on) console.log(`  hidden screen: not on (${screenState().reason ?? "unknown"})`);
  });
}

/** The screen let go because the folder now at the path does not ask for
 *  one, as when the person chooses their own screen: what was kept is
 *  brought back, then the screen goes. Made again empty (any `enio`
 *  command's boot makes one), the folder said the person's screen while
 *  the helper went on holding the display and what was kept on it, and
 *  the window, told "mine", drew no indicator and no Bring here. In its
 *  turn, and not if the person chose the hidden screen while it waited. */
function letGoUnchosen(): Promise<void> {
  return inTurn(async () => {
    if (screenWhere() === "hidden") return;
    await bringHere(null, { forward: false });
    await stopNow();
  });
}

/** Another Enio holds it: asked again now and then, and taken over once
 *  that one has gone, as a process started then would take it. Taken
 *  only when the lock is had: one held a moment ago is somebody's still,
 *  so an error on the way (a folder made unreadable for a moment, no
 *  descriptors left) is a reason to ask again, never to hold without it. */
function askAgainLater(path: string, turn: number): void {
  holder = false;
  elsewhere = true;
  stopWatching();
  leaseTimer = setTimeout(() => {
    leaseTimer = null;
    void leaseInLine(async () => {
      if (turn !== leaseTurn) return;
      const took = takeLease(path);
      if (took.got !== "held") return askAgainLater(path, turn);
      lease = took.fd;
      leaseless = null;
      nowHolding(path, turn);
    });
  }, leaseTiming.retry);
  leaseTimer.unref();
}

/**
 * The lease looked at while the screen is held. Held without one, it is
 * asked for: had, it is kept; held by another Enio, this one lets its
 * screen go, because two holders would be two screens. Held with one, the
 * path is checked to name the folder locked: moved away and made again,
 * the folder at the path is locked again and its setting followed (the
 * screen made when it asks for one, let go when it does not), and when
 * another process locked it first, this one lets its screen go, after an
 * overlap of one look at most.
 */
async function lookAtLease(path: string, turn: number): Promise<void> {
  if (turn !== leaseTurn || !holder) return;
  if (lease !== null && stillAtPath(path, lease)) return;
  const took = takeLease(path);
  if (took.got === "held") {
    if (lease !== null) letGo(lease);
    lease = took.fd;
    leaseless = null;
    // The folder now at the path is the one whose setting counts, both
    // ways: a screen it asks for is made, and one it does not is let go.
    if (screenWhere() !== "hidden" && (status === "on" || status === "starting")) {
      await letGoUnchosen();
      return;
    }
    makeIfChosen();
    return;
  }
  // No answer this time: held as before, with the lock it has or none.
  if (took.got === "none") {
    if (lease === null) heldWithout(took.why);
    return;
  }
  // A lock met through a path that does not show another folder is its own.
  if (lease !== null && !anotherAtPath(path, lease)) return;
  if (lease !== null) letGo(lease);
  lease = null;
  askAgainLater(path, turn);
  await stopHiddenScreen();
}

/**
 * Hold the hidden screen in this process: `enio serve`, the agent the
 * window talks to (server.ts), when no other process on this computer
 * holds it. Resolves to whether it is held here now.
 *
 * The setting is a file every process reads, but the screen is a helper
 * that one process holds, so only that one makes it, lets it go and runs
 * plans on it. Anywhere else (the terminal's chat, `enio daemon` firing a
 * schedule) a plan runs on the person's screen, and the words that switch
 * it point to the app. A second `enio serve` on the same state folder (a
 * second window, a scratch agent beside the app) is told another Enio
 * holds it: two would be two helpers, two screens, and a switch in one
 * writing the setting the other reads. It asks again every few seconds,
 * and takes the screen over once the first has gone, making it if the
 * person chose it. Which one holds it is a lease, the kernel's lock on the
 * state folder (takeLease). Where no lock can be had at boot, this process
 * holds the screen all the same, because one screen held is better than
 * none, and goes on asking for the lease: had, it is kept and the screen
 * the setting asks for is made, and held by another, this one lets its
 * screen go.
 *
 * `on` false lets go of the screen and the lease, for a test that stands
 * in for a process that never held it; `timing` is a test's too.
 */
export function holdScreenHere(on = true, timing: Partial<LeaseTiming> = {}): Promise<boolean> {
  const turn = ++leaseTurn;
  stopWatching();
  return leaseInLine(async () => {
    leaseTiming = { ...LEASE_TIMING, ...timing };
    stopWatching();
    if (!on) {
      // The screen first: let go of the lease alone, it would run on with
      // nobody holding it, and a second Enio would make another.
      if (holder) await stopHiddenScreen();
      holder = false;
      elsewhere = false;
      if (lease !== null) letGo(lease);
      lease = null;
      leaseless = null;
      return false;
    }
    if (process.platform !== "darwin") {
      holder = true;
      elsewhere = false;
      return true;
    }
    const path = leasePath();
    if (holder) {
      watchLease(path, turn);
      return true;
    }
    const took = takeLease(path, true);
    if (took.got === "elsewhere") {
      askAgainLater(path, turn);
      return false;
    }
    if (took.got === "held") {
      lease = took.fd;
      leaseless = null;
    } else heldWithout(took.why);
    nowHolding(path, turn);
    return true;
  });
}

export function holdsScreen(): boolean {
  return holder;
}

/** Why this computer cannot have a hidden screen here, or null when it can. */
export function cannotHide(): string | null {
  if (cannotMake) return cannotMake;
  if (elsewhere) return HELD_ELSEWHERE;
  if (helperOverride) return null;
  if (process.platform !== "darwin") return "a hidden screen needs macOS";
  if (!existsSync(axBridgePython())) return "Enio's Python runtime is not installed (install.sh sets it up)";
  if (!existsSync(helperPath())) return "the helper that makes the screen is missing from this install";
  return null;
}

/** One helper process, and the answers it owes. A helper that goes
 *  answers its own with nothing, and never another's: when one helper was
 *  let go and the next was made, the first one's exit had answered the
 *  second's commands and marked the new screen failed. */
interface Helper {
  proc: ChildProcess;
  replies: Map<number, (msg: Record<string, unknown> | null) => void>;
  exited: Promise<void>;
}

let helper: Helper | null = null;
/** Where the screen is, in global points, while it is on. */
let bounds: [number, number, number, number] | null = null;
let status: ScreenStatus = "off";
let reason: string | null = null;
let apps: ScreenApp[] = [];
let working = 0;
let starting: Promise<boolean> | null = null;
let nextId = 1;

const START_WAIT = 15_000;

function asApps(raw: unknown): ScreenApp[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((a): a is Record<string, unknown> => !!a && typeof a === "object")
    .map((a) => ({
      pid: Number(a.pid) || 0,
      name: String(a.name ?? "").slice(0, 80),
      windows: Number(a.windows) || 0,
      ...(typeof a.full === "string" && a.full.trim() ? { full: a.full.slice(0, 80) } : {}),
    }))
    .filter((a) => a.pid > 0 && a.name)
    // By name, whatever order they came in: the window and the reply list them so.
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Making the screen and letting it go, one at a time. Two at once (the
 * switch pressed twice, the words said while a press is answered, the
 * boot's start under the first press) had a helper let go while the next
 * started, its exit taken for the next one's failure, and a helper left
 * running that nothing held. Each waits for the one before, and a helper
 * let go has exited before the next is made.
 */
let switching: Promise<unknown> = Promise.resolve();
function inTurn<T>(act: () => Promise<T>): Promise<T> {
  const next = switching.then(act, act);
  switching = next.catch(() => undefined);
  return next;
}

/** Resolves once every switch already asked for has been made: what is
 *  answered about switching is read after them, so words said while the
 *  screen is being let go are not answered as if it were still on. */
export function screenSettled(): Promise<void> {
  return switching.then(() => undefined);
}

/** Make the screen, if it is not there. Resolves to whether it is on.
 *  Only in the process that holds it (holdScreenHere). */
export function startHiddenScreen(): Promise<boolean> {
  if (!holder) return Promise.resolve(false);
  return inTurn(startNow);
}

async function startNow(): Promise<boolean> {
  if (!holder) return false;
  if (status === "on" && helper) return true;
  const why = cannotHide();
  if (why) {
    status = "failed";
    reason = why;
    return false;
  }
  const command = helperOverride ?? { command: axBridgePython(), args: [helperPath()] };
  status = "starting";
  reason = null;
  apps = [];
  let proc: ChildProcess;
  try {
    proc = spawn(command.command, command.args, { stdio: ["pipe", "pipe", "pipe"] });
  } catch (err) {
    status = "failed";
    reason = `the helper could not be started (${(err as Error).message})`;
    return false;
  }
  let gone!: () => void;
  const own: Helper = { proc, replies: new Map(), exited: new Promise<void>((resolve) => (gone = resolve)) };
  helper = own;
  // The agent is what keeps itself running, never this: a terminal
  // command that ran a plan must be able to exit, and the helper lets
  // the screen go when its stdin closes.
  proc.unref();
  for (const stream of [proc.stdin, proc.stdout, proc.stderr]) (stream as unknown as { unref?: () => void } | null)?.unref?.();
  proc.stdin?.on("error", () => {
    /* A helper that has gone: its exit says so. */
  });
  let said = "";
  proc.stderr?.on("data", (chunk: Buffer) => {
    said = (said + chunk.toString()).slice(-2000);
  });
  const lastSaid = (code: number | null) =>
    said.trim() ? `its helper stopped: ${said.trim().split("\n").at(-1)}` : `its helper stopped (exit ${code ?? "signal"})`;
  // Why this helper went, when it went by itself: macOS taking the screen
  // away, or what it said last.
  let lost: string | null = null;

  let madeAt: [number, number, number, number] | null = null;
  let ready!: (ok: boolean, why?: string) => void;
  const made = new Promise<{ ok: boolean; why?: string }>((resolve) => {
    let settled = false;
    ready = (ok, why) => {
      if (settled) return;
      settled = true;
      resolve({ ok, why });
    };
  });
  const timer = setTimeout(() => ready(false, "macOS did not make the hidden screen in time"), START_WAIT);
  timer.unref();

  proc.on("error", (err) => {
    ready(false, `the helper could not be started (${err.message})`);
    // A process that never ran has no exit to wait for.
    if (proc.pid === undefined) gone();
  });
  createInterface({ input: proc.stdout! }).on("line", (line) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    if (typeof msg.id === "number") {
      const reply = own.replies.get(msg.id);
      own.replies.delete(msg.id);
      reply?.(msg);
      return;
    }
    // Where the screen is, said when it is made and again when it moves:
    // the person's displays arranged again put it somewhere else.
    const at = Array.isArray(msg.bounds) ? msg.bounds.map(Number) : [];
    const where = at.length === 4 && at.every(Number.isFinite) ? (at as [number, number, number, number]) : null;
    if (msg.event === "ready") {
      madeAt = where;
      ready(true);
    }
    else if (msg.event === "failed") {
      const why = String(msg.error ?? "the hidden screen did not start").slice(0, 200);
      // A Mac with no way to make one fails the same way every time.
      if (msg.lasting === true) cannotMake = why;
      ready(false, why);
    }
    // What a helper that is no longer the one held says is nobody's.
    else if (helper !== own) return;
    else if (msg.event === "apps") {
      apps = asApps(msg.apps);
      if (where) {
        madeAt = where;
        if (status === "on") bounds = where;
      }
    }
    else if (msg.event === "gone") lost = reason = "macOS took the hidden screen away";
  });
  proc.on("exit", (code) => {
    lost ??= lastSaid(code);
    for (const reply of own.replies.values()) reply(null);
    own.replies.clear();
    gone();
    ready(false, lost);
    // Let go, or given up on: what the screen is now is the switch's.
    if (helper !== own) return;
    helper = null;
    bounds = null;
    apps = [];
    if (status === "on") {
      status = "failed";
      reason = lost;
    }
  });

  starting = made.then((m) => m.ok);
  const result = await made;
  clearTimeout(timer);
  if (result.ok && helper === own) {
    starting = null;
    status = "on";
    reason = null;
    bounds = madeAt;
    return true;
  }
  // Not made: this helper is nobody's, and it has gone before the next
  // switch, so no two hold a screen at once.
  if (helper === own) helper = null;
  await ending(own);
  starting = null;
  status = "failed";
  reason = (result.ok ? lost : result.why) ?? "the hidden screen did not start";
  apps = [];
  return false;
}

/** A helper ended, and waited for: its input closed, which lets the screen
 *  go, then asked to stop, then made to. */
async function ending(own: Helper): Promise<void> {
  const gone = (ms: number) =>
    Promise.race([own.exited.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms).unref())]);
  try {
    own.proc.stdin?.end();
  } catch {
    /* Already closed. */
  }
  if (await gone(3_000)) return;
  own.proc.kill("SIGTERM");
  if (await gone(2_000)) return;
  own.proc.kill("SIGKILL");
  await gone(1_000);
}

/** Let the screen go. macOS moves what was on it to the main display. */
export function stopHiddenScreen(): Promise<void> {
  return inTurn(stopNow);
}

async function stopNow(): Promise<void> {
  const own = helper;
  helper = null;
  bounds = null;
  status = "off";
  reason = null;
  apps = [];
  if (own) await ending(own);
}

/** One command, and its answer: null when it was refused, was not
 *  answered in `ms`, or there is no helper to ask. The helper answers in
 *  the order it was asked, one command at a time. */
function ask(cmd: string, extra: Record<string, unknown> = {}, ms = 5_000): Promise<Record<string, unknown> | null> {
  const own = helper;
  const input = own?.proc.stdin;
  if (!own || status !== "on" || !input || input.destroyed) return Promise.resolve(null);
  const id = nextId++;
  const wait = Math.min(ms, helperOverride?.wait ?? ms);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      own.replies.delete(id);
      resolve(null);
    }, wait);
    timer.unref();
    own.replies.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg && msg.ok === true ? msg : null);
    });
    try {
      input.write(JSON.stringify({ id, cmd, ...extra }) + "\n");
    } catch {
      own.replies.delete(id);
      clearTimeout(timer);
      resolve(null);
    }
  });
}

/** Whether a point (global, in points, from the main display's top left)
 *  is on the hidden screen: a window there is not one the person can see,
 *  and a screenshot of "the window in front" is not of it. */
export function onHiddenScreen(x: number, y: number): boolean {
  if (status !== "on" || !bounds) return false;
  const [bx, by, bw, bh] = bounds;
  return x >= bx && x < bx + bw && y >= by && y < by + bh;
}

export function screenState(): ScreenState {
  const why = cannotHide();
  return {
    // Held by another Enio, this one works on the person's screen whatever
    // the setting it shares says.
    where: elsewhere ? "mine" : screenWhere(),
    status: why ? "failed" : status,
    reason: why ?? reason,
    can: why === null,
    apps: apps.map((a) => ({ ...a })),
    working: working > 0,
    elsewhere,
  };
}

/* ---------- a plan's run ------------------------------------------------ */

export interface ScreenRun {
  beforeStep(step: ScreenStep): Promise<void>;
  afterStep(): Promise<void>;
  end(): Promise<void>;
}

const ON_THEIR_SCREEN: ScreenRun = {
  beforeStep: async () => {},
  afterStep: async () => {},
  end: async () => {},
};

let nextRun = 1;

// A start, a run's or a step's, can wait behind another run's step end,
// which waits up to six seconds for what that step opened; an end waits
// for what its own step opened.
const IN_LINE_WAIT = 10_000;
const STEP_END_WAIT = 15_000;

/**
 * Tell the helper a run begins, and get back what to tell it around each
 * step. On the person's screen, or with the screen not on, every call does
 * nothing: the run is what it always was. Never throws.
 *
 * Around a step the helper notes which app had the keyboard, and after it
 * gives the keyboard back when an app on the hidden screen is left with
 * it: the person cannot see where their typing would go. Not while a
 * later step presses keys or presses a control in an app (`hold`, read as
 * plan-front.ts reads it for openBehind): that step relies on the app an
 * earlier one brought forward, and given back in between, a model's bare
 * keystrokes would land in the person's app. A later step that only
 * brings its app forward does not hold it: that step brings forward what
 * it needs itself, and held for it, the person's typing in between would
 * go to an app they cannot see. It is given back after the last step
 * that needs it, or when the run ends.
 *
 * Each run has an id, on every command, so two runs at once are told
 * apart. A start not answered in time is a run on the person's screen,
 * and its end is sent all the same: the helper reads in order, so a start
 * it reads late is ended at once and no run stays open in it. A step not
 * answered in time leaves the rest of the run quiet but for its end,
 * which the helper takes as the end of whatever its steps left: one slow
 * answer costs one wait, not one a step.
 */
export async function beginScreenRun(steps: ScreenStep[], request: string | null | undefined, runFor: ScreenRunFor = {}): Promise<ScreenRun> {
  try {
    if (screenWhere() !== "hidden") return ON_THEIR_SCREEN;
    if (status === "starting" && starting) await Promise.race([starting, new Promise((r) => setTimeout(r, 8_000).unref())]);
    if (status !== "on") return ON_THEIR_SCREEN;
    const { names, asked } = keptFor(steps, request ?? null, runFor);
    const run = nextRun++;
    if (!(await ask("run-start", { run, names, asked }, IN_LINE_WAIT))) {
      void ask("run-end", { run });
      return ON_THEIR_SCREEN;
    }
    // Working there is said only of a run that may put something there:
    // one whose apps were all asked for, or that is watched, keeps none.
    const asks = new Set(asked.map((a) => a.toLowerCase()));
    const mayKeep = names.some((n) => !asks.has(n.toLowerCase()));
    if (mayKeep) working++;
    let at = -1;
    let quiet = false;
    let ended = false;
    return {
      beforeStep: async (step) => {
        at++;
        if (quiet) return;
        if (!(await ask("step-start", { run, opens: appsOpenedBy(step) }, IN_LINE_WAIT))) quiet = true;
      },
      afterStep: async () => {
        if (quiet) return;
        const hold = steps.slice(at + 1).some((s) => takesKeyboard(s) === "keys" || pressesInApp(s));
        if (!(await ask("step-end", { run, hold }, STEP_END_WAIT))) quiet = true;
      },
      end: async () => {
        if (ended) return;
        ended = true;
        if (mayKeep) working = Math.max(0, working - 1);
        const said = ask("run-end", { run });
        if (!quiet) await said;
      },
    };
  } catch {
    return ON_THEIR_SCREEN;
  }
}

/** A run of these steps on the screen the setting says, with `body`
 *  running them; the run is ended however the body ends. */
export async function onScreen<T>(
  steps: ScreenStep[],
  request: string | null | undefined,
  body: (screen: ScreenRun) => Promise<T>,
  runFor: ScreenRunFor = {},
): Promise<T> {
  const screen = await beginScreenRun(steps, request, runFor);
  try {
    return await body(screen);
  } finally {
    await screen.end().catch(() => {});
  }
}

/* ---------- bringing it here, and the setting --------------------------- */

// Letters and digits of any script: on a Mac set to Japanese, Notes calls
// itself メモ, and a squeeze to a-z made it nothing, which no name is.
const squeezed = (name: string) => name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const wordsOf = (name: string) => name.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * Whether the words said are a run of a name's words, each the word
 * itself, or the first letters of two or more of them beside a word of
 * the name said whole: "chrome" in Google Chrome, "VS Code" in Visual
 * Studio Code. Never a piece of a word: "bring the text back" is about
 * some text, and TextEdit begins with it. Never first letters alone: "me"
 * is Microsoft Edge's and Microsoft Excel's, and "bring me back" is about
 * nothing on the hidden screen.
 */
function runIn(said: string[], words: string[]): boolean {
  if (!said.length) return false;
  const from = (i: number, j: number, whole: boolean): boolean => {
    if (i === said.length) return whole;
    const w = said[i]!;
    if (words[j] === w && from(i + 1, j + 1, true)) return true;
    const letters = [...w];
    return (
      letters.length >= 2 &&
      j + letters.length <= words.length &&
      letters.every((c, k) => [...words[j + k]!][0] === c) &&
      from(i + 1, j + letters.length, whole)
    );
  };
  return words.some((_, start) => from(0, start, false));
}

/**
 * The apps on the hidden screen a name fits: the one with that name
 * however it is spaced ("text edit"), or else every one that has the
 * words of it ("chrome" for Google Chrome, "VS Code" for Visual Studio
 * Code). An app goes by the name it calls itself and by its bundle's,
 * which is the one a person says: Visual Studio Code calls itself Code.
 * With `whole`, the bundle's name only, the same: said as a thing ("put
 * the code here"), the name an app calls itself or a word of its name is
 * not that app.
 */
export function screenAppsNamed(name: string, among: ScreenApp[] = apps, opts: { whole?: boolean } = {}): ScreenApp[] {
  // As written first, as the helper matches: the menu sends back the name
  // the helper reported, and a name with no letter in it ("★", an app
  // called Stars) squeezes to nothing.
  const written = among.filter((a) => a.name === name || a.full === name);
  if (written.length) return written;
  const want = squeezed(name);
  if (!want) return [];
  if (opts.whole) {
    const app = among.find((a) => squeezed(a.full ?? a.name) === want);
    return app ? [app] : [];
  }
  const same = among.find((a) => squeezed(a.name) === want || (a.full !== undefined && squeezed(a.full) === want));
  if (same) return [same];
  const said = wordsOf(name);
  return among.filter((a) => [a.name, a.full ?? a.name].some((n) => runIn(said, wordsOf(n))));
}

/** The one app on the hidden screen a name means, or null when it fits
 *  none or more than one (screenAppsNamed). */
export function findScreenApp(name: string, among: ScreenApp[] = apps, opts: { whole?: boolean } = {}): ScreenApp | null {
  const fits = screenAppsNamed(name, among, opts);
  return fits.length === 1 ? fits[0]! : null;
}

/** Whether the words are the whole name of one of these apps, however it
 *  is spaced or written. Only the whole name: this says "Nothing called
 *  X is on the hidden screen" in place of the model's answer, and a word
 *  of a name is too often a word: "the file" is not Bluetooth File
 *  Exchange, nor "the photo" Photo Booth, and "Kindle" said of Amazon
 *  Kindle that is not there is left to the model as well. */
export function namesAnApp(name: string, names: string[]): boolean {
  const want = squeezed(name);
  return want !== "" && names.some((n) => squeezed(n) === want);
}

/**
 * Put what is on the hidden screen on the person's: the one app named, or
 * every one. It lands on the display under the pointer, which is where the
 * person is when they press the button or speak. Brought forward unless
 * `forward` is false, because "bring it here" is asking to see it; turning
 * the screen off moves things without bringing several apps forward at
 * once. Once here, an app is the person's again and no run keeps it.
 *
 * `missing` when the name is not on it as far as this process knows;
 * `unanswered` when the helper said nothing, which is not the same as
 * saying nothing was there (an app quit a moment ago).
 */
export async function bringHere(
  app: string | null,
  opts: { forward?: boolean; whole?: boolean } = {},
): Promise<{ brought: string[]; missing?: boolean; unanswered?: boolean }> {
  if (status !== "on") return { brought: [], unanswered: true };
  const target = app ? findScreenApp(app, apps, { whole: opts.whole }) : null;
  if (app && !target) return { brought: [], missing: true };
  const reply = await ask("bring", { app: target?.name ?? null, forward: opts.forward !== false }, 10_000);
  if (!reply) return { brought: [], unanswered: true };
  const brought = Array.isArray(reply.brought) ? (reply.brought as unknown[]).filter((s): s is string => typeof s === "string") : [];
  return { brought };
}

/** The person's choice, kept and acted on: made, or brought back and let
 *  go. Only where the screen is held: kept by another process, the
 *  choice would say one thing and the screen do another. */
export function setScreenWhere(where: ScreenWhere): Promise<ScreenState> {
  if (!holder) return Promise.resolve(screenState());
  // Kept in its turn, with the switch it asks for: pressed off then on,
  // the choice kept is the last one pressed, and so is the screen.
  return inTurn(async () => {
    storeWhere(where);
    if (where === "hidden") {
      await startNow();
    } else {
      await bringHere(null, { forward: false });
      await stopNow();
    }
    return screenState();
  });
}
