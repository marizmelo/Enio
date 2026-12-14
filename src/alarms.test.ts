import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "enio-alarms-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_ROUTING = "0";
delete process.env.ENIO_DESKTOP;
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });

/**
 * Enio's own alarms: read off the words, kept as a row, rung once.
 *
 * What breaks quietly here is an alarm for the wrong time, one that looks
 * set and is not, and one that rings twice or never stops. So every
 * reading is pinned against a fixed clock, everything the grammar is not
 * sure of has to come back as not read, and the ring is driven with a
 * clock and a sound the test holds.
 */
const { alarmAnswer, alarmRequest, alarmStep, localMinute, readAlarmTime, readSpan, sayDuration } = await import("./alarm-ask.js");
const alarms = await import("./alarms.js");
const { alarmCommand } = await import("./alarms-cli.js");
const { handle } = await import("./routes/alarms-routes.js");
const { getDb, closeDb } = await import("./memory/db.js");
const store = await import("./memory/store.js");
const { lastTurnsCalled } = await import("./memory/traces.js");
const { runTurn } = await import("./agent.js");

// Monday 14 December 2026, 08:30, in this machine's own time.
const NOW = new Date(2026, 11, 14, 8, 30);
const read = (text: string) => {
  const ask = alarmRequest(text, NOW);
  if (!ask) return null;
  if (ask.kind === "set") return `${localMinute(ask.at)} | ${ask.label}${ask.timer ? " | timer" : ""}`;
  if (ask.kind === "unread") return `unread: ${ask.why}`;
  if (ask.kind === "cancel") return `cancel${ask.all ? " all" : ""}${ask.minutes.length ? ` ${ask.minutes.join(",")}` : ""}`;
  return ask.kind;
};
const clear = () => getDb().prepare("DELETE FROM alarms").run();

