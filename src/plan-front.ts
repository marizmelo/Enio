import { isOpenStep, openedBehind } from "./tools/ax.js";
import type { PlanKind } from "./plans.js";

/**
 * Which steps of a plan take the person's keyboard, and the opens that can
 * be left behind their windows when none does.
 *
 * One login has one keyboard focus. A step that brings an app to the front
 * moves the person's typing to it mid-sentence, and a step that presses
 * keys presses them in whatever is in front, which a moment later can be
 * the person's own document. The owner asked for Enio's work to stop doing
 * that (December 2026), and most of a plan no longer needs to: the bridge
 * presses a button, chooses a menu command and fills a field with the app
 * left where it is (ax.ts). What is left is said here, so the approval
 * card can say it, and an app a plan opens stays behind unless something
 * in the plan needs it in front.
 *
 * Read off the step's text, because the text is what runs and the person
 * may have changed it on the sheet. A reason is given only for what is
 * certainly there: a keystroke, an activate, `set frontmost`, a shell
 * `open` without -g or -j. A script it finds nothing in is a model's and
 * can still do what it likes, so finding nothing is never a promise; and
 * a false find only keeps an app in front, which is what every plan did
 * before this. What a step hands a shell as one word (`quoted form of`) is
 * data and is not read: a field filled with "open the door" opens nothing.
 *
 * Held twice: the window draws the same lines from its own copy
 * (desktop/renderer/src/lib/plan-front.js), because a step changed on the
 * sheet is read again before the agent sees it. plan-front.test.ts runs
 * both on the same scripts.
 */

export type FrontReason = "keys" | "front";

/** Keys pressed or the pointer moved: whatever is in front gets them. */
const INPUT = [
  /\bkeystroke\b/i,
  /\bkey\s+code\b/i,
  /\bkey\s+(?:down|up)\b/i,
  // System Events' click at a point on the screen, not on an element.
  /\bclick\s+at\b/i,
  /\bpyautogui\b/i,
  /\bpynput\b/i,
  /\bCGEvent(?:Post|CreateKeyboardEvent|CreateMouseEvent)\b/,
  /\bcliclick\b/i,
];

/** An app brought to the front. `activate` only where AppleScript or JXA
 *  says it: `source .venv/bin/activate` brings nothing forward. */
const FRONT = [
  /\bset\s+frontmost\s+to\s+true\b/i,
  /\bto\s+activate\b/i,
  /^\s*activate\b/im,
  /\bactivate\s+(?:application|app)\b/i,
  /\.activate\(\)/,
];

/** A shell `open` at the start of a command, and the rest of that command. */
const SHELL_OPEN = /(?:^|[;&|(`]|\$\()\s*open\s+([^\n;&|]*)/gm;
/** The shell string of an AppleScript `do shell script "…"`. */
const DO_SHELL = /do shell script\s+"((?:[^"\\]|\\.)*)"/g;
/** A Python string that is a shell command: os.system("open -a Notes"). */
const PY_SHELL = /["'](\s*open\s+[^"'\n]*)["']/g;
/** The same as an argument list: subprocess.run(["open", "-a", "Notes"]). */
const PY_ARGV = /\[\s*["']open["']\s*,([^\]]*)\]/g;
/** -g leaves the app behind, -j launches it hidden: neither brings it forward. */
const STAYS_BEHIND = /(?:^|[\s"',])-[a-zA-Z]*[gj][a-zA-Z]*(?=$|[\s"',])/;
/** AppleScript's one way of handing a shell a word: data, never a command. */
const QUOTED_DATA = /quoted form of "(?:[^"\\]|\\.)*"/g;

const all = (re: RegExp, text: string): string[] => [...text.matchAll(re)].map((m) => m[1] ?? "");

function shellOpensInFront(command: string): boolean {
  return all(SHELL_OPEN, command).some((args) => !STAYS_BEHIND.test(args));
}

function opensInFront(text: string, kind: PlanKind): boolean {
  if (kind === "shell") return shellOpensInFront(text);
  if (kind === "python") {
    return all(PY_SHELL, text).some(shellOpensInFront) || all(PY_ARGV, text).some((args) => !STAYS_BEHIND.test(args));
  }
  return all(DO_SHELL, text).some(shellOpensInFront);
}

/** Why this step takes the person's keyboard, or null when nothing in it
 *  says so. Keys before front: a step that does both is the one to read. */
export function takesKeyboard(step: { script: string; kind?: PlanKind }): FrontReason | null {
  const kind = step.kind ?? "applescript";
  const raw = step.script ?? "";
  const text = kind === "applescript" ? raw.replace(QUOTED_DATA, 'quoted form of ""') : raw;
  if (INPUT.some((re) => re.test(text))) return "keys";
  if (FRONT.some((re) => re.test(text)) || opensInFront(text, kind)) return "front";
  return null;
}

/**
 * The plan's steps, with each open step the harness wrote launched behind
 * the person's windows, when nothing else in the plan needs an app in front.
 *
 * Left as they were when:
 *  - the person asked for an app the plan opens or works in ("open Notes
 *    and add milk"): an app you asked for comes to you, as open_app's does.
 *    `asked` is the harness's (agent.ts, `opensAsked`), and unknown is asked.
 *  - the plan is only opens: approving it is approving that the app opens,
 *    and the person is there to see it.
 *  - any other step takes the keyboard: it brings an app forward anyway,
 *    and a step that presses keys without bringing one forward first
 *    relied on the open to have done it.
 */
export function openBehind<T extends { script: string; kind?: PlanKind }>(steps: T[], asked: boolean): T[] {
  if (asked) return steps;
  const others = steps.filter((s) => !isOpenStep(s.script));
  if (others.length === 0 || others.length === steps.length) return steps;
  if (others.some((s) => takesKeyboard(s) !== null)) return steps;
  return steps.map((s) => {
    const behind = openedBehind(s.script);
    return behind ? { ...s, script: behind } : s;
  });
}
