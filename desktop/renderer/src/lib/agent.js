import { servingNow } from "./terminal.js";
import { agentBase, agentToken } from "./host.js";

/**
 * HTTP client for the agent endpoint. This is the only place the renderer
 * talks to the network -- main.js manages backend processes and never touches
 * chat traffic.
 */

const MODEL_ID = "enio";

/**
 * Parses one SSE event block (everything between two blank lines).
 *
 *   data: {...}     a normal SSE data field, a JSON chat-completion chunk
 *   : tool NAME     a bare SSE *comment*, non-standard, announcing a tool call
 *
 * A spec-following SSE client drops comment lines silently, which is exactly
 * why they are parsed by hand here rather than through EventSource.
 */
export function parseSseEvent(block) {
  let data = null;
  let tool = null;
  let widget = null;
  let think = null;
  let notice = null;
  let restart = null;
  let asides = null;
  let basis = null;
  let mood = null;
  let panel = null;
  let context = null;
  let sources = null;
  let route = null;
  let app = null;
  let cloud = null;
  let artifact = null;
  let call = null;
  for (const line of block.split("\n")) {
    if (line.startsWith("data:")) {
      data = (data ?? "") + line.slice(5).trimStart();
    } else if (line.startsWith(":")) {
      const comment = line.slice(1).trim();
      const toolMatch = /^tool\s+(.+)$/.exec(comment);
      if (toolMatch) tool = toolMatch[1];
      const noticeMatch = /^notice\s+(.+)$/.exec(comment);
      if (noticeMatch) notice = noticeMatch[1];
      // The reply so far is withdrawn: clear the bubble, show the reason at
      // the top of what streams next.
      const restartMatch = /^restart\s+(.+)$/.exec(comment);
      if (restartMatch) restart = restartMatch[1];
      // The model's own closing notes, taken off the reply by the agent:
      // the paragraphs to take off what was drawn, and to offer apart.
      const asidesMatch = /^asides\s+(\[.*\])$/.exec(comment);
      if (asidesMatch) {
        try {
          const notes = JSON.parse(asidesMatch[1]);
          if (Array.isArray(notes)) asides = notes.filter((n) => typeof n === "string" && n.trim());
        } catch {
          // Notes that cannot be read are no notes.
        }
      }
      const basisMatch = /^basis\s+(web|files|memory|conversation|model)$/.exec(comment);
      if (basisMatch) basis = basisMatch[1];
      // The harness's label for the reply's mood, for a window with a face
      // to make. A closed list, like basis: an unknown value is no label.
      const moodMatch = /^mood\s+(neutral|happy|sorry|unsure)$/.exec(comment);
      if (moodMatch) mood = moodMatch[1];
      // A part of the app to open, asked for in chat and decided by the harness.
      const panelMatch = /^panel\s+([a-z]+)(?:\s+([a-z][a-z0-9_]*))?$/.exec(comment);
      if (panelMatch) panel = { panel: panelMatch[1], view: panelMatch[2] ?? null };
      const thinkMatch = /^think\s+(\d+)$/.exec(comment);
      if (thinkMatch) think = Number(thinkMatch[1]);
      const contextMatch = /^context\s+(\d+)\s+(\d+)$/.exec(comment);
      if (contextMatch) {
        context = { tokens: Number(contextMatch[1]), budget: Number(contextMatch[2]) };
      }
      const sourcesMatch = /^sources\s+(.+)$/.exec(comment);
      if (sourcesMatch) {
        try {
          sources = JSON.parse(sourcesMatch[1]);
        } catch {
          // Same rule as widgets: a citation list is a nicety on top of an
          // answer that already arrived, so a bad frame is dropped, not thrown.
          sources = null;
        }
      }
      // What a finished tool call actually was: which command, and how it
      // went. The bare `tool` frame above still starts the badge; this fills
      // it in once the call returns.
      const callMatch = /^call\s+(.+)$/.exec(comment);
      if (callMatch) {
        try {
          call = JSON.parse(callMatch[1]);
        } catch {
          call = null;
        }
      }
      const routeMatch = /^route\s+(\S+)$/.exec(comment);
      if (routeMatch) route = routeMatch[1];
      // The app of Enio's own the turn was in. A frame that does not read
      // leaves the reply with its agent's label, which is still true.
      const appMatch = /^app\s+(\{.+\})$/.exec(comment);
      if (appMatch) {
        try {
          const a = JSON.parse(appMatch[1]);
          app = typeof a?.id === "string" && typeof a?.name === "string" && a.name ? { id: a.id, name: a.name } : null;
        } catch {
          app = null;
        }
      }
      // The cloud model that answered in place of Enio's own, when one
      // did. Stated by the agent, and drawn on the reply: this is the mark
      // that a conversation left the machine.
      const cloudMatch = /^cloud\s+(\{.+\})$/.exec(comment);
      if (cloudMatch) {
        try {
          const c = JSON.parse(cloudMatch[1]);
          cloud = typeof c?.name === "string" && c.name ? { provider: String(c.provider ?? ""), name: c.name, model: typeof c.model === "string" ? c.model : "" } : null;
        } catch {
          cloud = null;
        }
      }
      const artifactMatch = /^artifact\s+(.+)$/.exec(comment);
      if (artifactMatch) {
        try {
          artifact = JSON.parse(artifactMatch[1]);
        } catch {
          // Same rule as sources: the canvas is a nicety on top of an answer
          // that already arrived, so a bad frame is dropped, not thrown.
          artifact = null;
        }
      }
      const widgetMatch = /^widget\s+(.+)$/.exec(comment);
      if (widgetMatch) {
        try {
          widget = JSON.parse(widgetMatch[1]);
        } catch {
          // A malformed payload is dropped rather than thrown: the tool's text
          // is already in the bubble, so this can only ever cost decoration.
          widget = null;
        }
      }
    }
  }
  return { data, tool, widget, think, notice, restart, asides, basis, mood, context, sources, route, app, cloud, artifact, call, panel };
}

