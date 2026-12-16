// Electron main process for Enio desktop.
//
// This file owns two things: the BrowserWindow, and the lifecycle of the two
// backend processes enio needs (the raw model server on :8080 and the
// agent's OpenAI-compatible endpoint on :8787). It does not talk to either
// server itself beyond health-checking them — all chat traffic happens in the
// renderer via fetch(), because that's where streaming response bodies are
// easiest to consume incrementally.
"use strict";

const {
  app, BrowserWindow, Menu, Tray, clipboard, dialog, ipcMain, nativeImage, nativeTheme, powerSaveBlocker, session, shell,
  systemPreferences,
} = require("electron");
const path = require("node:path");
const { execFile, spawn, spawnSync } = require("node:child_process");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const { createTerminals } = require("./terminal");
const { watch: watchTerminals } = require("./terminal-watch");
const { readAppearance, writeAppearance } = require("./appearance");
const { readBackground, writeBackground, restartDelay } = require("./background");
const { modelServer: whichModelServer, isModelList, reasonFrom } = require("./model-server");

// The parent project (../ from this folder) is where `node dist/index.js ...`
// lives. It must already be built (`npm run build` there) — this app is only
// a client, it doesn't compile TypeScript.
// Set before anything reads it. An unpackaged Electron app is called
// "Electron" everywhere it is named -- the menu bar, the About panel, the force
// quit list -- because there is no bundle to take a name from. Packaged builds
// get it from productName; this is what makes `npm start` say Enio too.
app.setName("Enio");

// ---------------------------------------------------------------- launcher
// `npm start` runs from inside the repo with the shell's environment. A
// packaged Enio.app has neither: __dirname points inside the bundle, and a
// Finder launch carries the bare GUI PATH — no nvm, no homebrew. So the
// packaged app is a LAUNCHER: it finds the installed repo and a usable node,
// remembers the repo, and explains itself when either is missing. Dev mode
// resolves both instantly to what it always used, so `npm start` is
// unchanged. The model runtime (venv + weights in ~/.enio) stays outside the
// bundle either way — install.sh owns it; this app only launches it.
let PARENT_DIR = path.join(__dirname, "..");
let AGENT_ENTRY = path.join(PARENT_DIR, "dist", "index.js");
let NODE_BIN = "node";

const LAUNCHER_STATE = path.join(os.homedir(), ".enio", "launcher.json");

function repoLooksRight(dir) {
  return typeof dir === "string" && dir.length > 0 && fs.existsSync(path.join(dir, "dist", "index.js"));
}

function rememberedRepo() {
  try {
    return JSON.parse(fs.readFileSync(LAUNCHER_STATE, "utf8")).repo ?? null;
  } catch {
    return null;
  }
}

function rememberRepo(dir) {
  try {
    fs.mkdirSync(path.dirname(LAUNCHER_STATE), { recursive: true });
    fs.writeFileSync(LAUNCHER_STATE, JSON.stringify({ repo: dir }, null, 2) + "\n");
  } catch {
    /* Remembering is a convenience; failing to must not block a launch. */
  }
}

/** The repo this app should run, or null after telling the user why not. */
async function locateRepo() {
  // Dev mode, or an app someone dropped inside the repo: the relative path.
  if (repoLooksRight(PARENT_DIR)) return PARENT_DIR;
  const saved = rememberedRepo();
  if (repoLooksRight(saved)) return saved;
  const home = os.homedir();
  // Documents last: macOS asks before an app looks inside it, so looking
  // there first asked somebody whose Enio is in their home folder, where
  // the install commands put it, for their documents, for nothing.
  const candidates = [
    path.join(home, "enio"),
    path.join(home, "Projects", "enio"),
    path.join(home, "Documents", "enio"),
    path.join(home, "Documents", "GitHub", "enio"),
  ];
  for (const c of candidates) {
    if (repoLooksRight(c)) {
      rememberRepo(c);
      return c;
    }
  }
  const picked = await dialog.showOpenDialog({
    title: "Where is your enio folder?",
    message: "Pick the enio folder you installed — the one holding install.sh.",
    properties: ["openDirectory"],
  });
  const dir = picked.canceled ? null : picked.filePaths[0];
  if (repoLooksRight(dir)) {
    rememberRepo(dir);
    return dir;
  }
  if (dir) {
    dialog.showErrorBox(
      "That folder is not a built enio",
      `${dir}\n\nhas no dist/index.js. Run \`bash install.sh\` in the enio folder first, then open this app again.`,
    );
  } else {
    dialog.showErrorBox(
      "enio not found",
      "This app launches the enio installed on this machine, and could not find it. " +
        "Install enio first (github.com/marizmelo/Enio), then open this app again.",
    );
  }
  return null;
}

function nodeWorks(bin) {
  try {
    return spawnSync(bin, ["--version"], { timeout: 5000 }).status === 0;
  } catch {
    return false;
  }
}

/** A node this machine can actually run, or null. Terminal launches resolve
 *  on the first check; the login-shell probe is for Finder launches, where
 *  PATH knows nothing the user's shell profile set up (nvm most of all). */
function resolveNode() {
  if (nodeWorks("node")) return "node";
  try {
    const shellBin = process.env.SHELL || "/bin/zsh";
    const probe = spawnSync(shellBin, ["-ilc", "command -v node"], { timeout: 15000, encoding: "utf8" });
    const found = probe.stdout?.trim().split("\n").pop();
    if (probe.status === 0 && found && nodeWorks(found)) return found;
  } catch {
    /* A shell that refuses -ilc falls through to the fixed candidates. */
  }
  const candidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node"];
  try {
    const nvmDir = path.join(os.homedir(), ".nvm", "versions", "node");
    const versions = fs.readdirSync(nvmDir).sort((a, b) => {
      const pa = a.replace(/^v/, "").split(".").map(Number);
      const pb = b.replace(/^v/, "").split(".").map(Number);
      return pb[0] - pa[0] || pb[1] - pa[1] || pb[2] - pa[2];
    });
    for (const v of versions) candidates.push(path.join(nvmDir, v, "bin", "node"));
  } catch {
    /* No nvm — the fixed candidates stand alone. */
  }
  for (const bin of candidates) {
    if (fs.existsSync(bin) && nodeWorks(bin)) return bin;
  }
  return null;
}

/** ENIO_* exports from the installer's ~/.enio/env. A terminal sources that
 *  file; a Finder launch never sources anything, so read it here. Anything
 *  already in process.env wins, keeping terminal launches exactly as they
 *  were. */
function installerEnv() {
  const out = {};
  try {
    const text = fs.readFileSync(path.join(os.homedir(), ".enio", "env"), "utf8");
    for (const line of text.split("\n")) {
      const m = /^export\s+([A-Z_][A-Z0-9_]*)="?([^"#]*?)"?\s*(#.*)?$/.exec(line.trim());
      if (m && process.env[m[1]] === undefined) out[m[1]] = m[2].trim();
    }
  } catch {
    /* No env file: the agent's own defaults apply. */
  }
  return out;
}

/** The child's PATH: the resolved node's directory and the usual package-
 *  manager bins, ahead of whatever the launch environment had. The agent
 *  spawns npx for MCP servers and expects node's bin dir reachable. */
function childPath() {
  const parts = (process.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin").split(":");
  // ~/.local/bin carries uv, which the voice add-on install spawns.
  const extra = ["/opt/homebrew/bin", "/usr/local/bin", path.join(os.homedir(), ".local", "bin")];
  if (NODE_BIN !== "node") extra.unshift(path.dirname(NODE_BIN));
  for (const p of extra) {
    if (!parts.includes(p)) parts.unshift(p);
  }
  return parts.join(":");
}

/**
 * The model server the agent will use, worked out from the settings it will
 * be started with: the installer's env file under whatever this launch
 * carried, as spawnBackend passes them on. Hardcoding 8080 while the agent
 * read ENIO_BASE_URL once meant a launch pointed at another model server
 * waited forever; reading the address and not the backend meant an Intel
 * Mac did (model-server.js). Read every time rather than once, because
 * `enio up` moves Enio's own server off a held port AFTER this launcher has
 * started polling.
 */
function modelServer() {
  return whichModelServer({
    env: { ...installerEnv(), ...process.env },
    platform: process.platform,
    arch: process.arch,
    home: os.homedir(),
    read: (file) => fs.readFileSync(file, "utf8"),
    exists: fs.existsSync,
  });
}
const modelBase = () => modelServer().baseUrl;
const modelHealthUrl = () => `${modelBase()}/models`;
// /ping is unauthenticated and returns nothing but {ok:true}; /health needs the
// API key. Liveness polling therefore uses /ping, because the token file may
// not exist yet on a first run — the agent server creates it at startup.
const AGENT_PING_URL = "http://127.0.0.1:8787/ping";
const AGENT_HEALTH_URL = "http://127.0.0.1:8787/health";

const DATA_DIR = process.env.ENIO_DATA_DIR || path.join(os.homedir(), ".enio");
const TOKEN_PATH = path.join(DATA_DIR, "token");

/**
 * The agent endpoint requires a bearer token. It's generated on first `serve`
 * and written to a 0600 file, so we read it from disk rather than passing it
 * around. Re-read on each call: on a cold start the file appears only after the
 * agent server boots, so a value cached at app launch would be stale (null).
 */
function readToken() {
  try {
    const value = fs.readFileSync(TOKEN_PATH, "utf8").trim();
    return value.length >= 32 ? value : null;
  } catch {
    return null;
  }
}

const POLL_INTERVAL_MS = 800;
// Model load reads ~5GB off disk; give it a generous window before we give up
// and report failure rather than leaving the user staring at "starting".
// Long enough for the slow path, not just the common one: a cold start reads
// ~5GB off disk, and if another launcher is already doing that we wait for it
// (up to 90s) before falling back to starting our own. Timing out first leaves
// the app "failed" with a model that is about to come up and no agent started,
// which reads as completely broken rather than merely slow.
const MODEL_TIMEOUT_MS = 240_000;
const AGENT_TIMEOUT_MS = 30_000;

/** @type {BrowserWindow | null} */
let mainWindow = null;

/**
 * Held in module scope, not a local.
 *
 * A Tray that only a function's stack refers to is garbage collected the moment
 * that function returns, and the icon vanishes from the menu bar seconds after
 * appearing — with nothing in any log to say why.
 */
/** @type {Tray | null} */
let tray = null;

/** @type {import('node:child_process').ChildProcess | null} */
let modelProc = null;
/** @type {import('node:child_process').ChildProcess | null} */
let agentProc = null;

// Tracked explicitly (rather than just holding the ChildProcess objects) so
// shutdown logic can log/verify what it's killing even if the process
// reference has already been nulled out by an 'exit' handler race.
let modelPid = null;
let agentPid = null;

let shuttingDown = false;
/** Periodic health poll, so a backend that recovers is noticed. */
let healthTimer = null;

function sendStatus(phase, message, extra) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("backend-status", { phase, message, ...extra });
  }
  lastStatus = { phase, message, ...extra };
}

