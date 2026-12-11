import { z } from "zod";
import { apiProviders, askProvider } from "../cloud.js";
import { ModelUnreachableError, complete, repairJson } from "../model.js";
import { contextBudget } from "../model-settings.js";
import { neutralizeControlTokens } from "../sanitize.js";
import { FIELDS_SYSTEM, OUTLINE_TYPES, readOutline, type OutlineField } from "./author.js";
import { DESIGN_TYPES, emptyDesign, normalizeDesign, type Design, type DesignField, type DesignThing, type DesignType } from "./design.js";
import { getDraft, saveDraft, viewDraft, type Draft } from "./drafts.js";
import { appById } from "./manifest.js";
import { APP_CAPS } from "./schema/app.js";

/**
 * An app that has rows, changed by describing the change.
 *
 * The other half of changing one by hand: ticking and typing is exact, and
 * "books need an author" is one sentence. It is the Automations editor's
 * move (revisePipeline) pointed at an app. The model does not write the
 * changed app. It lists CHANGES, each naming what it touches by a handle
 * copied from a list it is shown, and the harness applies them to the
 * working copy as it stands (`applyOps`). A field or a thing no change names
 * cannot change, because nothing the model wrote is ever put in its place.
 *
 * What comes of it is SAVED to the working copy and nothing more. The person
 * then reads the same before and after as for a change made by hand, and
 * approves it or does not: no model approves, and no tool, step of an
 * automation or schedule reaches this file (app-revise.test.ts reads the
 * sources to hold that). Enio's model only: nothing here can send anything
 * to a cloud model.
 *
 * Three things are deliberate.
 *
 *   What this version cannot do is refused by a grammar before any model is
 *   asked (`cannotAsk`), each with its own sentence. Asked for a kind change
 *   it has no way to make, a model this size makes some other change and
 *   the editor shows that as done.
 *
 *   A reply is taken whole or not at all. One name that is not on the list,
 *   or one change that cannot be made, and none of it is applied: half of a
 *   change to an app with rows is a different change from the one asked for.
 *   That is the opposite of drafting (author.ts), where a bad field is
 *   mended and the rest kept, because there nothing exists yet.
 *
 *   What a new field's kind and options may be is author.ts's to say, and
 *   is asked of it here, never written again: a described change and a
 *   drafted app must not disagree about what "dropdown" means.
 */

/* ───────────────────────────────────────────────────────── the changes ── */

export type AppOp =
  | { op: "add_field"; thing: string; label: string; type: DesignType; options?: string[] }
  | { op: "change_field"; field: string; label?: string; required?: boolean }
  | { op: "remove_field"; field: string }
  | { op: "add_option"; field: string; label: string }
  | { op: "rename_option"; option: string; label: string }
  | { op: "add_thing"; one: string; many: string; called_by: string | null; fields: OutlineField[] };

export type Applied = { ok: true; design: Design; notes: string[] } | { ok: false; reason: string };

const NOT_APPLIED = "The change did not come back in a form that can be applied.";
const UNKNOWN_HANDLE = "The change named something this app does not have.";

