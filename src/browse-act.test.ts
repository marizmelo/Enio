import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The browse tool with acting enabled — a separate file because the flag is
 * read when config loads, and each test file is its own process, so this is
 * the one place the flag can be on without leaking into every other suite
 * (whose read-only assertions are the default posture being tested).
 *
 * Offline like the rest. The pages here are made up and answered inside the
 * browser (a route fulfilled for a host that does not exist), so the real
 * tool reads and types into a real page with nothing asked of the network.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-browse-act-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
// The bundled skills live in the checkout now, so a suite that redirects
// only the data dir would still load them into every prompt it measures.
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "builtin-skills");
process.env.ENIO_WORKSPACE = join(scratch, "workspace");
process.env.ENIO_BROWSER_ACT = "1";

const { browseTools, setBrowseSession } = await import("./tools/browse.js");
const { closeBrowser, getSession } = await import("./tools/browser.js");

/** Open a conversation's tab and answer one made-up host with this page. A
 *  route added later is asked first, so this stands in front of the guard
 *  every tab already has. */
async function serve(session: string, host: string, body: string, headers: Record<string, string> = {}) {
  setBrowseSession(session);
  const page = await getSession(session);
  await page.route(`https://${host}/**`, (route: any) =>
    route.fulfill({ status: 200, contentType: "text/html", headers, body }),
  );
  return page;
}

after(async () => {
  await closeBrowser();
  rmSync(scratch, { recursive: true, force: true });
});

describe("browse with ENIO_BROWSER_ACT=1", () => {
  const tool = browseTools[0];
  const skip = !tool;

  test("the schema offers control, text and enter", { skip }, () => {
    // The flag flips what the model is *offered*, not just what is accepted:
    // with it off these parameters are withheld for the same reason a dead-end
    // tool is, so their presence here is the flag observably working.
    const props = (tool!.parameters as any).properties;
    assert.equal(props.control?.type, "number");
    assert.equal(props.text?.type, "string");
    assert.equal(props.enter?.type, "boolean");
    assert.match(String(tool!.description), /control: <number>/);
  });

  test("a control number with no page open says so", { skip }, async () => {
    setBrowseSession("act-no-page");
    // Same failure shape as link: N before any page — the closed list this
    // number indexes into does not exist yet, so it fails by name.
    assert.match(String(await tool!.run({ control: 2 })), /No page open yet/);
  });
});

/**
 * A password never passes through Enio or the model: that was a sentence in
 * the docs with nothing behind it in this tool, which listed a password box
 * as a numbered textbox and would fill it.
 */
describe("a password field is not a control", () => {
  const tool = browseTools[0];
  const skip = !tool;

  test("a sign-in page lists the name box and the button, and says the rest", { skip }, async () => {
    // Under a policy that allows the page no script: the reader is sent as
    // text, and must still run where the page's own scripts may not.
    await serve(
      "pw-signin",
      "signin.example",
      `<main><h1>Sign in</h1><form>
         <label>Username <input name="username"></label>
         <label>Password <input type="password" name="password"></label>
         <button type="submit">Sign in</button>
       </form></main>`,
      { "content-security-policy": "script-src 'none'" },
    );
    const out = String(await tool!.run({ url: "https://signin.example/" }));
    assert.match(out, /1\. textbox: Username/);
    assert.match(out, /2\. button: Sign in/);
    assert.doesNotMatch(out, /(textbox|button): Password/);
    assert.doesNotMatch(out, /^3\. /m);
    assert.match(out, /This page has a password field\. Passwords are never typed here/);
  });

  test("a field that says it is for a password is left out, whatever its type", { skip }, async () => {
    // What "show password" leaves behind: type text, the purpose unchanged.
    await serve(
      "pw-shown",
      "shown.example",
      `<main><input aria-label="Search">
         <input type="text" autocomplete="current-password" aria-label="Secret"></main>`,
    );
    const out = String(await tool!.run({ url: "https://shown.example/" }));
    assert.match(out, /1\. textbox: Search/);
    assert.doesNotMatch(out, /Secret/);
    assert.match(out, /This page has a password field/);
  });

  test("a box that became a password box after it was listed is not typed into", { skip }, async () => {
    const page = await serve(
      "pw-flip",
      "flip.example",
      `<main><p>Account</p><input id="a" aria-label="Account"></main>`,
    );
    const out = String(await tool!.run({ url: "https://flip.example/" }));
    assert.match(out, /1\. textbox: Account/);
    assert.doesNotMatch(out, /password field/);

    // The same number types while the box is what the list said it was...
    const typed = String(await tool!.run({ control: 1, text: "hello" }));
    assert.match(typed, /Typed "hello" into Account/);
    assert.equal(await page.evaluate('document.querySelector("#a").value'), "hello");

    // ...and not once the page has made it something else. The number is
    // still good (the tag is still on the element), so only the check made
    // at the act stands between the text and the field.
    await page.evaluate('document.querySelector("#a").type = "password"');
    const refused = String(await tool!.run({ control: 1, text: "hunter2" }));
    assert.match(refused, /is a password field now, so nothing was typed/);
    assert.equal(await page.evaluate('document.querySelector("#a").value'), "hello");
  });
});
