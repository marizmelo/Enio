/**
 * What the agent can do, fetched once as data.
 *
 * Deliberately not asked of the model: it only ever sees the tool slice its
 * specialist owns, so it answers "what can you do" with two tools out of
 * eleven. This endpoint knows all of them, costs no tokens, and cannot invent
 * a tool that does not exist.
 */

import { agentBase, agentToken, hasBridge } from "./host.js";

const EMPTY = { tools: [], skills: [], agents: [], servers: [], files: [] };

/** The launcher's "Enable desktop control" click, and "Turn off" on the
 *  This computer page: records the choice server-side and rebuilds the tool
 *  registry, so the tiles flip on the capabilities refetch that follows.
 *  Off had no caller for a long while: the consent was one click to give
 *  and took a hand-edited file to take back. */
export async function setDesktopControl(enabled) {
  const token = await agentToken();
  const res = await fetch(`${agentBase()}/settings/desktop`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ enabled: enabled === true }),
  });
  if (!res.ok) throw new Error(`desktop control returned ${res.status}`);
  return res.json();
}

export const enableDesktopControl = () => setDesktopControl(true);

/**
 * Whether a person's Send works on the computer Enio runs on: the switch
 * on the This computer page and on a message's card. Nothing is sent by
 * it; a message still waits for its own Send. The agent turns it on for
 * its own key only, so from a paired phone this answers with the reason,
 * which is thrown as it came for the caller to show.
 *
 * Every card that is waiting on the switch hears `enio:sending-changed`
 * and looks again, so a switch pressed in Settings is seen under a reply.
 */
/** Whether Send works here now, and whether the variable decides it. Null
 *  when the agent could not say, which is drawn as nothing. */
export async function getSending() {
  try {
    const token = await agentToken();
    const res = await fetch(`${agentBase()}/sending`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) return null;
    const data = await res.json();
    return { enabled: data.enabled === true, fromEnv: data.fromEnv === true };
  } catch {
    return null;
  }
}

export async function setSending(enabled) {
  const token = await agentToken();
  const res = await fetch(`${agentBase()}/sending`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ enabled: enabled === true }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? `the sending switch returned ${res.status}`);
  window.dispatchEvent(new CustomEvent("enio:sending-changed", { detail: { enabled: data.enabled === true } }));
  return data;
}

export async function fetchCapabilities() {
  try {
    const token = await agentToken();
    const res = await fetch(`${agentBase()}/capabilities`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) return EMPTY;
    const all = { ...EMPTY, ...(await res.json()) };
    return hasBridge() ? all : fromAfar(all);
  } catch {
    // The menus just come up empty. This is a nicety on top of a chat box that
    // works without it, so a failure here must not surface as an error.
    return EMPTY;
  }
}

/**
 * What the agent can do, as a window that is not on its computer may offer
 * it (the phone app, a browser).
 *
 * The agent answers for the computer it runs on: it can transcribe, it has
 * a face, it can listen for its name. Each of those is drawn by the Mac
 * app with that computer's microphone, files and second window, and none
 * of them has been made to work from anywhere else. Offered there, each is
 * a button that does nothing. So they are taken out of what the window is
 * told, in the one place it is told, and every control that asks "can
 * Enio do this" hides itself as it does for an agent that cannot.
 *
 * Reading a reply aloud stays: the clip is made by the agent and played by
 * the page, with nothing of the computer's in between.
 */
export function fromAfar(capabilities) {
  const rest = { ...capabilities };
  delete rest.avatar;
  delete rest.voice;
  // The camera is the Mac app's too: its self-view, its permission and the
  // vision model beside it were made for that window and tried nowhere else.
  delete rest.camera;
  const speech = capabilities?.voice?.speech;
  return speech ? { ...rest, voice: { speech } } : rest;
}

/**
 * Replace the trailing "/word" the user is typing with the chosen skill.
 *
 * A slash is only a command as the first token — anywhere else it is a path
 * separator — so this refuses to fire mid-sentence, matching the server's own
 * rule in mentions.ts.
 */
export function applySlash(value, skillName) {
  return `/${skillName} ${value.replace(/^\/\S*\s*/, "")}`;
}

/** Append an @mention, leaving whatever the user already typed intact. */
export function appendMention(value, token) {
  const trimmed = value.replace(/\s+$/, "");
  return trimmed.length > 0 ? `${trimmed} @${token} ` : `@${token} `;
}

/** The "/foo" being typed at the start of the box, or null. */
export function slashQuery(value) {
  const m = /^\/([\w-]*)$/.exec(value);
  return m ? m[1].toLowerCase() : null;
}

/**
 * The "@word" currently being typed at the end of the box, or null.
 *
 * Requires start-of-string or whitespace before the @, matching the server's
 * rule — that is what keeps `user@example.com` from opening a palette halfway
 * through an email address.
 */
export function mentionQuery(value) {
  const m = /(^|\s)@([\w./-]*)$/.exec(value);
  return m ? m[2].toLowerCase() : null;
}

/** Replace the half-typed @token at the end with the chosen one. */
export function completeMention(value, token) {
  return value.replace(/(^|\s)@[\w./-]*$/, `$1@${token} `);
}

const MENTION = /(^|\s)@([\w./-]+)/g;

/**
 * Which attached files the message currently refers to.
 *
 * Derived from the text rather than tracked alongside it, so there is one
 * source of truth. Delete "@notes.txt" by hand and the chip goes with it; the
 * alternative is a list that quietly disagrees with what gets sent.
 *
 * Only known workspace files count — @researcher is an agent and @anything
 * else is just text the server will leave alone.
 */
export function attachedFiles(value, files = []) {
  const known = new Set(files);
  const found = [];
  for (const [, , token] of value.matchAll(MENTION)) {
    if (known.has(token) && !found.includes(token)) found.push(token);
  }
  return found;
}

/** Drop one @mention, leaving the rest of the sentence intact. */
export function removeMention(value, token) {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return value
    .replace(new RegExp(`(^|\\s)@${escaped}(?![\\w./-])\\s?`, "g"), "$1")
    .replace(/\s{2,}/g, " ")
    .trimStart();
}

/** Images get a thumbnail; everything else gets a name and an icon. */
export function isImageName(name) {
  return /\.(png|jpe?g|gif|webp|bmp)$/i.test(name);
}
