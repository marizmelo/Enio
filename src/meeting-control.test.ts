import { test } from "node:test";
import assert from "node:assert/strict";

/**
 * The record button pressed in the middle of something.
 *
 * Every fault here left the window looking idle with something still going
 * on, or threw a meeting away, and none raised an error anyone could trace:
 * a second press while the first was still starting cancelled the meeting
 * and then opened the microphone with nothing behind it; a press while the
 * last meeting was being written up cancelled that one; a stop asked for
 * beside the last piece of audio could arrive ahead of it, and a meeting
 * under 45 seconds was then written up as silence; and an agent that was
 * restarted left the microphone open for a meeting nobody held.
 *
 * The agent and the microphone are stand-ins whose answers are held until
 * the test lets them go, because the faults are all in the order of things.
 * That the window uses this is driven in a browser, which the suite has
 * not got.
 */
const LIB = "../desktop/renderer/src/lib/meeting-control.js";
const { createMeetingControl, WRITING_UP_SAYS, LOST_SAYS } = await import(LIB);

interface Held<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: Error) => void;
}
function held<T>(): Held<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const settle = () => new Promise((done) => setTimeout(done, 5));
const recording = { id: "m1", status: "recording", startedAt: 0, segments: 0, transcribed: 0, transcriptChars: 0 };
const writingUp = { ...recording, status: "transcribing" };

/** A window's worth of stand-ins, each answer let go by the test. */
function rig(opts: { sendsWaitMs?: number } = {}) {
  const calls: string[] = [];
  const states: unknown[] = [];
  const errors: string[] = [];
  const start = held<typeof recording>();
  const mic = held<{ stop: () => void; cancel: () => void }>();
  const send = held<null>();
  let agentHolds: unknown = null;
  let segment: ((wav: unknown, seq: number) => void) | null = null;
  const recorder = {
    stop: () => {
      calls.push("mic.stop");
      // As the real recorder does: the last partial piece, then let go.
      segment?.("last", 0);
    },
    cancel: () => calls.push("mic.cancel"),
  };
  const control = createMeetingControl({
    api: {
      start: () => {
        calls.push("start");
        return start.promise;
      },
      stop: async () => {
        calls.push("stop");
        return writingUp;
      },
      cancel: async () => {
        calls.push("cancel");
        return true;
      },
      state: async () => {
        calls.push("state");
        return agentHolds;
      },
      sendSegment: (_wav: unknown, seq: number) => {
        calls.push(`send ${seq}`);
        return send.promise;
      },
    },
    startRecorder: ({ onSegment }: { onSegment: (wav: unknown, seq: number) => void }) => {
      calls.push("mic.open");
      segment = onSegment;
      return mic.promise;
    },
    onState: (s: unknown) => states.push(s),
    onError: (e: string) => errors.push(e),
    ...opts,
  });
  const shown = () => errors.filter(Boolean);
  const up = async () => {
    void control.press();
    start.resolve(recording);
    await settle();
    mic.resolve(recorder);
    await settle();
    assert.equal(control.phase(), "recording");
  };
  return { control, calls, states, errors, shown, start, mic, send, recorder, up, holds: (s: unknown) => (agentHolds = s) };
}

test("a second press before the agent has answered the start takes the start back when it lands", async () => {
  const r = rig();
  void r.control.press();
  void r.control.press();
  assert.deepEqual(r.calls, ["start"], "the second press is not a second start");
  r.start.resolve(recording);
  await settle();
  assert.deepEqual(r.calls, ["start", "cancel"]);
  assert.equal(r.calls.includes("mic.open"), false, "the microphone is never asked for");
  assert.equal(r.control.phase(), "idle");
  assert.equal(r.states.at(-1), null);
  assert.deepEqual(r.shown(), [], "the person asked for exactly this: nothing is said");
});

test("a press while the microphone is opening lets go of it the moment it opens", async () => {
  // The reported fault: the button already said "Stop recording".
  const r = rig();
  void r.control.press();
  r.start.resolve(recording);
  await settle();
  assert.deepEqual(r.states, [recording]);
  void r.control.press();
  assert.equal(r.states.at(-1), null, "the button goes back at once");
  assert.deepEqual(r.calls, ["start", "mic.open"], "nothing is cancelled before the microphone has answered");
  // A third press while that is unwinding is not a new start on top of it.
  void r.control.press();
  assert.deepEqual(r.calls, ["start", "mic.open"]);
  r.mic.resolve(r.recorder);
  await settle();
  assert.deepEqual(r.calls, ["start", "mic.open", "mic.cancel", "cancel"]);
  assert.equal(r.control.phase(), "idle");
  assert.deepEqual(r.shown(), []);
});

