/**
 * The window's side of the terminal panel.
 *
 * The shells are the main process's (desktop/terminal.js) and are reached
 * through the bridge only. With no bridge (the window served to a plain
 * browser) there is no terminal, and nothing that offers one is drawn.
 */

export const terminalAvailable = () => typeof window !== "undefined" && typeof window.maple?.terminalOpen === "function";

/** Open a terminal at a folder (a full path), or where the work is with none given. */
export function openTerminalAt(cwd) {
  window.dispatchEvent(new CustomEvent("enio:terminal", { detail: { cwd: cwd || "" } }));
}

const HEIGHT_KEY = "enio:terminal-height";
export const MIN_HEIGHT = 120;
export const DEFAULT_HEIGHT = 260;

/** The panel leaves the conversation at least this much of the window. */
export const maxHeight = (windowHeight) => Math.max(MIN_HEIGHT, Math.floor(windowHeight) - 220);

export function fitHeight(wanted, windowHeight) {
  const n = Math.floor(Number(wanted));
  if (!Number.isFinite(n)) return Math.min(DEFAULT_HEIGHT, maxHeight(windowHeight));
  return Math.min(maxHeight(windowHeight), Math.max(MIN_HEIGHT, n));
}

export function storedHeight() {
  try {
    // Nothing kept is not a height of nothing: Number(null) is 0.
    const kept = localStorage.getItem(HEIGHT_KEY);
    return kept === null ? NaN : Number(kept);
  } catch {
    return NaN;
  }
}

export function storeHeight(height) {
  try {
    localStorage.setItem(HEIGHT_KEY, String(height));
  } catch {
    /* a window that cannot keep it starts at the default next time */
  }
}

/** A folder's own name, for a tab. */
export function tabTitle(cwd) {
  const parts = String(cwd ?? "").split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? "/";
}

/**
 * A design token as a colour xterm can take. The tokens are oklch(), and
 * the terminal is told its colours as values, so the browser is asked what
 * one comes to by painting it.
 */
function tokenColor(name) {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx || !raw) return null;
  ctx.fillStyle = raw;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return { hex: `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`, light: (r * 299 + g * 587 + b * 114) / 1000 > 140 };
}

// xterm's own sixteen are chosen for a dark ground: its yellow, its white
// and its bright set are close to unreadable on a light one.
const ON_LIGHT = {
  black: "#000000",
  red: "#cd3131",
  green: "#107c10",
  yellow: "#7a6500",
  blue: "#0451a5",
  magenta: "#a5059e",
  cyan: "#05758f",
  white: "#555555",
  brightBlack: "#666666",
  brightRed: "#cd3131",
  brightGreen: "#0e8a0e",
  brightYellow: "#8a7200",
  brightBlue: "#0451a5",
  brightMagenta: "#a5059e",
  brightCyan: "#05758f",
  brightWhite: "#3b3b3b",
};

/** The terminal's colours, from the window's own as they are now. */
export function themeNow() {
  const ground = tokenColor("--background");
  const text = tokenColor("--foreground");
  const soft = tokenColor("--muted-foreground");
  if (!ground || !text) return {};
  return {
    background: ground.hex,
    foreground: text.hex,
    cursor: text.hex,
    cursorAccent: ground.hex,
    selectionBackground: soft ? `${soft.hex}55` : undefined,
    ...(ground.light ? ON_LIGHT : {}),
  };
}

/**
 * What the last look found listening, as the agent is told it: the folder
 * a program was started in, its name, its ports. Kept here because the
 * panel is what looks and the chat request is what tells.
 */
let serving = [];
export function setTerminalState(state) {
  serving = (Array.isArray(state) ? state : [])
    .flatMap((t) => t.serving ?? [])
    .filter((s) => s.cwd && s.ports?.length > 0)
    .map((s) => ({ cwd: s.cwd, program: s.program, ports: s.ports }));
}
export const servingNow = () => serving;

