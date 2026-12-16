import { spawn, spawnSync, execFileSync } from "node:child_process";
import { createConnection, createServer } from "node:net";
import { existsSync, mkdirSync, openSync, statSync, symlinkSync } from "node:fs";
import { release, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { DRAFT_TOKENS, draftFor } from "./model-catalogue.js";
import { config, projectRoot, setModelBaseUrl } from "./config.js";
import { serverIsUp } from "./model.js";
import {
  otherModelClients,
  registerModelClient,
  unregisterModelClient,
} from "./model-clients.js";
import { canRunMaple, isWindows, whyNoMaple } from "./platform.js";
import { cannotServe, isOwnLlamaServer, llamaServerArgs, llamaServerPath } from "./llama-runtime.js";
import { catalogueModel } from "./model-catalogue.js";
import {
  MAPLE,
  SwitchRefused,
  cannotSwitch,
  currentModelId,
  currentModelLabel,
  modelIsCached,
  setModelId,
  setMachineBaseUrl,
} from "./model-settings.js";

/**
 * How the model server is launched, in one place because there are two callers
 * (`enio start` and the desktop backend) and a flag that only one of them
 * passes is a difference nobody notices until the two behave differently.
 *
 * The KV-cache byte cap is the load-bearing one. mlx-lm bounds the prompt
 * cache by *slot count* (ten) and, unless told otherwise, not by size at all --
 * `--prompt-cache-bytes` has no default. Ten slots is a fine bound when a slot
 * is a short chat and a bad one when it is a long thread: Maple's KV runs
 * 48KB per token, so ten 16k-token conversations is 7.3GB of cache on top of
 * roughly 5GB of weights. That fits on the 64GB machines these numbers usually
 * come from and does not fit here.
 *
 * How the cap is sized, and why, is in config.ts alongside the setting.
 */
/**
 * Is a model server already loading, or already up?
 *
 * `serverIsUp` asks over HTTP, which is the right question once the server
 * listens and the wrong one for the ninety seconds it spends reading 5GB of
 * weights off disk first. During that window a second launch sees a free port
 * and starts another server, and two of them is roughly 12GB -- enough to put
 * a 24GB machine into swap, which is what it looks like when the whole
 * computer stops responding while the app is starting.
 *
 * So this asks the other question: is such a process already running at all.
 * Matched on the command line rather than a pidfile, because a pidfile has to
 * survive a crash to be worth anything and this needs no cleanup to be
 * correct.
 */
/**
 * How long to wait for a model server someone else is starting, in 2s ticks.
 *
 * Bounded by the desktop's own patience rather than by how long a load can
 * take. Waiting longer than the caller will wait is worse than starting a
 * duplicate: the app reports "Maple did not respond" and never goes on to
 * start the agent, so nothing works at all -- which is exactly what an
 * unbounded 180s wait did against a 120s timeout.
 */
export const WAIT_FOR_EXISTING_TICKS = 45;

export function modelServerPid(): number | null {
  try {
    const out = execFileSync("/bin/ps", ["-axo", "pid=,command="], { encoding: "utf8" });
    for (const line of out.split("\n")) {
      const match = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (!match) continue;
      const pid = Number(match[1]);
      // Structural match on the actual invocation rather than the bare string
      // "mlx_lm.server", which also appears in any shell command that mentions
      // it -- including the diagnostics people run while debugging this. A
      // false positive costs ninety seconds of waiting for a server that does
      // not exist.
      // Either interpreter name: "Enio Model" is the symlink we launch under
      // now, "python" covers a server started by an older build or by hand.
      // Missing one of them would mean starting a duplicate beside it, or
      // failing to reap it -- the two failures this whole mechanism exists to
      // prevent.
      const isModelServer =
        /(python[\d.]*|Enio Model)["']?\s+-m\s+mlx_lm\.server/.test(match[2]!);
      // The other runtime, and only one Enio started: a llama-server the
      // person runs for something else is not waited for and not stopped.
      if (pid !== process.pid && (isModelServer || isOwnLlamaServer(match[2]!))) {
        return pid;
      }
    }
  } catch {
    // ps is missing or refused; treat as "cannot tell" and let the HTTP check
    // decide, which is the behaviour this had before.
  }
  return null;
}

/**
 * The model server's python binary, under a name worth reading.
 *
 * Activity Monitor's Process Name column is the executable's last path
 * component, so the process holding six gigabytes showed up as "python" among
 * whatever else on the machine is also python. A symlink beside the real
 * interpreter fixes that without touching the venv: CPython resolves its
 * prefix from the directory the executable lives in, and a sibling symlink is
 * still in that directory -- verified by importing mlx through it.
 *
 * Falls back to plain python if the link cannot be made. A readable name in a
 * process list is not worth failing a launch over.
 */
export function venvPythonPath(): string {
  return join(config.runtimeDir, ".venv", "bin", "python");
}

export function modelServerBinary(): string {
  const real = venvPythonPath();
  const friendly = join(dirname(real), MODEL_PROCESS_NAME);
  try {
    if (!existsSync(friendly)) symlinkSync(real, friendly);
    return friendly;
  } catch {
    return real;
  }
}

/** Shown in Activity Monitor. Kept in step with the matcher below. */
export const MODEL_PROCESS_NAME = "Enio Model";

/** The port the configured base URL names, so the server we start is the one
 *  everything else is pointed at. Hardcoding 8080 here while the agent read
 *  ENIO_BASE_URL meant an overridden setup started a server nobody would call. */
export function modelServerPort(): string {
  try {
    return new URL(config.modelBaseUrl).port || "8080";
  } catch {
    return "8080";
  }
}

export function modelServerArgs(modelPath: string): string[] {
  return [
    "-m", "mlx_lm.server",
    "--model", modelPath,
    "--trust-remote-code",
    "--flash-head",
    "--prompt-cache-bytes", `${config.promptCacheGb}G`,
    // The one that actually bounds memory: --prompt-cache-bytes did not stop
    // ten slots of long-generation KV from reaching 24GB on a 24GB machine.
    "--prompt-cache-size", `${config.promptCacheSlots}`,
    "--port", modelServerPort(),
    ...draftArgs(),
  ];
}

/** What starts the server for one model: the program, its arguments, where
 *  it runs, and how long a first load may take before it is called stuck. */
export interface ServerCommand {
  bin: string;
  args: string[];
  cwd: string;
  seconds: number;
}

/**
 * The command for a model, whichever runtime serves it. One function
 * because there are two places that spawn the server (`enio up`, which the
 * desktop launches, and startMaple) and a model that one of them cannot
 * start is a model that works from a terminal and not from the window.
 *
 * Throws, in words for the person, when the runtime the model needs is not
 * on this machine.
 */
export function modelServerCommand(id: string = currentModelId()): ServerCommand {
  const entry = catalogueModel(id);
  if (entry?.runtime === "llamacpp") {
    const refused = cannotServe(id);
    if (refused) throw new Error(refused);
    // mlx_lm fetches what it is missing; llama-server exits on a path that
    // is not there, and the only account of it would be a line in the log.
    if (!modelIsCached(id)) {
      throw new Error(
        `${entry.label} is the chosen model and its files are not on this computer.\n` +
          `Download it from the model picker (Other local models…), or choose another:  enio models use <model>\n`,
      );
    }
    return {
      bin: llamaServerPath()!,
      args: llamaServerArgs(entry, modelServerPort()),
      cwd: config.dataDir,
      // 45 seconds measured for 17GB from a warm disk; a cold one reads all
      // of it first.
      seconds: 240,
    };
  }
  if (!existsSync(venvPythonPath())) {
    throw new Error(
      `No model runtime found at ${config.runtimeDir}\n\n` +
        `Install it with:   bash install.sh\n` +
        `Point elsewhere:   ENIO_DIR=/path/to/runtime\n`,
    );
  }
  const path = id === MAPLE ? join(config.runtimeDir, "maple-2bit-mlx") : id;
  return { bin: modelServerBinary(), args: modelServerArgs(path), cwd: config.runtimeDir, seconds: 90 };
}

/**
 * The draft model, when this machine and model warrant one: the catalogue
 * names it, its weights are here, the machine is not small (the draft is
 * ~350MB more resident, and on 8GB the target already sits at the GPU's
 * wired-memory limit — the model a small machine gets has no draft anyway),
 * and the user turned it on. Drafting makes the server serve requests one
 * at a time instead of batched; for one person on one machine that is not
 * a cost, and the prompt cache is kept on that path. What IS a cost, and
 * why this is opt-in: with the draft, identical temperature-0 requests do
 * not return identical answers, control tokens leak into content, and tool
 * choice flips on tasks the plain model gets right (see DECISIONS.md).
 */
function draftArgs(): string[] {
  if (!config.speculative) return [];
  const draft = draftFor(currentModelId());
  if (!draft || !modelIsCached(draft)) return [];
  if (totalmem() < 12 * 1024 ** 3) return [];
  return ["--draft-model", draft, "--num-draft-tokens", `${DRAFT_TOKENS}`];
}

/**
 * Bringing the configured backend up.
 *
 * One rule governs all of this: only stop what we started. A model server that
 * was already running belongs to someone else — Ollama in particular is usually
 * a shared system service, and killing it on exit would break whatever else was
 * using it.
 */

export interface RunningBackend {
  /** Stops the process only if this call is what started it. */
  stop(): void;
}

export interface EnsureOptions {
  log(message: string): void;
  /** Asked before a multi-gigabyte download. Non-interactive callers say no. */
  confirm(question: string): Promise<boolean>;
}

const NOOP: RunningBackend = { stop: () => {} };

/**
 * A claim on a model server this process did not start.
 *
 * Releasing it shuts the server down only if nothing else still wants it --
 * "last one out", rather than "whoever started it". The process that started
 * it may well exit first, which is exactly the case that used to kill an
 * attached CLI mid-answer.
 */
function sharedClaim(): RunningBackend {
  registerModelClient();
  return { stop: releaseSharedClaim };
}

function releaseSharedClaim(): void {
  if (unregisterModelClient().length > 0) return;
  const pid = modelServerPid();
  if (pid === null) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    /* already gone */
  }
}

/**
 * Claim the shared model server for the lifetime of this process.
 *
 * For the entry points that attach to a server rather than start one --
 * `enio chat`, `enio serve` -- which previously just probed the port and
 * carried on. Being invisible to the count is what let the desktop decide it
 * was the last user and shut the model down mid-session.
 *
 * The claim is released on the way out however that happens, and if this turns
 * out to be the last process using the server, it shuts it down: the process
 * that started it is not necessarily the one that should end it, and something
 * has to, or a quit desktop leaves five gigabytes behind.
 */
export function claimModelServer(): void {
  if (config.backendId !== "maple") return; // not ours to manage
  registerModelClient();

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    releaseSharedClaim();
  };

  process.on("exit", release);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      release();
      process.exit(0);
    });
  }
}

