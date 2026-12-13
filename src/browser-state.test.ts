import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Browser state persistence: the file that makes "logged in once" survive a
 * restart. The quiet failure this guards against is a corrupt state file — it
 * would otherwise throw inside newContext, which presents as "the browser is
 * broken" with the actual cause a truncated JSON write ago.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-browser-state-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
// The bundled skills live in the checkout now, so a suite that redirects
// only the data dir would still load them into every prompt it measures.
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "builtin-skills");
process.env.ENIO_WORKSPACE = join(scratch, "workspace");
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });

const {
  browserStatePath,
  storageStateArg,
  persistBrowserState,
  getSession,
  closeBrowser,
  playwrightAvailable,
  userAgentFor,
} = await import("./tools/browser.js");

after(async () => {
  await closeBrowser();
  rmSync(scratch, { recursive: true, force: true });
});

describe("browser state on disk", () => {
  test("no file means a fresh context, not an error", () => {
    assert.equal(storageStateArg(), undefined);
  });

  test("a corrupt file is ignored rather than fatal", () => {
    // Half-written JSON must cost at most a login: newContext would throw on
    // it, and a browser that cannot open is a far worse trade than a cookie
    // jar that starts over.
    writeFileSync(browserStatePath(), "{ half a save");
    assert.equal(storageStateArg(), undefined);
    rmSync(browserStatePath());
  });

  test("a valid file is offered to the context", () => {
    writeFileSync(browserStatePath(), JSON.stringify({ cookies: [], origins: [] }));
    assert.equal(storageStateArg(), browserStatePath());
    rmSync(browserStatePath());
  });

  test(
    "a session cookie round-trips to disk, owner-readable only",
    { skip: !playwrightAvailable() },
    async () => {
      // The one test that launches Chromium — offline throughout: the cookie
      // is planted directly on the context, no page is ever loaded.
      const page = await getSession("state-test");
      await page.context().addCookies([
        { name: "enio_probe", value: "kept", domain: "example.com", path: "/" },
      ]);
      await persistBrowserState();

      assert.ok(existsSync(browserStatePath()), "state file was not written");
      const saved = JSON.parse(readFileSync(browserStatePath(), "utf8"));
      assert.ok(
        saved.cookies?.some((c: any) => c.name === "enio_probe" && c.value === "kept"),
        "the cookie did not survive the save",
      );
      // Cookies are credentials; the file must be private to the owner.
      assert.equal(statSync(browserStatePath()).mode & 0o777, 0o600);
      // And what was saved is what a fresh context would be offered.
      assert.equal(storageStateArg(), browserStatePath());
    },
  );
});

/**
 * A browser that has gone is forgotten. The launch is cached for the life of
 * the process, and with the app that is days: before this, one crash was every
 * later browse failing on "has been closed" until Enio was restarted.
 */
describe("a browser or a tab that is gone", () => {
  const skip = !playwrightAvailable();

  test("after the browser goes, the same conversation gets a working tab", { skip }, async () => {
    const first = await getSession("recover");
    const gone = first.context().browser();
    await gone.close();

    const second = await getSession("recover");
    assert.notEqual(second, first);
    assert.notEqual(second.context().browser(), gone);
    assert.equal(await second.evaluate("1 + 1"), 2);
  });

  test("a tab that was closed is not handed back", { skip }, async () => {
    const first = await getSession("closed-tab");
    await first.close();
    const second = await getSession("closed-tab");
    assert.notEqual(second, first);
    assert.equal(second.isClosed(), false);
    assert.equal(await second.evaluate("1 + 1"), 2);
  });
});

describe("the user agent", () => {
  test("names the Chromium that is running, in Chrome's own reduced form", () => {
    assert.equal(
      userAgentFor("151.0.7922.34", "darwin"),
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36",
    );
  });

  test("names the system it runs on", () => {
    assert.match(userAgentFor("151.0.7922.34", "linux"), /\(X11; Linux x86_64\)/);
    assert.match(userAgentFor("151.0.7922.34", "win32"), /\(Windows NT 10\.0; Win64; x64\)/);
    // A system with no token of its own is said to be Linux, never a Mac.
    assert.match(userAgentFor("151.0.7922.34", "freebsd"), /Linux/);
  });

  test("a version that cannot be read is still a browser, and never the headless one", () => {
    for (const version of ["", "unknown", "HeadlessChrome/151.0.7922.34"]) {
      const ua = userAgentFor(version, "linux");
      assert.match(ua, /Chrome\/\d+\.0\.0\.0 Safari/);
      assert.doesNotMatch(ua, /Headless/);
    }
  });

  test("is what a page of the agent's is told", { skip: !playwrightAvailable() }, async () => {
    const page = await getSession("ua");
    const told = await page.evaluate("navigator.userAgent");
    assert.equal(told, userAgentFor(page.context().browser().version()));
    assert.doesNotMatch(String(told), /Headless|Chrome\/124\./);
  });
});
