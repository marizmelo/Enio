/**
 * Learn how: the one send. A cloud model is asked how a request is done on
 * this computer, as one call to Enio's plan tool, and what it answers is
 * kept as an example for Enio's own model (learn-store.ts). Nothing it
 * writes is run: Enio's own model is shown it and proposes its own plan,
 * which a person reads and approves like any other.
 *
 * It is a person's press under a reply that did nothing, and it is the
 * app author's rule again:
 *
 * - What leaves is the text of one function, `learnText`: fixed
 *   instructions, what kind of computer this is, the plan tool's
 *   definition, and the request, one line of 300 characters at most. Asked
 *   again, also the answer given before (the provider's own words back),
 *   after a plan failed the steps that failed and the first line of what
 *   the failure said, and one line the person typed on the card for it. No
 *   thread, no file, no account, nothing memory holds. The card says so in a line before the press; there is no
 *   mark, because the text reads nothing that can move between the look and
 *   the press: the request is the turn's own, read from the trace here.
 * - The provider is named in the press (`by`), from those that hold a key.
 *   The route passes it on and picks nothing, this file never reads who
 *   answers chat, and a press that names nobody is refused.
 * - Once. No second asking, no second provider, no fallback, and one at a
 *   time for the whole agent, because each is billed.
 * - The answer is read strictly and is not mended: one JSON object naming
 *   the plan tool, its arguments held to the tool's own schema and to a
 *   lesson's size. Every string is defanged before it is kept, because it
 *   will be put to Enio's own model as a message.
 *
 * No tool, turn, automation or schedule reaches this file: its route
 * imports it and nothing else does (`learn.test.ts` walks the sources).
 */
import { release } from "node:os";
import { apiProviders, askProvider } from "./cloud.js";
import { exampleLesson, exampleOf, learnState, planTool, saveExample, LEARN_TOOL, type LearnState } from "./learn-store.js";
import { cannotShow, LESSON_LIMITS } from "./lessons.js";
import { neutralizeControlTokens } from "./sanitize.js";
import type { Registry } from "./tools/index.js";
import type { ToolDef } from "./types.js";

const INSTRUCTIONS =
  `You are helping Enio, a local AI agent on a person's own computer, with one request. Enio's own small model was ` +
  `asked for it and did not manage it. Enio acts on the computer by proposing a plan, which the person reads and ` +
  `approves before anything runs. Your answer is an example for that small model: nothing you write is run as it is.\n\n` +
  `Answer with ONE call to the tool below, as ONLY this JSON, nothing before or after it:\n` +
  `{"tool": "${LEARN_TOOL}", "args": { ... }}\n\n` +
  `Rules:\n` +
  `- Use the fewest steps that do it; one is best.\n` +
  `- Prefer a step that is a shell command or a short script over clicking through a window: a command works or ` +
  `fails, a click depends on what is on the screen.\n` +
  `- Use only what this kind of computer has as it comes. Install nothing and download nothing.\n` +
  `- Take every value from the request. Invent none.\n` +
  `- If it cannot be done this way, reply with {"tool": null, "why": "<one sentence>"}.`;

/** What kind of computer this is, as far as a how-to needs: the system and
 *  its version. Nothing that names the machine or the person. */
export function computerKind(): string {
  const system = process.platform === "darwin" ? "macOS" : process.platform === "win32" ? "Windows" : "Linux";
  return `${system} (${process.platform} ${release()}, ${process.arch})`;
}

type Tried = { call: Record<string, unknown> | null; error: string } | null;

/** What a person may add to an ask: one line. */
export const NOTE_LIMIT = 300;
const oneLine = (text: unknown): string => (typeof text === "string" ? text.replace(/\s+/g, " ").trim().slice(0, NOTE_LIMIT) : "");

/** What is sent beside the request when asking again. */
export interface AskAgain {
  /** What was tried and how it failed. */
  tried: Tried;
  /** The answer given before, as the call it was: a provider asked again
   *  with nothing said would give it again. */
  earlier: Record<string, unknown> | null;
  /** The person's own line: more context, another way, an option. */
  note: string;
}

/** The whole of what a provider is sent. One function, so what the card
 *  describes and what leaves cannot be two texts. */
export function learnText(request: string, tool: ToolDef, again: Partial<AskAgain> = {}): string {
  const said = request.replace(/\s+/g, " ").trim().slice(0, LESSON_LIMITS.task);
  const { tried = null, earlier = null } = again;
  const note = oneLine(again.note);
  const gave = earlier && JSON.stringify(earlier).length <= LESSON_LIMITS.args ? `\n\nYou were asked this before and answered:\n${JSON.stringify(earlier)}` : "";
  const failed = tried
    ? `\n\nThis was tried and did not work${tried.error ? `, with: ${tried.error}` : ""}.` + (tried.call ? `\n${JSON.stringify(tried.call)}` : "")
    : "";
  const adds = note ? `\n\nThe person adds: ${note}` : "";
  const another = gave || failed ? `\n${note ? "Answer again with that in mind." : "Answer with another way."}` : "";
  return (
    `${INSTRUCTIONS}\n\nThe computer: ${computerKind()}\n\nThe tool:\n` +
    `${JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters })}\n\n` +
    `The request:\n${said}${gave}${failed}${adds}${another}`
  );
}

/** What the card says leaves, before the press. */
export function whatLeaves(again: Pick<AskAgain, "tried" | "earlier">): string {
  const { tried, earlier } = again;
  const parts = [
    "Your request",
    "what kind of computer this is",
    "the definition of Enio's plan tool",
    ...(earlier ? ["the answer given before"] : []),
    ...(tried ? [`the steps that did not work${tried.error ? " with the first line of what the failure said" : ""}`] : []),
  ];
  return `${parts.join(", ")}, and the line you add, if you write one. Nothing else, and nothing it answers is run: it is an example for your own model.`;
}

