import { activeBackend, config } from "./config.js";
import { catalogueModel } from "./model-catalogue.js";
import { currentModelId, requestModelName } from "./model-settings.js";
import type { Message, ToolCall, WireTool } from "./types.js";

/**
 * Client for mlx_lm.server. It speaks OpenAI's /v1/chat/completions, including
 * a `tools` parameter that it forwards to apply_chat_template — so Maple's
 * native <tool_call> format is handled server-side.
 *
 * The catch: that only works when the server's tool parsing succeeds. Maple is
 * a preview model at ~1B active params and regularly emits tool calls as raw
 * text instead of structured deltas, or emits JSON with trailing commas and
 * single quotes. Everything below the request function exists to cope with that.
 */

export interface CompletionResult {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  /** Everything the model emitted, before <think> splitting or repair. */
  rawContent: string;
  /** JSON repair altered the tool arguments — the model emitted malformed JSON. */
  repaired: boolean;
  /** A tool call was recovered from plain text because the server didn't parse it. */
  scavenged: boolean;
  /** The generation hit the token ceiling rather than finishing. Worth
   *  surfacing because of how it fails: a write_file call carrying a whole
   *  file gets cut mid-string, mlx-lm cannot parse it, and the call is
   *  DROPPED — so the turn arrives as an empty reply with no sign of why. */
  truncated: boolean;
}

interface StreamHandlers {
  onContent?(delta: string): void;
  onReasoning?(delta: string): void;
}

export interface CompleteOptions {
  maxTokens?: number;
  /**
   * Override the sampling temperature for this one call.
   *
   * The default comes from config and suits open generation. Classification
   * does not want sampling at all: the router picking a specialist at
   * temperature 1.0 was measurably a dice roll — the same request routed
   * differently run to run — and a wrong route sends the request to a
   * specialist without the tools to serve it. Classifiers pass 0.
   */
  temperature?: number;
  /**
   * false pre-closes the model's <think> block through the chat template, so
   * generation starts where the answer goes. The template patch that makes
   * this possible lives in scripts/patch-runtime.mjs; against an unpatched
   * template the kwarg is simply unknown and thinking proceeds as before.
   */
  enableThinking?: boolean;
  /**
   * Resolved directory of a LoRA adapter to serve this call with — a path
   * that already passed adapterPathFor's existence checks, not a name.
   * Sent as `adapters` (the server's field name). The server treats a
   * changed adapter as a model switch and reloads, so callers should keep
   * this stable within a turn.
   */
  adapter?: string;
}

