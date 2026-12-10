import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BACKENDS } from "./backends.js";
import { config } from "./config.js";
import { CATALOGUE, catalogueModel, type CatalogueModel } from "./model-catalogue.js";

/**
 * Which model the machine runs, as a setting rather than a launch flag.
 *
 * The first attempt at running a second model was ENIO_MODEL at launch, and
 * it fell apart on the restart cycle: quitting the app shuts down the model
 * server it was using, and the relaunch — which does not inherit a shell's
 * env — could only ever bring Maple back. A model choice has to outlive the
 * process that made it, which means it is persisted state, not environment.
 *
 * Machine-wide, next to the client registry, for the same reason the registry
 * lives there: there is one model server per machine, so the choice of what
 * it serves cannot be per-data-directory either.
 *
 * The env var still wins when present. It is how a one-off experiment or a
 * test points elsewhere without changing what the machine boots tomorrow.
 */

const SETTING_FILE = "model.json";

/** The sentinel for the bundled Maple weights; anything else is an HF model
 *  id. No longer the default — it survives as the name of the deepgrove
 *  checkout in the runtime dir, which is addressed by path, not by HF id. */
export const MAPLE = "maple";

/**
 * The out-of-the-box model. Qwen3 4B Instruct rather than Maple because it is
 * the one catalogue entry actually measured in enio -- routed 8/8 at 426ms
 * median -- and its weights are less than half Maple's download. Maple stays
 * fully supported: selectable in the picker whenever its bundled weights are
 * on disk, and the fallback when this model's weights are missing and the
 * user declines the download (see startMaple in runtime.ts).
 */
export const DEFAULT_MODEL = "mlx-community/Qwen3-4B-Instruct-2507-4bit";

export function currentModelId(): string {
  const env = process.env.ENIO_MODEL ?? process.env.MAPLE_MODEL;
  if (env?.trim()) return env.trim();
  try {
    const raw = readFileSync(join(config.machineStateDir, SETTING_FILE), "utf8");
    const parsed = JSON.parse(raw) as { model?: string };
    if (typeof parsed.model === "string" && parsed.model.trim()) return parsed.model.trim();
  } catch {
    /* No setting yet: the default. */
  }
  return DEFAULT_MODEL;
}

/**
 * Why the model cannot be chosen from here, in words for the person, or
 * null when it can.
 *
 * Choosing a model means writing the choice and restarting the server that
 * serves it, and both are true only of the server Enio manages, with
 * nothing at launch saying otherwise. Pointed at a llama-server somebody
 * else started, with the model's name fixed at launch, the menu still
 * listed the MLX models on disk: picking one saved it, failed to start a
 * server this Enio was told not to use, and "put the old one back" wrote
 * the name the launch had given ("local") into the machine's own choice.
 * Every later ordinary launch then tried to serve a model called local.
 * So the reason is known before anything is written, and the three ways in
 * (the route, the CLI, switchModel itself) ask here first.
 */
export function cannotSwitch(): string | null {
  return cannotSwitchFor({
    managed: config.backendId === "maple",
    server: `${BACKENDS[config.backendId]?.label ?? config.backendId} at ${config.modelBaseUrl}`,
    pinned: (process.env.ENIO_MODEL ?? process.env.MAPLE_MODEL)?.trim() || null,
  });
}

/** The same, from stated facts: the backend is fixed when config loads, and
 *  a test has to be able to say each case. */
export function cannotSwitchFor(at: { managed: boolean; server: string; pinned: string | null }): string | null {
  if (!at.managed) return `Enio is using a model server it did not start (${at.server}). Which model runs is chosen there, not here.`;
  if (at.pinned) return `This Enio was started with its model fixed to ${at.pinned} (ENIO_MODEL), so a choice made here would not take effect. Start it without that setting to choose a model here.`;
  return null;
}

/** A switch that was refused for a reason cannotSwitch gives. Nothing was
 *  written and nothing was stopped. */
export class SwitchRefused extends Error {}

function readSetting(): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(join(config.machineStateDir, SETTING_FILE), "utf8")) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function writeSetting(next: Record<string, unknown>): void {
  writeFileSync(join(config.machineStateDir, SETTING_FILE), JSON.stringify(next, null, 2) + "\n");
}

