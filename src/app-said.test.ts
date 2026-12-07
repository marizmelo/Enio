import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { daysSaid, ownWords, unsaid } from "./apps/said.js";
import { Collection } from "./apps/schema/app.js";

/**
 * A filled form holds what the person said (apps/said.ts).
 *
 * What breaks quietly: a day the model made up passing because some day
 * was named; a day that WAS named being refused because it was said the
 * way people say days; and the check being wrong about midnight. Every
 * reading is pinned against a fixed clock.
 */
const NOW = new Date(2026, 10, 28, 14, 30); // Saturday 28 November 2026
const days = (said: string) => [...daysSaid(said, NOW)].sort();

describe("the days a request names", () => {
  test("the words for days near today", () => {
    assert.deepEqual(days("I talked to Tom today"), ["2026-11-28"]);
    assert.deepEqual(days("we spoke this morning"), ["2026-11-28"]);
    assert.deepEqual(days("called her yesterday"), ["2026-11-27"]);
    assert.deepEqual(days("follow up tomorrow"), ["2026-11-29"]);
    assert.deepEqual(days("yesterday, and follow up tomorrow"), ["2026-11-27", "2026-11-29"]);
    assert.deepEqual(days("add Bruno from Acme"), []);
  });

  test("a weekday is the one coming and the one just gone, and never another day", () => {
    // Said on a Saturday.
    assert.deepEqual(days("I saw her on Friday"), ["2026-11-27", "2026-12-04"]);
    assert.deepEqual(days("last Friday"), ["2026-11-27"]);
    assert.deepEqual(days("next Friday"), ["2026-12-04", "2026-12-11"]);
    assert.deepEqual(days("on Saturday"), ["2026-11-21", "2026-11-28"], "today's own name is today, or a week ago");
    assert.deepEqual(days("next Saturday"), ["2026-12-05", "2026-12-12"]);
    assert.deepEqual(days("Monday"), ["2026-11-23", "2026-11-30"]);
  });

  test("counted from today, and written out", () => {
    assert.deepEqual(days("in 3 days"), ["2026-12-01"]);
    assert.deepEqual(days("in two weeks"), ["2026-12-12"]);
    assert.deepEqual(days("a week ago"), ["2026-11-21"]);
    assert.deepEqual(days("2 days ago"), ["2026-11-26"]);
    assert.deepEqual(days("on 2026-12-10"), ["2026-12-10"]);
    assert.ok(days("on December 10").includes("2026-12-10"));
    assert.ok(days("the 10th of December").includes("2026-12-10"));
    assert.ok(days("Dec 10th").includes("2026-12-10"));
    assert.ok(days("on 10/12").includes("2026-12-10") && days("on 10/12").includes("2026-10-12"), "which is the month is not in the text");
    assert.ok(days("on the 3rd").includes("2026-12-03"));
    assert.deepEqual(days("on February 30"), [], "a day that is not one");
    assert.ok(days("end of the month").includes("2026-11-30"));
  });

  test("around midnight and around the year's end, the day is this computer's", () => {
    assert.deepEqual([...daysSaid("today", new Date(2026, 10, 28, 23, 59))], ["2026-11-28"]);
    assert.deepEqual([...daysSaid("today", new Date(2026, 10, 28, 0, 1))], ["2026-11-28"]);
    assert.deepEqual([...daysSaid("tomorrow", new Date(2026, 11, 31, 22, 0))], ["2027-01-01"]);
    assert.ok(daysSaid("on January 5", new Date(2026, 11, 31)).has("2027-01-05"));
    assert.ok(daysSaid("on December 20", new Date(2027, 0, 3)).has("2026-12-20"));
  });
});

const interactions = Collection.parse({
  id: "interactions",
  label: "Conversations",
  singular: "conversation",
  plural: "conversations",
  titleField: "summary",
  fields: [
    { id: "summary", label: "Summary", type: "text", required: true },
    { id: "date", label: "Date", type: "date", required: true },
    { id: "next_step", label: "Next step", type: "text" },
    { id: "follow_up_on", label: "Follow up on", type: "date" },
    { id: "done", label: "Followed up", type: "boolean" },
    { id: "amount", label: "Amount", type: "number" },
    { id: "notes", label: "Notes", type: "longText", required: true },
  ],
});
const people = Collection.parse({
  id: "people",
  label: "People",
  singular: "person",
  plural: "people",
  titleField: "name",
  fields: [
    { id: "name", label: "Name", type: "text", required: true },
    { id: "email", label: "Email", type: "email" },
    { id: "phone", label: "Phone", type: "phone" },
    { id: "company", label: "Company", type: "text" },
    { id: "role", label: "Role", type: "text" },
    { id: "site", label: "Website", type: "url" },
  ],
});

