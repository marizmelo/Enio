import type { Collection } from "./schema/app.js";

/**
 * What a form an agent filled in may hold: what the person said.
 *
 * Told "I talked to Tom today about the renewal", the keeper filled in
 * the conversation and then went on: a next step ("Send renewal proposal
 * by end of week") and a day to follow up on, four days out, neither of
 * which anybody had said (scripts/app-bench.mjs, the first run that read
 * the forms and not only counted them). Its prompt already said to fill in
 * only what was said. A card is read before it is saved, but an invented
 * follow-up is exactly the kind of thing a person saves without reading,
 * and from then on it is a row in "due" that nothing in the world asked
 * for.
 *
 * So each value is held to the words, field by field and by the field's
 * own type, and what is not there is left out for the person to fill in.
 * This is the note check again (note-home.ts, noteAdds), for fields:
 *
 *   a date     is one of the days the request names, worked out here
 *   a number, an address, a link, a phone number   is written in it
 *   a line of text   is mostly made of its words, or its field is named
 *                    ("next step is to send it")
 *   a yes or no      has its field named
 *
 * A choice from a list is not checked: it is a reading ("talked" as a
 * call) that the card shows. A row found by name is checked where it is
 * resolved (tools/records.ts). The field's type says what happens to text
 * a row must have: a line (`text`) is a name, and one nobody gave is left
 * for the person to type; prose (`longText`) has to be worded by somebody,
 * so when most of it is not the person's, their own sentence stands there.
 */

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
const COUNT: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

const two = (n: number): string => String(n).padStart(2, "0");
const ymd = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

/**
 * Every day the request could be naming, as dates. Generous on purpose:
 * "Friday" is the Friday coming and the one just gone, because "I saw her
 * on Friday" and "follow up on Friday" are both said. What it is for is
 * refusing a day nobody named at all, and that it does exactly.
 */
