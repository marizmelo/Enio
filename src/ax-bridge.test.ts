import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

// The accessibility bridge (scripts/ax_bridge.py), run as an installed Enio
// runs it. Every suite redirects the data folder, and config.runtimeDir
// follows it, so with no ENIO_DIR a suite never finds the bridge's
// interpreter: these tests sat in ax.test.ts behind "no bridge here, so
// return", and under `npm test` each passed in a tenth of a millisecond
// having run nothing. This file points ENIO_DIR at the runtime itself, and
// ax.test.ts points it at an empty folder, which is what lets that file hold
// what a plan compiles to without the bridge. With no runtime installed the
// tests here are skipped, and say why.
const runtime = [process.env.ENIO_DIR, join(homedir(), ".enio", "runtime")]
  .filter((dir): dir is string => Boolean(dir))
  .find((dir) => existsSync(join(dir, ".venv", "bin", "python")));
const scratch = mkdtempSync(join(tmpdir(), "enio-ax-bridge-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_DIR = runtime ?? join(scratch, "runtime");
// Nothing here is meant to run AppleScript: a stand-in comes first on PATH.
mkdirSync(join(scratch, "bin"), { recursive: true });
writeFileSync(join(scratch, "bin", "osascript"), "#!/bin/sh\necho 'stand-in osascript'\n");
chmodSync(join(scratch, "bin", "osascript"), 0o755);
process.env.PATH = `${join(scratch, "bin")}:${process.env.PATH ?? ""}`;
after(() => rmSync(scratch, { recursive: true, force: true }));

const ax = await import("./tools/ax.js");
const { takesKeyboard } = await import("./plan-front.js");

const ready = process.platform === "darwin" && (await ax.probeAxBridge());
const notReady: string | false = process.platform !== "darwin" ? "macOS only" : ready ? false : "the bridge is not installed here";
const python = ax.axBridgePython();
// Reading another app's window needs Accessibility, which the machine
// running the suite may not have given the bridge's interpreter.
const noAccess: string | false =
  notReady ||
  (execFileSync(python, ["-c", "import ApplicationServices as AS; print(AS.AXIsProcessTrusted())"], { encoding: "utf8" }).trim() === "True"
    ? false
    : "the bridge's interpreter has no Accessibility permission here");

type Answer = { ok: boolean; error?: string; note?: string; pressed?: string; verified?: boolean; locked?: boolean };
const bridge = (...args: string[]): Answer => {
  try {
    return JSON.parse(execFileSync(python, [ax.axBridgePath(), ...args], { encoding: "utf8", timeout: 30_000 }));
  } catch (err) {
    // A refusal exits 1 with its JSON on stdout, which is what the agent reads.
    return JSON.parse((err as { stdout?: string }).stdout || '{"ok": false}');
  }
};

// While the session is locked macOS takes no text through AX: the test's
// own field answered "does not accept text this way" in two runs of two
// locked and took it at once unlocked (16 December 2026). That is the lock
// and not the bridge, so typing is skipped then, and says why.
const typingRefused: string | false =
  noAccess || (bridge("locked").locked === true ? "the screen is locked, and macOS takes no typing then" : false);

describe("what a plan step compiles to with the bridge", () => {
  test("a click is a press by name, in a script the sheet shows", { skip: notReady }, () => {
    const out = ax.compileAction("click", "Calculator", "Delete");
    assert.ok(out.ok);
    // Still a script, so the approval sheet keeps its meaning: the text
    // shown is the text that runs.
    assert.match(out.script, /do shell script/);
    assert.match(out.script, /ax_bridge\.py/);
    assert.match(out.script, /" press "/);
    assert.equal(takesKeyboard({ script: out.script }), null);
  });

  test("a control name cannot become a second shell command", { skip: notReady }, () => {
    // The name reaches a shell here, which the AppleScript path never did.
    // `quoted form of` is what keeps it one argument; this is the test that
    // fails loudly if that is ever dropped.
    const out = ax.compileAction("click", "Calculator", '"; touch /tmp/enio-pwned; echo "');
    assert.ok(out.ok);
    assert.match(out.script, /quoted form of/);
    // Every interpolated value sits inside an AppleScript literal that is then
    // shell-quoted -- never bare in the command string.
    assert.doesNotMatch(out.script, /do shell script "[^"]*touch/);
  });

  test("typing is settext, which takes no keyboard", { skip: notReady }, () => {
    const out = ax.compileAction("type", "Notes", "hello there");
    assert.ok(out.ok);
    // Bridge typing: no focus steal, and the bridge refuses password
    // fields by role — neither of which keystroke could offer.
    assert.match(out.script, /" settext "/);
    assert.match(out.script, /quoted form of/);
    assert.equal(takesKeyboard({ script: out.script }), null);
    // The text reaches a shell; it must never be bare in the command.
    const sneaky = ax.compileAction("type", "Notes", '"; touch /tmp/enio-pwned; "');
    assert.ok(sneaky.ok);
    assert.doesNotMatch(sneaky.script, /do shell script "[^"]*touch/);
  });

  test("a menu step is the bridge's menu command, and the card says it takes the keyboard", { skip: notReady }, () => {
    const out = ax.compileAction("menu", "Notes", "File > New Note");
    assert.ok(out.ok);
    // One quoted word for the shell, and no System Events: the bridge
    // brings the app forward itself (ax_bridge.py, do_menu), and the card
    // reads that off the step as it reads `set frontmost` (plan-front.ts).
    assert.match(out.script, /" menu "/);
    assert.match(out.script, /quoted form of "File > New Note"/);
    assert.doesNotMatch(out.script, /frontmost|System Events/);
    assert.equal(takesKeyboard({ script: out.script }), "front");
    const sneaky = ax.compileAction("menu", "Notes", 'File > "; touch /tmp/enio-pwned; "');
    assert.ok(sneaky.ok);
    assert.doesNotMatch(sneaky.script, /do shell script "[^"]*touch/);
  });
});

