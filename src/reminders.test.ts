import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The scripts are read through the packs, which read Enio's settings.
const scratch = mkdtempSync(join(tmpdir(), "enio-reminders-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
for (const d of ["data", "ws", "machine"]) mkdirSync(join(scratch, d), { recursive: true });

/**
 * A reminder read off the person's words and compiled to a script.
 *
 * What breaks quietly here is a reminder set for the wrong time, or with
 * the time left in its name: the card looks right and the alert never
 * comes. So every reading is pinned against a fixed clock, and everything
 * the grammar is not sure of has to come back as "not read" rather than
 * as a guess.
 */
const { reminderRequest, readWhen, sayWhen, remindersByDay } = await import("./reminders.js");
const { loadPacks, compileAction } = await import("./packs.js");
const { execFileSync } = await import("node:child_process");

// The two scripts are the Reminders pack's own files (packs/reminders),
// read here as Enio reads them: what these tests pin is what runs.
const pack = loadPacks().packs.find((p) => p.id === "reminders")!;
const adds = pack.actions.find((a) => a.name === "reminder")!;
const OPEN_REMINDERS_SCRIPT = pack.actions.find((a) => a.name === "open_reminders")!.script;
// The handlers that turn dates into rows stand above the three fetches.
const REMINDER_ROWS_HANDLERS = OPEN_REMINDERS_SCRIPT.slice(0, OPEN_REMINDERS_SCRIPT.indexOf("set theDues to {}"));
type Ask = NonNullable<ReturnType<typeof reminderRequest>>;
const compiled = (ask: Ask) => compileAction(adds, { title: ask.title, date: ask.when, list: ask.list });
const reminderScript = (ask: Ask) => compiled(ask).script;
const reminderSummary = (ask: Ask) => compiled(ask).summary;

// Saturday 28 November 2026, 14:30, in this machine's own time.
const NOW = new Date(2026, 10, 28, 14, 30);
const read = (text: string) => {
  const ask = reminderRequest(text, NOW);
  return ask ? `${ask.title} | ${ask.when ? sayWhen(ask.when) : "no date"}${ask.list ? ` | ${ask.list}` : ""}` : null;
};

describe("what a reminder request says", () => {
  test("what to be reminded of, and when, however the two are ordered", () => {
    const cases: Array<[string, string]> = [
      ["set a reminder to call Tom at 5pm", "Call Tom | Sat 28 Nov at 17:00"],
      ["remind me to buy milk tomorrow morning", "Buy milk | Sun 29 Nov at 09:00"],
      ["remind me to call the bank on Friday at 10", "Call the bank | Fri 4 Dec at 10:00"],
      ["Please create a reminder to book flights next friday at 15:30", "Book flights | Fri 4 Dec at 15:30"],
      ["remind me to take the bins out tonight", "Take the bins out | Sat 28 Nov at 20:00"],
      ["can you remind me to email Ana at noon?", "Email Ana | Sun 29 Nov at 12:00"],
      ["I need a reminder to pay the plumber at 6:15 pm", "Pay the plumber | Sat 28 Nov at 18:15"],
      // The when first.
      ["remind me tomorrow to call Tom", "Call Tom | Sun 29 Nov"],
      ["remind me at 8 in the evening to stretch", "Stretch | Sat 28 Nov at 20:00"],
      ["remind me in 20 minutes to check the oven", "Check the oven | Sat 28 Nov at 14:50"],
      ["remind me in 2 days to water the plants", "Water the plants | Mon 30 Nov"],
      ["set a reminder for tomorrow: pay rent", "Pay rent | Sun 29 Nov"],
      // A day with no hour is that day, with no hour invented.
      ["remind me to renew the passport on December 3", "Renew the passport | Thu 3 Dec"],
      ["remind me on the 3rd of January to file taxes", "File taxes | Sun 3 Jan 2027"],
      // No when at all, and a list.
      ["add milk to my reminders list", "Milk | no date"],
      ["new reminder: buy stamps", "Buy stamps | no date"],
      ["add pay rent to my Bills list in Reminders", "Pay rent | no date | Bills"],
    ];
    for (const [said, want] of cases) assert.equal(read(said), want, said);
  });

  test("an hour without am or pm, and an hour already gone", () => {
    // One to seven is the afternoon; eight to twelve the morning.
    assert.equal(read("remind me to call mom at 5"), "Call mom | Sat 28 Nov at 17:00");
    assert.equal(read("remind me to call mom at 9"), "Call mom | Sun 29 Nov at 09:00", "nine has gone today: tomorrow's");
    assert.equal(read("remind me to call mom at 2"), "Call mom | Sun 29 Nov at 14:00", "two o'clock was half an hour ago");
    // On the weekday that is today, an hour already gone is next week's.
    assert.equal(read("remind me to call Tom on Saturday at 10"), "Call Tom | Sat 5 Dec at 10:00");
    assert.equal(read("remind me to call Tom on Saturday at 6pm"), "Call Tom | Sat 28 Nov at 18:00");
    // Said of today outright, an hour already gone cannot be right.
    assert.equal(read("remind me to call Tom today at 9"), null);
    // The hour as a word, and the halves and quarters.
    assert.equal(read("remind me to call Tom at five"), "Call Tom | Sat 28 Nov at 17:00");
    assert.equal(read("remind me to call Tom at nine pm"), "Call Tom | Sat 28 Nov at 21:00");
    assert.equal(read("remind me to call Tom at half past five"), "Call Tom | Sat 28 Nov at 17:30");
    assert.equal(read("remind me to call Tom tomorrow at quarter to nine"), "Call Tom | Sun 29 Nov at 08:45");
    assert.equal(read("remind me to call Tom at a quarter past 6"), "Call Tom | Sat 28 Nov at 18:15");
    // A number word that counts something is part of what to do.
    assert.equal(read("remind me to send invites to two people"), "Send invites to two people | no date");
    // A part of the day beside an hour says which half.
    assert.equal(read("remind me to stretch tomorrow morning at 7"), "Stretch | Sun 29 Nov at 07:00");
  });

  test("anything it is not sure of is not read at all", () => {
    for (const said of [
      // A when this does not read: never a guess, never left in the name.
      "remind me every Monday to take the bins out",
      "remind me next week to call Tom",
      "remind me to call Tom at half to five",
      "remind me to call Tom at five or six",
      "remind me later to call Tom",
      "remind me to call Tom in a fortnight",
      "remind me to call Tom at 25:00",
      "remind me to file taxes on February 30",
      "remind me at 8 or so to stretch",
      // Not a reminder being set.
      "remind me how to set up the printer",
      "remind me about what we discussed",
      "what reminders do I have?",
      "do I have a reminder to call Tom?",
      "delete the reminder to call Tom",
      "set a reminder",
      // Two requests, or something to look up first.
      "remind me to check what's on my calendar and then email Ana",
      "remind me of the latest score at 5pm",
      "",
    ]) {
      assert.equal(read(said), null, said);
    }
  });

  test("a time is read the same when it stands alone, as the model writes it", () => {
    const when = (text: string) => {
      const r = readWhen(text, NOW);
      return r && !r.rest.trim() && r.when ? sayWhen(r.when) : null;
    };
    assert.equal(when("today 5pm"), "Sat 28 Nov at 17:00");
    assert.equal(when("tomorrow 9am"), "Sun 29 Nov at 09:00");
    assert.equal(when("friday 10:00"), "Fri 4 Dec at 10:00");
    assert.equal(when("tomorrow"), "Sun 29 Nov");
    assert.equal(when("5 PM"), "Sat 28 Nov at 17:00");
    assert.equal(when("whenever"), null);
    assert.equal(when("5pm every day"), null);
  });
});

describe("the script that makes it", () => {
  test("the date is built from numbers, the first of the month first", () => {
    const script = reminderScript(reminderRequest("set a reminder to call Tom at 5pm", NOW)!);
    assert.equal(
      script,
      [
        "set theDate to (current date)",
        "set day of theDate to 1",
        "set year of theDate to 2026",
        "set month of theDate to 11",
        "set day of theDate to 28",
        "set time of theDate to 61200",
        'tell application "Reminders"',
        '\tmake new reminder with properties {name:"Call Tom", remind me date:theDate}',
        "end tell",
      ].join("\n"),
    );
    // Never a date written as text: that is read in the machine's own
    // format, and is another day on another Mac.
    assert.doesNotMatch(script, /date "/);
  });

  test("a day alone is due that day, with no alert at an hour nobody chose", () => {
    const script = reminderScript(reminderRequest("set a reminder for tomorrow: pay rent", NOW)!);
    assert.match(script, /set day of theDate to 29\nset time of theDate to 0\n/);
    assert.match(script, /\{name:"Pay rent", allday due date:theDate\}/);
    assert.doesNotMatch(script, /remind me date/);
  });

  test("no date, a list, and a name that cannot break out of its quotes", () => {
    assert.equal(
      reminderScript(reminderRequest("add pay rent to my Bills list in Reminders", NOW)!),
      'tell application "Reminders"\n\ttell list "Bills" to make new reminder with properties {name:"Pay rent"}\nend tell',
    );
    const hostile = reminderScript({ title: 'x"} \n do shell script "rm -rf ~" --', when: null, list: 'a" & (do shell script "id") & "' });
    assert.match(hostile, /\{name:"x\\"\} +do shell script \\"rm -rf ~\\" --"\}/, "one string, on one line");
    assert.match(hostile, /tell list "a\\" & \(do shell script \\"id\\"\) & \\"" to make/);
    assert.equal(hostile.split("\n").length, 3);
  });

  test("the card's line says what, when and where", () => {
    assert.equal(reminderSummary(reminderRequest("remind me to call the bank on Friday at 10", NOW)!), "Remind: Call the bank, Fri 4 Dec at 10:00");
    assert.equal(reminderSummary(reminderRequest("add pay rent to my Bills list in Reminders", NOW)!), "Remind: Pay rent, in the Bills list");
  });
});

/**
 * The reminders read back. What breaks quietly is a reminder said to be
 * for a day it is not for: the reply reads well and is wrong. The days are
 * worked out by the harness, so they are pinned here against a fixed
 * clock, and the rows the script makes are run on made-up dates.
 */
describe("open reminders, under the day each is due", () => {
  const rows = (...r: string[]) => r.join("\n");

  test("each reminder is under its day, today's by the hour, and a day with none says none", () => {
    const text = remindersByDay(
      rows(
        "2026-11-28 17:00\tCall Tom",
        "2026-11-28 00:00\tPay rent",
        "2026-11-28 09:00\tWater the plants",
        "-\tRead the book",
        "2026-11-30 14:00\tDentist",
        "2026-12-08 00:00\tBook flights",
        "2027-01-15 10:00\tRenew passport",
        "2026-11-26 00:00\tSend invoice",
        "2026-11-20 08:30\tCall the bank",
        "2025-12-30 00:00\tOld thing",
      ),
      NOW,
    );
    assert.equal(
      text,
      [
        "Today is Saturday 28 November 2026.",
        "",
        // The week is added up before its days: asked about the week with
        // only the days to go by, the model listed everything it had.
        "This week, today to Sunday 29 November: 3 in all",
        "Today, Saturday 28 November: 3",
        // Midnight is a day with no time said: no hour is given for it.
        "- Pay rent, today",
        // 09:00 has gone by 14:30 and it is still today's.
        "- Water the plants, today at 09:00",
        "- Call Tom, today at 17:00",
        "Tomorrow, Sunday 29 November: none. Nothing is due tomorrow.",
        "",
        "Next week, Monday 30 November to Sunday 6 December: 1",
        "- Dentist, Monday 30 November at 14:00",
        "",
        "After next week: 2",
        "- Book flights, Tuesday 8 December",
        "- Renew passport, Friday 15 January 2027 at 10:00",
        "",
        "Overdue, from before today: 3",
        "- Send invoice, was due Thursday 26 November",
        "- Call the bank, was due Friday 20 November at 08:30",
        "- Old thing, was due Tuesday 30 December 2025",
        "",
        "No date: 1",
        "- Read the book",
      ].join("\n"),
    );
  });

  test("midweek the rest of the week is part of this week, up to Sunday and no further", () => {
    const text = remindersByDay(
      rows("2026-11-27 09:00\tFri thing", "2026-11-29 00:00\tSun thing", "2026-11-30 00:00\tMon thing"),
      new Date(2026, 10, 25, 10, 0),
    );
    assert.equal(
      text,
      [
        "Today is Wednesday 25 November 2026.",
        "",
        "This week, today to Sunday 29 November: 2 in all",
        "Today, Wednesday 25 November: none. Nothing is due today.",
        "Tomorrow, Thursday 26 November: none. Nothing is due tomorrow.",
        "Later this week, up to Sunday 29 November: 2",
        "- Fri thing, Friday 27 November at 09:00",
        "- Sun thing, Sunday 29 November",
        "",
        "Next week, Monday 30 November to Sunday 6 December: 1",
        "- Mon thing, Monday 30 November",
        "",
        // Asked what was overdue with no such heading, the model named tomorrow's.
        "Overdue, from before today: none. Nothing is overdue.",
      ].join("\n"),
    );
  });

  test("on a Sunday the week ends today, and tomorrow is counted in next week", () => {
    const text = remindersByDay(
      rows("2026-11-30 09:00\tStandup", "2026-12-06 00:00\tLaundry", "2026-12-07 00:00\tReport"),
      new Date(2026, 10, 29, 10, 0),
    );
    assert.equal(
      text,
      [
        "Today is Sunday 29 November 2026.",
        "",
        "This week, which ends today: none. Nothing is due from today to the end of this week.",
        "Today, Sunday 29 November: none. Nothing is due today.",
        "",
        "Next week, Monday 30 November to Sunday 6 December: 2 in all",
        "Tomorrow, Monday 30 November: 1",
        // The row says its own day: under a heading alone it was given as today's.
        "- Standup, tomorrow at 09:00",
        "Later next week, up to Sunday 6 December: 1",
        "- Laundry, Sunday 6 December",
        "",
        "After next week: 1",
        "- Report, Monday 7 December",
        "",
        "Overdue, from before today: none. Nothing is overdue.",
      ].join("\n"),
    );
  });

  test("a week with nothing in it says so, and still answers for today and tomorrow", () => {
    const text = remindersByDay(rows("2026-11-30 00:00\tNext", "-\tNone"), new Date(2026, 10, 25, 10, 0));
    assert.match(
      text,
      /\n\nThis week, today to Sunday 29 November: none\. Nothing is due from today to the end of this week\.\nToday, Wednesday 25 November: none\. Nothing is due today\.\nTomorrow, Thursday 26 November: none\. Nothing is due tomorrow\.\n\nNext week/,
    );
  });

  test("a reminder is listed once, whatever the day", () => {
    // Every day for three weeks either side: none is dropped and none is
    // under two headings, on each day of the week as today.
    for (let start = 0; start < 7; start++) {
      const now = new Date(2026, 10, 23 + start, 12, 0);
      const lines: string[] = [];
      for (let off = -21; off <= 21; off++) {
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + off);
        lines.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} 00:00\tr${off}`);
      }
      const text = remindersByDay(lines.join("\n"), now);
      // A week's own line ("N in all") adds up the days under it, so it
      // is the days and the other sections that are counted.
      const counted = [...text.matchAll(/: (\d+)$/gm)].reduce((n, m) => n + Number(m[1]), 0);
      assert.equal(counted, lines.length, `${now.toDateString()}: ${text}`);
      // And each week's line is the sum of what is under it.
      for (const block of text.split("\n\n").filter((b) => / in all\n/.test(b))) {
        const total = Number(/: (\d+) in all/.exec(block)![1]);
        const under = [...block.matchAll(/: (\d+)$/gm)].reduce((n, m) => n + Number(m[1]), 0);
        assert.equal(under, total, block);
      }
      assert.equal(text.split("- r0, today\n").length, 2, `today's on ${now.toDateString()}`);
      assert.equal(text.split("- r1, tomorrow\n").length, 2, `tomorrow's on ${now.toDateString()}`);
      const written = [...text.matchAll(/^- (r-?\d+),/gm)].map((m) => m[1]);
      assert.equal(new Set(written).size, written.length, `a row written twice on ${now.toDateString()}`);
    }
  });

  test("a long section is cut short and its heading still counts every one", () => {
    const many = Array.from({ length: 40 }, (_, i) => `-\tThing ${i + 1}`);
    const text = remindersByDay(rows(...many), NOW);
    assert.match(text, /No date: 40\n- Thing 1\n/);
    assert.match(text, /\nToday, Saturday 28 November: none\. Nothing is due today\.\n/);
    assert.match(text, /- Thing 12\n\(and 28 more, not shown\)$/);
    assert.doesNotMatch(text, /Thing 13/);
  });

  test("dates that did not come back are not called no date", () => {
    const text = remindersByDay(rows("?\tCall Tom", "?\tBuy milk"), NOW);
    assert.match(text, /^When these are due could not be read this time, so these are names only\. Do not say which day any of them is for/);
    assert.match(text, /- Call Tom\n- Buy milk$/);
    assert.doesNotMatch(text, /No date|Today,/);
  });

  test("a name with a line break stays one reminder, and nothing readable is an empty reading", () => {
    const text = remindersByDay(rows("2026-11-28 17:00\tCall Tom", "about the roof", "-\tBuy milk"), NOW);
    assert.match(text, /Today, Saturday 28 November: 1\n- Call Tom about the roof, today at 17:00/);
    assert.match(text, /No date: 1\n- Buy milk$/);
    // Not rows at all (a warning on stderr): the caller keeps the raw text.
    assert.equal(remindersByDay("osascript: something went wrong", NOW), "");
    assert.equal(remindersByDay("", NOW), "");
  });

  test("the script asks Reminders for names and dates and writes no date as text", () => {
    assert.match(OPEN_REMINDERS_SCRIPT, /set theNames to name of \(reminders whose completed is false\)/);
    assert.match(OPEN_REMINDERS_SCRIPT, /set theDues to due date of \(reminders whose completed is false\)/);
    assert.match(OPEN_REMINDERS_SCRIPT, /set theAlerts to remind me date of \(reminders whose completed is false\)/);
    // A date coerced to text is in the machine's own format.
    assert.doesNotMatch(OPEN_REMINDERS_SCRIPT, /as string|date string|time string/);
    // Reads only: nothing is made, changed or deleted.
    assert.doesNotMatch(OPEN_REMINDERS_SCRIPT, /\b(?:make|delete|set (?:name|completed|due date|remind me date|body) of)\b/);
  });

  // The rows handler on made-up lists. The Reminders app is not asked
  // anything: only the part that turns dates into rows runs.
  const made = (y: number, mo: number, d: number, seconds: number, name: string) =>
    [`set ${name} to (current date)`, `set day of ${name} to 1`, `set year of ${name} to ${y}`, `set month of ${name} to ${mo}`, `set day of ${name} to ${d}`, `set time of ${name} to ${seconds}`].join("\n");
  const osa = (body: string) => execFileSync("/usr/bin/osascript", ["-e", `${REMINDER_ROWS_HANDLERS}\n${body}`], { encoding: "utf8" }).replace(/\n$/, "");

  test("the rows are written from numbers: a due date, an alert when there is no due date, and neither", { skip: process.platform !== "darwin" }, () => {
    const out = osa(
      [
        made(2026, 11, 28, 17 * 3600, "a"),
        made(2027, 1, 5, 9 * 3600 + 5 * 60, "b"),
        made(2026, 3, 31, 0, "c"),
        `return my rows({"Call Tom", "Read the book", "Renew, passport", "Pay rent"}, {a, missing value, missing value, c}, {missing value, missing value, b, a})`,
      ].join("\n"),
    );
    assert.equal(out, "2026-11-28 17:00\tCall Tom\n-\tRead the book\n2027-01-05 09:05\tRenew, passport\n2026-03-31 00:00\tPay rent");
    // And what comes out is what the grouping reads.
    assert.match(remindersByDay(out, NOW), /Today, Saturday 28 November: 1\n- Call Tom, today at 17:00/);
  });

  test("dates that are not one per name are names only, and no reminders is nothing", { skip: process.platform !== "darwin" }, () => {
    assert.equal(osa(`return my rows({"Call Tom", "Buy milk"}, {}, {})`), "?\tCall Tom\n?\tBuy milk");
    assert.equal(osa(`${made(2026, 11, 28, 0, "a")}\nreturn my rows({"Call Tom", "Buy milk"}, {a}, {a, a})`), "?\tCall Tom\n?\tBuy milk");
    assert.equal(osa(`return my rows({}, {}, {})`), "");
  });

  test("the whole script compiles", { skip: process.platform !== "darwin" }, () => {
    // Compiled, never run: running it would read the person's reminders.
    const out = execFileSync("/usr/bin/osacompile", ["-o", "/dev/null", "-e", OPEN_REMINDERS_SCRIPT], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    assert.equal(out.trim(), "");
  });
});
