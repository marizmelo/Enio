/**
 * What becomes of the message a mail step wrote, when the step says.
 *
 * A step of an automation writes a message and a person sends it: that is
 * the rule, and it is what a step does unless a person set it otherwise.
 * The owner's morning briefing ran on a schedule, wrote its message, and
 * the message sat in the outbox with nothing saying so: "it seems I have
 * to press send email every time; because it is a scheduled automation,
 * will it work?" It would not have. Asked which of two ways out they
 * wanted, they asked for both as a setting on the step (19 December 2026):
 *
 *   notify   the message waits as before, and a run nobody is at says so
 *            in a notification.
 *   send     the run sends the message it wrote, with no press.
 *
 * The second is the one path to sendDraft that is not a person's press on
 * that message, so it is narrow, and every part of it is a fact the
 * harness holds:
 *
 * - Only a person sets it. `send` on a step is a field like `account`: no
 *   model's draft carries it, the composer's schema has none, and a
 *   described change that makes the step another kind drops it.
 * - Only to an address written on the step itself, in the person's own
 *   words there. What flowed in names nobody: a page the step before read
 *   must not be able to choose who is written to.
 * - Only one message. Two under one step send neither.
 * - Only while sending is on for this computer, by the switch a person
 *   made; this turns nothing on. And sendDraft asks everything it asks of
 *   a press: the allow-list, the account, the revision.
 * - Never a fallback and never retried: what cannot be sent waits for a
 *   Send, with the reason kept on the message and said under the step.
 *
 * What it costs is said where the setting is made: the words that go are
 * the ones a model wrote that morning, and nobody read them first.
 *
 * Reached by the executor and nothing else (step-send.test.ts walks the
 * sources): no tool, turn or route names this file.
 */
import { getDraft, noteOnDraft, renderDraft, sendDraft, type Draft } from "./outbox.js";
import { sendingOn } from "./sending.js";

export const STEP_SENDS = ["notify", "send"] as const;
export type StepSend = (typeof STEP_SENDS)[number];
export const isStepSend = (value: unknown): value is StepSend =>
  typeof value === "string" && (STEP_SENDS as readonly string[]).includes(value);

/** The addresses a person wrote on the step, as written there, lowercased. */
export function addressesOnStep(prompt: string): string[] {
  const found = String(prompt ?? "").match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g) ?? [];
  return [...new Set(found.map((a) => a.toLowerCase()))];
}

export const SENT_BY_RUN = "A run sent this with no press: its step is set to send without asking.";

/** Why this run may not send these messages, or null when it may. */
export function cannotSendFromStep(prompt: string, waiting: Draft[]): string | null {
  if (waiting.length !== 1) return `The step wrote ${waiting.length} messages, and a run sends one.`;
  const on = addressesOnStep(prompt);
  if (on.length === 0) return "No address is written on the step, and a run sends only to an address written there.";
  const draft = waiting[0]!;
  const to = [...draft.to, ...draft.cc];
  if (to.length === 0) return "The message is addressed to nobody.";
  const other = to.find((a) => !on.includes(a.toLowerCase()));
  if (other) return `It is addressed to ${other}, which is not an address written on the step.`;
  if (!sendingOn()) return "Sending is switched off on this computer.";
  return null;
}

type Tell = (title: string, body: string) => Promise<void>;

/** The notification, through the one function that raises one. Imported
 *  when it is needed: that file reaches the turn loop, which reaches the
 *  executor, which reaches this one. */
const tellPerson: Tell = async (title, body) => {
  const { notifyDesktop } = await import("./heartbeat.js");
  await notifyDesktop(title, body);
};

export interface Settled {
  /** What became of the message, as a sentence of the harness's, or "". */
  said: string;
  /** Whether the run sent it. */
  sent: boolean;
  /** For a message the run sent: the step's reply, written again from the
   *  message as it went. The turn's own reply says "It has not been sent"
   *  and that it is waiting, which stopped being true after the turn. */
  reply?: string;
}

/**
 * Called once a mail step has finished, with the messages it left
 * waiting. Never throws: a message that could not be settled is a message
 * still waiting, which is what every step's was before this.
 */
export async function settleStepMessages(
  opts: {
    send: StepSend;
    /** The step's own words, as stored. */
    prompt: string;
    waiting: Draft[];
    /** A run nobody is at: a schedule's. Only then is anybody told. */
    unattended: boolean;
    /** The automation's name, for the notification. */
    automation: string;
  },
  tell: Tell = tellPerson,
): Promise<Settled> {
  try {
    if (opts.waiting.length === 0) return { said: "", sent: false };
    const name = opts.automation.trim() || "An automation";
    const whom = [...new Set(opts.waiting.flatMap((d) => d.to))].slice(0, 3).join(", ") || "somebody";
    const where = `Open Automations, ${name}, to read it and send it.`;

    if (opts.send === "notify") {
      if (!opts.unattended) return { said: "", sent: false };
      await tell(name, `A message to ${whom} is written and waiting. ${where}`).catch(() => {});
      return { said: "A notification said it is waiting for your Send.", sent: false };
    }

    let why = cannotSendFromStep(opts.prompt, opts.waiting);
    if (!why) {
      const draft = opts.waiting[0]!;
      const done = await sendDraft(draft.id, draft.revision);
      if (done.ok) {
        noteOnDraft(draft.id, SENT_BY_RUN);
        const said = `Sent to ${[...draft.to, ...draft.cc].join(", ")} by this run, with no press: the step is set to send without asking.`;
        return { said, sent: true, reply: `${said}\n\n${renderDraft(done.draft)}` };
      }
      why = done.message;
    }
    for (const d of opts.waiting) {
      if (getDraft(d.id)?.status === "pending") noteOnDraft(d.id, `A run was set to send this without asking and did not: ${why}`);
    }
    if (opts.unattended) await tell(name, `A message to ${whom} was not sent: ${why} ${where}`).catch(() => {});
    return { said: `Not sent by this run: ${why} It is waiting for your Send.`, sent: false };
  } catch (err) {
    return { said: `Not sent by this run: ${(err as Error).message} It is waiting for your Send.`, sent: false };
  }
}
