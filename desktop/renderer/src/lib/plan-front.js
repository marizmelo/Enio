/**
 * Which steps of a plan take the person's keyboard, read off the step's
 * text, for the line the plan card draws under a step.
 *
 * The agent's copy is src/plan-front.ts, which also decides which opens a
 * plan leaves behind the person's windows; this one reads a step again
 * after it is changed on the sheet, before the agent sees it.
 * plan-front.test.ts runs both on the same scripts: change one, change the
 * other. Finding nothing is never a promise (a model's script can do what
 * it likes), so the card says only what was found.
 */

const INPUT = [
  /\bkeystroke\b/i,
  /\bkey\s+code\b/i,
  /\bkey\s+(?:down|up)\b/i,
  /\bclick\s+at\b/i,
  /\bpyautogui\b/i,
  /\bpynput\b/i,
  /\bCGEvent(?:Post|CreateKeyboardEvent|CreateMouseEvent)\b/,
  /\bcliclick\b/i,
];

const FRONT = [
  /\bset\s+frontmost\s+to\s+true\b/i,
  /\bto\s+activate\b/i,
  /^\s*activate\b/im,
  /\bactivate\s+(?:application|app)\b/i,
  /\.activate\(\)/,
];

const SHELL_OPEN = /(?:^|[;&|(`]|\$\()\s*open\s+([^\n;&|]*)/gm;
const DO_SHELL = /do shell script\s+"((?:[^"\\]|\\.)*)"/g;
const PY_SHELL = /["'](\s*open\s+[^"'\n]*)["']/g;
const PY_ARGV = /\[\s*["']open["']\s*,([^\]]*)\]/g;
const STAYS_BEHIND = /(?:^|[\s"',])-[a-zA-Z]*[gj][a-zA-Z]*(?=$|[\s"',])/;
const QUOTED_DATA = /quoted form of "(?:[^"\\]|\\.)*"/g;
const OPEN_BEHIND = /^do shell script "open -g -a " & quoted form of "(?:[^"\\]|\\.)+"$/;

const all = (re, text) => [...text.matchAll(re)].map((m) => m[1] ?? "");

/** One of the bridge's own commands, by the word after its path: a menu
 *  command brings its app to the front first (ax_bridge.py, do_menu). */
function bridgeCommand(raw, text, kind, command) {
  if (!raw.includes("ax_bridge.py")) return false;
  if (kind === "applescript") return text.includes(`& " ${command} " &`);
  return new RegExp(`ax_bridge\\.py["']?(?:\\s*,\\s*["']|\\s+)${command}\\b`).test(raw);
}
const shellOpensInFront = (command) => all(SHELL_OPEN, command).some((args) => !STAYS_BEHIND.test(args));

function opensInFront(text, kind) {
  if (kind === "shell") return shellOpensInFront(text);
  if (kind === "python") {
    return all(PY_SHELL, text).some(shellOpensInFront) || all(PY_ARGV, text).some((args) => !STAYS_BEHIND.test(args));
  }
  return all(DO_SHELL, text).some(shellOpensInFront);
}

/** "keys", "front", or null: the same answer as the agent's takesKeyboard. */
export function takesKeyboard(step) {
  const kind = step?.kind ?? "applescript";
  const raw = typeof step?.script === "string" ? step.script : "";
  const text = kind === "applescript" ? raw.replace(QUOTED_DATA, 'quoted form of ""') : raw;
  if (INPUT.some((re) => re.test(text))) return "keys";
  if (FRONT.some((re) => re.test(text)) || bridgeCommand(raw, text, kind, "menu") || opensInFront(text, kind)) return "front";
  return null;
}

/** The line under a step on the card, or null for a step with nothing to
 *  say. An open the harness left behind is said too, because `open -g`
 *  means nothing to most people reading the sheet. */
export function frontLine(step) {
  const reason = takesKeyboard(step);
  if (reason === "keys") return "Needs your keyboard while it runs: it presses keys or moves the pointer in the app in front.";
  if (reason === "front") return "Brings an app to the front, so your typing goes there until you switch back.";
  const raw = typeof step?.script === "string" ? step.script : "";
  if ((step?.kind ?? "applescript") === "applescript" && OPEN_BEHIND.test(raw)) return "Opens the app behind your windows.";
  return null;
}
