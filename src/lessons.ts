/**
 * Lessons: a request, and the calls that did it, shown to the agent that
 * owns those tools when a request like it arrives.
 *
 * A bigger model does a task with Enio's tools and the trace keeps what it
 * called. That is a worked example the small model was never shown: an
 * exemplar (memory/learning.ts) is a question and an answer in words, and
 * what a tool-using turn has to get right is not in its words. So a lesson
 * is shown as the calls it was, the way an earlier form is shown to the
 * keeper (formsAsCalls) and an earlier write to the coder (writesAsCalls).
 *
 * Three things this file holds to, each a failure seen before:
 *
 * - A lesson teaches a shape and never supplies a value. The Reminders
 *   guide that showed a call got the example back as the call, so every
 *   string in a lesson is sorted by where it came from (`leavesOf`): said
 *   in the lesson's own request, read from an earlier result, or known
 *   (the procedure, which is what is being taught). What was said or read
 *   in the lesson must not turn up in a call made for another request
 *   (`copiedFromLesson`).
 * - Whether a lesson helps is a measurement on a model, kept under that
 *   model's name. Nothing here decides it.
 * - A lesson that ships is a file somebody else may have written, and its
 *   text reaches the model of every install. `readLesson` refuses, it does
 *   not mend: a file that does not fit is not a lesson.
 *
 * Nothing here sends anything anywhere, and the turn loop imports this
 * file: it must never import the cloud senders, the hand-offs or the loop.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { projectRoot } from "./config.js";
import { neutralizeControlTokens } from "./sanitize.js";
import { allSpecialists, toolsFor } from "./specialists.js";
import type { Registry } from "./tools/index.js";

export const LESSON_FORMAT = 1;

/** What a person picks in the window, and the agent that owns it. A closed
 *  list: an area is an agent's tools under the name a person knows. */
export const LESSON_AREAS = {
  web: "researcher",
  code: "coder",
  mail: "mail",
  planning: "planner",
  computer: "operator",
  apps: "keeper",
} as const;

export type LessonArea = keyof typeof LESSON_AREAS;

/** What a replay found, for one model. `known`: done without the lesson.
 *  `helps`: not done without, done with. `no_help`: not done either way. */
export const VERDICTS = ["known", "helps", "no_help"] as const;
export type Verdict = (typeof VERDICTS)[number];

export interface LessonCall {
  name: string;
  args: Record<string, unknown>;
  /** What came back, as one short line: what the model is shown. */
  result: string;
  /** The turn ended on this call's own account (a plan, a message, a form).
   *  Read off the trace for a person's lesson, so a replay ends there too.
   *  A file that ships says it in its fixture. */
  ends?: boolean;
}

export interface Lesson {
  format: typeof LESSON_FORMAT;
  id: string;
  area: LessonArea;
  /** The agent that holds every tool called. */
  owner: string;
  /** The request the calls were made for. */
  task: string;
  calls: LessonCall[];
  /** What was said when it was done. */
  closing: string;
  /** The stand-ins that answer the tools in a replay (lesson-check.ts). */
  fixtures: string[];
  /** The same kind of request with other values: what a replay is run on. */
  variations: string[];
  /** Model id to what a replay found there. Only this makes a lesson show. */
  measured: Record<string, Verdict>;
  /** What somebody else says they found. Shown to nobody. */
  reported: Record<string, { verdict: Verdict; runs: number }>;
}

export class LessonRefused extends Error {}

/** How a lesson a person made is called: `mine-` and its turn. A file that
 *  ships may not take such a name, so the two can never be one lesson. */
export const OWN_ID = /^mine-\d+$/;

/**
 * Agents whose first call the harness makes. The researcher's question is
 * searched before the model is asked, so the last thing the model reads is
 * a search result and it goes on from that: with a lesson shown it fetched
 * the search result, not the page the question gave, and never called the
 * weather tool (0 of 4 with or without, December 2026). A lesson is not
 * made for these and not shown to them. A kind of request that fails there
 * is fixed where the harness makes its call.
 */
