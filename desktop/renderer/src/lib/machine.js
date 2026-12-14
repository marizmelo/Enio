/**
 * What is on this computer and what Enio can do with each thing, over the
 * agent's API. Read-only: nothing here changes a setting. Fetched when the
 * page opens and not kept, because the answer follows what is connected
 * and switched on at that moment.
 */
import { agentBase, agentToken } from "./host.js";

export async function getMachine() {
  const token = await agentToken();
  const res = await fetch(`${agentBase()}/machine`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message ?? `/machine returned ${res.status}`);
  return body;
}
