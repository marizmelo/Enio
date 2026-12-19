/**
 * A run of an automation, as the editor's run panel draws it.
 *
 * One shape for two sources: a run in flight, built up from the executor's
 * events as they arrive, and a past run, read from the row the executor
 * wrote when it ended. The panel draws either the same way, which is the
 * point of it: what a run did is read in one place whether somebody
 * pressed Run a moment ago or a schedule fired it at eight this morning.
 *
 * Nothing here decides anything about a run. Every status, reply and error
 * is the executor's; this file only keeps them in the order they came.
 * Plain functions with no React, so a test can hold them
 * (src/run-view.test.ts).
 */

/** Who started a run, in the words the panel says it in. The keys are the
 *  agent's closed list (RUN_STARTERS in src/pipelines.ts), held to it by a
 *  test; anything else is said as nothing. */
export const STARTED_BY = {
  window: "run by you",
  conversation: "asked for in a conversation",
  schedule: "on its schedule",
  terminal: "from the terminal",
};

export const startedByText = (by) => (typeof by === "string" && Object.hasOwn(STARTED_BY, by) ? STARTED_BY[by] : "");

/** 13450 -> "13.5 s", 22 -> "22 ms", 0 -> "". */
export function tookText(ms) {
  if (!(ms > 0)) return "";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

const blankStep = (nodeId) => ({
  nodeId,
  status: "running", // running | finished | failed | skipped
  reply: "",
  error: "",
  /** Paths of the files the step made. */
  files: [],
  /** The row it wrote in an app, with what its Undo takes. */
  wrote: null,
  /** What taking that row back said. */
  tookBack: "",
  /** Messages it left waiting, as their cards are drawn. */
  messages: [],
  /** The tool it is in now, and every tool it has reached, in order. */
  tool: "",
  tools: [],
  /** The reply as it is being written. Replaced by `reply` at the end. */
  content: "",
  ms: 0,
});

/** A run that has just been started from the window. */
export function newRun(at) {
  return { id: null, startedAt: at, finishedAt: null, status: "running", startedBy: "window", live: true, error: "", steps: [] };
}

const filesOf = (artifacts) => [...new Set((Array.isArray(artifacts) ? artifacts : []).map((a) => a?.path).filter((p) => typeof p === "string" && p))];
const cardsOf = (messages) => (Array.isArray(messages) ? messages.filter((m) => m && typeof m.id === "string") : []);

function withStep(run, nodeId, change) {
  const at = run.steps.findIndex((s) => s.nodeId === nodeId);
  const was = at === -1 ? blankStep(nodeId) : run.steps[at];
  const next = { ...was, ...change(was) };
  return { ...run, steps: at === -1 ? [...run.steps, next] : run.steps.map((s, i) => (i === at ? next : s)) };
}

/**
 * One event of the executor's, taken into the run. `at` is the time it
 * arrived, used only for when the run ended.
 *
 * A step is listed when the executor reaches it, so the list is the order
 * the steps ran in, which is not the order the canvas holds them in.
 */
export function runReducer(run, event, at = 0) {
  if (!run || !event || typeof event.type !== "string") return run;
  if (event.type === "run_started") return { ...run, id: event.runId ?? run.id };
  if (event.type === "run_finished") {
    return {
      ...run,
      id: event.runId ?? run.id,
      status: ["succeeded", "failed", "cancelled"].includes(event.status) ? event.status : "failed",
      finishedAt: at,
      live: false,
      // The route's own failure (a graph that does not validate): no step
      // ran, and this is all there is to say.
      error: typeof event.error === "string" ? event.error : run.error,
      // A step still marked as running when the run ended did not finish.
      steps: run.steps.map((s) => (s.status === "running" ? { ...s, status: "failed", error: s.error || "The run ended before this step did.", tool: "" } : s)),
    };
  }
  if (typeof event.nodeId !== "string") return run;
  const id = event.nodeId;
  if (event.type === "node_started") return withStep(run, id, () => blankStep(id));
  if (event.type === "node_tool") {
    return withStep(run, id, (s) => ({ tool: String(event.tool ?? ""), tools: event.tool ? [...s.tools, String(event.tool)] : s.tools }));
  }
  if (event.type === "node_content") return withStep(run, id, (s) => ({ content: s.content + String(event.content ?? "") }));
  if (event.type === "node_finished") {
    return withStep(run, id, () => ({
      status: "finished",
      reply: String(event.reply ?? ""),
      files: filesOf(event.artifacts),
      wrote: event.wrote ?? null,
      tookBack: "",
      messages: cardsOf(event.messages),
      tool: "",
      content: "",
      ms: event.ms > 0 ? event.ms : 0,
    }));
  }
  if (event.type === "node_failed") {
    return withStep(run, id, () => ({
      status: "failed",
      error: String(event.error ?? "No reason was given."),
      messages: cardsOf(event.messages),
      tool: "",
      content: "",
      ms: event.ms > 0 ? event.ms : 0,
    }));
  }
  if (event.type === "node_skipped") {
    return withStep(run, id, () => ({ status: "skipped", error: String(event.reason ?? ""), tool: "", content: "" }));
  }
  return run;
}

/** A past run, from the row the executor wrote (GET /pipelines/:id/runs). */
export function runFromRecord(record) {
  if (!record || typeof record !== "object") return null;
  const results = Array.isArray(record.nodeResults) ? record.nodeResults : [];
  return {
    id: record.id ?? null,
    startedAt: record.startedAt ?? 0,
    finishedAt: record.finishedAt ?? null,
    status: ["succeeded", "failed", "cancelled", "running"].includes(record.status) ? record.status : "failed",
    startedBy: record.startedBy ?? null,
    live: false,
    error: "",
    steps: results
      .filter((r) => r && typeof r.nodeId === "string")
      .map((r) => ({
        ...blankStep(r.nodeId),
        status: ["finished", "failed", "skipped"].includes(r.status) ? r.status : "failed",
        reply: String(r.reply ?? ""),
        error: String(r.error ?? ""),
        files: filesOf(r.artifacts),
        wrote: r.wrote ?? null,
        messages: cardsOf(r.messages),
        ms: r.ms > 0 ? r.ms : 0,
      })),
  };
}

/** A row a step wrote was taken back, or the attempt said why not. */
export function tookBack(run, nodeId, said) {
  if (!run) return run;
  return withStepIfThere(run, nodeId, () => ({ wrote: null, tookBack: said }));
}

function withStepIfThere(run, nodeId, change) {
  return run.steps.some((s) => s.nodeId === nodeId) ? withStep(run, nodeId, change) : run;
}

/**
 * The run in one line. `total` is how many steps the automation has, for a
 * run in flight; a past run counts the steps it recorded, because the
 * automation may have gained or lost steps since.
 */
export function runSummary(run, total = 0) {
  if (!run) return "";
  const finished = run.steps.filter((s) => s.status === "finished").length;
  const of = run.live ? Math.max(total, run.steps.length) : run.steps.length;
  const steps = `${finished} of ${of} step${of === 1 ? "" : "s"} finished`;
  if (run.status === "running") {
    if (!run.live) return "This run did not record how it ended.";
    const now = run.steps.length;
    return now === 0 ? "Starting…" : `Running step ${now} of ${of}…`;
  }
  if (run.steps.length === 0) return run.error ? "It did not start." : "Nothing ran.";
  if (run.status === "succeeded") return `Ran: ${steps}.`;
  if (run.status === "cancelled") return `Stopped by you: ${steps}.`;
  return `Did not finish: ${steps}.`;
}

/** How a past run reads in the list of runs, without its date. */
export function runWord(status) {
  return status === "succeeded" ? "ran" : status === "cancelled" ? "stopped" : status === "running" ? "did not record its end" : "did not finish";
}

/** What a step that did not run says for itself. */
export function skippedText(step) {
  return step?.error ? `Not run: ${step.error}.` : "Not run.";
}

/** Whether anything a run left still needs the person: a message waiting
 *  to be sent. The panel opens itself for these. */
export function leftWaiting(run) {
  return Boolean(run) && run.steps.some((s) => s.messages.some((m) => (m.status ?? "pending") === "pending"));
}
