/**
 * What is on this computer and what Enio can do with each thing, over the
 * agent's API. Read-only: nothing here changes a setting. Fetched when the
 * page opens and not kept, because the answer follows what is connected
 * and switched on at that moment.
 */
const AGENT_BASE = "http://127.0.0.1:8787";

export async function getMachine() {
  const token = await window.maple?.getToken();
  const res = await fetch(`${AGENT_BASE}/machine`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message ?? `/machine returned ${res.status}`);
  return body;
}
