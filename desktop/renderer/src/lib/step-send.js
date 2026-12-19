/**
 * What becomes of the message a mail step writes: the choices a person
 * has on the step, and what each is said to do.
 *
 * The agent holds the list (STEP_SENDS in src/step-send.ts) and decides
 * everything at the run; this is the menu and its sentences. The two lists
 * and the reading of a step's addresses are held together by
 * step-send.test.ts.
 */
export const SEND_CHOICES = [
  { id: "", label: "Wait for my Send" },
  { id: "notify", label: "Tell me when it is ready" },
  { id: "send", label: "Send without asking" },
];

export const isSendChoice = (value) => value === "notify" || value === "send";

/** The addresses written in the step's own box, as the agent reads them. */
export function addressesOnStep(prompt) {
  const found = String(prompt ?? "").match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g) ?? [];
  return [...new Set(found.map((a) => a.toLowerCase()))];
}

/** The line on the step's node, or "" for a step that waits. */
export const sendMark = (choice) =>
  choice === "send" ? "Sends without asking" : choice === "notify" ? "Tells you when it is ready" : "";

/**
 * What the choice means, said under the menu. For "send" it names who the
 * run may send to, read off the step's own words, because that is the
 * whole of what it may do.
 */
export function sendNote(choice, prompt, sendingOn) {
  if (choice === "notify") {
    return "The message waits for your Send, as before. When this automation runs on its schedule, a notification says a message is waiting.";
  }
  if (choice !== "send") return "";
  const to = addressesOnStep(prompt);
  const who =
    to.length === 0
      ? "No address is written in this step's box yet, so nothing would be sent: write who it goes to there."
      : `Only to ${to.join(", ")}, the ${to.length === 1 ? "address" : "addresses"} written in this step's box; a message to anybody else waits for your Send.`;
  const off = sendingOn ? "" : " Sending is off on this computer, so until it is on the message waits.";
  return `Every run sends the message this step writes, a scheduled run included, and nobody reads it first. ${who}${off}`;
}

/** The longest subject a step may be set to (SUBJECT_CHARS in src/pipelines.ts). */
export const SUBJECT_CHARS = 200;

/** A subject as it is saved: one line, trimmed, or "" for none. */
export const subjectOf = (value) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, SUBJECT_CHARS);