/** The model choice, kept beside whatever else the file holds (the moved
 *  base URL): writing one setting must not forget the other. */
export function setModelId(id: string): void {
  writeSetting({ ...readSetting(), model: id.trim() });
}

/** Where our own server was moved to when its default port was held, or
 *  null when it listens where the backend says. See machineBaseUrl in
 *  config.ts for who reads it. */
export function machineBaseUrl(): string | null {
  const v = readSetting().baseUrl;
  return typeof v === "string" && /^https?:\/\//.test(v) ? v : null;
}

export function setMachineBaseUrl(url: string | null): void {
  const next = readSetting();
  if (url) next.baseUrl = url;
  else delete next.baseUrl;
  writeSetting(next);
}

/**
 * The Hugging Face cache, where the downloader puts weights and both
 * servers find them. Read the way huggingface_hub reads it, because the
 * download runs under that library: with HF_HUB_CACHE or HF_HOME set, a
 * model fetched there was a model this never listed.
 */
export function hubDir(): string {
  const direct = process.env.HF_HUB_CACHE?.trim();
  if (direct) return direct;
  const home = process.env.HF_HOME?.trim();
  return home ? join(home, "hub") : join(homedir(), ".cache", "huggingface", "hub");
}

/** Where an entry that names its files has them: the snapshot of the commit
 *  it pins. Only for entries with `files`. */
export function modelFilesDir(model: Pick<CatalogueModel, "id" | "revision">): string {
  return join(hubDir(), `models--${model.id.replace("/", "--")}`, "snapshots", model.revision ?? "");
}

/**
 * The models this machine can actually serve: the bundled Maple weights when
 * present, plus any MLX model already in the Hugging Face cache, plus a
 * catalogue entry that names its files once every one of them is here. A closed
 * list, scanned rather
 * than typed, because a model id with a typo in it is ninety seconds of
 * loading followed by a download of several gigabytes nobody asked for --
 * switching is choosing from what is present, and downloading is a decision
 * made elsewhere, deliberately.
 */
export function availableModels(): string[] {
  // Maple is offered only while its bundled weights are actually on disk --
  // listing it unconditionally offered a ninety-second failed load on
  // machines that installed after it stopped being the default.
  const models: string[] = [];
  if (existsSync(join(config.runtimeDir, "maple-2bit-mlx", "config.json"))) {
    models.push(MAPLE);
  }
  const hub = hubDir();
  try {
    if (existsSync(hub)) {
      for (const entry of readdirSync(hub)) {
        // Cache directories are named models--org--repo.
        const match = /^models--(.+?)--(.+)$/.exec(entry);
        if (!match) continue;
        const id = `${match[1]}/${match[2]}`;
        // Only chat models the mlx_lm runtime can load. The cache also holds
        // vision models (their own server), speech models (whisper, TTS
        // voices) and embeddings -- offering one of those is offering a
        // ninety-second failed load. Maple's own cache entry is skipped too:
        // the bundled checkout already represents those weights, and the same
        // model twice under two names is a choice with no difference in it.
        // A blocklist, not a guarantee: the switch reverts on a failed start,
        // which is the real safety net.
        if (
          /mlx/i.test(id) &&
          !/-VL-|vision|whisper|kokoro|tts|speech|embed|rerank|maple/i.test(id)
        ) {
          models.push(id);
        }
      }
    }
  } catch {
    /* An unreadable cache: the list is whatever survived above. */
  }
  // An entry that names its files is here when all of them are. Its repo's
  // folder alone says nothing: the name has no "mlx" in it, and half of a
  // two-part model is a server that exits while loading.
  for (const model of CATALOGUE) {
    if (model.files && modelIsCached(model.id) && !models.includes(model.id)) models.push(model.id);
  }
  // The selected model is part of the machine's state whether or not its
  // weights have landed yet -- hiding it from the picker would make the
  // current choice unexplainable. Dedup, since the cache scan usually has it.
  const current = currentModelId();
  if (!models.includes(current)) models.push(current);
  return models;
}

/** Whether an HF model id already has weights in the local cache. Cheap
 *  directory probe, not a load attempt -- used to ask before a download
 *  rather than to guarantee a successful start. */
