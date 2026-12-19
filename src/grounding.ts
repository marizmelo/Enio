/**
 * The grounding check: hard specifics in a reply must come from somewhere.
 *
 * "Don't make things up" cannot be enforced by prompt -- it is a sentence
 * the model completes patterns against, and the moment it has nothing
 * grounded to say is exactly the moment it produces a fluent invention
 * (watched happen: a resume with a fabricated employer, phone number and
 * email, none of which appeared in any file, tool output or message).
 *
 * What CAN be enforced is provenance of the checkable class: emails, phone
 * numbers, URLs, money, percentages and name-like proper nouns either
 * appear in the turn's sources or they came from the model's weights.
 * Prose paraphrase never trips this -- rewording is what a language model
 * is for. Specifics are precisely the class that must be copied, not
 * composed. Same transformation as everything else here: "is this true?"
 * is unanswerable, "does this string appear in the source?" is mechanical.
 *
 * Warn-only by design. A false positive costs a one-line notice the user
 * can ignore; blocking or rewriting on a false positive would cost a good
 * answer, which is worse. And only turns that read source material are
 * checked at all -- flagging ordinary conversation, or an explicitly
 * creative ask, would train the user to ignore the notice.
 */

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const URL = /\bhttps?:\/\/[^\s)>\]"']+|\b[\w-]+\.(?:com|org|net|io|dev|ai|app)\b(?:\/[^\s)>\]"']*)?/g;
/** At least 8 digits with phone punctuation, so versions and line numbers
 *  stay out. Compared digits-only, so formatting differences cannot hide a
 *  match or invent a miss. */
const PHONE = /(?:\+?\d[\d\s().-]{7,}\d)/g;
const MONEY = /[$€£]\s?\d[\d,.]*(?:\s?[kKmM])?/g;
const PERCENT = /\b\d+(?:\.\d+)?\s?%/g;

/** TitleCase runs of 2+ words ("TechNova Solutions", "Acme Corp"), allowing
 *  small joiners. Single words are far too noisy to check. */
const PROPER = /\b[A-Z][a-zA-Z]+(?:\s+(?:of|and|the|for|de|da|do)\s+|\s+)[A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+)*/g;

/** TitleCase sequences made only of these are document furniture -- section
 *  headings and label-speak the model legitimately composes when writing a
 *  new document -- not entities whose provenance matters. */
const GENERIC = new Set([
  "professional", "summary", "experience", "experiences", "skills", "skill",
  "key", "education", "work", "history", "contact", "information", "projects",
  "project", "certifications", "certification", "references", "reference",
  "cover", "letter", "objective", "profile", "highlights", "achievements",
  "recognition", "awards", "languages", "interests", "core", "technical",
  "additional", "relevant", "selected", "notable", "publications", "volunteer",
  "leadership", "management", "development", "engineering", "software",
  "senior", "junior", "lead", "principal", "staff", "step", "plan", "next",
  "final", "note", "notes", "overview", "introduction", "conclusion",
  "markdown", "format", "version", "table", "contents", "appendix",
]);

const digitsOf = (s: string) => s.replace(/\D/g, "");

function normalize(s: string): string {
  return s.toLowerCase().replace(/[\s ]+/g, " ").trim();
}

/**
 * Specifics in `reply` that appear nowhere in `sources`.
 *
 * Sources should be everything the turn could legitimately copy from: the
 * user's own words, tool outputs, attachments, the project's fields. Not
 * earlier model replies -- an invention repeated is still an invention, and
 * letting one turn's fabrication launder the next turn's is the exact hole
 * this exists to close.
 */
