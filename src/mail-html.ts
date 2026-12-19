/**
 * A message's body, drawn for a mail client.
 *
 * A body is written the way a model writes: "**Title**", "1.", "- ", a web
 * address on a line. Sent as plain text that is what arrives, asterisks and
 * all, which is what the owner's first real briefing looked like in Gmail.
 * So a send carries two forms of the same body, and neither shows a mark:
 * the text with its marks taken off (mailText), for a mail client or a send
 * route that shows no formatting, and the body drawn (mailHtml), for one
 * that does. A client picks one; where only text can go, the text goes
 * clean. It was the stored text as typed for a day, and the owner's next
 * message arrived as "**Title**:" with links Gmail had made of the
 * addresses: half marks, half formatting.
 *
 * One form for every provider. What a message from a person needs
 * (paragraphs, bold, lists, links) is plain tags with their style written on
 * them, which Gmail, Outlook and Apple Mail all draw; a template language
 * for mail earns its size on columns and buttons, and there are none here.
 * See DECISIONS.md, "A message is sent drawn".
 *
 * Three things this must never do. Add or drop a word: it is a drawing of
 * the stored row, and the row is what was approved. Let anything in the body
 * through as markup: every character is escaped before a tag is written, so
 * a body that holds "<script>" arrives as those characters. And write a
 * link to anything but a web or mail address.
 */

const escape = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Kept out of the text while the rest is escaped and marked, then put back. */
const HELD = "\u0000";

const LINK_STYLE = "color:#1a73e8";

const anchor = (href: string, shown: string): string =>
  `<a href="${escape(href)}" style="${LINK_STYLE}">${shown}</a>`;

/** A bare address ends before the full stop or bracket that follows it in a
 *  sentence; a closing bracket is the address's own only when it opened one. */
function bareAddress(raw: string): { href: string; rest: string } {
  let href = raw;
  for (;;) {
    const last = href.at(-1) ?? "";
    if (/[.,;:!?'"*_]/.test(last)) href = href.slice(0, -1);
    else if (last === ")" && (href.match(/\(/g)?.length ?? 0) < (href.match(/\)/g)?.length ?? 0)) href = href.slice(0, -1);
    else break;
  }
  return { href, rest: raw.slice(href.length) };
}

/** One line's marks: code, links, bold, italic. */
function inline(raw: string): string {
  const held: string[] = [];
  const hold = (html: string): string => {
    held.push(html);
    return `${HELD}${held.length - 1}${HELD}`;
  };
  let text = raw.replaceAll(HELD, "");
  text = text.replace(/`([^`\n]+)`/g, (_, code: string) =>
    hold(`<code style="font-family:Menlo,Consolas,monospace;font-size:0.92em">${escape(code)}</code>`),
  );
  // [words](address): only a web or mail address is a link; anything else
  // stays as the characters it was.
  text = text.replace(/\[([^\]\n]+)\]\(\s*((?:https?:\/\/|mailto:)[^\s)]+)\s*\)/g, (_, words: string, href: string) =>
    hold(anchor(href, inline(words))),
  );
  text = text.replace(/https?:\/\/[^\s<>"]+/g, (found: string) => {
    const { href, rest } = bareAddress(found);
    return href.length > 10 ? hold(anchor(href, escape(href))) + rest : found;
  });
  text = escape(text);
  // The mark has to touch a word on the inside: "2 * 3 * 4" is arithmetic.
  text = text.replace(/\*\*(?=[^\s*])([^\n]*?[^\s*])\*\*/g, "<strong>$1</strong>");
  text = text.replace(/(^|[\s(])__(?=\S)([^\n]*?\S)__(?=$|[\s).,;:!?])/g, "$1<strong>$2</strong>");
  text = text.replace(/(^|[\s(>])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?=$|[\s).,;:!?<])/g, "$1<em>$2</em>");
  return text.replace(new RegExp(`${HELD}(\\d+)${HELD}`, "g"), (_, i: string) => held[Number(i)] ?? "");
}

const ITEM = /^(\s*)(?:([-*•])|(\d{1,4})[.)])\s+(\S.*)$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(\S.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;

const P = 'style="margin:0 0 12px"';
const HEAD_SIZE = ["20px", "18px", "16px", "15px", "15px", "15px"];

/**
 * The body as HTML: paragraphs with their line breaks kept, headings, lists
 * (numbered ones start at the number written, so "3." is still 3), quotes,
 * rules, bold, italic, code and links.
 */
export function mailHtml(body: string): string {
  const lines = String(body ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let para: string[] = [];
  let quote: string[] = [];
  // Open lists, innermost last: the indent its items sit at, and its tag.
  const lists: Array<{ indent: number; tag: "ul" | "ol"; open: boolean }> = [];

  const endPara = () => {
    if (para.length > 0) out.push(`<p ${P}>${para.map(inline).join("<br>\n")}</p>`);
    para = [];
  };
  const endQuote = () => {
    if (quote.length > 0) {
      out.push(
        `<blockquote style="margin:0 0 12px;padding-left:12px;border-left:3px solid #dadce0">${quote.map(inline).join("<br>\n")}</blockquote>`,
      );
    }
    quote = [];
  };
  const closeItem = () => {
    const top = lists.at(-1);
    if (top?.open) {
      out.push("</li>");
      top.open = false;
    }
  };
  const closeList = () => {
    closeItem();
    const top = lists.pop();
    if (top) out.push(`</${top.tag}>`);
  };
  const endLists = () => {
    while (lists.length > 0) closeList();
  };
  /** Whether the next line that says anything carries the list on. */
  const listGoesOn = (from: number): boolean => {
    for (let i = from; i < lines.length; i++) {
      const line = lines[i]!;
      if (!line.trim()) continue;
      if (ITEM.test(line)) return true;
      return /^\s{2,}\S/.test(line);
    }
    return false;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) {
      endPara();
      endQuote();
      // A blank line between two items is spacing, not the end of the list:
      // closed there, every item of a numbered list was number 1.
      if (lists.length > 0 && !listGoesOn(i + 1)) endLists();
      continue;
    }
    const item = ITEM.exec(line);
    if (item && !RULE.test(line)) {
      endPara();
      endQuote();
      const indent = item[1]!.replace(/\t/g, "    ").length;
      const tag = item[3] ? "ol" : "ul";
      while (lists.length > 0 && indent < lists.at(-1)!.indent) closeList();
      const top = lists.at(-1);
      if (top && indent === top.indent && top.tag !== tag) closeList();
      const now = lists.at(-1);
      if (!now || indent > now.indent) {
        const start = item[3] && Number(item[3]) !== 1 ? ` start="${Number(item[3])}"` : "";
        out.push(`<${tag}${start} style="margin:0 0 12px;padding-left:24px">`);
        lists.push({ indent, tag, open: false });
      } else {
        closeItem();
      }
      out.push(`<li style="margin:0 0 4px">${inline(item[4]!)}`);
      lists.at(-1)!.open = true;
      continue;
    }
    if (lists.length > 0 && /^\s{2,}\S/.test(line)) {
      // An indented line under an item is more of that item.
      out.push(`<br>\n${inline(line.trim())}`);
      continue;
    }
    endLists();
    if (RULE.test(line)) {
      endPara();
      endQuote();
      out.push('<hr style="border:none;border-top:1px solid #dadce0;margin:16px 0">');
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      endPara();
      endQuote();
      out.push(
        `<p style="margin:16px 0 8px;font-weight:bold;font-size:${HEAD_SIZE[heading[1]!.length - 1]}">${inline(heading[2]!)}</p>`,
      );
      continue;
    }
    const quoted = /^\s{0,3}>\s?(.*)$/.exec(line);
    if (quoted) {
      endPara();
      quote.push(quoted[1]!);
      continue;
    }
    endQuote();
    para.push(line.trim());
  }
  endPara();
  endQuote();
  endLists();
  return (
    `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5">\n` +
    out.join("\n") +
    `\n</div>`
  );
}

