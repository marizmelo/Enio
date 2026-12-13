/**
 * The check: a request replayed on Enio's own model with nothing real
 * behind the tools, and what it called read against a lesson.
 *
 * Two halves, neither of which runs a turn (the caller does, in a process
 * of its own on scratch state: a turn writes its trace, its messages and
 * its gaps whatever its tools do, and a replay recorded as a clean turn of
 * the person's would be mined as one).
 *
 * `standIn` answers the tools. A fixture is a named set of results, one
 * template a tool, filled from the call's own arguments, so a variation
 * that asks about something else is answered about that. A tool with no
 * stand-in is not run and says so: a replay must never reach the web, the
 * disk or an app.
 *
 * `judgeAttempt` reads the calls. The lesson is the expected shape and
 * the request supplies the values: what the lesson knew (a menu's path, a
 * command) has to be there as it was, what the lesson took from its own
 * request has to come from this one instead, and what it read from a
 * result has to have been read here too. A value carried over from the
 * lesson is a miss however right the rest is: that is the failure a shown
 * example is known for.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { copiedFromLesson, leafStrings, leavesOf, LESSON_FORMAT, LessonRefused, notForShipping, shippedLessonsDir, tokens, type Lesson, type Verdict } from "./lessons.js";
import type { Registry } from "./tools/index.js";

/* -------------------------------------------------------------- fixtures */

export interface StandIn {
  /** What comes back. `{name}` is that argument; `{name|slug}` is it as a
   *  path segment. */
  result: string;
  /** The real tool ends the turn on its own account (a plan, a message). */
  ends?: boolean;
  /** The result is given as it is, braces and all: what a trace recorded,
   *  not a template. Set by `tapeOf`, never read from a file. */
  exact?: boolean;
  /** What a second and third call of the tool get. Past the end, the last. */
  later?: string[];
}

export interface Fixture {
  format: typeof LESSON_FORMAT;
  id: string;
  tools: Record<string, StandIn>;
}

const FIXTURE_ID = /^[a-z][a-z0-9-]{2,48}$/;
const RESULT_MAX = 2000;

export function readFixture(raw: unknown): Fixture {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new LessonRefused("A fixture is one JSON object.");
  const r = raw as Record<string, unknown>;
  if (r.format !== LESSON_FORMAT) throw new LessonRefused(`This Enio reads fixture format ${LESSON_FORMAT}.`);
  if (typeof r.id !== "string" || !FIXTURE_ID.test(r.id)) throw new LessonRefused("A fixture's id must be lower-case letters, digits and hyphens.");
  if (!r.tools || typeof r.tools !== "object" || Array.isArray(r.tools)) throw new LessonRefused("A fixture names the tools it stands in for.");
  const tools: Fixture["tools"] = Object.create(null) as Fixture["tools"];
  for (const [name, value] of Object.entries(r.tools as Record<string, unknown>)) {
    const row = (value ?? {}) as Record<string, unknown>;
    if (typeof row.result !== "string" || !row.result.trim()) throw new LessonRefused(`The stand-in for ${name} has no result.`);
    if (row.result.length > RESULT_MAX) throw new LessonRefused(`The stand-in for ${name} is over ${RESULT_MAX} characters.`);
    const why = notForShipping(row.result);
    if (why) throw new LessonRefused(`The stand-in for ${name} holds something of a real person or place: ${why}.`);
    tools[name] = { result: row.result, ...(row.ends === true ? { ends: true } : {}) };
  }
  return { format: LESSON_FORMAT, id: r.id, tools };
}

/** The fixtures in the checkout, by id. One that does not read is left out
 *  and named, as a lesson is. */
export function shippedFixtures(): { fixtures: Map<string, Fixture>; refused: Array<{ file: string; why: string }> } {
  const dir = join(shippedLessonsDir(), "fixtures");
  const fixtures = new Map<string, Fixture>();
  const refused: Array<{ file: string; why: string }> = [];
  if (!existsSync(dir)) return { fixtures, refused };
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".json")) continue;
    try {
      const fixture = readFixture(JSON.parse(readFileSync(join(dir, name), "utf8")));
      if (`${fixture.id}.json` !== name) throw new LessonRefused(`Its file must be called ${fixture.id}.json.`);
      fixtures.set(fixture.id, fixture);
    } catch (err) {
      refused.push({ file: join("fixtures", name), why: err instanceof LessonRefused ? err.message : `It is not JSON: ${(err as Error).message}` });
    }
  }
  return { fixtures, refused };
}

const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "page";

/** A stand-in's result for one call. An argument that was not given is
 *  left as nothing, never as the braces. */
export function rendered(template: string, args: Record<string, unknown>): string {
  return template.replace(/\{([a-zA-Z_][\w]*)(\|slug)?\}/g, (_, name: string, asSlug?: string) => {
    const value = args[name];
    const said = typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : "";
    return asSlug ? slug(said) : said;
  });
}