/** The same defanging the agent gives untrusted text (src/sanitize.ts), for text on its way into the message box. */
export function withoutControlTokens(text) {
  return String(text ?? "")
    .replace(/<\|([\w-]*)\|>/g, "⟨$1⟩")
    .replace(/\[\/?INST\]/g, (m) => (m === "[INST]" ? "⟦INST⟧" : "⟦/INST⟧"))
    .replace(/<\/?s>/g, (m) => (m === "<s>" ? "⟨s⟩" : "⟨/s⟩"))
    .replace(/<(\/?(?:start|end)_of_turn)>/g, "⟨$1⟩");
}

/** How much of a terminal goes into a message: the end of it, sized for the smallest model's room. */
export const SEND_LINES = 40;
export const SEND_CHARS = 2400;

const FENCE = "`".repeat(3);
const ESCAPES = new RegExp(String.fromCharCode(27) + "\\[[0-9;?]*[A-Za-z]", "g");

/**
 * Terminal text as a block for the message box. The end is what is kept,
 * because that is where the error is; what was cut is said. It goes into
 * the box and is not sent: the person reads what leaves, and a screen can
 * hold a key that was printed a minute ago.
 */
export function forMessage(text, { folder = "", running = "", ports = [] } = {}) {
  let lines = withoutControlTokens(text)
    .replace(ESCAPES, "")
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+$/, ""));
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  while (lines.length > 0 && lines[0] === "") lines.shift();
  if (lines.length === 0) return "";
  let cut = false;
  if (lines.length > SEND_LINES) {
    lines = lines.slice(-SEND_LINES);
    cut = true;
  }
  while (lines.length > 1 && lines.join("\n").length > SEND_CHARS) {
    lines.shift();
    cut = true;
  }
  let body = lines.join("\n");
  if (body.length > SEND_CHARS) {
    body = body.slice(-SEND_CHARS);
    cut = true;
  }
  // A fence inside the text would end the block early.
  body = body.replaceAll(FENCE, "'''");
  const about = [folder && tabTitle(folder), running && `running ${running}${ports.length > 0 ? ` on port ${ports.join(", ")}` : ""}`]
    .filter(Boolean)
    .join(", ");
  return `From my terminal${about ? ` (${about})` : ""}${cut ? ", the last lines" : ""}:\n${FENCE}\n${body}\n${FENCE}\n`;
}

// ---- a reply's command, put at the prompt -------------------------------
//
// A shell block in a reply gets a button that puts its command at the
// prompt of the person's terminal. It is not run: the person reads it
// where it will run and presses Return. That is the whole difference
// from the agent having a shell: the text is the model's, the press that
// runs it is a person's, on the line as it stands at their prompt.

/**
 * A block of commands as one line for a prompt, with nothing in it that
 * runs by itself. Several plain commands are joined with `&&`, which is
 * what a list of steps means ("go there, install, start") and has no line
 * end in it for a shell to act on. A block that is one command over
 * several lines (a continuation, a here-document, a loop) is left as it
 * is written. Control characters never reach the terminal: an escape in
 * pasted text can end the paste and what follows it is then typed.
 */
export function forPrompt(code) {
  const lines = String(code ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "")
    .split("\n")
    .map((l) => l.replace(/^\s*[$%]\s+/, "").trimEnd());
  const kept = lines.filter((l) => l.trim() && !/^\s*#/.test(l));
  if (kept.length === 0) return "";
  if (kept.length === 1) return kept[0].trim();
  const oneEach = kept.every(
    (l) =>
      !/\\$/.test(l) &&
      !/<<|[{(]\s*$|^\s*[})]/.test(l) &&
      !/(?:&&|\|\||\||;)\s*$/.test(l) &&
      !/^\s*(?:if|then|else|elif|fi|for|while|until|do|done|case|esac|function)\b/.test(l),
  );
  return oneEach ? kept.map((l) => l.trim()).join(" && ") : kept.join("\n");
}

/** Fence languages whose block is a command for a shell. */
export const SHELL_LANGS = ["bash", "sh", "zsh", "shell", "console", "terminal"];

/** Put a command at the prompt of the terminal panel (shown if it is put away). */
export function toTerminal(code) {
  const text = forPrompt(code);
  if (!text || !terminalAvailable()) return false;
  window.dispatchEvent(new CustomEvent("enio:terminal-paste", { detail: { text } }));
  return true;
}