export const HARNESS_CALLS_FIRST: ReadonlySet<string> = new Set(["researcher"]);

export const LESSON_LIMITS = {
  id: /^[a-z][a-z0-9-]{2,48}$/,
  task: 300,
  calls: 6,
  args: 2000,
  result: 240,
  closing: 300,
  variations: 6,
} as const;

/** Hosts a shipped lesson may name: reserved for examples, so a link in a
 *  lesson can never be a place anything is sent or fetched from. */
const FIXTURE_HOST = /(?:^|\.)(?:example\.(?:com|org|net)|[a-z0-9-]+\.example|[a-z0-9-]+\.test)$/i;

/** Every string under a value, with the property it sits under. An array's
 *  index is not part of where a string is: a plan of four steps and one of
 *  five hold the same kinds of thing. */
export function leafStrings(value: unknown, key = ""): Array<{ key: string; text: string }> {
  if (typeof value === "string") return [{ key, text: value }];
  if (typeof value === "number" || typeof value === "boolean") return [{ key, text: String(value) }];
  if (Array.isArray(value)) return value.flatMap((v) => leafStrings(v, key));
  if (value && typeof value === "object") return Object.entries(value).flatMap(([k, v]) => leafStrings(v, k));
  return [];
}

/**
 * What must not be in a lesson that ships: anything of a real person, and
 * anything that could act if a model copied it. Returns the reason, or
 * null. Checked over every string the file holds.
 */