let lastStatus = { phase: "starting", message: "Starting up…" };

/**
 * Whether the agent is in the middle of switching models.
 *
 * A switch stops the model server on purpose, and the server it stops is
 * the one this launcher started: the child exits with code 0, nothing
 * answers on the model's port while the new weights load, and both looked
 * like a crash here. The window said "Model server stopped unexpectedly"
 * for the whole load (45 seconds for a large model) on a switch that was
 * going as it should. The agent knows it is switching and says so on
 * /ping; anything but a plain yes is "not switching", so an agent that is
 * down or old changes nothing about how a real failure is reported.
 */
function agentSwitching(timeoutMs = 2000) {
  return new Promise((resolve) => {
    const req = http.get(AGENT_PING_URL, { timeout: timeoutMs }, (res) => {
      let body = "";
      res.on("data", (chunk) => {
        if (body.length < 4096) body += chunk;
      });
      res.on("end", () => {
        try {
          resolve(JSON.parse(body)?.switching === true);
        } catch {
          resolve(false);
        }
      });
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

/** GET a URL with a short timeout, resolving true/false rather than throwing. */
function checkHealth(url, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      const ok = res.statusCode != null && res.statusCode >= 200 && res.statusCode < 300;
      if (!/\/v1\/models$/.test(url)) {
        // Drain the response so the socket can be reused/closed cleanly.
        res.resume();
        resolve(ok);
        return;
      }
      // The model port must answer with a model list, not just a 200:
      // Docker Desktop held 127.0.0.1:8080 and this launcher "reused" it.
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { if (body.length < 65536) body += c; });
      res.on("end", () => {
        try {
          resolve(ok && isModelList(JSON.parse(body)));
        } catch {
          resolve(false);
        }
      });
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(false));
  });
}

/** Poll a health URL until it responds OK, the deadline passes, or `gaveUp` says the start has. */
async function waitForHealth(url, timeoutMs, gaveUp = () => false) {
  // `url` may be a function: the model address can move while we poll.
  const target = () => (typeof url === "function" ? url() : url);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !gaveUp()) {
    if (await checkHealth(target())) return true;
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
  return false;
}

/**
 * A model server whose port answers is not a model that answers. mlx_lm
 * loads weights lazily on the first completion, and a load that dies — a
 * Metal wired-memory failure on a small machine was the live case — kills
 * only the generate thread: /v1/models keeps returning 200 over a model
 * that can never speak, this app said "ready", and the first message just
 * hung. So readiness is a real one-token completion. On a healthy machine
 * this also moves the first model load into the visible "starting" phase,
 * where the wait at least has a progress message over it.
 */
async function modelActuallyAnswers(timeoutMs) {
  const server = modelServer();
  try {
    // Any other server lists every model it has (Ollama, each one pulled),
    // and the first is not the one the agent will ask for: asking it would
    // load a model nobody chose and say nothing about the one that matters.
    let modelId = server.model;
    if (server.own) {
      const listed = await fetch(`${server.baseUrl}/models`, { signal: AbortSignal.timeout(5000) });
      modelId = (await listed.json())?.data?.[0]?.id;
    }
    if (!modelId) return false;
    const res = await fetch(`${server.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: modelId,
        messages: [{ role: "user", content: "hi" }],
        max_tokens: 1,
        stream: false,
      }),
      // The whole first load happens inside this request.
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Spawn a backend child process, piping its output to our stdout/stderr so
 * `npm start` shows logs, and returning it so the caller can track the PID.
 */
function spawnBackend(args, label) {
  // A real node, not Electron's own binary — the parent project assumes a
  // normal Node runtime (ESM loader, no Electron-specific globals). NODE_BIN
  // is "node" in dev and whatever resolveNode() found in a Finder launch.
  const child = spawn(NODE_BIN, [AGENT_ENTRY, ...args], {
    cwd: PARENT_DIR,
    // The agent hides this app while it captures the screen, so it has to
    // know what this app is called — "Enio" packaged, whatever Electron
    // reports in dev. A guess would silently stop working on a rename.
    // installerEnv first so anything the launch environment DID carry wins.
    env: { ...installerEnv(), ...process.env, ENIO_APP_NAME: app.getName(), PATH: childPath() },
    stdio: ["ignore", "pipe", "pipe"],
    // Its own process group, so shutdown can signal the whole tree.
    // `enio up` is a wrapper: the thing actually holding ~6GB is the python
    // mlx_lm.server it spawns underneath. child.kill() reaches the wrapper
    // only, and the python process was surviving Cmd-Q reparented to launchd
    // -- invisible, still resident, and still holding port 8080. Quit and
    // relaunch a couple of times on a 24GB machine and the survivors put the
    // whole system into swap.
    detached: true,
  });

  child.stdout?.on("data", (chunk) => process.stdout.write(`[${label}] ${chunk}`));
  // The end of what it wrote to stderr, kept: when `enio up` gives up on a
  // server it cannot start, that is the reason, and the window says it.
  let errTail = "";
  let closed = false;
  child.stderr?.on("data", (chunk) => {
    process.stderr.write(`[${label}] ${chunk}`);
    errTail = (errTail + chunk).slice(-4000);
  });
  child.errTail = () => errTail;
  // Exited with an error, and read to the end: "exit" can come before the
  // last of what it wrote, and the last of it is the reason.
  child.on("close", () => {
    closed = true;
  });
  child.failed = () => closed && child.exitCode !== 0;

  child.on("exit", async (code, signal) => {
    console.log(`[${label}] exited (code=${code}, signal=${signal})`);
    if (label === "model") {
      modelProc = null;
      modelPid = null;
    } else {
      agentProc = null;
      agentPid = null;
    }
    // The model server stopped because the agent is switching models: that
    // is the switch working, and the agent starts the next one itself.
    if (label === "model" && !shuttingDown && (await agentSwitching())) {
      console.log("[launcher] the model server was stopped for a model switch; the agent starts the next one");
      return;
    }
    // An unexpected exit while we're not already shutting down means the
    // backend crashed after having started successfully; tell the renderer.
    if (!shuttingDown && lastStatus.phase === "ready") {
      sendStatus("failed", `${label === "model" ? "Model" : "Agent"} server stopped unexpectedly (code ${code}).`);
    }
    bringBack(`${label} exited`);
  });

  child.on("error", (err) => {
    console.error(`[${label}] failed to spawn:`, err);
    sendStatus("failed", `Could not start the ${label} server: ${err.message}`);
  });

  return child;
}

/**
 * Resolve where the repo and node live, then start the backends. In dev both
 * resolve instantly to what this file always used; in a packaged Finder
 * launch this is where the app earns the name launcher — and where it stops
 * with a readable dialog instead of a window that waits on servers that were
 * never going to start.
 */
async function bootLauncher() {
  const repo = await locateRepo();
  if (!repo) {
    sendStatus("failed", "enio is not installed anywhere this app can find.");
    return;
  }
  PARENT_DIR = repo;
  AGENT_ENTRY = path.join(repo, "dist", "index.js");
  const node = resolveNode();
  if (!node) {
    dialog.showErrorBox(
      "Node.js not found",
      "enio's backend runs on Node.js 22+, which this Mac does not appear to have. Install it from nodejs.org, then open this app again.",
    );
    sendStatus("failed", "Node.js was not found on this machine.");
    return;
  }
  NODE_BIN = node;
  console.log(`[launcher] repo: ${PARENT_DIR}`);
  console.log(`[launcher] node: ${NODE_BIN}`);
  warnIfBuildIsStale(repo);
  startBackends();
}

/**
 * A pulled checkout runs last build's code until someone rebuilds. On a
 * second machine that pulled and relaunched, the app ran the old build for
 * a day while every symptom pointed at the new code. A dialog, not a
 * rebuild — building needs node_modules in order and must not hang the
 * launcher. Same rule as src/staleness.ts; duplicated here because this
 * runs before anything under dist/ is trusted.
 */
function warnIfBuildIsStale(repo) {
  try {
    const distAt = fs.statSync(path.join(repo, "dist", "index.js")).mtimeMs;
    let srcAt = 0;
    let newest = "";
    const walk = (d) => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== "node_modules") walk(full);
        } else if (entry.name.endsWith(".ts")) {
          const at = fs.statSync(full).mtimeMs;
          if (at > srcAt) { srcAt = at; newest = path.relative(repo, full); }
        }
      }
    };
    walk(path.join(repo, "src"));
    if (srcAt > distAt + 60_000) {
      dialog.showMessageBox({
        type: "warning",
        message: "enio's source is newer than its build",
        detail: `${newest} changed after dist/ was built. The app is running the older build.\n\nIn ${repo}, run:  npm run build\nthen open the app again.`,
        buttons: ["Continue anyway"],
      });
    }
  } catch {
    /* No build or no source tree: other checks own those messages. */
  }
}

/**
 * Bring both backends up, or discover they're already running (started from
 * the CLI by the user). Reports progress to the renderer via IPC the whole
 * way so the UI never sits silently during the ~30s model load.
 */
async function startBackends() {
  sendStatus("starting", "Checking for a running model server…");

  const modelAlreadyUp = await checkHealth(modelHealthUrl());
  let modelStartedByUs = false;

  if (modelAlreadyUp) {
    sendStatus("starting", "Model server already running — reusing it.");
  } else {
    const server = modelServer();
    sendStatus(
      "starting",
      server.own
        ? "Starting the model server. First load reads ~5GB from disk and takes about 30 seconds…"
        : `Starting ${server.name}…`,
    );
    const up = spawnBackend(["up"], "model");
    modelProc = up;
    modelPid = up.pid ?? null;
    modelStartedByUs = true;

    // An `enio up` that exits with an error has given up: no Ollama
    // installed, the model not pulled, a server Enio cannot start. Its
    // reason is said now, not after four minutes on a port nothing will
    // answer on. One that exits cleanly found a server already running.
    const modelReady = await waitForHealth(modelHealthUrl, MODEL_TIMEOUT_MS, up.failed);
    if (!modelReady) {
      const now = modelServer();
      const where = now.own ? "Details are in ~/.enio/model-server.log." : "Run enio up in a terminal to see why.";
      sendStatus(
        "failed",
        !up.failed()
          ? now.own
            ? "Model server did not respond in time. Check that the model runtime is installed (see install.sh); details are in ~/.enio/model-server.log."
            : `Nothing answered at ${now.baseUrl}, where ${now.name} was expected. ${where}`
          : reasonFrom(up.errTail()) || `${now.name} stopped while starting. ${where}`,
      );
      // Watched even though startup failed: a slow first load that finishes a
      // minute later, or a server started by hand afterwards, should clear
      // this rather than require relaunching the app.
      watchBackends(null);
      return;
    }
  }

  // Port up ≠ model up: prove it can answer before calling it ready. Applies
  // to a reused server too — a half-dead one someone started earlier must
  // fail here, not on the user's first message.
  sendStatus("starting", "Model server answering. Loading the model…");
  const answers = await modelActuallyAnswers(MODEL_TIMEOUT_MS);
  if (!answers) {
    const now = modelServer();
    sendStatus(
      "failed",
      now.own
        ? "The model server is up but the model itself failed to load — on small machines this is " +
            "usually GPU memory. Try a smaller model (Models panel), or see ~/.enio/model-server.log."
        : now.id === "ollama"
          ? `Ollama is running, but ${now.model} did not answer. If it is not pulled yet:\nollama pull ${now.model}`
          : `${now.name} is running, but ${now.model} did not answer. Load it there, or set ENIO_MODEL to one that is.`,
    );
    watchBackends(null);
    return;
  }

  sendStatus("starting", "Model ready. Checking for the agent endpoint…");

  const agentAlreadyUp = await checkHealth(AGENT_PING_URL);
  if (agentAlreadyUp) {
    sendStatus("starting", "Agent endpoint already running — reusing it.");
  } else {
    sendStatus("starting", "Starting the agent server (tools, memory, :8787)…");
    agentProc = spawnBackend(["serve"], "agent");
    agentPid = agentProc.pid ?? null;

    const agentReady = await waitForHealth(AGENT_PING_URL, AGENT_TIMEOUT_MS);
    if (!agentReady) {
      sendStatus(
        "failed",
        "Agent server did not respond in time. Check the logs in the terminal that launched this app.",
      );
      watchBackends(null);
      return;
    }
  }

  // Fetch the final health payload for the tool count shown in the status bar.
  let toolCount = null;
  try {
    const token = readToken();
    const res = await fetch(AGENT_HEALTH_URL, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (res.ok) {
      const data = await res.json();
      toolCount = typeof data.tools === "number" ? data.tools : null;
    }
  } catch {
    // Non-fatal — the status bar just won't show a tool count.
  }

  // No prose in the ready state: the green dot already says it, and a healthy
  // app should not spend status-bar width announcing that nothing is wrong.
  // Words are reserved for the states that need explaining -- starting, and
  // failed, where the message is the diagnosis.
  sendStatus("ready", "", { tools: toolCount });
  watchBackends(toolCount);
}

/**
 * A backend that stopped is started again, while Enio is kept running in
 * the background and only then.
 *
 * With a window open and somebody at it, a stopped agent is a status they
 * can read and act on. Kept running for a phone, there is nobody: the
 * agent is the one thing that has to be there, and the person who would
 * restart it is somewhere else. startBackends is asked, which looks before
 * it starts anything, so a server that is still up is left alone.
 */
let restarts = [];
let restartTimer = null;
// A start takes as long as a model takes to load, and a child can exit
// during it: one start at a time, or two agents race for the one port.
let bringing = false;
function bringBack(why) {
  if (!keepRunning || shuttingDown || restartTimer || bringing) return;
  const wait = restartDelay(restarts, Date.now());
  if (wait === null) {
    console.error(`[launcher] ${why}; not started again: it has stopped too often in the last ten minutes`);
    return;
  }
  console.log(`[launcher] ${why}; starting it again in ${wait / 1000}s`);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    if (shuttingDown || !keepRunning) return;
    restarts = [...restarts, Date.now()].slice(-10);
    bringing = true;
    startBackends()
      .catch((err) => console.error("[launcher] could not be started again:", err))
      .finally(() => {
        bringing = false;
      });
  }, wait);
  restartTimer.unref?.();
}

/**
 * Keep the status honest after startup.
 *
 * It was latched: startBackends ran once, and the only thing that could change
 * the status afterwards was one of *our* children exiting. Two ways that lies.
 *
 * A backend that comes back stayed broken on screen — restart the model server
 * by hand, or from another terminal, and the window still said "stopped
 * unexpectedly" with no route back short of relaunching the whole app. And a
 * backend this app did not spawn has no child to exit, so if it died the
 * window went on claiming everything was fine.
 *
 * Polling both endpoints is the only honest answer to "is it up", precisely
 * because this app is not always what started them. Only transitions are
 * reported, so a healthy machine sends nothing.
 */
function watchBackends(toolCount) {
  if (healthTimer) clearInterval(healthTimer);
  // One missed probe is not a dead backend. The agent used to hold its whole
  // thread for the length of a sentence while synthesising speech (8.5 s for
  // two long sentences at once): the two-second probe timed out, the window
  // flipped to "Could not start" mid-sentence, and flipped back five seconds
  // later. Synthesis has moved off the server's thread, but anything that
  // keeps a Node loop busy for two seconds would do the same, so a report
  // takes two misses in a row; a recovery still clears it at once.
  let misses = 0;
  healthTimer = setInterval(async () => {
    // "starting" is someone else's business — a check landing mid-boot would
    // fight whatever is reporting progress.
    if (shuttingDown || lastStatus.phase === "starting") return;

    const [model, agent] = await Promise.all([
      checkHealth(modelHealthUrl()),
      checkHealth(AGENT_PING_URL),
    ]);
    // Nothing answers on the model's port while a switch loads the next
    // weights. Not a miss: the agent is up and says that is what it is doing.
    if (!model && agent && (await agentSwitching())) {
      misses = 0;
      return;
    }
    const healthy = model && agent;
    misses = healthy ? 0 : misses + 1;

    if (healthy && lastStatus.phase !== "ready") {
      sendStatus("ready", "", { tools: toolCount ?? null });
    } else if (!healthy && misses >= 2 && lastStatus.phase === "ready") {
      sendStatus(
        "failed",
        `${!model ? "Model" : "Agent"} server is not responding.`,
      );
      // One this app did not start has no child to exit, so this is the
      // only place its going is seen.
      bringBack(`${!model ? "model" : "agent"} server not responding`);
    }
  }, 5000);
  // Never hold the app open on its own account.
  healthTimer.unref?.();
}

/**
 * The menu bar item.
 *
 * A template image: pure black on transparency, which macOS inverts itself for
 * a light or dark menu bar and again when the bar is selected. Hard-coding a
 * white icon would look right today and wrong the moment someone switches
 * appearance.
 */
function createTray() {
  try {
    const icon = nativeImage.createFromPath(
      path.join(__dirname, "assets", "trayTemplate.png"),
    );
    if (icon.isEmpty()) return;
    icon.setTemplateImage(true);

    tray = new Tray(icon);
    tray.setToolTip("Enio");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: "Show Enio",
          click: () => {
            if (!mainWindow || mainWindow.isDestroyed()) createWindow();
            else mainWindow.show();
            mainWindow?.focus();
          },
        },
        { type: "separator" },
        {
          label: "Documentation",
          // The same address as the top bar's button (StatusBar.jsx).
          click: () => shell.openExternal("https://enio.live/docs/"),
        },
        { type: "separator" },
        { label: "Quit Enio", click: () => app.quit() },
      ]),
    );

    // Left click toggles rather than only showing: the point of a menu bar item
    // is getting the window out of the way as easily as getting it back.
    tray.on("click", () => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        createWindow();
        return;
      }
      if (mainWindow.isVisible() && mainWindow.isFocused()) mainWindow.hide();
      else {
        mainWindow.show();
        mainWindow.focus();
      }
    });
  } catch (err) {
    // Cosmetic. No menu bar item is a worse app, not a broken one.
    console.error("could not create the tray icon:", err.message);
  }
}

/**
 * Live enio processes that still need the model server, other than our own.
 *
 * Mirrors src/model-clients.ts, deliberately: this runs during shutdown, where
 * spawning a node process to ask the question is exactly the sort of thing
 * that does not finish. The format is one pid per line and the liveness test
 * is signal 0, so the two implementations cannot drift far.
 */
function otherModelClients(...ours) {
  try {
    const file = path.join(DATA_DIR, "model-clients");
    return fs.readFileSync(file, "utf8")
      .split("\n")
      .map((line) => Number(line.trim()))
      .filter((pid) => Number.isInteger(pid) && pid > 0 && !ours.includes(pid))
      .filter((pid) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      });
  } catch {
    return [];
  }
}

function killChild(child, pid, label) {
  const target = pid ?? child?.pid;
  if (!target) return;

  // Wrapper-only: signal the single process, deliberately sparing the group,
  // because the model server inside it is still serving somebody.
  if (label === "model-wrapper-only") {
    try {
      process.kill(target, "SIGTERM");
    } catch {
      /* gone */
    }
    return;
  }

  // Negative pid signals the process group, which is why spawnBackend makes
  // one. Signalling the pid alone leaves the model server orphaned.
  try {
    process.kill(-target, "SIGTERM");
  } catch (err) {
    if (err.code === "ESRCH") return; // already gone, which is the goal
    // No group (spawn failed before setsid, or a platform without them).
    try {
      child?.kill() ?? process.kill(target, "SIGTERM");
    } catch {
      /* gone */
    }
  }

  // A model server mid-load ignores a polite signal for a while, and the user
  // is already watching the app disappear. Follow up with SIGKILL rather than
  // leaving 6GB resident because shutdown was too courteous to insist.
  setTimeout(() => {
    try {
      process.kill(-target, "SIGKILL");
      console.log(`[${label}] did not exit on SIGTERM; killed`);
    } catch {
      /* exited in the meantime, as expected */
    }
  }, 2500).unref?.();
}

function stopBackends() {
  shuttingDown = true;
  if (healthTimer) {
    clearInterval(healthTimer);
    healthTimer = null;
  }

  // The model server is shared. If a CLI session is attached, killing it here
  // takes the model out from under someone mid-answer -- so leave it, and let
  // whichever process is genuinely last shut it down. Our own wrapper and our
  // own agent are excluded: both are about to be ended here and neither is a
  // reason to keep anything. With the agent counted, the server was left for
  // the agent to stop on its way out, and the agent and the wrapper, ended in
  // the same moment, each read the other as still using it: neither stopped
  // it, and a quit window left the model loaded with nobody to use it.
  const stillNeeded = otherModelClients(modelPid, agentPid);
  if (stillNeeded.length > 0) {
    console.log(
      `[model] leaving the server up — in use by pid ${stillNeeded.join(", ")}`,
    );
    // The wrapper still goes, so nothing of ours is left behind; the python
    // server it started outlives it deliberately and is adopted on next launch.
    killChild(null, modelPid, "model-wrapper-only");
  } else {
    killChild(modelProc, modelPid, "model");
  }

  killChild(agentProc, agentPid, "agent");
  modelProc = null;
  agentProc = null;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 700,
    minHeight: 500,
    titleBarStyle: "hiddenInset",
    icon: path.join(__dirname, "assets", "icon.png"),
    // What is behind the page until it draws: the page's own ground, so a
    // light window does not open dark for a moment.
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#09090b" : "#ffffff",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // renderer/dist is build output (npm run build). The sources live in
  // renderer/src and are never loaded directly -- they are JSX.
  mainWindow.loadFile(path.join(__dirname, "renderer", "dist", "index.html"));

  // Closed by the person with a program still running in a terminal: asked
  // first. A quit that was already answered is not asked again.
  let closeAnswered = false;
  mainWindow.on("close", (event) => {
    if (quitAnswered || closeAnswered) return;
    const yes = () => {
      // For this close only: the app can outlive its window, and the next
      // window's shells are asked about afresh.
      closeAnswered = true;
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
    };
    if (!mayEndShells(yes)) event.preventDefault();
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
    // A shell with no window to draw it is a process nobody can reach.
    terminals?.closeAll();
    // The editor's window hands its work to this one, and is nothing alone.
    if (automationsWindow && !automationsWindow.isDestroyed()) automationsWindow.destroy();
  });

  // Re-send the last known status as soon as the page finishes loading, in
  // case backend startup (which begins immediately at app ready) finishes —
  // or progresses — before the renderer has attached its listener.
  mainWindow.webContents.on("did-finish-load", () => {
    // A page that has just loaded draws no terminal, so a shell from before
    // a reload is one nobody can reach, and eight of those is every press
    // refused.
    terminals?.closeAll();
    sendStatus(lastStatus.phase, lastStatus.message, { tools: lastStatus.tools });
  });
}

ipcMain.handle("get-status", () => lastStatus);

// Light, dark or the system's (appearance.js). Set before the window is
// made, so it opens as chosen.
const APPEARANCE_PATH = path.join(DATA_DIR, "window.json");
nativeTheme.themeSource = readAppearance(APPEARANCE_PATH, fs);
ipcMain.handle("get-appearance", () => nativeTheme.themeSource);
ipcMain.handle("set-appearance", (_event, value) => {
  try {
    nativeTheme.themeSource = writeAppearance(APPEARANCE_PATH, fs, value);
  } catch (err) {
    // Shown as chosen for this session even when it could not be kept.
    console.error("[appearance] could not be saved:", err);
  }
  return nativeTheme.themeSource;
});

/**
 * The terminal panel's shells (terminal.js says why they live here and not
 * behind the agent).
 *
 * node-pty is loaded on the first press and not at launch: it is the one
 * native module in the window, and a build of it that will not load must
 * cost the terminal and nothing else.
 */
let terminals = null;
let terminalFault = "";
function terminalsOrFault() {
  if (terminals || terminalFault) return terminals;
  try {
    const pty = require("node-pty");
    // The package sets this bit in an install script that npm may hold
    // back, and without it every shell fails with "posix_spawnp failed".
    // scripts/pty-helper.mjs does the same before a build; this covers a
    // checkout where neither has run.
    if (process.platform !== "win32") {
      const helper = path
        .join(path.dirname(require.resolve("node-pty/package.json")), "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper")
        .replace("app.asar", "app.asar.unpacked");
      try {
        if (fs.existsSync(helper) && !(fs.statSync(helper).mode & 0o100)) fs.chmodSync(helper, 0o755);
      } catch {
        /* a signed bundle is not ours to change; the spawn says so if it matters */
      }
    }
    const kindOf = (p) => {
      try {
        const s = fs.statSync(p);
        return s.isDirectory() ? "dir" : s.isFile() ? "file" : null;
      } catch {
        return null;
      }
    };
    terminals = createTerminals({
      spawn: pty.spawn,
      send: (channel, payload) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
      },
      env: process.env,
      platform: process.platform,
      kindOf,
      // With nowhere named: the open project's first folder, because that
      // is where the person said the work is, then the workspace.
      fallbacks: () => [
        ...projectRoots.filter((r) => r.kind === "folder").map((r) => r.path),
        WORKSPACE,
        os.homedir(),
      ],
    });
  } catch (err) {
    console.error("[terminal] could not load:", err);
    terminalFault = "The terminal could not be loaded in this build of Enio.";
  }
  return terminals;
}

/** Only the window's own page: a PDF or a login window has no shell. */
const fromWindow = (event) => Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents);

ipcMain.handle("terminal-open", (event, opts) => {
  if (!fromWindow(event)) return { error: "Not from the window." };
  const all = terminalsOrFault();
  if (!all) return { error: terminalFault };
  try {
    return all.open(opts && typeof opts === "object" ? opts : {});
  } catch (err) {
    console.error("[terminal] could not start a shell:", err);
    return { error: /terminals are open|No folder/.test(String(err?.message)) ? err.message : "The shell could not be started." };
  }
});
ipcMain.on("terminal-input", (event, id, data) => {
  if (fromWindow(event)) terminals?.write(String(id), data);
});
ipcMain.on("terminal-resize", (event, id, cols, rows) => {
  if (fromWindow(event)) terminals?.resize(String(id), cols, rows);
});
ipcMain.handle("terminal-close", (event, id) => (fromWindow(event) ? Boolean(terminals?.close(String(id))) : false));

// What runs in each terminal and on which ports (terminal-watch.js). Asked
// by the window while it has tabs; a lookup that fails is no answer, never
// an error on a tab.
const lookUp = (file, args) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: 4000, maxBuffer: 4 * 1024 * 1024 }, (_err, stdout) => resolve(String(stdout ?? "")));
  });
let lastTerminalState = [];
ipcMain.handle("terminal-state", async (event) => {
  if (!fromWindow(event) || !terminals || process.platform === "win32") return [];
  try {
    lastTerminalState = await watchTerminals(terminals.list(), lookUp);
  } catch (err) {
    console.error("[terminal] could not look at what is running:", err);
    lastTerminalState = [];
  }
  return lastTerminalState;
});

/**
 * Whether the shells may be ended with the window or the app, now. With a
 * program running in one the answer is no and the person is asked, and
 * `onYes` is what a yes then does: a dev server ended by a stray Cmd+Q is
 * found out later, in a browser tab that stopped loading.
 * Read from the last look the window asked for, so a quit is never held up
 * by a lookup.
 */
function mayEndShells(onYes) {
  const busy = lastTerminalState.filter((t) => t.running && terminals?.list().some((l) => l.id === t.id));
  if (busy.length === 0) return true;
  // One question at a time: a second Cmd+Q while it is up asks nothing new.
  if (endQuestion) return false;
  const names = [...new Set(busy.map((t) => t.running))].join(", ");
  endQuestion = new AbortController();
  // Never the Sync form: it holds the main process until it is answered,
  // and the quit that asks nothing (SIGUSR2, below) is heard by that same
  // process.
  dialog
    .showMessageBox(mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined, {
      type: "question",
      buttons: ["Keep running", "End and close"],
      defaultId: 0,
      cancelId: 0,
      message: busy.length === 1 ? `${names} is still running in the terminal.` : `${busy.length} terminals still have programs running (${names}).`,
      detail: "Closing ends them.",
      signal: endQuestion.signal,
    })
    .then(({ response }) => {
      endQuestion = null;
      if (response === 1) onYes();
    })
    .catch(() => {
      endQuestion = null;
    });
  return false;
}
let endQuestion = null;

// The renderer makes the chat requests itself (streaming bodies are far easier
// to consume there), so it needs the key. This is our own trusted page with no
// remote content loaded into it.
ipcMain.handle("get-token", () => readToken());

/**
 * The Automations editor's window.
 *
 * The editor is a canvas, and as a dialog it had four fifths of a window
 * that also holds the conversation. Here it has a window to itself. Unlike
 * the face builder's, this window is the main window's own page again
 * (the same file, the same preload, the same policy), asked to draw the
 * editor and nothing else: the editor runs nothing the main window's
 * policy does not allow, so there was nothing to wall off, and a second
 * page would be a second copy of everything the editor draws with.
 *
 * What it does not get is anything the main window's shells have:
 * `fromWindow` still means the main window, so a terminal is opened,
 * typed into and read from there only.
 *
 * Two things cross between the windows, both through here and both by
 * name. The main window opens the editor, with or without something to
 * open it on: a draft from a reply, or a plan's steps to be changed. And
 * the editor hands steps back to the card they came from ("Use in
 * chat"), as one of two events in TO_CHAT, or tells a plan's card that a
 * save kept its run, the third. Nothing is run by any of them: a plan
 * runs from its card, with its approval, as before.
 */
let automationsWindow = null;
/** What the editor is to open on, held until its page asks for it. */
let automationsDraft = null;
const TO_CHAT = new Set(["enio:flow-edited", "enio:plan-edited", "enio:flow-saved"]);
const fromAutomations = (event) =>
  Boolean(automationsWindow && !automationsWindow.isDestroyed() && event.sender === automationsWindow.webContents);

function openAutomations(draft) {
  const given = draft && typeof draft === "object" ? draft : null;
  if (automationsWindow && !automationsWindow.isDestroyed()) {
    if (given) automationsWindow.webContents.send("automations-draft", given);
    if (automationsWindow.isMinimized()) automationsWindow.restore();
    automationsWindow.focus();
    return { ok: true };
  }
  automationsDraft = given;
  automationsWindow = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    title: "Automations",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#09090b" : "#ffffff",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const contents = automationsWindow.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  automationsWindow.on("closed", () => {
    automationsWindow = null;
    automationsDraft = null;
  });
  automationsWindow.loadFile(path.join(__dirname, "renderer", "dist", "index.html"), { hash: "automations" });
  return { ok: true };
}
ipcMain.handle("open-automations", (event, draft) => (fromWindow(event) ? openAutomations(draft) : { ok: false, message: "Not from the window." }));
ipcMain.handle("automations-draft", (event) => {
  if (!fromAutomations(event)) return null;
  const draft = automationsDraft;
  automationsDraft = null;
  return draft;
});
ipcMain.on("automations-to-chat", (event, name, detail) => {
  if (!fromAutomations(event) || !TO_CHAT.has(name) || !mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("automations-to-chat", name, detail);
  // A save only tells the card its run was kept: the person is still in
  // the editor, with what they saved, and stays there.
  if (name === "enio:flow-saved") return;
  // The card that now holds the steps is in the conversation.
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

/**
 * The face builder's window.
 *
 * The builder is a page the agent serves (/avatar/builder/), with a model
 * that reads faces and a WebAssembly runtime the main window's policy does
 * not allow, which is why it is not a dialog in the main window. It is
 * given less than that window in every way that counts:
 *
 * - No preload, so no bridge: it cannot ask for the token, a shell, a file
 *   picker or an add-on. `fromWindow` refuses it on every channel besides.
 * - A session of its own, kept in memory, with nothing of the main
 *   window's in it and nothing left behind when it closes.
 * - It never holds the agent's key. This process adds the key to a request
 *   on its way out, and only to one for the agent's /avatar paths; a
 *   request for anywhere else is cancelled before it leaves. So a fault in
 *   the page can reach a person's faces and nothing else Enio has.
 * - It cannot navigate, open a window, or be granted a permission.
 */
const AGENT_ORIGIN = "http://127.0.0.1:8787";
const FACE_BUILDER_URL = `${AGENT_ORIGIN}/avatar/builder/`;
let builderWindow = null;
let builderSession = null;

function toAvatar(url) {
  try {
    const u = new URL(url);
    return u.origin === AGENT_ORIGIN && u.pathname.startsWith("/avatar/");
  } catch {
    return false;
  }
}

/** Tells the main window to read again which face the agent holds. */
function faceChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("avatar-face-changed");
}

function faceBuilderSession() {
  if (builderSession) return builderSession;
  // No "persist:" in the name: nothing of this session is written to disk.
  builderSession = session.fromPartition("face-builder");
  builderSession.webRequest.onBeforeRequest((details, done) => {
    // What the page makes for itself (a picked file, a worker) has no address to refuse.
    const own = details.url.startsWith("blob:") || details.url.startsWith("data:");
    done({ cancel: !(own || toAvatar(details.url)) });
  });
  builderSession.webRequest.onBeforeSendHeaders((details, done) => {
    const requestHeaders = { ...details.requestHeaders };
    const token = toAvatar(details.url) ? readToken() : null;
    if (token) requestHeaders.Authorization = `Bearer ${token}`;
    done({ requestHeaders });
  });
  // Which face Enio wears was changed in there (Use in Enio, the worn face
  // deleted, or saved again): the main window reads it back now and not when the
  // builder is closed. The main process sees the request answered and passes
  // on that something changed; nothing of the page's goes with it, and the
  // page still has no way to say anything to the main window.
  builderSession.webRequest.onCompleted((details) => {
    if (details.statusCode !== 200 || !toAvatar(details.url)) return;
    const path = new URL(details.url).pathname;
    const worn = (details.method === "POST" && path === "/avatar/active") || ((details.method === "DELETE" || details.method === "PUT") && path.startsWith("/avatar/faces/"));
    if (worn) faceChanged();
  });
  builderSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  builderSession.setPermissionCheckHandler(() => false);
  return builderSession;
}

function openFaceBuilder() {
  if (builderWindow && !builderWindow.isDestroyed()) {
    builderWindow.focus();
    return { ok: true };
  }
  if (!readToken()) return { ok: false, message: "Enio is still starting. Try again in a moment." };
  builderWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 760,
    minHeight: 520,
    title: "Face builder",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#161615" : "#f4f4f2",
    webPreferences: {
      session: faceBuilderSession(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const contents = builderWindow.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  const stay = (event, url) => {
    if (url !== FACE_BUILDER_URL) event.preventDefault();
  };
  contents.on("will-navigate", stay);
  contents.on("will-redirect", stay);
  builderWindow.on("closed", () => {
    builderWindow = null;
    // Whatever was done in there that the session did not see answered: the
    // main window reads what the agent holds now.
    faceChanged();
  });
  builderWindow.loadURL(FACE_BUILDER_URL);
  return { ok: true };
}
ipcMain.handle("open-face-builder", (event) => (fromWindow(event) ? openFaceBuilder() : { ok: false, message: "Not from the window." }));

/**
 * Add-ons the app installs with one click: voice behind the composer's
 * not-yet-installed mic, the avatar behind the face's setup card. Each runs
 * the same `enio addons add <name>` the CLI runs, with the launcher's
 * resolved node and PATH, and the renderer refetches capabilities on
 * success -- which is what turns a setup button into the real controls.
 * The name becomes a spawn argument, so it comes from this closed table and
 * nowhere else.
 */
const INSTALLABLE_ADDONS = {
  voice: {
    title: "Voice",
    ready:
      "The microphone now dictates, and Talk on the avatar holds a spoken conversation. " +
      "Your first dictation downloads the speech model (~500MB) — that one takes a while.",
  },
  avatar: {
    title: "Avatar",
    ready: "Enio has a face. Open it from the status bar; with Read replies aloud on, it speaks the replies.",
  },
};

function installAddon(name) {
  const addon = INSTALLABLE_ADDONS[name];
  if (!addon) return Promise.resolve({ ok: false, output: `No installable add-on named ${name}.` });
  return new Promise((resolve) => {
    const child = spawn(NODE_BIN, [AGENT_ENTRY, "addons", "add", name], {
      cwd: PARENT_DIR,
      env: { ...installerEnv(), ...process.env, PATH: childPath() },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout?.on("data", (c) => {
      output += c;
      process.stdout.write(`[${name}-install] ${c}`);
    });
    child.stderr?.on("data", (c) => {
      output += c;
      process.stderr.write(`[${name}-install] ${c}`);
    });
    // The verdict is spoken, not implied: a button quietly swapping states
    // is easy to miss, and a hover-tip is no place for an error.
    child.on("exit", (code) => {
      if (code === 0) {
        dialog.showMessageBox({ type: "info", message: `${addon.title} is ready`, detail: addon.ready });
      } else {
        dialog.showErrorBox(
          `${addon.title} setup failed`,
          `${output.trim().split("\n").slice(-8).join("\n")}\n\n` +
            `Try it from a terminal to see everything: enio addons add ${name}`,
        );
      }
      resolve({ ok: code === 0, output: output.slice(-2000) });
    });
    child.on("error", (err) => {
      dialog.showErrorBox(`${addon.title} setup failed`, `${String(err)}\n\nTry from a terminal: enio addons add ${name}`);
      resolve({ ok: false, output: String(err) });
    });
  });
}
ipcMain.handle("install-addon", (_event, name) => installAddon(String(name)));
// The channel the composer's mic has always called; same path underneath.
ipcMain.handle("install-voice", () => installAddon("voice"));

/**
 * Where attachments have to end up.
 *
 * The agent resolves every attachment through safePath, which refuses anything
 * outside the workspace — so a file chosen from elsewhere on disk cannot be
 * read no matter how it is referenced. Copying into the workspace is therefore
 * not a convenience, it is the only thing that makes a native file picker
 * usable at all. Mirrors config.ts, which is the source of truth.
 */
const WORKSPACE = path.resolve(
  process.env.ENIO_WORKSPACE ??
    process.env.MAPLE_WORKSPACE ??
    path.join(os.homedir(), "enio-workspace"),
);

/**
 * Where one conversation's attachments go.
 *
 * Grouped by conversation rather than tipped into the top of the workspace,
 * which is what this used to do: attach four screenshots across three threads
 * and the workspace was screenshot.png through screenshot-4.png with nothing
 * recording which question any of them belonged to. Still inside the
 * workspace, because safePath scopes every filesystem tool there and an
 * attachment the agent cannot read is not an attachment.
 *
 * The id is checked rather than trusted even though it comes from our own
 * renderer: it reaches this as a string and is about to become a path.
 */
const ATTACH_DIR = "attachments";

function attachmentDir(conversationId) {
  const id = String(conversationId ?? "");
  if (!/^[0-9a-fA-F-]{8,64}$/.test(id)) return WORKSPACE;
  return path.join(WORKSPACE, ATTACH_DIR, id);
}

/**
 * Copy into a conversation's folder without ever overwriting.
 *
 * A second screenshot.png must not silently replace the first — the user would
 * be asking about one image while the model reads another, and nothing on
 * screen would say so.
 */
function copyIntoWorkspace(sourcePath, conversationId) {
  const dir = attachmentDir(conversationId);
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(sourcePath);
  const stem = path.basename(sourcePath, ext).replace(/[^\w.-]+/g, "-") || "file";

  let name = `${stem}${ext}`;
  for (let n = 2; fs.existsSync(path.join(dir, name)); n++) {
    name = `${stem}-${n}${ext}`;
  }
  fs.copyFileSync(sourcePath, path.join(dir, name));
  // Workspace-relative, because that is what an @mention is.
  return path.relative(WORKSPACE, path.join(dir, name));
}

/**
 * The one picker that returns absolute paths instead of copying into the
 * workspace: attaching to a project *references* a folder, it does not own a
 * copy. The server decides whether a path is acceptable (its guards refuse
 * the home dir, the data dir, and so on), so the renderer hands the choice
 * straight through.
 */
ipcMain.handle("pick-project-paths", async (_event, title) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: String(title || "Attach files or folders to this project"),
    buttonLabel: "Attach",
    // createDirectory puts a "New Folder" button in the sheet (macOS), so
    // starting a project does not require leaving the app to make the folder
    // it will live in. The folder is created by the system dialog, under the
    // user's own hand, which is exactly the consent attaching is meant to be.
    properties: ["openFile", "openDirectory", "multiSelections", "createDirectory"],
  });
  return result.canceled ? [] : result.filePaths;
});

/**
 * Export and load (Settings, Your data). The panels only say where: the
 * agent writes the zip and reads it, over its own authed route, which holds
 * the path to a shape. From the window's own page and nothing else, since
 * what comes back is a path on this computer.
 */
ipcMain.handle("pick-export-file", async (event, suggested) => {
  if (!fromWindow(event)) return null;
  const name = /^[\w.-]{1,80}\.zip$/.test(String(suggested)) ? String(suggested) : "enio-export.zip";
  const result = await dialog.showSaveDialog(mainWindow, {
    title: "Export Enio's data",
    buttonLabel: "Export",
    defaultPath: path.join(app.getPath("downloads"), name),
    filters: [{ name: "Zip", extensions: ["zip"] }],
  });
  if (result.canceled || !result.filePath) return null;
  return /\.zip$/i.test(result.filePath) ? result.filePath : `${result.filePath}.zip`;
});

ipcMain.handle("pick-import-file", async (event) => {
  if (!fromWindow(event)) return null;
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Load an export",
    buttonLabel: "Look at it",
    properties: ["openFile"],
    filters: [{ name: "Zip", extensions: ["zip"] }],
  });
  return result.canceled ? null : result.filePaths[0] ?? null;
});

/**
 * Reveal a project attachment in Finder. Unlike reveal-file this takes an
 * absolute path, because attachments live wherever the user attached them —
 * outside the workspace by definition. Reveal is read-only (Finder selects,
 * nothing opens or runs), and the path must actually exist, so the worst a
 * bad call can do is show a folder.
 */
ipcMain.handle("reveal-project-path", (_event, absolutePath) => {
  const p = String(absolutePath ?? "");
  if (!path.isAbsolute(p) || !fs.existsSync(p)) return false;
  shell.showItemInFolder(p);
  return true;
});

ipcMain.handle("pick-files", async (_event, conversationId, projectRoots = []) => {
  // Open where the work is: with a project open, the folders it names are
  // where the user means to look, not wherever the panel last happened to be.
  const firstFolder = projectRoots.find((r) => r.kind === "folder");
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Attach to this message",
    properties: ["openFile", "multiSelections"],
    ...(firstFolder ? { defaultPath: firstFolder.path } : {}),
    // "All files" FIRST, because macOS applies the first filter by default:
    // with Images leading, every PDF, DOCX and CSV in the chosen folder was
    // greyed out and unselectable, which reads as "the app will not let me
    // attach my own files". The narrower filters stay as opt-in ways to cut
    // down a noisy folder, never as the default that hides most of it.
    filters: [
      { name: "All files", extensions: ["*"] },
      { name: "Documents", extensions: ["pdf", "docx", "txt", "md", "json", "csv", "log", "yml", "yaml"] },
      { name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "tiff"] },
    ],
  });
  if (result.canceled) return [];

  // A file already inside an attached project folder is *referenced* by its
  // alias path, not copied: the agent can already read it there, and copying
  // would leave a stale duplicate in the workspace that diverges the moment
  // the original changes. Anything from elsewhere still copies in, which is
  // what makes attaching a file from the Desktop work at all.
  return result.filePaths.map((p) => {
    for (const root of projectRoots) {
      if (root.kind === "file" && p === root.path) return root.alias;
      if (root.kind === "folder" && p.startsWith(root.path + path.sep)) {
        return path.join(root.alias, path.relative(root.path, p));
      }
    }
    return copyIntoWorkspace(p, conversationId);
  });
});

/**
 * Save a copy of a workspace file somewhere the user chooses.
 *
 * The counterpart to attaching: something that arrived in a conversation — a
 * generated image, a file the agent wrote — should be gettable back out
 * without going through Finder to find where the workspace actually is. The
 * source is resolved against the workspace and refused if it escapes; the
 * *destination* is wherever the user points the save panel, which is theirs to
 * decide and is why it is a panel rather than a path from the renderer.
 */
ipcMain.handle("save-file-as", async (_event, relPath) => {
  const full = resolveInWorkspace(relPath);
  if (!full || !fs.existsSync(full)) return false;

  const result = await dialog.showSaveDialog(mainWindow, {
    title: "Save a copy",
    defaultPath: path.basename(full),
  });
  if (result.canceled || !result.filePath) return false;
  try {
    fs.copyFileSync(full, result.filePath);
    return true;
  } catch {
    return false;
  }
});

/**
 * The canvas's write path. Confinement is resolveInWorkspace, the same rule
 * every preview takes; the extra guards are the write-shaped ones:
 * - the file must already exist -- the canvas edits, it never mints, so the
 *   renderer cannot create files anywhere a mount reaches;
 * - the extension must be one the viewer shows as text -- one allowlist for
 *   what can be read as text and what may be written as text;
 * - the size is capped at the read bound -- the buffer came from a read
 *   limited to VIEW_TEXT_LIMIT, so anything bigger was synthesized.
 * An HTTP route was rejected on purpose: the server's file API is read and
 * delete only FOR THE USER'S FILES, and overwriting the user's own work is
 * exactly the kind of irreversible act that stays on the desktop, behind
 * the user's own click. The managed note store under .notes/ is the scoped
 * exception: it is enio's own data, which the server mints and annotates
 * (src/notes.ts) -- while note BODIES still save through this handler,
 * behind the same click as everything else.
 */
/**
 * Create an empty text file — the Browse tab's "New file". This is the one
 * deliberate exception to "the canvas edits, it never mints": the minting
 * act here is the user's own click in the tree, not a model or a buffer
 * save, which keeps the doctrine's point (the renderer cannot conjure files
 * as a side effect) intact. Same guards as the save path: containment via
 * resolveInWorkspace, text extensions only (a file the canvas cannot edit
 * would be created and then unopenable), and never over an existing file.
 */
ipcMain.handle("create-file", (_event, relPath) => {
  const rel = String(relPath ?? "").trim().replace(/^\/+/, "");
  if (!rel) return { ok: false, reason: "Give the file a name." };
  const full = resolveInWorkspace(rel);
  if (!full) return { ok: false, reason: "That path is outside the reachable folders." };
  const ext = path.extname(full).toLowerCase();
  if (ext !== "" && !VIEW_TEXT.test(full)) {
    return { ok: false, reason: "Only text files can be created here." };
  }
  if (fs.existsSync(full)) return { ok: false, reason: "That file already exists." };
  try {
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, "", "utf8");
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err) };
  }
});

ipcMain.handle("save-file-content", (_event, relPath, text) => {
  const full = resolveInWorkspace(relPath);
  if (!full) return { ok: false, reason: "That file is outside the workspace." };
  if (!fs.existsSync(full)) return { ok: false, reason: "That file is no longer there." };
  const ext = path.extname(full).toLowerCase();
  if (ext !== "" && !VIEW_TEXT.test(full)) {
    return { ok: false, reason: "Only text files can be edited here." };
  }
  const body = String(text ?? "");
  if (Buffer.byteLength(body, "utf8") > VIEW_TEXT_LIMIT) {
    return { ok: false, reason: "Too large to save from the editor." };
  }
  try {
    fs.writeFileSync(full, body, "utf8");
    return { ok: true, bytes: Buffer.byteLength(body, "utf8") };
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err) };
  }
});

/** Discard a canvas draft: macOS Trash, not unlink. The file has a real home
 *  (the workspace or a project folder), so Put Back restores it there --
 *  reversible by design, which is also why the server's delete guard is not
 *  loosened for this. */
ipcMain.handle("trash-file", async (_event, relPath) => {
  const full = resolveInWorkspace(relPath);
  if (!full || !fs.existsSync(full)) return { ok: false, reason: "That file is no longer there." };
  try {
    await shell.trashItem(full);
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err) };
  }
});

/** A real "Open With…": pick an application, open the file in it. The
 *  native picker starts in /Applications and refuses non-apps, and the
 *  launch goes through open(1) -- no path from the renderer ever names an
 *  executable directly. */
ipcMain.handle("open-with-app", async (_event, relPath) => {
  const full = resolveInWorkspace(relPath);
  if (!full || !fs.existsSync(full)) return { ok: false, reason: "That file is no longer there." };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Open with…",
    defaultPath: "/Applications",
    properties: ["openFile"],
    filters: [{ name: "Applications", extensions: ["app"] }],
  });
  if (result.canceled || !result.filePaths[0]) return { ok: true, cancelled: true };
  return new Promise((resolve) => {
    require("node:child_process").execFile(
      "open", ["-a", result.filePaths[0], full],
      (err) => resolve(err ? { ok: false, reason: err.message } : { ok: true }),
    );
  });
});

/** Open a workspace file in whatever the system considers its editor.
 *  Finder's full "Open With" menu comes free via reveal-file. */
ipcMain.handle("open-in-default-app", async (_event, relPath) => {
  const full = resolveInWorkspace(relPath);
  if (!full || !fs.existsSync(full)) return false;
  const failure = await shell.openPath(full);
  return failure === "";
});

/**
 * The affordances behind find_file's result rows: files Spotlight located,
 * usually OUTSIDE the workspace, where resolveInWorkspace rightly refuses.
 *
 * Guards, because the path arrives absolute from the renderer: it must be
 * inside the home directory (the same bound the search itself has) and must
 * exist. Reveal works on anything — Finder selection is inert. Open
 * additionally refuses directories and anything with an execute bit: the
 * default-app handler for a document is safe, LAUNCHING a found binary is a
 * different act than either the user or this feature asked for.
 */
function foundFileTarget(absPath) {
  const p = String(absPath ?? "");
  if (!path.isAbsolute(p)) return null;
  const home = app.getPath("home");
  const full = path.resolve(p);
  if (full !== home && !full.startsWith(home + path.sep)) return null;
  if (!fs.existsSync(full)) return null;
  return full;
}

ipcMain.handle("reveal-found-file", (_event, absPath) => {
  const full = foundFileTarget(absPath);
  if (!full) return false;
  shell.showItemInFolder(full);
  return true;
});

ipcMain.handle("open-found-file", async (_event, absPath) => {
  const full = foundFileTarget(absPath);
  if (!full) return { ok: false, reason: "That file is out of reach." };
  const stat = fs.statSync(full);
  if (!stat.isFile()) return { ok: false, reason: "Not a file — use Show in Finder." };
  if (stat.mode & 0o111) {
    return { ok: false, reason: "That file is executable — open it from Finder if you mean to run it." };
  }
  const failure = await shell.openPath(full);
  return failure === "" ? { ok: true } : { ok: false, reason: failure };
});

/** Modification time, for the canvas's external-edit poll. The disk is the
 *  shared state between enio, the agent and any editor the user opened the
 *  file in -- watching it is what makes those one loop. */
ipcMain.handle("stat-file", (_event, relPath) => {
  const full = resolveInWorkspace(relPath);
  if (!full) return null;
  try {
    return { mtime: fs.statSync(full).mtimeMs };
  } catch {
    return null;
  }
});

/** Media as a data URL for the canvas: images (svg included -- served via an
 *  <img src=data:>, which never executes embedded scripts), video and audio,
 *  under the same 20MB cap previews use. Over the cap returns null and the
 *  panel degrades to handoff actions rather than a blank. */
const CANVAS_MEDIA = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp",
  ".avif": "image/avif", ".svg": "image/svg+xml",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
  ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav",
};
ipcMain.handle("read-media", (_event, relPath) => {
  const full = resolveInWorkspace(relPath);
  if (!full) return null;
  const mime = CANVAS_MEDIA[path.extname(full).toLowerCase()];
  if (!mime) return null;
  try {
    const stat = fs.statSync(full);
    if (!stat.isFile() || stat.size > VIEW_IMAGE_LIMIT) return null;
    return `data:${mime};base64,${fs.readFileSync(full).toString("base64")}`;
  } catch {
    return null;
  }
});

/** Show a workspace file in Finder. */
ipcMain.handle("reveal-file", (_event, relPath) => {
  const full = resolveInWorkspace(relPath);
  if (!full || !fs.existsSync(full)) return false;
  shell.showItemInFolder(full);
  return true;
});

const PREVIEWABLE = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);
// Matches readFilePreview's image limit. It was 4MB, which quietly excluded
// the most important previews there are: Retina full-screen captures run
// 3-6MB, and the screenshot widget exists precisely so the user can check
// the pixels against the model's reading of them.
const PREVIEW_LIMIT = 20 * 1024 * 1024;

/**
 * A workspace image as a data URL, for showing the user what they attached.
 *
 * Resolved against the workspace and rejected if it escapes, because this
 * reads a path the renderer supplied — the same rule the agent's own file
 * tools follow, for the same reason.
 */
/** A renderer-supplied path, resolved against the workspace, or null if it
 *  escapes. Every handler that touches a path from the renderer goes through
 *  this — one rule in one place, matching what the agent's own file tools do. */
/**
 * The open project's attached roots, mirrored from the renderer.
 *
 * The main process derives its own WORKSPACE constant and knows nothing about
 * server state, so without this a path like "Mariz/resume.pdf" — which the
 * agent reads perfectly well — resolved to nothing here, and every
 * main-process file affordance (thumbnail, preview, Save as…, Reveal, PDF
 * viewer) silently did nothing for project files. Pushed rather than fetched
 * because these handlers are synchronous and must not grow an HTTP round trip.
 */
let projectRoots = [];
let projectOutDir = null;
ipcMain.handle("set-project-roots", (_event, roots, outDir) => {
  projectRoots = Array.isArray(roots) ? roots : [];
  // The project's own storage: where plain-path generated files live. An
  // unprefixed path resolves here first when the file exists, mirroring the
  // server's safePath -- without this, clicking a generated document in the
  // tree opened the WORKSPACE file of the same name, or nothing.
  projectOutDir = typeof outDir === "string" && outDir ? outDir : null;
  return true;
});

/**
 * An addressable path → an absolute one, or null.
 *
 * Same two-root rule the agent's own safePath obeys: an alias-prefixed path
 * resolves inside that attached root, anything else inside the workspace, and
 * each is confined to its own root so "../" escapes nothing.
 */
function resolveInWorkspace(relPath) {
  const rel = String(relPath ?? "");
  const head = rel.split(/[\\/]/)[0];
  const mount = projectRoots.find((r) => r.alias === head);
  if (mount) {
    if (mount.kind === "file") return rel === mount.alias ? mount.path : null;
    const full = path.resolve(mount.path, rel.slice(head.length + 1));
    if (full !== mount.path && !full.startsWith(mount.path + path.sep)) return null;
    return full;
  }
  // Unprefixed: the project's storage wins when the file exists there --
  // safePath's own collision rule, mirrored so the canvas opens the same
  // bytes the agent's tools would.
  if (projectOutDir) {
    const inOut = path.resolve(projectOutDir, rel);
    if ((inOut === projectOutDir || inOut.startsWith(projectOutDir + path.sep)) && fs.existsSync(inOut)) {
      return inOut;
    }
  }
  const full = path.resolve(WORKSPACE, rel);
  if (full !== WORKSPACE && !full.startsWith(WORKSPACE + path.sep)) return null;
  return full;
}

ipcMain.handle("read-attachment", (_event, name) => {
  try {
    const full = resolveInWorkspace(name);
    if (!full) return null;

    const ext = path.extname(full).toLowerCase();
    if (!PREVIEWABLE.has(ext)) return null;

    const stat = fs.statSync(full);
    // A thumbnail is a nicety; inlining megabytes of base64 into the DOM for
    // one is not. Oversized images simply show as a chip with a name.
    if (!stat.isFile() || stat.size > PREVIEW_LIMIT) return null;

    const mime = ext === ".jpg" ? "image/jpeg" : `image/${ext.slice(1)}`;
    return `data:${mime};base64,${fs.readFileSync(full).toString("base64")}`;
  } catch {
    return null;
  }
});

/**
 * A file's contents, for the in-app viewer.
 *
 * Deliberately separate from read-attachment, which exists to paint a 32px
 * chip and refuses anything over 4MB. A viewer is the opposite trade: it is
 * showing one file at full size because the user asked to look at it, so the
 * ceiling is high enough for a photo and the text limit is generous enough for
 * a log.
 *
 * The *kind* is decided here rather than in the renderer, because it is
 * decided from the bytes as well as the name -- a file has to be readable as
 * UTF-8 to be shown as text, and extension alone does not know that.
 */
const VIEW_IMAGE = /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i;
const VIEW_TEXT =
  /\.(txt|md|markdown|json|jsonl|csv|tsv|log|ya?ml|toml|ini|conf|xml|html?|css|js|jsx|ts|tsx|py|rb|go|rs|java|c|h|cpp|sh|zsh|sql|env|gitignore)$/i;
const VIEW_IMAGE_LIMIT = 20 * 1024 * 1024;
const VIEW_TEXT_LIMIT = 512 * 1024;

ipcMain.handle("read-file-preview", (_event, relPath) => {
  const full = resolveInWorkspace(relPath);
  if (!full) return { kind: "denied" };

  let stat;
  try {
    stat = fs.statSync(full);
  } catch {
    return { kind: "missing" };
  }
  if (!stat.isFile()) return { kind: "missing" };

  const ext = path.extname(full).toLowerCase();
  const base = { bytes: stat.size, name: path.basename(full) };

  if (ext === ".pdf") return { ...base, kind: "pdf" };

  if (VIEW_IMAGE.test(ext)) {
    if (stat.size > VIEW_IMAGE_LIMIT) return { ...base, kind: "too-big" };
    const mime =
      ext === ".jpg" ? "image/jpeg" : ext === ".svg" ? "image/svg+xml" : `image/${ext.slice(1)}`;
    return { ...base, kind: "image", url: `data:${mime};base64,${fs.readFileSync(full).toString("base64")}` };
  }

  if (VIEW_TEXT.test(ext) || ext === "") {
    // Read a bounded prefix rather than the whole file: readFileSync has no
    // length option, and a log someone left running is not a reason to pull
    // 400MB into the renderer.
    const buffer = Buffer.alloc(Math.min(stat.size, VIEW_TEXT_LIMIT));
    const fd = fs.openSync(full, "r");
    try {
      fs.readSync(fd, buffer, 0, buffer.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    // A NUL byte in the first half-megabyte means this is not text, whatever
    // the extension claimed. Rendering a binary as UTF-8 produces a screen of
    // replacement characters, which looks like a corrupted file rather than
    // like the wrong viewer.
    if (buffer.includes(0)) return { ...base, kind: "binary" };
    return {
      ...base,
      kind: "text",
      text: buffer.toString("utf8"),
      truncated: stat.size > VIEW_TEXT_LIMIT,
    };
  }

  return { ...base, kind: "binary" };
});

/**
 * PDFs, in a window of their own.
 *
 * Chromium's PDF viewer needs `plugins`, and the chat window does not have it
 * on. Turning it on there would widen what the whole app renders for the sake
 * of one file type; a separate window keeps the setting scoped to the thing
 * that needs it, and gets the real viewer -- selectable text, search, page
 * navigation -- rather than an approximation of one.
 *
 * loadFile with a path already inside the workspace, checked before we get
 * here, so no renderer-supplied string ever becomes a URL.
 */
let pdfWindows = [];
ipcMain.handle("open-pdf", (_event, relPath) => {
  const full = resolveInWorkspace(relPath);
  if (!full || !fs.existsSync(full)) return false;

  const win = new BrowserWindow({
    width: 900,
    height: 1000,
    title: path.basename(full),
    webPreferences: { plugins: true, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  pdfWindows.push(win);
  win.on("closed", () => {
    pdfWindows = pdfWindows.filter((w) => w !== win);
  });
  win.loadFile(full);
  return true;
});

ipcMain.handle("import-file", (_event, sourcePath, conversationId) => {
  try {
    return copyIntoWorkspace(sourcePath, conversationId);
  } catch {
    // A drag from somewhere unreadable should drop the file, not the app.
    return null;
  }
});

/** Pasted or dropped image bytes, which have no path to copy from. */
ipcMain.handle("save-image", (_event, { name, base64, conversationId }) => {
  const dir = attachmentDir(conversationId);
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(name || "") || ".png";
  const stem = (path.basename(name || "pasted", ext) || "pasted").replace(/[^\w.-]+/g, "-");

  let file = `${stem}${ext}`;
  for (let n = 2; fs.existsSync(path.join(dir, file)); n++) {
    file = `${stem}-${n}${ext}`;
  }
  fs.writeFileSync(path.join(dir, file), Buffer.from(base64, "base64"));
  return path.relative(WORKSPACE, path.join(dir, file));
});

/**
 * Speak a reply through the system voice.
 *
 * Spawned with the text as an argument rather than through a shell, so nothing
 * a model writes can be read as a command. Any previous utterance is stopped
 * first: two replies talking over each other is worse than missing one.
 */
let speaking = null;
ipcMain.handle("speak", (_event, text) => {
  const trimmed = String(text ?? "").trim();
  if (process.platform !== "darwin" || !trimmed) return false;

  try {
    speaking?.kill();
  } catch {
    /* already gone */
  }

  try {
    // ENIO_VOICE picks a better one; `say -v '?'` lists what is installed.
    const voice = process.env.ENIO_VOICE || process.env.MAPLE_VOICE || "";
    const args = voice ? ["-v", voice] : [];
    speaking = spawn("say", [...args, "--", trimmed.slice(0, 2000)], { stdio: "ignore" });
    speaking.on("error", () => {});
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle("stop-speaking", () => {
  try {
    speaking?.kill();
  } catch {
    /* already gone */
  }
  speaking = null;
});

/**
 * Copy through Electron's own clipboard rather than the renderer's.
 *
 * navigator.clipboard.writeText is gated behind permissions the sandboxed
 * renderer does not have -- it fails with NotAllowedError. The main process has
 * no such restriction, and a copy button that silently does nothing is worse
 * than no copy button.
 */
ipcMain.handle("copy-text", (_event, text) => {
  clipboard.writeText(String(text ?? ""));
  return true;
});

/**
 * The wake word was heard: Enio comes to the front.
 *
 * Whoever says "Hey Enio" is as often looking at another app, and the face,
 * the "listening" and the reply were all drawn in a window they could not
 * see. Hidden by the menu bar item or minimised, it is shown again first.
 * `show()` is what takes the front from another app on macOS; run alone in
 * a scratch window behind Finder, minimised and hidden, it did each time,
 * and `app.focus({ steal: true })` added nothing.
 *
 * Only the main window may ask, and it asks nothing else: no window is
 * made here, so with the window closed there is nothing to bring. This is
 * not a way for a model to raise the window either: the page sends it when
 * its own wake check answered yes, and no tool reaches the bridge.
 */
function bringToFront() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}
ipcMain.on("bring-to-front", (event) => {
  if (fromWindow(event)) bringToFront();
});

ipcMain.handle("open-external", (_event, url) => {
  // Only allow http(s) links out — this is the one bit of OS access the
  // renderer gets, and it goes through the main process, never direct.
  if (typeof url === "string" && /^https?:\/\//i.test(url)) {
    shell.openExternal(url);
  }
});

/**
 * Asking macOS for Accessibility access, which is what clicking by name needs.
 *
 * One door, not two. This used to also raise the system dialog
 * (isTrustedAccessibilityClient(true)) with the settings pane opened behind
 * it as a fallback — the dialog shows only once per app, ever, so the pane
 * covered the times it stayed silent. But the first time, both appeared at
 * once: a dialog whose button opens the very window already opening. Now it
 * only checks, and opens the pane when access is missing. The URL scheme is
 * the documented way in and lands directly on the Accessibility list.
 *
 * The toggle the user flips there is registered by the agent's own AX
 * attempts (the processes that actually run the scripts), not by this
 * prompt — which is also why the authoritative answer comes from the agent's
 * /permissions endpoint, and this is only how the request is raised.
 */
const ACCESSIBILITY_PANE =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";

ipcMain.handle("accessibility-status", () => {
  if (process.platform !== "darwin") return null;
  try {
    return systemPreferences.isTrustedAccessibilityClient(false);
  } catch {
    return null;
  }
});

ipcMain.handle("request-accessibility", async () => {
  if (process.platform !== "darwin") return null;
  let granted = false;
  try {
    // false: check without raising the system dialog — Settings is the one
    // surface this button opens.
    granted = systemPreferences.isTrustedAccessibilityClient(false);
  } catch {
    granted = false;
  }
  // Open the pane whenever the button is pressed. The banner shows on the
  // AGENT's answer (the process that runs the scripts), and Electron's own
  // answer can be "trusted" while the agent's is not — which is exactly the
  // case that made this button do nothing: it checked, saw granted, opened
  // nothing, and the notice waited two minutes for a toggle nobody could
  // reach. Two ways in, and an honest result when neither works.
  let opened = false;
  try {
    await shell.openExternal(ACCESSIBILITY_PANE);
    opened = true;
  } catch {
    opened = false;
  }
  if (!opened) {
    opened = await new Promise((resolve) => {
      require("node:child_process").execFile("open", [ACCESSIBILITY_PANE], (err) => resolve(!err));
    });
  }
  return { granted, opened };
});

// Kept running with the window closed, and started at login (background.js).
const BACKGROUND_PATH = path.join(DATA_DIR, "background.json");
let keepRunning = readBackground(BACKGROUND_PATH, fs);
let awake = null;

/**
 * Makes the system agree with the setting: the login item, and the Mac
 * held awake. The display may still sleep; it is the machine that has to
 * stay reachable.
 *
 * The login item is set for the packaged app only. Unpackaged, the program
 * that would be registered is Electron itself, opened at login with no
 * idea what to run.
 */
// Whether this is the app a person installed, which is the only thing that
// may be registered to open at login. Not `app.isPackaged` alone: that asks
// whether the executable is called "electron", and the dev bundle is renamed
// Enio so macOS shows the right name (scripts/name-dev-bundle.mjs). Read
// that way, turning the switch on in a dev run registered
// node_modules/electron/dist/Enio.app as a login item, which at login opens
// Electron's own welcome window and no Enio. `defaultApp` is set when the
// app was handed to Electron as an argument (`electron .`).
const INSTALLED = app.isPackaged && !process.defaultApp;

function applyBackground() {
  if (keepRunning && awake === null) awake = powerSaveBlocker.start("prevent-app-suspension");
  if (!keepRunning && awake !== null) {
    powerSaveBlocker.stop(awake);
    awake = null;
  }
  if (!INSTALLED) return;
  try {
    app.setLoginItemSettings({ openAtLogin: keepRunning, openAsHidden: keepRunning });
  } catch (err) {
    console.error("[background] the login item could not be set:", err);
  }
}

const backgroundState = () => ({ on: keepRunning, atLogin: INSTALLED });
ipcMain.handle("get-background", () => backgroundState());
ipcMain.handle("set-background", (event, on) => {
  if (!fromWindow(event)) return backgroundState();
  try {
    keepRunning = writeBackground(BACKGROUND_PATH, fs, on === true);
  } catch (err) {
    // Held for this session even when it could not be kept.
    keepRunning = on === true;
    console.error("[background] could not be saved:", err);
  }
  applyBackground();
  return backgroundState();
});

/** True when macOS opened the app at login and not a person. */
function openedAtLogin() {
  try {
    return app.getLoginItemSettings().wasOpenedAtLogin === true;
  } catch {
    return false;
  }
}

/**
 * One instance, because a second one is never what was meant.
 *
 * Each instance spawns its own agent on 8787; the loser binds nothing and
 * the window sits there looking started while every request fails — which
 * reads as enio being broken rather than as two copies running. There is
 * no merge to do (the state that matters is on disk and shared), so the
 * second launch surfaces the first window and exits.
 */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    // Kept running with its window closed, Enio is still this instance: a
    // second launch has to draw the window again, or opening Enio from a
    // terminal did nothing at all.
    if (!mainWindow || mainWindow.isDestroyed()) {
      if (app.isReady()) createWindow();
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
}

app.whenReady().then(() => {
  // The BrowserWindow `icon` option is ignored on macOS — the dock reads the
  // app bundle, and an unpackaged `electron .` has Electron's own. Setting it
  // here is what makes a dev run show Enio in the dock and the switcher.
  // Packaged builds get it from electron-builder's mac.icon instead.
  if (process.platform === "darwin") {
    try {
      app.dock?.setIcon(path.join(__dirname, "assets", "icon.png"));
    } catch {
      // Cosmetic. A missing or unreadable icon must not stop the app booting.
    }
  }

  // Without an explicit menu, macOS shows Electron's default one, whose first
  // item is the process name rather than the app's.
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "Enio",
        submenu: [
          { role: "about" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      {
        label: "Edit",
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" },
        ],
      },
      { label: "View", submenu: [{ role: "reload" }, { role: "togglefullscreen" }] },
      { label: "Window", submenu: [{ role: "minimize" }, { role: "close" }] },
    ]),
  );

  createTray();
  applyBackground();
  // Opened by the login item, Enio is wanted running and not in front: the
  // menu bar item is how its window is asked for.
  if (!(keepRunning && openedAtLogin())) createWindow();
  bootLauncher();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  // Kept running, the agent outlives its window: that is the setting. Quit
  // is still what stops everything (before-quit, below).
  if (keepRunning) return;
  stopBackends();
  if (process.platform !== "darwin") app.quit();
});

// The quit that asks nothing, for whatever restarts Enio with nobody at the
// keyboard: `kill -USR2 <pid>`. The usual signals cannot be it. The runtime
// takes SIGTERM, SIGINT and SIGHUP for itself and turns each into an
// ordinary quit, so a handler set here for them never runs, and a `kill`
// raises the question like Cmd+Q does; one sent to restart Enio left it up
// overnight on a question nobody was there to answer.
let quitAnswered = false;
process.on("SIGUSR2", () => {
  quitAnswered = true;
  // The question may be up already: it is taken down, as if cancelled.
  endQuestion?.abort();
  app.quit();
  // And a quit that still has not ended is ended. The backends are stopped
  // by hand, because an exit runs no before-quit.
  setTimeout(() => {
    terminals?.closeAll();
    stopBackends();
    app.exit(0);
  }, 6000).unref?.();
});

app.on("before-quit", (event) => {
  if (!quitAnswered) {
    const yes = () => {
      quitAnswered = true;
      app.quit();
    };
    if (!mayEndShells(yes)) {
      event.preventDefault();
      return;
    }
    quitAnswered = true;
  }
  terminals?.closeAll();
  stopBackends();
});