/**
 * The key is asked for on every request and never kept here: on a cold
 * start the file is written only once the agent server boots, so an early
 * miss has to be retried, and off the Mac the key is a pairing's, which a
 * person can take away and give again while the page is open.
 */
async function authHeaders() {
  let token = null;
  try {
    token = await agentToken();
  } catch {
    token = null;
  }
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

/**
 * Streams one turn. Yields {type: "delta", text} and {type: "tool", name} as
 * they arrive, so the caller decides how to render rather than being handed a
 * finished string.
 */
/**
 * Learn how: the next send of this request asks it again with the example
 * a cloud model gave (components/LearnCard.jsx). Named by the turn the
 * example was asked for; the agent checks it against the conversation and
 * the request, so a stale one is an ordinary message. One use.
 */
let learnNext = null;
const plain = (text) => String(text ?? "").replace(/\s+@canvas$/i, "").replace(/\s+/g, " ").trim().toLowerCase();
export function learnOnNextSend(turn, request) {
  learnNext = { turn, request: plain(request) };
}

/**
 * The next send of this request is answered by the cloud model a press
 * named (the arrow under a reply), for that one turn. One use, and only
 * for the words that were pressed on: anything else typed meanwhile is an
 * ordinary message for Enio's own model.
 */
let cloudNext = null;
export function cloudOnNextSend(by, request) {
  cloudNext = { by, request: plain(request) };
}

export async function* streamTurn(messages, signal, conversationId = null, canvasPath = null, inApp = null, seen = null) {
  const asked = [...messages].reverse().find((m) => m.role === "user");
  const learn = learnNext && learnNext.request === plain(asked?.content) ? learnNext.turn : null;
  if (learn) learnNext = null;
  const by = cloudNext && cloudNext.request === plain(asked?.content) ? cloudNext.by : null;
  cloudNext = null;
  const res = await fetch(`${agentBase()}/v1/chat/completions`, {
    method: "POST",
    headers: await authHeaders(),
    body: JSON.stringify({
      model: MODEL_ID,
      messages,
      stream: true,
      // Pins the turn to a stored conversation so the server logs it there —
      // which is the entire mechanism behind surviving a restart.
      ...(conversationId ? { conversation_id: conversationId } : {}),
      // What "@canvas" resolves to server-side: the pinned file's path.
      ...(canvasPath ? { canvas_path: canvasPath } : {}),
      // The app the person is inside, and the row open in it: the turn is
      // that app's, and "change her role" means the row on screen.
      ...(inApp?.id ? { app: inApp.id, ...(inApp.row ? { app_row: inApp.row } : {}) } : {}),
      // What is listening in the person's own terminal, so that a turn does
      // not start a second server beside one already up (tools/shell.ts).
      ...(servingNow().length > 0 ? { terminal: servingNow() } : {}),
      ...(learn ? { learn } : {}),
      ...(by ? { by } : {}),
      // The camera's picture for this message, while a person has the
      // camera on (lib/camera.js). Read by the agent and kept by nobody.
      ...(seen ? { camera: seen } : {}),
    }),
    signal,
  });

  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `Agent returned ${res.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`,
    );
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });

    // SSE events are separated by a blank line.
    let split;
    while ((split = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);

      const { data, tool, widget, think, notice, restart, asides, basis, mood, context, sources, route, app, cloud, artifact, call, panel } = parseSseEvent(block);
      if (tool) yield { type: "tool", name: tool };
      if (sources) yield { type: "sources", ...sources };
      if (call) yield { type: "call", ...call };
      if (route) yield { type: "route", route };
      if (app) yield { type: "app", app };
      if (cloud) yield { type: "cloud", by: cloud };
      if (artifact) yield { type: "artifact", ...artifact };
      if (widget) yield { type: "widget", widget };
      if (think !== null) yield { type: "think", chars: think };
      if (notice) yield { type: "notice", text: notice };
      if (panel) yield { type: "panel", ...panel };
      if (restart) yield { type: "restart", reason: restart };
      if (asides?.length) yield { type: "asides", notes: asides };
      if (basis) yield { type: "basis", basis };
      if (mood) yield { type: "mood", mood };
      if (context) yield { type: "context", ...context };
      if (!data) continue;
      if (data === "[DONE]") return;

      let parsed;
      try {
        parsed = JSON.parse(data);
      } catch {
        // Malformed frame -- skip it rather than killing the whole stream.
        continue;
      }

      const delta = parsed?.choices?.[0]?.delta?.content;
      if (typeof delta === "string" && delta.length > 0) {
        yield { type: "delta", text: delta };
      }
    }
  }
}