export function notForShipping(text: string): string | null {
  if (neutralizeControlTokens(text) !== text) return "it holds a control token";
  if (/(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)[^/\\\s]+/.test(text)) return "it holds a home folder's path";
  for (const m of text.matchAll(/[\w.+-]+@([\w-]+(?:\.[\w-]+)+)/g)) {
    if (!FIXTURE_HOST.test(m[1]!)) return `it holds an address (${m[0]})`;
  }
  for (const m of text.matchAll(/\bhttps?:\/\/([^\s/:?#"'<>)]+)/gi)) {
    if (!FIXTURE_HOST.test(m[1]!)) return `it holds a link outside the examples' hosts (${m[1]})`;
  }
  return null;
}

function text(value: unknown, what: string, max: number): string {
  if (typeof value !== "string" || !value.trim()) throw new LessonRefused(`${what} is missing.`);
  if (value.length > max) throw new LessonRefused(`${what} is ${value.length} characters; ${max} is the most.`);
  if (value !== value.trim() || /[\r\n]/.test(value)) throw new LessonRefused(`${what} must be one line with no space at its ends.`);
  return value;
}

const same = (a: string, b: string): boolean => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * A lesson from what a file held, or a refusal that says why. Nothing is
 * cut to fit and nothing is filled in.
 */
export function readLesson(raw: unknown): Lesson {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new LessonRefused("A lesson is one JSON object.");
  const r = raw as Record<string, unknown>;
  if (r.format !== LESSON_FORMAT) throw new LessonRefused(`This Enio reads lesson format ${LESSON_FORMAT}.`);
  const id = typeof r.id === "string" && LESSON_LIMITS.id.test(r.id) ? r.id : null;
  if (!id) throw new LessonRefused("id must be lower-case letters, digits and hyphens.");
  if (OWN_ID.test(id)) throw new LessonRefused(`${id} is how a lesson a person made is called. Give it a name of its own.`);
  if (typeof r.area !== "string" || !Object.hasOwn(LESSON_AREAS, r.area)) throw new LessonRefused(`area must be one of: ${Object.keys(LESSON_AREAS).join(", ")}.`);
  const area = r.area as LessonArea;
  if (r.owner !== LESSON_AREAS[area]) throw new LessonRefused(`The ${area} area is the ${LESSON_AREAS[area]} agent's.`);
  const task = text(r.task, "task", LESSON_LIMITS.task);
  if (!Array.isArray(r.calls) || r.calls.length === 0) throw new LessonRefused("A lesson holds at least one call.");
  if (r.calls.length > LESSON_LIMITS.calls) throw new LessonRefused(`A lesson holds at most ${LESSON_LIMITS.calls} calls.`);
  const calls = r.calls.map((c, i): LessonCall => {
    const call = (c ?? {}) as Record<string, unknown>;
    const name = text(call.name, `call ${i + 1}'s name`, 64);
    if (!call.args || typeof call.args !== "object" || Array.isArray(call.args)) throw new LessonRefused(`Call ${i + 1} needs its arguments as an object.`);
    if (JSON.stringify(call.args).length > LESSON_LIMITS.args) throw new LessonRefused(`Call ${i + 1}'s arguments are over ${LESSON_LIMITS.args} characters.`);
    return { name, args: call.args as Record<string, unknown>, result: text(call.result, `call ${i + 1}'s result`, LESSON_LIMITS.result) };
  });
  const closing = text(r.closing, "closing", LESSON_LIMITS.closing);
  const fixtures = Array.isArray(r.fixtures) ? r.fixtures.map((f, i) => text(f, `fixture ${i + 1}`, 64)) : [];
  if (!Array.isArray(r.variations) || r.variations.length < 2) throw new LessonRefused("A lesson needs two variations: the same kind of request with other values.");
  if (r.variations.length > LESSON_LIMITS.variations) throw new LessonRefused(`A lesson holds at most ${LESSON_LIMITS.variations} variations.`);
  const variations = r.variations.map((v, i) => text(v, `variation ${i + 1}`, LESSON_LIMITS.task));
  const all = [task, ...variations];
  all.forEach((a, i) => {
    if (all.findIndex((b) => same(a, b)) !== i) throw new LessonRefused("The task and its variations must each be a different request.");
  });
  const verdicts = (value: unknown, what: string): Record<string, unknown> => {
    if (value === undefined) return {};
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new LessonRefused(`${what} must be an object keyed by model.`);
    return value as Record<string, unknown>;
  };
  const isVerdict = (v: unknown): v is Verdict => (VERDICTS as readonly unknown[]).includes(v);
  const measured: Lesson["measured"] = Object.create(null) as Lesson["measured"];
  for (const [model, v] of Object.entries(verdicts(r.measured, "measured"))) {
    if (!model.trim() || !isVerdict(v)) throw new LessonRefused(`measured holds something that is not a verdict for a named model.`);
    measured[model] = v;
  }
  const reported: Lesson["reported"] = Object.create(null) as Lesson["reported"];
  for (const [model, v] of Object.entries(verdicts(r.reported, "reported"))) {
    const row = (v ?? {}) as Record<string, unknown>;
    if (!model.trim() || !isVerdict(row.verdict) || typeof row.runs !== "number" || !(row.runs >= 1)) {
      throw new LessonRefused("reported holds something that is not a verdict and a count of runs for a named model.");
    }
    reported[model] = { verdict: row.verdict, runs: row.runs };
  }
  const lesson: Lesson = { format: LESSON_FORMAT, id, area, owner: LESSON_AREAS[area], task, calls, closing, fixtures, variations, measured, reported };
  const held = [task, closing, ...variations, ...calls.flatMap((c) => [c.result, ...leafStrings(c.args).map((l) => l.text)])];
  for (const piece of held) {
    const why = notForShipping(piece);
    if (why) throw new LessonRefused(`A lesson holds nothing of a real person or place: ${why}.`);
  }
  return lesson;
}

/* --------------------------------------------------------------- shipped */

/** Where the lessons that come with Enio are. Read, never written. */
export const shippedLessonsDir = (): string => process.env.ENIO_BUILTIN_LESSONS ?? join(projectRoot, "examples", "lessons");

export interface ShippedLessons {
  lessons: Lesson[];
  /** A file that is not a lesson, and why. Never loaded in part. */
  refused: Array<{ file: string; why: string }>;
}

/** Every lesson in the checkout: one file each, in a folder per area. */
export function shippedLessons(): ShippedLessons {
  const root = shippedLessonsDir();
  const out: ShippedLessons = { lessons: [], refused: [] };
  if (!existsSync(root)) return out;
  const seen = new Set<string>();
  for (const area of Object.keys(LESSON_AREAS).sort()) {
    const dir = join(root, area);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
    for (const name of readdirSync(dir).sort()) {
      // A draft is an export that has not been redone on a sample task
      // (lesson-store.ts). It is not a lesson yet and is not read as one.
      if (!name.endsWith(".json") || name.endsWith(".draft.json")) continue;
      const file = join(area, name);
      try {
        const lesson = readLesson(JSON.parse(readFileSync(join(dir, name), "utf8")));
        if (lesson.area !== area) throw new LessonRefused(`It is in the ${area} folder and says its area is ${lesson.area}.`);
        if (`${lesson.id}.json` !== name) throw new LessonRefused(`Its file must be called ${lesson.id}.json.`);
        if (seen.has(lesson.id)) throw new LessonRefused(`Another lesson is already called ${lesson.id}.`);
        seen.add(lesson.id);
        out.lessons.push(lesson);
      } catch (err) {
        out.refused.push({ file, why: err instanceof LessonRefused ? err.message : `It is not JSON: ${(err as Error).message}` });
      }
    }
  }
  return out;
}

/* ----------------------------------------------------------------- owner */

/**
 * The one agent that holds every tool named, or null: a turn whose calls
 * span two agents is not something one of them can be shown how to do.
 * `read_skill` is every agent's and decides nothing.
 */
export function ownerOf(callNames: string[], registry: Registry): string | null {
  const needed = [...new Set(callNames)].filter((n) => n !== "read_skill");
  if (needed.length === 0) return null;
  const holders = allSpecialists().filter((s) => {
    const held = new Set(toolsFor(s, registry).map((t) => t.name));
    return needed.every((n) => held.has(n));
  });
  return holders.length === 1 ? holders[0]!.name : null;
}

/** Why this lesson cannot be shown to its owner with this registry, or null. */
export function cannotShow(lesson: Lesson, registry: Registry): string | null {
  const owner = allSpecialists().find((s) => s.name === lesson.owner);
  if (!owner) return `There is no ${lesson.owner} agent here.`;
  const held = new Map(toolsFor(owner, registry).map((t) => [t.name, t]));
  for (const call of lesson.calls) {
    const tool = held.get(call.name);
    if (!tool) return `The ${lesson.owner} agent does not hold ${call.name}.`;
    const props = (tool.parameters as { properties?: Record<string, unknown>; required?: string[] }) ?? {};
    for (const key of Object.keys(call.args)) {
      if (props.properties && !Object.hasOwn(props.properties, key)) return `${call.name} takes no "${key}".`;
    }
    for (const key of props.required ?? []) {
      if (!Object.hasOwn(call.args, key)) return `${call.name} needs "${key}".`;
    }
  }
  return null;
}

/* ----------------------------------------------------------------- words */

/** Words too common to say where a value came from. */
const COMMON = new Set(
  "a an the to of in on at for and or my me i it is that this with from by as be please says say said new make create add set get put what which who how do does can you your about into up".split(" "),
);

/** The words of a text that could tell one request from another. */
export function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));
}

