import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The shells behind the window's terminal panel (desktop/terminal.js).
 *
 * The pty and the window are stand-ins, because what can go wrong is in
 * the order of things: output for a shell that was just closed, a shell
 * that ends with output still held, a write after the end. That a real
 * shell starts, and that the window draws one, is run by hand: the suite
 * has no pty to trust and no window.
 *
 * The last block is the boundary. The terminal is the person's, in the
 * window's main process. Nothing the agent is made of may reach it, or a
 * bearer token becomes an unrestricted shell.
 */
const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
// Named in variables: these are the window's files, plain JavaScript the
// compiler has no types for and is not asked to find.
const SHELLS = "../desktop/terminal.js";
const LIB = "../desktop/renderer/src/lib/terminal.js";
const { createTerminals, folderFor, shellEnv, shellFor, MAX_WRITE } = (await import(SHELLS)).default;
const lib = await import(LIB);

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface FakePty {
  shell: string;
  args: string[];
  opts: { cwd: string; cols: number; rows: number; env: Record<string, string> };
  wrote: string[];
  sizes: Array<[number, number]>;
  killed: boolean;
  say(data: string): void;
  end(code: number): void;
}

function world(over: { limit?: number; dirs?: string[]; files?: string[]; env?: Record<string, string | undefined> } = {}) {
  const dirs = new Set(over.dirs ?? ["/home/me", "/work", "/work/app"]);
  const files = new Set(over.files ?? ["/bin/zsh", "/bin/bash", "/opt/fish", "/work/app/package.json"]);
  const ptys: FakePty[] = [];
  const sent: Array<[string, { id: string; data?: string; code?: number | null }]> = [];
  const all = createTerminals({
    spawn(shell: string, args: string[], opts: FakePty["opts"]) {
      let onData = (_: string) => {};
      let onExit = (_: { exitCode: number }) => {};
      const pty: FakePty & { onData(f: typeof onData): void; onExit(f: typeof onExit): void; write(d: string): void; resize(c: number, r: number): void; kill(): void } = {
        shell, args, opts, wrote: [], sizes: [], killed: false,
        onData: (f) => { onData = f; },
        onExit: (f) => { onExit = f; },
        write(d) { if (this.killed) throw new Error("EIO"); this.wrote.push(d); },
        resize(c, r) { this.sizes.push([c, r]); },
        kill() { this.killed = true; },
        say: (d) => onData(d),
        end: (code) => onExit({ exitCode: code }),
      };
      ptys.push(pty);
      return pty;
    },
    send: (channel: string, payload: { id: string }) => sent.push([channel, payload]),
    env: over.env ?? { SHELL: "/opt/fish", HOME: "/home/me" },
    platform: "darwin",
    kindOf: (p: string) => (dirs.has(p) ? "dir" : files.has(p) ? "file" : null),
    fallbacks: () => ["/gone", "/work", "/home/me"],
    limit: over.limit,
  });
  return { all, ptys, sent };
}

describe("where a terminal opens", () => {
  const kindOf = (p: string) => (["/work", "/work/app"].includes(p) ? "dir" : p === "/work/app/package.json" ? "file" : null);

  test("the folder asked for, a file's folder, and otherwise the first fallback that exists", () => {
    assert.equal(folderFor("/work/app", ["/work"], kindOf), "/work/app");
    assert.equal(folderFor("/work/app/package.json", ["/work"], kindOf), "/work/app");
    assert.equal(folderFor("/work/removed", ["/nowhere", "/work"], kindOf), "/work", "a folder that has gone still opens a terminal");
    assert.equal(folderFor("", ["/work"], kindOf), "/work");
    assert.equal(folderFor(undefined, ["/nowhere"], kindOf), null);
  });

  test("a path that is not a full one is not resolved against wherever Enio was started", () => {
    assert.equal(folderFor("app", ["/work"], kindOf), "/work");
    assert.equal(folderFor("../work/app", ["/work"], kindOf), "/work");
    assert.equal(folderFor({ toString: () => "/work/app" } as unknown as string, ["/work"], kindOf), "/work");
  });
});

