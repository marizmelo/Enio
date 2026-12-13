/**
 * Learn how: where a conversation stands when Enio's own model did nothing
 * for a request, and what is kept of a cloud model's answer to "how is
 * this done".
 *
 * The flow, each arrow a person's press:
 *
 *   a reply that proposed nothing, or a plan that failed when it ran
 *     -> a cloud model is asked how (learn.ts, the one file that sends)
 *     -> its answer is kept here as an example, never run, and shown to
 *        the person as it came: they try it, or ask again with a line of
 *        their own
 *     -> the request is asked again of Enio's own model with the example
 *        shown as the call it was (the chat route, `learnedFor`)
 *     -> the plan Enio's own model then proposes goes to the approval card
 *        like any plan, to be read, changed and approved
 *     -> once it has run, it can be saved as a lesson for that sentence.
 *
 * This file sends nothing and asks no model. Every state is read off the
 * trace and the stored plan: which turn was the retry is the id of the
 * lesson the turn recorded as shown (`learn-<turn>`), whether its plan ran
 * is the harness's own outcome turn, and the steps a lesson takes are the
 * ones that ran. Nothing is taken from the caller but which conversation.
 *
 * Only for the first request of a conversation: what a cloud model is sent
 * is the request alone, and a request that leans on a thread ("the other
 * one") cannot be answered from that. And only for the agent that proposes
 * plans, where an example was measured to change what the model does
 * (lesson-store.ts); another agent's call has a result nobody has.
 */
import { asksToAct } from "./agent.js";
import { keepLearned, lessonFromTurn, lessonRow, replaceCalls } from "./lesson-store.js";
import { LESSON_FORMAT, LESSON_LIMITS, LessonRefused, OWN_ID, formsOf, type Lesson, type LessonCall } from "./lessons.js";
import { getDb } from "./memory/db.js";
import { allSpecialists, toolsFor } from "./specialists.js";
import type { Registry } from "./tools/index.js";
import type { ToolDef } from "./types.js";

/** The agent this is for, and the tool an example is a call to. */
export const LEARN_AGENT = "operator";
export const LEARN_TOOL = "propose_plan";

/** How the example is called when it is shown, which is how a retry is
 *  told from any other turn: the trace keeps the id of the lesson shown. */
export const LEARN_ID = /^learn-(\d+)$/;

/** What `propose_plan` hands back when it goes through, as a lesson holds
 *  it: one line. The example's call never ran, so this is the tool's own
 *  sentence and not something that came back. */
const PLAN_SHOWN = "Proposed, not run. The user has been shown this plan and must approve it. Do not try to run it yourself and do not call another tool.";

const same = (a: string, b: string): boolean => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