const record = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
const cap = (text: string): string => (text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : text);
const article = (noun: string): string => `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;

/** A piece of the app inside a sentence a person reads or a line a model is
 *  shown. A label typed by hand is held to one line by design.ts and to no
 *  control token only at Add, by the checker; a working copy has not been
 *  through that yet. */
function plain(text: string): string {
  const flat = neutralizeControlTokens(text).replace(/\s+/g, " ").trim();
  return flat.length > 40 ? `${flat.slice(0, 39).replace(/[\uD800-\uDBFF]$/, "")}…` : flat;
}
const quoted = (text: string): string => `"${plain(text)}"`;
const many = (thing: DesignThing): string => plain(thing.plural || thing.singular || "these");

interface Mended {
  one: string;
  many: string;
  calledBy: string | null;
  fields: OutlineField[];
  /** What each field belongs to, as the id of a thing that was already there. */
  to: Array<string | undefined>;
  notes: string[];
}

/**
 * A new thing's nouns and fields as author.ts would keep them.
 *
 * The rules are author.ts's (which words are a kind, a choice with nothing
 * to choose from, a comma inside an option, a colon in a label), and its
 * reader is the one way in that it exports. So what a change adds is handed
 * to that reader as an answer with one thing in it, the things already
 * there beside it by name only so that "belongs to" can find them. Nothing
 * of the rules is written here, and when one is revised from a bench of
 * drafts this follows.
 */
function mendThing(one: unknown, more: unknown, calledBy: unknown, fields: unknown, others: DesignThing[]): Mended | null {
  const there = others.filter((t) => t.id && (t.singular || t.plural));
  let text: string;
  try {
    text = JSON.stringify({ name: "", things: [...there.map((t) => ({ one: t.singular, many: t.plural, fields: [] })), { one, many: more, called_by: calledBy, fields: Array.isArray(fields) ? fields : [] }] });
  } catch {
    return null;
  }
  const read = readOutline(text, { repair: true });
  // One short means the reader left the new one out: it had no name and no field.
  if (!read.ok || read.outline.things.length !== there.length + 1) return null;
  const thing = read.outline.things.at(-1)!;
  const to = thing.fields.map((field) => {
    if (field.type !== "belongs_to" || !field.to) return undefined;
    const at = read.outline.things.slice(0, -1).findIndex((t) => same(t.one, field.to!) || same(t.many, field.to!));
    return at >= 0 ? there[at]!.id : undefined;
  });
  return { one: thing.one, many: thing.many, calledBy: thing.calledBy, fields: thing.fields, to, notes: read.notes };
}

/** One label, as a field's name is kept. "" when nothing of it can be. */
function mendLabel(label: unknown): { label: string; notes: string[] } {
  const read = typeof label === "string" || typeof label === "number" ? mendThing("thing", "things", null, [{ label, type: "text" }], []) : null;
  return { label: read?.fields[0]?.label ?? "", notes: read?.notes ?? [] };
}

/** One option's text, as a choice is kept. The field is named so that a
 *  note about the option says whose it is. */
function mendOption(label: unknown, of: DesignField): { label: string; notes: string[] } {
  const read = typeof label === "string" || typeof label === "number" ? mendThing("thing", "things", null, [{ label: of.label || "this field", type: "choice", options: [label] }], []) : null;
  const kept = read?.fields[0]?.options?.[0] ?? "";
  // With nothing kept the reader's note is about a field that was never asked for.
  return { label: kept, notes: kept ? (read?.notes ?? []) : [] };
}

/** A field that is new: no id (normalizeDesign gives it one from its label
 *  and steps past every id the thing has ever had), not needed, and a
 *  person as plain text, which is the author's rule too: making it a row of
 *  Contacts is the person's tick. */
function fresh(field: OutlineField, to?: string): DesignField {
  const choice = field.type === "choice" || field.type === "choices";
  return {
    id: "",
    label: field.label,
    type: field.type,
    required: false,
    ...(choice ? { options: (field.options ?? []).map((label) => ({ value: "", label })) } : {}),
    ...(field.type === "person" ? { fromContacts: false } : {}),
    ...(field.type === "belongs_to" && to ? { to } : {}),
  };
}

/**
 * Changes applied to a design, in order. Pure and total: it reads no disk,
 * asks nothing, and whatever it is handed it answers with a design or with
 * one sentence saying why not.
 *
 * A thing or a field no change names is the SAME object it was, and a
 * change that changes nothing leaves the design the same object, which is
 * how the caller knows nothing came of it. An id is never written here: a
 * field that is renamed keeps the one it has, and a new one arrives with
 * none. A new field goes after the ones that are there.
 *
 * Nothing is applied unless all of it is. A change that names something an
 * earlier one in the same list removed is refused with the rest: skipping
 * it (the automations rule) would make "remove notes, then make notes
 * needed" a removal the person did not quite ask for.
 *
 * The result is not made whole. normalizeDesign does that when it is saved,
 * and it builds every object again, which is what must not be done here.
 */
export function applyOps(design: Design, ops: AppOp[]): Applied {
  const refuse = (reason: string): Applied => ({ ok: false, reason });
  if (!record(design) || !Array.isArray(design.things) || !Array.isArray(ops)) return refuse(NOT_APPLIED);
  let things = design.things;
  const notes: string[] = [];
  const say = (note: string): void => {
    if (!notes.includes(note)) notes.push(note);
  };
  /** Handles this list has removed, with what each was called. */
  const gone = new Map<string, string>();
  const missing = (handle: unknown): Applied => {
    const key = typeof handle === "string" ? handle : "";
    const removed = [...gone.keys()].find((g) => key === g || key.startsWith(`${g}.`));
    return refuse(removed ? `The change removed ${gone.get(removed)!} and then named it again, so none of it was made.` : UNKNOWN_HANDLE);
  };
  /** Where a handle of so many parts points, or null. A part with no id is
   *  something still being typed, and has no handle. */
  const at = (handle: unknown, parts: 1 | 2 | 3): { t: number; f: number; o: number } | null => {
    const names = typeof handle === "string" ? handle.split(".") : [];
    if (names.length !== parts || names.some((n) => !n)) return null;
    const t = things.findIndex((thing) => thing.id === names[0]);
    if (t < 0 || parts === 1) return t < 0 ? null : { t, f: -1, o: -1 };
    const f = things[t]!.fields.findIndex((field) => field.id === names[1]);
    if (f < 0 || parts === 2) return f < 0 ? null : { t, f, o: -1 };
    const o = (things[t]!.fields[f]!.options ?? []).findIndex((option) => option.value === names[2]);
    return o < 0 ? null : { t, f, o };
  };
  const putThing = (t: number, next: DesignThing): void => {
    things = things.map((thing, i) => (i === t ? next : thing));
  };
  const putField = (t: number, f: number, next: DesignField): void => {
    putThing(t, { ...things[t]!, fields: things[t]!.fields.map((field, k) => (k === f ? next : field)) });
  };
  /** Another option of the field that this text would be read as: by its
   *  name, or by what it is stored as (the checker refuses both). */
  const readsAs = (field: DesignField, text: string, but: number): boolean => (field.options ?? []).some((o, n) => n !== but && (same(o.label, text) || o.value === text.trim().toLowerCase()));

  for (const given of ops as unknown[]) {
    const op = record(given);
    if (!op) return refuse(NOT_APPLIED);
    switch (op.op) {
      case "add_field": {
        const where = at(op.thing, 1);
        if (!where) return missing(op.thing);
        const thing = things[where.t]!;
        if (thing.fields.length >= APP_CAPS.fields) return refuse(`${cap(many(thing))} already have ${thing.fields.length} fields, and ${APP_CAPS.fields} is the most.`);
        const mended = mendThing(thing.singular || "thing", thing.plural || "things", null, [{ label: op.label, type: op.type, options: op.options }], []);
        const field = mended?.fields[0];
        if (!mended || !field) return refuse("A new field needs a name.");
        if (thing.fields.some((f) => same(f.label, field.label))) return refuse(`${cap(many(thing))} already have a field called ${quoted(field.label)}.`);
        if ((field.options?.length ?? 0) > APP_CAPS.options) return refuse(`${quoted(field.label)} came with ${field.options!.length} options, and ${APP_CAPS.options} is the most.`);
        mended.notes.forEach(say);
        putThing(where.t, { ...thing, fields: [...thing.fields, fresh(field)] });
        break;
      }
      case "change_field": {
        const where = at(op.field, 2);
        if (!where) return missing(op.field);
        const thing = things[where.t]!;
        const field = thing.fields[where.f]!;
        let next = field;
        if (op.label !== undefined && op.label !== null) {
          const mended = mendLabel(op.label);
          if (!mended.label) return refuse(`${quoted(field.label)} was given a name that cannot be kept.`);
          if (mended.label !== field.label) {
            if (thing.fields.some((f, k) => k !== where.f && same(f.label, mended.label))) return refuse(`${cap(many(thing))} already have a field called ${quoted(mended.label)}.`);
            mended.notes.forEach(say);
            next = { ...next, label: mended.label };
          }
        }
        if (typeof op.required === "boolean" && op.required !== field.required) {
          // What a thing is called by is needed whatever its mark says (the
          // app is written that way), so taking the mark off would be saved,
          // shown as a change, and change nothing.
          if (!op.required && thing.calledBy === field.id) return refuse(`${cap(many(thing))} are called by ${quoted(field.label)}, so it is always needed.`);
          // A tick always has an answer: not ticked is no (normalizeDesign
          // says the same, and would take the mark off again unsaid).
          if (op.required && field.type === "yes_no") return refuse(`${quoted(field.label)} is a yes/no, which always has an answer, so there is nothing to make needed.`);
          next = { ...next, required: op.required };
        }
        if (next !== field) putField(where.t, where.f, next);
        break;
      }
      case "remove_field": {
        const where = at(op.field, 2);
        if (!where) return missing(op.field);
        const thing = things[where.t]!;
        const field = thing.fields[where.f]!;
        if (thing.calledBy === field.id) return refuse(`${cap(many(thing))} are called by ${quoted(field.label)}, so it cannot be removed.`);
        if (thing.fields.length === 1) return refuse(`${quoted(field.label)} is the only field ${many(thing)} have, so it stays.`);
        gone.set(op.field as string, quoted(field.label));
        putThing(where.t, { ...thing, fields: thing.fields.filter((_, k) => k !== where.f) });
        break;
      }
      case "add_option": {
        const where = at(op.field, 2);
        if (!where) return missing(op.field);
        const field = things[where.t]!.fields[where.f]!;
        if (field.type !== "choice" && field.type !== "choices") return refuse(`${quoted(field.label)} is not a choice, so it has no options to add to.`);
        const options = field.options ?? [];
        if (options.length >= APP_CAPS.options) return refuse(`${quoted(field.label)} already has ${options.length} options, and ${APP_CAPS.options} is the most.`);
        const mended = mendOption(op.label, field);
        if (!mended.label) return refuse("A new option needs a name.");
        if (readsAs(field, mended.label, -1)) return refuse(`${quoted(field.label)} already has an option that reads ${quoted(mended.label)}.`);
        mended.notes.forEach(say);
        putField(where.t, where.f, { ...field, options: [...options, { value: "", label: mended.label }] });
        break;
      }
      case "rename_option": {
        const where = at(op.option, 3);
        if (!where) return missing(op.option);
        const field = things[where.t]!.fields[where.f]!;
        const option = field.options![where.o]!;
        const mended = mendOption(op.label, field);
        if (!mended.label) return refuse(`The option ${quoted(option.label)} was given a name that cannot be kept.`);
        if (mended.label === option.label) break;
        if (readsAs(field, mended.label, where.o)) return refuse(`${quoted(field.label)} already has an option that reads ${quoted(mended.label)}.`);
        mended.notes.forEach(say);
        // The value stays: it is what every row that chose this holds.
        putField(where.t, where.f, { ...field, options: field.options!.map((o, n) => (n === where.o ? { ...o, label: mended.label } : o)) });
        break;
      }
      case "add_thing": {
        if (things.length >= APP_CAPS.collections) return refuse(`This app already keeps ${things.length} kinds of thing, and ${APP_CAPS.collections} is the most.`);
        // Its names first, on their own: beside a thing of the same name the
        // author's reader leaves the second one out, and that is a refusal here.
        const nouns = mendThing(op.one, op.many, null, [], []);
        if (!nouns || !nouns.one || !nouns.many) return refuse("A new thing needs two names: what one is called, and what several are called.");
        const twin = things.find((t) => [t.singular, t.plural].some((noun) => noun && (same(noun, nouns.one) || same(noun, nouns.many))));
        if (twin) return refuse(`This app already keeps ${many(twin)}.`);
        const mended = mendThing(op.one, op.many, op.called_by, op.fields, things);
        if (!mended) return refuse(NOT_APPLIED);
        if (mended.fields.length === 0) return refuse(`A new thing needs at least one field, and nothing was said about what is filled in for ${article(plain(mended.one))}.`);
        if (mended.fields.length > APP_CAPS.fields) return refuse(`${cap(plain(mended.many))} came with ${mended.fields.length} fields, and ${APP_CAPS.fields} is the most.`);
        const crowded = mended.fields.find((f) => (f.options?.length ?? 0) > APP_CAPS.options);
        if (crowded) return refuse(`${quoted(crowded.label)} came with ${crowded.options!.length} options, and ${APP_CAPS.options} is the most.`);
        // What it is called by is a field's id, and its fields have none
        // yet. They are worked out the way a save will work them out, on the
        // new thing alone, so the name holds when the whole design is saved.
        // What a field belongs to is put back after: on its own, the thing
        // it points at is not there to be found.
        const alone = normalizeDesign({ ...emptyDesign(), things: [{ id: "", singular: mended.one, plural: mended.many, calledBy: null, fields: mended.fields.map((f) => fresh(f)) }] }).design.things[0];
        if (!alone || alone.fields.length !== mended.fields.length) return refuse(NOT_APPLIED);
        const named = mended.calledBy === null ? -1 : mended.fields.findIndex((f) => same(f.label, mended.calledBy!));
        mended.notes.forEach(say);
        things = [
          ...things,
          {
            id: "",
            singular: alone.singular,
            plural: alone.plural,
            calledBy: named >= 0 ? alone.fields[named]!.id || null : null,
            fields: alone.fields.map((f, k) => (f.type === "belongs_to" && mended.to[k] ? { ...f, to: mended.to[k] } : f)),
          },
        ];
        break;
      }
      default:
        return refuse(NOT_APPLIED);
    }
  }
  return { ok: true, design: things === design.things ? design : { ...design, things }, notes };
}

/* ───────────────────────────────────────────────────────── the handles ── */

export interface Handles {
  things: string[];
  fields: string[];
  options: string[];
  /** One line for each, as the model is shown them. */
  text: string;
}

type OutlineType = (typeof OUTLINE_TYPES)[number];
/** Kinds that read as they are after "is": the rest take "a". */
const BARE: ReadonlySet<OutlineType> = new Set<OutlineType>(["text", "long text", "yes/no", "choices"]);

/** A field's kind in the words a new field's kind is asked for in, so the
 *  list the model reads and the list it picks from are one vocabulary. */
function kindWords(design: Design, field: DesignField): string {
  if (field.type === "belongs_to") {
    const to = design.things.find((t) => t.id !== "" && t.id === field.to);
    return to ? `belongs to ${many(to)}` : "belongs to another thing";
  }
  const word = OUTLINE_TYPES[DESIGN_TYPES.indexOf(field.type)] ?? "text";
  return BARE.has(word) ? word : article(word);
}

/**
 * Everything in the design a change can name: its things, their fields and
 * the options of those, each by its id with its name and kind beside it.
 *
 * Ids and not names, because an id is the one thing about a field that
 * never changes and never repeats. Only what the design itself holds: rows
 * of another app (a person from Contacts) are that app's, and a field that
 * was removed is in no design, so neither can be named. A part with no id
 * yet is one a person is still typing, and is left out with them.
 */
export function handlesOf(design: Design): Handles {
  const out: Handles = { things: [], fields: [], options: [], text: "" };
  const lines: string[] = [];
  for (const thing of design.things) {
    if (!thing.id) continue;
    out.things.push(thing.id);
    lines.push(`${thing.id} — a thing: one ${plain(thing.singular || thing.plural)}, several ${plain(thing.plural || thing.singular)}`);
    for (const field of thing.fields) {
      if (!field.id) continue;
      const handle = `${thing.id}.${field.id}`;
      out.fields.push(handle);
      lines.push(`${handle} — ${quoted(field.label)}, ${kindWords(design, field)}${field.required ? ", needed" : ""}`);
      if (field.type !== "choice" && field.type !== "choices") continue;
      for (const option of field.options ?? []) {
        if (!option.value) continue;
        out.options.push(`${handle}.${option.value}`);
        lines.push(`${handle}.${option.value} — ${quoted(option.label)}, an option of ${plain(field.label)}`);
      }
    }
  }
  out.text = lines.join("\n");
  return out;
}

/* ───────────────────────────────────── what is refused before the model ── */

export type Cannot = "kind" | "kind_new" | "put_back" | "remove_thing" | "rename_thing" | "rename_app" | "remove_option" | "views" | "reorder" | "does";

/** Each is true of this version whoever asks, so one said for a request the
 *  grammar misread is still a true sentence. The two that are true only of
 *  one field (`kind_new`, `put_back`) are said only when the request names
 *  a field they are true of. */
export const CANNOT: Record<Cannot, string> = {
  kind: "A field's kind cannot be changed. Add a new field of the kind you want; the old one and its values stay.",
  kind_new: "That field is new, so its kind can still be changed: pick it by hand below.",
  put_back: "A field that was removed is put back by hand: press Put back beside it below, and its values come with it.",
  remove_thing: "A thing this app keeps cannot be removed. One of its fields can be.",
  rename_thing: "What a thing is called stays as it is once the app has rows. A field can be renamed.",
  rename_app: "The app's name stays as it is once the app has rows.",
  remove_option: "An option cannot be removed by describing it. Take it out by hand below, and the review says whether any row still holds it. It can be renamed here.",
  views: "Views cannot be changed by describing them. Tick or untick them by hand below.",
  reorder: "The fields that are already there keep their order. A new field goes after them.",
  does:
    "What an app does by itself is not changed here: this changes the data it holds. When it runs on its schedule you already get what it says as a notification. " +
    "What it is told to do, and when, are changed under Automations, where it is listed by the app's name.",
};

/** A word's edge that is right for any script: `\b` ends a word at "é". */
const B = "(?<![\\p{L}\\p{N}])";
const E = "(?![\\p{L}\\p{N}])";
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
/** Longest first, so "date and time" is not read as "date". */
const anyOf = (words: readonly string[]): string =>
  [...new Set(words.map((w) => w.trim().toLowerCase()).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map(escaped)
    .join("|");
const said = (text: string, words: readonly string[]): boolean => words.some(Boolean) && new RegExp(`${B}(?:${anyOf(words)})${E}`, "u").test(text);

/** Asked about what the app does by itself, not about what it holds. */
const DOES_FORMS: readonly RegExp[] = [/\bnotif(?:y|ies|ication|ications)\b/u, /\b(?:the|its|this)\s+(?:automation|schedule)\b/u];

/** Words for a kind that are nobody's name for a field. */
const KIND_JARGON = ["string", "integer", "boolean", "checkbox", "tick box", "dropdown", "drop-down", "paragraph", "numeric", "datetime", "timestamp", "decimal", "free text", "plain text", "multiple choice", "yes or no"];
/** Kinds that are also what people call a field: "change Day to Date" is a
 *  new name. These count after "change … to" only with "a" in front or
 *  "field" behind. After "make" and "turn into" any kind counts. */
const NAME_LIKE: ReadonlySet<string> = new Set<OutlineType>(["number", "date", "email", "web address", "phone", "person", "belongs to"]);
const KIND = anyOf([...OUTLINE_TYPES, ...KIND_JARGON, "link", "url"]);
const SURE_KIND = anyOf([...OUTLINE_TYPES.filter((word) => !NAME_LIKE.has(word)), ...KIND_JARGON]);

/** Each takes what is being changed as `what`: it is a kind change only
 *  when that is a field of this app. */
const KIND_FORMS: RegExp[] = [
  // "turn started into a date", "convert notes to long text"
  new RegExp(`${B}(?:make|turn|convert)\\s+(?<what>[^.!?]{1,60}?)\\s+(?:in)?to\\s+(?:an?\\s+)?(?:${KIND})${E}`, "u"),
  // "make pages text", "make status a choice field", "make pages text
  // instead", "make pages text, not a number", "make pages text and remove
  // notes". Not "make status a choice between …": that says more of it.
  new RegExp(`${B}make\\s+(?<what>[^.!?]{1,60}?)\\s+(?:an?\\s+)?(?:${KIND})(?:\\s+field)?(?:\\s+instead)?(?:,?\\s+not\\s+(?:an?\\s+)?(?:${KIND}))?\\s*(?:[.!]?\\s*$|,?\\s+and${E})`, "u"),
  // "change pages to a number", "change pages to text", "set pages to a number field"
  new RegExp(`${B}(?:change|switch|set)\\s+(?<what>[^.!?]{1,60}?)\\s+(?:in)?to\\s+(?:an?\\s+(?:${KIND})${E}|(?:${SURE_KIND})(?:\\s+field)?\\s*[.!]?\\s*$|(?:${KIND})\\s+field${E})`, "u"),
  // "pages should be a number", "status should become text", "i want pages
  // to be text", "can pages be text", each with "instead" or ", not a
  // number" behind it
  new RegExp(
    `^(?:i\\s+(?:want|need|would like)\\s+|can\\s+|could\\s+)?(?<what>[^.!?]{1,60}?)\\s+(?:(?:should|must|needs to|has to)\\s+(?:be|become)|to\\s+be|be)\\s+(?:an?\\s+)?(?:${KIND})(?:\\s+field)?(?:\\s+instead)?(?:,?\\s+not\\s+(?:an?\\s+)?(?:${KIND}))?\\s*[.!]?\\s*$`,
    "u",
  ),
];
/** "change the type of pages", whatever follows. */
const KIND_NAMED = new RegExp(`${B}(?:change|switch|set|alter)${E}[^.!?]{0,40}?${B}(?:type|kind)${E}(?!\\s+field)`, "u");
const IT = /^(?:it|this|that|(?:this|that|the) field)$/u;

/** A sentence that adds something is describing the new thing: "add a
 *  rating and make it a number", "add a field for when I put it down last". */
const ADDS = new RegExp(`${B}(?:add|adds|adding|new|create|include)${E}`, "u");

const REORDER_FORMS: RegExp[] = [
  new RegExp(`${B}(?:re-?order|re-?arrange)${E}`, "u"),
  // "swap title and writer". "Swap Reading for In progress" and "swap out
  // Notes for Summary" are a new name for something, which can be done.
  new RegExp(`${B}swap${E}(?!\\s+out${E})(?![^.!?]*\\sfor\\s)`, "u"),
  new RegExp(`${B}order of (?:the |its |their )?fields${E}`, "u"),
];
/** "move pages above title", "put Status first". The words are a move only
 *  when what is moved (`what`) is one of the app's own fields or options:
 *  "put a rating after pages" and "let me put in when I first read it" each
 *  describe something new, and "put", "first" and "last" are in both. */
const MOVES = new RegExp(`${B}(?:move|put|place|bring|shift)${E}(?<what>[^.!?]{0,60}?)${B}(?:first|last|above|below|before|after|up|down|higher|lower|(?:to|at) the (?:top|bottom|front|end|start|beginning))${E}`, "u");
/** What is moved is named straight after the verb. A field's name further
 *  on is part of describing something else: "let me put in the number of
 *  pages I read last week", "let me put in who I lent it to last". */
const leads = (what: string, words: readonly string[]): boolean => words.some(Boolean) && new RegExp(`^\\s*(?:(?:the|my|this|that|all|both)\\s+)*(?:${anyOf(words)})${E}`, "u").test(what);

/** What is being kept count of is a field: "a number for the views", "track
 *  the views each video got", "count the views of each video". */
const COUNTS = "(?:for|of|track|tracks|count|counts|record|records|log|logs|store|stores|keep|keeps)";
const DET = "(?:a|an|the|that|this|new|another|each|every|my|its|which|what|any|no)";
/** "a view", "the due view", "views of", and the sentence that opens with
 *  it. Not "a number for views" or "a field called views": that is a field. */
const VIEW_FORMS: RegExp[] = [
  new RegExp(`(?<!${B}${COUNTS}\\s)${B}${DET}\\s+(?:[\\p{L}\\p{N}'-]+\\s+)?views?${E}(?!\\s+(?:field|column|count|counter|number))`, "u"),
  new RegExp(`(?<!${B}${COUNTS}\\s(?:${DET}\\s)?)${B}views?\\s+(?:of|that|which|showing|sorted|called|named)${E}`, "u"),
  /^views?(?![\p{L}\p{N}])/u,
];

const TAKES_AWAY = "(?:remove|delete|drop|get rid of|take out|take away)";
const WHOLE = "(?:thing|things|list|table|section)";
/** What a thing is changed "to" do, where a new name would be. */
const HOLDS = "have|include|also|need|keep|hold|show|track|store|be|get|use|take|allow|let|say|record|list|contain|carry";

/** "put the pages field back", "bring back pages", "add pages back",
 *  "restore pages". Heard only beside the name of a field that was removed. */
const PUTS_BACK: RegExp[] = [new RegExp(`${B}(?:put|bring|add|get|want|give)${E}[^.!?]{0,60}?${B}back${E}`, "u"), new RegExp(`${B}(?:restore|undo|undelete|unremove)${E}`, "u")];

/**
 * What a working copy knows that its design does not say, each as the
 * labels of fields, lower-cased. reviseApp reads them off the copy
 * (`copyFacts`); with none given the grammar reads the design alone.
 */
export interface CopyFacts {
  /** Fields that are new in the copy: not in the app, so they hold nothing
   *  and their kind is still open. */
  fresh?: string[];
  /** Fields that were removed and can be put back. */
  removed?: string[];
}

/**
 * What a request asks for that this version cannot do, or null.
 *
 * A closed grammar and never a model's judgement: the same request is
 * refused the same way every time, and a request it does not hear costs
 * nothing, because it goes to the model as before. So it reads only what it
 * is sure of. It is given the design because most of these turn on whether
 * a word is one of the app's own: "remove authors" is a thing or a field,
 * and only the app says which. A word that is both is left to the model.
 * `copy` is the same for the two sentences that are true of one field only:
 * whether a field is new, or was removed, is the working copy's to say.
 *
 * What is around a request is not the request: "can you", "please",
 * "thanks" and the mark it ends on are taken off before anything is read,
 * so "can you make pages text?" is heard as "make pages text" is.
 *
 * app-revise.test.ts holds the list, with the sentences that must not be
 * caught. Add a case there before widening any of it.
 */
export function cannotAsk(instruction: string, design: Design, copy: CopyFacts = {}): Cannot | null {
  const text = instruction
    .toLowerCase()
    .replace(/[\u201c\u201d"\u2018\u2019`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s.!?]+$/u, "")
    .replace(/(?:,\s*|\s+)(?:please|thanks|thank you)$/u, "")
    .replace(/^(?:please\s+|(?:can|could|would|will)\s+you\s+(?:please\s+)?)/u, "")
    .replace(/[\s.!?,]+$/u, "");
  if (!text) return null;
  const labels = design.things.flatMap((t) => t.fields.map((f) => f.label.toLowerCase())).filter((l) => l.length > 1);
  const nouns = design.things.flatMap((t) => [t.singular, t.plural]).map((n) => n.toLowerCase()).filter((n) => n.length > 1);
  const options = design.things.flatMap((t) => t.fields.flatMap((f) => (f.options ?? []).map((o) => o.label.toLowerCase()))).filter((l) => l.length > 1);
  const names = [...labels, ...nouns, ...options];
  /** One of the app's own words uses this one: nothing is sure about it. */
  const ownWord = (...words: string[]): boolean => names.some((name) => said(name, words));

  // A field that was removed is in no design, so no change can name it, and
  // the one reply that looks like an answer adds an empty field of its name,
  // which then stands in the way of Put back. Before the rest: "add pages
  // back" adds nothing, and the name may be any word of the grammar.
  const takenOut = (copy.removed ?? []).map((l) => l.toLowerCase()).filter((l) => l.length > 1);
  if (said(text, takenOut) && PUTS_BACK.some((form) => form.test(text))) return "put_back";

  // Asked to be notified, or about the automation: that is what the app
  // does, which no edit here can reach, and the model answered it with
  // nothing ("That did not come out as a change"). Only with no word for a
  // part of the data in it: "add a yes/no field for notifications" is a
  // field.
  if (!ownWord("notification", "notifications", "automation", "schedule") && !said(text, ["field", "fields", "column", "columns", "option", "options", "thing", "things"]) && DOES_FORMS.some((form) => form.test(text))) return "does";

  // "Add a field for the page views" is a field, and says so.
  if (!ownWord("view", "views") && !said(text, ["field", "fields", "column", "columns"]) && VIEW_FORMS.some((form) => form.test(text))) return "views";

  const adds = ADDS.test(text);
  if (!adds && (REORDER_FORMS.some((form) => form.test(text)) || leads(MOVES.exec(text)?.groups?.what ?? "", [...labels, ...options]))) return "reorder";

  if (!adds) {
    const fresh = (copy.fresh ?? []).map((l) => l.toLowerCase());
    /** Which sentence is true of the fields these words name. A field that
     *  is new in the working copy has no values and its kind is still the
     *  person's to pick, so the sentence about a kind that stays would be
     *  untrue of it. One field that is not new and it is that sentence. */
    const kindOf = (words: string): Cannot => {
      const named = labels.length > 0 ? [...words.matchAll(new RegExp(`${B}(?:${anyOf(labels)})${E}`, "gu"))].map((hit) => hit[0]) : [];
      return named.length > 0 && named.every((label) => fresh.includes(label)) ? "kind_new" : "kind";
    };
    if (!ownWord("type", "kind") && KIND_NAMED.test(text)) return kindOf(text);
    for (const form of KIND_FORMS) {
      const what = form.exec(text)?.groups?.what?.replace(/^(?:the|my)\s+/u, "") ?? null;
      if (what === null) continue;
      // "It" is whatever was spoken of last, and nothing here knows what.
      if (IT.test(what)) return "kind";
      if (said(what, labels)) return kindOf(what);
    }
  }

  if (!ownWord("option", "options", "choice", "choices") && new RegExp(`${B}${TAKES_AWAY}${E}[^.!?]{0,40}?${B}(?:options?|choices?)${E}(?!\\s+field)`, "u").test(text)) return "remove_option";
  if (options.length > 0) {
    const hit = new RegExp(`${B}${TAKES_AWAY}\\s+(?:the\\s+)?(?<name>${anyOf(options)})(?:\\s+(?<from>from|out of)${E}|\\s*[.!]?\\s*$)`, "u").exec(text);
    const name = hit?.groups?.name;
    // "Remove Lent from Status" names where it is. Bare, it is an option
    // only when nothing else in the app goes by that word.
    if (name && (hit?.groups?.from || (!labels.includes(name) && !nouns.includes(name)))) return "remove_option";
  }

  if (nouns.length > 0) {
    const noun = anyOf(nouns);
    const unsure = (name: string): boolean => labels.includes(name) || options.includes(name);
    const removed = new RegExp(`${B}${TAKES_AWAY}\\s+(?:the\\s+|my\\s+|all\\s+(?:of\\s+)?(?:the\\s+|my\\s+)?)?(?<name>${noun})(?<whole>\\s+${WHOLE})?\\s*[.!]?\\s*$`, "u").exec(text);
    if (removed?.groups?.name && (removed.groups.whole || !unsure(removed.groups.name))) return "remove_thing";
    // "Change books to have a rating" changes what books hold, not what
    // they are called: a verb after "to" is not a new name.
    const renamed =
      new RegExp(`${B}(?:rename|change)\\s+(?:the\\s+|my\\s+|an?\\s+)?(?<name>${noun})(?<whole>\\s+${WHOLE})?\\s+(?:to|as|into)${E}(?!\\s+(?:${HOLDS})${E})`, "u").exec(text) ??
      new RegExp(`${B}call\\s+(?:the\\s+|my\\s+|an?\\s+)?(?<name>${noun})(?<whole>\\s+${WHOLE})?\\s+(?<rest>[^.!?]+)`, "u").exec(text);
    // "Call book title name" is about a field of books: what follows the
    // noun is one of its labels. "Call books by their title" is about
    // which field they go by.
    const rest = renamed?.groups?.rest;
    const aField = rest !== undefined && (rest.startsWith("by ") || labels.some((label) => rest.startsWith(label)));
    if (renamed?.groups?.name && !aField && (renamed.groups.whole || !unsure(renamed.groups.name))) return "rename_thing";
  }

  // "Add a field for the app name" is a field in an app that keeps apps.
  if (!adds && !ownWord("app")) {
    // "Name the app's rows better" is about what is in it.
    if (new RegExp(`${B}(?:rename|call|name|retitle|change)\\s+(?:the|this|my)\\s+app${E}(?!'s|\\s+field)`, "u").test(text)) return "rename_app";
    if (new RegExp(`${B}(?:apps?|app's)\\s+name${E}|${B}name\\s+of\\s+(?:the|this|my)\\s+app${E}`, "u").test(text)) return "rename_app";
  }
  const appName = design.name.toLowerCase().trim();
  if (appName.length > 1 && !names.includes(appName) && new RegExp(`${B}(?:rename|change)\\s+(?:the\\s+)?${escaped(appName)}(?:\\s+app)?\\s+(?:to|as|into)${E}`, "u").test(text)) return "rename_app";

  return null;
}

/* ─────────────────────────────────────────────────────────── the prompt ── */

/**
 * The kinds a new field can be, each with its half line, as author.ts asks
 * for them in drafting. The lines are private there, so they are read out
 * of the prompt it does export, asked with no other thing so that "belongs
 * to" is not on it: a new field given here has nowhere to say what it would
 * belong to. If that prompt is ever worded another way, the bare names are
 * the list.
 */
const KIND_LINES: string = (() => {
  const offered = OUTLINE_TYPES.filter((word) => word !== "belongs to");
  const found = /from this list:\n([\s\S]*?)\n\n/.exec(FIELDS_SYSTEM({ one: "thing", many: "things" }, []))?.[1]?.split("\n") ?? [];
  const whole = found.length === offered.length && found.every((line, i) => line.startsWith(`${offered[i]!}: `));
  return (whole ? found : offered).join("\n");
})();

/**
 * Shapes with blanks and never a filled-in change: shown an example, this
 * model gives the example back as its answer (CLAUDE.md, the Reminders
 * guide; author.ts found the same). Handles do not exist outside the list,
 * so there is nothing an example could name that would be right.
 *
 * Not yet replayed on the model. scripts/change-bench.mjs is what says
 * whether any line of this holds; read its replies before changing one.
 */
export const REVISE_SYSTEM = (handles: string): string =>
  `You change a small app that keeps records by listing changes to it. ` +
  `The app keeps one or a few kinds of thing, each thing has fields that are filled in for every one of them, and a choice field has options.\n\n` +
  `What the app has now. Each line starts with a handle, and a handle is how you name that part:\n${handles}\n\n` +
  `Reply with ONLY this JSON, nothing else:\n{"ops": [ ... ]}\n\n` +
  `Each change is one of:\n` +
  `{"op": "add_field", "thing": "<a thing's handle>", "label": "<field name>", "type": "<a type from the list>"}\n` +
  `{"op": "add_field", "thing": "<a thing's handle>", "label": "<field name>", "type": "choice", "options": ["<first option>", "<second option>"]}\n` +
  `{"op": "change_field", "field": "<a field's handle>", "label": "<its new name>"}\n` +
  `{"op": "change_field", "field": "<a field's handle>", "required": true}\n` +
  `{"op": "remove_field", "field": "<a field's handle>"}\n` +
  `{"op": "add_option", "field": "<the handle of a choice field>", "label": "<the new option>"}\n` +
  `{"op": "rename_option", "option": "<an option's handle>", "label": "<its new name>"}\n` +
  `{"op": "add_thing", "one": "<what one is called>", "many": "<what several are called>", "called_by": "<a field label, or null>", "fields": [{"label": "<field name>", "type": "<a type from the list>"}]}\n\n` +
  `A new field has one type from this list:\n${KIND_LINES}\n\n` +
  `"required": true means a new one cannot be saved without it, and false takes that away. ` +
  `"called_by" is the label of the field one of the new things is known by, when each has a name of its own; null when they are entries, where two can look the same.\n\n` +
  `Rules:\n` +
  `- List only what the request asks for. Anything you do not list stays exactly as it is.\n` +
  `- Copy a handle from the list above, whole. Never write one that is not there.\n` +
  `- To rename a field or an option, change it. Do not remove it and add another.\n` +
  `- A field that is already there keeps its type. Its type is not something you can change.\n` +
  `- If the request asks for nothing these changes can do, reply {"ops": []}.`;

/** The one line a second ask adds. It says nothing of the first answer:
 *  shown its own reply and told it was wrong, this model answers the
 *  correction (CLAUDE.md, a step that is run once more). */
const AGAIN = `\n\nReply with the JSON object alone: no sentence before or after it, and no handle that is not on the list.`;

/* ─────────────────────────────────────────────────────────── the reply ── */

const INSTRUCTION_CAP = 400;
const OPS_MAX = 12;
const REPLY_TOKENS = 800;

/** The instruction as the model is shown it: one line, no control token
 *  (it is typed text on its way into a prompt), cut to its cap. */
function tidy(instruction: unknown): string {
  if (typeof instruction !== "string") return "";
  const flat = neutralizeControlTokens(instruction.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")).replace(/\s+/g, " ").trim();
  return flat.slice(0, INSTRUCTION_CAP).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
}

/** Where the object that opens at `start` closes, or -1 when the text runs
 *  out first. A reply that never closes is never mended into one that does:
 *  what it had not finished saying may be the half that mattered. */
function closes(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) return i + 1;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

/** The list of changes a reply holds, whatever is around it: a fence, a
 *  sentence before, a remark after. A bare list and a single change are
 *  taken for what they plainly are.
 *
 *  One answer, or none. Two changes written one after the other with no
 *  list around them, two lists, or a change followed by one it had not
 *  finished writing: taking the first would be half of what was asked,
 *  saved as if it were all of it. */
function findOps(text: string): unknown[] | null {
  const parse = (source: string): unknown => {
    for (const candidate of [source, repairJson(source)]) {
      try {
        return JSON.parse(candidate) as unknown;
      } catch {
        /* the next one */
      }
    }
    return undefined;
  };
  const bare = /^\s*(?:```[a-z]*\s*)?\[/i.test(text) ? text.indexOf("[") : -1;
  if (bare >= 0) {
    const end = closes(text, bare);
    const list = end > 0 ? parse(text.slice(bare, end)) : undefined;
    return Array.isArray(list) ? list : null;
  }
  let at = text.indexOf("{");
  // A brace in the sentence before the answer is not the answer.
  for (let tries = 0; at >= 0 && tries < 8; tries++) {
    const end = closes(text, at);
    if (end < 0) {
      at = text.indexOf("{", at + 1);
      continue;
    }
    const value = record(parse(text.slice(at, end)));
    const taken = value && Array.isArray(value.ops) ? value.ops : value && tries === 0 && typeof value.op === "string" ? [value] : null;
    if (!taken) {
      at = text.indexOf("{", end);
      continue;
    }
    // What follows the answer: a brace in a remark is nothing, a second
    // answer or one left open is a reply that is not read.
    for (let next = text.indexOf("{", end), more = 0; next >= 0 && more < 8; more++) {
      const stop = closes(text, next);
      if (stop < 0) return null;
      const other = record(parse(text.slice(next, stop)));
      if (other && (Array.isArray(other.ops) || typeof other.op === "string")) return null;
      next = text.indexOf("{", stop);
    }
    return taken;
  }
  return null;
}

/** `kinded` is the fields a change was written for with a kind beside it.
 *  No change carries one, so it is dropped in the reading, and what is left
 *  may be nothing at all: the caller then has the true sentence to say. */
type Read = { ok: true; ops: AppOp[]; notes: string[]; kinded: string[] } | { ok: false; reason: string };

const CUT_SHORT = "The answer was cut off before it was finished, so nothing was changed.";

/**
 * A reply as changes, or one sentence saying why it is none.
 *
 * Every handle is held to the list made for this call, after the reply, as
 * revisePipeline holds a step's id: an enum of what is there now. What is
 * not a handle is read loosely (a kind in any of the words author.ts knows,
 * "true" for true) because none of it can point at the wrong part of the
 * app. A reply that was cut off is not read at all.
 */
function readOps(content: string, truncated: boolean, handles: Handles, design: Design): Read {
  if (truncated) return { ok: false, reason: CUT_SHORT };
  const found = findOps(content);
  if (!found) return { ok: false, reason: NOT_APPLIED };

  const among = (list: string[]): z.ZodType<string> => (list.length > 0 ? z.enum(list as [string, ...string[]]) : z.never());
  const name = z.union([z.string().min(1), z.number().transform(String)]);
  const flag = z.union([z.boolean(), z.enum(["true", "false"]).transform((word) => word === "true")]);
  const field = among(handles.fields);
  const change = z.discriminatedUnion("op", [
    // `required` is read so that it can be answered, and loosely, because
    // it is never applied: a new field arrives not needed.
    z.object({ op: z.literal("add_field"), thing: among(handles.things), label: name, type: z.unknown(), options: z.unknown(), required: z.unknown() }),
    z.object({ op: z.literal("change_field"), field, label: name.nullish(), required: flag.nullish() }),
    z.object({ op: z.literal("remove_field"), field }),
    z.object({ op: z.literal("add_option"), field, label: name }),
    z.object({ op: z.literal("rename_option"), option: among(handles.options), label: name }),
    z.object({ op: z.literal("add_thing"), one: z.unknown(), many: z.unknown(), called_by: z.unknown(), calledBy: z.unknown(), fields: z.unknown() }),
  ]);
  const parsed = z.array(change).max(OPS_MAX).safeParse(found);
  if (!parsed.success) {
    const named = parsed.error.issues.some((issue) => ["thing", "field", "option"].includes(String(issue.path.at(-1))));
    return { ok: false, reason: named ? UNKNOWN_HANDLE : NOT_APPLIED };
  }
  // Read off the reply as it came: the parse above has already let go of
  // every key a change does not have.
  const kinded = found.flatMap((given) => {
    const c = record(given);
    return c && c.op === "change_field" && typeof c.field === "string" && (c.type != null || c.kind != null) ? [c.field] : [];
  });

  const notes: string[] = [];
  const say = (note: string): void => {
    if (!notes.includes(note)) notes.push(note);
  };
  const ops: AppOp[] = [];
  for (const c of parsed.data) {
    if (c.op === "add_field") {
      // The kind as the model wrote it becomes one of the kinds there are
      // here, by author.ts's reading, and what that reading says of it
      // (kept as text, it came as "slider") is kept for the person.
      const mended = mendThing("thing", "things", null, [{ label: c.label, type: c.type, options: c.options }], []);
      const read = mended?.fields[0];
      mended?.notes.forEach(say);
      // "Add an author and make it needed" in one change: the field is
      // added, and the half that was not done is said, never dropped.
      if (c.required === true || c.required === "true") say(`${quoted(read?.label ?? c.label)} was added as not needed: tick needed beside it below if every one must have it.`);
      ops.push({ op: "add_field", thing: c.thing, label: read?.label ?? c.label, type: read?.type ?? "text", ...(read?.options ? { options: read.options } : {}) });
    } else if (c.op === "change_field") {
      ops.push({ op: "change_field", field: c.field, ...(c.label != null ? { label: c.label } : {}), ...(c.required != null ? { required: c.required } : {}) });
    } else if (c.op === "add_thing") {
      const mended = mendThing(c.one, c.many, c.called_by ?? c.calledBy, c.fields, design.things);
      mended?.notes.forEach(say);
      // Unread, it goes on as it came and applyOps says what it is missing.
      ops.push({
        op: "add_thing",
        one: mended?.one ?? (typeof c.one === "string" ? c.one : ""),
        many: mended?.many ?? (typeof c.many === "string" ? c.many : ""),
        called_by: mended ? mended.calledBy : null,
        fields: mended?.fields ?? [],
      });
    } else ops.push(c);
  }
  return { ok: true, ops, notes, kinded };
}

/* ──────────────────────────────────────────────────────── Enio's model ── */

/** What both asks end on when neither reply could be read. */
export const FLOOR = "Enio's model could not work out that change. Make it by hand below.";
const NOTHING = "That did not come out as a change to this app. A field or a thing can be added, a field renamed, made needed or removed, and an option added or renamed.";
const UNREACHED = "Enio's model did not answer, so nothing was changed. Check that it is running, and try again.";
/** The server is there and said no (a status, not a refused connection):
 *  "check that it is running" would send the person to look at the one
 *  thing that is fine. The same two sentences drafting an app has. */
const ERRORED = "Enio's model answered with an error, so nothing was changed. Try again, or make it by hand below.";
const STOPPED = "That was stopped before Enio's model answered, so nothing was changed.";
const TOO_MUCH = "This app has more in it than Enio's model can be shown at once, so the change was not worked out. Make it by hand below.";
const TOO_LONG = "Enio's model took too long, so nothing was changed.";
/** As long as drafting an app is given (author.ts): a model server that
 *  takes the request and says nothing would otherwise hold the press, and
 *  everything waiting behind it for the model, until the person gave up. */
const DEADLINE_MS = 90_000;

/* A provider working the change out, in place of Enio's model: the sentences
 * that are true of it. Each one says nothing was changed, and the two that
 * end a failed send say Enio's own model was not asked instead, because it
 * was not: a press that named a provider is answered by that provider or by
 * nobody (CLAUDE.md, "No cloud model stands behind Enio's own"). */
const NO_KEY = "That cloud model has no key saved, so nothing was sent and nothing was changed. Pick who writes it again.";
const CLOUD_STOPPED = "That was stopped before an answer came back, so nothing was changed.";
const cloudSlow = (name: string): string => `${name} took too long, so nothing was changed. Enio's own model was not asked instead.`;
const cloudFailed = (name: string, error: string): string =>
  `${name} did not work the change out: ${error.replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "")}. Nothing was changed, and Enio's own model was not asked instead.`;
const cloudFloor = (name: string): string => `${name} did not answer with a change this app can take. Say it another way, or make it by hand below.`;
/** What a provider may be sent of an app, in characters. Past it nothing is
 *  sent: the list is the whole app's, and half of it is an app the reply
 *  cannot name the rest of. */
const CLOUD_TEXT_MAX = 60_000;
const TOO_MUCH_CLOUD = "This app has more in it than is sent to a cloud model at once, so the change was not worked out. Make it by hand below.";

export type ReviseCode = "empty" | "cannot" | "too_large" | "nothing" | "refused" | "floor" | "unreached" | "errored" | "cancelled" | "too_long" | "no_key";

/**
 * Everything a provider is sent for a described change, and it is this one
 * string: the fixed instructions, the names of what the app keeps (its
 * things, their fields and the options of those, each with its handle), and
 * the request as it was typed. No row, no value, no path, nothing of
 * another app.
 *
 * There is no mark on it as a draft's text has (author.ts, `markOf`). That
 * mark exists because a draft's text reads other apps' folders, which can
 * change between the look and the press. This text is the working copy at
 * one revision and the sentence typed, the press names both, and a press
 * for a revision that moved is refused before anything is asked.
 */
export function changeText(design: Design, instruction: string): string {
  return `${REVISE_SYSTEM(handlesOf(design).text)}\n\nRequest: ${tidy(instruction)}`;
}

/** One ask, as it went: for the bench to print, and for a test to count. */
export interface Asked {
  raw: string;
  truncated: boolean;
  seconds: number;
  /** The changes it was read as, or null with why not. */
  ops: AppOp[] | null;
  refused: string | null;
}

export type Revised = ({ ok: true; design: Design; notes: string[]; ops: AppOp[] } | { ok: false; code: ReviseCode; reason: string }) & { asks: Asked[] };

/**
 * A design changed as the instruction says, or the sentence that says why
 * it was not. Nothing is read from disk or written to it: `reviseApp` is
 * the door, and this is what it and scripts/change-bench.mjs both run.
 *
 * Asked once. An ask that comes to nothing usable (a reply that does not
 * read, a name that is not on the list, a change the app cannot take) is
 * asked again from the start with one line added, and then it ends.
 *
 * On what it ends: when the second reply read cleanly and the app could not
 * take it, the reason is applyOps's own sentence and not the floor. "Make
 * it by hand below" would send the person to do the one thing that is
 * refused by hand too (a second field of the same name, the field a thing
 * is called by removed).
 *
 * A reply that lists no change is an answer, not a failure: it is what the
 * model is told to say when nothing fits, and it is not asked twice. One
 * exception has a sentence of its own: a reply that came to nothing because
 * what it wrote was a new kind for a field. That is a request the grammar
 * did not hear, answered the way it would have been.
 *
 * One deadline covers the whole press, both asks: the person is waiting on
 * one button. `copy` is what the working copy knows (CopyFacts); the bench
 * and a test give none.
 *
 * `by` is a provider's id when the press named one, and null for Enio's
 * model. A provider is asked once: a second ask is a second billed request
 * nobody pressed for, so a reply that does not read ends there. What is
 * refused before any model is asked is refused before a provider too, and
 * its reply is read, held to the handles and applied by the same code.
 */
export async function reviseDesign(design: Design, instruction: string, signal?: AbortSignal, deadlineMs: number = DEADLINE_MS, copy: CopyFacts = {}, by: string | null = null): Promise<Revised> {
  const asks: Asked[] = [];
  const fail = (code: ReviseCode, reason: string): Revised => ({ ok: false, code, reason, asks });
  const want = tidy(instruction);
  if (!want) return fail("empty", "Say what to change.");
  const cannot = cannotAsk(want, design, copy);
  if (cannot) return fail("cannot", CANNOT[cannot]);
  const handles = handlesOf(design);
  if (handles.things.length === 0) return fail("empty", "There is nothing in this app to change yet.");
  const system = REVISE_SYSTEM(handles.text);
  // Who was named, looked up before anything is measured against Enio's
  // model: its budget says nothing about what a provider can be shown.
  const provider = by === null ? null : (apiProviders().find((p) => p.id === by) ?? false);
  if (provider === false) return fail("no_key", NO_KEY);
  // The list grows with the app and the budget follows the model, so what
  // fits is asked each time and never assumed. Four characters to a token
  // is rough; the room left for the reply is its whole ceiling.
  if (!provider && (system.length + AGAIN.length + want.length + 16) / 4 + REPLY_TOKENS > contextBudget()) return fail("too_large", TOO_MUCH);

  const fresh = (copy.fresh ?? []).map((label) => label.toLowerCase());
  const labelAt = (handle: string): string => {
    const [thing, field] = handle.split(".");
    return design.things.find((t) => t.id === thing)?.fields.find((f) => f.id === field)?.label.toLowerCase() ?? "";
  };
  /** The sentence true of the fields a reply tried a new kind for. */
  const kindSaid = (kinded: string[]): string => CANNOT[kinded.every((handle) => fresh.includes(labelAt(handle))) ? "kind_new" : "kind"];
  /** Nothing came of a reply. Said as a kind that cannot be changed when
   *  that is what the reply tried. */
  const nothing = (kinded: string[]): Revised => (kinded.length === 0 ? fail("nothing", NOTHING) : fail("cannot", kindSaid(kinded)));

  const deadline = AbortSignal.timeout(deadlineMs);
  const either = signal ? AbortSignal.any([signal, deadline]) : deadline;

  if (provider) {
    const outgoing = changeText(design, want);
    if (outgoing.length > CLOUD_TEXT_MAX) return fail("too_large", TOO_MUCH_CLOUD);
    const started = Date.now();
    let sent: Awaited<ReturnType<typeof askProvider>>;
    try {
      either.throwIfAborted();
      sent = await askProvider(provider.id, outgoing, either);
    } catch (err) {
      if (signal?.aborted) return fail("cancelled", CLOUD_STOPPED);
      if (deadline.aborted) return fail("too_long", cloudSlow(provider.name));
      return fail("errored", cloudFailed(provider.name, err instanceof Error ? err.message : String(err)));
    }
    // A request broken off can come back as a failed send and not a throw.
    if (signal?.aborted) return fail("cancelled", CLOUD_STOPPED);
    if (deadline.aborted) return fail("too_long", cloudSlow(provider.name));
    if (!sent.ok) return fail("errored", cloudFailed(provider.name, sent.error));
    const asked: Asked = { raw: sent.output, truncated: false, seconds: (Date.now() - started) / 1000, ops: null, refused: null };
    asks.push(asked);
    const read = readOps(sent.output, false, handles, design);
    if (!read.ok) {
      asked.refused = read.reason;
      return fail("floor", cloudFloor(provider.name));
    }
    asked.ops = read.ops;
    if (read.ops.length === 0) return nothing(read.kinded);
    const applied = applyOps(design, read.ops);
    if (!applied.ok) {
      asked.refused = applied.reason;
      return fail("refused", applied.reason);
    }
    if (applied.design === design) return nothing(read.kinded);
    const notes = [...read.notes, ...applied.notes.filter((note) => !read.notes.includes(note))];
    if (read.kinded.length > 0 && !notes.includes(kindSaid(read.kinded))) notes.push(kindSaid(read.kinded));
    return { ok: true, design: applied.design, ops: read.ops, notes, asks };
  }

  let refused: string | null = null;
  for (const again of [false, true]) {
    refused = null;
    const started = Date.now();
    let reply: { content: string; truncated: boolean };
    try {
      // A server that did not hear the cancel still answered the first ask.
      either.throwIfAborted();
      reply = await complete(
        [
          { role: "system", content: again ? `${system}${AGAIN}` : system },
          { role: "user", content: `Request: ${want}` },
        ],
        [],
        {},
        either,
        // Thinking off: it would be paid for out of the tokens the answer has.
        { temperature: 0, enableThinking: false, maxTokens: REPLY_TOKENS },
      );
    } catch (err) {
      // The person's stop first: both can be true, and theirs is the one they did.
      if (signal?.aborted) return fail("cancelled", STOPPED);
      if (deadline.aborted) return fail("too_long", TOO_LONG);
      // The one error the client raises for a status, as drafting reads it.
      return err instanceof ModelUnreachableError ? fail("errored", ERRORED) : fail("unreached", UNREACHED);
    }
    const asked: Asked = { raw: reply.content, truncated: reply.truncated, seconds: (Date.now() - started) / 1000, ops: null, refused: null };
    asks.push(asked);
    const read = readOps(reply.content, reply.truncated, handles, design);
    if (!read.ok) {
      asked.refused = read.reason;
      continue;
    }
    asked.ops = read.ops;
    if (read.ops.length === 0) return nothing(read.kinded);
    const applied = applyOps(design, read.ops);
    if (!applied.ok) {
      asked.refused = applied.reason;
      refused = applied.reason;
      continue;
    }
    if (applied.design === design) return nothing(read.kinded);
    const notes = [...read.notes, ...applied.notes.filter((note) => !read.notes.includes(note))];
    // The rest of the reply was a change and is kept. The kind it also
    // tried was let go of in the reading, and "pages as words, called
    // Length" saved as the new name alone read as all of it done.
    if (read.kinded.length > 0 && !notes.includes(kindSaid(read.kinded))) notes.push(kindSaid(read.kinded));
    return { ok: true, design: applied.design, ops: read.ops, notes, asks };
  }
  return refused ? fail("refused", refused) : fail("floor", FLOOR);
}

/* ────────────────────────────────────────────────────── the working copy ── */

/**
 * Change the working copy of an app as the instruction says, and save it.
 *
 * Saved, at the revision the person was looking at, and nothing else: the
 * editor shows what came of it and the review shows it against the app as
 * it is, like a change made by hand. A draft that is not the working copy
 * of an app is refused before anything is asked. An app being made is
 * described at the top of its editor (author.ts), where a bad field is
 * mended; here the same reply would be refused whole.
 *
 * The model takes seconds and the editor is not locked meanwhile. A working
 * copy that moved while it wrote is not written over: the save names the
 * revision this started from and is refused, and the person asks again.
 */
/**
 * What the working copy of a change knows that its design does not: which
 * of its fields are new, and which were removed and can be put back. Both
 * are the editor's own account (`viewDraft`), so the sentence a request
 * gets here and the buttons the person has below it cannot disagree.
 *
 * A name that a field already in the app also goes by is not called new:
 * the words do not say which of the two is meant, and the sentence for a
 * field that has values is the one that sends nobody wrong.
 */
export function copyFacts(draft: Draft): CopyFacts {
  const view = viewDraft(draft);
  const existing = view.existing;
  // A copy the app changed under can only be discarded; nothing is known.
  if (!draft.edits || view.stale || !existing) return {};
  const fields = draft.design.things.flatMap((thing) => {
    const old = Object.hasOwn(existing, thing.id) ? existing[thing.id]! : null;
    return thing.fields.map((field) => ({ label: field.label.trim().toLowerCase(), isNew: !old || !old.includes(field.id) }));
  });
  const held = new Set(fields.filter((f) => !f.isNew).map((f) => f.label));
  return {
    fresh: [...new Set(fields.filter((f) => f.isNew && f.label && !held.has(f.label)).map((f) => f.label))],
    removed: [...new Set((view.removed ?? []).map((r) => r.label.trim().toLowerCase()).filter(Boolean))],
  };
}

export async function reviseApp(draftId: string, rev: number, instruction: string, signal?: AbortSignal, by: string | null = null): Promise<{ ok: true; draft: Draft; notes: string[] } | { ok: false; code: string; reason: string }> {
  const draft = getDraft(draftId);
  if (!draft) return { ok: false, code: "not_found", reason: "Those changes are no longer there." };
  const edits = draft.edits;
  if (!edits) return { ok: false, code: "not_a_change", reason: "This is an app still being made, not a change to one you have. Describe it at the top instead." };
  const stale = "These changes were edited somewhere else after you opened them.";
  if (rev !== draft.rev) return { ok: false, code: "stale", reason: stale };
  const app = appById(edits.app);
  if (!app) return { ok: false, code: "stale", reason: "The app these changes were for is no longer there. Discard them." };
  if (app.manifest.version !== edits.version) return { ok: false, code: "stale", reason: `${plain(app.manifest.name)} changed since these changes were started. Discard them and start again.` };

  const revised = await reviseDesign(draft.design, instruction, signal, DEADLINE_MS, copyFacts(draft), by);
  if (!revised.ok) return { ok: false, code: revised.code, reason: revised.reason };
  // A disk that refuses the save is answered as every other press on a
  // working copy answers it: what was thrown names a file on this
  // computer, the window shows this reason under the box, and so the rest
  // goes to the log.
  let saved: ReturnType<typeof saveDraft>;
  try {
    saved = saveDraft(draftId, rev, revised.design);
  } catch (err) {
    console.error(`[apps] a change described in words could not be saved to the working copy of ${edits.app}: ${err instanceof Error ? err.message : String(err)}`);
    return { ok: false, code: "failed", reason: "The changes could not be written." };
  }
  if (!saved.ok) return { ok: false, code: saved.code, reason: saved.code === "stale" ? stale : saved.reason };
  // What the save itself left out or put back (a view whose field went, a
  // name that stays as it is) is said after what the reading mended.
  return { ok: true, draft: saved.draft, notes: [...revised.notes, ...saved.draft.notes.filter((note) => !revised.notes.includes(note))] };
}
