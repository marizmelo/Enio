import { execFile, spawn } from "node:child_process";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { config } from "./config.js";

const execFileAsync = promisify(execFile);

/**
 * Sending a packaged handoff to a frontier model.
 *
 * DECISIONS rejected wiring a frontier API key in as an automatic fallback:
 * "it would be quieter, and quiet is the problem, since data leaving the
 * machine is exactly the decision that must stay loud". That reasoning is
 * kept, and this does not contradict it -- what is rejected is the *quiet*
 * path, not the capability. Here a target is configured by hand, and every
 * send is a button the user presses on a payload they can read.
 *
 * The property that makes it safe is structural, not a promise: **no tool
 * reaches any of this**. The model packages the handoff, as it always did;
 * only a person can send it. So an escalation cannot be something the model
 * talks itself into, and a page it read cannot talk it into one either.
 *
 * A CLI target is the user's own installed agent, authenticated as
 * themselves; an API target is a key they entered. Both are listed the same
 * way because from here the difference is only how the bytes travel.
 */

/** Frontier CLIs worth detecting, and how each takes a one-shot prompt.
 *  A closed list: guessing at an unknown binary's flags would hang a send
 *  in an interactive prompt with no way to answer it. */
const CLI_TARGETS = [
  { id: "claude", label: "Claude Code", args: (p: string) => ["-p", p] },
  // -p is deprecated upstream in favour of the positional form.
  { id: "gemini", label: "Gemini CLI", args: (p: string) => [p] },
  { id: "codex", label: "Codex CLI", args: (p: string) => ["exec", p] },
  // Copilot has no API key to save: GitHub's key-based model service was
  // retired in July 2026, and what remains is this CLI, signed in as the
  // person. -s prints the answer alone; --no-ask-user keeps it from
  // stopping to ask.
  { id: "copilot", label: "GitHub Copilot CLI", args: (p: string) => ["-s", "--no-ask-user", "-p", p] },
] as const;

/**
 * Providers reachable with a key, and how to ask them.
 *
 * `style` is the shape of the request and the answer, of which there are
 * three: Anthropic's Messages, the chat completions that OpenAI defined
 * and Google serves for AI Studio keys, and the Responses form that is the
 * only one xAI documents. Each was read from the provider's own reference
 * (November 2026), not assumed from another's.
 *
 * `model` is only the default: which model answers is the person's choice,
 * kept beside the key (setCloudModel), because a default written here goes
 * stale the day a provider ships its next one. `models` is where the key's
 * own list of models is asked for, which is also the check that costs
 * nothing; null where the provider documents no such list. `chatOnly`
 * keeps that list to models that can be asked this way.
 *
 * `turns` is whether the provider can answer a chat turn of Enio's, which
 * is a request with tools in it, and how its answer arrives. "stream" where
 * the provider's reference gives the streamed form of a tool call
 * (Anthropic's `input_json_delta`, OpenAI's `delta.tool_calls`). "whole"
 * for Google: its page for this endpoint shows a function call only in an
 * answer that is not streamed, so that is the form asked for. Null for
 * xAI, whose reference does not name the events of a streamed Responses
 * answer at all: a hand-off reads its text either way, and a tool call
 * read by guesswork is a tool run by guesswork.
 *
 * `image` is how the provider is asked for a picture (askForPicture), or
 * null where it makes none: Anthropic's API has no image generation. It is
 * a second request style per provider and was read the same way, from each
 * one's own reference (December 2026), because none of the three is like
 * another. OpenAI: JSON to /images/generations, and to /images/edits with
 * the picture as a data URL in `images[].image_url`; the answer's bytes are
 * `data[0].b64_json` always. xAI: the same two paths, the picture as
 * `image.url`, and base64 only when `response_format` asks for it. Google:
 * one Interactions endpoint for both, the key in its own header with a
 * revision beside it, the picture as an `image` block of the input, and
 * the answer among the `model_output` step's content. `model` there is a
 * default as it is for text, and the person's own is kept beside the key
 * (setPictureModel).
 */
const API_TARGETS = [
  {
    id: "anthropic",
    label: "Anthropic API",
    name: "Claude API",
    env: "ANTHROPIC_API_KEY",
    style: "messages",
    url: "https://api.anthropic.com/v1/messages",
    models: "https://api.anthropic.com/v1/models?limit=100",
    chatOnly: null,
    model: "claude-opus-5-5",
    turns: "stream",
    keysAt: "https://platform.claude.com/settings/keys",
    image: null,
  },
  {
    id: "openai",
    label: "OpenAI API",
    name: "OpenAI API",
    env: "OPENAI_API_KEY",
    style: "chat",
    url: "https://api.openai.com/v1/chat/completions",
    models: "https://api.openai.com/v1/models",
    // Its list also holds embedding, speech and image models, which answer
    // a chat request with "model not found".
    chatOnly: /^(?:gpt-|o\d|chatgpt-)/,
    model: "gpt-4o",
    turns: "stream",
    keysAt: "https://platform.openai.com/api-keys",
    image: {
      style: "images",
      generate: "https://api.openai.com/v1/images/generations",
      edit: "https://api.openai.com/v1/images/edits",
      // The one its reference gives as the default for an edit, and calls
      // the choice "where editing precision matters most".
      model: "gpt-image-2.6-sunburst",
    },
  },
  {
    // Not "gemini": that is the Gemini CLI, which a hand-off can also be
    // run through, and one id for both sent the CLI's runs to the API.
    id: "google",
    label: "Gemini API",
    name: "Gemini API",
    env: "GEMINI_API_KEY",
    style: "chat",
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    models: "https://generativelanguage.googleapis.com/v1beta/openai/models",
    chatOnly: /gemini/,
    model: "gemini-4-hydrogen",
    turns: "whole",
    keysAt: "https://aistudio.google.com/apikey",
    image: {
      style: "interactions",
      generate: "https://generativelanguage.googleapis.com/v1beta/interactions",
      edit: "https://generativelanguage.googleapis.com/v1beta/interactions",
      model: "gemini-nano-banana-3",
    },
  },
  {
    id: "xai",
    label: "xAI API",
    name: "Grok API",
    env: "XAI_API_KEY",
    style: "responses",
    url: "https://api.x.ai/v1/responses",
    models: null,
    chatOnly: null,
    model: "grok-4.7",
    turns: null,
    keysAt: "https://console.x.ai",
    image: {
      style: "grok",
      generate: "https://api.x.ai/v1/images/generations",
      edit: "https://api.x.ai/v1/images/edits",
      model: "grok-imagine-image-2.0",
    },
  },
] as const;
type ApiTarget = (typeof API_TARGETS)[number];