const firstLine = (text: string, max: number): string => {
  const line = (text.split(/\r?\n/).find((l) => l.trim()) ?? "").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** The plan tool as the agent holds it today, or null when it is withheld
 *  (desktop control off): then there is nothing to learn a call to. */
export function planTool(registry: Registry): ToolDef | null {
  const agent = allSpecialists().find((s) => s.name === LEARN_AGENT);
  return (agent ? toolsFor(agent, registry) : []).find((t) => t.name === LEARN_TOOL) ?? null;
}

/* --------------------------------------------------------------- examples */

export interface Example {
  /** The first turn of the conversation: the one that came to nothing. */
  turnId: number;
  sessionId: string;
  request: string;
  call: { name: string; args: Record<string, unknown> };
  provider: string;
  model: string;
  status: "asked" | "rejected";
  /** How many times a cloud model has been asked for this request. */
  asked: number;
  /** The newest turn of the conversation when the answer in hand arrived:
   *  with no turn after it, the answer has not been tried. A turn's id and
   *  not a time, because an ask and a try can share a millisecond. */
  afterTurn: number;
}

/** The answer in hand for a conversation's first turn, set aside or not. */
export function exampleOf(turnId: number): Example | null {
  const row = getDb().prepare(`SELECT turn_id AS turnId, session_id AS sessionId, request, call, provider, model, status, asked, after_turn AS afterTurn FROM lesson_examples WHERE turn_id = ?`).get(turnId) as
    | (Omit<Example, "call"> & { call: string })
    | undefined;
  if (!row) return null;
  try {
    return { ...row, call: JSON.parse(row.call) as Example["call"], status: row.status === "rejected" ? "rejected" : "asked" };
  } catch {
    return null;
  }
}

/** Keep a cloud model's answer. Called by learn.ts after it has read and
 *  held the answer to the tool's schema; asked again, the newest replaces
 *  the last and is no longer rejected. */
export function saveExample(input: { turnId: number; sessionId: string; request: string; call: Example["call"]; provider: string; model: string }): void {
  const db = getDb();
  const newest = (db.prepare(`SELECT MAX(id) AS id FROM turns WHERE session_id = ?`).get(input.sessionId) as { id: number | null }).id ?? input.turnId;
  db.prepare(
    `INSERT INTO lesson_examples (turn_id, session_id, request, owner, call, provider, model, status, asked, created_at, after_turn) VALUES (?, ?, ?, ?, ?, ?, ?, 'asked', 1, ?, ?)
       ON CONFLICT(turn_id) DO UPDATE SET call = excluded.call, provider = excluded.provider, model = excluded.model, status = 'asked', asked = asked + 1, created_at = excluded.created_at, after_turn = excluded.after_turn`,
  ).run(input.turnId, input.sessionId, input.request, LEARN_AGENT, JSON.stringify(input.call), input.provider, input.model, Date.now(), newest);
}

/** An example as the lesson a turn is shown: the request, the one call, and
 *  the tool's own sentence for what came back. */
export function exampleLesson(example: Example): Lesson {
  const summary = typeof example.call.args.summary === "string" ? example.call.args.summary.replace(/\s+/g, " ").trim() : "";
  const closing = summary ? `I proposed a plan: ${summary}. Approve it to run.` : "I proposed a plan for that. Approve it to run.";
  return {
    format: LESSON_FORMAT,
    id: `learn-${example.turnId}`,
    area: "computer",
    owner: LEARN_AGENT,
    task: example.request,
    calls: [{ name: example.call.name, args: example.call.args, result: PLAN_SHOWN, ends: true }],
    closing: closing.length > LESSON_LIMITS.closing ? "I proposed a plan for that. Approve it to run." : closing,
    fixtures: [],
    variations: [],
    measured: Object.create(null) as Lesson["measured"],
    reported: Object.create(null) as Lesson["reported"],
  };
}

/**
 * The example to show a turn that asks a request again, or null. For the
 * chat route: the window names the turn the example was asked for, and it
 * counts only in that turn's own conversation, for that turn's own request
 * word for word, while the example has not been set aside. Anything else is
 * an ordinary message.
 */
export function learnedFor(turnId: unknown, sessionId: string, request: string): Lesson | null {
  if (typeof turnId !== "number" || !Number.isInteger(turnId) || turnId <= 0) return null;
  try {
    const example = exampleOf(turnId);
    if (!example || example.status !== "asked" || example.sessionId !== sessionId || !same(example.request, request)) return null;
    return exampleLesson(example);
  } catch {
    // Looking one up must not be able to cost the turn.
    return null;
  }
}

/* ------------------------------------------------------------------ state */

export interface PlanStepShown {
  summary: string;
  /** The script, command or action of the step, as text. */
  does: string;
}

/** A cloud model's answer as the person is shown it: who, and its steps. */
export interface AnswerShown {
  by: string;
  model: string;
  summary: string;
  steps: PlanStepShown[];
  /** The same steps as a plan card holds them, when every one is a plain
   *  script: what a person's press puts on the waiting plan. Null when a
   *  step is anything the plan tool would have to compile. */
  asPlan: Array<{ summary: string; script: string; kind: "shell" | "python" | "applescript" }> | null;
}

export type LearnState =
  | { state: "none" }
  /** Nothing was proposed, the plan failed, or the plan made from an
   *  answer is waiting: a cloud model can be asked, or asked again. */
  | {
      state: "ask";
      turn: number;
      request: string;
      why: "nothing" | "failed" | "waiting" | "discarded";
      /** A cloud model has been asked before for this request. */
      again: boolean;
      /** An answer is in hand and has not been tried: no send is needed. */
      ready: boolean;
      /** What was tried and how it failed: sent along when asking again. */
      tried: { call: Record<string, unknown> | null; error: string } | null;
      /** The answer in hand, to be read before anything is tried. */
      answer: AnswerShown | null;
      /** With a plan waiting: whether its steps are the answer's. */
      follows: boolean;
      /** With a plan waiting: which plan, for the card to hand steps to. */
      plan: string | null;
    }
  /** The retry's plan ran: it can be saved as a lesson. */
  | {
      state: "save";
      turn: number;
      request: string;
      steps: PlanStepShown[];
      by: string;
      /** The sentence with its number taken out, when the lesson would also
       *  be shown for another number in that place ("set volume to … percent"). */
      form: string | null;
    }
  /** A lesson of the person's was shown, they changed the plan, it ran. */
  | { state: "update"; turn: number; lesson: string; request: string; steps: PlanStepShown[] }
  /** It ran, and what it was cannot be a lesson. */
  | { state: "cannot"; why: string };

interface TurnRow {
  id: number;
  question: string;
  agent: string;
  said: string;
}

interface StepRow {
  kind: string;
  name: string | null;
  args: string | null;
  output: string | null;
  error: string | null;
}

const stepsShown = (calls: LessonCall[]): PlanStepShown[] => {
  const plan = calls.filter((c) => c.name === LEARN_TOOL).at(-1);
  const steps = Array.isArray(plan?.args.steps) ? (plan!.args.steps as Array<Record<string, unknown>>) : [];
  return steps.map((s) => {
    const { summary, ...rest } = s ?? {};
    const does = Object.entries(rest)
      .filter(([, v]) => typeof v === "string" && v)
      .map(([k, v]) => (k === "shell" || k === "script" || k === "python" ? String(v) : `${k}: ${String(v)}`))
      .join("\n");
    return { summary: String(summary ?? "").trim(), does };
  });
};

const SCRIPT_KINDS = { shell: "shell", python: "python", script: "applescript" } as const;

/** An answer's steps as plain scripts, or null when one is not: a click,
 *  a reminder or an app's own step is compiled by the plan tool, and
 *  nothing here writes script text. */
function asPlanSteps(args: Record<string, unknown>): AnswerShown["asPlan"] {
  const steps = Array.isArray(args.steps) ? (args.steps as Array<Record<string, unknown>>) : [];
  const out: NonNullable<AnswerShown["asPlan"]> = [];
  for (const step of steps) {
    const { summary, ...rest } = step ?? {};
    const keys = Object.keys(rest);
    const key = keys[0] as keyof typeof SCRIPT_KINDS | undefined;
    if (keys.length !== 1 || !key || !Object.hasOwn(SCRIPT_KINDS, key) || typeof rest[key] !== "string" || !(rest[key] as string).trim()) return null;
    out.push({ summary: String(summary ?? "").replace(/\s+/g, " ").trim(), script: rest[key] as string, kind: SCRIPT_KINDS[key] });
  }
  return out.length > 0 ? out : null;
}

const answerShown = (example: Example | null): AnswerShown | null =>
  example && example.status === "asked"
    ? {
        by: example.provider,
        model: example.model,
        summary: typeof example.call.args.summary === "string" ? firstLine(example.call.args.summary, 200) : "",
        steps: stepsShown([{ name: example.call.name, args: example.call.args, result: "" }]),
        asPlan: asPlanSteps(example.call.args),
      }
    : null;

const sameCalls = (a: LessonCall[], b: LessonCall[]): boolean => JSON.stringify(a.map((c) => [c.name, c.args])) === JSON.stringify(b.map((c) => [c.name, c.args]));

/**
 * Where a conversation stands. Read whole on every call, so a window that
 * was reloaded, or a plan approved from somewhere else, is drawn the same.
 */
export function learnState(sessionId: string, registry: Registry, model: string): LearnState {
  const none: LearnState = { state: "none" };
  if (!sessionId) return none;
  const db = getDb();
  const all = db
    .prepare(`SELECT id, question, specialist AS agent, COALESCE(system_prompt, '') AS said FROM turns WHERE session_id = ? ORDER BY id`)
    .all(sessionId) as TurnRow[];
  const real = all.filter((t) => !t.said.startsWith("(harness:"));
  const last = real.at(-1);
  const first = real[0];
  if (!last || !first) return none;
  // One request, however many times it was asked: anything else is a
  // conversation, and the request alone would not say what was meant.
  if (!real.every((t) => same(t.question, last.question))) return none;
  if (last.agent !== LEARN_AGENT || !planTool(registry)) return none;
  const request = last.question.replace(/\s+/g, " ").trim();
  if (!request || request.length > LESSON_LIMITS.task) return none;

  const steps = db.prepare(`SELECT kind, name, args, output, error FROM turn_steps WHERE turn_id = ? ORDER BY seq`).all(last.id) as StepRow[];
  const proposals = steps.filter((s) => s.kind === "tool" && s.name === LEARN_TOOL);
  const proposed = proposals.filter((s) => !s.error && /^Proposed, not run\./.test(s.output ?? "")).at(-1) ?? null;
  const calledAny = steps.some((s) => s.kind === "tool" && s.name !== "read_skill" && !s.error && !/^(?:Refused:|Cannot propose |Error:)/.test(s.output ?? ""));
  let shown = "";
  for (const s of steps) {
    if (s.kind !== "harness" || s.name !== "lesson_shown") continue;
    try {
      shown = String((JSON.parse(s.args ?? "{}") as { id?: unknown }).id ?? "");
    } catch {
      /* an id that cannot be read is no lesson */
    }
  }
  // What became of the plan: the harness's own turn after this one.
  let outcome: { status: string; output: string; planId: string } | null = null;
  for (const t of all.filter((t) => t.id > last.id)) {
    const s = db.prepare(`SELECT args, output FROM turn_steps WHERE turn_id = ? AND kind = 'harness' AND name = 'plan_run' ORDER BY seq LIMIT 1`).get(t.id) as { args: string | null; output: string | null } | undefined;
    if (!s) continue;
    try {
      const said = JSON.parse(s.args ?? "{}") as { status?: unknown; planId?: unknown };
      outcome = { status: String(said.status ?? ""), output: s.output ?? "", planId: typeof said.planId === "string" ? said.planId : "" };
    } catch {
      /* an outcome that cannot be read is no outcome */
    }
  }
  const ran = outcome !== null && (outcome.status === "approved" || outcome.status === "saved");
  const failed = outcome !== null && !ran;
  const example = exampleOf(first.id);
  const tried = (): { call: Record<string, unknown> | null; error: string } => {
    let call: Record<string, unknown> | null = null;
    try {
      const args = JSON.parse(proposed?.args ?? "null") as Record<string, unknown> | null;
      if (args && typeof args === "object" && JSON.stringify(args).length <= LESSON_LIMITS.args) call = args;
    } catch {
      /* a call that cannot be read is not sent */
    }
    return { call, error: firstLine(outcome?.output ?? "", 200) };
  };

  const answer = answerShown(example);

  // The retry: Enio's own model, shown a cloud model's example.
  if (LEARN_ID.test(shown)) {
    if (!example || example.status === "rejected") return none;
    if (db.prepare(`SELECT 1 FROM lessons WHERE turn_id = ?`).get(last.id)) return none;
    if (ran) {
      try {
        const lesson = lessonFromTurn(last.id, registry, "learned");
        const form = formsOf(lesson)[0];
        return { state: "save", turn: last.id, request, steps: stepsShown(lesson.calls), by: example.provider, form: form ? [...form.before, "…", ...form.after].join(" ") : null };
      } catch (err) {
        if (!(err instanceof LessonRefused)) throw err;
        return { state: "cannot", why: err.message };
      }
    }
    // An answer that arrived after this try has not been tried.
    const ready = example.afterTurn >= last.id;
    if (failed) return { state: "ask", turn: first.id, request, why: "failed", again: true, ready, tried: tried(), answer, follows: false, plan: null };
    if (!proposed) return { state: "ask", turn: first.id, request, why: "nothing", again: true, ready, tried: null, answer, follows: false, plan: null };
    // Its plan is waiting to be read. The answer is shown beside it, since
    // Enio's own model does not always write what its example says.
    let mine: PlanStepShown[] = [];
    try {
      mine = stepsShown([{ name: LEARN_TOOL, args: JSON.parse(proposed.args ?? "{}") as Record<string, unknown>, result: "" }]);
    } catch {
      /* a call that cannot be read follows nothing */
    }
    const follows = answer !== null && JSON.stringify(mine.map((s) => s.does)) === JSON.stringify(answer.steps.map((s) => s.does));
    const waiting = db.prepare(`SELECT id FROM plans WHERE session_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1`).get(sessionId) as { id: string } | undefined;
    // Discarded: nothing ran and nothing waits. A discard leaves no outcome
    // turn, so it is read off the plan itself. The answer is still here to
    // be asked about again, or tried once more.
    if (!waiting) return { state: "ask", turn: first.id, request, why: "discarded", again: true, ready, tried: null, answer, follows: false, plan: null };
    return { state: "ask", turn: first.id, request, why: "waiting", again: true, ready, tried: null, answer, follows, plan: waiting.id };
  }

  // A lesson of the person's was shown for its own sentence, they changed
  // the plan before approving, and it ran: the lesson can take what ran.
  if (OWN_ID.test(shown)) {
    if (!ran) return none;
    // Only what the person changed. A model that was shown the lesson and
    // wrote another plan has not corrected anything.
    const changed = db.prepare(`SELECT edited FROM plans WHERE id = ?`).get(outcome!.planId) as { edited: number } | undefined;
    if (!changed?.edited) return none;
    const held = lessonRow(shown, model);
    if (!held || held.pool !== "own" || !same(held.lesson.task, request)) return none;
    try {
      const lesson = lessonFromTurn(last.id, registry, "learned");
      if (sameCalls(lesson.calls, held.lesson.calls)) return none;
      return { state: "update", turn: last.id, lesson: shown, request, steps: stepsShown(lesson.calls) };
    } catch (err) {
      if (!(err instanceof LessonRefused)) throw err;
      return none;
    }
  }
  if (shown) return none;

  // Nothing shown: Enio's own model alone.
  if (example?.status === "rejected") return none;
  const ready = example !== null && example.status === "asked";
  if (failed) return { state: "ask", turn: first.id, request, why: "failed", again: example !== null, ready, tried: tried(), answer, follows: false, plan: null };
  if (!calledAny && !proposed && asksToAct(request)) return { state: "ask", turn: first.id, request, why: "nothing", again: example !== null, ready, tried: null, answer, follows: false, plan: null };
  return none;
}

/* ------------------------------------------------------------------ press */

/**
 * Save what the conversation learned: a new lesson from the retry that ran,
 * or one of the person's lessons given the steps they changed. A person's
 * press, and it takes nothing from the caller: which turn, and what its
 * steps were, are read again here.
 */
export function saveLearned(sessionId: string, registry: Registry, model: string): { lesson: string; updated: boolean } {
  const st = learnState(sessionId, registry, model);
  if (st.state === "save") {
    const lesson = keepLearned(lessonFromTurn(st.turn, registry, "learned"), st.turn, model);
    return { lesson: lesson.id, updated: false };
  }
  if (st.state === "update") {
    replaceCalls(st.lesson, lessonFromTurn(st.turn, registry, "learned").calls);
    return { lesson: st.lesson, updated: true };
  }
  throw new LessonRefused(st.state === "cannot" ? st.why : "There is nothing here to save: the plan has to have been approved and to have run.");
}

/** Set the example aside: nothing more is offered for this conversation. */
export function rejectLearned(sessionId: string): void {
  const db = getDb();
  const first = db
    .prepare(`SELECT MIN(id) AS id FROM turns WHERE session_id = ? AND COALESCE(system_prompt, '') NOT LIKE '(harness:%'`)
    .get(sessionId) as { id: number | null };
  if (first.id === null) return;
  db.prepare(`UPDATE lesson_examples SET status = 'rejected' WHERE turn_id = ?`).run(first.id);
}
