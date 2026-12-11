import { chatProvider, openChat } from "./cloud.js";
import type { ToolCall, WireTool } from "./types.js";

/**
 * One round of a chat turn, asked of a cloud model.
 *
 * With chat by a provider turned on (cloudChat in cloud.ts), a turn of a
 * conversation is answered by that provider's model in place of Enio's
 * own. This file is the wire: it writes the conversation and Enio's tools
 * in the provider's form, reads back text and tool calls, and nothing
 * else. It runs no tool and decides nothing. The calls it returns are run
 * by the turn loop through the same chokepoint and the same checks as a
 * call from Enio's own model (agent.ts), and the key never reaches this
 * file: openChat sends the request and hands the answer back unread.
 *
 * Two request shapes, each read from its provider's own reference
 * (December 2026) and neither assumed from the other:
 *
 * - Anthropic's Messages. A call is a `tool_use` block whose input
 *   streams as `input_json_delta` fragments; its result goes back as a
 *   `tool_result` block in a user message, all results of one round in
 *   ONE message. The assistant's blocks are sent back exactly as they
 *   came, thinking blocks and their signatures included: the API checks
 *   that nothing before them changed.
 * - Chat completions (OpenAI, and Google's endpoint for AI Studio keys).
 *   A call is an entry of `tool_calls` whose `arguments` stream as string
 *   fragments keyed by `index`; its result is a `tool` message naming the
 *   call. Whatever else a call carried is sent back with it untouched,
 *   which is where Google keeps what it needs to see again.
 *
 * Because of that first point a turn's conversation is append-only here:
 * the system text, the tool list and every earlier entry are the same
 * bytes on each round of a turn. Nothing in this file edits an entry, and
 * the loop that calls it must not either. It is also what lets the
 * provider reuse what it has already read.
 */

/** Who would answer a turn through this provider: its name as the person
 *  knows it and the model they set. Null for one that cannot. */
export const answeredBy = (provider: string): { id: string; name: string; model: string } | null => chatProvider(provider);

/** One entry of the conversation as a provider is shown it. */
export type ChatEntry =
  | { role: "user"; text: string }
  | {
      role: "assistant";
      text: string;
      calls: ToolCall[];
      /** The provider's own form of this message, when it wrote it this
       *  turn: sent back as it came. Absent for a reply from an earlier
       *  turn, which reaches this one as text. */
      native?: unknown;
    }
  | { role: "result"; id: string; name: string; text: string };

export interface ChatConversation {
  system: string;
  tools: WireTool[];
  entries: ChatEntry[];
}

export type ChatRound =
  | {
      ok: true;
      text: string;
      calls: ToolCall[];
      /**
       * Why the round ended. `calls`: the model wants its tools run.
       * `length`: it ran out of room, and any call it was writing is not
       * run, because half an argument is not the argument. `declined`:
       * the provider refused. `unfinished`: the answer simply stopped.
       */
      state: "done" | "calls" | "length" | "declined" | "unfinished";
      /** This round as an entry, to append before the results. */
      entry: ChatEntry;
      label: string;
      model: string;
    }
  | { ok: false; error: string };

/**
 * Room for one round's answer on the Messages form, which requires a
 * ceiling. It is streamed, so a large one costs nothing in waiting; on a
 * model that thinks before it answers a small one is spent before any
 * text arrives. Chat completions is sent none and uses the model's own.
 */
const ROUND_TOKENS = 32000;

/** The most that is shown of what a provider said when it failed. */
const ERROR_MAX = 240;

const said = (value: unknown): string => String((value as { message?: unknown } | undefined)?.message ?? value ?? "an error");

