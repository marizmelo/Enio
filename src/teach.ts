import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { placeOwnFile } from "./assets.js";
import { config } from "./config.js";
import { getDb } from "./memory/db.js";
import { allSpecialists, toolsFor } from "./specialists.js";
import type { Registry } from "./tools/index.js";
import type { ToolDef } from "./types.js";

/**
 * "Teach": a reply the person was not satisfied with, put to a bigger model.
 *
 * Two questions are asked of one answer. What should the reply have been,
 * so that it can be kept as an example. And whose fault it was: the model's,
 * which had what it needed and did not use it, or Enio's, which gave the
 * turn too little. The second is not the bigger model's opinion of Enio. It
 * is read off what that model would have DONE with the same instructions
 * and tools: a tool this agent holds, a tool another agent holds, a tool
 * nobody holds, or nothing because something was missing.
 *
 * Nothing here sends anything. This module writes a file and reads an
 * answer; the file leaves by the hand-off a person presses (handoffs.ts),
 * which is the one way their own conversation reaches a cloud model. So
 * there is no model call in this file, no provider, and no key, and a test
 * holds that there never is.
 *
 * The file is written by the harness from the trace, not composed by a
 * model as the ask-bigger-model hand-off is: what the turn was given has to
 * be what it was given, and a model asked to retell its own instructions
 * rewords them.
 */

/** The name a teach file has. It starts as every hand-off does, so the
 *  window's Send button finds it, and carries the turn it is about, so the
 *  answer is read against that turn and not one a caller names. */
export const TEACH_FILE = /(^|\/)handoff-teach-t(\d+)(?:-[^/]*)?\.md$/i;

export class TeachRefused extends Error {}

export interface TeachStep {
  kind: string;
  name: string | null;
  args: string | null;
  output: string | null;
  content: string | null;
  error: string | null;
}

export interface TeachTurn {
  id: number;
  sessionId: string;
  question: string;
  reply: string;
  agent: string;
  systemPrompt: string;
  model: string;
  steps: TeachStep[];
}

const TURN_COLUMNS = `id, session_id AS sessionId, question, reply, specialist AS agent,
  COALESCE(system_prompt, '') AS systemPrompt, COALESCE(model, '') AS model`;

function withSteps(row: Omit<TeachTurn, "steps"> | undefined): TeachTurn | null {
  if (!row) return null;
  const steps = getDb()
    .prepare(
      `SELECT kind, name, args, output, raw_content AS content, error
       FROM turn_steps WHERE turn_id = ? ORDER BY seq`,
    )
    .all(row.id) as TeachStep[];
  return { ...row, steps };
}

export function turnById(id: number): TeachTurn | null {
  return withSteps(
    getDb().prepare(`SELECT ${TURN_COLUMNS} FROM turns WHERE id = ?`).get(id) as Omit<TeachTurn, "steps"> | undefined,
  );
}

/**
 * The turn behind a reply on screen. The window knows the conversation, the
 * request and the reply's text, not the trace's id. The reply is matched
 * word for word first; what the window shows can differ from what was
 * stored (a line the harness put under it), so the newest turn of that
 * conversation with that request is the fallback, never a turn of another
 * conversation.
 */
export function turnFor(sessionId: string | null, question: string, reply: string): TeachTurn | null {
  const db = getDb();
  const q = question.trim();
  const a = reply.trim();
  if (!q) return null;
  const exact = sessionId
    ? db.prepare(`SELECT ${TURN_COLUMNS} FROM turns WHERE session_id = ? AND question = ? AND reply = ? ORDER BY id DESC LIMIT 1`).get(sessionId, q, a)
    : db.prepare(`SELECT ${TURN_COLUMNS} FROM turns WHERE question = ? AND reply = ? ORDER BY id DESC LIMIT 1`).get(q, a);
  if (exact) return withSteps(exact as Omit<TeachTurn, "steps">);
  if (!sessionId) return null;
  return withSteps(
    db
      .prepare(`SELECT ${TURN_COLUMNS} FROM turns WHERE session_id = ? AND question = ? ORDER BY id DESC LIMIT 1`)
      .get(sessionId, q) as Omit<TeachTurn, "steps"> | undefined,
  );
}

/* ------------------------------------------------------------------ tools */

export interface ToolReach {
  /** The tools the turn's agent holds today. */
  held: ToolDef[];
  /** A tool another agent holds: its name, and that agent's. */
  elsewhere: Record<string, string>;
}

/**
 * What the turn's agent can call, and who holds everything else. Today's
 * registry, because a trace keeps the instructions and not the tool
 * definitions; the file says so. A turn recorded with routing off was shown
 * the whole registry.
 */
