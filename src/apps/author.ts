import { createHash } from "node:crypto";
import { apiProviders, askProvider, cloudChat, isApiProvider } from "../cloud.js";
import { ModelUnreachableError, complete, repairJson } from "../model.js";
import { currentModelLabel } from "../model-settings.js";
import { neutralizeControlTokens } from "../sanitize.js";
import { DESIGN_TYPES, TEMPLATES, defaultViews, normalizeDesign, offeredViews, slug, type Design, type DesignType, type DesignView, type TemplateId } from "./design.js";
import { DOES_DEFAULT_CRON, DOES_MAX, NOT_OVER_A_CHANGE, applyAuthored, getDraft, type Does, type SaveResult } from "./drafts.js";
import { iconFor } from "./icons.js";
import { loadApps, shippedManifests } from "./manifest.js";
import { APP_CAPS } from "./schema/app.js";

/**
 * A model fills in a draft from a description.
 *
 * It is the outbox again, pointed at the builder: the model writes, a
 * person keeps. What a model writes here lands on a DRAFT (drafts.ts),
 * which is nothing until a person presses Add app, and it is reached only
 * by an authed route a person's press calls. No tool, no step of an
 * automation and no schedule comes here, and app-author.test.ts reads the
 * sources to hold that.
 *
 * A model is asked for very little. It says what the app keeps: the things,
 * their fields, and each field's kind from a closed list, and one sentence
 * a person might say to it, which the editor shows as "how you would ask"
 * for the person to change. It never writes an id, a formula, a word, the
 * guide or what a view shows; design.ts writes all of those, for a design a person typed and
 * for one a model wrote alike. So the worst a bad answer can do is name a
 * field badly, which the person sees in the editor before anything exists.
 *
 * An answer is read field by field, never refused whole for one bad part.
 * A kind that is not on the list is looked up or made text, a choice with
 * nothing to choose from is made text, and each such thing is said in a
 * note. What the checker would refuse (check.ts) is mended here too, so
 * the editor never opens on a list of faults the person did not make.
 *
 * Enio's model is the default and a cloud model is never what it falls
 * back to. When Enio's model cannot draft, the run ends on a sentence that
 * says so. A cloud model answers only when the person chose it, and what
 * it is sent is the text of one function (`cloudText`), the same text the
 * window showed before the press.
 */

/* ───────────────────────────────────────────────────────── the answer ── */

/** The kinds of field as a model is asked for them: plain words, in the
 *  order of DESIGN_TYPES, which is how one becomes the other. */
export const OUTLINE_TYPES = ["text", "long text", "number", "yes/no", "date", "date and time", "choice", "choices", "email", "web address", "phone", "person", "belongs to"] as const;

export interface OutlineField {
  label: string;
  type: DesignType;
  options?: string[];
  /** belongs_to: what one of the other thing is called. */
  to?: string;
}
export interface OutlineThing {
  one: string;
  many: string;
  /** A field's label, or null for entries. */
  calledBy: string | null;
  fields: OutlineField[];
}
export interface OutlineView {
  template: TemplateId;
  thing: string;
  field?: string;
  label?: string;
}
export interface Outline {
  name: string;
  /** One thing a person would say to the app, or "" when the answer gave
   *  none that can be kept. */
  example?: string;
  things: OutlineThing[];
  views: OutlineView[];
  /** What the app does by itself, for a description of something that
   *  happens: the instruction a model wrote or the description as typed,
   *  and the schedule the harness read off the words. */
  does?: Does;
}

export interface ReadOutline {
  ok: true;
  outline: Outline;
  notes: string[];
  cut: boolean;
}
export type OutlineResult = ReadOutline | { ok: false; reason: string };

/**
 * Other words a model uses for a kind of field.
 *
 * PROVISIONAL. This is a guess at what the model writes, made before any
 * answer of its was read. scripts/build-bench.mjs prints every kind that
 * fell through to text; that list is what revises this one.
 *
 * "time" is not here on purpose. It read as a date and time, and a run's
 * time is "25:30" or "45 minutes": a form with a day-and-hour field refuses
 * every one of those. Text with its note is what a word this open gets.
 * The four in words are the prompt's own glosses for a kind, which can only
 * mean that kind.
 */
export const TYPE_SYNONYMS: Readonly<Record<string, DesignType>> = {
  string: "text",
  "short text": "text",
  name: "text",
  paragraph: "long_text",
  notes: "long_text",
  note: "long_text",
  description: "long_text",
  textarea: "long_text",
  integer: "number",
  int: "number",
  float: "number",
  decimal: "number",
  money: "number",
  currency: "number",
  amount: "number",
  price: "number",
  boolean: "yes_no",
  bool: "yes_no",
  checkbox: "yes_no",
  tick: "yes_no",
  done: "yes_no",
  "yes or no": "yes_no",
  "true/false": "yes_no",
  datetime: "date_time",
  timestamp: "date_time",
  select: "choice",
  dropdown: "choice",
  enum: "choice",
  status: "choice",
  category: "choice",
  option: "choice",
  tags: "choices",
  "multi select": "choices",
  multiselect: "choices",
  list: "choices",
  url: "web_address",
  link: "web_address",
  website: "web_address",
  telephone: "phone",
  tel: "phone",
  "phone number": "phone",
  "email address": "email",
  contact: "person",
  people: "person",
  reference: "belongs_to",
  relation: "belongs_to",
  "link to": "belongs_to",
};

/** A kind as it is compared: "Yes / No", "yes_no" and "yes-no" are one. */
const kindKey = (text: string): string => text.toLowerCase().replace(/[\s_\-/]+/g, "");
const KINDS = new Map<string, DesignType>();
OUTLINE_TYPES.forEach((word, i) => {
  KINDS.set(kindKey(word), DESIGN_TYPES[i]!);
  KINDS.set(kindKey(DESIGN_TYPES[i]!), DESIGN_TYPES[i]!);
});
const ALSO = new Map<string, DesignType>(Object.entries(TYPE_SYNONYMS).map(([word, type]) => [kindKey(word), type]));

/** design.ts's maxima for the same strings. They are not exported there,
 *  and what is cut here is cut again by normalizeDesign, so a number that
 *  drifts apart costs nothing but an earlier cut. */
const MAX = { name: 80, noun: 60, label: 120, option: 60, viewLabel: 60, example: 120 } as const;

/** drafts.ts refuses a design this far over before it makes it whole. An
 *  answer is refused at the same counts, before any work per field. */
const READ_MAX = { things: 50, fields: 200, options: 200, views: 200 } as const;

const NOTHING_KEPT = "It did not describe anything to keep.";
const TOO_LARGE = "That answer was too large to be an app.";
const NOT_READ = "The answer was not something an app can be made from.";
const CUT_SHORT = "The answer was cut off before it was finished, so nothing was drafted from it.";

/** How cloud.ts marks an answer that ran out of room or stopped early.
 *  Written again because they are private there. app-author.test.ts sends
 *  a cut-off stream through the real askProvider, which is what would
 *  notice the two apart. */
const CLOUD_MARKS = ["[The answer was cut off here: it reached the length limit.]", "[The answer stopped here before it was finished.]"];

const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;

/**
 * A value of the shape given back as the value: "<field name>", or the
 * dots of `[ ... ]`. The harness wrote every one of those into the prompt,
 * so one that comes back whole says the question was not answered there.
 * Only whole: "<3" and "A <b> C" are somebody's words.
 */
const GIVEN_BACK = /^(?:<[^<>]*>|\.{3,}|\u2026)$/;
/** Defanged first: a control token on its own is not a placeholder, it is a token. */
const unfolded = (text: string): string => neutralizeControlTokens(text.replace(UNSEEN, " ")).replace(/\s+/g, " ").trim();
const givenBack = (value: unknown): boolean => typeof value === "string" && GIVEN_BACK.test(unfolded(value));

/**
 * A string of the answer as it is kept: one line, no control token, cut to
 * its maximum. Every label ends up in the keeper's prompt on later turns
 * (check.ts says where), and a cloud model's answer is text from outside
 * like any fetched page.
 *
 * A placeholder of the prompt's own shape is kept as nothing, so what
 * drops an empty label or an empty choice drops it too.
 */
function line(value: unknown, max: number): string {
  const text = typeof value === "string" ? value : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
  const flat = unfolded(text);
  if (GIVEN_BACK.test(flat)) return "";
  if (flat.length <= max) return flat;
  // Not through the middle of a pair: half of one is a character nothing draws.
  return flat.slice(0, max).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
}

const squeeze = (text: string): string => text.replace(/\s+/g, " ").trim();
const quoted = (text: string): string => `"${line(text, 40)}"`;
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const record = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const article = (noun: string): string => `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;

/** "A, B and C", and past six names the rest as a count: a note is read, not scrolled. */
function listed(names: string[]): string {
  const shown = names.slice(0, 6).map((n) => line(n, 40));
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  return shown.length <= 1 ? (shown[0] ?? "") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)!}`;
}

/* ───────────────────────────────────────────────────── finding the JSON ── */

/**
 * One object of the text, walked bracket by bracket from its opening brace.
 * `end` is where it closes, or null when the text runs out first. `kept` is
 * then the text cut back to the last thing or field that did close, with
 * what was still open closed after it: what a reply that hit the token
 * ceiling had finished saying.
 *
 * `deep` is how far in a field sits: 4 in a reply that holds things (the
 * reply, its things, a thing, its fields), 2 in one that holds fields. An
 * object further in is one of a field's choices, and cutting back to it
 * kept a field that never closed with the choices it had got to.
 */
