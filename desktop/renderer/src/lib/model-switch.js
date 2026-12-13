// One way to load another model on this computer, for the two places a
// person can ask for it: the model menu in the bar, and the list of local
// models in Connections.
//
// It was a function of the menu's, handed down to the dialog the menu
// drew. The list is now a tab of Connections, which the menu does not
// draw, so the switch is a function of neither and each hears how it went
// from the window: the menu says "switching…" for a switch the list
// started, and the list marks the model the menu loaded. Whoever derives
// something from the running model (the upgrade suggested under a reply)
// already listened for the second of these events.

import { switchModel } from "./recipes.js";

export const MODEL_SWITCHING = "enio:model-switching";
export const MODEL_SWITCHED = "enio:model-switched";
export const MODEL_SWITCH_FAILED = "enio:model-switch-failed";

// A switch stops one model server and starts another, about a minute.
// A second one asked for meanwhile is refused here and not queued: the
// press that asked is under a row that says "switching…".
let running = null;

/** The model being loaded now, or null. */
export const switchingTo = () => running;

/**
 * Loads `id` and resolves when it answers. Rejects with the agent's own
 * sentence when it cannot (the agent has put the old model back by then).
 * `how` is for the test, which has no agent and no window.
 */
export async function switchLocalModel(id, how = {}) {
  const ask = how.switchModel ?? switchModel;
  const target = how.target ?? window;
  const say = (type, detail) => target.dispatchEvent(new CustomEvent(type, { detail }));
  if (running) throw new Error("Another model is still loading. Try again when it is done.");
  running = id;
  say(MODEL_SWITCHING, { id });
  try {
    await ask(id);
  } catch (err) {
    running = null;
    say(MODEL_SWITCH_FAILED, { id, message: String(err?.message ?? err) });
    throw err;
  }
  running = null;
  say(MODEL_SWITCHED, { id });
}