export function reachOf(agent: string, registry: Registry): ToolReach {
  const all = allSpecialists();
  const own = all.find((s) => s.name === agent);
  const held = own ? toolsFor(own, registry) : registry.all;
  const mine = new Set(held.map((t) => t.name));
  const elsewhere: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const other of all) {
    if (other.name === agent) continue;
    for (const tool of toolsFor(other, registry)) {
      if (!mine.has(tool.name) && !(tool.name in elsewhere)) elsewhere[tool.name] = other.name;
    }
  }
  return { held, elsewhere };
}

/* ------------------------------------------------------------- the file */

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max)}\n[… ${text.length - max} more characters not shown]`;

/** A fence no line of the text can close. */
function fenced(text: string): string {
  let fence = "~~~~";
  while (text.includes(fence)) fence += "~";
  return `${fence}text\n${text}\n${fence}`;
}

/** Harness steps that say nothing about what the turn did. */
const SILENT_STEPS = new Set(["basis", "mood", "personality", "in_app"]);
const MAX_STEPS = 40;

function stepsText(steps: TeachStep[]): string {
  const lines: string[] = [];
  const shown = steps.filter((s) => !(s.kind === "harness" && SILENT_STEPS.has(s.name ?? "")));
  for (const step of shown.slice(0, MAX_STEPS)) {
    const n = lines.length + 1;
    if (step.kind === "tool") {
      const result = step.error ? `It failed: ${step.error}` : (step.output ?? "").trim() || "(nothing came back)";
      lines.push(`${n}. It called \`${step.name}\` with \`${clip((step.args ?? "{}").trim(), 1200)}\`. What came back:\n\n${fenced(clip(result, 3000))}`);
    } else if (step.kind === "model") {
      const said = (step.content ?? step.output ?? "").trim();
      lines.push(said ? `${n}. It wrote:\n\n${fenced(clip(said, 2000))}` : `${n}. It wrote nothing and called nothing.`);
    } else {
      const out = (step.output ?? "").trim();
      lines.push(`${n}. The program around it did \`${step.name}\`${out ? `:\n\n${fenced(clip(out, 800))}` : "."}`);
    }
  }
  if (shown.length > MAX_STEPS) lines.push(`(${shown.length - MAX_STEPS} later steps are not shown.)`);
  return lines.length ? lines.join("\n\n") : "It called nothing. Its reply below is all it did.";
}

function toolsText(tools: ToolDef[]): string {
  if (tools.length === 0) return "None.";
  return tools
    .map((t) => {
      const props = Object.keys((t.parameters as { properties?: Record<string, unknown> }).properties ?? {});
      return `- \`${t.name}\`${props.length ? ` (${props.join(", ")})` : ""}: ${t.description.replace(/\s+/g, " ").trim()}`;
    })
    .join("\n");
}

/** The five parts the answer is asked for. The reading below looks for these
 *  words and no others, so the two are written from one list. */
export const PARTS = ["ENOUGH", "MISSING", "FIRST", "ANSWER", "LESSON"] as const;

/**
 * The text that leaves, whole. Fixed sentences and the turn as recorded:
 * the person's note, the instructions the turn was served under, the tools,
 * the request, each step, the reply. The instructions hold whatever memory
 * recalled for that turn, which is why this is a file a person reads before
 * anything is sent and not a request made for them.
 */
export function teachText(turn: TeachTurn, tools: ToolDef[], note: string): string {
  const said = note.replace(/\s+/g, " ").trim().slice(0, 1000);
  return [
    "# Handoff: what should have happened here",
    "",
    "A small assistant that runs on a person's own computer answered the request below, and the person was not satisfied with it. Everything the assistant was given is in this file: its instructions, the tools it could call, the request, each thing it did, and its reply.",
    "",
    "Put yourself in its place, with exactly these instructions and these tools and nothing else. You cannot call the tools from where you are, and nothing here asks you to do the task on a machine. Say what you would have done, in the five labelled parts at the end.",
    "",
    "## What the person said was wrong",
    "",
    said || "They did not say.",
    "",
    "## The assistant's instructions",
    "",
    turn.systemPrompt.trim() ? fenced(turn.systemPrompt.trim()) : "Not on record for this turn.",
    "",
    "## The tools it could call",
    "",
    "These are the tools this assistant has today, which is nearly always what it had then.",
    "",
    toolsText(tools),
    "",
    "## The request",
    "",
    fenced(turn.question.trim()),
    "",
    "## What it did",
    "",
    stepsText(turn.steps),
    "",
    "## Its reply",
    "",
    turn.reply.trim() ? fenced(clip(turn.reply.trim(), 6000)) : "It gave no reply.",
    "",
    "## Your answer",
    "",
    "Answer in exactly this form, keeping the five labels as written, each at the start of its own line:",
    "",
    "ENOUGH: yes or no. Were the instructions and tools above enough to do this right?",
    "MISSING: one line saying what was missing (a tool, an instruction, a fact it was never shown), or the word nothing.",
    'FIRST: the first tool call you would have made, written as the tool\'s name and its arguments, like search_code {"query": "x"}. The word none if you would have replied without calling anything.',
    "ANSWER: the reply the person should have got. Where it depends on results you cannot see from here, say what the reply should do with them; do not make results up.",
    "LESSON: one sentence, said to the assistant as \"you\", that it should follow next time. The word none if there is nothing general to say.",
    "",
  ].join("\n");
}

