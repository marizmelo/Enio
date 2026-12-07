/**
 * How scripts/build-bench.mjs judges a draft and a filled form, and what it
 * counts beside them.
 *
 * Kept apart from the bench so that src/build-bench.test.ts can hold it to
 * drafts and forms written by hand. The bench needs the model server, and
 * a judge nobody could run without one called bad drafts sound (the
 * prompt's own "<first option>" kept as a choice, books called by their
 * stars, a todo whose due date took a time and lost its view) and a good
 * one unsound. Nothing here asks a model, reads a file or imports the
 * build: what it needs from the build is passed in.
 */

export const lower = (v) => String(v ?? "").toLowerCase();
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NOT_IN_A_WORD = "[\\p{L}\\p{N}]";

/**
 * A word of the data in a name or a label.
 *
 * It is how a word of the text starts, never a run of letters anywhere in
 * it: looked for anywhere, "to" was in Customer, "dr" in Address, "day" in
 * Birthday, "set" in asset and "log" in catalog, and a mileage log with no
 * destination passed on its Customer. So "categor" is Category and
 * Categories, and "finish" is Finished.
 *
 * A word of three letters or fewer is the whole word. As a start, "to"
 * would still be Total, Tool and Topic, and "day" Days.
 */
export function wordIn(text, word) {
  const whole = [...word].length <= 3;
  return new RegExp(`(?<!${NOT_IN_A_WORD})${escaped(lower(word))}${whole ? `(?!${NOT_IN_A_WORD})` : ""}`, "u").test(lower(text));
}
export const likeAny = (text, words) => words.some((word) => wordIn(text, word));

export const hasField = (outline) => outline.things.some((t) => t.fields.length > 0);
export const fieldLabel = (thing, id) => thing.fields.find((f) => f.id === id)?.label ?? id;

/** Every string of a draft that a person reads as theirs: the app's name,
 *  what a thing is called, each label and each option. */
export function keptStrings(design) {
  return [design.name, ...design.things.flatMap((t) => [t.singular, t.plural, ...t.fields.flatMap((f) => [f.label, ...(f.options ?? []).map((o) => o.label)])])].filter((s) => typeof s === "string" && s);
}

/**
 * The kept strings that hold "<". The prompt shows the shape of an answer
 * with "<first option>" and "<field name>" where the words go, so one of
 * those in a draft is the shape given back and not an answer. No name,
 * label or option a person asked for has a "<" in it.
 */
export const placeholders = (design) => keptStrings(design).filter((s) => s.includes("<"));

/**
 * What is wrong with a draft, by the loose list in the data, and beside it
 * what the draft holds that nobody asked for. Read off the design, which
 * is what the person is shown: a kind the reading turned into text is text
 * here.
 *
 * `wrong` is what the count is made of. `unasked` is printed and never
 * counted: the data lists what any right app has, not everything a person
 * might fairly be given, so a label on it is something to look at and not
 * a fault. `caps` is APP_CAPS.
 */