export function modelIsCached(id: string): boolean {
  const entry = catalogueModel(id);
  if (entry?.files) {
    const dir = modelFilesDir(entry);
    return entry.files.every((file) => existsSync(join(dir, file)));
  }
  const dir = `models--${id.replace("/", "--")}`;
  return existsSync(join(hubDir(), dir, "snapshots"));
}

/** Bytes on disk under a directory, for honest listings. */
function dirBytes(dir: string): number {
  let total = 0;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) total += dirBytes(p);
      else if (entry.isFile()) total += statSync(p).size;
    }
  } catch {
    /* A vanished or unreadable entry counts as nothing. */
  }
  return total;
}

/** Where a model's weights live on this machine, or null when not installed.
 *  Maple is the one path-addressed model; everything else is the HF cache. */
export function modelWeightsDir(id: string): string | null {
  if (id === MAPLE) {
    const dir = join(config.runtimeDir, "maple-2bit-mlx");
    return existsSync(join(dir, "config.json")) ? dir : null;
  }
  // The id becomes a directory name by the cache's own convention; anything
  // that would escape that shape (slashes beyond the first, dots) cannot
  // name a cache entry and resolves to nothing.
  if (!/^[\w.-]+\/[\w.-]+$/.test(id)) return null;
  const dir = join(hubDir(), `models--${id.replace("/", "--")}`);
  return existsSync(dir) ? dir : null;
}

export function modelWeightsBytes(id: string): number {
  const dir = modelWeightsDir(id);
  return dir ? dirBytes(dir) : 0;
}

/**
 * Delete a model's weights from disk. Refuses the selected model — the
 * server would reload into nothing on its next restart, and "switch first"
 * is a one-line ask. Deletion is scoped to the two places weights live and
 * never follows an arbitrary path.
 */
export function deleteModelWeights(id: string): { ok: boolean; freedBytes: number; error?: string } {
  if (id === currentModelId()) {
    return { ok: false, freedBytes: 0, error: "That is the selected model. Switch to another model first, then delete this one." };
  }
  const dir = modelWeightsDir(id);
  if (!dir) return { ok: false, freedBytes: 0, error: `No weights on this machine for ${id}.` };
  const freedBytes = dirBytes(dir);
  rmSync(dir, { recursive: true, force: true });
  return { ok: true, freedBytes };
}

/** The name Enio's llama-server is told to call its model. It is how a
 *  process is known to be one Enio started (isOwnLlamaServer), and what a
 *  request to it names. */
export const LLAMA_ALIAS = "enio-model";

/** What request bodies should name. The bundled default keeps its API id;
 *  anything else is addressed by its own id.
 *
 *  Except a model llama.cpp serves, which is addressed by the alias. Its id
 *  is a repo that holds every quantisation of it, and mlx_lm.server answers
 *  a name it has not loaded by fetching that repo: with the two runtimes
 *  out of step for any reason, the id would be a download nobody asked for
 *  and the alias is a name that is not found. */
export function requestModelName(): string {
  const id = currentModelId();
  if (id === MAPLE) return config.modelName;
  return catalogueModel(id)?.runtime === "llamacpp" ? LLAMA_ALIAS : id;
}

/** The --model argument for whatever is chosen: the bundled weights directory
 *  for the default, the HF id (resolved from the local cache) otherwise.
 *  Shared by every path that spawns the server -- `enio up` had its own spawn
 *  with the Maple path written out, and quietly ignored the setting. */
export function currentModelPath(): string {
  const id = currentModelId();
  return id === MAPLE ? join(config.runtimeDir, "maple-2bit-mlx") : id;
}

export function currentModelLabel(): string {
  const id = currentModelId();
  return id === MAPLE ? "Maple" : id;
}

/**
 * How much conversation the *currently selected* model can still recall.
 *
 * Not the model's advertised context length, which is a different and much
 * larger number. This is the band where a planted fact is still answered
 * correctly -- for Maple that was measured at 4/4 correct around 1.5k tokens
 * and 0/4 by 12k, which is where the 2000 default came from. Filling a
 * declared 128k window would not error; it would quietly stop remembering,
 * and that failure is invisible from the outside.
 *
 * It has to be a function rather than a constant on config, because the model
 * is switchable at runtime: a constant read at import would keep Maple's
 * budget after switching to something with far more room, and -- worse -- keep
 * a larger budget after switching back to Maple, which degrades answers
 * silently.
 *
 * Lives here rather than in config because resolving it needs the current
 * model, and config cannot import this module without a cycle.
 */
