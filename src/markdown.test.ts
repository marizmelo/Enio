import { strict as assert } from "node:assert";
import { test, describe } from "node:test";
import { createRequire } from "node:module";

/**
 * The chat renderer, tested from the Node suite.
 *
 * It lives in the desktop renderer and has no dependencies, so it imports
 * directly rather than needing a browser. It is worth testing here because it
 * feeds dangerouslySetInnerHTML: the escaping *is* the sanitiser, and links
 * were the first thing added that puts attacker-influenced text into an
 * attribute rather than into a text node.
 */
const require = createRequire(import.meta.url);
const markdownPath = require.resolve("../desktop/renderer/src/lib/markdown.js");
const { renderMarkdownish } = await import(markdownPath);

describe("links in a reply", () => {
  test("markdown links become anchors", () => {
    const html = renderMarkdownish("The [JBL Flip 7](https://example.com/flip7) is £120.");
    assert.match(html, /<a href="https:\/\/example\.com\/flip7" data-link/);
    assert.match(html, />JBL Flip 7<\/a>/);
  });

  test("bare urls become anchors, shortened, without eating the full stop", () => {
    const html = renderMarkdownish("Read https://www.example.com/a/b. Then stop.");
    assert.match(html, /href="https:\/\/www\.example\.com\/a\/b"/);
    assert.match(html, />example\.com\/a\/b<\/a>\. Then stop\./);
  });

  /**
   * The body is injected with dangerouslySetInnerHTML and the text it renders
   * came off a web page. A link is the one place a URL lands in an attribute,
   * so the scheme has to be checked -- escaping alone would leave a working
   * javascript: link.
   */
  test("only http(s) is ever made clickable", () => {
    for (const href of ["javascript:alert(1)", "data:text/html,<b>x", "file:///etc/passwd"]) {
      const html = renderMarkdownish(`[click](${href})`);
      assert.ok(!/<a /.test(html), `${href} should not become a link: ${html}`);
    }
  });

  test("markup inside link text stays text", () => {
    const html = renderMarkdownish("[<img src=x onerror=alert(1)>](https://e.com/1)");
    assert.ok(!/<img/.test(html));
    assert.match(html, /&lt;img/);
  });

  test("a quote in the url cannot close the href attribute", () => {
    const html = renderMarkdownish('[x](https://e.com/a" onmouseover="alert(1))');
    assert.ok(!/onmouseover="alert/.test(html));
  });

  test("urls inside code are left alone", () => {
    assert.ok(!/<a /.test(renderMarkdownish("`https://example.com/x`")));
    assert.ok(!/<a /.test(renderMarkdownish("```\ncurl https://example.com/x\n```")));
  });
});

/**
 * The [Source](url) lift. The researcher is told to link the noun and at 4B it
 * half-follows: link inline, but as a generic tag at the end of the bullet.
 * Where the link goes is not a judgement call when there is one bold phrase
 * and one generic-text link, so the join happens at render time — and the
 * transcript keeps exactly what the model said.
 */
describe("trailing citations move onto the subject", () => {
  test("a bullet's [Source](url) becomes the link on its bold phrase", () => {
    const html = renderMarkdownish(
      "- **Anker Soundcore 2** IPX7, 12h battery. [Source](https://a.example/x)",
    );
    assert.match(html, /<strong><a href="https:\/\/a\.example\/x"[^>]*>Anker Soundcore 2<\/a><\/strong>/);
    assert.ok(!/>Source</.test(html));
  });

  test("parenthesised and punctuated forms work without doubling the stop", () => {
    const parens = renderMarkdownish("- **comiso** with LEDs ([Source](https://a.example/1))");
    assert.ok(!/>Source</.test(parens));
    const stop = renderMarkdownish("- **JBL** rated 8.8/10. [source](https://a.example/2).");
    assert.ok(!/testers\.\./.test(stop));
    assert.ok(stop.includes("rated 8.8/10."), stop);
    assert.ok(!stop.includes("8.8/10.."), stop);
  });

  /** With two bold phrases the subject is ambiguous, and a citation on the
   *  wrong claim is worse than one at the end of the line. */
  test("left alone when the subject is ambiguous or absent", () => {
    for (const line of [
      "- **A** versus **B** compared. [Source](https://a.example/3)",
      "- no bold here at all. [Source](https://a.example/4)",
    ]) {
      assert.match(renderMarkdownish(line), />Source</);
    }
  });

  test("a link the model named meaningfully is where it wanted it", () => {
    const html = renderMarkdownish("- **Kept** as written. [full review](https://a.example/5)");
    assert.match(html, />full review</);
    assert.match(html, /<strong>Kept<\/strong>/);
  });
});

describe("a reply's cd into the store is drawn in full", async () => {
  const { cdInFull } = await import(require.resolve("../desktop/renderer/src/lib/store-paths.js"));
  const root = "/Users/me/enio-workspace/assets";
  const block = (code: string, lang = "bash") => "To run it:\n```" + lang + "\n" + code + "\n```\nDone.";

  test("the owner's reply: the first line is the folder's full path, the rest as written", () => {
    const out = cdInFull(block("cd assets/2026-12-09-1936-react-todo-app\nnpm install\nnpm run dev"), root);
    assert.equal(out, block("cd /Users/me/enio-workspace/assets/2026-12-09-1936-react-todo-app\nnpm install\nnpm run dev"));
  });

  test("a folder inside it, a quoted one, one with more on the line, and a prompt sign", () => {
    assert.match(cdInFull(block("cd assets/2026-x/app/ && npm i"), root), /\ncd \/Users\/me\/enio-workspace\/assets\/2026-x\/app && npm i\n/);
    assert.match(cdInFull(block('cd "assets/2026-x/my app"'), root), /\ncd '\/Users\/me\/enio-workspace\/assets\/2026-x\/my app'\n/);
    assert.match(cdInFull(block("$ cd ./assets/2026-x", "sh"), root), /\n\$ cd \/Users\/me\/enio-workspace\/assets\/2026-x\n/);
    assert.match(cdInFull(block("cd assets/2026-x", ""), root), /\ncd \/Users\/me\//, "a block that names no language is as often a shell's");
    assert.match(cdInFull(block("cd assets/it's"), "/Users/o'neil/ws/assets"), /cd '\/Users\/o'\\''neil\/ws\/assets\/it'\\''s'/);
  });

  test("everything else is left exactly as it was written", () => {
    for (const text of [
      block("cd my-project\nnpm install"), // the person's own folder
      block("cd ~/assets/x"),
      block("cd /srv/assets/x"),
      block("cd assets/../../etc"), // not a path into the store
      block("ls assets/2026-x"), // only cd: any other word may be an argument, not a place
      block("echo cd assets/2026-x"),
      block("cd assets/2026-x", "js"), // not a shell
      "Run `cd assets/2026-x` and then npm install.", // prose: the path under the reply says where
      block("cd src/assets/icons"),
    ]) assert.equal(cdInFull(text, root), text, text);
  });

  test("with no store known, or one that is not a full path, nothing is changed", () => {
    const text = block("cd assets/2026-x");
    for (const none of ["", undefined, null, "assets", "C:assets"]) assert.equal(cdInFull(text, none), text);
  });
});
