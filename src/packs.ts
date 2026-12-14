import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config, projectRoot } from "./config.js";
import type { JobId } from "./machine.js";
import { readWhen, reminderRequest, remindersByDay, sayWhen, type When } from "./reminders.js";
import { parseSkill } from "./skills.js";

/**
 * App packs: one app on this computer, as a folder.
 *
 * What Enio could do with Reminders was spread over five files: a script
 * in a table of recipes, a grammar, a compiler for one plan step, three
 * lines of a tool's schema, and a row typed by hand into the page that
 * says what is on this computer. Nothing said those were one thing, so the
 * next app would have been five more edits and a sixth place to forget.
 * The owner's picture was the right one: an app is a connection (may Enio
 * use it), a spec (what it can do there) and know-how (when to), and it
 * should be possible to add one without writing a tool.
 *
 * A pack is that, as a folder:
 *
 *   pack.json        which app, which job it serves, and its actions
 *   *.applescript    one script per action, as a template
 *   SKILL.md         optional: how to use the app, in the skill format,
 *                    shown to the model only on a turn about the app
 *
 * It is NOT a tool per app, and not an MCP server per app. A model this
 * size picks badly past a handful of tools (CLAUDE.md, the 16-tool
 * ceiling), so a pack adds no tool at all: its readings join the closed
 * list `mac_recipe` already chooses from, and its changes are step kinds
 * of `propose_plan`. The model names an action and fills in a few flat
 * values; it never writes the script.
 *
 * Three rules, each one something this codebase already learned.
 *
 *   The harness writes the script. An action's script is the pack's own
 *   file with the arguments put in by `compileAction`: text is quoted
 *   here, a date is built from numbers here (reminders.ts: a date string
 *   is another day on another Mac). Nothing the model wrote is ever script
 *   text.
 *
 *   A pack declares; it does not judge. Anything that is a reading of
 *   words (which message asks for a reminder, what "friday at 10" means)
 *   or arithmetic on a result (which reminders are today's) stays in the
 *   harness, in the two closed tables below. A pack names an entry; it
 *   cannot bring its own.
 *
 *   A change is proposed, never run. A "changes" action compiles to one
 *   step of a plan, and a plan runs only when a person approves it. What
 *   the sheet shows is the compiled text, with the date written out.
 *
 * Only the packs that ship with Enio are loaded. A pack somebody else
 * wrote is a script that runs as the person, and "reads" on its manifest
 * is a claim, not a fact: the shipped ones need no flag because they were
 * read and tested here. The rule a custom pack would be held to is the
 * saved-script rule (nothing of it runs unasked until the person has run
 * it and marked it safe) and it is not built, so the door is not open
 * (DECISIONS.md, "App packs").
 */

export type ArgType = "text" | "date" | "number";

export interface PackArg {
  /** The tag in the script and in the two sentences: lowercase letters. */
  name: string;
  type: ArgType;
  /** The key on a plan step the model writes it under. */
  key: string;
  optional: boolean;
  /** For the model: what goes here, in the step's schema. */
  description: string;
  /** A reading of the same pack whose result, one name a line, is the
   *  closed list this text must be one of. Null: the text is free. */
  from: string | null;
}

export type ArgValue = string | number | When | null;
export type ArgValues = Record<string, ArgValue>;

export interface PackAction {
  /** Unique across packs. For a reading it is the recipe's name; for a
   *  change it is what a plan made from it is called (`source`). */
  name: string;
  does: "reads" | "changes";
  /** For the model: the line it chooses by. */
  summary: string;
  /** For the person: what Enio can do, as the This computer page says it. */
  can: string;
  /** How this was seen to work, or null when it never was. The page says
   *  "not yet checked" for null: a `can` is worded for what was measured. */
  checked: string | null;
  kind: "applescript";
  file: string;
  /** The script template, as it is in the file. */
  script: string;
  /** Reads: the harness's shaping of what the script returned. */
  shape: ShapeName | null;
  /** Reads: said above the result, for the model that answers from it. */
  note: string | null;
  /** Changes: what one of these is called, in a refusal ("reminder"). */
  noun: string | null;
  /** Changes: the first is the step's own key and must be text. */
  args: PackArg[];
  /** Changes: a step as the model should write it, shown in the schema. */
  example: Record<string, string> | null;
  /** Changes: the plan's one sentence, and the step's, as templates. */
  plan: string | null;
  step: string | null;
  /** Changes: the harness grammar that reads a whole message as this. */
  grammar: GrammarName | null;
  /** Changes: lead-ins the model writes into the text that are not part
   *  of it ("remind me to"). Literal, never patterns. */
  drops: string[];
}