describe("what a shell is started with", () => {
  test("the person's shell as a login shell, at the folder, at the window's size", () => {
    const { all, ptys } = world();
    const made = all.open({ cwd: "/work/app/package.json", cols: 120, rows: 40 });
    assert.deepEqual(made, { id: "t1", cwd: "/work/app", shell: "fish" });
    assert.deepEqual([ptys[0]!.shell, ptys[0]!.args, ptys[0]!.opts.cwd, ptys[0]!.opts.cols, ptys[0]!.opts.rows], ["/opt/fish", ["-l"], "/work/app", 120, 40]);
  });

  test("a shell that is not a file on this machine gives way to the system's", () => {
    const kindOf = (p: string) => (p === "/bin/zsh" ? "file" : null);
    assert.equal(shellFor({ SHELL: "/gone/fish" }, "darwin", kindOf), "/bin/zsh");
    assert.equal(shellFor({ SHELL: "fish" }, "linux", kindOf), "/bin/bash");
    assert.equal(shellFor({}, "darwin", kindOf), "/bin/zsh");
  });

  test("the launch's own variables stay out of it", () => {
    const env = shellEnv({ PATH: "/usr/bin", npm_lifecycle_event: "start", npm_config_prefix: "/x", INIT_CWD: "/repo/desktop", ELECTRON_RUN_AS_NODE: "1", TERM: "dumb", EDITOR: "vim", GONE: undefined });
    assert.deepEqual(env, { PATH: "/usr/bin", EDITOR: "vim", TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "Enio" });
  });

  test("a size that is not one is a usable one", () => {
    const { all, ptys } = world();
    all.open({ cols: "wide" as unknown as number, rows: 0 });
    assert.deepEqual([ptys[0]!.opts.cols, ptys[0]!.opts.rows], [80, 2]);
    all.resize("t1", 100000, NaN);
    assert.deepEqual(ptys[0]!.sizes, [[500, 24]]);
  });

  test("one more than the window may hold is refused, and closing one makes room", () => {
    const { all } = world({ limit: 2 });
    all.open({});
    all.open({});
    assert.throws(() => all.open({}), /2 terminals are open\. Close one first\./);
    all.close("t1");
    assert.equal(all.open({}).id, "t3", "an id is never given twice: output for the closed one must not find the new one");
  });
});

describe("output, and the end of a shell", () => {
  test("what a shell prints crosses to the window gathered, in order", async () => {
    const { all, ptys, sent } = world();
    all.open({});
    for (const piece of ["a", "b", "c"]) ptys[0]!.say(piece);
    assert.deepEqual(sent, [], "not a message per piece");
    await wait(40);
    assert.deepEqual(sent, [["terminal-data", { id: "t1", data: "abc" }]]);
  });

  test("a shell that ends says what it had still to say, then that it ended, once", async () => {
    const { all, ptys, sent } = world();
    all.open({});
    ptys[0]!.say("bye");
    ptys[0]!.end(3);
    assert.deepEqual(sent, [["terminal-data", { id: "t1", data: "bye" }], ["terminal-exit", { id: "t1", code: 3 }]]);
    ptys[0]!.end(3);
    ptys[0]!.say("late");
    await wait(40);
    assert.equal(sent.length, 2);
    assert.equal(all.count(), 0);
    assert.equal(all.write("t1", "x"), false, "a key after the end goes nowhere");
  });

  test("a terminal the person closed is ended, and nothing more is heard of it", async () => {
    const { all, ptys, sent } = world();
    all.open({});
    ptys[0]!.say("half a line");
    assert.equal(all.close("t1"), true);
    assert.equal(ptys[0]!.killed, true);
    ptys[0]!.say("more");
    ptys[0]!.end(0);
    await wait(40);
    assert.deepEqual(sent, []);
    assert.equal(all.close("t1"), false);
  });

  test("the window going away ends every shell", () => {
    const { all, ptys } = world();
    all.open({});
    all.open({});
    all.closeAll();
    assert.deepEqual([ptys[0]!.killed, ptys[1]!.killed, all.count()], [true, true, 0]);
  });

  test("keys reach the shell they were typed in; a write that is no text, or too long to be a paste, is refused whole", () => {
    const { all, ptys } = world();
    all.open({});
    all.open({});
    assert.equal(all.write("t2", "ls\r"), true);
    assert.deepEqual([ptys[0]!.wrote, ptys[1]!.wrote], [[], ["ls\r"]]);
    assert.equal(all.write("t1", 7 as unknown as string), false);
    assert.equal(all.write("t1", ""), false);
    assert.equal(all.write("t1", "x".repeat(MAX_WRITE + 1)), false);
    assert.equal(all.write("nobody", "x"), false);
    assert.deepEqual(ptys[0]!.wrote, []);
    ptys[1]!.killed = true;
    assert.equal(all.write("t2", "x"), false, "a shell that died under the key is not a crash of the window");
  });
});

