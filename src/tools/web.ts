import { config } from "../config.js";
import { toolOutputChars } from "../model-settings.js";
import type { BuiltinTool } from "../types.js";
import { isBlockedHost, renderPage, playwrightAvailable } from "./browser.js";
import { markupText, nodeText } from "./page-text.js";
import { daysNews } from "../followup.js";
export { isBlockedHost };

/**
 * Web access.
 *
 * Search resolves through providers in priority order: a self-hosted SearXNG
 * instance, then Brave, then Tavily, then DuckDuckGo's own no-JavaScript
 * endpoint. The first three are chosen deliberately and win when configured;
 * the last needs nothing at all, which is the point of it.
 *
 * DuckDuckGo is last but not optional, because the alternative was worse than
 * a fragile provider: with no key and no Docker, `web_search` was withheld
 * entirely and the model was left to reach the web through `web_fetch` and
 * `browse` -- which means guessing a URL. Watching a 4B model guess
 * cnet.com/best-products/best-bluetooth-speakers-under-150-dollars, land on a
 * 404 and report that the page does not exist is what this exists to stop. A
 * search that sometimes fails beats a URL that is always a guess.
 *
 * Scraping Google or Bing is still deliberately not offered. They actively
 * defend against it and a headless browser only delays the breakage. DDG
 * publishes this endpoint for clients without JavaScript, it is plain HTML
 * over a plain fetch with no browser involved, and when it does break the
 * failure is one provider returning nothing rather than a wrong answer.
 */

interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

/* ---------- providers --------------------------------------------------- */

async function searxngSearch(query: string, count: number): Promise<SearchHit[]> {
  const url = new URL("/search", config.searxngUrl);
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");
  url.searchParams.set("language", "en");

  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });

  if (res.status === 403) {
    throw new Error(
      `SearXNG returned 403. JSON output is disabled by default — add "json" ` +
        `under search.formats in settings.yml and restart it.`,
    );
  }
  if (!res.ok) throw new Error(`SearXNG returned ${res.status}`);

  const data = (await res.json()) as any;
  return (data?.results ?? []).slice(0, count).map((r: any) => ({
    title: r.title ?? "",
    url: r.url ?? "",
    snippet: stripTags(r.content ?? ""),
  }));
}

async function braveSearch(query: string, count: number): Promise<SearchHit[]> {
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(count));
  const res = await fetch(url, {
    headers: { Accept: "application/json", "X-Subscription-Token": config.braveApiKey },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Brave search failed: ${res.status}`);
  const data = (await res.json()) as any;
  return (data?.web?.results ?? []).map((r: any) => ({
    title: r.title ?? "",
    url: r.url ?? "",
    snippet: stripTags(r.description ?? ""),
  }));
}

async function tavilySearch(query: string, count: number): Promise<SearchHit[]> {
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ api_key: config.tavilyApiKey, query, max_results: count }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Tavily search failed: ${res.status}`);
  const data = (await res.json()) as any;
  return (data?.results ?? []).map((r: any) => ({
    title: r.title ?? "",
    url: r.url ?? "",
    snippet: stripTags(r.content ?? ""),
  }));
}

export type SearchProvider = "searxng" | "brave" | "tavily" | "browser" | "duckduckgo";

export function activeProvider(): SearchProvider {
  if (config.searxngUrl) return "searxng";
  if (config.braveApiKey) return "brave";
  if (config.tavilyApiKey) return "tavily";
  // With nothing configured: the agent's own browser where it is
  // installed, and the plain page where it is not.
  if (config.searchBrowser && playwrightAvailable()) return "browser";
  return "duckduckgo";
}

