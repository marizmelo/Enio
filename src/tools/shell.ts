import { spawn } from "node:child_process";
import { CLOUD_KEY_ENVS } from "../cloud.js";
import { config } from "../config.js";
import { shellFor } from "../platform.js";
import { baseAllowedCommands, checkCommandAgainst, invokedExecutables } from "./allowlist.js";
import { activeProject, attachmentMissing, missingAttachmentMessage, type Attachment } from "../project.js";
import { assetsRoot, commandFolder } from "../assets.js";
import { relative, resolve, sep } from "node:path";
import { realpathSync } from "node:fs";
import { DESKTOP_COMMANDS, desktopEnabled } from "./desktop.js";
import type { BuiltinTool } from "../types.js";

/**
 * Shell access, deliberately constrained.
 *
 * Commands run with cwd pinned to the workspace and go through an explicit
 * allowlist of executables. A denylist would be the easier thing to write and
 * the wrong thing to ship: you cannot enumerate every dangerous command, but you
 * can enumerate the useful safe ones.
 *
 * Set ENIO_ALLOW_ANY_COMMAND=1 to bypass this. That is a genuinely different
 * risk posture — the model can then run anything your user account can, and this
 * model is small enough to be talked into things by content it reads in a file.
 */

// The allowlist itself lives in allowlist.ts (a leaf, so project.ts can
// validate a saved verify command without importing this module); this adds
// the desktop set and the bypass, which are run-time postures.
function allowedCommands(): Set<string> {
  // Desktop control is mostly shell commands the allowlist would otherwise
  // refuse -- osascript, screencapture, open, shortcuts, mdfind, the
  // clipboard. Withheld until ENIO_DESKTOP=1 because osascript can do anything
  // the user can, which is the whole reason the flag exists.
  const desktopCommands = desktopEnabled() ? DESKTOP_COMMANDS : [];
  return new Set([...baseAllowedCommands(), ...desktopCommands]);
}

const bypass = () => process.env.ENIO_ALLOW_ANY_COMMAND === "1";

export { invokedExecutables };

/**
 * A command that names one of the two files that hold a credential: the
 * cloud models' keys and the token for Enio's own endpoint.
 *
 * This is a guard against the obvious line, not a wall. The shell runs as
 * the person, with python and node on its list, and a file they can read
 * it can read. What it stops is the one-line version a page could talk
 * the model into, `cat ~/.enio/cloud.json`, landing a key in the model's
 * context, the transcript and the trace.
 */
