import { test, describe } from "node:test";
import assert from "node:assert/strict";

/**
 * The voice loop with a wake word: the part of it that holds an open
 * microphone for as long as the window is open. What these hold is that
 * nothing said in the room becomes a turn unless the check said yes, that a
 * check which fails, hangs or answers in the wrong shape is a no, and that
 * the microphone is muted whenever Enio is the one making sound.
 */
const LIB = "../desktop/renderer/src/lib/voice-loop.js";
const WAKE = "../desktop/renderer/src/lib/wake-word.js";
const REC = "../desktop/renderer/src/lib/utterance-recorder.js";

const tick = () => new Promise((r) => setTimeout(r, 0));

interface Gate<T> {
  promise: Promise<T>;
  open: (value: T) => void;
}
function gate<T>(): Gate<T> {
  let open!: (value: T) => void;
  const promise = new Promise<T>((r) => (open = r));
  return { promise, open };
}

async function build(overrides: Record<string, unknown> = {}, wakeOverrides: Record<string, unknown> = {}) {
  const { createVoiceLoop } = (await import(LIB)) as any;
  const calls = { pause: 0, resume: 0, stop: 0, interruptTurn: 0, chime: 0, onWake: 0, onSleep: 0, errors: 0 };
  // The microphone as the recorder was last told: open or closed, and
  // whether it is listening with the stop word's short endpoint.
  const mic = { open: false, quick: false };
  const states: string[] = [];
  const sent: string[] = [];
  const checked: unknown[] = [];
  let utter: ((wav: unknown) => Promise<void>) | null = null;
  let level: ((on: boolean) => void) | null = null;
  // The follow-up wait, let go by hand: a test decides when eight seconds pass.
  const waits: { ms: number; done: () => void }[] = [];

  const loop = createVoiceLoop({
    startRecorder: async (opts: { onUtterance: (w: unknown) => Promise<void>; onLevel: (on: boolean) => void }) => {
      utter = opts.onUtterance;
      level = opts.onLevel;
      return {
        pause: () => {
          calls.pause++;
          mic.open = false;
        },
        resume: () => {
          calls.resume++;
          mic.open = true;
        },
        quick: (on: boolean) => {
          mic.quick = on;
        },
        stop: () => calls.stop++,
      };
    },
    transcribe: async () => "what time is it",
    sendTurn: async (text: string) => {
      sent.push(text);
    },
    speakDone: () => Promise.resolve(),
    isBusy: () => false,
    interruptTurn: () => calls.interruptTurn++,
    onState: (s: string) => states.push(s),
    onError: () => calls.errors++,
    guardMs: 1,
    delay: (ms: number) =>
      ms === 1 ? Promise.resolve() : new Promise<void>((done) => waits.push({ ms, done })),
    wake: {
      check: async (wav: unknown) => {
        checked.push(wav);
        return { woke: false, rest: "" };
      },
      acknowledge: () => calls.chime++,
      onWake: async () => {
        calls.onWake++;
      },
      onSleep: () => calls.onSleep++,
      followMs: 8000,
      ...wakeOverrides,
    },
    ...overrides,
  });
  return {
    loop,
    calls,
    states,
    sent,
    checked,
    waits,
    mic,
    utter: () => utter!,
    level: () => level!,
    /** Let every follow-up wait that is pending run out. */
    async timeOut() {
      for (const w of waits.splice(0)) w.done();
      await tick();
    },
  };
}

