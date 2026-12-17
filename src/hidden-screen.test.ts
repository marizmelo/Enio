import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, closeSync, constants as fsConstants, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface as createLineReader } from "node:readline";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

// The real helper runs under the installed runtime's interpreter, found
// as ax-bridge.test.ts finds it; everything else here uses a stand-in.
// The tests that only run a script of their own under it name it by this
// path; the agent is told where it is only when the real helper is asked
// for (below).
const runtime = [process.env.ENIO_DIR, join(homedir(), ".enio", "runtime")]
  .filter((dir): dir is string => Boolean(dir))
  .find((dir) => existsSync(join(dir, ".venv", "bin", "python")));
const scratch = mkdtempSync(join(tmpdir(), "enio-hidden-screen-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
// No runtime for the agent in this process unless the real helper is
// asked for, and none for an agent a test starts (agentEnv). Given the
// installed one, all that kept a holder with no stand-in from making a
// real display was the setting being off: with makeIfChosen changed to
// make the screen whatever the setting says, the lease tests asked the
// runtime's interpreter for the real helper sixteen times and passed
// (counted with a stand-in put in the interpreter's place).
const noRuntime = join(scratch, "runtime");
process.env.ENIO_DIR = (process.env.ENIO_TEST_SCREEN === "1" ? runtime : undefined) ?? noRuntime;
process.env.ENIO_ROUTING = "0";
// A model asked for by mistake is asked of nothing, never of the person's.
process.env.ENIO_BASE_URL = "http://127.0.0.1:9/v1";
delete process.env.ENIO_DESKTOP;
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });
after(() => rmSync(scratch, { recursive: true, force: true }));

/**
 * The hidden screen (hidden-screen.ts, scripts/hidden_screen.py): the
 * setting, which apps a plan's run may keep there, what the agent tells the
 * helper around each step, and that nothing about it can fail a plan.
 *
 * What breaks quietly here is an app of the person's moved where they
 * cannot see it, an app they asked to see kept away from them, and a plan
 * that fails because the screen did. So the apps a plan names are read
 * from the compiled shapes the plan tool writes, the run is driven through
 * approvePlan itself, and a helper that fails, dies or refuses is a run on
 * the person's screen. The helper is a stand-in that writes down what it
 * was told; the real one is run when asked (ENIO_TEST_SCREEN=1), because
 * it makes a display and moves a window.
 */
const hs = await import("./hidden-screen.js");
const { answerScreenAsk, screenAsk, useAppsOnDisk, HIDDEN_ON, NOT_HELD_HERE } = await import("./screen-ask.js");
const { againPlan, approvePlan, proposePlan } = await import("./plans.js");
const { handle } = await import("./routes/screen-routes.js");
const store = await import("./memory/store.js");
const { lastTurnsCalled } = await import("./memory/traces.js");
const { runTurn } = await import("./agent.js");
// This process holds the screen, as `enio serve` does; two tests let go.
assert.equal(await hs.holdScreenHere(), true);

const STUB = String.raw`
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const [log, mode] = process.argv.slice(2);
const say = (o) => process.stdout.write(JSON.stringify(o) + "\n");
// When each stand-in began and ended, apart from what it was told.
appendFileSync(log + ".life", "start " + process.pid + "\n");
// A Mac with no way to make one, which fails the same way every time, and
// one that would not make it this once.
if (mode === "fail") { say({ event: "failed", error: "macOS on this computer has no way to make a hidden screen", lasting: true }); process.exit(1); }
if (mode === "fail-once") { say({ event: "failed", error: "macOS would not make the hidden screen" }); process.exit(1); }
if (mode === "die") { process.stderr.write("Traceback: something broke\n"); process.exit(3); }
let apps =
  mode === "with-apps" || mode === "bring-empty" || mode === "bring-late" || mode === "bring-second-late" ? [{ pid: 11, name: "TextEdit", windows: 1 }, { pid: 12, name: "Pages", windows: 2 }]
  // Visual Studio Code calls itself Code; its bundle is the name said.
  : mode === "with-code" ? [{ pid: 13, name: "Code", full: "Visual Studio Code", windows: 1 }]
  // Two apps one word fits, and "me" is the first letters of one of them.
  : mode === "with-microsoft" ? [{ pid: 14, name: "Microsoft Excel", windows: 1 }, { pid: 15, name: "Microsoft Word", windows: 2 }, { pid: 16, name: "Safari", windows: 1 }]
  // An app whose name has no letter in it, as its menu row sends it back.
  : mode === "with-stars" ? [{ pid: 17, name: "★", full: "Stars", windows: 1 }, { pid: 11, name: "TextEdit", windows: 1 }]
  : [];
let brings = 0;
const ready = () => {
  say({ event: "ready", display: 99, bounds: [-1920, 0, 1920, 1200] });
  if (apps.length) say({ event: "apps", apps });
};
// A screen macOS takes a moment to make.
if (mode === "slow") setTimeout(ready, 400); else ready();
// The person's displays arranged again: the screen is somewhere else.
if (mode === "moved") setTimeout(() => say({ event: "apps", apps, bounds: [2560, 0, 1920, 1200] }), 100);
createInterface({ input: process.stdin })
  .on("line", (line) => {
    const msg = JSON.parse(line);
    appendFileSync(log, line + "\n");
    if (mode === "refuse") return say({ id: msg.id, ok: false, error: "no" });
    // A helper busy with something else: read, and answered too late.
    if (mode === "late" && msg.cmd === "run-start") return;
    if (mode === "late-step" && msg.cmd === "step-start") return;
    if (msg.cmd === "run-start") {
      // An app asked for is the person's, one kept by an earlier run too.
      const released = apps.filter((a) => (msg.asked ?? []).includes(a.name)).map((a) => a.name);
      if (released.length) {
        apps = apps.filter((a) => !released.includes(a.name));
        say({ event: "apps", apps });
      }
      return say({ id: msg.id, ok: true, released });
    }
    if (msg.cmd === "step-end" && mode !== "with-apps") {
      apps = [{ pid: 42, name: "Numbers", windows: 1 }];
      say({ event: "apps", apps });
      return say({ id: msg.id, ok: true, kept: ["Numbers"] });
    }
    // Answered with nothing (it quit a moment ago), and not answered at all.
    if (mode === "bring-empty" && msg.cmd === "bring") return say({ id: msg.id, ok: true, brought: [] });
    if (mode === "bring-late" && msg.cmd === "bring") return;
    // Answers the first bring of a list and falls silent on the second.
    if (mode === "bring-second-late" && msg.cmd === "bring" && ++brings === 2) return;
    if (msg.cmd === "bring") {
      const brought = apps.filter((a) => !msg.app || a.name === msg.app).map((a) => a.name);
      apps = apps.filter((a) => !brought.includes(a.name));
      say({ event: "apps", apps });
      return say({ id: msg.id, ok: true, brought });
    }
    say({ id: msg.id, ok: true });
  })
  .on("close", () => {
    appendFileSync(log, JSON.stringify({ closed: true }) + "\n");
    // One that runs on after its agent has gone, and one slow to end.
    if (mode === "linger") return setInterval(() => {}, 1000);
    const end = () => {
      appendFileSync(log + ".life", "end " + process.pid + "\n");
      process.exit(0);
    };
    if (mode === "slow-end") setTimeout(end, 600);
    else end();
  });
`;
const stubPath = join(scratch, "stub.mjs");
writeFileSync(stubPath, STUB);
const logPath = join(scratch, "told.log");

/** What the stand-in was told, as objects, as they were sent. */
function toldRaw(): Array<Record<string, unknown>> {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

/** What the stand-in was told, without the command ids and the run ids,
 *  which change from test to test. */
function told(): Array<Record<string, unknown>> {
  return toldRaw().map(({ id: _id, run: _run, ...rest }) => rest);
}

async function withStub(mode = "plain", wait?: number) {
  await hs.stopHiddenScreen();
  rmSync(logPath, { force: true });
  rmSync(`${logPath}.life`, { force: true });
  hs.useScreenHelper({ command: process.execPath, args: [stubPath, logPath, mode], wait });
}

/** Each stand-in's start and end, in order, by its pid. */
function lives(): string[] {
  return existsSync(`${logPath}.life`) ? readFileSync(`${logPath}.life`, "utf8").split("\n").filter(Boolean) : [];
}

async function until(done: () => boolean, ms = 3_000) {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await sleep(20);
  return done();
}

const settingFile = join(scratch, "machine", "screen.json");
const { config } = await import("./config.js");
/** Where the lease is, worked out as the agent works it out: the
 *  machine's state folder itself. */
const leaseFolder = () => config.machineStateDir;
/** The lease's lock, taken as the agent takes it: macOS's O_EXLOCK, in
 *  an open of the folder to be searched (O_SEARCH). Throws EAGAIN while
 *  somebody else has it, this process included: the lock is the open's,
 *  not the process's. */
const lockLease = (path = leaseFolder()) => openSync(path, 0x40000000 | fsConstants.O_DIRECTORY | 0x20 | fsConstants.O_NONBLOCK);
const leaseSkip = process.platform === "darwin" ? false : "the lease is macOS's";
const distModule = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "hidden-screen.js")).href;
/** What another agent is started with: this suite's folders, the state
 *  folder a test names, and never the installed runtime, so the only
 *  helper it can start is a stand-in it was given. */
const agentEnv = (machine?: string) => ({ ...process.env, ENIO_DIR: noRuntime, ...(machine ? { ENIO_MACHINE_STATE_DIR: machine } : {}) });

/** The suite's state folder moved to `away` and made again where it was
 *  with what it held, as a person putting it back or a program replacing
 *  it would. */
function replaceFolder(away: string): void {
  const made = `${leaseFolder()}-made`;
  cpSync(leaseFolder(), made, { recursive: true });
  renameSync(leaseFolder(), away);
  renameSync(made, leaseFolder());
}

/** The suite's own state folder put back where it was. */
function putBack(away: string): void {
  if (!existsSync(away)) return;
  rmSync(leaseFolder(), { recursive: true, force: true });
  renameSync(away, leaseFolder());
}

/**
 * Another agent on a state folder the test names, holding or waiting as
 * `enio serve` does, looking and asking again every tenth of a second,
 * with a stand-in helper when it is given one. It says on every change
 * whether it holds the screen, the screen's status and why not; what else
 * it prints is kept apart.
 */
function agentOn(machine: string, helperArgs?: string[]) {
  const code =
    `const hs = await import(${JSON.stringify(distModule)});` +
    (helperArgs ? `hs.useScreenHelper({ command: process.execPath, args: ${JSON.stringify(helperArgs)} });` : "") +
    "let was = null;" +
    "const say = () => { const s = hs.screenState(); const now = String(hs.holdsScreen()) + ' ' + s.status + ' ' + (s.reason ?? '-');" +
    " if (now !== was) { was = now; console.log('state ' + now); } };" +
    "await hs.holdScreenHere(true, { retry: 100, check: 100 }); say(); setInterval(say, 20);";
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
    stdio: ["ignore", "pipe", "inherit"],
    env: agentEnv(machine),
  });
  const states: string[] = [];
  const logged: string[] = [];
  createLineReader({ input: child.stdout! }).on("line", (line) => (line.startsWith("state ") ? states.push(line.slice(6)) : logged.push(line)));
  return {
    child,
    states,
    logged,
    holds: () => states.at(-1)?.startsWith("true ") ?? false,
    end: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGKILL");
      await once(child, "exit");
    },
  };
}

describe("the setting", () => {
  test("is the person's screen until they choose, and anything unreadable is that too", () => {
    rmSync(settingFile, { force: true });
    assert.equal(hs.screenWhere(), "mine");
    writeFileSync(settingFile, "{ not json");
    assert.equal(hs.screenWhere(), "mine");
    writeFileSync(settingFile, JSON.stringify({ where: "somewhere" }));
    assert.equal(hs.screenWhere(), "mine");
  });

  test("is kept in the machine's state, where desktop control is", async () => {
    await withStub();
    await hs.setScreenWhere("hidden");
    assert.deepEqual(JSON.parse(readFileSync(settingFile, "utf8")), { where: "hidden" });
    await hs.setScreenWhere("mine");
    assert.deepEqual(JSON.parse(readFileSync(settingFile, "utf8")), { where: "mine" });
  });
});

describe("which apps a plan names", () => {
  // The shapes compileAction writes, as they reach the sheet.
  const open = (app: string, behind = false) => `do shell script "open ${behind ? "-g " : ""}-a " & quoted form of "${app}"`;
  const bridge = (cmd: string, app: string, what: string) =>
    `do shell script quoted form of "/py" & " " & quoted form of "/ax_bridge.py" & " ${cmd} " & quoted form of "${app}" & " " & quoted form of "${what}"`;

  test("from the harness's own steps", () => {
    assert.deepEqual(hs.planApps([{ script: open("TextEdit") }, { script: open("Numbers", true) }]), ["TextEdit", "Numbers"]);
    assert.deepEqual(hs.planApps([{ script: bridge("press", "Calculator", "7") }, { script: bridge("menu", "Pages", "File > New") }]), ["Calculator", "Pages"]);
    assert.deepEqual(hs.planApps([{ script: bridge("settext", "Notes", "milk") }]), ["Notes"]);
  });

  test("from a model's AppleScript, JXA, shell and Python, and never System Events", () => {
    assert.deepEqual(hs.planApps([{ script: 'tell application "System Events" to tell process "Keynote" to keystroke "n"' }]), ["Keynote"]);
    assert.deepEqual(hs.planApps([{ script: 'tell application "Numbers" to make new document' }]), ["Numbers"]);
    assert.deepEqual(hs.planApps([{ script: 'Application("Mail").activate()', kind: "applescript" }]), ["Mail"]);
    assert.deepEqual(hs.planApps([{ script: 'open -a "Visual Studio Code" ~/notes.md', kind: "shell" }]), ["Visual Studio Code"]);
    assert.deepEqual(hs.planApps([{ script: "open -ga TextEdit && sleep 1", kind: "shell" }]), ["TextEdit"]);
    assert.deepEqual(hs.planApps([{ script: 'import subprocess\nsubprocess.run(["open", "-g", "-a", "Preview", "a.pdf"])', kind: "python" }]), ["Preview"]);
    assert.deepEqual(hs.planApps([{ script: 'do shell script "open -a \\"Google Chrome\\" https://example.com"' }]), ["Google Chrome"]);
    assert.deepEqual(hs.planApps([{ script: "echo hi", kind: "shell" }]), []);
  });

  test("what a step opens, which the helper waits for", () => {
    assert.deepEqual(hs.appsOpenedBy({ script: open("TextEdit", true) }), ["TextEdit"]);
    assert.deepEqual(hs.appsOpenedBy({ script: 'tell application "Numbers" to activate' }), []);
  });

  test("an app given by the path to its bundle is said by the bundle's name, however long the path", () => {
    // The real helper's own test opens an app from the temp folder, a path
    // of 103 characters. Held to a name's 80, it was no app at all: the
    // run named nothing, and its window stayed on the person's screen.
    const deep = `/var/folders/mh/${"x".repeat(30)}/T/enio-hidden-screen-AbCdEf/real/EnioScreenTest4242.app`;
    assert.ok(deep.length > 80);
    assert.deepEqual(hs.appsOpenedBy({ script: open(deep, true) }), ["EnioScreenTest4242"]);
    assert.deepEqual(hs.planApps([{ script: open(deep) }, { script: 'tell application "System Events" to keystroke "x"' }]), ["EnioScreenTest4242"]);
    assert.deepEqual(hs.keptFor([{ script: open(deep) }], null), { names: [], asked: ["EnioScreenTest4242"] });
    assert.deepEqual(hs.opensOnly({ script: `open -a '${deep}'`, kind: "shell" }), ["EnioScreenTest4242"]);
    // Quoted, bare, and as Python's argument list; a model's tell and JXA too.
    assert.deepEqual(hs.planApps([{ script: `open -a "${deep}" && sleep 1`, kind: "shell" }]), ["EnioScreenTest4242"]);
    assert.deepEqual(hs.planApps([{ script: `open -ga ${deep} && sleep 1`, kind: "shell" }]), ["EnioScreenTest4242"], "a bare path is not cut to its first 80 characters");
    assert.deepEqual(hs.planApps([{ script: `import subprocess\nsubprocess.run(["open", "-a", "${deep}"])`, kind: "python" }]), ["EnioScreenTest4242"]);
    assert.deepEqual(hs.planApps([{ script: `tell application "${deep}" to activate` }]), ["EnioScreenTest4242"]);
    assert.deepEqual(hs.planApps([{ script: `Application("${deep}").activate()` }]), ["EnioScreenTest4242"]);
    // The name and the path are one app, said once.
    assert.deepEqual(hs.planApps([{ script: open("/Applications/TextEdit.app/") }, { script: bridge("settext", "TextEdit", "hi") }]), ["TextEdit"]);
    assert.deepEqual(hs.planApps([{ script: open("/System/Applications/Utilities/Terminal.APP") }]), ["Terminal"]);
    // Asked for is read off the name: the folders of a path ask for nothing.
    const numbers = [{ script: open("/Applications/Numbers.app", true) }, { script: bridge("settext", "Numbers", "1") }];
    assert.deepEqual(hs.keptFor(numbers, "open my applications folder and tidy it"), { names: ["Numbers"], asked: [] });
    assert.deepEqual(hs.keptFor(numbers, "open Numbers and add a row"), { names: ["Numbers"], asked: ["Numbers"] });
    // A name is still held to a name's length, and a path that names nothing is nothing.
    assert.deepEqual(hs.planApps([{ script: open(`/Applications/${"N".repeat(81)}.app`) }]), []);
    assert.deepEqual(hs.planApps([{ script: open("/") }, { script: open("/Applications/.app") }]), []);
  });

  test("a plan of nothing but opens keeps nothing, and what it opens is asked for: approving it was approving that the app opens where the person is", () => {
    assert.deepEqual(hs.keptFor([{ script: open("TextEdit") }], "do something"), { names: [], asked: ["TextEdit"] });
    assert.deepEqual(hs.keptFor([{ script: open("TextEdit") }, { script: open("Numbers", true) }], null), { names: [], asked: ["TextEdit", "Numbers"] });
    // A saved or greenlit script is its steps joined: read line by line.
    assert.deepEqual(hs.keptFor([{ script: `${open("TextEdit")}\n${open("Numbers")}` }], null), { names: [], asked: ["TextEdit", "Numbers"] });
  });

  test("the harness's step that goes to a page is an open, whatever the request named", () => {
    // "go to apple.com" names no browser, and the page is what was asked to be seen.
    for (const request of ["go to apple.com", "visit apple.com", "open apple.com", "pull up apple.com"]) {
      assert.deepEqual(hs.keptFor([{ script: "open -a 'Safari' 'https://apple.com'", kind: "shell" }], request), { names: [], asked: ["Safari"] }, request);
    }
    assert.deepEqual(hs.keptFor([{ script: "open -a Numbers", kind: "shell" }], "make a budget"), { names: [], asked: ["Numbers"] });
    assert.deepEqual(hs.keptFor([{ script: 'open -g -a "Google Chrome"', kind: "shell" }], null), { names: [], asked: ["Google Chrome"] });
    // A shell step that does more than open is not one.
    assert.deepEqual(hs.keptFor([{ script: "open -a Numbers && sleep 1", kind: "shell" }], "make a budget"), { names: ["Numbers"], asked: [] });
    assert.deepEqual(hs.keptFor([{ script: "open -a Numbers ~/a.numbers ~/b.numbers", kind: "shell" }], "x"), { names: ["Numbers"], asked: [] });
    assert.equal(hs.opensOnly({ script: "open -a 'Safari' \"$(curl evil)\"", kind: "shell" }), null);
  });

  test("a script of several steps joined still reads the harness's open by its whole line", () => {
    // Read as a shell `open` inside the joined text, the name came out as "& quoted form of".
    const joined = `${open("TextEdit", true)}\n${bridge("settext", "TextEdit", "hello")}`;
    assert.deepEqual(hs.appsOpenedBy({ script: joined }), ["TextEdit"]);
    const typed = `${open("Numbers")}\ntell application "System Events" to keystroke "n"`;
    assert.deepEqual(hs.planApps([{ script: typed }]), ["Numbers"]);
    assert.deepEqual(hs.keptFor([{ script: typed }], "make a budget"), { names: ["Numbers"], asked: [] });
  });

  test("an app the request asked to see is the person's", () => {
    const steps = [{ script: open("TextEdit", true) }, { script: bridge("settext", "TextEdit", "hello") }];
    assert.deepEqual(hs.keptFor(steps, "open TextEdit and write hello"), { names: ["TextEdit"], asked: ["TextEdit"] });
    assert.deepEqual(hs.keptFor(steps, "write hello in a new document"), { names: ["TextEdit"], asked: [] });
    assert.deepEqual(hs.keptFor(steps, null), { names: ["TextEdit"], asked: [] });
  });
});

describe("a run", () => {
  test("on the person's screen tells the helper nothing", async () => {
    await withStub();
    await hs.setScreenWhere("hidden");
    await hs.setScreenWhere("mine");
    rmSync(logPath, { force: true });
    const screen = await hs.beginScreenRun([{ script: "echo hi", kind: "shell" }], "x");
    await screen.beforeStep({ script: "echo hi", kind: "shell" });
    await screen.afterStep();
    await screen.end();
    assert.deepEqual(told(), []);
  });

  test("an approved plan tells the helper around every step, and what the run kept is listed", async () => {
    await withStub();
    await hs.setScreenWhere("hidden");
    rmSync(logPath, { force: true });
    const plan = proposePlan({
      summary: "Make a spreadsheet",
      kind: "applescript",
      request: "make me a budget spreadsheet",
      steps: [
        // Names Numbers and runs nothing that touches it.
        { summary: "First", script: "echo 'tell application \"Numbers\"'", kind: "shell" },
        { summary: "Second", script: "echo done", kind: "shell" },
      ],
    });
    const out = await approvePlan(plan, { locked: async () => false });
    assert.equal(out.status, "approved");
    assert.deepEqual(told(), [
      { cmd: "run-start", names: ["Numbers"], asked: [] },
      { cmd: "step-start", opens: [] },
      { cmd: "step-end", hold: false },
      { cmd: "step-start", opens: [] },
      { cmd: "step-end", hold: false },
      { cmd: "run-end" },
    ]);
    assert.deepEqual(hs.screenState().apps, [{ pid: 42, name: "Numbers", windows: 1 }]);
    assert.equal(hs.screenState().working, false);
  });

  test("the keyboard is held across a step a later step relies on, and given back after the last that needs it", async () => {
    await withStub();
    await hs.setScreenWhere("hidden");
    rmSync(logPath, { force: true });
    // Read as plan-front.ts reads them, by their text, and harmless to run:
    // the second presses keys, the third presses a control in an app.
    const plan = proposePlan({
      summary: "Write it",
      kind: "applescript",
      request: "write hello in a new document",
      steps: [
        { summary: "Open", script: "echo 'tell application \"Numbers\"'", kind: "shell" },
        { summary: "Type", script: "echo keystroke", kind: "shell" },
        { summary: "Wait", script: "echo wait", kind: "shell" },
        { summary: "Press", script: "echo 'tell application \"System Events\" to click button 1'", kind: "shell" },
        { summary: "Done", script: "echo done", kind: "shell" },
      ],
    });
    assert.equal((await approvePlan(plan, { locked: async () => false })).status, "approved");
    assert.deepEqual(
      told().filter((t) => t.cmd === "step-end").map((t) => t.hold),
      [true, true, true, false, false],
      "held while a step that types or presses is still to come",
    );
  });

  test("a later step that only brings its app forward does not hold the keyboard: it brings forward what it needs", async () => {
    await withStub();
    await hs.setScreenWhere("hidden");
    rmSync(logPath, { force: true });
    const plan = proposePlan({
      summary: "Show it",
      kind: "applescript",
      request: "make a budget",
      steps: [
        { summary: "Open", script: "echo 'tell application \"Numbers\"'", kind: "shell" },
        { summary: "Front", script: "echo 'tell application \"Numbers\" to activate'", kind: "shell" },
        { summary: "Done", script: "echo done", kind: "shell" },
      ],
    });
    assert.equal((await approvePlan(plan, { locked: async () => false })).status, "approved");
    assert.deepEqual(told().filter((t) => t.cmd === "step-end").map((t) => t.hold), [false, false, false]);
  });

  test("the apps read as asked for when the plan was proposed are not kept when it is approved", async () => {
    // "ok, open it" after "I can open Notes": the request alone no longer says Notes.
    await withStub();
    await hs.setScreenWhere("hidden");
    rmSync(logPath, { force: true });
    const plan = proposePlan({
      summary: "Notes",
      kind: "applescript",
      request: "ok, open it and write milk",
      asked: ["Notes"],
      steps: [{ summary: "Write", script: "echo 'tell application \"Notes\"'", kind: "shell" }],
    });
    assert.equal((await approvePlan(plan, { locked: async () => false })).status, "approved");
    assert.deepEqual(told()[0], { cmd: "run-start", names: ["Notes"], asked: ["Notes"] });
    // Run again is approved again, and asked for the same.
    const again = againPlan(plan.id);
    assert.ok(again.ok);
    rmSync(logPath, { force: true });
    assert.equal((await approvePlan(again.plan, { locked: async () => false })).status, "approved");
    assert.deepEqual(told()[0], { cmd: "run-start", names: ["Notes"], asked: ["Notes"] });
  });

  test("working there is said only of a run that may put something there", async () => {
    await withStub();
    await hs.setScreenWhere("hidden");
    const steps = [{ summary: "Write hello", script: 'tell application "TextEdit" to make new document', kind: "applescript" as const }];
    const asked = await hs.beginScreenRun(steps, "open TextEdit and write hello");
    assert.equal(hs.screenState().working, false, "its one app was asked for");
    await asked.end();
    const watched = await hs.beginScreenRun(steps, "write hello somewhere", { watched: true });
    assert.equal(hs.screenState().working, false, "watched, it keeps nothing");
    await watched.end();
    const keeps = await hs.beginScreenRun(steps, "write hello somewhere");
    assert.equal(hs.screenState().working, true);
    await keeps.end();
    assert.equal(hs.screenState().working, false);
    await hs.setScreenWhere("mine");
  });

  test("a run the person is watching (a step tested, a script tried) keeps nothing and brings back what it names", () => {
    const steps = [{ script: 'tell application "Numbers" to activate' }];
    assert.deepEqual(hs.keptFor(steps, null, { watched: true }), { names: ["Numbers"], asked: ["Numbers"] });
    assert.deepEqual(hs.keptFor(steps, null, { also: ["Keynote"], watched: true }), { names: ["Numbers", "Keynote"], asked: ["Numbers", "Keynote"] });
    assert.deepEqual(hs.keptFor(steps, null, { asked: ["numbers"] }), { names: ["Numbers"], asked: ["Numbers"] });
    assert.deepEqual(hs.keptFor(steps, null), { names: ["Numbers"], asked: [] });
  });

  test("every command of a run carries its id, and two runs at once are told apart", async () => {
    await withStub();
    await hs.setScreenWhere("hidden");
    rmSync(logPath, { force: true });
    const step = { script: "echo a", kind: "shell" as const };
    const [a, b] = await Promise.all([hs.beginScreenRun([step], null), hs.beginScreenRun([step], null)]);
    await Promise.all([a.beforeStep(step), b.beforeStep(step)]);
    await Promise.all([a.afterStep(), b.afterStep()]);
    await Promise.all([a.end(), b.end()]);
    const raw = toldRaw();
    const ids = [...new Set(raw.map((t) => t.run))];
    assert.equal(ids.length, 2, JSON.stringify(raw));
    for (const id of ids) {
      assert.ok(typeof id === "number", "a run's id is a number");
      assert.deepEqual(raw.filter((t) => t.run === id).map((t) => t.cmd), ["run-start", "step-start", "step-end", "run-end"]);
    }
  });

  test("a helper that refuses every command is a run on the person's screen, and its start is ended", async () => {
    await withStub("refuse");
    await hs.setScreenWhere("hidden");
    const plan = proposePlan({ summary: "s", kind: "applescript", steps: [{ summary: "a", script: "echo a", kind: "shell" }] });
    assert.equal((await approvePlan(plan, { locked: async () => false })).status, "approved");
    assert.ok(await until(() => told().length === 2));
    assert.deepEqual(told().map((t) => t.cmd), ["run-start", "run-end"], "refused at the start, so no step is told");
  });

  test("a start answered too late is a run on the person's screen, ended all the same so it never stays open", async () => {
    // The helper reads in order: the start it reads late is ended by the next line.
    await withStub("late", 200);
    await hs.setScreenWhere("hidden");
    rmSync(logPath, { force: true });
    const step = { script: "echo a", kind: "shell" as const };
    const screen = await hs.beginScreenRun([step], null);
    await screen.beforeStep(step);
    await screen.afterStep();
    await screen.end();
    assert.ok(await until(() => toldRaw().length === 2));
    const [start, end] = toldRaw();
    assert.equal(start!.cmd, "run-start");
    assert.equal(end!.cmd, "run-end");
    assert.equal(end!.run, start!.run, "the end names the start it ends");
    assert.equal(hs.screenState().working, false);
  });

  test("a step answered too late leaves the rest of the run quiet but for its end", async () => {
    await withStub("late-step", 200);
    await hs.setScreenWhere("hidden");
    rmSync(logPath, { force: true });
    const step = { script: "echo a", kind: "shell" as const };
    const screen = await hs.beginScreenRun([step, step], null);
    for (let i = 0; i < 2; i++) {
      await screen.beforeStep(step);
      await screen.afterStep();
    }
    await screen.end();
    assert.ok(await until(() => told().length === 3));
    assert.deepEqual(told().map((t) => t.cmd), ["run-start", "step-start", "run-end"], "one slow answer costs one wait");
  });
});

