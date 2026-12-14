/**
 * Enio's own alarms and timers: the store, the ring, and what the
 * conversation is told.
 *
 * An alarm here is a row and a clock. It does not go through the Clock
 * app (which has no command line and no scripting dictionary), Calendar
 * or Reminders, so it is the same on Linux, needs no grant, and nothing
 * about it is a guess at a window. What that costs is said wherever one is
 * set: it rings on this computer, and only while Enio is running and the
 * computer is awake. A sleeping Mac runs no timer, and Enio cannot wake
 * one (that takes an administrator's password). An alarm that came due
 * while nobody was there to ring it is "missed", and said so when Enio is
 * next up, never rung hours late.
 *
 * Who may set one. The harness, when the person's own message reads as an
 * alarm by grammar (alarm-ask.ts): the time is theirs, read exactly, and
 * the reply says what was read with a Cancel under it. A person, by the
 * routes and `enio alarm`. A model only through a step of a plan, which a
 * person approves on a card that shows the time. No tool sets, lists or
 * cancels one: a notification a model could ask for is an interruption at
 * a time it chose (notices.ts).
 *
 * It rings where the row is claimed. `enio serve` and `enio daemon` both
 * watch; the move from waiting to ringing is one UPDATE that only one of
 * them wins, so it never rings twice, and a Stop from any process ends it
 * because the ring reads the row between sounds.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { DEFAULT_LABEL, LABEL_LIMIT, TIMER_LABEL, readAlarmTime, readSpan, sayDuration, tidyLabel, type AlarmAsk } from "./alarm-ask.js";
import { config } from "./config.js";
import { getDb } from "./memory/db.js";
import { sayWhen } from "./reminders.js";
import type { Widget } from "./types.js";

export type AlarmStatus = "waiting" | "ringing" | "rang" | "missed" | "cancelled";

export interface Alarm {
  id: string;
  /** When it rings, in milliseconds. */
  at: number;
  label: string;
  /** Asked for as a length of time: said back as one. */
  timer: boolean;
  status: AlarmStatus;
  sessionId: string | null;
  createdAt: number;
  settledAt: number | null;
}

/** How long one rings when nobody stops it. */
export const RING_FOR_MS = 60_000;
/** Later than this and it is missed, not rung: an alarm an hour late is
 *  wrong about the one thing it is for. */
export const LATE_MS = 5 * 60_000;
/** How many may wait at once. A person has a handful; a loop has a hundred. */
export const WAITING_LIMIT = 50;
/** No alarm is for further off than this: a date that far is a mistake in
 *  the reading more often than a wish. */
const FURTHEST_MS = 366 * 86_400_000;

/** Said under every alarm that is set. One sentence, the same everywhere. */
export const RINGS_WHERE = "It rings on this computer, and only while Enio is running and the computer is awake.";

const COLUMNS = "id, at, label, timer, status, session_id AS sessionId, created_at AS createdAt, settled_at AS settledAt";
type Row = Omit<Alarm, "timer"> & { timer: number };
const fromRow = (r: Row): Alarm => ({ ...r, timer: Boolean(r.timer) });

export function getAlarm(id: string): Alarm | null {
  const row = getDb().prepare(`SELECT ${COLUMNS} FROM alarms WHERE id = ?`).get(id) as Row | undefined;
  return row ? fromRow(row) : null;
}

/** Soonest first. With no status given: the ones still to ring, and any ringing now. */
export function listAlarms(opts: { status?: AlarmStatus[]; sessionId?: string; since?: number } = {}): Alarm[] {
  const status = opts.status ?? ["waiting", "ringing"];
  const rows = getDb()
    .prepare(
      `SELECT ${COLUMNS} FROM alarms WHERE status IN (${status.map(() => "?").join(",")})` +
        (opts.sessionId ? " AND session_id = ?" : "") +
        (opts.since ? " AND at >= ?" : "") +
        " ORDER BY at ASC",
    )
    .all(...status, ...(opts.sessionId ? [opts.sessionId] : []), ...(opts.since ? [opts.since] : [])) as Row[];
  return rows.map(fromRow);
}

export type SetResult = { ok: true; alarm: Alarm; already: boolean } | { ok: false; reason: string };

/**
 * Set one. Refused for a time that has gone, one too far off, and past the
 * limit; the same time and label already waiting is that alarm again, so a
 * request sent twice is one alarm.
 */
