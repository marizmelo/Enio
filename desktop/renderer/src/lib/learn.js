/** Learn how: under a reply where Enio's own model did nothing, or beside a
 *  plan it is not sure of, a cloud model can be asked how the request is
 *  done. `askHow` sends on a press; `askHowUnpressed` is the same send
 *  with no press, which the agent allows only while the person has that
 *  turned on. Nothing else here sends anything off this computer. */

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

const post = (path, body, signal) => call(path, { method: "POST", body: JSON.stringify(body), signal });

/** Where the conversation stands: { state: "none" | "ask" | "save" | "update" | "cannot", … } */
export const learnState = (sessionId) => call(`/lessons/learn?session=${encodeURIComponent(sessionId)}`);
/** Asks that provider how, with a line of the person's if they wrote one.
 *  Billed. Answers { turn, request }; the answer itself is in the state. */
export const askHow = (sessionId, by, note, signal) => post("/lessons/learn/ask", { sessionId, by, note }, signal);
/** The same with no press: only while "ask by itself when stuck" is on,
 *  to the provider that setting names, once for a request. The agent
 *  decides whether it may be sent; this only asks it to. */
export const askHowUnpressed = (sessionId, signal) => post("/lessons/learn/ask", { sessionId, auto: true }, signal);
export const saveLearned = (sessionId) => post("/lessons/learn/save", { sessionId });
export const rejectLearned = (sessionId) => post("/lessons/learn/reject", { sessionId });