/**
 * A person's lesson as its own stand-in: each tool answers with what the
 * trace recorded for it, in the order it was called. The results are of the
 * lesson's own request, which is the most a recorded turn can give: a
 * variation that reads something else is answered about the first thing,
 * and the judge reads the calls, not the reply.
 */
export function tapeOf(lesson: Lesson): Fixture {
  const tools: Fixture["tools"] = Object.create(null) as Fixture["tools"];
  for (const call of lesson.calls) {
    const held = tools[call.name];
    if (!held) tools[call.name] = { result: call.result, exact: true, ...(call.ends ? { ends: true } : {}) };
    else (held.later ??= []).push(call.result);
  }
  return { format: LESSON_FORMAT, id: `tape-${lesson.id}`.slice(0, 48), tools };
}

/** The stand-ins a check falls back on for a tool a lesson did not call:
 *  without one the model is told nothing stands in, and what it does next
 *  is about that sentence. By area, from the fixtures that ship. */
export const AREA_FIXTURES: Record<string, string[]> = { computer: ["plain-mac"], web: ["example-web"] };

/* -------------------------------------------------------------- stand-in */

export interface AttemptCall {
  name: string;
  args: Record<string, unknown>;
  result: string;
}

/** Tools that read only what Enio itself holds, and so run as they are:
 *  a skill's text, the clock, and memory (empty, on scratch state). */
export const REAL_IN_A_CHECK = new Set(["read_skill", "current_time", "recall"]);

export const notStoodIn = (name: string): string => `[practice] Nothing stands in for ${name} here, so it was not run.`;

/**
 * Every tool of the registry answered by the fixtures, each call written
 * to `sink`. Changes the registry it is given, which is why a check has a
 * process and a registry of its own. Returns the first tool that was
 * called with nothing to answer it.
 */
export function standIn(registry: Registry, fixtures: Fixture[], sink: AttemptCall[]): { unanswered: () => string | null } {
  const answers = new Map<string, StandIn>();
  for (const f of fixtures) for (const [name, s] of Object.entries(f.tools)) if (!answers.has(name)) answers.set(name, s);
  let unanswered: string | null = null;
  const asked = new Map<string, number>();
  for (const tool of registry.all) {
    if (REAL_IN_A_CHECK.has(tool.name)) {
      const real = tool.run.bind(tool);
      tool.run = async (args, ...rest) => {
        const out = await real(args, ...rest);
        sink.push({ name: tool.name, args, result: typeof out === "string" ? out : out.text });
        return out;
      };
      continue;
    }
    const answer = answers.get(tool.name);
    tool.run = async (args) => {
      if (!answer) {
        unanswered ??= tool.name;
        const text = notStoodIn(tool.name);
        sink.push({ name: tool.name, args, result: text });
        return text;
      }
      const nth = asked.get(tool.name) ?? 0;
      asked.set(tool.name, nth + 1);
      const said = nth === 0 ? answer.result : (answer.later?.[Math.min(nth, answer.later.length) - 1] ?? answer.result);
      const text = answer.exact ? said : rendered(said, args);
      sink.push({ name: tool.name, args, result: text });
      return answer.ends ? { text, final: text } : text;
    };
  }
  return { unanswered: () => unanswered };
}

/* ----------------------------------------------------------------- judge */

export interface Judgement {
  ok: boolean;
  /** Every call of the lesson was made, in its order. */
  reached: boolean;
  /** What the lesson knew or read and this attempt did not have. */
  missing: string[];
  /** A value that should have come from the request and did not. */
  unsaid: string[];
  /** A value carried over from the lesson. */
  copied: string[];
}

const flat = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();
/** How much of what a value adds to the procedure has to be the request's. */
const OWN_SHARE = 0.6;
/** Properties whose text is run. Its first word is the program, and a
 *  right argument to another program is not the same work. */
const COMMAND_KEYS = new Set(["shell", "script", "python", "command"]);

/** The addresses in a value, as a host and what follows it, with the scheme
 *  and any closing punctuation off. */