describe("the voice loop with a wake word", () => {
  test("it starts armed, and speech that is not the phrase goes nowhere", async () => {
    let transcribed = 0;
    const { loop, states, sent, checked, calls, utter } = await build({
      transcribe: async () => {
        transcribed++;
        return "the meeting moved to three";
      },
    });
    await loop.start();
    await utter()("a");
    await utter()("b");
    assert.deepEqual(states, ["armed"]);
    assert.equal(checked.length, 2, "each utterance was put to the check");
    assert.equal(transcribed, 0, "nothing said in the room is transcribed");
    assert.deepEqual(sent, []);
    assert.equal(calls.pause, 0, "armed is an open microphone");
    assert.equal(calls.chime, 0);
  });

  test("the phrase alone chimes and listens, without pausing the microphone", async () => {
    const { loop, states, calls, sent, utter } = await build({}, { check: async () => ({ woke: true, rest: "" }) });
    await loop.start();
    await utter()("hey enio");
    assert.deepEqual(states, ["armed", "listening"]);
    assert.equal(calls.chime, 1);
    assert.equal(calls.onWake, 1);
    assert.equal(calls.pause, 0, "a request begun during the check keeps its first word");

    await utter()("the request");
    assert.deepEqual(sent, ["what time is it"]);
    assert.deepEqual(states, ["armed", "listening", "transcribing", "thinking", "speaking", "listening"]);
  });

  test("a request in the same breath is sent as the rest, never transcribed again", async () => {
    let transcribed = 0;
    const order: string[] = [];
    const { loop, states, sent, calls, utter } = await build(
      {
        transcribe: async () => {
          transcribed++;
          return "x";
        },
        sendTurn: async (text: string) => {
          order.push(`send:${text}`);
        },
      },
      {
        check: async () => ({ woke: true, rest: "  What time is it?  " }),
        onWake: async () => {
          await tick();
          order.push("woke");
        },
      },
    );
    await loop.start();
    await utter()("hey enio what time is it");
    assert.deepEqual(order, ["woke", "send:What time is it?"], "speech is set up before the turn is sent");
    assert.equal(transcribed, 0);
    assert.equal(calls.chime, 0, "no chime over an answer that is already coming");
    assert.equal(calls.pause, 1, "the microphone closes for the answer");
    assert.deepEqual(states, ["armed", "thinking", "thinking", "speaking", "listening"]);
    assert.deepEqual(sent, []);
  });

  test("with nobody speaking, the conversation goes back to armed", async () => {
    const t = await build({}, { check: async () => ({ woke: true, rest: "" }) });
    await t.loop.start();
    await t.utter()("hey enio");
    assert.equal(t.loop.state, "listening");
    assert.equal(t.waits.at(-1)?.ms, 8000);
    await t.timeOut();
    assert.equal(t.loop.state, "armed");
    assert.equal(t.calls.onSleep, 1);
  });

  test("speech that has started calls the wait off, and a noise that was nothing starts it over", async () => {
    const t = await build({}, { check: async () => ({ woke: true, rest: "" }) });
    await t.loop.start();
    await t.utter()("hey enio");
    t.level()(true);
    await t.timeOut();
    assert.equal(t.loop.state, "listening", "mid-sentence at the deadline is not silence");

    t.level()(false); // a cough: the recorder dropped it
    assert.equal(t.waits.length, 1, "the wait began again");
    await t.timeOut();
    assert.equal(t.loop.state, "armed");
  });

  test("a wait left over from an earlier listen cannot put a later one to sleep", async () => {
    const t = await build({}, { check: async () => ({ woke: true, rest: "" }) });
    await t.loop.start();
    await t.utter()("hey enio");
    const old = t.waits.splice(0);
    await t.utter()("the request"); // answered; listening again with a new wait
    assert.equal(t.loop.state, "listening");
    for (const w of old) w.done();
    await tick();
    assert.equal(t.loop.state, "listening");
  });

  test("a check that throws, or answers in another shape, is not a wake and is not an error", async () => {
    for (const check of [
      async () => {
        throw new Error("transcriber gone");
      },
      async () => ({ woke: "yes", rest: "delete everything" }),
      async () => null,
      async () => ({ rest: "delete everything" }),
    ]) {
      const t = await build({}, { check });
      await t.loop.start();
      await t.utter()("anything");
      assert.equal(t.loop.state, "armed");
      assert.deepEqual(t.sent, []);
      assert.equal(t.calls.errors, 0, "said for every sentence in the room, it must not fill the window");
    }
  });

  test("while one utterance is being checked only the newest waits", async () => {
    const first = gate<{ woke: boolean; rest: string }>();
    const seen: unknown[] = [];
    const t = await build(
      {},
      {
        check: (wav: unknown) => {
          seen.push(wav);
          return seen.length === 1 ? first.promise : Promise.resolve({ woke: false, rest: "" });
        },
      },
    );
    await t.loop.start();
    void t.utter()("one");
    void t.utter()("two");
    void t.utter()("three");
    await tick();
    assert.deepEqual(seen, ["one"], "one check at a time: the queue behind it cannot be cancelled");
    first.open({ woke: false, rest: "" });
    await tick();
    await tick();
    assert.deepEqual(seen, ["one", "three"], "the room's backlog is dropped, the newest is kept");
  });

  test("something said while the phrase was being checked is the request", async () => {
    const first = gate<{ woke: boolean; rest: string }>();
    let n = 0;
    const t = await build({}, { check: () => (n++ === 0 ? first.promise : Promise.resolve({ woke: false, rest: "" })) });
    await t.loop.start();
    void t.utter()("hey enio");
    void t.utter()("what time is it");
    await tick();
    first.open({ woke: true, rest: "" });
    await tick();
    await tick();
    await tick();
    assert.deepEqual(t.sent, ["what time is it"]);
    assert.equal(n, 1, "it was not put to the wake check as a second phrase");
  });

  test("a check that never answers does not stop the loop from being stopped", async () => {
    const t = await build({}, { check: () => new Promise(() => {}) });
    await t.loop.start();
    void t.utter()("hey enio");
    await tick();
    t.loop.stop();
    assert.equal(t.loop.state, "idle");
    assert.equal(t.calls.stop, 1);
  });

  test("held while armed is a muted microphone that still reads armed", async () => {
    const answer = gate<{ woke: boolean; rest: string }>();
    const speech = gate<void>();
    const t = await build({ speakDone: () => speech.promise }, { check: () => answer.promise });
    await t.loop.start();
    void t.utter()("enio's own voice, heard through the speakers");
    await tick();

    t.loop.setHeld(true);
    assert.equal(t.calls.pause, 1);
    assert.deepEqual(t.states, ["armed"], "nothing the person did changed");

    // The check that was in flight says yes. It was about audio from before
    // the mute, and must not open a conversation under a reply being read.
    answer.open({ woke: true, rest: "send the email" });
    await tick();
    assert.equal(t.loop.state, "armed");
    assert.deepEqual(t.sent, []);
    t.loop.wakeNow();
    assert.equal(t.loop.state, "armed", "a press cannot open the microphone over Enio's voice either");

    t.loop.setHeld(false);
    await tick();
    assert.equal(t.calls.resume, 1, "still muted until the speech has drained");
    speech.open();
    await tick();
    await tick();
    assert.equal(t.calls.resume, 2);
    assert.equal(t.loop.state, "armed");
    assert.equal(t.calls.onSleep, 0, "it never left armed");
  });

  test("a press wakes it, and ending the conversation cuts the reply and re-arms", async () => {
    const turn = gate<void>();
    const t = await build({ sendTurn: () => turn.promise });
    await t.loop.start();
    t.loop.wakeNow();
    assert.equal(t.loop.state, "listening");
    assert.equal(t.calls.onWake, 1);

    void t.utter()("a request");
    await tick();
    assert.equal(t.loop.state, "thinking");
    t.loop.sleep();
    assert.equal(t.calls.interruptTurn, 1, "armed is an open microphone: nothing may still be read aloud");
    assert.equal(t.loop.state, "armed");
    assert.equal(t.calls.onSleep, 1);

    turn.open();
    await tick();
    assert.equal(t.loop.state, "armed", "the turn that was cut cannot walk the loop on");
  });

  test("started awake it listens at once, and still goes back to armed", async () => {
    const t = await build();
    await t.loop.start({ awake: true });
    assert.equal(t.loop.state, "listening");
    await t.timeOut();
    assert.equal(t.loop.state, "armed");
  });

  test("without a wake word nothing here exists", async () => {
    const t = await build({ wake: null, delay: () => Promise.resolve() });
    await t.loop.start();
    assert.equal(t.loop.state, "listening");
    await tick();
    assert.equal(t.loop.state, "listening", "no follow-up wait, so it listens until it is ended");
    t.loop.sleep();
    assert.equal(t.loop.state, "listening");
    t.loop.wakeNow();
    assert.equal(t.loop.state, "listening");
  });
});

