/**
 * The Google path for an account connected by sign-in.
 *
 * An account can be connected two ways (accounts.ts): a script the person
 * deployed, or a Google sign-in. For months only the first did anything.
 * The sign-in completed, stored a refresh token, showed a green dot in the
 * panel, and no tool ever used it: every selector asked for a script
 * account. This is the other half: the operations the tools call, answered
 * by Google's own services with the account's token.
 *
 * The contract is the script's. Same operation names (appsscript.ts), same
 * argument names, and the same result shape for each, so a tool does not
 * know which route it was given and nothing the model reads changes with
 * the route. Where the two cannot agree it is said beside the operation.
 *
 * Only what a tool calls is here. An operation with no entry in OP_SCOPES
 * is not supported on a sign-in account, and an account that cannot do an
 * operation is not picked for it (`supportsOp`), so the tool is withheld
 * and not offered to fail.
 *
 * No credential is taken as an argument from a tool: the caller hands in a
 * way to get the token (account-call.ts), and nothing here returns one.
 */
import type { Operation } from "./appsscript.js";
import { markupText } from "./tools/page-text.js";

export type CallResult = { ok: true; result: unknown } | { ok: false; error: string };

const AUTH = "https://www.googleapis.com/auth/";
export const SCOPE = {
  mailRead: `${AUTH}gmail.readonly`,
  mailSend: `${AUTH}gmail.send`,
  calendarRead: `${AUTH}calendar.readonly`,
  calendarEvents: `${AUTH}calendar.events`,
  driveRead: `${AUTH}drive.readonly`,
  driveFile: `${AUTH}drive.file`,
  tasksRead: `${AUTH}tasks.readonly`,
  tasks: `${AUTH}tasks`,
} as const;

/**
 * What each operation needs: any one of the scopes listed.
 *
 * Contacts, documents, forms and translation are absent. Contacts need a
 * scope no tick in the panel stands for; the others are operations of the
 * script that no tool calls yet. Each is a row here when it is wanted.
 */
const OP_SCOPES: Partial<Record<Operation, readonly string[]>> = {
  "mail.recent": [SCOPE.mailRead],
  "mail.read": [SCOPE.mailRead],
  "mail.send": [SCOPE.mailSend],
  "calendar.upcoming": [SCOPE.calendarRead, SCOPE.calendarEvents],
  "calendar.add": [SCOPE.calendarEvents],
  "tasks.list": [SCOPE.tasksRead, SCOPE.tasks],
  "tasks.add": [SCOPE.tasks],
  "drive.find": [SCOPE.driveRead],
  "drive.read": [SCOPE.driveRead],
};

/** Whether a sign-in holding these scopes can do the operation at all. */
export function supportsOp(scopes: readonly string[], op: Operation): boolean {
  const needs = OP_SCOPES[op];
  return needs !== undefined && needs.some((s) => scopes.includes(s));
}

/** One request may not hold a turn: Google answers in a second or not at all. */
const DEFAULT_TIMEOUT_MS = 30_000;

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const CALENDAR = "https://www.googleapis.com/calendar/v3/calendars/primary";
const TASKS = "https://tasks.googleapis.com/tasks/v1";
const DRIVE = "https://www.googleapis.com/drive/v3";

/** A failure with words a person can act on. Thrown inside, returned outside. */
class Refused extends Error {}

interface Ctx {
  token: string;
  timeoutMs: number;
}

type Json = Record<string, unknown>;

/**
 * What a refusal from Google means, in the words that fix it.
 *
 * The two that matter are both 403 and both first-day failures: the API was
 * never enabled in the person's own Cloud project, or the consent screen's
 * box for it was left unticked. "Google returned 403" is true of both and
 * sends someone looking in the wrong place.
 */