const MEASURED_BUDGETS: Array<[pattern: RegExp, tokens: number, measured: boolean]> = [
  // Measured in this project: recall falls off hard past ~2k.
  [/^maple$|maple/i, 2000, true],
  // More specific than the qwen3 line below, so it must come first. NOT
  // measured — a conservative step DOWN from the 4B's guess, because a 1.7B
  // holding 12k of context is not credible and the observed failure on one
  // (fabricating about a file it had "read") is what over-budgeting looks
  // like from the outside. Replace with a planted-fact number.
  [/qwen3-1\.7b/i, 6000, false],
  // Apple's on-device model: a ~4k window the framework enforces with an
  // error, and the coder's system prompt with six tool schemas takes a
  // third of it before any history — so the budget is the smallest class,
  // the same band as the measured floor. Not measured for recall.
  [/^apple-foundation$/i, 2000, false],
  // Dense models with real long-context training hold far more than Maple's
  // 1B active does. NOT measured here -- a conservative step up rather than
  // the 256k these advertise, and it should be replaced with a number from
  // the same planted-fact test that produced Maple's. This now covers the
  // out-of-the-box default (Qwen3 4B), so running that test against it is
  // the highest-value measurement left undone.
  [/qwen3/i, 12000, false],
];

const DEFAULT_BUDGET = 8000;

export function contextBudget(): number {
  const env = process.env.ENIO_CONTEXT_BUDGET ?? process.env.MAPLE_CONTEXT_BUDGET;
  const override = Number(env);
  if (env != null && Number.isFinite(override) && override > 0) return override;

  const id = currentModelId();
  for (const [pattern, tokens] of MEASURED_BUDGETS) {
    if (pattern.test(id)) return tokens;
  }
  return DEFAULT_BUDGET;
}

/**
 * Where a specialist's LoRA adapter lives, if it exists for the model the
 * machine is serving right now.
 *
 * Adapters are keyed by base model because they are only valid on the weights
 * they were trained against — the same reasoning as contextBudget(): follow
 * the *selected* model, never assume identity. Machine-wide, next to the model
 * setting, because there is one model server per machine and an adapter is a
 * property of what it serves.
 *
 * Null rather than a throw when missing or trained for a different base:
 * a specialist whose adapter is absent must degrade to the bare base model,
 * never fail the turn.
 */
export function adapterPathFor(name: string): string | null {
  if (!/^[\w][\w.-]*$/.test(name)) return null;
  const slug = currentModelId().replace(/\//g, "--");
  const dir = join(config.machineStateDir, "adapters", slug, name);
  // Both files, not just the directory: mlx_lm refuses an adapter without its
  // config, and a half-written directory (a training run killed mid-save)
  // must read as "no adapter", not as a server error on every turn.
  if (
    existsSync(join(dir, "adapters.safetensors")) &&
    existsSync(join(dir, "adapter_config.json"))
  ) {
    return dir;
  }
  return null;
}

/**
 * How much of one tool's output reaches the model, in characters. The
 * configured ceiling holds for roomy windows; on a small one it follows the
 * budget instead — a fixed 8,000 characters (~2k tokens) is a third of a
 * 4k window, and one file read pushed the on-device model past its limit
 * mid-turn, after the system prompt and tool schemas had taken their share.
 * Sized from contextBudget() for the same reason everything else is: the
 * model is switchable, and a constant that fits one window overflows another.
 */
export function toolOutputChars(): number {
  return Math.min(config.maxToolOutputChars, Math.floor(contextBudget() * 4 * 0.35));
}

/** Whether the current model's budget came from a measurement or a guess.
 *  Surfaced so a client can say so rather than implying more confidence than
 *  there is. */
export function contextBudgetMeasured(): boolean {
  const id = currentModelId();
  for (const [pattern, , measured] of MEASURED_BUDGETS) {
    if (pattern.test(id)) return measured;
  }
  return false;
}
