/**
 * What the harness can tell is wrong with a plan before it runs.
 *
 * A model this size does not know what it does not know: asked whether its
 * own plan will work it says yes. So nothing here is a judgement. Each
 * doubt is a fact the harness can hold without running a step:
 *
 * - a script the model wrote does not compile or parse, in the language it
 *   is in (the AppleScript compiler, `bash -n`, Python's own parser, each
 *   of which reads and runs nothing);
 * - a shell step begins with a command this computer does not have;
 * - an AppleScript tells an app this computer does not have;
 * - a step presses a button or picks a menu command whose name the model
 *   was never shown this turn (agent.ts says which), so the name is a
 *   guess at a window.
 *
 * Only steps the model wrote are read. A step the harness compiled (a
 * reminder, an alarm, a page to go to, a pack's action) is the harness's
 * own text and is not doubted here.
 *
 * A doubt is said to the person on the plan's card, before Run, and is
 * what lets help be offered before a guess is approved (learn-store.ts).
 * It never refuses a plan and never changes one: the person may know
 * better, and the card is theirs.
 *
 * Everything degrades. A checker that is missing, slow or fails for a
 * reason of its own says nothing: no doubt is a claim, and silence is not
 * one. Nothing here launches an app or asks macOS for a permission: asking
 * for an app's id is answered by the system's own list of apps.
 */
import { execFile, spawn } from "node:child_process";
import { pythonPath, type PlanKind } from "./plans.js";

/** A step the model wrote as a script, with its place in the plan. */
export interface WrittenStep {
  /** 1-based, as the card numbers it. */
  n: number;
  script: string;
  kind: PlanKind;
}

/** A button or a menu command a step names that the model was not shown. */
export interface UnreadName {
  n: number;
  what: "click" | "menu";
  name: string;
  app: string;
}

const CHECK_MS = 4000;
/** No plan is doubted at more length than a person will read. */
export const DOUBT_LIMIT = 4;

type Ran = { code: number | null; out: string } | null;

/** Run a checker. Null when it could not be run or ran out of time: that
 *  is not a finding. */
function check(command: string, args: string[], stdin?: string): Promise<Ran> {
  return new Promise((resolve) => {
    try {
      if (stdin === undefined) {
        execFile(command, args, { timeout: CHECK_MS, maxBuffer: 200_000 }, (err, stdout, stderr) => {
          const e = err as (Error & { code?: number | string; killed?: boolean }) | null;
          if (e && (e.killed || typeof e.code !== "number")) return resolve(null);
          resolve({ code: e ? (e.code as number) : 0, out: `${stderr}\n${stdout}` });
        });
        return;
      }
      const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      const timer = setTimeout(() => {
        child.kill();
        resolve(null);
      }, CHECK_MS);
      child.stdout.on("data", (d) => (out += String(d)));
      child.stderr.on("data", (d) => (out += String(d)));
      child.on("error", () => {
        clearTimeout(timer);
        resolve(null);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ code, out });
      });
      child.stdin.on("error", () => {});
      child.stdin.end(stdin);
    } catch {
      resolve(null);
    }
  });
}

/** One line of what a checker said, short enough for a card. */
const said = (text: string, pick: (lines: string[]) => string | undefined): string => {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const line = (pick(lines) ?? "").replace(/^(?:\S*bash: )?-c: /, "").replace(/\s*\(-?\d+\)\s*$/, "");
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
};

const SHELL_WORDS = new Set([
  "if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac", "in", "function", "select", "time",
  "{", "}", "!", "[[", "]]", "(", ")",
]);

/**
 * The words a shell step runs as commands, as far as that can be read
 * without running it: the first word, and the first word after `&&`, `||`,
 * `;` or `|` outside quotes. Only a plain name or an absolute path is
 * returned; an assignment, a keyword, a function the script defines, or
 * anything with an expansion in it is passed over, and so is everything
 * after the first when the script holds a here-document, whose body is
 * another program's text. What follows `do` or `then` is not read: missing
 * a command costs a doubt nobody is shown, and a wrong one is a card that
 * cries wolf.
 */
