/**
 * Where Enio works, over the agent's API: on the person's screen, or on a
 * hidden screen of its own (src/hidden-screen.ts).
 *
 * The agent holds the screen and decides what goes on it; the window only
 * says what is there and carries the switch and Bring here. An agent too
 * old to have the routes answers 404, and every caller takes that as "no
 * hidden screen", so nothing is drawn.
 *
 *   enio:screen-changed   the switch or a Bring here pressed somewhere in
 *                         this window → the indicator and the switch look again
 */
import { agentBase, agentToken } from "./host.js";

async function call(path, init = {}) {
  const token = await agentToken();
  const res = await fetch(`${agentBase()}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 404 && path === "/screen") return null;
  if (!res.ok) throw new Error(data?.error?.message ?? `${path} returned ${res.status}`);
  return data;
}

/** { where, status, reason, can, apps: [{pid, name, windows, full?}], working, elsewhere }, or null. */
export const screenNow = () => call("/screen");
/** "hidden" or "mine"; answers with the state after. */
export const setScreenWhere = (where) => call("/screen", { method: "POST", body: JSON.stringify({ where }) });
/** One app by name, or every one with none. */
export const bringHere = (app = null) => call("/screen/bring", { method: "POST", body: JSON.stringify(app ? { app } : {}) });

export const screenChanged = () => window.dispatchEvent(new CustomEvent("enio:screen-changed"));

/** The state to show the moment the switch is pressed, before the agent
 *  answers: being made can take seconds, and a switch that sat there said
 *  nothing about it. */
export const pressed = (state, where) =>
  state && { ...state, where, ...(where === "hidden" ? { status: "starting", reason: null } : {}) };

/** Whether a screen that failed can be tried again: one this computer
 *  cannot make at all fails the same way every time, and so does one
 *  another Enio holds, and the agent says neither can be had (`can`). */
export const canTryAgain = (state) => Boolean(state?.can && state.where === "hidden" && state.status === "failed");

/** What the switch and the indicator say about the screen, in one line.
 *  Away from the computer (the phone, a browser) "your screen" is not where
 *  the person is: the words say the computer's. A screen that failed is not
 *  tried again by itself, so the line does not promise it will be. */
export function screenLine(state, { atComputer = true } = {}) {
  if (!state) return "";
  const theirs = atComputer ? "your screen" : "the computer's screen";
  if (!state.can) return `${atComputer ? "No hidden screen here" : "No hidden screen on the computer Enio runs on"}: ${state.reason ?? "one cannot be made here"}.`;
  if (state.where !== "hidden") return `Enio works on ${theirs}.`;
  if (state.status === "starting") return "Making the hidden screen…";
  if (state.status !== "on") return `The hidden screen isn't working: ${state.reason ?? "it did not start"}. Enio is working on ${theirs} instead.`;
  if (state.working) return "Enio is working on the hidden screen now.";
  return "Enio works on the hidden screen, out of your way.";
}
