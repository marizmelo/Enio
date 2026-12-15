/**
 * The voice conversation state machine: listen → transcribe → think →
 * speak → listen again.
 *
 * Deliberately HALF-DUPLEX: nothing said while enio speaks or thinks is
 * ever taken for a request. Kokoro through speakers into an open mic would
 * hand whisper enio's own sentences and the agent would answer itself — and
 * nothing short of reference-signal echo cancellation actually prevents
 * that. So the recorder is paused the moment an utterance completes and
 * listens for requests again only after the reply has been fully spoken
 * plus a guard delay for the speaker tail.
 *
 * With `barge` the microphone is open in that gap for ONE question, put to
 * each utterance and then forgotten: did it begin with "stop" (or the wake
 * phrase)? A yes is the interrupt the pill's click is. That keeps the rule
 * above whole, because nothing heard then is transcribed or sent: the worst
 * enio's own voice can do through the speakers is stop enio. Whether it
 * hears the word over its own voice is the echo canceller's to decide, and
 * where that fails the click and the Esc key are what they were.
 *
 * Every dependency is injected and every async continuation is fenced by
 * an EPOCH counter: interrupt(), stop() and setHeld(true) bump it, and a
 * continuation that wakes up in a stale epoch abandons silently. The loop
 * therefore survives dependencies that never settle — a hung transcription
 * (the whisper FIFO has no cancel), a speech drain that leaks — which is
 * the difference between a mode that recovers and one that wedges.
 *
 * Entry, exit and interrupt are USER ACTS in the UI. No tool can reach
 * this machine — the same rule meetings established: a model must never
 * be able to open the microphone.
 *
 * With a wake word the loop has a second resting place, "armed": the
 * microphone is open and every utterance is put to one question, whether it
 * began with "Hey Enio" (`wake.check`), and is then forgotten. Turning the
 * wake word on is the person's standing act; from then a wake is theirs
 * too, said aloud. A conversation goes back to armed after `followMs` with
 * nobody speaking, where a loop with no wake word listens until it is
 * ended. The half-duplex rule holds in both: armed and held is a muted
 * microphone.
 */


// Speaker tail + room reverb after the drain resolves, before the mic
// re-arms. Too short and the last syllable of the reply becomes the next
// utterance's pre-roll.
export const GUARD_MS = 300;

// How long a conversation waits for somebody to speak before it goes back
// to waiting for the wake word. Long enough to draw breath after the chime
// or think of a follow-up; short enough that the room's next sentence, a
// minute later, is not taken for one.
export const FOLLOW_MS = 8000;

// The longest a wake waits for its chime before the microphone opens
// without it. A chime is a third of a second after an output that may need
// as long again to come up; past this something is wrong with the sound,
// and a person who said the phrase is still owed a microphone.
export const CHIME_CAP_MS = 1500;