const slugOf = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");

export interface TeachFile {
  /** Workspace-relative, which is what a hand-off run is started with. */
  path: string;
  turnId: number;
  agent: string;
}

/** Writes the file for one turn and says where it is. Nothing is sent. */
export function writeTeachFile(turn: TeachTurn, registry: Registry, note: string): TeachFile {
  if (!turn.question.trim()) throw new TeachRefused("That reply has no request on record, so there is nothing to put to a bigger model.");
  const text = teachText(turn, reachOf(turn.agent, registry).held, note);
  const slug = slugOf(turn.question);
  const target = placeOwnFile(
    { request: `Teach: ${turn.question}`, source: "chat", conversationId: turn.sessionId, agent: turn.agent },
    `handoff-teach-t${turn.id}${slug ? `-${slug}` : ""}.md`,
  );
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text, "utf8");
  return { path: relative(config.workspace, target), turnId: turn.id, agent: turn.agent };
}

/* ----------------------------------------------------------- the reading */

export type Verdict = "model" | "enio_missing" | "enio_tool" | "routing";

export interface Teaching {
  /** Null when the answer could not be read as asked: nothing is concluded. */
  verdict: Verdict | null;
  /** The harness's sentence for the verdict. */
  line: string;
  /** What to do about it, in the harness's words. Empty when unread. */
  remedy: string;
  enough: boolean | null;
  missing: string;
  first: { name: string; args: string } | null;
  answer: string;
  lesson: string;
  /** An example fits only a fault of the model's, and only under the cap an
   *  example has. */
  canSaveExample: boolean;
  /** Said beside the answer when it was written without a result it needs. */
  caution: string;
}

const LABEL = new RegExp(`^[ \\t>*_#-]*(${PARTS.join("|")})\\**[ \\t]*:[ \\t]*\\**[ \\t]*`, "gm");

/** The answer cut at its labels. The first of each label counts. */
function partsOf(text: string): Partial<Record<(typeof PARTS)[number], string>> {
  const marks = [...text.matchAll(LABEL)];
  const out: Partial<Record<(typeof PARTS)[number], string>> = {};
  marks.forEach((m, i) => {
    const key = m[1] as (typeof PARTS)[number];
    if (key in out) return;
    const from = m.index! + m[0].length;
    const to = i + 1 < marks.length ? marks[i + 1]!.index! : text.length;
    out[key] = text.slice(from, to).trim();
  });
  return out;
}

