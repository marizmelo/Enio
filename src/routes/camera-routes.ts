import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody, sendJson } from "../http-util.js";
import { cameraOff, cameraOn, cameraStatus } from "../camera.js";

/**
 * The camera's switch, as the agent hears of it.
 *
 * The camera is opened by the window and by nothing here: these paths
 * take no picture and have no way to one. What they do is the agent's
 * part of a person's press: turning the camera on brings the vision model
 * up when it is on this computer, turning it off lets it go, and reading
 * says what a picture is read as now, so the self-view can say "text
 * only" where that is the truth.
 *
 * A person's routes, like the screen's: no tool reaches them. Whoever
 * holds the bearer token can start and stop the vision model, which loads
 * a few gigabytes and sends nothing anywhere; docs/remote-access.md says
 * so.
 */
export async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (url.pathname !== "/camera") return false;

  if (req.method === "GET") {
    sendJson(res, 200, await cameraStatus());
    return true;
  }

  if (req.method === "POST") {
    let on: unknown;
    try {
      on = (JSON.parse((await readBody(req)) || "{}") as { on?: unknown })?.on;
    } catch {
      on = undefined;
    }
    if (typeof on !== "boolean") {
      sendJson(res, 400, { error: { code: "invalid", message: 'Send {"on": true} or {"on": false}.' } });
      return true;
    }
    sendJson(res, 200, on ? await cameraOn() : await cameraOff());
    return true;
  }

  return false;
}
