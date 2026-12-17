import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody, sendJson } from "../http-util.js";
import { bringHere, screenState, setScreenWhere } from "../hidden-screen.js";

/**
 * Where Enio works, over HTTP: the window's indicator reads it, its switch
 * changes it, and its Bring here moves what is on the hidden screen to the
 * person's (hidden-screen.ts).
 *
 * A person's routes, like the alarms': no tool reaches them. Whoever holds
 * the bearer token can turn the hidden screen on or off and bring its
 * windows to the screen in front of the computer; neither runs anything,
 * and docs/remote-access.md says so.
 */

async function body(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse((await readBody(req)) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (req.method === "GET" && url.pathname === "/screen") {
    sendJson(res, 200, screenState());
    return true;
  }

  if (req.method === "POST" && url.pathname === "/screen") {
    const sent = await body(req);
    if (!sent || (sent.where !== "hidden" && sent.where !== "mine")) {
      sendJson(res, 400, { error: { code: "invalid", message: 'Send {"where": "hidden"} or {"where": "mine"}.' } });
      return true;
    }
    sendJson(res, 200, await setScreenWhere(sent.where));
    return true;
  }

  if (req.method === "POST" && url.pathname === "/screen/bring") {
    const sent = await body(req);
    // Everything is brought only when that is what was sent ({} or an app
    // of null): a name sent wrong is not read as "all of it", which would
    // put every window in front of whoever is at the computer.
    const named = sent?.app;
    if (!sent || Object.keys(sent).some((k) => k !== "app") || (named !== undefined && named !== null && (typeof named !== "string" || !named.trim()))) {
      sendJson(res, 400, { error: { code: "invalid", message: 'Send {"app": "<name>"} for one app, or {} for everything.' } });
      return true;
    }
    const app = typeof named === "string" ? named.trim().slice(0, 80) : null;
    const out = await bringHere(app);
    if (out.missing) {
      sendJson(res, 404, { error: { code: "not_found", message: `Nothing called ${app} is on the hidden screen.` }, ...screenState() });
      return true;
    }
    // Not answered is not "nothing there": the window says which.
    if (out.unanswered) {
      const now = screenState();
      const on = now.status === "on";
      sendJson(res, on ? 503 : 409, {
        error: on ? { code: "unanswered", message: "The hidden screen did not answer." } : { code: "off", message: "The hidden screen is not on." },
        ...now,
      });
      return true;
    }
    sendJson(res, 200, { brought: out.brought, ...screenState() });
    return true;
  }

  return false;
}