const isNone = (text: string): boolean => /^(?:none|nothing|n\/a|no(?:ne)? needed)?[.!\s]*$/i.test(text.replace(/[`*"']/g, ""));

/**
 * The call named under FIRST. A tool Enio knows is found by its name
 * wherever it stands in the line, which is a lookup; a name Enio does not
 * know is read only in the form that was asked for, a word followed by its
 * arguments, because "I would search the code first" names no tool.
 */
function firstCall(text: string, known: string[]): { name: string; args: string } | null {
  if (!text || isNone(text)) return null;
  const args = /\{[\s\S]*\}/.exec(text)?.[0] ?? "";
  let at = Infinity;
  let found: string | null = null;
  for (const name of known) {
    const hit = new RegExp(`(?<![\\w.-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).exec(text);
    if (hit && hit.index < at) {
      at = hit.index;
      found = name;
    }
  }
  if (found) return { name: found, args };
  const shaped = /^[`*\s]*([A-Za-z_][\w.-]{1,63})[`*]*\s*[({]/.exec(text);
  return shaped ? { name: shaped[1]!, args } : null;
}

const EXAMPLE_CAP = 2000;

export interface ReadContext {
  /** Who answered, as the person knows them ("Claude"). */
  who: string;
  /** The agent the turn ran as. */
  agent: string;
  reach: ToolReach;
  /** The turn's steps, for whether a result the answer needs was in view. */
  steps: TeachStep[];
}

/**
 * What a bigger model's answer says about one turn. Every sentence here is
 * the harness's; the model's own words are returned as the answer, what was
 * missing and the lesson, and shown as its words.
 *
 * It is one answer from one model about one turn. The window says so beside
 * the verdict: the small model moves by about a task between two identical
 * runs, and a verdict is a pointer to look, not a measurement.
 */
export function readTeaching(text: string, ctx: ReadContext): Teaching {
  const parts = partsOf(text.replace(/\r\n/g, "\n"));
  const enoughText = (parts.ENOUGH ?? "").replace(/^[`*"'\s]+/, "");
  const enough = /^yes\b/i.test(enoughText) ? true : /^no\b/i.test(enoughText) ? false : null;
  const missingText = (parts.MISSING ?? "").split("\n")[0]!.trim();
  const missing = isNone(missingText) ? "" : missingText.slice(0, 400);
  const answer = (parts.ANSWER ?? "").trim();
  const lessonText = (parts.LESSON ?? "").replace(/\s+/g, " ").trim();
  const lesson = isNone(lessonText) ? "" : lessonText.slice(0, 300);
  const heldNames = ctx.reach.held.map((t) => t.name);
  const first = firstCall((parts.FIRST ?? "").trim(), [...heldNames, ...Object.keys(ctx.reach.elsewhere)]);
  const base = { enough, missing, first, answer, lesson };

  if (enough === null && !answer) {
    return {
      ...base,
      verdict: null,
      line: `${ctx.who}'s answer is not in the form that was asked for, so nothing is read off it. Open it and read it as it is.`,
      remedy: "",
      canSaveExample: false,
      caution: "",
    };
  }

  const called = new Set(ctx.steps.filter((s) => s.kind === "tool" && !s.error).map((s) => s.name));
  const caution =
    first && !called.has(first.name)
      ? `This reply was written without seeing what ${first.name} returns. Read it before keeping it.`
      : "";
  const fits = answer.length >= 5 && answer.length <= EXAMPLE_CAP;

  if (first && !heldNames.includes(first.name)) {
    const owner = Object.hasOwn(ctx.reach.elsewhere, first.name) ? ctx.reach.elsewhere[first.name]! : null;
    if (owner) {
      return {
        ...base,
        verdict: "routing",
        line: `${ctx.who} reached for ${first.name}, which the ${owner} agent has and the ${ctx.agent} agent does not. The request went to an agent that could not do it.`,
        remedy: `Ask again starting with @${owner}. An example would not help: it cannot give this agent a tool.`,
        canSaveExample: false,
        caution: "",
      };
    }
    return {
      ...base,
      verdict: "enio_tool",
      line: `${ctx.who} reached for ${first.name}, which no agent of Enio's has. This is something Enio cannot do yet, not something the model got wrong.`,
      remedy: "Nothing to keep. It needs a tool added to Enio, and an example would teach the model to answer without one.",
      canSaveExample: false,
      caution: "",
    };
  }
  if (enough === false) {
    return {
      ...base,
      verdict: "enio_missing",
      line: `${ctx.who} said what this turn was given was not enough${missing ? `: ${missing}` : "."}${missing && !/[.!?]$/.test(missing) ? "." : ""} That is Enio's to change, not the model's.`,
      remedy: "Nothing to keep. A bigger model given the same would have been short of the same thing.",
      canSaveExample: false,
      caution: "",
    };
  }
  if (enough === null) {
    return {
      ...base,
      verdict: null,
      line: `${ctx.who} gave a reply and did not say whether what the turn was given was enough, so whose fault it was is not read off it.`,
      remedy: fits ? "The reply can still be kept as an example." : "",
      canSaveExample: fits,
      caution,
    };
  }
  const ownFirst = ctx.steps.slice(ctx.steps.findIndex((s) => s.kind === "model")).find((s) => s.kind === "tool")?.name ?? null;
  const did = first
    ? `would have called ${first.name} first${ownFirst === first.name ? ", which is how Enio's model started too" : ""}`
    : "would have replied without calling a tool";
  return {
    ...base,
    verdict: "model",
    line: `Given the same instructions and tools, ${ctx.who} ${did}. What the turn was given was enough, so this one is the model's.`,
    remedy: fits
      ? "The reply can be kept as an example. It is shown to the model for requests like this one."
      : answer.length > EXAMPLE_CAP
        ? `The reply is longer than an example may be (${EXAMPLE_CAP} characters). Shorten it to keep it.`
        : "There is no reply to keep.",
    canSaveExample: answer.length >= 5,
    caution,
  };
}
