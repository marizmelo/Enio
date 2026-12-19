// Messages sent while Enio is still replying.
//
// The message box used to be switched off for the length of a reply, so a
// second thought waited on the first answer. Now it is taken at once, shown
// as waiting, and sent when the reply before it is done: one turn at a
// time, in the order they were sent. Nothing here reaches the agent. A turn
// is still one request with the thread as it stands when it goes, which is
// the only thing the agent was measured on; two turns at once on one
// conversation is not something it has ever been asked for.
//
// Three rules, each one a way this could surprise somebody:
//  - A reply that was stopped or that failed holds the rest. Stop is how a
//    person says "not this", and the messages behind it were written for
//    the answer they expected; they go on a press of Resume, never by
//    themselves.
//  - While the rest is held, a new message is sent now and not put behind
//    them: it is as often the correction.
//  - The waiting messages belong to their conversation, and are let go when
//    it is left.

export const QUEUE_LIMIT = 10;

export const EMPTY_QUEUE = Object.freeze({ items: [], held: false, seq: 0 });

export function isFull(state) {
  return state.items.length >= QUEUE_LIMIT;
}

/** The message to send next, when one may go. */
export function nextUp(state, { streaming, ready }) {
  if (streaming || !ready || state.held) return null;
  return state.items[0] ?? null;
}

export function queueReducer(state, action) {
  switch (action.type) {
    case "add": {
      const text = String(action.text ?? "").trim();
      if (!text || isFull(state)) return state;
      const seq = state.seq + 1;
      // The camera's picture as it was when the message was sent, when the
      // camera was on: it goes with the message, whenever that goes.
      const seen = typeof action.seen === "string" && action.seen ? { seen: action.seen } : {};
      return { ...state, seq, items: [...state.items, { id: `q${seq}`, text, ...seen }] };
    }
    case "took":
    case "remove": {
      const items = state.items.filter((m) => m.id !== action.id);
      if (items.length === state.items.length) return state;
      // Nothing left to hold back.
      return { ...state, items, held: items.length > 0 && state.held };
    }
    case "turn-ended":
      if (!(action.stopped || action.failed) || state.items.length === 0) return state;
      return { ...state, held: true };
    case "resume":
      return state.held ? { ...state, held: false } : state;
    case "clear":
      return state.items.length === 0 && !state.held ? state : { ...state, items: [], held: false };
    default:
      return state;
  }
}
