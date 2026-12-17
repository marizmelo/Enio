import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * What the model is told when it asked for the window in front and the
 * whole screen was taken instead.
 *
 * With every window there was on Enio's hidden screen, the bridge took the
 * person's whole screen and the model was told the window's bounds were
 * unreadable, which sends it after a fault that is not there. The bridge
 * says why it took the whole screen, and the note says that. The bridge's
 * own reading of the windows is held in hidden-screen.test.ts; this holds
 * what the tool makes of its answer, with the bridge stood in, and that the
 * bridge puts the reason in its answer, with macOS stood in.
 */
// The installed runtime's interpreter, found before this suite points
// ENIO_DIR at a stand-in: the real bridge is run under it below.
const runtime = [process.env.ENIO_DIR, join(homedir(), ".enio", "runtime")]
  .filter((dir): dir is string => Boolean(dir))
  .map((dir) => join(dir, ".venv", "bin", "python"))
  .find((bin) => existsSync(bin));
const scratch = mkdtempSync(join(tmpdir(), "enio-screenshot-note-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_DIR = join(scratch, "runtime");
process.env.ENIO_DESKTOP = "1";
process.env.ENIO_VISION_MODE = "off";
for (const dir of ["data", "ws", "machine", "runtime/.venv/bin"]) mkdirSync(join(scratch, dir), { recursive: true });

// The bridge's interpreter, stood in: never locked, and a capture that
// writes a picture and answers with the reason it was told to give.
const why = join(scratch, "why");
const python = join(scratch, "runtime", ".venv", "bin", "python");
writeFileSync(
  python,
  [
    "#!/bin/sh",
    'case "$2" in',
    '  locked) echo \'{"ok": true, "locked": false}\' ;;',
    '  capture) printf "png" > "$3"; echo "{\\"ok\\": true, \\"window\\": false, \\"why\\": \\"$(cat ' + why + ')\\", \\"left_out\\": [\\"Enio\\"]}" ;;',
    '  *) echo \'{"ok": false, "error": "not stood in"}\' ;;',
    "esac",
  ].join("\n"),
);
chmodSync(python, 0o755);

const { buildDesktopTools } = await import("./tools/desktop.js");
const { closeDb } = await import("./memory/db.js");
after(() => {
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

const darwin = process.platform === "darwin" ? false : "the bridge is macOS's";

test("every window there was on the hidden screen: the note says so, not that the bounds were unreadable", { skip: darwin }, async () => {
  const tool = buildDesktopTools().find((t) => t.name === "take_screenshot");
  assert.ok(tool, "the screenshot tool is offered with desktop control on");
  const take = async (reason: string) => {
    writeFileSync(why, reason);
    const out = (await tool.run({ window: true })) as { text: string } | string;
    return typeof out === "string" ? out : out.text;
  };
  const hidden = await take("hidden");
  assert.match(hidden, /the window in front is on Enio's hidden screen, which the person cannot see/);
  assert.doesNotMatch(hidden, /bounds were unreadable/);
  const unreadable = await take("unreadable");
  assert.match(unreadable, /the frontmost window's bounds were unreadable/);
  assert.doesNotMatch(unreadable, /hidden screen/);
});

// macOS, stood in for the bridge: a window server with made-up windows and
// displays, and a ScreenCaptureKit that writes down what it was asked to
// capture. Nothing here asks the real ones anything.
const FAKES: Record<string, string> = {
  "ApplicationServices.py": "def __getattr__(name):\n    if name.startswith('k'):\n        return name\n    raise AttributeError(name)\n",
  "AppKit.py": "class NSWorkspace:\n    pass\n",
  "Quartz.py": [
    "kCGWindowListOptionOnScreenOnly = 1",
    "kCGWindowListExcludeDesktopElements = 16",
    "kCGNullWindowID = 0",
    "STATE = {'listed': [], 'displays': [], 'main': 1}",
    "class _P:",
    "    def __init__(self, x, y): self.x, self.y = x, y",
    "class _S:",
    "    def __init__(self, w, h): self.width, self.height = w, h",
    "class _R:",
    "    def __init__(self, x, y, w, h): self.origin, self.size = _P(x, y), _S(w, h)",
    "def CGMainDisplayID(): return STATE['main']",
    "def CGWindowListCopyWindowInfo(opts, rel): return STATE['listed']",
    "def CGGetOnlineDisplayList(maxn, a, b):",
    "    ids = [d['id'] for d in STATE['displays']]",
    "    return (0, ids, len(ids))",
    "def _d(i): return next(d for d in STATE['displays'] if d['id'] == i)",
    "def CGDisplayVendorNumber(i): return _d(i)['vendor']",
    "def CGDisplayModelNumber(i): return _d(i)['model']",
    "def CGDisplayBounds(i): return _R(*_d(i)['bounds'])",
    "def CFURLCreateFromFileSystemRepresentation(a, b, c, d): return b",
    "def CGImageDestinationCreateWithURL(url, t, n, o): return {'url': url}",
    "def CGImageDestinationAddImage(dest, img, o): dest['img'] = img",
    "def CGImageDestinationFinalize(dest):",
    "    with open(dest['url'].decode('utf-8'), 'w') as f: f.write(dest['img'])",
    "    return True",
    "",
  ].join("\n"),
  "ScreenCaptureKit.py": [
    "import Quartz",
    "CONTENT = {'apps': [], 'windows': [], 'displays': [1]}",
    "class _App:",
    "    def __init__(self, name, pid): self._n, self._p = name, pid",
    "    def applicationName(self): return self._n",
    "    def processID(self): return self._p",
    "class _Win:",
    "    def __init__(self, n): self._n = n",
    "    def windowID(self): return self._n",
    "class _Disp:",
    "    def __init__(self, i): self._i = i",
    "    def displayID(self): return self._i",
    "class _Content:",
    "    def applications(self): return [_App(n, p) for n, p in CONTENT['apps']]",
    "    def windows(self): return [_Win(n) for n in CONTENT['windows']]",
    "    def displays(self): return [_Disp(i) for i in CONTENT['displays']]",
    "class SCShareableContent:",
    "    @staticmethod",
    "    def getShareableContentExcludingDesktopWindows_onScreenWindowsOnly_completionHandler_(a, b, h): h(_Content(), None)",
    "class SCContentFilter:",
    "    @classmethod",
    "    def alloc(cls): return cls()",
    "    def initWithDesktopIndependentWindow_(self, w):",
    "        self.kind = 'window %d' % w.windowID()",
    "        return self",
    "    def initWithDisplay_excludingApplications_exceptingWindows_(self, d, apps, wins):",
    "        self.kind = 'display %d' % d.displayID()",
    "        return self",
    "    def contentRect(self): return Quartz._R(0, 0, 100, 50)",
    "    def pointPixelScale(self): return 2.0",
    "class SCStreamConfiguration:",
    "    @classmethod",
    "    def alloc(cls): return cls()",
    "    def init(self): return self",
    "    def setWidth_(self, w): pass",
    "    def setHeight_(self, h): pass",
    "    def setShowsCursor_(self, v): pass",
    "class SCScreenshotManager:",
    "    @staticmethod",
    "    def captureImageWithFilter_configuration_completionHandler_(filt, config, h): h(filt.kind, None)",
    "",
  ].join("\n"),
};

// Sets the stand-ins up from the case, then runs the bridge's own command
// line, which prints its answer.
const DRIVER = [
  "import json, sys",
  "fakes, scripts, case, out = sys.argv[1:5]",
  "sys.path.insert(0, fakes)",
  "sys.path.insert(1, scripts)",
  "import Quartz, ScreenCaptureKit",
  "import ax_bridge",
  "case = json.loads(case)",
  "Quartz.STATE.update({'listed': case['listed'], 'displays': case['displays'], 'main': 1})",
  "ScreenCaptureKit.CONTENT.update({'apps': [['Enio', 7], ['TextEdit', 12], ['Numbers', 10]], 'windows': case['windows'], 'displays': [1]})",
  "args = ['ax_bridge.py', 'capture', out] + (['--window'] if case['window'] else []) + ['--leave-out', 'Enio']",
  "sys.exit(ax_bridge.main(args))",
  "",
].join("\n");

test("the bridge says in its answer why it took the whole screen", { skip: darwin || (runtime ? false : "no runtime installed") }, () => {
  const fakes = join(scratch, "fakes");
  mkdirSync(fakes, { recursive: true });
  for (const [name, text] of Object.entries(FAKES)) writeFileSync(join(fakes, name), text);
  const driver = join(scratch, "capture_driver.py");
  writeFileSync(driver, DRIVER);
  const scripts = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts");
  const shot = join(scratch, "shot.png");

  const at = (n: number, pid: number, owner: string, x: number, y: number, width = 800, height = 600, layer = 0) => ({
    kCGWindowNumber: n,
    kCGWindowOwnerPID: pid,
    kCGWindowOwnerName: owner,
    kCGWindowLayer: layer,
    kCGWindowBounds: { X: x, Y: y, Width: width, Height: height },
  });
  const menu = at(1, 9, "Window Server", 0, 0, 1440, 24, 25);
  const enio = at(2, 7, "Enio", 100, 100);
  // Its middle is on the hidden screen, which is left of the person's.
  const kept = at(3, 10, "Numbers", -1500, 200);
  const theirs = at(5, 12, "TextEdit", 200, 150);
  const displays = [
    { id: 1, vendor: 0x610, model: 1, bounds: [0, 0, 1440, 900] },
    { id: 99, vendor: 0x454e, model: 0x494f, bounds: [-1920, 0, 1920, 1200] },
  ];
  const capture = (listed: unknown[] | null, windows: number[], window = true) => {
    rmSync(shot, { force: true });
    const printed = execFileSync(runtime!, ["-I", driver, fakes, scripts, JSON.stringify({ listed, displays, windows, window }), shot], { encoding: "utf8" });
    const answer = JSON.parse(printed.trim().split("\n").at(-1)!) as { ok: boolean; window: boolean; why?: string; left_out: string[] };
    return { answer, picture: readFileSync(shot, "utf8") };
  };

  // Every window there was is on the hidden screen: the whole screen, and why.
  const hidden = capture([menu, enio, kept], [2, 3]);
  assert.deepEqual([hidden.answer.window, hidden.answer.why, hidden.picture], [false, "hidden", "display 1"]);
  // The person's window behind the kept one is the window in front.
  const theirsFront = capture([menu, enio, kept, theirs], [2, 3, 5]);
  assert.deepEqual([theirsFront.answer.window, theirsFront.answer.why, theirsFront.picture], [true, undefined, "window 5"]);
  // Nothing of anybody's but Enio's: the whole screen, and not for the hidden screen.
  const none = capture([menu, enio], [2]);
  assert.deepEqual([none.answer.window, none.answer.why], [false, "unreadable"]);
  // The whole screen asked for needs no reason.
  const whole = capture([menu, enio, kept], [2, 3], false);
  assert.deepEqual([whole.answer.window, whole.answer.why, whole.picture], [false, undefined, "display 1"]);
});