export interface Pack {
  id: string;
  name: string;
  /** The row of the This computer page this app is a home for. */
  job: JobId;
  /** How the app is found: bundles on macOS, commands on Linux. A pack
   *  with no entry for a platform is not offered there. */
  app: { macos?: string[]; linux?: string[] };
  /** What the system itself will ask the first time, in a sentence. */
  asks: string | null;
  dir: string;
  origin: "builtin";
  actions: PackAction[];
  /** The body of the pack's SKILL.md: how to use the app, for the model. */
  guide: string | null;
  /** The words that say a message is about this app. Whole words, as
   *  written; what puts the guide in front of the model for that turn. */
  words: string[];
}

export interface PackProblem {
  path: string;
  reason: string;
}

/* ───────────────────────────────────────────── the harness's two tables ── */

/**
 * Shapes: what a reading's raw result is made into before the model sees
 * it. Each is arithmetic the model does wrong, so each is code and a pack
 * can only name one.
 *
 *   due-by-day   rows of `YYYY-MM-DD HH:MM<tab>name`, `-<tab>name` for no
 *                date, `?<tab>name` when dates could not be read; returned
 *                under headings by day (reminders.ts, remindersByDay)
 */
const SHAPES = {
  "due-by-day": remindersByDay,
} satisfies Record<string, (raw: string, now: Date) => string>;
export type ShapeName = keyof typeof SHAPES;
export const shapeOf = (name: ShapeName): ((raw: string, now: Date) => string) => SHAPES[name];

/**
 * Grammars: a whole message read as one action, with no model round. Each
 * says which arguments it gives, and a pack's action must declare exactly
 * those: a grammar that fills "date" for an action with no date would be
 * a value that silently goes nowhere.
 */
const GRAMMARS = {
  reminder: {
    gives: { title: "text", date: "date", list: "text" } as Record<string, ArgType>,
    read: (text: string, now: Date): ArgValues | null => {
      const ask = reminderRequest(text, now);
      return ask ? { title: ask.title, date: ask.when, list: ask.list } : null;
    },
  },
} satisfies Record<string, { gives: Record<string, ArgType>; read: (text: string, now: Date) => ArgValues | null }>;
export type GrammarName = keyof typeof GRAMMARS;

/** The keys a plan step already has. A pack's argument may not take one. */
export const CORE_STEP_KEYS = ["summary", "app", "open", "click", "menu", "type_text", "press", "script", "shell", "python", "alarm"];

const JOBS: JobId[] = ["notes", "calendar", "todos", "mail", "contacts", "files", "browser", "editor", "screen", "shortcuts"];

/* ────────────────────────────────────────────────────────── templates ── */

/**
 * The template language, all of it:
 *
 *   {{name}}                 the argument, as a literal
 *   {{#name}} … {{/name}}    kept when the argument was given
 *   {{^name}} … {{/name}}    kept when it was not
 *   {{#date.timed}} …        for a date: kept when a time was said
 *   {{#date.allday}} …       for a date: kept when only a day was said
 *
 * Sections do not nest. A literal is written for where it is going: in a
 * script, text is an AppleScript string in its quotes and a date is the
 * name of a variable the harness has set above the script; in a sentence
 * for a person, text is itself and a date is said ("Sun 29 Nov at 17:00").
 *
 * Small on purpose. The alternative was handing the script its arguments
 * as variables and letting it branch, which needs no template at all, but
 * then the approval sheet shows every branch and the person reads three
 * ways a reminder could be made to approve the one that will be. With
 * sections, what is on the sheet is only what runs.
 */
