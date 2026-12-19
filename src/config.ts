import { homedir, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BACKENDS, resolveBackend, type Backend } from "./backends.js";
import { defaultBackendId } from "./platform.js";

/** Repo root, from dist/config.js -> up two. */
export const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const home = homedir();

/**
 * Read `ENIO_<name>`, falling back to `MAPLE_<name>`.
 *
 * The project was called maple-agent before it was called enio. Anyone who set
 * those variables in a shell profile shouldn't have their setup silently stop
 * working because we renamed things — a config value that quietly reverts to a
 * default is far more confusing than one that errors.
 */
/**
 * A wake floor somebody typed, or null for the detector's own. Held to the
 * range a log-probability floor can mean anything in: zero and above would
 * never wake, and far below would wake on anything said.
 */
export function wakeFloorFrom(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n < 0 && n >= -12 ? n : null;
}

function env(name: string): string | undefined {
  return process.env[`ENIO_${name}`] ?? process.env[`MAPLE_${name}`];
}

/**
 * Where everything persistent lives: memory database, API key, MCP config,
 * and the model runtime.
 *
 * An existing `~/.maple-agent` is used as-is rather than being abandoned.
 * Silently starting fresh would look like total amnesia to anyone upgrading.
 */
function resolveDataDir(): string {
  const explicit = env("DATA_DIR");
  if (explicit) return explicit;

  const preferred = join(home, ".enio");
  if (existsSync(preferred)) return preferred;

  const previous = join(home, ".maple-agent");
  if (existsSync(previous)) return previous;

  return preferred;
}

const dataDir = resolveDataDir();

/**
 * Where machine-wide state lives, ignoring ENIO_DATA_DIR.
 *
 * Almost everything belongs in the data directory and should move with it. The
 * model server does not: there is one per machine, it is found by scanning the
 * process table rather than by any path, and the count of who is using it
 * decides when it gets shut down.
 *
 * Putting that count in a relocatable directory made the two disagree. A
 * process started with a different ENIO_DATA_DIR -- every isolated test, and
 * any script that redirects state to a scratch directory -- read an empty
 * registry, concluded it was the only user, and on exit shut down a server it
 * had never started and that other processes were mid-answer on. Observed
 * twice, both times taking the desktop app's model down with it.
 *
 * There is an explicit override, and it is deliberately a *separate* variable
 * rather than following ENIO_DATA_DIR. Isolating this is something a test must
 * ask for by name; getting it as a side effect of redirecting data is exactly
 * how the bug happened.
 */
export const machineStateDir = resolveMachineStateDir();

/**
 * Where our own model server was last told to listen, when that is not the
 * backend's default port. Written by the server start when the default port
 * is held by something else (Docker Desktop forwards container ports to
 * 127.0.0.1:8080), read by every process that talks to the model, so the
 * launcher, the agent and a terminal all agree without an environment
 * variable travelling between them. Machine-wide next to the model choice,
 * for the same reason: one model server per machine. ENIO_BASE_URL, when set,
 * still wins -- an explicit address is a decision, not a default.
 */
function machineBaseUrl(): string | null {
  try {
    const parsed = JSON.parse(readFileSync(join(machineStateDir, "model.json"), "utf8")) as { baseUrl?: unknown };
    return typeof parsed.baseUrl === "string" && /^https?:\/\//.test(parsed.baseUrl) ? parsed.baseUrl : null;
  } catch {
    return null;
  }
}

let modelBaseUrlOverride: string | null = null;
/** The process that just chose a new port tells its own config, so the
 *  readiness probe and every later request go to the server it started. */
export function setModelBaseUrl(url: string): void {
  modelBaseUrlOverride = url;
}

function resolveMachineStateDir(): string {
  const explicit = env("MACHINE_STATE_DIR");
  if (explicit) return explicit;

  const preferred = join(home, ".enio");
  if (existsSync(preferred)) return preferred;
  const previous = join(home, ".maple-agent");
  if (existsSync(previous)) return previous;
  return preferred;
}

