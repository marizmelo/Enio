/**
 * The shells behind the window's terminal panel.
 *
 * A terminal here is the person's own shell, drawn in the window: a login
 * shell under a pty, opened at a folder. It lives in the main process and
 * is reached only over the window's bridge, never through the agent's HTTP
 * endpoint: whoever holds the bearer token gets the coder's allowlisted
 * commands and nothing more, and a shell on that endpoint would be an
 * unrestricted one for anybody on the other end of a tunnel. For the same
 * reason nothing here is a tool. The model does not type into a terminal
 * and does not read one.
 *
 * The pty library and the way to the window are handed in, so the order of
 * things (output before the window listens, a shell that exits while it is
 * being written to, a window that goes away) can be run with stand-ins.
 */
const path = require("node:path");

/** How many shells one window may hold. A leak shows up as a refusal. */
const LIMIT = 8;

/** Output is gathered for this long before it crosses to the window. */
const FLUSH_MS = 8;

/** One paste. Past this the write is refused, not cut: half a paste runs. */
const MAX_WRITE = 1024 * 1024;

const clamp = (n, low, high, fallback) => {
  const v = Math.floor(Number(n));
  return Number.isFinite(v) ? Math.min(high, Math.max(low, v)) : fallback;
};

/**
 * The folder a shell opens in.
 *
 * What was asked for when it is a folder that exists (a file gives its
 * folder), and otherwise the first of the fallbacks that is one: a folder
 * that has since gone must open a terminal somewhere, not fail the press.
 */
function folderFor(requested, fallbacks, kindOf) {
  const asked = typeof requested === "string" ? requested : "";
  if (asked && path.isAbsolute(asked)) {
    const kind = kindOf(asked);
    if (kind === "dir") return path.resolve(asked);
    if (kind === "file") return path.dirname(path.resolve(asked));
  }
  for (const f of fallbacks) {
    if (typeof f === "string" && path.isAbsolute(f) && kindOf(f) === "dir") return f;
  }
  return null;
}

/**
 * The environment a shell starts with: the person's, less what Enio's own
 * launch put there. Started by `npm start`, the window carries npm's
 * variables, and a shell that inherits them runs `npm` as if inside the
 * desktop package; ELECTRON_RUN_AS_NODE turns every Electron app started
 * from the terminal into a bare Node.
 */
function shellEnv(env) {
  const out = {};
  for (const [key, value] of Object.entries(env ?? {})) {
    if (typeof value !== "string") continue;
    if (/^npm_/i.test(key) || key === "INIT_CWD" || key === "ELECTRON_RUN_AS_NODE" || key === "ELECTRON_ENABLE_LOGGING") continue;
    out[key] = value;
  }
  out.TERM = "xterm-256color";
  out.COLORTERM = "truecolor";
  out.TERM_PROGRAM = "Enio";
  return out;
}

/** The person's shell, or the system's when theirs is not a path that exists. */
function shellFor(env, platform, kindOf) {
  const theirs = env?.SHELL;
  if (typeof theirs === "string" && path.isAbsolute(theirs) && kindOf(theirs) === "file") return theirs;
  return platform === "darwin" ? "/bin/zsh" : "/bin/bash";
}

function createTerminals({ spawn, send, env, platform, kindOf, fallbacks, limit = LIMIT }) {
  const open = new Map();
  let next = 1;

  function flush(t) {
    t.timer = null;
    if (!t.held) return;
    const data = t.held;
    t.held = "";
    send("terminal-data", { id: t.id, data });
  }

  return {
    /** Start a shell. Returns what the window shows of it. */
    open({ cwd, cols, rows } = {}) {
      if (open.size >= limit) throw new Error(`${limit} terminals are open. Close one first.`);
      const folder = folderFor(cwd, fallbacks(), kindOf);
      if (!folder) throw new Error("No folder to open a terminal in.");
      const shell = shellFor(env, platform, kindOf);
      const id = `t${next++}`;
      // A login shell: a window started from the Dock has the system's bare
      // PATH, and the person's node, brew and editor launchers are added by
      // their profile.
      const pty = spawn(shell, ["-l"], {
        name: "xterm-256color",
        cwd: folder,
        cols: clamp(cols, 2, 500, 80),
        rows: clamp(rows, 2, 300, 24),
        env: shellEnv(env),
      });
      const t = { id, pty, shell, held: "", timer: null };
      open.set(id, t);
      // Gathered, because a command that prints without pause would
      // otherwise be a message to the window per chunk.
      pty.onData((data) => {
        if (!open.has(id)) return;
        t.held += data;
        if (!t.timer) t.timer = setTimeout(() => flush(t), FLUSH_MS);
      });
      pty.onExit(({ exitCode } = {}) => {
        if (!open.has(id)) return;
        if (t.timer) clearTimeout(t.timer);
        flush(t);
        open.delete(id);
        send("terminal-exit", { id, code: exitCode ?? null });
      });
      return { id, cwd: folder, shell: path.basename(shell) };
    },

    /** Keys and pastes. False when the shell has gone or the write is refused. */
    write(id, data) {
      const t = open.get(id);
      if (!t || typeof data !== "string" || data.length === 0 || data.length > MAX_WRITE) return false;
      try {
        t.pty.write(data);
        return true;
      } catch {
        return false; // exited between the key and here
      }
    },

    resize(id, cols, rows) {
      const t = open.get(id);
      if (!t) return false;
      try {
        t.pty.resize(clamp(cols, 2, 500, 80), clamp(rows, 2, 300, 24));
        return true;
      } catch {
        return false;
      }
    },

    /** Closed by the person: the shell is ended and nothing more is said of it. */
    close(id) {
      const t = open.get(id);
      if (!t) return false;
      open.delete(id);
      if (t.timer) clearTimeout(t.timer);
      try {
        t.pty.kill();
      } catch {
        /* already gone */
      }
      return true;
    },

    closeAll() {
      for (const id of [...open.keys()]) this.close(id);
    },

    count: () => open.size,

    /** What terminal-watch.js joins to the process table. */
    list: () => [...open.values()].map((t) => ({ id: t.id, pid: t.pty.pid, shell: t.shell, process: t.pty.process })),
  };
}

module.exports = { createTerminals, folderFor, shellEnv, shellFor, LIMIT, MAX_WRITE };
