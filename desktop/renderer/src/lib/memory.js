/** The Memory dialog's transport: what memory holds, and the ways to prune it. */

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
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? `HTTP ${res.status}`);
  return data;
}

export const fetchMemory = () => call("/memory");
export const fetchMemoryGraph = (limit = 150) => call(`/memory/graph?limit=${limit}`);
export const forgetFact = (id) => call(`/memory/facts/${id}`, { method: "DELETE" });
export const pinFact = (id, pinned) =>
  call(`/memory/facts/${id}`, { method: "POST", body: JSON.stringify({ pinned }) });
export const forgetPreference = (id) =>
  call(`/memory/preferences/${id}`, { method: "DELETE" });
export const forgetSummary = (sessionId) =>
  call(`/memory/summaries/${sessionId}`, { method: "DELETE" });
export const forgetGap = (id) => call(`/memory/gaps/${id}`, { method: "DELETE" });

/** About Enio: the lines the person wrote about him. Every answer is the
 *  whole list, with the name the lines begin with. */
export const fetchAboutEnio = () => call("/memory/enio");
export const addAboutEnio = (text) =>
  call("/memory/enio", { method: "POST", body: JSON.stringify({ text }) });
export const forgetAboutEnio = (id) => call(`/memory/enio/${id}`, { method: "DELETE" });

/** "Remember this": the reply reduced to candidate facts, for the user to
 *  read and prune. Nothing is written by this call. */
export const distilFacts = (question, answer) =>
  call("/memory/distil", { method: "POST", body: JSON.stringify({ question, answer }) });

/** Writes exactly the facts the user approved, tagged to the conversation
 *  so they die with it if it is later forgotten. */
export const rememberFacts = (facts, sessionId, origin) =>
  call("/memory/facts", { method: "POST", body: JSON.stringify({ facts, sessionId, origin }) });
