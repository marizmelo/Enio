import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody, sendJson } from "../http-util.js";
import { LABEL_LIMIT } from "../alarm-ask.js";
import { RINGS_WHERE, cancelAlarm, getAlarm, listAlarms, setAlarm, setAlarmSaid, type AlarmStatus } from "../alarms.js";

/**
 * Enio's own alarms over HTTP: what is set, one set by hand, Cancel, and
 * Stop for one that is ringing.
 *
 * These are a person's routes, as the outbox's are: the window's cards and
 * its ringing bar act through them, and no tool does (alarms.ts says who
 * may set one). Whoever holds the bearer token can set an alarm that rings
 * on this computer. It makes a sound and a notification and nothing else,
 * which is less than the same key already reaches.
 *
 * Setting takes a moment (`at`) or words (`when`). The words are read by
 * the one reader the conversation and the terminal use, and the answer
 * carries the moment that was read, which is the check: the window's own
 * form and a script both say "7:30 am" and are shown what that came to.
 */
const EVERY: AlarmStatus[] = ["waiting", "ringing", "rang", "missed", "cancelled"];

export async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (req.method === "GET" && url.pathname === "/alarms") {
    // What can still ring, unless asked for the record. A card drawn
    // earlier asks for its own alarm by id, settled or not.
    const all = url.searchParams.get("all") === "1";
    const session = url.searchParams.get("session") ?? undefined;
    const alarms = listAlarms({ status: all ? EVERY : undefined, sessionId: session });
    sendJson(res, 200, { alarms, now: Date.now(), ringsWhere: RINGS_WHERE });
    return true;
  }

  if (req.method === "POST" && url.pathname === "/alarms") {
    let body: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse((await readBody(req)) || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch {
      sendJson(res, 400, { error: { code: "invalid", message: "Body must be JSON." } });
      return true;
    }
    const at = typeof body.at === "number" ? body.at : typeof body.at === "string" ? new Date(body.at).getTime() : NaN;
    const label = typeof body.label === "string" ? body.label.slice(0, LABEL_LIMIT) : "";
    const sessionId = typeof body.session === "string" ? body.session : null;
    const set =
      body.at === undefined && typeof body.when === "string"
        ? setAlarmSaid({ when: body.when, label, sessionId })
        : setAlarm({ at, label, timer: body.timer === true, sessionId });
    if (set.ok) sendJson(res, set.already ? 200 : 201, { alarm: set.alarm, already: set.already });
    else sendJson(res, 400, { error: { code: "invalid", message: set.reason } });
    return true;
  }

  const one = /^\/alarms\/([0-9a-f-]{36})(?:\/(cancel))?$/.exec(url.pathname);
  if (!one) return false;
  const [, id, action] = one;

  if (req.method === "GET" && !action) {
    const alarm = getAlarm(id!);
    if (alarm) sendJson(res, 200, { alarm, now: Date.now() });
    else sendJson(res, 404, { error: { code: "not_found", message: "No such alarm." } });
    return true;
  }

  // Cancel one that is waiting; stop one that is ringing. One that has
  // already rung or been cancelled is answered as it stands: pressed
  // twice, or on a card drawn before it rang, there is nothing to refuse.
  if (req.method === "POST" && action === "cancel") {
    const alarm = cancelAlarm(id!);
    if (alarm) sendJson(res, 200, { alarm, now: Date.now() });
    else sendJson(res, 404, { error: { code: "not_found", message: "No such alarm." } });
    return true;
  }

  return false;
}