/**
 * The body as plain text: the marks taken off and nothing else changed.
 *
 * Bold, italic and code lose their marks; a heading loses its "#"; a link
 * written [words](address) becomes the words with the address after them,
 * or the address alone when the words are the address; the two spaces a
 * line is ended with go. Lists, quotes, blank lines and every word stay as
 * typed, so a message with no marks comes back as it went in. The same
 * conservative readings as the drawing, so "2 * 3 * 4" is still arithmetic.
 */
export function mailText(body: string): string {
  const plain = (raw: string): string => {
    const held: string[] = [];
    const hold = (text: string): string => {
      held.push(text);
      return `${HELD}${held.length - 1}${HELD}`;
    };
    let text = raw.replaceAll(HELD, "");
    text = text.replace(/`([^`\n]+)`/g, (_, code: string) => hold(code));
    text = text.replace(/\[([^\]\n]+)\]\(\s*((?:https?:\/\/|mailto:)[^\s)]+)\s*\)/g, (_, words: string, href: string) => {
      const said = plain(words);
      const same = said.replace(/^(?:https?:\/\/|mailto:)/, "") === href.replace(/^(?:https?:\/\/|mailto:)/, "");
      return hold(same ? href : `${said} (${href})`);
    });
    // An address is held as it is: an underscore or a star in one is its own.
    text = text.replace(/https?:\/\/[^\s<>"]+/g, (found: string) => {
      const { href, rest } = bareAddress(found);
      return href.length > 10 ? hold(href) + rest : found;
    });
    text = text.replace(/\*\*(?=[^\s*])([^\n]*?[^\s*])\*\*/g, "$1");
    text = text.replace(/(^|[\s(])__(?=\S)([^\n]*?\S)__(?=$|[\s).,;:!?])/g, "$1$2");
    text = text.replace(/(^|[\s(])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?=$|[\s).,;:!?])/g, "$1$2");
    return text.replace(new RegExp(`${HELD}(\\d+)${HELD}`, "g"), (_, i: string) => held[Number(i)] ?? "");
  };
  return String(body ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => {
      const heading = HEADING.exec(line);
      return plain(heading ? heading[2]! : line).replace(/[ \t]+$/, "");
    })
    .join("\n");
}

/** The words of the drawing, tags taken off: what a test holds to the body. */
export function wordsOf(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}