describe("everything degrades", () => {
  test("a Mac that cannot make one says why, and plans run as before", async () => {
    await withStub("fail");
    const state = await hs.setScreenWhere("hidden");
    assert.equal(state.status, "failed");
    assert.match(String(state.reason), /no way to make a hidden screen/);
    const plan = proposePlan({ summary: "s", kind: "applescript", steps: [{ summary: "a", script: "echo a", kind: "shell" }] });
    assert.equal((await approvePlan(plan, { locked: async () => false })).status, "approved");
  });

  test("a Mac that cannot make one is not offered it again; one that would not this once is", async () => {
    const { canTryAgain } = await import("../desktop/renderer/src/lib/hidden-screen.js" as string);
    await withStub("fail");
    const lasting = await hs.setScreenWhere("hidden");
    assert.equal(lasting.can, false, "the same at every try");
    assert.equal(canTryAgain(lasting), false);
    const started = lives().length;
    assert.equal((await hs.setScreenWhere("hidden")).status, "failed");
    assert.equal(lives().length, started, "and not tried again");
    await hs.setScreenWhere("mine");
    await withStub("fail-once");
    const once = await hs.setScreenWhere("hidden");
    assert.equal(once.status, "failed");
    assert.equal(once.can, true);
    assert.equal(canTryAgain(once), true, "it may work next time");
    await hs.setScreenWhere("mine");
  });

  test("one process on the computer holds it: a second is told another Enio holds it, and takes it over by itself once that one has gone", { skip: leaseSkip }, async () => {
    await withStub();
    await hs.setScreenWhere("mine");
    await hs.holdScreenHere(false);
    // Another process on the same state folder, as a second `enio serve` is.
    const other = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const hs = await import(${JSON.stringify(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "hidden-screen.js")).href)});` +
          // Said as a string, here and in every process a test reads the
          // words of: with FORCE_COLOR set, as a terminal that draws colour
          // sets it, console.log writes a bare true or a number with colour
          // codes round it even into a pipe, and "true" was not what came.
          "console.log(String(await hs.holdScreenHere())); setInterval(() => {}, 1000);",
      ],
      { stdio: ["ignore", "pipe", "inherit"], env: agentEnv() },
    );
    let killed = false;
    try {
      const [first] = (await once(other.stdout!, "data")) as [Buffer];
      assert.equal(first.toString().trim(), "true", "the other process holds it");
      // Asked again every tenth of a second here, where the app asks every five.
      assert.equal(await hs.holdScreenHere(true, { retry: 100, check: 100 }), false);
      assert.equal(hs.holdsScreen(), false);
      const said = await answerScreenAsk({ kind: "hidden" }, "work on the hidden screen");
      assert.equal(said?.reply, "I can't use a hidden screen here: another Enio running on this computer holds it. I'm working on your screen.");
      assert.equal((await hs.setScreenWhere("hidden")).where, "mine");
      assert.equal(hs.screenWhere(), "mine", "the choice is not kept here");
      assert.equal(await hs.startHiddenScreen(), false);
      // The other one switched it on: the setting they share says hidden,
      // and this one still works on the person's screen, and says so.
      writeFileSync(settingFile, JSON.stringify({ where: "hidden" }));
      const state = hs.screenState();
      assert.deepEqual([state.where, state.can, state.reason], ["mine", false, hs.HELD_ELSEWHERE]);
      const run = await hs.beginScreenRun([{ script: 'tell application "TextEdit" to activate' }], "write hello");
      await run.beforeStep({ script: 'tell application "TextEdit" to activate' });
      await run.end();
      await sleep(300);
      assert.deepEqual(told(), [], "no helper was started or told");
      assert.equal(hs.holdsScreen(), false, "still asked again, still held by the other");
      // Gone without letting go: its lock went with it. Nothing here asks
      // for it: this process takes it by itself, and makes the screen the
      // person chose.
      other.kill("SIGKILL");
      await once(other, "exit");
      killed = true;
      assert.ok(await until(() => hs.holdsScreen()), "taken over once the other has gone");
      assert.ok(await until(() => hs.screenState().status === "on"), "the screen the person chose is made");
      assert.equal(hs.screenState().can, true);
      assert.equal(lives().filter((l) => l.startsWith("start")).length, 1, "one helper");
    } finally {
      if (!killed) {
        other.kill("SIGKILL");
        await once(other, "exit");
      }
      await hs.setScreenWhere("mine");
    }
    // Taken for real: a third is told this one holds it.
    const third = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const hs = await import(${JSON.stringify(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "hidden-screen.js")).href)});` +
          "console.log(String(await hs.holdScreenHere()) + ' ' + hs.screenState().reason); process.exit(0);",
      ],
      { stdio: ["ignore", "pipe", "inherit"], env: agentEnv() },
    );
    const [said] = (await once(third.stdout!, "data")) as [Buffer];
    assert.equal(said.toString().trim(), `false ${hs.HELD_ELSEWHERE}`);
    await once(third, "exit");
    // The app's own timing again.
    assert.equal(await hs.holdScreenHere(), true);
  });

  test("the state folder moved away and made again, and locked by another first: the holder lets its screen go, asks again, and takes it back once it is free", { skip: leaseSkip }, async () => {
    await withStub();
    assert.equal(await hs.holdScreenHere(true, { retry: 100, check: 100 }), true);
    const away = `${leaseFolder()}-away`;
    try {
      await hs.setScreenWhere("hidden");
      assert.equal(hs.screenState().status, "on");
      // Made again with the setting in it, and locked by another process
      // between two looks: the folder at the path is that one's now.
      replaceFolder(away);
      const other = lockLease();
      try {
        assert.ok(await until(() => !hs.holdsScreen()), "the holder sees it is not its own");
        assert.deepEqual([hs.screenState().can, hs.screenState().reason], [false, hs.HELD_ELSEWHERE]);
        assert.ok(await until(() => lives().includes(`end ${lives().find((l) => l.startsWith("start"))!.slice(6)}`)), "its helper is let go: two would be two screens");
      } finally {
        // That one quits, and its lock goes with it.
        closeSync(other);
      }
      assert.ok(await until(() => hs.holdsScreen()), "taken back once it is free");
      assert.ok(await until(() => hs.screenState().status === "on"), "and the screen made again");
    } finally {
      putBack(away);
      await hs.setScreenWhere("mine");
      assert.equal(await hs.holdScreenHere(), true);
    }
  });

  test("a folder put at the path that will not say what it is, and locked by another first: the holder lets its screen go all the same", { skip: leaseSkip }, async (t) => {
    // An ACL that denies reading a folder's attributes: it can be locked
    // and the setting in it read, and nothing can stat it. Read as no
    // folder at the path, a lock met there was the holder's own, and it
    // kept its screen beside the Enio that had locked this one.
    await withStub();
    assert.equal(await hs.holdScreenHere(true, { retry: 100, check: 100 }), true);
    const away = `${leaseFolder()}-denied-away`;
    const denied = `${leaseFolder()}-denied`;
    const plain = (path: string) => {
      try {
        execFileSync("/bin/chmod", ["-N", path], { stdio: "ignore" });
      } catch {
        /* Not there, or no ACL on it. */
      }
    };
    try {
      await hs.setScreenWhere("hidden");
      assert.equal(hs.screenState().status, "on");
      cpSync(leaseFolder(), denied, { recursive: true });
      try {
        execFileSync("/bin/chmod", ["+a", `user:${userInfo().username} deny readattr`, denied], { stdio: "ignore" });
      } catch {
        return t.skip("this file system takes no ACL");
      }
      assert.throws(() => statSync(denied), { code: "EACCES" }, "nothing can ask what it is");
      renameSync(leaseFolder(), away);
      renameSync(denied, leaseFolder());
      assert.equal(hs.screenWhere(), "hidden", "and its setting is read all the same");
      const other = lockLease();
      try {
        assert.ok(await until(() => !hs.holdsScreen()), "the holder sees it is not its own");
        assert.ok(await until(() => lives().some((l) => l.startsWith("end"))), "its helper is let go: two would be two screens");
      } finally {
        closeSync(other);
      }
      assert.ok(await until(() => hs.holdsScreen()), "taken once it is free");
      assert.ok(await until(() => hs.screenState().status === "on"), "and the screen it asks for made");
      // Its own now, and it will not say so either: met at every look as
      // a lock on a path that cannot be asked about, and kept.
      const made = lives().filter((l) => l.startsWith("start")).length;
      await sleep(500);
      assert.equal(hs.holdsScreen(), true, "kept through the looks that could not ask");
      assert.equal(lives().filter((l) => l.startsWith("start")).length, made, "and its helper with it");
    } finally {
      // Let go first: nothing of this process's looks at the folders while
      // they are put back.
      await hs.holdScreenHere(false);
      plain(denied);
      plain(leaseFolder());
      rmSync(denied, { recursive: true, force: true });
      putBack(away);
      writeFileSync(settingFile, JSON.stringify({ where: "mine" }));
      assert.equal(await hs.holdScreenHere(), true);
    }
  });

  test("a program the holder started does not keep the lease when the holder has gone", { skip: leaseSkip }, async () => {
    // The helper is such a program: one that ran on after its agent died
    // must not leave every later Enio told that another holds the screen.
    await hs.holdScreenHere(false);
    const machine = join(scratch, "outlived");
    mkdirSync(machine, { recursive: true });
    const holder = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const hs = await import(${JSON.stringify(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "hidden-screen.js")).href)});` +
          'const held = await hs.holdScreenHere(); const { spawn } = await import("node:child_process");' +
          'const left = spawn("sleep", ["30"], { stdio: "ignore" }); console.log(String(held) + " " + String(left.pid)); process.exit(0);',
      ],
      { stdio: ["ignore", "pipe", "inherit"], env: agentEnv(machine) },
    );
    const [said] = (await once(holder.stdout!, "data")) as [Buffer];
    const [held, left] = said.toString().trim().split(" ");
    try {
      assert.equal(held, "true", "it held the lease");
      await once(holder, "exit");
      const taken = lockLease(machine);
      closeSync(taken);
      assert.doesNotThrow(() => process.kill(Number(left), 0), "with what it started still running");
    } finally {
      try {
        process.kill(Number(left), "SIGKILL");
      } catch {
        /* Gone already. */
      }
      assert.equal(await hs.holdScreenHere(), true);
    }
  });

  test("two agents that ask for the lease in the same millisecond: one holds it", { skip: leaseSkip, timeout: 90_000 }, async () => {
    const dist = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "hidden-screen.js")).href;
    // Each racer loads the module, says so, and asks for the lease at the
    // moment the suite names, so a slow start under load is no head start;
    // and stays up until both have answered, because a holder that quit
    // has let go, and the other would rightly take it.
    const racer =
      `const hs = await import(${JSON.stringify(dist)});` +
      'const lines = (await import("node:readline")).createInterface({ input: process.stdin })[Symbol.asyncIterator]();' +
      'console.log("ready");' +
      "const at = Number((await lines.next()).value.split(\" \")[1]);" +
      "while (Date.now() < at) {}" +
      "console.log(String(await hs.holdScreenHere()));" +
      "await lines.next();" +
      "process.exit(0);";
    for (let round = 0; round < 6; round++) {
      // A state folder of their own: this process holds the suite's. Every
      // other round there is none yet, and both make it as they ask.
      const machine = join(scratch, `race-${round}`);
      if (round % 2 === 0) mkdirSync(machine, { recursive: true });
      const racers: ReturnType<typeof spawn>[] = [];
      try {
        for (let i = 0; i < 2; i++) {
          racers.push(
            spawn(process.execPath, ["--input-type=module", "-e", racer], {
              stdio: ["pipe", "pipe", "inherit"],
              env: agentEnv(machine),
            }),
          );
        }
        const said = racers.map((r) => createLineReader({ input: r.stdout! })[Symbol.asyncIterator]());
        for (const lines of said) assert.equal((await lines.next()).value, "ready");
        const at = Date.now() + 100;
        for (const r of racers) r.stdin!.write(`go ${at}\n`);
        const held: string[] = [];
        for (const lines of said) held.push(String((await lines.next()).value));
        assert.deepEqual([...held].sort(), ["false", "true"], `round ${round}${round % 2 ? ", no folder yet" : ""}`);
      } finally {
        // Ended whatever happened above: a racer left waiting for its word
        // would hold the suite open.
        for (const r of racers) r.kill();
        await Promise.all(racers.map((r) => (r.exitCode === null && r.signalCode === null ? once(r, "exit") : null)));
      }
    }
  });

  test("an app's name in any script is its name, and a name with no letters names nothing", () => {
    const apps = [
      { pid: 1, name: "メモ", windows: 1 },
      { pid: 2, name: "リマインダー", windows: 1 },
      { pid: 3, name: "Code", full: "Visual Studio Code", windows: 1 },
    ];
    assert.equal(hs.findScreenApp("メモ", apps)?.pid, 1);
    assert.equal(hs.findScreenApp("リマインダー", apps)?.pid, 2);
    assert.equal(hs.findScreenApp("...", apps), null, "nothing said is no app, not the first");
    assert.equal(hs.findScreenApp("VS Code", apps)?.pid, 3, "by the first letters of its words, beside one of them whole");
    assert.equal(hs.findScreenApp("VSC", apps), null, "first letters alone are no name");
    assert.equal(hs.findScreenApp("Vis", apps), null, "a piece of a word is not its name");
    assert.equal(hs.findScreenApp("Studio C", apps), null, "nor is one letter");
    const office = [
      { pid: 4, name: "Microsoft Excel", windows: 1 },
      { pid: 5, name: "Microsoft Word", windows: 2 },
    ];
    assert.equal(hs.findScreenApp("me", office), null, "me is somebody, not Microsoft Excel");
    assert.equal(hs.findScreenApp("MS Excel", office), null);
    assert.equal(hs.findScreenApp("Excel", office)?.pid, 4);
    assert.deepEqual(hs.screenAppsNamed("Microsoft", office).map((a) => a.pid), [4, 5], "a word two names have fits both");
    assert.equal(hs.findScreenApp("Microsoft", office), null, "and is neither");
    // A name with no letter in it is found as written, which is how its
    // row in the menu sends it, and by the name of its bundle.
    const stars = [{ pid: 17, name: "★", full: "Stars", windows: 1 }, { pid: 11, name: "TextEdit", windows: 1 }];
    assert.equal(hs.findScreenApp("★", stars)?.pid, 17);
    assert.equal(hs.findScreenApp("Stars", stars)?.pid, 17);
    assert.equal(hs.findScreenApp("★", stars, { whole: true })?.pid, 17);
    assert.equal(hs.findScreenApp("!!", stars), null, "and nothing else with no letter in it is");
    assert.equal(hs.namesAnApp("メモ", ["メモ", "Safari"]), true);
    assert.equal(hs.namesAnApp("the link", ["メモ", "Safari"]), false);
    // Only the whole name says "nothing called" it: a word of a name is
    // too often a word.
    assert.equal(hs.namesAnApp("amazon kindle", ["Amazon Kindle"]), true);
    assert.equal(hs.namesAnApp("Kindle", ["Amazon Kindle"]), false);
    assert.equal(hs.namesAnApp("file", ["Bluetooth File Exchange"]), false);
    assert.equal(hs.namesAnApp("photo", ["Photo Booth"]), false);
    assert.equal(hs.namesAnApp("IP", ["Image Playground"]), false);
    assert.equal(hs.namesAnApp("me", ["Microsoft Edge"]), false);
    assert.equal(hs.namesAnApp("us", ["zoom.us"]), false);
  });

  test("the state folder moved away and made again is locked again at every look, and the screen stays", { skip: leaseSkip }, async () => {
    await withStub();
    assert.equal(await hs.holdScreenHere(true, { retry: 100, check: 100 }), true);
    const aways: string[] = [];
    try {
      await hs.setScreenWhere("hidden");
      // Twice, the second after looks that found it as it was: the holder
      // goes on looking, and does not look once only.
      for (const time of [1, 2]) {
        const before = statSync(leaseFolder()).ino;
        const away = `${leaseFolder()}-gone-${time}`;
        aways.push(away);
        replaceFolder(away);
        assert.notEqual(statSync(leaseFolder()).ino, before);
        // Asked of the lock only after a few looks: asked during one, this
        // process's own open would be somebody else's lock to the look.
        await sleep(400);
        assert.throws(() => lockLease(), { code: "EAGAIN" }, `locked again where it is (${time})`);
        // Kept, the lock on the folder moved away would be this process's
        // own, met as somebody else's the day the folder came back.
        assert.doesNotThrow(() => closeSync(lockLease(away)), `and the folder moved away let go (${time})`);
      }
      assert.equal(hs.holdsScreen(), true, "still the holder: nobody else locked it");
      assert.equal(hs.screenState().status, "on");
      assert.equal(lives().filter((l) => l.startsWith("end")).length, 0, "its helper is not let go");
    } finally {
      for (const away of aways) rmSync(away, { recursive: true, force: true });
      await hs.setScreenWhere("mine");
      assert.equal(await hs.holdScreenHere(), true);
    }
  });

  test("a helper that runs on after its agent was killed does not keep the lease", { skip: leaseSkip }, async () => {
    const machine = join(scratch, "lingered");
    mkdirSync(machine, { recursive: true });
    writeFileSync(join(machine, "screen.json"), JSON.stringify({ where: "hidden" }));
    const log = join(scratch, "lingered.log");
    const agent = agentOn(machine, [stubPath, log, "linger"]);
    let left = 0;
    try {
      assert.ok(await until(() => agent.states.at(-1) === "true on -", 5_000), `it holds, and its screen is on: ${agent.states.join(" | ")}`);
      left = Number(/start (\d+)/.exec(readFileSync(`${log}.life`, "utf8"))![1]);
      agent.child.kill("SIGKILL");
      await once(agent.child, "exit");
      await sleep(200);
      assert.doesNotThrow(() => process.kill(left, 0), "its helper runs on");
      closeSync(lockLease(machine));
    } finally {
      await agent.end();
      // Failed before it was read above, the helper is still somebody's
      // to end: this test's.
      if (!left && existsSync(`${log}.life`)) left = Number(/start (\d+)/.exec(readFileSync(`${log}.life`, "utf8"))?.[1] ?? 0);
      if (left) {
        try {
          process.kill(left, "SIGKILL");
        } catch {
          /* Gone already. */
        }
      }
    }
  });

  test("a state folder that cannot be read when two agents start: both hold the screen with no lease and say why, and once it can be read one lets go", { skip: leaseSkip }, async () => {
    const machine = join(scratch, "unread");
    mkdirSync(machine, { recursive: true });
    chmodSync(machine, 0o000);
    const a = agentOn(machine);
    const b = agentOn(machine);
    try {
      assert.ok(await until(() => a.holds() && b.holds(), 5_000), "one screen held is better than none");
      assert.ok(
        await until(() => [a, b].every((x) => x.logged.some((l) => l.includes("held here with no lease (EACCES)")))),
        "and each says why, in the log",
      );
      // Through the looks that cannot lock either: held, and said once.
      await sleep(500);
      assert.ok(a.holds() && b.holds(), `both still hold: ${a.states.join(" | ")} / ${b.states.join(" | ")}`);
      for (const x of [a, b]) assert.equal(x.logged.filter((l) => l.includes("held here with no lease")).length, 1, "said once, not at every look");
      chmodSync(machine, 0o700);
      assert.ok(await until(() => a.holds() !== b.holds(), 5_000), "once it can be read, one lets go");
      await sleep(300);
      assert.equal([a, b].filter((x) => x.holds()).length, 1, "and one holds it, alone");
      assert.equal((a.holds() ? b : a).states.at(-1), `false failed ${hs.HELD_ELSEWHERE}`);
    } finally {
      chmodSync(machine, 0o700);
      await Promise.all([a.end(), b.end()]);
    }
  });

  // Shut altogether, and listed but not searched: neither can be locked
  // as the lease locks it, and the setting in neither can be read. The
  // second is the one a lock opened for reading would have: taken at
  // boot, with the setting unreadable, it was a lease held and the screen
  // the setting asks for never made, because every later look found the
  // folder where it was. So the lock falls back to reading only where the
  // kernel refuses the flag, and nowhere else.
  for (const [folder, mode, how] of [
    ["unread-hidden", 0o000, "could not be read"],
    ["read-not-searched", 0o600, "could be listed and not searched"],
  ] as const) {
    test(`a state folder that ${how} at boot: the agent that then has the lease makes the screen the setting asks for`, { skip: leaseSkip }, async () => {
      // At boot the setting could not be read either, so neither made one.
      const machine = join(scratch, folder);
      mkdirSync(machine, { recursive: true });
      writeFileSync(join(machine, "screen.json"), JSON.stringify({ where: "hidden" }));
      chmodSync(machine, mode);
      const log = join(scratch, `${folder}.log`);
      const a = agentOn(machine, [stubPath, log, "plain"]);
      const b = agentOn(machine, [stubPath, log, "plain"]);
      try {
        assert.ok(await until(() => a.holds() && b.holds(), 5_000), `both hold with no lease: ${a.states.join(" | ")} / ${b.states.join(" | ")}`);
        chmodSync(machine, 0o700);
        assert.ok(await until(() => a.holds() !== b.holds(), 5_000), "once it can be read, one lets go");
        const kept = a.holds() ? a : b;
        assert.ok(await until(() => kept.states.at(-1) === "true on -", 3_000), `and the one that keeps it makes the screen: ${kept.states.join(" | ")}`);
      } finally {
        chmodSync(machine, 0o700);
        await Promise.all([a.end(), b.end()]);
        for (const line of existsSync(`${log}.life`) ? readFileSync(`${log}.life`, "utf8").split("\n") : []) {
          const started = /^start (\d+)/.exec(line);
          if (started) {
            try {
              process.kill(Number(started[1]), "SIGKILL");
            } catch {
              /* Gone already. */
            }
          }
        }
      }
    });
  }

  test("the state folder moved away: a look does not make it again, and the holder keeps the lock it has", { skip: leaseSkip }, async () => {
    await withStub();
    assert.equal(await hs.holdScreenHere(true, { retry: 100, check: 100 }), true);
    const away = `${leaseFolder()}-moved`;
    try {
      renameSync(leaseFolder(), away);
      await sleep(400);
      // Made again, an empty folder would be where the person's had been,
      // and theirs, moved back with mv, would go inside it.
      assert.equal(existsSync(leaseFolder()), false, "nothing made where it was");
      renameSync(away, leaseFolder());
      await sleep(300);
      assert.equal(hs.holdsScreen(), true, "still the holder");
      assert.throws(() => lockLease(), { code: "EAGAIN" }, "on the lock it had");
    } finally {
      putBack(away);
      assert.equal(await hs.holdScreenHere(), true);
    }
  });

  test("the state folder moved away: a waiting agent's ask does not make it again either", { skip: leaseSkip }, async () => {
    // The holder gone while the folder is away: the one that waits asks
    // for a lease on nothing. Made by that ask, an empty folder stood
    // where the person's had been, held with the screen off, and theirs,
    // moved back with mv, went inside it.
    const machine = join(scratch, "ask-away");
    mkdirSync(machine, { recursive: true });
    writeFileSync(join(machine, "kept.txt"), "the person's");
    const away = `${machine}-moved`;
    const a = agentOn(machine);
    let b: ReturnType<typeof agentOn> | null = null;
    try {
      assert.ok(await until(() => a.holds(), 5_000));
      b = agentOn(machine);
      const waiter = b;
      assert.ok(await until(() => waiter.states.at(-1) === `false failed ${hs.HELD_ELSEWHERE}`, 5_000), `the second waits: ${waiter.states.join(" | ")}`);
      renameSync(machine, away);
      await a.end();
      // Through several asks, each of which finds nothing to lock.
      await sleep(600);
      assert.equal(existsSync(machine), false, "nothing made where it was");
      assert.equal(waiter.holds(), false, "still waiting");
      renameSync(away, machine);
      assert.ok(await until(() => waiter.holds(), 5_000), "the person's folder, back, is taken over");
      assert.deepEqual(readdirSync(machine), ["kept.txt"], "as it was, and not inside another");
    } finally {
      if (existsSync(away)) {
        rmSync(machine, { recursive: true, force: true });
        renameSync(away, machine);
      }
      await Promise.all([a.end(), b?.end()]);
    }
  });

  test("a state folder that can be searched and not read is locked: a second agent is told another holds it", { skip: leaseSkip }, async () => {
    // Its setting can be read (a file in it is reached by searching it),
    // so a lock that asked to read it would have let the second hold a
    // screen of its own beside the first.
    const machine = join(scratch, "search-only");
    mkdirSync(machine, { recursive: true });
    const a = agentOn(machine);
    let b: ReturnType<typeof agentOn> | null = null;
    try {
      assert.ok(await until(() => a.holds(), 5_000));
      chmodSync(machine, 0o100);
      b = agentOn(machine);
      const second = b;
      assert.ok(await until(() => second.states.length > 0, 5_000));
      await sleep(300);
      assert.ok(!second.states.some((st) => st.startsWith("true ")), `the second never held: ${second.states.join(" | ")}`);
      assert.equal(second.states.at(-1), `false failed ${hs.HELD_ELSEWHERE}`);
      assert.equal(a.holds(), true);
    } finally {
      chmodSync(machine, 0o700);
      await Promise.all([a.end(), b?.end()]);
    }
  });

  test("a look that finds no folder at the path and then meets a lock: its own, met as the folder came back between the look's questions, and kept", { skip: leaseSkip }, async () => {
    // What the swaps below find only now and then, made certain: every
    // stat of the path says there is no folder there, while the open meets
    // the real one, locked by this holder. The fix first tried asked the
    // path once more after the open, and let go when the folder had gone
    // away again by then.
    await withStub();
    assert.equal(await hs.holdScreenHere(true, { retry: 50, check: 20 }), true);
    const { syncBuiltinESMExports } = await import("node:module");
    const fsc = (await import("node:fs")).default as unknown as { statSync: (...args: unknown[]) => unknown };
    const realStat = fsc.statSync;
    let asked = 0;
    fsc.statSync = (path: unknown, ...rest: unknown[]) => {
      if (path !== leaseFolder()) return realStat(path, ...rest);
      asked++;
      throw Object.assign(new Error(`ENOENT: no such file or directory, stat '${String(path)}'`), { code: "ENOENT" });
    };
    syncBuiltinESMExports();
    let letGo = 0;
    const watching = setInterval(() => {
      if (!hs.holdsScreen()) letGo++;
    }, 1);
    try {
      assert.ok(await until(() => asked >= 10, 3_000), "looked, and asked the path, several times");
      assert.equal(letGo, 0, "never seen letting go");
    } finally {
      clearInterval(watching);
      fsc.statSync = realStat;
      syncBuiltinESMExports();
      assert.throws(() => lockLease(), { code: "EAGAIN" }, "still on its lock");
      assert.equal(await hs.holdScreenHere(), true);
    }
  });

  test("the state folder moved away and back over and over: the holder meets its own lock, and never lets go", { skip: leaseSkip, timeout: 30_000 }, async () => {
    // A look that saw no folder and then met a lock is the swap back
    // landing between its two questions: its own lock, not another's.
    await withStub();
    // A look every millisecond: the swap back has to land between a look's
    // two questions, microseconds apart.
    assert.equal(await hs.holdScreenHere(true, { retry: 50, check: 1 }), true);
    const away = `${leaseFolder()}-swapped`;
    const swapper = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'const { renameSync } = await import("node:fs"); const [from, to] = process.argv.slice(1);' +
          " let swaps = 0; const end = Date.now() + 2000;" +
          " while (Date.now() < end) { renameSync(from, to); renameSync(to, from); swaps++; } console.log(String(swaps));",
        leaseFolder(),
        away,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    let letGo = 0;
    const watching = setInterval(() => {
      if (!hs.holdsScreen()) letGo++;
    }, 1);
    try {
      const [said] = (await once(swapper.stdout!, "data")) as [Buffer];
      await once(swapper, "exit");
      assert.ok(Number(said.toString()) > 1_000, `swapped often enough to meet it: ${said.toString().trim()}`);
      assert.equal(letGo, 0, "never seen letting go");
      assert.equal(hs.holdsScreen(), true);
      assert.throws(() => lockLease(), { code: "EAGAIN" }, "and still on its lock");
    } finally {
      clearInterval(watching);
      if (swapper.exitCode === null && swapper.signalCode === null) {
        swapper.kill("SIGKILL");
        await once(swapper, "exit");
      }
      putBack(away);
      assert.equal(await hs.holdScreenHere(), true);
    }
  });

  test("a screen that failed is not made again by a look that takes the lock of a folder made again: Try again is the person's", { skip: leaseSkip }, async () => {
    await withStub("fail-once");
    assert.equal(await hs.holdScreenHere(true, { retry: 100, check: 100 }), true);
    const away = `${leaseFolder()}-failed`;
    try {
      assert.equal((await hs.setScreenWhere("hidden")).status, "failed");
      const tried = lives().filter((l) => l.startsWith("start")).length;
      replaceFolder(away);
      await sleep(400);
      assert.throws(() => lockLease(), { code: "EAGAIN" }, "the look took the new folder's lock");
      assert.equal(lives().filter((l) => l.startsWith("start")).length, tried, "and tried no helper again");
      assert.equal(hs.screenState().status, "failed");
    } finally {
      putBack(away);
      await hs.setScreenWhere("mine");
      assert.equal(await hs.holdScreenHere(), true);
    }
  });

  test("the state folder made again without the choice in it: a look that takes its lock lets the screen go, and what was kept comes back first", { skip: leaseSkip }, async () => {
    // Made again empty, as any `enio` command's boot makes one, and made
    // again with the person's screen chosen: either way the folder now at
    // the path asks for no hidden screen. Left on, the window was told
    // "mine", drew no indicator and no Bring here, and the helper went on
    // holding the display and what was kept on it.
    for (const kept of [null, { where: "mine" }]) {
      const said = kept ? "mine" : "empty";
      await withStub("with-apps");
      assert.equal(await hs.holdScreenHere(true, { retry: 100, check: 100 }), true);
      const away = `${leaseFolder()}-unchosen-${said}`;
      try {
        await hs.setScreenWhere("hidden");
        assert.equal(hs.screenState().status, "on");
        renameSync(leaseFolder(), away);
        mkdirSync(leaseFolder());
        if (kept) writeFileSync(settingFile, JSON.stringify(kept));
        assert.ok(await until(() => hs.screenState().status === "off"), `let go (${said})`);
        assert.equal(hs.screenState().where, "mine");
        assert.ok(await until(() => lives().some((l) => l.startsWith("end"))), `and its helper has ended (${said})`);
        assert.deepEqual(told(), [{ cmd: "bring", app: null, forward: false }, { closed: true }], `what was kept is brought back first, not forward, and nothing else asked of it (${said})`);
        assert.equal(hs.holdsScreen(), true, "still the holder");
        assert.throws(() => lockLease(), { code: "EAGAIN" }, "on the lock of the folder now there");
        assert.doesNotThrow(() => closeSync(lockLease(away)), "and the folder moved away let go");
      } finally {
        // Let go first: a look that found its own folder back, with the
        // choice still in it, would make the screen again under the test.
        await hs.holdScreenHere(false);
        putBack(away);
        writeFileSync(settingFile, JSON.stringify({ where: "mine" }));
        assert.equal(await hs.holdScreenHere(), true);
      }
    }
  });

  test("a waiting agent whose ask meets an error goes on waiting, and never holds beside the holder", { skip: leaseSkip }, async () => {
    const machine = join(scratch, "waiting");
    mkdirSync(machine, { recursive: true });
    const a = agentOn(machine);
    const b = agentOn(machine);
    try {
      // Started together, either can be first.
      assert.ok(await until(() => a.states.length > 0 && b.states.length > 0 && a.holds() !== b.holds(), 5_000), "one holds it");
      const [holder, waiter] = a.holds() ? [a, b] : [b, a];
      // Unreadable for a moment, as a chmod would make it: an ask that meets
      // EACCES says nothing about who holds it.
      chmodSync(machine, 0o000);
      await sleep(600);
      chmodSync(machine, 0o700);
      await sleep(500);
      assert.ok(!waiter.states.some((st) => st.startsWith("true ")), `the waiting one never held: ${waiter.states.join(" | ")}`);
      assert.equal(holder.holds(), true);
    } finally {
      chmodSync(machine, 0o700);
      await Promise.all([a.end(), b.end()]);
    }
  });

  test("a look that meets an error keeps the holder holding, on the lock it has", { skip: leaseSkip }, async () => {
    // The parent made unreadable: every look finds nothing at the path and
    // cannot lock anything there. Nothing is moved, so no look of the
    // agent's can land between two moves of the test's.
    const parent = join(scratch, "looked");
    const machine = join(parent, "machine");
    mkdirSync(machine, { recursive: true });
    const a = agentOn(machine);
    try {
      assert.ok(await until(() => a.holds(), 5_000));
      chmodSync(parent, 0o000);
      await sleep(500);
      chmodSync(parent, 0o700);
      // At once, before another look: the lock it had, held through them.
      assert.throws(() => closeSync(lockLease(machine)), { code: "EAGAIN" }, "kept its lock through every look that failed");
      assert.ok(!a.states.some((st) => st.startsWith("false ")), `never let go: ${a.states.join(" | ")}`);
      assert.equal(a.holds(), true);
    } finally {
      chmodSync(parent, 0o700);
      await a.end();
    }
  });

  test("an ask that came due while the screen was being let go, and waited its turn, takes nothing once the lease is let go", { skip: leaseSkip }, async () => {
    // A helper slow to end holds the lease's line while a look lets its
    // screen go, and the ask the look set going comes due behind it.
    await withStub("slow-end");
    assert.equal(await hs.holdScreenHere(true, { retry: 100, check: 100 }), true);
    const away = `${leaseFolder()}-asked`;
    try {
      await hs.setScreenWhere("hidden");
      assert.equal(hs.screenState().status, "on");
      replaceFolder(away);
      const other = lockLease();
      assert.ok(await until(() => !hs.holdsScreen()), "the look found it taken");
      await sleep(250);
      const letting = hs.holdScreenHere(false);
      closeSync(other);
      await letting;
      await sleep(400);
      assert.equal(hs.holdsScreen(), false, "the ask was from before it was let go");
      assert.equal(lives().filter((l) => l.startsWith("start")).length, 1, "and made no screen");
    } finally {
      putBack(away);
      assert.equal(await hs.holdScreenHere(), true);
      await hs.setScreenWhere("mine");
    }
  });

  test("letting go of the lease lets go of the screen: none runs on with nobody holding it", { skip: leaseSkip }, async () => {
    await withStub();
    assert.equal(await hs.holdScreenHere(), true);
    try {
      await hs.setScreenWhere("hidden");
      assert.equal(hs.screenState().status, "on");
      await hs.holdScreenHere(false);
      assert.equal(hs.screenState().status, "off");
      assert.ok(lives().some((l) => l.startsWith("end")), "its helper has ended");
      closeSync(lockLease());
    } finally {
      assert.equal(await hs.holdScreenHere(), true);
      await hs.setScreenWhere("mine");
    }
  });

  test("where the screen is, read again when it moves", async () => {
    await withStub("moved");
    await hs.setScreenWhere("hidden");
    assert.equal(hs.onHiddenScreen(-960, 600), true, "where it was made");
    assert.ok(await until(() => hs.onHiddenScreen(3000, 500)), "and where it went");
    assert.equal(hs.onHiddenScreen(-960, 600), false);
    await hs.setScreenWhere("mine");
  });

  test("a helper that dies says what it said last", async () => {
    await withStub("die");
    const state = await hs.setScreenWhere("hidden");
    assert.equal(state.status, "failed");
    assert.match(String(state.reason), /something broke/);
  });

  test("switches one at a time: pressed off and on at once, one helper ends before the next begins, and the last press stands", async () => {
    await withStub();
    await hs.setScreenWhere("hidden");
    const [, , last] = await Promise.all([hs.setScreenWhere("mine"), hs.setScreenWhere("hidden"), hs.setScreenWhere("hidden")]);
    assert.equal(last.status, "on");
    assert.equal(hs.screenWhere(), "hidden");
    const life = lives().map((l) => l.split(" ")[0]);
    assert.deepEqual(life, ["start", "end", "start"], lives().join(", "));
    // The helper let go is gone, and its going said nothing of the one now held.
    await sleep(100);
    assert.equal(hs.screenState().status, "on");
    await hs.setScreenWhere("mine");
    assert.deepEqual(lives().map((l) => l.split(" ")[0]), ["start", "end", "start", "end"]);
  });

  test("on again while it is being let go: answered from the screen as the switch leaves it", async () => {
    await withStub();
    await hs.setScreenWhere("hidden");
    const off = hs.setScreenWhere("mine");
    const words = answerScreenAsk(screenAsk("work on the hidden screen")!, "work on the hidden screen");
    const [, said] = await Promise.all([off, words]);
    assert.equal(said?.reply, HIDDEN_ON);
    assert.equal(hs.screenWhere(), "hidden");
    assert.equal(hs.screenState().status, "on");
    await hs.setScreenWhere("mine");
  });

  test("off, the helper is let go: its input closes and the screen goes with it", async () => {
    await withStub();
    await hs.setScreenWhere("hidden");
    assert.equal(hs.screenState().status, "on");
    await hs.setScreenWhere("mine");
    assert.equal(hs.screenState().status, "off");
    assert.ok(await until(() => told().some((t) => t.closed === true)), "the helper saw its input close");
    assert.deepEqual(told()[0], { cmd: "bring", app: null, forward: false }, "what was on it is brought first, not forward");
  });
});

describe("bringing it here", () => {
  test("by a name as said, or all of it", async () => {
    await withStub("with-apps");
    await hs.setScreenWhere("hidden");
    assert.ok(await until(() => hs.screenState().apps.length === 2));
    assert.deepEqual(await hs.bringHere("text edit"), { brought: ["TextEdit"] });
    assert.deepEqual(told().at(-1), { cmd: "bring", app: "TextEdit", forward: true });
    assert.deepEqual(await hs.bringHere("Keynote"), { brought: [], missing: true });
    // A piece of a name is not the name: "bring the text back" is about some text.
    assert.deepEqual(await hs.bringHere("text"), { brought: [], missing: true });
    assert.deepEqual(await hs.bringHere(null), { brought: ["Pages"] });
  });

  test("whole words of one name, and of no other", () => {
    const among = [
      { pid: 1, name: "Google Chrome", windows: 1 },
      { pid: 2, name: "Visual Studio Code", windows: 1 },
      { pid: 3, name: "Android Studio", windows: 1 },
      { pid: 4, name: "TextEdit", windows: 1 },
    ];
    assert.equal(hs.findScreenApp("chrome", among)?.name, "Google Chrome");
    assert.equal(hs.findScreenApp("visual studio", among)?.name, "Visual Studio Code");
    assert.equal(hs.findScreenApp("studio", among), null, "two names have it");
    assert.equal(hs.findScreenApp("text", among), null);
    assert.equal(hs.findScreenApp("Text Edit", among)?.name, "TextEdit");
  });

  test("by the name it calls itself and by its bundle's, the whole of one before words of two", () => {
    const among = [
      { pid: 1, name: "Code", full: "Visual Studio Code", windows: 1 },
      { pid: 2, name: "Code - Insiders", full: "Visual Studio Code - Insiders", windows: 1 },
    ];
    assert.equal(hs.findScreenApp("Visual Studio Code", among)?.pid, 1, "its bundle's whole name, though two have the words");
    assert.equal(hs.findScreenApp("code", among)?.pid, 1, "the name it calls itself");
    assert.equal(hs.findScreenApp("insiders", among)?.pid, 2);
    // Said as a thing, only a bundle's whole name.
    assert.equal(hs.findScreenApp("code", among, { whole: true }), null);
    assert.equal(hs.findScreenApp("visual studio code", among, { whole: true })?.pid, 1);
  });

  test("an app the person asks for comes back to them as their run starts, though an earlier run kept it", async () => {
    await withStub("with-apps");
    await hs.setScreenWhere("hidden");
    assert.ok(await until(() => hs.screenState().apps.length === 2));
    // open_app runs an open the person asked for as a run of this one step.
    const step = { script: "open -a 'TextEdit'", kind: "shell" as const };
    await hs.onScreen([step], null, async (screen) => {
      await screen.beforeStep(step);
      await screen.afterStep();
    });
    assert.deepEqual(told()[0], { cmd: "run-start", names: [], asked: ["TextEdit"] });
    assert.ok(await until(() => hs.screenState().apps.length === 1));
    assert.deepEqual(hs.screenState().apps.map((a) => a.name), ["Pages"]);
  });
});

// What the window says about the screen: the indicator's menu and the switch
// in Settings draw this line, at the computer and from a phone.
describe("the window's line", () => {
  const LIB = "../desktop/renderer/src/lib/hidden-screen.js";
  const base = { where: "hidden", status: "on", reason: null, can: true, apps: [], working: false };

  test("away from the computer, the person's screen is the computer's", async () => {
    const { screenLine } = await import(LIB as string);
    assert.equal(screenLine({ ...base, where: "mine", status: "off" }), "Enio works on your screen.");
    assert.equal(screenLine({ ...base, where: "mine", status: "off" }, { atComputer: false }), "Enio works on the computer's screen.");
    const failed = { ...base, status: "failed", reason: "its helper stopped" };
    assert.equal(screenLine(failed), "The hidden screen isn't working: its helper stopped. Enio is working on your screen instead.");
    assert.equal(
      screenLine(failed, { atComputer: false }),
      "The hidden screen isn't working: its helper stopped. Enio is working on the computer's screen instead.",
    );
    assert.equal(screenLine({ ...base, can: false, reason: "no runtime" }, { atComputer: false }), "No hidden screen on the computer Enio runs on: no runtime.");
    assert.equal(
      screenLine({ ...base, where: "mine", status: "failed", can: false, reason: hs.HELD_ELSEWHERE }),
      "No hidden screen here: another Enio running on this computer holds it.",
    );
  });

  test("the moment the switch is pressed, it says what is happening", async () => {
    const { pressed, screenLine } = await import(LIB as string);
    const off = { ...base, where: "mine", status: "off" };
    assert.equal(screenLine(pressed(off, "hidden")), "Making the hidden screen…");
    assert.equal(screenLine(pressed({ ...base, status: "failed", reason: "x" }, "hidden")), "Making the hidden screen…", "tried again");
    assert.equal(screenLine(pressed(base, "mine")), "Enio works on your screen.");
    assert.equal(pressed(null, "hidden"), null);
  });

  test("a screen that failed is offered again, unless it cannot be made here at all", async () => {
    const { canTryAgain, screenLine } = await import(LIB as string);
    assert.equal(canTryAgain({ ...base, status: "failed" }), true);
    assert.equal(canTryAgain({ ...base, status: "failed", can: false }), false, "fails the same way every time");
    assert.equal(canTryAgain({ ...base, status: "on" }), false);
    assert.equal(canTryAgain({ ...base, status: "starting" }), false);
    assert.equal(canTryAgain({ ...base, where: "mine", status: "off" }), false);
    assert.equal(canTryAgain(null), false);
    // Nothing makes it again by itself, so nothing says it will.
    assert.doesNotMatch(screenLine({ ...base, status: "failed" }), /until/);
  });
});

// A screenshot of "the window in front" is of a window the person can see:
// an app a step brought forward on the hidden screen stacks its windows
// above theirs, and the window server's stack is one for every display.
describe("screenshots", () => {
  const scriptsDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "scripts");

  test("the bridge knows the hidden screen by the identity the helper gives it", () => {
    const helper = readFileSync(join(scriptsDir, "hidden_screen.py"), "utf8");
    const bridge = readFileSync(join(scriptsDir, "ax_bridge.py"), "utf8");
    const made = helper.match(/^VENDOR, PRODUCT = (0x[0-9A-F]+), (0x[0-9A-F]+)$/m);
    const known = bridge.match(/^HIDDEN_VENDOR, HIDDEN_PRODUCT = (0x[0-9A-F]+), (0x[0-9A-F]+)$/m);
    assert.ok(made && known, "both name it");
    assert.deepEqual([known[1], known[2]], [made[1], made[2]]);
  });

  test("the bridge finds the hidden screen among the displays, and no other", { skip: runtime ? false : "the runtime is not installed here" }, () => {
    const file = join(scratch, "rects_test.py");
    writeFileSync(
      file,
      [
        "import sys, types",
        "sys.path.insert(0, sys.argv[1])",
        "import ax_bridge",
        "b = lambda x, y, w, h: types.SimpleNamespace(origin=types.SimpleNamespace(x=x, y=y), size=types.SimpleNamespace(width=w, height=h))",
        "shown = {1: (0x610, 0xA050, b(0, 0, 1440, 900)), 2: (0x454E, 0x494F, b(-1920, 0, 1920, 1200)), 3: (0x454E, 0x1, b(1440, 0, 800, 600))}",
        "Q = types.SimpleNamespace(",
        "    CGGetOnlineDisplayList=lambda n, a, c: (0, list(shown), len(shown)),",
        "    CGDisplayVendorNumber=lambda d: shown[d][0],",
        "    CGDisplayModelNumber=lambda d: shown[d][1],",
        "    CGDisplayBounds=lambda d: shown[d][2])",
        "print(ax_bridge.hidden_screen_rects(Q))",
        "Q.CGGetOnlineDisplayList = lambda n, a, c: (1001, [], 0)",
        "print(ax_bridge.hidden_screen_rects(Q))",
      ].join("\n"),
    );
    const out = execFileSync(join(runtime!, ".venv", "bin", "python"), [file, scriptsDir], { encoding: "utf8" });
    assert.deepEqual(out.trim().split("\n"), ["[(-1920, 0, 1920, 1200)]", "[]"]);
  });

  // Python keeps the last of two functions with one name, and says nothing:
  // the bridge's choice of window here was first written under the name of
  // the bridge's own front_window, and every command that reads or presses
  // in an app's window then failed before it began.
  // The functions and methods of a script defined a second time, by their
  // place: a method by its class. A property's setter shares its getter's
  // name on purpose, and is not counted.
  function twice(text: string): { defined: number; twice: string[] } {
    const seen = new Set<string>();
    const out: string[] = [];
    let inClass: string | null = null;
    let before = "";
    for (const line of text.split("\n")) {
      const cls = /^class (\w+)/.exec(line);
      const top = /^def (\w+)\(/.exec(line);
      const method = /^ {4}def (\w+)\(/.exec(line);
      let name: string | null = null;
      if (cls) inClass = cls[1]!;
      else if (top) {
        inClass = null;
        name = top[1]!;
      } else if (/^[^\s#@]/.test(line)) inClass = null;
      else if (method && inClass && !/^\s*@(?:\w+\.(?:setter|getter|deleter)|(?:typing\.)?overload)\b/.test(before)) name = `${inClass}.${method[1]}`;
      if (name) {
        if (seen.has(name)) out.push(name);
        seen.add(name);
      }
      if (line.trim()) before = line;
    }
    return { defined: seen.size, twice: out };
  }

  test("no function or method of the bridge or the helper is defined twice", () => {
    // The check itself, on a class with a method written twice.
    assert.deepEqual(
      twice(["class Keeper:", "    def look(self):", "        pass", "    @property", "    def at(self):", "        pass", "    @at.setter", "    def at(self, v):", "        pass", "    def look(self):", "        pass", "def look():", "    pass"].join("\n")).twice,
      ["Keeper.look"],
    );
    for (const script of ["ax_bridge.py", "hidden_screen.py"]) {
      const text = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", script), "utf8");
      const found = twice(text);
      assert.ok(found.defined > 10, `${script}: ${found.defined} functions and methods`);
      assert.deepEqual(found.twice, [], script);
    }
  });

  test("the window in front is the person's, not one on the hidden screen", { skip: runtime ? false : "the runtime is not installed here" }, () => {
    const file = join(scratch, "front_test.py");
    writeFileSync(
      file,
      [
        "import sys",
        "sys.path.insert(0, sys.argv[1])",
        "import ax_bridge",
        "def w(n, pid, x, y, wd=800, ht=600, layer=0, owner='App'):",
        "    return {'kCGWindowNumber': n, 'kCGWindowOwnerPID': pid, 'kCGWindowOwnerName': owner, 'kCGWindowLayer': layer, 'kCGWindowBounds': {'X': x, 'Y': y, 'Width': wd, 'Height': ht}}",
        "hidden = [(-1920, 0, 1920, 1200)]",
        // Front to back: a menu bar's, Enio's own, a kept app's on the
        // hidden screen, a sliver, then the person's TextEdit.
        "listed = [w(1, 9, 0, 0, layer=25), w(2, 7, 100, 100, owner='Enio'), w(3, 10, -1500, 200), w(4, 11, 0, 0, 20, 20), w(5, 12, 200, 150), w(6, 13, 300, 300)]",
        "print(ax_bridge.window_seen(listed, {7}, {'enio'}, hidden))",
        "print(ax_bridge.window_seen(listed, {7}, {'enio'}, []))",
        // Half off the left edge of their screen, its middle still on theirs.
        "print(ax_bridge.window_seen([w(8, 10, -300, 100)], set(), set(), hidden))",
        "print(ax_bridge.window_seen([w(3, 10, -1500, 200)], set(), set(), hidden))",
        // Why the whole screen was taken, for what the model is told: every
        // window there was is on the hidden screen, or there was none.
        "print(ax_bridge.whole_screen_why([w(3, 10, -1500, 200)], set(), set(), hidden))",
        "print(ax_bridge.whole_screen_why([w(1, 9, 0, 0, layer=25)], set(), set(), hidden))",
        "print(ax_bridge.whole_screen_why(listed, {7}, {'enio'}, hidden))",
      ].join("\n"),
    );
    const out = execFileSync(join(runtime!, ".venv", "bin", "python"), [file, scriptsDir], { encoding: "utf8" });
    assert.deepEqual(out.trim().split("\n"), ["5", "3", "8", "None", "hidden", "unreadable", "unreadable"]);
  });

  test("the agent knows where it is while it is on, for the screenshot read through System Events", async () => {
    await withStub();
    await hs.setScreenWhere("mine");
    assert.equal(hs.onHiddenScreen(-960, 600), false, "off, nothing is on it");
    await hs.setScreenWhere("hidden");
    assert.equal(hs.onHiddenScreen(-960, 600), true);
    assert.equal(hs.onHiddenScreen(-1920, 0), true, "its top left corner");
    assert.equal(hs.onHiddenScreen(0, 0), false, "the person's screen begins where it ends");
    assert.equal(hs.onHiddenScreen(720, 450), false);
    await hs.setScreenWhere("mine");
    assert.equal(hs.onHiddenScreen(-960, 600), false, "and let go, it is nowhere");
  });
});

describe("asked in words", () => {
  test("turned on and off, said back in the harness's words", async () => {
    await withStub();
    await hs.setScreenWhere("mine");
    const on = await answerScreenAsk(screenAsk("work on the hidden screen")!, "work on the hidden screen");
    assert.equal(on?.reply, HIDDEN_ON);
    assert.equal(hs.screenWhere(), "hidden");
    const again = await answerScreenAsk(screenAsk("use the hidden screen")!, "use the hidden screen");
    assert.match(String(again?.reply), /^I'm already working on the hidden screen\. Nothing is on it right now\.$/);
    const off = await answerScreenAsk(screenAsk("work on my screen")!, "work on my screen");
    assert.equal(off?.reply, "From now on I'll work on your screen.");
    assert.equal(hs.screenWhere(), "mine");
  });

  test("with the screen off, a question of where is the model's unless it names the hidden screen", async () => {
    // Asked by somebody who may never have turned it on, it is as often about a folder.
    await withStub();
    await hs.setScreenWhere("mine");
    assert.equal(await answerScreenAsk(screenAsk("where are you working?")!, "where are you working?"), null);
    const named = await answerScreenAsk(screenAsk("are you working on the hidden screen?")!, "are you working on the hidden screen?");
    assert.equal(named?.reply, "I'm working on your screen; the hidden screen is off.");
    await hs.setScreenWhere("hidden");
    const on = await answerScreenAsk(screenAsk("where are you working?")!, "where are you working?");
    assert.equal(on?.reply, "I'm working on the hidden screen, and nothing is on it right now.");
    await hs.setScreenWhere("mine");
  });

  test("what is on it, and bringing it, with names", async () => {
    await withStub("with-apps");
    await hs.setScreenWhere("hidden");
    assert.ok(await until(() => hs.screenState().apps.length === 2));
    const what = await answerScreenAsk({ kind: "what" }, "what's on the hidden screen?");
    assert.equal(what?.reply, "On the hidden screen: Pages (2 windows) and TextEdit (1 window).");
    const one = await answerScreenAsk(screenAsk("bring TextEdit here")!, "bring TextEdit here");
    assert.equal(one?.reply, "TextEdit is on your screen now.");
    const off = await answerScreenAsk(screenAsk("work on my screen")!, "work on my screen");
    assert.equal(off?.reply, "From now on I'll work on your screen. Pages is on your screen now.");
  });

  test("bringing something that is not there is left to the model, unless the hidden screen is named", async () => {
    await withStub();
    await hs.setScreenWhere("hidden");
    // On, with nothing on it: "bring it here" is about something else.
    assert.equal(await answerScreenAsk(screenAsk("bring it here")!, "bring it here"), null);
    assert.equal((await answerScreenAsk(screenAsk("show me the hidden screen")!, "show me the hidden screen"))?.reply, "Nothing of mine is on the hidden screen right now.");
    await withStub("with-apps");
    await hs.setScreenWhere("hidden");
    assert.ok(await until(() => hs.screenState().apps.length === 2));
    assert.equal(await answerScreenAsk(screenAsk("bring Keynote here")!, "bring Keynote here"), null);
    assert.equal(await answerScreenAsk(screenAsk("bring the text back")!, "bring the text back"), null, "TextEdit is on it, and not by that name");
    await hs.setScreenWhere("mine");
    assert.equal(await answerScreenAsk(screenAsk("bring it here")!, "bring it here"), null);
    const named = await answerScreenAsk(screenAsk("show me the hidden screen")!, "show me the hidden screen");
    assert.equal(named?.reply, "The hidden screen is off, so everything I do is already on your screen.");
  });

  test("a process that does not hold the screen switches nothing, starts nothing, and says where to", async () => {
    // The terminal's chat runs its turns in a process of its own.
    await withStub();
    await hs.setScreenWhere("mine");
    rmSync(logPath, { force: true });
    await hs.holdScreenHere(false);
    try {
      for (const words of ["work on the hidden screen", "go hidden", "turn off the hidden screen", "what's on the hidden screen?", "show me the hidden screen"]) {
        const answer = await answerScreenAsk(screenAsk(words)!, words);
        assert.equal(answer?.reply, NOT_HELD_HERE, words);
      }
      // Not surely about it: about something else as often, and the model's.
      for (const words of ["work on my screen", "where are you working?", "bring it here"]) {
        assert.equal(await answerScreenAsk(screenAsk(words)!, words), null, words);
      }
      assert.equal(await hs.startHiddenScreen(), false);
      assert.equal((await hs.setScreenWhere("hidden")).where, "mine", "the choice is not kept here");
      assert.equal(hs.screenWhere(), "mine");
      await sleep(200);
      assert.deepEqual(told(), [], "no helper was started");
    } finally {
      await hs.holdScreenHere();
    }
  });

  test("with the screen off, \"work on my screen\" is the model's unless the hidden screen is named", async () => {
    await withStub();
    await hs.setScreenWhere("mine");
    assert.equal(await answerScreenAsk(screenAsk("work on my screen")!, "work on my screen"), null);
    const named = await answerScreenAsk(screenAsk("turn off the hidden screen")!, "turn off the hidden screen");
    assert.equal(named?.reply, "I'm already working on your screen.");
  });

  test("a screen being made, and one that failed, are said as they are", async () => {
    await withStub("slow");
    const making = hs.setScreenWhere("hidden");
    assert.ok(await until(() => hs.screenState().status === "starting"));
    const what = await answerScreenAsk({ kind: "what" }, "what's on the hidden screen?");
    assert.equal(what?.reply, "The hidden screen is still being made, and nothing is on it yet.");
    const bring = await answerScreenAsk(screenAsk("bring the hidden screen here")!, "bring the hidden screen here");
    assert.equal(bring?.reply, "The hidden screen is still being made, and nothing is on it yet.");
    await making;
    await withStub("fail-once");
    await hs.setScreenWhere("hidden");
    const failed = await answerScreenAsk({ kind: "what" }, "where are you working?");
    assert.equal(
      failed?.reply,
      'The hidden screen is turned on, but it isn\'t working: macOS would not make the hidden screen. I\'m working on your screen; say "work on the hidden screen" to try again.',
    );
    // One this computer cannot make at all is not offered again.
    await withStub("fail");
    await hs.setScreenWhere("hidden");
    const never = await answerScreenAsk({ kind: "what" }, "where are you working?");
    assert.equal(never?.reply, "I can't use a hidden screen here: macOS on this computer has no way to make a hidden screen. I'm working on your screen.");
    await hs.setScreenWhere("mine");
  });

  test("a name said as a thing brings only the app by that whole name", async () => {
    await withStub("with-code");
    await hs.setScreenWhere("hidden");
    assert.ok(await until(() => hs.screenState().apps.length === 1));
    // About some code, not Visual Studio Code, though its menu bar says Code.
    assert.equal(await answerScreenAsk(screenAsk("put the code here")!, "put the code here"), null);
    assert.equal(hs.screenState().apps.length, 1);
    // Said as the person knows it, or as it calls itself, it is brought,
    // and named as the person knows it.
    const what = await answerScreenAsk({ kind: "what" }, "what's on the hidden screen?");
    assert.equal(what?.reply, "On the hidden screen: Visual Studio Code (1 window).");
    const asked = await answerScreenAsk(screenAsk("bring Visual Studio Code here")!, "bring Visual Studio Code here");
    assert.equal(asked?.reply, "Visual Studio Code is on your screen now.");
    await hs.setScreenWhere("mine");
    await withStub("with-code");
    await hs.setScreenWhere("hidden");
    assert.ok(await until(() => hs.screenState().apps.length === 1));
    const short = await answerScreenAsk(screenAsk("bring Code here")!, "bring Code here");
    assert.equal(short?.reply, "Visual Studio Code is on your screen now.");
    await hs.setScreenWhere("mine");
  });

  test("brought by the button or quit a moment ago is not the screen not answering", async () => {
    await withStub("bring-empty");
    await hs.setScreenWhere("hidden");
    assert.ok(await until(() => hs.screenState().apps.length === 2));
    const one = await answerScreenAsk(screenAsk("bring TextEdit here")!, "bring TextEdit here");
    assert.equal(one?.reply, "Nothing called TextEdit is on the hidden screen now.");
    const all = await answerScreenAsk(screenAsk("bring it here")!, "bring it here");
    assert.equal(all?.reply, "Nothing of mine is on the hidden screen now.");
    await hs.setScreenWhere("mine");
    await withStub("bring-late", 300);
    await hs.setScreenWhere("hidden");
    assert.ok(await until(() => hs.screenState().apps.length === 2));
    const late = await answerScreenAsk(screenAsk("bring TextEdit here")!, "bring TextEdit here");
    assert.equal(late?.reply, "I couldn't bring it here: the hidden screen did not answer.");
    await hs.setScreenWhere("mine");
  });

  test("a Mac that cannot make one is told so, the same the first time as every time after, and nothing is kept", async () => {
    await withStub("fail");
    rmSync(settingFile, { force: true });
    const cannot = "I can't use a hidden screen here: macOS on this computer has no way to make a hidden screen. I'm working on your screen.";
    // No "until it works": it will not.
    const on = await answerScreenAsk({ kind: "hidden" }, "work on the hidden screen");
    assert.equal(on?.reply, cannot);
    const again = await answerScreenAsk({ kind: "hidden" }, "work on the hidden screen");
    assert.equal(again?.reply, cannot);
  });

  test("a screen that would not start this once says so, and that it can be tried again", async () => {
    await withStub("fail-once");
    rmSync(settingFile, { force: true });
    const on = await answerScreenAsk({ kind: "hidden" }, "work on the hidden screen");
    assert.equal(on?.reply, "I couldn't make the hidden screen: macOS would not make the hidden screen. Until it works, I'll keep working on your screen.");
    await hs.setScreenWhere("mine");
  });

  test("off the hidden screen with the place first, two apps at once, and words that are no app's name", async () => {
    const said = async (words: string) => (await answerScreenAsk(screenAsk(words)!, words))?.reply ?? null;
    useAppsOnDisk(["TextEdit", "Pages", "Notes", "Safari", "Amazon Kindle", "Visual Studio Code", "Bluetooth File Exchange", "Photo Booth", "Image Playground", "Microsoft Excel", "Microsoft Word", "zoom.us"]);
    try {
      await withStub("with-apps");
      await hs.setScreenWhere("hidden");
      assert.ok(await until(() => hs.screenState().apps.length === 2));
      // An app of this computer that is not there is said not to be.
      assert.equal(await said("bring Notes from the hidden screen"), "Nothing called Notes is on the hidden screen. On it now: Pages (2 windows) and TextEdit (1 window).");
      // No app is called that: something on the hidden screen is asked
      // for, which is the model's.
      assert.equal(await said("get me the link from the hidden screen"), null);
      assert.equal(await said("get the error message from the hidden screen"), null);
      assert.equal(await said("bring TextEdit and the link from the hidden screen"), null);
      // A word of an app's name is not the app: the file, the photo, the
      // image and the IP on the hidden screen are things on it.
      for (const words of ["get the file from the hidden screen", "take the photo off the hidden screen", "get the image from the hidden screen", "get the IP from the hidden screen", "get the Kindle from the hidden screen"]) {
        assert.equal(await said(words), null, words);
      }
      // A person is not an app.
      for (const words of ["get me out of the hidden screen", "take us off the hidden screen", "bring me back", "bring TextEdit and me from the hidden screen"]) {
        assert.equal(screenAsk(words), null, words);
      }
      assert.equal(hs.screenState().apps.length, 2, "nothing was brought for any of them");
      // Not named, a list with one not there may be about something else.
      assert.equal(await said("bring TextEdit and Notes here"), null);
      // Named, what is there comes and what is not is said.
      assert.equal(await said("bring TextEdit and Notes from the hidden screen"), "TextEdit is on your screen now. Nothing called Notes is on the hidden screen.");
      assert.deepEqual(hs.screenState().apps.map((a) => a.name), ["Pages"]);
      await hs.setScreenWhere("mine");

      await withStub("with-apps");
      await hs.setScreenWhere("hidden");
      assert.ok(await until(() => hs.screenState().apps.length === 2));
      assert.equal(await said("Bring it here from the hidden screen."), "TextEdit and Pages are on your screen now.");
      await hs.setScreenWhere("mine");

      await withStub("with-apps");
      await hs.setScreenWhere("hidden");
      assert.ok(await until(() => hs.screenState().apps.length === 2));
      assert.equal(await said("bring TextEdit and Pages here"), "TextEdit and Pages are on your screen now.");
      await hs.setScreenWhere("mine");

      for (const words of ["bring VS Code from the hidden screen", "bring the code from the hidden screen"]) {
        await withStub("with-code");
        await hs.setScreenWhere("hidden");
        assert.ok(await until(() => hs.screenState().apps.length === 1));
        assert.equal(await said(words), "Visual Studio Code is on your screen now.", words);
        await hs.setScreenWhere("mine");
      }

      // A word that fits two apps there is asked about, alone and in a
      // list, and "nothing called Microsoft" is never said.
      await withStub("with-microsoft");
      await hs.setScreenWhere("hidden");
      assert.ok(await until(() => hs.screenState().apps.length === 3));
      assert.equal(await said("bring Microsoft from the hidden screen"), "Microsoft could be Microsoft Excel or Microsoft Word on the hidden screen. Say which one to bring.");
      assert.equal(await said("bring Microsoft here"), null, "not named, it may be about something else");
      assert.equal(await said("bring Safari and Microsoft from the hidden screen"), "Safari is on your screen now. Microsoft could be Microsoft Excel or Microsoft Word on the hidden screen. Say which one to bring.");
      assert.deepEqual(hs.screenState().apps.map((a) => a.name), ["Microsoft Excel", "Microsoft Word"]);
      assert.equal(await said("bring Microsoft and Notes from the hidden screen"), "Nothing called Notes is on the hidden screen. Microsoft could be Microsoft Excel or Microsoft Word on the hidden screen. Say which one to bring.");
      assert.equal(hs.screenState().apps.length, 2, "neither was brought");
      await hs.setScreenWhere("mine");

      // A helper that falls silent part-way through a list: what it did not
      // answer for is still there, and is not said to be gone.
      await withStub("bring-second-late", 300);
      await hs.setScreenWhere("hidden");
      assert.ok(await until(() => hs.screenState().apps.length === 2));
      assert.equal(await said("bring TextEdit and Pages from the hidden screen"), "TextEdit is on your screen now. I couldn't bring Pages here: the hidden screen did not answer.");
      assert.deepEqual(hs.screenState().apps.map((a) => a.name), ["Pages"]);
      await hs.setScreenWhere("mine");
    } finally {
      useAppsOnDisk(null);
      await hs.setScreenWhere("mine");
    }
  });
});

describe("in a turn", () => {
  const realFetch = globalThis.fetch;
  const registry = { all: [], byName: new Map(), dropped: [] };
  async function say(text: string, overrides: Record<string, unknown> = {}) {
    let asked = 0;
    globalThis.fetch = (async () => {
      asked++;
      throw new Error("the model was asked");
    }) as typeof fetch;
    const sessionId = store.startSession();
    try {
      const result = await runTurn(text, [], registry as never, sessionId, {}, overrides).catch((err: Error) => ({ reply: `threw: ${err.message}` }));
      return { reply: result.reply, asked, sessionId };
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  test("the harness answers it, no model asked, and the trace says so", async () => {
    await withStub();
    await hs.setScreenWhere("mine");
    const turn = await say("Hey Enio, work on the hidden screen.");
    assert.equal(turn.asked, 0);
    assert.equal(turn.reply, HIDDEN_ON);
    const step = lastTurnsCalled(turn.sessionId, 1)?.[0]?.steps[0];
    assert.equal(step?.kind, "harness");
    assert.equal(step?.name, "hidden_screen");
    await hs.setScreenWhere("mine");
  });

  test("in an app's window too: the words are about Enio, not the app's rows", async () => {
    await withStub("with-apps");
    await hs.setScreenWhere("hidden");
    assert.ok(await until(() => hs.screenState().apps.length === 2));
    const turn = await say("bring it here", { specialist: "keeper", app: "contacts" });
    assert.equal(turn.asked, 0);
    assert.equal(turn.reply, "TextEdit and Pages are on your screen now.");
    await hs.setScreenWhere("mine");
  });

  test("with a file open beside the thread: words it answers are the harness's, the rest stay the coder's, with the file", async () => {
    const { beside } = await import("./server.js");
    // The route keeps the tag on words about the screen, and hands the turn
    // the words without it; a message that is not about the file loses it.
    assert.deepEqual(beside("bring it here @canvas", ""), { said: "bring it here @canvas", canvas: true, screenWords: "bring it here" });
    assert.deepEqual(beside("put the code here @canvas", ""), { said: "put the code here @canvas", canvas: true, screenWords: "put the code here" });
    assert.deepEqual(beside("make the title bigger @canvas", ""), { said: "make the title bigger @canvas", canvas: true, screenWords: null });

    mkdirSync(join(scratch, "ws"), { recursive: true });
    writeFileSync(join(scratch, "ws", "page.html"), "<h1>Hello</h1>\n");
    const onCanvas = (words: string) => ({ specialist: "coder", files: ["page.html"], canvasPath: "page.html", screenWords: words });

    await withStub("with-apps");
    await hs.setScreenWhere("hidden");
    assert.ok(await until(() => hs.screenState().apps.length === 2));
    // "The code" is no app of Enio's on the hidden screen: the turn is the
    // coder's, with the file framed as the one to change.
    const sent: string[] = [];
    globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
      sent.push(String(init?.body ?? ""));
      throw new Error("the model was asked");
    }) as typeof fetch;
    try {
      await runTurn("put the code here page.html", [], registry as never, store.startSession(), {}, onCanvas("put the code here")).catch(() => null);
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.ok(sent.length > 0, "a model was asked");
    const prompt = (JSON.parse(sent[0]!) as { messages: Array<{ content: unknown }> }).messages
      .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
      .join("\n");
    assert.ok(prompt.includes(`"page.html" is open in the user's editor beside this conversation`), "the file is still the one to change");
    assert.equal(hs.screenState().apps.length, 2, "nothing was brought");

    const brought = await say("bring it here page.html", onCanvas("bring it here"));
    assert.equal(brought.asked, 0);
    assert.equal(brought.reply, "TextEdit and Pages are on your screen now.");
    await hs.setScreenWhere("mine");
  });

  test("with a file open, through the chat route: the tag stays on, and the words reach the turn", async () => {
    // The route's half of the test above, sent the way the window sends
    // it. With the tag taken off, "put the code here" reached a model with
    // no file; with the words not handed on, "bring it here" went to the
    // coder with the file.
    const server = await import("./server.js");
    const { ensureToken } = await import("./auth.js");
    writeFileSync(join(scratch, "ws", "page.html"), "<h1>Hello</h1>\n");
    const token = ensureToken();
    const site = createServer((req, res) => {
      server.handle(req, res, registry as never, store.startSession(), token).catch((err: Error) => res.writeHead(500).end(err.message));
    });
    await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
    const address = site.address();
    const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    const asked: string[] = [];
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      if (String(url).startsWith(base)) return realFetch(url as string, init);
      asked.push(String(init?.body ?? ""));
      throw new Error("the model was asked");
    }) as typeof fetch;
    const chat = async (text: string) => {
      const before = asked.length;
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "enio", messages: [{ role: "user", content: text }], conversation_id: store.startSession(), canvas_path: "page.html" }),
      });
      const body = (await res.json().catch(() => null)) as { choices?: Array<{ message?: { content?: string } }> } | null;
      return { reply: body?.choices?.[0]?.message?.content ?? null, asked: asked.slice(before) };
    };
    try {
      await withStub("with-apps");
      await hs.setScreenWhere("hidden");
      assert.ok(await until(() => hs.screenState().apps.length === 2));
      const code = await chat("put the code here @canvas");
      assert.ok(code.asked.length > 0, "a model was asked");
      const prompt = (JSON.parse(code.asked[0]!) as { messages: Array<{ content: unknown }> }).messages
        .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
        .join("\n");
      assert.ok(prompt.includes(`"page.html" is open in the user's editor beside this conversation`), "the file is still the one to change");
      assert.equal(hs.screenState().apps.length, 2, "nothing was brought");
      const bring = await chat("bring it here @canvas");
      assert.equal(bring.reply, "TextEdit and Pages are on your screen now.");
      assert.equal(bring.asked.length, 0, "no model was asked");
    } finally {
      globalThis.fetch = realFetch;
      site.close();
      await hs.setScreenWhere("mine");
    }
  });

  test("not in a step of an automation, nor with nobody there", async () => {
    await withStub();
    await hs.setScreenWhere("mine");
    for (const overrides of [{ assembled: true }, { unattended: true }]) {
      const turn = await say("work on the hidden screen", overrides);
      assert.ok(turn.asked > 0, JSON.stringify(overrides));
      assert.equal(hs.screenWhere(), "mine");
    }
  });
});

