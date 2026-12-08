/**
 * Whether the conversation is put away beside an app, remembered per app.
 *
 * An app is not always something to talk to: a table being read wants the
 * whole window. So the conversation's column can be closed, and an app
 * opened again comes back the way it was left.
 *
 * Kept in the window's own storage and not with the agent: it is how one
 * window is arranged, like the place a split was dragged to, and nothing
 * the agent does depends on it. Only the apps whose chat is closed are
 * listed, so an app nobody touched, or a storage that cannot be read, is
 * the conversation showing: the way in is never the thing that is lost.
 */
const KEY = "enio.app-chat-closed";

function closedApps() {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(kept) ? kept.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function chatClosedFor(appId) {
  return closedApps().includes(appId);
}

export function rememberChatClosed(appId, closed) {
  try {
    const rest = closedApps().filter((id) => id !== appId);
    localStorage.setItem(KEY, JSON.stringify(closed ? [...rest, appId] : rest));
  } catch {
    // Not kept: the choice still holds for as long as the app is open.
  }
}

/** The key that opens and closes it, as this computer writes it. */
export const CHAT_KEY_LABEL = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "") ? "⌘J" : "Ctrl+J";

/** What stands for "the conversation as last seen": a new message, or more
 *  of the one being written, is a different mark. */
export function chatMark(messages) {
  const last = messages[messages.length - 1];
  return `${messages.length}:${last?.role ?? ""}:${last?.content?.length ?? 0}`;
}
