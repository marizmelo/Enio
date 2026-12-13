/**
 * What changes with every message, carried on the message.
 *
 * The model server reuses what it has already read only up to the first
 * character that differs from a request it kept. The system message is the
 * first thing in a request, and the tool definitions and the whole
 * conversation follow it. So anything in the system message that is chosen
 * for this message (what memory has something on, the facts recalled, the
 * worked examples) made everything after it new: on the owner's install,
 * three turns in a row of one agent were 5,477, 4,597 and 3,838 tokens read
 * afresh, 11 to 17 seconds before a first word, where a request that begins
 * as the last one did starts in under one.
 *
 * So those blocks ride on the message they were chosen for, as the minute
 * of the clock already does, and the system message holds only what stays
 * the same from one message to the next. A view at the model boundary and
 * nothing else: the stored conversation, the trace, the fold's count and
 * every check that reads what the person said keep the text they had.
 *
 * Before the person's words and not after. What a model this size reads
 * last pulls hardest, and the question should be what it reads last.
 *
 * Both or neither. The system message loses the blocks only when the
 * message has gained them: a turn whose message cannot be found is sent as
 * it used to be, slower and with nothing missing.
 */

/** Opens the part of a message the harness wrote. In brackets, as every
 *  other line the harness adds to a message is. */
export const NOTES_OPEN = "(From Enio's memory, for this message. The person did not write this part.)";
/** Closes it: what follows is theirs. */
export const NOTES_CLOSE = "(The person's message:)";

interface Carried {
  role: string;
  content?: unknown;
}

/** The person's message with the harness's notes in front of it. */
export function withNotes(words: string, notes: string): string {
  return `${NOTES_OPEN}\n\n${notes}\n\n${NOTES_CLOSE}\n\n${words}`;
}

/**
 * `messages` as the model is to be shown them: the system message without
 * the per-message blocks, and those blocks on this turn's message.
 *
 * `full` is the system message as the conversation holds it, `stable` the
 * same text without the blocks, `notes` the blocks. `turn` is this turn's
 * message, found by identity and, when a reshaping of the thread has
 * copied it, by its words on the newest message of the person's.
 */
export function notesOnTurn<M extends Carried>(messages: M[], turn: Carried, full: string, stable: string, notes: string): M[] {
  if (!notes || full === stable) return messages;
  const system = messages[0];
  if (!system || system.role !== "system" || system.content !== full) return messages;
  let at = messages.lastIndexOf(turn as M);
  if (at < 0) {
    for (let i = messages.length - 1; i > 0; i--) {
      if (messages[i]!.role === "user" && messages[i]!.content === turn.content) {
        at = i;
        break;
      }
    }
  }
  if (at < 1) return messages;
  const message = messages[at]!;
  if (typeof message.content !== "string") return messages;
  const out = messages.slice();
  out[0] = { ...system, content: stable };
  out[at] = { ...message, content: withNotes(message.content, notes) };
  return out;
}
