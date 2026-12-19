import { test, describe, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "enio-signin-"));
process.env.ENIO_DATA_DIR = join(scratch, "data");
process.env.ENIO_WORKSPACE = join(scratch, "ws");
process.env.ENIO_BUILTIN_SKILLS = join(scratch, "skills");
process.env.ENIO_MACHINE_STATE_DIR = join(scratch, "machine");
process.env.ENIO_MCP_CONFIG = join(scratch, "no-mcp.json");
process.env.ENIO_EMAIL_SEND = "1";
process.env.ENIO_EMAIL_ALLOWED_TO = "@example.net";
// The signed-in account is the only way to mail, as after the walkthrough.
delete process.env.ENIO_IMAP_HOST;
delete process.env.ENIO_SMTP_HOST;
delete process.env.ENIO_GOOGLE_CLIENT_ID;
delete process.env.ENIO_GOOGLE_CLIENT_SECRET;
mkdirSync(process.env.ENIO_DATA_DIR, { recursive: true });
mkdirSync(process.env.ENIO_WORKSPACE!, { recursive: true });

const AUTH = "https://www.googleapis.com/auth/";
const ALL_SCOPES = ["gmail.readonly", "gmail.send", "calendar.readonly", "calendar.events", "tasks.readonly", "tasks", "drive.readonly"].map((s) => AUTH + s);
const FILE = join(process.env.ENIO_DATA_DIR, "accounts.json");

/** One account, connected by Google sign-in. No script anywhere. */
function signedIn(over: Record<string, unknown> = {}) {
  writeFileSync(
    FILE,
    JSON.stringify({
      client: { id: "1234.apps.googleusercontent.com", secret: "GOCSPX-clientsecret" },
      accounts: [
        {
          id: "9f1c2d3e4a5b6c7d",
          provider: "google",
          email: "me@example.com",
          owner: "user",
          label: "personal",
          grants: ["mail.read", "mail.send", "calendar.read", "calendar.write", "drive.read"],
          scopes: ALL_SCOPES,
          addedAt: 1,
          refreshToken: "1//refresh",
          accessToken: "ya29.live",
          expiresAt: Date.now() + 3_600_000,
          ...over,
        },
      ],
    }),
  );
}
// Before the tools load: registration is decided at load time.
signedIn();

const accounts = await import("./accounts.js");
const { mailTools, refreshMailTools } = await import("./tools/mail.js");
const { emailTools, refreshEmailTools } = await import("./tools/email.js");
const { googleTools, refreshGoogleTools } = await import("./tools/google.js");
const outbox = await import("./outbox.js");
const { closeDb } = await import("./memory/db.js");

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
after(() => {
  closeDb();
  rmSync(scratch, { recursive: true, force: true });
});

interface Seen {
  url: URL;
  method: string;
  auth: string;
  body: string;
}

/** Stand in for Google. The loopback listener of a sign-in is let through. */
function google(routes: Array<[string, unknown | ((seen: Seen) => unknown)]>): Seen[] {
  const seen: Seen[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === "127.0.0.1") return realFetch(input as string, init);
    const one: Seen = { url, method: init?.method ?? "GET", auth: new Headers(init?.headers).get("Authorization") ?? "", body: String(init?.body ?? "") };
    seen.push(one);
    const hit = routes.find(([part]) => (url.origin + url.pathname + url.search).includes(part));
    if (!hit) return new Response(JSON.stringify({ error: { message: `no stand-in for ${url}` } }), { status: 404 });
    const answer = typeof hit[1] === "function" ? (hit[1] as (s: Seen) => unknown)(one) : hit[1];
    return answer instanceof Response ? answer : new Response(JSON.stringify(answer), { status: 200 });
  }) as typeof fetch;
  return seen;
}

const text = (out: unknown): string => (typeof out === "string" ? out : (out as { text: string }).text);
const tool = (list: Array<{ name: string }>, name: string) => {
  const found = list.find((t) => t.name === name) as { run(args: Record<string, unknown>): Promise<unknown> } | undefined;
  assert.ok(found, `${name} is registered`);
  return found;
};

/**
 * An account connected by Google sign-in, used.
 *
 * For months this route ended at the sign-in. The account was saved, the
 * panel showed a green dot, and every selector asked for a script account,
 * so no tool could be given one. These hold the other half: the same tools,
 * the same replies, with nothing but a sign-in connected.
 */