/**
 * Where the model runtime and weights live.
 *
 * Inside the data directory, alongside the database — machine-local state, not
 * source. Deliberately OUTSIDE the repo:
 *
 *  - Time Machine, iCloud and Dropbox crawl a project folder; 5.5GB of weights
 *    in it turns every backup into a slog.
 *  - IDE indexers and file watchers try to walk it.
 *  - `rm -rf` on the project, or re-cloning it, would otherwise cost a 5GB
 *    re-download. Keeping it out means the expensive part survives.
 *
 * Git never saw it either way — it has always been ignored — but "not in the
 * repo" and "not in the folder" are different problems, and only the second is
 * what tooling actually trips over.
 *
 * Earlier layouts are detected so upgrading never forces a re-download.
 */
function resolveRuntimeDir(): string {
  const explicit = env("DIR");
  if (explicit) return explicit;

  const preferred = join(dataDir, "runtime");
  if (existsSync(join(preferred, ".venv"))) return preferred;

  const previous = [
    join(home, ".maple-agent", "runtime"),
    join(projectRoot, "runtime"),
    join(home, "maple"),
  ];
  for (const candidate of previous) {
    if (existsSync(join(candidate, ".venv"))) return candidate;
  }

  return preferred;
}

/** Resolved without throwing so a typo in ENIO_BACKEND surfaces as a clear
 *  error at startup rather than a crash while building the config object. */
function backendDefaults(id: string | undefined): Backend {
  return BACKENDS[(id ?? defaultBackendId()).toLowerCase()] ?? BACKENDS.maple!;
}

/**
 * All configuration lives here. Everything is overridable by env var so the
 * project can be dropped onto someone else's machine and work unchanged.
 */
