import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A search for words nobody wrote hands over what did arrive. Its own file
 * because the mail tools register at import, from the accounts on disk.
 */
const scratch = mkdtempSync(join(tmpdir(), "enio-mail-recent-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
writeFileSync(
  join(process.env.ENIO_DATA_DIR, "accounts.json"),
  JSON.stringify({
    client: null,
    accounts: [
      {
        id: "mine",
        provider: "appsscript",
        email: "sam@example.com",
        owner: "user",
        label: "sam",
        grants: ["mail.read"],
        addedAt: 1,
        scriptUrl: "https://script.google.com/macros/s/live/exec",
        scriptSecret: "s3cret",
      },
    ],
  }),
);

const { mailTools } = await import("./tools/mail.js");
const search = mailTools.find((t) => t.name === "search_email")!;
const realFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = realFetch;
  rmSync(scratch, { recursive: true, force: true });
});

const INBOX = [
  { id: "p1", from: "Ana Costa <ana@example.net>", subject: "Dinner on Friday?", date: "2026-11-29T08:02:00", snippet: "Are you free at eight?" },
  { id: "p2", from: "Marta Reis <marta@reis-accounting.example>", subject: "Documents for the third quarter", date: "2026-11-28T16:30:00", snippet: "I still need the Q3 invoices." },
];
/** A mailbox that matches a worded query only on words its messages hold. */
function bridge(inbox = INBOX) {
  const queries: string[] = [];
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    const { args } = JSON.parse(String(init?.body ?? "{}")) as { args: { query: string; max: number } };
    queries.push(args.query);
    maxes.push(args.max);
    const words = args.query.replace(/\b(?:from|newer_than):\S+/g, " ").toLowerCase().split(/\s+/).filter(Boolean);
    const from = /from:(\S+)/.exec(args.query)?.[1]?.toLowerCase();
    const rows = inbox.filter((m) => {
      const hay = `${m.from} ${m.subject} ${m.snippet}`.toLowerCase();
      return words.every((w) => hay.includes(w)) && (!from || m.from.toLowerCase().includes(from));
    });
    return new Response(JSON.stringify({ ok: rows.slice(0, args.max) }), { status: 200 });
  }) as typeof fetch;
  return queries;
}
const maxes: number[] = [];
const text = (out: unknown) => (typeof out === "string" ? out : (out as { text: string }).text);

test("a worded search that finds nothing lists what arrived, and says those are not matches", async () => {
  // "Did anything important arrive today?" as the model searched it.
  let queries = bridge();
  let out = text(await search.run({ query: "important", days: 1 }));
  assert.deepEqual(queries, ["important newer_than:1d", "newer_than:1d"]);
  assert.match(out, /^Nothing in sam@example\.com matched "important"\. The 2 messages below did NOT match: they are the most recent from the same day, listed so you can see whether what was asked about is among them\. If it is not, say nothing matched\./);
  assert.match(out, /\[p1\] 2026-11-29 {2}Ana Costa <ana@example\.net>/);
  assert.match(out, /\[p2\] 2026-11-28 {2}Marta Reis <marta@reis-accounting\.example>/);
  assert.match(out, /Read one with read_email using its \[id\]\.$/);

  // "The last email from my accountant", searched as a sender's name.
  // Asked for one match, as the model asks: what is listed instead is not
  // cut to one, or it would be the newest message whoever wrote it.
  queries = bridge();
  maxes.length = 0;
  out = text(await search.run({ from: "accountant", limit: 1 }));
  assert.deepEqual(queries, ["from:accountant newer_than:30d", "newer_than:30d"]);
  assert.deepEqual(maxes, [1, 10]);
  assert.match(out, /^Nothing in sam@example\.com matched from accountant\. The 2 messages below did NOT match: they are the most recent from the same 30 days/);

  // One message is said as one.
  bridge([INBOX[0]!]);
  assert.match(text(await search.run({ query: "invoice", days: 1 })), /The message below did NOT match: it is the only one from the same day/);
});

test("a search that matches, or has no words, or has an empty mailbox behind it, is as it was", async () => {
  // A match: one request, and the rows are the matches.
  let queries = bridge();
  let out = text(await search.run({ query: "dinner" }));
  assert.equal(queries.length, 1);
  assert.match(out, /^1 matches in sam@example\.com:/);
  // No words: nothing to fall back from.
  queries = bridge([]);
  out = text(await search.run({ days: 1 }));
  assert.equal(queries.length, 1);
  assert.equal(out, "No messages matched in sam@example.com.");
  // Words, and nothing arrived either: said once, plainly.
  queries = bridge([]);
  out = text(await search.run({ query: "important", days: 1 }));
  assert.equal(queries.length, 2);
  assert.equal(out, "No messages matched in sam@example.com.");
});

/** A mailbox that keeps to the days it is asked for: `age` is how many
 *  days ago a message arrived. */
