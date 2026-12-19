import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody, sendJson } from "../http-util.js";
import {
  askWhenStuck,
  checkCloudKey,
  cloudChat,
  cloudTarget,
  cloudTargets,
  sendToCloud,
  setAskWhenStuck,
  setCloudChat,
  setCloudEnv,
  setCloudKey,
  setCloudModel,
  setCloudTarget,
} from "../cloud.js";

/**
 * Setting up and using a frontier model.
 *
 * Behind the same bearer auth as everything else, and deliberately reachable
 * only from a client: no tool calls these, so escalating to the cloud stays
 * something a person does. That is what keeps the DECISIONS rule intact --
 * what was rejected is data leaving *quietly*, and a button on a payload you
 * can read is the opposite of quiet.
 *
 * A key goes in and never comes back out. The listing says whether one is
 * held, never what it is, because an endpoint that returns credentials turns
 * every future bug in this file into a leak.
 *
 * One route here is not a press on a payload: `/cloud/chat` turns on a
 * cloud model for the conversation itself (cloudChat in cloud.ts). It is
 * still a person's act and still reached by no tool, but what it starts
 * is standing: every message after it goes to the provider until it is
 * turned off. Whoever holds the bearer token can turn it on, which
 * docs/remote-access.md says and must keep saying.
 *
 * `/cloud/stuck` is the other standing setting: who is asked how a request
 * is done when Enio's own model is stuck on it, with no press. What it
 * starts is Learn how's one question (learn.ts), once for a request, and
 * the same holds for who can turn it on.
 */
export async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<boolean> {
  if (req.method === "GET" && url.pathname === "/cloud") {
    sendJson(res, 200, { targets: await cloudTargets(), target: cloudTarget(), chat: cloudChat(), stuck: askWhenStuck() });
    return true;
  }

  // Who is asked how, by itself, when Enio's own model is stuck on a
  // request, or null for nobody (askWhenStuck in cloud.ts). A standing
  // setting like `/cloud/chat`, and a far smaller send: the request, the
  // kind of computer and the plan tool's definition, once.
  if (req.method === "POST" && url.pathname === "/cloud/stuck") {
    const body = JSON.parse((await readBody(req)) || "{}") as { provider?: string | null };
    try {
      setAskWhenStuck(typeof body.provider === "string" && body.provider ? body.provider : null);
      sendJson(res, 200, { targets: await cloudTargets(), target: cloudTarget(), chat: cloudChat(), stuck: askWhenStuck() });
    } catch (err) {
      sendJson(res, 400, { error: { message: (err as Error).message } });
    }
    return true;
  }

  if (req.method === "POST" && url.pathname === "/cloud/target") {
    const body = JSON.parse((await readBody(req)) || "{}") as { target?: string | null };
    try {
      setCloudTarget(body.target ?? null);
      sendJson(res, 200, { target: cloudTarget() });
    } catch (err) {
      sendJson(res, 400, { error: { message: (err as Error).message } });
    }
    return true;
  }

  if (req.method === "POST" && url.pathname === "/cloud/key") {
    const body = JSON.parse((await readBody(req)) || "{}") as {
      provider?: string;
      key?: string;
    };
    try {
      setCloudKey(String(body.provider ?? ""), String(body.key ?? ""));
      // The refreshed listing, so the caller sees the new state without
      // asking again -- and still without the key.
      sendJson(res, 200, { targets: await cloudTargets(), target: cloudTarget(), chat: cloudChat(), stuck: askWhenStuck() });
    } catch (err) {
      sendJson(res, 400, { error: { message: (err as Error).message } });
    }
    return true;
  }

  // Whether a key exported in the environment may be used. Off until the
  // person says so: an exported key is theirs, for their other tools.
  if (req.method === "POST" && url.pathname === "/cloud/env") {
    const body = JSON.parse((await readBody(req)) || "{}") as { provider?: string; use?: boolean };
    try {
      setCloudEnv(String(body.provider ?? ""), body.use === true);
      sendJson(res, 200, { targets: await cloudTargets(), target: cloudTarget(), chat: cloudChat(), stuck: askWhenStuck() });
    } catch (err) {
      sendJson(res, 400, { error: { message: (err as Error).message } });
    }
    return true;
  }

  if (req.method === "POST" && url.pathname === "/cloud/model") {
    const body = JSON.parse((await readBody(req)) || "{}") as { provider?: string; model?: string };
    try {
      setCloudModel(String(body.provider ?? ""), String(body.model ?? ""));
      sendJson(res, 200, { targets: await cloudTargets(), target: cloudTarget(), chat: cloudChat(), stuck: askWhenStuck() });
    } catch (err) {
      sendJson(res, 400, { error: { message: (err as Error).message } });
    }
    return true;
  }

  // Which provider answers the conversation, or null for Enio's own model.
  // Refused for a provider with no key or one Enio cannot read a tool call
  // from, here where the person is looking at the switch.
  if (req.method === "POST" && url.pathname === "/cloud/chat") {
    const body = JSON.parse((await readBody(req)) || "{}") as { provider?: string | null };
    try {
      setCloudChat(typeof body.provider === "string" && body.provider ? body.provider : null);
      sendJson(res, 200, { targets: await cloudTargets(), target: cloudTarget(), chat: cloudChat(), stuck: askWhenStuck() });
    } catch (err) {
      sendJson(res, 400, { error: { message: (err as Error).message } });
    }
    return true;
  }

  // Does the key work, and what can it use. The answer is a list of model
  // ids or a sentence about why not; the key is in neither.
  if (req.method === "POST" && url.pathname === "/cloud/check") {
    const body = JSON.parse((await readBody(req)) || "{}") as { provider?: string };
    sendJson(res, 200, await checkCloudKey(String(body.provider ?? "")));
    return true;
  }

  if (req.method === "POST" && url.pathname === "/cloud/send") {
    const body = JSON.parse((await readBody(req)) || "{}") as { text?: string };
    const text = String(body.text ?? "");
    if (!text.trim()) {
      sendJson(res, 400, { error: { message: "Nothing to send." } });
      return true;
    }
    // Minutes, not seconds: a frontier model working a packaged task is slow,
    // and the client shows a spinner rather than timing out under it.
    const result = await sendToCloud(text);
    if (result.ok) sendJson(res, 200, { output: result.output });
    else sendJson(res, 502, { error: { message: result.error } });
    return true;
  }

  return false;
}