test("a start the agent refuses cancels nothing, and shows what the agent does hold", async () => {
  // Cancelling here threw away the meeting that was being written up.
  const r = rig();
  r.holds(writingUp);
  void r.control.press();
  r.start.reject(new Error("The last meeting is still being written up. Start a new one when it is done."));
  await settle();
  assert.equal(r.calls.includes("cancel"), false);
  assert.equal(r.calls.includes("mic.open"), false);
  assert.deepEqual(r.states, [writingUp]);
  assert.deepEqual(r.shown(), ["The last meeting is still being written up. Start a new one when it is done."]);
  // And the next press, knowing that, asks the agent for nothing.
  const before = r.calls.length;
  await r.control.press();
  assert.equal(r.calls.length, before);
  assert.equal(r.shown().at(-1), WRITING_UP_SAYS);
});

test("a microphone that will not open takes the meeting back and says which it was", async () => {
  const r = rig();
  void r.control.press();
  r.start.resolve(recording);
  await settle();
  r.mic.reject(new Error("Permission denied"));
  await settle();
  assert.deepEqual(r.calls, ["start", "mic.open", "cancel"]);
  assert.equal(r.states.at(-1), null);
  assert.deepEqual(r.shown(), ["The microphone could not be opened: Permission denied"]);
  assert.equal(r.control.phase(), "idle");
});

test("stop is asked for only after the last piece of audio has been answered", async () => {
  const r = rig();
  await r.up();
  const stopping = r.control.press();
  await settle();
  assert.deepEqual(r.calls.slice(-2), ["mic.stop", "send 0"], "the stop waits behind the send");
  // More presses while it waits are not more stops.
  void r.control.press();
  void r.control.press();
  r.send.resolve(null);
  await stopping;
  assert.deepEqual(r.calls.slice(-3), ["mic.stop", "send 0", "stop"]);
  assert.equal(r.calls.filter((c) => c === "stop").length, 1);
  assert.deepEqual(r.states.at(-1), writingUp);
  assert.equal(r.control.phase(), "idle");
});

test("a send that never answers does not hold the stop for good", async () => {
  const r = rig({ sendsWaitMs: 20 });
  await r.up();
  await r.control.press();
  assert.equal(r.calls.at(-1), "stop");
});

test("an agent that no longer holds the meeting takes the microphone with it", async () => {
  // Restarted: it answers that it holds nothing.
  const lost = rig();
  await lost.up();
  lost.control.sync(null);
  assert.equal(lost.calls.at(-1), "mic.cancel");
  assert.equal(lost.states.at(-1), null);
  assert.deepEqual(lost.shown(), [LOST_SAYS]);
  assert.equal(lost.control.phase(), "idle");
  // Written up by itself after a silence: nothing went wrong, nothing is said.
  const ended = rig();
  await ended.up();
  ended.control.sync(writingUp);
  assert.equal(ended.calls.at(-1), "mic.cancel");
  assert.deepEqual(ended.states.at(-1), writingUp);
  assert.deepEqual(ended.shown(), []);
  // Still recording: the microphone stays.
  const fine = rig();
  await fine.up();
  fine.control.sync({ ...recording, segments: 3 });
  assert.equal(fine.calls.includes("mic.cancel"), false);
  assert.equal(fine.control.phase(), "recording");
});

test("an account asked for before a press and answered after it is not shown", async () => {
  // Shown, it put "recording" back on a meeting just stopped.
  const r = rig();
  await r.up();
  const asOf = r.control.moves();
  const stopping = r.control.press();
  r.send.resolve(null);
  await stopping;
  const shownBefore = r.states.length;
  r.control.sync(recording, asOf);
  assert.equal(r.states.length, shownBefore);
  // One asked for now is.
  r.control.sync({ ...writingUp, status: "summarizing" }, r.control.moves());
  assert.equal(r.states.length, shownBefore + 1);
});

test("a meeting the agent is recording with no recorder in this window is ended by a press, not started over", async () => {
  // A window that was reloaded: the button shows it as recording.
  const r = rig();
  r.control.sync(recording);
  await r.control.press();
  assert.deepEqual(r.calls, ["stop"]);
  assert.deepEqual(r.states.at(-1), writingUp);
});

test("after a start was taken back, the next press is an ordinary start", async () => {
  const r = rig();
  void r.control.press();
  void r.control.press();
  r.start.resolve(recording);
  await settle();
  assert.equal(r.control.phase(), "idle");
  void r.control.press();
  assert.equal(r.calls.filter((c) => c === "start").length, 2);
  assert.equal(r.control.phase(), "starting");
});

test("a press that starts or stops clears the line an earlier one left", async () => {
  const r = rig();
  void r.control.press();
  assert.equal(r.errors.at(-1), "");
});