export function setAlarm(input: { at: Date | number; label?: string; timer?: boolean; sessionId?: string | null }, now = Date.now()): SetResult {
  const at = typeof input.at === "number" ? input.at : input.at.getTime();
  if (!Number.isFinite(at)) return { ok: false, reason: "That is not a time." };
  if (at <= now) return { ok: false, reason: "That time has already passed." };
  if (at - now > FURTHEST_MS) return { ok: false, reason: "That is more than a year away." };
  const label = String(input.label ?? "").replace(/\s+/g, " ").trim().slice(0, LABEL_LIMIT) || (input.timer ? TIMER_LABEL : DEFAULT_LABEL);
  const db = getDb();
  const waiting = listAlarms({ status: ["waiting"] });
  // To the minute for an alarm; a timer is a length from now, and asked
  // for twice it is two timers.
  const same = input.timer ? undefined : waiting.find((a) => !a.timer && Math.floor(a.at / 60_000) === Math.floor(at / 60_000) && a.label === label);
  if (same) return { ok: true, alarm: same, already: true };
  if (waiting.length >= WAITING_LIMIT) return { ok: false, reason: `${WAITING_LIMIT} alarms are already set. Cancel one first.` };
  const id = randomUUID();
  db.prepare("INSERT INTO alarms (id, at, label, timer, status, session_id, created_at) VALUES (?, ?, ?, ?, 'waiting', ?, ?)").run(
    id,
    at,
    label,
    input.timer ? 1 : 0,
    input.sessionId ?? null,
    now,
  );
  return { ok: true, alarm: getAlarm(id)!, already: false };
}

/**
 * Cancel one that is waiting, or stop one that is ringing. Null when
 * there is no such alarm; an alarm already settled is handed back as it is.
 */
export function cancelAlarm(id: string, now = Date.now()): Alarm | null {
  const db = getDb();
  db.prepare("UPDATE alarms SET status = 'cancelled', settled_at = ? WHERE id = ? AND status = 'waiting'").run(now, id);
  db.prepare("UPDATE alarms SET status = 'rang', settled_at = ? WHERE id = ? AND status = 'ringing'").run(now, id);
  return getAlarm(id);
}

/* ── What is said ──────────────────────────────────────────────────────── */

const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const named = (a: Alarm) => (a.label !== DEFAULT_LABEL && a.label !== TIMER_LABEL ? ` — ${a.label}` : "");
/** One alarm as a line: "Mon 14 Dec at 09:55 — Wake up". */
/**
 * An alarm set from words typed where no conversation is: the window's own
 * form and a caller of the API ("7:30 am", "tomorrow at 6", "10 minutes").
 * Read by the reader the conversation uses, and refused in a sentence when
 * it does not read: nothing is set on a guess here either.
 */
export function setAlarmSaid(
  o: { when: string; label?: string; sessionId?: string | null },
  now: Date = new Date(),
): { ok: true; alarm: Alarm; already: boolean } | { ok: false; reason: string } {
  const words = o.when.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!words) return { ok: false, reason: 'Say when: "7:30 am", "tomorrow at 6" or "10 minutes".' };
  const timer = readSpan(words) !== null;
  const read = readAlarmTime(timer || /^(?:for|in|at|on|tomorrow|today|tonight)\b/i.test(words) ? words : `at ${words}`, now);
  if (!read.ok) {
    return {
      ok: false,
      reason:
        read.why === "repeats"
          ? "An alarm rings once; one that repeats is not built yet."
          : read.why === "gone"
            ? "That time has already passed."
            : `I could not read "${words}" as a time. Try "7:30 am", "tomorrow at 6" or "10 minutes".`,
    };
  }
  // Words left beside the time are said back, not dropped: "7 or 8".
  if (!o.label && /\d/.test(read.rest)) return { ok: false, reason: `I could not read "${words}" as one time.` };
  const label = tidyLabel(o.label ?? read.rest, timer ? TIMER_LABEL : DEFAULT_LABEL);
  return setAlarm({ at: read.at, label, timer, sessionId: o.sessionId ?? null }, now.getTime());
}

export const sayAlarm = (a: Alarm): string => `${sayWhen({ at: new Date(a.at), allDay: false })}${named(a)}`;

export const alarmWidget = (a: Alarm): Widget => ({ type: "alarm", id: a.id, at: a.at, label: a.label, timer: a.timer, status: a.status });

