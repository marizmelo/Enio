import { z } from "zod";
import { APP_ICONS } from "./icons.js";
import { APP_CAPS } from "./schema/app.js";
import { MODULE_CONTRACTS } from "./schema/modules.js";

/**
 * An app as the person making it describes it, and the app.json that
 * description becomes.
 *
 * A manifest (schema/app.ts) is exact and unforgiving: ids, formulas over
 * `record` and `records`, a title field, words in a fixed shape. None of
 * that is a choice. What a person chooses is what the app keeps (things and
 * their fields), which of the views those fields make possible they want,
 * and how they would ask for it. That is a DESIGN, and it is all the editor
 * edits. Everything else is written here, by the harness: every id, every
 * formula, the words' floor, the guide.
 *
 * It is the transformation the rest of Enio is built on, pointed at the
 * builder itself. A view is not composed, it is picked from the short list
 * the fields allow (`offeredViews`), so "who have I not spoken to in a
 * month" is a tick and never a formula somebody typed. A later phase lets a
 * model fill the same design; it will be choosing from the same closed
 * lists, and nothing here knows who filled it in.
 *
 * Pure: no disk, no clock, no installed apps. What is taken, what is held
 * and whose words are whose arrive as arguments (drafts.ts reads them).
 */

export const DESIGN_TYPES = ["text", "long_text", "number", "yes_no", "date", "date_time", "choice", "choices", "email", "web_address", "phone", "person", "belongs_to"] as const;
export type DesignType = (typeof DESIGN_TYPES)[number];

/** What each is called in the editor's menu. */
export const DESIGN_TYPE_LABELS: Record<DesignType, string> = {
  text: "Text",
  long_text: "Long text",
  number: "Number",
  yes_no: "Yes / no",
  date: "Date",
  date_time: "Date and time",
  choice: "Choice",
  choices: "Several choices",
  email: "Email",
  web_address: "Web address",
  phone: "Phone",
  person: "Person",
  belongs_to: "Belongs to",
};

export const TEMPLATES = ["all", "recent", "not_yet", "due", "last_per", "quiet"] as const;
export type TemplateId = (typeof TEMPLATES)[number];

export interface DesignField {
  /** Slug. "" on input means new: normalize assigns it. */
  id: string;
  label: string;
  type: DesignType;
  required: boolean;
  /** choice / choices. value "" = new, assigned by normalize. */
  options?: Array<{ value: string; label: string }>;
  /** belongs_to: the id of a thing in this design. */
  to?: string;
  /** person: true = a row of Contacts (a reference to contacts.people); false or absent = plain text. */
  fromContacts?: boolean;
}

export interface DesignThing {
  /** Collection id. "" = new. */
  id: string;
  singular: string;
  plural: string;
  /** The field a row is called by, or null: these are entries (an expense,
   *  a workout), two of which may look the same. */
  calledBy: string | null;
  fields: DesignField[];
}

export interface DesignView {
  /** Derived from the template and its params (viewId); the same for the same params. */
  id: string;
  template: TemplateId;
  /** The collection listed: a thing's id, or "contacts.people". */
  thing: string;
  /** "" = the template's own label. */
  label: string;
  /** recent, due: a date field of `thing`. last_per, quiet: a date field of `from`. */
  date?: string;
  /** not_yet, due (optional): a yes_no field of `thing`. */
  flag?: string;
  /** last_per, quiet: the thing whose rows point at `thing`. */
  from?: string;
  /** last_per, quiet: the field of `from` that points at `thing`. */
  via?: string;
  /** quiet: default 30, 1..3650. */
  days?: number;
}

export interface Design {
  v: 1;
  /** App id. "" until normalize derives it from the name. Kept once the app exists. */
  id: string;
  name: string;
  /** "" = the harness writes "Keeps your books and authors." */
  description: string;
  /** One of APP_ICONS; anything else becomes "box". */
  icon: string;
  things: DesignThing[];
  views: DesignView[];
  /** Words the PERSON added; the floor (each singular and plural) is added at compile. */
  words: string[];
  /** One thing the person would say to this app; "" until given. */
  example: string;
}

/** The contacts module's people, as a view of them needs to know them.
 *  The ids are the module's contract (schema/modules.ts), which is why a
 *  design may name them without the Contacts app being read. */
const PEOPLE = "contacts.people";
const PEOPLE_FIELDS = Object.keys(MODULE_CONTRACTS.contacts?.collections.people ?? {});

/** The longest each piece of text may be: the manifest's own maxima
 *  (schema/app.ts, schema/fields.ts), and for an option's label the
 *  checker's (check.ts), so what is typed is cut where it is typed and not
 *  refused at Add for its length. */
const MAX = { name: 80, description: 400, noun: 60, label: 120, option: 60, viewLabel: 60, viewDescription: 160, word: 40, example: 120, slug: 40, id: 64 } as const;

/** The loader's rule for a word (WORD in manifest.ts). Written again
 *  because this file reads nothing but the schema; app-design.test puts a
 *  compiled app through the loader, which is what would notice the two
 *  apart. */
const WORD = /^[a-z][a-z' -]{1,39}$/;
/** The loader's cap on SKILL.md's text (GUIDE_CAP in manifest.ts), for the same reason. */
const GUIDE_MAX = 700;

const SLUG = /^[a-z][a-z0-9_]{0,63}$/;
/** `id` is the row's own: a field of that name is written over it in every row (validateApp). */
const NOT_A_FIELD: ReadonlySet<string> = new Set(["id"]);
const NONE: ReadonlySet<string> = new Set();

/* ──────────────────────────────────────────────────────────────── text ── */

/**
 * A piece of the design as it is kept: one line, no character that cannot
 * be seen, trimmed, cut to its maximum. Every string of an app ends up in a
 * prompt on one line of its own (check.ts says which), so a pasted line
 * break is made a space here and not handed back as a refusal.
 */
function clean(value: unknown, max: number): string {
  const text = typeof value === "string" ? value : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
  const flat = text
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (flat.length <= max) return flat;
  // Not through the middle of a pair: half of one is a character nothing draws.
  return flat.slice(0, max).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
}

/** Cut at a word, for text the harness writes around what a person typed. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const space = text.lastIndexOf(" ", max);
  return (space > max / 2 ? text.slice(0, space) : text.slice(0, max)).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
}

const cap = (text: string): string => (text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : text);
const low = (text: string): string => text.toLowerCase();
const article = (noun: string): string => `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;
const joined = (items: string[], last = "and"): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} ${last} ${items.at(-1)!}`);

/**
 * Accents folded, lowercased, everything that is not a letter or a digit
 * made "_", and a leading digit given a letter in front of it: what an id
 * is made from. "" when nothing is left. At most 40 characters, so a
 * suffix and a view's other parts still fit the schema's 64.
 */
export function slug(text: string): string {
  let out = String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (/^[0-9]/.test(out)) out = `n_${out}`;
  return out.slice(0, MAX.slug).replace(/_+$/, "");
}

/** A table's own entry and nothing it inherits: `table["constructor"]` is
 *  a function, and a thing or a word may be called anything. */
const own = <T>(table: Record<string, T> | undefined, key: string): T | undefined => (table && Object.hasOwn(table, key) ? table[key] : undefined);

/** A name every object answers to. A row is a plain object, so one that
 *  holds nothing under a field of that id still answers with a function,
 *  and a person was shown "function Object() { [native code] }" where a
 *  value goes. The only one a label comes to is `constructor`, and the
 *  question is asked of the object, so the list is never out of date. */
const PLAIN = {};
const answeredByAll = (id: string): boolean => id in PLAIN;

/** Short and the same every time: what a too-long id ends in. */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
}