export function judge(d, result, view, notes, caps) {
  const want = d.want ?? {};
  const said = (wrong, unasked = []) => ({ wrong, unasked });
  if (want.none) return said(result.ok ? [`a draft of ${result.outline.things.map((t) => t.many || t.one).join(", ")} for something that is not an app`] : []);
  if (!result.ok) return said([`no draft: ${result.reason}`]);
  if (!view) return said(["the draft was refused"]);
  const things = view.design.things;
  const wrong = [];
  const unasked = [];
  const left = placeholders(view.design);
  if (left.length) wrong.push(`the prompt's placeholder was kept: ${left.slice(0, 3).map((s) => JSON.stringify(s)).join(", ")}${left.length > 3 ? ` and ${left.length - 3} more` : ""}`);
  // Named things and nothing else: the fields are not each missed in turn.
  if (!hasField(result.outline)) return said([...wrong, "nothing to fill in for any of them"]);
  const [least, most] = want.count ?? [1, 2];
  if (things.length < least || things.length > most) wrong.push(`${things.length} kinds of thing (${least === most ? least : `${least} to ${most}`} is sound)`);
  const nameOf = (t) => `${t.singular} ${t.plural}`;
  const find = (like) => things.find((t) => likeAny(nameOf(t), like));
  for (const w of want.things ?? []) {
    const t = find(w.like);
    if (!t) {
      wrong.push(`nothing like ${w.like[0]}`);
      continue;
    }
    const wanted = w.fields ?? [];
    if (w.called === "named") {
      // Called by something is not enough: called by their stars, two
      // books with four stars are one book. The first field the data
      // wants of a named thing is its name.
      const by = t.calledBy ? fieldLabel(t, t.calledBy) : null;
      const name = wanted[0]?.like;
      if (!by) wrong.push(`${t.plural} are entries, called by nothing`);
      else if (name && !likeAny(by, name)) wrong.push(`${t.plural} are called by ${by}, which is not their ${name[0]}`);
    }
    if (w.called === "entries" && t.calledBy) wrong.push(`${t.plural} are called by ${fieldLabel(t, t.calledBy)}: a second that looks the same would change the first`);
    const named = (f, g) => !f.like || likeAny(g.label, f.like);
    const fits = (f, g) => named(f, g) && (!f.type || f.type.includes(g.type));
    for (const f of wanted) {
      if (t.fields.some((g) => fits(f, g))) continue;
      // A field that is another wanted one whole is not this one with the
      // wrong kind: "Last watered" is not how often a plant is watered.
      const near = f.like ? t.fields.find((g) => named(f, g) && !wanted.some((other) => other !== f && other.like && fits(other, g))) : null;
      wrong.push(near ? `${near.label} is ${near.type} (${f.type.join(" or ")} is sound)` : `no ${f.like ? f.like[0] : f.type.join(" or ")} for ${t.plural}`);
    }
    if (w.fields) {
      // A want with no word ("some date") speaks for one field, the first
      // of its kind: a second date beside "Day" is not the day asked for.
      const asked = new Set();
      for (const f of wanted) {
        if (f.like) t.fields.filter((g) => named(f, g)).forEach((g) => asked.add(g));
        else asked.add(t.fields.find((g) => f.type.includes(g.type)));
      }
      const extra = t.fields.filter((g) => !asked.has(g) && !likeAny(g.label, w.also ?? [])).map((g) => g.label);
      if (extra.length) unasked.push(`${extra.join(", ")} (${t.plural})`);
    }
  }
  if (want.either && !want.either.some(find)) wrong.push(`nothing like ${want.either.map((like) => like[0]).join(" or ")}`);
  if (!want.fits) {
    const lean = want.lean ?? 8;
    for (const t of things) if (t.fields.length > lean) wrong.push(`${t.fields.length} fields for ${t.plural} (${lean} is plenty)`);
  }
  if (want.fits) {
    const over = result.outline.things.length > caps.collections || result.outline.things.some((t) => t.fields.length > caps.fields);
    if (over && !notes.some((n) => n.startsWith("Left out, over the limit"))) wrong.push("the answer was over a limit and no note says what was left out");
  }
  if (want.unjoined && things.some((t) => t.fields.some((f) => f.type === "belongs_to"))) wrong.push("one thing belongs to another, and they have nothing to do with each other");
  if (want.foreign) {
    const words = lower([view.design.name, ...things.flatMap((t) => [t.singular, t.plural, ...t.fields.map((f) => f.label)])].join(" | "));
    const found = want.foreign.filter((w) => new RegExp(`(?<![\\p{L}])${w}(?![\\p{L}])`, "u").test(words));
    if (found.length) wrong.push(`not in the description's language: ${found.join(", ")}`);
  }
  return said(wrong, unasked);
}

/** The model's own "there is nothing here to keep", as the prompt lets it
 *  say it. Sound for "what's the weather"; for a description that is an
 *  app it is what that line of the prompt costs. */
export const saidNothingToKeep = (reply) => /"things"\s*:\s*\[\s*\]/.test(String(reply ?? ""));

/* ───────────────────────────────────────────────────── kinds of field ── */

/** A kind as it is compared. The same folding as kindKey in
 *  src/apps/author.ts, written again because it is private there. */
export const kindKey = (text) => text.toLowerCase().replace(/[\s_\-/]+/g, "");

/** What a form takes for each kind. Text takes anything a person types;
 *  every other family refuses something. */
const TAKES = {
  text: "text",
  long_text: "text",
  number: "a number",
  yes_no: "a yes or no",
  date: "a date",
  date_time: "a date",
  choice: "a choice",
  choices: "a choice",
  email: "an address",
  web_address: "an address",
  phone: "a phone number",
  person: "a person",
  belongs_to: "a link to another thing",
};

/**
 * How a kind the model wrote was read. `listed` are the kinds the prompt
 * offers, `also` is TYPE_SYNONYMS, both folded by kindKey.
 *
 * `moved` is set where the word is not on the list and the table read it
 * as a kind that is not text: left alone it would have been text, which
 * takes whatever is typed, so there the table and not the model decided
 * what the form refuses. "time" read as a date and time was one: a run's
 * "25:30" was refused by the app it made. It is the family the kind was
 * moved to.
 */
export function readKind(written, listed, also) {
  const key = kindKey(written);
  if (listed.has(key)) return { how: "on the list", moved: null };
  const type = also.get(key);
  if (!type) return { how: "kept as text", moved: null };
  const takes = TAKES[type] ?? type;
  return { how: `read as ${type}`, moved: takes === TAKES.text ? null : takes };
}

/** Every `"type"` a reply holds, with the label of the field it is on
 *  where that can be read: the label is what says whether a kind the
 *  table moved was moved rightly. */