export interface AlarmAnswer {
  reply: string;
  widgets: Widget[];
  /** For the trace: what the harness did. */
  name: string;
  args: Record<string, unknown>;
}

// The next message is read as the answer (alarmAnswer), so the time alone
// is enough, and the sentence says so.
const HOW_TO_SAY = 'Say it like "alarm for 7:30 am", "alarm tomorrow at 6" or "timer for 20 minutes", or just say the time.';

/**
 * What the harness does about an alarm request, and the reply it writes.
 * Every sentence here is the harness's: no model is asked, so there is
 * nobody to say an alarm was set that was not.
 */
export function answerAlarm(ask: AlarmAsk, o: { sessionId: string | null; now?: Date }): AlarmAnswer {
  const now = o.now ?? new Date();
  if (ask.kind === "unread") {
    const reply =
      ask.why === "repeats"
        ? `An alarm of mine rings once; one that repeats is not built yet. Say a single time and I will set that. ${HOW_TO_SAY}`
        : ask.why === "gone"
          ? 'That time has already passed today. Say a later one, or "tomorrow at …".'
          : `I can set an alarm, and I could not read when this one is for. ${HOW_TO_SAY}`;
    return { reply, widgets: [], name: "alarm_unread", args: { why: ask.why } };
  }

  if (ask.kind === "set") {
    const set = setAlarm({ at: ask.at, label: ask.label, timer: ask.timer, sessionId: o.sessionId }, now.getTime());
    if (!set.ok) return { reply: `I did not set that alarm. ${set.reason}`, widgets: [], name: "alarm_refused", args: { reason: set.reason } };
    const a = set.alarm;
    const what = a.label !== DEFAULT_LABEL && a.label !== TIMER_LABEL ? `: ${a.label}` : "";
    const head = set.already
      ? `That alarm is already set for ${sayWhen({ at: new Date(a.at), allDay: false })}${what}.`
      : ask.timer
        ? `Timer set for ${sayDuration(a.at - now.getTime())}${what}. It rings at ${hhmm(a.at)}.`
        : `Alarm set for ${sayWhen({ at: new Date(a.at), allDay: false })}${what}.`;
    return { reply: `${head}\n\n${RINGS_WHERE}`, widgets: [alarmWidget(a)], name: "alarm_set", args: { id: a.id, at: new Date(a.at).toISOString(), label: a.label, timer: a.timer, already: set.already } };
  }

  const ringing = listAlarms({ status: ["ringing"] });
  const waiting = listAlarms({ status: ["waiting"] });

  if (ask.kind === "list") {
    const all = [...ringing, ...waiting];
    if (all.length === 0) return { reply: "No alarm is set.", widgets: [], name: "alarm_list", args: { count: 0 } };
    const lines = all.map((a) => `- ${sayAlarm(a)}${a.status === "ringing" ? " (ringing now)" : ""}`);
    return {
      reply: `${all.length === 1 ? "One alarm is set:" : `${all.length} alarms are set:`}\n${lines.join("\n")}\n\n${RINGS_WHERE}`,
      widgets: all.map(alarmWidget),
      name: "alarm_list",
      args: { count: all.length },
    };
  }

  // Cancel. One that is ringing is what "stop the alarm" means first.
  if (ringing.length > 0 && ask.minutes.length === 0) {
    for (const a of ringing) cancelAlarm(a.id, now.getTime());
    return { reply: ringing.length === 1 ? `Stopped the alarm${named(ringing[0]!)}.` : `Stopped ${ringing.length} alarms.`, widgets: [], name: "alarm_stopped", args: { ids: ringing.map((a) => a.id) } };
  }
  if (waiting.length === 0) return { reply: "No alarm is set, so there is nothing to cancel.", widgets: [], name: "alarm_cancel", args: { count: 0 } };
  const minuteOf = (a: Alarm) => new Date(a.at).getHours() * 60 + new Date(a.at).getMinutes();
  const meant = ask.minutes.length > 0 ? waiting.filter((a) => ask.minutes.includes(minuteOf(a))) : waiting;
  if (ask.minutes.length > 0 && meant.length === 0) {
    return {
      reply: `No alarm is set for that time. ${waiting.length === 1 ? "The one that is set" : "The ones that are set"}:\n${waiting.map((a) => `- ${sayAlarm(a)}`).join("\n")}`,
      widgets: waiting.map(alarmWidget),
      name: "alarm_cancel",
      args: { count: 0 },
    };
  }
  if (meant.length === 1 || ask.all) {
    for (const a of meant) cancelAlarm(a.id, now.getTime());
    return {
      reply: meant.length === 1 ? `Cancelled the alarm for ${sayAlarm(meant[0]!)}.` : `Cancelled ${meant.length} alarms.`,
      widgets: [],
      name: "alarm_cancel",
      args: { ids: meant.map((a) => a.id) },
    };
  }
  // Several, and which was not said: nothing is cancelled on a guess.
  return {
    reply: `${meant.length} alarms are set, and I do not know which you mean. Each has its own Cancel:\n${meant.map((a) => `- ${sayAlarm(a)}`).join("\n")}`,
    widgets: meant.map(alarmWidget),
    name: "alarm_cancel",
    args: { count: 0, asked: meant.length },
  };
}