describe("the panel's own arithmetic", () => {
  test("its height leaves the conversation room, in a window of any size", () => {
    assert.equal(lib.fitHeight(NaN, 760), lib.DEFAULT_HEIGHT);
    assert.equal(lib.fitHeight(5000, 760), 540);
    assert.equal(lib.fitHeight(10, 760), lib.MIN_HEIGHT);
    assert.equal(lib.fitHeight(400, 300), lib.MIN_HEIGHT, "a window too short for both still shows a terminal");
  });

  test("a tab is called by its folder", () => {
    assert.equal(lib.tabTitle("/Users/me/enio-workspace/assets/2026-12-09-1936-react-todo-app"), "2026-12-09-1936-react-todo-app");
    assert.equal(lib.tabTitle("/work/app/"), "app");
    assert.equal(lib.tabTitle("/"), "/");
  });
});

describe("light, dark or the system's", async () => {
  const APPEARANCE = "../desktop/appearance.js";
  const { asAppearance, readAppearance, writeAppearance } = (await import(APPEARANCE)).default;
  const disk = (text?: string) => {
    const held = { text };
    return { held, fs: { readFileSync: () => { if (held.text === undefined) throw new Error("ENOENT"); return held.text; }, writeFileSync: (_: string, t: string) => { held.text = t; } } };
  };

  test("never chosen, unreadable or anything else is the system's: the window is as it always was", () => {
    assert.equal(readAppearance("f", disk().fs), "system");
    assert.equal(readAppearance("f", disk("{ not json").fs), "system");
    assert.equal(readAppearance("f", disk('{"appearance":"sepia"}').fs), "system");
    assert.equal(readAppearance("f", disk("null").fs), "system");
    for (const v of [undefined, null, 1, "Dark", "constructor"]) assert.equal(asAppearance(v), "system");
  });

  test("a choice is kept as chosen and read back", () => {
    const d = disk();
    assert.equal(writeAppearance("f", d.fs, "dark"), "dark");
    assert.equal(readAppearance("f", d.fs), "dark");
    assert.equal(writeAppearance("f", d.fs, "neon"), "system", "what is kept is one of the three");
    assert.equal(readAppearance("f", d.fs), "system");
  });
});

describe("the terminal is the window's, and the agent has no way to it", () => {
  // Where the sources are, from src/ or from dist/.
  const src = join(repo, "src");
  const sources = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.ts$/.test(f) && !/\.test\.ts$/.test(f))
    .map((f) => join(src, f))
    .filter((f) => statSync(f).isFile());

  test("nothing the agent is made of names the pty, the shells or their bridge", () => {
    assert.ok(sources.length > 100, `walked ${sources.length} sources`);
    const named = sources.filter((f) => /node-pty|desktop\/terminal|terminal-(open|input|resize|close)|terminalOpen|terminalInput/.test(readFileSync(f, "utf8")));
    assert.deepEqual(named, []);
  });

  test("the shells answer the window's own page only, and the bridge is all that reaches them", () => {
    const main = readFileSync(join(repo, "desktop", "main.js"), "utf8");
    // Each handler, read from where it starts to where the next begins.
    const starts = [...main.matchAll(/ipcMain\.(?:handle|on)\("(terminal-[a-z]+)"/g)];
    assert.deepEqual(starts.map((m) => m[1]).sort(), ["terminal-close", "terminal-input", "terminal-open", "terminal-resize", "terminal-state"]);
    for (const m of starts) assert.match(main.slice(m.index, m.index! + 260), /fromWindow\(event\)/, m[1]);
    // No HTTP path of the agent's is a terminal's.
    const routed = sources.filter((f) => /["'`]\/terminals?\b/.test(readFileSync(f, "utf8")));
    assert.deepEqual(routed, []);
  });
});