const telling = (words: string[]): string[] => words.filter((w) => !COMMON.has(w) && (w.length >= 3 || /\d/.test(w)));

export type LeafKind = "said" | "read" | "known" | "label";

/** Properties that describe a call to the person and are not its work. */
export const LABEL_KEYS = new Set(["summary"]);

export interface LessonLeaf {
  call: number;
  key: string;
  text: string;
  kind: LeafKind;
  /** The words of it that came from the lesson's own request. */
  fromTask: string[];
  /** The words of it that came from nowhere but knowing how. */
  procedure: string[];
}

/**
 * Every string a lesson's calls hold, sorted by where it came from. A
 * string found in an earlier result was read; one that holds any telling
 * word of the request was said, at least in part; anything else is the
 * procedure and nothing but. Most of what is said is both (a command with
 * a number in it, a menu path that ends in the thing asked for), so the
 * two sets of words are kept apart: the procedure's have to be there
 * again, the request's have to be another request's.
 */
export function leavesOf(lesson: Lesson): LessonLeaf[] {
  const said = new Set(tokens(lesson.task));
  const out: LessonLeaf[] = [];
  let before = "";
  lesson.calls.forEach((call, at) => {
    for (const leaf of leafStrings(call.args)) {
      const words = telling(tokens(leaf.text));
      const fromTask = words.filter((w) => said.has(w));
      const procedure = words.filter((w) => !said.has(w));
      let kind: LeafKind;
      if (LABEL_KEYS.has(leaf.key)) kind = "label";
      else if (leaf.text.length >= 8 && before.includes(leaf.text.toLowerCase())) kind = "read";
      else if (fromTask.length > 0) kind = "said";
      else kind = "known";
      out.push({ call: at, key: leaf.key, text: leaf.text, kind, fromTask, procedure });
    }
    before += `\n${call.result.toLowerCase()}`;
  });
  return out;
}