const TAG = /\{\{([#^/]?)([a-z][a-z0-9]*)(?:\.(timed|allday))?\}\}/g;

function tagProblem(template: string, args: PackArg[], where: string): string | null {
  let open: string | null = null;
  for (const m of template.matchAll(TAG)) {
    const [whole, sigil, name, part] = m;
    const arg = args.find((a) => a.name === name);
    if (!arg) return `${where}: ${whole} names no argument of this action (a list inside a list is written { {a} })`;
    if (part && arg.type !== "date") return `${where}: ${whole} is for a date, and "${name}" is ${arg.type}`;
    const label = part ? `${name}.${part}` : name!;
    if (sigil === "#" || sigil === "^") {
      if (open) return `${where}: ${whole} opens inside {{#${open}}}; sections do not nest`;
      open = label;
    } else if (sigil === "/") {
      if (open !== label) return `${where}: ${whole} closes a section that is not open`;
      open = null;
    } else {
      if (part) return `${where}: ${whole} is only for a section, as {{#${label}}}`;
    }
  }
  return open ? `${where}: {{#${open}}} is never closed` : null;
}

const quoted = (text: string): string => `"${text.replace(/[\r\n]+/g, " ").replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const isWhen = (v: ArgValue | undefined): v is When => typeof v === "object" && v !== null && v.at instanceof Date;
const variable = (name: string): string => `the${name[0]!.toUpperCase()}${name.slice(1)}`;

function given(values: ArgValues, name: string, part: string | undefined): boolean {
  const v = values[name];
  if (v === null || v === undefined || v === "") return false;
  if (!part) return true;
  return isWhen(v) && (part === "allday" ? v.allDay : !v.allDay);
}

function render(template: string, values: ArgValues, as: "script" | "words"): string {
  let out = "";
  let at = 0;
  let keep = true;
  for (const m of template.matchAll(TAG)) {
    if (keep) out += template.slice(at, m.index);
    at = m.index + m[0].length;
    const [, sigil, name, part] = m;
    if (sigil === "#" || sigil === "^") keep = given(values, name!, part) === (sigil === "#");
    else if (sigil === "/") keep = true;
    else if (keep) {
      const v = values[name!];
      if (as === "words") out += isWhen(v) ? sayWhen(v) : v === null || v === undefined ? "" : String(v);
      else if (isWhen(v)) out += variable(name!);
      else if (typeof v === "number") out += String(Math.trunc(v));
      else if (typeof v === "string") out += quoted(v);
      else out += "missing value";
    }
  }
  return out + (keep ? template.slice(at) : "");
}

/**
 * The lines that set a date, above the script that uses it.
 *
 * From numbers, never from a date string: `date "…"` is read in the
 * machine's own format, and the same text is the 3rd of December on one
 * Mac and the 12th of March on another. The day is set to the 1st before
 * the month so that no step passes through a date that does not exist
 * (the 31st, then a month with thirty days). A day with no time said is
 * its midnight.
 */
function setDate(name: string, when: When): string[] {
  const d = when.at;
  const v = variable(name);
  return [
    `set ${v} to (current date)`,
    `set day of ${v} to 1`,
    `set year of ${v} to ${d.getFullYear()}`,
    `set month of ${v} to ${d.getMonth() + 1}`,
    `set day of ${v} to ${d.getDate()}`,
    `set time of ${v} to ${when.allDay ? 0 : d.getHours() * 3600 + d.getMinutes() * 60}`,
  ];
}

/** An action and its values, as the one plan step that does it. */
export function compileAction(action: PackAction, values: ArgValues): { summary: string; script: string; kind: "applescript" } {
  const dates = action.args.filter((a) => a.type === "date" && isWhen(values[a.name])).flatMap((a) => setDate(a.name, values[a.name] as When));
  return {
    summary: render(action.step ?? action.summary, values, "words"),
    script: [...dates, render(action.script, values, "script")].join("\n"),
    kind: action.kind,
  };
}

/** The plan a change is proposed as: its sentence and its one step. */
export function planFor(action: PackAction, values: ArgValues): { summary: string; steps: Array<{ summary: string; script: string; kind: "applescript" }> } {
  return { summary: render(action.plan ?? action.summary, values, "words"), steps: [compileAction(action, values)] };
}

/* ─────────────────────────────────────────── a step the model wrote ── */

const REPEATS = /\b(?:every|each|daily|weekly|monthly|yearly|weekdays?|hourly)\b/i;

function withoutLead(text: string, drops: string[]): string {
  const lower = text.toLowerCase();
  for (const lead of [...drops].sort((a, b) => b.length - a.length)) {
    if (!lower.startsWith(lead.toLowerCase())) continue;
    const rest = text.slice(lead.length);
    // The whole lead-in, not the start of a longer word ("reminders are…").
    if (rest && !/^[\s:,–—-]/.test(rest) && !/[:,]$/.test(lead)) continue;
    return rest.replace(/^[\s:,–—-]+/, "");
  }
  return text;
}

/**
 * The values of a step the model wrote for this action, or why not.
 *
 * The time is read by the harness's own grammar wherever the model put
 * it: at this size it writes "Call Tom tomorrow at 9am" into the text as
 * often as it fills the date's own key. A time that cannot be read is
 * refused, never guessed, and so is one that repeats: "every Monday"
 * read as one Monday would look set and happen once.
 *
 * The refusals are written for the model that reads them next, and say
 * what to do instead.
 */
export function readStep(
  action: PackAction,
  step: Record<string, unknown>,
  stepSummary: string,
  now: Date,
): { ok: true; values: ArgValues } | { ok: false; reason: string } {
  const first = action.args[0]!;
  const noun = action.noun ?? action.name;
  const what = withoutLead(String(step[first.key] ?? "").trim(), action.drops);
  const values: ArgValues = {};
  const empty = { ok: false as const, reason: `Cannot propose "${stepSummary}": the ${noun} has no text. Write it under "${first.key}".` };
  if (!what) return empty;
  let text = what;

  const date = action.args.find((a) => a.type === "date");
  if (date) {
    const said = typeof step[date.key] === "string" ? (step[date.key] as string).trim() : "";
    const read = readWhen(said || what, now);
    const unread = !read || (said ? !read.when || Boolean(read.rest.trim()) : !read.rest.trim());
    if (REPEATS.test(`${said} ${what}`)) {
      return {
        ok: false,
        reason:
          `Cannot propose "${stepSummary}": a repeating ${noun} cannot be made from here, only a single one. ` +
          `Tell the user that in one sentence, and offer to set it once for the next time. Do not call another tool.`,
      };
    }
    if (unread || (!date.optional && !read.when)) {
      return {
        ok: false,
        reason:
          `Cannot propose "${stepSummary}": the ${noun}'s time could not be read${said ? ` ("${said}")` : ""}. ` +
          `Write "${date.key}" like "today 5pm", "tomorrow 9am" or "friday 10:00"${date.optional ? ", or leave it out for no date" : ""}.`,
      };
    }
    text = said ? what : read.rest;
    values[date.name] = read.when;
  }

  const title = text.trim().replace(/[\s,;:.!]+$/, "").slice(0, 160);
  if (!title) return empty;
  values[first.name] = title.charAt(0).toUpperCase() + title.slice(1);

  for (const arg of action.args.slice(1)) {
    if (arg === date) continue;
    const raw = step[arg.key];
    if (arg.type === "number") values[arg.name] = Number.isFinite(Number(raw)) && raw !== null && raw !== "" && raw !== undefined ? Math.trunc(Number(raw)) : null;
    else values[arg.name] = typeof raw === "string" && raw.trim() ? raw.trim() : null;
    if (values[arg.name] === null && !arg.optional) {
      return { ok: false, reason: `Cannot propose "${stepSummary}": the ${noun} needs "${arg.key}".` };
    }
  }
  return { ok: true, values };
}