function walk(text: string, start: number, salvage: boolean, deep: number): { end: number | null; kept: string | null } {
  const stack: string[] = [];
  let inString = false;
  let last: { end: number; open: string[] } | null = null;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") stack.push(ch);
    else if (ch === "}" || ch === "]") {
      // A closer for something that is not open: this is not JSON from here on.
      if (stack.at(-1) !== (ch === "}" ? "{" : "[")) break;
      stack.pop();
      if (stack.length === 0) return { end: i + 1, kept: null };
      if (salvage && ch === "}" && stack.length <= deep && stack.at(-1) === "[") last = { end: i + 1, open: [...stack] };
    }
  }
  if (!last) return { end: null, kept: null };
  const closers = last.open.reverse().map((open) => (open === "{" ? "}" : "]"));
  return { end: null, kept: `${text.slice(start, last.end)}${closers.join("")}` };
}

type Parsed = { ok: true; value: unknown; cut: boolean } | { ok: false; reason: string };

/** A reply past this is not one the local model wrote, and the walk that
 *  keeps a cut-off one copies its stack at every closed object. */
const SALVAGE_MAX = 60_000;

/**
 * The object a reply holds, whatever is around it: a fence, a sentence
 * before, a remark after. Finding it is not repair, so it is done for a
 * cloud answer too. Everything after that is for Enio's model only: a
 * trailing comma or a Python None mended (repairJson), and a reply that
 * was cut off kept as far as it closed.
 */
function parseReply(text: string, opts: { repair: boolean; truncated?: boolean }, holds: "things" | "fields" = "things"): Parsed {
  if (!opts.repair && (opts.truncated === true || CLOUD_MARKS.some((mark) => text.includes(mark)))) return { ok: false, reason: CUT_SHORT };
  const tryParse = (source: string): { value: unknown } | null => {
    try {
      return { value: JSON.parse(source) as unknown };
    } catch {
      return null;
    }
  };
  // Mended once for each span: repairJson reads the whole text every time
  // it is called, and "{}" is how it says there was nothing to mend.
  const mended = (source: string): { value: unknown } | null => {
    const fixed = repairJson(source);
    return fixed !== "{}" ? tryParse(fixed) : null;
  };
  let at = text.indexOf("{");
  // A brace in the sentence before the answer is not the answer. A few are
  // stepped over; a reply that is all braces is not searched for ever.
  for (let tries = 0; at >= 0 && tries < 8; tries++) {
    // Past the first brace, only what is shaped like the answer is taken.
    // Stepping into a cut-off answer finds one of its own things, whole,
    // and that is not the answer.
    const taken = (read: { value: unknown } | null): read is { value: unknown } => {
      const inner = read ? record(read.value) : null;
      return read !== null && (tries === 0 || (inner !== null && holds in inner));
    };
    const { end, kept } = walk(text, at, opts.repair && text.length <= SALVAGE_MAX, holds === "things" ? 4 : 2);
    if (end !== null) {
      const whole = text.slice(at, end);
      const read = tryParse(whole) ?? (opts.repair ? mended(whole) : null);
      if (taken(read)) return { ok: true, value: read.value, cut: false };
      at = text.indexOf("{", end);
      continue;
    }
    if (opts.repair) {
      // It never closes. A stray quote can hide the brace that closed it, so
      // the span to the last brace is tried before anything is cut away.
      const lastBrace = text.lastIndexOf("}");
      if (lastBrace > at) {
        const read = mended(text.slice(at, lastBrace + 1));
        if (taken(read)) return { ok: true, value: read.value, cut: opts.truncated === true };
      }
      if (kept) {
        const read = tryParse(kept) ?? mended(kept);
        if (taken(read)) return { ok: true, value: read.value, cut: true };
      }
    }
    // An opening brace in the sentence before, never closed: the answer may start at the next one.
    at = text.indexOf("{", at + 1);
  }
  return { ok: false, reason: NOT_READ };
}

/* ─────────────────────────────────────────────────────────── mending ── */

/**
 * What a MODEL may say a row is called by: one line somebody wrote out as
 * a name. Narrower than the editor, which lets a person pick a date or a
 * number, and on purpose. A row told a second time under a title that is
 * already there is a change to the first (src/tools/records.ts), so a gym
 * log a model called by its Date kept one workout a day and wrote the next
 * one over it, with the card as the only warning. Getting this wrong the
 * other way costs a name the person picks in the editor; getting it wrong
 * this way costs rows.
 *
 * A person is on the list: the author makes it plain text, and ticking it
 * into a row of Contacts afterwards is the editor's own rule, with its own
 * note (normalizeDesign).
 */
const CAN_NAME: ReadonlySet<DesignType> = new Set(["text", "email", "web_address", "phone", "person"]);
const NO_NAME: ReadonlySet<string> = new Set(["", "none", "nothing", "null"]);
/** The other ways a model says "entries" where a label was asked for:
 *  "null for entries", "N/A", "none (entries)", a dash. Read only once the
 *  string has turned out not to be a label, and it changes one thing:
 *  nothing is said, because nothing was got wrong. */
const SAYS_ENTRIES = /\b(?:null|none|nothing|entr(?:y|ies))\b|\bn\/a\b|^na$|^[^\p{L}\p{N}]*$/iu;
/** How a note ends when a thing lost what it was called by: the way back
 *  is one choice in the editor, under the thing. */
const PICK_A_NAME = "Choose what they are called by if they have names.";

/** A field's choices as they came: a list, or one string with commas in it. */
const optionList = (raw: unknown): unknown[] => (Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : []);

/** A noun: lowercase, because it is written into sentences ("one book"),
 *  unless it holds a capital inside a word, which is a name (iPhone, DVD). */
function noun(value: unknown, say: (note: string) => void): string {
  const given = line(value, MAX.noun);
  // Through line() again, as everything is that has had a character taken
  // out: `<|im_"start|>` is not a control token until the quote has gone.
  const bare = line(given.replaceAll('"', ""), MAX.noun);
  const out = /\p{L}\p{Lu}/u.test(bare) ? bare : bare.toLowerCase();
  if (bare !== given && out) say(`A double quote was taken out of ${quoted(out)}.`);
  return out;
}

/**
 * The values normalizeDesign will store these options under: the label's
 * slug, stepped when it is taken (`assign` in design.ts). Worked out here
 * because the checker refuses an option whose label reads as another's
 * stored value, and that can only be seen with the values in hand.
 */
function storedAs(labels: string[]): string[] {
  const used = new Set<string>();
  return labels.map((label) => {
    const base = slug(label) || "option";
    let value = base;
    for (let n = 2; used.has(value); n++) value = `${base}_${n}`;
    used.add(value);
    return value;
  });
}

/** A field's choices as they can be kept. Each rule is one of the
 *  checker's refusals (textIssues in check.ts), mended instead. */
function choicesOf(raw: unknown, label: string, say: (note: string) => void): string[] {
  let out: string[] = [];
  const seen = new Set<string>();
  for (const item of optionList(raw)) {
    const inner = record(item);
    const given = line(inner ? (inner.label ?? inner.value ?? inner.name) : item, 400);
    // A form is read back by splitting on ", " and on " → " (callOf in
    // src/tools/records.ts), so neither can be inside one choice.
    const text = line(given.replace(/ ?, /g, " / ").replace(/ → /g, " to "), MAX.option);
    if (!text || seen.has(text.toLowerCase())) continue;
    if (text !== line(given, MAX.option)) say(`A choice of ${quoted(label)} is written ${quoted(text)} now: a comma or an arrow cannot be kept inside one.`);
    seen.add(text.toLowerCase());
    out.push(text);
  }
  for (;;) {
    const at = new Map(storedAs(out).map((value, i) => [value, i]));
    const clash = out.findIndex((text, i) => (at.get(text.toLowerCase()) ?? i) !== i);
    if (clash < 0) break;
    say(`The choice ${quoted(out[clash]!)} of ${quoted(label)} was left out: it reads the same as another one.`);
    out = out.filter((_, i) => i !== clash);
  }
  return out;
}

interface Rough {
  one: string;
  many: string;
  given: unknown;
  fields: OutlineField[];
}

/**
 * A parsed answer made into something a design can be built from, or the
 * one sentence that says why not. Nothing here refuses for a single bad
 * part: a field is mended or dropped and the rest is kept.
 */
/**
 * A sentence a model wrote for "how you would ask", as it is kept: one
 * line, with no quotation mark of any kind, because the router's prompt
 * writes it between two (check.ts). The marks go first and the line is made
 * after, so what is left is defanged as it stands: taken out afterwards, a
 * quote inside a control token would leave the token (CLAUDE.md).
 *
 * Too short to be something a person would say, or with no letter in it, it
 * is kept as nothing and the harness writes one instead (exampleFor). No
 * note either way: the sentence is shown in the editor, where it is read.
 */
