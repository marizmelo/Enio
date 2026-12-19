/**
 * Lessons a person made, and what this machine found of every lesson.
 *
 * A lesson of a person's own is read off the trace of a turn a cloud model
 * answered (`lessonFromTurn`): the request as it was typed, the calls with
 * the arguments the tools were given, the first line of what each returned.
 * No model is asked, here or after: what a lesson says is what happened.
 *
 * What is refused, each for a reason found before this was written:
 *
 * - A turn with a conversation behind it. The trace holds the turn and not
 *   the thread, so what the calls were about may not be in the request.
 * - A turn whose calls span two agents. One agent cannot be shown how to
 *   do another's work, and disjoint tools are why there are agents.
 * - A call that failed, never ran or was refused.
 * - A card nobody accepted. A plan that was not approved, or that failed
 *   when it ran, is not something that worked. This is the one thing that
 *   vouches for a lesson's command: a person ran it on this machine.
 * - The researcher's work (`HARNESS_CALLS_FIRST`).
 *
 * A verdict is kept by model, apart from the lesson (`lesson_verdicts`):
 * it is what a replay found on that model, and the lessons that come with
 * Enio are files this never writes. A lesson is shown only when the model
 * that is running has `helps` for it and a person kept it (or, for one
 * that ships, did not switch it off). `shows` is the one place that says.
 *
 * Nothing here sends anything or asks a model, and the turn loop will
 * import this file: it must never import the cloud senders, the hand-offs
 * or the loop.
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectRoot } from "./config.js";
import { getDb } from "./memory/db.js";
import { neutralizeControlTokens } from "./sanitize.js";
import { AREA_FIXTURES } from "./lesson-check.js";
import {
  HARNESS_CALLS_FIRST,
  LESSON_AREAS,
  LESSON_FORMAT,
  LESSON_LIMITS,
  LessonRefused,
  OWN_ID,
  VERDICTS,
  fitsLesson,
  formsOf,
  heldSimilar,
  leafStrings,
  notForShipping,
  ownerOf,
  shippedLessons,
  shippedLessonsDir,
  writtenVariations,
  type Lesson,
  type LessonArea,
  type LessonCall,
  type Verdict,
} from "./lessons.js";
import type { Registry } from "./tools/index.js";

/* ------------------------------------------------------------ from a turn */

/** The agent a cloud turn is recorded under (`CLOUD_AGENT` in agent.ts,
 *  which this file must not import). A test holds the two together. */
export const CLOUD_TURN = "cloud";

/** Tools that end a turn on a card, and the outcome that says the card was
 *  accepted: the harness step written when a person acts on it, and the
 *  statuses of it that count. */
const CARDS: Record<string, { step: string; accepted: string[]; waiting: string; declined: string }> = {
  propose_plan: {
    step: "plan_run",
    accepted: ["approved", "saved"],
    waiting: "The plan it proposed has not been approved. Approve it, and once it has run make the lesson.",
    declined: "The plan failed when it ran, so it is not a way of doing this.",
  },
  send_email: {
    step: "outbox",
    accepted: ["sent"],
    waiting: "The message it wrote has not been sent. Send it, and then make the lesson.",
    declined: "The message it wrote was discarded, so it is not a way of doing this.",
  },
  add_record: {
    step: "app_record",
    accepted: ["saved"],
    waiting: "The form it filled in has not been saved. Save it, and then make the lesson.",
    declined: "The form it filled in was discarded, so it is not a way of doing this.",
  },
  change_record: {
    step: "app_record",
    accepted: ["saved"],
    waiting: "The form it filled in has not been saved. Save it, and then make the lesson.",
    declined: "The form it filled in was discarded, so it is not a way of doing this.",
  },
};

const oneLine = (text: string, max: number): string => {
  const line = (text.split(/\r?\n/).find((l) => l.trim()) ?? "").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** Every string under a value with control tokens made harmless. A lesson
 *  is put into a prompt as messages; what a page or a cloud model's reply
 *  held must not be able to forge a role there. */
function defanged<T>(value: T): T {
  if (typeof value === "string") return neutralizeControlTokens(value) as T;
  if (Array.isArray(value)) return value.map((v) => defanged(v)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, defanged(v)])) as T;
  return value;
}

interface TurnRow {
  id: number;
  sessionId: string;
  question: string;
  reply: string;
  agent: string;
}

interface StepRow {
  kind: string;
  name: string | null;
  args: string | null;
  output: string | null;
  error: string | null;
}

const areaOf = (owner: string): LessonArea | null => (Object.entries(LESSON_AREAS).find(([, o]) => o === owner)?.[0] as LessonArea | undefined) ?? null;

/**
 * The lesson a traced turn holds, or a refusal in a sentence a person can
 * act on. Nothing is stored: `keepCandidate` does that.
 */