describe("what an alarm request says", () => {
  test("the time, and what it is for", () => {
    const cases: Array<[string, string]> = [
      // The owner's own message, which became a plan to click through Calendar.
      ["Put a alarm for 9.55am for me.", "2026-12-14T09:55 | Alarm"],
      ["set an alarm for 9:55 a.m.", "2026-12-14T09:55 | Alarm"],
      ["Set an alarm for 7pm", "2026-12-14T19:00 | Alarm"],
      ["alarm at noon", "2026-12-14T12:00 | Alarm"],
      ["can you set an alarm for 10 tonight?", "2026-12-14T22:00 | Alarm"],
      ["set an alarm for 7 tomorrow morning", "2026-12-15T07:00 | Alarm"],
      ["please set the alarm clock for 6:45 am tomorrow", "2026-12-15T06:45 | Alarm"],
      ["set an alarm for 5:15 pm called Pick up Ana", "2026-12-14T17:15 | Pick up Ana"],
      ["set an alarm to call Tom at 5pm", "2026-12-14T17:00 | Call Tom"],
      ["I need an alarm at 11:30", "2026-12-14T11:30 | Alarm"],
    ];
    for (const [said, want] of cases) assert.equal(read(said), want, said);
  });

  test("an hour with no am or pm is the next time a clock shows it", () => {
    // 08:30: seven has gone this morning, nine has not.
    assert.equal(read("set an alarm for 7"), "2026-12-14T19:00 | Alarm");
    assert.equal(read("set an alarm for 9"), "2026-12-14T09:00 | Alarm");
    assert.equal(read("set an alarm for 7 o'clock"), "2026-12-14T19:00 | Alarm");
    assert.equal(read("set an alarm for half past six"), "2026-12-14T18:30 | Alarm");
    // Said late in the evening, seven is tomorrow morning's.
    const late = alarmRequest("set an alarm for 7", new Date(2026, 11, 14, 22, 0));
    assert.equal(late?.kind === "set" && localMinute(late.at), "2026-12-15T07:00");
  });

  test("asked to be woken, the hour is the morning's", () => {
    assert.equal(read("wake me up at 7"), "2026-12-15T07:00 | Wake up");
    assert.equal(read("wake me at 6:30 tomorrow"), "2026-12-15T06:30 | Wake up");
    assert.equal(read("wake me up at 9"), "2026-12-14T09:00 | Wake up");
    assert.equal(read("wake me up in 20 minutes"), "2026-12-14T08:50 | Wake up | timer");
  });

  test("a timer is a length of time from now", () => {
    const cases: Array<[string, string]> = [
      ["set a timer for 10 minutes", "2026-12-14T08:40 | Timer | timer"],
      ["start a 5 minute timer", "2026-12-14T08:35 | Timer | timer"],
      ["10 minute timer", "2026-12-14T08:40 | Timer | timer"],
      ["set a timer for an hour and a half", "2026-12-14T10:00 | Timer | timer"],
      ["timer for half an hour", "2026-12-14T09:00 | Timer | timer"],
      ["set a timer for 1 hour 15 minutes", "2026-12-14T09:45 | Timer | timer"],
      ["set a timer for 10 minutes for the eggs", "2026-12-14T08:40 | The eggs | timer"],
      ["set an alarm for 20 minutes", "2026-12-14T08:50 | Alarm | timer"],
      ["set an alarm in 2 hours", "2026-12-14T10:30 | Alarm | timer"],
    ];
    for (const [said, want] of cases) assert.equal(read(said), want, said);
    const secs = alarmRequest("timer for 90 seconds", NOW);
    assert.equal(secs?.kind === "set" && secs.at.getTime() - NOW.getTime(), 90_000);
  });

  test("said aloud: numbers as words, \"from now\", and the ways a timer is asked for", () => {
    // A spoken request reaches the grammar as a transcript. The first of
    // these was answered "I could not read when this one is for".
    const cases: Array<[string, string]> = [
      ["Can you set up alarm for three minutes from now?", "2026-12-14T08:33 | Alarm | timer"],
      ["set an alarm three minutes from now", "2026-12-14T08:33 | Alarm | timer"],
      ["set an alarm for five minutes from now please", "2026-12-14T08:35 | Alarm | timer"],
      ["Set an alarm for 3 minutes time", "2026-12-14T08:33 | Alarm | timer"],
      ["set a timer for twenty five minutes", "2026-12-14T08:55 | Timer | timer"],
      ["set a timer for twelve minutes", "2026-12-14T08:42 | Timer | timer"],
      ["set a timer for forty-five minutes", "2026-12-14T09:15 | Timer | timer"],
      ["set a timer for a couple of minutes", "2026-12-14T08:32 | Timer | timer"],
      ["set a timer for one and a half hours", "2026-12-14T10:00 | Timer | timer"],
      ["set a timer for 2 hours and 10 minutes", "2026-12-14T10:40 | Timer | timer"],
      ["Set the timer to five minutes.", "2026-12-14T08:35 | Timer | timer"],
      ["set a timer, five minutes", "2026-12-14T08:35 | Timer | timer"],
      ["timer five minutes", "2026-12-14T08:35 | Timer | timer"],
      ["set a timer 10 min", "2026-12-14T08:40 | Timer | timer"],
      ["how about a timer for five minutes", "2026-12-14T08:35 | Timer | timer"],
      ["let's do a timer for five minutes", "2026-12-14T08:35 | Timer | timer"],
      ["I want a timer for five minutes", "2026-12-14T08:35 | Timer | timer"],
      ["I need a 10 minute timer", "2026-12-14T08:40 | Timer | timer"],
      ["start a countdown of 2 minutes", "2026-12-14T08:32 | Timer | timer"],
      ["Can you set a three minute alarm?", "2026-12-14T08:33 | Alarm | timer"],
      ["ring me in ten minutes", "2026-12-14T08:40 | Alarm | timer"],
      // A clock said in words.
      ["set an alarm for seven thirty", "2026-12-14T19:30 | Alarm"],
      ["set an alarm for six forty five pm", "2026-12-14T18:45 | Alarm"],
      ["wake me at nine oh five", "2026-12-14T09:05 | Wake up"],
      // An hour stays an hour: "for three" is not three minutes.
      ["set an alarm for three", "2026-12-14T15:00 | Alarm"],
    ];
    for (const [said, want] of cases) assert.equal(read(said), want, said);
    assert.equal(readSpan("three minutes from now"), 180_000);
    assert.equal(readSpan("a minute and a half"), 90_000);
    assert.equal(readSpan("ninety nine seconds"), 99_000);
    assert.equal(readSpan("three"), null);
    assert.equal(readSpan("three minutes to call Tom"), null);
  });

  test("an alarm request whose time is not read is said to be unread, never guessed", () => {
    const cases: Array<[string, string]> = [
      ["set an alarm", "unread: when"],
      ["set an alarm for tomorrow", "unread: when"],
      ["set a timer", "unread: when"],
      ["wake me up when it is done", "unread: when"],
      ["set an alarm for 25:00", "unread: when"],
      ["set an alarm for 7 or 8", "unread: when"],
      ["set an alarm for every weekday at 7", "unread: repeats"],
      ["wake me up at 6 every day", "unread: repeats"],
      ["set an alarm for today at 7am", "unread: gone"],
    ];
    for (const [said, want] of cases) assert.equal(read(said), want, said);
  });

  test("what is set, and cancelling", () => {
    for (const said of ["what alarms do I have?", "do I have any alarms set?", "show my alarms", "list alarms", "when is my next alarm?", "are there any timers running"]) {
      assert.equal(read(said), "list", said);
    }
    assert.equal(read("cancel the alarm"), "cancel");
    assert.equal(read("stop the alarm"), "cancel");
    assert.equal(read("please cancel my timer"), "cancel");
    assert.equal(read("cancel all alarms"), "cancel all");
    assert.equal(read("delete my alarms"), "cancel all");
    assert.equal(read("turn off the 7am alarm"), "cancel 420");
    // With no am or pm it is either half of the day.
    assert.equal(read("cancel my alarm for 7:30"), "cancel 450,1170");
  });

  test("what is left alone: another place, another request, something told", () => {
    const left = [
      // The message that followed the first plan: it names another home.
      "I think using the alarm app is better.",
      "set an alarm in the Clock app for 7",
      "set an alarm on my phone for 7am",
      "how do I set an alarm?",
      "the alarm in the hall went off at 7",
      "set an alarm for 7 and remind me to call Tom",
      "what does the alarm sound like?",
      "cancel the fire alarm",
      "did my alarm go off?",
      "remind me to call Tom at 5pm",
      "set a reminder for 9:55",
      "add lunch to my calendar at 1pm",
      "alarm",
      "wake up",
      "start the timer app",
      // Said about a timer, not asking for one. Read only as the answer to
      // "when?" (below).
      "So I thought about the timer for five minutes.",
      "the timer for five minutes was too short",
      "alert me when the build finishes",
      "ping me when Tom replies",
      "what time is it?",
      "open Calendar",
    ];
    for (const said of left) assert.equal(read(said), null, said);
  });

  test("the message after \"I could not read when\": the time is read where it stands, and only a time", () => {
    const answer = (said: string, before = {}) => {
      const ask = alarmAnswer(said, NOW, before);
      if (!ask) return null;
      return ask.kind === "set" ? `${localMinute(ask.at)} | ${ask.label}${ask.timer ? " | timer" : ""}` : `${ask.kind}${ask.kind === "unread" ? `: ${ask.why}` : ""}`;
    };
    const cases: Array<[string, string]> = [
      // The owner's own, spoken after "Say it like…", which went to the model.
      ["So I thought about the timer for five minutes.", "2026-12-14T08:35 | Timer | timer"],
      ["five minutes", "2026-12-14T08:35 | Alarm | timer"],
      ["um, three minutes please", "2026-12-14T08:33 | Alarm | timer"],
      ["how about ten minutes from now?", "2026-12-14T08:40 | Alarm | timer"],
      ["7:30 am", "2026-12-15T07:30 | Alarm"],
      ["seven thirty", "2026-12-14T19:30 | Alarm"],
      ["tomorrow at 6", "2026-12-15T18:00 | Alarm"],
      ["make it 6 tomorrow", "2026-12-15T18:00 | Alarm"],
      ["I said the alarm is for 9", "2026-12-14T09:00 | Alarm"],
      ["noon", "2026-12-14T12:00 | Alarm"],
      ["an alarm for every day at 7", "unread: repeats"],
    ];
    for (const [said, want] of cases) assert.equal(answer(said), want, said);
    // What was first asked for is kept: a timer stays a timer, and somebody
    // who asked to be woken means the morning.
    assert.equal(answer("five minutes", { timer: true }), "2026-12-14T08:35 | Timer | timer");
    assert.equal(answer("7", { wake: true }), "2026-12-15T07:00 | Wake up");
    // Anything that is not a time and nothing more is a new request.
    for (const said of ["never mind", "yes", "thanks", "what's the weather tomorrow?", "open Calendar", "at 5 I have a meeting", "send Ana an email at 5pm", "I thought about it for five minutes", "every day at 7", "the alarm for 7pm on my phone", "set it for 7 and remind me to call Tom"]) {
      assert.equal(answer(said), null, said);
    }
  });

  test("a time alone, as the terminal and a plan's step give it", () => {
    const at = (words: string) => {
      const r = readAlarmTime(words, NOW);
      return r.ok ? localMinute(r.at) : r.why;
    };
    assert.equal(at("at 9:55 am"), "2026-12-14T09:55");
    assert.equal(at("tomorrow at 6"), "2026-12-15T18:00");
    assert.equal(at("in 20 minutes"), "2026-12-14T08:50");
    assert.equal(at("at 7 30"), "2026-12-14T19:30");
    assert.equal(at("whenever"), "when");
    assert.equal(at("every day at 7"), "repeats");
  });

  test("a length of time is said back as one", () => {
    assert.equal(sayDuration(600_000), "10 minutes");
    assert.equal(sayDuration(5_400_000), "1 hour 30 minutes");
    assert.equal(sayDuration(90_000), "1 minute 30 seconds");
    assert.equal(sayDuration(1000), "1 second");
  });
});