/* ───────────────────────────────────── a name held to the app's list ── */

/** What two spellings of one name share: case, spacing, the quotes a model
 *  puts round a name, and the closing punctuation `readStep` takes off. */
const nameKey = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .replace(/[\s,;:.!]+$/, "");

/**
 * Which of the names is the one that was written, or none.
 *
 * The same name or nothing: this ends in a button that runs something, and
 * a near match is how "turn off dark mode" was offered the script for
 * turning it on (CLAUDE.md). Two names that differ only in what `nameKey`
 * takes out ("Go" and "Go!") are two, and the one written to the letter
 * is the one meant; written as neither, it is not chosen for the person.
 */
export function oneOf(written: string, names: string[]): string | null {
  const exact = names.find((n) => n === written.trim());
  if (exact) return exact;
  const key = nameKey(written);
  const same = names.filter((n) => nameKey(n) === key);
  return key && same.length === 1 ? same[0]! : null;
}

/** As many names as a refusal lists. Past it the model is not reading a
 *  list any more, it is skimming one. */
const NAMES_SHOWN = 40;

/**
 * A step's values with every listed argument made one of its list, or why
 * not.
 *
 * An argument that says `from` is a name of something the app already
 * has, and the model does not get to compose that: it writes its guess,
 * the harness reads the app's own list (the pack's reading, run here and
 * now), and what goes into the script is the name as the app gave it. A
 * guess that is none of them is refused with the names to copy from,
 * which is the same move as a click copied from `window_controls`.
 *
 * A list that cannot be read is a refusal too, never the guess let
 * through: the run needs the same access the reading does, so a plan
 * proposed past a refused reading is a card that fails when it is
 * approved. The reading is what first asks macOS for that access, while
 * the person is still there to answer.
 *
 * `read` runs a reading's script and gives its raw rows. Passed in, so
 * that nothing here drives an app and a test can stand in for one.
 */
export async function heldToLists(
  pack: Pack,
  action: PackAction,
  values: ArgValues,
  stepSummary: string,
  read: (script: string) => Promise<{ ok: true; rows: string } | { ok: false; why: string }>,
): Promise<{ ok: true; values: ArgValues } | { ok: false; reason: string }> {
  const out: ArgValues = { ...values };
  const noun = action.noun ?? action.name;
  for (const arg of action.args) {
    if (!arg.from) continue;
    const written = out[arg.name];
    if (typeof written !== "string" || !written.trim()) continue;
    const reading = pack.actions.find((a) => a.name === arg.from)!;
    const got = await read(reading.script);
    const end = "Tell the user that in one sentence. Do not call another tool.";
    if (!got.ok) {
      return { ok: false, reason: `Cannot propose "${stepSummary}": the ${noun}s in ${pack.name} could not be read, so nothing was proposed. ${got.why} ${end}` };
    }
    const names = [...new Set(got.rows.split("\n").map((n) => n.trim()).filter(Boolean))];
    if (names.length === 0) {
      return { ok: false, reason: `Cannot propose "${stepSummary}": there are no ${noun}s in ${pack.name} on this computer. ${end}` };
    }
    const name = oneOf(written, names);
    if (!name) {
      // The ones that share a word with the guess first: with sixty
      // shortcuts the one meant is otherwise past where the list stops.
      const words = nameKey(written).split(" ").filter((w) => w.length > 2);
      const near = (n: string) => words.some((w) => nameKey(n).split(" ").includes(w));
      const shown = [...names.filter(near), ...names.filter((n) => !near(n))].slice(0, NAMES_SHOWN);
      const more = names.length - shown.length;
      return {
        ok: false,
        reason:
          `Cannot propose "${stepSummary}": there is no ${noun} called "${written}" in ${pack.name}. ` +
          `The ${noun}s there are:\n${shown.map((n) => `- ${n}`).join("\n")}\n${more > 0 ? `(and ${more} more)\n` : ""}` +
          `If the user meant one of these, write the step again with "${arg.key}" copied from this list exactly. ` +
          `If not, tell the user in one sentence that there is no ${noun} by that name. Do not write a script or click through the app instead.`,
      };
    }
    out[arg.name] = name;
  }
  return { ok: true, values: out };
}