/** The environment variables a provider's key is exported as. The shell
 *  tool leaves them out of what it runs (tools/shell.ts). */
export const CLOUD_KEY_ENVS: readonly string[] = API_TARGETS.map((t) => t.env);

export interface CloudTarget {
  id: string;
  label: string;
  kind: "cli" | "api";
  available: boolean;
  /** Version for a CLI, or whether a key is held. Never the key itself. */
  detail: string;
  /** API targets only: what the person is offered, the model that would
   *  answer, the provider's default, and where a key is made. */
  name?: string;
  model?: string;
  defaultModel?: string;
  keysAt?: string;
  /** Where the key in use comes from: saved here, or the environment. */
  keyFrom?: "saved" | "env" | null;
  /** The environment variable that holds a key Enio is not using: one is
   *  exported, and the person has not said to use it. */
  envOffered?: string | null;
  /** Whether the provider can be asked which models the key can use. */
  canCheck?: boolean;
  /** Whether the provider can answer a chat turn of Enio's (cloud-chat.ts). */
  canChat?: boolean;
}

interface CloudSettings {
  /** Which target a send uses. Null means the handoff is copy-and-paste,
   *  which stays the default: nothing is configured until someone says so. */
  target: string | null;
  keys: Record<string, string>;
  /** The model each provider is asked for, when it is not the default. */
  models: Record<string, string>;
  /** The same for a picture, which is another model of the provider's. */
  pictureModels: Record<string, string>;
  /** Providers whose exported key the person said to use. */
  env: Record<string, boolean>;
  /** The provider that answers chat turns in place of Enio's own model
   *  (cloud-chat.ts). Null, which is how a new installation starts, means
   *  Enio's own model answers and nothing of a conversation leaves. */
  chat: string | null;
  /** The provider asked how a request is done when Enio's own model is
   *  stuck on it, without waiting for a press (askWhenStuck, below). Null,
   *  which is how a new installation starts, means nobody is asked until
   *  the person presses. */
  stuck: string | null;
}

const FILE = () => join(config.dataDir, "cloud.json");

function read(): CloudSettings {
  try {
    const parsed = JSON.parse(readFileSync(FILE(), "utf8")) as Partial<CloudSettings>;
    return {
      target: parsed.target ?? null,
      keys: parsed.keys ?? {},
      models: parsed.models ?? {},
      pictureModels: parsed.pictureModels ?? {},
      env: parsed.env ?? {},
      // Held to the list on the way in: a hand-edited file must not name a
      // provider that cannot answer a turn.
      chat: typeof parsed.chat === "string" && API_TARGETS.some((t) => t.id === parsed.chat && t.turns !== null) ? parsed.chat : null,
      stuck: typeof parsed.stuck === "string" && API_TARGETS.some((t) => t.id === parsed.stuck) ? parsed.stuck : null,
    };
  } catch {
    return { target: null, keys: {}, models: {}, pictureModels: {}, env: {}, chat: null, stuck: null };
  }
}

function write(settings: CloudSettings): void {
  // Owner-only from the moment it exists: made with the default mode and
  // then narrowed, a new file was readable by others for an instant.
  writeFileSync(FILE(), JSON.stringify(settings, null, 2) + "\n", { mode: 0o600 });
  // Owner-only, like the browser state file: this holds a credential, and a
  // default-mode file in a shared home is a credential anyone can read.
  try {
    chmodSync(FILE(), 0o600);
  } catch {
    /* A filesystem without modes still stores the setting. */
  }
}

/** Is this executable on PATH, and what does it call itself? */
async function cliVersion(id: string): Promise<string | null> {
  try {
    await execFileAsync("which", [id], { timeout: 3000 });
  } catch {
    return null;
  }
  try {
    const { stdout } = await execFileAsync(id, ["--version"], { timeout: 8000 });
    return stdout.trim().split("\n")[0]!.slice(0, 60) || "installed";
  } catch {
    // On PATH but not answering --version is still on PATH.
    return "installed";
  }
}

/** Everything that could receive a handoff, and whether it currently can. */
export async function cloudTargets(): Promise<CloudTarget[]> {
  const settings = read();
  const clis = await Promise.all(
    CLI_TARGETS.map(async (t) => {
      const version = await cliVersion(t.id);
      return {
        id: t.id,
        label: t.label,
        kind: "cli" as const,
        available: version !== null,
        detail: version ?? "not installed",
      };
    }),
  );
  const apis = API_TARGETS.map((t) => {
    const held = heldKey(settings, t);
    return {
      id: t.id,
      label: t.label,
      kind: "api" as const,
      available: held.key !== null,
      detail: held.from === "saved" ? "key saved" : held.from === "env" ? `using ${t.env}` : held.why ?? "no key",
      name: t.name,
      model: settings.models[t.id] || t.model,
      defaultModel: t.model,
      keysAt: t.keysAt,
      keyFrom: held.from,
      envOffered: !settings.keys[t.id] && !settings.env[t.id] && process.env[t.env] ? t.env : null,
      canCheck: t.models !== null,
      canChat: t.turns !== null,
    };
  });
  return [...clis, ...apis];
}

