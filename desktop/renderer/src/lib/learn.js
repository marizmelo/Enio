/** Learn how: under a reply where Enio's own model did nothing, a cloud
 *  model can be asked how the request is done. `askHow` is the one call
 *  here that sends anything off this computer, and only on a press. */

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

const post = (path, body, signal) => call(path, { method: "POST", body: JSON.stringify(body), signal });

/** Where the conversation stands: { state: "none" | "ask" | "save" | "update" | "cannot", … } */
export const learnState = (sessionId) => call(`/lessons/learn?session=${encodeURIComponent(sessionId)}`);
/** Asks that provider how, with a line of the person's if they wrote one.
 *  Billed. Answers { turn, request }; the answer itself is in the state. */
export const askHow = (sessionId, by, note, signal) => post("/lessons/learn/ask", { sessionId, by, note }, signal);
export const saveLearned = (sessionId) => post("/lessons/learn/save", { sessionId });
export const rejectLearned = (sessionId) => post("/lessons/learn/reject", { sessionId });
