import { agentBase, agentToken } from "./host.js";

/**
 * The wake word, as the window sees it: a setting, a question put to the
 * agent, and a chime.
 *
 * Whether an utterance began with "Hey Enio" is not decided here. The agent
 * scores it against the audio (scripts/wake_word.py) and answers yes or no;
 * this file never reads a transcript for the name, because a transcript is
 * exactly what gets the name wrong. What the window owns is the part that
 * opens a microphone, and the rule for that part is the one the rest of the
 * voice code has: only a person does it. The setting is theirs: on while the
 * face they turned on is shown, off otherwise, until they say which.
 */

const KEY = "enio.wake-word";

/**
 * What the person chose: "on" (always, face or no face), "off", or "face".
 *
 * "face" is what nobody having chosen means: the wake word is on while the
 * face is on screen and off when it is not. The owner asked for that
 * default. Turning the face on is a person's act, the face says the
 * microphone is open and has the switch that closes it, and a face that has
 * to be clicked before it hears is not the assistant they asked for. Hidden
 * with nothing chosen, the microphone is closed, as it was.
 *
 * Anything that cannot be read is "face", which with no face is closed.
 */
export function readWakeChoice(storage = globalThis.localStorage) {
  try {
    const kept = storage?.getItem(KEY);
    return kept === "on" || kept === "off" ? kept : "face";
  } catch {
    return "face";
  }
}

export function writeWakeChoice(choice, storage = globalThis.localStorage) {
  try {
    if (choice === "on" || choice === "off") storage?.setItem(KEY, choice);
    else storage?.removeItem(KEY);
  } catch {
    // A window that cannot remember goes by the face.
  }
}

/** Whether the microphone should be waiting for the phrase right now. */
export function wakeWanted(choice, faceShown) {
  if (choice === "on") return true;
  if (choice === "off") return false;
  return Boolean(faceShown);
}

/**
 * The choice a switch writes. The one in Settings says always or never.
 * The one on the face says "with the face": picked there, the wake word
 * must not outlive the face it was picked on, so it never writes "on", and
 * it leaves an "on" from Settings alone, which already covers the face.
 */
export function choiceFrom(where, on, current = "face") {
  if (!on) return "off";
  if (where === "settings") return "on";
  return current === "on" ? "on" : "face";
}

/**
 * The agent's answer held to its shape. Woken needs the literal true: this
 * is what stands between a sentence said in the room and an open turn, and
 * "truthy" is not a yes.
 */
export function wakeFrom(body) {
  const woke = body?.woke === true;
  return {
    woke,
    phrase: woke && typeof body.phrase === "string" ? body.phrase : null,
    score: typeof body?.score === "number" ? body.score : null,
    rest: woke && typeof body.rest === "string" ? body.rest.trim() : "",
  };
}

// Worked out at each ask: off the Mac the address is a pairing's, which
// arrives after this file is read (lib/host.js).
const wakeUrl = () => `${agentBase()}/v1/audio/wake`;

async function ask(url, wav, { fetcher, getToken }) {
  try {
    const token = await getToken();
    const res = await fetcher(url, {
      method: "POST",
      headers: {
        "Content-Type": "audio/wav",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: wav,
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/**
 * Ask the agent whether this utterance began with the wake phrase. Anything
 * that goes wrong is "no": the loop calls this for every sentence the room
 * says, and a failure must never read as having been called.
 */
export async function checkWake(wav, { fetcher = globalThis.fetch, getToken = agentToken } = {}) {
  return wakeFrom(await ask(wakeUrl(), wav, { fetcher, getToken }));
}

/**
 * The answer to "was Enio told to stop?", held to its shape as a wake is.
 * Stop needs a literal true from either half: the word, or the wake phrase,
 * which said over a reply means the same thing.
 */
export function stopFrom(body) {
  return {
    stop: body?.stop === true || body?.woke === true,
    score: typeof body?.stopScore === "number" ? body.stopScore : typeof body?.score === "number" ? body.score : null,
  };
}

/**
 * Ask the agent whether this utterance, heard while Enio was answering,
 * began with "stop" or the wake phrase. A failure is "no", for the reason
 * a wake's is: Enio's own voice is in the room while this is asked.
 */
export async function checkStop(wav, { fetcher = globalThis.fetch, getToken = agentToken } = {}) {
  return stopFrom(await ask(`${wakeUrl()}?for=stop`, wav, { fetcher, getToken }));
}

const STOP_KEY = "enio.voice-stop";

/** Stopping Enio by voice is on unless the person turned it off: it is the
 *  way out for a room where Enio's own voice sets it off. */
export function readStopSetting(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(STOP_KEY) !== "off";
  } catch {
    return true;
  }
}

export function writeStopSetting(on, storage = globalThis.localStorage) {
  try {
    if (on) storage?.removeItem(STOP_KEY);
    else storage?.setItem(STOP_KEY, "off");
  } catch {
    // Not remembered is on.
  }
}

// The chime says "listening now": the loop closes the microphone, plays it,
// and opens the microphone when it has ended (voice-loop.js). So nothing of
// it is heard as speech, and it is as long and as loud as a cue has to be
// to be noticed from across a room. The first one was 140 ms at a third of
// this level, kept short and faint because it played into an open
// microphone, and the owner's next request was for a chime.
export const CHIME_MS = 300;
// Quiet after the last note before the microphone opens: what the room
// gives back of it.
export const CHIME_TAIL_MS = 60;
const CHIME_LEVEL = 0.22;
// A suspended context is given this long to start before the chime is
// scheduled anyway: its clock does not run until it has.
const RESUME_MS = 250;

/**
 * Two rising notes: "I heard you, go on". Resolves when the chime has
 * ended and the room has had a moment to go quiet, which is when the
 * microphone may open. Never throws; a chime that cannot play costs only
 * the chime, and resolves at once.
 */
export async function wakeChime(context, { later = setTimeout } = {}) {
  try {
    if (!context || context.state === "closed") return;
    if (context.state === "suspended") {
      await Promise.race([context.resume(), new Promise((r) => later(r, RESUME_MS))]).catch(() => {});
    }
    const now = context.currentTime + 0.01;
    const note = CHIME_MS / 2000;
    [660, 880].forEach((hz, i) => {
      const osc = context.createOscillator();
      const gain = context.createGain();
      const at = now + i * note;
      osc.type = "sine";
      osc.frequency.value = hz;
      // A ramp on each side: a tone that starts at full level is a click.
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(CHIME_LEVEL, at + 0.012);
      gain.gain.linearRampToValueAtTime(0, at + note);
      osc.connect(gain);
      gain.connect(context.destination);
      osc.start(at);
      osc.stop(at + note + 0.01);
    });
    await new Promise((r) => later(r, CHIME_MS + CHIME_TAIL_MS));
  } catch {
    // No audio output is no chime.
  }
}

/**
 * Why the loop's microphone is held, and how.
 *
 * Two different things close it. Enio is making sound (a reply being
 * written that will be read, or anything being read aloud): the microphone
 * may stay open for one question only, whether Enio was told to stop, and
 * what it hears is otherwise forgotten. Or the speech in the room is for
 * something else (a message being dictated, a meeting being recorded): that
 * is a muted microphone and nothing less, because none of it is for Enio
 * and a meeting is other people's words.
 *
 * `held` is whether the loop is held at all; `mute` is the second kind.
 */
export function holdFor({ replying = false, speaking = false, dictating = false, meeting = false, armed = false } = {}) {
  const mute = Boolean(armed && (dictating || meeting));
  const sounding = Boolean(replying || (armed && speaking));
  return { held: mute || sounding, mute };
}