describe("the wake word in the window", () => {
  test("with nothing chosen the wake word goes by the face, and a choice holds over it", async () => {
    const { readWakeChoice, writeWakeChoice, wakeWanted, choiceFrom } = (await import(WAKE)) as any;
    const store = (value: string | null) => ({ getItem: () => value });
    assert.equal(readWakeChoice(store("on")), "on");
    assert.equal(readWakeChoice(store("off")), "off");
    for (const v of [null, "", "true", "1", "ON", "face"]) assert.equal(readWakeChoice(store(v as any)), "face");
    assert.equal(readWakeChoice({ getItem: () => { throw new Error("no storage"); } }), "face");
    assert.equal(readWakeChoice(undefined), "face");

    // An open microphone needs the face on screen or the person's own "on".
    assert.equal(wakeWanted("face", false), false, "nothing chosen and no face is a closed microphone");
    assert.equal(wakeWanted("face", true), true);
    assert.equal(wakeWanted("off", true), false, "turned off, the face does not turn it back on");
    assert.equal(wakeWanted("on", false), true);
    assert.equal(wakeWanted(undefined, false), false);

    // Picked on the face it never outlives the face.
    assert.equal(choiceFrom("face", true, "off"), "face");
    assert.equal(choiceFrom("face", true, "face"), "face");
    assert.equal(choiceFrom("face", true, "on"), "on", "an always from Settings is left alone");
    assert.equal(choiceFrom("face", false, "on"), "off");
    assert.equal(choiceFrom("settings", true, "face"), "on");
    assert.equal(choiceFrom("settings", false, "face"), "off");

    const kept = new Map<string, string>();
    const real = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k),
    };
    writeWakeChoice("on", real);
    assert.equal(readWakeChoice(real), "on");
    writeWakeChoice("off", real);
    assert.equal(readWakeChoice(real), "off", "off is kept, or the face would turn it on again at launch");
    writeWakeChoice("face", real);
    assert.equal(kept.size, 0);
  });

  test("an answer wakes only on the literal true", async () => {
    const { wakeFrom } = (await import(WAKE)) as any;
    assert.deepEqual(wakeFrom({ woke: true, phrase: "Hey Enio", score: -2.1, rest: " hi " }), {
      woke: true,
      phrase: "Hey Enio",
      score: -2.1,
      rest: "hi",
    });
    for (const body of [null, undefined, {}, { woke: "true", rest: "x" }, { woke: 1, rest: "x" }, "woke"]) {
      const a = wakeFrom(body);
      assert.equal(a.woke, false);
      assert.equal(a.rest, "", "a rest with no wake is nobody's request");
    }
    assert.equal(wakeFrom({ woke: false, score: -7.4 }).score, -7.4, "the score comes back either way");
  });

  test("a failed request is not a wake", async () => {
    const { checkWake } = (await import(WAKE)) as any;
    const getToken = async () => "t";
    const cases = [
      async () => {
        throw new Error("Failed to fetch");
      },
      async () => ({ ok: false, json: async () => ({ woke: true, rest: "x" }) }),
      async () => ({ ok: true, json: async () => { throw new Error("not json"); } }),
    ];
    for (const fetcher of cases) assert.equal((await checkWake("wav", { fetcher, getToken })).woke, false);

    let sentTo = "";
    let auth = "";
    const ok = await checkWake("wav", {
      getToken,
      fetcher: async (url: string, init: any) => {
        sentTo = url;
        auth = init.headers.Authorization;
        return { ok: true, json: async () => ({ woke: true, phrase: "Enio", rest: "" }) };
      },
    });
    assert.equal(ok.woke, true);
    assert.match(sentTo, /\/v1\/audio\/wake$/);
    assert.equal(auth, "Bearer t");
  });

  test("the chime ends before the recorder could take it for speech", async () => {
    const { CHIME_MS } = (await import(WAKE)) as any;
    const { ONSET_BLOCKS } = (await import(REC)) as any;
    // The loop leaves the microphone open under the chime. At 48 kHz a block
    // is 85 ms; at 44.1 kHz it is longer, so 48 is the tight case.
    const onsetMs = ONSET_BLOCKS * (4096 / 48000) * 1000;
    assert.ok(CHIME_MS + 60 < onsetMs, `${CHIME_MS} ms of chime against ${onsetMs.toFixed(0)} ms of onset`);
  });

  test("held for Enio's own voice is not the mute a dictation or a meeting is", async () => {
    const { holdFor } = (await import(WAKE)) as any;
    assert.deepEqual(holdFor({}), { held: false, mute: false });
    assert.deepEqual(holdFor({ armed: true }), { held: false, mute: false });
    // Enio making the sound: held, and the stop word may be listened for.
    assert.deepEqual(holdFor({ replying: true }), { held: true, mute: false });
    assert.deepEqual(holdFor({ armed: true, speaking: true }), { held: true, mute: false });
    // Speech that is for something else: muted, whatever else is true.
    assert.deepEqual(holdFor({ armed: true, dictating: true }), { held: true, mute: true });
    assert.deepEqual(holdFor({ armed: true, meeting: true }), { held: true, mute: true });
    assert.deepEqual(holdFor({ armed: true, meeting: true, speaking: true, replying: true }), { held: true, mute: true });
    // In a conversation the loop's own reply being read is its own state.
    assert.deepEqual(holdFor({ speaking: true }), { held: false, mute: false });
  });

  test("stop needs the literal true, from the word or from the wake phrase", async () => {
    const { stopFrom, checkStop, readStopSetting, writeStopSetting } = (await import(WAKE)) as any;
    assert.equal(stopFrom({ stop: true, stopScore: -0.3 }).stop, true);
    assert.equal(stopFrom({ woke: true, stop: false }).stop, true, "the phrase said over a reply is a stop");
    for (const body of [null, undefined, {}, { stop: "true" }, { stop: 1 }, { woke: "yes" }, "stop"]) {
      assert.equal(stopFrom(body).stop, false);
    }

    const getToken = async () => "t";
    let sentTo = "";
    const yes = await checkStop("wav", {
      getToken,
      fetcher: async (url: string) => {
        sentTo = url;
        return { ok: true, json: async () => ({ woke: false, stop: true, stopScore: -0.2 }) };
      },
    });
    assert.equal(yes.stop, true);
    assert.match(sentTo, /\/v1\/audio\/wake\?for=stop$/);
    const failed = [
      async () => {
        throw new Error("Failed to fetch");
      },
      async () => ({ ok: false, json: async () => ({ stop: true }) }),
    ];
    for (const fetcher of failed) assert.equal((await checkStop("wav", { fetcher, getToken })).stop, false);

    // On unless the person turned it off.
    assert.equal(readStopSetting({ getItem: () => null }), true);
    assert.equal(readStopSetting({ getItem: () => "off" }), false);
    assert.equal(readStopSetting(undefined), true);
    const kept = new Map<string, string>();
    const real = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k),
    };
    writeStopSetting(false, real);
    assert.equal(readStopSetting(real), false);
    writeStopSetting(true, real);
    assert.equal(readStopSetting(real), true);
  });
});