function namesACredential(command: string): boolean {
  const dir = config.dataDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\bcloud\\.json\\b|(?:${dir}|\\.enio)/token\\b`).test(command);
}

/** The environment a command runs in: the person's, without the keys a
 *  cloud model is asked with. A command has no use for them that the
 *  person asked for, and one that echoes its environment would hand them
 *  to the model. */
function commandEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_PAGER: "cat", PAGER: "cat" };
  for (const name of CLOUD_KEY_ENVS) delete env[name];
  return env;
}

export function checkCommand(command: string): { ok: true } | { ok: false; reason: string } {
  // Whatever the allowlist says, and with it switched off too.
  if (namesACredential(command)) {
    return { ok: false, reason: "That file holds a credential (a cloud model's key, or Enio's own token). It is not read from here." };
  }
  if (bypass()) return { ok: true };
  return checkCommandAgainst(command, allowedCommands());
}

/**
 * Where a command runs. With no project open: the folder of what this
 * conversation made (commandFolder in assets.ts), and `in` a folder inside
 * it; the workspace when it has made nothing, as always.
 * With one open: the named attachment when `in` is given (a closed list --
 * the aliases the overlay and list_dir already show), else the sole
 * attached folder when there is exactly one (the common case needs no
 * parameter), else the project's out dir. Never a path -- an alias that is
 * not there errors, where a path would quietly run somewhere else.
 */
/** A working directory that is not there fails as `spawn /bin/sh ENOENT` --
 *  an error that blames the shell, which the model then "fixes" by trying
 *  other commands. Said here instead, in the sentence the file tools use. */
function present(mount: Attachment): { cwd: string } | { error: string } {
  return attachmentMissing(mount) ? { error: missingAttachmentMessage(mount) } : { cwd: mount.path };
}

function commandCwd(inAlias: string): { cwd: string } | { error: string } {
  const active = activeProject();
  if (!active) {
    const made = commandFolder(inAlias);
    if (made) return made;
    if (inAlias) return { error: `No project is open and this conversation has made no folder, so "in" has nothing to name.` };
    return { cwd: config.workspace };
  }
  const folders = active.attachments.filter((a) => a.kind === "folder");
  if (inAlias) {
    const mount = folders.find((a) => a.alias === inAlias);
    if (!mount) {
      const known = folders.map((a) => a.alias).join(", ") || "none";
      return { error: `No attached folder named "${inAlias}". Attached folders: ${known}.` };
    }
    return present(mount);
  }
  if (folders.length === 1) return present(folders[0]!);
  return { cwd: active.outDir };
}

/**
 * Commands that were started and left running.
 *
 * A web server is the case this exists for: it never exits, so the ordinary
 * path — run it, wait, capture output — spends the whole 60s timeout and then
 * SIGKILLs the thing you wanted to keep. That made "serve this and check it
 * works" impossible to express, which is why the coder could write a page and
 * never test it.
 *
 * Kept as a plain module map rather than a lifecycle the model manages: it
 * cannot list, inspect or stop these, because a small model given process
 * control will use it. What bounds them instead is structural — a hard cap
 * with the oldest evicted, and every child killed when enio exits (they stay
 * in this process group precisely so that works).
 */
const running = new Map<
  number,
  { command: string; output: string; startedAt: number; cwd: string; sessionId: string }
>();
const MAX_BACKGROUND = 3;

/**
 * Which conversation a command is started from, set per turn like every other
 * session-scoped tool. Recorded so the list can answer the question anyone
 * looking at three servers actually has -- "which of these did I ask for, and
 * in what" -- rather than three commands and three pids.
 */
let shellSession = "";
export function setShellSession(id: string): void {
  shellSession = id;
}

/**
 * What the person has running in their own terminal, as the window found
 * it: a program, the folder it was started in, the ports it listens on.
 *
 * The window's terminal is the person's and no tool reaches it. This is
 * the one thing about it a turn is told, and it is told to the harness,
 * not put in a prompt: asked to "run the app" with the app's dev server
 * already up in a terminal tab, the coder started a second one in the same
 * folder, on the next port, behind a page the person was not looking at.
 * So a command started in the background, in a folder where something of
 * the person's already listens, is refused with where it is.
 *
 * It comes with the chat request and is the window's claim, so every part
 * is held to a shape before it is kept: a full path, a plain word, port
 * numbers. It counts for the turn it came with (the chat route clears it),
 * and not past a quarter of an hour in any case: a run on a schedule must
 * not be refused for a server somebody stopped this morning.
 */
export interface TerminalFact {
  cwd: string;
  program: string;
  ports: number[];
}
const FACTS_LAST_MS = 15 * 60_000;
let terminalFacts: { facts: TerminalFact[]; at: number } = { facts: [], at: 0 };

export function terminalFactsFrom(raw: unknown): TerminalFact[] {
  if (!Array.isArray(raw)) return [];
  const facts: TerminalFact[] = [];
  for (const item of raw.slice(0, 8)) {
    if (!item || typeof item !== "object") continue;
    const { cwd, program, ports } = item as { cwd?: unknown; program?: unknown; ports?: unknown };
    if (typeof cwd !== "string" || !cwd.startsWith("/") || cwd.length > 1024 || /[\0\n\r]/.test(cwd)) continue;
    const held = (Array.isArray(ports) ? ports : []).filter((p): p is number => Number.isInteger(p) && p >= 1 && p <= 65535).slice(0, 8);
    if (held.length === 0) continue;
    facts.push({
      cwd,
      program: typeof program === "string" && /^[A-Za-z0-9._+-]{1,40}$/.test(program) ? program : "a program",
      ports: held,
    });
  }
  return facts;
}

export function setTerminalFacts(raw: unknown, now = Date.now()): void {
  terminalFacts = { facts: terminalFactsFrom(raw), at: now };
}

const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/** The refusal for a background command in a folder where the person's own program already listens, or null. */
export function alreadyServing(cwd: string, now = Date.now()): string | null {
  if (now - terminalFacts.at > FACTS_LAST_MS) return null;
  const here = real(cwd);
  const fact = terminalFacts.facts.find((f) => real(f.cwd) === here);
  if (!fact) return null;
  const port = fact.ports[0]!;
  return (
    `Refused: ${fact.program} is already running in this folder, in the person's own terminal, ` +
    `listening on port ${fact.ports.join(" and ")}. Nothing was started. ` +
    `Tell them it is running at http://localhost:${port}. ` +
    `To start it afresh they stop it in their terminal first.`
  );
}

function stopBackground(pid: number): void {
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    /* Already gone: the point was that it is not running. */
  }
  running.delete(pid);
}

