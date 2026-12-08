/**
 * What a press on the record button does, whatever the press arrives in the
 * middle of.
 *
 * Starting a meeting is two waits: the agent says a meeting has begun, and
 * then the microphone opens. The button already reads "Stop recording"
 * after the first, so a quick second press landed between them, where the
 * window held no recorder yet. It was read as a new start, the agent
 * refused it ("A meeting is already being recorded. Stop it first."), and
 * the window answered every failed start by cancelling the meeting: the
 * one the first press had just made. Then the microphone opened anyway,
 * with no meeting behind it and a button that said nothing was recording.
 *
 * The same cancel ran for a press while the last meeting was still being
 * written up, and threw that meeting away.
 *
 * So the press goes by where things stand (`phase`), and three rules hold:
 *
 * - The microphone is never open without a meeting behind it. A press
 *   during a start is a stop: whatever of the start has landed is undone
 *   when it lands, and the microphone is released the moment it opens.
 *   When the agent stops holding the meeting (it wrote it up by itself
 *   after a silence, or it was restarted), the microphone goes with it.
 * - A press cancels only a meeting that same press started. A start the
 *   agent refused started nothing, so there is nothing of it to undo.
 * - Stop is asked for only after the last piece of audio has been
 *   answered. Asked for beside it, the stop could arrive first, and the
 *   last piece was then refused: for a meeting under 45 seconds that is
 *   all of it.
 *
 * No React and no browser in here, so the races can be held by tests.
 */

/** How long a stop waits for audio still on its way before it is asked for
 *  anyway. A send to this computer answers in milliseconds or not at all. */
const SENDS_WAIT_MS = 15_000;

const WRITING_UP = ["transcribing", "summarizing"];

export const WRITING_UP_SAYS = "The last meeting is still being written up. It opens when it is done.";
export const LOST_SAYS = "The recording stopped: Enio was restarted, and no notes were written from it.";

const said = (err) => String(err?.message ?? err);

/**
 * `api`: start, stop, cancel, state and sendSegment, as lib/meetings.js has
 * them. `startRecorder`: lib/meeting-recorder.js. `onState` is given the
 * agent's account of the meeting each time it changes, `onError` a sentence
 * for the person, and "" when a press makes an earlier one stale.
 */
export function createMeetingControl({ api, startRecorder, onState, onError, sendsWaitMs = SENDS_WAIT_MS }) {
  let phase = "idle"; // "idle" | "starting" | "recording" | "stopping"
  // Counts every move a press makes, so an account of the meeting that was
  // asked for before the move, and answered after it, can be told from a
  // new one: shown, it would put "recording" back on a meeting just
  // stopped, and a press in that second would be refused.
  let moves = 0;
  const go = (next) => {
    phase = next;
    moves += 1;
  };
  let recorder = null;
  let abandoned = false;
  // The agent's last account, for a press with no recorder behind it.
  let known = null;
  const sends = new Set();

  const tell = (state) => {
    known = state;
    onState(state);
  };

  const onSegment = (wav, seq) => {
    const sent = Promise.resolve()
      .then(() => api.sendSegment(wav, seq))
      .catch(() => null)
      .finally(() => sends.delete(sent));
    sends.add(sent);
  };

  const sendsAnswered = () =>
    sends.size === 0
      ? Promise.resolve()
      : Promise.race([Promise.allSettled([...sends]), new Promise((done) => setTimeout(done, sendsWaitMs))]);

  /** Whatever of a start has landed, taken back. */
  const undoStart = async () => {
    await api.cancel().catch(() => {});
    tell(null);
    go("idle");
  };

  async function start() {
    go("starting");
    abandoned = false;
    onError("");
    let state;
    try {
      state = await api.start();
    } catch (err) {
      // Refused: this press started nothing. What the agent does hold is
      // shown, so the button says what a next press would do.
      go("idle");
      const now = await api.state().catch(() => undefined);
      if (now !== undefined) tell(now);
      if (!abandoned) onError(said(err));
      return;
    }
    if (abandoned) return undoStart();
    tell(state);
    let opened;
    try {
      opened = await startRecorder({ onSegment });
    } catch (err) {
      await undoStart();
      if (!abandoned) onError(`The microphone could not be opened: ${said(err)}`);
      return;
    }
    if (abandoned) {
      opened.cancel();
      return undoStart();
    }
    recorder = opened;
    go("recording");
  }

  async function stop() {
    go("stopping");
    onError("");
    const mine = recorder;
    recorder = null;
    // Hands the last partial piece to onSegment before it lets go.
    mine?.stop();
    await sendsAnswered();
    try {
      tell(await api.stop());
    } catch (err) {
      const now = await api.state().catch(() => undefined);
      if (now !== undefined) tell(now);
      onError(said(err));
    }
    go("idle");
  }

  return {
    phase: () => phase,
    /** Read before asking the agent for its account, and handed back with
     *  the answer. */
    moves: () => moves,

    press() {
      if (phase === "stopping") return Promise.resolve();
      if (phase === "starting") {
        // The button said "Stop recording". Nothing is said about it: the
        // person asked for exactly what happens.
        if (!abandoned) {
          abandoned = true;
          onState(null);
        }
        return Promise.resolve();
      }
      if (phase === "recording") return stop();
      // No recorder in this window. The agent may still hold a meeting: one
      // this window lost its recorder for, which the button shows as
      // recording and a press ends; or one being written up, which a press
      // must leave alone.
      if (known?.status === "recording") return stop();
      if (known && WRITING_UP.includes(known.status)) {
        onError(WRITING_UP_SAYS);
        return Promise.resolve();
      }
      return start();
    },

    /** The agent's account, from the window's poll. `null` is an answer
     *  (it holds no meeting); a request that failed is not passed here. */
    sync(state, asOf = moves) {
      if (asOf !== moves || phase === "starting" || phase === "stopping") return;
      if (phase === "recording" && state?.status !== "recording") {
        recorder?.cancel();
        recorder = null;
        go("idle");
        if (state === null) onError(LOST_SAYS);
      }
      tell(state);
    },
  };
}