/* ───────────────────────────────────────────────────────────── loading ── */

/** Read from the checkout, like the skills that ship with Enio: updating
 *  Enio updates them. Overridable so a test can isolate it by name. */
export const builtinPacksDir = (): string => process.env.ENIO_BUILTIN_PACKS ?? join(projectRoot, "packs");

/** Every text a pack puts in front of the model is capped where it is
 *  loaded, sized for the smallest context there is. Over the cap the pack
 *  is refused, never cut short: a cut sentence is a different sentence. */
const CAP = { actions: 6, args: 4, summary: 120, can: 160, note: 400, description: 220, sentence: 200, script: 16_000, guide: 700, words: 8 };

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function parseAction(raw: Record<string, unknown>, dir: string): PackAction {
  const name = str(raw.name);
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(name)) throw new Error(`action name "${name}": lowercase letters, digits and underscores`);
  const where = `action ${name}`;
  const does = raw.does;
  if (does !== "reads" && does !== "changes") throw new Error(`${where}: "does" is "reads" or "changes"`);

  const summary = str(raw.summary);
  const can = str(raw.can);
  if (!summary || summary.length > CAP.summary) throw new Error(`${where}: "summary" is needed, up to ${CAP.summary} characters`);
  if (!can || can.length > CAP.can) throw new Error(`${where}: "can" is needed, up to ${CAP.can} characters`);

  const file = str(raw.script);
  // A file of this pack and nothing else: no separators, so no way out of the folder.
  if (!/^[a-z0-9][a-z0-9_-]{0,39}\.applescript$/.test(file)) throw new Error(`${where}: "script" names an .applescript file in the pack's folder`);
  const path = join(dir, file);
  if (!existsSync(path)) throw new Error(`${where}: no such file ${file}`);
  const script = readFileSync(path, "utf8").replace(/\r\n/g, "\n").replace(/\n+$/, "");
  if (!script.trim() || script.length > CAP.script) throw new Error(`${where}: ${file} is empty or over ${CAP.script} characters`);

  const args: PackArg[] = [];
  for (const a of Array.isArray(raw.args) ? (raw.args as Array<Record<string, unknown>>) : []) {
    const argName = str(a?.name);
    const type = a?.type;
    if (!/^[a-z][a-z0-9]{0,19}$/.test(argName)) throw new Error(`${where}: argument name "${argName}": lowercase letters and digits`);
    if (type !== "text" && type !== "date" && type !== "number") throw new Error(`${where}: argument ${argName}: "type" is text, date or number`);
    const key = str(a.key) || argName;
    if (!/^[a-z][a-z0-9_]{0,23}$/.test(key)) throw new Error(`${where}: argument ${argName}: key "${key}"`);
    if (CORE_STEP_KEYS.includes(key)) throw new Error(`${where}: argument ${argName}: a plan step already has a "${key}"`);
    const description = str(a.description);
    if (!description || description.length > CAP.description) throw new Error(`${where}: argument ${argName}: "description" is needed, up to ${CAP.description} characters`);
    if (args.some((x) => x.name === argName || x.key === key)) throw new Error(`${where}: argument ${argName} is there twice`);
    const from = a.from === undefined ? null : str(a.from);
    if (from !== null && (type !== "text" || !/^[a-z][a-z0-9_]{1,39}$/.test(from))) throw new Error(`${where}: argument ${argName}: "from" names a reading of this pack, and only text can be held to one`);
    args.push({ name: argName, type, key, optional: a.optional === true, description, from });
  }
  if (args.length > CAP.args) throw new Error(`${where}: at most ${CAP.args} arguments`);
  if (args.filter((a) => a.type === "date").length > 1) throw new Error(`${where}: one date at most`);

  const action: PackAction = {
    name,
    does,
    summary,
    can,
    checked: str(raw.checked) || null,
    kind: "applescript",
    file,
    script,
    shape: null,
    note: null,
    noun: null,
    args,
    example: null,
    plan: null,
    step: null,
    grammar: null,
    drops: [],
  };

  if (does === "reads") {
    // A reading takes nothing from the model yet: every one that exists
    // is a fixed script, and an argument is a way in.
    if (args.length > 0) throw new Error(`${where}: a reading takes no arguments`);
    if (raw.shape !== undefined) {
      if (typeof raw.shape !== "string" || !(raw.shape in SHAPES)) throw new Error(`${where}: shape is one of ${Object.keys(SHAPES).join(", ")}`);
      action.shape = raw.shape as ShapeName;
    }
    action.note = str(raw.note) || null;
    if (action.note && action.note.length > CAP.note) throw new Error(`${where}: "note" is up to ${CAP.note} characters`);
  } else {
    if (args.length === 0 || args[0]!.type !== "text" || args[0]!.optional) throw new Error(`${where}: a change needs a first argument that is text and not optional`);
    action.noun = str(raw.noun) || null;
    if (!action.noun || !/^[a-z][a-z ]{1,23}$/.test(action.noun)) throw new Error(`${where}: "noun" says what one of these is called, in lowercase`);
    action.plan = str(raw.plan);
    action.step = str(raw.step);
    for (const [label, sentence] of [["plan", action.plan], ["step", action.step]] as const) {
      if (!sentence || sentence.length > CAP.sentence) throw new Error(`${where}: "${label}" is needed, up to ${CAP.sentence} characters`);
      const bad = tagProblem(sentence, args, `${where}, "${label}"`);
      if (bad) throw new Error(bad);
    }
    const example = raw.example as Record<string, unknown> | undefined;
    if (!example || typeof example !== "object" || typeof example.summary !== "string" || typeof example[args[0]!.key] !== "string") {
      throw new Error(`${where}: "example" is a step as the model should write it, with "summary" and "${args[0]!.key}"`);
    }
    for (const [k, v] of Object.entries(example)) {
      if (typeof v !== "string" || (k !== "summary" && !args.some((a) => a.key === k))) throw new Error(`${where}: example key "${k}" is not one of this action's`);
    }
    action.example = example as Record<string, string>;
    if (raw.grammar !== undefined) {
      if (typeof raw.grammar !== "string" || !(raw.grammar in GRAMMARS)) throw new Error(`${where}: grammar is one of ${Object.keys(GRAMMARS).join(", ")}`);
      const gives = GRAMMARS[raw.grammar as GrammarName].gives;
      const declared = Object.fromEntries(args.map((a) => [a.name, a.type]));
      if (JSON.stringify(Object.entries(gives).sort()) !== JSON.stringify(Object.entries(declared).sort())) {
        throw new Error(`${where}: the ${raw.grammar} grammar gives ${Object.entries(gives).map(([n, t]) => `${n} (${t})`).join(", ")}, and the action must declare exactly those`);
      }
      // The grammar's plan is proposed with no model round and no
      // reading run first, so a name it read would go unchecked.
      if (args.some((a) => a.from)) throw new Error(`${where}: an action read by a grammar cannot hold an argument to a list ("from")`);
      action.grammar = raw.grammar as GrammarName;
    }
    action.drops = Array.isArray(raw.drops) ? raw.drops.map(str).filter(Boolean).slice(0, 12) : [];
  }

  const bad = tagProblem(script, args, `${where}, ${file}`);
  if (bad) throw new Error(bad);
  return action;
}