describe("the bridge answers in JSON, whatever happens", () => {
  // A failure is a result, because every caller has a fallback to choose.
  test("an app that is not running", { skip: notReady }, async () => {
    for (const args of [
      ["tree", "NoSuchApplication9917"],
      ["settext", "NoSuchApplication9917", "hi"],
      ["menu", "NoSuchApplication9917", "File > Save"],
    ]) {
      const out = await ax.axBridge(args);
      assert.equal(out.ok, false, args.join(" "));
      assert.match(String(out.error), /not running/, args.join(" "));
    }
  });

  test("a menu command with no menu in it", { skip: notReady }, async () => {
    // Refused before the app is looked at, so before anything can move.
    const out = await ax.axBridge(["menu", "Finder", "Save"]);
    assert.equal(out.ok, false);
    assert.match(String(out.error), /File > Save/);
  });
});

type Own<S> = {
  name: string;
  /** What the window holds once `done` says so, or after `ms` whatever it holds. */
  read(done: (s: S) => boolean, ms?: number): Promise<S>;
  /** One word for the window to act on. */
  tell(word: string): void;
  close(): Promise<void>;
};

const quoted = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/**
 * A window of the test's own, written to the scratch folder and launched as
 * an app through LaunchServices, behind (open -g), with no Dock icon
 * (LSUIElement), under a name nothing else has: the bridge finds an app by
 * its name, and nothing else on the machine is touched. The script writes
 * what it holds to a file ten times a second and takes one word at a time
 * from another, "quit" among them.
 */
