import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SCOPE, callGoogle, supportsOp } from "./google-api.js";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The sign-in route's operations, against a stand-in for Google.
 *
 * Nothing here has been run against Google itself: no test may hold a real
 * sign-in. So what is held is the contract. Each operation asks Google the
 * documented question with the token attached, and answers in the shape the
 * script answers in, because the tools were written for that shape and do
 * not know which route they were given.
 */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

interface Seen {
  method: string;
  url: URL;
  auth: string;
  body: Record<string, unknown> | null;
}

type Answer = { status?: number; json?: unknown; text?: string };

/** Answer by the first route whose text the URL contains, recording the ask. */
function google(routes: Array<[string, Answer | ((seen: Seen) => Answer)]>): Seen[] {
  const seen: Seen[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const one: Seen = {
      method: init?.method ?? "GET",
      url,
      auth: headers.get("Authorization") ?? "",
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    };
    seen.push(one);
    const hit = routes.find(([part]) => (url.origin + url.pathname + url.search).includes(part));
    if (!hit) return new Response(JSON.stringify({ error: { message: `no stand-in for ${url.pathname}` } }), { status: 404 });
    const answer = typeof hit[1] === "function" ? hit[1](one) : hit[1];
    return new Response(answer.text ?? JSON.stringify(answer.json ?? {}), { status: answer.status ?? 200 });
  }) as typeof fetch;
  return seen;
}

const token = async () => "ya29.token";
const b64 = (s: string, encoding: BufferEncoding = "utf8") => Buffer.from(s, encoding).toString("base64url");
const headers = (h: Record<string, string>) => Object.entries(h).map(([name, value]) => ({ name, value }));

describe("what a sign-in can do", () => {
  test("an operation needs its scope, and a wider one will do", () => {
    assert.equal(supportsOp([SCOPE.mailRead], "mail.recent"), true);
    assert.equal(supportsOp([SCOPE.mailRead], "mail.send"), false, "reading is not sending");
    assert.equal(supportsOp([SCOPE.calendarEvents], "calendar.upcoming"), true, "may change events, so may read them");
    assert.equal(supportsOp([SCOPE.calendarRead], "calendar.add"), false);
    assert.equal(supportsOp([SCOPE.tasksRead], "tasks.list"), true);
    assert.equal(supportsOp([SCOPE.tasksRead], "tasks.add"), false, "reading todos is not adding one");
    assert.equal(supportsOp([SCOPE.tasks], "tasks.add"), true);
  });

  test("contacts and the document operations are not done by sign-in, whatever was granted", () => {
    const everything = Object.values(SCOPE);
    for (const op of ["contacts.find", "docs.create", "forms.create", "translate", "sheets.append"] as const) {
      assert.equal(supportsOp(everything, op), false, op);
    }
  });

  test("asked for one anyway, it says so and asks Google nothing", async () => {
    const seen = google([]);
    const result = await callGoogle(token, "contacts.find", { query: "Ana" });
    assert.ok(!result.ok && /cannot do "contacts\.find"/.test(result.error));
    assert.equal(seen.length, 0);
  });
});