/**
 * Swap what the model server is serving, in place.
 *
 * Persist first, then stop the running server, then start one -- which reads
 * the setting just written. Persisting first is what makes a crash mid-swap
 * self-healing: whatever brings the server up next serves the chosen model,
 * rather than the machine flip-flopping depending on which process died.
 *
 * Only meaningful for our own server; a switched model on Ollama's system
 * service is Ollama's business.
 */
/**
 * A switch is under way in this process: the old server has been stopped,
 * or is about to be, and the new one is not answering yet.
 *
 * The window's launcher asks (GET /ping). A switch stops the server the
 * launcher started, on purpose, and the launcher took that for a crash:
 * "Model server stopped unexpectedly (code 0)" over the whole window, for
 * as long as the new model took to load, on a switch that was working.
 */
let switching = false;
export const modelSwitching = (): boolean => switching;

export async function switchModel(id: string, opts: EnsureOptions): Promise<void> {
  // Before the choice is written: a switch this Enio cannot make must leave
  // the machine's choice alone, and "previous" below must never be a name
  // that came from the launch (see cannotSwitch).
  // And a model whose runtime is not on this machine is refused here too,
  // while the server that works is still up: stopping it first would trade
  // a working model for ninety seconds of nothing and a revert.
  const refused = cannotSwitch() ?? cannotServe(id);
  if (refused) throw new SwitchRefused(refused);
  const previous = currentModelId();
  switching = true;
  try {
    await swap(id, previous, opts);
  } finally {
    switching = false;
  }
}