/**
 * The values of a call that were taken from the lesson and not from the
 * request it was made for. A word counts when the lesson's request said
 * it, a lesson's argument holds it, and this request does not: a
 * recipient, a note's text, a number. The procedure is never counted; it
 * is what the lesson is for.
 */
export function copiedFromLesson(args: unknown, lesson: Lesson, request: string, seen = ""): string[] {
  // What a tool returned this turn is somewhere a word can honestly come
  // from. Without it a fetch of a search result at guide.example.org was
  // "copied from the lesson", whose page was at docs.example.org: the "org"
  // was the result's. Whether a value read is the right one is not asked here.
  const here = new Set([...tokens(request), ...tokens(seen)]);
  const theirs = new Set<string>();
  for (const leaf of leavesOf(lesson)) {
    if (leaf.kind === "label") continue;
    for (const w of leaf.fromTask) if (!here.has(w)) theirs.add(w);
  }
  if (theirs.size === 0) return [];
  const copied: string[] = [];
  for (const leaf of leafStrings(args)) {
    if (LABEL_KEYS.has(leaf.key)) continue;
    const hit = telling(tokens(leaf.text)).filter((w) => theirs.has(w));
    if (hit.length > 0) copied.push(`${leaf.key}: ${leaf.text.slice(0, 80)}`);
  }
  return copied;
}

/* ------------------------------------------------------------------ fits */

/**
 * Which requests a lesson is shown for: the ones it was checked on, and
 * the same sentence with another value. Nothing nearer than that.
 *
 * How near a request is by meaning was measured first and does not tell
 * the two apart (`scripts/lesson-pick-bench.mjs`): the requests a lesson
 * is for scored 0.70 to 0.96 against it, and "rename the folder on my
 * Desktop to Receipts" scored 0.91 against the lesson that makes a folder,
 * "what is in my Downloads folder" 0.86 against the one that opens it. A
 * shown example is imitated, so that is a folder made where one was to be
 * renamed. It is the saved-script lesson again: what ends in something
 * being done is matched exactly or not at all, small words kept.
 *
 * A form is a lesson's own request with its value taken out: what stands
 * before it and what stands after. Where the value is, is not guessed. It
 * is the one stretch where the lesson's request and one of its variations
 * differ, and it counts only when every word of it went into the lesson's
 * calls ("Tax papers" into the folder's name). A variation worded another
 * way has no value anybody can point to, so it is shown for word for word
 * and nothing else.
 */
export interface LessonForm {
  before: string[];
  after: string[];
  /** The longest value seen in this place, in words. */
  longest: number;
  /** The value is one number, and only a number fits in its place. */
  numeric?: boolean;
}

/** Words that make a request more than one thing to do. */
const JOINS = new Set(["and", "then", "also", "plus", "but", "after", "before", "&"]);

const A_NUMBER = /^\d+(?:[.,]\d+)?$/;

/** A request as words in order, nothing dropped but the marks round them.
 *  A percent sign on a number is the word: "60%" and "60 percent" are one
 *  request, and the owner's second message was the first of them. */