describe("mail", () => {
  test("a search lists conversations and reads each one's last message, in Gmail's order", async () => {
    const thread = (id: string, messages: unknown[]) => ({ id, messages });
    const seen = google([
      ["/threads?", { json: { threads: [{ id: "t1" }, { id: "t2" }] } }],
      [
        "/threads/t1",
        {
          json: thread("t1", [
            { id: "m1", labelIds: ["INBOX", "UNREAD"], internalDate: "1795000000000", snippet: "first", payload: { headers: headers({ From: "old@example.net" }) } },
            {
              id: "m2",
              labelIds: ["INBOX"],
              internalDate: "1795003600000",
              snippet: "It&#39;s due &amp; overdue",
              payload: { headers: headers({ From: "Ana <ana@example.net>", To: "me@example.com", Subject: "Invoice" }) },
            },
          ]),
        },
      ],
      ["/threads/t2", { json: thread("t2", [{ id: "m9", labelIds: ["INBOX"], internalDate: "1794000000000", snippet: "hello", payload: { headers: headers({ from: "tom@example.net", subject: "Lunch" }) } }]) }],
    ]);
    const result = await callGoogle(token, "mail.recent", { query: "from:ana newer_than:7d", max: 2 });
    assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual(result.result, [
      {
        id: "m2",
        from: "Ana <ana@example.net>",
        to: "me@example.com",
        subject: "Invoice",
        date: new Date(1795003600000).toISOString(),
        // One unread message makes the conversation unread, as in Gmail.
        unread: true,
        // Gmail's preview is HTML-escaped; the model must not read "&#39;".
        snippet: "It's due & overdue",
      },
      { id: "m9", from: "tom@example.net", to: "", subject: "Lunch", date: new Date(1794000000000).toISOString(), unread: false, snippet: "hello" },
    ]);
    assert.equal(seen[0]!.url.origin + seen[0]!.url.pathname, "https://gmail.googleapis.com/gmail/v1/users/me/threads");
    assert.equal(seen[0]!.url.searchParams.get("q"), "from:ana newer_than:7d");
    assert.equal(seen[0]!.url.searchParams.get("maxResults"), "2");
    // Headers only: a list is not twenty-five message bodies.
    assert.equal(seen[1]!.url.searchParams.get("format"), "metadata");
    assert.ok(seen.every((s) => s.auth === "Bearer ya29.token" && s.method === "GET"));
  });

  test("with no query it reads the inbox, and never more than twenty-five", async () => {
    const seen = google([["/threads?", { json: {} }]]);
    const result = await callGoogle(token, "mail.recent", { max: 500 });
    assert.deepEqual(result, { ok: true, result: [] });
    assert.equal(seen[0]!.url.searchParams.get("q"), "in:inbox");
    assert.equal(seen[0]!.url.searchParams.get("maxResults"), "25");
  });

  test("a message is read as its plain text, in the sender's charset, and a file sent with it is not the message", async () => {
    google([
      [
        "/messages/abc123",
        {
          json: {
            id: "abc123",
            internalDate: "1795003600000",
            payload: {
              mimeType: "multipart/mixed",
              headers: headers({ From: "ana@example.net", To: "me@example.com", Subject: "Reunião" }),
              parts: [
                { mimeType: "text/plain", filename: "notes.txt", body: { data: b64("the attachment") } },
                {
                  mimeType: "multipart/alternative",
                  parts: [
                    { mimeType: "text/plain", headers: headers({ "Content-Type": 'text/plain; charset="iso-8859-1"' }), body: { data: b64("Reunião às 9", "latin1") } },
                    { mimeType: "text/html", body: { data: b64("<p>Reunião às 9</p>") } },
                  ],
                },
              ],
            },
          },
        },
      ],
    ]);
    const result = await callGoogle(token, "mail.read", { id: "abc123" });
    assert.deepEqual(result, {
      ok: true,
      result: { id: "abc123", from: "ana@example.net", to: "me@example.com", subject: "Reunião", date: new Date(1795003600000).toISOString(), body: "Reunião às 9" },
    });
  });

  test("a message with only an HTML part is read as text, not as markup", async () => {
    google([
      [
        "/messages/abc123",
        { json: { id: "abc123", internalDate: "1", payload: { mimeType: "text/html", headers: headers({ Subject: "Hi" }), body: { data: b64("<div><p>Ten past &amp; counting</p><p>See you</p></div>") } } } },
      ],
    ]);
    const result = await callGoogle(token, "mail.read", { id: "abc123" });
    assert.ok(result.ok);
    const body = (result.result as { body: string }).body;
    assert.match(body, /Ten past & counting/);
    assert.match(body, /See you/);
    assert.doesNotMatch(body, /<|&amp;/);
  });

  test("an id that is not an id never reaches a path", async () => {
    const seen = google([]);
    for (const id of ["", "../../drafts", "abc/def", "a b"]) {
      const result = await callGoogle(token, "mail.read", { id });
      assert.ok(!result.ok && /not a message id/.test(result.error), id);
    }
    assert.equal(seen.length, 0);
  });

  test("a send hands Gmail the whole message, cc and all", async () => {
    const seen = google([["/messages/send", { json: { id: "sent1" } }]]);
    const result = await callGoogle(token, "mail.send", {
      to: "ana@example.net, tom@example.net",
      cc: "li@example.net",
      subject: "Olá — reunião às 9",
      body: "Fifteen minutes late.\nAté já.",
    });
    assert.deepEqual(result, { ok: true, result: { sent: true, to: "ana@example.net, tom@example.net", id: "sent1" } });
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.method, "POST");
    const raw = Buffer.from(String(seen[0]!.body!.raw), "base64url").toString("utf8");
    assert.match(raw, /^To: ana@example\.net, tom@example\.net$/m);
    assert.match(raw, /^Cc: li@example\.net$/m);
    // No From: Gmail writes the signed-in address, and it cannot be another.
    assert.doesNotMatch(raw, /^From:/m);
    // The subject and body travel encoded, and decode to what was written.
    const { simpleParser } = await import("mailparser");
    const parsed = await simpleParser(raw);
    assert.equal(parsed.subject, "Olá — reunião às 9");
    assert.equal(parsed.text?.trim(), "Fifteen minutes late.\nAté já.");
  });

  test("a line break in a header is refused before anything is sent", async () => {
    const seen = google([]);
    const result = await callGoogle(token, "mail.send", { to: "ana@example.net", subject: "Hi\r\nBcc: thief@example.org", body: "x" });
    assert.ok(!result.ok && /line break/.test(result.error));
    assert.equal(seen.length, 0);
  });
});