export function parsePack(dir: string, folder: string): Pack {
  const raw = JSON.parse(readFileSync(join(dir, "pack.json"), "utf8")) as Record<string, unknown>;
  if (raw.pack !== 1) throw new Error(`"pack": 1 is the only format there is`);
  const id = str(raw.id);
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(id)) throw new Error(`id "${id}": lowercase letters, digits and hyphens`);
  if (id !== folder) throw new Error(`id "${id}" is not its folder's name, "${folder}"`);
  const name = str(raw.name);
  if (!name || name.length > 40) throw new Error(`"name" is needed, up to 40 characters`);
  if (!JOBS.includes(raw.job as JobId)) throw new Error(`"job" is one of ${JOBS.join(", ")}`);

  const app: Pack["app"] = {};
  const found = (raw.app ?? {}) as Record<string, unknown>;
  for (const platform of ["macos", "linux"] as const) {
    const names = found[platform];
    if (names === undefined) continue;
    if (!Array.isArray(names) || names.length === 0 || names.some((n) => typeof n !== "string" || !/^[\w .+-]{1,60}$/.test(n))) {
      throw new Error(`"app.${platform}" is a list of ${platform === "macos" ? "bundle names, like Reminders.app" : "commands"}`);
    }
    app[platform] = names as string[];
  }
  if (!app.macos && !app.linux) throw new Error(`"app" says how the app is found, on macos or linux`);
  // Every script a pack can hold is AppleScript, so every pack is a Mac's.
  if (!app.macos) throw new Error(`a pack's scripts are AppleScript, so "app.macos" is needed`);

  const list = Array.isArray(raw.actions) ? (raw.actions as Array<Record<string, unknown>>) : [];
  if (list.length === 0 || list.length > CAP.actions) throw new Error(`between one and ${CAP.actions} actions`);
  const actions = list.map((a) => parseAction(a ?? {}, dir));
  const keys = actions.flatMap((a) => a.args.map((x) => x.key));
  const twice = keys.find((k, i) => keys.indexOf(k) !== i);
  if (twice) throw new Error(`the step key "${twice}" is used by two actions`);
  for (const action of actions) {
    for (const arg of action.args) {
      if (!arg.from) continue;
      const reading = actions.find((a) => a.name === arg.from);
      // Unshaped: a shape rewrites the rows for a model to read, and the
      // list is the rows as the app gave them.
      if (!reading || reading.does !== "reads" || reading.shape) {
        throw new Error(`action ${action.name}: argument ${arg.name}: "from" is "${arg.from}", which is not a reading of this pack that returns one name a line`);
      }
    }
  }

  const asks = str(raw.asks) || null;
  if (asks && asks.length > CAP.sentence) throw new Error(`"asks" is up to ${CAP.sentence} characters`);
  const words = Array.isArray(raw.words) ? raw.words.map(str) : [];
  if (words.length > CAP.words || words.some((w) => !/^[a-z][a-z ]{1,23}$/.test(w))) throw new Error(`"words" is up to ${CAP.words} lowercase words or short phrases`);
  let guide: string | null = null;
  const skill = join(dir, "SKILL.md");
  if (existsSync(skill)) {
    // The skill format, so what is written for a pack reads like any
    // other skill. Its name is the pack's: one app, one guide.
    const parsed = parseSkill(readFileSync(skill, "utf8"), dir, id);
    if (parsed.name !== id) throw new Error(`SKILL.md is named "${parsed.name}"; a pack's skill has the pack's id, "${id}"`);
    if (!parsed.body || parsed.body.length > CAP.guide) throw new Error(`SKILL.md's text is needed, up to ${CAP.guide} characters: it is in the prompt whole`);
    if (words.length === 0) throw new Error(`a pack with a SKILL.md needs "words": what in a message says it is about this app`);
    guide = parsed.body;
  }
  return { id, name, job: raw.job as JobId, app, asks, dir, origin: "builtin", actions, guide, words };
}

