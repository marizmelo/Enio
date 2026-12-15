import { config } from "../config.js";
import { neutralizeControlTokens } from "../sanitize.js";
import { cosine, fromBlob, getDb, toBlob } from "./db.js";
import { embedBatch } from "./embed.js";
import { distinctiveTerms } from "./terms.js";

/**
 * About Enio: what the person writes about Enio himself, his tastes and
 * traits, kept on their computer and brought into a reply when a message
 * is about them.
 *
 * Not the persona field DECISIONS.md declined ("Personality is four
 * constraints on the reply"), and the three differences are the design:
 *
 *  - Written by the person and by nothing else. No tool, turn, automation
 *    or schedule writes here; a test walks the sources for that. The model
 *    describing itself is the self-judgement the mood and personality
 *    entries refused, and a taste it chose would be one more thing it says
 *    about itself with nothing behind it.
 *  - Recalled for the message, never every turn. Prose about the assistant
 *    in every prompt was what measured badly at 4B: whatever the prompt
 *    emphasises, the model becomes. A line here is shown when the message
 *    is near it, and only to the agent that talks (agent.ts): a taste of
 *    his must never choose what an action acts on.
 *  - Shown as plain statements in the third person, "Enio likes jazz.",
 *    which is how the identity lines say who made him, the wording that
 *    measured right there. Never "you are", and never "I": next to the
 *    facts about the person, "I like jazz" is a line a 4B reads as theirs.
 *
 * The person writes the end of a sentence that starts with his name, so
 * whose taste it is never depends on how it was phrased, and a rename
 * (ENIO_NAME) keeps every line true: the name is added when it is shown.
 */

/** One line, short enough to read at a glance and to cost little when shown. */
export const ENTRY_CHARS = 120;
/** A list a person can still read through; past it, forget one first. */
export const MAX_ENTRIES = 100;
/** Shown for a message that is near them: the closest few, never all. */
const RELATED_LIMIT = 3;
/** Shown when the message is about him as a whole, in the person's order. */
const SELF_LIMIT = 8;
const SELF_CHARS = 700;

/**
 * How near a message has to be for a line to come up, as cosine between
 * bge-small embeddings of the message as sent and of the line as stored
 * ("likes jazz"). Not as shown: "Enio likes jazz." puts the same name and
 * full stop on every line while the message says "you", and that form
 * found 7 related lines of 18 where the bare one found 15. Not the facts'
 * floor (0.25) either, which lets the top eight facts through almost
 * always: right for facts about the person, wrong for a taste that would
 * then ride along with every message.
 *
 * Two floors, because the two cost different things when wrong. Measured
 * by scripts/about-enio-pick-bench.mjs on ten made-up lines and the
 * routing bench's requests (15 December 2026):
 *
 * A question about a taste of his (TASTE_FLOOR): at 0.63, 8 of 9 found
 * their line, all 5 with no line came up empty and so are told nothing is
 * kept, and no wrong line came up. A wrong line costs little here, since
 * the section ends by saying it is all there is; an empty result is an
 * answer. The gap is narrow: the last wrong line scored 0.621 ("do you
 * like green?" against "likes jazz"). The miss: "what's your favourite
 * movie?" against "enjoys old science fiction films", 0.502.
 *
 * Anything else (RELATED_FLOOR): a line that comes up is a taste riding
 * along on a message that was not about it, and on the 4B that was a fact
 * made up: "good morning" brought up "loves rainy mornings" at 0.661 and
 * the reply said it was a lovely rainy morning. At 0.67 no message the
 * generalist answers in the bench carries a line, and 4 of 9 remarks that
 * should find theirs do ("it's raining again this morning", 0.758).
 * Read the table before moving either.
 */
export const TASTE_FLOOR = 0.63;
export const RELATED_FLOOR = 0.67;

export type EmbedFn = (texts: string[]) => Promise<(Float32Array | null)[]>;

export interface AboutEntry {
  id: number;
  /** As stored: the end of the sentence, "likes jazz" or "'s favourite colour is green". */
  text: string;
  /** As shown to the model and in the window: "Enio likes jazz." */
  sentence: string;
  createdAt: number;
  /** Turns whose memory carried this line. */
  used: number;
}