async function ownApp<S extends { pid: number }>(kind: string, script: string): Promise<Own<S>> {
  const name = `Enio${kind}Test${process.pid}`;
  const dir = join(scratch, kind.toLowerCase());
  const app = join(dir, `${name}.app`);
  const statePath = join(dir, "state.json");
  const commandPath = join(dir, "command");
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(dir, "window.py"), script);
  writeFileSync(
    join(app, "Contents", "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n` +
      `<key>CFBundleName</key><string>${name}</string>\n` +
      `<key>CFBundleIdentifier</key><string>dev.enio.test.${kind.toLowerCase()}-${process.pid}</string>\n` +
      `<key>CFBundleExecutable</key><string>run</string>\n` +
      `<key>CFBundlePackageType</key><string>APPL</string>\n` +
      `<key>LSUIElement</key><true/>\n</dict></plist>\n`,
  );
  const run = join(app, "Contents", "MacOS", "run");
  writeFileSync(run, `#!/bin/sh\nexec ${[python, join(dir, "window.py"), statePath, commandPath].map(quoted).join(" ")}\n`);
  chmodSync(run, 0o755);

  const seen = (): S | null => {
    try {
      return JSON.parse(readFileSync(statePath, "utf8")) as S;
    } catch {
      return null;
    }
  };
  const read = async (done: (s: S) => boolean, ms = 3_000): Promise<S> => {
    const end = Date.now() + ms;
    for (;;) {
      const s = seen();
      if (s && (done(s) || Date.now() > end)) return s;
      if (!s && Date.now() > end + 12_000) assert.fail("the test's window never started");
      await sleep(50);
    }
  };

  execFileSync("/usr/bin/open", ["-g", "-n", app]);
  const { pid } = await read(() => true);
  return {
    name,
    read,
    tell: (word) => writeFileSync(commandPath, word),
    async close() {
      writeFileSync(commandPath, "quit");
      let gone = false;
      for (let i = 0; i < 40 && !gone; i++) {
        try {
          process.kill(pid, 0);
          await sleep(50);
        } catch {
          gone = true;
        }
      }
      if (!gone) process.kill(pid, "SIGTERM");
      try {
        execFileSync(
          "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
          ["-u", app],
        );
      } catch {
        // A registration left behind names a folder that is about to be gone.
      }
    },
  };
}

  // A window of the test's own, with one of each kind of field, written to
  // the scratch folder and launched as an app. Never a document of anybody's,
  // because what is under test is what typing does to one: with no field
  // named, a type step types into whatever the app has focused, and in an
  // app a plan opened behind the person's windows that can be theirs.
