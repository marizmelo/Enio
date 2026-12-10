import { listAssets } from "./assets.js";

/**
 * "Launch the app", said in a conversation that made one.
 *
 * After an evening of the coder building a React app, "launch the app for
 * me" went to the operator: launching an app is its work, and the router
 * is shown the message, not what the conversation made. The operator said
 * it could not, then wrote out a plan to open Notes and type "milk, eggs,
 * bread", the example from its own prompt. Which app was meant is a fact
 * the harness holds: this conversation made a code project, and the
 * message names no app at all. So a closed grammar reads the request and a
 * lookup in the asset store settles it, and the turn is the coder's, the
 * one agent that can run a project's own command.
 *
 * Narrow on purpose. The object is "the app", "the server", "the project"
 * or "the site" with nothing naming it: "launch the Notes app" and "open
 * Chrome" are computer apps and are routed as before, and so is anything
 * the grammar misses. "Open" is not among the verbs, for that reason.
 * And nothing here runs anything: it picks who is asked.
 */
const RUNS_IT =
  /^\s*(?:(?:hey|ok|okay|now)[,\s]+)?(?:please\s+)?(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:launch|run|start|serve|preview|boot(?:\s+up)?|spin\s+up|fire\s+up|bring\s+up)\s+(?:the|my|this|that|our)\s+((?:[\w-]+\s+){0,3})(?:app|application|server|project|site|website)(?:\s+(?:for\s+me|again|now|please|locally|up|in\s+(?:the|my|a)\s+browser))*\s*[.!?]*\s*$/i;
/** Words that say what kind of thing it is, and name nothing. */
const KINDS = new Set(["dev", "development", "web", "local", "new"]);

/**
 * `its` is what the thing this conversation made is called by: the words
 * of its folder, its title and the request it was made for. "Launch the
 * todo app" names the React todo app the way its maker would, and was
 * the owner's second try; "launch the Notes app" names something else,
 * unless a notes app is what was built here.
 */
export function asksToRunMade(text: string, its: ReadonlySet<string> = new Set()): boolean {
  const m = RUNS_IT.exec(text);
  if (!m) return false;
  return m[1]!
    .toLowerCase()
    .split(/[\s-]+/)
    .filter(Boolean)
    .every((w) => KINDS.has(w) || its.has(w));
}

/**
 * The words of the code projects this conversation made, or null when it
 * made none (the asset store's own reading of each folder).
 */
export function madeCodeWords(conversationId: string | null | undefined): Set<string> | null {
  if (!conversationId) return null;
  try {
    const made = listAssets().filter((a) => a.kind === "code" && a.conversation?.id === conversationId);
    if (made.length === 0) return null;
    const words = new Set<string>();
    for (const a of made) {
      // The folder's name without the date and time it opens with.
      const named = `${a.id.replace(/^[\d-]+/, "")} ${a.title ?? ""} ${a.request ?? ""}`;
      for (const w of named.toLowerCase().split(/[^a-z0-9]+/)) if (w.length >= 3) words.add(w);
    }
    return words;
  } catch {
    return null;
  }
}

/** "Launch the app", where the app is one this conversation made. */
export function runsWhatItMade(text: string, conversationId: string | null | undefined): boolean {
  if (!RUNS_IT.test(text)) return false;
  const its = madeCodeWords(conversationId);
  return its !== null && asksToRunMade(text, its);
}
