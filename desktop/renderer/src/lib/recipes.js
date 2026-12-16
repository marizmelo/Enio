/**
 * The recipe list, over the agent's API.
 *
 * Errors carry the script's own output on `detail`, because when a save is
 * refused the useful part is why osascript rejected it — not the status code.
 */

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
  if (!res.ok) {
    const err = new Error(data?.error?.message ?? `${path} returned ${res.status}`);
    err.detail = data?.output ?? "";
    throw err;
  }
  return data;
}

export const listRecipes = () => call("/recipes");

/**
 * Saving runs the script; a failure rejects with the reason on `detail`.
 *
 * `kind` and `safe` go with it. Sending only the summary and the script made
 * the server fill in its defaults for the other two, AppleScript and not
 * safe, so the "safe" tick on the Scripts tab was never stored and a shell
 * or Python script edited there came back as AppleScript. Left undefined
 * they are dropped from the body, which is right for a new script.
 */
export const saveRecipe = (name, { summary, script, kind, safe }) =>
  call(`/recipes/${encodeURIComponent(name)}`, {
    method: "PUT",
    body: JSON.stringify({ summary, script, kind, safe }),
  });

export const deleteRecipe = (name) =>
  call(`/recipes/${encodeURIComponent(name)}`, { method: "DELETE" });

/** The model setting: what runs now, what is installed, and what could be
 *  fetched. The two lists are separate because switching is instant and
 *  downloading is gigabytes. */
export const currentModel = () => call("/model");

/** Starts the fetch and returns once it is running, not once it is done —
 *  poll `modelDownload` for the rest. */
export const downloadModel = (model) =>
  call("/model/download", { method: "POST", body: JSON.stringify({ model }) });

export const modelDownload = () => call("/model/download");

export const cancelModelDownload = () => call("/model/download", { method: "DELETE" });

/** Switching restarts the model server under the agent; this resolves once
 *  the new one is serving, so callers can just await it. */
export const switchModel = (model) =>
  call("/model", { method: "POST", body: JSON.stringify({ model }) });

/** Deletes a model's weights from disk. The selected model is refused by the
 *  server — switch away first. */
export const deleteModel = (model) =>
  call("/model", { method: "DELETE", body: JSON.stringify({ model }) });

/** Whether a vouched-for recipe may run unattended. Separate from desktop
 *  mode: one says whether it can act, the other whether it may act unasked. */
export const automation = () => call("/automation");

export const setAutoRun = (autoRun) =>
  call("/automation", { method: "POST", body: JSON.stringify({ autoRun }) });

/** Take a browser off the ones that show a page without asking. Putting one
 *  on is the press under a page it showed (`/plans/:id/greenlight`), never
 *  a name typed here. */
export const askFirstInBrowser = (page) =>
  call("/automation", { method: "POST", body: JSON.stringify({ page, on: false }) });

/** What is on disk: workspace files, and attachments grouped by conversation. */
export const listFiles = () => call("/files");

/** Removes one file, or a whole conversation's attachments. Returns bytes freed. */
export const removeFile = (path) =>
  call(`/files?path=${encodeURIComponent(path)}`, { method: "DELETE" });

export const removeConversationFiles = (id) =>
  call(`/files?conversation=${encodeURIComponent(id)}`, { method: "DELETE" });