/**
 * What is still running: for the desktop's process list, the CLI, and tests.
 *
 * The output tail rides along because "is it actually serving" is the
 * question anyone opening the list is asking, and the answer is usually in
 * the first line the server printed.
 */
export function backgroundCommands(): Array<{
  pid: number;
  command: string;
  startedAt: number;
  cwd: string;
  output: string;
  sessionId: string;
}> {
  return [...running.entries()].map(([pid, r]) => ({
    pid,
    command: r.command,
    startedAt: r.startedAt,
    cwd: r.cwd,
    output: r.output.slice(-2000),
    sessionId: r.sessionId,
  }));
}

/** Stop one, by pid. False when nothing by that pid was ours -- which is what
 *  keeps this from being a general-purpose kill for any process on the
 *  machine. */
export function stopBackgroundCommand(pid: number): boolean {
  if (!running.has(pid)) return false;
  stopBackground(pid);
  return true;
}

export function stopAllBackground(): void {
  for (const pid of [...running.keys()]) stopBackground(pid);
}

// Orphaned servers holding a port are the failure mode of this feature, so
// the exit path is wired once, at load, rather than left to callers.
for (const signal of ["exit", "SIGINT", "SIGTERM"] as const) {
  process.on(signal, stopAllBackground);
}

/**
 * `python3 -m http.server` binds 0.0.0.0 — every folder it serves is on the
 * local network. The refusal names the exact flag rather than adding it
 * silently: what the user reads in the trace has to be what ran. Only this
 * one command is checked, because it is the one enio's own skill recommends
 * and the only common server that defaults to a public bind (vite, next and
 * `npx serve` all default to localhost).
 */
function refuseWideBind(command: string): string | null {
  if (!/\bhttp\.server\b/.test(command)) return null;
  if (/--bind[= ]\s*(127\.0\.0\.1|localhost|::1)/.test(command)) return null;
  return (
    "Refused: 'python3 -m http.server' listens on every network interface by default, " +
    "which would share that folder with the whole network. Add --bind 127.0.0.1."
  );
}

/**
 * `cd app && npm install`: the folder and the rest, or null.
 *
 * `cd` is not on the allowlist and must not be: where a command runs is
 * the harness's to say. But this is the first thing a model writes to
 * build what it just made, and refusing it cost the turn a round it then
 * spent on a guess. One folder, relative, no `..`, then `&&`: that is the
 * `in` argument written another way, so it is read as that, and the rest
 * is checked against the allowlist like any command. Only with no project
 * open, where `in` names a folder; with one open it names an attachment.
 */