const TYPING_WINDOW = String.raw`
import json, os, sys
import objc
from AppKit import (NSApplication, NSWindow, NSTextView, NSTextField, NSSearchField,
    NSSecureTextField, NSScrollView, NSView, NSMakeRect, NSBackingStoreBuffered,
    NSWindowStyleMaskTitled)
from Foundation import NSObject, NSTimer
from PyObjCTools import AppHelper

state_path, command_path = sys.argv[1], sys.argv[2]
app = NSApplication.sharedApplication()
win = NSWindow.alloc().initWithContentRect_styleMask_backing_defer_(
    NSMakeRect(80, 80, 420, 300), NSWindowStyleMaskTitled, NSBackingStoreBuffered, False)
win.setTitle_("Enio typing test")
# On screen, which is where the accessibility tree is, and seen by nobody.
win.setAlphaValue_(0.0)
win.setIgnoresMouseEvents_(True)
content = win.contentView()

scroll = NSScrollView.alloc().initWithFrame_(NSMakeRect(10, 150, 400, 140))
body = NSTextView.alloc().initWithFrame_(NSMakeRect(0, 0, 400, 140))
body.setString_("Hello world\nSecond line stays.")
body.setAccessibilityLabel_("Test body")
scroll.setDocumentView_(body)
content.addSubview_(scroll)

def field(cls, y, text, label):
    f = cls.alloc().initWithFrame_(NSMakeRect(10, y, 200, 24))
    f.setStringValue_(text)
    f.setAccessibilityLabel_(label)
    content.addSubview_(f)
    return f

line = field(NSTextField, 110, "old line", "Test line")
search = field(NSSearchField, 70, "old query", "Test search")
secret = field(NSSecureTextField, 30, "", "Test password")

class Plain(NSView):
    # A text area that takes a whole value and no text at a cursor.
    def isAccessibilityElement(self):
        return True
    def accessibilityRole(self):
        return "AXTextArea"
    def accessibilityLabel(self):
        return "Test plain"
    def accessibilityValue(self):
        return self.text
    def setAccessibilityValue_(self, value):
        self.text = value
    def isAccessibilitySelectorAllowed_(self, selector):
        name = selector.decode() if isinstance(selector, bytes) else str(selector)
        if name in ("setAccessibilitySelectedText:", "setAccessibilitySelectedTextRange:"):
            return False
        return objc.super(Plain, self).isAccessibilitySelectorAllowed_(selector)

plain = Plain.alloc().initWithFrame_(NSMakeRect(220, 70, 190, 60))
plain.text = "a note of theirs\nsecond line"
content.addSubview_(plain)

win.makeKeyAndOrderFront_(None)
win.makeFirstResponder_(body)
body.setSelectedRange_((5, 0))
seen = {"focused": "body", "became_active": False}

class Window(NSObject):
    def applicationDidBecomeActive_(self, note):
        seen["became_active"] = True
    def tick_(self, timer):
        if os.path.exists(command_path):
            what = open(command_path).read().strip()
            os.remove(command_path)
            if what == "quit":
                AppHelper.stopEventLoop()
                return
            if what == "search":
                win.makeFirstResponder_(search)
                win.fieldEditor_forObject_(True, search).setSelectedRange_((len(search.stringValue()), 0))
                seen["focused"] = "search"
        state = dict(seen, pid=os.getpid(), active=bool(app.isActive()), body=body.string(),
            line=line.stringValue(), search=search.stringValue(), secret=secret.stringValue(),
            plain=plain.text)
        with open(state_path + ".tmp", "w") as f:
            f.write(json.dumps(state))
        os.replace(state_path + ".tmp", state_path)
    def quit_(self, timer):
        AppHelper.stopEventLoop()

window = Window.alloc().init()
app.setDelegate_(window)
NSTimer.scheduledTimerWithTimeInterval_target_selector_userInfo_repeats_(0.1, window, b"tick:", None, True)
NSTimer.scheduledTimerWithTimeInterval_target_selector_userInfo_repeats_(60.0, window, b"quit:", None, False)
AppHelper.runEventLoop()
`;

type TypingSeen = {
  pid: number;
  focused: string;
  active: boolean;
  became_active: boolean;
  body: string;
  line: string;
  search: string;
  secret: string;
  plain: string;
};

describe("typing, in a window of the test's own", () => {
  test("typing goes in at the cursor and leaves the rest, in a window of the test's own, behind", { skip: typingRefused, timeout: 90_000 }, async () => {
    const own = await ownApp<TypingSeen>("Typing", TYPING_WINDOW);
    const name = own.name;
    try {
      // Where the cursor is, as a keyboard would: what was before and
      // after it stays.
      const typed = bridge("settext", name, ", there");
      assert.equal(typed.ok, true, typed.error);
      assert.equal(typed.note, undefined);
      const typedIn = await own.read((s) => s.body !== "Hello world\nSecond line stays.");
      assert.equal(typedIn.body, "Hello, there world\nSecond line stays.");

      // A text area that takes no text at a cursor would lose what it
      // holds to a whole value: refused, and left as it was.
      const plain = bridge("settext", name, "milk", "--field", "Test plain");
      assert.equal(plain.ok, false);
      assert.match(String(plain.error), /would replace what it holds/);
      const secret = bridge("settext", name, "hunter2", "--field", "Test password");
      assert.equal(secret.ok, false);
      assert.match(String(secret.error), /password field/);

      // A one-line field nobody is editing has no cursor: its line is
      // replaced, and the answer says so.
      const line = bridge("settext", name, "new line", "--field", "Test line");
      assert.equal(line.ok, true, line.error);
      assert.match(String(line.note), /replaced/);
      assert.equal((await own.read((s) => s.line !== "old line")).line, "new line");

      // A search box holds a query, and the next search replaces it: typed
      // after it, "eggs" would have searched for "old queryeggs". It goes
      // in at the cursor all the same (no note), over what the box held.
      own.tell("search");
      await own.read((s) => s.focused === "search");
      const searched = bridge("settext", name, "eggs");
      assert.equal(searched.ok, true, searched.error);
      assert.equal(searched.note, undefined);
      const last = await own.read((s) => s.search !== "old query");
      assert.equal(last.search, "eggs");

      assert.equal(last.plain, "a note of theirs\nsecond line");
      assert.equal(last.secret, "");
      assert.equal(last.body, "Hello, there world\nSecond line stays.");
      // And none of it brought the app forward.
      assert.equal(last.became_active, false);
      assert.equal(last.active, false);
    } finally {
      await own.close();
    }
  });
});