/** Ask the provider for the next round of this conversation. */
export async function chatRound(provider: string, convo: ChatConversation, onText?: (delta: string) => void, signal?: AbortSignal): Promise<ChatRound> {
  const opened = await openChat(provider, (model, style, whole) => (style === "messages" ? messagesBody(model, convo) : chatBody(model, convo, whole)), signal);
  if (!opened.ok) return opened;
  const { res, label, model, clean } = opened;
  const fail = (error: string): ChatRound => ({ ok: false, error: clean(error).replace(/\s+/g, " ").trim().slice(0, ERROR_MAX) });
  try {
    const read = opened.style === "messages" ? await readMessages(res, onText) : opened.whole ? await readWholeChat(res, onText) : await readChat(res, onText);
    if (read.failed) return fail(`${label} stopped with an error: ${read.failed}`);
    const state = read.state === "calls" && read.calls.length === 0 ? "unfinished" : read.state;
    if (state === "unfinished" && !read.text.trim() && read.calls.length === 0) return fail(`${label} stopped before it answered.`);
    return { ok: true, text: read.text, calls: state === "calls" ? read.calls : [], state, entry: { role: "assistant", text: read.text, calls: state === "calls" ? read.calls : [], native: read.native }, label, model };
  } catch (err) {
    if (signal?.aborted) return { ok: false, error: "cancelled" };
    return fail(`The answer from ${label} did not arrive whole: ${(err as Error).message}`);
  }
}

interface Read {
  text: string;
  calls: ToolCall[];
  state: "done" | "calls" | "length" | "declined" | "unfinished";
  native: unknown;
  failed: string;
}

/* ───────────────────────────────────────────────── Anthropic Messages ── */

type Block = Record<string, unknown>;

/** A text block the API would refuse: it takes no empty one. */
const written = (text: string, otherwise: string): string => (text.trim() ? text : otherwise);

function messagesBody(model: string, convo: ChatConversation): unknown {
  const messages: Array<{ role: "user" | "assistant"; content: Block[] }> = [];
  for (const entry of convo.entries) {
    if (entry.role === "assistant") {
      const content = Array.isArray(entry.native)
        ? (entry.native as Block[])
        : [
            ...(entry.text.trim() ? [{ type: "text", text: entry.text }] : []),
            ...entry.calls.map((c) => ({ type: "tool_use", id: c.id, name: c.function.name, input: inputOf(c.function.arguments) })),
          ];
      if (content.length > 0) messages.push({ role: "assistant", content });
      continue;
    }
    const block: Block =
      entry.role === "user"
        ? { type: "text", text: written(entry.text, "(nothing typed)") }
        : { type: "tool_result", tool_use_id: entry.id, content: written(entry.text, "(no output)") };
    // Every result of one round in one message, and what a person typed
    // after a reply in the next: the form the reference gives.
    const last = messages.at(-1);
    if (last?.role === "user") last.content.push(block);
    else messages.push({ role: "user", content: [block] });
  }
  // The provider keeps what it has read up to a mark and reads on from
  // there: one after the tools, which change least; one after the system
  // text, which changes when memory does; one on the newest message, so
  // each round of a turn reads only what the round before added. The
  // mark is not part of what the model reads. Fresh objects each time:
  // an entry's own blocks are never written on.
  const mark = { cache_control: { type: "ephemeral" } };
  const tail = messages.at(-1);
  if (tail && tail.role === "user") tail.content = [...tail.content.slice(0, -1), { ...tail.content.at(-1)!, ...mark }];
  return {
    model,
    max_tokens: ROUND_TOKENS,
    stream: true,
    system: [{ type: "text", text: convo.system, ...mark }],
    ...(convo.tools.length > 0
      ? {
          tools: convo.tools.map((t, i) => ({
            name: t.function.name,
            description: t.function.description,
            input_schema: t.function.parameters,
            ...(i === convo.tools.length - 1 ? mark : {}),
          })),
        }
      : {}),
    messages,
  };
}