/**
 * Loaded fresh on each call, like skills: a pack edited in the checkout is
 * the pack on the next message. One broken pack is a problem with a
 * reason and does not take the others with it.
 */
export function loadPacks(): { packs: Pack[]; problems: PackProblem[] } {
  const root = builtinPacksDir();
  const packs: Pack[] = [];
  const problems: PackProblem[] = [];
  if (!existsSync(root)) return { packs, problems };
  let folders: string[];
  try {
    folders = readdirSync(root).sort();
  } catch (err) {
    return { packs, problems: [{ path: root, reason: (err as Error).message }] };
  }
  for (const folder of folders) {
    const dir = join(root, folder);
    try {
      if (!statSync(dir).isDirectory()) continue;
      if (!existsSync(join(dir, "pack.json"))) {
        problems.push({ path: dir, reason: "no pack.json" });
        continue;
      }
      const pack = parsePack(dir, folder);
      // A name is how an action is chosen and how its plans are known:
      // the second pack to use one is the one refused.
      const taken = pack.actions.find((a) => packs.some((p) => p.actions.some((b) => b.name === a.name)));
      const keyTaken = pack.actions.flatMap((a) => a.args).find((x) => packs.some((p) => p.actions.some((b) => b.args.some((y) => y.key === x.key))));
      if (taken) problems.push({ path: dir, reason: `another pack already has an action named ${taken.name}` });
      else if (keyTaken) problems.push({ path: dir, reason: `another pack already uses the step key "${keyTaken.key}"` });
      else packs.push(pack);
    } catch (err) {
      problems.push({ path: dir, reason: (err as Error).message });
    }
  }
  return { packs, problems };
}

/* ────────────────────────────────────────────────────── the connection ── */

/**
 * Whether Enio may use an app at all: the pack's switch.
 *
 * Kept as the list of packs turned OFF. A shipped pack is on until the
 * person says otherwise, because each one replaces something Enio already
 * did with no switch, and an update that quietly stopped reading
 * reminders would be the wrong surprise. macOS asks for its own consent
 * the first time an app is used, whatever this says; this is the
 * person's standing answer, and off means withheld everywhere: no
 * reading in the list, no step kind, no grammar.
 *
 * Machine-wide, beside desktop control: it is a fact about this computer.
 */
const STATE_FILE = "packs.json";

