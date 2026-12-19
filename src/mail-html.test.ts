import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mailHtml, mailText, wordsOf } from "./mail-html.js";

/**
 * A message is sent in two forms, the text as stored and that text drawn.
 * What breaks quietly here: a word the drawing adds or drops, a body's own
 * markup let through as markup, a numbered list that restarts at 1 after
 * each blank line, and a link written to something that is not an address.
 */

/** The body the owner's first real briefing went out with, shortened. */
const BRIEFING = [
  "Here is a summary of the most critical news items for today:",
  "",
  "1. **Luigi Mangione Sentenced to Over 35 Years in Prison**",
  "   - Sentenced for the 2024 murder of Brian Thompson.",
  "   - Source: BBC News, CNN",
  "",
  "2. **Romania Accuses Russia of Attacking Three Cargo Ships**",
  "   - Raising concerns across Europe.",
  "   - Link: https://www.bbc.com/news/articles/ck1wrwzzd1vxo",
  "",
  "Let me know if you'd like further details.",
].join("\n");

describe("a message's body drawn for a mail client", () => {
  test("the briefing: one numbered list of two, each with its bullets, bold titles and a link", () => {
    const html = mailHtml(BRIEFING);
    assert.equal(html.match(/<ol/g)?.length, 1, "a blank line between items does not start the numbers again");
    assert.equal(html.match(/<ul/g)?.length, 2);
    assert.equal(html.match(/<\/ul>/g)?.length, 2);
    assert.equal(html.match(/<li/g)?.length, 6);
    assert.equal(html.match(/<li/g)?.length, html.match(/<\/li>/g)?.length);
    assert.match(html, /<strong>Luigi Mangione Sentenced to Over 35 Years in Prison<\/strong>/);
    assert.match(html, /<a href="https:\/\/www\.bbc\.com\/news\/articles\/ck1wrwzzd1vxo"[^>]*>https:\/\/www\.bbc\.com\/news\/articles\/ck1wrwzzd1vxo<\/a>/);
    assert.ok(!html.includes("**"), "no mark is left as typed");
    assert.match(html, /<p [^>]*>Let me know if you'd like further details\.<\/p>/);
  });

  test("no word is added or dropped: the drawing's words are the body's words", () => {
    const plain = (s: string) =>
      s
        .replace(/\*\*|`/g, "")
        .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, "")
        .replace(/\s+/g, " ")
        .trim();
    assert.equal(wordsOf(mailHtml(BRIEFING)), plain(BRIEFING));
    const letter = "Hi Ana,\n\nRunning ten minutes late.\nSee you at 3 < 4 & \"soon\".\n\nTom";
    assert.equal(wordsOf(mailHtml(letter)), plain(letter));
  });

  test("the lines of a paragraph stay lines, and a plain message is paragraphs", () => {
    const html = mailHtml("Hi Ana,\n\nFirst line.\nSecond line.\n\nTom");
    assert.equal(html.match(/<p /g)?.length, 3);
    assert.match(html, /First line\.<br>\nSecond line\./);
  });

  test("what the body holds is never markup", () => {
    const html = mailHtml('<script>alert(1)</script> and <img src=x onerror=y> and "quoted" & more\n- <b>item</b>');
    assert.ok(!/<script|<img|<b>/.test(html));
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(html, /&lt;b&gt;item&lt;\/b&gt;/);
    // An address that tries to close its attribute stays inside it.
    const sly = mailHtml('See https://example.com/a"onmouseover="x and [here](https://example.com/"><script>)');
    assert.ok(!/onmouseover="x"/.test(sly) && !/<script/.test(sly));
  });

  test("a link is a web or mail address and nothing else", () => {
    const html = mailHtml(
      "[the page](https://example.com/a_b(c)) and [mail](mailto:ana@example.net) and [no](javascript:alert(1)) and [file](file:///etc/passwd)",
    );
    assert.match(html, /<a href="https:\/\/example\.com\/a_b\(c"/);
    assert.match(html, /<a href="mailto:ana@example\.net"/);
    assert.equal(html.match(/<a /g)?.length, 2);
    assert.match(html, /\[no\]\(javascript:alert\(1\)\)/);
  });

  test("a bare address stops before the punctuation after it, and keeps a bracket it opened", () => {
    const html = mailHtml("Read https://example.com/news. Or (https://example.com/x), or https://en.wikipedia.org/wiki/Ragdoll_(cat)!");
    assert.match(html, /href="https:\/\/example\.com\/news"[^>]*>https:\/\/example\.com\/news<\/a>\./);
    assert.match(html, /\(<a href="https:\/\/example\.com\/x"/);
    assert.match(html, /href="https:\/\/en\.wikipedia\.org\/wiki\/Ragdoll_\(cat\)"/);
  });

  test("a numbered list keeps the number it was written with", () => {
    const html = mailHtml("As agreed:\n\n3. Send the invoice\n4. Book the room");
    assert.match(html, /<ol start="3"/);
  });

  test("marks that are not marks are left alone", () => {
    const html = mailHtml("2 * 3 * 4 = 24, a snake_case_name, 5 stars: *****, and a line of ___");
    assert.ok(!/<em>|<strong>/.test(html), html);
    assert.match(html, /2 \* 3 \* 4 = 24/);
    assert.match(mailHtml("this is *really* and **truly** so"), /<em>really<\/em> and <strong>truly<\/strong>/);
    assert.match(mailHtml("**[Title](https://example.com/t)**"), /<strong><a href="https:\/\/example\.com\/t"[^>]*>Title<\/a><\/strong>/);
  });

  test("a heading, a quote, a rule and code", () => {
    const html = mailHtml("# Today\n\n> as you said\n> twice\n\n---\n\nRun `npm test` first.");
    assert.match(html, /<p style="[^"]*font-weight:bold[^"]*">Today<\/p>/);
    assert.match(html, /<blockquote[^>]*>as you said<br>\ntwice<\/blockquote>/);
    assert.match(html, /<hr /);
    assert.match(html, /<code[^>]*>npm test<\/code>/);
    assert.ok(!/<h1|<style|class=/.test(html), "styles are written on the tags: a mail client drops a stylesheet");
  });

  test("the text form has no marks, and is otherwise the body as typed", () => {
    assert.equal(
      mailText(BRIEFING),
      [
        "Here is a summary of the most critical news items for today:",
        "",
        "1. Luigi Mangione Sentenced to Over 35 Years in Prison",
        "   - Sentenced for the 2024 murder of Brian Thompson.",
        "   - Source: BBC News, CNN",
        "",
        "2. Romania Accuses Russia of Attacking Three Cargo Ships",
        "   - Raising concerns across Europe.",
        "   - Link: https://www.bbc.com/news/articles/ck1wrwzzd1vxo",
        "",
        "Let me know if you'd like further details.",
      ].join("\n"),
    );
    // The shape the owner's carried briefing had: a line ended with two
    // spaces, a link written as its own address twice, a note in italics.
    assert.equal(
      mailText(
        "- **Title**: Ships attacked  \n  **Link**: [https://news.example/a_b?x=1&y=2](https://news.example/a_b?x=1&y=2)  \n\n" +
          "*Note: derived from the results.*\n\n## Sources\nSee [the page](https://news.example/p) and `npm test`.",
      ),
      "- Title: Ships attacked\n  Link: https://news.example/a_b?x=1&y=2\n\nNote: derived from the results.\n\nSources\nSee the page (https://news.example/p) and npm test.",
    );
    // A message with no marks comes back as it went in.
    for (const same of [
      "Hi Ana,\n\nTen minutes late on Friday.\n\nSam",
      "2 * 3 * 4 = 24, a snake_case_name, 5 stars: *****\n\n(cc requested: tom@example.net)",
      "See https://example.com/a_b_c and https://example.com/x*y*z.",
      "",
    ]) {
      assert.equal(mailText(same), same);
    }
  });

  test("the two forms say the same words", () => {
    const flat = (s: string) => s.replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, "").replace(/\s+/g, " ").trim();
    for (const body of [BRIEFING, "# Today\n\nRun `npm test` *first* and then **ship** it", "Plain.\nTwo lines."]) {
      assert.equal(wordsOf(mailHtml(body)), flat(mailText(body)), body);
    }
  });

  test("an empty body is an empty message, and nothing here throws on odd input", () => {
    assert.match(mailHtml(""), /^<div [^>]*>\n\n<\/div>$/);
    for (const odd of ["\u0000\u00001\u0000", "- ", "1.", "****", "[](", "https://", "   - a\n- b\n      - c\n1. d"]) {
      assert.equal(typeof mailHtml(odd), "string");
    }
    const nested = mailHtml("   - a\n- b\n      - c\n1. d");
    assert.equal(nested.match(/<(ul|ol)/g)?.length, nested.match(/<\/(ul|ol)>/g)?.length);
    assert.equal(nested.match(/<li/g)?.length, nested.match(/<\/li>/g)?.length);
  });
});
