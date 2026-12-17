import { anyBrowser, isBrowser } from "./browsers.js";

/**
 * Whether the person asked for this app to be opened.
 *
 * open_app runs as soon as it is called, and the model calls it on the
 * way to other things: asked to "check the browser for my email" it
 * opened one (the wrong one), and the person learned of it when the
 * window appeared. Opening is easy to undo, which is why it was never
 * gated; that the person did not choose it is a different complaint, and
 * the one they made. So an app-open they did not ask for is put to them
 * as a plan (tools/desktop.ts), and this is the test for "asked".
 *
 * Asked: the message has a word for opening, and names the app -- by a
 * word of its name, or as "the browser" for a browser. "Open it" counts
 * when the reply before named the app, which is what follows "I would
 * open Notes". A check of words, not a judgement: it leans towards the
 * plan, and a plan costs one press.
 */
const OPEN_WORD = /\b(?:open|launch|start|switch(?:\s+over)?\s+to|bring\s+up|pull\s+up|fire\s+up|go\s+to|show\s+me|take\s+me\s+to)\b/i;
const NOT_A_NAME = new Set(["app", "the", "and", "for", "google", "microsoft", "apple", "adobe", "desktop", "pro"]);
export function openAsked(message: string, app: string, lastReply = ""): boolean {
  const verb = OPEN_WORD.exec(message);
  if (!verb) return false;
  // What follows the word for opening: "is Chrome why my laptop won't
  // start" names the app and asks for nothing to be opened. "Run" and
  // "load" are not in the list at all -- "run the numbers" is not Numbers.
  const text = message.toLowerCase();
  const after = text.slice(verb.index + verb[0].length);
  const parts = app.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const names = parts.filter((w) => w.length >= 3 && !NOT_A_NAME.has(w));
  // A name with no word that long is matched whole ("open TV and play
  // the next episode" asked for TV), and so is the way a long name is
  // typed: joined, or as initials and its last word ("vscode").
  if (names.length === 0 && parts.join("").length >= 2) names.push(parts.join(" "));
  if (parts.length > 1) names.push(parts.join(""), parts.slice(0, -1).map((w) => w[0]).join("") + parts.at(-1)!);
  const named = (where: string) => names.some((w) => new RegExp(`\\b${w}\\b`).test(where));
  if (named(after)) return true;
  if (/\bbrowser\b/.test(after) && (anyBrowser(app) || isBrowser(app))) return true;
  return /\b(?:open|launch|start)\s+(?:it|that|this|them)\b/.test(text) && named(lastReply.toLowerCase());
}

// Kept in a file of its own so a plan's run can ask it (hidden-screen.ts)
// without importing the turn loop; agent.ts re-exports it for its callers.