const inOrder = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/(\d)\s*%/g, "$1 percent")
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}~]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter(Boolean);

const sameWords = (a: string[], b: string[]): boolean => a.length === b.length && a.every((w, i) => w === b[i]);

/**
 * The form of a lesson that has no second request to show where its value
 * is: one learned in a conversation (Learn how). Which words are a value
 * is not guessed there either, so only the one case that is sure counts: the
 * request holds exactly one number and that number went into the calls
 * ("set volume to 45 percent", and a step that sets 45). Any other number
 * in its place is the same request. A name or a folder is not read this
 * way: "set" and "volume" went into that step too, and they are not values.
 */
function numberForm(task: string[], went: Set<string>): LessonForm | null {
  const at = task.flatMap((w, i) => (A_NUMBER.test(w) ? [i] : []));
  if (at.length !== 1 || !tokens(task[at[0]!]!).every((t) => went.has(t))) return null;
  const before = task.slice(0, at[0]!);
  const after = task.slice(at[0]! + 1);
  if (before.length === 0) return null;
  if (![...before, ...after].some((w) => w.length >= 3 && !COMMON.has(w))) return null;
  return { before, after, longest: 1, numeric: true };
}

export function formsOf(lesson: Lesson): LessonForm[] {
  const task = inOrder(lesson.task);
  const went = new Set(leavesOf(lesson).filter((l) => l.kind !== "label").flatMap((l) => tokens(l.text)));
  const forms: LessonForm[] = [];
  if (lesson.variations.length === 0) {
    const form = numberForm(task, went);
    return form ? [form] : [];
  }
  for (const variation of lesson.variations) {
    const other = inOrder(variation);
    let p = 0;
    while (p < task.length && p < other.length && task[p] === other[p]) p++;
    let s = 0;
    while (s < task.length - p && s < other.length - p && task[task.length - 1 - s] === other[other.length - 1 - s]) s++;
    const mine = task.slice(p, task.length - s);
    const theirs = other.slice(p, other.length - s);
    if (mine.length === 0 || theirs.length === 0) continue;
    // The stretch that differs is the value only if all of it was used.
    if (!mine.every((w) => tokens(w).every((t) => went.has(t)))) continue;
    const before = task.slice(0, p);
    const after = task.slice(task.length - s);
    // The sentence has to open the same way: what is asked for is said
    // first, and with nothing in front the value has swallowed it. "Say
    // dinner is ready out loud" beside "Speak the words good night
    // everyone out loud" left "___ out loud", which "read this page out
    // loud" fits.
    if (before.length === 0) continue;
    // And something has to be left that says what is being asked.
    if (![...before, ...after].some((w) => w.length >= 3 && !COMMON.has(w))) continue;
    const longest = Math.max(mine.length, theirs.length);
    const held = forms.find((f) => sameWords(f.before, before) && sameWords(f.after, after));
    if (held) held.longest = Math.max(held.longest, longest);
    else forms.push({ before, after, longest });
  }
  return forms;
}

/**
 * Whether a lesson is for this request: `whole` when it is one of the
 * requests the lesson was checked on, `form` when it is the lesson's own
 * sentence with another value, null otherwise. A request that goes on to
 * ask for something else as well is not the lesson's kind.
 */
export function fitsLesson(request: string, lesson: Lesson): "whole" | "form" | null {
  const asked = inOrder(request);
  if (asked.length === 0) return null;
  if ([lesson.task, ...lesson.variations].some((known) => sameWords(inOrder(known), asked))) return "whole";
  for (const form of formsOf(lesson)) {
    const n = asked.length - form.before.length - form.after.length;
    if (n < 1 || n > form.longest + 2) continue;
    if (form.numeric && (n !== 1 || !A_NUMBER.test(asked[form.before.length]!))) continue;
    if (!sameWords(asked.slice(0, form.before.length), form.before)) continue;
    if (!sameWords(asked.slice(asked.length - form.after.length), form.after)) continue;
    const value = asked.slice(form.before.length, asked.length - form.after.length);
    if (value.some((w) => JOINS.has(w))) continue;
    // A comma or a full stop inside the value is a second clause.
    const raw = request
      .trim()
      .split(/\s+/)
      .filter((w) => inOrder(w).length > 0)
      .slice(form.before.length, asked.length - form.after.length);
    if (raw.slice(0, -1).some((w) => /[,;:.!?]$/.test(w))) continue;
    return "form";
  }
  return null;
}