describe("the store", () => {
  test("set, listed soonest first, and the same alarm asked for twice is one", () => {
    clear();
    const now = NOW.getTime();
    const later = alarms.setAlarm({ at: new Date(2026, 11, 14, 18, 0), label: "Dinner" }, now);
    const sooner = alarms.setAlarm({ at: new Date(2026, 11, 14, 9, 55) }, now);
    assert.ok(later.ok && sooner.ok && !sooner.already);
    assert.deepEqual(alarms.listAlarms().map((a) => a.label), ["Alarm", "Dinner"]);
    const again = alarms.setAlarm({ at: new Date(2026, 11, 14, 9, 55, 30) }, now);
    assert.ok(again.ok && again.already && sooner.ok && again.alarm.id === sooner.alarm.id);
    assert.equal(alarms.listAlarms().length, 2);
    // Two timers of one length are two timers.
    alarms.setAlarm({ at: now + 60_000, timer: true }, now);
    alarms.setAlarm({ at: now + 60_000, timer: true }, now);
    assert.equal(alarms.listAlarms().length, 4);
  });

  test("a time that has gone, one too far off, and past the limit are refused", () => {
    clear();
    const now = NOW.getTime();
    assert.deepEqual(alarms.setAlarm({ at: now - 1 }, now), { ok: false, reason: "That time has already passed." });
    assert.equal(alarms.setAlarm({ at: now + 400 * 86_400_000 }, now).ok, false);
    assert.equal(alarms.setAlarm({ at: Number.NaN }, now).ok, false);
    for (let i = 0; i < alarms.WAITING_LIMIT; i++) assert.ok(alarms.setAlarm({ at: now + (i + 1) * 60_000 }, now).ok);
    const over = alarms.setAlarm({ at: now + 999 * 60_000 }, now);
    assert.ok(!over.ok && /already set/.test(over.reason));
  });

  test("a label is one line of a fixed length", () => {
    clear();
    const set = alarms.setAlarm({ at: NOW.getTime() + 1000, label: `  Call\n Tom ${"x".repeat(200)}` }, NOW.getTime());
    assert.ok(set.ok && set.alarm.label.startsWith("Call Tom x") && set.alarm.label.length === 80);
  });

  test("due alarms are claimed once: rung on time, missed when late", () => {
    clear();
    const now = NOW.getTime();
    const onTime = alarms.setAlarm({ at: now + 1000, label: "On time" }, now);
    const late = alarms.setAlarm({ at: now + 2000, label: "Late" }, now);
    alarms.setAlarm({ at: now + 3_600_000, label: "Later" }, now);
    assert.ok(onTime.ok && late.ok);
    assert.deepEqual(alarms.claimDue(now), { ring: [], missed: [] });
    const first = alarms.claimDue(now + 1500);
    assert.deepEqual(first.ring.map((a) => a.label), ["On time"]);
    // A second process, or the next second: it is not handed out again.
    assert.deepEqual(alarms.claimDue(now + 1600), { ring: [], missed: [] });
    // Enio was not up when this one came due.
    const second = alarms.claimDue(now + 2000 + alarms.LATE_MS + 1);
    assert.deepEqual(second.missed.map((a) => a.label), ["Late"]);
    assert.equal(alarms.getAlarm(late.alarm.id)?.status, "missed");
    assert.equal(alarms.getAlarm(onTime.alarm.id)?.status, "ringing");
    assert.deepEqual(alarms.listAlarms({ status: ["waiting"] }).map((a) => a.label), ["Later"]);
  });

  test("it rings until it is stopped, and reads the row between sounds", async () => {
    clear();
    const set = alarms.setAlarm({ at: NOW.getTime() + 1000, label: "Tea" }, NOW.getTime());
    assert.ok(set.ok);
    const [claimed] = alarms.claimDue(NOW.getTime() + 1000).ring;
    const told: string[] = [];
    let sounds = 0;
    let clock = 0;
    await alarms.ring(claimed!, {
      notify: async (title, body) => void told.push(`${title}: ${body}`),
      sound: async () => {
        sounds++;
        // Stop, pressed while the third sound plays.
        if (sounds === 3) alarms.cancelAlarm(claimed!.id);
      },
      sleep: async () => void (clock += 1000),
      now: () => clock,
    });
    assert.equal(sounds, 3);
    assert.deepEqual(told, ["Alarm: Tea · 08:30"]);
    assert.equal(alarms.getAlarm(claimed!.id)?.status, "rang");
  });

  test("left alone it stops by itself after a minute", async () => {
    clear();
    const set = alarms.setAlarm({ at: NOW.getTime() + 1000, timer: true }, NOW.getTime());
    assert.ok(set.ok);
    const [claimed] = alarms.claimDue(NOW.getTime() + 1000).ring;
    let sounds = 0;
    let clock = 0;
    const told: string[] = [];
    await alarms.ring(claimed!, { notify: async (t, b) => void told.push(`${t}: ${b}`), sound: async () => void sounds++, sleep: async () => void (clock += 5000), now: () => clock });
    assert.equal(sounds, alarms.RING_FOR_MS / 5000);
    assert.deepEqual(told, ["Timer: 08:30"]);
    assert.equal(alarms.getAlarm(claimed!.id)?.status, "rang");
  });

  test("a notification that fails does not stop the ring", async () => {
    clear();
    const set = alarms.setAlarm({ at: NOW.getTime() + 1000 }, NOW.getTime());
    assert.ok(set.ok);
    const [claimed] = alarms.claimDue(NOW.getTime() + 1000).ring;
    let sounds = 0;
    let clock = 0;
    await alarms.ring(claimed!, { notify: async () => Promise.reject(new Error("no")), sound: async () => void sounds++, sleep: async () => void (clock += 30_000), now: () => clock });
    assert.equal(sounds, 2);
  });

  test("cancel is for one that waits, stop for one that rings, and a settled one stays as it is", () => {
    clear();
    const now = NOW.getTime();
    const a = alarms.setAlarm({ at: now + 1000 }, now);
    assert.ok(a.ok);
    assert.equal(alarms.cancelAlarm(a.alarm.id, now)?.status, "cancelled");
    assert.equal(alarms.cancelAlarm(a.alarm.id, now)?.status, "cancelled");
    assert.deepEqual(alarms.claimDue(now + 5000), { ring: [], missed: [] }, "a cancelled alarm never rings");
    assert.equal(alarms.cancelAlarm("00000000-0000-0000-0000-000000000000"), null);
  });

  test("the sound is a command that is on the machine, or nothing", () => {
    assert.deepEqual(alarms.soundCommand("/d/alarm.wav", "darwin", () => true), ["/usr/bin/afplay", ["/d/alarm.wav"]]);
    assert.equal(alarms.soundCommand("/d/alarm.wav", "darwin", () => false), null);
    assert.equal(alarms.soundCommand(null, "darwin", () => true), null, "a sound that could not be written plays nothing");
    assert.deepEqual(alarms.soundCommand("/d/alarm.wav", "linux", () => true), ["/usr/bin/paplay", ["/d/alarm.wav"]]);
    assert.deepEqual(alarms.soundCommand("/d/alarm.wav", "linux", (p) => p === "/usr/bin/aplay"), ["/usr/bin/aplay", ["-q", "/d/alarm.wav"]]);
    assert.equal(alarms.soundCommand("/d/alarm.wav", "linux", () => false), null);
    assert.equal(alarms.soundCommand("/d/alarm.wav", "win32", () => true), null);
  });

  test("the sound is Enio's own: a WAV that is loud, short, and silent between its beeps", () => {
    const wav = alarms.alarmSound();
    assert.equal(wav.toString("latin1", 0, 4), "RIFF");
    assert.equal(wav.toString("latin1", 8, 16), "WAVEfmt ");
    assert.equal(wav.readUInt32LE(4), wav.length - 8);
    assert.equal(wav.readUInt32LE(40), wav.length - 44);
    assert.equal(wav.readUInt32LE(24), alarms.SOUND_RATE);
    const samples: number[] = [];
    for (let i = 44; i < wav.length; i += 2) samples.push(wav.readInt16LE(i) / 32767);
    const seconds = samples.length / alarms.SOUND_RATE;
    // Stop is read between plays, so a play is about a second.
    assert.ok(seconds > 0.8 && seconds < 1.5, `${seconds}s`);
    const peak = Math.max(...samples.map(Math.abs));
    // Loud, and not clipped: the chime it replaces peaked far under this.
    assert.ok(peak > 0.8 && peak <= 1, `peak ${peak}`);
    const rms = (from: number, to: number) => {
      const part = samples.slice(Math.round(from * alarms.SOUND_RATE), Math.round(to * alarms.SOUND_RATE));
      return Math.sqrt(part.reduce((sum, v) => sum + v * v, 0) / part.length);
    };
    assert.ok(rms(0.01, 0.11) > 0.4, "the first beep is on");
    assert.equal(rms(0.13, 0.2), 0, "and off between beeps");
    assert.equal(rms(seconds - 0.25, seconds), 0, "with a breath at the end");
    assert.equal(samples[0], 0, "it starts from nothing, so it does not click");
  });

  test("set from words typed with no conversation: the form's and the API's", () => {
    clear();
    const said = (when: string, label?: string) => {
      const set = alarms.setAlarmSaid({ when, label }, NOW);
      return set.ok ? `${localMinute(new Date(set.alarm.at))} | ${set.alarm.label}${set.alarm.timer ? " | timer" : ""}` : set.reason;
    };
    assert.equal(said("7:30 am"), "2026-12-15T07:30 | Alarm");
    assert.equal(said("tomorrow at 6", "Gym"), "2026-12-15T18:00 | Gym");
    assert.equal(said("10 minutes"), "2026-12-14T08:40 | Timer | timer");
    assert.equal(said("in twenty five minutes", "Eggs"), "2026-12-14T08:55 | Eggs | timer");
    assert.equal(said("9:55 am to call Tom"), "2026-12-14T09:55 | Call Tom");
    assert.equal(alarms.listAlarms().length, 5, "as many as are asked for");
    assert.match(said("whenever"), /^I could not read "whenever" as a time/);
    assert.match(said("every day at 7"), /rings once/);
    assert.match(said("7 or 8"), /could not read/);
    assert.match(said(""), /^Say when/);
    assert.equal(alarms.listAlarms().length, 5);
  });
});

