/**
 * Pipelines, over the agent's API.
 *
 * Compose returns a draft graph and stores nothing; save/run are separate,
 * deliberate acts. The run endpoint streams RunEvents over SSE — consumed
 * here with the same line-parser shape lib/agent.js uses.
 */

import { agentBase, agentToken } from "./host.js";

async function call(path, init = {}) {
  const token = await agentToken();
  const res = await fetch(`${agentBase()}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body?.error?.message ?? body?.reason ?? `${path} returned ${res.status}`);
  }
  return body;
}

export const listPipelines = () => call("/pipelines").then((d) => d.pipelines);
// With the app that owns it, or null for one of Enio's: which of the two
// kinds of automation it is, and so what its steps may reach.
export const getPipeline = (id) => call(`/pipelines/${id}`).then((d) => ({ ...d.pipeline, app: d.app ?? null }));
export const savePipeline = (fields) =>
  call(fields.id ? `/pipelines/${fields.id}` : "/pipelines", {
    method: "POST",
    body: JSON.stringify(fields),
  }).then((d) => d.pipeline);
export const deletePipeline = (id) => call(`/pipelines/${id}`, { method: "DELETE" });
/** The execution log: past runs with each step's reply, artifacts, error. */
export const listRuns = (id) => call(`/pipelines/${id}/runs`).then((d) => d.runs);
/** Export a vouched pipeline as a skill, so plain chat can find and run it. */
export const savePipelineAsSkill = (id) =>
  call(`/pipelines/${id}/skill`, { method: "POST" }).then((d) => d.skill);
export const composePipeline = (prompt) =>
  call("/pipelines/compose", { method: "POST", body: JSON.stringify({ prompt }) });
/** What a cloud model would be sent to draft this, the mark of that text,
 *  and who holds a key. Sends nothing. */
export const previewAutomation = (prompt) =>
  call("/pipelines/compose/preview", { method: "POST", body: JSON.stringify({ prompt }) });
/** One billed request to the provider named, for the text that was shown.
 *  Returns the draft graph and stores nothing. `signal` ends it. */
export const draftAutomation = (prompt, by, shown, signal) =>
  call("/pipelines/compose/cloud", { method: "POST", body: JSON.stringify({ prompt, by, shown }), signal });
/** An automation changed by describing the change. Returns the proposed
 *  graph ({ nodes, edges }) and stores nothing; a refusal is thrown with
 *  the server's reason, like every other call here. */
export const revisePipelineGraph = (graph, instruction) =>
  call("/pipelines/revise", { method: "POST", body: JSON.stringify({ ...graph, instruction }) });
/** A plan's steps changed by describing the change. Returns the proposed
 *  steps and stores nothing. */
export const revisePlanSteps = (id, steps, instruction) =>
  call(`/plans/${id}/revise`, { method: "POST", body: JSON.stringify({ instruction, steps }) }).then((d) => d.steps);
/** Run one step of a waiting plan as it stands in the editor. The plan
 *  stays waiting. */
export const testPlanStep = (id, index, script, kind) =>
  call(`/plans/${id}/test`, { method: "POST", body: JSON.stringify({ index, script, kind }) });
/**
 * A step in an app on this computer (computer-step.ts on the agent). Each
 * is a press in the editor. Write asks Enio's own model for the scripts
 * and runs nothing; Try runs them now, on this computer, and is what lets
 * a run do the same later; Tried asks whether the text as it stands is
 * what ran. Write and Try answer `ok` with a reason rather than throwing,
 * so a failed try still carries what each script said.
 */
export const writeComputerStep = (app, task, signal) =>
  call("/pipelines/computer-step/write", { method: "POST", body: JSON.stringify({ app, task }), signal });
export const tryComputerStep = (app, scripts) =>
  call("/pipelines/computer-step/try", { method: "POST", body: JSON.stringify({ app, scripts }) });
export const computerStepTried = (app, scripts) =>
  call("/pipelines/computer-step/tried", { method: "POST", body: JSON.stringify({ app, scripts }) }).then((d) => d.tried === true);
/** Mine the trace history for repeated tool sequences; returns unsaved
 *  drafts. Deliberately a POST the user triggers — it embeds real work. */
export const suggestPipelines = () =>
  call("/pipelines/suggest", { method: "POST" }).then((d) => d.drafts);
/** Ask a running pipeline (saved or draft) to stop. The stop lands at the
 *  next safe boundary; the stream reports the rest. */
export const stopPipeline = (id) => call(`/pipelines/${id}/stop`, { method: "POST" });
/** Run a pipeline, invoking onEvent per SSE frame. Resolves when the stream
 *  closes. The caller treats events as the only truth about progress. */
export function runPipeline(id, onEvent, signal, from = null) {
  // A body is sent only to start at one step: `from` is that step and the
  // run whose results stand in for the steps before it.
  return runStream(`/pipelines/${id}/run`, from ? JSON.stringify({ from }) : undefined, onEvent, signal);
}
/** Run an unsaved graph. Same stream; the run_started event carries the
 *  ephemeral id (for stopping) and runId (for adoption on save). */
export function runDraft(graph, onEvent, signal) {
  return runStream("/pipelines/run-draft", JSON.stringify(graph), onEvent, signal);
}

async function runStream(path, body, onEvent, signal) {
  const token = await agentToken();
  const res = await fetch(`${agentBase()}${path}`, {
    method: "POST",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body,
    signal,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error?.message ?? `run returned ${res.status}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let at;
    while ((at = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, at);
      buffer = buffer.slice(at + 2);
      const line = frame.split("\n").find((l) => l.startsWith("data: "));
      if (!line) continue;
      try {
        onEvent(JSON.parse(line.slice(6)));
      } catch {
        /* a malformed frame is dropped, not fatal */
      }
    }
  }
}
