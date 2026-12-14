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
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { DEFAULT_LABEL, LABEL_LIMIT, TIMER_LABEL, sayDuration, type AlarmAsk } from "./alarm-ask.js";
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

/**
 * The command that makes one sound, or null where there is none to run.
 * macOS has afplay and its system sounds on every install. Linux has no
 * one player: the freedesktop sound through PulseAudio's player, when both
 * are there. Not run on Linux by anyone yet.
 */
export function soundCommand(platform: NodeJS.Platform = process.platform, exists: (path: string) => boolean = existsSync): [string, string[]] | null {
  if (platform === "darwin") {
    const sound = "/System/Library/Sounds/Glass.aiff";
    return exists("/usr/bin/afplay") && exists(sound) ? ["/usr/bin/afplay", [sound]] : null;
  }
  if (platform === "linux") {
    const sound = "/usr/share/sounds/freedesktop/stereo/alarm-clock-elapsed.oga";
    const player = ["/usr/bin/paplay", "/usr/bin/pw-play"].find(exists);
    return player && exists(sound) ? [player, [sound]] : null;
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
  const command = soundCommand();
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
    await deps.sleep(700);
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