async function swap(id: string, previous: string, opts: EnsureOptions): Promise<void> {
  setModelId(id);

  const pid = modelServerPid();
  if (pid !== null) {
    opts.log(`Stopping the model server (pid ${pid}) to switch models`);
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      /* already gone */
    }
    // The port has to actually free before the replacement binds it.
    for (let i = 0; i < 15 && modelServerPid() !== null; i++) {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  try {
    await startMaple(opts);
  } catch (err) {
    // The setting persists before the attempt so a crash mid-swap heals
    // forward -- but a model that will not *load* must not stay chosen, or
    // every boot from here on serves ninety seconds of failure. Put the old
    // one back, on disk and running.
    opts.log(`${id} failed to start; reverting to ${previous}`);
    setModelId(previous);
    await startMaple(opts).catch(() => {});
    throw err;
  }
}

export async function ensureBackend(opts: EnsureOptions): Promise<RunningBackend> {
  if (await serverIsUp()) {
    opts.log(`Using the ${config.backendId} server already running on ${config.modelBaseUrl}`);
    // The Ollama app keeps a server running with or without the model in
    // it, so one that was already up says nothing about the model; asked
    // only of an Ollama Enio started, its absence was the first message's
    // 404.
    if (config.backendId === "ollama") await ensureModelPulled(opts);
    // Ollama is a system service somebody else manages; joining a count that
    // could decide to shut it down would be overreach. Our own server is
    // shared, so attaching to it is a claim like any other.
    return config.backendId === "maple" ? sharedClaim() : NOOP;
  }

  switch (config.backendId) {
    case "maple":
      return startMaple(opts);
    case "ollama":
      return startOllama(opts);
    case "apple":
      return startApple(opts);
    default:
      throw new Error(
        `enio can't start a ${config.backendId} server for you.\n` +
          `Start it yourself, then run 'enio chat'.\n` +
          `  lmstudio:  start the local server from the Developer tab\n` +
          `  llamacpp:  llama-server --jinja -m <model.gguf> --port 8081\n`,
      );
  }
}

/**
 * Before our own server binds: if something that is not a model server
 * holds the port, move. Shared by the two paths that spawn the server --
 * `enio up` (what the desktop launches) and `enio start` -- because the
 * first version lived in only one of them and the desktop still failed to
 * bind. The move is remembered in the machine file so the agent, the
 * launcher and the next terminal all find the server; scanning up from +10
 * keeps the address stable across launches rather than a random ephemeral
 * port. An explicit ENIO_BASE_URL is a decision and is never moved off.
 */
export async function moveOffHeldPort(log: (m: string) => void): Promise<void> {
  const held = Number(modelServerPort());
  const holder = await portHolder(held);
  if (!holder) return;
  if (process.env.ENIO_BASE_URL || process.env.MAPLE_BASE_URL) {
    throw new Error(
      `Port ${held} is taken by ${holder}, which is not a model server, ` +
        `and ENIO_BASE_URL names it. Free the port or set ENIO_BASE_URL to another one.\n`,
    );
  }
  const port = await freePortFrom(held + 10);
  const url = `http://127.0.0.1:${port}/v1`;
  setMachineBaseUrl(url);
  setModelBaseUrl(url);
  log(`Port ${held} is taken by ${holder} — serving on ${port} instead (remembered in model.json)`);
}

/** The first port from `start` that nothing is listening on. Asks the OS
 *  by binding, which is the only test that cannot be wrong about it. */
export async function freePortFrom(start: number, tries = 20): Promise<number> {
  for (let port = start; port < start + tries; port++) {
    const free = await new Promise<boolean>((resolve) => {
      const srv = createServer();
      srv.once("error", () => resolve(false));
      srv.listen(port, "127.0.0.1", () => srv.close(() => resolve(true)));
    });
    if (free) return port;
  }
  throw new Error(`No free port between ${start} and ${start + tries - 1}.`);
}

/** The program listening on a local port, or null when nothing is. A TCP
 *  connect says whether the port is held; lsof names the holder when it can,
 *  and "another program" is the honest fallback when it cannot. */
export async function portHolder(port: number): Promise<string | null> {
  const held = await new Promise<boolean>((resolve) => {
    const sock = createConnection({ host: "127.0.0.1", port });
    const done = (v: boolean) => {
      sock.destroy();
      resolve(v);
    };
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
    sock.setTimeout(1000, () => done(false));
  });
  if (!held) return null;
  try {
    const pid = execFileSync("lsof", ["-tiTCP:" + port, "-sTCP:LISTEN"], { encoding: "utf8" }).trim().split("\n")[0];
    if (pid) {
      const name = execFileSync("ps", ["-o", "comm=", "-p", pid], { encoding: "utf8" }).trim();
      if (name) return `${name.split("/").pop()} (pid ${pid})`;
    }
  } catch {
    /* No lsof, or nothing readable: still held. */
  }
  return "another program";
}

/* ---------- apple ------------------------------------------------------- */

/**
 * The bridge to Apple's on-device model is a single Swift file, compiled
 * here on first use with the Command Line Tools' swiftc (no Xcode, no
 * package) into the data dir, and recompiled whenever the source is newer —
 * a git pull is exactly what makes the binary stale. macOS 26 is Darwin 25;
 * older systems have no FoundationModels framework to link against, and the
 * bridge itself exits 2 when Apple Intelligence is not enabled, which is
 * the message the user needs rather than a port that never answers.
 */
async function startApple(opts: EnsureOptions): Promise<RunningBackend> {
  if (process.platform !== "darwin" || Number(release().split(".")[0]) < 25) {
    throw new Error(
      `Apple's on-device model needs macOS 26 or later on Apple Silicon.\n\n` +
        `Everything else in enio works here. Switch backends:\n` +
        `    ENIO_BACKEND=maple enio start\n`,
    );
  }
  const source = join(projectRoot, "scripts", "apple-fm", "server.swift");
  const binary = join(config.dataDir, "apple-fm", "server");
  const stale = !existsSync(binary) || statSync(binary).mtimeMs < statSync(source).mtimeMs;
  if (stale) {
    opts.log("Compiling the Apple Intelligence bridge (first run, or the source changed)…");
    mkdirSync(join(config.dataDir, "apple-fm"), { recursive: true });
    const build = spawnSync("swiftc", ["-O", "-o", binary, source], { encoding: "utf8" });
    if (build.status !== 0) {
      throw new Error(
        `Could not compile the bridge. Xcode's Command Line Tools with the macOS 26 SDK are needed:\n` +
          `    xcode-select --install\n\n${(build.stderr || "").split("\n").filter((l) => l.includes("error")).slice(0, 5).join("\n")}`,
      );
    }
  }
  const logPath = join(config.dataDir, "apple-fm.log");
  const log = openSync(logPath, "a");
  const child = spawn(binary, ["--port", modelServerPort()], { stdio: ["ignore", log, log] });
  await waitForServer(child, opts, 20, "Starting Apple Intelligence", logPath);
  return { stop: () => kill(child) };
}

/* ---------- maple ------------------------------------------------------- */

async function startMaple(opts: EnsureOptions): Promise<RunningBackend> {
  if (!canRunMaple()) {
    throw new Error(
      `${whyNoMaple()}\n\n` +
        `Everything else in enio works here. Switch backends:\n` +
        `    ENIO_BACKEND=ollama enio start\n`,
    );
  }

  // Already starting under another launcher: wait for it rather than adding a
  // second copy of a five-gigabyte process.
  const existing = modelServerPid();
  if (existing !== null) {
    opts.log(`A model server is already starting (pid ${existing}) — waiting for it`);
    for (let i = 0; i < WAIT_FOR_EXISTING_TICKS; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      if (await serverIsUp()) return NOOP;
      if (modelServerPid() === null) break; // it died; fall through and start one
    }
    if (await serverIsUp()) return NOOP;
  }

  const logPath = join(config.dataDir, "model-server.log");
  const log = openSync(logPath, "a");

  // The persisted model setting decides what gets served -- which is what
  // lets the choice survive the restart cycle: quitting the app shuts down
  // whichever server it was using, and before this the relaunch could only
  // ever bring Maple back. An HF id resolves from the local HF cache.
  //
  // An HF id whose weights are not cached yet would be handed to
  // mlx_lm.server, which downloads it silently -- gigabytes nobody agreed
  // to, timing out waitForServer halfway through. Ask first; a declined (or
  // non-interactive) answer falls back to the bundled Maple weights when
  // they exist, so a machine upgraded across the default-model change keeps
  // working without a surprise download.
  let id = currentModelId();
  if (id !== MAPLE && !modelIsCached(id)) {
    // mlx_lm fetches a missing MLX model itself once it is told to load it,
    // which is what a yes here means. Nothing fetches a model that names
    // its files but the downloader, so that one is never asked about: it is
    // a no, and the way to get it is the model picker.
    const fetched = catalogueModel(id)?.files ? false : await opts.confirm(`Download ${id}? (a few GB, one time)`);
    if (!fetched) {
      if (existsSync(join(config.runtimeDir, "maple-2bit-mlx", "config.json"))) {
        opts.log(`Weights for ${id} are not downloaded — serving Maple instead`);
        id = MAPLE;
      } else {
        throw new Error(
          `No weights for ${id} and no bundled Maple weights to fall back to.\n` +
            `Run 'bash install.sh' or download from the desktop model picker.`,
        );
      }
    }
  }
  const label = id === MAPLE ? "Maple" : (catalogueModel(id)?.label ?? currentModelLabel());

  // Something already answers on the port but is not a model server (the
  // probe above said so). Docker Desktop forwards container ports to
  // 127.0.0.1:8080; the server we are about to start would fail to bind
  // and the only evidence would be a line in model-server.log. Say it here.
  await moveOffHeldPort(opts.log);

  // After the port is settled: the command carries it. A model whose
  // runtime is missing says so here, before anything is spawned.
  const command = modelServerCommand(id);
  const child = spawn(command.bin, command.args, { cwd: command.cwd, stdio: ["ignore", log, log] });

  await waitForServer(child, opts, command.seconds, `Starting ${label} — first load reads the weights`, logPath);

  // Registered even though we started it: by the time we exit, a CLI or the
  // desktop may have attached, and starting it does not entitle us to end it.
  registerModelClient();
  return {
    stop: () => {
      if (unregisterModelClient().length > 0) {
        opts.log("Leaving the model server up — another enio process is using it");
        return;
      }
      kill(child);
    },
  };
}

/* ---------- ollama ------------------------------------------------------ */

/** Ollama's own API lives beside the OpenAI-compatible one, not under /v1. */
function ollamaRoot(): string {
  return config.modelBaseUrl.replace(/\/v1\/?$/, "");
}

function ollamaInstalled(): boolean {
  const probe = spawnSync(isWindows() ? "where" : "which", ["ollama"], {
    stdio: "ignore",
  });
  return probe.status === 0;
}

async function startOllama(opts: EnsureOptions): Promise<RunningBackend> {
  if (!ollamaInstalled()) {
    throw new Error(
      `Ollama isn't installed.\n\n` +
        `  Install it:  https://ollama.com/download\n` +
        `  Then:        ollama pull ${config.modelName}\n`,
    );
  }

  const logPath = join(config.dataDir, "ollama.log");
  const log = openSync(logPath, "a");
  const child = spawn("ollama", ["serve"], { stdio: ["ignore", log, log] });

  await waitForServer(child, opts, 20, "Starting Ollama", logPath);
  try {
    await ensureModelPulled(opts);
  } catch (err) {
    kill(child); // started for a model that is not there: nothing will use it
    throw err;
  }
  return { stop: () => kill(child) };
}

/**
 * A model that isn't pulled fails in a confusing way: the request 404s and it
 * reads like enio is broken. Checking up front turns that into one clear
 * prompt.
 */
async function ensureModelPulled(opts: EnsureOptions): Promise<void> {
  let tags: string[] = [];
  try {
    const res = await fetch(`${ollamaRoot()}/api/tags`, {
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const data = (await res.json()) as { models?: { name?: string }[] };
      tags = (data.models ?? []).map((m) => m.name ?? "").filter(Boolean);
    }
  } catch {
    return; // Not fatal — let the actual request produce the error.
  }

  if (modelIsPulled(config.modelName, tags)) return;

  opts.log(`Model "${config.modelName}" isn't pulled yet.`);
  if (tags.length > 0) opts.log(`Available: ${tags.join(", ")}`);

  const ok = await opts.confirm(`Pull ${config.modelName} now? (several GB)`);
  if (!ok) {
    throw new Error(
      `Can't continue without the model.\n` +
        `  Pull it:      ollama pull ${config.modelName}\n` +
        `  Or use one you have:  ENIO_MODEL=<name> enio start\n`,
    );
  }

  // Inherit stdio so Ollama's own progress bar reaches the terminal — a silent
  // multi-gigabyte download looks like a hang.
  const pull = spawnSync("ollama", ["pull", config.modelName], { stdio: "inherit" });
  if (pull.status !== 0) throw new Error(`ollama pull ${config.modelName} failed.`);
}

/**
 * Ollama reports tags as "qwen3:8b" but accepts a bare "qwen3", which then
 * resolves to "qwen3:latest". Comparing strings exactly would demand a pull
 * that isn't needed.
 */
export function modelIsPulled(wanted: string, tags: string[]): boolean {
  const target = wanted.toLowerCase();
  const normalized = tags.map((t) => t.toLowerCase());
  if (normalized.includes(target)) return true;
  if (!target.includes(":")) {
    return normalized.some((t) => t.split(":")[0] === target);
  }
  return false;
}

/* ---------- shared ------------------------------------------------------ */

async function waitForServer(
  child: ReturnType<typeof spawn>,
  opts: EnsureOptions,
  seconds: number,
  message: string,
  logPath: string,
): Promise<void> {
  let exitedEarly = false;
  child.on("exit", () => { exitedEarly = true; });

  process.stdout.write(`\x1b[2m${message}\x1b[0m`);
  for (let i = 0; i < seconds && !exitedEarly; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (i % 2 === 0) process.stdout.write("\x1b[2m.\x1b[0m");
    if (await serverIsUp()) {
      process.stdout.write("\n");
      return;
    }
  }
  process.stdout.write("\n");

  kill(child);
  throw new Error(
    (exitedEarly ? "It exited early. " : "It timed out. ") +
      `Check the log:\n  tail -50 ${logPath}\n`,
  );
}

function kill(child: ReturnType<typeof spawn>): void {
  try {
    child.kill("SIGTERM");
  } catch {
    /* already gone */
  }
}