describe("over HTTP", () => {
  test("read, switched and brought, and a bad body is refused", async () => {
    await withStub("with-apps");
    await hs.setScreenWhere("mine");
    const server = createServer((req, res) => {
      void handle(req, res, new URL(req.url ?? "/", "http://enio.test")).then((owned) => {
        if (!owned) res.writeHead(404).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as { port: number }).port;
    const call = async (path: string, init: RequestInit = {}) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    const post = (path: string, body: unknown) => call(path, { method: "POST", body: JSON.stringify(body) });
    try {
      assert.equal((await call("/screen")).body.where, "mine");
      assert.equal((await post("/screen", { where: "elsewhere" })).status, 400);
      const on = await post("/screen", { where: "hidden" });
      assert.equal(on.status, 200);
      assert.equal(on.body.status, "on");
      assert.ok(await until(() => hs.screenState().apps.length === 2));
      assert.equal((await post("/screen/bring", { app: "Keynote" })).status, 404);
      // A name sent wrong is refused, never read as "everything".
      for (const bad of [{ app: 5 }, { app: ["Pages"] }, { app: "  " }, { name: "Pages" }, { app: "Pages", forward: false }]) {
        assert.equal((await post("/screen/bring", bad)).status, 400, JSON.stringify(bad));
      }
      assert.equal(hs.screenState().apps.length, 2, "nothing was brought by a refused request");
      const brought = await post("/screen/bring", { app: "Pages" });
      assert.deepEqual(brought.body.brought, ["Pages"]);
      const all = await post("/screen/bring", { app: null });
      assert.deepEqual(all.body.brought, ["TextEdit"]);
      assert.equal((await post("/screen", { where: "mine" })).body.status, "off");
      // Bring here on the menu's row for an app whose name has no letter.
      await withStub("with-stars");
      assert.equal((await post("/screen", { where: "hidden" })).body.status, "on");
      assert.ok(await until(() => hs.screenState().apps.length === 2));
      const star = await post("/screen/bring", { app: "★" });
      assert.equal(star.status, 200);
      assert.deepEqual(star.body.brought, ["★"]);
      assert.equal((await post("/screen", { where: "mine" })).body.status, "off");
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});

describe("who reaches it", () => {
  const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
  const files = readdirSync(SRC, { recursive: true })
    .map((f) => String(f).split("\\").join("/"))
    .filter((f) => f.endsWith(".ts"));
  const source = (file: string) => readFileSync(join(SRC, file), "utf8");
  const code = files.filter((f) => !f.endsWith(".test.ts"));
  /** Every module a file names, as a path under src: `from "…"` and
   *  `import("…")` alike, with any quote, a backtick too. */
  const imports = (file: string): string[] =>
    [...source(file).matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)["'`](\.{1,2}\/[^"'`]+)\.js["'`]/gm)].map(
      (hit) => join(dirname(file), hit[1]!).split("\\").join("/") + ".ts",
    );
  /** What a tool, a turn of a model, a step of an automation, a schedule
   *  or a watch with nobody there starts from. */
  const never = code.filter((f) => f.startsWith("tools/") || ["agent.ts", "specialists.ts", "pipelines.ts", "tasks.ts", "heartbeat.ts", "plans.ts", "computer-step.ts"].includes(f));
  const reachedFrom = (roots: string[]): Set<string> => {
    const seen = new Set<string>(roots);
    const queue = [...roots];
    while (queue.length > 0) {
      for (const next of imports(queue.pop()!)) {
        if (!files.includes(next) || seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    return seen;
  };
  /** Files that name a word anywhere: an import, a call, a comment. */
  const naming = (word: string) => code.filter((f) => new RegExp(`\\b${word}\\b`).test(source(f))).sort();

  test("the sources were found, with their imports", () => {
    // Run from a build folder: a list that came back empty would pass everything below.
    assert.ok(code.length > 100, `${code.length} sources under ${SRC}`);
    for (const known of ["hidden-screen.ts", "screen-ask.ts", "routes/screen-routes.ts", "agent.ts", "server.ts", "tools/desktop.ts", "heartbeat.ts"]) assert.ok(code.includes(known), known);
    assert.ok(imports("screen-ask.ts").includes("hidden-screen.ts"));
    assert.ok(never.length > 10, `${never.length} roots`);
  });

  test("only the person switches it or brings it: their words, their press, and the boot that keeps their choice", () => {
    // By the bare word, wherever it stands, hidden-screen.ts itself included.
    assert.deepEqual(naming("setScreenWhere"), ["hidden-screen.ts", "routes/screen-routes.ts", "screen-ask.ts"]);
    assert.deepEqual(naming("bringHere"), ["hidden-screen.ts", "routes/screen-routes.ts", "screen-ask.ts"]);
    // The boot's start is the lease's: made when it is held, at the start
    // or taken over from an Enio that quit, and only as the person chose.
    assert.deepEqual(naming("startHiddenScreen"), ["hidden-screen.ts"]);
    assert.deepEqual(naming("stopHiddenScreen"), ["hidden-screen.ts"]);
    assert.deepEqual(naming("holdScreenHere"), ["hidden-screen.ts", "server.ts"]);
    assert.deepEqual(naming("answerScreenAsk"), ["agent.ts", "screen-ask.ts"]);
    // The chat route reads the words for one thing: whether the turn loop
    // reads them without the canvas tag first.
    assert.deepEqual(naming("screenWordsBesideCanvas"), ["screen-ask.ts", "server.ts"]);
    // Nothing else of the module leads to them under another name: what it
    // exports is this list, and a new export is a reason to read it again.
    const exported = [...source("hidden-screen.ts").matchAll(/^export\s+(?:async\s+)?(?:function|const|let)\s+(\w+)/gm)].map((m) => m[1]).sort();
    assert.deepEqual(exported, [
      "HELD_ELSEWHERE", "appsOpenedBy", "beginScreenRun", "bringHere", "cannotHide", "findScreenApp", "helperPath", "holdScreenHere", "holdsScreen",
      "keptFor", "namesAnApp", "onHiddenScreen", "onScreen", "opensOnly", "planApps", "screenAppsNamed", "screenSettled", "screenState", "screenWhere", "setScreenWhere", "startHiddenScreen",
      "stopHiddenScreen", "useScreenHelper",
    ]);
    // A run tells the helper about its steps and nothing more.
    const run = source("hidden-screen.ts").slice(source("hidden-screen.ts").indexOf("export async function beginScreenRun"), source("hidden-screen.ts").indexOf("/* ---------- bringing it here"));
    assert.ok(run.length > 500);
    assert.ok(!/setScreenWhere|bringHere|startHiddenScreen|stopHiddenScreen|"bring"/.test(run), "a run brings nothing and switches nothing");
  });

  test("the words are reached by the turn loop alone, and the routes by the router alone", () => {
    // And the chat route, for the canvas tag (above), which is not reached
    // from anything that runs with nobody there.
    assert.deepEqual(code.filter((f) => imports(f).includes("screen-ask.ts")), ["agent.ts", "server.ts"]);
    assert.deepEqual(code.filter((f) => imports(f).includes("routes/screen-routes.ts")), ["routes/index.ts"]);
    // Of everything a tool, a turn, an automation, a schedule or a watch
    // can reach, the turn loop is the one way to the words, and it reads
    // them only on a message somebody sent (the gate is tested above), and
    // nothing reaches the routes or the boot.
    const reached = reachedFrom(never);
    assert.deepEqual([...reached].filter((f) => imports(f).includes("screen-ask.ts")), ["agent.ts"]);
    for (const f of ["routes/screen-routes.ts", "routes/index.ts", "server.ts"]) assert.ok(!reached.has(f), `${f} is reached`);
    const reaching = [...reached].filter((f) => /\b(?:setScreenWhere|bringHere|startHiddenScreen|stopHiddenScreen|holdScreenHere)\b/.test(source(f))).sort();
    assert.deepEqual(reaching, ["hidden-screen.ts", "screen-ask.ts"]);
  });
});

// The helper's own bookkeeping, driven command by command against made-up
// apps: which it keeps, when it gives the keyboard back, two runs at once,
// a start read late. The stand-in above writes down what it was told, and
// says nothing of what the helper does with it; the real run below covers
// one path. No display is made and no window is touched: the parts that
// would are replaced.
const KEEPER = String.raw`
import sys, time, types
sys.path.insert(0, sys.argv[1])
import hidden_screen as hsx

events = []
hsx.send = events.append
hsx.locked = lambda: False
hsx.spin = lambda seconds: None
hsx.LAUNCH_WAIT = hsx.WINDOW_WAIT = 0.05
# Nothing the bookkeeping does asks the window server, or an app for its
# windows: a call that did would fail here rather than reach the real one.
hsx.Quartz = types.SimpleNamespace()
hsx.AS = types.SimpleNamespace()

class URL:
    def __init__(self, path): self._path = path
    def path(self): return self._path
    def lastPathComponent(self): return self._path.rstrip("/").rsplit("/", 1)[-1]

class App:
    # An app's bundle is /Applications/<name>.app unless said: what a menu-bar
    # app is, as against an extension or a service that goes by an app's name.
    def __init__(self, pid, name, policy=0, bundle=None):
        self.pid, self.name, self.policy = pid, name, policy
        self.bundle = bundle or f"/Applications/{name}.app"
    def processIdentifier(self): return self.pid
    def localizedName(self): return self.name
    def bundleURL(self): return URL(self.bundle)
    def activationPolicy(self): return self.policy
    def isTerminated(self): return False

class Workspace:
    def __init__(self, apps, front):
        self.apps, self.front = list(apps), front
    def runningApplications(self): return list(self.apps)
    def frontmostApplication(self): return next((a for a in self.apps if a.pid == self.front), None)

class Screen:
    id = 99
    def bounds(self): return (-1920, 0, 1920, 1200)
    def keep_pointer_off(self): pass

class Keeper(hsx.Keeper):
    # Brought forward, an app's window raised and made main is noted too.
    def __init__(self, ws):
        super().__init__(Screen())
        self.ws, self.me = ws, 1
        self.hidden, self.theirs, self.forwarded, self.raised = set(), set(), [], []
    def windows(self, pid): return [pid] if any(a.pid == pid for a in self.ws.apps) else []
    def all_windows(self, pid): return self.windows(pid)
    def minimized(self, win): return False
    def full_screen(self, win): return False
    def onto_screen(self, pid): self.hidden.add(pid); self.theirs.discard(pid)
    def to_person(self, win, r, i=0): self.theirs.add(win); self.hidden.discard(win); return True
    def person_screen(self): return (0, 0, 1440, 900)
    def forward(self, pid, win=None): self.ws.front = pid; self.forwarded.append(pid); self.raised.append(win)

def fresh():
    # Finder and the person's Terminal, in front, and a menu-bar app of theirs.
    ws = Workspace([App(2, "Finder"), App(3, "Terminal"), App(4, "Bartender", policy=1)], front=3)
    return Keeper(ws), ws

def say(k, cmd, **msg):
    return hsx.answer(k, k.screen, {"cmd": cmd, **msg})

def launch(ws, pid, name, front=True, bundle=None):
    ws.apps.append(App(pid, name, bundle=bundle))
    if front: ws.front = pid

def later(k, seconds=hsx.LAUNCHING + 1):
    # Time passing for what the helper has noted, without waiting for it.
    for table in (k.kept_at, k.shown_at):
        for pid in table: table[pid] -= seconds

checks = 0
def check(ok, what):
    global checks
    checks += 1
    assert ok, what

# A launch the run names and was not asked for is kept, and the keyboard
# goes back to the person's app after the step.
k, ws = fresh()
say(k, "run-start", run=1, names=["Numbers"], asked=[])
say(k, "step-start", run=1, opens=["Numbers"])
launch(ws, 10, "Numbers")
check(say(k, "step-end", run=1, hold=False) == {"kept": ["Numbers"]}, "kept at the step's end")
check(10 in k.hidden and k.kept == {10: "Numbers"}, "and put on the screen")
check(ws.front == 3, f"the keyboard is given back: {ws.front}")
say(k, "run-end", run=1)

# Held for a later step that types: the keyboard stays with the kept app,
# a look meanwhile neither brings it nor gives the keyboard away, and it is
# given back after the last step that needs it.
k, ws = fresh()
say(k, "run-start", run=1, names=["TextEdit"], asked=[])
say(k, "step-start", run=1, opens=["TextEdit"])
launch(ws, 11, "TextEdit")
say(k, "step-end", run=1, hold=True)
check(ws.front == 11, "held for the next step")
k.grace_until = 0
k.look()
check(11 in k.kept and ws.front == 11, "a step in hand is not the person coming back to it")
say(k, "step-start", run=1, opens=[])
say(k, "step-end", run=1, hold=False)
check(ws.front == 3, f"given back after the last: {ws.front}")
say(k, "run-end", run=1)

# A run that ends while it holds (a step failed) gives the keyboard back.
k, ws = fresh()
say(k, "run-start", run=1, names=["TextEdit"], asked=[])
say(k, "step-start", run=1, opens=[])
launch(ws, 11, "TextEdit")
say(k, "step-end", run=1, hold=True)
check(ws.front == 11, "held")
say(k, "run-end", run=1)
check(ws.front == 3, "given back at the end")

# Ended with a step in flight (the agent stopped telling about it), or held
# for one, a run gives the keyboard back. The kept app can come forward
# again a moment later, a step's last activation landing late: that is no
# doing of the person's, the keyboard goes back again, and it stays.
for held in (False, True):
    k, ws = fresh()
    say(k, "run-start", run=1, names=["Numbers"], asked=[])
    say(k, "step-start", run=1, opens=["Numbers"])
    launch(ws, 10, "Numbers", front=False)
    say(k, "step-end", run=1, hold=False)
    k.look()
    later(k)
    say(k, "step-start", run=1, opens=[])
    ws.front = 10
    if held:
        say(k, "step-end", run=1, hold=True)
    k.grace_until = 0
    say(k, "run-end", run=1)
    check(ws.front == 3, f"given back as it ends, held={held}: {ws.front}")
    ws.front = 10
    k.look()
    check(10 in k.kept and ws.front == 3, f"forward again a moment after it ended, held={held}: {k.kept}, {ws.front}")

# Two runs at once: one's step ending does not give the keyboard back while
# the other's is in flight, and what one asks for the other cannot keep.
k, ws = fresh()
say(k, "run-start", run=1, names=["Numbers"], asked=[])
say(k, "run-start", run=2, names=["Pages", "Numbers"], asked=["Numbers"])
say(k, "step-start", run=1, opens=["Numbers"])
say(k, "step-start", run=2, opens=["Pages"])
launch(ws, 10, "Numbers")
launch(ws, 12, "Pages")
say(k, "step-end", run=1, hold=False)
check(10 not in k.kept, "asked for by the other run")
check(ws.front == 12, "the other run's step still has the keyboard")
say(k, "step-end", run=2, hold=False)
check(k.kept == {12: "Pages"} and ws.front == 3, f"kept {k.kept}, front {ws.front}")
say(k, "run-end", run=1)
say(k, "run-end", run=2)

# An app the person asks for comes back to them when the run starts, and
# is not brought forward: the run that asked opens it.
k, ws = fresh()
say(k, "run-start", run=1, names=["Keynote"], asked=[])
say(k, "step-start", run=1, opens=[])
launch(ws, 13, "Keynote", front=False)
say(k, "step-end", run=1, hold=False)
say(k, "run-end", run=1)
check(k.kept == {13: "Keynote"}, "kept by the first run")
check(say(k, "run-start", run=2, names=[], asked=["Keynote"]) == {"released": ["Keynote"]}, "released")
check(13 not in k.kept and 13 in k.theirs and 13 not in k.forwarded, "on their screen, not brought forward")
say(k, "run-end", run=2)

# Brought here while the run that kept it goes on: not kept again, not
# even once a step quits it and opens it again.
k, ws = fresh()
say(k, "run-start", run=1, names=["Safari"], asked=[])
say(k, "step-start", run=1, opens=[])
launch(ws, 14, "Safari", front=False)
say(k, "step-end", run=1, hold=False)
check(say(k, "bring", app="Safari") == {"brought": ["Safari"]}, "brought")
k.look()
check(14 not in k.kept, "a live run does not take it back")
ws.apps = [a for a in ws.apps if a.pid != 14]
launch(ws, 18, "Safari", front=False)
k.look()
check(18 not in k.kept, "nor the same app opened again")
say(k, "run-end", run=1)

# Theirs to the runs that saw it brought, and no further: a run that begins
# after it is quit may keep it again, even while one of those goes on.
k, ws = fresh()
say(k, "run-start", run=1, names=["Notes"], asked=[])
say(k, "run-start", run=2, names=["Safari"], asked=[])
say(k, "step-start", run=2, opens=[])
launch(ws, 14, "Safari", front=False)
say(k, "step-end", run=2, hold=False)
say(k, "run-end", run=2)
check(say(k, "bring", app="Safari") == {"brought": ["Safari"]}, "brought while another run goes on")
ws.apps = [a for a in ws.apps if a.pid != 14]
say(k, "run-start", run=3, names=["Safari"], asked=[])
say(k, "step-start", run=3, opens=["Safari"])
launch(ws, 19, "Safari", front=False)
say(k, "step-end", run=3, hold=False)
check(k.kept == {19: "Safari"}, f"a run begun after it was quit keeps it: {k.kept}")
say(k, "run-end", run=3)
say(k, "run-end", run=1)

# An app of the person's that a step quits and opens again is a new
# process under their app's name, and theirs.
k, ws = fresh()
say(k, "run-start", run=1, names=["Terminal"], asked=[])
say(k, "step-start", run=1, opens=["Terminal"])
ws.apps = [a for a in ws.apps if a.pid != 3]
launch(ws, 20, "Terminal")
say(k, "step-end", run=1, hold=False)
check(20 not in k.kept, "opened again, still theirs")
say(k, "run-end", run=1)

# What the person starts while one run goes on is theirs to the next run,
# a menu-bar app too, which no look counts as started.
k, ws = fresh()
say(k, "run-start", run=1, names=["Numbers"], asked=[])
ws.apps.append(App(16, "Raycast", policy=1))
say(k, "run-start", run=2, names=["Raycast"], asked=[])
say(k, "step-start", run=2, opens=["Raycast"])
ws.apps[-1].policy = 0
say(k, "step-end", run=2, hold=False)
check(16 not in k.kept, "theirs from before the second run")
say(k, "run-end", run=2)
say(k, "run-end", run=1)

# An app a run asked to see is waited for like the run's own: started after
# that run's last look, a run beside it that names it would keep it. The run
# is as keptFor sends a plan of its open alone: it names nothing to keep.
k, ws = fresh()
say(k, "run-start", run=1, names=["Pages"], asked=[])
say(k, "run-start", run=2, names=[], asked=["Pages"])
say(k, "step-start", run=2, opens=["Pages"])
late = [lambda: launch(ws, 17, "Pages", front=False)]
hsx.spin = lambda seconds: late.pop()() if late else None
say(k, "step-end", run=2, hold=False)
hsx.spin = lambda seconds: None
check(not late, "the step's end waited for it")
say(k, "run-end", run=2)
k.prune(time.time() + hsx.GRACE + 1)
k.look()
check(17 not in k.kept, "and it stays the person's")
say(k, "run-end", run=1)

# The keyboard goes back to the last app of theirs in front when the one
# they had when the step began has quit meanwhile.
k, ws = fresh()
say(k, "run-start", run=1, names=["Numbers"], asked=[])
say(k, "step-start", run=1, opens=["Numbers"])
ws.front = 2
k.look()
ws.apps = [a for a in ws.apps if a.pid != 3]
launch(ws, 10, "Numbers")
say(k, "step-end", run=1, hold=False)
check(ws.front == 2, f"given back to the last of theirs: {ws.front}")
say(k, "run-end", run=1)

# A run that has ended lingers for a launch its last step started, and is
# told nothing more.
k, ws = fresh()
say(k, "run-start", run=1, names=["Numbers"], asked=[])
say(k, "step-start", run=1, opens=[])
say(k, "step-end", run=1, hold=False)
say(k, "run-end", run=1)
launch(ws, 10, "Numbers", front=False)
k.look()
check(k.kept == {10: "Numbers"}, "a late launch is still the run's")
check(say(k, "step-start", run=1, opens=["Numbers"]) == {} and k.runs[1]["steps"] == 0, "an ended run is told nothing")

# A start read too late is ended at once by the agent, before any step: it
# is let go, so nothing it names is kept by anybody.
k, ws = fresh()
say(k, "run-start", run=7, names=["Notes"], asked=[])
say(k, "run-end", run=7)
check(7 not in k.runs and k.before is None, "let go at once")
launch(ws, 15, "Notes")
k.look()
check(15 not in k.kept, "a launch after it is the person's")

# A run this has not heard of, or that has ended, is told nothing.
k, ws = fresh()
check(say(k, "step-start", run=9, opens=["Notes"]) == {}, "unknown start")
check(say(k, "step-end", run=9, hold=True) == {"kept": []}, "unknown end")
check(not k.busy(), "and nothing is held")
try:
    say(k, "run-start", names=[], asked=[])
    check(False, "a run with no id")
except ValueError:
    checks += 1

# A menu-bar app the person had running is theirs, even once it opens a
# window and becomes an app with a Dock icon.
k, ws = fresh()
say(k, "run-start", run=1, names=["Bartender"], asked=[])
say(k, "step-start", run=1, opens=["Bartender"])
ws.apps[2].policy = 0
say(k, "step-end", run=1, hold=False)
check(4 not in k.kept, "theirs from before the run")
say(k, "run-end", run=1)

# Just after a step, a kept app that brings itself forward (its launch
# finishing) gives the keyboard back. After that, one that comes forward
# with nothing in hand comes to the person: they brought it forward, or a
# script this was not told of did, and what is typed next goes to it.
k, ws = fresh()
say(k, "run-start", run=1, names=["Numbers", "Pages"], asked=[])
say(k, "step-start", run=1, opens=[])
launch(ws, 10, "Numbers", front=False)
launch(ws, 12, "Pages", front=False)
say(k, "step-end", run=1, hold=False)
say(k, "run-end", run=1)
k.look()  # the main loop's look, which learns the person's app in front
ws.front = 12
k.look()
check(12 in k.kept and ws.front == 3, "came forward just after the step: the keyboard goes back")
k.grace_until = 0
later(k)
ws.front = 10
k.look()
check(10 not in k.kept and 10 in k.theirs and ws.front == 10, "came forward later: brought to the person")

# A kept app that gives up its Dock icon has not quit: Docker goes back to
# the menu bar when its dashboard closes, and a later step opens it again in
# the same process. It stays kept, its window goes onto the screen again,
# and the look for strays, which moves anybody else's window off the
# screen, leaves it there.
class Listed(Keeper):
    # Windows as the window server lists them, which is what the look for
    # strays reads: one for each app given a frame.
    def __init__(self, ws):
        super().__init__(ws)
        self.at = {}
    def windows(self, pid): return [pid] if pid in self.at and any(a.pid == pid for a in self.ws.apps) else []
    def frame(self, win): return self.at.get(win)
    def listed(self, option, window):
        return [{"kCGWindowLayer": 0, "kCGWindowOwnerPID": pid, "kCGWindowBounds": {"X": x, "Y": y, "Width": w, "Height": h}} for pid, (x, y, w, h) in self.at.items()]
k = Listed(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
ws = k.ws
hsx.Quartz = types.SimpleNamespace(kCGWindowListOptionOnScreenOnly=1, kCGNullWindowID=0, CGWindowListCopyWindowInfo=k.listed)
say(k, "run-start", run=1, names=["Docker"], asked=[])
say(k, "step-start", run=1, opens=["Docker"])
launch(ws, 21, "Docker", front=False)
k.at[21] = (-1500, 200, 800, 600)
say(k, "step-end", run=1, hold=False)
say(k, "step-start", run=1, opens=[])
del k.at[21]
ws.apps[-1].policy = 1
k.look()
check(k.kept == {21: "Docker"}, f"gone to the menu bar, it has not quit: {k.kept}")
say(k, "step-end", run=1, hold=False)
say(k, "step-start", run=1, opens=["Docker"])
ws.apps[-1].policy = 0
k.at[21] = (-1500, 200, 800, 600)
k.hidden.clear()
k.look()
check(k.kept == {21: "Docker"} and 21 in k.hidden, f"its window again, onto the screen: {k.kept}, {k.hidden}")
k.strays()
check(21 not in k.theirs, f"and the look for strays leaves it there: {k.theirs}")
say(k, "step-end", run=1, hold=False)
say(k, "run-end", run=1)
hsx.Quartz = types.SimpleNamespace()


# A process that is not an app of its own goes by its app's name: Messages'
# assistant extension is called Messages while Messages is not running, and
# Shortcuts' view service Shortcuts. Neither makes the app the person's.
for name, policy, bundle in (
    ("Messages", 2, "/System/Applications/Messages.app/Contents/PlugIns/Messages Assistant Extension.appex"),
    ("Shortcuts", 1, "/System/Library/PrivateFrameworks/WorkflowKit.framework/XPCServices/ShortcutsViewService.xpc"),
    ("Docker", 1, "/Applications/Docker.app/Contents/Library/LoginItems/Docker.app"),
):
    k, ws = fresh()
    ws.apps.append(App(50, name, policy=policy, bundle=bundle))
    say(k, "run-start", run=1, names=[name], asked=[])
    say(k, "step-start", run=1, opens=[name])
    launch(ws, 60, name, front=False)
    check(say(k, "step-end", run=1, hold=False) == {"kept": [name]}, f"{name}: the app is the run's, whatever else goes by its name: {k.kept}")
    say(k, "run-end", run=1)

# A run that begins in the moment between another run's launch and the next
# look takes nothing from it: what the runs going on started is theirs first.
k, ws = fresh()
say(k, "run-start", run=1, names=["Numbers"], asked=[])
say(k, "step-start", run=1, opens=["Numbers"])
launch(ws, 10, "Numbers", front=False)
say(k, "run-start", run=2, names=["Notes"], asked=[])
say(k, "step-end", run=1, hold=False)
check(k.kept == {10: "Numbers"}, f"the first run's launch is still its own: {k.kept}")
say(k, "run-end", run=1)
say(k, "run-end", run=2)

# The same for a launch that is not an app with a Dock icon yet (a menu-bar
# app opening its window): a run begun meanwhile leaves it to be judged once
# it is one.
k, ws = fresh()
say(k, "run-start", run=1, names=["Docker"], asked=[])
say(k, "step-start", run=1, opens=["Docker"])
ws.apps.append(App(21, "Docker", policy=1))
say(k, "step-end", run=1, hold=False)
say(k, "run-start", run=2, names=["Notes"], asked=[])
ws.apps[-1].policy = 0
k.look()
check(k.kept == {21: "Docker"}, f"still the first run's: {k.kept}")
say(k, "run-end", run=1)
say(k, "run-end", run=2)

# An app one run asked to see is the person's to the other runs going on:
# once the asking run is gone, a run that names it and quits and opens it
# again does not keep it.
k, ws = fresh()
say(k, "run-start", run=1, names=["Pages"], asked=[])
say(k, "run-start", run=2, names=[], asked=["Pages"])
say(k, "step-start", run=2, opens=["Pages"])
launch(ws, 17, "Pages")
say(k, "step-end", run=2, hold=False)
say(k, "run-end", run=2)
k.prune(time.time() + hsx.GRACE + 1)
ws.apps = [a for a in ws.apps if a.pid != 17]
say(k, "step-start", run=1, opens=["Pages"])
launch(ws, 18, "Pages", front=False)
say(k, "step-end", run=1, hold=False)
check(k.kept == {}, f"asked for, it stays theirs: {k.kept}")
say(k, "run-end", run=1)

# An app an earlier run kept is not the person's to a later run: quit and
# opened again by it, it is kept again.
k, ws = fresh()
say(k, "run-start", run=1, names=["Numbers"], asked=[])
say(k, "step-start", run=1, opens=["Numbers"])
launch(ws, 10, "Numbers", front=False)
say(k, "step-end", run=1, hold=False)
say(k, "run-end", run=1)
k.prune(time.time() + hsx.GRACE + 1)
say(k, "run-start", run=2, names=["Numbers"], asked=[])
say(k, "step-start", run=2, opens=["Numbers"])
ws.apps = [a for a in ws.apps if a.pid != 10]
launch(ws, 11, "Numbers", front=False)
say(k, "step-end", run=2, hold=False)
check(11 in k.kept, f"Enio's, opened again: {k.kept}")
say(k, "run-end", run=2)

# A slow app's first window shows long after the step that opened it ended,
# and the app brings itself forward then. Its launch finishing: the keyboard
# goes back, and it stays. Coming forward once it has settled, it is the
# person's doing, and it is brought to them.
class Slow(Keeper):
    # An app's windows show only once the check says so.
    def __init__(self, ws):
        super().__init__(ws)
        self.shown = set()
    def windows(self, pid): return [pid] if pid in self.shown and any(a.pid == pid for a in self.ws.apps) else []
k = Slow(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
ws = k.ws
say(k, "run-start", run=1, names=["Visual Studio Code"], asked=[])
say(k, "step-start", run=1, opens=["Visual Studio Code"])
launch(ws, 10, "Visual Studio Code", front=False)
check(say(k, "step-end", run=1, hold=False) == {"kept": ["Visual Studio Code"]}, "kept with no window yet")
say(k, "run-end", run=1)
k.look()
k.grace_until = 0
for pid in k.kept_at: k.kept_at[pid] -= hsx.GRACE + 3
ws.front = 10
k.look()
check(10 in k.kept and ws.front == 3, f"no window yet and it came forward: its launch, the keyboard goes back: {k.kept}, {ws.front}")
k.shown.add(10)
ws.front = 10
k.look()
check(10 in k.kept and ws.front == 3, f"its window showed late and it came forward: the keyboard goes back: {k.kept}, {ws.front}")
later(k, hsx.SETTLE + 1)
ws.front = 10
k.look()
check(10 not in k.kept and ws.front == 10, "settled, it came forward: brought to the person")

# An app whose first window is a splash shows its main window seconds later
# and comes forward with it. While it is starting, a window it had not shown
# at the last look starts its settling again, told apart from the others and
# not counted: the main window in the splash's place once the splash has
# closed (one, none, one), beside it (one, two), or in its place between two
# looks (one, then one that is another). Its launch finishing: the keyboard
# goes back, and it stays.
class Splash(Keeper):
    # An app's windows are the ones the check names.
    def __init__(self, ws):
        super().__init__(ws)
        self.wins = {}
    def windows(self, pid): return list(self.wins.get(pid, [])) if any(a.pid == pid for a in self.ws.apps) else []
for shape in ("closed first", "beside", "in its place"):
    k = Splash(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
    ws = k.ws
    say(k, "run-start", run=1, names=["Photoshop"], asked=[])
    say(k, "step-start", run=1, opens=["Photoshop"])
    launch(ws, 10, "Photoshop", front=False)
    k.wins[10] = ["splash"]
    say(k, "step-end", run=1, hold=False)
    say(k, "run-end", run=1)
    k.look()
    k.grace_until = 0
    later(k, hsx.SETTLE + 3)
    if shape == "closed first":
        k.wins[10] = []
        k.look()
    k.wins[10] = ["splash", "main"] if shape == "beside" else ["main"]
    ws.front = 10
    k.look()
    check(10 in k.kept and ws.front == 3, f"its main window, seconds after a splash, {shape}: the keyboard goes back: {k.kept}, {ws.front}")

# A window that goes is no window more: the splash closing, once the main
# window beside it has settled, starts nothing, and the person's click then
# brings the app to them.
k = Splash(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
ws = k.ws
say(k, "run-start", run=1, names=["Photoshop"], asked=[])
say(k, "step-start", run=1, opens=["Photoshop"])
launch(ws, 10, "Photoshop", front=False)
k.wins[10] = ["splash"]
say(k, "step-end", run=1, hold=False)
say(k, "run-end", run=1)
k.look()
k.wins[10] = ["splash", "main"]
k.look()
k.grace_until = 0
later(k, hsx.SETTLE + 1)
k.wins[10] = ["main"]
k.look()
ws.front = 10
k.look()
check(10 not in k.kept and ws.front == 10, f"the splash gone, the person's click brings it: {k.kept}, {ws.front}")

# A window that shows while a step is in flight is that step's doing (File >
# New in the app the run opened): seen by a look during the step, made by its
# last command with no look since, or made by a step the agent stopped telling
# about before the run ended. It starts nothing, and the person's click on the
# app once the run is over brings it to them.
for how in ("seen by a look", "made by its last command", "left in flight"):
    k = Splash(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
    ws = k.ws
    say(k, "run-start", run=1, names=["TextEdit"], asked=[])
    say(k, "step-start", run=1, opens=["TextEdit"])
    launch(ws, 10, "TextEdit", front=False)
    k.wins[10] = ["doc1"]
    say(k, "step-end", run=1, hold=False)
    k.look()
    later(k, hsx.SETTLE + 3)
    say(k, "step-start", run=1, opens=[])
    k.wins[10] = ["doc1", "doc2"]
    if how == "seen by a look":
        k.look()
    if how != "left in flight":
        say(k, "step-end", run=1, hold=False)
    say(k, "run-end", run=1)
    k.grace_until = 0
    ws.front = 10
    k.look()
    check(10 not in k.kept and ws.front == 10, f"a window a step made, {how}: the person's click brings it: {k.kept}, {ws.front}")

# A window that showed before a step began, with no look since, is not that
# step's: its launch's main window in the splash's place, and the app coming
# forward with it once the run is over gives the keyboard back.
k = Splash(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
ws = k.ws
say(k, "run-start", run=1, names=["Photoshop"], asked=[])
say(k, "step-start", run=1, opens=["Photoshop"])
launch(ws, 10, "Photoshop", front=False)
k.wins[10] = ["splash"]
say(k, "step-end", run=1, hold=False)
k.look()
later(k, hsx.SETTLE + 3)
k.wins[10] = ["main"]
say(k, "step-start", run=1, opens=[])
k.look()
say(k, "step-end", run=1, hold=False)
say(k, "run-end", run=1)
k.grace_until = 0
ws.front = 10
k.look()
check(10 in k.kept and ws.front == 3, f"a window from before the step is its launch's: the keyboard goes back: {k.kept}, {ws.front}")

# Two plans at once: a window one run's step made in the app it kept is that
# step's doing, also when the other run's step begins before a look has seen
# it. It starts nothing, and the person's click once both are over brings the
# app to them.
k = Splash(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
ws = k.ws
say(k, "run-start", run=1, names=["TextEdit"], asked=[])
say(k, "step-start", run=1, opens=["TextEdit"])
launch(ws, 10, "TextEdit", front=False)
k.wins[10] = ["doc1"]
say(k, "step-end", run=1, hold=False)
k.look()
later(k, hsx.SETTLE + 3)
say(k, "run-start", run=2, names=["Numbers"], asked=[])
say(k, "step-start", run=1, opens=[])
k.wins[10] = ["doc1", "doc2"]
say(k, "step-start", run=2, opens=[])
say(k, "step-end", run=1, hold=False)
say(k, "step-end", run=2, hold=False)
say(k, "run-end", run=1)
say(k, "run-end", run=2)
k.grace_until = 0
ws.front = 10
k.look()
check(10 not in k.kept and ws.front == 10, f"a window one run's step made, first seen as the other's step begins: the person's click brings it: {k.kept}, {ws.front}")

# And a step makes windows in the apps its own run names, not in another
# run's launch. A launch's main window that shows while a step of a run that
# names only Numbers is in flight, seen by a look meanwhile or first as that
# step ends, is the launch's: the app coming forward with it a moment later,
# once that step's grace is over, gives the keyboard back.
for how in ("seen by a look", "first seen as that step ends"):
    k = Splash(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
    ws = k.ws
    say(k, "run-start", run=1, names=["Photoshop"], asked=[])
    say(k, "step-start", run=1, opens=["Photoshop"])
    launch(ws, 20, "Photoshop", front=False)
    k.wins[20] = ["splash"]
    say(k, "step-end", run=1, hold=False)
    say(k, "run-end", run=1)
    k.look()
    later(k, hsx.SETTLE + 1)
    say(k, "run-start", run=2, names=["Numbers"], asked=[])
    say(k, "step-start", run=2, opens=[])
    k.wins[20] = ["splash", "main"]
    if how == "seen by a look":
        k.look()
    say(k, "step-end", run=2, hold=False)
    say(k, "run-end", run=2)
    k.grace_until = 0
    ws.front = 20
    k.look()
    check(20 in k.kept and ws.front == 3, f"its main window during a step of a run that does not name it, {how}: the keyboard goes back: {k.kept}, {ws.front}")

# A run names an app by its bundle's name, and the app calls itself another:
# Visual Studio Code is Code. A window a step of that run makes in it (New
# Window) is that step's doing, and the person's click once the run is over
# brings it to them.
for how in ("seen by a look", "first seen as the step ends"):
    k = Splash(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
    ws = k.ws
    say(k, "run-start", run=1, names=["Visual Studio Code"], asked=[])
    say(k, "step-start", run=1, opens=["Visual Studio Code"])
    launch(ws, 10, "Code", front=False, bundle="/Applications/Visual Studio Code.app")
    k.wins[10] = ["main"]
    say(k, "step-end", run=1, hold=False)
    k.look()
    later(k, hsx.SETTLE + 3)
    say(k, "step-start", run=1, opens=[])
    k.wins[10] = ["main", "second"]
    if how == "seen by a look":
        k.look()
    say(k, "step-end", run=1, hold=False)
    say(k, "run-end", run=1)
    k.grace_until = 0
    ws.front = 10
    k.look()
    check(10 not in k.kept and ws.front == 10, f"a window a step made in an app it names by its bundle's name, {how}: the person's click brings it: {k.kept}, {ws.front}")

# A run that only holds the keyboard between two steps has no step in flight:
# a launch's main window that shows then is the launch's, seen by a look while
# the run holds or first as the run ends there (a step failed), and the app
# coming forward with it a moment later gives the keyboard back.
for how in ("seen by a look", "first seen as the run ends"):
    k = Splash(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
    ws = k.ws
    say(k, "run-start", run=1, names=["Photoshop"], asked=[])
    say(k, "step-start", run=1, opens=["Photoshop"])
    launch(ws, 20, "Photoshop")
    k.wins[20] = ["splash"]
    say(k, "step-end", run=1, hold=True)
    later(k, hsx.SETTLE + 1)
    k.wins[20] = ["splash", "main"]
    if how == "seen by a look":
        k.look()
        say(k, "step-start", run=1, opens=[])
        say(k, "step-end", run=1, hold=False)
    say(k, "run-end", run=1)
    k.grace_until = 0
    ws.front = 20
    k.look()
    check(20 in k.kept and ws.front == 3, f"a launch's main window while its run only holds, {how}: the keyboard goes back: {k.kept}, {ws.front}")

class Read(Splash):
    # An app that gives no answer when its windows are read (quiet), and one
    # whose windows are minimized or full screen (aside): it lists them, and
    # they are not among the windows that can be moved.
    def __init__(self, ws):
        super().__init__(ws)
        self.quiet, self.aside = set(), set()
    def all_windows(self, pid): return None if pid in self.quiet else Splash.windows(self, pid)
    def windows(self, pid): return [] if pid in self.quiet or pid in self.aside else Splash.windows(self, pid)

# A read an app was too busy to answer says nothing about its windows: the
# window it lists at the next answer is the one it had, and its settling does
# not start again. Photoshop's main window, shown seconds after its splash, has
# settled when it gives no answer, while its launch may still be finishing, and
# it answers again at a look; or a step of another run, which names only
# TextEdit, is in flight meanwhile, and it answers again at a look or first as
# that step ends. The person's click on it then brings it to them.
for how in ("at a look", "during another run's step, at a look", "during another run's step, first as it ends"):
    k = Read(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
    ws = k.ws
    say(k, "run-start", run=1, names=["Photoshop"], asked=[])
    say(k, "step-start", run=1, opens=["Photoshop"])
    launch(ws, 20, "Photoshop", front=False)
    k.wins[20] = ["splash"]
    say(k, "step-end", run=1, hold=False)
    say(k, "run-end", run=1)
    k.look()
    later(k, 2.5)
    k.wins[20] = ["main"]
    k.look()
    k.prune(time.time() + hsx.GRACE + 1)
    later(k, hsx.SETTLE + 3)
    another = how != "at a look"
    if another:
        say(k, "run-start", run=2, names=["TextEdit"], asked=[])
        say(k, "step-start", run=2, opens=[])
    k.quiet.add(20)
    k.look()
    k.quiet.discard(20)
    if not how.endswith("as it ends"):
        k.look()
    if another:
        say(k, "step-end", run=2, hold=False)
        say(k, "run-end", run=2)
    k.grace_until = 0
    ws.front = 20
    k.look()
    check(20 not in k.kept and ws.front == 20, f"its window again after a read it gave no answer to, {how}: the person's click brings it: {k.kept}, {ws.front}")

# A window minimized and shown again is the window it was, not one more: the
# windows are judged by one read of every window the app lists, where the
# windows that can be moved have none of its while it is minimized, as they
# have none when a second read is too busy to answer. Its settling does not
# start again, and the person's click on it then brings it to them.
k = Read(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
ws = k.ws
say(k, "run-start", run=1, names=["Photoshop"], asked=[])
say(k, "step-start", run=1, opens=["Photoshop"])
launch(ws, 20, "Photoshop", front=False)
k.wins[20] = ["main"]
say(k, "step-end", run=1, hold=False)
say(k, "run-end", run=1)
k.look()
k.prune(time.time() + hsx.GRACE + 1)
later(k, hsx.SETTLE + 3)
k.aside.add(20)
k.look()
k.aside.discard(20)
k.look()
k.grace_until = 0
ws.front = 20
k.look()
check(20 not in k.kept and ws.front == 20, f"its window minimized and shown again: the person's click brings it: {k.kept}, {ws.front}")

# Long after it was kept, a window more is not its launch: the app coming
# forward with it is somebody's doing, and it is brought to the person.
k = Splash(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
ws = k.ws
say(k, "run-start", run=1, names=["Photoshop"], asked=[])
say(k, "step-start", run=1, opens=["Photoshop"])
launch(ws, 10, "Photoshop", front=False)
k.wins[10] = ["main"]
say(k, "step-end", run=1, hold=False)
say(k, "run-end", run=1)
k.look()
k.grace_until = 0
later(k)
k.wins[10] = ["main", "another"]
ws.front = 10
k.look()
check(10 not in k.kept and ws.front == 10, f"a window more, long after it was kept: brought to the person: {k.kept}")

# With no window long after it was kept, an app that comes forward is
# somebody's doing, and it is brought to the person.
k = Slow(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
ws = k.ws
say(k, "run-start", run=1, names=["Numbers"], asked=[])
say(k, "step-start", run=1, opens=["Numbers"])
launch(ws, 10, "Numbers", front=False)
say(k, "step-end", run=1, hold=False)
say(k, "run-end", run=1)
k.grace_until = 0
later(k)
ws.front = 10
k.look()
check(10 not in k.kept and ws.front == 10, f"no window, long after: brought to the person: {k.kept}")

# Nor is its first window, when it shows that long after: an app kept with no
# window, whose Dock icon the person clicks half a second or a second past
# LAUNCHING, or 30 or 120 seconds later, comes forward with the window the
# click opened in the same look, and it is brought to them. Taken for its
# launch's first window, their click was given back whenever it came, where a
# window of theirs taken for the launch's is to hold the app back LAUNCHING
# and SETTLE at most. One whose first window shows 3 seconds after it was
# kept, or a second before LAUNCHING, is settling as before, and the keyboard
# goes back. Clicked again two seconds later, which for the second is past
# LAUNCHING, it is settling still, from that window: with no window noted, an
# app is held back only while it was kept less than LAUNCHING ago, so a first
# window read until earlier than LAUNCHING had this click bring it. Clicked
# once SETTLE has passed since that window, it is brought.
for after in (3, hsx.LAUNCHING - 1, hsx.LAUNCHING + 0.5, hsx.LAUNCHING + 1, 30, 120):
    k = Slow(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
    ws = k.ws
    say(k, "run-start", run=1, names=["Pages"], asked=[])
    say(k, "step-start", run=1, opens=["Pages"])
    launch(ws, 10, "Pages", front=False)
    say(k, "step-end", run=1, hold=False)
    say(k, "run-end", run=1)
    k.prune(time.time() + hsx.GRACE + 1)
    k.look()
    k.grace_until = 0
    later(k, after)
    k.shown.add(10)
    ws.front = 10
    k.look()
    if after < hsx.LAUNCHING:
        check(10 in k.kept and ws.front == 3, f"its first window {after} s after it was kept: settling, the keyboard goes back: {k.kept}, {ws.front}")
        later(k, 2)
        ws.front = 10
        k.look()
        check(10 in k.kept and ws.front == 3, f"its first window {after} s after it was kept, clicked again 2 s later: settling from that window, the keyboard goes back: {k.kept}, {ws.front}")
        later(k, hsx.SETTLE - 1)
        ws.front = 10
        k.look()
        check(10 not in k.kept and ws.front == 10, f"its first window {after} s after it was kept, clicked once that has settled: brought to them: {k.kept}, {ws.front}")
    else:
        check(10 not in k.kept and ws.front == 10, f"its first window {after} s after it was kept, with the person's click: brought to them: {k.kept}, {ws.front}")

# With no run left, a kept app that has neither a Dock icon nor a window is
# let go: it lives in the menu bar now. It is not listed, Bring all does not
# bring it forward with nothing to type into, and a window it shows from its
# menu bar item stays where it is. An ended run still waiting for its last
# launch is going on; and an app that keeps its Dock icon (Numbers, its window
# closed) or a window (Stats, its Dock icon given up) stays kept.
k = Splash(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
ws = k.ws
say(k, "run-start", run=1, names=["Numbers", "Docker", "Stats"], asked=[])
say(k, "step-start", run=1, opens=["Numbers", "Docker", "Stats"])
for pid, name in ((10, "Numbers"), (21, "Docker"), (22, "Stats")):
    launch(ws, pid, name, front=False)
    k.wins[pid] = [name.lower()]
say(k, "step-end", run=1, hold=False)
say(k, "run-end", run=1)
k.wins[10], k.wins[21] = [], []
ws.apps[-2].policy = ws.apps[-1].policy = 1
k.look()
check(sorted(k.kept) == [10, 21, 22], f"an ended run waiting for its last launch is going on: {k.kept}")
k.prune(time.time() + hsx.GRACE + 1)
events.clear()
k.look()
said = [e for e in events if e.get("event") == "apps"]
check(k.kept == {10: "Numbers", 22: "Stats"} and said and [a["name"] for a in said[-1]["apps"]] == ["Numbers", "Stats"], f"let go with no run left: {k.kept}, {said}")
k.hidden.clear()
k.wins[21] = ["popover"]
k.look()
check(21 not in k.kept and 21 not in k.hidden, f"what it shows from the menu bar stays where it is: {k.kept}, {k.hidden}")
k.forwarded.clear()
check(say(k, "bring", app=None) == {"brought": ["Numbers", "Stats"]} and 21 not in k.forwarded, f"Bring all leaves it: {k.forwarded}")

# An app's windows as read through AX, against made-up answers: every window it
# lists, minimized and full screen among them; none, when it says it has none,
# with an empty list or with an error that means none (no value, no such
# attribute, not implemented); or None when it gave no answer, which is not no
# window: busy past the half second (the default here), Accessibility taken
# away, gone, any other error, or success with nothing in it. The windows that
# can be moved leave out the minimized and the full screen ones, and an app
# that gave no answer has none to move.
answers = {(("app", 8), "AXWindows"): (0, []), (("app", 9), "AXWindows"): (0, ["w1", "w2", "w3"]), ("w2", "AXMinimized"): (0, True), ("w3", "AXFullScreen"): (0, True)}
for pid, code in ((11, -25212), (12, -25205), (13, -25208), (14, -25204), (15, -25211), (16, -25202), (17, -25200), (18, 0)):
    answers[(("app", pid), "AXWindows")] = (code, None)
hsx.AS = types.SimpleNamespace(
    kAXWindowsAttribute="AXWindows", kAXMinimizedAttribute="AXMinimized",
    AXUIElementCreateApplication=lambda pid: ("app", pid),
    AXUIElementSetMessagingTimeout=lambda element, seconds: 0,
    AXUIElementCopyAttributeValue=lambda element, key, out: answers.get((element, key), (-25204, None)))
real = hsx.Keeper(Screen())
check(real.all_windows(7) is None and real.windows(7) == [], f"no answer is not no window: {real.all_windows(7)}")
check(real.all_windows(8) == [] and real.windows(8) == [], f"an answer of no window: {real.all_windows(8)}")
check(real.all_windows(9) == ["w1", "w2", "w3"] and real.windows(9) == ["w1"], f"every window it lists, and the ones that can be moved: {real.all_windows(9)}, {real.windows(9)}")
for pid, what in ((11, "no value"), (12, "no such attribute"), (13, "not implemented")):
    check(real.all_windows(pid) == [] and real.windows(pid) == [], f"an error that means no window, {what}: {real.all_windows(pid)}")
for pid, what in ((14, "busy past the half second"), (15, "Accessibility taken away"), (16, "gone"), (17, "any other error"), (18, "success with nothing in it")):
    check(real.all_windows(pid) is None and real.windows(pid) == [], f"no answer, {what}: {real.all_windows(pid)}")
hsx.AS = types.SimpleNamespace()

# It is let go on its own answer that it has no window. An app busy past the
# half second gives no answer, and taken for none, Stats, its window here and
# no Dock icon, was let go, and the next look for strays moved the window to
# the person's screen. A window minimized or full screen is a window too:
# taken for none, the app was let go, and its window, shown again where it
# was, went to the person's screen the same way.
class Asked(Listed):
    # An app that gives no answer when its windows are read, and windows put
    # aside, minimized or full screen: every window it lists has them, the
    # windows that can be moved do not, and the window server lists none.
    def __init__(self, ws):
        super().__init__(ws)
        self.quiet, self.aside = set(), set()
    def all_windows(self, pid):
        if pid in self.quiet: return None
        return [pid] if (pid in self.at or pid in self.aside) and any(a.pid == pid for a in self.ws.apps) else []
    def windows(self, pid): return [] if pid in self.quiet or pid in self.aside else super().windows(pid)
for how in ("gave no answer", "minimized", "full screen"):
    k = Asked(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
    ws = k.ws
    hsx.Quartz = types.SimpleNamespace(kCGWindowListOptionOnScreenOnly=1, kCGNullWindowID=0, CGWindowListCopyWindowInfo=k.listed)
    say(k, "run-start", run=1, names=["Stats"], asked=[])
    say(k, "step-start", run=1, opens=["Stats"])
    launch(ws, 22, "Stats", front=False)
    k.at[22] = (-1500, 200, 800, 600)
    say(k, "step-end", run=1, hold=False)
    say(k, "run-end", run=1)
    ws.apps[-1].policy = 1
    k.prune(time.time() + hsx.GRACE + 1)
    if how == "gave no answer":
        k.quiet.add(22)
    else:
        k.aside.add(22)
        del k.at[22]
    k.look()
    k.quiet.clear()
    if 22 in k.aside:
        k.aside.discard(22)
        k.at[22] = (-1500, 200, 800, 600)
    k.look()
    k.strays()
    check(k.kept == {22: "Stats"} and 22 not in k.theirs, f"its window here and no Dock icon, {how}: still kept, and the look for strays leaves it: {k.kept}, {k.theirs}")
hsx.Quartz = types.SimpleNamespace()

# What is kept is reported with every window each app lists, minimized and full
# screen among them, which are what keep an app with no Dock icon: counting only
# the windows that can be moved, Stats, its windows minimized, was listed with
# none. At a read it gave no answer to, an app is reported with the number it
# had, and a launch given the number of one that quit has none of that one's.
k = Read(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
ws = k.ws
say(k, "run-start", run=1, names=["Stats"], asked=[])
say(k, "step-start", run=1, opens=["Stats"])
launch(ws, 22, "Stats", front=False)
k.wins[22] = ["stats", "settings"]
say(k, "step-end", run=1, hold=False)
k.aside.add(22)
check([a["windows"] for a in k.report()] == [2], f"its windows minimized: {k.report()}")
k.aside.discard(22)
k.wins[22] = ["stats"]
k.report()
k.quiet.add(22)
check([a["windows"] for a in k.report()] == [1], f"no answer: the number it had: {k.report()}")
ws.apps = [a for a in ws.apps if a.pid != 22]
k.look()
say(k, "run-end", run=1)
k.prune(time.time() + hsx.GRACE + 1)
say(k, "run-start", run=2, names=["Stats"], asked=[])
say(k, "step-start", run=2, opens=["Stats"])
launch(ws, 22, "Stats", front=False)
say(k, "step-end", run=2, hold=False)
check(k.kept == {22: "Stats"} and [a["windows"] for a in k.report()] == [0], f"a launch given its number, no answer yet: {k.kept}, {k.report()}")
say(k, "run-end", run=2)

# Brought to the person, an app comes with the windows a click on its Dock icon
# shows, judged on one read of every window it lists. A minimized one stays in
# the Dock, as it does for an app that has a window: brought every time,
# documents Preview had reopened minimized came up beside the one it showed,
# when it was brought, when the screen was turned off (Bring all, not brought
# forward) and when a run asked for it. Brought forward with no window that is
# not minimized, the first minimized one it lists comes, as a click on its Dock
# icon brings one back then: Stats, no Dock icon and its windows minimized, was
# otherwise brought forward with nothing to type into, by Bring all and by its
# name; its minimized windows keep it until then. Not brought forward, they all
# stay in the Dock. A full-screen window always comes. The window raised and
# made main is the first that came to the person's screen, which is not the
# first the app lists when that one stays in the Dock or does not come back in
# time; and with two that came, the first of them.
class Docked(Splash):
    # An app's windows by name, as it lists them: the docked ones are
    # minimized, the full ones full screen, and the stuck ones do not come to
    # the person's screen when they are shown.
    def __init__(self, ws):
        super().__init__(ws)
        self.docked, self.full, self.stuck = set(), set(), set()
    def all_windows(self, pid): return Splash.windows(self, pid)
    def windows(self, pid): return [w for w in Splash.windows(self, pid) if w not in self.docked | self.full]
    def minimized(self, win): return win in self.docked
    def full_screen(self, win): return win in self.full
    def to_person(self, win, r, i=0): return win not in self.stuck and Keeper.to_person(self, win, r, i)
for how, pid, name, policy, wins, docked, full, stuck, msg, came, raised in (
    ("Bring Preview, one not minimized", 40, "Preview", 0, ["old1", "doc", "old2"], ["old1", "old2"], [], [], {"cmd": "bring", "app": "Preview"}, {"doc"}, ["doc"]),
    ("Bring all, one not minimized", 40, "Preview", 0, ["old1", "doc", "old2"], ["old1", "old2"], [], [], {"cmd": "bring", "app": None}, {"doc"}, ["doc"]),
    ("the screen turned off, one not minimized", 40, "Preview", 0, ["old1", "doc", "old2"], ["old1", "old2"], [], [], {"cmd": "bring", "app": None, "forward": False}, {"doc"}, []),
    ("a run asks for it, one not minimized", 40, "Preview", 0, ["old1", "doc", "old2"], ["old1", "old2"], [], [], {"cmd": "run-start", "run": 2, "names": [], "asked": ["Preview"]}, {"doc"}, []),
    ("Bring Stats, every one minimized", 22, "Stats", 1, ["stats", "prefs"], ["stats", "prefs"], [], [], {"cmd": "bring", "app": "Stats"}, {"stats"}, ["stats"]),
    ("Bring all, every one minimized", 22, "Stats", 1, ["stats", "prefs"], ["stats", "prefs"], [], [], {"cmd": "bring", "app": None}, {"stats"}, ["stats"]),
    ("the screen turned off, every one minimized", 22, "Stats", 1, ["stats", "prefs"], ["stats", "prefs"], [], [], {"cmd": "bring", "app": None, "forward": False}, set(), []),
    ("a run asks for it, every one minimized", 22, "Stats", 1, ["stats", "prefs"], ["stats", "prefs"], [], [], {"cmd": "run-start", "run": 2, "names": [], "asked": ["Stats"]}, set(), []),
    ("Bring Keynote, one full screen and one minimized", 50, "Keynote", 0, ["old", "show"], ["old"], ["show"], [], {"cmd": "bring", "app": "Keynote"}, {"show"}, ["show"]),
    ("the screen turned off, one full screen and one minimized", 50, "Keynote", 0, ["show", "old"], ["old"], ["show"], [], {"cmd": "bring", "app": None, "forward": False}, {"show"}, []),
    ("Bring Keynote, the first it lists not back in time", 50, "Keynote", 0, ["show", "doc1", "doc2"], [], ["show"], ["show"], {"cmd": "bring", "app": "Keynote"}, {"doc1", "doc2"}, ["doc1"]),
):
    k = Docked(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
    ws = k.ws
    say(k, "run-start", run=1, names=[name], asked=[])
    say(k, "step-start", run=1, opens=[name])
    launch(ws, pid, name, front=False)
    k.wins[pid] = list(wins)
    say(k, "step-end", run=1, hold=False)
    say(k, "run-end", run=1)
    ws.apps[-1].policy = policy
    k.prune(time.time() + hsx.GRACE + 1)
    k.docked, k.full, k.stuck = set(docked), set(full), set(stuck)
    k.look()
    k.theirs.clear(); k.forwarded.clear(); k.raised.clear()
    out = hsx.answer(k, k.screen, msg)
    check(k.kept == {} and (out.get("brought") or out.get("released")) == [name] and k.theirs == came and k.raised == raised and k.forwarded == ([pid] if raised else []), f"{how}: came {k.theirs}, raised {k.raised}, forwarded {k.forwarded}: {out}")

# Brought while it is too busy to answer, an app is the person's all the same,
# and brought forward, with no window of it moved this time.
k = Read(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
ws = k.ws
say(k, "run-start", run=1, names=["Stats"], asked=[])
say(k, "step-start", run=1, opens=["Stats"])
launch(ws, 22, "Stats", front=False)
k.wins[22] = ["stats"]
say(k, "step-end", run=1, hold=False)
k.quiet.add(22)
k.forwarded.clear()
check(say(k, "bring", app="Stats") == {"brought": ["Stats"]} and k.kept == {} and k.forwarded == [22] and "stats" not in k.theirs, f"brought while it gives no answer: {k.kept}, {k.forwarded}, {k.theirs}")
say(k, "run-end", run=1)

# A window minimized is shown, and one full screen taken out of full screen,
# before it is moved to the person's screen: neither can be moved as it is, and
# a full-screen one on the hidden screen is a space nobody sees. Each is waited
# for, the run loop turning and the pointer kept off the screen, until it says
# it is an ordinary window again, and for a moment at most: one that does not
# come back is left where it is. An ordinary window is moved as it is.
class Watched(Screen):
    def keep_pointer_off(self): log.append(("pointer",))
class Moves(hsx.Keeper):
    # The real to_person, against made-up AX answers; where a window is, and
    # where it goes, made up too.
    def __init__(self):
        super().__init__(Watched())
    def frame(self, win): return (-1500.0, 200.0, 800.0, 600.0)
    def move(self, win, x, y, w=None, h=None):
        log.append(("move", win))
        return True
clock = types.SimpleNamespace(t=1000.0)
log, ax, lands = [], {}, {}
back = {"ordinary": 0.0, "minimized": 0.3, "full screen": 0.5, "stuck": None, "locked": 0.3}
ax[("minimized", "AXMinimized")] = ax[("stuck", "AXMinimized")] = ax[("full screen", "AXFullScreen")] = ax[("locked", "AXMinimized")] = True
def ax_read(element, key, out):
    when = lands.get((element, key))
    if when is not None and clock.t >= when[0]:
        ax[(element, key)] = when[1]
        del lands[(element, key)]
    return (0, ax[(element, key)]) if (element, key) in ax else (-25205, None)
def ax_set(element, key, value):
    log.append(("set", element, key))
    if back[element] is not None:
        lands[(element, key)] = (clock.t + back[element], value)
    return 0
def turn(seconds):
    log.append(("turn",))
    clock.t += seconds
    if log.count(("turn",)) > 100:
        raise RuntimeError("a wait with no end")
hsx.AS = types.SimpleNamespace(kAXMinimizedAttribute="AXMinimized", AXUIElementCopyAttributeValue=ax_read, AXUIElementSetAttributeValue=ax_set)
hsx.time, hsx.spin = types.SimpleNamespace(time=lambda: clock.t), turn
m = Moves()
for win in ("ordinary", "minimized", "full screen", "stuck"):
    log.clear()
    start = clock.t
    try:
        moved = m.to_person(win, (0, 0, 1440, 900))
    except RuntimeError as err:
        moved = err
    kinds = [entry[0] for entry in log]
    if win == "ordinary":
        check(moved is True and log == [("move", win)], f"an ordinary window is moved as it is: {moved}, {log}")
    elif win == "stuck":
        check(moved is False and "move" not in kinds and "pointer" in kinds and hsx.SHOW_WAIT <= clock.t - start <= hsx.SHOW_WAIT + 0.15, f"one that does not come back is left, after a moment: {moved}, {kinds}, {clock.t - start}")
    else:
        key = "AXMinimized" if win == "minimized" else "AXFullScreen"
        check(moved is True and log[0] == ("set", win, key) and "turn" in kinds and "pointer" in kinds and log[-1] == ("move", win) and kinds.count("move") == 1 and ax[(win, key)] is False, f"{win}: shown, waited for, then moved: {moved}, {log}")
# While the session is locked macOS moves nothing and nobody is at the pointer:
# a window is asked back and not waited for, nothing is moved, and the pointer
# is left alone, as the main loop leaves it. Waited for, each window held the
# command it was shown for SHOW_WAIT, and seven, a run's start past the agent's
# wait. Where it goes at unlock is the look for strays' (the made-up Mac below).
hsx.locked = lambda: True
log.clear()
start = clock.t
moved = m.to_person("locked", (0, 0, 1440, 900))
check(moved is False and log == [("set", "locked", "AXMinimized")] and clock.t == start, f"locked: asked back, not waited for: {moved}, {log}, {clock.t - start}")
hsx.locked = lambda: False
hsx.AS, hsx.time, hsx.spin = types.SimpleNamespace(), time, lambda seconds: None

# A Mac made up whole, for what needs the helper's own way with windows from a
# command to the look for strays: AX, the window server's list of what is on
# the screen, a clock, and a session that locks. A window asked out of the Dock
# or out of full screen is an ordinary window a moment later, or never. While
# the session is locked macOS moves nothing: a move is refused, and what was
# asked of a window lands at unlock, or is dropped, which nobody has measured
# either way. A full-screen window is read as the display it fills, which is one
# of the two readings the look for strays says were not measured.
HIDDEN, THEIRS = (-1920, 0, 1920, 1200), (0, 0, 1440, 900)
class Win:
    def __init__(self, pid, name, on=HIDDEN, minimized=False, full=False, back=0.3):
        self.pid, self.name, self.on, self.back = pid, name, on, back
        self.at = (on[0] + 100, on[1] + 100, 800, 600)
        self.state, self.asked = {"AXMinimized": minimized, "AXFullScreen": full}, {}
    def __repr__(self): return self.name
    def frame(self): return self.on if self.state["AXFullScreen"] else self.at
class Mac:
    def __init__(self, apps, drops=False):
        self.ws, self.t, self.is_locked, self.drops = Workspace(apps, front=3), 1000.0, False, drops
        self.wins, self.busy, self.log = [], set(), []
    def land(self):
        for w in self.wins:
            for key, (when, value) in list(w.asked.items()):
                if not self.is_locked and self.t >= when:
                    w.state[key] = value
                    del w.asked[key]
    def spin(self, seconds):
        self.log.append(("turn",))
        self.t += seconds
        self.land()
    def copy(self, element, key, out):
        self.land()
        pid = element if isinstance(element, int) else element.pid
        if pid in self.busy:
            return (-25204, None)
        if isinstance(element, int):
            return (0, [w for w in self.wins if w.pid == pid]) if key == "AXWindows" else (-25205, None)
        f = element.frame()
        if key == "AXPosition":
            return (0, types.SimpleNamespace(x=f[0], y=f[1]))
        if key == "AXSize":
            return (0, types.SimpleNamespace(width=f[2], height=f[3]))
        return (0, element.state[key]) if key in element.state else (-25205, None)
    def set(self, element, key, value):
        self.log.append(("set", element, key, value))
        pid = element if isinstance(element, int) else element.pid
        if pid in self.busy:
            return -25204
        if isinstance(element, int):
            if key == "AXFrontmost":
                self.ws.front = pid
            return 0
        if key in element.state:
            if element.back is not None and not (self.is_locked and self.drops):
                element.asked[key] = (self.t + element.back, value)
            return 0
        if self.is_locked:
            return -25200
        if key == "AXPosition":
            element.at = (value.x, value.y) + element.at[2:]
        elif key == "AXSize":
            element.at = element.at[:2] + (value.width, value.height)
        return 0
    def listed(self, option, relative_to):
        return [{"kCGWindowLayer": 0, "kCGWindowOwnerPID": w.pid, "kCGWindowBounds": dict(zip(("X", "Y", "Width", "Height"), w.frame()))} for w in self.wins if not w.state["AXMinimized"]]
    def where(self, win):
        if win.state["AXMinimized"]:
            return "minimized"
        side = "hidden" if hsx.mostly_on(win.frame(), HIDDEN) else "theirs" if hsx.mostly_on(win.frame(), THEIRS) else "nowhere"
        return "full screen " + side if win.state["AXFullScreen"] else side
    def asked_out(self, win):
        return [e for e in self.log if e[:3] == ("set", win, "AXFullScreen")]
def on(mac):
    hsx.AS = types.SimpleNamespace(
        kAXWindowsAttribute="AXWindows", kAXMinimizedAttribute="AXMinimized", kAXPositionAttribute="AXPosition",
        kAXSizeAttribute="AXSize", kAXValueCGPointType="point", kAXValueCGSizeType="size", kAXRaiseAction="AXRaise",
        kAXMainAttribute="AXMain", kAXFrontmostAttribute="AXFrontmost",
        AXUIElementCreateApplication=lambda pid: pid, AXUIElementSetMessagingTimeout=lambda element, seconds: 0,
        AXUIElementCopyAttributeValue=mac.copy, AXUIElementSetAttributeValue=mac.set,
        AXUIElementPerformAction=lambda element, action: mac.log.append(("act", element, action)),
        AXValueCreate=lambda kind, value: value, AXValueGetValue=lambda value, kind, out: (True, value))
    hsx.Quartz = types.SimpleNamespace(
        kCGWindowListOptionOnScreenOnly=1, kCGNullWindowID=0, CGWindowListCopyWindowInfo=mac.listed,
        CGPoint=lambda x, y: types.SimpleNamespace(x=x, y=y), CGSize=lambda w, h: types.SimpleNamespace(width=w, height=h))
    hsx.time, hsx.spin, hsx.locked = types.SimpleNamespace(time=lambda: mac.t), mac.spin, lambda: mac.is_locked
class MacScreen(Screen):
    def __init__(self, mac): self.mac = mac
    def keep_pointer_off(self): self.mac.log.append(("pointer",))
class OnMac(hsx.Keeper):
    # The real Keeper on the made-up Mac; only the person's display, the one
    # under the pointer, is said.
    def __init__(self, mac):
        super().__init__(MacScreen(mac))
        self.ws, self.me = mac.ws, 1
    def person_screen(self): return THEIRS
def kept_on(mac, k, pid, name, *wins):
    say(k, "run-start", run=pid, names=[name], asked=[])
    say(k, "step-start", run=pid, opens=[name])
    mac.ws.apps.append(App(pid, name))
    mac.wins += wins
    say(k, "step-end", run=pid, hold=False)
    say(k, "run-end", run=pid)
def loop(mac, k, seconds):
    # The main loop: nothing while locked, else a look every quarter second
    # and a look for strays every second.
    for tick in range(int(seconds / hsx.LOOK_EVERY)):
        mac.spin(hsx.LOOK_EVERY)
        k.prune(mac.t)
        if not mac.is_locked:
            k.look()
            if tick % 4 == 3:
                k.strays()

# While the session is locked, a run that asks for a kept app, or Bring here
# from the phone, is answered at once: its full-screen window is asked out of
# full screen and not waited for, and nothing is moved, the pointer neither.
# Once unlocked, the look for strays moves the window to the person's screen,
# as an ordinary window when what was asked landed at unlock, and asked out of
# full screen again first when it was dropped. Its minimized window stays in
# the Dock. An app still kept keeps its windows on the hidden screen, one full
# screen there too: the look for strays is for the apps that are not kept.
for how, drops in (("run-start", False), ("run-start", True), ("bring", False)):
    mac = Mac([App(2, "Finder"), App(3, "Terminal")], drops=drops)
    on(mac)
    k = OnMac(mac)
    show, old, doc, page = Win(50, "show", full=True), Win(50, "old", minimized=True), Win(60, "doc"), Win(60, "page", full=True)
    kept_on(mac, k, 50, "Keynote", show, old)
    kept_on(mac, k, 60, "Pages", doc, page)
    loop(mac, k, 30)
    mac.is_locked = True
    loop(mac, k, 5)
    mac.log.clear()
    start = mac.t
    out = say(k, "run-start", run=7, names=[], asked=["Keynote"]) if how == "run-start" else say(k, "bring", app="Keynote")
    took, during = mac.t - start, list(mac.log)
    loop(mac, k, 60)
    still = mac.where(show)
    mac.is_locked = False
    loop(mac, k, 5)
    check((out.get("released") or out.get("brought")) == ["Keynote"] and took == 0 and ("pointer",) not in during and ("turn",) not in during and still == "full screen hidden", f"locked, {how}{', dropped' if drops else ''}: answered at once, nothing moved: {out}, {took}, {during}, {still}")
    check(50 not in k.kept and mac.where(show) == "theirs" and mac.where(old) == "minimized", f"locked, {how}{', dropped' if drops else ''}: moved by the look for strays at unlock: {k.kept}, {mac.where(show)}, {mac.where(old)}")
    check(60 in k.kept and mac.where(doc) == "hidden" and mac.where(page) == "full screen hidden" and not mac.asked_out(page), f"locked, {how}{', dropped' if drops else ''}: a kept app keeps its windows: {k.kept}, {mac.where(doc)}, {mac.where(page)}")

# The windows of one Bring share one wait, and so do those of the apps one run
# asks for: three full-screen windows of Keynote's and two of Pages' that never
# come back cost SHOW_WAIT once, not five times. Five times is seven and a half
# seconds; seven windows, a Bring past the agent's wait for its answer. Outside
# a Bring there is no such moment left.
for how in ("bring", "run-start"):
    mac = Mac([App(2, "Finder"), App(3, "Terminal")])
    on(mac)
    k = OnMac(mac)
    kept_on(mac, k, 50, "Keynote", *[Win(50, "k" + str(i), full=True, back=None) for i in range(3)])
    kept_on(mac, k, 60, "Pages", *[Win(60, "p" + str(i), full=True, back=None) for i in range(2)])
    loop(mac, k, 30)
    start = mac.t
    out = say(k, "bring", app=None) if how == "bring" else say(k, "run-start", run=7, names=[], asked=["Keynote", "Pages"])
    took = mac.t - start
    check((out.get("released") or out.get("brought")) == ["Keynote", "Pages"] and hsx.SHOW_WAIT <= took <= hsx.SHOW_WAIT + 0.15 and k.show_until is None, f"{how}: five windows that do not come back wait once: {out}, {took}, {k.show_until}")

# The look for strays takes a full-screen window of an app that is not kept out
# of full screen when it lies on the hidden screen, and does not wait for it:
# the next look moves it as an ordinary window. Nothing else would ever move it.
# Keynote, kept with its one window full screen here, is clicked while too busy
# to answer: let go and brought forward, with nothing of it moved. And the
# person's Safari restores a window full screen where it last was, here. Its
# window full screen on the person's own display is left alone, never asked.
mac = Mac([App(2, "Finder"), App(3, "Terminal"), App(30, "Safari")])
on(mac)
k = OnMac(mac)
show = Win(50, "show", full=True)
kept_on(mac, k, 50, "Keynote", show)
loop(mac, k, 30)
mac.busy.add(50)
mac.ws.front = 50
k.look()
mac.busy.clear()
check(50 not in k.kept and mac.ws.front == 50 and mac.where(show) == "full screen hidden", f"clicked while busy: let go, its window not moved: {k.kept}, {mac.ws.front}, {mac.where(show)}")
loop(mac, k, 5)
check(mac.where(show) == "theirs" and mac.ws.front == 50, f"clicked while busy: its full-screen window on the person's screen after: {mac.where(show)}, {mac.ws.front}")
tab, movie = Win(30, "tab", full=True), Win(30, "movie", on=THEIRS, full=True)
mac.wins += [tab, movie]
start = mac.t
k.strays()
first = (mac.t - start, mac.where(tab), len(mac.asked_out(tab)))
mac.spin(hsx.STRAYS_EVERY)
k.strays()
check(first == (0, "full screen hidden", 1) and mac.where(tab) == "theirs", f"the person's window restored full screen here: asked out, not waited for, moved at the next look: {first}, {mac.where(tab)}")
check(mac.where(movie) == "full screen theirs" and not mac.asked_out(movie), f"the person's window full screen on their own display: left alone: {mac.where(movie)}, {mac.asked_out(movie)}")

# Brought forward with no window that came to the person's screen, nothing of
# the app is raised or made main: the one that did not come back is on the
# hidden screen, full screen there or in the Dock, and made main, the keys the
# person types next go where they cannot see. A run's start does not raise.
for how, locked_now, wins in (("one full screen that does not come back", False, [Win(50, "show", full=True, back=None)]),
                              ("one full screen, locked", True, [Win(50, "show", full=True)]),
                              ("one minimized, locked", True, [Win(50, "old", minimized=True)])):
    mac = Mac([App(2, "Finder"), App(3, "Terminal")])
    on(mac)
    k = OnMac(mac)
    kept_on(mac, k, 50, "Keynote", *wins)
    loop(mac, k, 30)
    mac.is_locked = locked_now
    mac.log.clear()
    out = say(k, "bring", app="Keynote")
    acts = [e for e in mac.log if e[0] == "act" or e[:3] == ("set", wins[0], "AXMain")]
    check(out == {"brought": ["Keynote"]} and not acts and mac.ws.front == 50, f"{how}: brought forward, nothing raised: {out}, {acts}, {mac.ws.front}")

# The person comes to a kept app by Command-Tab, which brings none of its
# windows back from the Dock, and the look that brings the app to them asks
# none back either: macOS does on the hidden screen what it does on their
# own. With every window minimized, the app is theirs with nothing asked
# back, nothing raised and every window still in the Dock. With a window
# that is not minimized, that one comes and is raised, and the Dock keeps
# the rest; with one full screen here, it comes out of full screen and is
# raised, as it does from Enio's own Bring.
def told(mac, key):
    # What this asked of windows: what it asked back from the Dock, raised,
    # or made main, by the window's name.
    if key == "AXRaise":
        return [e[1].name for e in mac.log if e[0] == "act"]
    return [e[1].name for e in mac.log if e[0] == "set" and e[2] == key and not isinstance(e[1], int)]
for how, wins, came in (("every window minimized", [Win(40, "old1", minimized=True), Win(40, "old2", minimized=True)], None),
                        ("a document and one minimized", [Win(40, "old", minimized=True), Win(40, "doc")], "doc"),
                        ("one full screen here and one minimized", [Win(40, "old", minimized=True), Win(40, "show", full=True)], "show")):
    mac = Mac([App(2, "Finder"), App(3, "Terminal")])
    on(mac)
    k = OnMac(mac)
    kept_on(mac, k, 40, "Preview", *wins)
    loop(mac, k, 30)
    mac.log.clear()
    mac.ws.front = 40
    loop(mac, k, 2)
    asked, raised, made_main = told(mac, "AXMinimized"), told(mac, "AXRaise"), told(mac, "AXMain")
    where = {w.name: mac.where(w) for w in wins}
    if came is None:
        check(40 not in k.kept and mac.ws.front == 40 and not asked and not raised and not made_main and set(where.values()) == {"minimized"}, f"Command-Tab, {how}: none comes, none asked back, none raised: {k.kept}, {asked}, {raised}, {made_main}, {where}")
    else:
        check(40 not in k.kept and mac.ws.front == 40 and not asked and raised == made_main == [came] and where[came] == "theirs" and list(where.values()).count("minimized") == len(wins) - 1, f"Command-Tab, {how}: {came} comes and is raised, the Dock keeps the rest: {k.kept}, {asked}, {raised}, {made_main}, {where}")

# The person brings back one minimized window of a kept app whose every
# window is minimized: a click on that window's thumbnail in the Dock, or on
# the app's Dock icon, which brings back the one AppKit chooses. macOS has the
# app in front at once, and the window reads as minimized until its way back
# from the Dock ends, then as an ordinary window where it was, on the hidden
# screen. The look that brings the app to the person asks nothing back: asking
# for the first window meanwhile brought one nobody clicked, made main over the
# one they did. The window macOS brings back is on their screen by the next
# look for strays after it is back, the app being theirs by then, and the rest
# stay in the Dock. So it is when the window is back before the app is in
# front, which the look brings and raises; when its way back is longer than a
# wait for it could have been, a second and longer than a Bring's own wait;
# and when the window is not the first the app lists.
def turns(mac, k, seconds, wins, then=()):
    # The main loop for a while, by the clock as main() keeps it: a look every
    # quarter second, a look for strays every second, and what happens at
    # moments of its own (then: seconds from now, and what). For each window,
    # when it first read as back from the Dock and when it was first on the
    # person's screen, in seconds from now.
    start = mac.t
    todo = sorted((start + s, n, what) for n, (s, what) in enumerate(then))
    last_look = last_strays = start
    back, theirs = {}, {}
    while mac.t < start + seconds - 1e-9:
        mac.spin(0.05)
        while todo and mac.t >= todo[0][0] - 1e-9:
            todo.pop(0)[2]()
        k.prune(mac.t)
        if not mac.is_locked and mac.t - last_look >= hsx.LOOK_EVERY - 1e-9:
            last_look = mac.t
            k.look()
        if not mac.is_locked and mac.t - last_strays >= hsx.STRAYS_EVERY - 1e-9:
            last_strays = mac.t
            k.strays()
        for w in wins:
            if not w.state["AXMinimized"]:
                back.setdefault(w.name, mac.t - start)
            if mac.where(w) == "theirs":
                theirs.setdefault(w.name, mac.t - start)
    return back, theirs
for how, names, clicked, way_back, in_front in (("its thumbnail, the second of two", ["m1", "m2"], "m2", 0.5, 0),
                                                ("its thumbnail, back before the app is in front", ["m1", "m2"], "m2", 0.2, 0.6),
                                                ("its thumbnail, a way back of a second", ["m1", "m2"], "m2", 1.0, 0),
                                                ("its thumbnail, a way back longer than a Bring waits", ["m1", "m2"], "m2", hsx.SHOW_WAIT + 0.5, 0),
                                                ("the Dock icon, AppKit's choice the last of three", ["m1", "m2", "m3"], "m3", 0.5, 0)):
    mac = Mac([App(2, "Finder"), App(3, "Terminal")])
    on(mac)
    k = OnMac(mac)
    wins = [Win(40, name, minimized=True) for name in names]
    kept_on(mac, k, 40, "Preview", *wins)
    loop(mac, k, 30)
    mac.log.clear()
    one = wins[names.index(clicked)]
    one.asked["AXMinimized"] = (mac.t + way_back, False)
    if not in_front:
        mac.ws.front = 40
    back, theirs = turns(mac, k, 5, wins, [(in_front, lambda: setattr(mac.ws, "front", 40))] if in_front else [])
    asked, raised, made_main = told(mac, "AXMinimized"), told(mac, "AXRaise"), told(mac, "AXMain")
    where = {w.name: mac.where(w) for w in wins}
    late = theirs.get(clicked, 99) - max(back.get(clicked, 0), in_front)
    brought = raised == made_main == [clicked] if way_back < in_front else set(raised + made_main) <= {clicked}
    check(40 not in k.kept and mac.ws.front == 40 and not asked and brought and where[clicked] == "theirs" and late <= hsx.STRAYS_EVERY + hsx.LOOK_EVERY and list(where.values()).count("minimized") == len(wins) - 1, f"{how}: none asked back, the one macOS brings back on their screen {late} s after, the rest in the Dock: {k.kept}, {asked}, {raised}, {made_main}, {back}, {theirs}, {where}")

# Enio's own Bring is the bring command (the menu's Bring here and Bring all,
# the person's words), and nothing of macOS's is on its way back from the Dock
# then: an app whose every window is minimized has the first it lists asked
# back, moved to the person's screen, raised and made main, and the rest stay
# in the Dock. Left there, the app took the keyboard with nothing to type into.
for how, msg in (("Bring Preview", {"app": "Preview"}), ("Bring all", {"app": None})):
    mac = Mac([App(2, "Finder"), App(3, "Terminal")])
    on(mac)
    k = OnMac(mac)
    wins = [Win(40, "old1", minimized=True), Win(40, "old2", minimized=True)]
    kept_on(mac, k, 40, "Preview", *wins)
    loop(mac, k, 30)
    mac.log.clear()
    out = say(k, "bring", **msg)
    asked, raised, made_main = told(mac, "AXMinimized"), told(mac, "AXRaise"), told(mac, "AXMain")
    where = {w.name: mac.where(w) for w in wins}
    check(out == {"brought": ["Preview"]} and 40 not in k.kept and mac.ws.front == 40 and asked == ["old1"] and raised == made_main == ["old1"] and where == {"old1": "theirs", "old2": "minimized"}, f"Enio's own Bring, {how}, every window minimized: the first comes and is raised: {out}, {k.kept}, {asked}, {raised}, {made_main}, {where}")

# The session locking while a Bring waits ends the wait at the next turn of
# it, as being locked when it began does: nothing would be moved after it.
mac = Mac([App(2, "Finder"), App(3, "Terminal")])
on(mac)
k = OnMac(mac)
show = Win(50, "show", full=True, back=1.2)
kept_on(mac, k, 50, "Keynote", show)
loop(mac, k, 30)
spun = []
def spin_then_lock(seconds):
    spun.append(seconds)
    mac.spin(seconds)
    if len(spun) == 2:
        mac.is_locked = True
hsx.spin = spin_then_lock
start = mac.t
out = say(k, "bring", app="Keynote")
took = mac.t - start
hsx.spin = mac.spin
check(out == {"brought": ["Keynote"]} and took <= 0.25 and mac.where(show) == "full screen hidden", f"locked while a Bring waits: the wait ends: {out}, {took}, {mac.where(show)}")
mac.is_locked = False

# Command-Tab to a kept app whose one window is minimized: macOS brings none
# back, and the look asks none back. Every other row of this kind has two
# windows or more, and a fallback kept for an app with one passed them.
mac = Mac([App(2, "Finder"), App(3, "Terminal")])
on(mac)
k = OnMac(mac)
wins = [Win(40, "only", minimized=True)]
kept_on(mac, k, 40, "Preview", *wins)
loop(mac, k, 30)
mac.log.clear()
mac.ws.front = 40
loop(mac, k, 2)
asked, raised, made_main = told(mac, "AXMinimized"), told(mac, "AXRaise"), told(mac, "AXMain")
check(40 not in k.kept and mac.ws.front == 40 and not asked and not raised and not made_main and mac.where(wins[0]) == "minimized", f"Command-Tab, its one window minimized: none asked back, none raised: {k.kept}, {asked}, {raised}, {made_main}, {mac.where(wins[0])}")

# Windows macOS brings back together for an app the look let go (Option with
# Command-Tab, or two thumbnails one after the other) are each on the
# person's screen within a second and a quarter of being back: in seconds,
# not in the helper's own constants, because that is how long their keys
# can go to a window they cannot see, and a look for strays made slower, or
# one that moved a window of an app per pass, passed a bound read off them.
mac = Mac([App(2, "Finder"), App(3, "Terminal")])
on(mac)
k = OnMac(mac)
wins = [Win(40, "m1", minimized=True), Win(40, "m2", minimized=True), Win(40, "m3", minimized=True)]
kept_on(mac, k, 40, "Preview", *wins)
loop(mac, k, 30)
mac.log.clear()
for w in wins[:2]:
    w.asked["AXMinimized"] = (mac.t + 0.5, False)
mac.ws.front = 40
back, theirs = turns(mac, k, 5, wins)
late = max(theirs.get(w.name, 99) - back.get(w.name, 0) for w in wins[:2])
check(40 not in k.kept and late <= 1.25 and mac.where(wins[2]) == "minimized" and not told(mac, "AXMinimized"), f"two windows back from the Dock: both on their screen {late} s after: {back}, {theirs}, {[mac.where(w) for w in wins]}")
# The same, each landing just after a look for strays, the latest it can.
for way_back in (1.05, 0.55):
    mac = Mac([App(2, "Finder"), App(3, "Terminal")])
    on(mac)
    k = OnMac(mac)
    wins = [Win(40, "m1", minimized=True), Win(40, "m2", minimized=True)]
    kept_on(mac, k, 40, "Preview", *wins)
    loop(mac, k, 30)
    mac.log.clear()
    for w in wins:
        w.asked["AXMinimized"] = (mac.t + way_back, False)
    mac.ws.front = 40
    back, theirs = turns(mac, k, 5, wins)
    late = {w.name: round(theirs.get(w.name, 99) - back.get(w.name, 0), 3) for w in wins}
    check(40 not in k.kept and all(v <= 1.25 for v in late.values()), f"both back at once ({way_back} s), just after a look for strays: on their screen within 1.25 s: {late}, {back}, {theirs}")
hsx.AS, hsx.Quartz = types.SimpleNamespace(), types.SimpleNamespace()
hsx.time, hsx.spin, hsx.locked = time, lambda seconds: None, lambda: False

# A process number comes round again: a kept app that quit and a launch given
# its number are two apps, and nothing noted of the first, its windows among
# it, is read as the second's. Its first window starts its settling, and once
# that is over, the person's click brings it to them.
k = Splash(Workspace([App(2, "Finder"), App(3, "Terminal")], front=3))
ws = k.ws
say(k, "run-start", run=1, names=["Photoshop"], asked=[])
say(k, "step-start", run=1, opens=["Photoshop"])
launch(ws, 10, "Photoshop", front=False)
k.wins[10] = ["main"]
say(k, "step-end", run=1, hold=False)
say(k, "run-end", run=1)
k.look()
ws.apps = [a for a in ws.apps if a.pid != 10]
k.look()
k.prune(time.time() + hsx.GRACE + 1)
say(k, "run-start", run=2, names=["Photoshop"], asked=[])
say(k, "step-start", run=2, opens=["Photoshop"])
launch(ws, 10, "Photoshop", front=False)
say(k, "step-end", run=2, hold=False)
say(k, "run-end", run=2)
k.look()
k.grace_until = 0
later(k, hsx.SETTLE + 1)
ws.front = 10
k.look()
check(10 not in k.kept and ws.front == 10, f"its number come round again, a new app: {k.kept}, {ws.front}")

# A launch a run will keep can be in front before it is kept, and it is not
# where the person is: a menu-bar app opening its window comes forward before
# it has the Dock icon that gets it kept (Docker), and a launch can come
# forward between two steps, before any look. Once it is kept, the keyboard
# goes back to the person's app.
k, ws = fresh()
say(k, "run-start", run=1, names=["Docker"], asked=[])
say(k, "step-start", run=1, opens=["Docker"])
ws.apps.append(App(21, "Docker", policy=1))
ws.front = 21
k.look()
say(k, "step-end", run=1, hold=False)
say(k, "step-start", run=1, opens=[])
ws.apps[-1].policy = 0
k.look()
say(k, "step-end", run=1, hold=False)
check(k.kept == {21: "Docker"} and ws.front == 3, f"a menu-bar app's window, before its Dock icon: {k.kept}, {ws.front}")
say(k, "run-end", run=1)
k, ws = fresh()
say(k, "run-start", run=1, names=["Numbers"], asked=[])
say(k, "step-start", run=1, opens=["Numbers"])
say(k, "step-end", run=1, hold=False)
launch(ws, 10, "Numbers")
say(k, "step-start", run=1, opens=[])
k.look()
say(k, "step-end", run=1, hold=False)
check(k.kept == {10: "Numbers"} and ws.front == 3, f"in front between two steps, before a look: {k.kept}, {ws.front}")
say(k, "run-end", run=1)

# A launch the person asked to see is not one a run keeps: in front before a
# look, it is where they are, and the keyboard goes back to it.
k, ws = fresh()
say(k, "run-start", run=1, names=["Safari", "Numbers"], asked=["Safari"])
say(k, "step-start", run=1, opens=["Safari"])
say(k, "step-end", run=1, hold=False)
launch(ws, 10, "Safari")
say(k, "step-start", run=1, opens=["Numbers"])
launch(ws, 11, "Numbers")
say(k, "step-end", run=1, hold=False)
check(k.kept == {11: "Numbers"} and ws.front == 10, f"a launch they asked to see, in front before a look: {k.kept}, {ws.front}")
say(k, "run-end", run=1)

# An app the person starts a moment before a step begins, before any look, is
# no launch a run will keep when no run names it: in front, it is where they
# are, and the keyboard goes back to it.
k, ws = fresh()
k.look()
say(k, "run-start", run=1, names=["Numbers"], asked=[])
say(k, "step-start", run=1, opens=["Numbers"])
launch(ws, 10, "Numbers", front=False)
say(k, "step-end", run=1, hold=False)
launch(ws, 5, "Preview")
say(k, "step-start", run=1, opens=[])
ws.front = 10
say(k, "step-end", run=1, hold=False)
check(k.kept == {10: "Numbers"} and ws.front == 5, f"an app they started just before the step: {k.kept}, {ws.front}")
say(k, "run-end", run=1)

# Nor is a process that was running when the run began, under a name the run
# opens: Shortcuts' view service, asking the person something for a shortcut
# of theirs, is not the app and was never the person's app by its name. In
# front as a step begins, it is where they are.
k, ws = fresh()
ws.apps.append(App(50, "Shortcuts", policy=1, bundle="/System/Library/PrivateFrameworks/WorkflowKit.framework/XPCServices/ShortcutsViewService.xpc"))
say(k, "run-start", run=1, names=["Shortcuts", "Numbers"], asked=[])
ws.front = 50
say(k, "step-start", run=1, opens=["Numbers"])
launch(ws, 10, "Numbers")
say(k, "step-end", run=1, hold=False)
check(k.kept == {10: "Numbers"} and ws.front == 50, f"running when the run began, under a name it opens: {k.kept}, {ws.front}")
say(k, "run-end", run=1)

# Never to an app kept here, even one noted as where the person was: a
# process number comes round again. They moved to a menu-bar app's window
# while the step ran, it quit, and one of the step's launches was given its
# number.
k, ws = fresh()
say(k, "run-start", run=1, names=["Numbers", "Pages"], asked=[])
say(k, "step-start", run=1, opens=["Numbers", "Pages"])
ws.apps.append(App(16, "Raycast", policy=1))
ws.front = 16
k.look()
ws.apps = [a for a in ws.apps if a.pid != 16]
launch(ws, 16, "Numbers", front=False)
launch(ws, 12, "Pages")
say(k, "step-end", run=1, hold=False)
check(k.kept == {16: "Numbers", 12: "Pages"} and ws.front == 3, f"never to an app kept here: {k.kept}, {ws.front}")
say(k, "run-end", run=1)

# Just after a step, an app the run kept long ago that comes forward is the
# step's doing too (a script told it to), and the keyboard goes back.
k, ws = fresh()
say(k, "run-start", run=1, names=["Numbers"], asked=[])
say(k, "step-start", run=1, opens=["Numbers"])
launch(ws, 10, "Numbers", front=False)
say(k, "step-end", run=1, hold=False)
k.look()
later(k)
say(k, "step-start", run=1, opens=[])
say(k, "step-end", run=1, hold=False)
ws.front = 10
k.look()
check(10 in k.kept and ws.front == 3, f"the step's doing: {k.kept}, {ws.front}")
say(k, "run-end", run=1)

# The keyboard goes back to where the person is: they moved to another app
# while a long step ran, and that is where it goes, not where they were when
# it began. An app with no Dock icon counts: a menu-bar app's window.
k, ws = fresh()
say(k, "run-start", run=1, names=["Numbers"], asked=[])
say(k, "step-start", run=1, opens=["Numbers"])
ws.front = 2
k.look()
launch(ws, 10, "Numbers")
say(k, "step-end", run=1, hold=False)
check(ws.front == 2, f"to the app they moved to: {ws.front}")
say(k, "run-end", run=1)
k, ws = fresh()
ws.apps.append(App(16, "Raycast", policy=1))
ws.front = 16
k.look()
say(k, "run-start", run=1, names=["Numbers"], asked=[])
say(k, "step-start", run=1, opens=["Numbers"])
launch(ws, 10, "Numbers")
say(k, "step-end", run=1, hold=False)
check(ws.front == 16 and 10 in k.kept, f"to a menu-bar app's window: {ws.front}")
say(k, "run-end", run=1)

# They moved to another app a moment before the step began, before any look
# saw it: the keyboard goes back there.
k, ws = fresh()
k.look()
say(k, "run-start", run=1, names=["Numbers"], asked=[])
ws.front = 2
say(k, "step-start", run=1, opens=["Numbers"])
launch(ws, 10, "Numbers")
say(k, "step-end", run=1, hold=False)
check(ws.front == 2, f"to the app they had just moved to: {ws.front}")
say(k, "run-end", run=1)

# A kept app in front as a step begins is not where the person is: it
# brought itself forward and the next step began before a look. The keyboard
# goes back to theirs at that step's end.
k, ws = fresh()
say(k, "run-start", run=1, names=["Numbers"], asked=[])
say(k, "step-start", run=1, opens=["Numbers"])
launch(ws, 10, "Numbers")
say(k, "step-end", run=1, hold=False)
ws.front = 10
say(k, "step-start", run=1, opens=[])
say(k, "step-end", run=1, hold=False)
check(ws.front == 3, f"a kept app in front is not theirs: {ws.front}")
say(k, "run-end", run=1)

# They moved to another app while the step ran, and quit it: the keyboard
# goes back to where they were when the step began, not to the app gone.
k, ws = fresh()
ws.apps.append(App(5, "Preview"))
say(k, "run-start", run=1, names=["Numbers"], asked=[])
say(k, "step-start", run=1, opens=["Numbers"])
ws.front = 5
k.look()
ws.apps = [a for a in ws.apps if a.pid != 5]
launch(ws, 10, "Numbers")
say(k, "step-end", run=1, hold=False)
check(ws.front == 3, f"to where they were, the app they moved to gone: {ws.front}")
say(k, "run-end", run=1)

# Held for a later step, the person moved to another app meanwhile and quit
# it: the keyboard goes back to where they were when the held steps began.
k, ws = fresh()
ws.apps.append(App(5, "Preview"))
say(k, "run-start", run=1, names=["TextEdit"], asked=[])
say(k, "step-start", run=1, opens=["TextEdit"])
launch(ws, 11, "TextEdit")
say(k, "step-end", run=1, hold=True)
ws.front = 5
k.look()
say(k, "step-start", run=1, opens=[])
ws.apps = [a for a in ws.apps if a.pid != 5]
ws.front = 11
say(k, "step-end", run=1, hold=False)
check(ws.front == 3, f"to where the held steps began: {ws.front}")
say(k, "run-end", run=1)

# A menu-bar app of the person's is theirs by its name too: quit and opened
# again by a step, with a window and a Dock icon this time, it is not kept.
k, ws = fresh()
say(k, "run-start", run=1, names=["Bartender"], asked=[])
say(k, "step-start", run=1, opens=["Bartender"])
ws.apps = [a for a in ws.apps if a.pid != 4]
launch(ws, 40, "Bartender", front=False)
say(k, "step-end", run=1, hold=False)
k.look()
check(k.kept == {}, f"a menu-bar app of theirs, opened again: {k.kept}")
say(k, "run-end", run=1)

# Brought to the person while the run that kept it waits for its last
# launch, and quit and opened again by that launch: still theirs.
k, ws = fresh()
say(k, "run-start", run=1, names=["Numbers"], asked=[])
say(k, "step-start", run=1, opens=["Numbers"])
launch(ws, 10, "Numbers", front=False)
say(k, "step-end", run=1, hold=False)
say(k, "run-end", run=1)
check(1 in k.runs, "an ended run waits a moment for its last launch")
say(k, "bring", app="Numbers")
ws.apps = [a for a in ws.apps if a.pid != 10]
launch(ws, 11, "Numbers", front=False)
k.look()
check(k.kept == {}, f"brought, then opened again by the ended run: {k.kept}")

# On a Mac set to Japanese, Apple's apps call themselves テキストエディット,
# メモ and 計算機, and their bundles keep TextEdit, Notes and Calculator.
# Letters of any script are letters: asked for by either of its names, an
# app is brought alone. A name of symbols alone names no app by its squeeze,
# where it named every app whose own name was symbols alone (★ here):
# squeezed, each was the same nothing. As written, it is that app's name,
# which is what the agent sends back: ★ is brought by it, and by Stars.
for called, star in (("メモ", "★"), ("Notes", "Stars")):
    k, ws = fresh()
    say(k, "run-start", run=1, names=["TextEdit", "Notes", "Calculator", "Stars"], asked=[])
    say(k, "step-start", run=1, opens=["TextEdit", "Notes", "Calculator", "Stars"])
    launch(ws, 10, "テキストエディット", front=False, bundle="/System/Applications/TextEdit.app")
    launch(ws, 11, "メモ", front=False, bundle="/System/Applications/Notes.app")
    launch(ws, 12, "計算機", front=False, bundle="/System/Applications/Calculator.app")
    launch(ws, 13, "★", front=False, bundle="/Applications/Stars.app")
    say(k, "step-end", run=1, hold=False)
    check(say(k, "bring", app="!!") == {"brought": []} and len(k.kept) == 4, f"symbols alone bring nothing: {k.kept}")
    check(say(k, "bring", app=called) == {"brought": ["メモ"]} and sorted(k.kept) == [10, 12, 13], f"{called} brings メモ alone: {k.kept}")
    check(say(k, "bring", app=star) == {"brought": ["★"]} and sorted(k.kept) == [10, 12], f"{star} brings ★ alone: {k.kept}")
    say(k, "run-end", run=1)

# Not as written, a name is found by its squeeze, and letters of any script
# are kept in it: メモ said with a full stop after it is メモ, and only it.
k, ws = fresh()
say(k, "run-start", run=1, names=["Notes", "Calculator"], asked=[])
say(k, "step-start", run=1, opens=["Notes", "Calculator"])
launch(ws, 11, "メモ", front=False, bundle="/System/Applications/Notes.app")
launch(ws, 12, "計算機", front=False, bundle="/System/Applications/Calculator.app")
say(k, "step-end", run=1, hold=False)
check(say(k, "bring", app="メモ。") == {"brought": ["メモ"]} and sorted(k.kept) == [12], f"メモ。 brings メモ alone: {k.kept}")
say(k, "run-end", run=1)

# A name is squeezed as the agent squeezes it, NFKC and then lower case, so
# the two agree on when an app's bundle has another name: Straße's bundle is
# Strasse, which casefolded was the same name, left out of what is reported,
# and the agent could not find the app by it.
check([hsx.squeezed(n) for n in ("Straße", "ΟΔΟΣ", "Ｃｏｄｅ™", "my_app", "メモ")] == ["straße", "οδος", "codetm", "myapp", "メモ"], "squeezed as the agent squeezes")
k, ws = fresh()
events.clear()
say(k, "run-start", run=1, names=["Strasse"], asked=[])
say(k, "step-start", run=1, opens=["Strasse"])
launch(ws, 14, "Straße", front=False, bundle="/Applications/Strasse.app")
say(k, "step-end", run=1, hold=False)
said = [e for e in events if e.get("event") == "apps"]
check(said and said[-1]["apps"] == [{"pid": 14, "name": "Straße", "windows": 1, "full": "Strasse"}], f"Straße by both names: {said}")
check(say(k, "bring", app="Strasse") == {"brought": ["Straße"]}, "brought by its bundle's name")
say(k, "run-end", run=1)

# What is kept is reported by the name the app calls itself and, when it is
# another, the name its bundle has; and where the screen is, again when it
# moves. Asked for by either name, it is brought.
k, ws = fresh()
events.clear()
say(k, "run-start", run=1, names=["Visual Studio Code"], asked=[])
say(k, "step-start", run=1, opens=["Visual Studio Code"])
launch(ws, 10, "Code", front=False, bundle="/Applications/Visual Studio Code.app")
say(k, "step-end", run=1, hold=False)
said = [e for e in events if e.get("event") == "apps"]
check(said and said[-1]["apps"] == [{"pid": 10, "name": "Code", "windows": 1, "full": "Visual Studio Code"}], f"by both names: {said}")
check(said[-1].get("bounds") == [-1920.0, 0.0, 1920.0, 1200.0], f"and where: {said[-1]}")
k.screen.bounds = lambda: (2560, 0, 1920, 1200)
events.clear()
k.report()
check([e.get("bounds") for e in events] == [[2560.0, 0.0, 1920.0, 1200.0]], f"moved, said again: {events}")
check(say(k, "bring", app="Visual Studio Code") == {"brought": ["Code"]}, "brought by its bundle's name")
say(k, "run-end", run=1)

# A Mac that has no way to make the screen, or has changed how, fails the
# same way at every try, and says so; one that would not make it this time
# may at the next.
check(hsx.failure(hsx.NO_WAY) == {"event": "failed", "error": hsx.NO_WAY, "lasting": True}, "no way: lasting")
check(hsx.failure(hsx.CHANGED).get("lasting") is True, "changed: lasting")
check("lasting" not in hsx.failure("macOS would not make the hidden screen"), "would not: may work next time")

# An ended run lingers for its last launch, then goes, and with it what was
# running when the first run began.
k.prune(time.time() + hsx.GRACE + 1)
check(k.runs == {} and k.before is None, "let go")
print(f"ok {checks}")
`;

test("the helper's bookkeeping, against made-up apps", { skip: runtime ? false : "the runtime is not installed here", timeout: 30_000 }, () => {
  const file = join(scratch, "keeper_test.py");
  writeFileSync(file, KEEPER);
  const scripts = resolve(dirname(fileURLToPath(import.meta.url)), "..", "scripts");
  let out: string;
  try {
    out = execFileSync(join(runtime!, ".venv", "bin", "python"), [file, scripts], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string };
    assert.fail(`${e.stderr ?? ""}${e.stdout ?? ""}`);
  }
  // Every check ran: one that stopped running would change the count.
  assert.equal(out.trim(), "ok 190");
});

// The real helper: a display made, a window of the test's own opened during
// a run and found on it, brought back, and the display gone when let go.
// Then the keyboard held for a later step and given back after it, and the
// app asked for by a run of its open alone, brought back from there. It
// makes a display and brings a window to the front (the test's own, for a
// second or two), so it runs when asked for, and not while the screen is
// locked, where macOS moves nothing.
const real: string | false =
  process.platform !== "darwin"
    ? "macOS only"
    : !runtime
      ? "the runtime is not installed here"
      : process.env.ENIO_TEST_SCREEN !== "1"
        ? "makes a display and moves a window; ENIO_TEST_SCREEN=1 runs it"
        : execFileSync(join(runtime, ".venv", "bin", "python"), ["-c", "import Quartz; print(bool(Quartz.CGSessionCopyCurrentDictionary().get('CGSSessionScreenIsLocked')))"], { encoding: "utf8" }).trim() === "True"
          ? "the screen is locked, and macOS moves no window then"
          : false;

const WINDOW = String.raw`
import json, os, sys
from AppKit import NSApplication, NSWindow, NSMakeRect, NSBackingStoreBuffered, NSWindowStyleMaskTitled, NSApplicationActivationPolicyRegular
from Foundation import NSObject, NSTimer
from PyObjCTools import AppHelper

state_path, command_path = sys.argv[1], sys.argv[2]
app = NSApplication.sharedApplication()
app.setActivationPolicy_(NSApplicationActivationPolicyRegular)
win = NSWindow.alloc().initWithContentRect_styleMask_backing_defer_(NSMakeRect(200, 200, 400, 240), NSWindowStyleMaskTitled, NSBackingStoreBuffered, False)
win.setTitle_("Enio hidden screen test")
win.orderFrontRegardless()

class Tick(NSObject):
    def tick_(self, timer):
        if os.path.exists(command_path):
            os.remove(command_path)
            AppHelper.stopEventLoop()
            return
        screen = win.screen()
        f = win.frame()
        with open(state_path + ".tmp", "w") as out:
            json.dump({"pid": os.getpid(), "screen": str(screen.localizedName()) if screen else None,
                       "frame": [f.origin.x, f.origin.y, f.size.width, f.size.height], "active": bool(app.isActive())}, out)
        os.replace(state_path + ".tmp", state_path)

t = Tick.alloc().init()
NSTimer.scheduledTimerWithTimeInterval_target_selector_userInfo_repeats_(0.1, t, "tick:", None, True)
AppHelper.runEventLoop()
`;

// What a wait of the real test that ran out found, said with its failure.
// The owner's one failed run of its first part left "the window is on
// S34J55x" and nothing to tell apart the ways there: the app's windows
// never listed, listed and not moved, Accessibility refused, a display
// that mirrors another. Asked of macOS as the helper asks it, and only
// read: the grant, the lock, the app in front, the app's windows by
// Accessibility with the error it answers, the window server's own list,
// and the displays with what mirrors what.
const FOUND = String.raw`
import json, sys
import ApplicationServices as AS
import Quartz
from AppKit import NSScreen, NSWorkspace

pid = int(sys.argv[1])
out = {"trusted": bool(AS.AXIsProcessTrusted())}
front = NSWorkspace.sharedWorkspace().frontmostApplication()
out["front"] = str(front.localizedName()) if front is not None else None
session = Quartz.CGSessionCopyCurrentDictionary() or {}
out["locked"] = bool(session.get("CGSSessionScreenIsLocked"))
app = AS.AXUIElementCreateApplication(pid)
AS.AXUIElementSetMessagingTimeout(app, 1.0)
err, wins = AS.AXUIElementCopyAttributeValue(app, AS.kAXWindowsAttribute, None)
out["ax"] = {"error": err, "windows": []}
for win in wins or []:
    one = {}
    for key, attr, kind in (("at", AS.kAXPositionAttribute, AS.kAXValueCGPointType), ("size", AS.kAXSizeAttribute, AS.kAXValueCGSizeType)):
        e, value = AS.AXUIElementCopyAttributeValue(win, attr, None)
        if e != 0 or value is None:
            one[key] = "error %d" % e
            continue
        _, v = AS.AXValueGetValue(value, kind, None)
        one[key] = [round(v.x), round(v.y)] if key == "at" else [round(v.width), round(v.height)]
    e, can = AS.AXUIElementIsAttributeSettable(win, AS.kAXPositionAttribute, None)
    one["movable"] = bool(can) if e == 0 else "error %d" % e
    for key, attr in (("minimized", AS.kAXMinimizedAttribute), ("fullscreen", "AXFullScreen")):
        e, value = AS.AXUIElementCopyAttributeValue(win, attr, None)
        one[key] = bool(value) if e == 0 else "error %d" % e
    out["ax"]["windows"].append(one)
out["server"] = [
    {"at": [round(w["kCGWindowBounds"][k]) for k in ("X", "Y", "Width", "Height")], "layer": w.get("kCGWindowLayer"), "onscreen": bool(w.get("kCGWindowIsOnscreen"))}
    for w in Quartz.CGWindowListCopyWindowInfo(Quartz.kCGWindowListOptionAll, Quartz.kCGNullWindowID) or []
    if w.get("kCGWindowOwnerPID") == pid
]
names = {int(s.deviceDescription()["NSScreenNumber"]): str(s.localizedName()) for s in NSScreen.screens()}
_, ids, _ = Quartz.CGGetOnlineDisplayList(16, None, None)
out["displays"] = [
    {"id": d, "name": names.get(d), "at": [round(v) for v in (b.origin.x, b.origin.y, b.size.width, b.size.height)], "mirrors": Quartz.CGDisplayMirrorsDisplay(d), "main": bool(Quartz.CGDisplayIsMain(d))}
    for d in ids or []
    for b in [Quartz.CGDisplayBounds(d)]
]
print(json.dumps(out))
`;

test("the real helper keeps a window a run opened, and brings it back", { skip: real, timeout: 120_000 }, async () => {
  await hs.stopHiddenScreen();
  hs.useScreenHelper(null);
  const python = join(runtime!, ".venv", "bin", "python");
  const name = `EnioScreenTest${process.pid}`;
  const dir = join(scratch, "real");
  const app = join(dir, `${name}.app`);
  const statePath = join(dir, "state.json");
  const commandPath = join(dir, "command");
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(dir, "window.py"), WINDOW);
  writeFileSync(
    join(app, "Contents", "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n<key>CFBundleName</key><string>${name}</string>\n` +
      `<key>CFBundleIdentifier</key><string>dev.enio.test.screen-${process.pid}</string>\n<key>CFBundleExecutable</key><string>run</string>\n` +
      `<key>CFBundlePackageType</key><string>APPL</string>\n</dict></plist>\n`,
  );
  const quoted = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
  writeFileSync(join(app, "Contents", "MacOS", "run"), `#!/bin/sh\nexec ${[python, join(dir, "window.py"), statePath, commandPath].map(quoted).join(" ")}\n`);
  chmodSync(join(app, "Contents", "MacOS", "run"), 0o755);
  const seen = () => {
    try {
      return JSON.parse(readFileSync(statePath, "utf8")) as { pid: number; screen: string | null; active: boolean };
    } catch {
      return null;
    }
  };
  const gone = (pid: number) => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  };
  /** What the agent holds and what macOS answers, for a failure's words. */
  const found = () => {
    const lines = [`the agent: ${JSON.stringify(hs.screenState())}`];
    const pid = seen()?.pid;
    if (!pid) return [...lines, "the test's app wrote no state"].join("\n");
    try {
      lines.push(`macOS: ${execFileSync(python, ["-c", FOUND, String(pid)], { encoding: "utf8", timeout: 15_000, stdio: ["ignore", "pipe", "pipe"] }).trim()}`);
    } catch (err) {
      // The end of what it wrote, where the reason is: the message opens
      // with the whole script.
      const e = err as { stderr?: string; message: string };
      lines.push(`macOS could not be asked: ${(e.stderr?.trim() || e.message).slice(-400)}`);
    }
    return lines.join("\n");
  };
  const must = (ok: boolean, what: string) => {
    if (!ok) assert.fail(`${what}\n${found()}`);
  };
  /** The test's window on the hidden screen, or on one of the person's. */
  const windowIs = async (where: "hidden" | "theirs", when: string) => {
    const there = () => (where === "hidden" ? seen()?.screen === "Enio hidden screen" : Boolean(seen()?.screen) && seen()?.screen !== "Enio hidden screen");
    must(await until(there, 10_000), `${when}: the window is on ${seen()?.screen}`);
  };
  /** The test's app quits, and leaves nothing for the next one to read. */
  const quit = async () => {
    const pid = seen()?.pid;
    writeFileSync(commandPath, "quit");
    if (pid) assert.ok(await until(() => gone(pid), 10_000), "the test's app quit");
    rmSync(statePath, { force: true });
    rmSync(commandPath, { force: true });
  };

  try {
    const state = await hs.setScreenWhere("hidden");
    assert.equal(state.status, "on", state.reason ?? "");
    const opens = { script: `do shell script "open -g -a " & quoted form of "${app}"` };
    const uses = { script: `tell application "System Events" to tell process "${name}" to get name` };
    const screen = await hs.beginScreenRun([opens, uses], "make me something");
    await screen.beforeStep(opens);
    execFileSync("/usr/bin/open", ["-g", "-n", app]);
    await screen.afterStep();
    await screen.end();
    await windowIs("hidden", "opened behind by a run");
    assert.deepEqual(hs.screenState().apps.map((a) => a.name), [name]);
    assert.deepEqual(await hs.bringHere(name), { brought: [name] });
    await windowIs("theirs", "brought back");
    assert.deepEqual(hs.screenState().apps, []);
    await quit();

    // Opened in front by a step a later step relies on: the keyboard stays
    // with it between the two, out of sight, and goes back after the last.
    const front = { script: `do shell script "open -a " & quoted form of "${app}"` };
    // Read for the hold and never run.
    const types = { script: 'tell application "System Events" to keystroke "x"' };
    const held = await hs.beginScreenRun([front, types], "make me something");
    await held.beforeStep(front);
    execFileSync("/usr/bin/open", ["-n", app]);
    await held.afterStep();
    await windowIs("hidden", "opened in front by a step a later step relies on");
    await sleep(1_000);
    must(seen()?.active === true, "the keyboard is held for the step that types");
    await held.beforeStep(types);
    await held.afterStep();
    must(await until(() => seen()?.active === false, 5_000), "and given back after it");
    await held.end();
    assert.deepEqual(hs.screenState().apps.map((a) => a.name), [name]);

    // Asked for now (a run of its open alone, as open_app runs one): back
    // on the person's screen from the hidden one, and theirs.
    const reopen = { script: `do shell script "open -a " & quoted form of "${app}"` };
    await hs.onScreen([reopen], null, async (screen) => {
      await screen.beforeStep(reopen);
      execFileSync("/usr/bin/open", ["-a", app]);
      await screen.afterStep();
    });
    await windowIs("theirs", "asked for");
    assert.deepEqual(hs.screenState().apps, []);
  } finally {
    writeFileSync(commandPath, "quit");
    await hs.setScreenWhere("mine");
  }
  assert.equal(hs.screenState().status, "off");
});
