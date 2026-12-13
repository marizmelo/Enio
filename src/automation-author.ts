import { createHash } from "node:crypto";
import { composableAbilityIds } from "./abilities.js";
import { apiProviders, askProvider } from "./cloud.js";
import { COMPOSE_REQUEST_MAX, composerMenu, readComposed, type ComposeResult } from "./pipelines.js";
import { neutralizeControlTokens } from "./sanitize.js";
import type { Registry } from "./tools/index.js";

/**
 * An automation drafted by a cloud model, when a person's press names one.
 *
 * The same job as Compose, asked of a provider: the request goes out with
 * the list of steps an automation may hold, a graph comes back, and it is
 * put on the canvas for the person to edit. Nothing is saved, run or
 * scheduled here. Once the person has saved it and it has run, it is one
 * of the examples Enio's own composer is shown (loadPipelineExamples),
 * which is how a cloud model's draft teaches the next compose.
 *
 * It is a send, so it is held the way the app author's is:
 *
 * - What leaves is the text of ONE function, `automationText`: fixed
 *   instructions, the steps an automation may hold here (Enio's own
 *   sentences from abilities.ts), and the request, 500 characters at most.
 *   No saved automation, no account, no app's name, no row, no path.
 * - The window shows that text before the press, and the press names it
 *   by its mark. A press whose mark is not the text's sends nothing, and
 *   the string that was checked is the string that is sent.
 * - The provider is named by the press (`by`), from those that hold a key.
 *   Who answers the conversation is never read here: the window may offer
 *   that provider, and a request that names nobody is refused.
 * - Once. A provider that fails is not asked again and Enio's own model is
 *   not asked instead; the sentence says so.
 * - One at a time for the whole agent: each is billed.
 *
 * This file is in no tool's, turn's, automation's or schedule's reach
 * (automation-author.test.ts walks for it), and pipelines.ts, which all of
 * those reach, imports nothing from it.
 */

const INSTRUCTIONS =
  `You are drafting an automation for Enio, a local AI agent. An automation is a short graph of steps. ` +
  `Each step uses exactly one ability from the list below and carries a prompt: one or two plain sentences ` +
  `telling that step what to do. A small local model runs each step alone, so say everything the step needs.\n\n` +
  `Reply with ONLY this JSON, nothing before or after it:\n` +
  `{"nodes": [{"id": "n1", "ability": "<ability id>", "prompt": "what this step should do"}], ` +
  `"edges": [{"from": "n1", "to": "n2"}]}\n\n` +
  `Rules:\n` +
  `- Use only ability ids from the list. Do not invent one.\n` +
  `- Use as few steps as the request needs; one is fine, eight is the most.\n` +
  `- An edge means the later step uses what the earlier one produced.\n` +
  `- Leave out when it runs: the person sets a schedule themselves.\n` +
  `- If the request cannot be done with these abilities, reply with {"nodes": [], "edges": []}.`;

/** The longest prompt a drafted step keeps. */
const STEP_PROMPT_MAX = 600;

export const markOf = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

const one = (text: string): string => text.replace(/\s+/g, " ").trim().slice(0, COMPOSE_REQUEST_MAX);

/**
 * Everything a provider is sent for one request, or null when there is
 * nothing an automation could hold here. Called for the preview and again
 * for the press, and the press is held to the mark of what was shown.
 */
export function automationText(request: string, registry: Registry, servers: string[]): string | null {
  const ids = composableAbilityIds(registry, servers);
  if (ids.length === 0) return null;
  return `${INSTRUCTIONS}\n\nAbilities:\n${composerMenu(ids)}\n\nThe request:\n${one(request)}`;
}

export type Preview = { ok: true; text: string; shown: string; providers: Array<{ id: string; name: string; model: string }> } | { ok: false; reason: string };

/** What would be sent, and who could be asked. Sends nothing. */
export function previewAutomation(request: string, registry: Registry, servers: string[]): Preview {
  if (!one(request)) return { ok: false, reason: "Say what the automation should do." };
  const text = automationText(request, registry, servers);
  if (text === null) return { ok: false, reason: "No abilities are configured yet." };
  return { ok: true, text, shown: markOf(text), providers: apiProviders() };
}

export type Drafted = (ComposeResult & { status: number }) | { ok: false; reason: string; status: number };

let drafting = false;

/** Whether a draft is being written now. */
export const draftingNow = (): boolean => drafting;

/**
 * One request to the provider the press named, for the text the press was
 * shown. The status is the HTTP answer's: 400 for a press that cannot be
 * made, 409 for a second one or a text that moved, 502 for a provider that
 * failed, 422 for a reply that is not an automation.
 */
export async function draftAutomation(
  input: { request: string; by: string; shown: string },
  registry: Registry,
  servers: string[],
  signal?: AbortSignal,
): Promise<Drafted> {
  if (!one(input.request)) return { ok: false, status: 400, reason: "Say what the automation should do." };
  const provider = apiProviders().find((p) => p.id === input.by);
  if (!provider) return { ok: false, status: 400, reason: "Name a cloud model that has a key saved. Nothing was sent." };
  const outgoing = automationText(input.request, registry, servers);
  if (outgoing === null) return { ok: false, status: 400, reason: "No abilities are configured yet." };
  if (input.shown !== markOf(outgoing)) {
    return { ok: false, status: 409, reason: "The text that would be sent is not the text that was shown. Read it again, then send. Nothing was sent." };
  }
  if (drafting) return { ok: false, status: 409, reason: "An automation is already being drafted. Wait for it, or stop it." };
  drafting = true;
  try {
    const sent = await askProvider(provider.id, outgoing, signal);
    if (!sent.ok) {
      return { ok: false, status: 502, reason: `${provider.name} did not draft it: ${sent.error.replace(/\s+/g, " ").trim().slice(0, 300)} Enio's own model was not asked instead.` };
    }
    const read = readComposed(sent.output, composableAbilityIds(registry, servers), { repair: false });
    if (!read.ok) {
      return { ok: false, status: 422, reason: `${provider.name} answered, and the answer is not an automation that can be used here (${read.reason ?? "it could not be read"}). Enio's own model was not asked instead.` };
    }
    // The prompts are a model's words and will be put to Enio's own model as
    // a step's instruction: one line, no control token, and not without end.
    const nodes = (read.nodes ?? []).map((n) => ({ ...n, prompt: neutralizeControlTokens(n.prompt.replace(/\s+/g, " ").trim()).slice(0, STEP_PROMPT_MAX) }));
    return { ok: true, status: 200, nodes, edges: read.edges ?? [] };
  } finally {
    drafting = false;
  }
}
