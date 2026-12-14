import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fork } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { config, projectRoot } from "./config.js";

/**
 * Speech in and speech out, both local.
 *
 * Two different tools on purpose, rather than one stack that does both:
 *
 *   in   mlx-whisper — same MLX runtime as the chat and vision models, and a
 *        dedicated package rather than mlx-vlm's audio queue, which returns
 *        200 with no audio for speech and hangs on transcription in 0.6.10.
 *   out  macOS `say` — already on the machine, offline, instant, and needs no
 *        model at all. A neural voice sounds better and can replace this the
 *        day the mlx-audio path works; until then, shipping something that
 *        speaks beats shipping something that would.
 *
 * Both degrade to nothing rather than failing: no whisper install means the
 * microphone button is withheld, and no `say` means replies stay silent.
 */

/** Whisper runs in the vision venv — same isolation, same reasoning. */
function venvPython(): string {
  return join(config.visionVenvDir, "bin", "python");
}

export function whisperInstalled(): boolean {
  return existsSync(venvPython());
}

export interface Transcription {
  text: string;
  error?: string;
  /** Present only on an answer to a wake check (scripts/wake_word.py). */
  wake?: WakeAnswer;
}

/**
 * Whether an utterance began with the wake phrase, as the worker scored it.
 *
 * `score` is how likely the name was (a mean log-probability, higher is
 * surer) and comes back whether or not it woke: it is the one number that
 * tells a person why their own "Hey Enio" did nothing.
 */
export interface WakeAnswer {
  woke: boolean;
  phrase: string | null;
  score: number | null;
  /** What was asked in the same breath, the phrase left out. */
  rest: string;
  /** Only on a check made while Enio was answering: it began with "stop". */
  stop?: boolean;
  stopScore?: number | null;
}

/**
 * Transcribe a 16kHz mono WAV.
 *
 * Spawned rather than kept resident: dictation is bursty, the model is ~500MB,
 * and holding it between utterances would compete with the chat model for
 * exactly the memory this project spends so much effort not wasting.
 */
/**
 * The resident worker, and a FIFO of who is waiting for what.
 *
 * Starting Python and importing mlx_whisper costs about a second, which live
 * dictation was paying on every pass -- most of the delay between speaking and
 * seeing words. One process pays it once and keeps the weights loaded.
 *
 * Responses are matched to requests by order, which is safe because the worker
 * reads one line and answers one line before reading the next. The first
 * attempt at this attached a listener per request and read up to the first
 * newline; when two responses arrived in one chunk the second was discarded,
 * and every answer after that belonged to the previous question. One reader
 * that owns the buffer is the only version of this that stays in step.
 */
let worker: ChildProcessWithoutNullStreams | null = null;
let workerReady: Promise<void> | null = null;
const pending: ((result: Transcription) => void)[] = [];

function settleAll(result: Transcription): void {
  while (pending.length > 0) pending.shift()!(result);
}

function startWorker(): Promise<void> {
  if (workerReady) return workerReady;

  workerReady = new Promise<void>((resolve, reject) => {
    const script = join(projectRoot, "scripts", "transcribe_worker.py");
    const child = spawn(venvPython(), [script], { stdio: ["pipe", "pipe", "pipe"] });
    worker = child;

    let buffer = "";
    let ready = false;

    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();

      let newline: number;
      while ((newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;

        let parsed: { ready?: boolean; text?: string; error?: string; wake?: WakeAnswer };
        try {
          parsed = JSON.parse(line);
        } catch {
          pending.shift()?.({ text: "", error: "unreadable worker response" });
          continue;
        }

        if (!ready && parsed.ready) {
          ready = true;
          resolve();
          continue;
        }

        pending.shift()?.(
          parsed.error
            ? { text: "", error: parsed.error }
            : { text: parsed.text ?? "", ...(parsed.wake ? { wake: parsed.wake } : {}) },
        );
      }
    });

    // A dead worker must not leave callers waiting on a promise that will never
    // settle. Everyone in the queue is told, and the next call starts a fresh
    // process.
    child.on("exit", () => {
      worker = null;
      workerReady = null;
      settleAll({ text: "", error: "transcription worker stopped" });
      if (!ready) reject(new Error("worker exited before it was ready"));
    });

    child.on("error", (err) => {
      worker = null;
      workerReady = null;
      settleAll({ text: "", error: err.message });
      reject(err);
    });
  });

  return workerReady;
}

async function ask(
  path: string,
  model: string,
  wake: { floor: number | null; stop?: boolean } | null = null,
): Promise<Transcription> {
  try {
    await startWorker();
  } catch (err) {
    return { text: "", error: (err as Error).message };
  }

  const child = worker;
  if (!child) return { text: "", error: "worker unavailable" };

  return new Promise<Transcription>((resolve) => {
    pending.push(resolve);
    const request = wake
      ? {
          path,
          model,
          wake: true,
          ...(wake.floor === null ? {} : { floor: wake.floor }),
          ...(wake.stop ? { stop: true } : {}),
        }
      : { path, model };
    child.stdin.write(`${JSON.stringify(request)}\n`);
  });
}