/* ── Ringing ───────────────────────────────────────────────────────────── */

const run = promisify(execFile);

export const SOUND_RATE = 44_100;

/**
 * The alarm's own sound, as a WAV file's bytes: four short beeps and a
 * breath, the pattern of a bedside alarm.
 *
 * It was the system's Glass chime, played again and again, and the owner's
 * word for it was that it is not loud or noticeable: a soft bell that
 * fades is made to be ignored. This is made to be heard from the next
 * room. The pitch is where hearing is sharpest (about 2 kHz, with a
 * harmonic over it), each beep starts and stops at once, and the samples
 * run to nine tenths of full scale, where a system sound sits far under
 * it. How loud it comes out is still the computer's volume: Enio does not
 * change that, and a muted computer rings silently.
 *
 * Written from numbers and not shipped as a file, so there is no binary in
 * the checkout and the same sound on every platform that can play a WAV.
 * About a second long, so that Stop, which is read between plays, is
 * heard within one.
 */
export function alarmSound(): Buffer {
  const beep = 0.12;
  const gap = 0.09;
  const beeps = 4;
  const rest = 0.3;
  const seconds = beeps * (beep + gap) + rest;
  const samples = Math.round(seconds * SOUND_RATE);
  const data = Buffer.alloc(samples * 2);
  // Two milliseconds in and out: a beep that starts on a full sample
  // clicks, and the click is all a small speaker plays of it.
  const edge = 0.002;
  for (let i = 0; i < samples; i++) {
    const t = i / SOUND_RATE;
    const inBeep = t % (beep + gap);
    let v = 0;
    if (t < beeps * (beep + gap) && inBeep < beep) {
      const envelope = Math.min(1, inBeep / edge, (beep - inBeep) / edge);
      v = envelope * 0.9 * (0.62 * Math.sin(2 * Math.PI * 2093 * t) + 0.38 * Math.sin(2 * Math.PI * 3136 * t));
    }
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2);
  }
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // PCM
  head.writeUInt16LE(1, 22); // one channel
  head.writeUInt32LE(SOUND_RATE, 24);
  head.writeUInt32LE(SOUND_RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

/** Where the sound is kept once made. The name carries its version: a
 *  changed sound is a new file, never an old one played on. */
export const soundPath = (): string => join(config.dataDir, "alarm-2.wav");

/** The file, written the first time it is wanted; null when it cannot be. */
function soundFile(): string | null {
  const path = soundPath();
  try {
    if (!existsSync(path)) writeFileSync(path, alarmSound(), { mode: 0o600 });
    return path;
  } catch {
    return null;
  }
}

/**
 * The command that plays the alarm's sound once, or null where there is
 * nothing to play it with. macOS has afplay on every install. Linux has no
 * one player: PulseAudio's, PipeWire's or ALSA's, whichever is there. Not
 * run on Linux by anyone yet.
 */
export function soundCommand(file: string | null, platform: NodeJS.Platform = process.platform, exists: (path: string) => boolean = existsSync): [string, string[]] | null {
  if (!file) return null;
  if (platform === "darwin") return exists("/usr/bin/afplay") ? ["/usr/bin/afplay", [file]] : null;
  if (platform === "linux") {
    const player = ["/usr/bin/paplay", "/usr/bin/pw-play", "/usr/bin/aplay"].find(exists);
    return player ? [player, player.endsWith("aplay") && !player.endsWith("paplay") ? ["-q", file] : [file]] : null;
  }
  return null;
}

export interface RingDeps {
  notify: (title: string, body: string) => Promise<void>;
  /** Plays the sound once and resolves when it has ended. */
  sound: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

async function realDeps(): Promise<RingDeps> {
  // Imported when it is needed: heartbeat.ts reaches the turn loop, which
  // reaches this file.
  const { notifyDesktop } = await import("./heartbeat.js");
  const command = soundCommand(soundFile());
  return {
    notify: notifyDesktop,
    sound: async () => {
      if (!command) return;
      await run(command[0], command[1], { timeout: 10_000 }).catch(() => {
        /* No sound is a quieter alarm, not a failed one: the notification stands. */
      });
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
  };
}

/**
 * Ring one alarm that this process claimed: a notification, then the
 * sound again and again until somebody stops it or a minute has gone. The
 * row is read between sounds, so Stop works from the window, the terminal
 * or another process.
 */
export async function ring(alarm: Alarm, deps: RingDeps): Promise<void> {
  const title = alarm.timer ? "Timer" : "Alarm";
  const body = alarm.label !== DEFAULT_LABEL && alarm.label !== TIMER_LABEL ? `${alarm.label} · ${hhmm(alarm.at)}` : hhmm(alarm.at);
  await deps.notify(title, body).catch(() => {});
  const started = deps.now();
  while (deps.now() - started < RING_FOR_MS && getAlarm(alarm.id)?.status === "ringing") {
    await deps.sound();
    // The sound ends on its own breath; this is only so that a sound that
    // cannot play does not spin.
    await deps.sleep(150);
  }
  getDb().prepare("UPDATE alarms SET status = 'rang', settled_at = ? WHERE id = ? AND status = 'ringing'").run(deps.now(), alarm.id);
}

/**
 * The alarms that have come due, each claimed for this process by the
 * UPDATE that moved it: one to ring, or one that is too late to. An alarm
 * another process took in the same moment is in neither list.
 */
export function claimDue(now = Date.now()): { ring: Alarm[]; missed: Alarm[] } {
  const db = getDb();
  const due = db.prepare(`SELECT ${COLUMNS} FROM alarms WHERE status = 'waiting' AND at <= ? ORDER BY at ASC`).all(now) as Row[];
  const out = { ring: [] as Alarm[], missed: [] as Alarm[] };
  for (const row of due) {
    const late = now - row.at > LATE_MS;
    const won = db
      .prepare(`UPDATE alarms SET status = ?, settled_at = ? WHERE id = ? AND status = 'waiting'`)
      .run(late ? "missed" : "ringing", late ? now : null, row.id).changes === 1;
    if (won) (late ? out.missed : out.ring).push({ ...fromRow(row), status: late ? "missed" : "ringing" });
  }
  return out;
}

/**
 * Watch the clock. Once a second, because an alarm for 9:55 is for 9:55
 * and the scheduler's half-minute rescan is not: the query is one indexed
 * read of a table that holds a handful of rows.
 */
export function startAlarms(onLog: (message: string) => void = () => {}, given?: Partial<RingDeps>): { stop(): void } {
  let deps: RingDeps | null = null;
  const tick = async () => {
    try {
      const now = Date.now();
      // A ring whose process died is still "ringing": settled here, so the
      // window does not show a bar for an alarm nothing is sounding.
      getDb().prepare("UPDATE alarms SET status = 'rang', settled_at = ? WHERE status = 'ringing' AND at < ?").run(now, now - LATE_MS - RING_FOR_MS);
      const due = claimDue(now);
      if (due.ring.length === 0 && due.missed.length === 0) return;
      deps ??= { ...(await realDeps()), ...given };
      for (const a of due.missed) {
        onLog(`alarm missed: ${sayAlarm(a)}`);
        void deps.notify("Missed alarm", `${sayAlarm(a)}. Enio was not running, or the computer was asleep.`).catch(() => {});
      }
      for (const a of due.ring) {
        onLog(`alarm: ${sayAlarm(a)}`);
        void ring(a, deps).catch(() => {});
      }
    } catch {
      /* An alarm that cannot be read this second is read the next. */
    }
  };
  const timer = setInterval(() => void tick(), 1000);
  timer.unref();
  void tick();
  return { stop: () => clearInterval(timer) };
}
