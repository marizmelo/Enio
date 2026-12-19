import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody, sendJson } from "../http-util.js";
import { sendingOn, sendingSetByEnv, setSending } from "../sending.js";
import type { RouteContext } from "./index.js";

/**
 * The switch a person's Send is held to (sending.ts), over HTTP: on the
 * This computer page in Settings, on a message's card, and on the step of
 * an automation that writes a message.
 *
 * Turning it ON is answered to Enio's own key only. A paired device can
 * press Send while sending is on, and docs/remote-access.md says so; what
 * it must not be able to do is make that so. A request that shows nobody's
 * key (a caller that did not say) is a device's: the refusal is the
 * default, as it is for pairing. Turning it off is taking a consent back,
 * which anybody who can reach Enio may do.
 *
 * Nothing is sent from here. A message still waits for its own press on
 * the outbox's route, at the revision the person was shown.
 */
export async function handle(req: IncomingMessage, res: ServerResponse, url: URL, ctx?: RouteContext): Promise<boolean> {
  if (url.pathname !== "/sending") return false;
  const state = () => ({ enabled: sendingOn(), fromEnv: sendingSetByEnv() });

  if (req.method === "GET") {
    sendJson(res, 200, state());
    return true;
  }
  if (req.method !== "POST") return false;

  let body: { enabled?: unknown } = {};
  try {
    body = JSON.parse((await readBody(req)) || "{}") as { enabled?: unknown };
  } catch {
    sendJson(res, 400, { error: { message: "Body must be JSON." } });
    return true;
  }
  const on = body?.enabled === true;
  if (on && ctx?.caller !== "main") {
    sendJson(res, 403, { error: { message: "Sending is turned on at the computer Enio runs on, not from a paired device." } });
    return true;
  }
  // The variable decides for this run. Saying yes here and changing
  // nothing would be a switch that lies.
  if (sendingSetByEnv()) {
    sendJson(res, 409, { error: { message: "ENIO_EMAIL_SEND is set for this run and decides it. Start Enio without it to use this switch." } });
    return true;
  }
  setSending(on);
  sendJson(res, 200, state());
  return true;
}
