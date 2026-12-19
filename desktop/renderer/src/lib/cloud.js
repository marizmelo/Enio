/** Cloud models: the keys and the model each provider is asked for. */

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

/** What could receive a hand-off, and whether each can. Never a key. */
export const fetchCloud = () => call("/cloud");
/** Save a key, or clear it with an empty string. The key goes one way. */
export const saveCloudKey = (provider, key) =>
  call("/cloud/key", { method: "POST", body: JSON.stringify({ provider, key }) });
/** Whether a key exported in the environment may be used for a provider. */
export const allowCloudEnvKey = (provider, use) =>
  call("/cloud/env", { method: "POST", body: JSON.stringify({ provider, use }) });
export const saveCloudModel = (provider, model) =>
  call("/cloud/model", { method: "POST", body: JSON.stringify({ provider, model }) });
/**
 * Which provider answers the conversation, or null for Enio's own model.
 * While one is set every message, and what Enio's tools return for it, is
 * sent to that provider: the one setting here that is not a single send.
 */
export const saveCloudChat = (provider) =>
  call("/cloud/chat", { method: "POST", body: JSON.stringify({ provider }) });
/**
 * Who is asked how a request is done when Enio's own model is stuck on it,
 * with no press, or null for nobody. The request, the kind of computer and
 * the plan tool's definition are what is sent, once for a request.
 */
export const saveAskWhenStuck = (provider) =>
  call("/cloud/stuck", { method: "POST", body: JSON.stringify({ provider }) });
/** Ask the provider what this key can use: { ok, models } or { ok: false, error }. */
export const checkCloudKey = (provider) => call("/cloud/check", { method: "POST", body: JSON.stringify({ provider }) });

/** Told to every hand-off button when a key or a model changes, so the
 *  list of who can be asked is read again. */
export const CLOUD_CHANGED = "enio:cloud-changed";
