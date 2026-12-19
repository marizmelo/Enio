import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";

/**
 * Whether a person's Send works on this computer.
 *
 * Nothing here sends and nothing here lets a model send: send_email still
 * writes a row in the outbox and ends the turn, and the one code that
 * reaches a transport is sendDraft, behind a person's press (outbox.ts)
 * or, for a mail step a person set to send without asking, called by the
 * executor once the step has ended (step-send.ts).
 * This is the switch that press is held to.
 *
 * It was ENIO_EMAIL_SEND=1 and a restart, and nothing else. The owner met
 * it as a sentence on a message card ("Start Enio with ENIO_EMAIL_SEND=1
 * to send") and asked for a way to turn it on from Settings and from the
 * card. So it is kept like desktop control is: the variable when it is
 * set, and otherwise a switch a person pressed, recorded machine-wide. It
 * is a consent given on the computer it is for, so it lives in the machine
 * state dir, which is not exported and not loaded.
 *
 * Only a person turns it on. The route that writes it answers Enio's own
 * key alone when turning it on (server.ts): a paired phone can already
 * press Send while this is on, and must not be what makes that so. No
 * tool, turn, automation or schedule names setSending.
 */

const SETTING_FILE = "sending.json";

/** Whether the variable is deciding for this run. The window's switch
 *  changes nothing while it is, so the window has to be able to say so. */
export const sendingSetByEnv = (): boolean => process.env.ENIO_EMAIL_SEND != null || process.env.MAPLE_EMAIL_SEND != null;

function stored(): boolean {
  try {
    const parsed = JSON.parse(readFileSync(join(config.machineStateDir, SETTING_FILE), "utf8")) as { enabled?: unknown };
    return parsed?.enabled === true;
  } catch {
    // Missing or unreadable is off: the default for anything that sends.
    return false;
  }
}

/** Read at each call and never kept: the switch is pressed while Enio runs. */
export function sendingOn(): boolean {
  return config.emailSend || (!sendingSetByEnv() && stored());
}

export function setSending(on: boolean): void {
  mkdirSync(config.machineStateDir, { recursive: true });
  writeFileSync(join(config.machineStateDir, SETTING_FILE), JSON.stringify({ enabled: on }, null, 2) + "\n");
}

/** Where a person turns it on, said wherever a message is waiting on it. */
export const TURN_SENDING_ON = "Turn it on under Settings, This computer, or on the message's card";