function spoken(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = line(value.replace(/["\u201C\u201D\u201E\u00AB\u00BB]/g, ""), MAX.example);
  return text.length >= 4 && /\p{L}/u.test(text) ? text : "";
}

function mend(value: unknown, cut: boolean): OutlineResult {
  const root = record(value);
  const rawThings = root && Array.isArray(root.things) ? root.things : null;
  if (!root || !rawThings || rawThings.length === 0) return { ok: false, reason: NOTHING_KEPT };
  const rawViews = Array.isArray(root.views) ? root.views : [];
  const fieldsOf = (thing: unknown): unknown[] => {
    const fields = record(thing)?.fields;
    return Array.isArray(fields) ? fields : [];
  };
  const optionsOf = (field: unknown): unknown[] => optionList(record(field)?.options);
  const tooMany = (thing: unknown): boolean => fieldsOf(thing).length > READ_MAX.fields || fieldsOf(thing).some((f) => optionsOf(f).length > READ_MAX.options);
  if (rawThings.length > READ_MAX.things || rawViews.length > READ_MAX.views || rawThings.some(tooMany)) return { ok: false, reason: TOO_LARGE };

  const notes: string[] = [];
  const said = new Set<string>();
  const say = (note: string): void => {
    if (said.has(note)) return;
    said.add(note);
    notes.push(note);
  };

  const givenName = line(root.name, MAX.name);
  const name = line(givenName.replaceAll('"', ""), MAX.name);
  if (name !== givenName && name) say(`A double quote was taken out of the app's name.`);

  const example = spoken(root.example);

  const things: Rough[] = [];
  const ones = new Set<string>();
  for (const item of rawThings) {
    // A list of words is a list of things with nothing said about them yet.
    const t = typeof item === "string" ? { one: item } : record(item);
    if (!t) continue;
    // Under `name` too, which is where a field's label is also looked for.
    const one = noun(t.one ?? t.singular ?? t.name, say);
    const many = noun(t.many ?? t.plural, say);
    const rawFields = fieldsOf(t);
    if (!one && !many && rawFields.length === 0) continue;
    if (one && ones.has(one.toLowerCase())) {
      say(`Two things were both called ${quoted(one)}, so the second was left out.`);
      continue;
    }
    if (one) ones.add(one.toLowerCase());
    const called = many || one || "these";

    const fields: OutlineField[] = [];
    const labels = new Set<string>();
    for (const entry of rawFields) {
      const f = typeof entry === "string" ? { label: entry } : record(entry);
      if (!f) continue;
      const givenLabel = line(f.label ?? f.name, MAX.label);
      // A form's lines are `- <label>: <value>` and are read back at the colon.
      const label = line(givenLabel.replaceAll(":", ""), MAX.label);
      if (!label) continue;
      if (label !== givenLabel) say(`A colon was taken out of the field name ${quoted(label)}.`);
      if (labels.has(label.toLowerCase())) {
        say(`${quoted(label)} came twice for ${called}, so the second was left out.`);
        continue;
      }
      labels.add(label.toLowerCase());

      let type: DesignType = "text";
      // A kind nobody knows, as it is said back. The shape's own
      // "<a type from the list>" is no kind at all, and is not quoted.
      let cameAs = "";
      if (typeof f.type === "string" && f.type.trim()) {
        const known = KINDS.get(kindKey(f.type)) ?? ALSO.get(kindKey(f.type));
        if (known) type = known;
        else cameAs = line(f.type, 40);
      }
      // A list to choose from on a field that came as text, or as nothing
      // Enio has, is a choice: the list is what was said about it, and it
      // was dropped without a word while only a choice was asked for one.
      if (type === "text" && choicesOf(f.options, label, () => {}).length >= 2) {
        type = "choice";
        say(`${quoted(label)} came with a list to choose from, so it is a choice.`);
      } else if (cameAs) say(`${quoted(label)} was kept as text (it came as ${quoted(cameAs)}).`);
      const field: OutlineField = { label, type };
      if (type === "choice" || type === "choices") {
        const options = choicesOf(f.options, label, say);
        if (options.length > 0) field.options = options;
        else {
          field.type = "text";
          say(`${quoted(label)} was kept as text: it came as a choice with nothing to choose from.`);
        }
      }
      if (type === "belongs_to") field.to = line(line(f.to, MAX.noun).replaceAll('"', ""), MAX.noun);
      fields.push(field);
    }
    // Every part of it came to nothing: an empty label, or the shape's own
    // placeholders. A thing with no name and nothing to fill in is not one.
    if (!one && !many && fields.length === 0) continue;
    things.push({ one, many, given: t.called_by ?? t.calledBy, fields });
  }
  if (things.length === 0) {
    // The shape given back as the answer is an answer that was not read,
    // which is asked again; "nothing to keep" is the model saying this is
    // not an app, and that is said to the person as such.
    const echoes = (item: unknown): boolean => {
      const t = record(item);
      if (!t) return givenBack(item);
      return [t.one, t.singular, t.name, t.many, t.plural].some(givenBack) || fieldsOf(t).some((f) => givenBack(record(f) ? (record(f)!.label ?? record(f)!.name) : f));
    };
    return { ok: false, reason: rawThings.some(echoes) ? NOT_READ : NOTHING_KEPT };
  }

  // What a field belongs to is looked for once every thing has its name.
  things.forEach((thing, i) => {
    thing.fields = thing.fields.flatMap((field) => {
      if (field.type !== "belongs_to") return [field];
      const to = (field.to ?? "").toLowerCase();
      const target = to ? things.findIndex((t) => t.one.toLowerCase() === to || t.many.toLowerCase() === to) : -1;
      if (target < 0) {
        say(`${quoted(field.label)} was kept as text: ${to ? `it belongs to ${quoted(field.to!)}, which is not one of the things here` : "the answer did not say what it belongs to"}.`);
        return [{ label: field.label, type: "text" as const }];
      }
      if (target === i) {
        say(`${quoted(field.label)} was left out: ${article(thing.one || "thing")} cannot belong to another of its own kind here.`);
        return [];
      }
      return [{ ...field, to: things[target]!.one || things[target]!.many }];
    });
  });

  const outlineThings = things.map((thing): OutlineThing => {
    const called = thing.many || thing.one || "these";
    let calledBy: string | null = null;
    if (typeof thing.given === "string" && !NO_NAME.has(thing.given.trim().toLowerCase())) {
      const wanted = line(line(thing.given, MAX.label).replaceAll(":", ""), MAX.label);
      const field = thing.fields.find((f) => same(f.label, wanted));
      // Kept only when it is a field that is a name. Anything else is
      // entries, never "the first text field": the model did not say that
      // one, and expenses called by "What on" lose the second coffee.
      if (field && CAN_NAME.has(field.type)) calledBy = field.label;
      else if (field) say(`The answer called ${called} by ${quoted(field.label)}, which is not a name, so each is its own entry. ${PICK_A_NAME}`);
      else if (wanted && !SAYS_ENTRIES.test(wanted)) say(`The answer called ${called} by ${quoted(wanted)}, which is not one of their fields, so each is its own entry. ${PICK_A_NAME}`);
    }
    return { one: thing.one, many: thing.many, calledBy, fields: thing.fields };
  });

  const views: OutlineView[] = [];
  for (const item of rawViews) {
    const v = record(item);
    if (!v) continue;
    const label = line(v.label, MAX.viewLabel);
    const template = typeof v.template === "string" ? v.template.trim().toLowerCase().replace(/[\s-]+/g, "_") : "";
    if (!(TEMPLATES as readonly string[]).includes(template)) {
      say(`${label ? `The view ${quoted(label)}` : "A view"} is of a kind Enio does not have, so it was left out.`);
      continue;
    }
    const field = line(v.field, MAX.label);
    views.push({ template: template as TemplateId, thing: line(v.thing, MAX.noun), ...(field ? { field } : {}), ...(label ? { label } : {}) });
  }

  if (cut) {
    const n = outlineThings.length;
    notes.unshift(`The answer was cut off: ${n} ${n === 1 ? "thing was" : "things were"} read, check nothing is missing.`);
  }
  return { ok: true, outline: { name, ...(example ? { example } : {}), things: outlineThings, views }, notes, cut };
}

/** `repair` is true for Enio's model only (repairJson, and a cut-off reply
 *  keeps what closed). For a cloud answer nothing is repaired: an answer
 *  that does not parse, or carries the cut-off / unfinished marker of
 *  cloud.ts, is a failed draft. */
export function readOutline(text: string, opts: { repair: boolean; truncated?: boolean }): OutlineResult {
  const parsed = parseReply(typeof text === "string" ? text : "", opts);
  return parsed.ok ? mend(parsed.value, parsed.cut) : parsed;
}

/* ───────────────────────────────────────────────── answer → the design ── */

const NOTES_MAX = 20;

/** The first twenty and a count, in the words drafts.ts keeps its own in. */
function capped(notes: string[]): string[] {
  if (notes.length <= NOTES_MAX) return notes;
  const more = notes.length - NOTES_MAX;
  return [...notes.slice(0, NOTES_MAX), `${more} more ${more === 1 ? "thing was" : "things were"} left out or changed, and ${more === 1 ? "is" : "are"} not listed.`];
}

const VIEW_WORDS: Record<TemplateId, string> = {
  all: "of everything",
  recent: "of the newest first",
  not_yet: "of what is not ticked yet",
  due: "of what is due",
  last_per: "of the last of each",
  quiet: "of what has gone quiet",
};

/**
 * The sentence for a draft whose model gave none. Plain and true of any app:
 * it names the first thing, and says nothing about one of them that nobody
 * said. The person changes it in the editor like any other.
 */
function exampleFor(things: ReadonlyArray<{ one: string; many: string }>): string {
  const one = line((things[0]?.one || things[0]?.many || "").replace(/"/g, ""), MAX.noun);
  return one ? line(`Add a new ${one}`, MAX.example) : "";
}

/** Every note, uncut: a run puts the reading's notes in front of these
 *  and cuts once, so the count at the end counts all of them. */
function build(outline: Outline, base?: Design): { design: Design; notes: string[] } {
  const notes: string[] = [];
  const said = new Set<string>();
  const say = (note: string): void => {
    if (said.has(note)) return;
    said.add(note);
    notes.push(note);
  };
  const over = (limit: number, names: string[]): void => say(`Left out, over the limit of ${limit}: ${listed(names)}. Remove something to make room.`);

  // Cut to what an app may hold before anything is made whole: the views a
  // design offers are worked out pair by pair over its fields (drafts.ts).
  const things = outline.things.slice(0, APP_CAPS.collections).map((thing) => {
    const fields = thing.fields.slice(0, APP_CAPS.fields).map((field) => {
      if (!field.options || field.options.length <= APP_CAPS.options) return field;
      over(APP_CAPS.options, field.options.slice(APP_CAPS.options));
      return { ...field, options: field.options.slice(0, APP_CAPS.options) };
    });
    if (thing.fields.length > fields.length) over(APP_CAPS.fields, thing.fields.slice(APP_CAPS.fields).map((f) => f.label));
    // The field a thing is called by can be one of those left out. Found
    // by label among the kept ones it is simply not there, and a named
    // thing became entries with only the over-the-limit note said.
    const lost = thing.calledBy !== null && !fields.some((f) => same(f.label, thing.calledBy!)) && thing.fields.some((f) => same(f.label, thing.calledBy!));
    if (lost) say(`${quoted(thing.calledBy!)} is what ${line(thing.many || thing.one, MAX.noun) || "these"} were called by, and it was left out over the limit, so each is its own entry. ${PICK_A_NAME}`);
    return { ...thing, calledBy: lost ? null : thing.calledBy, fields };
  });
  if (outline.things.length > things.length) over(APP_CAPS.collections, outline.things.slice(APP_CAPS.collections).map((t) => t.many || t.one || "something with no name"));

  const at = (name: string | undefined): number => {
    const wanted = (name ?? "").toLowerCase();
    return wanted ? things.findIndex((t) => t.one.toLowerCase() === wanted || t.many.toLowerCase() === wanted) : -1;
  };
  // Where each belongs-to points, by place. A thing that was over the limit
  // is not there to point at.
  const targets = things.map((thing, i) =>
    thing.fields.map((field) => {
      if (field.type !== "belongs_to") return -1;
      const target = at(field.to);
      if (target < 0 || target === i) say(`${quoted(field.label)} was kept as text: what it belongs to is not one of the things here.`);
      return target === i ? -1 : target;
    }),
  );

  const first = normalizeDesign({
    v: 1,
    id: base?.id ?? "",
    // A name the person typed is theirs. The model's is for a draft with none.
    name: base?.name || line(outline.name, MAX.name),
    description: "",
    // Picked for a draft that has none. A box is also what nobody picking
    // looks like, so a box the person chose on purpose is picked over too;
    // one press puts it back, and every other icon of theirs is kept.
    icon: base?.icon && base.icon !== "box" ? base.icon : iconFor([...things.flatMap((t) => [t.many, t.one]), outline.name ?? "", base?.name ?? ""]),
    things: things.map((thing, i) => ({
      id: "",
      singular: line(thing.one, MAX.noun),
      plural: line(thing.many, MAX.noun),
      calledBy: null,
      fields: thing.fields.map((field, k) => {
        const type: DesignType = field.type === "belongs_to" && targets[i]![k]! < 0 ? "text" : field.type;
        return {
          id: "",
          label: line(field.label, MAX.label),
          type,
          required: false,
          ...(type === "choice" || type === "choices" ? { options: (field.options ?? []).map((label) => ({ value: "", label: line(label, MAX.option) })) } : {}),
          // Plain text. Whether it is a row of Contacts is the person's tick:
          // it makes the app use another app's rows.
          ...(type === "person" ? { fromContacts: false } : {}),
        };
      }),
    })),
    views: [],
    words: base?.words ?? [],
    // The person's own when they typed one. Otherwise the model's, and with
    // none that can be kept, one written here: Add stays off without it, and
    // a drafted app used to sit with Add off and the reason at the foot of
    // the page.
    example: base?.example || outline.example || exampleFor(things),
  });
  first.notes.forEach(say);

  // Ids in a draft follow labels and two labels can make one id, so what a
  // thing is called by and what a field belongs to are set by place, from
  // the ids normalize gave.
  const linked = {
    ...first.design,
    things: first.design.things.map((thing, i) => {
      const from = things[i]!;
      const named = from.calledBy === null ? -1 : from.fields.findIndex((f) => same(f.label, from.calledBy!));
      return {
        ...thing,
        calledBy: named >= 0 ? thing.fields[named]!.id || null : null,
        fields: thing.fields.map((field, k) => {
          if (field.type !== "belongs_to") return field;
          const to = first.design.things[targets[i]![k]!]?.id;
          if (to) return { ...field, to };
          // A thing with no name yet has no id to point at.
          say(`${quoted(field.label)} was kept as text: what it belongs to has no name yet.`);
          return { id: field.id, label: field.label, type: "text" as const, required: false };
        }),
      };
    }),
  };
  const second = normalizeDesign(linked);
  second.notes.forEach(say);
  const design = second.design;

  const views: DesignView[] = defaultViews(design);
  const offers = offeredViews(design);
  const labelOf = (thingId: string | undefined, fieldId: string | undefined): string | undefined => design.things.find((t) => t.id === thingId)?.fields.find((f) => f.id === fieldId)?.label;
  const crowded: string[] = [];
  for (const wanted of outline.views) {
    const label = line(wanted.label, MAX.viewLabel);
    const called = label || VIEW_WORDS[wanted.template].slice(3);
    const thingId = design.things[at(wanted.thing)]?.id;
    const match = thingId
      ? offers.find((offer) => {
          if (offer.template !== wanted.template || offer.thing !== thingId) return false;
          if (!wanted.field || offer.template === "all") return true;
          // The date of the last of each is a field of the thing counted.
          const date = labelOf(offer.from ?? offer.thing, offer.date);
          const flag = labelOf(offer.thing, offer.flag);
          return [date, flag].some((l) => l !== undefined && same(l, wanted.field!));
        })
      : undefined;
    if (!match) {
      say(`The view ${label ? quoted(label) : VIEW_WORDS[wanted.template]} was left out: nothing this app keeps fits it.`);
      continue;
    }
    const held = views.find((v) => v.id === match.id);
    if (held) {
      if (label) held.label = label;
      continue;
    }
    if (views.length >= APP_CAPS.views) {
      crowded.push(called);
      continue;
    }
    const { on: _on, defaultLabel: _defaultLabel, description: _description, ...view } = match;
    views.push({ ...view, label });
  }
  if (crowded.length > 0) over(APP_CAPS.views, crowded);

  const whole = normalizeDesign({ ...design, views });
  whole.notes.forEach(say);
  return { design: whole.design, notes };
}

/**
 * The design an answer amounts to. `base` is the draft as it stands: its
 * name and its example when the person typed them, and its id and words,
 * which no model writes. Nor its icon: one the person picked is kept, and a draft
 * with none gets the one the harness looks up for what it keeps (iconFor).
 *
 * Over a cap the first are kept and the rest are named in a note. That is
 * not the editor's rule (an app is refused at its caps, never trimmed to
 * them) because here nobody chose the seventeenth field: a model wrote it,
 * and the person is told which ones did not fit.
 */
export function designFromOutline(outline: Outline, base?: Design): { design: Design; notes: string[] } {
  const made = build(outline, base);
  return { design: made.design, notes: capped(made.notes) };
}

/* ──────────────────────────────────────────────────────────── prompts ── */

export const DESCRIPTION_CAP = 600;

/** The description as a model is shown it and as the draft keeps it. */
function tidy(description: unknown): string {
  if (typeof description !== "string") return "";
  return neutralizeControlTokens(description).trim().slice(0, DESCRIPTION_CAP).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
}

type OutlineType = (typeof OUTLINE_TYPES)[number];

/** Half a line for each kind. A model this size chooses well from a short
 *  list it can read and badly from one it has to remember. */
const KIND_LINES: Record<OutlineType, string> = {
  text: "a few words on one line",
  "long text": "a paragraph, or notes",
  number: "a count or an amount",
  "yes/no": "ticked or not",
  date: "a day",
  "date and time": "a day and an hour",
  choice: 'one from a short fixed list, given in "options"',
  choices: 'several from a short fixed list, given in "options"',
  email: "an email address",
  "web address": "a link",
  phone: "a phone number",
  person: "someone's name",
  "belongs to": 'one of the other things in this app, named in "to"',
};

const kinds = (belongs: boolean): string =>
  OUTLINE_TYPES.filter((type) => belongs || type !== "belongs to")
    .map((type) => `${type}: ${KIND_LINES[type]}`)
    .join("\n");

const FIELD_SHAPES = (belongs: boolean): string =>
  [
    `{"label": "<field name>", "type": "<a type from the list>"}`,
    `{"label": "<field name>", "type": "choice", "options": ["<first option>", "<second option>"]}`,
    ...(belongs ? [`{"label": "<field name>", "type": "belongs to", "to": "<what one of the other thing is called>"}`] : []),
  ].join("\n");

/** Said in words and never as JSON: shown a filled-in answer, this model
 *  gives the example back as its answer (CLAUDE.md, the Reminders guide).
 *  "One of the things", not "one of them": this follows the list of types
 *  in every prompt, and "them" had only the types to mean. */
const CALLED_BY =
  `"called_by" is the label of the field one of the things is known by, when each has a name of its own: a book is known by its title. ` +
  `When they are entries, where two can look the same, "called_by" is null: an expense, a workout.`;

const KEEP_TO = `Keep to what the description says or plainly needs, in its own words and language.`;
/** Asked of Enio's model only: a long answer is a slow one and is cut at
 *  the ceiling. A cloud model is told what an app may hold instead. */
const RESTRAINT = `${KEEP_TO} At most 8 fields for a thing unless the description names more.`;

/** Said in words, with nothing filled in to give back. */
const EXAMPLE = `"example" is one short sentence the person might type to the app when there is something new to keep, in the description's own language, with no quotation marks.`;

const NOT_AN_APP = `If the description is not something to keep records of, reply {"things": []}.`;

const WHOLE_SHAPE = `{"name": "<a short name for the app>", "example": "<one short sentence>", "things": [{"one": "<what one is called>", "many": "<what several are called>", "called_by": "<a field label, or null for entries>", "fields": [ ... ]}]}`;

/** The whole outline in one answer. */
export const OUTLINE_SYSTEM: string =
  `You turn a person's description into a small app that keeps records. ` +
  `An app keeps one or a few kinds of thing, and each thing has fields that are filled in for every one of them.\n\n` +
  `Each field has one type from this list:\n${kinds(true)}\n\n` +
  `${CALLED_BY}\n\n` +
  `${EXAMPLE}\n\n` +
  `${RESTRAINT}\n\n` +
  `Reply with ONLY this JSON, nothing else:\n${WHOLE_SHAPE}\n\n` +
  `Each field is one of:\n${FIELD_SHAPES(true)}\n\n` +
  NOT_AN_APP;

/** The differing retry: first only the things, then one call per thing for its fields. */
export const THINGS_SYSTEM: string =
  `You read a person's description of a small app that keeps records, and say what kinds of thing it keeps. ` +
  `Most apps keep one kind. Some keep two or three that belong together.\n\n` +
  `Name only the kinds of thing, in the description's own words and language. What is filled in for each one is asked afterwards.\n\n` +
  `${EXAMPLE}\n\n` +
  `Reply with ONLY this JSON, nothing else:\n` +
  `{"name": "<a short name for the app>", "example": "<one short sentence>", "things": [{"one": "<what one is called>", "many": "<what several are called>"}]}\n\n` +
  NOT_AN_APP;

/**
 * Asked once for each thing, up to six times in a press, so what is the
 * same every time comes first and the thing asked about comes last. The
 * model server reuses what it has read only up to the first character that
 * differs (CLAUDE.md, the minute in the system message): with the thing's
 * name in the opening paragraph two of these shared their first 152
 * characters, and the list of kinds was read again for every thing.
 */
export const FIELDS_SYSTEM = (thing: { one: string; many: string }, others: string[]): string => {
  const belongs = others.length > 0;
  return (
    `You list what is filled in for one kind of thing in a small app that keeps records. ` +
    `The user describes the whole app.\n\n` +
    `Each field has one type from this list:\n${kinds(belongs)}\n\n` +
    `${CALLED_BY}\n\n` +
    `${RESTRAINT}\n\n` +
    `Reply with ONLY this JSON, nothing else:\n` +
    `{"called_by": "<a field label, or null for entries>", "fields": [ ... ]}\n\n` +
    `Each field is one of:\n${FIELD_SHAPES(belongs)}\n\n` +
    `List only the fields of this one: ${thing.one} (several: ${thing.many}).` +
    (belongs ? ` The app also keeps: ${others.join(", ")}.` : "")
  );
};

const VIEW_LINES: Record<TemplateId, string> = {
  all: "every one of a thing.",
  recent: 'the newest first. The thing needs a date, or a date and time, and "field" is its label.',
  not_yet: 'the ones not ticked. The thing needs a yes/no field, and "field" is its label.',
  due: 'the ones whose day has come. The thing needs a date, and "field" is its label.',
  last_per: 'every one of a thing, with the day of the last of another thing that belongs to it. "thing" is the one belonged to, and "field" is the date of the other.',
  quiet: "the same, kept to the ones with nothing in the last 30 days.",
};

/** The apps other apps can point at, by what they keep: names of
 *  collections and fields, which are the app's shape. Never a row. */
function sharedApps(): string[] {
  const plain = (text: string): string => line(text, MAX.label);
  const installed = loadApps()
    .apps.map((a) => a.manifest)
    .filter((m) => m.module);
  // One that comes with Enio and is not added yet is still there to use:
  // adding an app that uses it adds it first.
  const shipped = shippedManifests().filter((m) => m.module && !installed.some((i) => i.module === m.module));
  return [...installed, ...shipped].map((m) => {
    const kept = m.collections.map((c) => `${plain(c.plural)} (${c.fields.filter((f) => !f.hidden).map((f) => plain(f.label)).join(", ")})`);
    return `${plain(m.name)} keeps ${kept.join("; ")}.`;
  });
}

/**
 * The exact text a cloud model is sent, and the window shows.
 *
 * One function, called for the preview and once more at the press. It is
 * not the same text for being the same function: what the shared apps
 * keep is read from their folders on each call. So the press names the
 * text that was shown by its mark, and the send is handed the string the
 * press was checked against (`startAuthor`), never one built again.
 *
 * It holds the fixed instructions, the description, and what the shared
 * apps keep by name. It reads no row, and nothing in it says who the
 * person is or where anything is on this computer.
 */
export function cloudText(description: string): string {
  const shared = sharedApps();
  return [
    `Describe a small app that keeps records, as JSON, from the description at the end.`,
    `An app keeps one or a few kinds of thing, and each thing has fields that are filled in for every one of them. ` +
      `At most ${APP_CAPS.collections} things, ${APP_CAPS.fields} fields for a thing and ${APP_CAPS.options} options for a field.`,
    `Each field has one type from this list:\n${kinds(true)}`,
    CALLED_BY,
    EXAMPLE,
    KEEP_TO,
    `You may add views, at most ${APP_CAPS.views}. Each is one of these six, and only where the fields allow it:\n${TEMPLATES.map((t) => `${t}: ${VIEW_LINES[t]}`).join("\n")}`,
    `The JSON has this shape:\n` +
      `${WHOLE_SHAPE.slice(0, -1)}, "views": [{"template": "<one of the six>", "thing": "<what several of the thing are called>", "field": "<a field label, when the view needs one>", "label": "<a short name for the view>"}]}\n\n` +
      `Each field is one of:\n${FIELD_SHAPES(true)}`,
    ...(shared.length > 0 ? [`These apps are already there beside this one. Do not make them again. A field that holds someone is a person field.\n${shared.join("\n")}`] : []),
    `The description:\n${tidy(description)}`,
    `Reply with ONLY the JSON, nothing else.`,
  ].join("\n\n");
}

/* ────────────────────────────────────────────────────── Enio's model ── */

const hasField = (outline: Outline): boolean => outline.things.some((thing) => thing.fields.length > 0);

/**
 * What a reply to the fields question holds, whichever way it was
 * wrapped: the object asked for, the whole app again, a bare list, or one
 * field on its own.
 *
 * The whole app again holds every thing, and only one of them was asked
 * about. It is found by its name; taking the first gave every thing of an
 * app the first thing's fields, with nothing said. A reply with one thing
 * in it is that thing whatever it is called. And a reply that holds no
 * fields at all is not an answer with none: it was not read.
 */
function fieldsReply(content: string, truncated: boolean, asked: { one: string; many: string }): { ok: true; calledBy: unknown; fields: unknown; cut: boolean } | { ok: false } {
  let text = content;
  if (/^\s*(?:```[a-z]*\s*)?\[/i.test(content)) {
    const open = content.indexOf("[");
    const close = content.lastIndexOf("]");
    text = close > open ? `{"fields":${content.slice(open, close + 1)}}` : `{"fields":${content.slice(open)}`;
  }
  const parsed = parseReply(text, { repair: true, truncated }, "fields");
  const value = parsed.ok ? record(parsed.value) : null;
  if (!parsed.ok || !value) return { ok: false };
  let from = value;
  if (!Array.isArray(value.fields) && Array.isArray(value.things)) {
    const key = (name: unknown): string => (typeof name === "string" ? squeeze(name).toLowerCase() : "");
    const wanted = [asked.one, asked.many].map(key).filter(Boolean);
    const given = value.things.map(record).filter((thing): thing is Record<string, unknown> => thing !== null);
    const mine = given.find((thing) => [thing.one, thing.singular, thing.name, thing.many, thing.plural].some((name) => wanted.includes(key(name))));
    const found = mine ?? (given.length === 1 ? given[0]! : null);
    if (!found) return { ok: false };
    from = found;
  }
  const fields = Array.isArray(from.fields) ? from.fields : typeof from.label === "string" ? [from] : null;
  if (!fields) return { ok: false };
  return { ok: true, calledBy: from.called_by ?? from.calledBy, fields, cut: parsed.cut };
}

/**
 * The most a model may write for each question. It is a ceiling, and a
 * model that runs on at no temperature runs on to it, on the server the
 * person is chatting with: every question at 1500 was up to eight such
 * answers in one press. The things are a few names; one thing's fields
 * are at most sixteen short objects; only the whole app needs the room.
 */
const CEILING = { whole: 1500, things: 300, fields: 800 } as const;

/** The model's way of saying "this is not an app": the things, asked for,
 *  came back as a list with nothing in it (NOT_AN_APP tells it to). An
 *  answer with no list, or one whose things came to nothing, is not that. */
const saysNothingToKeep = (value: unknown): boolean => {
  const things = record(value)?.things;
  return Array.isArray(things) && things.length === 0;
};

/**
 * One attempt in one shape with no retry and no floor: what
 * scripts/build-bench.mjs compares. `raw` is each reply as it came.
 * `empty` is true when the model answered the question of what the app
 * keeps with an empty list.
 */
export async function askEnio(description: string, shape: "whole" | "things_first", signal?: AbortSignal): Promise<{ result: OutlineResult; raw: string[]; seconds: number; truncated: boolean; empty: boolean }> {
  const said = tidy(description);
  const started = Date.now();
  const raw: string[] = [];
  let truncated = false;
  const ask = async (system: string, maxTokens: number): Promise<{ content: string; truncated: boolean }> => {
    // A server that did not hear the cancel still answered. The next
    // question of a cancelled run is not asked.
    signal?.throwIfAborted();
    const reply = await complete(
      [
        { role: "system", content: system },
        // Framed, as a cloud model's copy of it is: bare, "what's the
        // weather" is a question put to the model, not a text to read.
        { role: "user", content: `The description:\n${said}` },
      ],
      [],
      {},
      signal,
      // Thinking off: it would be paid for out of the same tokens the answer has.
      { temperature: 0, enableThinking: false, maxTokens },
    );
    raw.push(reply.content);
    truncated ||= reply.truncated;
    return { content: reply.content, truncated: reply.truncated };
  };
  const done = (result: OutlineResult, empty = false) => ({ result, raw, seconds: (Date.now() - started) / 1000, truncated, empty });

  if (shape === "whole") {
    const reply = await ask(OUTLINE_SYSTEM, CEILING.whole);
    // readOutline, in its two steps, to see the answer before it is mended.
    const parsed = parseReply(reply.content, { repair: true, truncated: reply.truncated });
    if (!parsed.ok) return done(parsed);
    const read = mend(parsed.value, parsed.cut);
    // It was never asked for views, so whatever it put there answers nothing.
    return done(read.ok ? { ...read, outline: { ...read.outline, views: [] } } : read, saysNothingToKeep(parsed.value));
  }

  const first = await ask(THINGS_SYSTEM, CEILING.things);
  const parsed = parseReply(first.content, { repair: true, truncated: first.truncated });
  if (!parsed.ok) return done(parsed);
  const root = record(parsed.value);
  const listedThings = root && Array.isArray(root.things) ? root.things : [];
  // Only the names: this step asked for nothing else.
  const nameOf = (t: unknown): unknown => (typeof t === "string" ? t : { one: record(t)?.one ?? record(t)?.singular ?? record(t)?.name, many: record(t)?.many ?? record(t)?.plural });
  const named = mend({ name: root?.name, example: root?.example, things: listedThings.map(nameOf) }, parsed.cut);
  if (!named.ok) return done(named, saysNothingToKeep(parsed.value));

  // One call for each thing an app may hold. A seventh is named in the
  // design's note as left out and is not worth a call.
  const asked = named.outline.things.slice(0, APP_CAPS.collections);
  let cut = parsed.cut;
  const unread: string[] = [];
  const things: unknown[] = [];
  for (const thing of named.outline.things) {
    const called = thing.one || thing.many;
    if (!asked.includes(thing) || !called) {
      things.push({ one: thing.one, many: thing.many, fields: [] });
      continue;
    }
    const others = asked.filter((other) => other !== thing).map((other) => other.one || other.many).filter(Boolean);
    const reply = await ask(FIELDS_SYSTEM({ one: called, many: thing.many || called }, others), CEILING.fields);
    const read = fieldsReply(reply.content, reply.truncated, thing);
    if (!read.ok) unread.push(thing.many || called);
    else cut ||= read.cut;
    things.push({ one: thing.one, many: thing.many, called_by: read.ok ? read.calledBy : null, fields: read.ok ? read.fields : [] });
  }
  const whole = mend({ name: named.outline.name, example: named.outline.example, things }, cut);
  if (!whole.ok) return done(whole);
  const notes = [...whole.notes];
  for (const note of named.notes) if (!notes.includes(note)) notes.push(note);
  for (const many of unread) notes.push(`What is filled in for ${many} could not be read, so nothing is there yet.`);
  return done({ ...whole, notes });
}

/* ─────────────────────────────────────────────────────────────── runs ── */

export interface Author {
  id: string;
  name: string;
  model: string;
  kind: "local" | "api";
}

const ENIO = "enio";

/** Enio first, always; then every provider holding a usable key. */
export function authors(): Author[] {
  return [{ id: ENIO, name: "Enio", model: currentModelLabel(), kind: "local" }, ...apiProviders().map((p) => ({ id: p.id, name: p.name, model: p.model, kind: "api" as const }))];
}

/**
 * Who the "Written by" menu opens on: whoever answers the conversation.
 * That is Enio's own model unless a person has a cloud model turned on for
 * chat, and then it is that provider, while it still holds a key.
 *
 * It is where the menu starts and nothing more. No start reads it: who
 * writes is still named in every press, a press that names nobody is
 * Enio's, and a provider that fails is not followed by another writer.
 */
export function currentAuthor(): string {
  const on = cloudChat()?.id;
  return on && apiProviders().some((p) => p.id === on) ? on : ENIO;
}

export interface AuthorRun {
  draft: string;
  by: string;
  name: string;
  rev: number;
  status: "running" | "done" | "failed" | "cancelled" | "held";
  startedAt: number;
  endedAt?: number;
  /** failed: one sentence for the person. held: there only when the answer
   *  waits because it could not be saved, and it is the sentence to show:
   *  "the draft changed while it was writing" would not be true. */
  error?: string;
  /** held: the draft moved while the model was writing, or the answer could
   *  not be saved to it. The design it wrote, not applied. */
  proposal?: { design: Design; notes: string[] };
  notes?: string[];
}

export type StartResult =
  | { ok: true; run: AuthorRun }
  | { ok: false; code: "not_found" | "stale" | "busy" | "held" | "no_author" | "empty" | "has_content" | "changed" | "is_a_change"; reason: string };

/** What ends a run when Enio's model has been asked both ways. It names
 *  the bigger model and sends nothing to one: that is a choice in the
 *  selector and a press, never what a failure does. */
export const FLOOR = "Enio's model could not draft this. Enter the details manually, or pick a bigger model and draft again.";
/** Nothing came back at all: no connection, or one that broke. */
export const UNREACHED = "Enio's model did not answer, so nothing was drafted. Check that it is running, and draft again.";
/** The model did what it was told to do with a description that is not an
 *  app, both times it was asked. That is about the description, so it is
 *  said about the description: FLOOR blamed the model for a right answer
 *  and pointed at a bigger one, which would have been sent the same text. */
export const NOT_DESCRIBED =
  "An app stores records you add and look up, like books or expenses. That description names nothing to store: say what you want to keep track of, and what to note about each one.";
/**
 * A description of something that happens, not of something kept. Watched:
 * "an app that randomly gives me Good morning in different languages every
 * morning" was answered, rightly, with nothing to keep, and refused. The
 * owner's answer: it is still an app, one that owns an automation and keeps
 * nothing. So such a description is drafted as that (`happening`).
 *
 * A closed grammar, read only once the model has said twice there is
 * nothing to keep: a miss ends on NOT_DESCRIBED as before, and a
 * description that does name records is never read by it.
 */
const HAPPENS =
  /\b(?:every|each)\s+(?:morning|day|night|evening|afternoon|week|weekday|weekend|month|hour|minute|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b|\b(?:daily|nightly|weekly|monthly|hourly)\b|\b(?:gives?|sends?|tells?|shows?|reminds?|notif(?:y|ies)|texts?|emails?|messages?|wakes?|greets?)\s+me\b/i;
/** Whether a description is of something that happens by itself. */
export const happens = (said: string): boolean => HAPPENS.test(said);

/**
 * When it happens, read off the words and never asked of a model: a
 * schedule is arithmetic, and the shapes are the ones the window's pickers
 * write (drafts.ts, DOES_CRON). What the words do not say is every day at
 * eight, and the person changes it with those pickers before Add.
 */
export function scheduleFrom(said: string): string {
  const t = said.toLowerCase();
  if (/\b(?:hourly|(?:every|each)\s+hour)\b/.test(t)) return "0 * * * *";
  let hour = /\bnoon\b/.test(t) ? 12 : /\bafternoon\b/.test(t) ? 15 : /\bevening\b/.test(t) ? 18 : /\bnight(?:ly)?\b/.test(t) ? 21 : 8;
  let minute = 0;
  const at = /\bat\s+(\d{1,2})(?::([0-5]\d))?\s*(am|pm|a\.m\.|p\.m\.)?(?![\d:])/.exec(t);
  if (at) {
    let h = Number(at[1]);
    const half = at[3]?.[0];
    if (half === "p" && h < 12) h += 12;
    if (half === "a" && h === 12) h = 0;
    if (h <= 23) {
      hour = h;
      minute = at[2] ? Number(at[2]) : 0;
    }
  }
  const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const named = days.map((d, i) => (new RegExp(`\\b${d}s?\\b`).test(t) ? i : -1)).filter((i) => i >= 0);
  if (/\bweekdays?\b/.test(t)) return `${minute} ${hour} * * 1-5`;
  if (named.length > 0) return `${minute} ${hour} * * ${named.join(",")}`;
  if (/\b(?:weekly|(?:every|each)\s+week)\b/.test(t)) return `${minute} ${hour} * * 1`;
  if (/\b(?:monthly|(?:every|each)\s+month)\b/.test(t)) return `${minute} ${hour} 1 * *`;
  return hour === 8 && minute === 0 ? DOES_DEFAULT_CRON : `${minute} ${hour} * * *`;
}

/**
 * The instruction for doing it one time, from a description of it happening
 * again and again. Made by the harness, over whatever the model wrote.
 *
 * The owner's first app of this kind ran with the step "randomly gives me
 * "Good morning" in different languages (random) every morning": the model
 * had been told to leave the when out and gave the description back with
 * its first words cut. Run as a step, that sentence is a request to set up
 * a routine, and the reply was "I don't have the capability to run a
 * routine that triggers randomly every morning". So the when is taken out
 * here, by the words scheduleFrom reads it from; the words that say it is
 * an app go; and "gives me" from the short list HAPPENS has becomes "Give
 * me". What is left when all of it was a when is the text as it came: a
 * step has to say something.
 */
const ONE_DAY = "(?:mon|tues|wednes|thurs|fri|satur|sun)days?";
/** One day or several: "Mondays and Fridays", "Monday, Wednesday and Friday". */
const DAY = `${ONE_DAY}(?:(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+)${ONE_DAY})*`;
const CLOCK = "\\d{1,2}(?::[0-5]\\d)?\\s*(?:am|pm|a\\.m\\.|p\\.m\\.)?(?![\\d:])";
const WHEN = new RegExp(
  `\\b(?:(?:every|each)\\s+(?:single\\s+)?(?:morning|day|night|evening|afternoon|week|weekday|weekend|month|hour|minute|${DAY})|daily|nightly|weekly|monthly|hourly|on\\s+weekdays|on\\s+${DAY})\\b(?:\\s+at\\s+${CLOCK})?` +
    `|\\bat\\s+\\d{1,2}(?::[0-5]\\d\\s*(?:am|pm|a\\.m\\.|p\\.m\\.)?|\\s*(?:am|pm|a\\.m\\.|p\\.m\\.))(?![\\d:])`,
  "gi",
);
const APP_LEAD = /^(?:(?:i\s+(?:want|need|would\s+like)|i'd\s+like|make(?:\s+me)?|build(?:\s+me)?|create)\s+)?(?:an?|the|this)?\s*app\s+(?:that|which|the|to|for)\s+/i;
const DOES_VERB = /^(\p{L}+ly\s+)?(gives|sends|tells|shows|reminds|notifies|texts|emails|messages|wakes|greets)(?=\s+me\b)/iu;
export function oneTime(text: string): string {
  const whole = unfolded(text);
  let t = whole
    .replace(WHEN, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/^[\s,;:.-]+|[\s,;:-]+$/g, "")
    .replace(/\s+(?:and|at|on|then)$/i, "");
  t = t.replace(APP_LEAD, "").replace(DOES_VERB, (_, adverb: string | undefined, verb: string) => `${adverb ?? ""}${verb.toLowerCase() === "notifies" ? "notify" : verb.slice(0, -1)}`);
  if (t.length < 4 || !/\p{L}/u.test(t)) return whole.slice(0, DOES_MAX);
  return (t[0]!.toUpperCase() + t.slice(1)).slice(0, DOES_MAX);
}

/** Asked once, of a description the model has twice found nothing to keep
 *  in. In words, with nothing filled in to give back. */
export const DOES_SYSTEM: string =
  `You read a person's description of something they want done for them again and again, and say what is to be done each time.\n\n` +
  `"does" is one instruction to an assistant for doing it once. Leave out when it happens: that is set apart from this. ` +
  `Keep to what the description says, in its own words and language.\n\n` +
  `Reply with ONLY this JSON, nothing else:\n` +
  `{"name": "<a short name for it>", "does": "<what to do each time>"}`;
/** One deadline for a press, however many questions it asks. */
export const TOO_LONG = "Enio's model took too long, so nothing was drafted.";
/** The server is there and said no (a status, not a refused connection).
 *  "Check that it is running" would send the person to look at the one
 *  thing that is fine. */
export const ERRORED = "Enio's model answered with an error, so nothing was drafted. Draft again, or fill it in below.";
/** A press may ask eight questions. Each is short when it goes well, and
 *  every chat turn waits behind the ones that do not. */
const DEADLINE_MS = 90_000;
/** The model answered and the draft could not be written. It is fixed
 *  words: what was thrown names a file on this computer, and that goes to
 *  the log. */
const UNSAVED = "The answer could not be saved to the draft. Use it to try again, or discard it.";
const WAITING = "An answer is waiting for this draft. Use it or discard it first.";
const ERROR_MAX = 300;

interface Live {
  run: AuthorRun;
  /** The description as it was sent, which is what the draft keeps. */
  said: string;
  /** The description the draft held at the press. The box stays open while
   *  a model writes, and what is typed there is saved to the draft without
   *  moving its revision, so this is the only way to tell that it moved. */
  was: string;
  control: AbortController;
  /** held: what the model said, as it was read. The design is made from it
   *  again when the person takes it, on the draft as it stands by then. */
  answer?: { outline: Outline; notes: string[] };
}

/**
 * The description the draft keeps when an answer goes on it: what the model
 * was sent, unless the person has typed in the box since the press. Their
 * later words are not what the answer was written from, but they are what
 * they will draft from next, and with the editor closed nothing else holds
 * them: writing the sent text back took them away with nothing said.
 */
function describedNow(entry: Live, now: { description: string }): string {
  return now.description !== entry.was && now.description !== entry.said ? now.description : entry.said;
}

/** One per draft, in this process only: a restart forgets them, as it
 *  forgets hand-offs. For most runs that loses the status and nothing
 *  else. For a held one it loses the answer too, which is nowhere but
 *  here until the person takes it, and has to be asked for again. That
 *  was chosen: an answer nobody took is not written beside a draft. */
const live = new Map<string, Live>();
/** How many ended runs are kept to be read. A held one is not counted and
 *  not put away: it is an answer that was asked for, and maybe paid for,
 *  and only its person's Use or Discard ends it. */
const SETTLED_KEPT = 20;

const noAuthor = (by: unknown): string =>
  typeof by === "string" && isApiProvider(by) ? "No key is saved for that model. Add one under Connections, Cloud models." : "That is not something that can draft an app.";

/** A short mark of a text, to tell the one that was shown from another.
 *  It goes to the window and comes back with the press. */
const markOf = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

/**
 * What would leave for this writer, before anything does: the text, and
 * its mark (`shown`), which a start with a provider has to name.
 *
 * For Enio's model both are empty: nothing is shown, so there is nothing
 * to name. It does not say whether that model is on this computer. Its
 * address is the person's own setting, and nothing here has looked at it.
 */
export function previewAuthor(by: string, description: string): { ok: true; text: string; shown: string } | { ok: false; reason: string } {
  const author = authors().find((a) => a.id === by);
  if (!author) return { ok: false, reason: noAuthor(by) };
  if (author.kind === "local") return { ok: true, text: "", shown: "" };
  const outgoing = cloudText(description);
  return { ok: true, text: outgoing, shown: markOf(outgoing) };
}

type Answer = { ok: true; outline: Outline; notes: string[] } | { ok: false; error: string };

/** An answer as it would go on a draft: the design, and the reading's notes ahead of the building's. */
function proposed(answer: { outline: Outline; notes: string[] }, base: Design): { design: Design; notes: string[] } {
  const made = build(answer.outline, base);
  return { design: made.design, notes: capped([...answer.notes, ...made.notes.filter((n) => !answer.notes.includes(n))]) };
}

/**
 * Asked whole, then asked another way, then the floor. The second ask is
 * a new question from the start and holds nothing of the first answer:
 * shown its own reply and told it was wrong, this model answers the
 * correction (CLAUDE.md).
 *
 * How it ended is said in the sentence it returns, because only here is
 * it known: both asks answered "nothing to keep" (NOT_DESCRIBED), the
 * press ran out of time (TOO_LONG), the server answered with an error
 * (ERRORED), or the answers could not be used (FLOOR). Two things are
 * still thrown. A cancel, which the run has already spoken for. And a
 * request that got no answer at all, which whoever runs this says as
 * UNREACHED.
 *
 * Exported for its test, which cannot wait ninety seconds. It asks Enio's
 * model and nothing else, as askEnio does.
 */
export async function fromEnio(said: string, signal: AbortSignal, deadlineMs: number = DEADLINE_MS): Promise<Answer> {
  const deadline = AbortSignal.timeout(deadlineMs);
  const either = AbortSignal.any([signal, deadline]);
  let empty = 0;
  try {
    for (const shape of ["whole", "things_first"] as const) {
      const asked = await askEnio(said, shape, either);
      if (asked.result.ok && hasField(asked.result.outline)) return { ok: true, outline: asked.result.outline, notes: asked.result.notes };
      if (asked.empty) empty += 1;
    }
  } catch (err) {
    if (signal.aborted) throw err;
    if (deadline.aborted) return { ok: false, error: TOO_LONG };
    // The one error the client raises for a status. Its text is the
    // server's own and is not shown: it is not the person's to act on.
    if (err instanceof ModelUnreachableError) return { ok: false, error: ERRORED };
    throw err;
  }
  if (empty !== 2) return { ok: false, error: FLOOR };
  if (!happens(said)) return { ok: false, error: NOT_DESCRIBED };
  return happening(said, either, signal, deadline);
}

/**
 * The app for a description of something that happens: a name, one
 * instruction and a schedule, and nothing kept. The model writes the
 * instruction and the name; with no answer that can be used the instruction
 * is the description as it was typed, which is what the person asked for
 * in their own words, and the name is left for them. The schedule is the
 * harness's reading (scheduleFrom). Nothing here can fail a draft except
 * the two things that fail any: a cancel and the deadline.
 */
async function happening(said: string, either: AbortSignal, signal: AbortSignal, deadline: AbortSignal): Promise<Answer> {
  let name = "";
  let does = "";
  try {
    const reply = await complete(
      [
        { role: "system", content: DOES_SYSTEM },
        { role: "user", content: `The description:\n${said}` },
      ],
      [],
      {},
      either,
      { temperature: 0, enableThinking: false, maxTokens: 300 },
    );
    const parsed = parseReply(reply.content, { repair: true, truncated: reply.truncated });
    const root = parsed.ok ? record(parsed.value) : null;
    name = line(typeof root?.name === "string" ? root.name.replaceAll('"', "") : "", MAX.name);
    const written = typeof root?.does === "string" ? unfolded(root.does) : "";
    does = written.length >= 4 && !GIVEN_BACK.test(written) && /\p{L}/u.test(written) ? oneTime(written) : "";
  } catch (err) {
    if (signal.aborted) throw err;
    if (deadline.aborted) return { ok: false, error: TOO_LONG };
    // No answer to this one question is not the end of the draft: the
    // description is the instruction.
  }
  return { ok: true, outline: { name, things: [], views: [], does: { prompt: does || oneTime(said), cron: scheduleFrom(said) } }, notes: [] };
}

async function fromProvider(author: Author, outgoing: string, signal: AbortSignal): Promise<Answer> {
  // The text startAuthor built and held against what the window showed, and
  // nothing else. It is not built again here: built twice, the second could
  // differ from the one the press was for.
  const sent = await askProvider(author.id, outgoing, signal);
  if (!sent.ok) return { ok: false, error: sent.error };
  const read = readOutline(sent.output, { repair: false });
  if (!read.ok) return { ok: false, error: read.reason };
  if (!hasField(read.outline)) return { ok: false, error: NOTHING_KEPT };
  return { ok: true, outline: read.outline, notes: read.notes };
}

/** `outgoing` is the text for a provider, and null for Enio's model. */
async function work(entry: Live, author: Author, outgoing: string | null): Promise<void> {
  const { run } = entry;
  // A cancel, or a new run on the same draft, has already spoken.
  const still = (): boolean => live.get(run.draft) === entry && run.status === "running";
  const fail = (error: string): void => {
    run.status = "failed";
    run.error = error.replace(/\s+/g, " ").trim().slice(0, ERROR_MAX);
  };
  try {
    // Two tries, because the asking and the saving go wrong differently and
    // are said differently. With one around both, a draft that could not be
    // written was "Enio's model did not answer" of a model that had, and a
    // provider's answer was thrown away under a sentence naming a file.
    let answer: Answer;
    try {
      answer = outgoing === null ? await fromEnio(entry.said, entry.control.signal) : await fromProvider(author, outgoing, entry.control.signal);
    } catch (err) {
      // Enio's model is thrown from in one case that is not a cancel: the
      // request got no answer at all. An error it answered with, and a
      // press that ran out of time, come back from fromEnio as sentences
      // of their own and are shown below as they are.
      if (still()) fail(outgoing === null ? UNREACHED : `Nothing was drafted: ${(err as Error).message}`);
      return;
    }
    if (!still()) return;
    // Whatever the asking said of itself, word for word: it is the only
    // place that knows whether the model was unreachable, slow, or wrong.
    if (!answer.ok) return fail(answer.error);
    const kept = { outline: answer.outline, notes: answer.notes };
    let proposal: { design: Design; notes: string[] } | undefined;
    const hold = (): void => {
      run.status = "held";
      if (proposal) run.proposal = proposal;
      entry.answer = kept;
    };
    try {
      const draft = getDraft(run.draft);
      if (!draft) return fail("That draft is no longer there, so the answer had nowhere to go.");
      proposal = proposed(kept, draft.design);
      // The editor is not locked while a model writes. An answer for a draft
      // that has moved since is kept beside it, and the person says whether
      // it goes over what they typed meanwhile.
      if (draft.rev !== run.rev) return hold();
      const saved = applyAuthored(run.draft, run.rev, { design: proposal.design, by: run.by, description: describedNow(entry, draft), notes: proposal.notes, ...(kept.outline.does ? { does: kept.outline.does } : {}) });
      if (saved.ok) {
        run.status = "done";
        run.notes = proposal.notes;
      } else if (saved.code === "stale") hold();
      else fail(saved.reason);
    } catch (err) {
      // The model answered, and it is the draft that could not be written
      // (a full disk, a folder that cannot be written to). The answer was
      // asked for, and maybe paid for: it waits, to be put on the draft
      // when the person says so.
      console.error(`[author] the answer for draft ${run.draft} could not be saved: ${err instanceof Error ? err.message : String(err)}`);
      hold();
      run.error = UNSAVED;
    }
  } finally {
    run.endedAt ??= Date.now();
  }
}

export function startAuthor(input: { draft: string; rev: number; by: string; description: string; replace?: boolean; shown?: string }): StartResult {
  const refuse = (code: Exclude<StartResult, { ok: true }>["code"], reason: string): StartResult => ({ ok: false, code, reason });
  const draft = getDraft(input.draft);
  if (!draft) return refuse("not_found", "That draft is no longer there.");
  // Before any model is asked, and before a cloud one is sent anything: a
  // whole new design has nowhere to go on the working copy of an app that
  // has rows (drafts.ts, `applyAuthored` refuses the save).
  if (draft.edits) return refuse("is_a_change", NOT_OVER_A_CHANGE);
  const author = authors().find((a) => a.id === input.by);
  if (!author) return refuse("no_author", noAuthor(input.by));
  const said = tidy(input.description);
  if (!said) return refuse("empty", "Say what the app should keep first.");
  const there = live.get(draft.id)?.run.status;
  // A new run takes the place of the one before it. Over an answer that
  // waits, that threw away something asked for, and maybe paid for, with
  // nothing said: the person uses it or discards it first.
  if (there === "held") return refuse("held", WAITING);
  if (there === "running") return refuse("busy", "This draft is being written already. Wait for it, or cancel it.");
  if (input.rev !== draft.rev) return refuse("stale", "This draft was changed somewhere else after you opened it.");
  if (draft.design.things.length > 0 && input.replace !== true) return refuse("has_content", "This draft already has something in it, and drafting replaces it.");
  // What a provider is sent is built here, once, and the press has to name
  // it by the mark the preview gave. The text holds what the shared apps
  // keep, read from their folders each time it is built, so the one built
  // now can differ from the one that was read on screen. No mark, or
  // another text's, and nothing is sent: the window shows the text again.
  const outgoing = author.kind === "api" ? cloudText(input.description) : null;
  if (outgoing !== null && input.shown !== markOf(outgoing)) return refuse("changed", "The text that would be sent is not the text that was shown. Read it again, then draft.");

  const run: AuthorRun = { draft: draft.id, by: author.id, name: author.name, rev: draft.rev, status: "running", startedAt: Date.now() };
  const entry: Live = { run, said, was: draft.description, control: new AbortController() };
  live.set(draft.id, entry);
  const settled = [...live.values()].filter((e) => e.run.status !== "running" && e.run.status !== "held").sort((a, b) => b.run.startedAt - a.run.startedAt);
  for (const old of settled.slice(SETTLED_KEPT)) live.delete(old.run.draft);
  void work(entry, author, outgoing);
  return { ok: true, run };
}

export function authorRun(draft: string): AuthorRun | null {
  return live.get(draft)?.run ?? null;
}

/** Stops a run that is going, and forgets one that has ended. A stopped
 *  run stays to be read as cancelled until it is forgotten the same way.
 *  For a held run, forgetting is the person's Discard: the answer goes
 *  with it, and it is the only thing besides Use that ends one. */
export function cancelAuthor(draft: string): boolean {
  const entry = live.get(draft);
  if (!entry) return false;
  if (entry.run.status !== "running") {
    live.delete(draft);
    return true;
  }
  entry.run.status = "cancelled";
  entry.run.endedAt = Date.now();
  entry.control.abort();
  return true;
}

/** A save's answers, and two of its own: the draft has things now and
 *  replacing was not said, or the draft could not be written this time
 *  either (the answer stays). */
export type UseResult = SaveResult | { ok: false; code: "has_content" | "failed"; reason: string };

/**
 * Put a held answer on the draft, at the revision the window now names.
 *
 * The design is made again from what the model said, on the draft as it is
 * now. An answer is held because the person was typing, and they go on
 * typing while it waits: built once when it arrived, it took the name, the
 * example and the words back to what they were at that moment, unsaid.
 *
 * The things are another matter: the answer replaces them whole. A start
 * over a draft with things in it has to say `replace`, and so does this.
 * It is the one way a model's design went over things made by hand with
 * nobody asked, and it is the common one: an answer is held because the
 * person was adding to the draft.
 */
export function useProposal(draft: string, rev: number, replace = false): UseResult {
  const entry = live.get(draft);
  const answer = entry?.run.status === "held" ? entry.answer : undefined;
  if (!entry || !answer) return { ok: false, code: "not_found", reason: "There is no answer waiting for this draft." };
  const now = getDraft(draft);
  if (!now) return { ok: false, code: "not_found", reason: "That draft is no longer there." };
  // Asked only of the draft the window is looking at. From an older
  // revision the save below answers stale, the window is given the newest,
  // and the question is put about that one.
  if (rev === now.rev && now.design.things.length > 0 && replace !== true) return { ok: false, code: "has_content", reason: "This draft has something in it now, and the answer replaces it." };
  let proposal: { design: Design; notes: string[] };
  let saved: SaveResult;
  try {
    proposal = proposed(answer, now.design);
    saved = applyAuthored(draft, rev, { design: proposal.design, by: entry.run.by, description: describedNow(entry, now), notes: proposal.notes, ...(answer.outline.does ? { does: answer.outline.does } : {}) });
  } catch (err) {
    // As in `work`: the answer stays, and what was thrown goes to the log.
    console.error(`[author] the answer for draft ${draft} could not be saved: ${err instanceof Error ? err.message : String(err)}`);
    entry.run.error = UNSAVED;
    return { ok: false, code: "failed", reason: UNSAVED };
  }
  if (saved.ok) {
    entry.run.status = "done";
    entry.run.notes = proposal.notes;
    delete entry.run.proposal;
    delete entry.run.error;
    delete entry.answer;
  }
  return saved;
}