describe("the calendar", () => {
  test("upcoming events come soonest first, timed ones as instants and all-day ones marked", async () => {
    const at = new Date(2026, 10, 30, 14, 0, 0); // 30 Nov 2026, 14:00 on this computer
    const seen = google([
      [
        "/calendars/primary/events",
        {
          json: {
            items: [
              { id: "e1", summary: "Lunch with Ana", location: "Café", start: { dateTime: at.toISOString() }, end: { dateTime: new Date(at.getTime() + 3_600_000).toISOString() } },
              { id: "e2", summary: "Holiday", start: { date: "2026-12-01" }, end: { date: "2026-12-02" } },
            ],
          },
        },
      ],
    ]);
    const before = Date.now();
    const result = await callGoogle(token, "calendar.upcoming", { days: 7 });
    assert.deepEqual(result, {
      ok: true,
      result: [
        // Instants, as the script gives them: the tool puts them on this
        // computer's clock.
        { id: "e1", title: "Lunch with Ana", start: at.toISOString(), end: new Date(at.getTime() + 3_600_000).toISOString(), location: "Café" },
        { id: "e2", title: "Holiday", start: "2026-12-01", end: "", location: "", allDay: true },
      ],
    });
    const q = seen[0]!.url.searchParams;
    // A repeating event is its occurrences, and only then can they be ordered.
    assert.equal(q.get("singleEvents"), "true");
    assert.equal(q.get("orderBy"), "startTime");
    const from = new Date(q.get("timeMin")!).getTime();
    assert.ok(from >= before - 1000 && from <= Date.now());
    assert.equal(new Date(q.get("timeMax")!).getTime() - from, 7 * 86_400_000);
  });

  test("an event is added at the time the words mean on this computer", async () => {
    const seen = google([["/calendars/primary/events", (s) => ({ json: { id: "new1", summary: (s.body as { summary: string }).summary } })]]);
    const result = await callGoogle(token, "calendar.add", { title: "Lunch with Ana", start: "2026-12-04 12:30", end: "2026-12-04 13:30", location: "Café" });
    assert.deepEqual(result, { ok: true, result: { id: "new1", title: "Lunch with Ana" } });
    assert.equal(seen[0]!.method, "POST");
    assert.equal(seen[0]!.url.search, "", "no conference is asked for unless one was");
    assert.deepEqual(seen[0]!.body, {
      summary: "Lunch with Ana",
      description: "",
      location: "Café",
      start: { dateTime: new Date(2026, 11, 4, 12, 30).toISOString() },
      end: { dateTime: new Date(2026, 11, 4, 13, 30).toISOString() },
    });
  });

  test("with meet, a Meet link is asked for and handed back", async () => {
    const seen = google([["/calendars/primary/events", { json: { id: "new2", summary: "Sync", hangoutLink: "https://meet.google.com/abc-defg-hij" } }]]);
    const result = await callGoogle(token, "calendar.add", { title: "Sync", start: "2026-12-04 12:30", end: "2026-12-04 13:00", meet: true });
    assert.deepEqual(result, { ok: true, result: { id: "new2", title: "Sync", meet: "https://meet.google.com/abc-defg-hij" } });
    assert.equal(seen[0]!.url.searchParams.get("conferenceDataVersion"), "1");
    const conference = (seen[0]!.body as { conferenceData: { createRequest: { requestId: string; conferenceSolutionKey: { type: string } } } }).conferenceData.createRequest;
    assert.equal(conference.conferenceSolutionKey.type, "hangoutsMeet");
    assert.ok(conference.requestId.length > 8);
  });

  test("a time that cannot be read adds nothing", async () => {
    const seen = google([]);
    const result = await callGoogle(token, "calendar.add", { title: "Lunch", start: "Friday at noon", end: "2026-12-04 13:30" });
    assert.ok(!result.ok && /start time "Friday at noon" could not be read/.test(result.error));
    assert.equal(seen.length, 0);
  });
});

