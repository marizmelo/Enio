/**
 * A Summarize step answered by a cloud model the person set on the step.
 *
 * Until December 2026 nothing in an automation sent anything: a send was
 * a press on a payload, or the conversation while a person had a cloud
 * model turned on for it, and "do not make a send a step of an automation"
 * was the rule. The owner changed it on purpose. Their Prompt step, on
 * Enio's own 4B, made up three links and a description for each name it
 * was handed; they asked for the step to be Summarize, with a setting
 * that says which model does it, and, asked whether a run nobody is at
 * may send, said "Scheduled runs too".
 *
 * So this is the one send no press starts. What keeps it loud is around
 * it, and is the executor's (pipelines.ts) and the window's:
 *
 *  - Only a person sets it, on the step, from the providers that hold a
 *    key: the composer's schema has no such field, a saved automation is
 *    stripped of it before it is an example, and a step changed to another
 *    kind loses it.
 *  - Only on the Summarize step, which has no tools and acts on nothing,
 *    and never in an automation an app owns.
 *  - No fallback either way. A provider that fails or has lost its key
 *    fails the step and says Enio's own model was not asked instead; and
 *    Enio's own model failing never reaches for a provider.
 *  - What leaves is the text of one function: fixed instructions, the
 *    day, the step's own words, and the text the steps before it produced
 *    (what Enio's own model would have been shown: a web search's summary,
 *    a mailbox reading). No file, no account, no memory, no conversation.
 *  - Once. One request with no tools, so nothing the answer says is run.
 *    The answer is defanged where it arrives, because it flows on into
 *    prompts Enio's own model reads, and it is held to the links the step
 *    was given, as any step's reply is.
 *  - It is said: on the step in the editor, and on the run, which keeps
 *    who answered.
 *
 * This file names the sender and is imported by the executor and nothing
 * else (app-author.test.ts walks for it).
 */
import { apiProviders, askProvider, isApiProvider } from "./cloud.js";
import { neutralizeControlTokens } from "./sanitize.js";

/** The most a step waits for a provider. A run nobody is at must not hang on one. */
const STEP_DEADLINE_MS = 5 * 60_000;

const INSTRUCTIONS =
  "You are one step of an automation a person built in Enio, an assistant that runs on their computer. " +
  "Do what the step asks, using only the material given under it. You have no tools and cannot look anything up. " +
  "If something the step asks for is not in the material, say that it is not there; do not supply it. " +
  "Never write a link, a name, a number or a date that the material does not hold. " +
  "Reply with the result alone, in plain text or simple markdown, with no preamble and no closing remarks.";

/** Whether a step's model setting has the shape of one of the choices.
 *  Whether that provider holds a key is asked when the step runs: keys
 *  come and go without the automation being saved again. */
export const isStepModel = (value: unknown): value is string => typeof value === "string" && isApiProvider(value);

/** The provider a step is set to, as it is named to the person, when it
 *  holds a key now; null when it does not. */
export function stepProvider(id: string): { id: string; name: string; model: string } | null {
  return apiProviders().find((p) => p.id === id) ?? null;
}

/** The whole of what a provider is sent for one step. */
export function stepText(said: string, heard: string[], now = new Date()): string {
  const day = now.toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  const material = heard.map((h) => h.trim()).filter(Boolean);
  return [
    INSTRUCTIONS,
    `Today is ${day}.`,
    `The step:\n${said.trim()}`,
    material.length > 0
      ? `The material, from the steps before this one:\n\n${material.join("\n\n---\n\n")}`
      : "There is no material: this is the first step of the automation.",
  ].join("\n\n");
}

/** Why a step set to a provider cannot be sent, or null. */
export function stepCannotSend(id: string): string | null {
  if (stepProvider(id)) return null;
  return (
    "This step is set to a cloud model that has no key saved now, so it did not run. Enio's own model was not asked instead. " +
    "Save a key under Connections, AI Models, or set the step back to Enio's model."
  );
}

/**
 * Ask the provider, once. The answer, or the sentence the step fails on.
 * `stopped` is asked while it waits, so Stop ends the request.
 */
export async function askForStep(
  id: string,
  said: string,
  heard: string[],
  stopped: () => boolean,
): Promise<{ ok: true; reply: string; by: string; sent: string } | { ok: false; why: string }> {
  const provider = stepProvider(id);
  if (!provider) return { ok: false, why: stepCannotSend(id)! };
  const sent = stepText(said, heard);
  const control = new AbortController();
  const watch = setInterval(() => {
    if (stopped()) control.abort();
  }, 250);
  const deadline = setTimeout(() => control.abort(), STEP_DEADLINE_MS);
  try {
    const answer = await askProvider(provider.id, sent, control.signal);
    if (stopped()) return { ok: false, why: "Stopped." };
    if (!answer.ok || !answer.output.trim()) {
      const said = answer.ok ? "It answered with nothing." : answer.error;
      return { ok: false, why: `${provider.name} did not answer, so this step did nothing. Enio's own model was not asked instead. ${said}`.trim() };
    }
    return { ok: true, reply: neutralizeControlTokens(answer.output.trim()), by: `${provider.name} (${provider.model})`, sent };
  } catch (err) {
    return { ok: false, why: `${provider.name} could not be asked, so this step did nothing. Enio's own model was not asked instead.` + (stopped() ? "" : ` ${(err as Error).message}`) };
  } finally {
    clearInterval(watch);
    clearTimeout(deadline);
  }
}