/** The chosen target, or null when sends are not set up. */
export function cloudTarget(): string | null {
  return read().target;
}

export function setCloudTarget(id: string | null): void {
  if (id !== null && !knownTarget(id)) throw new Error(`Unknown target "${id}".`);
  write({ ...read(), target: id });
}

/** What a key looks like: one unbroken run of printable characters. */
const KEY_SHAPE = /^[\x21-\x7e]{8,400}$/;

/**
 * The key a provider would be asked with, and where it comes from.
 *
 * A saved key first. A key exported in the environment Enio was started
 * in counts only once the person has said to use it (setCloudEnv): the
 * first version counted it at once, so starting Enio from a shell that
 * exports a key for other tools put a billed "Ask Claude API" on the
 * hand-off button with nothing chosen and nothing to remove.
 *
 * A held key that is not one unbroken string is not used. It can only
 * come from a hand-edited file or an environment variable, and sent as a
 * header it made the request fail with an error that quoted it whole.
 */
function heldKey(settings: CloudSettings, api: ApiTarget): { key: string | null; from: "saved" | "env" | null; why?: string } {
  const saved = settings.keys[api.id];
  const fromEnv = settings.env[api.id] ? process.env[api.env] : undefined;
  const key = saved || fromEnv || "";
  if (!key) return { key: null, from: null };
  const from = saved ? ("saved" as const) : ("env" as const);
  if (!KEY_SHAPE.test(key)) {
    return { key: null, from: null, why: from === "saved" ? "the saved key is not usable: save it again" : `the key in ${api.env} is not usable` };
  }
  return { key, from };
}

/** Store or clear a key. Empty clears, so removing one needs no second verb. */
export function setCloudKey(provider: string, key: string): void {
  if (!API_TARGETS.some((t) => t.id === provider)) {
    throw new Error(`Unknown provider "${provider}".`);
  }
  const clean = key.trim();
  // What is pasted with a space or a line break in it is a key and
  // something else, and would be sent as a header: refused here, where the
  // person can see why.
  if (clean && !KEY_SHAPE.test(clean)) {
    throw new Error("That does not look like an API key: it should be one unbroken string.");
  }
  const settings = read();
  const keys = { ...settings.keys };
  if (clean) keys[provider] = clean;
  else delete keys[provider];
  // A target that just lost its key would fail on the next send with a
  // confusing error; unsetting it here makes the state honest instead.
  const target = settings.target === provider && !clean ? null : settings.target;
  // And chat goes back to Enio's own model when the key that answered it
  // is taken away, unless an exported key the person allowed still stands
  // behind it. Left set, every message would end on "no key" until
  // somebody found the switch.
  const stillHeld = clean || (settings.env[provider] && process.env[API_TARGETS.find((t) => t.id === provider)!.env]);
  const chat = settings.chat === provider && !stillHeld ? null : settings.chat;
  // The same for asking by itself when stuck: with its key gone it is off,
  // and the key coming back does not turn it on again.
  const stuck = settings.stuck === provider && !stillHeld ? null : settings.stuck;
  write({ ...settings, target, chat, stuck, keys });
}

/** Say whether a key exported in the environment may be used for a provider. */
export function setCloudEnv(provider: string, use: boolean): void {
  if (!API_TARGETS.some((t) => t.id === provider)) {
    throw new Error(`Unknown provider "${provider}".`);
  }
  const settings = read();
  const env = { ...settings.env };
  if (use) env[provider] = true;
  else delete env[provider];
  write({ ...settings, env });
}

/** A model's name as it may be kept and sent, or the reason it is not one. */
function modelId(model: string): string {
  const clean = model.trim();
  // The box beside the key field: a key pasted into it would be stored in
  // the clear, shown back, and sent to the provider as a model name.
  if (/^(?:sk-|xai-|AIza|ghp_|github_pat_)/.test(clean) || clean.length > 64) {
    throw new Error("That looks like a key, not a model. The key goes in the field above.");
  }
  // It goes into a request body as written, so it is held to the shape a
  // model id has.
  if (clean && !/^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/.test(clean)) {
    throw new Error("That does not look like a model id.");
  }
  return clean;
}

/** Choose the model a provider is asked for. Empty goes back to the default. */
export function setCloudModel(provider: string, model: string): void {
  if (!API_TARGETS.some((t) => t.id === provider)) {
    throw new Error(`Unknown provider "${provider}".`);
  }
  const clean = modelId(model);
  const settings = read();
  const models = { ...settings.models };
  if (clean) models[provider] = clean;
  else delete models[provider];
  write({ ...settings, models });
}

/** The API providers that hold a usable key, as something a hand-off can
 *  be run through (handoffs.ts). */
export function apiProviders(): Array<{ id: string; name: string; model: string }> {
  const settings = read();
  return API_TARGETS.filter((t) => heldKey(settings, t).key !== null).map((t) => ({
    id: t.id,
    name: t.name,
    model: settings.models[t.id] || t.model,
  }));
}

export const isApiProvider = (id: string): boolean => API_TARGETS.some((t) => t.id === id);

/** Text that is about to be shown, with the key taken out of it. A
 *  provider can echo the key in an error body, and so can the runtime in
 *  the message of an error it throws. */