describe("what the conversation is told", () => {
  const ask = (said: string) => alarms.answerAlarm(alarmRequest(said, NOW)!, { sessionId: "s1", now: NOW });

  test("set: the time that was read, where it rings, and a card to cancel it", () => {
    clear();
    const a = ask("Put a alarm for 9.55am for me.");
    assert.match(a.reply, /^Alarm set for Mon 14 Dec(?: 2026)? at 09:55\.\n\nIt rings on this computer, and only while Enio is running and the computer is awake\.$/);
    assert.equal(a.widgets.length, 1);
    assert.equal(a.name, "alarm_set");
    assert.equal(alarms.listAlarms()[0]?.sessionId, "s1");
    const again = ask("set an alarm for 9:55 am");
    assert.match(again.reply, /^That alarm is already set for /);
    assert.equal(alarms.listAlarms().length, 1);
    const timer = ask("set a timer for 10 minutes for the eggs");
    assert.match(timer.reply, /^Timer set for 10 minutes: The eggs\. It rings at 08:40\./);
  });

  test("unread: nothing is set, and the reply says how to say it", () => {
    clear();
    assert.match(ask("set an alarm").reply, /could not read when this one is for\. Say it like "alarm for 7:30 am"/);
    assert.match(ask("set an alarm for every weekday at 7").reply, /rings once; one that repeats is not built yet/);
    assert.match(ask("set an alarm for today at 7am").reply, /already passed today/);
    assert.equal(alarms.listAlarms().length, 0);
  });

  test("listed, with a card each", () => {
    clear();
    assert.equal(ask("what alarms do I have?").reply, "No alarm is set.");
    ask("set an alarm for 7pm called Dinner");
    ask("set an alarm for 9:55 am");
    const listed = ask("show my alarms");
    assert.match(listed.reply, /^2 alarms are set:\n- Mon 14 Dec(?: 2026)? at 09:55\n- Mon 14 Dec(?: 2026)? at 19:00 — Dinner\n/);
    assert.equal(listed.widgets.length, 2);
  });

  test("cancel: the only one, the one for that time, all of them; never one picked by a guess", () => {
    clear();
    assert.match(ask("cancel the alarm").reply, /^No alarm is set/);
    ask("set an alarm for 7pm called Dinner");
    assert.match(ask("cancel the alarm").reply, /^Cancelled the alarm for Mon 14 Dec(?: 2026)? at 19:00 — Dinner\.$/);
    assert.equal(alarms.listAlarms().length, 0);

    ask("set an alarm for 7pm called Dinner");
    ask("set an alarm for 9:55 am");
    const which = ask("cancel the alarm");
    assert.match(which.reply, /^2 alarms are set, and I do not know which you mean/);
    assert.equal(which.widgets.length, 2);
    assert.equal(alarms.listAlarms().length, 2, "nothing was cancelled");
    assert.match(ask("cancel the 8pm alarm").reply, /^No alarm is set for that time/);
    assert.match(ask("cancel the 7pm alarm").reply, /^Cancelled the alarm for .* at 19:00 — Dinner\.$/);
    ask("set an alarm for 11:30");
    assert.equal(ask("cancel all alarms").reply, "Cancelled 2 alarms.");
    assert.equal(alarms.listAlarms().length, 0);
  });

  test("one that is ringing is what \"stop the alarm\" stops", () => {
    clear();
    ask("set an alarm for 9:55 am called Standup");
    ask("set an alarm for 7pm");
    alarms.claimDue(new Date(2026, 11, 14, 9, 55, 1).getTime());
    assert.equal(ask("stop the alarm").reply, "Stopped the alarm — Standup.");
    assert.deepEqual(alarms.listAlarms().map((a) => a.status), ["waiting"], "the one still to ring was not touched");
  });
});