/* ─────────────────────────────────────────────────────────── the wire ── */

const line = (max: number) =>
  z
    .string()
    .default("")
    .transform((s) => clean(s, max));
const maybe = (max: number) =>
  z
    .string()
    .optional()
    .transform((s) => (s === undefined ? undefined : clean(s, max) || undefined));

/**
 * A design as it arrives over HTTP. Tolerant of what is missing (an array
 * left out is empty, a string left out is ""), and every string is cleaned
 * and cut as `normalizeDesign` would. Strict about kinds: a field type or a
 * template that is not one of the closed lists is refused here, where
 * `normalizeDesign`, which never refuses, makes the field text and leaves
 * the view out, each with a note.
 */
export const DesignInput: z.ZodType<Design, z.ZodTypeDef, unknown> = z.object({
  v: z.literal(1).default(1),
  id: line(MAX.id),
  name: line(MAX.name),
  description: line(MAX.description),
  icon: z.string().default("box"),
  things: z
    .array(
      z.object({
        id: line(MAX.id),
        singular: line(MAX.noun),
        plural: line(MAX.noun),
        calledBy: z.string().nullable().default(null),
        fields: z
          .array(
            z.object({
              id: line(MAX.id),
              label: line(MAX.label),
              type: z.enum(DESIGN_TYPES),
              required: z.boolean().default(false),
              // A list of words is a list of options with no value yet, as it is to normalizeDesign.
              options: z.array(z.union([z.string().transform((label) => ({ value: "", label: clean(label, MAX.option) })), z.object({ value: line(MAX.id), label: line(MAX.option) })])).optional(),
              to: maybe(MAX.id),
              fromContacts: z.boolean().optional(),
            }),
          )
          .default([]),
      }),
    )
    .default([]),
  views: z
    .array(
      z.object({
        id: line(MAX.id),
        template: z.enum(TEMPLATES),
        thing: line(129),
        label: line(MAX.viewLabel),
        date: maybe(MAX.id),
        flag: maybe(MAX.id),
        from: maybe(MAX.id),
        via: maybe(MAX.id),
        days: z.number().optional(),
      }),
    )
    .default([]),
  words: z
    .array(z.string())
    .default([])
    .transform((words) => words.map((w) => clean(w.toLowerCase(), MAX.word)).filter(Boolean)),
  example: line(MAX.example),
});

export const emptyDesign = (): Design => ({ v: 1, id: "", name: "", description: "", icon: "box", things: [], views: [], words: [], example: "" });

/* ───────────────────────────────────────────────────────────────── ids ── */

interface Named {
  /** The id it arrived with, or "" when that is not one. */
  given: string;
  /** What its id is made from. */
  label: string;
}

/**
 * Ids for the things of one list (the things of a design, the fields of a
 * thing, the options of a field), unique among themselves.
 *
 * Once the app exists (`fixed`) an id that is set is kept whatever its
 * label becomes: rows are stored under it. Before that an id FOLLOWS its
 * label. The editor saves while a person is still typing, so an id frozen
 * at the first save is "fol" for a field that ends up called "Follow up
 * on", and that is the name the model is shown and writes values under on
 * every turn in the app, for as long as the app lives. A draft has no rows
 * and nothing outside it holds its ids, so there the id is always the
 * label's own, and what named the old id inside the design is moved along
 * with it (`resolver`).
 *
 * A label emptied for a moment keeps the id it had: there is nothing to
 * make a new one from, and dropping it would drop every view built on the
 * field while its name is being retyped.
 *
 * An app that has rows and is being changed is both at once, item by item.
 * What it has now is `pinned`: an item that arrives with one of those ids
 * keeps it whatever its label becomes, and everything beside it is new and
 * follows its label until the change is approved. One switch for the whole
 * design could not say that: fixed, a field added as "Fol" stays `fol` once
 * it is "Follow up on"; not fixed, relabelling a field that has rows leaves
 * every value under an id that is no longer a field.
 *
 * And an id the app has ever had (`barred`) is never made for something
 * new: "Pages" removed and added again would show the old numbers as its
 * own, a thing would show another's rows, an option would give its meaning
 * to rows that chose something else. It is stricter than `held`. An id on
 * it is not kept for arriving with it either, with a label or without:
 * anybody can send an id, and only a pin says this is the item the id was
 * made for.
 *
 * Nor is an id made that every object answers to (`answeredByAll`): a
 * field called "Constructor" is `constructor_2`. One that is pinned is
 * kept all the same, because an app made before this has its rows under
 * it.
 */
function assign(items: Named[], opts: { fixed: boolean; fallback: string; never?: ReadonlySet<string>; held?: ReadonlySet<string>; pinned?: ReadonlySet<string>; barred?: ReadonlySet<string> }): string[] {
  const never = opts.never ?? NONE;
  const held = opts.held ?? NONE;
  const pinned = opts.pinned ?? NONE;
  const barred = opts.barred ?? NONE;
  const used = new Set<string>();
  const out: Array<string | null> = items.map(() => null);
  // What is kept is settled first, so nothing derived takes its id.
  items.forEach((item, i) => {
    if (!item.given || never.has(item.given) || used.has(item.given)) return;
    if (!pinned.has(item.given)) {
      if (barred.has(item.given) || answeredByAll(item.given)) return;
      if (!opts.fixed && item.label) return;
    }
    out[i] = item.given;
    used.add(item.given);
  });
  items.forEach((item, i) => {
    if (out[i] !== null) return;
    // A label with no plain letter in it still needs an id to be a field at all.
    const base = slug(item.label) || (item.label ? opts.fallback : "");
    if (!base) {
      out[i] = "";
      return;
    }
    let id = base;
    // An id rows already hold values under is not handed to a new field:
    // "Pages" removed and added again would show the old numbers as its
    // own. The field that has it already is not new. What is derived is the
    // same on every save, so the step is too: a new "Pages" is pages_2 the
    // first time and the third.
    for (let n = 2; used.has(id) || never.has(id) || barred.has(id) || answeredByAll(id) || (held.has(id) && id !== item.given); n++) id = `${base}_${n}`;
    out[i] = id;
    used.add(id);
  });
  return out as string[];
}