describe("a signed-in account is an account", () => {
  test("the tools it can serve are registered, and the one it cannot is withheld", () => {
    assert.deepEqual(googleTools.map((t) => t.name).sort(), ["add_event", "add_todo", "list_todos", "read_calendar", "read_drive", "search_drive"]);
    // Contacts need a permission no tick stands for. Offered, the tool
    // could only fail; and a dead-end tool costs the model its attention.
    assert.ok(!googleTools.some((t) => t.name === "find_contact"));
    assert.deepEqual(mailTools.map((t) => t.name).sort(), ["read_email", "search_email"]);
    assert.deepEqual(emailTools.map((t) => t.name), ["send_email"]);
    assert.equal(accounts.anyMailReadAccount(), true);
    assert.equal(accounts.canReadMailOf("user"), true);
  });

  test("a mail search is answered by Gmail, with the account's token and no script", async () => {
    const seen = google([
      ["/threads?", { threads: [{ id: "t1" }] }],
      [
        "/threads/t1",
        {
          messages: [
            {
              id: "18c2f0aa11",
              labelIds: ["INBOX", "UNREAD"],
              // Three in the afternoon here, wherever here is.
              internalDate: String(new Date(2026, 10, 28, 15, 0).getTime()),
              snippet: "The invoice for November is attached",
              payload: { headers: [{ name: "From", value: "Ana <ana@example.net>" }, { name: "Subject", value: "Invoice" }] },
            },
          ],
        },
      ],
    ]);
    const out = await tool(mailTools, "search_email").run({ query: "invoice", days: 7 });
    assert.match(text(out), /\[18c2f0aa11\] 2026-11-28 {2}Ana <ana@example\.net>\n {6}Invoice\n {6}The invoice for November is attached/);
    assert.match(text(out), /mail\.google\.com/);
    assert.match((out as { notice: string }).notice, /^Searched your account personal \(me@example\.com\)/);
    assert.equal(seen[0]!.url.searchParams.get("q"), "invoice newer_than:7d");
    assert.ok(seen.every((s) => s.url.hostname === "gmail.googleapis.com" && s.auth === "Bearer ya29.live"));
  });

  test("the calendar is read with this computer's times, and a day with no time says so", async () => {
    const at = new Date();
    at.setDate(at.getDate() + 1);
    at.setHours(14, 0, 0, 0);
    const day = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
    google([
      [
        "/calendars/primary/events",
        {
          items: [
            { id: "e1", summary: "Lunch with Ana", location: "Café", start: { dateTime: at.toISOString() }, end: { dateTime: new Date(at.getTime() + 3_600_000).toISOString() } },
            { id: "e2", summary: "Holiday", start: { date: day }, end: { date: day } },
          ],
        },
      ],
    ]);
    const out = text(await tool(googleTools, "read_calendar").run({ days: 3 }));
    assert.match(out, /^2 event\(s\) on the calendar of /);
    const [, timed, allDay] = out.split("\n");
    assert.match(timed!, / 14:00–15:00 {2}Lunch with Ana — Café$/);
    assert.match(allDay!, / \(all day\) {2}Holiday$/);
    // The weekday is beside the date on both, as on the script route.
    assert.equal(timed!.split(" 14:00")[0], allDay!.split(" (all day)")[0]);
  });

  test("an expired token is renewed before the call, and the new one is kept", async () => {
    signedIn({ accessToken: "ya29.stale", expiresAt: Date.now() - 1000 });
    const seen = google([
      ["oauth2.googleapis.com/token", { access_token: "ya29.fresh", expires_in: 3600 }],
      ["/users/@me/lists", { items: [{ id: "L1", title: "My Tasks" }] }],
      ["/lists/L1/tasks", { items: [{ id: "k1", title: "Finish the deck" }] }],
    ]);
    const out = text(await tool(googleTools, "list_todos").run({}));
    assert.match(out, /My Tasks:\n {2}• Finish the deck/);
    assert.equal(seen[0]!.url.hostname, "oauth2.googleapis.com");
    assert.match(seen[0]!.body, /grant_type=refresh_token/);
    assert.ok(seen.slice(1).every((s) => s.auth === "Bearer ya29.fresh"));
    assert.equal(JSON.parse(readFileSync(FILE, "utf8")).accounts[0].accessToken, "ya29.fresh");
    // And the token is nowhere a client or a tool can read it.
    assert.ok(!JSON.stringify(accounts.listAccounts()).includes("ya29"));
    assert.ok(!JSON.stringify(accounts.connectedAccountWith("calendar.read")).includes("ya29"));
  });

  test("a sign-in that lapsed says how to mend it, in the tool's reply", async () => {
    signedIn({ accessToken: undefined, expiresAt: undefined });
    google([["oauth2.googleapis.com/token", new Response(JSON.stringify({ error: "invalid_grant", error_description: "Token has been expired or revoked." }), { status: 400 })]]);
    const out = text(await tool(googleTools, "read_calendar").run({}));
    assert.match(out, /^Could not read the calendar: Google no longer accepts the sign-in for me@example\.com\. Connect it again in Connections\./);
    // The reason nobody finds alone: an app left in Testing.
    assert.match(out, /Testing.*seven days/);
    signedIn();
  });

  test("a sign-in from before the permissions were recorded does what its ticks say and no more", () => {
    // No scope list: read as the grants' own scopes, so todos, which ride
    // on a permission the old sign-in never asked for, are withheld.
    signedIn({ scopes: undefined });
    assert.deepEqual(refreshGoogleTools().map((t) => t.name).sort(), ["add_event", "read_calendar", "read_drive", "search_drive"]);
    signedIn({ grants: ["calendar.read"], scopes: [AUTH + "calendar.readonly", AUTH + "tasks.readonly"] });
    assert.deepEqual(refreshGoogleTools().map((t) => t.name).sort(), ["list_todos", "read_calendar"]);
    assert.equal(accounts.connectedMailAccount("read"), null, "a calendar-only sign-in is not a mailbox");
    signedIn();
    refreshGoogleTools();
  });

  test("the mail tools follow the accounts at each registry build, not only at start", () => {
    // They were constants set when their modules loaded, so the first
    // account connected while Enio ran left the mail agent with nothing
    // until a restart, and one removed left tools that could only fail.
    signedIn({ grants: ["calendar.read"], scopes: [AUTH + "calendar.readonly"] });
    assert.deepEqual(refreshMailTools().map((t) => t.name), [], "no account can read mail");
    assert.deepEqual(refreshEmailTools().map((t) => t.name), [], "and none can send");
    signedIn();
    assert.deepEqual(refreshMailTools().map((t) => t.name).sort(), ["read_email", "search_email"]);
    assert.deepEqual(refreshEmailTools().map((t) => t.name), ["send_email"]);
    // The same array each time: the registry and these tests hold it.
    assert.equal(refreshMailTools(), mailTools);
    assert.equal(refreshEmailTools(), emailTools);
  });
});