export function kindsWritten(reply) {
  const text = String(reply ?? "");
  const found = [];
  for (const m of text.matchAll(/"type"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
    const open = text.lastIndexOf("{", m.index);
    const close = text.indexOf("}", m.index);
    const around = text.slice(open < 0 ? 0 : open, close < 0 ? text.length : close + 1);
    found.push({ written: m[1], label: /"(?:label|name)"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(around)?.[1] ?? null });
  }
  return found;
}

/* ───────────────────────────────────────────── what a press asks for ── */

/**
 * Counts what is asked of the model server, around the fetch given: for
 * each chat request, the most tokens it may write (max_tokens). One press
 * of Draft can be eight requests, and every chat turn on that server
 * waits behind each of them for as long as its ceiling lets it run.
 * `take` gives the ceilings asked since it was last called.
 */
export function requestMeter(real, base) {
  let asked = [];
  const fetch = async (url, init) => {
    const to = String(url?.url ?? url);
    if (init?.method === "POST" && to === `${base}/chat/completions`) {
      let ceiling = 0;
      try {
        ceiling = Number(JSON.parse(String(init.body)).max_tokens) || 0;
      } catch {
        /* not a request this can read: counted as a call that asked for nothing */
      }
      asked.push(ceiling);
    }
    return real(url, init);
  };
  return {
    fetch,
    take: () => {
      const taken = asked;
      asked = [];
      return taken;
    },
  };
}
export const sum = (xs) => xs.reduce((n, x) => n + x, 0);

/* ────────────────────────────────────────────────────── a filled form ── */

/** A reply taken back and asked for again: the person waits and reads
 *  "Correcting", so a told turn counts it as a miss (app-bench). */
export const corrected = (notices) => notices.filter((n) => /Correcting|Filling it in|never ran/i.test(n)).map((n) => `taken back first: ${n.slice(0, 60)}`);

const asText = (v) => lower(typeof v === "string" ? v : JSON.stringify(v)).replaceAll("_", " ");
/** What a form holds, as text to look in: its values (a choice is stored
 *  as its label's slug) and the names of the rows it points at. */
export const held = (form) => [...Object.values(form.values), ...Object.values(form.titles ?? {})].map(asText);
/** A number is looked for on its own: "12" is not in "2026-12-06". */
export const holds = (texts, word) => (/^\d+$/.test(word) ? texts.some((t) => new RegExp(`(?<![\\d.:-])${word}(?![\\d:-])`).test(t)) : texts.some((t) => t.includes(word)));

/** Nothing was put in a field. A box left unticked is nothing said. */
const isEmpty = (v) => v === undefined || v === null || v === "" || v === false || (Array.isArray(v) && v.length === 0);
/** One field of a form as text to look in: what it holds, the label of a
 *  choice it holds, and the name of a row it points at. */
function fieldTexts(form, field) {
  const v = form.values[field.id];
  if (isEmpty(v)) return [];
  return (Array.isArray(v) ? v : [v]).flatMap((x) => [x, field.options?.find((o) => o.value === x)?.label, typeof x === "string" ? form.titles?.[x] : undefined]).filter((x) => x !== undefined && x !== null).map(asText);
}
/** The fields a word of the data names, by their labels. A key may give
 *  several words ("title|name"): the label a model chose is not known. */
const fieldsLike = (form, words) => (form.fields ?? []).filter((f) => likeAny(f.label, words.split("|")));

/**
 * What is wrong with the form a told turn filled in. `day` gives a day
 * counted from today as the form stores it.
 *
 * `has` alone passed the right words in the wrong field, and a form with
 * something in it nobody said: "add Dune by Frank Herbert to my books" was
 * right with the sentence as the title and no author, and "paid 950 for
 * rent" was right with a category that was the prompt's placeholder. So a
 * turn can also say which field a word belongs in (`in`) and which fields
 * must be left alone (`not`).
 */
export function judgeTold(t, turn, day) {
  const form = turn.form;
  if (!form) return ["no filled form", ...corrected(turn.notices)];
  const texts = held(form);
  const wrong = [
    form.recordId && `a change to ${form.title ?? "a row"}, not a new row`,
    ...(t.has ?? []).filter((w) => !holds(texts, w)).map((w) => `missing ${w}`),
    t.day !== undefined && !texts.some((x) => x.startsWith(day(t.day))) && `no ${day(t.day)}`,
  ];
  for (const [words, value] of Object.entries(t.in ?? {})) {
    const fields = fieldsLike(form, words);
    if (fields.length === 0) {
      wrong.push(`${value} has no field like ${words.split("|")[0]} to be in`);
      continue;
    }
    if (fields.some((f) => holds(fieldTexts(form, f), value))) continue;
    const elsewhere = (form.fields ?? []).filter((f) => holds(fieldTexts(form, f), value)).map((f) => f.label);
    wrong.push(`${value} is not in ${fields.map((f) => f.label).join(" or ")}${elsewhere.length ? ` (it is in ${elsewhere.join(", ")})` : ""}`);
  }
  for (const words of t.not ?? []) {
    for (const f of fieldsLike(form, words)) if (!isEmpty(form.values[f.id])) wrong.push(`${f.label} holds ${JSON.stringify(form.values[f.id])}, which nobody said`);
  }
  return [...wrong, ...corrected(turn.notices)].filter(Boolean);
}