/* ------------------------------------------- other requests of its kind */

const NUMBER = /\d+(?:[.,]\d+)?/g;

/**
 * Two more requests for a lesson whose one value is a number: its own
 * sentence with another number. The one case where what to check on can be
 * written with nobody asked, because which word is the value is not a
 * guess (numberForm). The numbers are of the size of the lesson's own, so
 * "45 percent" is not checked on 4,500.
 */
export function numberVariations(lesson: Lesson): string[] | null {
  const bare: Lesson = { ...lesson, variations: [] };
  if (!formsOf(bare).some((f) => f.numeric)) return null;
  const found = [...lesson.task.matchAll(NUMBER)];
  if (found.length !== 1 || !/^\d+$/.test(found[0]![0])) return null;
  const own = Number(found[0]![0]);
  const pool = own <= 10 ? [2, 7, 4, 9] : own <= 100 ? [30, 65, 10, 80] : null;
  if (!pool) return null;
  const at = found[0]!.index!;
  return pool
    .filter((n) => n !== own)
    .slice(0, 2)
    .map((n) => `${lesson.task.slice(0, at)}${n}${lesson.task.slice(at + found[0]![0].length)}`);
}

const QUOTED = /"([^"\n]+)"|\u201c([^\u201d\n]+)\u201d/g;

/** Made-up things to say, for a request that quotes what it says. */
const OTHER_TEXTS = ["good morning", "see you at five", "thank you"];

/**
 * The same for a lesson whose request quotes one stretch of text that went
 * into the calls ('write "hello"', and a step that types hello). The person
 * put the marks round it, so which words are the value is theirs to have
 * said and not a guess. Unlike a number this shows the lesson for nothing
 * by itself: it is only what a check is offered on, and the check decides.
 */
export function quotedVariations(lesson: Lesson): string[] | null {
  const found = [...lesson.task.matchAll(QUOTED)];
  if (found.length !== 1) return null;
  const whole = found[0]![0];
  const own = inOrder(found[0]![1] ?? found[0]![2] ?? "");
  if (own.length === 0) return null;
  const at = found[0]!.index!;
  const bare: Lesson = { ...lesson, variations: [] };
  const made = OTHER_TEXTS.filter((t) => !sameWords(inOrder(t), own))
    .map((t) => `${lesson.task.slice(0, at)}${whole[0]}${t}${whole[whole.length - 1]}${lesson.task.slice(at + whole.length)}`)
    // Held to the rule every variation is: the stretch that differs is the
    // lesson's value only when all of it went into the calls.
    .filter((v) => formsOf({ ...bare, variations: [v] }).length > 0)
    .slice(0, 2);
  return made.length === 2 ? made : null;
}

/** Requests the harness can write for a lesson with nobody asked. */
export const writtenVariations = (lesson: Lesson): string[] => numberVariations(lesson) ?? quotedVariations(lesson) ?? [];

/** How many requests of its kind are taken from somebody else's list. */
export const SIMILAR_KEPT = 2;

/** The longest value such a request may put in the lesson's place, in
 *  words: a form fits anything up to its longest value and two more. */
const SIMILAR_WORDS = 8;

/**
 * Requests of a lesson's kind that somebody else wrote (a cloud model
 * asked how, learn.ts), held to what the harness can tell: each is the
 * lesson's own sentence with its value changed, and that value is one the
 * lesson's calls used. Anything else is dropped with nothing said, because
 * a request worded another way has no value anybody can point to. They are
 * offered for a check and show the lesson to nobody until it has run.
 */