/**
 * A search made in the agent's own browser.
 *
 * The owner asked for it the day DuckDuckGo's plain page turned their
 * computer away: that endpoint is for clients that cannot run scripts, and
 * a dozen searches in a minute were answered with a puzzle for a person.
 * A search page loaded in a browser is what the engine expects to serve.
 * Three were tried in the agent's Chromium that day, one search each:
 * Bing answered with results, Google with a CAPTCHA, DuckDuckGo's own
 * site with none. So it is Bing. Nothing here answers a CAPTCHA or hides
 * what the browser is: a page that asks for a person is a search that was
 * turned away, said as that (SEARCH_TURNED_AWAY), and the plain page is
 * tried in its place.
 *
 * Through renderPage, which is stateless: no cookie is kept and the
 * agent's logins are not sent, so a search is nobody's session. It costs
 * some seconds where the plain page cost a fifth of one.
 */
const BING = "https://www.bing.com/search";
const BING_ASKS_FOR_A_PERSON = /id=["']b_captcha|class=["'][^"']*\bcaptcha\b|verify (?:that )?you(?:'| a)re (?:a )?human|one last step/i;

/** Bing wraps a result's address: "…/ck/a?…&u=a1<base64url>&…". */
export function unwrapBing(href: string): string {
  try {
    const url = new URL(href, BING);
    if (!/(^|\.)bing\.com$/.test(url.hostname) || !url.pathname.startsWith("/ck/")) return url.href;
    const u = url.searchParams.get("u") ?? "";
    if (!u.startsWith("a1")) return "";
    const decoded = Buffer.from(u.slice(2).replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    if (!/^https?:\/\//.test(decoded)) return "";
    // Bing's own mark on some addresses, which names the session that
    // searched: not part of where the result is.
    const clean = new URL(decoded);
    clean.searchParams.delete("msockid");
    return clean.href;
  } catch {
    return "";
  }
}

/** Exported for tests, as the DuckDuckGo parse is: the page's shape is the
 *  fragile half. Adverts are rows of their own class and are never read. */
export async function parseBing(html: string, count: number): Promise<SearchHit[]> {
  const { parseHTML } = await import("linkedom");
  const { document } = parseHTML(html);
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  for (const row of Array.from(document.querySelectorAll("li.b_algo")) as any[]) {
    if (hits.length >= count) break;
    const link = row.querySelector("h2 a[href]");
    if (!link) continue;
    const url = unwrapBing(String(link.getAttribute("href") ?? ""));
    if (!/^https?:\/\//.test(url) || /(^|\.)bing\.com$/.test(hostOf(url)) || seen.has(url)) continue;
    seen.add(url);
    const snippet = row.querySelector(".b_caption p, p.b_lineclamp2, p.b_lineclamp3, p.b_lineclamp4, p");
    hits.push({
      title: String(link.textContent ?? "").replace(/\s+/g, " ").trim(),
      url,
      snippet: String(snippet?.textContent ?? "").replace(/\s+/g, " ").trim(),
    });
  }
  return hits;
}

async function browserSearch(query: string, count: number): Promise<SearchHit[]> {
  const { html } = await renderPage(`${BING}?${new URLSearchParams({ q: query })}`, {
    waitFor: "li.b_algo, li.b_no, #b_captcha",
    timeoutMs: 20_000,
  });
  const hits = await parseBing(html, count);
  if (hits.length === 0 && BING_ASKS_FOR_A_PERSON.test(html)) throw new Error(SEARCH_TURNED_AWAY);
  return hits;
}

/**
 * DuckDuckGo's HTML-only endpoint, which exists for clients that cannot run
 * JavaScript and is therefore a plain document rather than an app.
 *
 * Parsed with regular expressions on purpose. A DOM parser here would be more
 * correct and no more durable -- the thing that breaks is the class names, not
 * the nesting -- and this is one page shape, not arbitrary HTML.
 *
 * Sponsored rows are dropped. They are marked as such in the markup, and an
 * advert presented to a model as a search result is an advert it will
 * summarise as a recommendation.
 */
const DDG_LITE = "https://lite.duckduckgo.com/lite/";
const RESULT_LINK = /<a[^>]+href=["']([^"']+)["'][^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>/i;
const RESULT_SNIPPET = /<td[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/i;

/**
 * DuckDuckGo turning searches away: the page it serves then is a puzzle
 * for a person ("Select all squares containing a duck"), with HTTP 202 and
 * no results. Parsed as a page of results it was "No results for …", which
 * is false, and the model read it as there being nothing to find: asked
 * for the day's news, it searched five more times in eight seconds, each
 * one a reason to be turned away longer, and answered that the date was
 * "outside the scope of available data". So it is told apart and said, and
 * for a few minutes after one no search is sent at all.
 */
export const SEARCH_TURNED_AWAY =
  "The search engine is turning this computer's searches away for now (it is asking for a human check, which happens after several searches in a short time). " +
  "Nothing was searched, so this says nothing about what is on the web. It usually lifts within minutes to an hour. " +
  "Do not search again in this turn: say that the search could not be made, and answer nothing from memory as if it had been.";
export const turnedAway = (status: number, html: string): boolean => status === 202 || /anomaly-modal|complete the following challenge/i.test(html);
const HOLD_OFF_MS = 3 * 60_000;
let turnedAwayUntil = 0;
/** For tests: the hold is one variable for the process. */
export const forgetTurnedAway = (): void => {
  turnedAwayUntil = 0;
};

async function duckduckgoSearch(query: string, count: number): Promise<SearchHit[]> {
  if (Date.now() < turnedAwayUntil) throw new Error(SEARCH_TURNED_AWAY);
  const res = await fetch(`${DDG_LITE}?${new URLSearchParams({ q: query })}`, {
    headers: {
      // A real browser string. The endpoint serves a different, emptier page
      // to something that announces itself as a script.
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36",
      "accept-language": "en-US,en;q=0.9",
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`DuckDuckGo returned HTTP ${res.status}`);
  const html = await res.text();
  if (turnedAway(res.status, html)) {
    turnedAwayUntil = Date.now() + HOLD_OFF_MS;
    throw new Error(SEARCH_TURNED_AWAY);
  }
  return parseDuckDuckGo(html, count);
}

/** Exported for tests: the parse is the fragile half, and it should be
 *  checkable against a saved page rather than against the live web. */
export function parseDuckDuckGo(html: string, count: number): SearchHit[] {
  const hits: SearchHit[] = [];
  let pending: SearchHit | null = null;
  for (const row of html.split(/<tr\b/i)) {
    const sponsored = /class=["']?result-sponsored/.test(row);
    const link = RESULT_LINK.exec(row);
    if (link) {
      pending = null;
      if (sponsored) continue;
      const url = unwrapRedirect(decodeEntities(link[1]!));
      // Everything DDG links to itself is navigation, help or an ad.
      if (!/^https?:\/\//.test(url) || /(^|\.)duckduckgo\.com/.test(hostOf(url))) continue;
      pending = { title: decodeEntities(stripTags(link[2]!)), url, snippet: "" };
      hits.push(pending);
      continue;
    }
    // The snippet is in a sibling row, so it attaches to the link just seen.
    const snippet = RESULT_SNIPPET.exec(row);
    if (snippet && pending && !sponsored) {
      pending.snippet = decodeEntities(stripTags(snippet[1]!));
      pending = null;
    }
  }
  return hits.slice(0, count);
}

/** DDG wraps outbound links as /l/?uddg=<encoded>. The real URL is the point. */
function unwrapRedirect(href: string): string {
  const wrapped = /[?&]uddg=([^&]+)/.exec(href);
  const url = wrapped ? decodeURIComponent(wrapped[1]!) : href;
  return url.startsWith("//") ? `https:${url}` : url;
}

/** The host, or "" when the string is not a URL at all. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

async function runSearch(query: string, count: number): Promise<SearchHit[]> {
  switch (activeProvider()) {
    case "searxng": return searxngSearch(query, count);
    case "brave":   return braveSearch(query, count);
    case "tavily":  return tavilySearch(query, count);
    case "browser": {
      // Everything degrades: a browser that will not start, a page whose
      // shape moved, or a search turned away there, and the plain page is
      // asked instead. What it answers is the answer, a refusal included.
      try {
        const hits = await browserSearch(query, count);
        if (hits.length > 0) return hits;
      } catch {
        /* the plain page is next */
      }
      return duckduckgoSearch(query, count);
    }
    default:        return duckduckgoSearch(query, count);
  }
}

/* ---------- extraction -------------------------------------------------- */

/** One line of text from a fragment of markup: a title, a snippet. */
function stripTags(html: string): string {
  return markupText(html).replace(/\s+/g, " ").trim();
}

/**
 * Content extraction using Firefox reader mode's algorithm, which scores DOM
 * nodes by text density and link ratio to find the actual article. Much better
 * than tag-stripping, which cannot tell a nav sidebar from a paragraph.
 *
 * Readability chooses the article; it does not write the text. Its own
 * `textContent` is the article's text nodes end to end, with nothing where
 * the page had a cell boundary, a list item or a line break, so the element
 * it chose is read by `nodeText` instead (page-text.ts has the cases). That
 * is why the serializer hands back the element and not its markup.
 *
 * When Readability declines — it returns null on pages with no article-like
 * structure, which is common for docs sites and search results, and those
 * still have text worth reading — the whole body is read the same way,
 * without its navigation. The pattern reader is under that, for a page the
 * parser itself cannot take.
 */
export async function extractReadable(
  html: string,
  url: string,
): Promise<{ title: string; text: string; byReadability: boolean }> {
  try {
    const [{ parseHTML }, { Readability }] = await Promise.all([
      import("linkedom"),
      import("@mozilla/readability"),
    ]);
    const { document } = parseHTML(html);
    // Readability resolves relative links against this.
    const base = document.createElement("base");
    base.setAttribute("href", url);
    document.head?.appendChild(base);

    const article = new Readability(document as never, {
      charThreshold: 200,
      serializer: (el) => el,
    }).parse();
    const text = article?.content ? nodeText(article.content) : "";
    if (text.length > 200) return { title: article?.title ?? "", text, byReadability: true };

    // Readability edits the document it is given, so the fallback reads a
    // fresh parse, not what was left of this one.
    const whole = nodeText(parseHTML(html).document, { dropChrome: true });
    if (whole) return { title: titleOf(html), text: whole, byReadability: false };
  } catch {
    /* fall through to the pattern reader */
  }
  return { title: titleOf(html), text: htmlToText(html), byReadability: false };
}

/**
 * Where the lines of a page's text lead: the links whose own words are in
 * the text the model is shown, each with its address.
 *
 * A front page read as text is headlines with nowhere to go. Asked for "a
 * link to the news", a step wrote an address for each from the outlet's name
 * and a number, every one a 404, and the check that holds a step to the
 * links it was given took them out: right, and no help. The address has to
 * be given for there to be one to copy.
 *
 * Narrow, because it rides on every search: a link is listed only when its
 * words are at least four and stand whole in the text shown (a headline,
 * not "Home" or "Europe"), with an address short enough to copy right, and
 * a few at most. An article's page has next to none of those, so the cost
 * is a front page's.
 */
export async function linksNamedIn(
  html: string,
  base: string,
  shown: string,
  most: number,
): Promise<Array<{ text: string; href: string }>> {
  try {
    const { parseHTML } = await import("linkedom");
    const { document } = parseHTML(html);
    const flat = (t: unknown) => String(t ?? "").replace(/\s+/g, " ").trim();
    const text = flat(shown);
    const found: Array<{ text: string; href: string }> = [];
    const seen = new Set<string>();
    for (const a of Array.from(document.querySelectorAll("a[href]")) as any[]) {
      if (found.length >= most) break;
      // A card is one link round a headline and its summary: the headline
      // names it.
      const head = a.querySelector?.("h1,h2,h3,h4,h5,h6,[role=heading]");
      const label = flat(head ? head.textContent : a.textContent);
      // Up to a long headline's length: capped at 120, a story whose
      // headline ran to 150 was shown with no address, and asked for a
      // link to it the model composed one.
      if (label.length > 200 || label.split(" ").length < 4 || !text.includes(label)) continue;
      let href: string;
      try {
        href = new URL(String(a.getAttribute("href") ?? ""), base).href;
      } catch {
        continue;
      }
      if (!/^https?:\/\//.test(href) || href.length > 160) continue;
      if (seen.has(href) || seen.has(label)) continue;
      seen.add(href);
      seen.add(label);
      found.push({ text: label, href });
    }
    return found;
  } catch {
    return [];
  }
}

/**
 * A front page read as what it is: its headlines, each with where it leads
 * and the line of summary its card carries.
 *
 * A front page read as an article is its menus. Asked for the day's news,
 * the search read three outlets' front pages and handed over "Fox News
 * Media / Fox Business / Fox Nation …" and five links to video players;
 * the model then opened all five front pages itself, forty thousand
 * characters of them, and its reply ran into one word repeated to the
 * token ceiling. What a front page holds for a reader is a list of
 * stories, so that is what is taken: a link whose words are a headline
 * (five words or more, or marked as a heading), that leads to a page of
 * the same site which is not a section, a player or a profile. In the
 * page's own order, which is the outlet's ranking.
 */
const NOT_A_STORY = /\/(?:videos?|watch|live|live-news|live-tv|tv|shows?|audio|podcasts?|newsletters?|profiles?|authors?|people|by|tags?|topics?|hub|section|category|games?|account|subscribe|login|signin|about|contact|help|terms|privacy|careers|advertis\w*|shop|store|coupons?|deals?|weather|sports-betting|select|underscored|vault|photos?|galleries|gallery|press-?room)(?:\/|$)/i;

export interface Headline {
  text: string;
  href: string;
  /** The card's own line under the headline, when it has one. */
  dek: string;
}

export async function headlinesOf(html: string, base: string, most: number): Promise<Headline[]> {
  try {
    const { parseHTML } = await import("linkedom");
    const { document } = parseHTML(html);
    const flat = (t: unknown) => String(t ?? "").replace(/\s+/g, " ").trim();
    // Read with the separators a reader sees: a kicker and its headline are
    // two boxes, and end to end they were "War updateZelenskyy says".
    const said = (el: any) => {
      try {
        return flat(nodeText(el));
      } catch {
        return flat(el?.textContent);
      }
    };
    const site = hostOf(base).replace(/^www\./, "");
    const found: Headline[] = [];
    const seen = new Set<string>();
    for (const a of Array.from(document.querySelectorAll("a[href]")) as any[]) {
      if (found.length >= most) break;
      const head = a.querySelector?.("h1,h2,h3,h4,[role=heading]");
      const inHead = Boolean(a.closest?.("h1,h2,h3,h4,[role=heading]"));
      const label = said(head ?? a)
        .replace(/^(?:slide \d+|for subscribers|live updates?|watch|video|analysis|opinion|exclusive|breaking(?: news)?)\s*[:|•-]?\s+/i, "")
        .replace(/^[•·|-]\s*/, "");
      const words = label.split(" ").length;
      if (label.length > 200 || words < (head || inHead ? 4 : 6)) continue;
      // A picture's credit is a link's words on some front pages.
      if (/\bgetty\b|photo illustration|illustration by|\bvia (?:ap|reuters|afp)\b|\/ (?:ap|afp|reuters)\b/i.test(label)) continue;
      let url: URL;
      try {
        url = new URL(String(a.getAttribute("href") ?? ""), base);
      } catch {
        continue;
      }
      if (!/^https?:$/.test(url.protocol)) continue;
      const host = url.hostname.replace(/^www\./, "");
      if (host !== site && !host.endsWith(`.${site}`)) continue;
      // A story's address is deeper or longer than a section's.
      const parts = url.pathname.split("/").filter(Boolean);
      const last = parts.at(-1) ?? "";
      if (parts.length === 0 || (parts.length < 2 && last.length < 24) || NOT_A_STORY.test(url.pathname)) continue;
      url.hash = "";
      const href = url.href;
      if (href.length > 200) continue;
      const key = label.toLowerCase();
      if (seen.has(href) || seen.has(key)) continue;
      seen.add(href);
      seen.add(key);
      // The card's line of summary: a paragraph in the nearest small box
      // round the link. Small, because the next box up is the whole column.
      let dek = "";
      const own = String(a.getAttribute("href") ?? "");
      for (let box = a.parentElement, up = 0; box && up < 4 && !dek; box = box.parentElement, up++) {
        if (flat(box.textContent).length > 600) break;
        // A box that links anywhere else is more than this story's card,
        // and a paragraph in it is as likely the next story's.
        const others = (Array.from(box.querySelectorAll?.("a[href]") ?? []) as any[]).some((o) => String(o.getAttribute("href") ?? "") !== own);
        if (others) break;
        for (const p of Array.from(box.querySelectorAll?.("p") ?? []) as any[]) {
          const line = said(p);
          if (line.length >= 40 && line.length <= 320 && !line.includes(label) && !label.includes(line)) {
            dek = line;
            break;
          }
        }
      }
      found.push({ text: label, href, dek });
    }
    return found;
  } catch {
    return [];
  }
}

/** The list as it stands under a page's text. Not numbered and not shaped
 *  like a search result: sources.ts reads those lines as results. */
export const addressesUnder = (links: Array<{ text: string; href: string }>): string =>
  links.length === 0
    ? ""
    : `\nAddresses for the lines above (a link in your reply is one of these, copied):\n` +
      links.map((l) => `- ${l.text}\n  ${l.href}`).join("\n");

function titleOf(html: string): string {
  return stripTags(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "");
}

/** Crude but dependency-free fallback extraction. */
export function htmlToText(html: string): string {
  return decodeEntities(markupText(html, { dropChrome: true }));
}

function decodeEntities(s: string): string {
  const named: Record<string, string> = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–",
  };
  return s
    .replace(/&([a-z]+);/gi, (m, name: string) => named[name.toLowerCase()] ?? m)
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, c: string) => String.fromCodePoint(parseInt(c, 16)));
}

/* ---------- host safety ------------------------------------------------- */

// isBlockedHost lives in browser.ts (the network layer both fetch and the
// live session share) and is re-exported below, so this module's callers and
// tests keep importing it from here.
function parseTarget(raw: string): URL | string {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return `Error: "${raw}" is not a valid URL.`;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "Error: only http and https URLs are supported.";
  }
  if (isBlockedHost(parsed.hostname)) return "Error: that host is not permitted.";
  return parsed;
}

function clip(text: string): string {
  const cap = toolOutputChars();
  if (text.length <= cap) return text;
  return text.slice(0, cap) + `\n\n[truncated]`;
}

/* ---------- tools ------------------------------------------------------- */

const searchTool: BuiltinTool = {
  name: "web_search",
  description:
    "Search the web and get back a ranked list of titles, URLs and snippets. Use this to find pages; use web_fetch to read one.",
  origin: "builtin",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "The search query." },
      count: { type: "number", description: "How many results (1-10). Default 5." },
    },
    required: ["query"],
  },
  async run(args) {
    const query = String(args.query ?? "").trim();
    if (!query) return "Error: empty query.";
    const count = Math.min(10, Math.max(1, Number(args.count ?? 5) || 5));
    try {
      const hits = await runSearch(query, count);
      if (hits.length === 0) return `No results for "${query}".`;

      const list = hits
        .map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}\n   ${h.snippet.slice(0, 300)}`)
        .join("\n\n");

      // The day's news is read as front pages; anything else, or front
      // pages that gave too little, as pages.
      const read = (daysNews(query) !== null ? await readFrontPages(hits) : "") || (await readTopResults(hits));
      return read ? `${list}\n\n${read}` : list;
    } catch (err) {
      return `Search failed: ${(err as Error).message}`;
    }
  },
};

/**
 * Read the top few results, in the same call that found them.
 *
 * A search returns titles and one-line snippets, which is enough to *choose* a
 * page and nowhere near enough to answer from. The intended sequence is search
 * then fetch, and a model this size reliably stops after the first step and
 * writes a summary of the snippets -- which reads like an answer, cites real
 * pages, and is assembled from search-engine blurbs rather than from anything
 * the pages actually say.
 *
 * So the second step is not left to the model. This is the same closed-list
 * move as everything else here: a decision it gets wrong becomes something it
 * does not have to make. It costs one round of fetches, which is cheaper than
 * the follow-up turn it replaces.
 *
 * Bounded hard, because the context budget is small and measured -- three
 * pages at 1500 characters is roughly 1k tokens on top of the list. Failures
 * are silent: a page that will not load simply is not quoted, and the list on
 * its own is what the model had before.
 */
const READ_TOP = 3;
const READ_CHARS = 1500;
/** Addresses under one page read by a search; a page fetched by name, twice
 *  that. */
const READ_LINKS = 6;

/**
 * The day's news: the top results are outlets' front pages, and each is
 * read as its headlines (headlinesOf). Up to FRONT_PAGES of them, the
 * first that give a few stories each; an outlet that turns a plain request
 * away (some answer 401 or 403) is passed over for the next. With too few
 * stories in all, nothing is returned and the results are read as pages,
 * as for any other search.
 */
const FRONT_PAGES = 4;
const FRONT_HEADLINES = 5;
export const FRONT_PAGES_HEAD =
  "Today's stories, read off these outlets' front pages: each has its headline, its address, and where the page gave one a line about it. " +
  "Answer from this list; these pages do not need to be opened again. A story in your reply is one of these, with its address copied exactly.";

export function frontPagesText(pages: Array<{ title: string; url: string; headlines: Headline[] }>): string {
  return (
    `${FRONT_PAGES_HEAD}\n\n` +
    pages
      .map(
        (p) =>
          `--- ${p.title ? `${p.title} — ` : ""}${p.url}\n` +
          p.headlines.map((h) => `- ${h.text}\n  ${h.href}${h.dek ? `\n  About it: ${h.dek.slice(0, 200)}` : ""}`).join("\n"),
      )
      .join("\n\n")
  );
}

async function readFrontPages(hits: SearchHit[]): Promise<string> {
  const read = await Promise.all(
    hits.slice(0, FRONT_PAGES + 2).map(async (hit) => {
      const target = parseTarget(hit.url);
      if (typeof target === "string") return null;
      try {
        const res = await fetch(target, {
          headers: { "User-Agent": "enio/0.1 (+local)" },
          signal: AbortSignal.timeout(10_000),
          redirect: "follow",
        });
        if (!res.ok || !(res.headers.get("content-type") ?? "").includes("html")) return null;
        const headlines = await headlinesOf(await res.text(), target.href, FRONT_HEADLINES);
        return headlines.length >= 3 ? { title: hit.title.split(/\s+[|:–-]\s+/)[0]!.slice(0, 60), url: hit.url, headlines } : null;
      } catch {
        return null;
      }
    }),
  );
  const pages = read.filter((p): p is NonNullable<typeof p> => p !== null).slice(0, FRONT_PAGES);
  if (pages.reduce((n, p) => n + p.headlines.length, 0) < 5) return "";
  return frontPagesText(pages);
}

async function readTopResults(hits: SearchHit[]): Promise<string> {
  const pages = await Promise.all(hits.slice(0, READ_TOP).map((hit) => readArticle(hit)));
  const usable = pages.filter((p): p is string => p !== null);
  if (usable.length === 0) return "";
  return `Page contents — answer from these, not from the snippets above.\n\n${usable.join("\n\n")}`;
}

async function readArticle(hit: SearchHit): Promise<string | null> {
  // Through the same guard a hand-typed URL goes through. These addresses come
  // from a search engine, so they are exactly the untrusted case it exists for.
  const target = parseTarget(hit.url);
  if (typeof target === "string") return null;
  try {
    const res = await fetch(target, {
      headers: { "User-Agent": "enio/0.1 (+local)" },
      signal: AbortSignal.timeout(10_000),
      redirect: "follow",
    });
    if (!res.ok) return null;
    if (!(res.headers.get("content-type") ?? "").includes("html")) return null;

    const html = await res.text();
    const { text } = await extractReadable(html, target.href);
    const trimmed = text.trim();
    // Under a paragraph means the extractor found navigation, not an article.
    if (trimmed.length < 200) return null;
    const clipped = trimmed.slice(0, READ_CHARS);
    const leads = addressesUnder(await linksNamedIn(html, target.href, clipped, READ_LINKS));
    return `--- ${hit.url}\n${clipped}${trimmed.length > READ_CHARS ? "\n…" : ""}${leads}`;
  } catch {
    return null;
  }
}

const fetchTool: BuiltinTool = {
  name: "web_fetch",
  description:
    "Fetch a web page and return its main article text, with navigation and boilerplate removed. Fast. If the result looks empty or the page needs JavaScript, use web_fetch_rendered instead.",
  origin: "builtin",
  parameters: {
    type: "object",
    properties: { url: { type: "string", description: "Absolute http(s) URL." } },
    required: ["url"],
  },
  async run(args) {
    const target = parseTarget(String(args.url ?? ""));
    if (typeof target === "string") return target;
    try {
      const res = await fetch(target, {
        headers: { "User-Agent": "enio/0.1 (+local)" },
        signal: AbortSignal.timeout(20_000),
        redirect: "follow",
      });
      if (!res.ok) return `Fetch failed: HTTP ${res.status}`;

      const type = res.headers.get("content-type") ?? "";
      const body = await res.text();
      if (!type.includes("html")) return clip(`${target.href}\n\n${body}`);

      const { title, text } = await extractReadable(body, target.href);
      if (text.trim().length < 100) {
        return (
          `${target.href}\n\n[Very little text extracted — this page probably renders ` +
          `its content with JavaScript. Try web_fetch_rendered.]\n\n${text}`
        );
      }
      const page = clip(`${title ? title + "\n" : ""}${target.href}\n\n${text}`);
      return page + addressesUnder(await linksNamedIn(body, target.href, page, READ_LINKS * 2));
    } catch (err) {
      return `Fetch failed: ${(err as Error).message}`;
    }
  },
};

const renderedFetchTool: BuiltinTool = {
  name: "web_fetch_rendered",
  description:
    "Fetch a web page using a real browser, running its JavaScript first. Slower than web_fetch — use it only when web_fetch returned little or no text, or the page is an app rather than a document.",
  origin: "builtin",
  parameters: {
    type: "object",
    properties: {
      url: { type: "string", description: "Absolute http(s) URL." },
      wait_for: {
        type: "string",
        description: "Optional CSS selector to wait for before reading the page.",
      },
    },
    required: ["url"],
  },
  async run(args) {
    const target = parseTarget(String(args.url ?? ""));
    if (typeof target === "string") return target;
    try {
      const { html, status } = await renderPage(target.href, {
        waitFor: args.wait_for ? String(args.wait_for) : undefined,
      });
      // Same reason as browse: a rendered 404 is a page like any other to a
      // browser, and its error template reads as content to the model.
      if (status >= 400) {
        return (
          `Rendered fetch failed: HTTP ${status} — there is no page at ${target.href}. ` +
          `Use web_search to find the right URL.`
        );
      }
      const { title, text } = await extractReadable(html, target.href);
      return clip(`${title ? title + "\n" : ""}${target.href}\n\n${text}`);
    } catch (err) {
      return `Rendered fetch failed: ${(err as Error).message}`;
    }
  },
};

export function buildWebTools(): BuiltinTool[] {
  // Always offered now: there is a provider that needs no configuration, so
  // there is no state in which searching is impossible while fetching is not.
  const tools: BuiltinTool[] = [searchTool, fetchTool];
  if (playwrightAvailable()) tools.push(renderedFetchTool);
  return tools;
}