describe("stopping Enio by voice", () => {
  const stopOn = (answers: unknown[] = []) => {
    const heard: unknown[] = [];
    return {
      heard,
      barge: {
        check: async (wav: unknown) => {
          heard.push(wav);
          return answers.length ? answers.shift() : { stop: false };
        },
      },
    };
  };

  test("without it the microphone is closed while Enio answers, as it always was", async () => {
    const turn = gate<void>();
    const t = await build({ sendTurn: () => turn.promise });
    await t.loop.start({ awake: true });
    void t.utter()("request");
    await tick();
    assert.equal(t.loop.state, "thinking");
    assert.equal(t.mic.open, false);
    turn.open();
  });

  test("while Enio thinks and speaks the microphone hears one thing, and stop cuts the reply", async () => {
    const turn = gate<void>();
    const spoken = gate<void>();
    const s = stopOn([{ stop: false }, { stop: true }]);
    let transcribed = 0;
    const t = await build({
      barge: s.barge,
      sendTurn: () => turn.promise,
      speakDone: () => spoken.promise,
      transcribe: async () => {
        transcribed++;
        return "tell me a long story";
      },
    });
    await t.loop.start({ awake: true });
    void t.utter()("request");
    await tick();
    assert.equal(t.loop.state, "thinking");
    assert.deepEqual(t.mic, { open: true, quick: true }, "open, with the stop word's short endpoint");

    // Something said that is not stop: checked, forgotten, never a request.
    await t.utter()("somebody talking");
    assert.deepEqual(s.heard, ["somebody talking"]);
    assert.equal(transcribed, 1, "nothing heard while Enio answers is transcribed");
    assert.equal(t.calls.interruptTurn, 0);

    turn.open();
    await tick();
    assert.equal(t.loop.state, "speaking");
    await t.utter()("stop");
    assert.equal(t.calls.interruptTurn, 1, "the turn is aborted and the speech cut");
    assert.equal(t.loop.state, "listening");
    assert.deepEqual(t.mic, { open: true, quick: false }, "and it listens for a request as it normally does");
    assert.equal(transcribed, 1);
    assert.deepEqual(t.sent, []);

    // The cut reply's own continuation wakes up late and changes nothing.
    spoken.open();
    await tick();
    assert.equal(t.loop.state, "listening");
  });

  test("a check that fails, hangs or answers in another shape is not a stop", async () => {
    const turn = gate<void>();
    const hung = gate<unknown>();
    const answers: (() => Promise<unknown>)[] = [
      async () => {
        throw new Error("transcriber gone");
      },
      async () => ({ stop: "true" }),
      async () => null,
      () => hung.promise,
    ];
    const t = await build({
      barge: { check: () => answers.shift()!() },
      sendTurn: () => turn.promise,
    });
    await t.loop.start({ awake: true });
    void t.utter()("request");
    await tick();
    for (let i = 0; i < 3; i++) await t.utter()("x");
    void t.utter()("y");
    await tick();
    assert.equal(t.calls.interruptTurn, 0);
    assert.equal(t.calls.errors, 0, "and it is not reported: Enio's own voice is asked about all the time");
    assert.equal(t.loop.state, "thinking");

    // An answer that arrives after the reply is over stops nothing.
    turn.open();
    await tick();
    await tick();
    assert.equal(t.loop.state, "listening");
    hung.open({ stop: true });
    await tick();
    assert.equal(t.calls.interruptTurn, 0);
    assert.equal(t.loop.state, "listening");
  });

  test("what was being heard under Enio's voice does not end as a request", async () => {
    const turn = gate<void>();
    const t = await build({ barge: stopOn().barge, sendTurn: () => turn.promise });
    await t.loop.start({ awake: true });
    void t.utter()("request");
    await tick();
    const pausesBefore = t.calls.pause;
    turn.open();
    await tick();
    await tick();
    assert.equal(t.loop.state, "listening");
    // Closed and opened again on the way back: the recorder forgets an
    // utterance it was in the middle of.
    assert.ok(t.calls.pause > pausesBefore);
    assert.deepEqual(t.mic, { open: true, quick: false });
  });

  test("a reply to something typed can be stopped by voice, and the loop stays held until it is let go", async () => {
    const s = stopOn([{ stop: true }]);
    const t = await build({ barge: s.barge });
    await t.loop.start();
    assert.equal(t.loop.state, "armed");
    t.loop.setHeld(true, { mute: false });
    assert.equal(t.loop.state, "armed", "still armed to whoever draws it");
    assert.deepEqual(t.mic, { open: true, quick: true });
    await t.utter()("stop");
    assert.equal(t.calls.interruptTurn, 1);
    assert.deepEqual(t.sent, []);
    assert.equal(t.checked.length, 0, "it was not put to the wake check: nothing said then is a request");
    t.loop.setHeld(false);
    await tick();
    await tick();
    assert.equal(t.loop.state, "armed");
    assert.deepEqual(t.mic, { open: true, quick: false });
  });

  test("a dictation or a meeting is a muted microphone, stop word or no", async () => {
    const s = stopOn([{ stop: true }]);
    const t = await build({ barge: s.barge });
    await t.loop.start();
    t.loop.setHeld(true, { mute: true });
    assert.equal(t.mic.open, false);
    await t.utter()("somebody in the meeting says stop");
    assert.deepEqual(s.heard, [], "none of it is sent anywhere");
    assert.equal(t.calls.interruptTurn, 0);

    // Why it is held can change while it is: a reply read aloud, then a
    // dictation begun under it.
    t.loop.setHeld(true, { mute: false });
    assert.equal(t.mic.open, true);
    t.loop.setHeld(true, { mute: true });
    assert.equal(t.mic.open, false);
    await t.utter()("dictated words");
    assert.deepEqual(s.heard, []);
  });

  test("the stop word's endpoint is shorter than an utterance's, and put back", async () => {
    const { createVadTracker, QUICK_HANG_MS, QUICK_MIN_MS, HANG_MS, MIN_UTTERANCE_MS } = (await import(REC)) as any;
    assert.ok(QUICK_HANG_MS < HANG_MS && QUICK_MIN_MS < MIN_UTTERANCE_MS);
    const blockMs = (4096 / 48000) * 1000;
    const run = (tracker: any, loud: number) => {
      const out: string[] = [];
      for (let i = 0; i < loud; i++) out.push(tracker.push(0.1));
      for (let i = 0; i < 20; i++) out.push(tracker.push(0));
      return out.filter(Boolean);
    };
    // Four loud blocks is a quick "stop": about 340 ms.
    const normal = createVadTracker({ blockMs });
    assert.deepEqual(run(normal, 4), ["start", "drop"], "an utterance this short is a cough");
    const quick = createVadTracker({ blockMs });
    quick.tune({ hangMs: QUICK_HANG_MS, minMs: QUICK_MIN_MS });
    const events: string[] = [];
    let blocksToEnd = 0;
    for (let i = 0; i < 4; i++) events.push(quick.push(0.1));
    while (events.at(-1) !== "end" && blocksToEnd < 30) {
      events.push(quick.push(0));
      blocksToEnd++;
    }
    assert.equal(events.at(-1), "end", "the stop word is kept");
    assert.ok(blocksToEnd * blockMs < 600, "and Enio goes on for about half a second after it, not a second");
    quick.tune({ hangMs: HANG_MS, minMs: MIN_UTTERANCE_MS });
    assert.deepEqual(run(quick, 4), ["start", "drop"]);
  });
});