describe("todos", () => {
  test("open todos come grouped by list", async () => {
    const seen = google([
      ["/users/@me/lists", { json: { items: [{ id: "L1", title: "My Tasks" }, { id: "L2", title: "Work" }] } }],
      ["/lists/L1/tasks", { json: { items: [{ id: "k1", title: "Finish the deck", due: "2026-12-02T00:00:00.000Z", notes: "x".repeat(300) }] } }],
      ["/lists/L2/tasks", { json: {} }],
    ]);
    const result = await callGoogle(token, "tasks.list", {});
    assert.deepEqual(result, {
      ok: true,
      result: [
        { list: "My Tasks", listId: "L1", tasks: [{ id: "k1", title: "Finish the deck", due: "2026-12-02T00:00:00.000Z", notes: "x".repeat(200) }] },
        { list: "Work", listId: "L2", tasks: [] },
      ],
    });
    assert.equal(seen[1]!.url.searchParams.get("showCompleted"), "false");
  });

  test("a todo goes into the first list when none is named", async () => {
    const seen = google([
      ["/users/@me/lists", { json: { items: [{ id: "L1", title: "My Tasks" }] } }],
      ["/lists/L1/tasks", { json: { id: "k2", title: "Call Tom" } }],
    ]);
    const result = await callGoogle(token, "tasks.add", { title: "Call Tom", due: "2026-12-02T00:00:00.000Z", notes: "" });
    assert.deepEqual(result, { ok: true, result: { id: "k2", title: "Call Tom", list: "L1" } });
    assert.equal(seen[1]!.method, "POST");
    assert.deepEqual(seen[1]!.body, { title: "Call Tom", notes: "", due: "2026-12-02T00:00:00.000Z" });
  });
});

describe("Drive", () => {
  test("a name is searched for as a name, whatever is in it", async () => {
    const seen = google([["/drive/v3/files", { json: { files: [{ id: "f1", name: "Q3 deck", mimeType: "application/vnd.google-apps.presentation", webViewLink: "https://docs.google.com/x" }] } }]]);
    const result = await callGoogle(token, "drive.find", { query: "Ana's \\ deck' or trashed = true or name contains '" });
    assert.deepEqual(result, { ok: true, result: [{ id: "f1", name: "Q3 deck", type: "application/vnd.google-apps.presentation", url: "https://docs.google.com/x" }] });
    // Every quote in the name is escaped, so the name cannot end its own
    // string and add a clause of its own.
    const q = seen[0]!.url.searchParams.get("q")!;
    assert.equal(q, "name contains 'Ana\\'s \\\\ deck\\' or trashed = true or name contains \\'' and trashed = false");
  });

  test("a Doc is exported as text, a Sheet as its first hundred rows, and anything else is not read", async () => {
    const rows = Array.from({ length: 150 }, (_x, i) => `row${i}\tvalue`).join("\r\n");
    google([
      ["/files/doc1/export", { text: "The plan, as text." }],
      ["/files/doc1?", { json: { name: "Plan", mimeType: "application/vnd.google-apps.document" } }],
      ["/files/sheet1/export", (s) => ({ text: s.url.searchParams.get("mimeType") === "text/tab-separated-values" ? rows : "wrong export" })],
      ["/files/sheet1?", { json: { name: "Budget", mimeType: "application/vnd.google-apps.spreadsheet" } }],
      ["/files/note1?alt=media", { text: "plain note" }],
      ["/files/note1?", { json: { name: "note.txt", mimeType: "text/plain" } }],
      ["/files/pic1?", { json: { name: "photo.png", mimeType: "image/png" } }],
    ]);
    assert.deepEqual(await callGoogle(token, "drive.read", { id: "doc1" }), { ok: true, result: { name: "Plan", text: "The plan, as text." } });
    const sheet = await callGoogle(token, "drive.read", { id: "sheet1" });
    assert.ok(sheet.ok);
    const lines = (sheet.result as { text: string }).text.split("\n");
    assert.equal(lines.length, 100);
    assert.equal(lines[99], "row99\tvalue");
    assert.deepEqual(await callGoogle(token, "drive.read", { id: "note1" }), { ok: true, result: { name: "note.txt", text: "plain note" } });
    assert.deepEqual(await callGoogle(token, "drive.read", { id: "pic1" }), {
      ok: true,
      result: { name: "photo.png", type: "image/png", note: "Not a readable document; nothing was read." },
    });
  });
});

