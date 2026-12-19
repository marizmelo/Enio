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

  test("a front page: its stories are the links, each with its address, a card named by its headline", { skip }, async () => {
    // The shape of a news front page: menus first in the document, the
    // stories in <main> as cards (one link round a headline, a summary and
    // a time), and a lone small <article> that is a widget.
    const menu = Array.from({ length: 45 }, (_, i) => `<a href="/section/${i}">Section ${i}</a>`).join("");
    const summary = "Concern has been growing across the continent over moves against the countries backing its neighbour. ";
    await serve(
      "pw-front",
      "news.example",
      `<nav>${menu}</nav>
       <article><p>Prices: 3.68% this year</p></article>
       <main>
         <a href="/news/articles/abc123"><h2>Ships attacked in northern waters</h2><p>${summary}</p><span>57 mins ago</span></a>
         <a href="/news/articles/def456">Suspect identified in car bomb</a>
         <a href="/go?${"t=1&".repeat(60)}">A link whose address is all tracking</a>
       </main>`,
    );
    const out = String(await tool!.run({ url: "https://news.example/" }));
    // The page is read as its stories, not as the widget.
    assert.match(out, /Ships attacked in northern waters/);
    assert.match(out, /Suspect identified in car bomb/);
    const list = out.slice(out.indexOf("\nLinks — follow"));
    assert.match(list, /A link in your reply is an address copied from this list\./);
    // The stories come before the forty links of menu that precede them in
    // the document, and each says where it goes.
    assert.match(list, /\n1\. Ships attacked in northern waters\n   https:\/\/news\.example\/news\/articles\/abc123\n/);
    assert.match(list, /\n2\. Suspect identified in car bomb\n   https:\/\/news\.example\/news\/articles\/def456\n/);
    // An address too long to copy right is left off; its number still follows it.
    assert.match(list, /\n3\. A link whose address is all tracking\n4\. Section 0\n   https:\/\/news\.example\/section\/0\n/);
    assert.doesNotMatch(list, /t=1&t=1/);
    // Still a closed list of forty, and the number still follows a link.
    assert.match(list, /\n40\. /);
    assert.doesNotMatch(list, /\n41\. /);
    const page = await serve("pw-front", "news.example", "<main><h1>The story</h1><p>Its text.</p></main>");
    void page;
    assert.match(String(await tool!.run({ link: 1 })), /https:\/\/news\.example\/news\/articles\/abc123\n\nThe story/);
  });

  test("one article that is most of the page is still read as the article", { skip }, async () => {
    await serve(
      "pw-article",
      "paper.example",
      `<nav><a href="/a">Menu A</a></nav>
       <main><article><h1>Ragdoll</h1><p>${"The Ragdoll is a breed of cat. ".repeat(20)}</p><a href="/wiki/Cat">cat</a></article>
       <aside><p>Related: other breeds</p></aside></main>`,
    );
    const out = String(await tool!.run({ url: "https://paper.example/" }));
    assert.match(out, /The Ragdoll is a breed of cat\./);
    assert.doesNotMatch(out.slice(0, out.indexOf("\nLinks — follow")), /Related: other breeds/);
    assert.match(out, /\n1\. cat\n   https:\/\/paper\.example\/wiki\/Cat\n2\. Menu A\n/);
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
