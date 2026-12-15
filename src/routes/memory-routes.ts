import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody, sendJson } from "../http-util.js";
import {
  forgetFact,
  forgetSummary,
  listFacts,
  listSummaries,
  rememberFact,
  setFactPinned,
} from "../memory/store.js";
import { distilFacts } from "../memory/distil.js";
import { addExemplar } from "../memory/learning.js";
import { graphView } from "../memory/traces.js";
import { listPreferences, removePreference } from "../memory/learning.js";
import { forgetGap, listGaps } from "../memory/gaps.js";
import { sourceLedger } from "../memory/sources-ledger.js";
import { aboutEnioView, addAboutEnio, forgetAboutEnio } from "../memory/about-enio.js";

/** True when this feature owned the request. Moved verbatim from server.ts —
 *  the routes stay thin, the feature module owns every decision. */
export async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<boolean> {
  /**
   * What memory holds about the user — the desktop's Memory dialog.
   *
   * One read route, thin mutation routes. Everything here is the management
   * surface that was missing: facts and preferences were writable from chat
   * and the CLI but listable nowhere, and the summaries feeding every turn's
   * memory block were invisible outside the inspector.
   */
  if (req.method === "GET" && url.pathname === "/memory") {
    sendJson(res, 200, {
      facts: listFacts(),
      preferences: listPreferences(),
      summaries: listSummaries(),
      gaps: listGaps(),
      sources: sourceLedger(),
    });
    return true;
  }
  if (req.method === "GET" && url.pathname === "/memory/graph") {
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 150) || 150, 300);
    sendJson(res, 200, graphView(limit));
    return true;
  }
  /**
   * "Remember this" under a reply. Two steps on purpose: distil returns the
   * candidate facts for the user to read and prune, and only /memory/facts
   * writes -- what lands in memory is what the user saw and approved, not
   * what the model produced. The session id is recorded so the facts show
   * up under their conversation in the history dialog and die with it if
   * the user chooses "forget" there.
   */
  /**
   * "Good answer" under a reply: the desktop's /good. Saves the exchange as
   * an exemplar, and similar future questions get it injected as a worked
   * example -- the CLI has had this for months while the desktop, where most
   * answers actually happen, had no way to say "more like this".
   */
  if (req.method === "POST" && url.pathname === "/memory/exemplar") {
    const body = JSON.parse((await readBody(req)) || "{}") as { question?: string; answer?: string };
    const result = await addExemplar(String(body.question ?? ""), String(body.answer ?? ""));
    sendJson(res, result.added ? 200 : 400, result.added ? { added: true } : { error: { message: result.reason ?? "not saved" } });
    return true;
  }

  if (req.method === "POST" && url.pathname === "/memory/distil") {
    const body = JSON.parse((await readBody(req)) || "{}") as {
      question?: string;
      answer?: string;
    };
    const out = await distilFacts(String(body.question ?? ""), String(body.answer ?? ""));
    sendJson(res, out.ok ? 200 : 422, out);
    return true;
  }
  if (req.method === "POST" && url.pathname === "/memory/facts") {
    const body = JSON.parse((await readBody(req)) || "{}") as {
      facts?: unknown;
      sessionId?: string;
      pinned?: boolean;
      /** Where the answer being remembered came from, when the client
       *  knows: a handoff provider. User-approved facts, user-stated
       *  origin — the model never supplies one. */
      origin?: string;
    };
    const origin =
      typeof body.origin === "string" && /^(handoff:[a-z0-9-]+|https?:\/\/\S+)$/i.test(body.origin.trim())
        ? body.origin.trim().slice(0, 200)
        : undefined;
    const facts = (Array.isArray(body.facts) ? body.facts : [])
      .map((f) => String(f ?? "").trim())
      .filter((f) => f.length >= 3)
      .slice(0, 5);
    if (facts.length === 0) {
      sendJson(res, 400, { error: { message: "Nothing to remember." } });
      return true;
    }
    const stored: string[] = [];
    const skipped: string[] = [];
    for (const fact of facts) {
      const r = await rememberFact(fact, {
        pinned: body.pinned === true,
        sessionId: typeof body.sessionId === "string" ? body.sessionId : undefined,
        source: "user",
        origin,
      });
      (r.stored ? stored : skipped).push(fact);
    }
    sendJson(res, 200, { stored, skipped });
    return true;
  }
  const factRoute = /^\/memory\/facts\/(\d+)$/.exec(url.pathname);
  if (factRoute) {
    const id = Number(factRoute[1]);
    if (req.method === "DELETE") {
      sendJson(res, forgetFact(String(id)) ? 200 : 404, { ok: true });
      return true;
    }
    if (req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}") as { pinned?: boolean };
      sendJson(res, setFactPinned(id, body?.pinned === true) ? 200 : 404, { ok: true });
      return true;
    }
  }
  const prefRoute = /^\/memory\/preferences\/(\d+)$/.exec(url.pathname);
  if (prefRoute && req.method === "DELETE") {
    sendJson(res, removePreference(prefRoute[1]!) ? 200 : 404, { ok: true });
    return true;
  }
  const gapRoute = /^\/memory\/gaps\/(\d+)$/.exec(url.pathname);
  if (gapRoute && req.method === "DELETE") {
    sendJson(res, forgetGap(Number(gapRoute[1])) ? 200 : 404, { ok: true });
    return true;
  }
  /**
   * About Enio: the lines the person writes about Enio himself. This route
   * is the only way in; no tool, turn, automation or schedule writes them
   * (memory/about-enio.ts, and a test that walks the sources). Every answer
   * is the whole list, so the window never draws one it has to guess at.
   */
  if (url.pathname === "/memory/enio" && req.method === "GET") {
    sendJson(res, 200, aboutEnioView());
    return true;
  }
  if (url.pathname === "/memory/enio" && req.method === "POST") {
    let text: unknown;
    try {
      text = (JSON.parse((await readBody(req)) || "{}") as { text?: unknown }).text;
    } catch {
      sendJson(res, 400, { error: { message: "That could not be read." } });
      return true;
    }
    const result = await addAboutEnio(typeof text === "string" ? text : "");
    sendJson(res, result.added ? 200 : 400, result.added ? aboutEnioView() : { error: { message: result.reason } });
    return true;
  }
  const aboutRoute = /^\/memory\/enio\/(\d+)$/.exec(url.pathname);
  if (aboutRoute && req.method === "DELETE") {
    const gone = forgetAboutEnio(Number(aboutRoute[1]));
    sendJson(res, gone ? 200 : 404, gone ? aboutEnioView() : { error: { message: "No such line." } });
    return true;
  }
  const summaryRoute = /^\/memory\/summaries\/([A-Za-z0-9-]+)$/.exec(url.pathname);
  if (summaryRoute && req.method === "DELETE") {
    sendJson(res, forgetSummary(summaryRoute[1]!) ? 200 : 404, { ok: true });
    return true;
  }
  return false;
}