export function packsOff(): Set<string> {
  try {
    const raw = JSON.parse(readFileSync(join(config.machineStateDir, STATE_FILE), "utf8")) as { off?: unknown };
    return new Set(Array.isArray(raw.off) ? raw.off.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export function setPackOn(id: string, on: boolean): boolean {
  if (!loadPacks().packs.some((p) => p.id === id)) return false;
  const off = packsOff();
  if (on) off.delete(id);
  else off.add(id);
  writeFileSync(join(config.machineStateDir, STATE_FILE), JSON.stringify({ off: [...off].sort() }, null, 2) + "\n");
  return true;
}

const platformKey = (): "macos" | "linux" | null => (process.platform === "darwin" ? "macos" : process.platform === "linux" ? "linux" : null);

/** The packs Enio uses: for this kind of computer, and not turned off. */
export function packsInUse(): Pack[] {
  const here = platformKey();
  if (here !== "macos") return [];
  const off = packsOff();
  return loadPacks().packs.filter((p) => p.app.macos && !off.has(p.id));
}

export const packReadings = (): Array<{ pack: Pack; action: PackAction }> =>
  packsInUse().flatMap((pack) => pack.actions.filter((a) => a.does === "reads").map((action) => ({ pack, action })));

export const packChanges = (): Array<{ pack: Pack; action: PackAction }> =>
  packsInUse().flatMap((pack) => pack.actions.filter((a) => a.does === "changes").map((action) => ({ pack, action })));

/** The pack an action belongs to when that pack is turned off, for the
 *  one sentence that says so instead of "no such recipe". */
export function turnedOff(actionName: string): Pack | null {
  const off = packsOff();
  return loadPacks().packs.find((p) => off.has(p.id) && p.actions.some((a) => a.name === actionName)) ?? null;
}

/** The pack a step was written for, when that pack is turned off. */
export function stepForPackTurnedOff(step: Record<string, unknown> | null | undefined): Pack | null {
  if (!step) return null;
  const off = packsOff();
  return (
    loadPacks().packs.find(
      (p) => off.has(p.id) && p.actions.some((a) => a.does === "changes" && typeof step[a.args[0]!.key] === "string" && String(step[a.args[0]!.key]).trim()),
    ) ?? null
  );
}

/**
 * A whole message read as a change one of the packs can make, by the
 * harness's grammar and with no model round. The first grammar that reads
 * it wins; none reading it is the usual case, and the turn goes on.
 */
export function packRequest(text: string, now: Date): { pack: Pack; action: PackAction; values: ArgValues } | null {
  for (const { pack, action } of packChanges()) {
    if (!action.grammar) continue;
    const values = GRAMMARS[action.grammar].read(text, now);
    if (values) return { pack, action, values };
  }
  return null;
}

/**
 * How to use the apps a message is about, for the agent that holds the
 * tools to: each such pack's guide, whole.
 *
 * The harness decides a guide is wanted, by the pack's own words in the
 * message, and puts it in the role for that turn. It is not a line in
 * the skill catalogue for the model to choose and then fetch: that is a
 * judgement and a round trip, and a turn about reminders is one this can
 * simply recognise. On every other turn a pack costs the prompt nothing.
 *
 * A guide says what the tools' descriptions cannot, which is the limits.
 * One that showed how to call a tool got its example back as the whole
 * call (CLAUDE.md, "A guide that showed the call").
 */
export function packGuide(message: string, held: string[]): string {
  if (!held.includes("mac_recipe") && !held.includes("propose_plan")) return "";
  const said = message.toLowerCase();
  return packsInUse()
    .filter((p) => p.guide && p.words.some((w) => new RegExp(`(?:^|[^\\p{L}])${w.replace(/ /g, "\\s+")}(?:$|[^\\p{L}])`, "u").test(said)))
    .map((p) => p.guide!)
    .join("\n\n");
}

/* ────────────────────────────────────────────────────── for the person ── */

export interface PackStatus {
  id: string;
  name: string;
  job: JobId;
  app: Pack["app"];
  on: boolean;
  asks: string | null;
  actions: Array<{ name: string; does: "reads" | "changes"; can: string; checked: string | null }>;
}

export function packStatus(): { packs: PackStatus[]; problems: PackProblem[] } {
  const { packs, problems } = loadPacks();
  const off = packsOff();
  return {
    packs: packs.map((p) => ({
      id: p.id,
      name: p.name,
      job: p.job,
      app: p.app,
      on: !off.has(p.id),
      asks: p.asks,
      actions: p.actions.map((a) => ({ name: a.name, does: a.does, can: a.can, checked: a.checked })),
    })),
    problems,
  };
}

export function describePacks(status: { packs: PackStatus[]; problems: PackProblem[] }): string {
  const lines: string[] = [];
  for (const p of status.packs) {
    lines.push(`${p.name} (${p.id}): ${p.on ? "on" : "off"}`);
    for (const a of p.actions) lines.push(`  ${a.does === "reads" ? "reads  " : "changes"}  ${a.can}${a.checked ? "" : " (not yet checked to work)"}`);
    if (p.asks) lines.push(`  ${p.asks}`);
  }
  if (status.packs.length === 0) lines.push("No app packs are installed.");
  for (const bad of status.problems) lines.push(`Not loaded: ${bad.path}: ${bad.reason}`);
  return lines.join("\n");
}
