/**
 * `enio alarm`: Enio's own alarms from a terminal.
 *
 * The same store and the same readings as the conversation (alarm-ask.ts,
 * alarms.ts). `add --at` takes a moment already worked out, and is what an
 * alarm step of an approved plan runs: the time on the approval sheet is
 * the time in the command, with nothing read a second time when it runs.
 */
import { DEFAULT_LABEL, TIMER_LABEL, alarmRequest, readAlarmTime, sayDuration, tidyLabel } from "./alarm-ask.js";
import { RINGS_WHERE, cancelAlarm, listAlarms, sayAlarm, setAlarm } from "./alarms.js";

const USAGE =
  `  enio alarm                         alarms and timers that are set\n` +
  `  enio alarm add "WHEN" [LABEL]      "7:30 am", "tomorrow at 6", "in 20 minutes"\n` +
  `  enio timer "10 minutes" [LABEL]\n` +
  `  enio alarm cancel ID|all           the ID as listed, or its first letters\n` +
  `  enio alarm all                     ones that rang, were missed or cancelled too`;

/** `--name value` pairs out of the arguments; what is left, in order. */
function flags(args: string[]): { named: Record<string, string>; rest: string[] } {
  const named: Record<string, string> = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--") && i + 1 < args.length) named[a.slice(2)] = args[++i]!;
    else rest.push(a);
  }
  return { named, rest };
}

export function alarmCommand(args: string[], now = new Date(), out: (line: string) => void = console.log): number {
  const sub = args[0];

  if (!sub || sub === "list" || sub === "all") {
    const alarms = listAlarms(sub === "all" ? { status: ["waiting", "ringing", "rang", "missed", "cancelled"] } : {});
    if (alarms.length === 0) {
      out(sub === "all" ? "No alarm has been set." : "No alarm is set.");
      out(`\n${USAGE}`);
      return 0;
    }
    for (const a of alarms) out(`${a.id.slice(0, 8)}  ${a.status.padEnd(9)} ${sayAlarm(a)}`);
    out(`\n${RINGS_WHERE}`);
    return 0;
  }

  if (sub === "add" || sub === "set" || sub === "timer") {
    const { named, rest } = flags(args.slice(1));
    let at: Date;
    let label = named.label ?? rest.slice(1).join(" ");
    let timer = sub === "timer";
    if (named.at) {
      // A moment written out, as an alarm step of a plan gives it.
      at = new Date(named.at);
      if (Number.isNaN(at.getTime())) {
        console.error(`Not a time: ${named.at}`);
        return 1;
      }
      label = named.label ?? rest.join(" ");
    } else {
      const words = rest[0] ?? "";
      if (!words) {
        console.error(`Say when.\n\n${USAGE}`);
        return 1;
      }
      // The words a person would say, read as the conversation reads them.
      const ask = timer ? alarmRequest(`timer for ${words.replace(/^(?:for|in)\s+/i, "")}`, now) : null;
      if (ask?.kind === "set") at = ask.at;
      else if (timer) {
        console.error(`I could not read "${words}" as a length of time. Try "10 minutes" or "1 hour 30 minutes".`);
        return 1;
      } else {
        const span = alarmRequest(`set an alarm ${/^(?:for|in|at)\b/i.test(words) ? words : `for ${words}`}`, now);
        const read = readAlarmTime(/^(?:for|in|at|on|tomorrow|today|tonight)\b/i.test(words) ? words : `at ${words}`, now);
        if (span?.kind === "set") {
          at = span.at;
          timer = span.timer;
        } else if (read.ok) at = read.at;
        else {
          console.error(
            read.why === "repeats"
              ? "An alarm rings once; one that repeats is not built yet."
              : read.why === "gone"
                ? "That time has already passed."
                : `I could not read "${words}" as a time. Try "7:30 am", "tomorrow at 6" or "in 20 minutes".`,
          );
          return 1;
        }
      }
    }
    const set = setAlarm({ at, label: tidyLabel(label, timer ? TIMER_LABEL : DEFAULT_LABEL), timer, sessionId: named.session ?? null }, now.getTime());
    if (!set.ok) {
      console.error(set.reason);
      return 1;
    }
    out(
      set.already
        ? `Already set: ${sayAlarm(set.alarm)}`
        : timer
          ? `Timer set for ${sayDuration(set.alarm.at - now.getTime())}: ${sayAlarm(set.alarm)}`
          : `Alarm set for ${sayAlarm(set.alarm)}`,
    );
    out(RINGS_WHERE);
    return 0;
  }

  if (sub === "cancel" || sub === "stop" || sub === "drop" || sub === "rm") {
    const which = args[1];
    const live = listAlarms();
    if (!which) {
      console.error(`Which one? Give its ID, or "all".\n\n${USAGE}`);
      return 1;
    }
    const meant = which === "all" ? live : live.filter((a) => a.id.startsWith(which));
    if (which !== "all" && meant.length !== 1) {
      console.error(meant.length === 0 ? `No alarm that is set starts with "${which}". List them with: enio alarm` : `"${which}" is the start of ${meant.length} alarms. Give more of it.`);
      return 1;
    }
    for (const a of meant) {
      cancelAlarm(a.id, now.getTime());
      out(`${a.status === "ringing" ? "Stopped" : "Cancelled"}: ${sayAlarm(a)}`);
    }
    if (meant.length === 0) out("No alarm is set.");
    return 0;
  }

  console.error(USAGE);
  return 1;
}
