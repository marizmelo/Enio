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
  /** The cloud model that answered it, as the agent named it, or "". */
  by: "",
  /** What the run did with the message it wrote, in the agent's sentence,
   *  when the step is set to send or to tell; "" otherwise. */
  mail: "",
  /** Not run in this run: what an earlier run left of it, which the steps
   *  that did run started from. */
  carried: false,
  /** The tool it is in now, and every tool it has reached, in order. */
  tool: "",
  tools: [],
  /** The reply as it is being written. Replaced by `reply` at the end. */
  content: "",
  ms: 0,
});

/**
 * A run that has just been started from the window. `from` is the step it
 * starts at when that is not the first, and `planned` how many steps it
 * will run then: fewer than the automation has.
 */
export function newRun(at, from = null, planned = 0) {
  return { id: null, startedAt: at, finishedAt: null, status: "running", startedBy: "window", live: true, error: "", steps: [], from, planned };
}

/**
 * Whether a run can start at one step of the canvas, as "" or the reason
 * it cannot. The agent decides (startingAt in pipelines.ts) and reads the
 * earlier run from its own record; this is the same rule asked early, so
 * the button says why before it is pressed.
 *
 * The step and everything after it run. Each step that feeds one of those
 * from outside has to have finished in the run that is shown, because its
 * output there is what they start from.
 */
export function cannotStartAt(nodeId, edges, run) {
  const links = Array.isArray(edges) ? edges : [];
  const only = stepsFrom(nodeId, links);
  const feeds = links.filter((e) => only.has(e.to) && !only.has(e.from)).map((e) => e.from);
  if (feeds.length === 0) return "";
  if (!run || !run.id) return "Run the whole automation once first: the steps before this one have no output yet.";
  if (run.live) return "A run is under way.";
  const done = new Set(run.steps.filter((s) => s.status === "finished").map((s) => s.nodeId));
  return feeds.every((id) => done.has(id)) ? "" : "A step before this one did not finish in the run shown. Run the whole automation, or start from that step.";
}

/** A step and every step downstream of it, by id. */
export function stepsFrom(nodeId, edges) {
  const only = new Set([nodeId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const e of Array.isArray(edges) ? edges : []) {
      if (only.has(e.from) && !only.has(e.to)) {
        only.add(e.to);
        grew = true;
      }
    }
  }
  return only;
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
  if (event.type === "run_started") return { ...run, id: event.runId ?? run.id, from: typeof event.from === "string" ? event.from : (run.from ?? null) };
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
  if (event.type === "node_carried") {
    return withStep(run, id, () => ({
      ...blankStep(id),
      status: "finished",
      reply: String(event.reply ?? ""),
      files: filesOf(event.artifacts),
      by: typeof event.by === "string" ? event.by : "",
      carried: true,
    }));
  }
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
      by: typeof event.by === "string" ? event.by : "",
      mail: typeof event.mail === "string" ? event.mail : "",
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
    from: typeof record.from === "string" ? record.from : null,
    planned: 0,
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
        by: typeof r.by === "string" ? r.by : "",
        mail: typeof r.mail === "string" ? r.mail : "",
        carried: r.carried === true,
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
export function runSummary(run, total = 0, fromTitle = "") {
  if (!run) return "";
  // A step kept from an earlier run was not run in this one, and is not
  // counted as if it had been.
  const ran = run.steps.filter((s) => !s.carried);
  const finished = ran.filter((s) => s.status === "finished").length;
  const of = run.live ? Math.max(run.from ? run.planned || 0 : total, ran.length) : ran.length;
  const steps = `${finished} of ${of} step${of === 1 ? "" : "s"} finished`;
  if (run.status === "running") {
    if (!run.live) return "This run did not record how it ended.";
    const now = ran.length;
    return now === 0 ? "Starting…" : `Running step ${now} of ${of}…`;
  }
  if (ran.length === 0) return run.error ? "It did not start." : "Nothing ran.";
  if (run.status === "succeeded") return run.from ? `Ran from ${fromTitle ? `"${fromTitle}"` : "a later step"}: ${steps}.` : `Ran: ${steps}.`;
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

/* ------------------------------------------------ addresses in a reply */

/**
 * What a finished step said, as the panel prints it. A step that left a
 * message waiting said the message over again, as the text it was written
 * in ("From: …", then the body with its ** marks), above the card that
 * shows it drawn; the owner read that as markdown about to be sent. So of
 * such a step only its first paragraph is printed, which is the agent's
 * own line that a message was written and not sent, and the card under it
 * is the message.
 */
export function saidShown(step) {
  const reply = String(step?.reply ?? "").trim();
  if (!reply || !Array.isArray(step?.messages) || step.messages.length === 0) return reply;
  return reply.split(/\n[ \t]*\n/)[0].trim();
}

/**
 * A step's reply cut into plain text and the web addresses in it, so the
 * panel can draw each address as something to press.
 *
 * The reply is still plain text: nothing of markdown is read, and no link
 * of the window's own (a panel, a terminal button) is made, because those
 * have their handlers in a conversation. An address is the one thing a
 * person cannot use as text: the owner's run listed five and none could
 * be opened. What is pressed is what is read, the address itself, never
 * words with another address behind them. http and https only.
 */
export function withAddresses(text) {
  const all = String(text ?? "");
  const parts = [];
  let at = 0;
  for (const found of all.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    let address = found[0];
    // What a sentence or markdown put after it is not part of it: a full
    // stop, an asterisk, a closing bracket that nothing in it opened.
    for (;;) {
      const cut = address.replace(/[.,;:!?*_'"]+$/, "");
      const closes = /[)\]]$/.test(cut) && !cut.includes(cut.endsWith(")") ? "(" : "[");
      const next = closes ? cut.slice(0, -1) : cut;
      if (next === address) break;
      address = next;
    }
    if (!/^https?:\/\/[^/?#\s]/i.test(address)) continue;
    if (found.index > at) parts.push({ text: all.slice(at, found.index) });
    parts.push({ text: address, href: address });
    at = found.index + address.length;
  }
  if (at < all.length) parts.push({ text: all.slice(at) });
  return parts;
}