/** What a name inside the design means after `assign`: the id it arrived
 *  as, moved to what that became, or an id as it is now. The first is
 *  tried first, so when two fields trade ids each reference follows its
 *  own field.
 *
 *  An id as it is now counts only for an item that arrived with no id or
 *  with that one. Ids follow labels, so when "writers" is removed the
 *  thing that was "writers_2" becomes "writers", and a field that belonged
 *  to the removed one would land on its neighbour with nothing said. A
 *  name that was only ever another item's is gone, and is cleared.
 *
 *  A pinned id is followed first by the same rule, with nothing added: the
 *  item that kept it arrived with it, and of two that arrive with one id
 *  the first is both the one `assign` lets keep it and the one a name
 *  follows. So a new field given the old label of a relabelled one (and a
 *  stepped id) is never where what named the old one lands. */
function resolver(given: string[], ids: string[]): (name: unknown) => string | undefined {
  const moved = new Map<string, string>();
  given.forEach((g, i) => {
    if (g && ids[i] && !moved.has(g)) moved.set(g, ids[i]!);
  });
  const fresh = new Set(ids.filter((id, i) => id && (!given[i] || given[i] === id)));
  return (name) => (typeof name !== "string" || !name ? undefined : (moved.get(name) ?? (fresh.has(name) ? name : undefined)));
}

/* ─────────────────────────────────────────────────────────── templates ── */

type Params = Omit<DesignView, "id" | "label">;

interface ViewBody {
  collection: string;
  columns?: string[];
  computed?: Array<{ id: string; label: string; expr: string }>;
  keep?: string;
  orderBy?: { field: string; direction: "asc" | "desc" };
  limit?: number;
}

interface Spec {
  /** The label when the person gave none. */
  label: string;
  /** For the model: when this view is the answer. Also the line under the tick. */
  description: string;
  body: ViewBody;
}

/** A field that has no id yet has no label yet: it is not something a view,
 *  a title or a formula can name. */
const live = (thing: DesignThing): DesignField[] => thing.fields.filter((f) => f.id !== "");
const dateish = (thing: DesignThing): DesignField[] => live(thing).filter((f) => f.type === "date" || f.type === "date_time");
const plainDates = (thing: DesignThing): DesignField[] => live(thing).filter((f) => f.type === "date");
const ticks = (thing: DesignThing): DesignField[] => live(thing).filter((f) => f.type === "yes_no");
const thingOf = (design: Design, id: string | undefined): DesignThing | null => (id ? (design.things.find((t) => t.id === id) ?? null) : null);
const fieldOf = (thing: DesignThing, id: string | undefined, among: (thing: DesignThing) => DesignField[]): DesignField | null => (id ? (among(thing).find((f) => f.id === id) ?? null) : null);

const pointsAt = (field: DesignField, ref: string): boolean => (field.type === "belongs_to" && field.to === ref) || (field.type === "person" && field.fromContacts === true && ref === PEOPLE);

/**
 * The field a row of a thing is titled by in the manifest.
 *
 * A named thing: the field it is called by. Entries have no name, and
 * giving them one quietly breaks adding: add_record (src/tools/records.ts)
 * turns a new row whose one-line title equals an old row's into a CHANGE
 * to the old row. That rule is for names ("Tom Reed moved to Hooli"
 * must not make a second Tom Reed) and would make the second "Starbucks"
 * an edit to the first expense. So entries get a title only when they have
 * a required long text: a long text title is exempt from that rule, and it
 * is the one field src/apps/said.ts fills with the person's own sentence
 * when the model's wording is not theirs. That is how the shipped
 * Follow-ups is built (its title is the required Summary). With no such
 * field the title is left out and a row goes by its first field.
 */
function titleOf(thing: DesignThing): string | null {
  if (thing.calledBy !== null) return live(thing).some((f) => f.id === thing.calledBy) ? thing.calledBy : null;
  return live(thing).find((f) => f.type === "long_text" && f.required)?.id ?? null;
}

/** A view that leads with a date: the date, what the row is called, then
 *  what else fits in a cell. Long text is left out unless it is the title:
 *  it is the one thing a row has to say for itself. */
function columnsFrom(thing: DesignThing, first: string): string[] {
  const title = titleOf(thing);
  const rest = live(thing)
    .filter((f) => f.id !== first && f.id !== title && f.type !== "long_text")
    .map((f) => f.id);
  return [first, ...(title && title !== first ? [title] : []), ...rest].slice(0, 5);
}

/** What `last_per` and `quiet` list: a thing of the design, or the people
 *  of Contacts, as far as a view of them needs to know either. */
interface Target {
  ref: string;
  singular: string;
  plural: string;
  /** The column a row is known by. */
  lead: string;
  /** Other columns worth showing, in order. */
  more: string[];
  fieldIds: ReadonlySet<string>;
}

function targetOf(design: Design, ref: string): Target | null {
  if (ref === PEOPLE) {
    if (!PEOPLE_FIELDS.includes("name")) return null;
    return { ref, singular: "person", plural: "people", lead: "name", more: ["company", "email"].filter((f) => PEOPLE_FIELDS.includes(f)), fieldIds: new Set(PEOPLE_FIELDS) };
  }
  const thing = thingOf(design, ref);
  if (!thing) return null;
  const fields = live(thing);
  const lead = titleOf(thing) ?? fields[0]?.id;
  if (!lead) return null;
  return {
    ref,
    singular: thing.singular,
    plural: thing.plural,
    lead,
    more: fields.filter((f) => f.id !== lead && f.type !== "long_text").map((f) => f.id),
    fieldIds: new Set(fields.map((f) => f.id)),
  };
}

/** Which date a view goes by, said only when it is not the thing's first:
 *  "Recent conversations" is by their date, and the one by the day to
 *  follow up on says so. Two views are never left with one name. */
const byDate = (among: DesignField[], date: DesignField): string => (among[0]?.id === date.id ? "" : ` by ${low(date.label)}`);

/** Which field points, said whenever more than one field of B points at A.
 *  A match has a home team and an away team, and "Teams with no match in
 *  30 days" built on the first would list a team that played away
 *  yesterday. Unlike a date the first is named too: neither is the whole. */
const asVia = (pointing: DesignField[], via: DesignField): string => (pointing.length > 1 && via.label ? ` as ${low(via.label)}` : "");

/** A sentence the harness wrote around a person's labels, or a plainer
 *  one when theirs are too long for it: never cut mid-sentence. */
const fit = (sentence: string, plain: string): string => (sentence.length <= MAX.viewDescription ? sentence : plain);

