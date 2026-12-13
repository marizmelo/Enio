/** Handoff runs: the user's own CLI agent, driven by the server as a job. */

const AGENT_BASE = "http://127.0.0.1:8787";

async function call(path, init = {}) {
  const token = await window.maple?.getToken();
  const res = await fetch(`${AGENT_BASE}${path}`, {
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

export const fetchHandoffs = () => call("/handoffs");
export const runHandoff = (path, provider) =>
  call("/handoffs/run", { method: "POST", body: JSON.stringify({ path, provider }) });
/** The arrow under a reply, for an installed CLI: the agent writes the
 *  conversation up as a file and starts the run, in one request. */
export const askFromConversation = (sessionId, request, provider) =>
  call("/handoffs/from-conversation", { method: "POST", body: JSON.stringify({ sessionId, request, provider }) });
export const cancelHandoff = (id) => call(`/handoffs/${id}`, { method: "DELETE" });
export const fetchHandoffAnswer = (id) => call(`/handoffs/${id}/answer`);
export const openSignin = (provider) =>
  call("/handoffs/signin", { method: "POST", body: JSON.stringify({ provider }) });
