import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody, sendJson } from "../http-util.js";
import {
  HandoffRefused,
  availableAgents,
  cancelHandoffRun,
  handoffAnswer,
  listHandoffRuns,
  openSignin,
  startHandoffRun,
} from "../handoffs.js";
import { HandoffChatRefused, writeConversationFile } from "../handoff-chat.js";
import { conversationExists } from "../memory/store.js";

/** True when this feature owned the request. Moved verbatim from server.ts —
 *  the routes stay thin, the feature module owns every decision. */
export async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<boolean> {
  /**
   * Handoff runs: a reviewed handoff file, executed by the user's own CLI
   * agent as a background job. Thin routes; the machine is handoffs.ts.
   */
  if (req.method === "GET" && url.pathname === "/handoffs") {
    sendJson(res, 200, { agents: availableAgents(), runs: listHandoffRuns() });
    return true;
  }
  if (req.method === "POST" && url.pathname === "/handoffs/run") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}") as {
        path?: string;
        provider?: string;
      };
      const run = startHandoffRun(String(body.path ?? ""), String(body.provider ?? ""));
      sendJson(res, 202, { run });
    } catch (err) {
      const status = err instanceof HandoffRefused ? 409 : 500;
      sendJson(res, status, { error: { message: (err as Error).message } });
    }
    return true;
  }
  /**
   * The arrow under a reply, for an AI the person has installed (Claude
   * Code): the harness writes the conversation up as a file and the same
   * press runs it through that CLI. One press, because the menu line it is
   * on says what leaves and to whom; and a CLI only, because a provider
   * with a key answers in the conversation instead (the chat route's `by`).
   */
  if (req.method === "POST" && url.pathname === "/handoffs/from-conversation") {
    let body: { sessionId?: unknown; request?: unknown; provider?: unknown };
    try {
      body = JSON.parse((await readBody(req)) || "{}") as typeof body;
    } catch {
      sendJson(res, 400, { error: { message: "That request could not be read." } });
      return true;
    }
    const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
    const agent = availableAgents().find((a) => a.kind === "cli" && a.id === body.provider);
    if (!agent || !agent.available) {
      sendJson(res, 409, {
        error: { message: agent ? `The ${agent.name} CLI is not installed on this computer.` : "No installed AI by that name." },
      });
      return true;
    }
    if (!sessionId || !conversationExists(sessionId)) {
      sendJson(res, 404, { error: { message: "No such conversation." } });
      return true;
    }
    try {
      const { path } = writeConversationFile(sessionId, typeof body.request === "string" ? body.request : "");
      const run = startHandoffRun(path, agent.id);
      sendJson(res, 202, { path, run });
    } catch (err) {
      if (err instanceof HandoffChatRefused || err instanceof HandoffRefused) sendJson(res, 409, { error: { message: err.message } });
      else {
        console.error("handoff from a conversation:", (err as Error).message);
        sendJson(res, 500, { error: { message: "The conversation could not be written up. Nothing was sent." } });
      }
    }
    return true;
  }
  const answerRoute = /^\/handoffs\/([a-z0-9-]+)\/answer$/.exec(url.pathname);
  if (answerRoute && req.method === "GET") {
    const answer = handoffAnswer(answerRoute[1]!);
    if (!answer) sendJson(res, 404, { error: { message: "No finished answer for that handoff." } });
    else sendJson(res, 200, answer);
    return true;
  }
  const handoffCancel = /^\/handoffs\/([a-z0-9-]+)$/.exec(url.pathname);
  if (handoffCancel && req.method === "DELETE") {
    sendJson(res, cancelHandoffRun(handoffCancel[1]!) ? 200 : 404, { ok: true });
    return true;
  }

  if (req.method === "POST" && url.pathname === "/handoffs/signin") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}") as { provider?: string };
      await openSignin(String(body.provider ?? ""));
      sendJson(res, 200, { ok: true });
    } catch (err) {
      const status = err instanceof HandoffRefused ? 409 : 500;
      sendJson(res, status, { error: { message: (err as Error).message } });
    }
    return true;
  }
  return false;
}