export const config = {
  /**
   * Which engine to talk to: maple | ollama | lmstudio | llamacpp | custom.
   * Defaults to maple on Apple Silicon and ollama everywhere else, because
   * defaulting to a backend the machine cannot run produces a confusing
   * connection error rather than a useful one.
   */
  backendId: env("BACKEND") ?? defaultBackendId(),

  /** Explicit overrides. When unset, the backend preset supplies these --
   *  except our own server's address, which the machine file may have moved
   *  off a held port (see machineBaseUrl). A getter: the port can be chosen
   *  while this process runs. */
  get modelBaseUrl(): string {
    const explicit = env("BASE_URL");
    if (explicit) return explicit;
    if (modelBaseUrlOverride) return modelBaseUrlOverride;
    const backend = env("BACKEND") ?? defaultBackendId();
    if (backend === "maple") {
      const moved = machineBaseUrl();
      if (moved) return moved;
    }
    return backendDefaults(env("BACKEND")).baseUrl;
  },
  modelName: env("MODEL") ?? backendDefaults(env("BACKEND")).model,

  /** The mlx-lm-deepgrove checkout and weights. See resolveRuntimeDir(). */
  runtimeDir: resolveRuntimeDir(),

  /** Everything enio persists lives under here. Delete it to factory-reset. */
  dataDir,
  machineStateDir,

  /**
   * Filesystem + shell tools are hard-scoped to this directory. Nothing outside
   * it is readable or writable, no matter what the model asks for.
   */
  workspace: resolve(env("WORKSPACE") ?? join(home, "enio-workspace")),

  /** Port for our own OpenAI-compatible endpoint (not the raw model server). */
  agentPort: Number(env("AGENT_PORT") ?? 8787),

  /**
   * Bind address. Loopback by default. Prefer a tunnel (see docs/remote-access.md) over
   * changing this — a tunnel needs no open inbound port at all, which is one
   * fewer thing that can be wrong.
   */
  agentHost: env("AGENT_HOST") ?? "127.0.0.1",

  /** Inspector UI. Always loopback-only — it exposes prompts and memory. */
  inspectPort: Number(env("INSPECT_PORT") ?? 8788),

  /** Local embedding model, run through ONNX in-process. ~130MB, downloaded once. */
  embeddingModel: env("EMBED_MODEL") ?? "Xenova/bge-small-en-v1.5",

  /**
   * Search providers, tried in this order. SearXNG is preferred: self-hosted,
   * no key, no account. `docker compose up -d` in searxng/ starts one.
   * Remember to enable JSON output in its settings.yml or it returns 403.
   */
  searxngUrl: process.env.SEARXNG_URL ?? "",
  braveApiKey: process.env.BRAVE_API_KEY ?? "",
  tavilyApiKey: process.env.TAVILY_API_KEY ?? "",

  /**
   * Vision. Deliberately separate from the chat backend: the main model stays
   * text-only and images are turned into text before it sees them, so this can
   * be swapped without touching anything upstream.
   *
   * auto = describe with a VLM if one is available, otherwise OCR
   * ocr  = tesseract only, zero resident memory, no model needed
   * vlm  = require a vision model, error if missing
   * off  = report dimensions only
   */
  visionMode: env("VISION_MODE") ?? "auto",

  /**
   * moondream is the default because of memory, not quality: 1.7GB alongside
   * Maple's 6.9GB is comfortable on a 16GB machine. gemma3:4b or qwen3-vl:4b
   * describe better if you have the headroom.
   */
  visionModel: env("VISION_MODEL") ?? "moondream:v2",
  visionBaseUrl: env("VISION_URL") ?? "http://127.0.0.1:11434",

  /**
   * Which vision server to talk to: mlx | ollama | auto.
   *
   * auto prefers mlx-vlm and falls back to Ollama, because mlx-vlm is the same
   * runtime Maple already uses — one framework, one set of weights formats, and
   * no second daemon to install. Ollama remains supported because it is what
   * anyone already running it will have.
   */
  visionBackend: env("VISION_BACKEND") ?? "auto",

  /**
   * mlx-vlm's OpenAI-compatible server. Port chosen to avoid the four already
   * in play: 8080 model, 8081 llama.cpp's preset, 8787 agent, 8788 inspector.
   */
  visionMlxUrl: env("VISION_MLX_URL") ?? "http://127.0.0.1:8082",

  /**
   * Qwen3-VL-4B at 4-bit: ~2.5GB, and by a wide margin the most used VLM in
   * mlx-community, which matters for a format that breaks easily. It sits
   * beside Maple's 6.9GB without crowding a 16GB machine.
   */
  visionMlxModel: env("VISION_MLX_MODEL") ?? "mlx-community/Qwen3-VL-4B-Instruct-4bit",

  /**
   * Its own venv, deliberately. mlx-vlm depends on mlx-lm, and installing it
   * next to the Maple runtime risks pip replacing the editable checkout — which
   * carries the tool-parser patch that makes tool calls work at all.
   */
  visionVenvDir: env("VISION_VENV") ?? join(dataDir, "vision-venv"),

  /**
   * Whisper for dictation, in the same venv as the vision model.
   *
   * small rather than large-v3-turbo: ~500MB against ~1.5GB, and dictation is
   * short utterances in a quiet room by someone who can see the result and fix
   * it. The accuracy the larger model buys is mostly on long noisy audio, which
   * is not this.
   */
  voiceModel: env("VOICE_MODEL") ?? "mlx-community/whisper-small-mlx",

  /**
   * The model used for the interim passes while someone is still speaking.
   *
   * The same one, now. tiny was chosen when every pass paid a second of process
   * startup and the smaller model was meaningfully quicker; with the worker
   * resident both answer in well under a tenth of a second, so tiny bought
   * nothing and cost accuracy — it hallucinated "Old Old Old Old" into the
   * message box from a half-finished sentence. Kept as a separate setting so a
   * slower machine can still trade accuracy for speed.
   */
  voiceModelFast: env("VOICE_MODEL_FAST") ?? "mlx-community/whisper-small-mlx",

  /**
   * How sure the wake word has to be, when a person has moved it.
   *
   * Null is the detector's own floor (scripts/wake_word.py, set on synthetic
   * voices). A mean log-probability: nearer zero is stricter. Somebody whose
   * "Hey Enio" is not heard lowers it a little at a time (-5.8, -6.5) and
   * pays in other words waking it; a wake check's answer carries the score
   * so the number is chosen from what their own voice scores.
   */
  wakeFloor: wakeFloorFrom(env("WAKE_FLOOR")),

  /**
   * Where the user is, for anything that depends on it.
   *
   * Empty means guess from the machine's time zone, which names a city and
   * needs no request. An IP lookup would tell a third party roughly where
   * someone lives every time they asked about the weather, which is a strange
   * trade for a project whose whole claim is that nothing leaves the machine.
   */
  location: env("LOCATION") ?? "",

  /**
   * Which system voice reads replies. Empty means macOS's default, which is
   * Samantha on a stock install and sounds it.
   *
   * The good ones are downloads, not code: System Settings → Accessibility →
   * Spoken Content → System Voice → Manage Voices, where the Premium entries
   * are neural and land in the hundreds of megabytes. `say -v '?'` lists what
   * is actually installed. Kokoro through mlx-audio would be better still and
   * needs no download, but in 0.4.7 it builds its pipeline and then writes no
   * audio at all — through its own API as well as through mlx-vlm's server.
   */
  voiceName: env("VOICE") ?? "",

  /**
   * How replies are spoken: kokoro | say | off.
   *
   * kokoro is an 82M ONNX model that runs in-process through the same
   * transformers stack the embeddings already use — no venv, no daemon, and
   * nothing for anyone to install by hand. It sounds like a person; the macOS
   * default sounds like 2003.
   *
   * `say` remains the fallback for when the model cannot be fetched, and
   * because it is the only option that needs nothing at all.
   */
  ttsEngine: env("TTS") ?? "kokoro",

  /**
   * One of Kokoro's 28 voices; `enio voice --voices` lists them.
   *
   * Male on purpose, to sit apart from Siri rather than beside it -- an
   * assistant that sounds like the system assistant invites the comparison,
   * and this one is not trying to be that. Picked by listening to the five
   * male voices Kokoro grades C or better, not from the table: am_fenrir,
   * am_michael and am_puck all grade C+, and the British bm_george and
   * bm_fable a step below at C.
   *
   * af_heart, the previous default, is still the best-sounding voice in the
   * set at grade A -- this trades a little quality for not being mistaken for
   * something else.
   */
  kokoroVoice: env("TTS_VOICE") ?? "am_fenrir",

  /**
   * q8 rather than fp32: about a quarter the download and quick enough that
   * synthesis finishes well before anyone has read the reply. The difference
   * is audible only next to the full-precision model, not next to a system
   * voice.
   */
  kokoroModel: env("TTS_MODEL") ?? "onnx-community/Kokoro-82M-v1.0-ONNX",

  /**
   * The desktop's avatar file, when it is not one of the two the data dir
   * knows (avatar.ts). A path to a GLB with the ARKit and Oculus blend
   * shapes the face needs; unset means custom.glb, then default.glb.
   */
  avatarPath: env("AVATAR") ?? "",

  /**
   * How many messages stay verbatim before older ones are folded into a
   * summary. Roughly twenty exchanges, which is longer than most sessions and
   * short enough that the prompt does not crowd out the answer.
   */
  historyWindow: Number(env("HISTORY_WINDOW") ?? 40),

  /**
   * How many tokens of conversation the model is allowed to carry, system
   * prompt included.
   *
   * Not the model's context limit, which is 128k and misleading. Measured on
   * Maple with greedy decoding, a fact planted mid-conversation and asked for
   * at the end is recalled 4/4 at 1.5k tokens, 2/4 at 3k, 1/4 at 6k and 0/4 at
   * 12k. The window the model *has* is roughly a hundred times the window it
   * can actually use, and past the edge it does not report losing the thread,
   * it invents a confident answer -- which is the failure worth designing
   * against.
   *
   * So this is the honest limit rather than the advertised one, set at the top
   * of the reliable band. Raising it does not buy memory, it buys
   * confabulation; the way to hold more is to remember it (facts, recall),
   * not to keep it in the window.
   */
  contextBudget: Number(env("CONTEXT_BUDGET") ?? 2000),

  /**
   * Unload the vision model the instant it answers. Ollama's default is 5
   * minutes, which on a 16GB machine means it sits on top of Maple long after
   * it was needed. Set to "5m" if you attach images constantly and would
   * rather pay memory than reload time.
   */
  visionKeepAlive: env("VISION_KEEP_ALIVE") ?? 0,
  visionTimeoutMs: Number(env("VISION_TIMEOUT") ?? 120_000),

  /**
   * Overrides where OCR language data is read from. Normally unset: the data
   * ships as an npm dependency and is read from node_modules, so OCR never
   * touches the network.
   */
  tesseractLangPath: env("TESSERACT_LANG_PATH") ?? "",

  /**
   * SMTP. Withheld entirely unless host and from are set, so the tool never
   * exists in a state where it can only fail.
   */
  smtpHost: env("SMTP_HOST") ?? "",
  smtpPort: Number(env("SMTP_PORT") ?? 587),
  smtpUser: env("SMTP_USER") ?? "",
  smtpPass: env("SMTP_PASS") ?? "",
  emailFrom: env("EMAIL_FROM") ?? "",

  /**
   * Whether a person's Send can reach a mail transport. Off by default.
   *
   * It used to mean "the model's send_email call sends". No call sends
   * now: the tool writes a draft into the outbox (outbox.ts) and only a
   * person's Send, over an authenticated route or from a terminal, goes
   * out. With this off the draft is still written, shown and kept, and
   * Send answers that sending is switched off.
   */
  emailSend: env("EMAIL_SEND") === "1",

  /** Optional recipient allowlist. Accepts addresses or "@domain" rules. */
  emailAllowedTo: (env("EMAIL_ALLOWED_TO") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),

  /**
   * IMAP, for reading. Read-only in every operation — nothing here deletes,
   * moves, or marks messages read.
   *
   * Most providers now require an app-specific password rather than your
   * account password; Gmail and Outlook have largely disabled plain IMAP auth.
   */
  imapHost: env("IMAP_HOST") ?? "",
  imapPort: Number(env("IMAP_PORT") ?? 993),
  imapUser: env("IMAP_USER") ?? "",
  imapPass: env("IMAP_PASS") ?? "",

  /** Folders the model may open. Empty means all — worth narrowing. */
  imapFolders: (env("IMAP_FOLDERS") ?? "INBOX")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),

  /**
   * Desktop control: screenshots and AppleScript. Off by default because
   * AppleScript can do anything you can do, which meaningfully raises what a
   * wrong tool call costs.
   */
  desktopEnabled: env("DESKTOP") === "1",

  /** Playwright page-load budget. SPAs are slow; this is not a network timeout. */
  browserTimeoutMs: Number(env("BROWSER_TIMEOUT") ?? 30_000),

  /**
   * Clicking and typing on web pages. Off by default because it dissolves a
   * boundary the read-only browser gets for free: a specialist that only reads
   * cannot be made to *do* anything by a hostile page. With this on, a page's
   * instructions can become clicks in a session that may be logged in
   * somewhere. The blast radius stays the browser — no shell, no filesystem —
   * but inside it, turning this on is trusting the pages you send the agent to.
   */
  browserAct: env("BROWSER_ACT") === "1",

  /**
   * Whether the browsing session's cookies and localStorage survive restarts
   * (saved under the data dir, readable only by the owner). On by default
   * because a login that evaporates on restart makes the session browser
   * pointless — and off by a flag rather than never, because cookies on disk
   * are a real thing someone may refuse. This is persistence for the agent's
   * *own* browser; nothing ever reads the user's daily browser profile.
   */
  browserPersist: env("BROWSER_PERSIST") !== "0",

  /**
   * Whether a search with no provider configured goes through the agent's
   * own browser (tools/web.ts, browserSearch). On where the browser is
   * installed, off by `ENIO_SEARCH_BROWSER=0`: it sends the search to Bing,
   * and somebody may want the plain DuckDuckGo page instead. Under node's
   * test runner it is off unless set to 1, so that no suite opens a
   * browser on the web because the developer has one installed.
   */
  searchBrowser: env("SEARCH_BROWSER") === "1" || (env("SEARCH_BROWSER") !== "0" && !process.env.NODE_TEST_CONTEXT),

  /**
   * How often the daemon checks the watch list (a cron expression). Watches
   * are "tell me if something changed", distinct from tasks' "run this at
   * 9am" — see heartbeat.ts. Every 30 minutes by default; "off" (or "0")
   * disables the heartbeat without touching the watches themselves.
   */
  heartbeatSchedule: (() => {
    const v = (env("HEARTBEAT") ?? "*/30 * * * *").trim();
    return v === "0" || v.toLowerCase() === "off" ? "" : v;
  })(),

  /**
   * What the agent calls itself.
   *
   * Without this the model answers "who are you" with whatever identity its
   * weights carry -- the underlying model name -- which is accurate and useless:
   * the user is talking to enio, not to Maple, and the two have different
   * capabilities. Env-overridable so a fork does not have to patch a prompt.
   */
  agentName: env("NAME") ?? "Enio",

  /**
   * Who made this assistant.
   *
   * Stated because leaving it unstated is not neutral: asked who created it,
   * the model answers from its weights and credits whoever trained the model
   * underneath -- DeepGrove, who made Maple and had nothing to do with this.
   * A gap in the prompt gets filled with something confident and wrong, so the
   * fact goes in rather than a rule against guessing. Env-overridable
   * alongside the name, since a fork renaming one wants the other.
   */
  agentAuthor: env("AUTHOR") ?? "Mariz Melo",

  /**
   * The language model, named for the prompt rather than for the wire.
   *
   * modelName above is an API identifier ("maple-2bit-mlx"); this is what the
   * assistant should call it when a user asks what it runs on. Separate
   * because the honest answer to "what model do you use" is a name, not a
   * quantisation.
   */
  modelLabel:
    env("MODEL_LABEL") ??
    ((env("BACKEND") ?? defaultBackendId()) === "maple"
      ? "Maple"
      : (env("MODEL") ?? backendDefaults(env("BACKEND")).model)),

  /** Sampling defaults — these are the values DeepGrove benchmarks Maple with. */
  temperature: Number(env("TEMP") ?? 1.0),
  topP: Number(env("TOP_P") ?? 0.95),

  /**
   * Ceiling on a single completion, sent explicitly on every request.
   *
   * It has to be a positive number rather than "unlimited": mlx-lm validates
   * max_tokens >= 0 and raises from inside the request handler, which drops the
   * connection instead of returning a 400 — the client sees only "fetch
   * failed". Omitting the field is no better, since mlx-lm then falls back to
   * its own 512 default and truncates answers mid-sentence.
   *
   * The number itself is a latency rail. Maple's chat template appends a
   * <think> block on every generation unconditionally — there is no flag to
   * turn it off — and the model will reason until something cuts it off. So the
   * ceiling is what a turn costs in the bad case, and it trades two failures
   * against each other: too high and a one-line answer takes a minute, too low
   * and a question needing any deliberation returns *nothing at all*, because
   * the budget went entirely on reasoning that then gets stripped.
   *
   * 2048 is where those meet. Short answers stop early and are unaffected;
   * questions over an attachment come back with something rather than blank.
   * Raise ENIO_MAX_TOKENS if you would rather wait than be told less.
   */
  maxTokens: Number(env("MAX_TOKENS") ?? 2048),

  /**
   * The same ceiling for a turn that can write files, where the output IS the
   * work rather than a sentence about it.
   *
   * This is not a bigger number for its own sake — it is the difference
   * between the coder working and not. A `write_file` call carries the whole
   * file inside one JSON string, so a 200-line page is already past 2048
   * tokens; the generation is cut mid-string, mlx-lm cannot parse the call and
   * DROPS it, and the turn arrives as an empty reply. Measured on this
   * failure: "add a todo app to this file" logged three
   * `Failed to parse tool call (Unterminated string…)` warnings in the model
   * server while the app showed a model that appeared to say nothing and a
   * file that stayed empty. Nothing above the server can repair that — the
   * text never reaches enio.
   *
   * The latency argument that sizes the chat ceiling does not apply here: this
   * budget is only reached when a file is genuinely being written, and a user
   * who asked for a file will wait for the file. Turns that write nothing stop
   * early and are unaffected, because the ceiling is a cap, not a target.
   */
  maxTokensWrite: Number(env("MAX_TOKENS_WRITE") ?? 8192),

  /**
   * Ceiling on the model server's KV cache, in gigabytes.
   *
   * mlx-lm bounds that cache by slot count (ten) and not by size unless told
   * to, and Maple's KV runs 48KB per token -- ten long threads is several GB
   * on top of the weights. Derived from installed RAM so the same build
   * behaves on 16GB and 64GB machines, and clamped: below ~1GB the cache stops
   * holding a useful conversation and every turn re-prefills, above 4GB it
   * competes with the rest of the desktop for nothing a single user notices.
   *
   * Installed rather than free memory, deliberately -- free memory at launch
   * says nothing about free memory an hour later, and a cache sized against a
   * momentarily busy machine would stay small for the whole session.
   */
  promptCacheGb: Number(
    env("PROMPT_CACHE_GB") ??
      Math.min(4, Math.max(1, Math.round(totalmem() / 1024 ** 3 / 12))),
  ),

  /**
   * How many distinct KV caches the model server keeps (mlx-lm's
   * --prompt-cache-size). Ten by default, and ten is what ate a 24GB machine.
   *
   * The arithmetic is not subtle. Qwen3 4B holds 144KB of KV per token, so a
   * slot carrying a 4k prompt and an 8k generation is 1.7GB, and ten of those
   * is 17GB before the weights. Measured on exactly that: the server grew to
   * 24GB on a 24GB machine, 1.4M pageouts, and the whole desktop crawled --
   * with --prompt-cache-bytes already set, which evidently does not hold the
   * line the way the flag name suggests. The slot count does.
   *
   * Derived from installed RAM for the same reason promptCacheGb is: the same
   * build has to behave on 16GB and on 64GB.
   *
   * Eight is the floor. It was two, then four. A slot is not a
   * conversation: the server keeps one entry per request it answered, drops
   * an entry only when a later one begins with all of it, and when it is
   * full drops the oldest, whatever its size and however recently it was
   * reused (LRUPromptCache in mlx-lm's models/cache.py, read 13 and 18
   * December 2026). One message is at least three requests with nothing in
   * common: the router's, the agent's, and memory extraction after the
   * reply; a follow-up's search query, the mood of the message and a tool
   * round whose prompt does not extend the last are more. With two slots
   * the agent's entry was gone before the next message looked for it, and
   * with four the router's was: half the owner's messages make five
   * requests or more, and of 42 router requests matched to the server's log
   * 25 were read whole again, 920 tokens and about three seconds each,
   * where a reused one took half a second. Run with stand-in entries, the
   * server's own cache found the router's prompt again at four requests a
   * message and never at five. By those counts eight slots keep it across
   * at most 85% of messages, where four kept it across 51%.
   *
   * What holds memory now is the byte cap (promptCacheGb), not this count:
   * the server as it is applies the cap as each request arrives, and in
   * 17,000 requests of the owner's log, some with ten slots, the most held
   * at any arrival was 2.7GB against a cap of 2GB. The 24GB above was an
   * earlier server. A short request's entry is about 0.13GB.
   *
   * Not measured: the server's memory over a long coding session with
   * eight slots, on any machine, and how often the router's prompt is
   * found again in real use.
   */
  promptCacheSlots: Number(
    env("PROMPT_CACHE_SLOTS") ??
      Math.min(10, Math.max(8, Math.floor(totalmem() / 1024 ** 3 / 6))),
  ),

  /**
   * Put what is chosen for a message (what memory has something on, the
   * facts recalled, the worked examples) back in the system message, where
   * it was until December 2026. Off: it rides on the message
   * (turn-context.ts), so that a request begins as the one before it did
   * and the model server does not read the tools and the thread again.
   *
   * A switch and not only a change because the move was shipped before it
   * was replayed on a model: every agent's use of memory was measured with
   * the facts in the system message. `scripts/reuse-bench.mjs` runs one
   * conversation both ways; this is its second arm, and the way back if
   * the replies are worse.
   */
  notesInSystem: env("NOTES_IN_SYSTEM") === "1",

  /** Safety rails on the agent loop. A small model can loop forever given the chance. */
  maxToolIterations: Number(env("MAX_ITERS") ?? 8),
  maxToolOutputChars: 8000,

  /** Budget for the memory block injected into the system prompt. */
  memoryBlockChars: 4000,
  shellTimeoutMs: 60_000,

  /**
   * How long a backgrounded command is watched before it is reported started.
   *
   * The window exists so the answer can be honest. A server that dies at once
   * — port in use, missing module, a typo in the path — would otherwise be
   * reported as running, and the next call would curl nothing and conclude
   * the page was broken. Long enough for a bind failure to surface, short
   * enough that it is not felt inside a turn that already takes seconds.
   */
  backgroundSettleMs: Number(env("BACKGROUND_SETTLE_MS") ?? 900),

  /** MCP servers to connect to. Same shape as Claude Desktop's config. */
  mcpConfigPath: env("MCP_CONFIG") ?? join(dataDir, "mcp.json"),

  /**
   * Hard ceiling on how many tools reach the model at once. A ~1B-active model
   * starts picking at random rather than reasoning past roughly this many tool
   * definitions.
   */
  maxExposedTools: Number(env("MAX_TOOLS") ?? 16),

  /**
   * Route each turn to a specialist with a narrow tool set. Costs one short
   * extra call per turn and substantially improves tool selection. Set
   * ENIO_ROUTING=0 to run as a single agent seeing every tool.
   */
  routingEnabled: (env("ROUTING") ?? "1") !== "0",
  /**
   * The router's fast tier (routing-fast.ts): nearest routing example by
   * embedding, taken when the gap to the runner-up specialist is at least
   * the margin, otherwise the model decides. Both numbers are measured
   * (scripts/route-bench.mjs, 46 held-out prompts): the model alone routed
   * 40/46 at 451ms median; the pair at margin 0.06 routed 41/46 with half
   * the requests answered in ~4ms. Off with ENIO_FAST_ROUTE=0.
   */
  fastRoute: env("FAST_ROUTE") !== "0",
  /**
   * A chat request that needs more than one agent is answered with a draft
   * plan instead of being routed to one of them (flow.ts). Off with
   * ENIO_FLOW_PLANS=0, which returns every message to the router.
   */
  flowPlans: env("FLOW_PLANS") !== "0",
  fastRouteMargin: (() => {
    const n = Number(env("FAST_ROUTE_MARGIN") ?? "0.06");
    return Number.isFinite(n) && n > 0 ? n : 0.06;
  })(),
  /**
   * The reply-mood label (mood.ts): nearest authored example by embedding,
   * taken when the gap to the runner-up mood is at least this margin,
   * otherwise neutral. Measured by scripts/mood-bench.mjs; the default is
   * the knee of that bench, not a guess.
   */
  moodMargin: (() => {
    const n = Number(env("MOOD_MARGIN") ?? "0.03");
    return Number.isFinite(n) && n > 0 ? n : 0.03;
  })(),
  /** Speculative decoding with a small draft model when one applies (see
   *  draftFor). Opt-in, not default: measured on the 4B with the 0.6B
   *  draft, four identical temperature-0 requests gave up to three
   *  different answers, some with <|im_start|> leaked into the content,
   *  and the wrong tool on tasks the plain model gets right. The +38%
   *  throughput is real; so is that. Off until the draft path is exact. */
  speculative: env("SPECULATIVE") === "1",
} as const;

/** Throws on an unknown backend id, with the valid list. Call once at startup. */
export function activeBackend(): Backend {
  return resolveBackend(config.backendId);
}

export function ensureDirs(): void {
  mkdirSync(config.machineStateDir, { recursive: true });
  mkdirSync(config.dataDir, { recursive: true });
  mkdirSync(config.workspace, { recursive: true });
  // The document library's drop-folder root. Created eagerly so it exists in
  // Finder before anyone reads the docs: dropping a file in is the feature.
  mkdirSync(join(config.workspace, "library"), { recursive: true });
}

export const dbPath = () => join(config.dataDir, "memory.db");