/** A provider's reply as the one call it was asked for. Strict: the whole
 *  reply, or the inside of one code fence, is one JSON object. */
function readAnswer(output: string): { args: Record<string, unknown> } | { why: string } {
  let text = output.trim();
  const fence = /^```(?:json)?[ \t]*\n([\s\S]*?)\n```$/.exec(text);
  if (fence) text = fence[1]!.trim();
  let said: unknown;
  try {
    said = JSON.parse(text);
  } catch {
    return { why: "the answer could not be read" };
  }
  if (!said || typeof said !== "object" || Array.isArray(said)) return { why: "the answer could not be read" };
  const r = said as Record<string, unknown>;
  if (r.tool === null) {
    const why = typeof r.why === "string" ? neutralizeControlTokens(r.why.replace(/\s+/g, " ").trim()).slice(0, 200) : "";
    return { why: why ? `it said this cannot be done that way: ${why}` : "it said this cannot be done that way" };
  }
  if (r.tool !== LEARN_TOOL) return { why: "the answer is not a plan" };
  if (!r.args || typeof r.args !== "object" || Array.isArray(r.args)) return { why: "the answer is not a plan" };
  return { args: r.args as Record<string, unknown> };
}

function defanged<T>(value: T): T {
  if (typeof value === "string") return neutralizeControlTokens(value) as T;
  if (Array.isArray(value)) return value.map((v) => defanged(v)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, defanged(v)])) as T;
  return value;
}

export type Asked = { ok: true; status: 200; turn: number; request: string } | { ok: false; status: number; reason: string };

let asking = false;

export const askingNow = (): boolean => asking;

/** The state a window draws, with who can be asked and what would leave. */
export function learnOffer(sessionId: string, registry: Registry, model: string): LearnState & { providers?: Array<{ id: string; name: string; model: string }>; leaves?: string } {
  const st = learnState(sessionId, registry, model);
  if (st.state !== "ask") return st;
  const providers = apiProviders();
  // With nobody to ask there is nothing to offer, unless an answer is
  // already in hand: that is still worth reading, and trying.
  if (providers.length === 0 && !st.answer) return { state: "none" };
  return { ...st, providers, leaves: whatLeaves({ tried: st.tried, earlier: earlierOf(st.turn) }) };
}

/** The answer in hand for that turn, as the call it was. */
function earlierOf(turnId: number): Record<string, unknown> | null {
  const example = exampleOf(turnId);
  return example && example.status === "asked" ? { tool: example.call.name, args: example.call.args } : null;
}

/**
 * Ask a provider how the conversation's request is done, and keep the
 * answer as its example. The request and what was tried are read from the
 * trace; the press carries only which conversation and which provider.
 */
export async function askHow(input: { sessionId: string; by: string; note?: string }, registry: Registry, model: string, signal?: AbortSignal): Promise<Asked> {
  const st = learnState(input.sessionId, registry, model);
  if (st.state !== "ask") return { ok: false, status: 409, reason: "There is nothing here to learn: the last reply did what was asked, or the conversation has moved on. Nothing was sent." };
  const provider = apiProviders().find((p) => p.id === input.by);
  if (!provider) return { ok: false, status: 400, reason: "Name a cloud model that has a key saved. Nothing was sent." };
  const tool = planTool(registry);
  if (!tool) return { ok: false, status: 409, reason: "Enio cannot propose a plan right now, so there is nothing to learn a plan for. Nothing was sent." };
  if (asking) return { ok: false, status: 409, reason: "A cloud model is already being asked. Wait for it, or stop it." };
  asking = true;
  try {
    const again: AskAgain = { tried: st.tried, earlier: earlierOf(st.turn), note: oneLine(input.note) };
    const sent = await askProvider(provider.id, learnText(st.request, tool, again), signal);
    if (!sent.ok) {
      return { ok: false, status: 502, reason: `${provider.name} did not answer: ${sent.error.replace(/\s+/g, " ").trim().slice(0, 300)} Enio's own model was not asked again.` };
    }
    const read = readAnswer(sent.output);
    if ("why" in read) return { ok: false, status: 422, reason: `${provider.name} answered, and there is no plan in it to learn from (${read.why}).` };
    const args = defanged(read.args);
    if (JSON.stringify(args).length > LESSON_LIMITS.args) {
      return { ok: false, status: 422, reason: `${provider.name} answered with a longer plan than an example can hold (${LESSON_LIMITS.args} characters).` };
    }
    const steps = (args as { steps?: unknown }).steps;
    if (!Array.isArray(steps) || steps.length === 0 || steps.some((s) => !s || typeof s !== "object" || Array.isArray(s))) {
      return { ok: false, status: 422, reason: `${provider.name} answered, and there is no plan in it to learn from (it holds no steps).` };
    }
    const example = { turnId: st.turn, sessionId: input.sessionId, request: st.request, call: { name: LEARN_TOOL, args }, provider: provider.name, model: provider.model, status: "asked" as const, asked: 1, afterTurn: st.turn };
    // Held to the tool's own schema, as any lesson is before it is shown.
    const cannot = cannotShow(exampleLesson(example), registry);
    if (cannot) return { ok: false, status: 422, reason: `${provider.name} answered, and the plan does not fit Enio's plan tool: ${cannot}` };
    saveExample(example);
    return { ok: true, status: 200, turn: st.turn, request: st.request };
  } finally {
    asking = false;
  }
}