export function daysSaid(request: string, now: Date): Set<string> {
  const said = request.toLowerCase();
  const out = new Set<string>();
  const at = (offset: number): void => void out.add(ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)));
  const on = (year: number, month: number, day: number): void => {
    const d = new Date(year, month, day);
    // Date rolls the 31st of a short month into the next one.
    if (d.getMonth() === ((month % 12) + 12) % 12 && d.getDate() === day) out.add(ymd(d));
  };

  for (const m of said.matchAll(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g)) on(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (/\b(?:today|tonight|just now|right now|earlier|this (?:morning|afternoon|evening))\b/.test(said)) at(0);
  if (/\byesterday\b|\blast night\b/.test(said)) at(-1);
  if (/\bday before yesterday\b/.test(said)) at(-2);
  if (/\btomorrow\b/.test(said)) at(1);
  if (/\bday after tomorrow\b/.test(said)) at(2);

  for (const m of said.matchAll(/\b(?:(last|next|this)\s+)?(sun|mon|tues|wednes|thurs|fri|satur)day\b/g)) {
    const ahead = (WEEKDAYS.indexOf(`${m[2]}day`) - now.getDay() + 7) % 7; // 0 is today
    const back = ahead === 0 ? 7 : 7 - ahead; // to the one before today
    if (m[1] === "last") at(-back);
    else if (m[1] === "next") {
      at(ahead === 0 ? 7 : ahead);
      at((ahead === 0 ? 7 : ahead) + 7);
    } else {
      at(ahead);
      at(-back);
    }
  }

  for (const m of said.matchAll(/\bin\s+(\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+(day|week)s?\b/g)) {
    at((COUNT[m[1]!] ?? Number(m[1])) * (m[2] === "week" ? 7 : 1));
  }
  for (const m of said.matchAll(/\b(\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+(day|week)s?\s+ago\b/g)) {
    at(-(COUNT[m[1]!] ?? Number(m[1])) * (m[2] === "week" ? 7 : 1));
  }
  if (/\bnext week\b/.test(said)) {
    at(7);
    at(((8 - now.getDay()) % 7) || 7); // and its Monday
  }
  if (/\blast week\b/.test(said)) at(-7);
  if (/\bend of (?:the |this )?week\b/.test(said)) {
    at((5 - now.getDay() + 7) % 7);
    at((7 - now.getDay()) % 7);
  }
  if (/\bnext month\b/.test(said)) on(now.getFullYear(), now.getMonth() + 1, now.getDate());
  if (/\bend of (?:the |this )?month\b/.test(said)) out.add(ymd(new Date(now.getFullYear(), now.getMonth() + 1, 0)));

  // A date written out, in the years it could be.
  const written = (month: number, day: number): void => {
    for (const year of [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1]) on(year, month, day);
  };
  for (const m of said.matchAll(new RegExp(String.raw`\b${MONTH}\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b`, "g"))) written(MONTHS.indexOf(m[1]!.slice(0, 3)), Number(m[2]));
  for (const m of said.matchAll(new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH}\b`, "g"))) written(MONTHS.indexOf(m[2]!.slice(0, 3)), Number(m[1]));
  for (const m of said.matchAll(/\b(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?\b/g)) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    const years = m[3] ? [Number(m[3]) < 100 ? 2000 + Number(m[3]) : Number(m[3])] : [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1];
    // Which of the two is the month is not in the text: both readings.
    for (const year of years) {
      if (a <= 12) on(year, a - 1, b);
      if (b <= 12) on(year, b - 1, a);
    }
  }
  for (const m of said.matchAll(/\bthe\s+(\d{1,2})(?:st|nd|rd|th)\b/g)) {
    for (const month of [now.getMonth() - 1, now.getMonth(), now.getMonth() + 1]) on(now.getFullYear() + Math.floor(month / 12), ((month % 12) + 12) % 12, Number(m[1]));
  }
  return out;
}

const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}@.+-]+/u).map((w) => w.replace(/^[.+-]+|[.+-]+$/g, "")).filter(Boolean);
/** Enough that "called" is "call" and "quotes" is "quote". Not a stemmer:
 *  one that is wrong the generous way only lets a word through. */
const stem = (w: string): string => {
  const bare = w.replace(/'s$/, "");
  const cut = bare.replace(/(?:ing|ed|es|s)$/, "");
  return cut.length >= 3 ? cut : bare;
};
/** Words that carry nothing of their own, and the verbs a summary opens
 *  with whatever was said ("Discussed…", "Talked about…"). */
const FILLER = new Set(
  ("the and for with about that this from they them their she her his him has have had was were are will would into over " +
    "discussed discussion talked talk spoke spoken chatted conversation call called meeting met regarding concerning covered reviewed " +
    "mentioned said says asked wants wanted needs needed went through walked").split(" "),
);

function contentOf(text: string): string[] {
  return wordsOf(text).filter((w) => w.length >= 3 && !FILLER.has(w));
}

/**
 * Whether every word of a value is among the words of a text: "Call" in
 * "log a call with Ana", "In person" in "met her in person". For a choice
 * on a form nobody will read before it is saved (apps/step-write.ts). On
 * a card a choice is a reading the person sees ("talked" as a call); with
 * no card it has to have been said.
 */
export function wordsSaid(value: string, text: string): boolean {
  const stems = new Set(wordsOf(text).map(stem));
  const words = wordsOf(value);
  return words.length > 0 && words.every((w) => stems.has(stem(w)));
}

export interface Unsaid {
  /** Fields left out: nobody said them. */
  dropped: string[];
  /** Required text that was mostly not the person's, and what stands there instead. */
  replaced: Record<string, string>;
}

/** The request as a value: what the person typed, without what a button
 *  added to it ("… (I mean Ana Souza)", "…, in Contacts"). */
export const ownWords = (request: string): string =>
  request
    .replace(/\s*\(I mean [^)]{1,80}\)\s*$/i, "")
    .replace(/,\s+in\s+[\p{L}\p{N}' -]{1,40}$/u, "")
    .trim();

/**
 * What in `data` nobody said. `request` is the message the turn is
 * answering, which is where a day has to be named; `heard` is whatever
 * else the person may be drawing on (the turns just before, the rows the
 * harness looked up), where a name or a company may have been said.
 *
 * `whole` is a new row, where required text is reworded and never left
 * out. For a change everything unsaid is left out: a change nobody asked
 * for is not made.
 */
export function unsaid(collection: Collection, data: Record<string, unknown>, request: string, heard: string, now: Date, whole: boolean): Unsaid {
  const all = `${request}\n${heard}`.toLowerCase();
  const stems = new Set(wordsOf(all).map(stem));
  const digits = all.replace(/\D+/g, "");
  const days = daysSaid(request, now);
  const named = (label: string): boolean => {
    const parts = wordsOf(label).filter((w) => w.length >= 3);
    const asked = new Set(wordsOf(request).map(stem));
    return parts.length > 0 && parts.every((w) => asked.has(stem(w)));
  };
  const share = (value: string): number => {
    const content = contentOf(value);
    return content.length === 0 ? 1 : content.filter((w) => stems.has(stem(w))).length / content.length;
  };

  const out: Unsaid = { dropped: [], replaced: {} };
  for (const f of collection.fields) {
    const v = data[f.id];
    if (v === undefined || v === null || v === "") continue;
    switch (f.type) {
      case "date":
      case "datetime":
        if (!days.has(String(v).slice(0, 10))) out.dropped.push(f.id);
        break;
      case "boolean":
        // On a new row a "no" that is the field's default says nothing,
        // and it was only ever there because "follow up next Friday"
        // names the field "Followed up".
        if (!named(f.label) || (whole && v === f.defaultValue)) out.dropped.push(f.id);
        break;
      case "number":
        if (!new RegExp(`(?<![\\d.])${String(v).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\d])`).test(all)) out.dropped.push(f.id);
        break;
      case "email":
      case "url":
        if (!all.includes(String(v).toLowerCase().replace(/^https?:\/\//, "").replace(/\/$/, ""))) out.dropped.push(f.id);
        break;
      case "phone": {
        const number = String(v).replace(/\D+/g, "");
        if (number.length < 5 || !digits.includes(number)) out.dropped.push(f.id);
        break;
      }
      case "text":
      case "longText": {
        const text = String(v);
        if (f.type === "longText" && f.required && whole) {
          // Prose that has to be there is worded by somebody: theirs.
          if (share(text) < 0.5) out.replaced[f.id] = ownWords(request);
        } else if (f.required || f.id === collection.titleField) {
          // A line that has to be there is a name, and a name is not a
          // thing to reword: one nobody gave is left for them to type.
          if (share(text) < 0.6) out.dropped.push(f.id);
        } else if (!named(f.label) && share(text) < 0.6) {
          out.dropped.push(f.id);
        }
        break;
      }
      default:
        // select, multiSelect, reference, image, file: see the header.
        break;
    }
  }
  return out;
}
