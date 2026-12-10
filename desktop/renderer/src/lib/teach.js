/** Teach: a reply put to a bigger model. Writing the file and reading the
 *  answer; the send in between is the hand-off's own (lib/handoffs.js). */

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

/** Writes the file for one reply. Nothing is sent. */
export const writeTeachFile = (sessionId, question, reply, note) =>
  call("/teach", { method: "POST", body: JSON.stringify({ sessionId, question, reply, note }) });

/** What the finished hand-off run says about the turn it was written for. */
export const readTeaching = (runId) => call(`/teach/${runId}`);