const scrub = (text: string, key: string): string => (key ? text.split(key).join("[key]") : text);

/** A provider's refusal, as something safe to show. */
function providerError(api: ApiTarget, status: number, detail: string, key: string): string {
  if (status === 401 || status === 403) return `${api.label} did not accept the key.`;
  if (status === 429) return `${api.label} is rate limiting this key, or it has no credit left.`;
  const said = scrub(detail, key).replace(/\s+/g, " ").trim().slice(0, 200);
  if (status === 404) return `${api.label} does not know that model.${said ? ` It said: ${said}` : ""}`;
  return `${api.label} returned ${status}.${said ? ` ${said}` : ""}`;
}

const authHeaders = (api: ApiTarget, key: string): Record<string, string> =>
  api.style === "messages" ? { "x-api-key": key, "anthropic-version": "2023-06-01" } : { Authorization: `Bearer ${key}` };

/**
 * Ask the provider which models this key can use.
 *
 * It is the check that costs nothing: a key that lists models is a key
 * that works, and the list is what the person picks a model from, which
 * is how the choice stays current without a list kept here. A provider
 * that documents no such list cannot be checked this way, and says so.
 */
export async function checkCloudKey(
  provider: string,
): Promise<{ ok: true; models: string[] } | { ok: false; error: string }> {
  const api = API_TARGETS.find((t) => t.id === provider);
  if (!api) return { ok: false, error: `Unknown provider "${provider}".` };
  const held = heldKey(read(), api);
  if (!held.key) return { ok: false, error: held.why ? `${api.label}: ${held.why}.` : `No API key for ${api.label}.` };
  if (!api.models) {
    return { ok: false, error: `${api.label} has no list of models to ask for, so the key is first tried when you send something.` };
  }
  try {
    const res = await fetch(api.models, { headers: authHeaders(api, held.key), redirect: "error", signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return { ok: false, error: providerError(api, res.status, await res.text().catch(() => ""), held.key) };
    const body = (await res.json()) as { data?: Array<{ id?: unknown }> };
    const chatOnly = api.chatOnly as RegExp | null;
    const models = (body.data ?? [])
      // Google's list names them "models/<id>"; the request takes the id.
      .map((m) => String(m.id ?? "").replace(/^models\//, ""))
      .filter((id) => id && (!chatOnly || chatOnly.test(id)))
      .sort();
    return { ok: true, models };
  } catch (err) {
    return { ok: false, error: scrub(`Could not reach ${api.label}: ${(err as Error).message}`, held.key) };
  }
}

function knownTarget(id: string): boolean {
  return CLI_TARGETS.some((t) => t.id === id) || API_TARGETS.some((t) => t.id === id);
}

/**
 * Send a handoff and return what came back.
 *
 * Long by nature -- a frontier model working through a packaged task takes
 * minutes -- so the timeout is generous and the failure is reported rather
 * than thrown: a send that dies should read as "this did not work", not as a
 * broken app.
 */
export async function sendToCloud(
  text: string,
  onProgress?: (chunk: string) => void,
): Promise<{ ok: true; output: string } | { ok: false; error: string }> {
  const target = cloudTarget();
  if (!target) return { ok: false, error: "No cloud target is set up." };

  const cli = CLI_TARGETS.find((t) => t.id === target);
  if (cli) return await runCli(cli.id, cli.args(text), onProgress);

  return await askProvider(target, text);
}

/** Send text to a provider with the key and the model the person set. */
export async function askProvider(
  provider: string,
  text: string,
  signal?: AbortSignal,
): Promise<{ ok: true; output: string } | { ok: false; error: string }> {
  const api = API_TARGETS.find((t) => t.id === provider);
  if (!api) return { ok: false, error: `Unknown target "${provider}".` };
  const settings = read();
  const held = heldKey(settings, api);
  if (!held.key) return { ok: false, error: held.why ? `${api.label}: ${held.why}.` : `No API key for ${api.label}.` };
  return await callApi(api, held.key, settings.models[api.id] || api.model, text, signal);
}

function runCli(
  id: string,
  args: string[],
  onProgress?: (chunk: string) => void,
): Promise<{ ok: true; output: string } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    const child = spawn(id, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(
      () => {
        child.kill("SIGKILL");
        resolve({ ok: false, error: `${id} took longer than 15 minutes and was stopped.` });
      },
      15 * 60_000,
    );
    child.stdout.on("data", (c: Buffer) => {
      const s = c.toString();
      out += s;
      onProgress?.(s);
    });
    child.stderr.on("data", (c: Buffer) => (err += c.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, error: `Could not run ${id}: ${e.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && out.trim()) resolve({ ok: true, output: out.trim() });
      else resolve({ ok: false, error: err.trim() || out.trim() || `${id} exited with code ${code}.` });
    });
  });
}

/** A frontier model working through a packaged task takes minutes. */
const API_TIMEOUT_MS = 15 * 60_000;
/** Room for the answer. The request is streamed, so a large ceiling costs
 *  nothing in waiting, and on a model that thinks before it answers a
 *  small one was spent before any text arrived. */
const MAX_ANSWER_TOKENS = 64000;

/** The most that is shown of a stream that failed: the provider's name, a
 *  few words, and about 200 characters of what it said. */
const STREAM_ERROR_MAX = 240;

type Answer = { ok: true; output: string } | { ok: false; error: string };

async function callApi(api: ApiTarget, key: string, model: string, text: string, signal?: AbortSignal): Promise<Answer> {
  const limit = AbortSignal.timeout(API_TIMEOUT_MS);
  const stop = signal ? AbortSignal.any([signal, limit]) : limit;
  // Every request is streamed: an answer that arrives all at once keeps
  // the connection silent, and the runtime drops a silent one at five
  // minutes, well inside the fifteen a hand-off is given.
  const body =
    api.style === "messages"
      ? { model, max_tokens: MAX_ANSWER_TOKENS, stream: true, messages: [{ role: "user", content: text }] }
      : api.style === "chat"
        ? { model, stream: true, messages: [{ role: "user", content: text }] }
        : { model, stream: true, input: text };
  try {
    const res = await fetch(api.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders(api, key) },
      body: JSON.stringify(body),
      // The key goes to the provider's own address and nowhere it points.
      redirect: "error",
      signal: stop,
    });
    if (!res.ok) return { ok: false, error: providerError(api, res.status, await res.text().catch(() => ""), key) };
    const read = await readStream(res);
    const judged = api.style === "messages" ? fromMessages(api, read) : api.style === "chat" ? fromChat(api, read) : fromResponses(api, read);
    // The key is taken out first and the sentence cut after. Cut first, a
    // key that lay across the cut was no longer the whole key, so nothing
    // matched it and the piece that was left was shown.
    return judged.ok ? judged : { ok: false, error: scrub(judged.error, key).slice(0, STREAM_ERROR_MAX) };
  } catch (err) {
    if (signal?.aborted) return { ok: false, error: "cancelled" };
    if (limit.aborted) return { ok: false, error: `${api.label} took longer than 15 minutes and was stopped.` };
    return { ok: false, error: scrub(`Could not reach ${api.label}: ${(err as Error).message}`, key) };
  }
}

/** Every event of a server-sent stream, in order. Lines may end in CRLF
 *  and an event may arrive split across chunks, mid-character included. */
async function readStream(res: Response): Promise<Array<Record<string, unknown>>> {
  const events: Array<Record<string, unknown>> = [];
  if (!res.body) return events;
  const decoder = new TextDecoder();
  let pending = "";
  const take = (line: string) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    try {
      const event = JSON.parse(data) as unknown;
      if (event && typeof event === "object") events.push(event as Record<string, unknown>);
    } catch {
      /* A line that is not JSON is not an event. */
    }
  };
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    pending += decoder.decode(chunk, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) take(line.replace(/\r$/, ""));
  }
  pending += decoder.decode();
  take(pending.replace(/\r$/, ""));
  return events;
}

const CUT_OFF = "[The answer was cut off here: it reached the length limit.]";
const UNFINISHED = "[The answer stopped here before it was finished.]";

/**
 * What a stream amounted to. A provider says "declined" and "ran out of
 * room" with a 200: read as an answer, a refusal was saved as an empty
 * file and a cut-off one as if it were whole. So is a stream that simply
 * ends: only a stream that says it finished is a whole answer.
 */
function judge(api: ApiTarget, output: string, state: "done" | "length" | "declined" | "unfinished", failed: string): Answer {
  if (failed) return { ok: false, error: `${api.label} stopped with an error: ${failed}` };
  if (state === "declined") return { ok: false, error: `${api.label} declined this request.` };
  const text = output.trim();
  if (!text) {
    if (state === "length") return { ok: false, error: `${api.label} reached its length limit before it wrote any of the answer.` };
    return { ok: false, error: state === "unfinished" ? `${api.label} stopped before it answered.` : `${api.label} returned nothing.` };
  }
  if (state === "length") return { ok: true, output: `${text}\n\n${CUT_OFF}` };
  if (state === "unfinished") return { ok: true, output: `${text}\n\n${UNFINISHED}` };
  return { ok: true, output: text };
}
/** What an error event said, whole. It is not cut here: the key has to be
 *  taken out of it first, and only callApi holds the key. */
const said = (value: unknown): string => String((value as { message?: unknown } | undefined)?.message ?? value ?? "an error");

/** Anthropic Messages: text deltas, then `message_delta` with why it stopped. */
function fromMessages(api: ApiTarget, events: Array<Record<string, unknown>>): Answer {
  let output = "";
  let stop = "";
  let failed = "";
  for (const event of events) {
    const delta = event.delta as { type?: string; text?: string; stop_reason?: string } | undefined;
    if (event.type === "content_block_delta" && delta?.type === "text_delta") output += delta.text ?? "";
    if (event.type === "message_delta" && delta?.stop_reason) stop = delta.stop_reason;
    if (event.type === "error") failed = said(event.error);
  }
  const state = stop === "refusal" ? "declined" : stop === "max_tokens" ? "length" : stop === "end_turn" || stop === "stop_sequence" ? "done" : "unfinished";
  return judge(api, output, state, failed);
}

/** Chat completions (OpenAI, and Google for AI Studio keys): a delta per
 *  chunk, and `finish_reason` on the last one. */
function fromChat(api: ApiTarget, events: Array<Record<string, unknown>>): Answer {
  let output = "";
  let finish = "";
  let refused = false;
  let failed = "";
  for (const event of events) {
    if (event.error) failed = said(event.error);
    for (const choice of (event.choices as Array<{ delta?: { content?: unknown; refusal?: unknown }; finish_reason?: unknown }> | undefined) ?? []) {
      if (typeof choice.delta?.content === "string") output += choice.delta.content;
      if (typeof choice.delta?.refusal === "string" && choice.delta.refusal) refused = true;
      if (typeof choice.finish_reason === "string") finish = choice.finish_reason;
    }
  }
  const state = refused || finish === "content_filter" ? "declined" : finish === "length" ? "length" : finish === "stop" ? "done" : "unfinished";
  return judge(api, output, state, failed);
}

/**
 * The Responses form (xAI). Its reference gives the finished response
 * (`output[].content[]` parts of type `output_text`, and a `status`) and
 * says only that a stream is "partial deltas" ending in [DONE]; the event
 * names are not listed. So the finished response is read wherever an
 * event carries one, and the deltas are the fallback, taken from any
 * event that names itself an output-text delta.
 */
function fromResponses(api: ApiTarget, events: Array<Record<string, unknown>>): Answer {
  let deltas = "";
  let whole = "";
  let status = "";
  let failed = "";
  const textOf = (response: Record<string, unknown>): string =>
    ((response.output as Array<{ type?: string; content?: Array<{ type?: string; text?: unknown }> }> | undefined) ?? [])
      .filter((item) => item.type === "message")
      .flatMap((item) => item.content ?? [])
      .filter((part) => part.type === "output_text" && typeof part.text === "string")
      .map((part) => part.text as string)
      .join("");
  for (const event of events) {
    if (event.type === "error" || event.error) failed = said(event.error ?? event);
    if (typeof event.delta === "string" && /output_text/.test(String(event.type ?? ""))) deltas += event.delta;
    const response = (event.response ?? (event.object === "response" ? event : null)) as Record<string, unknown> | null;
    if (response && typeof response === "object") {
      if (typeof response.status === "string") status = response.status;
      const text = textOf(response);
      if (text) whole = text;
    }
  }
  const state = status === "completed" ? "done" : status === "incomplete" ? "length" : "unfinished";
  return judge(api, whole || deltas, state, failed);
}

/* ─────────────────────────────────────────────── a picture asked for ── */

/** A picture made for a face takes a minute or two. The answer arrives all
 *  at once, and the runtime drops a silent connection at five minutes. */
const PICTURE_TIMEOUT_MS = 4 * 60_000;
/** The most that is read of an answer: a picture, in base64, in JSON. */
const PICTURE_ANSWER_MOST = 48 * 1024 * 1024;

export interface PictureSent {
  type: "image/jpeg" | "image/png";
  bytes: Buffer;
}
export type PictureAnswer = { ok: true; bytes: Buffer; type: "image/png" | "image/jpeg" | "image/webp"; by: string; model: string } | { ok: false; error: string };

/** The providers that hold a usable key and can make a picture, with the
 *  model each would be asked for. */
export function pictureProviders(): Array<{ id: string; name: string; model: string; defaultModel: string }> {
  const settings = read();
  return API_TARGETS.filter((t) => t.image !== null && heldKey(settings, t).key !== null).map((t) => ({
    id: t.id,
    name: t.name,
    model: pictureModelOf(settings, t),
    defaultModel: t.image!.model,
  }));
}

/** A hand-edited file must not put anything but a model's name in a request. */
function pictureModelOf(settings: CloudSettings, api: ApiTarget): string {
  const kept = settings.pictureModels[api.id];
  return typeof kept === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,63}$/.test(kept) ? kept : (api.image?.model ?? "");
}

/** Choose the model a provider makes a picture with. Empty goes back to the default. */
export function setPictureModel(provider: string, model: string): void {
  const api = API_TARGETS.find((t) => t.id === provider);
  if (!api || api.image === null) throw new Error(`"${provider}" does not make pictures.`);
  const clean = modelId(model);
  const settings = read();
  const pictureModels = { ...settings.pictureModels };
  if (clean && clean !== api.image.model) pictureModels[provider] = clean;
  else delete pictureModels[provider];
  write({ ...settings, pictureModels });
}

function kindOfPicture(bytes: Buffer): "image/png" | "image/jpeg" | "image/webp" | null {
  if (bytes.length > 12 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length > 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

/** The request each provider documents: where it goes, and what it holds. */
function pictureRequest(api: ApiTarget, key: string, model: string, text: string, picture: PictureSent | null): { url: string; headers: Record<string, string>; body: unknown } {
  const image = api.image!;
  const url = picture ? image.edit : image.generate;
  const dataUrl = picture ? `data:${picture.type};base64,${picture.bytes.toString("base64")}` : "";
  if (image.style === "images") {
    return {
      url,
      headers: { Authorization: `Bearer ${key}` },
      // An edit is left at the size it comes out by itself, which follows
      // the picture it was given.
      body: picture ? { model, prompt: text, images: [{ image_url: dataUrl }], n: 1 } : { model, prompt: text, n: 1, size: "1024x1024" },
    };
  }
  if (image.style === "grok") {
    return {
      url,
      headers: { Authorization: `Bearer ${key}` },
      // A URL is what it answers with unless asked, and that would be a
      // second request to an address the provider chose.
      body: picture
        ? { model, prompt: text, image: { url: dataUrl, type: "image_url" }, n: 1, response_format: "b64_json" }
        : { model, prompt: text, n: 1, response_format: "b64_json", aspect_ratio: "1:1" },
    };
  }
  return {
    url,
    headers: { "x-goog-api-key": key, "Api-Revision": "2026-05-20" },
    body: picture
      ? { model, input: [{ type: "text", text }, { type: "image", mime_type: picture.type, data: picture.bytes.toString("base64") }] }
      : { model, input: [{ type: "text", text }], response_format: { type: "image", mime_type: "image/jpeg", aspect_ratio: "1:1", image_size: "1K" } },
  };
}

/** The picture in an answer, as base64, and anything it said in words. */
function pictureIn(api: ApiTarget, body: unknown): { b64: string | null; said: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const refusal = (b.error as { message?: unknown } | undefined)?.message;
  if (api.image!.style === "interactions") {
    const parts = ((b.steps as Array<{ type?: unknown; content?: Array<{ type?: unknown; data?: unknown; text?: unknown }> }> | undefined) ?? [])
      .filter((step) => step.type === "model_output")
      .flatMap((step) => (Array.isArray(step.content) ? step.content : []));
    const found = parts.find((part) => part.type === "image" && typeof part.data === "string");
    const words = parts.filter((part) => part.type === "text" && typeof part.text === "string").map((part) => part.text as string).join(" ");
    return { b64: (found?.data as string | undefined) ?? null, said: typeof refusal === "string" ? refusal : words };
  }
  const first = (b.data as Array<{ b64_json?: unknown }> | undefined)?.[0];
  return { b64: typeof first?.b64_json === "string" ? first.b64_json : null, said: typeof refusal === "string" ? refusal : "" };
}

/**
 * Ask a provider for a picture: from words alone, or from words and a
 * picture it is to change.
 *
 * This is a send like the others in this file and is held to the same:
 * the provider named, the key the person saved, the request to the
 * provider's own address and nowhere it points, once, with no second
 * provider behind it, and the key taken out of anything shown before that
 * is cut. One caller (avatar-generate.ts), and nothing a tool, a turn, an
 * automation or a schedule can reach leads to it.
 *
 * What comes back is bytes that are a picture, or a sentence. A provider
 * that declines says so in its own way and none of the three documents how
 * for this request, so an answer with no picture in it is said as that,
 * with whatever words came with it.
 */
export async function askForPicture(provider: string, text: string, picture: PictureSent | null, signal?: AbortSignal): Promise<PictureAnswer> {
  const api = API_TARGETS.find((t) => t.id === provider);
  if (!api) return { ok: false, error: `Unknown target "${provider}".` };
  if (api.image === null) return { ok: false, error: `${api.label} does not make pictures.` };
  const settings = read();
  const held = heldKey(settings, api);
  if (!held.key) return { ok: false, error: held.why ? `${api.label}: ${held.why}.` : `No API key for ${api.label}.` };
  const key = held.key;
  const model = pictureModelOf(settings, api);
  const limit = AbortSignal.timeout(PICTURE_TIMEOUT_MS);
  const stop = signal ? AbortSignal.any([signal, limit]) : limit;
  const request = pictureRequest(api, key, model, text, picture);
  try {
    const res = await fetch(request.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...request.headers },
      body: JSON.stringify(request.body),
      redirect: "error",
      signal: stop,
    });
    if (!res.ok) return { ok: false, error: providerError(api, res.status, await res.text().catch(() => ""), key) };
    const raw = await res.text();
    if (raw.length > PICTURE_ANSWER_MOST) return { ok: false, error: `${api.label} answered with more than a picture's worth.` };
    let body: unknown = null;
    try {
      body = JSON.parse(raw);
    } catch {
      return { ok: false, error: `${api.label} answered with something that could not be read.` };
    }
    const found = pictureIn(api, body);
    if (!found.b64) {
      // The key out first, then the cut, as for every other answer shown.
      const said = scrub(found.said, key).replace(/\s+/g, " ").trim().slice(0, 200);
      return { ok: false, error: `${api.label} returned no picture.${said ? ` It said: ${said}` : ""}` };
    }
    const bytes = Buffer.from(found.b64, "base64");
    const type = kindOfPicture(bytes);
    if (!type) return { ok: false, error: `${api.label} returned something that is not a picture.` };
    return { ok: true, bytes, type, by: api.name, model };
  } catch (err) {
    if (signal?.aborted) return { ok: false, error: "cancelled" };
    if (limit.aborted) return { ok: false, error: `${api.label} took longer than four minutes and was stopped.` };
    return { ok: false, error: scrub(`Could not reach ${api.label}: ${(err as Error).message}`, key) };
  }
}

/* ───────────────────────────────────────────── a cloud model in chat ── */

/**
 * The provider that answers chat turns in place of Enio's own model, or
 * null when Enio's own does.
 *
 * This is the one send that is not a press on a payload somebody read. It
 * is a setting a person turns on, in one place, and from then on each
 * message they send in a conversation is answered by the provider: the
 * conversation, what Enio keeps about them, and the result of every tool
 * the model calls go to it, on every round. That is the reverse of what
 * the note at the top of this file was written to refuse, and it is done
 * on purpose (DECISIONS.md, "A cloud model answers the conversation"). What
 * is kept from that note: it is never a fallback, in either direction; no
 * tool, automation or schedule reaches it (cloud.test.ts walks the
 * sources); and the key is never handed out of this file.
 *
 * It names the provider even when its key has since stopped being usable.
 * The turn then ends on a sentence saying so: answering from Enio's own
 * model instead would be the quiet switch the setting exists to rule out.
 */
export function cloudChat(): { id: string; name: string; model: string } | null {
  const chat = read().chat;
  return chat ? chatProvider(chat) : null;
}

/** A provider that can answer a chat turn, as it is named to the person:
 *  what it is called and the model that would answer. */
export function chatProvider(id: string): { id: string; name: string; model: string } | null {
  const api = API_TARGETS.find((t) => t.id === id && t.turns !== null);
  if (!api) return null;
  return { id: api.id, name: api.name, model: read().models[api.id] || api.model };
}

/**
 * A provider a press named to answer one turn (the arrow under a reply):
 * it has to be one that can answer a chat turn and holds a key. The
 * sentence when it is not is for the person who pressed. Nothing is read
 * of who answers chat, and nothing is changed.
 */
export function turnProvider(id: unknown): { ok: true; id: string; name: string } | { ok: false; why: string } {
  const api = typeof id === "string" ? API_TARGETS.find((t) => t.id === id) : undefined;
  if (!api) return { ok: false, why: "No cloud model by that name. Pick one under Connections, AI Models." };
  if (api.turns === null) return { ok: false, why: `${api.name} cannot answer in chat: Enio cannot read a tool call from it yet.` };
  const held = heldKey(read(), api);
  if (!held.key) return { ok: false, why: held.why ? `${api.label}: ${held.why}.` : `Save a key for ${api.label} first, under Connections, AI Models.` };
  return { ok: true, id: api.id, name: api.name };
}

/** Turn chat by a provider on, or (null) back to Enio's own model. */
export function setCloudChat(provider: string | null): void {
  const settings = read();
  if (provider === null) {
    write({ ...settings, chat: null });
    return;
  }
  const api = API_TARGETS.find((t) => t.id === provider);
  if (!api) throw new Error(`Unknown provider "${provider}".`);
  if (api.turns === null) throw new Error(`${api.name} cannot answer in chat: Enio cannot read a tool call from it yet.`);
  // Refused here, where the person is looking at the switch, and not left
  // to fail on their next message.
  const held = heldKey(settings, api);
  if (!held.key) throw new Error(held.why ? `${api.label}: ${held.why}.` : `Save a key for ${api.label} first.`);
  write({ ...settings, chat: api.id });
}

/* ─────────────────────────────── asked by itself when Enio is stuck ── */

/**
 * The provider that is asked how a request is done when Enio's own model
 * is stuck on it, with no press, or null when nobody is.
 *
 * A setting a person turns on, off on a new installation, and the second
 * send that is a standing setting and not a press (chat by a cloud model
 * is the first). It was declined once: "a send that a failure starts is
 * the fallback every other entry here refuses" (DECISIONS.md, Learn how).
 * The owner asked for it, and what makes it a setting and not a fallback
 * is what it is held to. It starts one thing: the question Learn how asks
 * on a press (learn.ts), whose whole text is the request, the kind of
 * computer and the plan tool's definition. No conversation, no file, no
 * tool result. Once for a request, never a second time by itself. What
 * comes back is an example that is shown and never run. And it never
 * makes a cloud model answer or act: Enio's own model failing still
 * reaches for nobody in the conversation itself.
 *
 * Read by learn.ts and by nothing a tool, a turn, an automation or a
 * schedule can reach. Whoever holds the bearer token can turn it on;
 * docs/remote-access.md says so.
 */
export function askWhenStuck(): { id: string; name: string; model: string } | null {
  const stuck = read().stuck;
  return stuck ? (apiProviders().find((p) => p.id === stuck) ?? null) : null;
}

/** Turn asking by itself on for a provider that holds a key, or (null) off. */
export function setAskWhenStuck(provider: string | null): void {
  const settings = read();
  if (provider === null) {
    write({ ...settings, stuck: null });
    return;
  }
  const api = API_TARGETS.find((t) => t.id === provider);
  if (!api) throw new Error(`Unknown provider "${provider}".`);
  const held = heldKey(settings, api);
  if (!held.key) throw new Error(held.why ? `${api.label}: ${held.why}.` : `Save a key for ${api.label} first.`);
  write({ ...settings, stuck: api.id });
}

/** A frontier model can take minutes over one round of a turn. */
const CHAT_TIMEOUT_MS = 15 * 60_000;

export type ChatOpened =
  | {
      ok: true;
      res: Response;
      label: string;
      model: string;
      /** The shape of the request and the answer (API_TARGETS). */
      style: "messages" | "chat";
      /** Whether the answer arrives in one piece, not as a stream. */
      whole: boolean;
      /** Text about to be shown, with the key taken out of it. Applied
       *  before any cut, for the reason callApi does it in that order. */
      clean: (text: string) => string;
    }
  | { ok: false; error: string };

/**
 * Open one round of a chat turn with the provider: the request goes out
 * with the key, and the answer is handed back unread.
 *
 * The key stays in this file. The caller builds the body from the model's
 * name and reads the answer (cloud-chat.ts); it is given a way to take
 * the key out of text, never the key. Like every other request here, it
 * goes to the provider's own address and nowhere that address points.
 */
export async function openChat(provider: string, bodyFor: (model: string, style: "messages" | "chat", whole: boolean) => unknown, signal?: AbortSignal): Promise<ChatOpened> {
  const api = API_TARGETS.find((t) => t.id === provider);
  if (!api || api.turns === null) return { ok: false, error: `"${provider}" cannot answer in chat.` };
  const settings = read();
  const held = heldKey(settings, api);
  if (!held.key) return { ok: false, error: held.why ? `${api.label}: ${held.why}.` : `No API key for ${api.label}.` };
  const key = held.key;
  const model = settings.models[api.id] || api.model;
  const whole = api.turns === "whole";
  const limit = AbortSignal.timeout(CHAT_TIMEOUT_MS);
  const stop = signal ? AbortSignal.any([signal, limit]) : limit;
  try {
    const res = await fetch(api.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders(api, key) },
      body: JSON.stringify(bodyFor(model, api.style, whole)),
      redirect: "error",
      signal: stop,
    });
    if (!res.ok) return { ok: false, error: providerError(api, res.status, await res.text().catch(() => ""), key) };
    return { ok: true, res, label: api.label, model, style: api.style, whole, clean: (text) => scrub(text, key) };
  } catch (err) {
    if (signal?.aborted) return { ok: false, error: "cancelled" };
    if (limit.aborted) return { ok: false, error: `${api.label} took longer than 15 minutes and was stopped.` };
    return { ok: false, error: scrub(`Could not reach ${api.label}: ${(err as Error).message}`, key) };
  }
}

/** Whether a handoff file exists to send — used to decide if the button shows. */
export function cloudConfigured(): boolean {
  return cloudTarget() !== null;
}

export { FILE as cloudSettingsFile };