export function createVoiceLoop({
  startRecorder, // async ({ onUtterance, onLevel }) => { pause(), resume(), stop() }
  transcribe, // async (wavBlob) => string; "" means silence — keep listening
  sendTurn, // async (text) => void; resolves when the turn's stream has ended
  speakDone, // () => Promise resolving when the speech queue has drained
  isBusy, // () => bool; an external turn is streaming
  interruptTurn, // () => void; abort the turn AND stop speech, together
  onState = () => {},
  onError = () => {},
  guardMs = GUARD_MS,
  delay = (ms) => new Promise((r) => setTimeout(r, ms)),
  // Null is the loop as it was before there was a wake word.
  //   check        async (wavBlob) => ({ woke, rest }); anything else is "no"
  //   acknowledge  () => void | Promise; the chime for a wake with nothing
  //                after it. The microphone opens when it resolves.
  //   chimeCapMs   see CHIME_CAP_MS
  //   onWake       async () => void; awaited before a woken turn is sent
  //   onSleep      () => void; the conversation went back to armed
  //   followMs     see FOLLOW_MS
  wake = null,
  // Null is the microphone closed while enio answers, as it always was.
  //   check   async (wavBlob) => ({ stop }); anything else is "no"
  barge = null,
}) {
  let state = "idle";
  let recorder = null;
  let epoch = 0;
  let held = false;
  // One wake check at a time. The transcriber's queue is serial and cannot
  // be cancelled, so a room that keeps talking must not build a backlog
  // behind which the real "Hey Enio" waits: while one utterance is being
  // checked the newest is kept and any before it are dropped.
  let checking = false;
  let waiting = null;
  // Where a held loop goes when it is let go: back to armed, or to listen.
  let heldAsleep = false;
  // The person is mid-utterance, by the recorder's own account.
  let speechLive = false;
  // Bumped whenever the wait for a follow-up starts over or is called off.
  let followTick = 0;
  // The microphone is open for the stop word and nothing else. stopTick
  // fences a check that was asked before it last opened or closed.
  let stopOpen = false;
  let stopTick = 0;
  const followMs = wake?.followMs ?? FOLLOW_MS;
  const chimeCapMs = wake?.chimeCapMs ?? CHIME_CAP_MS;

  const setState = (next) => {
    state = next;
    onState(next);
  };

  /** True when the continuation that captured `mine` should abandon. */
  const stale = (mine) => mine !== epoch || state === "idle";

  /**
   * The microphone open for requests (or the wake phrase). Coming from the
   * stop word's listening it is closed first, which forgets what was being
   * heard: an utterance begun under enio's voice must not end as a request.
   */
  const openMic = () => {
    if (stopOpen) {
      stopOpen = false;
      stopTick++;
      recorder?.pause();
    }
    recorder?.quick?.(false);
    recorder?.resume();
  };

  /** The microphone while enio answers: opened for the stop word when
   *  there is somebody to ask about it. Whoever calls this has closed it
   *  already, and without `barge` closed is how it stays. */
  const micWhileAnswering = () => {
    if (!barge) return;
    stopTick++;
    stopOpen = true;
    recorder?.quick?.(true);
    recorder?.resume();
  };

  const closeMic = () => {
    stopOpen = false;
    stopTick++;
    recorder?.pause();
  };

  /**
   * The chime for a wake, waited for. A chime that throws, or never says it
   * ended, costs the chime and not the conversation: the wait has a cap.
   */
  const chimed = async () => {
    try {
      const done = wake.acknowledge?.();
      if (done && typeof done.then === "function") await Promise.race([done, delay(chimeCapMs)]);
    } catch {
      // No chime; the microphone opens all the same.
    }
  };

  /** Back to waiting for the wake word. */
  const arm = () => {
    if (state === "idle" || held) return;
    const was = state;
    followTick++;
    openMic();
    setState("armed");
    if (was !== "armed") wake?.onSleep?.();
  };

  /**
   * With a wake word, a conversation nobody is speaking in goes back to
   * armed. Started each time the loop begins to listen and again when a
   * noise that was no utterance ends; called off the moment speech starts.
   */
  const awaitFollowUp = () => {
    if (!wake) return;
    const mine = ++followTick;
    const at = epoch;
    void delay(followMs).then(() => {
      if (mine !== followTick || at !== epoch || state !== "listening") return;
      // Mid-sentence at the deadline: the utterance's end decides, not this.
      if (speechLive) return;
      arm();
    });
  };

  const listen = () => {
    if (state === "idle" || held) return;
    openMic();
    setState("listening");
    awaitFollowUp();
  };

  /** The recorder says when speech starts and stops. */
  const handleLevel = (on) => {
    speechLive = on;
    if (state !== "listening") return;
    if (on) followTick++;
    else awaitFollowUp();
  };

  /** Answer one request aloud, then listen again. Shared by an utterance
   *  heard while listening and a request said in the same breath as the
   *  wake phrase. */
  const answer = async (text, mine) => {
    setState("thinking");
    micWhileAnswering();
    try {
      await sendTurn(text);
    } catch (err) {
      onError(err);
      if (!stale(mine)) listen();
      return;
    }
    if (stale(mine)) return;

    setState("speaking");
    await speakDone();
    if (stale(mine)) return;

    await delay(guardMs);
    if (stale(mine)) return;
    listen();
  };

  /**
   * An utterance heard while enio was answering: was it told to stop?
   *
   * One check at a time, the newest kept, for the reason a wake's are: with
   * a canceller that lets enio's voice through, every sentence of the reply
   * arrives here.
   */
  const handleBarge = async (wav) => {
    if (checking) {
      waiting = wav;
      return;
    }
    checking = true;
    const mine = stopTick;
    let found = null;
    try {
      found = await barge.check(wav);
    } catch {
      // As a wake's: a check that fails was not a stop.
      found = null;
    }
    checking = false;
    const next = waiting;
    waiting = null;
    if (mine !== stopTick || !stopOpen) return;
    if (found?.stop !== true) {
      if (next) void handleBarge(next);
      return;
    }

    if (held) {
      // Somebody else's turn (a typed message, something read aloud): it is
      // cut, and whoever holds the loop lets go when the sound has ended.
      interruptTurn();
      return;
    }
    if (state !== "thinking" && state !== "speaking") return;
    epoch++;
    interruptTurn();
    listen();
  };

  /**
   * An utterance heard while armed: was it the wake phrase?
   *
   * The recorder is NOT paused for the check. Somebody who says "Hey Enio",
   * waits a beat and goes on is already speaking their request while the
   * phrase is being checked, and a pause would throw its first words away.
   */
  const handleArmed = async (wav) => {
    if (checking) {
      waiting = wav;
      return;
    }
    checking = true;
    const mine = epoch;
    let found = null;
    try {
      found = await wake.check(wav);
    } catch (err) {
      // Not onError: this runs for every sentence said in the room, and a
      // transcriber that is busy or gone must not fill the window with
      // complaints. Not woken is the whole of what a failure means.
      found = null;
    }
    checking = false;
    if (mine !== epoch || state !== "armed") {
      const late = waiting;
      waiting = null;
      // Read aloud began while this was being checked: what came in since
      // is for the stop word.
      if (late && stopOpen) void handleBarge(late);
      return;
    }

    const next = waiting;
    waiting = null;
    if (found?.woke !== true) {
      if (next) void handleArmed(next);
      return;
    }

    const rest = typeof found.rest === "string" ? found.rest.trim() : "";
    if (!rest || isBusy()) {
      // The phrase alone, or said over a reply to something typed: listen
      // for what comes next.
      void Promise.resolve(wake.onWake?.()).catch(() => {});
      if (next) {
        // Said so soon after the phrase that it ended while the phrase was
        // still being checked: that is the request, not a second wake, and
        // there is no chime because nothing more is being waited for.
        listen();
        void handleUtterance(next);
        return;
      }
      // The chime says "listening now", so the microphone opens when it
      // has ended and not before: closed under it, nothing of the chime is
      // heard as speech, and what a person says after it is whole. What it
      // costs is a request begun before the chime, which loses its start;
      // the owner asked for the cue and for listening to start after it.
      epoch++;
      const turn = epoch;
      closeMic();
      await chimed();
      // Pressed, stopped or held while it played: whoever did that has
      // already said what the microphone is.
      if (turn !== epoch || state !== "armed") return;
      listen();
      return;
    }

    // Asked in one breath. The microphone closes exactly as it does for an
    // utterance heard while listening.
    epoch++;
    const turn = epoch;
    closeMic();
    setState("thinking");
    try {
      await wake.onWake?.();
    } catch (err) {
      onError(err);
    }
    if (stale(turn)) return;
    await answer(rest, turn);
  };

  const handleUtterance = async (wav) => {
    if (stopOpen) return handleBarge(wav);
    if (state === "armed" && wake) return handleArmed(wav);
    if (state !== "listening") return; // held/paused race: discard
    const mine = epoch;
    followTick++;
    closeMic();
    setState("transcribing");

    let text = "";
    try {
      text = (await transcribe(wav))?.trim() ?? "";
    } catch (err) {
      onError(err);
    }
    if (stale(mine)) return;

    // Silence, an error, or a turn the user started by typing while we
    // transcribed: the utterance is dropped, honestly — queueing words
    // behind someone's typed message would answer out of order.
    if (!text || isBusy()) {
      listen();
      return;
    }

    await answer(text, mine);
  };

  return {
    get state() {
      return state;
    },

    /** With a wake word the loop starts armed; `awake` starts it listening
     *  (the person pressed Talk). Without one it always listens. */
    async start({ awake = false } = {}) {
      if (state !== "idle") return;
      epoch++;
      try {
        recorder = await startRecorder({ onUtterance: handleUtterance, onLevel: handleLevel });
      } catch (err) {
        onError(err);
        recorder = null;
        return;
      }
      held = false;
      checking = false;
      waiting = null;
      speechLive = false;
      stopOpen = false;
      // Explicit resume rather than trusting the recorder's initial state:
      // the loop's contract is "listening means the mic is armed", whoever
      // built the recorder.
      openMic();
      if (wake && !awake) {
        setState("armed");
      } else {
        setState("listening");
        awaitFollowUp();
      }
    },

    /** Full teardown. Does NOT abort an in-flight turn — matching what a
     *  conversation switch does today: the words keep arriving in text. */
    stop() {
      if (state === "idle") return;
      epoch++;
      followTick++;
      recorder?.stop();
      recorder = null;
      held = false;
      waiting = null;
      stopOpen = false;
      stopTick++;
      setState("idle");
    },

    /** The wake phrase, pressed instead of said: armed → listening. A
     *  no-op while held: the microphone is muted because Enio is speaking. */
    wakeNow() {
      if (state !== "armed" || held) return;
      epoch++;
      waiting = null;
      void Promise.resolve(wake?.onWake?.()).catch(() => {});
      listen();
    },

    /**
     * End the conversation and go back to waiting for the wake word. A
     * no-op without one.
     *
     * Unlike stop(), this cuts a reply in flight. stop() closes the
     * microphone, so a reply may go on being read; this leaves it open, and
     * an open microphone under Enio's own voice is the one thing the loop
     * exists to prevent.
     */
    sleep() {
      if (!wake || state === "idle" || state === "armed") return;
      if (state === "thinking" || state === "speaking") interruptTurn();
      epoch++;
      waiting = null;
      if (held) {
        // Still muted for whatever held it; armed is where it lands.
        heldAsleep = true;
        return;
      }
      arm();
    },

    /** The pill click during thinking/speaking/transcribing: cut speech,
     *  abort the turn, go straight back to listening. */
    interrupt() {
      if (state === "idle" || state === "listening" || state === "armed") return;
      epoch++;
      if (state === "thinking" || state === "speaking") interruptTurn();
      held = false;
      listen();
    },

    /**
     * The typed-message gate: a turn the loop did not start is streaming,
     * and with speech forced on its reply will be spoken — into what must
     * not be a microphone listening for requests. Held closes it to them;
     * release waits out the external turn's speech, then re-listens.
     *
     * `mute` says how closed. True is a muted microphone: the room's speech
     * is for something else (a dictation, a meeting) and none of it is
     * enio's to hear. False is enio making the sound itself, and then, with
     * `barge`, the stop word is still listened for. It can change while the
     * loop is held (a dictation begun under a reply), so the microphone is
     * set on every call, not only on the first.
     *
     * Held while armed stays "armed" to whoever draws it: nothing the
     * person was doing changed, and a pill that flickered to "paused" each
     * time a reply was read aloud would be reporting on the plumbing.
     */
    setHeld(next, { mute = true } = {}) {
      if (state === "idle") return;
      if (next) {
        if (!held) {
          held = true;
          heldAsleep = state === "armed";
          epoch++;
          followTick++;
          waiting = null;
          closeMic();
          if (!heldAsleep) setState("held");
        }
        if (mute || !barge) {
          if (stopOpen) closeMic();
        } else if (!stopOpen) {
          micWhileAnswering();
        }
      } else if (!next && held) {
        held = false;
        const mine = epoch;
        const toArmed = heldAsleep;
        heldAsleep = false;
        if (!toArmed) setState("speaking");
        void (async () => {
          await speakDone();
          if (stale(mine)) return;
          await delay(guardMs);
          if (stale(mine)) return;
          if (toArmed) arm();
          else listen();
        })();
      }
    },
  };
}