describe("a message sent from a signed-in account", () => {
  test("reaches its cc, and the draft never says it will not", async () => {
    const written = outbox.writeDraft({ to: "ana@example.net", cc: "tom@example.net", subject: "Running late", body: "Fifteen minutes late." });
    assert.ok(written.ok);
    const draft = written.draft;
    assert.equal(draft.accountId, "9f1c2d3e4a5b6c7d");
    assert.equal(draft.from, "me@example.com");
    // The script's send has no cc and says so on the card. This one has.
    assert.equal(outbox.ccNote(draft), "");
    const seen = google([["/messages/send", { id: "sent1" }]]);
    const sent = await outbox.sendDraft(draft.id, draft.revision);
    assert.ok(sent.ok, JSON.stringify(sent));
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.auth, "Bearer ya29.live");
    const raw = Buffer.from(JSON.parse(seen[0]!.body).raw, "base64url").toString("utf8");
    assert.match(raw, /^To: ana@example\.net$/m);
    assert.match(raw, /^Cc: tom@example\.net$/m);
    assert.match(raw, /Fifteen minutes late\./);
    assert.doesNotMatch(raw, /cc requested/, "the script's stand-in line is not added when the cc is real");
    // Both forms of the one body: the text, and that text drawn.
    assert.match(raw, /^Content-Type: multipart\/alternative;/m);
    assert.match(raw, /^Content-Type: text\/plain/m);
    assert.match(raw, /^Content-Type: text\/html/m);
    // A sign-in sends what it is handed, so nothing is said of plain text.
    assert.equal(outbox.getDraft(draft.id)!.result, "Sent to ana@example.net, cc tom@example.net, from me@example.com.");
  });

  test("a failure Google is sure of leaves the message waiting, with the reason", async () => {
    const written = outbox.writeDraft({ to: "ana@example.net", subject: "Hello", body: "Hi." });
    assert.ok(written.ok);
    google([["/messages/send", new Response(JSON.stringify({ error: { code: 403, message: "Gmail API has not been used in project 1 before or it is disabled.", errors: [{ reason: "accessNotConfigured" }] } }), { status: 403 })]]);
    const sent = await outbox.sendDraft(written.draft.id, written.draft.revision);
    assert.ok(!sent.ok);
    assert.match(sent.message, /^Could not send: The Gmail API is not turned on in your Google Cloud project/);
    // Not "it may or may not have gone": Google refused it outright.
    assert.doesNotMatch(sent.message, /may or may not/);
    assert.equal(outbox.getDraft(written.draft.id)!.status, "pending");
  });
});

