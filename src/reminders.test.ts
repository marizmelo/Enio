import { test, describe } from "node:test";
import assert from "node:assert/strict";

/**
 * A reminder read off the person's words and compiled to a script.
 *
 * What breaks quietly here is a reminder set for the wrong time, or with
 * the time left in its name: the card looks right and the alert never
 * comes. So every reading is pinned against a fixed clock, and everything
 * the grammar is not sure of has to come back as "not read" rather than
 * as a guess.
 */
const { reminderRequest, readWhen, reminderScript, reminderSummary, sayWhen } = await import("./reminders.js");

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
