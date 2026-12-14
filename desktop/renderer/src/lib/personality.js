/** The Behavior tab's transport: how Enio replies, and the knobs on it. */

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

export const fetchPersonality = () => call("/personality");
export const setPersonality = (axis, level) =>
  call("/personality", { method: "POST", body: JSON.stringify({ axis, level }) });
export const setCuriosity = (curiosity) =>
  call("/personality", { method: "POST", body: JSON.stringify({ curiosity }) });