describe("signing in", () => {
  /** What Google is asked for, read off the address the person is sent to. */
  function asked(grants: string[]): string[] {
    const pending = accounts.beginConsent(grants as never);
    // Cancelled, always: the flow holds a listener open.
    pending.cancel();
    return new URL(pending.url).searchParams.get("scope")!.split(" ");
  }

  /** The redirect's second half: the code is exchanged and the account saved. */
  async function signIn(grants: string[], who: { owner?: "agent" | "user"; label?: string }, granted: string[] | null, email: string) {
    const idToken = `h.${Buffer.from(JSON.stringify({ email })).toString("base64url")}.s`;
    const seen = google([
      [
        "oauth2.googleapis.com/token",
        { access_token: "ya29.new", refresh_token: "1//new", expires_in: 3600, id_token: idToken, ...(granted ? { scope: ["openid", "https://www.googleapis.com/auth/userinfo.email", ...granted].join(" ") } : {}) },
      ],
    ]);
    const client = { id: "1234.apps.googleusercontent.com", secret: "GOCSPX-clientsecret" };
    const account = await accounts.exchange("4/code", "verifier", client, "http://127.0.0.1:1/oauth", grants as never, who);
    assert.match(seen[0]!.body, /grant_type=authorization_code/);
    return { account };
  }

  test("a calendar tick also asks for todos, and a mail tick asks for mail alone", async () => {
    assert.deepEqual(asked(["mail.read"]), ["openid", "email", AUTH + "gmail.readonly"]);
    assert.deepEqual(asked(["calendar.read", "calendar.write"]), [
      "openid",
      "email",
      AUTH + "calendar.readonly",
      AUTH + "tasks.readonly",
      AUTH + "calendar.events",
      AUTH + "tasks",
    ]);
    // A reply from Google with no list of what it granted is read as all of
    // what was asked, the calendar tick's todos included.
    const { account } = await signIn(["calendar.read"], {}, null, "solo@example.com");
    assert.deepEqual(account.grants, ["calendar.read"]);
    assert.ok(accounts.connectedAccountById(account.id, null, "tasks.list"));
    assert.equal(accounts.connectedAccountById(account.id, null, "tasks.add"), null, "reading the day is not changing it");
    accounts.removeAccount(account.id);
  });

  test("what is recorded is what Google granted, not what was asked", async () => {
    // Google's screen has a box per permission. Mail was left unticked.
    const { account } = await signIn(
      ["mail.read", "calendar.read", "calendar.write"],
      { owner: "agent", label: "  Enio's  " },
      [AUTH + "calendar.events", AUTH + "tasks"],
      "enio@example.com",
    );
    // Permission to change events is permission to read them.
    assert.deepEqual(account.grants, ["calendar.read", "calendar.write"]);
    // Whose it is came with the request: the door said, so nothing asks.
    assert.equal(account.owner, "agent");
    assert.equal(account.label, "Enio's");
    const stored = JSON.parse(readFileSync(FILE, "utf8")).accounts.find((a: { email: string }) => a.email === "enio@example.com");
    assert.deepEqual(stored.scopes, [AUTH + "calendar.events", AUTH + "tasks"]);
    assert.equal(accounts.connectedAccountById(account.id, "mail.read"), null, "no mailbox was granted");
    assert.ok(accounts.connectedAccountById(account.id, null, "tasks.add"));
    assert.ok(!JSON.stringify(account).includes("1//new"));
    accounts.removeAccount(account.id);
  });

  test("nothing granted is not an account", async () => {
    await assert.rejects(() => signIn(["mail.read"], {}, [], "nobody@example.com").then((r) => r.account), /granted none of what was asked/);
    assert.ok(!accounts.listAccounts().some((a) => a.email === "nobody@example.com"));
  });

  test("signing in again with the same address keeps the account it was", async () => {
    // Its id is what a conversation, the default and an automation's step
    // point at. A new one left each of them on "no longer connected".
    const before = accounts.listAccounts().find((a) => a.email === "me@example.com")!;
    const { account } = await signIn(["mail.read"], {}, [AUTH + "gmail.readonly"], "me@example.com");
    assert.equal(account.id, before.id);
    assert.equal(account.owner, "user");
    assert.equal(account.label, "personal");
    assert.deepEqual(account.grants, ["mail.read"]);
    assert.equal(accounts.listAccounts().filter((a) => a.email === "me@example.com").length, 1);
    signedIn();
  });
});