// A window with a menu bar of its own: a command for the app itself, one
// that reaches its target only through the window in front (as Close and
// Save do), and one that is always turned off.
const MENU_WINDOW = String.raw`
import json, os, sys
from AppKit import (NSApplication, NSWindow, NSMenu, NSMenuItem, NSMakeRect,
    NSBackingStoreBuffered, NSWindowStyleMaskTitled)
from Foundation import NSObject, NSTimer
from PyObjCTools import AppHelper

state_path, command_path = sys.argv[1], sys.argv[2]
app = NSApplication.sharedApplication()
seen = {"app_command": 0, "window_command": 0, "off_command": 0, "became_active": False}

class Delegate(NSObject):
    def appCommand_(self, sender):
        seen["app_command"] += 1
    def offCommand_(self, sender):
        seen["off_command"] += 1
    def validateMenuItem_(self, item):
        return item.action() != "offCommand:"
    def applicationDidBecomeActive_(self, note):
        seen["became_active"] = True
    def tick_(self, timer):
        if os.path.exists(command_path):
            what = open(command_path).read().strip()
            os.remove(command_path)
            if what == "quit":
                AppHelper.stopEventLoop()
                return
        state = dict(seen, pid=os.getpid(), active=bool(app.isActive()))
        with open(state_path + ".tmp", "w") as f:
            f.write(json.dumps(state))
        os.replace(state_path + ".tmp", state_path)
    def quit_(self, timer):
        AppHelper.stopEventLoop()

class WindowDelegate(NSObject):
    # Reached only through the key window, which an app behind has none of.
    def windowCommand_(self, sender):
        seen["window_command"] += 1

def item(title, action, target):
    made = NSMenuItem.alloc().initWithTitle_action_keyEquivalent_(title, action, "")
    made.setTarget_(target)
    return made

delegate = Delegate.alloc().init()
app.setDelegate_(delegate)
bar = NSMenu.alloc().initWithTitle_("")
for title, items in (
    ("App", [item("Quit", "terminate:", None)]),
    ("Probe", [item("App Command", "appCommand:", delegate),
               item("Window Command", "windowCommand:", None),
               item("Always Off", "offCommand:", delegate)]),
):
    holder = NSMenuItem.alloc().init()
    menu = NSMenu.alloc().initWithTitle_(title)
    for it in items:
        menu.addItem_(it)
    holder.setSubmenu_(menu)
    bar.addItem_(holder)
app.setMainMenu_(bar)

win = NSWindow.alloc().initWithContentRect_styleMask_backing_defer_(
    NSMakeRect(80, 80, 300, 200), NSWindowStyleMaskTitled, NSBackingStoreBuffered, False)
win.setTitle_("Enio menu test")
# On screen, which is where the accessibility tree is, and seen by nobody.
win.setAlphaValue_(0.0)
win.setIgnoresMouseEvents_(True)
window_delegate = WindowDelegate.alloc().init()
win.setDelegate_(window_delegate)
win.makeKeyAndOrderFront_(None)

NSTimer.scheduledTimerWithTimeInterval_target_selector_userInfo_repeats_(0.1, delegate, b"tick:", None, True)
NSTimer.scheduledTimerWithTimeInterval_target_selector_userInfo_repeats_(60.0, delegate, b"quit:", None, False)
AppHelper.runEventLoop()
`;

