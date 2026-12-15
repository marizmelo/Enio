import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * What the Python side runs on is pinned, and installed from the pins.
 *
 * Both ways this goes wrong are quiet. The wake word reaches into
 * mlx-whisper's internals, and when a release moves them every check fails
 * as "did not wake", which is never reported. The bridge clicks, types and
 * captures the screen, and each of its commands degrades to an AppleScript
 * path when pyobjc is missing or wrong, so a module it imports that nothing
 * installs looks like the bridge being unavailable. So: every line is an
 * exact pin, the two installers read the files and name nothing bare, and
 * every pyobjc module the bridge imports is on its list.
 *
 * Read from the checkout and not beside this file: `npm test` runs the copy
 * in dist/, and dist/.. is the checkout too.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string): string => readFileSync(join(root, path), "utf8");

const BRIDGE = "scripts/requirements-bridge.txt";
const VOICE = "scripts/requirements-voice.txt";

function pins(path: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of read(path).split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([A-Za-z0-9._-]+)==(\d[A-Za-z0-9.]*)$/.exec(line);
    assert.ok(m, `${path}: "${line}" is not an exact pin (name==version)`);
    out.set(m[1]!.toLowerCase(), m[2]!);
  }
  assert.ok(out.size > 0, `${path} pins nothing`);
  return out;
}

/** The top-level module a bridge import names, and the package that ships
 *  it. A module that is not here and not in the standard library fails the
 *  test by name: add it here and to requirements-bridge.txt together. */
const PYOBJC_MODULES: Record<string, string> = {
  objc: "pyobjc-core",
  AppKit: "pyobjc-framework-cocoa",
  Foundation: "pyobjc-framework-cocoa",
  CoreFoundation: "pyobjc-framework-cocoa",
  ApplicationServices: "pyobjc-framework-applicationservices",
  Quartz: "pyobjc-framework-quartz",
  ScreenCaptureKit: "pyobjc-framework-screencapturekit",
};
const STDLIB = new Set(["json", "time", "re", "sys", "threading", "os", "subprocess"]);

test("every line of both requirements files is an exact pin", () => {
  pins(BRIDGE);
  pins(VOICE);
});

test("the pyobjc packages move together", () => {
  const versions = new Set(
    [...pins(BRIDGE)].filter(([name]) => name.startsWith("pyobjc")).map(([, version]) => version),
  );
  assert.equal(versions.size, 1, `pyobjc packages are pinned to different versions: ${[...versions].join(", ")}`);
});

test("every module the bridge imports is pinned", () => {
  const pinned = pins(BRIDGE);
  const imported = new Set<string>();
  for (const line of read("scripts/ax_bridge.py").split("\n")) {
    const m = /^\s*(?:from\s+([A-Za-z_]\w*)[\w.]*\s+import\b|import\s+([A-Za-z_]\w*))/.exec(line);
    const name = m?.[1] ?? m?.[2];
    if (name) imported.add(name);
  }
  assert.ok(imported.has("ScreenCaptureKit") && imported.has("ApplicationServices"), "the import reader found nothing");
  for (const mod of imported) {
    if (STDLIB.has(mod)) continue;
    const pkg = PYOBJC_MODULES[mod];
    assert.ok(pkg, `ax_bridge.py imports ${mod}, which neither this test nor requirements-bridge.txt knows`);
    assert.ok(pinned.has(pkg), `ax_bridge.py imports ${mod}, and ${pkg} is not in requirements-bridge.txt`);
  }
});

test("install.sh installs the bridge from its file and names no package of it bare", () => {
  const script = read("install.sh");
  assert.match(script, /uv pip install -r "\$AGENT_DIR\/scripts\/requirements-bridge\.txt"/);
  for (const line of script.split("\n")) {
    if (/pip install/.test(line)) assert.doesNotMatch(line, /pyobjc/i, `a bare pyobjc install: ${line.trim()}`);
  }
});

test("enio voice --install installs from its file and names mlx-whisper nowhere bare", () => {
  const source = read("src/index.ts");
  assert.match(source, /"requirements-voice\.txt"/);
  assert.doesNotMatch(source, /"mlx-whisper"/);
  assert.ok(pins(VOICE).has("mlx-whisper"));
});

test("the internals the wake word imports are the ones the pin's reason names", () => {
  // The comment in requirements-voice.txt says why the pin exists by naming
  // what wake_word.py reaches into. An import added there and not named
  // here is a reason that has stopped being the whole reason.
  const reason = read(VOICE);
  let found = 0;
  for (const m of read("scripts/wake_word.py").matchAll(/from mlx_whisper\.(\w+) import ([\w, ]+)/g)) {
    found += 1;
    const [, module = "", names = ""] = m;
    assert.ok(reason.includes(module), `requirements-voice.txt does not name mlx_whisper.${module}`);
    for (const name of names.split(",").map((s) => s.trim()).filter(Boolean)) {
      assert.ok(reason.includes(name), `requirements-voice.txt does not name ${name} (from mlx_whisper.${module})`);
    }
  }
  assert.ok(found > 0, "wake_word.py imports nothing from mlx_whisper, so this reads the wrong file");
});
