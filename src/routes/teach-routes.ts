import type { IncomingMessage, ServerResponse } from "node:http";
import { availableAgents, handoffAnswer, handoffRun } from "../handoffs.js";
import { readBody, sendJson } from "../http-util.js";
import { TEACH_FILE, TeachRefused, reachOf, readTeaching, turnById, turnFor, writeTeachFile } from "../teach.js";
import type { RouteContext } from "./index.js";

/**
 * Teach: a reply a person was not satisfied with, written out as a hand-off
 * file, and the answer to it read back. Thin routes; the machine is
 * teach.ts.
 *
 * Neither route sends anything or keeps anything. The first writes a file
 * the person then reads and sends with the hand-off's own button; the
 * second reads the finished answer of such a run. What is kept afterwards
 * is kept by the routes that already keep it (an example, by
 * /memory/exemplar), on a press of its own.
 */
export async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx?: RouteContext,
): Promise<boolean> {
  if (req.method === "POST" && url.pathname === "/teach") {
    const registry = ctx?.registry?.();
    if (!registry) {
      sendJson(res, 503, { error: { message: "Enio's tools are not loaded yet. Try again in a moment." } });
      return true;
    }
    let body: { sessionId?: unknown; question?: unknown; reply?: unknown; note?: unknown };
    try {
      body = JSON.parse((await readBody(req)) || "{}") as typeof body;
    } catch {
      sendJson(res, 400, { error: { message: "That request could not be read." } });
      return true;
    }
    const turn = turnFor(
      typeof body.sessionId === "string" && body.sessionId ? body.sessionId : null,
      String(body.question ?? ""),
      String(body.reply ?? ""),
    );
    if (!turn) {
      // No record, no file: without what the turn was given there is
      // nothing to hold a bigger model to, and its answer would say nothing
      // about whose fault the reply was.
      sendJson(res, 409, {
        error: { message: "There is no record of how that reply was made, so there is nothing to compare a bigger model against." },
      });
      return true;
    }
    try {
      sendJson(res, 200, writeTeachFile(turn, registry, typeof body.note === "string" ? body.note : ""));
    } catch (err) {
      if (err instanceof TeachRefused) sendJson(res, 409, { error: { message: err.message } });
      else {
        console.error("teach: could not write the file:", (err as Error).message);
        sendJson(res, 500, { error: { message: "The file could not be written. Nothing was sent." } });
      }
    }
    return true;
  }

  const reading = /^\/teach\/([a-z0-9-]+)$/.exec(url.pathname);
  if (reading && req.method === "GET") {
    const registry = ctx?.registry?.();
    const answer = handoffAnswer(reading[1]!);
    if (!registry || !answer) {
      sendJson(res, 404, { error: { message: "No finished answer for that hand-off." } });
      return true;
    }
    // Which turn the answer is about is read off the file the run was
    // started with, never taken from the caller: a verdict is a sentence
    // about one turn's tools, and a wrong turn makes it a wrong sentence.
    const named = TEACH_FILE.exec(handoffRun(reading[1]!)?.file ?? "");
    const turn = named ? turnById(Number(named[2])) : null;
    if (!turn) {
      sendJson(res, 409, { error: { message: "That answer is not to a teach file, or the turn it was about is no longer on record." } });
      return true;
    }
    const who = availableAgents().find((a) => a.id === answer.provider)?.name ?? answer.provider;
    sendJson(res, 200, {
      turnId: turn.id,
      question: turn.question,
      agent: turn.agent,
      provider: answer.provider,
      who,
      file: answer.file,
      ...readTeaching(answer.text, { who, agent: turn.agent, reach: reachOf(turn.agent, registry), steps: turn.steps }),
    });
    return true;
  }
  return false;
}