/**
 * Transcribe a 16kHz mono WAV.
 *
 * Spawned rather than kept resident: dictation is bursty, the model is ~500MB,
 * and holding it between utterances would compete with the chat model for
 * exactly the memory this project spends so much effort not wasting.
 */
/**
 * Transcribe a 16kHz mono WAV.
 *
 * `fast` picks the smaller model, for the interim passes during live dictation
 * where being a second behind matters more than a perfect noun. The final pass
 * uses the accurate one, so what gets sent is what the better model heard.
 */
export async function transcribeWav(
  path: string,
  opts: { fast?: boolean } = {},
): Promise<Transcription> {
  if (!whisperInstalled()) {
    return { text: "", error: "speech recognition is not installed" };
  }
  return ask(path, opts.fast ? config.voiceModelFast : config.voiceModel);
}

/**
 * Does this utterance begin with "Hey Enio"?
 *
 * The same worker and the same weights as transcription, asked a different
 * question: not what was said, but how likely each phrase of a closed list
 * is as the opening of the audio (scripts/wake_word.py has why a transcript
 * cannot answer it). One queue, so a wake check waits its turn behind a
 * dictation pass and never runs beside one.
 *
 * Anything wrong is "did not wake". A check that fails must never read as
 * the phrase having been said: what follows a wake is an open microphone.
 */
export async function wakeCheckWav(
  path: string,
  { stop = false }: { stop?: boolean } = {},
): Promise<WakeAnswer & { error?: string }> {
  const asleep: WakeAnswer = { woke: false, phrase: null, score: null, rest: "", ...(stop ? { stop: false } : {}) };
  if (!whisperInstalled()) return { ...asleep, error: "speech recognition is not installed" };
  const result = await ask(path, config.voiceModelFast, { floor: config.wakeFloor, stop });
  if (result.error || !result.wake) return { ...asleep, error: result.error ?? "no answer" };
  return wakeAnswerFrom(result.wake, { stop });
}

/** The worker's answer held to its shape: it is another process's JSON. */
export function wakeAnswerFrom(raw: unknown, { stop = false }: { stop?: boolean } = {}): WakeAnswer {
  const r = (raw ?? {}) as Record<string, unknown>;
  const woke = r.woke === true && typeof r.phrase === "string" && r.phrase.length > 0;
  return {
    woke,
    phrase: woke ? (r.phrase as string) : null,
    score: typeof r.score === "number" && Number.isFinite(r.score) ? r.score : null,
    // Asked while Enio was answering, nothing after the phrase is a request:
    // it was said over Enio's own voice, and all it can mean is "stop".
    rest: woke && !stop && typeof r.rest === "string" ? r.rest.trim() : "",
    // Stopped needs the literal true, as woken does, and is only ever part
    // of an answer to the question that asked for it.
    ...(stop
      ? {
          stop: r.stop === true,
          stopScore: typeof r.stopScore === "number" && Number.isFinite(r.stopScore) ? r.stopScore : null,
        }
      : {}),
  };
}

/**
 * Kokoro, loaded once and kept -- in its own process.
 *
 * ~90MB at q8 and it stays resident, unlike the vision and dictation models
 * which are spawned per use. Speech is the one that would be noticed: a reply
 * arriving three seconds before it can be spoken is worse than the memory it
 * saves, and 90MB next to Maple's 6.9GB is not the thing worth reclaiming.
 *
 * Its own process rather than this thread, because kokoro-js synthesises
 * synchronously and a sentence held the server's event loop for the length
 * of the clip: nothing answered while a reply was being read aloud, and the
 * launcher's health probe took the silence for a crash. A process rather
 * than a worker thread, because onnxruntime-node cannot be loaded by two
 * isolates of one process -- the embedding model loads it here, and the
 * worker version took the agent down with a SIGABRT (see voice-worker.ts).
 *
 * Replies are matched to requests by id, and a worker that dies settles every
 * caller still waiting -- the transcription worker's rule, for the same
 * reason: a promise nobody will ever resolve is a button stuck on "speaking".
 */
export interface VoiceWorkerLike {
  postMessage(msg: unknown): void;
  on(event: string, fn: (...args: any[]) => void): unknown;
  ref(): void;
  unref(): void;
  terminate(): unknown;
}

interface VoiceReply {
  id: number;
  ok: boolean;
  wav?: Uint8Array | ArrayBuffer;
  voices?: string[];
  error?: string;
}