export function heldSimilar(lesson: Lesson, said: unknown): string[] {
  if (!Array.isArray(said)) return [];
  const bare: Lesson = { ...lesson, variations: [] };
  const kept: string[] = [];
  for (const one of said.slice(0, 8)) {
    if (typeof one !== "string") continue;
    const text = neutralizeControlTokens(one.replace(/\s+/g, " ").trim());
    if (!text || text.length > LESSON_LIMITS.task) continue;
    if ([lesson.task, ...kept].some((known) => sameWords(inOrder(known), inOrder(text)))) continue;
    const forms = formsOf({ ...bare, variations: [text] });
    if (forms.length === 0 || forms.some((f) => f.longest > SIMILAR_WORDS)) continue;
    kept.push(text);
    if (kept.length === SIMILAR_KEPT) break;
  }
  return kept;
}

/* ----------------------------------------------------------------- shown */

export interface Msg {
  role: string;
  content: string | null;
  tool_calls?: unknown[];
}

/** What stands over the example, so it is not read as this conversation. */
export const LESSON_OPENS = "(An example, not part of this conversation: an earlier request of this kind, and how it was done.)";
/** What ends it. Left open, the model does the example again. */
export const LESSON_CLOSES = "(The example ends here and is finished. Do the request below with its own values; take nothing from the example but the way it was done.)";

/** How much of the prompt a lesson costs, in characters. */
export function lessonChars(lesson: Lesson): number {
  return lesson.task.length + lesson.closing.length + LESSON_OPENS.length + LESSON_CLOSES.length + lesson.calls.reduce((n, c) => n + JSON.stringify(c.args).length + c.result.length, 0);
}

/**
 * `messages` with the lesson put in just before the message at `before`
 * (this turn's): the request, the calls, what came back, and what was
 * said. Shown whole or not at all, and the messages given are not
 * changed: what a person said is read from the conversation, and an
 * example must never be in it.
 */
export function lessonAsCalls<M extends Msg>(messages: M[], before: number, lesson: Lesson, capChars: number): M[] {
  if (before < 0 || before > messages.length || lessonChars(lesson) > capChars) return messages;
  const ids = lesson.calls.map((_, k) => `lesson_${lesson.id}_${k}`);
  const shown = [
    { role: "user", content: `${LESSON_OPENS}\n${lesson.task}` },
    {
      role: "assistant",
      content: "",
      tool_calls: lesson.calls.map((c, k) => ({ id: ids[k], type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })),
    },
    ...lesson.calls.map((c, k) => ({ role: "tool", tool_call_id: ids[k], name: c.name, content: c.result })),
    { role: "assistant", content: `${lesson.closing}\n${LESSON_CLOSES}` },
  ] as unknown as M[];
  return [...messages.slice(0, before), ...shown, ...messages.slice(before)];
}

/* ------------------------------------------------------------------- rows */

/**
 * A lesson as a conversation a trainer can learn from: the request, each
 * call as a step of its own with what came back, and the reply. No system
 * message and no example markers: this is the turn itself, not something
 * shown beside one, and the trainer puts the agent's real prompt in front.
 *
 * A lesson whose last call ends the turn on a card (a plan, a message, a
 * form) has no reply here. In a real turn the harness writes what is said
 * after such a call and the model is not asked again, so a row for a
 * closing sentence would train the model to say something it never gets
 * the round to say. The results are the one short line a lesson holds,
 * which is less than a tool hands back in a real turn.
 */
export function lessonConversation(lesson: Lesson): Msg[] {
  const out: Msg[] = [{ role: "user", content: lesson.task }];
  lesson.calls.forEach((c, k) => {
    const id = `lesson_${lesson.id}_${k}`;
    out.push(
      { role: "assistant", content: "", tool_calls: [{ id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }] },
      { role: "tool", tool_call_id: id, name: c.name, content: c.result } as Msg,
    );
  });
  if (!lesson.calls.at(-1)?.ends) out.push({ role: "assistant", content: lesson.closing });
  return out;
}