/**
 * One view of the design, worked out: its label, its line for the model,
 * and the manifest's view without its id. Null when the params do not name
 * what the template needs, which is the one test of whether a view still
 * stands (normalize drops it, offeredViews never lists it).
 *
 * Every formula here is one of the shipped Follow-ups app's, with its field
 * names taken from the design. Nothing a person typed is in a formula but
 * ids, and an id is a slug.
 */
function specOf(design: Design, view: Params): Spec | null {
  const made = (label: string, description: string, body: ViewBody): Spec => ({ label: clip(label, MAX.viewLabel), description, body });

  if (view.template === "last_per" || view.template === "quiet") {
    const a = targetOf(design, view.thing);
    const b = thingOf(design, view.from);
    if (!a || !b) return null;
    const via = live(b).find((f) => f.id === view.via && pointsAt(f, a.ref));
    const date = fieldOf(b, view.date, dateish);
    if (!via || !date) return null;
    // A computed column called what a field is called is refused by validateApp.
    let last = `last_${date.id}`;
    for (let n = 2; a.fieldIds.has(last); n++) last = `last_${date.id}_${n}`;
    const computed = [{ id: last, label: clip(`Last ${low(date.label)}`, MAX.viewLabel), expr: `latest(filter(records.${b.id}, '${via.id}', record.id), '${date.id}')` }];
    const by = byDate(dateish(b), date);
    const as = asVia(live(b).filter((f) => pointsAt(f, a.ref)), via);
    if (view.template === "last_per") {
      return made(`${cap(a.plural)} with last ${b.singular}${as}${by}`, fit(`Every ${a.singular}, with the day of the last ${b.singular}${as}${by}.`, "Each one, with the day of its last entry."), {
        collection: a.ref,
        columns: [a.lead, ...a.more.slice(0, 2), last],
        computed,
        orderBy: { field: a.lead, direction: "asc" },
      });
    }
    const n = view.days ?? 30;
    const span = `${n} ${n === 1 ? "day" : "days"}`;
    return made(`${cap(a.plural)} with no ${b.singular}${as} in ${span}${by}`, fit(`${cap(a.plural)} with no ${b.singular}${as}${by} in the last ${span}, or none at all.`, `What has had nothing in the last ${span}, or nothing at all.`), {
      collection: a.ref,
      columns: [a.lead, ...a.more.slice(0, 1), last],
      computed,
      // Never spoken to is quiet too: the first half is what keeps a row
      // whose column is empty, where days() of nothing would be nothing.
      keep: `!computed.${last} || days(computed.${last}, today) > ${n}`,
      orderBy: { field: last, direction: "asc" },
    });
  }

  const thing = thingOf(design, view.thing);
  if (!thing) return null;
  switch (view.template) {
    case "all": {
      const title = thing.calledBy !== null ? titleOf(thing) : null;
      const label = title ? (live(thing).find((f) => f.id === title)?.label ?? "") : "";
      return made(
        `All ${thing.plural}`,
        title ? fit(`Every ${thing.singular}, by ${low(label)}.`, "Every one, by name.") : fit(`Every ${thing.singular}, in the order they were added.`, "Every one, in the order they were added."),
        { collection: thing.id, ...(title ? { orderBy: { field: title, direction: "asc" as const } } : {}) },
      );
    }
    case "recent": {
      const date = fieldOf(thing, view.date, dateish);
      if (!date) return null;
      return made(`Recent ${thing.plural}${byDate(dateish(thing), date)}`, fit(`The newest ${thing.plural} first, by ${low(date.label)}.`, "The newest first."), {
        collection: thing.id,
        columns: columnsFrom(thing, date.id),
        orderBy: { field: date.id, direction: "desc" },
        limit: 50,
      });
    }
    case "not_yet": {
      const flag = fieldOf(thing, view.flag, ticks);
      if (!flag) return null;
      return made(`${cap(thing.plural)} not ${low(flag.label)}`, fit(`${cap(thing.plural)} that are not ${low(flag.label)} yet.`, "What is not ticked yet."), { collection: thing.id, keep: `!record.${flag.id}` });
    }
    case "due": {
      const date = fieldOf(thing, view.date, plainDates);
      const flag = fieldOf(thing, view.flag, ticks);
      if (!date || (view.flag && !flag)) return null;
      return made(
        `${cap(thing.plural)} due${byDate(plainDates(thing), date)}`,
        flag
          ? fit(`${cap(thing.plural)} whose ${low(date.label)} has come or passed and are not ${low(flag.label)}.`, "What is due today or earlier and not ticked.")
          : fit(`${cap(thing.plural)} whose ${low(date.label)} is today or earlier.`, "What is due today or earlier."),
        {
          collection: thing.id,
          columns: columnsFrom(thing, date.id),
          // A row with no day is not due: without the middle test days() of
          // nothing is nothing, and nothing >= 0 is true.
          keep: `${flag ? `!record.${flag.id} && ` : ""}record.${date.id} && days(record.${date.id}, today) >= 0`,
          orderBy: { field: date.id, direction: "asc" },
        },
      );
    }
    default:
      return null;
  }
}

/** A view holding only what its template reads, in one key order, with its
 *  id: two views of the same params are then the same object. */
function shaped(p: Params & { label?: string }): DesignView {
  const view: DesignView = { id: "", template: p.template, thing: p.thing, label: p.label ?? "" };
  const lasts = p.template === "last_per" || p.template === "quiet";
  if ((p.template === "recent" || p.template === "due" || lasts) && p.date) view.date = p.date;
  if ((p.template === "not_yet" || p.template === "due") && p.flag) view.flag = p.flag;
  if (lasts && p.from) view.from = p.from;
  if (lasts && p.via) view.via = p.via;
  if (p.template === "quiet") view.days = daysOf(p.days);
  view.id = viewId(view);
  return view;
}

/** What of a view its id is made from: the template, the thing listed,
 *  the thing counted, and the one field the template turns on. */
function idParams(view: Params): [TemplateId, string, string | undefined, string | undefined] {
  const lasts = view.template === "last_per" || view.template === "quiet";
  const key = view.template === "not_yet" ? view.flag : view.template === "all" ? undefined : view.date;
  return [view.template, view.thing, lasts ? view.from : undefined, key];
}

const daysOf = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? Math.min(3650, Math.max(1, Math.round(value))) : 30);

/**
 * The id a view of these params has: `<template>_<thing>[_<from>][_<date or
 * flag>]`. A slug of at most 64 characters; one that would be longer ends
 * in a short hash of the whole, so two long ones stay two.
 *
 * `via`, `days` and a due view's `flag` are not in it. Two views that
 * differ only in those are one view set two ways, and the id the model
 * picks a view by stays the same when the person changes 30 days to 60.
 *
 * Two views that are not one can still meet on an id: the parts are joined
 * with the character a part may hold, so when one thing's plural is
 * another's plus the first words of a field ("trips" by "home start",
 * "trips home" by "start") both read recent_trips_home_start. The second
 * is not kept, and normalizeDesign's note is what says so.
 */