export function shellCommands(script: string): string[] {
  const starts: string[] = [];
  let quote = "";
  let depth = 0;
  let at = 0;
  const take = (from: number) => {
    const word = /^\s*([^\s;&|<>()]+)/.exec(script.slice(from))?.[1] ?? "";
    if (word) starts.push(word);
  };
  take(0);
  if (!script.includes("<<")) {
    while (at < script.length) {
      const c = script[at]!;
      if (quote) {
        if (c === "\\" && quote === '"') at++;
        else if (c === quote) quote = "";
      } else if (c === "\\") at++;
      else if (c === "'" || c === '"') quote = c;
      else if (c === "#" && (at === 0 || /\s/.test(script[at - 1]!))) {
        // A comment runs to the end of its line.
        while (at < script.length && script[at] !== "\n") at++;
      } else if (c === "(" || c === "{") depth++;
      else if (c === ")" || c === "}") depth = Math.max(0, depth - 1);
      else if (depth === 0 && (c === ";" || c === "|" || (c === "&" && script[at + 1] === "&"))) {
        if (script[at + 1] === c) at++;
        take(at + 1);
      }
      at++;
    }
  }
  // A function the script defines is a command no lookup will find.
  const own = new Set([...script.matchAll(/(?:^|[\s;&|{(])(?:function\s+)?([A-Za-z_][A-Za-z0-9_-]*)\s*\(\s*\)/g), ...script.matchAll(/\bfunction\s+([A-Za-z_][A-Za-z0-9_-]*)/g)].map((m) => m[1]!));
  // A bare name or an absolute path. A relative path is looked for from
  // the folder the step runs in, which is not where this is asked from.
  return [...new Set(starts)].filter((w) => !SHELL_WORDS.has(w) && !own.has(w) && (/^[A-Za-z0-9_+-][A-Za-z0-9_.+-]*$/.test(w) || /^\/[A-Za-z0-9_.+/-]+$/.test(w)) && !/^\d+$/.test(w)).slice(0, 6);
}

/** The apps an AppleScript tells, by the names it wrote. */
export function appsTold(script: string): string[] {
  const names = [...script.matchAll(/\b(?:tell|of|to)\s+(?:application|app)\s+"([^"\\\n]{1,80})"/gi)].map((m) => m[1]!.trim()).filter(Boolean);
  return [...new Set(names)].slice(0, 4);
}

async function doubtsOfScript(step: WrittenStep): Promise<string[]> {
  if (process.platform === "win32") return [];
  if (step.kind === "applescript") {
    if (process.platform !== "darwin") return [];
    const compiled = await check("/usr/bin/osacompile", ["-o", "/dev/null", "-e", step.script]);
    if (compiled && compiled.code !== 0) {
      const why = said(compiled.out, (lines) => lines.find((l) => /error/i.test(l)) ?? lines[0]).replace(/^.*?error:\s*/i, "");
      return [`Step ${step.n} is AppleScript that does not compile${why ? ` (${why.replace(/\.$/, "")})` : ""}.`];
    }
    const out: string[] = [];
    for (const app of appsTold(step.script)) {
      const found = await check("/usr/bin/osascript", ["-e", `id of application "${app}"`]);
      // Only the system's own "no such application": any other failure is
      // about something else, and says nothing of whether the app is here.
      if (found && found.code !== 0 && /-1728|Can.t get application/.test(found.out)) out.push(`Step ${step.n} tells an app called "${app}", and there is none on this computer.`);
    }
    return out;
  }
  if (step.kind === "python") {
    const parsed = await check(pythonPath(), ["-c", "import ast,sys\nast.parse(sys.stdin.read())"], step.script);
    if (parsed && parsed.code === 1 && /Error/.test(parsed.out)) {
      const why = said(parsed.out, (lines) => lines.at(-1));
      return [`Step ${step.n} is Python that does not parse${why ? ` (${why.replace(/\.$/, "")})` : ""}.`];
    }
    return [];
  }
  const parsed = await check("/bin/bash", ["-n", "-c", step.script]);
  if (parsed && parsed.code !== 0 && /syntax error|unexpected/i.test(parsed.out)) {
    const why = said(parsed.out, (lines) => lines.find((l) => /syntax error|unexpected/i.test(l)));
    return [`Step ${step.n} is a shell command that does not parse${why ? ` (${why.replace(/^line \d+: /, "").replace(/\.$/, "")})` : ""}.`];
  }
  const out: string[] = [];
  for (const word of shellCommands(step.script)) {
    // `command -v` looks a name up and runs nothing; the name is an
    // argument, never part of the text bash reads.
    const found = await check("/bin/bash", ["-c", 'command -v -- "$1" >/dev/null', "check", word]);
    if (found && found.code === 1) out.push(`Step ${step.n} runs "${word}", which is not a command on this computer.`);
  }
  return out;
}

/** What is said of a name the model was not shown. */
export function unreadDoubt(u: UnreadName): string {
  const where = u.app ? ` in ${u.app}` : "";
  return u.what === "menu"
    ? `Step ${u.n} picks "${u.name}" from the menus${where}, and Enio did not read the menus first: the name is a guess.`
    : `Step ${u.n} presses "${u.name}"${where}, and Enio did not read that window first: the name is a guess.`;
}

/**
 * The doubts about a plan, in step order, or none. Always resolves, and a
 * check that could not be made adds nothing.
 */
export async function planDoubtsFor(written: WrittenStep[], unread: UnreadName[] = []): Promise<string[]> {
  let found: Array<{ n: number; text: string }> = unread.map((u) => ({ n: u.n, text: unreadDoubt(u) }));
  try {
    const checked = await Promise.all(written.slice(0, 12).map(async (step) => (await doubtsOfScript(step)).map((text) => ({ n: step.n, text }))));
    found = [...found, ...checked.flat()];
  } catch {
    /* a check that throws has found nothing */
  }
  return found
    .sort((a, b) => a.n - b.n)
    .map((d) => d.text)
    .slice(0, DOUBT_LIMIT);
}
