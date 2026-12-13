import type { IncomingMessage, ServerResponse } from "node:http";
import { draftAutomation, previewAutomation } from "../automation-author.js";
import { readBody, sendJson } from "../http-util.js";
import { mentionContext } from "../mentions.js";
import type { RouteContext } from "./index.js";

/**
 * An automation drafted by a cloud model: the look and the press.
 *
 *   POST /pipelines/compose/preview { prompt }             what would be sent, its mark, who could be asked
 *   POST /pipelines/compose/cloud   { prompt, by, shown }  one billed request; the graph, stored nowhere
 *
 * The press names its provider and the mark of the text it was shown. The
 * route passes both on as they came and picks nothing: a request that
 * names nobody is refused, whatever is turned on for chat.
 */
export async function handle(req: IncomingMessage, res: ServerResponse, url: URL, ctx?: RouteContext): Promise<boolean> {
  if (req.method !== "POST") return false;
  if (url.pathname !== "/pipelines/compose/preview" && url.pathname !== "/pipelines/compose/cloud") return false;
  const registry = ctx?.registry?.();
  if (!registry) {
    sendJson(res, 503, { ok: false, reason: "Enio is still starting." });
    return true;
  }
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse((await readBody(req)) || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
  } catch {
    sendJson(res, 400, { ok: false, reason: "That request could not be read." });
    return true;
  }
  const text = (value: unknown): string => (typeof value === "string" ? value : "");
  const servers = mentionContext(registry).servers;

  if (url.pathname === "/pipelines/compose/preview") {
    const preview = previewAutomation(text(body.prompt), registry, servers);
    sendJson(res, preview.ok ? 200 : 400, preview);
    return true;
  }

  // The window closing, or Stop, ends the request to the provider.
  const control = new AbortController();
  res.once("close", () => {
    if (!res.writableEnded) control.abort();
  });
  try {
    const { status, ...drafted } = await draftAutomation({ request: text(body.prompt), by: text(body.by), shown: text(body.shown) }, registry, servers, control.signal);
    if (!res.writableEnded) sendJson(res, status, drafted);
  } catch {
    if (!res.writableEnded) sendJson(res, 502, { ok: false, reason: "Nothing was drafted. Enio's own model was not asked instead." });
  }
  return true;
}