export function viewId(view: Omit<DesignView, "id" | "label">): string {
  const [template, thing, from, key] = idParams(view);
  const id = [template, slug(thing), from, key]
    .map((part) => (part === undefined ? "" : SLUG.test(part) ? part : slug(part)))
    .filter(Boolean)
    .join("_");
  return id.length <= MAX.id ? id : `${id.slice(0, 55).replace(/_+$/, "")}_${hash(id)}`;
}

/** Every view the fields allow, once each, in the order the editor lists
 *  them and the app shows them. `clashes` is given each view that stands
 *  and is left out because another view has its id (viewId says how), with
 *  the one that has it: the same view set another way is not one of them. */
function candidates(design: Design, clashes?: Array<[DesignView, DesignView]>): DesignView[] {
  const out: DesignView[] = [];
  const seen = new Map<string, DesignView>();
  const add = (params: Params): void => {
    const view = shaped(params);
    const first = seen.get(view.id);
    if (first) {
      if (clashes && idParams(first).join("\n") !== idParams(view).join("\n") && specOf(design, view)) clashes.push([first, view]);
      return;
    }
    if (!specOf(design, view)) return;
    seen.set(view.id, view);
    out.push(view);
  };
  const things = design.things.filter((t) => t.id !== "");
  for (const t of things) add({ template: "all", thing: t.id });
  for (const t of things) {
    for (const d of dateish(t)) add({ template: "recent", thing: t.id, date: d.id });
    // The tick has no place to choose which box means "done", so the
    // first is offered and the view's description names it.
    const flag = ticks(t)[0];
    for (const d of plainDates(t)) add({ template: "due", thing: t.id, date: d.id, ...(flag ? { flag: flag.id } : {}) });
    for (const f of ticks(t)) add({ template: "not_yet", thing: t.id, flag: f.id });
  }
  for (const a of [...things.map((t) => t.id), PEOPLE]) {
    for (const b of things) {
      for (const via of live(b)) {
        if (!pointsAt(via, a)) continue;
        for (const d of dateish(b)) {
          add({ template: "last_per", thing: a, from: b.id, via: via.id, date: d.id });
          add({ template: "quiet", thing: a, from: b.id, via: via.id, date: d.id, days: 30 });
        }
      }
    }
  }
  return out;
}

/**
 * Every view the design's fields make possible, each with the label it has
 * when the person gives none and the line that says what it shows. `on`
 * says it is in design.views, and then the offer is that view as the
 * design has it (its label, its days). The editor shows these as ticks.
 *
 *   all       every thing
 *   recent    a thing with a date or date-and-time field: newest first, 50
 *   not_yet   a thing with a yes / no field: the rows where it is not ticked
 *   due       a thing with a date field: the rows whose day has come, and,
 *             with a yes / no field, that are not ticked
 *   last_per  A, pointed at by a field of B, where B has a date: every A
 *             with the day of its last B
 *   quiet     the same, kept to the A's with no B in the last N days
 *
 * A can be the people of Contacts, when B has a person field from Contacts.
 */
export function offeredViews(design: Design): Array<DesignView & { on: boolean; defaultLabel: string; description: string }> {
  const mine = new Map(design.views.map((v) => [viewId(v), v]));
  const out: Array<DesignView & { on: boolean; defaultLabel: string; description: string }> = [];
  for (const candidate of candidates(design)) {
    const held = mine.get(candidate.id);
    const own = held ? shaped(held) : null;
    const ownSpec = own ? specOf(design, own) : null;
    const view = own && ownSpec ? own : candidate;
    const spec = ownSpec ?? specOf(design, candidate)!;
    out.push({ ...view, on: Boolean(own && ownSpec), defaultLabel: spec.label, description: spec.description });
  }
  return out;
}

/**
 * The views a fresh design starts with: every thing whole; the newest
 * first for entries with one date; and the last of each where one field
 * points and one date dates it. Never more than an app may hold, and the
 * whole lists first, so every thing opens to something.
 *
 * What is due is never one of them, however few fields there are to choose
 * from. One date and one tick say which two are meant, and nothing about
 * whether the date is a day something falls due: a plant with "Last
 * watered" and "Needs repotting" started with a view of plants "whose last
 * watered has come or passed and are not needs repotting", which the keeper
 * would then have answered questions from. It is a tick in the editor.
 */
export function defaultViews(design: Design): DesignView[] {
  const wanted = candidates(design).filter((v) => {
    const thing = thingOf(design, v.thing);
    switch (v.template) {
      case "all":
        return true;
      case "recent":
        return thing !== null && thing.calledBy === null && dateish(thing).length === 1;
      case "last_per": {
        const from = thingOf(design, v.from);
        return from !== null && dateish(from).length === 1 && live(from).filter((f) => pointsAt(f, v.thing)).length === 1;
      }
      default:
        return false;
    }
  });
  return wanted.slice(0, APP_CAPS.views);
}

/* ─────────────────────────────────────────────────────────── normalize ── */

/** The ids an installed app has now: its own, each thing's, each field's
 *  and each option's value. Rows are stored under them. (versions.ts reads
 *  them off the app; they are defined here because this file imports
 *  nothing that reads the disk.) */
export interface Pins {
  app: string;
  things: Record<string, { fields: Record<string, { options: string[] }> }>;
}

/** Every id an app has ever had, now or in a version that was kept or in a
 *  row: things, fields per thing, and option values per "<thing>.<field>". */
export interface EverHeld {
  things: string[];
  fields: Record<string, string[]>;
  options: Record<string, string[]>;
}

export interface NormalizeContext {
  /** Ids no new field may take: per collection id, the field ids rows already hold values under. */
  heldFieldIds?: Record<string, string[]>;
  /** App ids that are taken or reserved (installed apps, shipped apps, RESERVED_APP_IDS, MODULE_IDS). */
  takenAppIds?: string[];
  /** True once the app exists: no id that is set is derived again. */
  idFixed?: boolean;
  /** Editing an app that exists. An item that ARRIVES with an id listed here
   *  keeps it whatever its label says; every other id follows its label, as in
   *  a draft. The app's id is `pins.app`, always. */
  pins?: Pins;
  /** Ids that may not be DERIVED for something new (things, fields per thing,
   *  option values per "<thing>.<field>"). Supersedes heldFieldIds, which stays
   *  for its tests. An item arriving with an id in `resurrect` is exempt. */
  everHeld?: EverHeld;
  /** Field ids, per thing, that may come back with their old id (Put back). */
  resurrect?: Record<string, string[]>;
}

const record = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const records = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? value.map(record).filter((r): r is Record<string, unknown> => r !== null) : []);
const idOf = (value: unknown, never: ReadonlySet<string> = NONE): string => (typeof value === "string" && SLUG.test(value) && !never.has(value) ? value : "");
const quoted = (text: string): string => `"${clip(text, 40)}"`;

