/** The steps behind one reply, read from the agent's trace. Reads only. */

import { agentBase, agentToken } from "./host.js";

/** The turn a reply came from: its agent, how long it took, and each step.
 *  Throws with the agent's own sentence when there is no record. */
export async function fetchSteps(sessionId, question, reply) {
  const token = await agentToken();
  const res = await fetch(`${agentBase()}/memory/steps`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ sessionId, question, reply }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? `HTTP ${res.status}`);
  return data;
}

/** 13450 -> "13.5 s", 22 -> "22 ms", 0 -> "". */
export function tookText(ms) {
  if (!(ms > 0)) return "";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** What a step is called in the list. A harness step is Enio's own act,
 *  never a model's, and is said so. */
export function stepTitle(step) {
  if (step.kind === "tool") return step.name || "a tool";
  if (step.kind === "harness") return `Enio: ${String(step.name || "bookkeeping").replace(/_/g, " ")}`;
  return "The model";
}