export function unsupportedSpecifics(reply: string, sources: string[]): string[] {
  const haystack = normalize(sources.join("\n"));
  const haystackDigits = sources.map((s) => digitsOf(s)).join("\n");

  const flagged: string[] = [];
  const seen = new Set<string>();
  const flag = (item: string) => {
    const key = normalize(item);
    if (!seen.has(key)) {
      seen.add(key);
      flagged.push(item.trim());
    }
  };

  for (const m of reply.match(EMAIL) ?? []) {
    if (!haystack.includes(normalize(m))) flag(m);
  }
  for (const m of reply.match(URL) ?? []) {
    if (!haystack.includes(normalize(m))) flag(m);
  }
  for (const m of reply.match(PHONE) ?? []) {
    const digits = digitsOf(m);
    if (digits.length >= 8 && !haystackDigits.includes(digits)) flag(m);
  }
  for (const m of reply.match(MONEY) ?? []) {
    if (!haystack.includes(normalize(m))) flag(m);
  }
  for (const m of reply.match(PERCENT) ?? []) {
    if (!haystack.includes(normalize(m))) flag(m);
  }
  for (const m of reply.match(PROPER) ?? []) {
    const words = m.split(/\s+/).map((w) => w.toLowerCase());
    // Entirely generic words: a heading, not an entity.
    if (words.every((w) => GENERIC.has(w))) continue;
    if (!haystack.includes(normalize(m))) flag(m);
  }

  return flagged;
}

/* ---------- names the evidence never gave ------------------------------- */

/**
 * Title Case runs of two or more words, with the small joiners names use.
 *
 * Two boundaries the first version lacked. A run may not begin inside a
 * token: "16GB RAM" gave "GB RAM", "macOS Sequoia" gave "OS Sequoia". And
 * a joiner must be a whole word: "Casa Norte offers" matched "of" and
 * became "Casa Norte of". The lookarounds are spelled out because \b is
 * ASCII-only here and takes "é" for a word boundary.
 */