/** "likes jazz" → "Enio likes jazz."; "'s favourite…" → "Enio's favourite…". */
export function aboutSentence(text: string, name = config.agentName): string {
  return `${name}${text.startsWith("'s ") ? "" : " "}${text}.`;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const plain = (message: string) =>
  message.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();

/* ---------- what may be kept -------------------------------------------- */

/** "I like jazz" in a field that already says "Enio": whose taste, then? */
const FIRST_OR_SECOND_PERSON = /^(?:i|i'm|i've|i'd|i'll|me|my|mine|we|we're|our|you|you're|you've|your|yours)\b/i;

/**
 * Who made him and which model he runs on are said by the identity lines,
 * whose wording was measured three times per question; a line here that
 * said otherwise would argue with them in front of a model that sides with
 * whatever it read last. Read at the start of the line only, where such a
 * claim begins: "likes things made by hand" is a taste.
 */
const IDENTITY_CLAIMS = [
  /^(?:was |is |were |got )?(?:made|created|built|developed|trained|designed|programmed|coded|written|invented) by\b/i,
  /^(?:runs|is running|was running|is run|is based|was based|is built|was built|is trained|was trained) on\b/i,
  /^(?:is|was) (?:a |an |the )?(?:large |small )?(?:language model|llm|ai model)\b/i,
  /^(?:is|was) powered by\b/i,
];

/** The person's words made one line, his name taken off the front, and the
 *  full stop the sentence will be given taken off the end. */
export function cleanEntry(raw: string, name = config.agentName): string {
  let text = raw.replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
  text = text.replace(new RegExp(`^${escapeRe(name)}\\b[,:]?\\s*`, "i"), "");
  text = text.replace(/^'s\b\s*/i, "'s ");
  return text.replace(/[\s.!]+$/, "").trim();
}

/** Why a line cannot be kept, in words for the person, or null when it can. */
export function refusal(text: string, name = config.agentName): string | null {
  if (text.replace(/^'s\b\s*/, "").length < 2) return `Finish the sentence after ${name}, like “likes jazz”.`;
  if (text.length > ENTRY_CHARS) return `Keep it to one line of ${ENTRY_CHARS} characters or fewer.`;
  if (FIRST_OR_SECOND_PERSON.test(text)) return `Write it as the end of “${name} …”: “likes jazz”, not “I like jazz”.`;
  if (IDENTITY_CLAIMS.some((re) => re.test(text))) {
    return `${name} already says who made him and which model he runs on, and that is not changed here.`;
  }
  return null;
}

/* ---------- the person's list ------------------------------------------- */

interface Row {
  id: number;
  text: string;
  embedding: Buffer | null;
  created_at: number;
}

function rows(): Row[] {
  return getDb()
    .prepare(`SELECT id, text, embedding, created_at FROM about_enio ORDER BY id ASC`)
    .all() as Row[];
}

/**
 * How many traced turns carried each line. A count and not a judgement,
 * as facts have: a line shown forty times and one never shown are
 * different things to a person deciding what to keep. Matched with any
 * one-word name in front, so a line shown before a rename still counts.
 */
function uses(texts: string[], name: string): Map<string, number> {
  const counts = new Map(texts.map((t) => [t, 0]));
  if (texts.length === 0) return counts;
  const blocks = getDb()
    .prepare(`SELECT memory_block AS block FROM turns WHERE memory_block LIKE '%About %'`)
    .all() as Array<{ block: string }>;
  const shapes = texts.map((t) => ({
    text: t,
    exact: `- ${aboutSentence(t, name)}`,
    any: new RegExp(`^- \\S+${t.startsWith("'s ") ? "" : " "}${escapeRe(t)}\\.$`),
  }));
  for (const { block } of blocks) {
    const lines = block.split("\n").filter((l) => l.startsWith("- "));
    for (const s of shapes) {
      if (lines.some((l) => l === s.exact || s.any.test(l))) counts.set(s.text, (counts.get(s.text) ?? 0) + 1);
    }
  }
  return counts;
}

export function listAboutEnio(name = config.agentName): AboutEntry[] {
  const all = rows();
  const counted = uses(all.map((r) => r.text), name);
  return all.map((r) => ({
    id: r.id,
    text: r.text,
    sentence: aboutSentence(r.text, name),
    createdAt: r.created_at,
    used: counted.get(r.text) ?? 0,
  }));
}

/** What the window draws: the name the lines begin with, the lines, and how
 *  many of them a question about him as a whole is shown, so the page can
 *  say where that stops instead of guessing at the cap. */
export function aboutEnioView(): { name: string; entries: AboutEntry[]; asWhole: number } {
  const name = config.agentName;
  return { name, entries: listAboutEnio(name), asWhole: firstLines(rows(), name).length };
}

/**
 * Keep a line the person wrote. Refused, never mended past the obvious:
 * a line is what they will read in the list and what the model will be
 * shown, so it is theirs as written or it is not kept.
 */
export async function addAboutEnio(
  raw: string,
  embed: EmbedFn = embedBatch,
): Promise<{ added: true; entry: AboutEntry } | { added: false; reason: string }> {
  const name = config.agentName;
  // Defanged like everything else a model reads: the person's own message
  // could hold a control token too, but a line kept here is shown on every
  // related turn from now on, long after anybody remembers typing it.
  const text = neutralizeControlTokens(cleanEntry(raw, name));
  const why = refusal(text, name);
  if (why) return { added: false, reason: why };
  const db = getDb();
  const already = rows();
  if (already.some((r) => r.text.toLowerCase() === text.toLowerCase())) {
    return { added: false, reason: "That is already kept." };
  }
  if (already.length >= MAX_ENTRIES) {
    return { added: false, reason: `${MAX_ENTRIES} lines are kept already; forget one first.` };
  }
  // As stored, not as shown: see RELATED_FLOOR. It also leaves the
  // vector right when ENIO_NAME changes.
  const [vec] = await embed([text]).catch(() => [null]);
  const at = Date.now();
  const id = Number(
    db
      .prepare(`INSERT INTO about_enio (text, embedding, created_at) VALUES (?, ?, ?)`)
      .run(text, vec ? toBlob(vec) : null, at).lastInsertRowid,
  );
  return { added: true, entry: { id, text, sentence: aboutSentence(text, name), createdAt: at, used: 0 } };
}

export function forgetAboutEnio(id: number): boolean {
  return getDb().prepare(`DELETE FROM about_enio WHERE id = ?`).run(id).changes > 0;
}

/* ---------- what a message is asking ------------------------------------ */

/**
 * A message about him as a whole, where no one line is nearer than another:
 * "tell me about yourself" is far from "likes jazz" by any measure, and is
 * exactly when the person wants his lines heard. A closed list, narrow on
 * purpose; a message it misses still gets the lines that are near it.
 */
export function asksAboutEnio(message: string, name = config.agentName): boolean {
  const m = plain(message);
  const n = escapeRe(name.toLowerCase());
  return [
    /\btell me (?:a (?:little |tiny )?bit |a little |something |more |a few things )?about (?:yourself|you)\b(?!['’])/,
    /\b(?:describe|introduce) yourself\b/,
    /^(?:[a-z]+,? )?who are you\s*[?.!]*$/,
    /\bwhat are you like\b/,
    /\bwhat are you into\b/,
    /^(?:[a-z]+,? )?what (?:do you|kinds? of things do you|things do you) (?:like|love|enjoy)(?: to do| doing)?(?: for fun| in your (?:free|spare) time)?\s*[?.!]*$/,
    /\bwhat(?:'s| is| are) your (?:hobbies|hobby|interests|tastes|passions|likes|personality)\b/,
    new RegExp(`\\b(?:tell me about|who is|describe) ${n}\\b`),
    new RegExp(`\\bwhat is ${n} like\\b`),
  ].some((re) => re.test(m));
}

/** What "do you like …" may be followed by when the taste is not his to
 *  have: the person's work, this or that, being an assistant. */
const NOT_A_TASTE_OF_HIS =
  "(?:my|mine|this|that|these|those|the|it|its|them|our|his|her|their|what|how|when|where|which|who|me|us|him|you|your|yourself|working|helping|doing|being|talking|chatting|to (?:work|help|talk|chat))";

/**
 * A question about one taste of his, and how sure the words are that the
 * taste asked about is his.
 *
 * "his": "what's your favourite colour?", "do you have a favourite
 * band?", "what music do you like?", "are you into astronomy?". With
 * nothing kept near it the harness says so, and he says he has not picked
 * one: the person's choice, over the model answering however its training
 * answers.
 *
 * "perhaps": "do you like X?". As often an opinion asked about a thing
 * ("do you like React?", "do you like option 2?") as a taste of his, so it
 * is shown a line that is near it and is told nothing when none is: "I
 * have not picked one" is no answer to a question about option 2.
 *
 * A closed list. "do you like my logo?" is about the person's work and is
 * left alone, and so is "which do you prefer", which asks for advice.
 */
export function asksEnioTaste(message: string, name = config.agentName): "his" | "perhaps" | null {
  const m = plain(message);
  const n = escapeRe(name.toLowerCase());
  const his = [
    /\byour (?:all[- ]time |absolute |very |own )?fav(?:ou?rite|e)\b/,
    /\b(?:do|did) you (?:have|got) (?:a |any |an all[- ]time )?fav(?:ou?rite|e)s?\b/,
    /\bhave you got (?:a |any )?fav(?:ou?rite|e)s?\b/,
    /\bare you (?:a fan of|into|fond of|a [a-z]+ (?:person|fan))\b/,
    /\bwhat (?:kinds? of |sorts? of |types? of |genres? of )?[a-z]+(?: [a-z]+)? do you (?:like|love|enjoy)\b/,
    new RegExp(`\\b(?:does|do) ${n} (?:like|love|enjoy)\\b`),
    new RegExp(`\\b${n}'s fav(?:ou?rite|e)\\b`),
  ];
  if (his.some((re) => re.test(m))) return "his";
  return new RegExp(`\\bdo you (?:like|love|enjoy|dig|fancy) (?!${NOT_A_TASTE_OF_HIS}\\b)[a-z]`).test(m) ? "perhaps" : null;
}

/**
 * Whether this message is a question about him while lines about him are
 * kept, which makes it the generalist's ahead of the router (agent.ts).
 * His lines reach only the agent that talks, and the router sent "what
 * music do you like?" to the operator, on "music": the person who wrote
 * "likes jazz" was told he has no preferences. With no line kept, nothing
 * is routed differently.
 */
export function aboutHimAsked(message: string, name = config.agentName): boolean {
  try {
    if (!asksAboutEnio(message, name) && !asksEnioTaste(message, name)) return false;
    return (getDb().prepare(`SELECT COUNT(*) AS n FROM about_enio`).get() as { n: number }).n > 0;
  } catch {
    return false;
  }
}

/* ---------- what a message is shown -------------------------------------- */

/** The words that say a taste is had rather than what it is of. Every line
 *  holds one, so matching on them would bring every line up for every
 *  message that says "like". */
const TASTE_WORDS = new Set(["like", "likes", "love", "loves", "enjoy", "enjoys", "favourite", "favorite", "your", "yours", "fave"]);

const contentWords = (text: string, name: string) =>
  new Set(
    distinctiveTerms(text)
      .filter((w) => !TASTE_WORDS.has(w) && w !== name.toLowerCase())
      // A plural is its singular ("spaces", "space"); "glass" is not "glas".
      .map((w) => (/[^s]s$/.test(w) ? w.slice(0, -1) : w)),
  );

/**
 * The lines near a message. By embedding when there is one; otherwise by
 * the words a line and the message share, past the taste words, which is
 * the degraded form and knows nothing of what jazz has to do with music.
 * A line kept while embeddings were down is embedded on the first look
 * that has them, so it is not left to the degraded form for good.
 */
async function nearest(
  query: string,
  all: Row[],
  name: string,
  embed: EmbedFn,
  floor: number,
): Promise<{ texts: string[]; semantic: boolean }> {
  const missing = all.filter((r) => !r.embedding);
  const vectors = await embed([query, ...missing.map((r) => r.text)]).catch(() => [] as (Float32Array | null)[]);
  const qvec = vectors[0] ?? null;
  if (!qvec) {
    const asked = contentWords(query, name);
    const texts = all.filter((r) => [...contentWords(r.text, name)].some((w) => asked.has(w))).map((r) => r.text);
    return { texts: texts.slice(0, RELATED_LIMIT), semantic: false };
  }
  const update = getDb().prepare(`UPDATE about_enio SET embedding = ? WHERE id = ?`);
  missing.forEach((r, i) => {
    const vec = vectors[i + 1];
    if (vec) {
      r.embedding = toBlob(vec);
      update.run(r.embedding, r.id);
    }
  });
  const scored = all
    .map((r) => ({ text: r.text, score: r.embedding ? cosine(qvec, fromBlob(r.embedding)!) : -1 }))
    .filter((s) => s.score >= floor)
    .sort((a, b) => b.score - a.score);
  return { texts: scored.slice(0, RELATED_LIMIT).map((s) => s.text), semantic: true };
}

/** The first lines that fit, in the person's order. */
function firstLines(all: Row[], name: string): string[] {
  const out: string[] = [];
  let chars = 0;
  for (const r of all) {
    const line = aboutSentence(r.text, name).length + 3;
    if (out.length >= SELF_LIMIT || chars + line > SELF_CHARS) break;
    out.push(r.text);
    chars += line;
  }
  return out;
}

/**
 * The first line of his section. The lines are about Enio by name, which
 * is unmistakable where they sit, on the person's message; but shown five
 * of them, the 4B answered "tell me about yourself" in the third person
 * ("Enio is a private assistant… Enio likes jazz") where without them it
 * said "I am Enio". So the section says whose they are and how to say
 * them. Not "you are …": the lines stay facts, and this is the one rule.
 */
export const SECTION_HEAD = (name: string) => `Also true of ${name}, which is you. Say these as I, not as ${name}:`;
/**
 * What is said after his lines when the message asked about him: that they
 * are all there is, so he does not add a taste nobody gave him.
 */
export const NOTHING_ELSE = (name: string) => `Nothing else is kept about what ${name} likes.`;
/** What is said when a taste of his was asked about and none is kept. */
export const NOTHING_KEPT = (name: string) =>
  `About ${name}, which is you: nothing is kept about what you like on this, so you have not picked one yet. Say so as I, not as ${name}: "I haven't made up my mind on that yet."`;

function section(name: string, texts: string[], closed: boolean): string {
  return [SECTION_HEAD(name), ...texts.map((t) => `- ${aboutSentence(t, name)}`), ...(closed ? [NOTHING_ELSE(name)] : [])].join("\n");
}

/**
 * The part of this message's memory that is about him, or "" when there is
 * none. Looked up for every turn and used only by the agent that talks
 * (agent.ts decides). Reads and never writes, but for embedding a line
 * that had none. Anything wrong is no section: a turn is never lost to it.
 */
export async function aboutEnioFor(
  query: string,
  opts: { embed?: EmbedFn; name?: string } = {},
): Promise<string> {
  try {
    const all = rows();
    // Nothing written about him: nothing changes for a person who never
    // opened the page, including how a taste question is answered.
    if (all.length === 0) return "";
    const name = opts.name ?? config.agentName;
    if (asksAboutEnio(query, name)) return section(name, firstLines(all, name), true);
    const taste = asksEnioTaste(query, name);
    const near = await nearest(query, all, name, opts.embed ?? embedBatch, taste ? TASTE_FLOOR : RELATED_FLOOR);
    if (taste === "his") {
      // Without embeddings nothing knows that jazz is music, so a question
      // sure to be about his taste is shown every line that fits and the
      // model reads them.
      const texts = near.semantic ? near.texts : firstLines(all, name);
      return texts.length > 0 ? section(name, texts, true) : NOTHING_KEPT(name);
    }
    if (taste === "perhaps") return near.texts.length > 0 ? section(name, near.texts, true) : "";
    return near.texts.length > 0 ? section(name, near.texts, false) : "";
  } catch {
    return "";
  }
}

/**
 * The memory block with his part first: on a message about him it is the
 * part that matters, and the block is cut from the end when it is long.
 */
export function joinAboutEnio(memoryBlock: string, part: string): string {
  if (!part) return memoryBlock;
  const open = "<memory>\n";
  if (!memoryBlock) return `${open}${part}\n</memory>`;
  if (memoryBlock.startsWith(open)) return `${open}${part}\n\n${memoryBlock.slice(open.length)}`;
  return `${open}${part}\n</memory>\n\n${memoryBlock}`;
}