function explain(status: number, text: string, service: string): string {
  let message = "";
  let reasons = "";
  try {
    const error = (JSON.parse(text) as { error?: Json }).error ?? {};
    message = String(error.message ?? "");
    const list = [...((error.errors as Json[] | undefined) ?? []), ...((error.details as Json[] | undefined) ?? [])];
    reasons = [String(error.status ?? ""), ...list.map((e) => String(e.reason ?? ""))].join(" ");
  } catch {
    /* Not JSON: the status is all there is. */
  }
  if (status === 401) {
    return "Google no longer accepts this sign-in. Remove the account in Connections and connect it again.";
  }
  if (status === 403 && (/accessNotConfigured|SERVICE_DISABLED/.test(reasons) || /has not been used in project|is disabled/i.test(message))) {
    return (
      `The ${service} API is not turned on in your Google Cloud project. At console.cloud.google.com, ` +
      `open APIs & Services, then Library, enable "${service} API", wait a minute and try again.`
    );
  }
  if (status === 403 && (/insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT/.test(reasons) || /insufficient.*scope/i.test(message))) {
    return `This account was connected without permission for ${service}. Connect it again in Connections and leave that box ticked on Google's screen.`;
  }
  if (status === 429 || /rateLimitExceeded|userRateLimitExceeded|RESOURCE_EXHAUSTED/.test(reasons)) {
    return "Google is limiting requests right now. Try again in a minute.";
  }
  if (status === 404) return "Google found nothing with that id in this account.";
  if (status >= 500) return `Google returned ${status}.`;
  return `Google refused the request (${status})${message ? `: ${message.slice(0, 200)}` : "."}`;
}