const inputOf = (args: string): unknown => {
  try {
    const parsed = JSON.parse(args || "{}") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

/**
 * A streamed Messages answer: a block opens (`content_block_start`), is
 * filled by deltas, and closes; `message_delta` says why the message
 * stopped. Each block is kept as it was sent, with its deltas added to
 * the field they name, so that what goes back next round is what came.
 * A kind of block or delta this does not know is kept and left alone.
 */
async function readMessages(res: Response, onText?: (delta: string) => void): Promise<Read> {
  const blocks: Block[] = [];
  const partial: string[] = [];
  const unparsed = new Map<Block, string>();
  let stop = "";
  let failed = "";
  await eachEvent(res, (event) => {
    const at = typeof event.index === "number" ? event.index : -1;
    if (event.type === "content_block_start" && at >= 0 && event.content_block && typeof event.content_block === "object") {
      blocks[at] = { ...(event.content_block as Block) };
      partial[at] = "";
    } else if (event.type === "content_block_delta" && blocks[at]) {
      const block = blocks[at]!;
      const delta = (event.delta ?? {}) as { type?: string; text?: unknown; thinking?: unknown; signature?: unknown; partial_json?: unknown };
      if (delta.type === "text_delta" && typeof delta.text === "string") {
        block.text = String(block.text ?? "") + delta.text;
        onText?.(delta.text);
      } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") block.thinking = String(block.thinking ?? "") + delta.thinking;
      else if (delta.type === "signature_delta" && typeof delta.signature === "string") block.signature = String(block.signature ?? "") + delta.signature;
      else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") partial[at] += delta.partial_json;
    } else if (event.type === "content_block_stop" && blocks[at]?.type === "tool_use") {
      const block = blocks[at]!;
      const json = partial[at] ?? "";
      try {
        const parsed = JSON.parse(json || "{}") as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
        block.input = parsed;
      } catch {
        // Kept as it was written, so the loop's own check says what was
        // wrong with it; the block goes back with no input.
        block.input = {};
        unparsed.set(block, json);
      }
    } else if (event.type === "message_delta") {
      const reason = (event.delta as { stop_reason?: unknown } | undefined)?.stop_reason;
      if (typeof reason === "string") stop = reason;
    } else if (event.type === "error") failed = said(event.error);
  });
  const whole = blocks.filter(Boolean);
  const calls: ToolCall[] = whole
    .filter((b) => b.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string")
    .map((b) => ({ id: b.id as string, type: "function", function: { name: b.name as string, arguments: unparsed.get(b) ?? JSON.stringify(b.input ?? {}) } }));
  const text = whole
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string)
    .join("");
  const state: Read["state"] =
    stop === "refusal" ? "declined" : stop === "max_tokens" ? "length" : stop === "tool_use" ? "calls" : stop === "end_turn" || stop === "stop_sequence" ? "done" : "unfinished";
  // A round cut off mid-call is not sent back with the call in it: a
  // tool_use with no result after it is refused, and no result is coming.
  const kept = whole.filter((b) => !(b.type === "text" && !String(b.text ?? "").trim()) && (state === "calls" || b.type !== "tool_use"));
  return { text, calls, state, native: kept, failed };
}

/* ─────────────────────────────────────────────────── chat completions ── */

function chatBody(model: string, convo: ChatConversation, whole: boolean): unknown {
  const messages: unknown[] = [{ role: "system", content: convo.system }];
  for (const entry of convo.entries) {
    if (entry.role === "user") messages.push({ role: "user", content: written(entry.text, "(nothing typed)") });
    else if (entry.role === "result") messages.push({ role: "tool", tool_call_id: entry.id, content: written(entry.text, "(no output)") });
    else if (entry.native && typeof entry.native === "object") messages.push(entry.native);
    else if (entry.text.trim() || entry.calls.length > 0) messages.push({ role: "assistant", content: entry.text || null, ...(entry.calls.length > 0 ? { tool_calls: entry.calls } : {}) });
  }
  return { model, stream: !whole, messages, ...(convo.tools.length > 0 ? { tools: convo.tools } : {}) };
}

type RawCall = Record<string, unknown> & { id?: unknown; function?: { name?: unknown; arguments?: unknown } };

/** The calls of a chat-completions answer as Enio runs them, and as they
 *  go back: each with an id, and with everything else it carried. */
function chatCalls(raw: RawCall[]): { calls: ToolCall[]; echoed: RawCall[] } {
  const echoed = raw.filter(Boolean).map((call, i) => {
    const fn = call.function ?? {};
    const args = typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {});
    return { ...call, id: typeof call.id === "string" && call.id ? call.id : `call_${i + 1}`, type: "function", function: { ...fn, name: String(fn.name ?? ""), arguments: args } };
  });
  return { calls: echoed.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.function.name, arguments: c.function.arguments || "{}" } })), echoed };
}

function chatRead(text: string, raw: RawCall[], finish: string, refused: boolean, failed: string): Read {
  const { calls, echoed } = chatCalls(raw);
  const state: Read["state"] =
    refused || finish === "content_filter" ? "declined" : finish === "length" ? "length" : calls.length > 0 ? "calls" : finish === "stop" ? "done" : "unfinished";
  const native = { role: "assistant", content: text || null, ...(state === "calls" ? { tool_calls: echoed } : {}) };
  return { text, calls, state, native, failed };
}