/** What a row can be called by: something written out on one line. A tick,
 *  a choice or a row of another collection is stored as a value nobody
 *  reads (a reference is the other row's id), and a row would be titled by
 *  that. Long text is written out and still refused: a long text title is
 *  exempt from add_record's same-name rule (titleOf says why entries want
 *  that), so things named by one would never be told apart by name. */
const names = (field: DesignField): boolean => !["yes_no", "choice", "choices", "belongs_to", "long_text"].includes(field.type) && !(field.type === "person" && field.fromContacts === true);

const TEMPLATE_WORDS: Record<TemplateId, string> = {
  all: "everything",
  recent: "the newest first",
  not_yet: "what is not ticked yet",
  due: "what is due",
  last_per: "the last of each",
  quiet: "what has gone quiet",
};

/**
 * Make a design whole, whatever arrived: text cleaned, every id assigned
 * (`assign` says when one is kept and when it follows its label), the app's
 * id derived from its name until the app exists, and everything that names
 * something else in the design (what a thing is called by, what a field
 * belongs to, what a view is built on) either moved along with a rename or
 * cleared when what it named is gone. A view whose params no longer stand
 * is left out and `notes` says so; a view's id is derived again from its
 * params; views are put in the order they are offered in, which is the
 * order the editor ticks them in and so the order the app will show.
 *
 * Never refuses and never reads the disk. Doing it twice changes nothing.
 *
 * For an app that has rows (`ctx.pins`) the ids it has are kept and nothing
 * else about it is held here: that its name, its nouns and a field's kind
 * stay as they are is the caller's to put back before this is called, and
 * the comparison's to refuse (change.ts). This only makes sure no id moves
 * under a row and none is handed out twice.
 *
 * Counts are not cut here. A seventh thing or a seventeenth field is the
 * person's, and the checker says it is one too many: an app is refused at
 * its caps, never trimmed to them.
 */
export function normalizeDesign(input: unknown, ctx: NormalizeContext = {}): { design: Design; notes: string[] } {
  const notes: string[] = [];
  const raw = record(input);
  if (!raw) {
    if (input !== undefined && input !== null) notes.push("That was not something an app can be made from, so this starts empty.");
    // Nothing of an app that exists is still that app: its id is the folder's.
    return { design: { ...emptyDesign(), id: ctx.pins?.app ?? "" }, notes };
  }
  const fixed = ctx.idFixed === true;

  const pins = ctx.pins;
  const name = clean(raw.name, MAX.name);
  const given = idOf(raw.id);
  let id = given;
  if (pins) {
    // The folder is there with the rows in it, whatever was sent. And its
    // own id is among the taken ones: stepped past, the working copy would
    // be of "books_2", an app nobody has.
    id = pins.app;
  } else if (!fixed || !given) {
    const taken = new Set(ctx.takenAppIds ?? []);
    // A name with no plain letter still needs a folder, and not one a
    // sentence holds: an app whose id is "app" is named by "add Ana to the
    // contacts app". The hash is of the name, so it is the same every save.
    const base = slug(name) || (name ? `app_${hash(name)}` : "");
    id = base;
    for (let n = 2; id && taken.has(id); n++) id = `${base}_${n}`;
  }

  const rawThings = records(raw.things);
  const nouns = rawThings.map((t) => ({ singular: clean(t.singular, MAX.noun), plural: clean(t.plural, MAX.noun) }));
  const thingGiven = rawThings.map((t) => idOf(t.id));
  const thingsNow = Object.keys(pins?.things ?? {});
  const thingIds = assign(
    nouns.map((n, i) => ({ given: thingGiven[i]!, label: n.plural || n.singular })),
    { fixed, fallback: "things", pinned: new Set(thingsNow), barred: new Set([...thingsNow, ...(ctx.everHeld?.things ?? [])]) },
  );
  const thingNamed = resolver(thingGiven, thingIds);

  const fieldNamed: Array<(name: unknown) => string | undefined> = [];
  const things: DesignThing[] = rawThings.map((t, i) => {
    const noun = nouns[i]!;
    const rawFields = records(t.fields);
    const labels = rawFields.map((f) => clean(f.label, MAX.label));
    const fieldGiven = rawFields.map((f) => idOf(f.id, NOT_A_FIELD));
    const thingId = thingIds[i]!;
    // Looked up by the id the thing ended with. A thing has a pinned id only
    // by arriving with it, so these are the fields of that thing and never
    // of a new one that was given its name.
    const fieldsNow = own(pins?.things, thingId)?.fields;
    const idsNow = Object.keys(fieldsNow ?? {});
    const back = own(ctx.resurrect, thingId) ?? [];
    const ids = assign(
      labels.map((label, k) => ({ given: fieldGiven[k]!, label })),
      {
        fixed,
        fallback: "field",
        never: NOT_A_FIELD,
        held: new Set(own(ctx.heldFieldIds, thingId) ?? []),
        pinned: new Set([...idsNow, ...back]),
        barred: new Set([...idsNow, ...(own(ctx.everHeld?.fields, thingId) ?? [])]),
      },
    );
    const named = resolver(fieldGiven, ids);
    fieldNamed.push(named);

    const fields = rawFields.map((f, k): DesignField => {
      const label = labels[k]!;
      const known = (DESIGN_TYPES as readonly unknown[]).includes(f.type);
      if (!known && f.type !== undefined) notes.push(`${label ? quoted(label) : "A field"} had a kind Enio does not have, so it is text now.`);
      const type: DesignType = known ? (f.type as DesignType) : "text";
      // A tick always has a value: not ticked is no. Needed, a no could not
      // be filled in: an unticked box reads as a value that is missing, to
      // the form and to the keeper alike.
      const field: DesignField = { id: ids[k]!, label, type, required: f.required === true && type !== "yes_no" };
      if (type === "choice" || type === "choices") {
        // A model writes a list of words as readily as a list of objects.
        const rawOptions = (Array.isArray(f.options) ? f.options : []).map((o) => (typeof o === "string" ? { label: o } : record(o))).filter((o): o is Record<string, unknown> => o !== null);
        const optionLabels = rawOptions.map((o) => clean(o.label, MAX.option));
        const had = own(ctx.everHeld?.options, `${thingId}.${field.id}`) ?? [];
        // A field put back comes back whole: its rows hold the values it
        // had, so those are its own again. An option added to it since is
        // new, and follows its label like any other.
        const valuesNow = own(fieldsNow, field.id)?.options ?? (back.includes(field.id) ? had : []);
        const values = assign(
          rawOptions.map((o, n) => ({ given: idOf(o.value), label: optionLabels[n]! })),
          { fixed, fallback: "option", pinned: new Set(valuesNow), barred: new Set([...valuesNow, ...had]) },
        );
        field.options = optionLabels.map((optionLabel, n) => ({ value: values[n]!, label: optionLabel }));
      }
      if (type === "belongs_to") {
        const to = thingNamed(f.to);
        if (to) field.to = to;
        else if (typeof f.to === "string" && f.to) notes.push(`What ${label ? quoted(label) : "a field"} belonged to is gone. Choose what it belongs to.`);
      }
      if (type === "person") field.fromContacts = f.fromContacts === true;
      return field;
    });

    let calledBy: string | null = null;
    if (typeof t.calledBy === "string" && t.calledBy) {
      const field = fields.find((f) => f.id !== "" && f.id === named(t.calledBy));
      if (!field) notes.push(`The field ${noun.plural || "these"} were called by is gone, so each is its own entry until you choose another.`);
      else if (!names(field)) notes.push(`${cap(noun.plural || "these")} cannot be called by ${quoted(field.label)}: a row is called by something written out, like a name. Choose a text field.`);
      else calledBy = field.id;
    }
    return { id: thingIds[i]!, singular: noun.singular, plural: noun.plural, calledBy, fields };
  });

  const words: string[] = [];
  for (const w of Array.isArray(raw.words) ? raw.words : []) {
    const word = clean(typeof w === "string" ? w.toLowerCase() : "", MAX.word);
    if (word && !words.includes(word)) words.push(word);
  }

  const design: Design = {
    v: 1,
    id,
    name,
    description: clean(raw.description, MAX.description),
    icon: (APP_ICONS as readonly unknown[]).includes(raw.icon) ? (raw.icon as string) : "box",
    things,
    views: [],
    words,
    example: clean(raw.example, MAX.example),
  };

  const order = candidates(design).map((v) => v.id);
  const views = new Map<string, DesignView>();
  for (const v of records(raw.views)) {
    const label = clean(v.label, MAX.viewLabel);
    if (!(TEMPLATES as readonly unknown[]).includes(v.template)) {
      notes.push(`${label ? `The view ${quoted(label)}` : "A view"} is of a kind Enio does not have, so it was left out.`);
      continue;
    }
    const template = v.template as TemplateId;
    const lasts = template === "last_per" || template === "quiet";
    const thing = v.thing === PEOPLE ? PEOPLE : thingNamed(v.thing);
    const from = lasts ? thingNamed(v.from) : undefined;
    // A view's fields are its own thing's, or, for the last of each, the
    // fields of the thing whose rows are counted.
    const fieldsAt = thingIds.indexOf((lasts ? from : thing) ?? "");
    const named = fieldsAt >= 0 && (lasts ? from : thing) ? fieldNamed[fieldsAt]! : () => undefined;
    const date = named(v.date);
    const flag = named(v.flag);
    const via = named(v.via);
    const params: Params & { label: string } = {
      template,
      thing: thing ?? "",
      label,
      ...(date ? { date } : {}),
      // A due view's tick box is optional: one that is gone leaves the view
      // standing as "whose day has come".
      ...(flag && fieldOf(design.things[fieldsAt]!, flag, ticks) ? { flag } : {}),
      ...(from ? { from } : {}),
      ...(via ? { via } : {}),
      ...(typeof v.days === "number" ? { days: v.days } : {}),
    };
    const view = shaped(params);
    const spec = specOf(design, view);
    if (!spec) {
      notes.push(`The view ${label ? quoted(label) : `of ${TEMPLATE_WORDS[template]}`} was left out: a field or a thing it was built on is no longer there.`);
      continue;
    }
    const kept = views.get(view.id);
    if (!kept) {
      views.set(view.id, view);
      continue;
    }
    // The same view sent twice is one view. Another view under the same id
    // (viewId says how) cannot be kept beside the first, and leaving it
    // out unsaid is a tick that never holds with no reason given.
    if (idParams(kept).join("\n") !== idParams(view).join("\n")) {
      notes.push(`The view ${quoted(label || spec.label)} was left out: it and ${quoted(kept.label || specOf(design, kept)!.label)} are built on names that read the same once joined. Rename one of the two things, or the field, to keep both.`);
    }
  }
  const place = (v: DesignView): number => {
    const at = order.indexOf(v.id);
    return at < 0 ? order.length : at;
  };
  design.views = [...views.values()].sort((a, b) => place(a) - place(b));
  return { design, notes };
}