async function send(ctx: Ctx, service: string, url: string, init: { method?: string; json?: unknown } = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${ctx.token}`,
        ...(init.json !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
      signal: AbortSignal.timeout(ctx.timeoutMs),
    });
  } catch (err) {
    // The words outbox.ts reads to say a send may or may not have gone.
    throw new Refused(`Could not reach Google: ${(err as Error).message}`);
  }
  if (!res.ok) throw new Refused(explain(res.status, await res.text().catch(() => ""), service));
  return res;
}

async function json(ctx: Ctx, service: string, url: string, init: { method?: string; json?: unknown } = {}): Promise<Json> {
  const res = await send(ctx, service, url, init);
  try {
    return (await res.json()) as Json;
  } catch {
    throw new Refused("Google returned something that was not JSON.");
  }
}

const query = (params: Record<string, string | number | boolean | string[]>): string => {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const v of Array.isArray(value) ? value : [value]) q.append(key, String(v));
  }
  return q.toString();
};

/** An id the model handed back goes into a path: only what an id is made of. */
function idOf(value: unknown, what: string): string {
  const id = String(value ?? "").trim();
  if (!/^[A-Za-z0-9_-]{4,200}$/.test(id)) throw new Refused(`That is not ${what} id.`);
  return id;
}

async function inBatches<T, R>(items: T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(run))));
  return out;
}

/* ------------------------------------------------------------------ mail */

interface Part {
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name?: string; value?: string }>;
  body?: { data?: string };
  parts?: Part[];
}

const header = (part: Part | undefined, name: string): string =>
  part?.headers?.find((h) => String(h.name).toLowerCase() === name.toLowerCase())?.value ?? "";

/** Gmail's preview line is HTML-escaped text. */
function unescaped(s: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return s
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&([a-z]+);/gi, (m, name: string) => named[name.toLowerCase()] ?? m);
}

/** The first part of a type that is the message itself, not a file sent with it. */
function findPart(part: Part | undefined, type: string): Part | null {
  if (!part) return null;
  if (part.mimeType === type && !part.filename && part.body?.data) return part;
  for (const child of part.parts ?? []) {
    const found = findPart(child, type);
    if (found) return found;
  }
  return null;
}

/** The bytes are in the sender's charset, not always UTF-8. */
function partText(part: Part): string {
  const bytes = Buffer.from(part.body?.data ?? "", "base64url");
  const charset = /charset="?([^";\s]+)/i.exec(header(part, "Content-Type"))?.[1] ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return bytes.toString("utf8");
  }
}

/** What the script's getPlainBody() gives: the plain part, or the HTML one read as text. */
function plainBody(payload: Part | undefined): string {
  const plain = findPart(payload, "text/plain");
  if (plain) return partText(plain);
  const html = findPart(payload, "text/html");
  return html ? unescaped(markupText(partText(html), { dropChrome: true })) : "";
}

const isoOf = (internalDate: unknown): string => {
  const at = new Date(Number(internalDate));
  return Number.isNaN(at.getTime()) ? "" : at.toISOString();
};

/**
 * One row per conversation, read off its last message, as the script does.
 *
 * The preview is Gmail's own line for the message (about 200 characters)
 * where the script cuts the plain body at 300: fetching every body in full
 * to match it would be twenty-five downloads for a list.
 */
async function mailRecent(ctx: Ctx, a: Json): Promise<unknown> {
  const max = Math.min(25, Math.max(1, Number(a.max) || 10));
  const list = await json(ctx, "Gmail", `${GMAIL}/threads?${query({ q: String(a.query || "in:inbox"), maxResults: max })}`);
  const ids = ((list.threads as Array<{ id?: string }> | undefined) ?? []).map((t) => String(t.id ?? "")).filter(Boolean).slice(0, max);
  const threads = await inBatches(ids, 5, (id) =>
    json(ctx, "Gmail", `${GMAIL}/threads/${encodeURIComponent(id)}?${query({ format: "metadata", metadataHeaders: ["From", "To", "Subject"] })}`),
  );
  return threads.flatMap((thread) => {
    const messages = (thread.messages as Array<Json & { payload?: Part; labelIds?: string[] }> | undefined) ?? [];
    const last = messages[messages.length - 1];
    if (!last) return [];
    return [
      {
        id: String(last.id ?? ""),
        from: header(last.payload, "From"),
        to: header(last.payload, "To"),
        subject: header(last.payload, "Subject"),
        date: isoOf(last.internalDate),
        unread: messages.some((m) => (m.labelIds ?? []).includes("UNREAD")),
        snippet: unescaped(String(last.snippet ?? "")),
      },
    ];
  });
}

async function mailRead(ctx: Ctx, a: Json): Promise<unknown> {
  const id = idOf(a.id, "a message");
  const m = (await json(ctx, "Gmail", `${GMAIL}/messages/${id}?format=full`)) as Json & { payload?: Part };
  return {
    id: String(m.id ?? id),
    from: header(m.payload, "From"),
    to: header(m.payload, "To"),
    subject: header(m.payload, "Subject"),
    date: isoOf(m.internalDate),
    body: plainBody(m.payload).slice(0, 20_000),
  };
}

/**
 * Send one message. Reached only from the outbox's sendDraft, like the
 * script's send: this module is not a tool and no tool names this operation.
 *
 * Unlike the script, a cc is delivered: the message is written whole and
 * Gmail sends what it is given. The outbox says which route can.
 */
async function mailSend(ctx: Ctx, a: Json): Promise<unknown> {
  const to = String(a.to ?? "").trim();
  const cc = String(a.cc ?? "").trim();
  const subject = String(a.subject ?? "");
  if (!to || !subject) throw new Refused("to and subject are required");
  // A line break in a header is a second header. The outbox has already
  // checked each address; this is the last place it could matter.
  if (/[\r\n]/.test(to + cc + subject)) throw new Refused("An address or the subject has a line break in it. Nothing was sent.");
  // Built, not sent: the stream transport writes the message to a buffer,
  // with the subject and body encoded the way mail requires.
  const nodemailer = await import("nodemailer");
  const built = await nodemailer.createTransport({ streamTransport: true, buffer: true }).sendMail({
    to,
    ...(cc ? { cc } : {}),
    subject,
    text: String(a.body ?? ""),
  });
  const raw = (built as unknown as { message: Buffer }).message.toString("base64url");
  const sent = await json(ctx, "Gmail", `${GMAIL}/messages/send`, { method: "POST", json: { raw } });
  return { sent: true, to, id: String(sent.id ?? "") };
}

/* -------------------------------------------------------------- calendar */

const pad = (n: number) => String(n).padStart(2, "0");
/** A moment as this computer's clock shows it, in the shape the tool cuts. */
const localStamp = (at: Date): string =>
  `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}:00`;

/**
 * Events from now, soonest first.
 *
 * The times are this computer's, not UTC. The script answers with
 * toISOString(), which is UTC, and the tool prints the first sixteen
 * characters, so on that route an event at 14:00 in São Paulo reads 17:00.
 * That is not copied here. An event with no time is marked allDay and
 * carries its date alone.
 */
async function calendarUpcoming(ctx: Ctx, a: Json): Promise<unknown> {
  const days = Math.min(60, Math.max(1, Number(a.days) || 7));
  const now = new Date();
  const until = new Date(now.getTime() + days * 86_400_000);
  const list = await json(
    ctx,
    "Google Calendar",
    `${CALENDAR}/events?${query({ timeMin: now.toISOString(), timeMax: until.toISOString(), singleEvents: true, orderBy: "startTime", maxResults: 50 })}`,
  );
  type Edge = { dateTime?: string; date?: string };
  return ((list.items as Array<Json & { start?: Edge; end?: Edge }> | undefined) ?? []).map((ev) => {
    const timed = Boolean(ev.start?.dateTime);
    const stamp = (edge: Edge | undefined) => {
      const at = new Date(String(edge?.dateTime ?? ""));
      return Number.isNaN(at.getTime()) ? "" : localStamp(at);
    };
    return {
      id: String(ev.id ?? ""),
      title: String(ev.summary ?? ""),
      start: timed ? stamp(ev.start) : String(ev.start?.date ?? ""),
      end: timed ? stamp(ev.end) : "",
      location: String(ev.location ?? ""),
      ...(timed ? {} : { allDay: true }),
    };
  });
}

/** "2026-08-22 14:00" as this computer's clock means it. */
function moment(value: unknown, what: string): string {
  const at = new Date(String(value ?? "").trim().replace(" ", "T"));
  if (Number.isNaN(at.getTime())) throw new Refused(`The ${what} time "${String(value ?? "")}" could not be read. Write it like 2026-08-22 14:00.`);
  return at.toISOString();
}

async function calendarAdd(ctx: Ctx, a: Json): Promise<unknown> {
  if (!a.title || !a.start || !a.end) throw new Refused("title, start and end are required");
  const meet = a.meet === true;
  const created = await json(ctx, "Google Calendar", `${CALENDAR}/events${meet ? "?conferenceDataVersion=1" : ""}`, {
    method: "POST",
    json: {
      summary: String(a.title),
      description: String(a.description ?? ""),
      location: String(a.location ?? ""),
      start: { dateTime: moment(a.start, "start") },
      end: { dateTime: moment(a.end, "end") },
      ...(meet ? { conferenceData: { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: "hangoutsMeet" } } } } : {}),
    },
  });
  const entry = ((created.conferenceData as { entryPoints?: Array<{ entryPointType?: string; uri?: string }> } | undefined)?.entryPoints ?? []).find(
    (e) => e.entryPointType === "video",
  );
  return {
    id: String(created.id ?? ""),
    title: String(created.summary ?? a.title),
    ...(meet ? { meet: String(created.hangoutLink ?? entry?.uri ?? "") || null } : {}),
  };
}

/* ----------------------------------------------------------------- todos */

async function taskLists(ctx: Ctx): Promise<Array<{ id: string; title: string }>> {
  const lists = await json(ctx, "Google Tasks", `${TASKS}/users/@me/lists?${query({ maxResults: 20 })}`);
  return ((lists.items as Json[] | undefined) ?? []).map((l) => ({ id: String(l.id ?? ""), title: String(l.title ?? "") })).filter((l) => l.id);
}

async function tasksList(ctx: Ctx): Promise<unknown> {
  const lists = (await taskLists(ctx)).slice(0, 5);
  return inBatches(lists, 5, async (list) => {
    const tasks = await json(ctx, "Google Tasks", `${TASKS}/lists/${encodeURIComponent(list.id)}/tasks?${query({ showCompleted: false, maxResults: 20 })}`);
    return {
      list: list.title,
      listId: list.id,
      tasks: ((tasks.items as Json[] | undefined) ?? []).map((t) => ({
        id: String(t.id ?? ""),
        title: String(t.title ?? ""),
        due: t.due ? String(t.due) : null,
        notes: String(t.notes ?? "").slice(0, 200),
      })),
    };
  });
}

async function tasksAdd(ctx: Ctx, a: Json): Promise<unknown> {
  if (!a.title) throw new Refused("title is required");
  const listId = a.listId ? idOf(a.listId, "a list") : (await taskLists(ctx))[0]?.id;
  if (!listId) throw new Refused("no task list found");
  const task = await json(ctx, "Google Tasks", `${TASKS}/lists/${encodeURIComponent(listId)}/tasks`, {
    method: "POST",
    json: { title: String(a.title), notes: String(a.notes ?? ""), ...(a.due ? { due: String(a.due) } : {}) },
  });
  return { id: String(task.id ?? ""), title: String(task.title ?? a.title), list: listId };
}

/* ----------------------------------------------------------------- drive */

async function driveFind(ctx: Ctx, a: Json): Promise<unknown> {
  // The name goes inside a quoted string of Drive's query language.
  const name = String(a.query ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const found = await json(
    ctx,
    "Google Drive",
    `${DRIVE}/files?${query({ q: `name contains '${name}' and trashed = false`, pageSize: 20, fields: "files(id,name,mimeType,webViewLink)" })}`,
  );
  return ((found.files as Json[] | undefined) ?? []).map((f) => ({
    id: String(f.id ?? ""),
    name: String(f.name ?? ""),
    type: String(f.mimeType ?? ""),
    url: String(f.webViewLink ?? ""),
  }));
}

/**
 * A file as text. Google's own formats have no bytes to download, so each
 * is exported: a Doc and a deck as plain text, a Sheet as its first sheet
 * with a tab between cells. A deck comes without the script's slide
 * numbers, since the export is Google's and not a walk over the slides.
 */
async function driveRead(ctx: Ctx, a: Json): Promise<unknown> {
  const id = idOf(a.id, "a file");
  const file = await json(ctx, "Google Drive", `${DRIVE}/files/${id}?${query({ fields: "name,mimeType" })}`);
  const name = String(file.name ?? "");
  const type = String(file.mimeType ?? "");
  const text = async (url: string) => (await (await send(ctx, "Google Drive", url)).text()).slice(0, 20_000);
  const exported = (mime: string) => text(`${DRIVE}/files/${id}/export?${query({ mimeType: mime })}`);
  if (type === "application/vnd.google-apps.document" || type === "application/vnd.google-apps.presentation") {
    return { name, text: await exported("text/plain") };
  }
  if (type === "application/vnd.google-apps.spreadsheet") {
    const rows = (await exported("text/tab-separated-values")).split(/\r?\n/).slice(0, 100);
    return { name, text: rows.join("\n") };
  }
  if (type.startsWith("text/") || type === "application/json") {
    return { name, text: await text(`${DRIVE}/files/${id}?alt=media`) };
  }
  return { name, type, note: "Not a readable document; nothing was read." };
}

/* --------------------------------------------------------------- the call */

const RUN: Partial<Record<Operation, (ctx: Ctx, args: Json) => Promise<unknown>>> = {
  "mail.recent": mailRecent,
  "mail.read": mailRead,
  "mail.send": mailSend,
  "calendar.upcoming": calendarUpcoming,
  "calendar.add": calendarAdd,
  "tasks.list": tasksList,
  "tasks.add": tasksAdd,
  "drive.find": driveFind,
  "drive.read": driveRead,
};

/**
 * Do one operation as a signed-in account.
 *
 * Errors come back as values, the script's rule: a failure is "this did
 * not work", which the caller shows, and never an exception that reads as
 * Enio being broken. That includes the token: one that cannot be had (the
 * sign-in was revoked, or it lapsed) is a reason, in words.
 */
export async function callGoogle(
  token: () => Promise<string>,
  op: Operation,
  args: Record<string, unknown> = {},
  timeoutMs?: number,
): Promise<CallResult> {
  const run = RUN[op];
  if (!run) return { ok: false, error: `An account connected by Google sign-in cannot do "${op}". An account connected with the script can.` };
  try {
    const ctx: Ctx = { token: await token(), timeoutMs: timeoutMs ?? DEFAULT_TIMEOUT_MS };
    return { ok: true, result: await run(ctx, args) };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