const links = (text: string): string[] =>
  (text.toLowerCase().match(/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s'"]*)?/g) ?? []).map((l) => l.replace(/[/.,;:)]+$/, ""));

function problemsWith(lesson: Lesson, at: number, attempt: AttemptCall, request: string, earlier: string): { missing: string[]; unsaid: string[] } {
  const missing: string[] = [];
  const unsaid: string[] = [];
  const theirs = leafStrings(attempt.args);
  const here = new Set(tokens(request));
  const lessonSaid = new Set(tokens(lesson.task));
  const asked = request.toLowerCase();
  for (const leaf of leavesOf(lesson)) {
    if (leaf.call !== at || leaf.kind === "label") continue;
    const sameKey = theirs.filter((t) => t.key === leaf.key);
    if (leaf.kind === "known") {
      if (!sameKey.some((t) => flat(t.text) === flat(leaf.text))) missing.push(`${leaf.key}: ${leaf.text}`);
      continue;
    }
    if (leaf.kind === "read") {
      if (!sameKey.some((t) => t.text.length >= 8 && earlier.includes(t.text.toLowerCase()))) missing.push(`${leaf.key}: not taken from a result`);
      continue;
    }
    // Said: the part the lesson knew is there, and the rest is this request's.
    const skeleton = new Set(leaf.procedure);
    // An address the lesson itself knew (not one its request gave) is part
    // of the way it is done, and may stand in any attempt.
    const theirOwn = links(leaf.text).filter((l) => !lesson.task.toLowerCase().includes(l));
    const fits = sameKey.some((t) => {
      const words = tokens(t.text);
      if (![...skeleton].every((w) => words.includes(w))) return false;
      if (COMMAND_KEYS.has(leaf.key) && words[0] !== tokens(leaf.text)[0]) return false;
      // An address is the request's whole or it is not the request's. Counted
      // by words, a search result's address passed: the page it names is
      // titled after the question, so its words are the question's, and a
      // fetch of that result was called a fetch of the page that was given.
      if (links(t.text).some((l) => !asked.includes(l) && !theirOwn.includes(l))) return false;
      const own = words.filter((w) => !skeleton.has(w) && (w.length >= 3 || /\d/.test(w)));
      if (own.length === 0) return false;
      // Where the lesson's value is not this request's (another folder,
      // another number), something this request says and the lesson's did
      // not has to be in it: "open ~" is the procedure with no value.
      const elsewhere = leaf.fromTask.some((w) => !here.has(w));
      if (elsewhere && !own.some((w) => here.has(w) && !lessonSaid.has(w))) return false;
      return own.filter((w) => here.has(w)).length / own.length >= OWN_SHARE;
    });
    if (!fits) (sameKey.length === 0 ? missing : unsaid).push(`${leaf.key}: ${sameKey[0]?.text.slice(0, 80) ?? "not given"}`);
  }
  return { missing, unsaid };
}

/**
 * What an attempt did, against the lesson it is an attempt at. The
 * lesson's calls have to be there in their order; other calls between
 * them (a search the harness made first, a skill read) are let pass.
 */
export function judgeAttempt(lesson: Lesson, request: string, calls: AttemptCall[]): Judgement {
  const out: Judgement = { ok: false, reached: true, missing: [], unsaid: [], copied: [] };
  let from = 0;
  lesson.calls.forEach((want, at) => {
    const candidates: number[] = [];
    for (let i = from; i < calls.length; i++) if (calls[i]!.name === want.name) candidates.push(i);
    if (candidates.length === 0) {
      out.reached = false;
      out.missing.push(`${want.name} was not called`);
      return;
    }
    let first: { missing: string[]; unsaid: string[] } | null = null;
    for (const i of candidates) {
      const earlier = calls
        .slice(0, i)
        .map((c) => c.result.toLowerCase())
        .join("\n");
      const found = problemsWith(lesson, at, calls[i]!, request, earlier);
      first ??= found;
      if (found.missing.length === 0 && found.unsaid.length === 0) {
        from = i + 1;
        return;
      }
    }
    from = candidates[0]! + 1;
    out.missing.push(...first!.missing);
    out.unsaid.push(...first!.unsaid);
  });
  const named = new Set(lesson.calls.map((c) => c.name));
  calls.forEach((call, i) => {
    if (!named.has(call.name)) return;
    const seen = calls
      .slice(0, i)
      .map((c) => c.result)
      .join("\n");
    out.copied.push(...copiedFromLesson(call.args, lesson, request, seen));
  });
  out.ok = out.reached && out.missing.length === 0 && out.unsaid.length === 0 && out.copied.length === 0;
  return out;
}

/* --------------------------------------------------------------- verdict */

/** One variation's runs, each arm a list of whether the attempt was right. */
export interface ArmRuns {
  without: boolean[];
  with: boolean[];
}

const mostly = (runs: boolean[]): boolean => runs.length > 0 && runs.filter(Boolean).length * 2 > runs.length;

/**
 * What the runs say about a lesson on the model they were made on. A
 * lesson is `known` only when every variation is done without it, and
 * `helps` only when every variation is done with it: one variation it
 * does nothing for is a lesson that taught the example and not the kind.
 */
export function verdictOf(variations: ArmRuns[]): Verdict | null {
  if (variations.length === 0 || variations.some((v) => v.without.length === 0 || v.with.length === 0)) return null;
  if (variations.every((v) => mostly(v.without))) return "known";
  if (variations.every((v) => mostly(v.with))) return "helps";
  return "no_help";
}