describe("what in a form nobody said", () => {
  const not = (c: typeof people, data: Record<string, unknown>, request: string, heard = "", whole = true) => unsaid(c, data, request, heard, NOW, whole);

  test("an address, a number and a link are written in the request or left out", () => {
    const got = not(people, { name: "Mara Voss", email: "mara@voss.example", phone: "+1 (555) 010-7788", company: "Voss Labs", role: "CTO", site: "https://voss.example/" }, "new contact: Mara Voss, CTO at Voss Labs, mara@voss.example, 555 010 7788, voss.example");
    assert.deepEqual(got, { dropped: ["phone"], replaced: {} }, "the country code was not said, so it is not the number that was said");
    assert.deepEqual(not(people, { name: "Mara Voss", phone: "555-010-7788" }, "Mara Voss, 555 010 7788").dropped, []);
    assert.deepEqual(not(people, { name: "Mara Voss", email: "mara.voss@gmail.com", role: "Chief Executive", company: "Voss Labs Incorporated" }, "add Mara Voss from Voss Labs").dropped, ["email", "role"]);
  });

  test("a name nobody gave is not a name", () => {
    assert.deepEqual(not(people, { name: "John Smith" }, "add the new guy from Acme").dropped, ["name"]);
    assert.deepEqual(not(people, { name: "Bruno Dias" }, "add him", "Bruno Dias runs purchasing at Acme.").dropped, []);
  });

  test("a day is one that was named, whatever else was", () => {
    const got = not(interactions, { summary: "The renewal", date: "2026-11-28", follow_up_on: "2026-12-02", notes: "the renewal" }, "I talked to Tom today about the renewal");
    assert.deepEqual(got.dropped, ["follow_up_on"]);
    assert.deepEqual(not(interactions, { summary: "x", date: "2026-11-25", notes: "x" }, "we talked about x").dropped, ["date"]);
    assert.deepEqual(not(interactions, { summary: "x", date: "2026-11-27", follow_up_on: "2026-12-04", notes: "x" }, "called about x yesterday, follow up next Friday").dropped, []);
    // A day said a turn ago is not this request's day.
    assert.deepEqual(not(interactions, { summary: "x", date: "2026-11-27", notes: "x" }, "log that we talked about x", "what happened yesterday?").dropped, ["date"]);
  });

  test("a line of text is the person's words, or its field was named", () => {
    const request = "I talked to Tom today about the renewal";
    const got = not(interactions, { summary: "Renewal", date: "2026-11-28", next_step: "Send renewal proposal by end of week.", done: false, amount: 4000, notes: "Discussed renewal terms and timing in depth." }, request);
    assert.deepEqual(got.dropped, ["next_step", "done", "amount"]);
    assert.deepEqual(got.replaced, { notes: request }, "text that has to be there is put in their own words");
    const said = not(interactions, { summary: "Quote", date: "2026-11-28", next_step: "Send it over", done: true, amount: 4000, notes: "She wants the quote" }, "talked today, she wants the quote for 4000, next step is to email it, mark it followed up");
    assert.deepEqual(said, { dropped: [], replaced: {} });
  });

  test("a no that is the default is not on a new row's card, and is on a change", () => {
    // "follow up next Friday" names the field "Followed up".
    const request = "called about x today, follow up next Friday";
    assert.deepEqual(not(interactions, { summary: "x", date: "2026-11-28", done: false, notes: "x" }, request).dropped, ["done"]);
    assert.deepEqual(not(interactions, { done: false }, "mark it not followed up", "", false).dropped, []);
  });

  test("a change is only what was asked", () => {
    assert.deepEqual(not(people, { company: "Hooli", role: "Vice President" }, "Tom Reed moved to Hooli", "", false).dropped, ["role"]);
    // Required text is not reworded on a change: it is left as it is.
    assert.deepEqual(not(interactions, { notes: "Something else entirely happened" }, "mark it followed up", "", false), { dropped: ["notes"], replaced: {} });
  });

  test("what a button added to the request is not the person's sentence", () => {
    assert.equal(ownWords("I talked to Ana about pricing (I mean Ana Souza)"), "I talked to Ana about pricing");
    assert.equal(ownWords("add this one, in Follow-ups"), "add this one");
    assert.equal(ownWords("  call Tom  "), "call Tom");
  });
});