/* ───────────────────────────────────────────────────────────── compile ── */

/**
 * Nouns other agents' work goes by: word → what Enio already does with it.
 * An app named for one is still an app, and the router has been sending
 * "add a todo" somewhere else since before the app existed. The editor
 * says so, and how to be sure of being heard.
 */
export const HOMED_NOUNS: Record<string, string> = {
  todo: "keeps todos",
  todos: "keeps todos",
  task: "keeps tasks",
  tasks: "keeps tasks",
  calendar: "keeps a calendar",
  event: "keeps events",
  events: "keeps events",
  appointment: "keeps appointments",
  appointments: "keeps appointments",
  reminder: "sets reminders",
  reminders: "sets reminders",
  note: "keeps notes",
  notes: "keeps notes",
  email: "reads email",
  emails: "reads email",
  mail: "reads email",
  contact: "keeps contacts",
  contacts: "keeps contacts",
};

export interface CompileContext {
  /** Words other installed apps own: word → the app's name. */
  wordOwners?: Record<string, string>;
}

export interface Compiled {
  /** What will be app.json: an object AppManifest.parse accepts when the design is sound. */
  manifest: unknown;
  /** The body of SKILL.md, at most 700 characters. */
  guide: string;
  /** The whole SKILL.md: front matter, then the guide. */
  skill: string;
  /** What the person should read but that does not stop Add. Each is one sentence or two. */
  flags: Array<{ path: string; message: string }>;
  /** Shared apps this design needs. */
  uses: string[];
}

function compileField(thing: DesignThing, field: DesignField, firstDate: string | null): Record<string, unknown> {
  const head = { id: field.id, label: field.label };
  // What a row is called by has to be there, whatever the tick says: a row
  // with no name cannot be found, pointed at or changed by name.
  const tail = field.required || field.id === thing.calledBy ? { required: true } : {};
  // An entry happened when it was logged unless somebody says otherwise:
  // "I spent 12 at the bakery" names no day and means today.
  const now = field.id === firstDate ? { defaultValue: "now" } : {};
  switch (field.type) {
    case "text":
      return { ...head, type: "text", ...tail };
    case "long_text":
      return { ...head, type: "longText", ...tail };
    case "number":
      return { ...head, type: "number", ...tail };
    case "yes_no":
      return { ...head, type: "boolean", ...tail };
    case "date":
      return { ...head, type: "date", ...now, ...tail };
    case "date_time":
      return { ...head, type: "datetime", ...now, ...tail };
    case "choice":
      return { ...head, type: "select", options: (field.options ?? []).map((o) => ({ value: o.value, label: o.label })), ...tail };
    case "choices":
      return { ...head, type: "multiSelect", options: (field.options ?? []).map((o) => ({ value: o.value, label: o.label })), ...tail };
    case "email":
      return { ...head, type: "email", ...tail };
    case "web_address":
      return { ...head, type: "url", ...tail };
    case "phone":
      return { ...head, type: "phone", ...tail };
    case "person":
      return field.fromContacts ? { ...head, type: "reference", collection: PEOPLE, ...tail } : { ...head, type: "text", ...tail };
    case "belongs_to":
      return { ...head, type: "reference", collection: field.to ?? "", ...tail };
  }
}