export function lessonFromTurn(turnId: number, registry: Registry, from: "cloud" | "learned" | "did" = "cloud"): Lesson {
  const db = getDb();
  const turn = db.prepare(`SELECT id, session_id AS sessionId, question, reply, specialist AS agent FROM turns WHERE id = ?`).get(turnId) as TurnRow | undefined;
  if (!turn) throw new LessonRefused(`There is no turn ${turnId}.`);
  // `learned` is Enio's own model's turn, asked again with a cloud model's
  // example shown, and `did` is a cloud model's turn that was asked for the
  // request after Enio's own model came to nothing on it (learn-store.ts,
  // which is the one caller that says either).
  if (from !== "learned" && turn.agent !== CLOUD_TURN) throw new LessonRefused("That reply was Enio's own model's. A lesson is read off a reply a cloud model gave.");
  if (from === "learned" && turn.agent === CLOUD_TURN) throw new LessonRefused("That reply was a cloud model's, not Enio's own model trying again.");
  if (from === "cloud") {
    const first = db.prepare(`SELECT MIN(id) AS id FROM turns WHERE session_id = ?`).get(turn.sessionId) as { id: number };
    if (first.id !== turn.id) {
      throw new LessonRefused("That reply has a conversation before it, and what its calls were about may be in that and not in the request. A lesson is made from the first message of a conversation.");
    }
  } else {
    // The request was asked before in this conversation and came to
    // nothing, which is why it was learned; the retry was shown none of
    // that, and a cloud model asked to do it was sent the same request
    // again under its failed replies, which hold nothing the person said.
    // Anything else before it is a conversation.
    const before = db
      .prepare(`SELECT question FROM turns WHERE session_id = ? AND id < ? AND COALESCE(system_prompt, '') NOT LIKE '(harness:%'`)
      .all(turn.sessionId, turn.id) as Array<{ question: string }>;
    if (before.some((b) => !same(b.question, turn.question))) {
      throw new LessonRefused("That request has a conversation before it, and what its calls were about may be in that and not in the request. A lesson is made from the first message of a conversation.");
    }
  }
  const task = defanged(turn.question.trim());
  if (!task || /[\r\n]/.test(task) || task.length > LESSON_LIMITS.task) {
    throw new LessonRefused(`A lesson's request is one line of at most ${LESSON_LIMITS.task} characters; this one is ${task.length}${/[\r\n]/.test(task) ? " over several lines" : ""}.`);
  }
  const steps = db.prepare(`SELECT kind, name, args, output, error FROM turn_steps WHERE turn_id = ? ORDER BY seq`).all(turn.id) as StepRow[];
  const wentThrough = (s: StepRow): boolean => !s.error && !/^(?:Refused:|Cannot propose )/.test(s.output ?? "");
  // Enio's own model often has a plan refused once and proposes it again.
  // What a learned lesson holds is the way that ran, so the calls that did
  // not go through are left out of it; a cloud model's turn with one is
  // still not a way of doing this.
  const made = steps.filter((s) => s.kind === "tool" && s.name && s.name !== "read_skill" && (from !== "learned" || wentThrough(s)));
  if (made.length === 0) throw new LessonRefused("No tool was called in that reply, so there is nothing to show.");
  if (made.length > LESSON_LIMITS.calls) throw new LessonRefused(`That reply made ${made.length} calls; a lesson holds at most ${LESSON_LIMITS.calls}.`);
  const failed = made.find((s) => !wentThrough(s));
  if (failed) throw new LessonRefused(`A call in that reply did not go through (${failed.name}), so it is not a way of doing this.`);

  const names = made.map((s) => s.name!);
  const owner = ownerOf(names, registry);
  if (!owner) throw new LessonRefused(`Those calls (${[...new Set(names)].join(", ")}) are not all one agent's, and one agent cannot be shown how to do another's work.`);
  if (HARNESS_CALLS_FIRST.has(owner)) {
    throw new LessonRefused(`That is the ${owner}'s work, where Enio itself looks before its model is asked. A lesson was measured to change nothing there, so none is made.`);
  }
  const area = areaOf(owner);
  if (!area) throw new LessonRefused(`That is the ${owner}'s work, which has no lessons yet.`);

  const calls = made.map((s, i): LessonCall => {
    let args: unknown;
    try {
      args = JSON.parse(s.args ?? "{}");
    } catch {
      throw new LessonRefused(`Call ${i + 1} (${s.name}) was made with arguments that could not be read.`);
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new LessonRefused(`Call ${i + 1} (${s.name}) was made with arguments that are not an object.`);
    if (JSON.stringify(args).length > LESSON_LIMITS.args) throw new LessonRefused(`Call ${i + 1} (${s.name}) was made with more than a lesson can show (${LESSON_LIMITS.args} characters of arguments).`);
    return {
      name: s.name!,
      args: defanged(args as Record<string, unknown>),
      result: defanged(oneLine(s.output ?? "", LESSON_LIMITS.result)) || "(nothing came back)",
      ...(Object.hasOwn(CARDS, s.name!) ? { ends: true } : {}),
    };
  });

  // What became of each card. The turn is the first of its conversation,
  // so what a person did with its cards is in the harness's own turns that
  // follow it, up to the next message.
  const after = db
    .prepare(`SELECT t.system_prompt AS said, s.name, s.args FROM turns t LEFT JOIN turn_steps s ON s.turn_id = t.id AND s.kind = 'harness' WHERE t.session_id = ? AND t.id > ? ORDER BY t.id, s.seq`)
    .all(turn.sessionId, turn.id) as Array<{ said: string; name: string | null; args: string | null }>;
  const outcomes: Array<{ step: string; status: string; planId: string }> = [];
  for (const row of after) {
    if (!row.said.startsWith("(harness:")) break;
    if (!row.name) continue;
    try {
      const said = JSON.parse(row.args ?? "{}") as { status?: unknown; planId?: unknown };
      outcomes.push({ step: row.name, status: String(said.status ?? ""), planId: typeof said.planId === "string" ? said.planId : "" });
    } catch {
      /* an outcome that cannot be read vouches for nothing */
    }
  }
  for (const name of new Set(names)) {
    if (!Object.hasOwn(CARDS, name)) continue;
    const card = CARDS[name]!;
    const theirs = outcomes.filter((o) => o.step === card.step);
    if (theirs.some((o) => !card.accepted.includes(o.status))) throw new LessonRefused(card.declined);
    if (theirs.length < names.filter((n) => CARDS[n]?.step === card.step).length) throw new LessonRefused(card.waiting);
  }

  // A plan the person changed before approving: what ran is what they
  // approved, and the trace holds what the model wrote. The lesson takes
  // the steps that ran, each as the script it was.
  const ran = outcomes.filter((o) => o.step === CARDS.propose_plan!.step);
  calls
    .filter((c) => c.name === "propose_plan")
    .forEach((call, k) => {
      const plan = ran[k]?.planId ? (db.prepare(`SELECT summary, payload, edited FROM plans WHERE id = ?`).get(ran[k]!.planId) as { summary: string; payload: string; edited: number } | undefined) : undefined;
      if (!plan?.edited) return;
      const args = defanged(planAsCall(plan.summary, plan.payload));
      if (!args) throw new LessonRefused("The plan that ran could not be read back, so there is nothing to show.");
      if (JSON.stringify(args).length > LESSON_LIMITS.args) throw new LessonRefused(`The plan that ran is more than a lesson can show (${LESSON_LIMITS.args} characters).`);
      call.args = args;
    });

  return {
    format: LESSON_FORMAT,
    id: `mine-${turn.id}`,
    area,
    owner,
    task,
    calls,
    closing: defanged(oneLine(turn.reply, LESSON_LIMITS.closing)) || "Done.",
    fixtures: AREA_FIXTURES[area] ?? [],
    variations: [],
    measured: Object.create(null) as Lesson["measured"],
    reported: Object.create(null) as Lesson["reported"],
  };
}

/** A stored plan's steps as the `propose_plan` call that would propose
 *  them: each step a script in the language it ran in. */
function planAsCall(summary: string, payload: string): Record<string, unknown> | null {
  try {
    const steps = JSON.parse(payload) as Array<{ summary?: unknown; script?: unknown; kind?: unknown }>;
    if (!Array.isArray(steps) || steps.length === 0) return null;
    return {
      summary,
      steps: steps.map((s) => ({
        summary: String(s.summary ?? "").trim(),
        [s.kind === "shell" ? "shell" : s.kind === "python" ? "python" : "script"]: String(s.script ?? ""),
      })),
    };
  } catch {
    return null;
  }
}

/** The newest replies a cloud model gave, each with the lesson it holds or
 *  why it holds none: what `enio lessons from` lists. */
export function cloudTurns(registry: Registry, limit = 20): Array<{ id: number; question: string; lesson: Lesson | null; why: string | null; held: boolean }> {
  const db = getDb();
  const rows = db.prepare(`SELECT id, question FROM turns WHERE specialist = ? ORDER BY id DESC LIMIT ?`).all(CLOUD_TURN, limit) as Array<{ id: number; question: string }>;
  return rows.map((row) => {
    const held = Boolean(db.prepare(`SELECT 1 FROM lessons WHERE turn_id = ?`).get(row.id));
    try {
      return { id: row.id, question: row.question, lesson: lessonFromTurn(row.id, registry), why: null, held };
    } catch (err) {
      if (!(err instanceof LessonRefused)) throw err;
      return { id: row.id, question: row.question, lesson: null, why: err.message, held };
    }
  });
}

/* ------------------------------------------------------------------ store */

export const LESSON_STATUSES = ["candidate", "kept", "struck"] as const;
export type LessonStatus = (typeof LESSON_STATUSES)[number];

interface StoredRow {
  id: string;
  turn_id: number | null;
  area: string;
  owner: string;
  task: string;
  calls: string;
  closing: string;
  variations: string;
  status: string;
  source?: string | null;
  proposed?: string | null;
}

function fromRow(row: StoredRow): { lesson: Lesson; status: LessonStatus; turnId: number | null } {
  return {
    lesson: {
      format: LESSON_FORMAT,
      id: row.id,
      area: row.area as LessonArea,
      owner: row.owner,
      task: row.task,
      calls: JSON.parse(row.calls) as LessonCall[],
      closing: row.closing,
      fixtures: AREA_FIXTURES[row.area] ?? [],
      variations: JSON.parse(row.variations) as string[],
      measured: Object.create(null) as Lesson["measured"],
      reported: Object.create(null) as Lesson["reported"],
    },
    status: (LESSON_STATUSES as readonly string[]).includes(row.status) ? (row.status as LessonStatus) : "candidate",
    turnId: row.turn_id,
  };
}

/**
 * Put a lesson read off a turn among the person's, as a candidate. A second
 * time for the same turn is the lesson already there, as it stands: what a
 * person did to it since (a variation, a Keep) is not undone by asking again.
 */
export function keepCandidate(lesson: Lesson, turnId: number): Lesson {
  if (!OWN_ID.test(lesson.id)) throw new LessonRefused("Only a lesson read off a reply can be put among yours.");
  const db = getDb();
  const held = db.prepare(`SELECT * FROM lessons WHERE id = ? OR turn_id = ?`).get(lesson.id, turnId) as StoredRow | undefined;
  if (held) return fromRow(held).lesson;
  // Made from a practice conversation, it is checked on the requests typed
  // with the task there. The message sent may not be the task as typed, so
  // one that is now the lesson's own request is left out.
  if (lesson.variations.length === 0) {
    const typed = db.prepare(`SELECT p.variations FROM practice_sessions p JOIN turns t ON t.session_id = p.session_id WHERE t.id = ?`).get(turnId) as { variations: string } | undefined;
    try {
      const theirs = (JSON.parse(typed?.variations ?? "[]") as string[]).filter((v) => typeof v === "string" && !same(v, lesson.task));
      if (theirs.length > 0) lesson = { ...lesson, variations: theirs };
    } catch {
      /* requests that cannot be read are no requests */
    }
  }
  const now = Date.now();
  db.prepare(`INSERT INTO lessons (id, turn_id, area, owner, task, calls, closing, variations, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'candidate', ?, ?)`).run(
    lesson.id,
    turnId,
    lesson.area,
    lesson.owner,
    lesson.task,
    JSON.stringify(lesson.calls),
    lesson.closing,
    JSON.stringify(lesson.variations),
    now,
    now,
  );
  return lesson;
}

/**
 * A lesson saved from a conversation (learn-store.ts): Enio's own model did
 * nothing for a request, was shown a cloud model's example, proposed a plan,
 * and the person approved it and it ran. Kept at once, because saving it was
 * the person's press, and recorded as helping the model that is running: not
 * done without, done with. That was found on the lesson's own request, which
 * measures that the example can be followed and nothing about another
 * request of its kind; it has no variations, so it is shown for its own
 * sentence and no other until the person gives it some and checks it.
 */
export function keepLearned(lesson: Lesson, turnId: number, model: string, followed = true): Lesson {
  if (!OWN_ID.test(lesson.id)) throw new LessonRefused("Only a lesson read off a reply can be put among yours.");
  const db = getDb();
  const held = db.prepare(`SELECT * FROM lessons WHERE id = ? OR turn_id = ?`).get(lesson.id, turnId) as StoredRow | undefined;
  if (held) return fromRow(held).lesson;
  const now = Date.now();
  db.prepare(`INSERT INTO lessons (id, turn_id, area, owner, task, calls, closing, variations, status, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', 'kept', 'learned', ?, ?)`).run(
    lesson.id,
    turnId,
    lesson.area,
    lesson.owner,
    lesson.task,
    JSON.stringify(lesson.calls),
    lesson.closing,
    now,
    now,
  );
  // What was seen, and no more. Enio's own model did not do it alone; with
  // the example shown it either wrote the plan that ran (1 of 1), or was
  // never asked, because the steps that ran were a cloud model's own or
  // were put on the plan by the person (0 of 0). Kept and shown either
  // way: the person approved those steps and saw them run, which is what
  // vouches for a lesson's command. The count says which it was.
  recordVerdict(lesson.id, model, "helps", { without: [0, 1], with: followed ? [1, 1] : [0, 0] });
  return lesson;
}

/** One of the person's lessons given the calls of a later turn that ran:
 *  they changed the plan it led to before approving, and what ran is the
 *  better way. A person's press; the request and what it is shown for stay. */
/** What keeping a saved script as an example came to, for the card. */
export type ScriptExample =
  | { kept: true; lesson: string; form: string | null }
  | { kept: false; why: string };

/** The agent a plan is proposed by. Said here and not looked up: this is
 *  reached from a route that holds no registry, and a lesson whose tools
 *  its agent does not hold is shown to nobody (lessonFor). */
const PLAN_AGENT = "operator";
/** What the plan tool answers a proposal with, as a lesson's call shows it
 *  (learn-store.ts holds the same sentence for an answer it was given). */
const PLAN_RESULT = "Proposed, not run. The user has been shown this plan and must approve it. Do not try to run it yourself and do not call another tool.";

/**
 * A script a person saved from a plan that ran, kept as an example too.
 *
 * A saved script is found by its exact words and replayed. That is the
 * right rule for what runs (plans.ts, matchSavedRecipe) and it left a
 * script teaching nothing: with "set volume to 30 percent" saved, "set
 * volume to 60 percent" began from nothing. The owner's word for it was
 * that scripts are taken as "do exactly this every time" and not as
 * examples that worked. So the same press keeps the plan as a lesson: the
 * same words still run the script, and the sentence with another number
 * is the model's to write with this in front of it, on a plan that waits
 * for approval like any other.
 *
 * Held to what a lesson is held to. Only a plan the model wrote for the
 * request (the caller passes none the harness compiled); only a request
 * with nothing else said before it in its conversation, because a lesson
 * is shown with no thread; one line; one call of a lesson's size. What is
 * shown is the call the model made, or the steps that ran when the person
 * changed them. Nothing is kept where a lesson of the person's already
 * answers the sentence: two for one sentence is a coin toss.
 *
 * The count says what was seen: Enio's own model did it with no example
 * (1 of 1 without), and has not been asked with this one shown (0 of 0).
 * Where the plan was a cloud model's (the Learn card's "do it this once",
 * or a conversation a cloud model answers), nothing was seen of Enio's own
 * model either way, and the count says that: 0 of 0 and 0 of 0. It read
 * 1 of 1 there until the owner greenlit a plan Gemini had written and the
 * lesson said their own model wrote it.
 * It is kept and shown all the same, for the reason a learned lesson is:
 * the person saw these steps run and then pressed Save.
 *
 * A refusal here is not a failure of the save: the script is saved either
 * way, and the card says why no example was kept.
 */
export function keepFromScript(plan: { id: string; sessionId?: string | null; request?: string | null; summary: string; payload: string }, model: string): ScriptExample {
  try {
    const db = getDb();
    const task = defanged((plan.request ?? "").trim());
    if (!task) return { kept: false, why: "The plan does not record what was asked." };
    if (/[\r\n]/.test(task) || task.length > LESSON_LIMITS.task) return { kept: false, why: `An example's request is one line of at most ${LESSON_LIMITS.task} characters.` };
    if (!plan.sessionId) return { kept: false, why: "The plan was not proposed in a conversation." };

    const turns = db
      .prepare(`SELECT id, question, reply, specialist AS agent FROM turns WHERE session_id = ? AND COALESCE(system_prompt, '') NOT LIKE '(harness:%' ORDER BY id`)
      .all(plan.sessionId) as Array<{ id: number; question: string; reply: string; agent: string | null }>;
    const turn = turns.filter((t) => same(t.question, task)).at(-1);
    if (!turn) return { kept: false, why: "The request this plan answered is not on record." };
    if (turns.some((t) => t.id < turn.id && !same(t.question, task))) {
      return { kept: false, why: "The request came after others in its conversation, and an example is shown with no conversation before it. Ask for it as the first message of a chat and save that." };
    }
    const mine = lessonRows(model).filter((r) => r.pool === "own" && r.status !== "struck");
    const already = mine.find((r) => r.lesson.id === `mine-${turn.id}`) ?? mine.find((r) => r.lesson.owner === PLAN_AGENT && fitsLesson(task, r.lesson));
    if (already) {
      const form = formsOf(already.lesson)[0];
      return { kept: true, lesson: already.lesson.id, form: form ? [...form.before, "…", ...form.after].join(" ") : null };
    }

    // The call as the model made it, so a click stays a click; the steps
    // that ran when the person changed them, each as the script it was.
    let args: Record<string, unknown> | null = null;
    const changed = db.prepare(`SELECT edited FROM plans WHERE id = ?`).get(plan.id) as { edited: number | null } | undefined;
    if (!changed?.edited) {
      const made = db
        .prepare(`SELECT args, output, error FROM turn_steps WHERE turn_id = ? AND kind = 'tool' AND name = 'propose_plan' ORDER BY seq DESC`)
        .all(turn.id) as Array<{ args: string | null; output: string | null; error: string | null }>;
      const went = made.find((s) => !s.error && !/^(?:Refused:|Cannot propose )/.test(s.output ?? ""));
      try {
        const read = went ? (JSON.parse(went.args ?? "{}") as unknown) : null;
        if (read && typeof read === "object" && !Array.isArray(read) && Array.isArray((read as { steps?: unknown }).steps)) args = read as Record<string, unknown>;
      } catch {
        args = null;
      }
    }
    args = defanged(args ?? planAsCall(plan.summary, plan.payload));
    if (!args) return { kept: false, why: "The steps that ran could not be read back." };
    if (JSON.stringify(args).length > LESSON_LIMITS.args) return { kept: false, why: `The plan is more than an example can show (${LESSON_LIMITS.args} characters).` };

    const summary = plan.summary.replace(/\s+/g, " ").trim();
    const closing = `I proposed a plan: ${summary}. Approve it to run.`;
    const lesson: Lesson = {
      format: LESSON_FORMAT,
      id: `mine-${turn.id}`,
      area: "computer",
      owner: PLAN_AGENT,
      task,
      calls: [{ name: "propose_plan", args, result: PLAN_RESULT, ends: true }],
      closing: summary && closing.length <= LESSON_LIMITS.closing ? defanged(closing) : "I proposed a plan for that. Approve it to run.",
      fixtures: [],
      variations: [],
      measured: Object.create(null) as Lesson["measured"],
      reported: Object.create(null) as Lesson["reported"],
    };
    const now = Date.now();
    db.prepare(`INSERT INTO lessons (id, turn_id, area, owner, task, calls, closing, variations, status, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', 'kept', 'script', ?, ?)`).run(
      lesson.id,
      turn.id,
      lesson.area,
      lesson.owner,
      lesson.task,
      JSON.stringify(lesson.calls),
      lesson.closing,
      now,
      now,
    );
    recordVerdict(lesson.id, model, "helps", { without: turn.agent === CLOUD_TURN ? [0, 0] : [1, 1], with: [0, 0] });
    const form = formsOf(lesson)[0];
    return { kept: true, lesson: lesson.id, form: form ? [...form.before, "…", ...form.after].join(" ") : null };
  } catch (err) {
    // Keeping an example must never cost the save it rides on.
    return { kept: false, why: err instanceof LessonRefused ? err.message : "The example could not be kept." };
  }
}

export function replaceCalls(id: string, calls: LessonCall[]): void {
  const done = getDb().prepare(`UPDATE lessons SET calls = ?, updated_at = ? WHERE id = ?`).run(JSON.stringify(calls), Date.now(), id);
  if (done.changes === 0) throw new LessonRefused(`None of your lessons is called ${id}.`);
}

const same = (a: string, b: string): boolean => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

const oneRequest = (text: unknown): string => defanged(String(text ?? "").replace(/\s+/g, " ").trim());

/** Requests to check a task on, made whole or refused. */
export function checkedOn(task: string, variations: unknown[]): string[] {
  const cleaned = variations.map(oneRequest).filter(Boolean);
  if (cleaned.length > LESSON_LIMITS.variations) throw new LessonRefused(`A lesson is checked on at most ${LESSON_LIMITS.variations} requests.`);
  const all = [task, ...cleaned];
  all.forEach((a, i) => {
    if (a.length > LESSON_LIMITS.task) throw new LessonRefused(`A request to check on is at most ${LESSON_LIMITS.task} characters.`);
    if (all.findIndex((b) => same(a, b)) !== i) throw new LessonRefused("Each request to check on has to differ from the lesson's own and from the others: the same request again measures copying.");
  });
  return cleaned;
}

/**
 * The requests a person's lesson is checked on. A check on the lesson's own
 * request measures copying, so each has to be another request; and what was
 * measured on the old ones says nothing of the new, so it is forgotten.
 */
export function setVariations(id: string, variations: string[]): Lesson {
  const db = getDb();
  const row = db.prepare(`SELECT * FROM lessons WHERE id = ?`).get(id) as StoredRow | undefined;
  if (!row) throw new LessonRefused(`None of your lessons is called ${id}.`);
  const cleaned = checkedOn(row.task, variations);
  db.prepare(`UPDATE lessons SET variations = ?, updated_at = ? WHERE id = ?`).run(JSON.stringify(cleaned), Date.now(), id);
  db.prepare(`DELETE FROM lesson_verdicts WHERE lesson_id = ?`).run(id);
  return fromRow({ ...row, variations: JSON.stringify(cleaned) }).lesson;
}

/**
 * Requests of a lesson's kind that came with a cloud model's answer
 * (learn-store.ts). They are offered for a check and are not variations:
 * nothing reads them when a lesson is looked up for a request. Held to the
 * lesson as it was kept, so a request whose value the kept steps do not
 * use is not offered.
 */
export function setProposed(id: string, proposed: string[]): void {
  const db = getDb();
  const row = db.prepare(`SELECT * FROM lessons WHERE id = ?`).get(id) as StoredRow | undefined;
  if (!row) return;
  db.prepare(`UPDATE lessons SET proposed = ? WHERE id = ?`).run(JSON.stringify(heldSimilar(fromRow(row).lesson, proposed)), id);
}

/** What a lesson with nothing to be checked on is offered: what came with
 *  the answer it was learned from, and otherwise what the harness can
 *  write itself (a number, a quoted text). */
function suggestedFor(row: StoredRow, lesson: Lesson): string[] {
  if (lesson.variations.length > 0) return [];
  let gave: unknown = [];
  try {
    gave = JSON.parse(row.proposed || "[]");
  } catch {
    /* a list that cannot be read is no list */
  }
  const held = heldSimilar(lesson, gave);
  return held.length > 0 ? held : writtenVariations(lesson);
}

/** One of the person's lessons as it would be with other requests to be
 *  checked on, for a check that keeps them only if it helps. Writes
 *  nothing. */
export function widenDraft(id: string, variations: unknown[]): Lesson {
  const row = getDb().prepare(`SELECT * FROM lessons WHERE id = ?`).get(id) as StoredRow | undefined;
  if (!row) throw new LessonRefused(`None of your lessons is called ${id}. One that came with Enio is checked on the requests in its file.`);
  const { lesson, status } = fromRow(row);
  if (status === "struck") throw new LessonRefused("You struck this lesson. Keep it again before giving it more requests.");
  const cleaned = checkedOn(lesson.task, variations);
  if (cleaned.length === 0) throw new LessonRefused("Give it a request of the same kind with another value to be checked on: the same sentence with other text or another number.");
  return { ...lesson, variations: cleaned };
}

/**
 * What a check on other requests means for a lesson that is already shown.
 * Giving a lesson new requests forgets what was found before (setVariations),
 * so a lesson that works for its own sentence would stop being shown until
 * a check, and for good if the check found no help. Here the requests are
 * kept only when the check found that the lesson helps on them; found
 * anything else, the lesson is as it was. One function, called by the
 * window's job and by the terminal, so the two cannot keep by two rules.
 */
export function keepWidened(id: string, variations: string[], model: string, verdict: Verdict, runs: Runs): { widened: boolean; says: string } {
  if (verdict !== "helps") {
    return {
      widened: false,
      says:
        verdict === "known"
          ? "Your own model did these without the lesson, so there is nothing for it to add there. The lesson is as it was, and nothing was changed."
          : "It did not help on these requests. The lesson is as it was, and nothing was changed.",
    };
  }
  const lesson = setVariations(id, variations);
  recordVerdict(id, model, verdict, runs);
  const forms = formsOf(lesson).map((f) => `"${[...f.before, "…", ...f.after].join(" ")}"`);
  return {
    widened: true,
    says: `It helps on these requests, so they are kept with the lesson. It is now shown for them${forms.length > 0 ? `, and for ${forms.join(" or ")} with another value` : ", word for word"}.`,
  };
}

/** Keep or strike one of the person's lessons. Only a person's press calls
 *  this; a struck lesson stays, so its turn is not offered again as new. */
export function setStatus(id: string, status: LessonStatus): void {
  const done = getDb().prepare(`UPDATE lessons SET status = ?, updated_at = ? WHERE id = ?`).run(status, Date.now(), id);
  if (done.changes === 0) throw new LessonRefused(`None of your lessons is called ${id}.`);
}

/** Turn a lesson that came with Enio off or on, on this machine. The file
 *  is not touched. */
export function setOff(id: string, off: boolean): void {
  if (!shippedLessons().lessons.some((l) => l.id === id)) throw new LessonRefused(`No lesson that came with Enio is called ${id}. One of yours is struck, not switched off.`);
  getDb().prepare(`INSERT INTO lesson_switches (lesson_id, off) VALUES (?, ?) ON CONFLICT(lesson_id) DO UPDATE SET off = excluded.off`).run(id, off ? 1 : 0);
}

export interface Runs {
  /** Requests done, of those asked, with nothing shown and with the lesson. */
  without: [number, number];
  with: [number, number];
}

/** What a replay found for a lesson on a model. The newest replaces the last. */
export function recordVerdict(id: string, model: string, verdict: Verdict, runs: Runs): void {
  if (!(VERDICTS as readonly string[]).includes(verdict) || !model.trim()) throw new LessonRefused("A verdict is known, helps or no_help, for a named model.");
  getDb()
    .prepare(`INSERT INTO lesson_verdicts (lesson_id, model, verdict, runs, checked_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(lesson_id, model) DO UPDATE SET verdict = excluded.verdict, runs = excluded.runs, checked_at = excluded.checked_at`)
    .run(id, model, verdict, JSON.stringify(runs), Date.now());
}

/* ------------------------------------------------------------------- rows */

export interface LessonRow {
  lesson: Lesson;
  /** Whose it is: it came with Enio, or the person made it. */
  pool: "shipped" | "own";
  /** A person's: candidate, kept or struck. One that ships: on or off. */
  status: LessonStatus | "on" | "off";
  /** What is known of it on the model asked about. */
  verdict: Verdict | "unmeasured";
  /** Where that verdict is from: a check on this machine, or the file. */
  from: "here" | "file" | null;
  runs: Runs | null;
  /** Somebody else's word for this model, which shows it to nobody. */
  reported: Verdict | null;
  /** Shown to its agent on this model, and if not, why not, in a sentence. */
  shown: boolean;
  why: string;
  /** Saved from a conversation, on its own request (keepLearned). */
  learned: boolean;
  /** Kept with a script the person saved from a plan that ran (keepFromScript). */
  script: boolean;
  /** Requests of its kind it could be checked on, where it has none. */
  suggest: string[];
}

function rowFor(lesson: Lesson, pool: LessonRow["pool"], status: LessonRow["status"], model: string, learned = false, script = false, suggest: string[] = []): LessonRow {
  const here = getDb().prepare(`SELECT verdict, runs FROM lesson_verdicts WHERE lesson_id = ? AND model = ?`).get(lesson.id, model) as { verdict: string; runs: string } | undefined;
  const filed = Object.hasOwn(lesson.measured, model) ? lesson.measured[model]! : null;
  const verdict: LessonRow["verdict"] = here && (VERDICTS as readonly string[]).includes(here.verdict) ? (here.verdict as Verdict) : (filed ?? "unmeasured");
  let runs: Runs | null = null;
  try {
    if (here) runs = JSON.parse(here.runs) as Runs;
  } catch {
    /* a count that cannot be read is no count */
  }
  const why = HARNESS_CALLS_FIRST.has(lesson.owner)
    ? `Not shown: it is the ${lesson.owner}'s, where Enio looks before its model is asked.`
    : status === "struck"
      ? "Not shown: you struck it."
      : status === "off"
        ? "Not shown: you switched it off."
        : verdict === "unmeasured"
          ? "Not shown: it has not been checked on this model."
          : verdict === "known"
            ? "Not shown: this model does it without the lesson."
            : verdict === "no_help"
              ? "Not shown: the check found it does not help this model."
              : status === "candidate"
                ? "Not shown: it helps, and you have not kept it."
                : "";
  return {
    lesson,
    pool,
    status,
    verdict,
    from: here ? "here" : filed ? "file" : null,
    runs,
    reported: Object.hasOwn(lesson.reported, model) ? lesson.reported[model]!.verdict : null,
    shown: why === "",
    why,
    learned,
    script,
    suggest,
  };
}

/** Every lesson there is, the person's first, with what is known of each
 *  on one model. */
export function lessonRows(model: string): LessonRow[] {
  const db = getDb();
  const own = (db.prepare(`SELECT * FROM lessons ORDER BY created_at DESC, id DESC`).all() as StoredRow[]).map((row) => {
    const { lesson, status } = fromRow(row);
    return rowFor(lesson, "own", status, model, row.source === "learned", row.source === "script", status === "struck" ? [] : suggestedFor(row, lesson));
  });
  const off = new Set((db.prepare(`SELECT lesson_id FROM lesson_switches WHERE off = 1`).all() as Array<{ lesson_id: string }>).map((r) => r.lesson_id));
  const shipped = shippedLessons().lessons.map((lesson) => rowFor(lesson, "shipped", off.has(lesson.id) ? "off" : "on", model));
  return [...own, ...shipped];
}

export const lessonRow = (id: string, model: string): LessonRow | null => lessonRows(model).find((r) => r.lesson.id === id) ?? null;

/* --------------------------------------------------------------- practice */

/**
 * A conversation started from Train my model, where a cloud model is asked
 * to do a task so that a lesson can be read off its reply. This records
 * that the conversation is an exercise and what its lesson will be checked
 * on. It sends nothing and asks nobody: the task is put in the message box
 * and the person sends it, as any message.
 */
export function startPractice(sessionId: string, area: string, task: unknown, variations: unknown[]): { sessionId: string; task: string; variations: string[] } {
  if (!Object.hasOwn(LESSON_AREAS, area)) throw new LessonRefused(`Pick what the task is about: ${Object.keys(LESSON_AREAS).join(", ")}.`);
  const owner = LESSON_AREAS[area as LessonArea];
  if (HARNESS_CALLS_FIRST.has(owner)) {
    throw new LessonRefused(`That is the ${owner}'s work, where Enio itself looks before its model is asked. A lesson was measured to change nothing there, so none is made.`);
  }
  const said = oneRequest(task);
  if (!said) throw new LessonRefused("Say what the task is, in one line.");
  if (said.length > LESSON_LIMITS.task) throw new LessonRefused(`A task is one line of at most ${LESSON_LIMITS.task} characters.`);
  const cleaned = checkedOn(said, variations);
  getDb()
    .prepare(`INSERT INTO practice_sessions (session_id, area, task, variations, created_at) VALUES (?, ?, ?, ?, ?)`)
    .run(sessionId, area, said, JSON.stringify(cleaned), Date.now());
  return { sessionId, task: said, variations: cleaned };
}

export interface PracticeRow {
  sessionId: string;
  area: string;
  task: string;
  variations: string[];
  at: number;
  /** The reply to read a lesson off, once the task has been sent. */
  turnId: number | null;
  /** The lesson that reply holds, or why it holds none. */
  lesson: Lesson | null;
  why: string | null;
  /** The lesson of the person's already made from it. */
  held: string | null;
}

/** The practice conversations, newest first, each with what has come of it. */
export function practiceRows(registry: Registry, limit = 20): PracticeRow[] {
  const db = getDb();
  const rows = db.prepare(`SELECT session_id, area, task, variations, created_at FROM practice_sessions ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(limit) as Array<{ session_id: string; area: string; task: string; variations: string; created_at: number }>;
  return rows.map((row): PracticeRow => {
    let variations: string[] = [];
    try {
      variations = (JSON.parse(row.variations) as unknown[]).filter((v): v is string => typeof v === "string");
    } catch {
      /* none */
    }
    const base = { sessionId: row.session_id, area: row.area, task: row.task, variations, at: row.created_at };
    const first = db.prepare(`SELECT MIN(id) AS id FROM turns WHERE session_id = ?`).get(row.session_id) as { id: number | null };
    if (first.id === null) return { ...base, turnId: null, lesson: null, why: "Nothing has been sent in it yet. Open the conversation and send the task.", held: null };
    const held = (db.prepare(`SELECT id FROM lessons WHERE turn_id = ?`).get(first.id) as { id: string } | undefined)?.id ?? null;
    try {
      return { ...base, turnId: first.id, lesson: lessonFromTurn(first.id, registry), why: null, held };
    } catch (err) {
      if (!(err instanceof LessonRefused)) throw err;
      return { ...base, turnId: first.id, lesson: null, why: err.message, held };
    }
  });
}

/* ------------------------------------------------------------------- rows */

/**
 * The lessons that could be rows for training an agent, the person's and
 * the ones that came with Enio apart. Derived when asked for: nothing is
 * written when a lesson is kept, and nothing here starts a run.
 *
 * The person's are the ones they kept; one that shipped counts unless they
 * switched it off. Not by verdict: a verdict says whether SHOWING a lesson
 * helps one model, which is another question from whether it is a right
 * way to do the task. And none for an agent whose first call the harness
 * makes, for the reason no lesson is shown there: the real turn opens with
 * a search the lesson does not hold.
 */
export function trainingLessons(owner: string): { own: Lesson[]; shipped: Lesson[] } {
  if (HARNESS_CALLS_FIRST.has(owner)) return { own: [], shipped: [] };
  const rows = lessonRows("").filter((r) => r.lesson.owner === owner);
  return {
    own: rows.filter((r) => r.pool === "own" && r.status === "kept").map((r) => r.lesson),
    shipped: rows.filter((r) => r.pool === "shipped" && r.status === "on").map((r) => r.lesson),
  };
}

/* ------------------------------------------------------------------- pick */

export interface Picked {
  lesson: Lesson;
  /** The request is one the lesson was checked on, or its sentence with
   *  another value. */
  fit: "whole" | "form";
}

/**
 * The lesson to show for a request, or null. One at most: the agent's own
 * that the running model was measured to be helped by and a person kept
 * (`shown`), whose every tool the turn holds, and which is for this request
 * by its words (`fitsLesson`). Word for word comes before another value,
 * and the person's come first in the pool, so theirs wins over one that
 * shipped. No model is asked and nothing is embedded: a machine with no
 * lesson to show pays one query.
 *
 * `owner` is the agent the turn went to, or null when nobody has been
 * picked yet: then it is any agent's lesson, and the lesson says whose the
 * request is, which is how a turn is routed by it with no router asked
 * (agent.ts). The match is the same either way, exact words or the
 * sentence with another value, so being routed by one is held to what
 * being shown one is. `holds` is told the agent as well, because before a
 * route there is no one set of tools to ask.
 */
export function lessonFor(request: string, owner: string | null, model: string, holds: (tool: string, owner: string) => boolean): Picked | null {
  if (owner !== null && HARNESS_CALLS_FIRST.has(owner)) return null;
  const pool = lessonRows(model)
    .filter(
      (r) =>
        r.shown &&
        (owner === null ? !HARNESS_CALLS_FIRST.has(r.lesson.owner) : r.lesson.owner === owner) &&
        r.lesson.calls.every((c) => holds(c.name, r.lesson.owner)),
    )
    .map((r) => r.lesson);
  let form: Picked | null = null;
  for (const lesson of pool) {
    const fit = fitsLesson(request, lesson);
    if (fit === "whole") return { lesson, fit };
    if (fit === "form") form ??= { lesson, fit };
  }
  return form;
}

/* ----------------------------------------------------------------- export */

/**
 * One of the person's lessons written into a checkout as a draft of a file
 * that could ship, and what has to be redone before it is one. The only way
 * anything of a person's leaves the data folder, and it leaves as a file in
 * a folder they are standing in, which they then read.
 *
 * A draft is `<name>.draft.json`, which the loader passes over: a lesson
 * that ships holds nothing of a real person and has two requests it was
 * measured on, and a lesson made from a real turn has neither yet.
 */
export function exportLesson(id: string, name: string): { file: string; redo: string[] } {
  const row = getDb().prepare(`SELECT * FROM lessons WHERE id = ?`).get(id) as StoredRow | undefined;
  if (!row) throw new LessonRefused(`None of your lessons is called ${id}.`);
  if (!LESSON_LIMITS.id.test(name) || OWN_ID.test(name)) throw new LessonRefused("Give the lesson a name of lower-case letters, digits and hyphens, such as volume-set.");
  const root = shippedLessonsDir();
  if (!existsSync(join(projectRoot, ".git")) || !existsSync(root)) {
    throw new LessonRefused("This is not a checkout of Enio, so there is nowhere for a lesson to be reviewed from. Clone the repository and run this in it.");
  }
  if (shippedLessons().lessons.some((l) => l.id === name)) throw new LessonRefused(`A lesson called ${name} already comes with Enio.`);
  const { lesson } = fromRow(row);
  const redo: string[] = [];
  const held: Array<[string, string]> = [
    ["the request", lesson.task],
    ["the closing line", lesson.closing],
    ...lesson.variations.map((v, i): [string, string] => [`request ${i + 1} to check on`, v]),
    ...lesson.calls.flatMap((c, i): Array<[string, string]> => [[`call ${i + 1}'s result`, c.result], ...leafStrings(c.args).map((l): [string, string] => [`call ${i + 1}'s ${l.key || "argument"}`, l.text])]),
  ];
  for (const [what, text] of held) {
    const why = notForShipping(text);
    if (why) redo.push(`${what}: ${why}`);
  }
  if (lesson.variations.length < 2) redo.push("it needs two requests to check on, each the same kind of request with other values");
  redo.push("do it again on a sample task: made-up names, the example hosts, nothing of yours; then rename the file to end in .json and run the bench on it");
  const dir = join(root, lesson.area);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.draft.json`);
  if (existsSync(file)) throw new LessonRefused(`${file} is already there. Finish or delete it first.`);
  const draft = {
    format: LESSON_FORMAT,
    id: name,
    area: lesson.area,
    owner: lesson.owner,
    task: lesson.task,
    calls: lesson.calls.map((c) => ({ name: c.name, args: c.args, result: c.result })),
    closing: lesson.closing,
    fixtures: lesson.fixtures,
    variations: lesson.variations,
    measured: {},
    reported: {},
    redo,
  };
  writeFileSync(file, `${JSON.stringify(draft, null, 2)}\n`);
  return { file, redo };
}