/**
 * A streamed chat-completions answer: `delta.content` is text, and each
 * entry of `delta.tool_calls` is a piece of the call at its `index`, the
 * name and the arguments arriving as string fragments.
 */
async function readChat(res: Response, onText?: (delta: string) => void): Promise<Read> {
  let text = "";
  let finish = "";
  let refused = false;
  let failed = "";
  const raw: RawCall[] = [];
  await eachEvent(res, (event) => {
    if (event.error) failed = said(event.error);
    type Choice = { delta?: { content?: unknown; refusal?: unknown; tool_calls?: unknown }; finish_reason?: unknown };
    for (const choice of (event.choices as Choice[] | undefined) ?? []) {
      const delta = choice.delta ?? {};
      if (typeof delta.content === "string" && delta.content) {
        text += delta.content;
        onText?.(delta.content);
      }
      if (typeof delta.refusal === "string" && delta.refusal) refused = true;
      for (const piece of Array.isArray(delta.tool_calls) ? (delta.tool_calls as RawCall[]) : []) {
        // By its index. A piece with none belongs to the call being
        // written, or opens the next one when it brings an id of its own.
        const at = typeof piece.index === "number" ? piece.index : piece.id && raw.length > 0 && raw.at(-1)!.id !== piece.id ? raw.length : Math.max(0, raw.length - 1);
        const call = (raw[at] ??= { function: { name: "", arguments: "" } });
        for (const [key, value] of Object.entries(piece)) {
          if (key === "index") continue;
          if (key === "function" && value && typeof value === "object") {
            const fn = value as { name?: unknown; arguments?: unknown };
            const held = call.function as { name: string; arguments: string };
            if (typeof fn.name === "string") held.name += fn.name;
            if (typeof fn.arguments === "string") held.arguments += fn.arguments;
          } else if (value !== null && value !== undefined) call[key] = value;
        }
      }
      if (typeof choice.finish_reason === "string") finish = choice.finish_reason;
    }
  });
  return chatRead(text, raw, finish, refused, failed);
}

/** A chat-completions answer that arrives in one piece. */
async function readWholeChat(res: Response, onText?: (delta: string) => void): Promise<Read> {
  const parsed = (await res.json()) as unknown;
  // Google's endpoint has been seen to wrap an error in a list.
  const body = (Array.isArray(parsed) ? parsed[0] : parsed) as { error?: unknown; choices?: Array<{ message?: { content?: unknown; refusal?: unknown; tool_calls?: unknown }; finish_reason?: unknown }> } | null;
  if (!body || typeof body !== "object") return chatRead("", [], "", false, "an answer that could not be read");
  if (body.error) return chatRead("", [], "", false, said(body.error));
  const choice = body.choices?.[0];
  const message = choice?.message ?? {};
  const text = typeof message.content === "string" ? message.content : "";
  if (text) onText?.(text);
  const raw = Array.isArray(message.tool_calls) ? (message.tool_calls as RawCall[]) : [];
  // An answer with a message in it and no reason given is an answer.
  const finish = typeof choice?.finish_reason === "string" ? choice.finish_reason : choice?.message ? "stop" : "";
  return chatRead(text, raw, finish, typeof message.refusal === "string" && message.refusal !== "", "");
}

/* ───────────────────────────────────────────────────────── the stream ── */

/** Each event of a server-sent stream as it arrives. Lines may end in
 *  CRLF, and an event may arrive split across chunks, mid-character
 *  included. */
async function eachEvent(res: Response, take: (event: Record<string, unknown>) => void): Promise<void> {
  if (!res.body) return;
  const decoder = new TextDecoder();
  let pending = "";
  const line = (raw: string) => {
    const text = raw.replace(/\r$/, "");
    if (!text.startsWith("data:")) return;
    const data = text.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let event: unknown;
    try {
      event = JSON.parse(data);
    } catch {
      return; // A line that is not JSON is not an event.
    }
    if (event && typeof event === "object") take(event as Record<string, unknown>);
  };
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    pending += decoder.decode(chunk, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const l of lines) line(l);
  }
  pending += decoder.decode();
  line(pending);
}