describe("in a turn", () => {
  const realFetch = globalThis.fetch;
  const registry = { all: [], byName: new Map(), dropped: [] };
  async function say(text: string, overrides: Record<string, unknown> = {}, inSession?: string) {
    let asked = 0;
    globalThis.fetch = (async () => {
      asked++;
      throw new Error("the model was asked");
    }) as typeof fetch;
    const widgets: Array<{ type: string }> = [];
    const sessionId = inSession ?? store.startSession();
    try {
      const result = await runTurn(text, [], registry as never, sessionId, { onWidget: (w) => widgets.push(w) }, overrides).catch((err: Error) => ({ reply: `threw: ${err.message}`, specialist: "" }));
      return { reply: result.reply, widgets, asked, sessionId };
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  test("the harness sets it: no model, the card, and the step on the trace", async () => {
    clear();
    const turn = await say("set a timer for 10 minutes");
    assert.equal(turn.asked, 0);
    assert.match(turn.reply, /^Timer set for 10 minutes\. It rings at \d\d:\d\d\.\n\nIt rings on this computer/);
    assert.deepEqual(turn.widgets.map((w) => w.type), ["alarm"]);
    assert.equal(alarms.listAlarms()[0]?.sessionId, turn.sessionId);
    assert.deepEqual(lastTurnsCalled(turn.sessionId, 1)?.[0]?.steps, [{ kind: "harness", name: "alarm_set" }]);
  });

  test("asked when, the next message is the answer, with no model; the one after is not", async () => {
    clear();
    const first = await say("set an alarm");
    assert.match(first.reply, /could not read when this one is for/);
    assert.equal(alarms.listAlarms().length, 0);
    const second = await say("So I thought about the timer for five minutes.", {}, first.sessionId);
    assert.equal(second.asked, 0);
    assert.match(second.reply, /^Timer set for 5 minutes\. It rings at \d\d:\d\d\./);
    assert.deepEqual(second.widgets.map((w) => w.type), ["alarm"]);
    assert.equal(alarms.listAlarms().length, 1);
    // The question has been answered: a time alone is no longer one.
    const third = await say("ten minutes", {}, first.sessionId);
    assert.ok(third.asked > 0, "routed to the model as any message is");
    assert.equal(alarms.listAlarms().length, 1);
  });

  test("the same words with no question before them are left to the model", async () => {
    clear();
    const turn = await say("So I thought about the timer for five minutes.");
    assert.ok(turn.asked > 0);
    assert.equal(alarms.listAlarms().length, 0);
  });

  test("an answer that is not a time is a new request, and a second try at the time is still read", async () => {
    clear();
    const first = await say("wake me up");
    assert.match(first.reply, /could not read when/);
    const again = await say("wake me up whenever", {}, first.sessionId);
    assert.match(again.reply, /could not read when/);
    // Asked to be woken, so the hour alone is the morning's.
    const answered = await say("7", {}, first.sessionId);
    assert.equal(answered.asked, 0);
    assert.match(answered.reply, /^Alarm set for .* at 07:00: Wake up\./);
    assert.equal(alarms.listAlarms()[0]?.label, "Wake up");
  });

  test("ahead of \"start <app>\", which reads a timer as an app to start", async () => {
    clear();
    const turn = await say("start a 5 minute timer");
    assert.equal(turn.asked, 0);
    assert.equal(alarms.listAlarms().length, 1);
  });

  test("not in a step of an automation, with nobody there, or for another agent the person named", async () => {
    clear();
    for (const overrides of [{ assembled: { tools: [], role: "x" } }, { unattended: true }, { specialist: "coder" }]) {
      await say("set a timer for 10 minutes", overrides);
      assert.equal(alarms.listAlarms().length, 0, JSON.stringify(Object.keys(overrides)));
    }
  });
});

describe("from the terminal", () => {
  const run = (args: string[]) => {
    const lines: string[] = [];
    const code = alarmCommand(args, NOW, (l) => lines.push(l));
    return { code, text: lines.join("\n") };
  };

  test("add by words, list, cancel by the start of an id", () => {
    clear();
    assert.match(run([]).text, /^No alarm is set\./);
    assert.match(run(["add", "7:30 pm", "Dinner", "with", "Ana"]).text, /^Alarm set for Mon 14 Dec(?: 2026)? at 19:30 — Dinner with Ana\n/);
    assert.match(run(["timer", "10 minutes"]).text, /^Timer set for 10 minutes: /);
    assert.match(run(["add", "in 2 hours"]).text, /^Timer set for 2 hours: /);
    const listed = run(["list"]).text;
    assert.equal(listed.split("\n").filter((l) => /waiting/.test(l)).length, 3);
    const id = alarms.listAlarms().find((a) => a.label === "Dinner with Ana")!.id;
    assert.match(run(["cancel", id.slice(0, 8)]).text, /^Cancelled: .* — Dinner with Ana$/);
    assert.equal(run(["cancel", "zzzz"]).code, 1);
    assert.equal(run(["cancel", "all"]).code, 0);
    assert.equal(alarms.listAlarms().length, 0);
  });

  test("a moment written out is taken as written, and a time that is not read sets nothing", () => {
    clear();
    assert.equal(run(["add", "--at", "2026-12-14T09:55", "--label", "Wake up"]).code, 0);
    const [a] = alarms.listAlarms();
    assert.equal(localMinute(new Date(a!.at)), "2026-12-14T09:55");
    assert.equal(a!.label, "Wake up");
    assert.equal(run(["add", "--at", "2026-12-14T08:00"]).code, 1, "already gone");
    assert.equal(run(["add", "whenever"]).code, 1);
    assert.equal(run(["add", "every day at 7"]).code, 1);
    assert.equal(run(["add"]).code, 1);
    assert.equal(alarms.listAlarms().length, 1);
  });
});

describe("as a step of a plan", () => {
  const enio = { node: "/opt/no de/bin/node", entry: "/e/index.js" };
  const step = (s: Record<string, unknown>, summary = "set it") => alarmStep(s, summary, NOW, enio);

  test("the time is read by the harness and the command is the harness's", () => {
    assert.deepEqual(step({ alarm: "Wake up", when: "7:30 am" }), {
      ok: true,
      summary: "Alarm: Tue 15 at 07:30, Wake up",
      script: "'/opt/no de/bin/node' '/e/index.js' alarm add --at '2026-12-15T07:30' --label 'Wake up'",
    });
    // The time written where the label goes, which this model does as often.
    assert.deepEqual(step({ alarm: "9:55 am" }), { ok: true, summary: "Alarm: today at 09:55", script: "'/opt/no de/bin/node' '/e/index.js' alarm add --at '2026-12-14T09:55' --label 'Alarm'" });
    const quoted = step({ alarm: "Tom's call; rm -rf ~", when: "5pm" });
    assert.ok(quoted.ok && quoted.script.endsWith(`--label 'Tom'\\''s call; rm -rf ~'`));
  });

  test("a length of time stays a length, so a late approval does not shorten it", () => {
    assert.deepEqual(step({ alarm: "Eggs", when: "in 10 minutes" }), { ok: true, summary: "Timer: 10 minutes, Eggs", script: "'/opt/no de/bin/node' '/e/index.js' timer '10 minutes' 'Eggs'" });
  });

  test("a time that cannot be read is refused, and so is one that repeats", () => {
    const none = step({ alarm: "Wake", when: "soon" });
    assert.ok(!none.ok && /needs a time I can read/.test(none.reason));
    const repeats = step({ alarm: "Standup", when: "every day at 9" });
    assert.ok(!repeats.ok && /rings once and cannot repeat/.test(repeats.reason));
    const gone = step({ alarm: "Standup", when: "today at 7am" });
    assert.ok(!gone.ok && /already passed/.test(gone.reason));
  });

  test("the command it compiles to is one the terminal takes", () => {
    clear();
    // The real program, so the clock is the real one: an hour from now.
    const soon = new Date(Date.now() + 3_600_000);
    const made = alarmStep({ alarm: "From a plan", when: `${soon.getHours()}:${String(soon.getMinutes()).padStart(2, "0")}` }, "set it", new Date(), {
      node: process.execPath,
      entry: join(import.meta.dirname, "index.js"),
    });
    assert.ok(made.ok, JSON.stringify(made));
    const out = execFileSync("/bin/bash", ["-c", made.script], { encoding: "utf8", env: process.env });
    assert.match(out, /^Alarm set for .* — From a plan\n/);
    const [a] = alarms.listAlarms();
    assert.equal(a?.label, "From a plan");
    assert.equal(localMinute(new Date(a!.at)), localMinute(soon));
  });
});

describe("over HTTP", () => {
  let server: Server;
  let base = "";
  before(async () => {
    server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (!(await handle(req, res, url))) {
        res.writeHead(418);
        res.end("not owned");
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  });
  after(() => {
    server.close();
    closeDb();
    rmSync(scratch, { recursive: true, force: true });
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => {
    const res = await fetch(`${base}${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: await res.json().catch(() => null) };
  };

  test("set by a moment, read back, cancelled, and cancelled again without a refusal", async () => {
    clear();
    const at = Date.now() + 3_600_000;
    const made = await call("POST", "/alarms", { at, label: "Call Ana", session: "conv-1" });
    assert.equal(made.status, 201);
    const id = made.json.alarm.id as string;
    assert.equal((await call("POST", "/alarms", { at, label: "Call Ana" })).status, 200, "the same alarm again is that alarm");
    const listed = await call("GET", "/alarms?session=conv-1");
    assert.deepEqual(listed.json.alarms.map((a: { id: string }) => a.id), [id]);
    assert.equal((await call("GET", "/alarms?session=other")).json.alarms.length, 0);
    assert.equal((await call("GET", `/alarms/${id}`)).json.alarm.status, "waiting");
    assert.equal((await call("POST", `/alarms/${id}/cancel`)).json.alarm.status, "cancelled");
    assert.equal((await call("POST", `/alarms/${id}/cancel`)).status, 200);
    assert.equal((await call("GET", "/alarms")).json.alarms.length, 0);
    assert.equal((await call("GET", "/alarms?all=1")).json.alarms.length, 1);
  });

  test("set by words, several of them, and the answer carries the moment that was read", async () => {
    clear();
    const first = await call("POST", "/alarms", { when: "in 10 minutes", label: "Tea" });
    assert.equal(first.status, 201);
    assert.equal(first.json.alarm.timer, true);
    assert.equal(first.json.alarm.label, "Tea");
    assert.ok(Math.abs(first.json.alarm.at - (Date.now() + 600_000)) < 5000);
    assert.equal((await call("POST", "/alarms", { when: "in 20 minutes" })).status, 201);
    assert.equal((await call("POST", "/alarms", { when: "in 2 hours", label: "Call Ana" })).status, 201);
    assert.equal((await call("GET", "/alarms")).json.alarms.length, 3);
    // A moment wins over words when both are sent.
    const both = await call("POST", "/alarms", { at: Date.now() + 5000, when: "tomorrow at 6" });
    assert.ok(both.json.alarm.at < Date.now() + 60_000);
  });

  test("a time that is gone or is not one, and an alarm that is not there, are refused", async () => {
    assert.equal((await call("POST", "/alarms", { at: Date.now() - 1000 })).status, 400);
    assert.equal((await call("POST", "/alarms", { at: "seven" })).status, 400);
    assert.equal((await call("POST", "/alarms", {})).status, 400);
    const unread = await call("POST", "/alarms", { when: "whenever" });
    assert.equal(unread.status, 400);
    assert.match(unread.json.error.message, /could not read "whenever"/);
    assert.equal((await call("GET", "/alarms/00000000-0000-0000-0000-000000000000")).status, 404);
    assert.equal((await call("POST", "/alarms/00000000-0000-0000-0000-000000000000/cancel")).status, 404);
    assert.equal((await call("GET", "/alarms/not-an-id")).status, 418, "a path that is not an alarm's is not this module's");
  });
});

describe("who can reach it", () => {
  const ROOT = join(import.meta.dirname, "..");
  function sources(dir = join(ROOT, "src"), under = "src"): Array<{ file: string; text: string }> {
    const out: Array<{ file: string; text: string }> = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = `${under}/${entry.name}`;
      if (entry.isDirectory()) out.push(...sources(full, rel));
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) out.push({ file: rel, text: readFileSync(full, "utf8") });
    }
    return out;
  }
  const all = sources();

  test("the walk found the sources", () => {
    // npm test runs the copy in dist: a walk that came back empty would
    // pass everything below.
    assert.ok(all.length > 100, `only ${all.length} sources found`);
  });

  test("no tool sets, lists, cancels or rings an alarm", () => {
    for (const s of all.filter((f) => f.file.startsWith("src/tools/"))) {
      assert.ok(!/["']\.\.\/alarms(?:-cli)?\.js["']/.test(s.text), `${s.file} imports the alarm store`);
      assert.ok(!/\b(?:setAlarm|cancelAlarm|answerAlarm|startAlarms|claimDue)\b/.test(s.text), `${s.file} names a way to an alarm`);
    }
  });

  test("the store is reached by the turn loop, the terminal, the routes and the two programs that watch the clock", () => {
    const importers = all.filter((s) => /["']\.{1,2}\/alarms\.js["']/.test(s.text)).map((s) => s.file).sort();
    assert.deepEqual(importers, ["src/agent.ts", "src/alarms-cli.ts", "src/index.ts", "src/routes/alarms-routes.ts", "src/server.ts"]);
  });

  test("the turn loop takes only the answer, and gives it nothing a model wrote", () => {
    const agent = all.find((s) => s.file === "src/agent.ts")!.text;
    assert.match(agent, /import \{ answerAlarm \} from "\.\/alarms\.js";/);
    // The one call, and both readings it may be given are of the person's
    // own words, by the grammar.
    assert.equal(agent.match(/answerAlarm\(/g)?.length, 1);
    assert.match(agent, /let alarm = alarmRequest\(userInput, at\);/);
    assert.match(agent, /alarm = alarmAnswer\(userInput, at, /);
    assert.equal(agent.match(/\balarm = /g)?.length, 2);
  });
});
