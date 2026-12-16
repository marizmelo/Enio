/**
 * The apps on this computer Enio hands work to, over the agent's API: which
 * code editor, and "open this there". (Enio's own apps are lib/apps.js.) Every call is a user act -- a button, or a phrase the harness
 * resolved. The agent resolves the path in its own alias grammar and only
 * ever opens what the person attached or Enio wrote.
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
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    // The status rides along: 404 is "that file is gone", which a caller
    // words differently from a refusal.
    const err = new Error(body?.error?.message ?? `${path} returned ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return body;
}

const NONE = { editor: null, choice: "none", editors: [] };
let cached = null;

/** The editor status, fetched once per window and after a change. */
export function getApps() {
  if (!cached) cached = call("/computer/apps").catch(() => NONE);
  return cached;
}

export function invalidateApps() {
  cached = null;
}

export async function setEditor(id) {
  const next = await call("/computer/apps/editor", { method: "POST", body: JSON.stringify({ id }) });
  cached = Promise.resolve(next);
  return next;
}

/** The folder a file is in, as a full path: what a terminal needs. */
export function folderOf(path) {
  return call(`/computer/apps/folder?path=${encodeURIComponent(path)}`).then((d) => d.folder ?? "");
}

/**
 * What a reply made, at that file: its folder in full, whether it is a
 * code project, and the project that folder is already attached to.
 */
export function madeAt(path) {
  return call(`/computer/apps/folder?path=${encodeURIComponent(path)}`).then((d) => ({
    folder: d.folder ?? "",
    code: d.code === true,
    project: d.project ?? null,
  }));
}

/**
 * The made folder as an open code project: the one it is attached to, or a
 * new one. A person's press, and the only way a conversation's folder
 * becomes a project. The conversation moves into it.
 */
export function openAsProject(path, conversationId) {
  return call("/projects/from-made", {
    method: "POST",
    body: JSON.stringify({ path, conversationId: conversationId ?? null }),
  }).then((d) => d.project);
}

/**
 * The store's folder as a full path, asked once: it does not move while
 * the window is open. A failed ask (nothing made yet, so no folder) is not
 * kept, and the next reply asks again.
 */
let store = null;
export function storeFolder() {
  store ??= folderOf("assets").catch(() => {
    store = null;
    return "";
  });
  return store;
}

/**
 * The apps in this computer's Applications folders, for a step of an
 * automation to be in. Read off the disk, so looking asks macOS for no
 * permission.
 */
export function installedApps() {
  return call("/computer/apps/installed").then((d) => d.apps ?? []);
}

/** Open a path (alias grammar) in the editor in effect, or a named one. */
export function openInEditor(path, line, editor) {
  return call("/computer/apps/open", { method: "POST", body: JSON.stringify({ path, line, editor }) });
}