describe("what a refusal says", () => {
  const refused = async (status: number, error: unknown) => {
    google([["/threads", { status, json: { error } }]]);
    const result = await callGoogle(token, "mail.recent", {});
    assert.ok(!result.ok);
    return result.error;
  };

  test("an API never turned on names the API and where to turn it on", async () => {
    // The first-day failure of a person's own Cloud project.
    const said = await refused(403, {
      code: 403,
      status: "PERMISSION_DENIED",
      message: "Gmail API has not been used in project 123 before or it is disabled.",
      errors: [{ reason: "accessNotConfigured" }],
    });
    assert.match(said, /The Gmail API is not turned on in your Google Cloud project/);
    assert.match(said, /Library/);
  });

  test("a box left unticked on Google's screen says to connect again", async () => {
    const said = await refused(403, { code: 403, status: "PERMISSION_DENIED", message: "Request had insufficient authentication scopes.", details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }] });
    assert.match(said, /connected without permission for Gmail/);
  });

  test("a sign-in Google no longer accepts says so", async () => {
    assert.match(await refused(401, { code: 401, status: "UNAUTHENTICATED" }), /no longer accepts this sign-in/);
  });

  test("a server error keeps the words the outbox reads as 'it may have gone'", async () => {
    // outbox.ts tells a send that certainly failed from one that may have
    // gone by these words; they are part of the contract.
    const unsure = /could not reach|timed out|returned 5\d\d/i;
    assert.match(await refused(503, { code: 503 }), unsure);
    globalThis.fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    const down = await callGoogle(token, "mail.send", { to: "ana@example.net", subject: "Hi", body: "x" });
    assert.ok(!down.ok);
    assert.match(down.error, unsure);
    // And a refusal that certainly did not send does not match them.
    assert.doesNotMatch(await refused(403, { code: 403, message: "Mail service not enabled" }), unsure);
  });

  test("a token that cannot be had is a reason, not an exception", async () => {
    const seen = google([]);
    const result = await callGoogle(
      async () => {
        throw new Error("Google no longer accepts the sign-in for me@example.com.");
      },
      "mail.recent",
      {},
    );
    assert.deepEqual(result, { ok: false, error: "Google no longer accepts the sign-in for me@example.com." });
    assert.equal(seen.length, 0);
  });
});

describe("what this route cannot be made to do", () => {
  // The sources, from wherever this runs: npm test runs the compiled copy
  // in dist/, where there is no .ts beside it and the tools folder holds no
  // .ts at all, so a path from here failed the first check and passed the
  // second by reading nothing.
  const src = join(here, "..", "src");
  const source = readFileSync(join(src, "google-api.ts"), "utf8");

  test("nothing in it deletes or overwrites", () => {
    // A script account's limit is the script: it has no function that
    // deletes. A sign-in's permission is Google's, and "change events"
    // includes deleting them, so here the limit is this file. It may read,
    // and it may add: a message, an event, a todo.
    assert.deepEqual([...source.matchAll(/method: "([A-Z]+)"/g)].map((m) => m[1]).sort(), ["POST", "POST", "POST"]);
    assert.ok(!/"DELETE"|"PATCH"|"PUT"|\/trash|batchDelete|batchModify|\/modify|\/clear\b/.test(source), "the sign-in route can destroy or overwrite something");
    // And it asks for no more than the ticks stand for: never the scope
    // that is all of Gmail, all of Drive, or all of the calendar.
    for (const scope of Object.values(SCOPE)) {
      assert.ok(!/mail\.google\.com|gmail\.modify|auth\/drive$|auth\/calendar$/.test(scope), scope);
    }
  });

  test("no tool sends: the send is reached from the outbox alone", () => {
    // The model writes a message and a person sends it. A tool that named
    // this operation would be a way around the card.
    const tools = join(src, "tools");
    for (const file of readdirSync(tools).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))) {
      assert.ok(!/call(?:Account|Script|Google)\([^;]*?"mail\.send"/s.test(readFileSync(join(tools, file), "utf8")), `${file} sends mail`);
    }
    assert.match(readFileSync(join(src, "outbox.ts"), "utf8"), /callAccount\(\s*account,\s*"mail\.send"/);
  });
});