export function leadingCd(command: string): { dir: string; rest: string } | null {
  const m = /^cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|<>`$()]+))\s*&&\s*(\S[\s\S]*)$/.exec(command);
  if (!m) return null;
  const dir = (m[1] ?? m[2] ?? m[3] ?? "").trim();
  if (!dir || dir.startsWith("/") || dir.startsWith("~") || dir.split(/[\\/]+/).includes("..")) return null;
  return { dir, rest: m[4]!.trim() };
}

/** A line under a command's output saying where it ran, when that is not
 *  the workspace: with nothing said, `ls` after a write showed the model
 *  one folder's files with no word that it was not the workspace. Under,
 *  not over: a failure is read off the first words (verifyFailed). */
function ranIn(cwd: string): string {
  const store = assetsRoot();
  const full = resolve(cwd);
  if (full !== store && !full.startsWith(store + sep)) return "";
  return `\n[ran in ${relative(resolve(config.workspace), full)}]`;
}

export const shellTools: BuiltinTool[] = [
  {
    name: "run_command",
    description:
      "Run a shell command inside the working folder. Use this for builds, tests, git, and inspecting code. Returns combined stdout and stderr. Set background true for a command that does not exit on its own, such as a web server — it keeps running so you can then curl it.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "The shell command to run." },
        in: {
          type: "string",
          description:
            "Optional: name of an attached project folder to run in. Omit to use the default working folder.",
        },
        background: {
          type: "boolean",
          description:
            "Optional: true for a long-running command such as a web server. It starts, keeps running after this call, and returns its first output instead of waiting for it to finish.",
        },
      },
      required: ["command"],
    },
    async run(args) {
      let command = String(args.command ?? "").trim();
      if (!command) return "Error: no command given.";
      let inName = String(args.in ?? "").trim();
      if (!inName && !activeProject()) {
        const moved = leadingCd(command);
        if (moved) {
          command = moved.rest;
          inName = moved.dir;
        }
      }

      const check = checkCommand(command);
      if (!check.ok) {
        // A refused mkdir/touch/rm is the model reaching for the shell to do
        // what the file tools already do -- and the bare refusal taught it
        // the filesystem was off-limits: it then wrote 7,000 characters of
        // code INTO THE REPLY rather than into files, for three turns. So
        // the refusal says what to use instead. write_file creates parent
        // directories itself; that fact is the one that was missing.
        const exe = invokedExecutables(command)[0] ?? "";
        const redirect =
          exe === "mkdir" || exe === "touch"
            ? " Use write_file instead: it creates the file AND any missing parent folders in one call."
            : exe === "rm" || exe === "mv" || exe === "cp"
              ? " Files are managed with write_file and edit_file; there is no delete or move tool."
              : exe === "cd"
                ? ' A command already runs in the folder of the files you wrote. To run in a folder inside it, pass that folder\'s name as "in".'
                : "";
        return `Refused: ${check.reason}${redirect}`;
      }

      const where = commandCwd(inName);
      if ("error" in where) return `Refused: ${where.error}`;

      if (args.background === true) {
        const wideBind = refuseWideBind(command);
        if (wideBind) return wideBind;
        const already = alreadyServing(where.cwd);
        if (already) return already;
        return (await startBackground(command, where.cwd)) + ranIn(where.cwd);
      }

      return await new Promise<string>((resolveRun) => {
        const shell = shellFor(command);
        const child = spawn(shell.file, shell.args, {
          cwd: where.cwd,
          env: commandEnv(),
        });

        let out = "";
        let killed = false;
        const timer = setTimeout(() => {
          killed = true;
          child.kill("SIGKILL");
        }, config.shellTimeoutMs);

        const capture = (chunk: Buffer) => {
          if (out.length < config.maxToolOutputChars * 2) out += chunk.toString();
        };
        child.stdout.on("data", capture);
        child.stderr.on("data", capture);

        child.on("error", (err) => {
          clearTimeout(timer);
          resolveRun(`Failed to start: ${err.message}`);
        });

        child.on("close", (code) => {
          clearTimeout(timer);
          if (killed) {
            resolveRun(
              `Timed out after ${config.shellTimeoutMs / 1000}s and was killed.\n` +
                out.slice(0, 2000),
            );
            return;
          }
          const body = (out.trim() || "(no output)") + ranIn(where.cwd);
          resolveRun(code === 0 ? body : `exit ${code}\n${body}`);
        });
      });
    },
  },
];

/**
 * Start a command and leave it running.
 *
 * Waits a beat before returning, which is the whole difference between a
 * useful result and a lie: a server that dies immediately — port already
 * taken, missing module, a typo — otherwise reports "started" and the model
 * spends the next call curling nothing. If it is dead by then, this returns
 * the failure exactly as the ordinary path would.
 */
async function startBackground(command: string, cwd: string): Promise<string> {
  // Oldest first, so a session that keeps starting servers replaces its own
  // rather than accumulating ports nobody remembers.
  while (running.size >= MAX_BACKGROUND) {
    const oldest = [...running.entries()].sort((a, b) => a[1].startedAt - b[1].startedAt)[0];
    if (!oldest) break;
    stopBackground(oldest[0]);
  }

  const shell = shellFor(command);
  const child = spawn(shell.file, shell.args, {
    cwd,
    env: commandEnv(),
  });

  const record = { command, output: "", startedAt: Date.now(), cwd, sessionId: shellSession };
  const capture = (chunk: Buffer) => {
    // A server that logs every request would otherwise grow without bound for
    // as long as it runs.
    if (record.output.length < 4000) record.output += chunk.toString();
  };
  child.stdout?.on("data", capture);
  child.stderr?.on("data", capture);

  return await new Promise<string>((resolveRun) => {
    let settled = false;
    const finish = (text: string) => {
      if (settled) return;
      settled = true;
      resolveRun(text);
    };

    child.on("error", (err) => finish(`Failed to start: ${err.message}`));
    child.on("close", (code) => {
      if (child.pid) running.delete(child.pid);
      finish(
        `Exited immediately with code ${code}. It is not running.\n` +
          (record.output.trim().slice(0, 2000) || "(no output)"),
      );
    });

    setTimeout(() => {
      if (settled || !child.pid) return;
      running.set(child.pid, record);
      finish(
        `Started in the background (pid ${child.pid}) and is still running. ` +
          `It keeps running after this call, so you can check it now — curl it, or ask the user to open it.\n` +
          (record.output.trim().slice(0, 1000) || "(no output yet)"),
      );
    }, config.backgroundSettleMs);
  });
}