type MenuSeen = {
  pid: number;
  active: boolean;
  became_active: boolean;
  app_command: number;
  window_command: number;
  off_command: number;
};

/** The app the keyboard is with, by process id, read in a process of its own. */
const frontPid = (): number =>
  Number(
    execFileSync(python, ["-c", "from AppKit import NSWorkspace; print(NSWorkspace.sharedWorkspace().frontmostApplication().processIdentifier())"], {
      encoding: "utf8",
    }).trim(),
  );
/** Give the keyboard to that app, the way the bridge does. */
const giveFront = (pid: number): void => {
  execFileSync(python, [
    "-c",
    `import ApplicationServices as AS; AS.AXUIElementSetAttributeValue(AS.AXUIElementCreateApplication(${pid}), AS.kAXFrontmostAttribute, True)`,
  ]);
};
const until = async (done: () => boolean, ms = 3_000): Promise<boolean> => {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) return false;
    await sleep(50);
  }
  return true;
};

describe("a menu command, in a window of the test's own", () => {
  test("one the app does not have is refused before anything moves", { skip: noAccess, timeout: 60_000 }, async () => {
    const own = await ownApp<MenuSeen>("Menu", MENU_WINDOW);
    try {
      const missing = bridge("menu", own.name, "Probe > Not There");
      assert.equal(missing.ok, false);
      assert.match(String(missing.error), /no "Not There" in the Probe menu/);
      assert.match(String(bridge("menu", own.name, "Nowhere > Command").error), /no menu called "Nowhere"/);
      // The Apple menu is the system's, first in every app's menu bar, and
      // where Shut Down lives: passed over, so it is never there to press.
      assert.match(String(bridge("menu", own.name, "Apple > About This Mac").error), /no menu called "Apple"/);
      const last = await own.read(() => false, 300);
      assert.equal(last.became_active, false, "nothing brought the app forward");
      assert.deepEqual([last.app_command, last.window_command, last.off_command], [0, 0, 0]);
    } finally {
      await own.close();
    }
  });

  // This one moves the keyboard: it brings the test's window to the front,
  // which takes the keyboard from whatever is being typed into, and puts it
  // back after. So it runs when asked for, not in every `npm test`.
  const moves: string | false = noAccess || (process.env.ENIO_TEST_FRONT === "1" ? false : "brings a window to the front; ENIO_TEST_FRONT=1 runs it");
  test("it brings the app forward and runs, and one turned off gives the keyboard back", { skip: moves, timeout: 60_000 }, async () => {
    const before = frontPid();
    const own = await ownApp<MenuSeen>("Menu", MENU_WINDOW);
    try {
      // A command on the window in front does nothing while its app is
      // behind, and AX answers that it was done. Brought forward, it runs.
      const ran = bridge("menu", own.name, "Probe > Window Command");
      assert.equal(ran.ok, true, ran.error);
      const after = await own.read((s) => s.window_command === 1);
      assert.equal(after.window_command, 1);
      assert.equal(after.active, true);

      giveFront(before);
      await own.read((s) => !s.active);
      const its = bridge("menu", own.name, "Probe > App Command");
      assert.equal(its.ok, true, its.error);
      assert.equal((await own.read((s) => s.app_command === 1)).app_command, 1);

      // Turned off in front as well: nothing ran, so the keyboard goes back
      // to the app that had it.
      giveFront(before);
      await own.read((s) => !s.active);
      const off = bridge("menu", own.name, "Probe > Always Off");
      assert.equal(off.ok, false);
      assert.match(String(off.error), /"Probe > Always Off" is turned off/);
      assert.ok(await until(() => frontPid() === before), "the keyboard went back");
      assert.equal((await own.read(() => false, 300)).off_command, 0);
    } finally {
      giveFront(before);
      await own.close();
    }
  });
});