export async function complete(
  messages: Message[],
  tools: WireTool[],
  handlers: StreamHandlers = {},
  signal?: AbortSignal,
  opts: CompleteOptions = {},
): Promise<CompletionResult> {
  const body: Record<string, unknown> = {
    // Through the setting, not config: the served model can change at runtime
    // and requests must name the one actually loaded.
    model: requestModelName(),
    messages: messages.map(stripInternalFields),
    temperature: opts.temperature ?? config.temperature,
    top_p: config.topP,
    stream: true,
  };

  // Always an explicit positive cap. mlx-lm once read -1 as "no limit", but it
  // now validates max_tokens >= 0 and raises from inside the request handler,
  // killing the connection — the caller gets "fetch failed" with no status code
  // and nothing in it points at max_tokens. Every backend accepts a positive
  // value, so there is no longer a reason to vary this per backend.
  body.max_tokens = opts.maxTokens ?? config.maxTokens;
  if (opts.enableThinking === false) {
    body.chat_template_kwargs = { enable_thinking: false };
  }
  if (opts.adapter) body.adapters = opts.adapter;

  if (tools.length > 0) body.tools = toolsFor({ openObjects: enforcesSchema() }, tools);

  const res = await fetch(`${config.modelBaseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => "");
    throw new ModelUnreachableError(
      `Model server returned ${res.status}. ${detail.slice(0, 300)}`,
    );
  }

  return consumeStream(res.body, handlers, tools);
}

export class ModelUnreachableError extends Error {}

/**
 * Whether the server about to be asked turns a tool's schema into a
 * grammar. Every backend but Enio's own says so in its row; Enio's own does
 * when the model it is serving is one llama.cpp serves, which is why this
 * is asked per request and not read off the backend once.
 */
export function enforcesSchema(): boolean {
  return activeBackend().openObjects || catalogueModel(currentModelId())?.runtime === "llamacpp";
}

/**
 * The tools as this backend is sent them.
 *
 * An argument can be an object whose fields nobody can list ahead of time:
 * "values" on add_record holds the fields of whichever app the turn is in.
 * It is declared as an object with no fields named. A server that holds the
 * model to the schema reads that as an object that takes none. llama.cpp
 * writes a grammar from it, and on that backend every form came back as
 * values: {} — a turn that should have ended on a filled card ended on eight
 * empty calls (8 of 23 on app-bench; 22 of 23 once the argument said it was
 * open). mlx-lm does not enforce the schema, which is why nothing showed it.
 *
 * So the argument says it takes any field, everywhere but on the server
 * Enio manages. Not there, because the schema is also text the model reads:
 * with the three words added the 4B went from 22 of 23 to 20 of 23 on the
 * same bench, on two passes, and with the empty field list taken out
 * instead it kept its count and missed a different case. Those are a few
 * passes of a bench that does not repeat itself exactly, so they are a
 * reason for care and not a measure of harm; leaving what the measured
 * model is sent as it was measured needs no measure. One level only, and
 * an argument that already says whether it is open is left alone.
 */
export function toolsFor(backend: { openObjects: boolean }, tools: WireTool[]): WireTool[] {
  if (!backend.openObjects) return tools;
  return tools.map((tool) => {
    const args = tool.function.parameters.properties;
    if (!Object.values(args).some(namesNoField)) return tool;
    const opened = Object.fromEntries(Object.entries(args).map(([key, arg]) => [key, namesNoField(arg) ? { ...arg, additionalProperties: true } : arg]));
    return { ...tool, function: { ...tool.function, parameters: { ...tool.function.parameters, properties: opened } } };
  });
}

function namesNoField(arg: unknown): arg is Record<string, unknown> {
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) return false;
  const schema = arg as Record<string, unknown>;
  if (schema.type !== "object" || Object.hasOwn(schema, "additionalProperties")) return false;
  const fields = schema.properties;
  return fields === undefined || (typeof fields === "object" && fields !== null && Object.keys(fields).length === 0);
}

/** Drop fields the server doesn't understand before sending. */
function stripInternalFields(m: Message): Record<string, unknown> {
  const out: Record<string, unknown> = { role: m.role, content: m.content ?? "" };
  if (m.tool_calls?.length) out.tool_calls = m.tool_calls;
  if (m.tool_call_id) out.tool_call_id = m.tool_call_id;
  if (m.name) out.name = m.name;
  return out;
}

async function consumeStream(
  stream: ReadableStream<Uint8Array>,
  handlers: StreamHandlers,
  /** Carried only so a call written out as prose can be matched against the
   *  tools that actually exist, never against a name the model invented. */
  tools: WireTool[] = [],
): Promise<CompletionResult> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const partials = new Map<number, { id: string; name: string; args: string }>();
  let truncated = false;

  let raw = "";
  let buffer = "";

  // <think>...</think> arrives interleaved with real content, split across
  // arbitrary chunk boundaries, so it has to be tracked as a running state.
  const think = new ThinkSplitter();

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === "[DONE]") continue;

      let event: any;
      try {
        event = JSON.parse(payload);
      } catch {
        continue; // a truncated frame; the next read will carry the rest
      }

      if (event?.choices?.[0]?.finish_reason === "length") truncated = true;

      const delta = event?.choices?.[0]?.delta;
      if (!delta) continue;

      if (typeof delta.content === "string" && delta.content.length > 0) {
        raw += delta.content;
        const { visible, reasoning } = think.push(delta.content);
        if (visible) handlers.onContent?.(visible);
        if (reasoning) handlers.onReasoning?.(reasoning);
      }

      // Some builds surface reasoning as its own field rather than <think>
      // tags, and they disagree on the name: DeepSeek-style servers send
      // reasoning_content, while the mlx-lm build Maple runs on sends
      // reasoning. Only the first was handled, so with Maple this branch never
      // fired -- reasoning was silently dropped, traces recorded none, and
      // anything watching the model think saw nothing happening at all.
      const reasoningDelta =
        typeof delta.reasoning_content === "string"
          ? delta.reasoning_content
          : typeof delta.reasoning === "string"
            ? delta.reasoning
            : null;
      if (reasoningDelta) {
        think.absorbReasoning(reasoningDelta);
        handlers.onReasoning?.(reasoningDelta);
      }

      for (const tc of delta.tool_calls ?? []) {
        const idx = tc.index ?? 0;
        const slot = partials.get(idx) ?? { id: "", name: "", args: "" };
        if (tc.id) slot.id = tc.id;
        if (tc.function?.name) slot.name += tc.function.name;
        if (tc.function?.arguments) slot.args += tc.function.arguments;
        partials.set(idx, slot);
      }
    }
  }

  let repaired = false;
  let scavenged = false;

  let toolCalls: ToolCall[] = [...partials.entries()]
    .sort(([a], [b]) => a - b)
    .map(([i, p], n) => {
      const fixed = repairJson(p.args);
      // Whitespace-only differences aren't worth flagging; anything else means
      // the model produced JSON that would not have parsed.
      if (p.args.trim() && fixed !== p.args.trim()) repaired = true;
      return {
        id: p.id || `call_${n}`,
        type: "function" as const,
        function: { name: p.name, arguments: fixed },
      };
    })
    .filter((t) => t.function.name.length > 0);

  let content = think.visibleText();

  // Fallback path: the server didn't parse the tool call, so it came through as
  // literal text. Recover it and strip it out of what the user sees.
  if (toolCalls.length === 0) {
    const recovered = scavengeToolCalls(content, tools, !truncated);
    if (recovered.calls.length > 0) {
      toolCalls = recovered.calls;
      content = recovered.remaining;
      scavenged = true;
    }
  }

  return {
    content: content.trim(),
    reasoning: think.reasoningText(),
    toolCalls,
    rawContent: raw,
    repaired,
    scavenged,
    truncated,
  };
}

/**
 * Splits a token stream into visible content and <think> reasoning, tolerating
 * tags that straddle chunk boundaries.
 */
class ThinkSplitter {
  private visible = "";
  private reasoning = "";
  private pending = "";
  private inThink = false;

  push(chunk: string): { visible: string; reasoning: string } {
    this.pending += chunk;
    let emittedVisible = "";
    let emittedReasoning = "";

    for (;;) {
      if (!this.inThink) {
        const open = this.pending.indexOf("<think>");
        if (open === -1) {
          // Hold back anything that might be the start of a split "<think>".
          const safe = this.pending.length - partialTagLength(this.pending, "<think>");
          if (safe > 0) {
            const text = this.pending.slice(0, safe);
            this.visible += text;
            emittedVisible += text;
            this.pending = this.pending.slice(safe);
          }
          break;
        }
        const text = this.pending.slice(0, open);
        this.visible += text;
        emittedVisible += text;
        this.pending = this.pending.slice(open + 7);
        this.inThink = true;
      } else {
        const close = this.pending.indexOf("</think>");
        if (close === -1) {
          const safe = this.pending.length - partialTagLength(this.pending, "</think>");
          if (safe > 0) {
            const text = this.pending.slice(0, safe);
            this.reasoning += text;
            emittedReasoning += text;
            this.pending = this.pending.slice(safe);
          }
          break;
        }
        const text = this.pending.slice(0, close);
        this.reasoning += text;
        emittedReasoning += text;
        this.pending = this.pending.slice(close + 8);
        this.inThink = false;
      }
    }

    return { visible: emittedVisible, reasoning: emittedReasoning };
  }

  absorbReasoning(text: string): void {
    this.reasoning += text;
  }

  /** Flush whatever is still held back. An unclosed <think> means the model ran
   *  out of tokens mid-thought; treat the remainder as reasoning, not content. */
  visibleText(): string {
    if (!this.inThink && this.pending) {
      this.visible += this.pending;
      this.pending = "";
    }
    return this.visible;
  }

  reasoningText(): string {
    if (this.inThink && this.pending) {
      this.reasoning += this.pending;
      this.pending = "";
    }
    return this.reasoning;
  }
}

/** How many trailing chars of `s` could be the beginning of `tag`. */
function partialTagLength(s: string, tag: string): number {
  const max = Math.min(s.length, tag.length - 1);
  for (let n = max; n > 0; n--) {
    if (s.endsWith(tag.slice(0, n))) return n;
  }
  return 0;
}

/**
 * Recover tool calls the server handed back as plain text.
 *
 * Two shapes, and the second was found the hard way. The first is Maple's
 * <tool_call> block arriving unparsed. The second is a model that simply
 * *writes the call out*: a reply that fabricated opening the Calculator ended
 * with the line `open_app "Calculator"` -- it knew the tool and the argument
 * and put them in prose, so the intent was complete and only the envelope was
 * missing.
 *
 * The bare form is deliberately strict, because turning prose into actions is
 * the one mistake here that costs more than missing the call. It matches only
 * a line that is *nothing but* a known tool name and its argument, so
 * "you can use open_app to open it" is left alone. A bare quoted string maps
 * to the schema's single required property and nothing else -- with two
 * required properties there is no way to know which was meant, so it is not
 * guessed at.
 */
function scavengeToolCalls(
  text: string,
  tools: WireTool[] = [],
  complete = true,
): { calls: ToolCall[]; remaining: string } {
  const calls: ToolCall[] = [];
  const remaining = text.replace(
    /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g,
    (_match, inner: string) => {
      try {
        const parsed = JSON.parse(repairJson(inner));
        if (typeof parsed?.name === "string") {
          calls.push({
            id: `call_scavenged_${calls.length}`,
            type: "function",
            function: {
              name: parsed.name,
              arguments: JSON.stringify(parsed.arguments ?? parsed.parameters ?? {}),
            },
          });
        }
      } catch {
        /* unparseable — leave it out and let the loop tell the model */
      }
      return "";
    },
  );
  if (calls.length > 0) return { calls, remaining };

  return scavengeBareCalls(remaining, tools, complete);
}

/**
 * `tool_name key="value" key=value`, when that is the WHOLE reply.
 *
 * The third shape, also found by watching: asked to send a note, the 4B
 * answered with the single line
 * `send_email to=ana@example.net subject="Meeting Update" body="…"` and
 * that line was the reply. The tool, every required argument and their
 * values were right; only the envelope was missing.
 *
 * Stricter than the two forms above, because this one carries a whole
 * action in its arguments and the same text is also how a model SHOWS a
 * call it wants agreement for:
 *
 * - The reply is the call and nothing else. One line of it among prose
 *   ("Here is what I intend to send: … Shall I?") is a thing being shown,
 *   and is left as text; so is one in backticks or a list.
 * - Every key is a property of that tool, none twice, every required one
 *   present, numbers and booleans as the schema types them.
 * - A value is quoted, or one unbroken token that does not end in
 *   sentence punctuation ("query=invoice." is prose).
 * - A backslash in a quoted value is taken only before a quote or another
 *   backslash. `\n` could be a line break in a message or two characters
 *   of a path or a regex, and guessing either way rewrites what the model
 *   wrote; that reply is left as text.
 * - Not from a reply that was cut off: its last token may be half a value.
 * - Not with a typographic quote, a placeholder or an ellipsis where a
 *   value should be, an empty required value, or an argument that is not
 *   a string, a number or a boolean.
 */
function keyValueCall(text: string, byName: Map<string, WireTool>): ToolCall["function"] | null {
  const head = /^\s*([a-z_][a-z0-9_]{0,63})[ \t]+(?=[a-z_])/i.exec(text);
  const tool = head && byName.get(head[1]!);
  if (!head || !tool) return null;
  const schema = tool.function.parameters as { properties?: Record<string, { type?: unknown }>; required?: unknown };
  const properties = schema.properties ?? {};
  const args: Record<string, unknown> = {};
  const pair = /[ \t]*([a-z_][a-z0-9_]{0,63})=("(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|[^\s,"'`)]+)/iy;
  let at = head[0].length;
  let bareLast = "";
  for (;;) {
    pair.lastIndex = at;
    const m = pair.exec(text);
    if (!m) break;
    const key = m[1]!;
    if (!Object.hasOwn(properties, key) || Object.hasOwn(args, key)) return null;
    const raw = m[2]!;
    const quoted = raw[0] === '"' || raw[0] === "'";
    if (quoted && raw.replace(/\\["'\\]/g, "").includes("\\")) return null;
    const value = quoted ? raw.slice(1, -1).replace(/\\(["'\\])/g, "$1") : raw;
    bareLast = quoted ? "" : raw;
    // A bare token that is really a typographic quote, a placeholder or
    // an ellipsis is the model writing ABOUT a call: subject=“Late”,
    // subject=<subject>, body=…
    if (!quoted && /^[\u201C\u201D\u2018\u2019\u00AB<\u2026]/.test(raw)) return null;
    const type = properties[key]?.type;
    // Only the kinds a single token can be. A list, an object or a union
    // would be handed a string.
    if (type !== "string" && type !== "number" && type !== "integer" && type !== "boolean") return null;
    if (type === "number" || type === "integer") {
      if (!/^-?\d+(?:\.\d+)?$/.test(value) || (type === "integer" && value.includes("."))) return null;
      args[key] = Number(value);
    } else if (type === "boolean") {
      if (value !== "true" && value !== "false") return null;
      args[key] = value === "true";
    } else {
      args[key] = value;
    }
    at = pair.lastIndex;
  }
  if (text.slice(at).trim() !== "" || /[.?!;:]$/.test(bareLast)) return null;
  const required = Array.isArray(schema.required) ? schema.required : [];
  if (Object.keys(args).length === 0 || !required.every((r) => typeof r === "string" && Object.hasOwn(args, r) && args[r] !== "")) return null;
  return { name: head[1]!, arguments: JSON.stringify(args) };
}

/**
 * `tool_name Value`, unquoted, when that is the WHOLE reply.
 *
 * The fourth shape, watched on the 4B three times in three: asked to
 * "write a note with my grocery list" the operator's entire reply was
 * `open_app Notes`, and asked to "open chrome and check my email there",
 * `open_app Chrome`. The quoted form of the same line was already
 * recovered; without the quotes it was shown to the person as the answer.
 *
 * As narrow as the others: the reply is that one line and nothing else,
 * the tool takes exactly one required argument and it is a string, and
 * what follows the name is a short value, not a sentence -- at most four
 * words, no closing punctuation, no quote, bracket or `=`, and not the
 * start of a remark about the tool ("open_app is the tool that opens
 * apps", "web_search for the weather would work").
 */
function bareWordCall(text: string, byName: Map<string, WireTool>): ToolCall["function"] | null {
  const m = /^\s*([a-z_][a-z0-9_]{0,63})[ \t]+(\S[^\n]{0,58})\s*$/i.exec(text);
  const tool = m && byName.get(m[1]!);
  if (!m || !tool) return null;
  const schema = tool.function.parameters as { properties?: Record<string, { type?: unknown }>; required?: unknown };
  const required = Array.isArray(schema.required) ? schema.required : [];
  if (required.length !== 1 || typeof required[0] !== "string") return null;
  if (schema.properties?.[required[0]]?.type !== "string") return null;
  const value = m[2]!.trim();
  if (value.split(/\s+/).length > 4) return null;
  if (/[.?!;:,]$/.test(value) || /["'`=(){}[\]<>\u201C\u201D\u2018\u2019\u00AB\u2026]/.test(value)) return null;
  if (/^(?:is|are|was|were|can|could|will|would|should|might|may|to|for|and|or|then|if|tool|call|with|on|in)\b/i.test(value)) return null;
  return { name: m[1]!, arguments: JSON.stringify({ [required[0]]: value }) };
}

/**
 * `tool_name:` and a JSON object under it, when that is the WHOLE reply.
 *
 * The fifth shape, watched on the 4B: sent back to propose, the
 * operator's whole reply to "Can you open Safari for me?" was
 * `propose_plan:` on one line and the plan's JSON on the next, every
 * argument right. The line form below takes `tool_name {json}` on one
 * line only, so this one was shown as the reply. Whole reply only, a
 * known tool, and an object that parses; a fence round the object is
 * the model's markdown and is taken off by `repairJson`. One line of it
 * among prose is a thing being shown, and stays text.
 */
function namedObjectCall(text: string, byName: Map<string, WireTool>): ToolCall["function"] | null {
  const m = /^`?([a-z_][a-z0-9_]{0,63})`?[ \t]*:?[ \t]*\r?\n\s*((?:```(?:json)?\s*)?\{[\s\S]*\}(?:\s*```)?)$/i.exec(text.trim());
  if (!m || !byName.has(m[1]!)) return null;
  try {
    const args = JSON.parse(repairJson(m[2]!)) as unknown;
    if (!args || typeof args !== "object" || Array.isArray(args)) return null;
    return { name: m[1]!, arguments: JSON.stringify(args) };
  } catch {
    return null;
  }
}

/**
 * The plan's JSON alone, with no name over it, when that is the WHOLE
 * reply.
 *
 * The sixth shape, watched on the 4B in the owner's window: sent back to
 * propose for "make a new TextEdit document that says hello", the
 * operator's whole reply was the plan as one JSON object, summary and
 * four right steps, and the turn ended on "I did not manage to write the
 * steps". Only for the plan tool, by name: its call runs nothing and ends
 * on a card a person reads, where a bare object read as `write_file`
 * would be a file written because somebody asked to see some JSON. Whole
 * reply only, a summary that is text and steps that are a list of
 * objects with at least one in it; anything else stays text.
 */
const PLAN_TOOL = "propose_plan";
function barePlanCall(text: string, byName: Map<string, WireTool>): ToolCall["function"] | null {
  if (!byName.has(PLAN_TOOL)) return null;
  const m = /^((?:```(?:json)?\s*)?\{[\s\S]*\}(?:\s*```)?)$/i.exec(text.trim());
  if (!m) return null;
  try {
    const args = JSON.parse(repairJson(m[1]!)) as { summary?: unknown; steps?: unknown } | null;
    if (!args || typeof args !== "object" || Array.isArray(args)) return null;
    if (typeof args.summary !== "string" || args.summary.trim() === "") return null;
    const steps = args.steps;
    if (!Array.isArray(steps) || steps.length === 0) return null;
    if (!steps.every((s) => s && typeof s === "object" && !Array.isArray(s))) return null;
    return { name: PLAN_TOOL, arguments: JSON.stringify(args) };
  } catch {
    return null;
  }
}

/** A line that is only `tool_name {json}` or `tool_name "arg"`, or a
 *  whole reply that is `tool_name key="value"`, `tool_name Value` or
 *  `tool_name:` with its JSON under it, or the plan's JSON alone. */
function scavengeBareCalls(
  text: string,
  tools: WireTool[],
  complete: boolean,
): { calls: ToolCall[]; remaining: string } {
  if (tools.length === 0) return { calls: [], remaining: text };
  const byName = new Map(tools.map((t) => [t.function.name, t]));
  const calls: ToolCall[] = [];

  const whole = complete ? (keyValueCall(text, byName) ?? bareWordCall(text, byName) ?? namedObjectCall(text, byName) ?? barePlanCall(text, byName)) : null;
  if (whole) {
    return { calls: [{ id: "call_scavenged_0", type: "function", function: whole }], remaining: "" };
  }

  const kept = text
    .split("\n")
    .filter((line) => {
      const m = /^\s*(?:[-*]\s*)?`?([a-z_][a-z0-9_]*)`?\s*(?:\(\s*)?(\{[\s\S]*\}|"[^"]*")\s*\)?\s*[.;]?\s*$/i.exec(line);
      const tool = m && byName.get(m[1]!);
      if (!m || !tool) return true;

      let args: Record<string, unknown>;
      if (m[2]!.startsWith("{")) {
        try {
          args = JSON.parse(repairJson(m[2]!));
        } catch {
          return true;
        }
      } else {
        // A bare string only resolves against a single required property.
        const schema = tool.function.parameters as { required?: unknown };
        const required = Array.isArray(schema.required) ? schema.required : [];
        if (required.length !== 1 || typeof required[0] !== "string") return true;
        args = { [required[0]]: m[2]!.slice(1, -1) };
      }

      calls.push({
        id: `call_scavenged_${calls.length}`,
        type: "function",
        function: { name: m[1]!, arguments: JSON.stringify(args) },
      });
      return false;
    })
    .join("\n");

  return { calls, remaining: kept };
}

/**
 * Best-effort cleanup of the JSON small models actually produce. Only touches
 * things that are unambiguously wrong; returns the input untouched if it already
 * parses, so well-behaved output is never mangled.
 */
export function repairJson(input: string): string {
  const text = input.trim();
  if (!text) return "{}";
  try {
    JSON.parse(text);
    return text;
  } catch {
    /* fall through and try to fix it */
  }

  // Strip markdown fences the model sometimes wraps around JSON. The closing
  // one is not a regex: /\s*```$/ starts again at every character of a run of
  // white space, and a reply with 50,000 line breaks in it held the whole
  // process for seconds. The text is already trimmed, so the fence is its end.
  let raw = text.replace(/^```(?:json)?\s*/i, "");
  if (raw.endsWith("```")) raw = raw.slice(0, -3).trimEnd();

  const s = mendOutsideStrings(raw);
  try {
    JSON.parse(s);
    return s;
  } catch {
    /* keep going */
  }

  // Single-quoted keys and values, but only when there are no double quotes to
  // confuse — converting blindly would corrupt apostrophes inside strings.
  // The quotes are swapped before the mending, so that what was inside a
  // single-quoted string is as safe from it as what is inside a double-quoted one.
  if (!raw.includes('"')) {
    const swapped = mendOutsideStrings(raw.replace(/'/g, '"'));
    try {
      JSON.parse(swapped);
      return swapped;
    } catch {
      /* keep going */
    }
  }

  // Last resort: the outermost balanced {...} span. Cut out first and mended
  // after, so a stray quote in the sentence before it cannot turn the
  // object's own strings inside out for the mending.
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start !== -1 && end > start) {
    const slice = mendOutsideStrings(raw.slice(start, end + 1));
    try {
      JSON.parse(slice);
      return slice;
    } catch {
      /* give up */
    }
  }

  return "{}";
}

/**
 * The two mends that rewrite text: a trailing comma before a closing brace
 * or bracket, and Python's None / True / False. Each is right only where
 * JSON has no text of its own, so every "..." span is copied through as it
 * came (a backslash keeps the character after it) and only what lies
 * between is mended.
 *
 * Run over the whole reply they also rewrote what the strings said: one
 * trailing comma anywhere, and a choice whose options were "None", "Mild"
 * and "Severe" was stored with an option called "null", "True or False"
 * became "true or false", and a file written by a tool call lost the
 * Python in it. Nothing said so, because the result parsed.
 */
function mendOutsideStrings(text: string): string {
  const mend = (bare: string): string =>
    bare
      .replace(/,\s*([}\]])/g, "$1")
      .replace(/\bNone\b/g, "null")
      .replace(/\bTrue\b/g, "true")
      .replace(/\bFalse\b/g, "false");
  let out = "";
  let from = 0;
  for (let open = text.indexOf('"'); open !== -1; open = text.indexOf('"', from)) {
    out += mend(text.slice(from, open));
    let close = open + 1;
    while (close < text.length && text[close] !== '"') close += text[close] === "\\" ? 2 : 1;
    // A string that never closes runs to the end, and is left alone too.
    from = Math.min(close + 1, text.length);
    out += text.slice(open, from);
  }
  return out + mend(text.slice(from));
}

/** Cheap liveness check so the CLI can give a useful error instead of ECONNREFUSED. */
export async function serverIsUp(): Promise<boolean> {
  try {
    const res = await fetch(`${config.modelBaseUrl}/models`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return false;
    // A 200 is not a model server. Docker Desktop held 127.0.0.1:8080 for a
    // container and answered every probe with a 200 of something else;
    // `enio up` declared a server running that did not exist, and every
    // gate that asked "is the server up" got a yes. The OpenAI-compatible
    // shape is a JSON object with a `data` array — ask for that. Ollama
    // with nothing pulled answers `data: null` under `object: "list"`: a
    // server with no models, which is up, so that what is missing is said
    // as the model and not as a server to start a second copy of. The
    // window asks the same in desktop/model-server.js, held to this by
    // model-server.test.ts.
    const body = (await res.json().catch(() => null)) as { object?: unknown; data?: unknown } | null;
    return Boolean(body && (Array.isArray(body.data) || (body.object === "list" && body.data === null)));
  } catch {
    return false;
  }
}