const TITLE_RUN =
  /(?<![\p{L}\p{N}])(?:\p{Lu}[\p{L}'’-]+)(?:\s+(?:(?:de|da|do|dos|das|e|of|and|the)(?![\p{L}\p{N}'’-])|&|\p{Lu}[\p{L}'’-]+)){1,6}/gu;
const JOINERS = new Set(["de", "da", "do", "dos", "das", "e", "of", "and", "the", "&"]);
/** Bare labels the model heads a paragraph with. */
const NOT_A_NAME = /^(conclusion|summary|note|key points?|overview|sources?|answer|result|in short|tl ?dr)$/i;
/**
 * Words a run picks up from the sentence around a name: the pattern above
 * starts at any capital, so "Is Flamengo", "The Lucid Air" and "Casa Norte
 * and" all come back. They are taken off the span, not used to discard it:
 * discarding meant any invented name that followed "The" was never checked.
 */
const OPENER =
  /^(?:is|are|was|were|the|a|an|in|on|at|as|if|but|and|or|for|to|by|with|from|important|key|final|main|additional|note|here)(?![\p{L}\p{N}'’-])\s*/iu;
const TRAILER = /\s*(?<![\p{L}\p{N}'’-])(?:and|or|of|the|de|da|do|dos|das|e|&)$/iu;

/** One dash and one apostrophe: a model writes "0–0", the page "0-0". */
const sameMarks = (text: string) => text.replace(/[‐-―−]/g, "-").replace(/[‘’]/g, "'");

/** A span without the sentence words on either side of it. */
function trimmed(span: string): string {
  let out = span;
  for (;;) {
    const next = out.replace(OPENER, "").replace(TRAILER, "").trim();
    if (next === out) return out;
    out = next;
  }
}

const capitalised = (span: string) => span.split(/\s+/).filter((w) => /^\p{Lu}/u.test(w)).length;

/**
 * The words of a span that carry a name: its capitalised words, without
 * joiners and possessives. Lower-case words are the model's own wording
 * ("victory" for the page's "win"), and figures are not names -- every page
 * holds a 2, a 10 and a 2026, so their presence proves nothing, and a
 * figure the page gives in another language ("36ª rodada" for "36th
 * round") is not an invention.
 */
function nameWords(span: string): string[] {
  const out: string[] = [];
  for (const raw of span.split(/\s+/)) {
    const word = raw
      .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
      .replace(/'s$/i, "")
      .replace(/s'$/i, "s");
    if (!word || /\d/.test(word) || !/^\p{Lu}/u.test(word)) continue;
    if (JOINERS.has(word.toLowerCase())) continue;
    out.push(word.toLowerCase());
  }
  return out;
}

/**
 * Names a reply asserts that the evidence it was given never mentions.
 *
 * Watched happen: asked for the best architecture firm in Recife, the
 * researcher searched, was handed 6,500 characters of results, and named
 * three firms that appear in none of them -- in bold, with specialities.
 * The sources sat under the answer looking like support. A claim and an
 * invention are indistinguishable in prose; the one structural check
 * available is whether the entities the reply commits to exist in what it
 * read. Candidates are bold spans and Title Case runs of two or more
 * words. A name the user typed is theirs, not an invention.
 *
 * A name is known by its words, not by its phrase. The first version
 * wanted the phrase as typed, and on 66 labelled research turns
 * (DECISIONS.md, scripts/names-bench.mjs) that named 227 things as missing
 * of which 153 were not inventions: "South American" against "South
 * America's", "2026 Copa Libertadores" against "Copa Libertadores final
 * 2026", "Dell XPS 13 2026" against "Dell XPS 13 (2026)". It withdrew 16
 * of the 38 sound answers. So a span is supported when every capitalised
 * word in it is somewhere in the evidence, allowing another ending. On
 * the same turns that names 76 things, 24 of them wrongly, and withdraws
 * 4 of the 38.
 *
 * The cost is stated in the same numbers. A name assembled from words the
 * page uses about other things now passes ("Yahoo Finance" where the page
 * has a Yahoo and a finance), and 21 of the 28 answers that held a
 * material invention are withdrawn, where the phrase test withdrew 26.
 *
 * What neither version can see, measured on the same turns: most material
 * inventions are not names. They are specifications, quantities and wrong
 * accounts of what happened, and this check passes them.
 */
export function namesWithoutEvidence(reply: string, evidence: string[], question: string): string[] {
  const hay = sameMarks(evidence.join("\n") + "\n" + question).toLowerCase().replace(/\s+/g, " ");
  const words = new Set<string>();
  for (const w of hay.split(/[^\p{L}\p{N}-]+/u)) {
    if (!w) continue;
    words.add(w);
    for (const part of w.split("-")) {
      if (!part) continue;
      words.add(part);
      // A unit written against its number: "16gb" holds a "gb".
      for (const piece of part.split(/(?<=\d)(?=\p{L})|(?<=\p{L})(?=\d)/u)) if (piece) words.add(piece);
    }
  }
  const wordList = [...words];
  const known = (word: string): boolean => {
    if (words.has(word)) return true;
    if (word.length < 4) return false;
    // The same word with another ending: "american" for "america",
    // "brazilian" for "brazil". One begins the other, three letters apart
    // at most, and neither is short enough to begin half the dictionary.
    return wordList.some((w) => {
      if (w.length < 4) return false;
      const [short, long] = w.length <= word.length ? [w, word] : [word, w];
      return long.length - short.length <= 3 && long.startsWith(short);
    });
  };

  const spans = new Set<string>();
  const add = (text: string, kind: "bold" | "title") => {
    const name = trimmed(
      sameMarks(text)
        // A parenthesised acronym after a name is part of the same claim.
        .replace(/\s*\(\p{Lu}[\p{Lu}\p{N}]{1,5}\)\s*$/u, "")
        .replace(/[*_`"“”().,:;!?]/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    );
    // One capitalised word is a sentence start as often as a name, in any
    // alphabet: "Conclusão" is no more a name than "Conclusion".
    if (name.length < 3 || /^\p{Lu}\p{Ll}*$/u.test(name) || NOT_A_NAME.test(name)) return;
    // A run is a name by its capitals; with one left it was a sentence.
    if (kind === "title" && capitalised(name) < 2) return;
    spans.add(name);
  };
  for (const m of reply.matchAll(/\*\*([^*\n]{3,80})\*\*/g)) add(m[1]!.trim(), "bold");
  // No period inside a word: "Arquitetos. Estúdio" must be two runs, not one.
  for (const m of sameMarks(reply).matchAll(TITLE_RUN)) add(m[0]!.trim(), "title");

  const missing: string[] = [];
  for (const name of spans) {
    if (hay.includes(name.toLowerCase())) continue;
    const parts = nameWords(name);
    // No capitalised word at all: emphasis or a figure, not a name.
    if (parts.length === 0) continue;
    if (parts.every(known)) continue;
    missing.push(name);
  }
  return missing;
}

/**
 * Whether missing names withdraw the reply: any one is enough.
 *
 * Measured, because one stray name looked too thin to act on. Of the 25
 * labelled turns the check fires on, 11 have exactly one missing name, and
 * 9 of those 11 answers held a material invention all the same. Written
 * again from the sources, 8 of the 11 came out better, 3 the same and none
 * worse. Under the correction wording this replaced it was 3 better and 6
 * worse, so "two or more" was the right threshold then and is not now. If
 * the wording in agent.ts changes, this is the number to measure again.
 */
export function withdrawsForNames(missing: string[]): boolean {
  return missing.length > 0;
}

/* ------------------------------------------------ links nobody gave */

/**
 * A link in a reply against the links the turn was given.
 *
 * The owner's automation: a Web search step handed on three rescues by
 * name and three addresses, and the Prompt step after it, asked for "name
 * + short description + url link" of each, wrote a link for every name:
 * fluffbuddies.org/ragdolls, a Yolo County SPCA page, a path on the
 * breeder's site. None was in anything it had been shown, and a step
 * with no web tool has nowhere else to get one. Asked for a link it does
 * not hold, the model composes one from the name.
 *
 * Whether an address is real cannot be known from here. Whether it was
 * given can: an address is copied, never composed, so one that is in
 * nothing the turn was shown came from the weights. Held exactly, for the
 * reason a saved script is matched exactly: "the breeder's site" with a
 * path nobody gave is a page nobody saw. The start of a given address, up
 * to one of its slashes, counts as given: that is the site or the folder
 * the page is in.
 */
export const LINK_LEFT_OUT = "(link left out)";

const WRITTEN_LINK =
  /\[([^\]\n]+)\]\(\s*<?((?:https?:\/\/|www\.)[^)\s>]+)>?\s*\)|<(https?:\/\/[^>\s]+)>|((?:https?:\/\/|www\.)[^\s<>"'`]+)/gi;

/** Text as addresses are looked for in it: one case, no scheme, no www.
 *  Everywhere and not only at the start, for the address and for what it
 *  is looked for in alike: a sign-in link carries a second address inside
 *  it ("…&continue=https://…"), and with the two stripped differently a
 *  link copied exactly out of a message read as made up. */
const flat = (text: string): string =>
  text
    .toLowerCase()
    .replace(/https?:\/\//g, "")
    .replace(/\bwww\./g, "");

/** An address as it is compared: that, with no fragment and no closing slash. */
const comparable = (address: string): string =>
  flat(address)
    .replace(/#.*$/, "")
    .replace(/\/+$/, "");

/** A bare address with what a sentence put after it taken off: "see https://a.org/b)." is a.org/b. */
function addressOf(written: string): string {
  let out = written;
  for (;;) {
    const cut = out.replace(/[.,;:!?*_'"]+$/, "");
    // A closing bracket with no opening one inside the address is the sentence's.
    const closes = /[)\]]$/.test(cut) && !cut.includes(cut.endsWith(")") ? "(" : "[");
    const next = closes ? cut.slice(0, -1) : cut;
    if (next === out) return out;
    out = next;
  }
}

/** This computer's own addresses. "The server is at http://localhost:3000"
 *  is something an agent knows about what it started, not a page it was
 *  shown, and nobody is sent anywhere by one: of the owner's recorded
 *  turns, every link a coder's reply held was one of these. */
const THIS_COMPUTER = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(?::\d+)?(?:[/?]|$)/;

function wasGiven(address: string, haystack: string): boolean {
  const needle = comparable(address);
  if (!needle || THIS_COMPUTER.test(needle)) return true;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    const before = at > 0 ? haystack[at - 1]! : "";
    // "pet.com" is not given by "adoptapet.com", nor by "cats.pet.com".
    if (/[a-z0-9.-]/.test(before)) continue;
    const after = haystack[at + needle.length] ?? "";
    const next = haystack[at + needle.length + 1] ?? "";
    // Nor "a.org/b" by "a.org/bcd" or "a.org/b.html"; a full stop that
    // ends a sentence is not more of the address.
    if (/[a-z0-9_~%=&+-]/.test(after)) continue;
    if (after === "." && /[a-z0-9]/.test(next)) continue;
    return true;
  }
  return false;
}

/**
 * The reply with every link that is in none of `given` taken out, and the
 * addresses that were. A link written as markdown keeps its words; a bare
 * address becomes a few words that say one was left out, so "URL:" is not
 * left pointing at nothing. Nothing else of the reply is touched.
 */
export function heldToGivenLinks(reply: string, given: string[]): { reply: string; left: string[] } {
  const haystack = flat(given.join("\n"));
  const left: string[] = [];
  const leave = (address: string) => {
    if (!left.includes(address)) left.push(address);
  };
  const out = reply.replace(WRITTEN_LINK, (whole: string, label?: string, inMarkdown?: string, inAngles?: string, bare?: string) => {
    if (inMarkdown) {
      if (wasGiven(inMarkdown, haystack)) return whole;
      leave(inMarkdown);
      // A label that is itself the address says nothing once that is gone.
      return /^(?:https?:\/\/|www\.)/i.test(label!.trim()) ? LINK_LEFT_OUT : label!;
    }
    if (inAngles) {
      if (wasGiven(inAngles, haystack)) return whole;
      leave(inAngles);
      return LINK_LEFT_OUT;
    }
    const address = addressOf(bare!);
    if (wasGiven(address, haystack)) return whole;
    leave(address);
    return LINK_LEFT_OUT + bare!.slice(address.length);
  });
  return { reply: out, left };
}


/* ------------------------------ specifics the material never held */

const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_OF = new Map<string, number>();
MONTH_NAMES.forEach((name, i) => {
  MONTH_OF.set(name, i + 1);
  MONTH_OF.set(name.slice(0, 3), i + 1);
});
MONTH_OF.set("sept", 9);
/** Longest first, so "March" is not read as "Mar" with "ch" left over. */
const MONTH_WORDS = [...MONTH_OF.keys()].sort((a, b) => b.length - a.length);
const capital = (w: string) => w[0]!.toUpperCase() + w.slice(1);

type DateSeen = { label: string; start: number; end: number; months: number[]; days: number[]; year: number | null };

/**
 * The dates written in a text, whatever way they are written.
 *
 * A reply is read with the month capitalised ("May 5", never "may 5
 * people"); the material is read either way, because reading more dates
 * into the material can only pass a date, never name one.
 */
function datesIn(text: string, strict: boolean): DateSeen[] {
  const month = `(${(strict ? MONTH_WORDS.map(capital) : MONTH_WORDS).join("|")})(?![\\p{L}])\\.?`;
  const flags = strict ? "gu" : "giu";
  const seen: DateSeen[] = [];
  const taken = (start: number, end: number) => seen.some((d) => start < d.end && end > d.start);
  const add = (m: RegExpMatchArray, months: number[], days: number[], year: string | undefined) => {
    const start = m.index!;
    const end = start + m[0].length;
    if (taken(start, end)) return;
    if (months.some((x) => x < 1 || x > 12) || days.some((x) => x < 1 || x > 31)) return;
    const y = year === undefined ? null : year.length === 2 ? 2000 + Number(year) : Number(year);
    seen.push({ label: m[0].trim().replace(/[.,]$/, ""), start, end, months, days, year: y });
  };
  const monthOf = (word: string) => MONTH_OF.get(word.toLowerCase())!;
  for (const m of text.matchAll(/(?<![\d-])(\d{4})-(\d{1,2})-(\d{1,2})(?![\d-])/g)) add(m, [Number(m[2])], [Number(m[3])], m[1]);
  // A year is asked for here: "24/7" and "1/2 cup" are not dates. Which
  // number is the month depends on who wrote it, so both readings stand.
  for (const m of text.matchAll(/(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?![\d/])/g)) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a <= 12 && b <= 12) seen.push({ label: m[0], start: m.index!, end: m.index! + m[0].length, months: [a, b], days: [b, a], year: m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]) });
    else add(m, [a <= 12 ? a : b], [a <= 12 ? b : a], m[3]);
  }
  for (const m of text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${month}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![\\d:])(?:,?\\s+(\\d{4})(?!\\d))?`, flags))) add(m, [monthOf(m[1]!)], [Number(m[2])], m[3]);
  for (const m of text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}:.,])(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${month}(?:,?\\s+(\\d{4})(?!\\d))?`, flags))) add(m, [monthOf(m[2]!)], [Number(m[1])], m[3]);
  // A month and a year with no day.
  for (const m of text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${month},?\\s+(\\d{4})(?!\\d)`, flags))) add(m, [monthOf(m[1]!)], [], m[2]);
  return seen;
}

/** A number as written, in every way the same number is written. */
function numberForms(raw: string): string[] {
  const plain = (s: string) => s.replace(/^0+(?=\d)/, "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return [...new Set([plain(raw.replace(/,/g, "")), plain(raw.replace(/,/g, ".")), plain(raw.replace(/[.,]/g, ""))])];
}

/**
 * Words a summary is laid out with. A heading or a label the model
 * composed ("Key Takeaways", "Short Description") is no name, and it is in
 * nothing the step was given. They are handed to the name check as words
 * it may take for known, which leaves that check as it was measured.
 */
const LAYOUT_WORDS =
  "key takeaways takeaway top stories story picks pick quick summary summaries next steps step main points point final thoughts action items item " +
  "highlights highlight overview results result details detail short long brief description descriptions name names link links url urls source sources " +
  "note notes finding findings recommendation recommendations conclusion conclusions list lists option options pros cons what why how when where who " +
  "here are is the this that these those your our my today tomorrow yesterday morning afternoon evening night week weekly month monthly year daily " +
  "good hello dear hi thanks thank regards best sincerely subject title heading section part table contents introduction background context " +
  "important please update updates news report reports digest review reviews status plan plans goal goals task tasks question questions answer answers " +
  "first second third last new latest recent other more all total number price prices cost costs date dates time times location address contact " +
  "available availability not found none unknown yes no and or for with from about in on at by to of a an enio " +
  "monday tuesday wednesday thursday friday saturday sunday " +
  MONTH_WORDS.join(" ");

/**
 * What a reply states that nothing the step was given holds: names,
 * dates, numbers, addresses of mail and phone numbers.
 *
 * For a step whose input is closed. A Summarize step is handed its own
 * words and what the steps before it produced, and its work is to say
 * that again another way; the owner's word for it was that it should
 * transform and never make up. A model this size fills what it was asked
 * for and not handed: "name + short description + url link" over three
 * names came back with five links and a description for each. The links
 * are taken out (above), because an address is copied or it is wrong.
 * These are named and left in, because each check here can be wrong about
 * a transformation: a total the step added up, a date worked out from
 * another, a name the material spells another way. Naming costs a glance;
 * cutting a sentence that was right costs the answer.
 *
 * How each is compared is how it can be rewritten without being changed:
 *  - a date by its month and day, however it is written, and its year
 *    when it gives one; today's date is given, since every turn is told it
 *  - a number by its value, with or without separators or a currency
 *    sign; a count up to ten is not read (three items are "3 places" in
 *    nobody's material), nor is the number a list item opens with
 *  - a time, an address of mail and a phone number as written, the last
 *    by its digits
 *  - a name by namesWithoutEvidence, which was measured on research
 *    turns and not on these.
 *
 * What it cannot see is most of what the owner's run made up: "regularly
 * has Ragdoll kittens", about a page that said none were available, is
 * made of ordinary words. Run over that reply this names nothing.
 */
export function notInMaterial(reply: string, given: string[], now: Date = new Date()): string[] {
  const material = given.join("\n");
  const lower = material.toLowerCase();
  const out: string[] = [];
  const seen = new Set<string>();
  const name = (item: string) => {
    const key = item.toLowerCase().replace(/\s+/g, " ").trim();
    if (key && !seen.has(key)) {
      seen.add(key);
      out.push(item.replace(/\s+/g, " ").trim());
    }
  };
  // What has been read is blanked, so nothing is read twice: the day of a
  // date is not also a number, nor are the digits in a link.
  let text = reply.replace(WRITTEN_LINK, (hit) => " ".repeat(hit.length));
  const blank = (start: number, end: number) => {
    text = text.slice(0, start) + " ".repeat(end - start) + text.slice(end);
  };

  // A line at a time: a run of capitals is read across a line end, and a
  // heading over a name would come back as one name made of both.
  const evidence = [...given, LAYOUT_WORDS];
  const names = text.split("\n").flatMap((line) => (line.trim() ? namesWithoutEvidence(line, evidence, "") : []));

  for (const m of [...text.matchAll(EMAIL)]) {
    if (!lower.includes(m[0].toLowerCase())) name(m[0]);
    blank(m.index!, m.index! + m[0].length);
  }

  const today = { month: now.getMonth() + 1, day: now.getDate(), year: now.getFullYear() };
  const had = datesIn(material, false);
  const hadDays = new Set(had.flatMap((d) => d.months.flatMap((mo, i) => (d.days[i] === undefined ? [] : [`${mo}-${d.days[i]}`]))));
  hadDays.add(`${today.month}-${today.day}`);
  const hadMonths = new Set<number>([today.month, ...had.flatMap((d) => d.months)]);
  for (const [word, mo] of MONTH_OF) if (word.length > 3 && new RegExp(`(?<![\\p{L}])${word}(?![\\p{L}])`, "iu").test(material)) hadMonths.add(mo);
  const hadYears = new Set<number>([today.year, ...[...material.matchAll(/(?<!\d)(?:19|20)\d{2}(?!\d)/g)].map((m) => Number(m[0]))]);
  for (const d of datesIn(text, true)) {
    const dayGiven = d.days.length === 0 ? d.months.some((mo) => hadMonths.has(mo)) : d.months.some((mo, i) => hadDays.has(`${mo}-${d.days[i]}`));
    if (!dayGiven || (d.year !== null && !hadYears.has(d.year))) name(d.label);
    blank(d.start, d.end);
  }

  const clock = (s: string) => s.toLowerCase().replace(/\s+/g, "").replace(/^0(?=\d)/, "");
  const hadClocks = new Set([...material.matchAll(/(?<!\d)\d{1,2}:\d{2}(?!\d)/g)].map((m) => clock(m[0])));
  for (const m of [...text.matchAll(/(?<![\d:])(\d{1,2}:\d{2})(?![\d:])(\s?[ap]\.?m\.?(?![\p{L}]))?/giu)]) {
    if (!hadClocks.has(clock(m[1]!))) name(m[0]);
    blank(m.index!, m.index! + m[0].length);
  }

  const hadDigits = digitsOf(material);
  for (const m of [...text.matchAll(PHONE)]) {
    const digits = digitsOf(m[0]);
    if (digits.length < 8) continue;
    if (!hadDigits.includes(digits)) name(m[0]);
    blank(m.index!, m.index! + m[0].length);
  }

  const hadNumbers = new Set<string>();
  for (const m of material.matchAll(/\d+(?:[.,]\d+)*/g)) for (const form of numberForms(m[0])) hadNumbers.add(form);
  for (const m of material.matchAll(/\d+/g)) hadNumbers.add(m[0].replace(/^0+(?=\d)/, ""));
  for (const m of text.matchAll(/(?<![\p{L}\p{N}.,])([$€£]\s?)?(\d+(?:[.,]\d+)*)(\s?%)?/gu)) {
    const [whole, money, digits, percent] = m;
    const at = m.index!;
    const bare = !money && !percent && /^\d+$/.test(digits!);
    if (bare && Number(digits) <= 10) continue;
    if (bare && Number(digits) === today.year) continue;
    // The number a list item or a heading opens with is the model's own.
    const line = text.slice(text.lastIndexOf("\n", at - 1) + 1, at);
    if (bare && /^[\s#>*-]*\(?$/.test(line) && /^[.)](?:\s|$)/.test(text.slice(at + whole.length))) continue;
    if (!numberForms(digits!).some((form) => hadNumbers.has(form))) name(whole);
  }

  // Names last in what is listed and first in what is read: a name is
  // what a person looks for.
  return [...new Set([...names, ...out])];
}