export interface VoiceClient {
  warm(): Promise<boolean>;
  synthesize(text: string): Promise<Buffer | null>;
  voices(): Promise<string[]>;
  stop(): void;
}

export function createVoiceClient(deps: {
  spawn: () => VoiceWorkerLike;
  engine: () => string;
  voice: () => string;
  model: () => string;
}): VoiceClient {
  let worker: VoiceWorkerLike | null = null;
  let nextId = 1;
  const pending = new Map<number, (reply: VoiceReply) => void>();

  const settleAll = (error: string): void => {
    for (const [id, resolve] of pending) resolve({ id, ok: false, error });
    pending.clear();
  };
  // Referenced only while something is owed: an idle worker must not hold a
  // one-shot CLI (enio voice --voices) open after it has printed.
  const idle = (): void => {
    if (pending.size === 0) worker?.unref();
  };

  const ensure = (): VoiceWorkerLike => {
    if (worker) return worker;
    const w = deps.spawn();
    worker = w;
    w.on("message", (reply: VoiceReply) => {
      const resolve = pending.get(reply.id);
      if (!resolve) return;
      pending.delete(reply.id);
      resolve(reply);
      idle();
    });
    const gone = (why: string): void => {
      if (worker === w) worker = null;
      settleAll(why);
    };
    w.on("error", (err: Error) => gone(err?.message ?? "voice worker failed"));
    w.on("exit", (code: number) => gone(`voice worker stopped (code ${code})`));
    return w;
  };

  const request = (msg: { op: "warm" | "voices" | "speak"; text?: string; voice?: string }): Promise<VoiceReply> =>
    new Promise((resolve) => {
      const id = nextId++;
      try {
        const w = ensure();
        pending.set(id, resolve);
        w.ref();
        w.postMessage({ id, model: deps.model(), ...msg });
      } catch (err) {
        pending.delete(id);
        resolve({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    });

  return {
    /**
     * Load the voice model without speaking anything.
     *
     * Kokoro loads on first use, which put roughly four and a half seconds in
     * front of the first spoken sentence of a session -- heard as the
     * assistant sitting silent after the answer was already on screen. The
     * desktop calls this when speech is switched on, so the wait happens while
     * the user is reading rather than while they are waiting to be read to.
     * Safe to call repeatedly: the worker loads once and answers every call
     * after the first from the same load.
     */
    async warm(): Promise<boolean> {
      if (deps.engine() !== "kokoro") return false;
      return (await request({ op: "warm" })).ok;
    },
    /**
     * Text to a WAV buffer, or null if synthesis is unavailable.
     *
     * Null rather than throwing: a reply that cannot be spoken has still been
     * read, and the caller's job is to fall back quietly, not to surface a
     * failure about a feature that is decoration.
     */
    async synthesize(text: string): Promise<Buffer | null> {
      const trimmed = text.trim();
      if (!trimmed || deps.engine() === "off") return null;
      // Capped because the first sentence is what anyone actually listens to,
      // and synthesising four paragraphs nobody waits for costs real seconds.
      const reply = await request({ op: "speak", text: trimmed.slice(0, 1200), voice: deps.voice() });
      if (!reply.ok || !reply.wav) return null;
      const wav = reply.wav;
      return Buffer.from(wav instanceof ArrayBuffer ? new Uint8Array(wav) : wav);
    },
    /** Which voices this build can speak in. */
    async voices(): Promise<string[]> {
      const reply = await request({ op: "voices" });
      return reply.ok ? (reply.voices ?? []) : [];
    },
    stop(): void {
      const w = worker;
      worker = null;
      settleAll("voice worker stopped");
      try {
        void w?.terminate();
      } catch {
        // Already gone.
      }
    },
  };
}

/** A forked child behind the same shape a worker thread had; tests inject a fake. */
function forkVoiceWorker(): VoiceWorkerLike {
  // Next to this file in dist/, which is what runs. Advanced serialisation
  // carries the WAV as bytes; stderr stays attached so a failing load says why.
  const child = fork(new URL("./voice-worker.js", import.meta.url), [], {
    serialization: "advanced",
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  return {
    postMessage: (msg) => {
      child.send(msg as object);
    },
    on: (event, fn) => child.on(event, fn),
    // The IPC channel holds the parent open on its own account; both must let go.
    ref: () => {
      child.ref();
      child.channel?.ref();
    },
    unref: () => {
      child.unref();
      child.channel?.unref();
    },
    terminate: () => child.kill(),
  };
}

/** How much quiet a spoken clip keeps at each end. */
export const KEEP_LEAD_MS = 90;
export const KEEP_TAIL_MS = 160;
/** Below this a sample is the engine's own floor, not speech. Low enough to
 *  keep a soft first consonant ("h", "s", "f"), which is the part of a
 *  sentence a careless trim removes. */
const QUIET = 0.008;

/**
 * Cut the silence an engine leaves at both ends of a clip.
 *
 * Measured on Kokoro: every clip opens with about 240 ms of near-silence and
 * closes with 450 to 630 ms. A reply is spoken one sentence per clip, so
 * between every two sentences sat three quarters of a second of nothing —
 * which is most of why speech fell behind the text, and why a face held its
 * mouth still mid-answer. A natural pause between sentences is about a
 * quarter of a second; this leaves that much.
 *
 * Only the ends are touched, never a pause inside a sentence. Any clip this
 * cannot read — a format other than 16-bit PCM or 32-bit float, a header it
 * does not recognise, a clip that is silence throughout — is returned as it
 * came: a clip with long pauses is still a spoken sentence, and a mangled
 * one is not.
 */
export function trimSilence(wav: Buffer, leadMs = KEEP_LEAD_MS, tailMs = KEEP_TAIL_MS): Buffer {
  try {
    if (wav.length < 44 || wav.toString("latin1", 0, 4) !== "RIFF" || wav.toString("latin1", 8, 12) !== "WAVE") return wav;
    let at = 12;
    let fmt: { format: number; channels: number; rate: number; bits: number; block: number } | null = null;
    let data: { at: number; size: number; sizeAt: number } | null = null;
    while (at + 8 <= wav.length) {
      const id = wav.toString("latin1", at, at + 4);
      const size = wav.readUInt32LE(at + 4);
      if (id === "fmt ") {
        fmt = {
          format: wav.readUInt16LE(at + 8),
          channels: wav.readUInt16LE(at + 10),
          rate: wav.readUInt32LE(at + 12),
          block: wav.readUInt16LE(at + 20),
          bits: wav.readUInt16LE(at + 22),
        };
      } else if (id === "data") {
        data = { at: at + 8, size: Math.min(size, wav.length - at - 8), sizeAt: at + 4 };
        break;
      }
      at += 8 + size + (size % 2);
    }
    if (!fmt || !data || fmt.block === 0 || fmt.rate === 0) return wav;
    const float = fmt.format === 3 && fmt.bits === 32;
    const pcm16 = fmt.format === 1 && fmt.bits === 16;
    if (!float && !pcm16) return wav;

    const frames = Math.floor(data.size / fmt.block);
    const loud = (frame: number): boolean => {
      for (let c = 0; c < fmt!.channels; c++) {
        const o = data!.at + frame * fmt!.block + c * (fmt!.bits / 8);
        const v = float ? wav.readFloatLE(o) : wav.readInt16LE(o) / 32768;
        if (Math.abs(v) > QUIET) return true;
      }
      return false;
    };
    let first = 0;
    while (first < frames && !loud(first)) first++;
    if (first === frames) return wav; // silence throughout: not ours to shorten
    let last = frames - 1;
    while (last > first && !loud(last)) last--;

    const from = Math.max(0, first - Math.round((leadMs / 1000) * fmt.rate));
    const to = Math.min(frames, last + 1 + Math.round((tailMs / 1000) * fmt.rate));
    if (from === 0 && to === frames) return wav;

    const body = wav.subarray(data.at + from * fmt.block, data.at + to * fmt.block);
    // Everything up to the samples is kept as it was, and anything after the
    // data chunk is dropped: nothing a player needs lives there.
    const out = Buffer.concat([wav.subarray(0, data.at), body]);
    out.writeUInt32LE(out.length - 8, 4);
    out.writeUInt32LE(body.length, data.sizeAt);
    return out;
  } catch {
    return wav;
  }
}

const voiceClient = createVoiceClient({
  spawn: forkVoiceWorker,
  engine: () => config.ttsEngine,
  voice: () => config.kokoroVoice,
  model: () => config.kokoroModel,
});

export const warmVoice = (): Promise<boolean> => voiceClient.warm();
export const synthesize = async (text: string): Promise<Buffer | null> => {
  const wav = await voiceClient.synthesize(text);
  return wav ? trimSilence(wav) : null;
};
export const kokoroVoices = (): Promise<string[]> => voiceClient.voices();

/**
 * Speak text aloud through the system voice.
 *
 * Fire and forget, and deliberately not awaited by the turn: a reply that has
 * already been read on screen must not be held up by finishing the sentence
 * out loud.
 */
export function speak(text: string): void {
  if (process.platform !== "darwin") return;

  const trimmed = text.trim();
  if (!trimmed) return;

  // Passed as an argument rather than through a shell, so nothing in a model's
  // reply can be interpreted as a command.
  const args = config.voiceName ? ["-v", config.voiceName] : [];
  const child = spawn("say", [...args, "--", trimmed.slice(0, 2000)], { stdio: "ignore" });
  child.on("error", () => {
    /* No `say` on this machine. Silence is the correct degradation. */
  });
  child.unref();
}