/**
 * How the app is used, in the skill's place: what it keeps and what cannot
 * be left out, and nothing else. A guide that showed a call got the example
 * back as the call (CLAUDE.md, the Reminders guide), so there is no example
 * here; how to call a tool is the tool's own description.
 *
 * It is in the prompt whole on every turn in the app, so it is built to
 * fit: sentences about single things are left off from the end until it
 * does, and no sentence is ever cut.
 */
function guideOf(design: Design): string {
  const things = design.things.filter((t) => t.singular && t.plural);
  const name = design.name || "This app";
  const heads = [
    `${name} keeps ${joined(things.map((t) => t.plural))}. One row is ${joined(things.map((t) => `one ${t.singular}`), "or")}.`,
    `${name} keeps ${joined(things.map((t) => t.plural))}.`,
    `${name} is one of the user's own apps.`,
  ];
  const tail = "Fill in only what the user said. Nothing is saved until the user saves the form.";
  const lines: Array<{ thing: number; text: string }> = [];
  things.forEach((t, i) => {
    const needed = t.fields.filter((f) => f.label && (f.required || (f.id !== "" && f.id === t.calledBy))).map((f) => f.label);
    if (needed.length > 0) lines.push({ thing: i, text: `${cap(article(t.singular))} needs ${joined(needed)}.` });
    if (t.calledBy === null) lines.push({ thing: i, text: `Each ${t.singular} is its own row, even when it looks like an earlier one.` });
  });
  const build = (head: string, kept: typeof lines): string => {
    const perThing = things.map((_, i) => kept.filter((l) => l.thing === i).map((l) => l.text).join(" ")).filter(Boolean);
    return [things.length > 0 || head === heads[2] ? head : heads[2]!, perThing.join("\n"), tail].filter(Boolean).join("\n\n");
  };
  for (const head of heads) {
    for (let keep = lines.length; keep >= 0; keep--) {
      const text = build(head, lines.slice(0, keep));
      if (text.length <= GUIDE_MAX) return text;
    }
  }
  return tail;
}

/**
 * Design → the app it is: the manifest, the guide, and what the person
 * should be told on the way. Expects a normalized design; a view whose
 * params do not stand is left out, as normalize would have.
 *
 * Field order is as designed, and nothing a person did not choose is
 * added to a collection: the manifest is the design with its ids, types
 * and formulas written out.
 */
export function compileDesign(design: Design, ctx: CompileContext = {}): Compiled {
  const flags: Compiled["flags"] = [];

  const contact = design.things.flatMap((t) => t.fields).find((f) => f.type === "person" && f.fromContacts === true);
  const uses = contact ? ["contacts"] : [];

  const collections = design.things.map((thing) => {
    const title = titleOf(thing);
    const firstDate = thing.calledBy === null ? (dateish(thing)[0]?.id ?? null) : null;
    return {
      id: thing.id,
      label: cap(thing.plural),
      singular: thing.singular,
      plural: thing.plural,
      ...(title ? { titleField: title } : {}),
      fields: thing.fields.map((f) => compileField(thing, f, firstDate)),
    };
  });

  const views = design.views.flatMap((v) => {
    const view = shaped(v);
    const spec = specOf(design, view);
    return spec ? [{ id: view.id, label: v.label || spec.label, description: spec.description, ...spec.body }] : [];
  });

  // The floor: a message that says "book" is about the app that keeps
  // books, whether or not the person thought to say so.
  const floor = design.things.flatMap((t) => [low(t.singular), low(t.plural)]).filter(Boolean);
  const said = [...new Set([...floor, ...design.words.map(low)])];
  const plain = said.filter((w) => WORD.test(w));
  for (const w of said) {
    if (!WORD.test(w)) flags.push({ path: "words", message: `${quoted(w)} cannot be one of the words yet: only plain letters.` });
  }
  const words = plain.slice(0, APP_CAPS.words);
  if (plain.length > words.length) {
    flags.push({ path: "words", message: `Only ${APP_CAPS.words} words fit, so ${joined(plain.slice(APP_CAPS.words).map(quoted))} ${plain.length - words.length === 1 ? "was" : "were"} left out.` });
  }
  for (const w of words) {
    const owner = own(ctx.wordOwners, w);
    if (owner) flags.push({ path: "words", message: `${quoted(w)} is also a word of ${owner}: you will be asked which app you mean.` });
  }
  const homed = new Set<string>();
  for (const w of new Set([...floor, ...words])) {
    const does = own(HOMED_NOUNS, w);
    // Contacts itself is where contacts are kept.
    if (!does || homed.has(does) || (does === HOMED_NOUNS.contacts && design.id === "contacts")) continue;
    homed.add(does);
    flags.push({ path: "words", message: `Enio already ${does} somewhere else. A message that does not name this app may go there${design.name ? `; say "in ${design.name}"` : ""}.` });
  }

  // A view the fields allow and the editor cannot offer, because another
  // view has its id (viewId says how). The editor lists a tick per id, so
  // without this the second view is simply not there, with no reason given.
  const clashes: Array<[DesignView, DesignView]> = [];
  candidates(design, clashes);
  for (const [first, second] of clashes) {
    const message = `${quoted(specOf(design, second)!.label)} cannot be offered as a view: it and ${quoted(specOf(design, first)!.label)} are built on names that read the same once joined. Rename one of the two things, or the field, to have both.`;
    if (!flags.some((f) => f.message === message)) flags.push({ path: "views", message });
  }

  const plurals = design.things.map((t) => t.plural).filter(Boolean);
  const written = plurals.length > 0 ? `Keeps your ${joined(plurals)}.` : "";
  const description = design.description || (written.length <= MAX.description ? written : "");

  const manifest = {
    id: design.id,
    name: design.name,
    description,
    icon: design.icon,
    ...(contact ? { uses: [{ module: "contacts", access: "readwrite", reason: `${contact.label} is a person in your Contacts.` }] } : {}),
    collections,
    views,
    words,
    ...(design.example ? { example: design.example } : {}),
  };

  const guide = guideOf(design);
  // Nothing a person typed is in the front matter: it is read as YAML, and
  // a name with a colon in it would be a guide that does not load.
  const skill = `---\nname: ${design.id.replace(/_/g, "-")}\ndescription: What this app keeps and what one row of it needs.\n---\n\n${guide}\n`;
  return { manifest, guide, skill, flags, uses };
}
