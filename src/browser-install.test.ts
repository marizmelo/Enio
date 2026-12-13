import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Whether the browser add-on is installed, read off the disk.
 *
 * What broke was a join, with both halves working: the Playwright package
 * moved to another version, the Chromium on disk was the one the old version
 * drove, `browse` was withheld with nothing said, and `enio addons` ticked
 * the row because the package's folder was there. So this file makes each of
 * those states on disk and asks the real check, and the real program.
 *
 * No browser is launched: Playwright is pointed at a folder of its own
 * (PLAYWRIGHT_BROWSERS_PATH, read when the package loads, so set before any
 * import), and "a Chromium" here is an empty file where it looks for one.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-browser-install-"));
const browsers = join(scratch, "browsers");
mkdirSync(browsers, { recursive: true });
process.env.PLAYWRIGHT_BROWSERS_PATH = browsers;
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "workspace");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "builtin-skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "mcp.json");
delete process.env.ENIO_DISABLE_BROWSER;

const { browserInstall, browserInstallNote, playwrightAvailable } = await import("./tools/browser.js");
const { browseTools } = await import("./tools/browse.js");

after(() => rmSync(scratch, { recursive: true, force: true }));

/** Where this package looks for its Chromium, or null with no package. */
function expectedExecutable(): string | null {
  try {
    const out = spawnSync(
      process.execPath,
      ["-e", 'console.log(require("playwright").chromium.executablePath())'],
      { env: process.env, encoding: "utf8", cwd: dirname(fileURLToPath(import.meta.url)) },
    );
    const path = out.stdout.trim();
    return out.status === 0 && path ? path : null;
  } catch {
    return null;
  }
}

const executable = expectedExecutable();
const skip = !executable;

/** `enio addons`, as the person runs it, against this file's folders. */
function addonsListing(): string {
  const cli = join(dirname(fileURLToPath(import.meta.url)), "index.js");
  const out = spawnSync(process.execPath, [cli, "addons"], { env: process.env, encoding: "utf8" });
  return out.stdout;
}

describe("the browser add-on, as it stands on disk", () => {
  test("with no package there is nothing else to ask", { skip: !skip }, () => {
    assert.equal(browserInstall(), "package-missing");
  });

  test("the package alone is not the add-on", { skip }, () => {
    assert.equal(browserInstall(), "browser-missing");
    // Read once here, while it is false: the answer is kept for the process,
    // which is why the tools were built without `browse` above.
    assert.equal(playwrightAvailable(), false);
    assert.equal(browseTools.length, 0);

    const listed = addonsListing();
    assert.match(listed, /^ {2}browser /m, "an empty box, not a tick");
    assert.doesNotMatch(listed, /^✓ browser/m);
    // Never added is the empty box and nothing more.
    assert.doesNotMatch(listed, /Enio was updated/);
  });

  test("a Chromium of another revision is stale, and the listing says what to do", { skip }, () => {
    mkdirSync(join(browsers, "chromium-1"), { recursive: true });
    assert.equal(browserInstall(), "browser-stale");

    const listed = addonsListing();
    assert.doesNotMatch(listed, /^✓ browser/m);
    assert.match(listed, /Enio was updated and the Chromium on this machine/);
    assert.match(listed, /enio addons add browser/);
  });

  test("a folder that is not a revision of Chromium does not make it stale", { skip }, () => {
    rmSync(join(browsers, "chromium-1"), { recursive: true, force: true });
    mkdirSync(join(browsers, "ffmpeg-1011"), { recursive: true });
    mkdirSync(join(browsers, "chromium_headless_shell-1"), { recursive: true });
    assert.equal(browserInstall(), "browser-missing");
  });

  test("the Chromium this package drives is the add-on", { skip }, () => {
    mkdirSync(dirname(executable!), { recursive: true });
    writeFileSync(executable!, "");
    assert.equal(browserInstall(), "ready");
    assert.match(addonsListing(), /^✓ browser /m);
  });
});

describe("what is said when the browser is not ready", () => {
  test("nothing when it is", () => {
    assert.equal(browserInstallNote("ready"), null);
  });

  test("each other state has its own sentence, with the one command in it", () => {
    const stale = browserInstallNote("browser-stale")!;
    const missing = browserInstallNote("browser-missing")!;
    const none = browserInstallNote("package-missing")!;
    for (const said of [stale, missing, none]) {
      assert.match(said, /browsing is off/);
      assert.match(said, /enio addons add browser$/);
    }
    assert.equal(new Set([stale, missing, none]).size, 3);
    // "Was updated" is said only of a machine that had a browser.
    assert.match(stale, /was updated/);
    assert.doesNotMatch(missing, /updated/);
  });
});

describe("the scripts fetch the Chromium this checkout drives", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const read = (file: string) => readFileSync(join(root, file), "utf8");

  // Comment lines are left out: each script says in a comment what it must
  // not run, and that sentence is not the script running it.
  const commands = (file: string) =>
    read(file)
      .split("\n")
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");

  test("neither moves the package or reaches for another Playwright", () => {
    for (const file of ["install.sh", join("scripts", "addons.sh")]) {
      const text = commands(file);
      assert.ok(text.length > 500, `${file} was not read`);
      // `npm install playwright` takes the newest package and rewrites
      // package.json; `npx playwright` downloads the newest when none is here.
      assert.doesNotMatch(text, /npm install playwright/, file);
      assert.doesNotMatch(text, /npx playwright/, file);
      assert.match(text, /node_modules\/\.bin\/playwright install chromium/, file);
    }
  });

  test("the installer fetches only for a browser that was added and is stale", () => {
    const text = commands("install.sh");
    assert.match(text, /browserInstall\(\)/);
    assert.match(text, /if \[ "\$BROWSER_STATE" = "browser-stale" \]; then/);
  });
});