function aged(inbox: Array<(typeof INBOX)[number] & { age: number }>) {
  const queries: string[] = [];
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    const { args } = JSON.parse(String(init?.body ?? "{}")) as { args: { query: string; max: number } };
    queries.push(args.query);
    const window = /newer_than:(\d+)([dy])/.exec(args.query);
    const days = window ? Number(window[1]) * (window[2] === "y" ? 365 : 1) : Infinity;
    const words = args.query.replace(/\b(?:from|newer_than):\S+/g, " ").toLowerCase().split(/\s+/).filter(Boolean);
    const rows = inbox.filter((m) => m.age <= days && words.every((w) => `${m.from} ${m.subject} ${m.snippet}`.toLowerCase().includes(w)));
    return new Response(JSON.stringify({ ok: rows.slice(0, args.max) }), { status: 200 });
  }) as typeof fetch;
  return queries;
}

test("nothing in the default thirty days: the newest messages are listed, said to be older", async () => {
  // "What is your last email?" in an account whose newest message was
  // eleven weeks old was "No messages matched", said on as "there are no
  // unread emails".
  const OLD = [
    { ...INBOX[0]!, age: 78, date: "2026-09-13T08:02:00" },
    { ...INBOX[1]!, age: 120, date: "2026-08-02T16:30:00" },
  ];
  let queries = aged(OLD);
  let out = text(await search.run({}));
  assert.deepEqual(queries, ["newer_than:30d", "newer_than:10y"]);
  assert.match(out, /^Nothing arrived in sam@example\.com in the last 30 days\. The 2 most recent messages are older than that:\n\n\[p1\] 2026-09-13/);
  assert.match(out, /Read one with read_email using its \[id\]\.$/);

  // With words that matched nothing: still said not to be matches.
  queries = aged(OLD);
  out = text(await search.run({ query: "important" }));
  assert.deepEqual(queries, ["important newer_than:30d", "newer_than:30d", "newer_than:10y"]);
  assert.match(out, /^Nothing in sam@example\.com matched "important", and nothing at all arrived in the last 30 days\. The 2 most recent messages are older than that and did NOT match: listed so you can see/);

  // One is said as one.
  aged([OLD[0]!]);
  assert.match(text(await search.run({})), /The most recent message is older than that:/);

  // The days were asked for: nothing today is the answer, and no older
  // message is offered in its place.
  queries = aged(OLD);
  assert.equal(text(await search.run({ days: 1 })), "No messages matched in sam@example.com.");
  assert.deepEqual(queries, ["newer_than:1d"]);
  // And a mailbox with nothing in it at all says so.
  queries = aged([]);
  assert.equal(text(await search.run({})), "No messages matched in sam@example.com.");
  assert.deepEqual(queries, ["newer_than:30d", "newer_than:10y"]);
});

test("the newest row of a listing is marked, whatever order the rows came in", async () => {
  // Asked for the last message over three rows the model named the second
  // one, or the bottom one, more often than the top. Which is newest is
  // the harness's to say.
  const marked = (out: string) => out.split("\n").filter((line) => /<- NEWEST/.test(line));
  const THREE = [
    { id: "q1", from: "Ana Costa <ana@example.net>", subject: "Dinner", date: "2026-11-27T08:02:00", snippet: "At eight?" },
    { id: "q2", from: "Marta Reis <marta@reis-accounting.example>", subject: "Dinner bill", date: "2026-11-29T16:30:00", snippet: "Split three ways." },
    { id: "q3", from: "Tom Hale <tom@example.org>", subject: "Dinner photos", date: "2026-11-28T10:00:00", snippet: "Here they are." },
  ];
  bridge(THREE);
  let out = text(await search.run({ query: "dinner" }));
  assert.deepEqual(marked(out), ["[q2] 2026-11-29  Marta Reis <marta@reis-accounting.example>   <- NEWEST: the last of these to arrive"]);
  // The rows stay in the order the mailbox gave them.
  assert.ok(out.indexOf("[q1]") < out.indexOf("[q2]") && out.indexOf("[q2]") < out.indexOf("[q3]"));

  // One row has nothing to be newer than, and a date that cannot be read
  // marks none: a wrong mark is worse than no mark.
  bridge([THREE[0]!]);
  assert.deepEqual(marked(text(await search.run({ query: "dinner" }))), []);
  bridge([THREE[0]!, { ...THREE[1]!, date: "yesterday" }]);
  assert.deepEqual(marked(text(await search.run({ query: "dinner" }))), []);

  // The listings that stand in for a search that found nothing mark it too.
  bridge(THREE);
  out = text(await search.run({ query: "important" }));
  assert.match(out, /did NOT match/);
  assert.equal(marked(out).length, 1);
  assert.match(marked(out)[0]!, /^\[q2\]/);
});
