import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody, sendJson } from "../http-util.js";
import { askHow, learnOffer } from "../learn.js";
import { rejectLearned, saveLearned } from "../learn-store.js";
import { LessonRefused } from "../lessons.js";
import { currentModelId } from "../model-settings.js";
import type { RouteContext } from "./index.js";

/**
 * Learn how, for the window: where a conversation stands, and the three
 * presses (learn-store.ts, learn.ts).
 *
 *   GET  /lessons/learn?session=ID   what to offer under the thread, if anything
 *   POST /lessons/learn/ask          { sessionId, by, note? }: ask that provider how, with a line of the person's. Billed, one send
 *                                    { sessionId, auto: true }: the same with no press, to whoever the setting names, once (learn.ts)
 *   POST /lessons/learn/save         { sessionId }: keep what ran as a lesson
 *   POST /lessons/learn/reject       { sessionId }: set the example aside
 *
 * A press names its conversation and, for the send, its provider. Which
 * turn, what its request was and what its steps were are read from the
 * trace, never taken from the body. This file is listed before the lessons
 * routes, which would read "learn" as a lesson's name.
 */
export async function handle(req: IncomingMessage, res: ServerResponse, url: URL, ctx?: RouteContext): Promise<boolean> {
  if (url.pathname !== "/lessons/learn" && !url.pathname.startsWith("/lessons/learn/")) return false;
  const registry = ctx?.registry?.();
  if (!registry) {
    sendJson(res, 503, { error: { message: "Enio is still starting." } });
    return true;
  }
  const model = currentModelId();

  if (url.pathname === "/lessons/learn" && req.method === "GET") {
    try {
      sendJson(res, 200, learnOffer(url.searchParams.get("session") ?? "", registry, model));
    } catch {
      // Whether there is something to learn is never worth an error on screen.
      sendJson(res, 200, { state: "none" });
    }
    return true;
  }
  if (req.method !== "POST") return false;

  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse((await readBody(req)) || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
  } catch {
    sendJson(res, 400, { error: { message: "That request could not be read." } });
    return true;
  }
  const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";

  if (url.pathname === "/lessons/learn/ask") {
    // The window closing, or Stop, ends the request to the provider.
    const control = new AbortController();
    res.once("close", () => {
      if (!res.writableEnded) control.abort();
    });
    try {
      const asked = await askHow(
        { sessionId, by: typeof body.by === "string" ? body.by : "", note: typeof body.note === "string" ? body.note : "", auto: body.auto === true },
        registry,
        model,
        control.signal,
      );
      if (res.writableEnded) return true;
      if (asked.ok) sendJson(res, 200, { turn: asked.turn, request: asked.request });
      else sendJson(res, asked.status, { error: { message: asked.reason } });
    } catch {
      if (!res.writableEnded) sendJson(res, 502, { error: { message: "Nothing was learned. Enio's own model was not asked again." } });
    }
    return true;
  }

  if (url.pathname === "/lessons/learn/save" || url.pathname === "/lessons/learn/reject") {
    try {
      if (url.pathname.endsWith("/reject")) {
        rejectLearned(sessionId);
        sendJson(res, 200, { ok: true });
      } else {
        sendJson(res, 200, saveLearned(sessionId, registry, model));
      }
    } catch (err) {
      if (!(err instanceof LessonRefused)) throw err;
      sendJson(res, 409, { error: { message: err.message } });
    }
    return true;
  }
  return false;
}
