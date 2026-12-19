import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { ALLOWED_METHODS } from "./cors.js";
import { writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { readBody, sendJson } from "./http-util.js";
import { FEATURE_ROUTES } from "./routes/index.js";
import { runTurn } from "./agent.js";
import { holdFrame, visionInstalled, visionWeightsHere } from "./camera.js";
import { claimModelServer } from "./runtime.js";
import { buildRegistry, type Registry } from "./tools/index.js";
import { setMemorySession } from "./tools/memory.js";
import { setBrowseSession } from "./tools/browse.js";
import {
  builtinRecipes,
  desktopEnabled,
  recipesEnabled,
  setPlanSession,
} from "./tools/desktop.js";
import { probeAssistiveAccess } from "./tools/ax.js";
import { SwitchRefused, availableModels, cannotSwitch, currentModelId, deleteModelWeights } from "./model-settings.js";
import {
  ATTACH_DIR,
  FileRefused,
  listStorage,
  removeConversationFiles,
  removeFile,
} from "./files.js";
import { CATALOGUE, fitOf, machineChip, machineMemory, recommendUpgrade, speedFor } from "./model-catalogue.js";
import { cannotServe } from "./llama-runtime.js";
import {
  DownloadRefused,
  cancelDownload,
  downloadState,
  startDownload,
} from "./model-download.js";
import { modelSwitching, switchModel } from "./runtime.js";
import { autoRunEnabled, pagesWithoutAsking, setAutoRun, setDesktopControl, setPageWithoutAsking } from "./automation.js";
import {
  forgetRecipe,
  listSavedRecipes,
  normalizeRecipeName,
  PLAN_KINDS,
  runScript,
  type PlanKind,
  saveRecipe,
} from "./plans.js";

/** Built-in names, so a saved recipe cannot shadow one. */
const BUILTIN_NAMES: Record<string, true> = Object.fromEntries(
  builtinRecipes().map((r) => [r.name, true as const]),
);
import {
  conversationKnowledge,
  conversationMessages,
  discardConversation,
  listConversations,
  startSession,
} from "./memory/store.js";
import { ABILITIES, ABILITY_CATEGORIES, APP_RUN, COMPUTER_STEP, IN_APP_STEPS, abilityAvailability } from "./abilities.js";
import { RESTORED_LINE, notAboutTheCanvas } from "./note-home.js";
import { screenWordsBesideCanvas } from "./screen-ask.js";
import {
  adoptRun,
  composePipeline,
  revisePipeline,
  subjectMissing,
  validatePipeline,
  APP_SCOPE,
  MODEL_STEP,
  automationOwner,
  exportPipelineSkill,
  extractArtifacts,
  hasSuccessfulRun,
  deletePipeline,
  getPipeline,
  listPipelines,
  runsShown,
  pipelineIsRunning,
  runFromOf,
  runPipeline,
  savePipeline,
  stopPipeline,
  suggestPipelines,
  type PipelineEdge,
  type PipelineNode,
  type RunFrom,
} from "./pipelines.js";
import { addServer, readMcpConfig, removeServer, setServerDisabled } from "./mcp-config.js";
import { scanLibrary } from "./library.js";
import { startScheduler } from "./tasks.js";
import { startAlarms } from "./alarms.js";
import { holdScreenHere, onScreen } from "./hidden-screen.js";
import { mcpStatus } from "./tools/mcp.js";
import {
  backgroundCommands,
  setShellSession,
  setTerminalFacts,
  stopAllBackground,
  stopBackgroundCommand,
} from "./tools/shell.js";
import {
  attachToConversation,
  detachFromConversation,
  listConversationAttachments,
  setConversationSession,
} from "./conversation-attachments.js";
import { ensureToken, whoAsks } from "./auth.js";
import {
  activeProject,
  attachPath,
  attachmentMissing,
  closeProject,
  createProject,
  deleteProject,
  detachPath,
  findProject,
  lastOpenedProjectId,
  listProjects,
  openProject,
  updateProject,
  type Project,
} from "./project.js";
import { buildIndexInBackground } from "./project-index.js";
import { latestSessionForProject, logMessage } from "./memory/store.js";
import { openMadeAsProject } from "./made-project.js";
import { recordFlowOutcome, type FlowStepResult } from "./flow.js";
import { draftView, listDrafts } from "./outbox.js";
import { embeddingsDegraded } from "./memory/embed.js";
import { generatedFiles, mentionContext, parseMentions } from "./mentions.js";
import { SPECIALISTS, allSpecialists } from "./specialists.js";
import { extractSources } from "./sources.js";
import { agentsView } from "./agents-view.js";
import { saveCustomAgent, deleteCustomAgent, setAgentSkills } from "./custom-agents.js";
import { callDetail, callStatus } from "./tool-detail.js";
import { loadSkills } from "./skills.js";
import { synthesize, transcribeWav, wakeCheckWav, warmVoice, whisperInstalled } from "./voice.js";
import { appsStatus } from "./computer-apps.js";
import { appById, installedApps } from "./apps/manifest.js";
import { putAwayForm, waitingFormsHolding } from "./apps/records.js";
import { KEEPER } from "./apps/keeper.js";
import { cloudChat, turnProvider } from "./cloud.js";
import { learnedFor } from "./learn-store.js";
import { thisMachine } from "./machine.js";
import { packStatus, setPackOn } from "./packs.js";
import { avatarStatus } from "./avatar.js";
import { activeAvatar, builderStatus } from "./avatar-faces.js";
import type { Message } from "./types.js";

/**
 * Delete a conversation, with what was only there for it. This is the
 * whole of what the DELETE route does, and a function of its own so that a
 * test can hold the order.
 *
 * A form an agent filled in here and nobody saved goes first. It waits in
 * its app's file, not in the conversation, so it would outlive this: a card
 * nothing draws any more, still counted as a form in the way of a change to
 * its app, with "save or discard it first" said to a person who can do
 * neither. It is put away without a line, since there is no thread left to
 * say it in. It can never be what fails the delete: an app whose file reads
 * badly keeps its form, and the app's own routes put it away when they next
 * meet it (apps-routes.ts).
 */
export function deleteConversation(id: string, opts: { keepFacts: boolean }): { discarded: string; freed: number; deletedMessages: number; facts: number } {
  const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));
  try {
    for (const app of installedApps()) {
      // App by app: one whose file cannot be read must not keep the others' forms waiting.
      try {
        for (const form of waitingFormsHolding(app)) if (form.session === id) putAwayForm(app, form.id);
      } catch (err) {
        console.error(`[apps] a form of ${app.id} could not be put away with its conversation: ${said(err)}`);
      }
    }
  } catch (err) {
    console.error(`[apps] the forms waiting in a deleted conversation could not be looked for: ${said(err)}`);
  }
  // The files go with it. Keeping them would leave bytes on disk that
  // nothing can name any more -- the conversation that grouped them is the
  // only record of what they were for.
  const freed = removeConversationFiles(id);
  return { discarded: id, freed, ...discardConversation(id, opts) };
}

/**
 * An OpenAI-compatible endpoint that wraps the *agent*, not the raw model.
 *
 * The distinction matters: mlx_lm.server on :8080 already speaks this protocol,
 * but it has no tools and no memory. This sits in front of it on :8787 so
 * anything that can point at an OpenAI base URL — Open WebUI, a script, an
 * editor extension — gets the full agent, tool execution and recall included,
 * without knowing anything about how it works.
 */

export async function serve(): Promise<void> {
  process.title = "Enio Agent";

  // The agent endpoint is a long-lived user of the model server, so it counts
  // toward keeping it alive -- and shuts it down if it is the last one out.
  claimModelServer();

  // A ref rather than a const: enabling desktop control at runtime changes
  // which tools exist, and the registry is otherwise built once. Each request
  // dereferences, so a rebuild takes effect on the next request with no
  // restart.
  const registryRef = { current: await buildRegistry((m) => console.log(m)) };
  const rebuildRegistry = async () => {
    registryRef.current = await buildRegistry((m) => console.log(m));
    return registryRef.current.all.length;
  };
  const sessionId = startSession();
  setMemorySession(sessionId);
  setPlanSession(sessionId);
  setBrowseSession(sessionId);
  setConversationSession(sessionId);
  const token = ensureToken();

  // The document library keeps itself fresh on search (throttled), so this
  // timer is not correctness -- it embeds new drops ahead of the first query
  // instead of making that query pay the extraction. It stays off the tasks
  // scheduler because the library should not depend on holding the lease.
  void scanLibrary().catch(() => {});
  setInterval(() => void scanLibrary().catch(() => {}), 5 * 60_000).unref();

  // The desktop is the usual scheduler host: a schedule set in the UI must
  // fire while the app is open, without asking anyone to also run a daemon.
  // The lease inside startScheduler keeps this safe when `enio daemon` runs
  // too -- one of them holds, the other stands by.
  const scheduler = startScheduler((m) => console.log(m));
  // stop() releases the lease so a standby daemon takes over within a tick
  // instead of waiting out staleness. The signal handlers route Ctrl-C
  // through "exit" -- without them a default-handled SIGINT skips the exit
  // event entirely (claimModelServer installs them too, but only for Maple).
  process.on("exit", () => scheduler.stop());
  // Alarms have a clock of their own (alarms.ts): to the second, where the
  // scheduler rescans every half minute, and with no lease, because each
  // alarm is claimed by the row.
  startAlarms((m) => console.log(m));
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => process.exit(0));
  }

  const server = createServer((req, res) => {
    handle(req, res, registryRef.current, sessionId, token, rebuildRegistry).catch((err) => {
      sendJson(res, 500, { error: { message: (err as Error).message } });
    });
  });

  server.listen(config.agentPort, config.agentHost, async () => {
    // The hidden screen is held by this process for as long as it runs,
    // when the person chose it (hidden-screen.ts), and only once it has its
    // port: a second `enio serve` that cannot listen must not make a screen
    // on its way out. Only here, the agent the window talks to, and only
    // the first on its state folder: a second process holding one would be
    // a second screen. A Mac that cannot make one says why when asked.
    // Held, it makes the screen when the person chose it; held elsewhere,
    // it asks again and takes it over once that Enio has gone.
    void holdScreenHere().then((held) => {
      if (!held) console.log("  hidden screen: held by another Enio on this computer; plans here run on your screen until that one quits");
    });
    // The router's fast tier loads its embedding model on first use; do
    // that now rather than inside the first turn.
    const { warmFastRouter } = await import("./routing-fast.js");
    const { allSpecialists } = await import("./specialists.js");
    warmFastRouter(allSpecialists());
    // The reply-mood label embeds its examples with the same model. Warmed
    // here because boot is the one place allowed to start that load: a
    // turn only ever reuses an embedder something else already loaded.
    const { warmMood } = await import("./mood.js");
    warmMood();
    const shown = config.agentHost === "0.0.0.0" ? "<this-machine>" : config.agentHost;
    console.log(`\nenio listening on http://${shown}:${config.agentPort}/v1`);
    console.log(`  ${registryRef.current.all.length} tools · upstream ${config.modelBaseUrl}`);
    console.log(`\n  API key: ${token}`);
    console.log(`  ${DIM}paste that into any OpenAI-compatible client's API key field${RESET}`);

    if (config.agentHost !== "127.0.0.1" && config.agentHost !== "localhost") {
      console.log(
        `\n  ${YELLOW}Bound to ${config.agentHost}, so this is reachable from your network.${RESET}` +
          `\n  ${YELLOW}This agent can run shell commands. Keep the key secret, and prefer${RESET}` +
          `\n  ${YELLOW}a tunnel (see docs/remote-access.md) over exposing the port directly.${RESET}`,
      );
    }
    console.log("");
  });
}

// The most audio a wake check reads: the recorder's thirty-second cap at
// 16 kHz mono is 960 KB, and this leaves room for a header and a margin.
const WAKE_BODY_LIMIT = 2 * 1024 * 1024;

const DIM = "\x1b[2m";
const YELLOW = "\x1b[33m";
const RESET = "\x1b[0m";

/** The chip's view: enough to display and to filter conversations by. */
function projectSummary(project: Project | null) {
  if (!project) return null;
  return {
    id: project.id,
    name: project.name,
    type: project.type,
    // The absolute path rides along so the desktop's file picker can tell
    // "this file is already in the project" from "this file needs copying
    // in" -- a file inside an attached folder is referenced by its alias,
    // never duplicated into the workspace.
    attachments: project.attachments.map((a) => ({
      alias: a.alias,
      kind: a.kind,
      note: a.note,
      path: a.path,
      // Asked per request, never stored: a flag in project.json would be a
      // second truth about the disk, wrong the moment a drive is plugged in.
      missing: attachmentMissing(a),
    })),
    // Where plain-path generated files live, so the desktop's canvas can
    // open and save them -- they are addressed unprefixed, same as
    // workspace files, and the resolver needs to know which root wins.
    outDir: project.outDir,
    // What "open this project" should resume, so the client needs no second
    // round-trip to decide.
    latestConversation: latestSessionForProject(project.id),
  };
}

/** The editor's view: everything project.json holds, paths included. */
function projectDetail(project: Project) {
  return {
    id: project.id,
    name: project.name,
    type: project.type,
    description: project.description,
    instructions: project.instructions,
    verifyCommand: project.verifyCommand,
    attachments: project.attachments.map((a) => ({ ...a, missing: attachmentMissing(a) })),
    createdAt: project.createdAt,
    lastOpenedAt: project.lastOpenedAt,
  };
}

/** Chat turns being answered now (routes/index.ts, `turnRunning`). */
let turnsInFlight = 0;

/**
 * A message sent with a file open beside the thread, which the window tags
 * "@canvas": whether the turn keeps the file, what it says, and the words
 * about where Enio works the turn loop reads first. A message that is not
 * about the file is untagged (note-home.ts). Words about the screen keep
 * the tag (screenWordsBesideCanvas says why).
 */
export function beside(said: string, before: string): { said: string; canvas: boolean; screenWords: string | null } {
  const untagged = notAboutTheCanvas(said, before);
  if (untagged !== null) return { said: untagged, canvas: false, screenWords: null };
  return { said, canvas: true, screenWords: screenWordsBesideCanvas(said) };
}

/** Every route. Exported for the tests that send a message the way the
 *  window does; nothing outside this file calls it. */
export async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  registry: Registry,
  sessionId: string,
  token: string,
  rebuildRegistry?: () => Promise<number>,
): Promise<void> {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${config.agentPort}`);

  // Preflight, so browser-based clients can send the Authorization header.
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": req.headers.origin ?? "*",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, X-API-Key",
      "Access-Control-Allow-Methods": ALLOWED_METHODS.join(", "),
      "Access-Control-Max-Age": "600",
    });
    res.end();
    return;
  }
  res.setHeader("Access-Control-Allow-Origin", req.headers.origin ?? "*");

  // Deliberately unauthenticated and deliberately empty: clients need a way to
  // tell whether the server is up before they have a token, and this reveals
  // nothing — not the tool count, not the model, not the version.
  if (req.method === "GET" && url.pathname === "/ping") {
    // And one fact the launcher needs before it calls a stopped model
    // server a crash: this agent stopped it, to switch. Not which model.
    sendJson(res, 200, modelSwitching() ? { ok: true, switching: true } : { ok: true });
    return;
  }

  // The main key, or the key of a device that was paired (auth.ts). Which
  // of the two matters to one group of routes only: a device cannot pair
  // or remove a device.
  const caller = whoAsks(req, token);
  if (!caller) {
    res.setHeader("WWW-Authenticate", 'Bearer realm="enio"');
    sendJson(res, 401, {
      error: {
        message:
          "Missing or invalid API key. Send it as 'Authorization: Bearer <key>'. " +
          "Find yours with: enio token",
        type: "invalid_request_error",
        code: "invalid_api_key",
      },
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/v1/models") {
    sendJson(res, 200, {
      object: "list",
      data: [{ id: "enio", object: "model", owned_by: "local" }],
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/health") {
    sendJson(res, 200, { ok: true, tools: registry.all.length });
    return;
  }

  /**
   * What this agent can do, as data.
   *
   * A client that wants to show the user their options should not have to ask
   * the model. The model only ever sees one specialist's slice of the registry,
   * so it answers "what tools do you have" with two when there are eleven —
   * accurate for the turn, wrong as an answer. This is the whole picture, it
   * costs no tokens, and it cannot hallucinate.
   */
  /**
   * The agents, for the management panel: who exists, what each can reach
   * RIGHT NOW, which skills it can act on, and which automations run through
   * it. Users see "agents"; the code says specialists, as everywhere.
   */
  if (req.method === "GET" && url.pathname === "/agents") {
    sendJson(res, 200, {
      agents: agentsView(registry),
      // What a new agent may pick from: the registry as it stands, minus
      // run_applescript, which no agent ever holds -- offering it in a
      // picker just to refuse it at save would be a trap.
      catalog: registry.all
        .filter((t) => t.name !== "run_applescript")
        .map((t) => ({
          name: t.name,
          description: (t.description.split(". ")[0] ?? "").slice(0, 110),
          server: t.server ?? null,
        })),
      // Installed skills, for the pin pickers.
      skillCatalog: loadSkills().skills.map((sk) => ({ name: sk.name, description: sk.description })),
    });
    return;
  }

  // Pin skills to an agent, built-in or custom. Know-how is not capability,
  // so this is the one edit a built-in accepts.
  {
    const pin = /^\/agents\/([a-z][a-z0-9-]*)\/skills$/.exec(url.pathname);
    if (req.method === "PUT" && pin) {
      let body: { skills?: unknown };
      try {
        body = JSON.parse((await readBody(req)) || "{}");
      } catch {
        sendJson(res, 400, { error: { message: "Invalid JSON body" } });
        return;
      }
      try {
        setAgentSkills(pin[1]!, body.skills, {
          knownSkills: loadSkills().skills.map((sk) => sk.name),
          builtinNames: SPECIALISTS.map((sp) => sp.name),
        });
        sendJson(res, 200, { agents: agentsView(registry) });
      } catch (err) {
        sendJson(res, 400, { error: { message: String((err as Error).message ?? err) } });
      }
      return;
    }
  }

  // Custom agents are created and removed here and over the CLI only --
  // like projects, no tool reaches these routes, so the model can never mint
  // itself a colleague holding tools it was not given.
  if (req.method === "POST" && url.pathname === "/agents") {
    let body: Record<string, unknown>;
    try {
      body = JSON.parse((await readBody(req)) || "{}");
    } catch {
      sendJson(res, 400, { error: { message: "Invalid JSON body" } });
      return;
    }
    try {
      saveCustomAgent(body, {
        knownTools: registry.all.map((t) => t.name),
        builtinNames: SPECIALISTS.map((s) => s.name),
        knownSkills: loadSkills().skills.map((sk) => sk.name),
      });
      sendJson(res, 200, { agents: agentsView(registry) });
    } catch (err) {
      sendJson(res, 400, { error: { message: String((err as Error).message ?? err) } });
    }
    return;
  }

  {
    const one = /^\/agents\/([a-z][a-z0-9-]*)$/.exec(url.pathname);
    if (req.method === "DELETE" && one) {
      if (SPECIALISTS.some((s) => s.name === one[1])) {
        sendJson(res, 400, { error: { message: `${one[1]} is built in — it cannot be removed.` } });
        return;
      }
      if (!deleteCustomAgent(one[1]!)) {
        sendJson(res, 404, { error: { message: `No custom agent named ${one[1]}.` } });
        return;
      }
      sendJson(res, 200, { agents: agentsView(registry) });
      return;
    }
  }

  if (req.method === "GET" && url.pathname === "/capabilities") {
    const ctx = mentionContext(registry);
    sendJson(res, 200, {
      tools: registry.all.map((t) => ({
        name: t.name,
        description: t.description,
        origin: t.origin,
        server: t.server ?? null,
      })),
      skills: loadSkills().skills.map((s) => ({
        name: s.name,
        description: s.description,
      })),
      agents: allSpecialists().map((s) => ({
        name: s.name,
        description: s.description,
        tools: s.tools,
      })),
      servers: ctx.servers,
      // Split so the file menu can stay a view of the *workspace*. Attachments
      // still have to be listed, because an @mention naming one has to resolve
      // after a restart -- but a menu that grows by one row every time anyone
      // attaches a screenshot stops being a way to find a file.
      files: ctx.files.filter((f) => !f.startsWith(`${ATTACH_DIR}/`)),
      // Which unprefixed entries are the project's own generated files --
      // they share the plain-path namespace with workspace files, and the
      // Browse tree needs to know whose they are to group project-first.
      generated: generatedFiles(),
      attachments: ctx.files.filter((f) => f.startsWith(`${ATTACH_DIR}/`)),
      // So a client can decide whether to offer a microphone at all, rather
      // than offering one that returns 503 when pressed.
      // timings says whether the speech route can also hand back per-phoneme
      // timing; false until it can, so the face knows it is estimating.
      voice: {
        transcription: whisperInstalled(),
        speech: config.ttsEngine !== "off",
        timings: false,
        // The wake word is scored by the transcriber's own weights, so it is
        // there exactly when that is. Said apart so a window can tell an
        // agent that has it from one that predates it.
        wake: whisperInstalled(),
      },
      // Whether a picture from the window's camera can be read here, so a
      // window can offer the camera at all: an older agent has no such key
      // and would drop the picture unread. `model` says whether a vision
      // model is on this computer to describe one; without it only the
      // text in a picture is read. Facts on disk: what is running now is
      // GET /camera's to say.
      camera: { model: visionInstalled() && visionWeightsHere() },
      // Whether there is a face to show, and whose body form it has. Absent
      // on older servers, which is how a newer window knows not to offer it.
      // kind says which face is shown: the 3D head, or one made from
      // photographs (then `photo` names it, with the revision that tells a
      // window its copy is old). builder says whether the page that makes
      // one can open here.
      avatar: (() => {
        const a = avatarStatus();
        const shown = activeAvatar();
        return { installed: a.installed, source: a.source, body: a.body, kind: shown.kind, photo: shown.face, builder: builderStatus().ready };
      })(),
      // The active project, so the chip and the file menu can reflect it
      // without a second request. Null is a real answer: nothing open.
      project: projectSummary(activeProject()),
      // The user's code editor, so the canvas and the project rows can offer
      // "Edit in Cursor" rather than a generic open. Absent on older servers.
      computerApps: appsStatus(),
      // Enio's own apps (apps/), for the launcher and the status bar.
      apps: installedApps().map((a) => ({ id: a.id, name: a.manifest.name, description: a.manifest.description, icon: a.manifest.icon, example: a.manifest.example ?? null })),
      // semanticRecall false means memory search is running keyword-only --
      // a degradation the user would otherwise diagnose as "worse answers".
      // Null means nothing has tried to embed yet this session.
      memory: { semanticRecall: embeddingsDegraded() === null ? null : !embeddingsDegraded() },
      // The launcher's tile list. Availability is derived per request from
      // the live registry, so a tile flips to available the moment its
      // backing configuration exists -- nothing stored, nothing stale.
      abilityCategories: ABILITY_CATEGORIES,
      abilities: ABILITIES.map((a) => ({
        id: a.id,
        title: a.title,
        category: a.category,
        description: a.description,
        icon: a.icon,
        // Which agent runs a step of this kind: the run panel names it
        // beside each step, as the outcome in a conversation does.
        agent: a.specialist,
        promptTemplate: a.promptTemplate,
        suggestions: a.suggestions ?? [],
        inputs: a.inputs,
        outputs: a.outputs,
        availability: abilityAvailability(a, registry, ctx.servers),
        launcherHidden: a.launcherHidden ?? false,
        paletteHidden: a.paletteHidden ?? false,
        // The one step whose model a person may pick (PipelineNode.model).
        picksModel: a.id === MODEL_STEP,
        // Whether an app's own automation may hold this step (the two
        // kinds of automation, pipelines.ts): said here so the window
        // keeps no list of its own.
        inAppScope: APP_SCOPE.includes(a.id),
        // What the step panel draws for it: an App menu (`names` an app:
        // "in" for a step in an app, "runs" for the one that runs what an
        // app does), and no box for words when no model reads any.
        namesApp: a.id === APP_RUN ? "runs" : IN_APP_STEPS.includes(a.id) ? "in" : null,
        // A step in an app on this computer: an app picked from what is
        // installed, and the scripts written for its task (computer-step.ts).
        runsScripts: a.id === COMPUTER_STEP,
        takesWords: a.promptTemplate !== "",
        requiredFlag: a.requiredFlag ?? null,
        setup: a.setup ?? null,
      })),
    });
    return;
  }

  /**
   * Dictation. Takes raw 16kHz mono WAV bytes and returns the text.
   *
   * Raw rather than multipart because both ends are ours and a multipart parser
   * is a dependency this does not need. WAV rather than the browser's native
   * webm/opus because decoding webm needs ffmpeg, and a feature that only fails
   * on machines without it is worse than one that never needs it.
   */
  if (req.method === "POST" && url.pathname === "/v1/audio/transcriptions") {
    if (!whisperInstalled()) {
      sendJson(res, 503, {
        error: { message: "Speech recognition is not installed. Run: enio voice --install" },
      });
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const audio = Buffer.concat(chunks);

    if (audio.length < 44) {
      sendJson(res, 400, { error: { message: "No audio received." } });
      return;
    }

    const file = join(tmpdir(), `enio-dictation-${randomUUID()}.wav`);
    try {
      await writeFile(file, audio);
      // Interim passes during live dictation ask for the quicker model: being
      // a second closer to the speaker is worth more than a proper noun that
      // the final pass will correct anyway.
      const result = await transcribeWav(file, { fast: url.searchParams.get("fast") === "1" });
      if (result.error) {
        sendJson(res, 500, { error: { message: result.error } });
        return;
      }
      sendJson(res, 200, { text: result.text });
    } finally {
      // The recording is the user's voice. It exists for as long as one
      // transcription takes and no longer, whatever the outcome.
      await rm(file, { force: true }).catch(() => {});
    }
    return;
  }

  /**
   * The wake word. One utterance in, and whether it began with "Hey Enio".
   *
   * A route of its own and not a flag on transcription: the answer is a
   * yes or a no from a closed list, and a caller that got a transcript back
   * would start matching words in it, which is the thing wake_word.py was
   * written not to do. The window sends an utterance here only while a
   * person has the wake word turned on, and nothing of the agent's calls it.
   *
   * Nothing is kept: the clip lives for one check, as a dictation does.
   *
   * With ?for=stop the utterance was heard while Enio was answering, and
   * the answer also says whether it began with "stop". That is the same
   * closed list one word longer, asked by the window for the same reason
   * and by nothing else; what was said after the word is never read.
   */
  if (req.method === "POST" && url.pathname === "/v1/audio/wake") {
    if (!whisperInstalled()) {
      sendJson(res, 503, {
        error: { message: "Speech recognition is not installed. Run: enio voice --install" },
      });
      return;
    }

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      // An utterance is thirty seconds at most (the recorder's cap), which
      // is under a megabyte at 16 kHz. This route is asked all day.
      if (size > WAKE_BODY_LIMIT) {
        sendJson(res, 413, { error: { message: "Too much audio for a wake check." } });
        return;
      }
      chunks.push(chunk as Buffer);
    }
    const audio = Buffer.concat(chunks);
    if (audio.length < 44) {
      sendJson(res, 400, { error: { message: "No audio received." } });
      return;
    }

    const file = join(tmpdir(), `enio-wake-${randomUUID()}.wav`);
    try {
      await writeFile(file, audio);
      const answer = await wakeCheckWav(file, { stop: url.searchParams.get("for") === "stop" });
      // A check that could not be made is "did not wake", said with why.
      sendJson(res, 200, answer);
    } finally {
      await rm(file, { force: true }).catch(() => {});
    }
    return;
  }

  /**
   * Speech. Text in, WAV out.
   *
   * Synthesised here rather than in the desktop app so every client gets the
   * same voice, and so the model is loaded once in one process instead of once
   * per window. A client that cannot play audio simply never calls it.
   */
  /**
   * Load the voice model ahead of needing it.
   *
   * Called when the desktop turns speech on, so the first sentence of the
   * first reply is not preceded by a model load. Returns immediately rather
   * than waiting for the load: the caller has nothing to do with the answer,
   * and holding the request open would only give it something to time out.
   */
  // Feature routes, one module each — see src/routes/index.ts.
  for (const handleFeature of FEATURE_ROUTES) {
    if (await handleFeature(req, res, url, { rebuildRegistry, registry: () => registry, turnRunning: () => turnsInFlight > 0, caller: caller.kind })) return;
  }
  if (req.method === "POST" && url.pathname === "/v1/audio/warm") {
    void warmVoice();
    sendJson(res, 202, { warming: true });
    return;
  }

  if (req.method === "POST" && url.pathname === "/v1/audio/speech") {
    const body = await readBody(req);
    let text = "";
    try {
      text = String(JSON.parse(body)?.input ?? "");
    } catch {
      sendJson(res, 400, { error: { message: "Invalid JSON body" } });
      return;
    }

    const wav = await synthesize(text);
    if (!wav) {
      // 503 rather than 500: nothing is broken, the voice is just unavailable,
      // and the caller should fall back rather than retry.
      sendJson(res, 503, { error: { message: "Speech synthesis unavailable." } });
      return;
    }

    res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": wav.length });
    res.end(wav);
    return;
  }

  /**
   * Stored conversations.
   *
   * The desktop app owns its thread in memory but every message is logged
   * here, so restoring after a restart is a read, not a migration. Discard is
   * the one write with judgement in it: the caller must say what happens to
   * the facts learned from the conversation, because a fact whose transcript
   * is deleted cannot survive a reindex — keeping it means pinning it, and
   * that decision belongs to the user, not to a default.
   */
  /**
   * Approving, saving or declining a proposed action.
   *
   * Execution lives here rather than in the tool on purpose: the model writes
   * the script and never runs it, so the only path from "the model composed
   * some AppleScript" to "AppleScript ran" goes through a person. Approving
   * runs it once; saving also promotes it to a named recipe, after which it is
   * selected rather than re-authored.
   */
  /**
   * Whether macOS will let *this* process read the accessibility tree.
   *
   * Answered from the agent, deliberately, because the agent is what runs
   * osascript. The desktop app can ask Electron the same question, but Electron
   * answers for Enio.app, and the agent is a child process — those two answers
   * are usually the same and the one that matters is this one.
   *
   * Re-probed on every call rather than served from the cache the tool
   * descriptions use. The entire purpose is to be asked again after a trip to
   * System Settings, and a cached "no" would leave the capability dark until a
   * restart, which is exactly the confusing part of macOS permissions.
   */
  /**
   * Which model the machine runs, switchable while everything stays up.
   *
   * Switching restarts the model server underneath the agent; the agent
   * itself never goes down, so the desktop's session, pending plans and
   * conversations all survive.
   *
   * Two lists, and the split is the point. `available` is what can be served
   * right now -- the bundled default plus what is already in the cache -- so
   * switching stays instant and cannot fail on a download. `catalogue` is what
   * could be fetched, which is a different and much slower decision, kept
   * behind its own endpoint so it can never be taken by accident.
   *
   * `machineMemory` goes out with them because whether a model fits is a fact
   * about this machine, not about the model, and the client should not have to
   * guess at it.
   */
  if (req.method === "GET" && url.pathname === "/model") {
    const installed = new Set(availableModels());
    sendJson(res, 200, {
      current: currentModelId(),
      available: availableModels(),
      machineMemory: machineMemory(),
      // Which chip the estimates were made FOR rides along, so the dialog
      // can say "estimated for Apple M4" instead of implying measurement.
      machineChip: machineChip(),
      catalogue: CATALOGUE.map((m) => ({
        ...m,
        installed: installed.has(m.id),
        // By what it holds in memory, where that is less than it downloads.
        fit: fitOf(m),
        // What this computer is missing to run it, in a sentence, or null.
        // Said on the row, before a 28GB download and not after it.
        needs: cannotServe(m.id),
        speed: speedFor(m),
      })),
      // The one model worth escalating to locally, or null. Computed here so
      // the client never re-derives capability ordering from the list.
      upgrade: recommendUpgrade(currentModelId()),
      download: downloadState(),
      // Why the menu cannot switch, or null: said with the list, so the
      // window does not offer a choice the next request would refuse.
      cannotSwitch: cannotSwitch(),
    });
    return;
  }

  /**
   * Fetching a model that is not here yet.
   *
   * Returns as soon as the download is running, because a 17GB transfer
   * outlives any request worth holding open; the client polls this same path
   * for progress. Only ids in the catalogue are accepted -- see
   * model-catalogue.ts for why that is a boundary and not just curation.
   *
   * Nothing here switches to what it just downloaded. Finishing a download and
   * restarting the model server are separate acts, and doing both on one click
   * would take the machine down mid-conversation as a side effect of "get me
   * this model".
   */
  if (url.pathname === "/model/download") {
    if (req.method === "GET") {
      sendJson(res, 200, { download: downloadState() });
      return;
    }
    if (req.method === "DELETE") {
      sendJson(res, 200, { cancelled: cancelDownload(), download: downloadState() });
      return;
    }
    if (req.method === "POST") {
      let wanted = "";
      try {
        wanted = String(JSON.parse((await readBody(req)) || "{}")?.model ?? "").trim();
      } catch {
        wanted = "";
      }
      try {
        sendJson(res, 202, { download: startDownload(wanted) });
      } catch (err) {
        const refused = err instanceof DownloadRefused;
        sendJson(res, refused ? 400 : 500, { error: { message: (err as Error).message } });
      }
      return;
    }
  }

  /**
   * Deleting a model's weights. The selected model is refused (409) — switch
   * first, so the server never reloads into nothing — and the deletion
   * itself is scoped inside deleteModelWeights to the two places weights
   * actually live.
   */
  if (req.method === "DELETE" && url.pathname === "/model") {
    let wanted = "";
    try {
      wanted = String(JSON.parse((await readBody(req)) || "{}")?.model ?? "").trim();
    } catch {
      wanted = "";
    }
    if (!wanted) {
      sendJson(res, 400, { error: { message: "Body must name the model to delete." } });
      return;
    }
    const result = deleteModelWeights(wanted);
    if (!result.ok) {
      sendJson(res, wanted === currentModelId() ? 409 : 404, { error: { message: result.error } });
      return;
    }
    sendJson(res, 200, { deleted: wanted, freedBytes: result.freedBytes });
    return;
  }

  if (req.method === "POST" && url.pathname === "/model") {
    let wanted = "";
    try {
      wanted = String(JSON.parse((await readBody(req)) || "{}")?.model ?? "").trim();
    } catch {
      wanted = "";
    }
    // First, before the list is consulted: on a server Enio did not start
    // the list is of models that server does not hold.
    const refused = cannotSwitch();
    if (refused) {
      sendJson(res, 409, { error: { message: refused } });
      return;
    }
    // A model whose runtime is not on this computer: refused while the
    // server that works is still up.
    const unserved = availableModels().includes(wanted) ? cannotServe(wanted) : null;
    if (unserved) {
      sendJson(res, 409, { error: { message: unserved } });
      return;
    }
    if (!availableModels().includes(wanted)) {
      sendJson(res, 400, {
        error: { message: `Not an available model. One of: ${availableModels().join(", ")}` },
      });
      return;
    }
    if (wanted === currentModelId()) {
      sendJson(res, 200, { current: wanted, switched: false });
      return;
    }
    try {
      await switchModel(wanted, {
        log: (m) => console.log(`[model] ${m}`),
        // The list is pre-downloaded models only, so nothing here should ever
        // ask; an endpoint has nobody to ask anyway.
        confirm: async () => false,
      });
      sendJson(res, 200, { current: wanted, switched: true });
    } catch (err) {
      sendJson(res, err instanceof SwitchRefused ? 409 : 500, { error: { message: (err as Error).message } });
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/permissions") {
    sendJson(res, 200, {
      // null rather than false where the question does not apply, so a client
      // can tell "not granted" apart from "not a Mac" and stay quiet.
      accessibility: recipesEnabled() ? await probeAssistiveAccess() : null,
      desktopActions: desktopEnabled(),
    });
    return;
  }

  /**
   * Recipes: the closed list the model chooses from, managed by a person.
   *
   * Built-ins are code and read-only here, but they are still listed — the
   * whole point of this list is that it is *curated*, and curating a set you
   * can only see half of is guesswork.
   */
  if (req.method === "GET" && url.pathname === "/recipes") {
    sendJson(res, 200, {
      builtin: builtinRecipes(),
      saved: listSavedRecipes(),
      autoRun: autoRunEnabled(),
      // The browsers a person greenlit under a page they showed, listed
      // beside the switch that governs them, with the way to take one off.
      pages: pagesWithoutAsking(),
      // So the editor can say why a saved recipe would not run, rather than
      // letting the user write one that silently never fires.
      desktopActions: desktopEnabled(),
    });
    return;
  }

  const recipeMatch = url.pathname.match(/^\/recipes\/([A-Za-z0-9_-]{1,64})$/);
  if (recipeMatch) {
    const rawName = recipeMatch[1]!;

    if (req.method === "DELETE") {
      sendJson(res, 200, { removed: forgetRecipe(rawName) });
      return;
    }

    if (req.method === "PUT") {
      if (!desktopEnabled()) {
        sendJson(res, 409, {
          error: {
            message:
              "Saving a script runs it first, and running needs desktop control. " +
              "Turn it on from Control my computer on a new chat in the app, or start enio with ENIO_DESKTOP=1.",
          },
        });
        return;
      }

      const name = normalizeRecipeName(rawName);
      if (!name) {
        sendJson(res, 400, { error: { message: "Name is too short." } });
        return;
      }
      if (Object.prototype.hasOwnProperty.call(BUILTIN_NAMES, name)) {
        // Shadowing a built-in would make the same name mean two things
        // depending on which lookup won, which is the kind of ambiguity the
        // model has no way to see.
        sendJson(res, 409, { error: { message: `"${name}" is a built-in recipe.` } });
        return;
      }

      let body: { summary?: unknown; script?: unknown; kind?: unknown; safe?: unknown } = {};
      try {
        body = JSON.parse((await readBody(req)) || "{}");
      } catch {
        sendJson(res, 400, { error: { message: "Body must be JSON." } });
        return;
      }
      const script = String(body.script ?? "").trim();
      const summary = String(body.summary ?? "").trim();
      const kind = PLAN_KINDS.includes(body.kind as PlanKind)
        ? (body.kind as PlanKind)
        : ("applescript" as PlanKind);
      const safe = body.safe === true;
      if (!script || !summary) {
        sendJson(res, 400, { error: { message: "A recipe needs a summary and a script." } });
        return;
      }

      // Run before promoting — the same rule approving a plan obeys. A recipe
      // is selected rather than re-authored from then on, so one that never
      // worked would be re-run verbatim forever. Skipped only when the script
      // is byte-identical to what is already stored, so renaming or reworded
      // summaries do not re-fire something with a side effect.
      const existing = listSavedRecipes().find((r) => r.name === name);
      // Marking an unchanged recipe safe must not re-run it: vouching for a
      // script is a judgement about one already known to work, not a reason
      // to fire something with a side effect again.
      if (!existing || existing.script !== script || existing.kind !== kind) {
        // Run where the person is, who pressed Save and is watching: told
        // to the hidden screen as a run whose every app is theirs.
        const step = { script, kind };
        const run = await onScreen([step], null, async (screen) => {
          await screen.beforeStep(step);
          try {
            return await runScript(script, kind);
          } finally {
            await screen.afterStep();
          }
        }, { watched: true });
        if (!run.ok) {
          sendJson(res, 400, {
            error: { message: "That script failed, so it was not saved." },
            output: run.output,
          });
          return;
        }
        const result = saveRecipe({ name, summary, script, kind, safe });
        sendJson(res, 200, { name: result.ok ? result.name : name, output: run.output, ran: true });
        return;
      }

      saveRecipe({ name, summary, script, kind, safe });
      sendJson(res, 200, { name, ran: false });
      return;
    }
  }

  /**
   * Whether a vouched-for recipe may run unattended.
   *
   * Separate from ENIO_DESKTOP on purpose: one says whether this can act at
   * all, the other whether it may act without stopping to ask. Turning both
   * on in a single gesture would be bundled consent.
   */
  /**
   * What is on this computer and what Enio can do with it (machine.ts).
   * Read-only, and derived on each request: a tile's availability is
   * derived the same way, so the two cannot disagree for longer than a
   * page stays open.
   */
  if (req.method === "GET" && url.pathname === "/machine") {
    sendJson(res, 200, thisMachine(registry));
    return;
  }

  /**
   * The app packs (packs.ts): which apps Enio has actions for, what each
   * action is, and whether the person has the app turned on. The switch
   * is theirs, made on purpose and one app at a time; no tool reads or
   * sets it, and nothing here probes an app.
   */
  if (req.method === "GET" && url.pathname === "/packs") {
    sendJson(res, 200, packStatus());
    return;
  }

  const packSwitch = /^\/packs\/([a-z][a-z0-9-]{0,31})$/.exec(url.pathname);
  if (req.method === "POST" && packSwitch) {
    let on: unknown;
    try {
      on = JSON.parse((await readBody(req)) || "{}")?.on;
    } catch {
      on = undefined;
    }
    // Said outright, true or false: a body that says neither changes nothing.
    if (typeof on !== "boolean") {
      sendJson(res, 400, { error: 'Send {"on": true} or {"on": false}.' });
      return;
    }
    if (!setPackOn(packSwitch[1]!, on)) {
      sendJson(res, 404, { error: `No app pack named ${packSwitch[1]}.` });
      return;
    }
    sendJson(res, 200, packStatus());
    return;
  }

  if (req.method === "GET" && url.pathname === "/automation") {
    sendJson(res, 200, { autoRun: autoRunEnabled(), pages: pagesWithoutAsking(), desktopActions: desktopEnabled() });
    return;
  }

  // The switch, or one browser taken off the list of those that show a
  // page without asking. A browser is put on the list only by the press
  // under a page it showed (plans.ts, greenlightPlan), never by name here:
  // what is greenlit is something that was seen to work.
  if (req.method === "POST" && url.pathname === "/automation") {
    let body: { autoRun?: unknown; page?: unknown; on?: unknown } = {};
    try {
      body = JSON.parse((await readBody(req)) || "{}") ?? {};
    } catch {
      body = {};
    }
    if (typeof body.page === "string") {
      if (body.on !== false) {
        sendJson(res, 400, { error: { message: "A browser is greenlit from the card of a page it showed, not here." } });
        return;
      }
      setPageWithoutAsking(body.page, false);
    } else {
      setAutoRun(body.autoRun === true);
    }
    sendJson(res, 200, { autoRun: autoRunEnabled(), pages: pagesWithoutAsking() });
    return;
  }

  /**
   * What is on disk and whose it is: workspace files, and attachments grouped
   * by the conversation they were attached to.
   *
   * A read and a delete, and nothing else. Reusing a file is re-mentioning it,
   * which needs no endpoint, and saving one out is the desktop's own save
   * dialog -- routing a copy of the bytes through HTTP to land them somewhere
   * the agent is not allowed to write would be theatre.
   *
   * A picture's bytes are handed out, for a client that has no main process
   * to read the disk for it (the phone): routes/files-routes.ts.
   */
  if (req.method === "GET" && url.pathname === "/files") {
    sendJson(res, 200, listStorage());
    return;
  }

  if (req.method === "DELETE" && url.pathname === "/files") {
    const path = url.searchParams.get("path");
    const conversation = url.searchParams.get("conversation");
    try {
      const freed = conversation
        ? removeConversationFiles(conversation)
        : removeFile(String(path ?? ""));
      sendJson(res, 200, { freed });
    } catch (err) {
      const refused = err instanceof FileRefused || /escapes the workspace/.test(String(err));
      sendJson(res, refused ? 400 : 500, { error: { message: (err as Error).message } });
    }
    return;
  }

  if (req.method === "GET" && url.pathname === "/conversations") {
    const project = url.searchParams.get("project") ?? undefined;
    sendJson(res, 200, { conversations: listConversations(50, project) });
    return;
  }

  /**
   * Projects. Every write here is a user act arriving through the desktop or
   * CLI -- no tool definition reaches these routes, which is what keeps the
   * sandbox something the user grants rather than something the model widens.
   * All behind the same bearer auth as everything else: attach + open moves
   * where run_command executes, so an unauthenticated caller must not reach
   * it (a web page can POST to loopback).
   */
  if (url.pathname === "/projects" && req.method === "GET") {
    sendJson(res, 200, {
      projects: listProjects().map((p) => ({
        id: p.id,
        name: p.name,
        type: p.type,
        description: p.description,
        attachments: p.attachments.length,
        lastOpenedAt: p.lastOpenedAt,
      })),
    });
    return;
  }

  if (url.pathname === "/projects" && req.method === "POST") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}") as { name?: string; type?: string; description?: string };
      const project = createProject({
        name: String(body?.name ?? ""),
        type: body?.type,
        description: body?.description,
      });
      sendJson(res, 200, { project: projectDetail(project) });
    } catch (err) {
      sendJson(res, 400, { error: { message: (err as Error).message } });
    }
    return;
  }

  // A code folder Enio made, opened as a project: the press on the card
  // under the reply that made it. The body says which file and which
  // conversation; the folder is the store's to work out (made-project.ts).
  if (url.pathname === "/projects/from-made" && req.method === "POST") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}") as { path?: unknown; conversationId?: unknown };
      const project = openMadeAsProject(
        String(body?.path ?? ""),
        typeof body?.conversationId === "string" ? body.conversationId : null,
      );
      buildIndexInBackground(project);
      sendJson(res, 200, { project: projectDetail(project) });
    } catch (err) {
      sendJson(res, 400, { error: { message: (err as Error).message } });
    }
    return;
  }

  const projMatch = url.pathname.match(/^\/projects\/([0-9a-f-]{8,})(\/(open|attachments)(\/(.+))?)?$/);
  if (projMatch) {
    const [, id, , sub, , aliasRaw] = projMatch;
    try {
      if (req.method === "GET" && !sub) {
        const project = findProject(id!);
        if (!project) {
          sendJson(res, 404, { error: { message: `No project with id ${id}.` } });
          return;
        }
        sendJson(res, 200, { project: projectDetail(project) });
        return;
      }
      if (req.method === "PATCH" && !sub) {
        const body = JSON.parse((await readBody(req)) || "{}") as Record<string, string>;
        sendJson(res, 200, { project: projectDetail(updateProject(id!, body)) });
        return;
      }
      if (req.method === "DELETE" && !sub) {
        deleteProject(id!);
        sendJson(res, 200, { deleted: id });
        return;
      }
      if (req.method === "POST" && sub === "open") {
        const project = openProject(id!);
        buildIndexInBackground(project);
        sendJson(res, 200, { project: projectDetail(project) });
        return;
      }
      if (req.method === "POST" && sub === "attachments") {
        const body = JSON.parse((await readBody(req)) || "{}") as { path?: string; note?: string };
        const attachment = attachPath(id!, String(body?.path ?? ""), body?.note ?? "");
        // A new root while this project is open should be searchable now,
        // not after the next open.
        const current = activeProject();
        if (current && current.id === id) buildIndexInBackground(current);
        sendJson(res, 200, { attachment });
        return;
      }
      if (req.method === "DELETE" && sub === "attachments" && aliasRaw) {
        detachPath(id!, decodeURIComponent(aliasRaw));
        sendJson(res, 200, { detached: decodeURIComponent(aliasRaw) });
        return;
      }
    } catch (err) {
      sendJson(res, 400, { error: { message: (err as Error).message } });
      return;
    }
  }

  /**
   * Pipelines. The graph is data the user edits and the harness executes;
   * the model's only role was drafting it in /pipelines/compose. All behind
   * the same bearer auth as everything else -- a node can reach run_command,
   * so an unauthenticated run endpoint would be remote code execution.
   */
  if (url.pathname === "/pipelines" && req.method === "GET") {
    sendJson(res, 200, {
      pipelines: listPipelines().map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        nodeCount: p.nodes.length,
        lastRunAt: p.lastRunAt,
        // What the Save-as-skill button (and run_pipeline eligibility) hang
        // on: has reality tested this graph at least once.
        vouched: hasSuccessfulRun(p.id),
        // The app that owns it, or null for one of Enio's: which of the
        // two kinds it is, and so what its steps may reach.
        app: automationOwner(p.id),
      })),
    });
    return;
  }

  if (url.pathname === "/pipelines" && req.method === "POST") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}");
      const pipeline = savePipeline(body);
      // The dialog's run-then-save flow: saving after a watched draft run
      // brings that run along, so the new pipeline is born vouched.
      if (typeof body?.adoptRunId === "string") adoptRun(body.adoptRunId, pipeline.id);
      sendJson(res, 200, { pipeline });
    } catch (err) {
      sendJson(res, 400, { error: { message: (err as Error).message } });
    }
    return;
  }

  if (url.pathname === "/pipelines/run-draft" && req.method === "POST") {
    // Runs an unsaved graph: the canvas proves a flow works BEFORE it earns
    // a name. The ephemeral id exists only so the run can be stopped and,
    // if the user saves afterwards, adopted. Every executor guard (running
    // set, recursion flag, node gates) applies exactly as for a saved run.
    let draft: { nodes: PipelineNode[]; edges: PipelineEdge[]; sessionId?: unknown; flowId?: unknown; request?: unknown; from?: unknown };
    try {
      draft = JSON.parse((await readBody(req)) || "{}");
    } catch {
      sendJson(res, 400, { error: { message: "Body must be JSON." } });
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    // A plan run from a conversation (flow.ts) names that conversation, and
    // its outcome is written back into it as a reply. Collected from the
    // executor's own events, so the reply reports what ran, not what the
    // draft said would.
    const nodes = draft.nodes ?? [];
    const conversation =
      typeof draft.sessionId === "string" && /^[0-9a-f-]{8,64}$/i.test(draft.sessionId) ? draft.sessionId : null;
    const stepResults: FlowStepResult[] = [];
    const made: Array<{ type: string; path: string }> = [];
    let finished: { status: "succeeded" | "failed" | "cancelled"; runId: string } | null = null;
    const runStartedAt = Date.now();
    try {
      // From the editor, a message's subject is the person's to give
      // (subjectMissing). A draft run from a conversation's card has no
      // box to type one in, and keeps the harness's own.
      const unnamed = conversation ? null : subjectMissing(nodes);
      if (unnamed) throw new Error(unnamed);
      await runPipeline(
        {
          id: randomUUID(),
          name: "(draft)",
          // What was asked, for the origin of anything the run creates.
          description: typeof draft.request === "string" ? draft.request.slice(0, 500) : "",
          nodes,
          edges: draft.edges ?? [],
          createdAt: Date.now(),
          lastRunAt: null,
        },
        registry,
        (event) => {
          if (event.type === "node_finished") {
            stepResults.push({
              nodeId: event.nodeId,
              status: "finished",
              reply: event.reply,
              made: event.artifacts.filter((a) => a.type !== "text").map((a) => a.type),
            });
            for (const a of event.artifacts) {
              if (a.path && !made.some((m) => m.path === a.path)) made.push({ type: a.type, path: a.path });
            }
          } else if (event.type === "node_failed") {
            stepResults.push({ nodeId: event.nodeId, status: "failed", reply: "", error: event.error });
          } else if (event.type === "node_skipped") {
            stepResults.push({ nodeId: event.nodeId, status: "skipped", reply: "" });
          } else if (event.type === "run_finished") {
            finished = { status: event.status, runId: event.runId };
          }
          res.write(`data: ${JSON.stringify(event)}\n\n`);
        },
        conversation,
        conversation ? "conversation" : "window",
        // Starting at one step is the editor's: a run asked for in a
        // conversation is the plan that was shown, whole.
        conversation ? null : runFromOf(draft.from),
      );
    } catch (err) {
      res.write(
        `data: ${JSON.stringify({ type: "run_finished", status: "failed", error: (err as Error).message })}\n\n`,
      );
    }
    const done = finished as { status: "succeeded" | "failed" | "cancelled"; runId: string } | null;
    if (conversation && done) {
      const reply = recordFlowOutcome({
        sessionId: conversation,
        flowId: typeof draft.flowId === "string" ? draft.flowId : null,
        runId: done.runId,
        nodes,
        edges: draft.edges ?? [],
        results: stepResults,
        status: done.status,
        artifacts: made,
      });
      // Messages the steps wrote are waiting in this conversation: their
      // cards go with the outcome, or the only Send would be in a terminal.
      const wrote = listDrafts({ status: "pending", sessionId: conversation })
        .filter((d) => d.createdAt >= runStartedAt)
        .map((d) => ({ type: "mail", ...draftView(d) }));
      res.write(`data: ${JSON.stringify({ type: "outcome", reply, status: done.status, artifacts: made, widgets: wrote })}\n\n`);
    }
    res.end();
    return;
  }

  if (url.pathname === "/pipelines/compose" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}");
    // `examples: "none"` composes with no example shown, for the bench that
    // asks the same request both ways (scripts/compose-example-bench.mjs).
    const composed = await composePipeline(
      String(body?.prompt ?? ""),
      registry,
      mentionContext(registry).servers,
      body?.examples === "none" ? [] : undefined,
    );
    // Stores nothing: the draft goes straight to the canvas, where a bad
    // compose costs a glance and an edit rather than an action.
    sendJson(res, composed.ok ? 200 : 422, composed);
    return;
  }

  if (url.pathname === "/pipelines/revise" && req.method === "POST") {
    // An automation changed by describing the change. Stores nothing and
    // runs nothing: the client shows the proposal beside what it has, and
    // the person takes it or leaves it (revisePipeline).
    let body: { nodes?: unknown; edges?: unknown; instruction?: unknown } = {};
    try {
      body = JSON.parse((await readBody(req)) || "{}");
    } catch {
      sendJson(res, 400, { ok: false, reason: "Body must be JSON." });
      return;
    }
    const nodes = Array.isArray(body.nodes) ? (body.nodes as PipelineNode[]) : [];
    const edges = Array.isArray(body.edges) ? (body.edges as PipelineEdge[]) : [];
    // What is on the canvas has to be an automation before it can be
    // revised into one: the same check a save makes.
    const valid = validatePipeline(nodes, edges);
    if (!valid.ok) {
      sendJson(res, 422, { ok: false, reason: valid.reason });
      return;
    }
    const revised = await revisePipeline({ nodes, edges }, String(body.instruction ?? ""), registry, mentionContext(registry).servers);
    sendJson(res, revised.ok ? 200 : 422, revised);
    return;
  }

  if (url.pathname === "/pipelines/suggest" && req.method === "POST") {
    // Mines the trace history for repeated tool sequences. POST, not GET,
    // and user-triggered only: analyse() embeds up to 2000 questions, which
    // is real work the user chooses to spend, never a background loop.
    // Returns unsaved drafts -- the canvas is where they become pipelines.
    sendJson(res, 200, { drafts: await suggestPipelines() });
    return;
  }

  const pipeMatch = url.pathname.match(/^\/pipelines\/([0-9a-f-]{8,})(\/(run|stop|runs|skill))?$/);
  if (pipeMatch) {
    const [, id, , sub] = pipeMatch;
    if (req.method === "POST" && sub === "stop") {
      // Before the row lookup: a draft run has no pipelines row, but its id
      // is just as stoppable.
      const stopped = stopPipeline(id!);
      sendJson(res, stopped ? 200 : 409, stopped
        ? { stopped: true }
        : { error: { message: "That pipeline is not running." } });
      return;
    }
    const pipeline = getPipeline(id!);
    if (!pipeline) {
      sendJson(res, 404, { error: { message: `No pipeline with id ${id}.` } });
      return;
    }
    if (req.method === "GET" && !sub) {
      sendJson(res, 200, { pipeline, app: automationOwner(id!) });
      return;
    }
    if (req.method === "GET" && sub === "runs") {
      // With each step's waiting messages as cards, read from the outbox
      // now: the run panel is where a run's messages are sent from.
      sendJson(res, 200, { runs: runsShown(id!) });
      return;
    }
    if (req.method === "POST" && sub === "skill") {
      try {
        sendJson(res, 200, { skill: exportPipelineSkill(id!) });
      } catch (err) {
        const message = (err as Error).message;
        sendJson(res, /already exists/.test(message) ? 409 : 400, { error: { message } });
      }
      return;
    }
    if (req.method === "POST" && !sub) {
      try {
        const body = JSON.parse((await readBody(req)) || "{}");
        sendJson(res, 200, { pipeline: savePipeline({ ...body, id: id! }) });
      } catch (err) {
        sendJson(res, 400, { error: { message: (err as Error).message } });
      }
      return;
    }
    if (req.method === "DELETE" && !sub) {
      deletePipeline(id!);
      sendJson(res, 200, { deleted: id });
      return;
    }
    if (req.method === "POST" && sub === "run") {
      if (pipelineIsRunning(id!)) {
        // The same reasoning as the plans 409: for anything with side
        // effects, refusing a double run is the difference between one email
        // and two.
        sendJson(res, 409, { error: { message: "This pipeline is already running." } });
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      // A body is sent only to start at one step (startingAt in
      // pipelines.ts); anything else in it, or no body, is the whole run.
      let from: RunFrom | null = null;
      try {
        from = runFromOf((JSON.parse((await readBody(req)) || "{}") as { from?: unknown }).from);
      } catch {
        from = null;
      }
      try {
        await runPipeline(pipeline, registry, (event) => {
          res.write(`data: ${JSON.stringify(event)}\n\n`);
        }, null, "window", from);
      } catch (err) {
        res.write(
          `data: ${JSON.stringify({ type: "run_finished", status: "failed", error: (err as Error).message })}\n\n`,
        );
      }
      res.end();
      return;
    }
  }

  /**
   * The launcher's "Enable desktop control" button. The same consent
   * ENIO_DESKTOP=1 records, made one deliberate click instead of a shell —
   * persisted machine-wide, still followed by macOS's own per-app prompts.
   * The registry rebuilds so the desktop tools exist on the next request
   * without a restart. Behind auth like everything else; no tool reaches
   * this route.
   */
  /**
   * MCP connection management. The same file the user could always hand-edit
   * (~/.enio/mcp.json), with the reload built in: every write rebuilds the
   * registry, so tools appear and vanish without a restart. No tool reaches
   * this module -- the model can never add itself a server -- and adding one
   * runs its command on reload, which is exactly what hand-editing did.
   */
  const mcpMatch = url.pathname.match(/^\/mcp\/servers(\/([A-Za-z0-9_-]+))?$/);
  if (mcpMatch) {
    const serverName = mcpMatch[2];
    const merged = () => {
      const { servers } = readMcpConfig();
      const status = new Map(mcpStatus().map((s) => [s.name, s]));
      return Object.entries(servers).map(([name, cfg]) => ({
        name,
        command: cfg.command,
        args: cfg.args ?? [],
        tools: cfg.tools ?? null,
        disabled: cfg.disabled === true,
        connected: status.get(name)?.connected ?? false,
        toolCount: status.get(name)?.toolCount ?? 0,
        error: status.get(name)?.error ?? null,
      }));
    };
    try {
      if (req.method === "GET" && !serverName) {
        sendJson(res, 200, { servers: merged() });
        return;
      }
      if (req.method === "POST" && !serverName) {
        const body = JSON.parse((await readBody(req)) || "{}");
        addServer(String(body?.name ?? ""), {
          command: String(body?.command ?? ""),
          ...(Array.isArray(body?.args) ? { args: body.args.map(String) } : {}),
          ...(body?.env && typeof body.env === "object" ? { env: body.env } : {}),
          ...(Array.isArray(body?.tools) && body.tools.length > 0
            ? { tools: body.tools.map(String) }
            : {}),
        });
        if (rebuildRegistry) await rebuildRegistry();
        sendJson(res, 200, { servers: merged() });
        return;
      }
      if (req.method === "PATCH" && serverName) {
        const body = JSON.parse((await readBody(req)) || "{}");
        setServerDisabled(serverName, body?.disabled === true);
        if (rebuildRegistry) await rebuildRegistry();
        sendJson(res, 200, { servers: merged() });
        return;
      }
      if (req.method === "DELETE" && serverName) {
        removeServer(serverName);
        if (rebuildRegistry) await rebuildRegistry();
        sendJson(res, 200, { servers: merged() });
        return;
      }
    } catch (err) {
      sendJson(res, 400, { error: { message: (err as Error).message } });
      return;
    }
  }

  /**
   * Processes an agent started and left running.
   *
   * A background command outlives the turn that started it, which is the
   * point — and the reason it cannot be invisible. Something started on the
   * user's machine that they cannot see is something they cannot stop; the
   * list and the stop button are what make the capability theirs rather than
   * the model's. The model has no route in here: it cannot list or kill,
   * because process control is exactly what a small model should not hold.
   */
  if (req.method === "GET" && url.pathname === "/commands") {
    // Joined to conversation titles here rather than recorded at start time:
    // a conversation is titled by its first message, which may not exist yet
    // when a command starts, and can be renamed afterwards. The id is the
    // durable fact; the title is a lookup.
    const titles = new Map(listConversations(200).map((c) => [c.id, c.title]));
    sendJson(res, 200, {
      commands: backgroundCommands().map((c) => ({
        ...c,
        conversation: c.sessionId ? (titles.get(c.sessionId) ?? null) : null,
      })),
    });
    return;
  }

  const stopMatch = url.pathname.match(/^\/commands\/(\d+)$/);
  if (req.method === "DELETE" && stopMatch) {
    const stopped = stopBackgroundCommand(Number(stopMatch[1]));
    // 404 rather than a silent success: "it was already gone" and "I stopped
    // it" are different answers to "is it still running".
    if (!stopped) {
      sendJson(res, 404, { error: { message: `No background command with pid ${stopMatch[1]}.` } });
      return;
    }
    sendJson(res, 200, { stopped: Number(stopMatch[1]) });
    return;
  }

  if (req.method === "DELETE" && url.pathname === "/commands") {
    const count = backgroundCommands().length;
    stopAllBackground();
    sendJson(res, 200, { stopped: count });
    return;
  }

  if (req.method === "POST" && url.pathname === "/settings/desktop") {
    const body = JSON.parse((await readBody(req)) || "{}");
    setDesktopControl(body?.enabled === true);
    const tools = rebuildRegistry ? await rebuildRegistry() : registry.all.length;
    sendJson(res, 200, { enabled: desktopEnabled(), tools });
    return;
  }

  if (req.method === "GET" && url.pathname === "/project") {
    // lastOpenedId is what the user last chose to have open. A client
    // restoring a session reopens THAT (through this endpoint, like any
    // other open) rather than inferring a project from the newest
    // conversation's tag -- which made closing a project un-survivable
    // across a relaunch.
    sendJson(res, 200, {
      project: projectSummary(activeProject()),
      lastOpenedId: lastOpenedProjectId(),
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/project/close") {
    closeProject();
    sendJson(res, 200, { project: null });
    return;
  }

  if (req.method === "POST" && url.pathname === "/conversations") {
    sendJson(res, 200, { id: startSession() });
    return;
  }

  const convMatch = url.pathname.match(
    /^\/conversations\/([0-9a-f-]{8,})(\/(messages|knowledge|attachments)(\/(.+))?)?$/,
  );
  if (convMatch) {
    const [, id, , sub, , subArg] = convMatch;

    if (req.method === "GET" && sub === "messages") {
      sendJson(res, 200, { messages: conversationMessages(id!) });
      return;
    }
    // Standing attachments for one conversation. User-only routes, exactly
    // like a project's: no tool reaches this module, so the sandbox stays
    // something the user grants rather than something the model widens.
    if (sub === "attachments") {
      if (req.method === "GET" && !subArg) {
        sendJson(res, 200, { attachments: listConversationAttachments(id!) });
        return;
      }
      if (req.method === "POST" && !subArg) {
        try {
          const body = JSON.parse((await readBody(req)) || "{}");
          const attachment = attachToConversation(
            id!, String(body?.path ?? ""), String(body?.note ?? ""),
          );
          // Attaching IS working in this conversation: make its mounts the
          // active ones now, so the file listings (mention menu, folders)
          // include the new root before any message is sent -- without this
          // the mount only surfaced after the conversation's next turn.
          setConversationSession(id!);
          sendJson(res, 200, { attachment });
        } catch (err) {
          sendJson(res, 400, { error: { message: (err as Error).message } });
        }
        return;
      }
      if (req.method === "DELETE" && subArg) {
        detachFromConversation(id!, decodeURIComponent(subArg));
        setConversationSession(id!);
        sendJson(res, 200, { detached: decodeURIComponent(subArg) });
        return;
      }
    }
    if (req.method === "GET" && sub === "knowledge") {
      sendJson(res, 200, { facts: conversationKnowledge(id!) });
      return;
    }
    if (req.method === "DELETE" && !sub) {
      sendJson(res, 200, deleteConversation(id!, { keepFacts: url.searchParams.get("facts") !== "forget" }));
      return;
    }

    sendJson(res, 404, { error: { message: "Not found" } });
    return;
  }

  if (req.method !== "POST" || url.pathname !== "/v1/chat/completions") {
    sendJson(res, 404, { error: { message: "Not found" } });
    return;
  }

  // Counted so that a lesson's check, which asks the same model server, can
  // be refused while a reply is being written (routes/lessons-routes.ts).
  turnsInFlight += 1;
  res.once("close", () => {
    turnsInFlight -= 1;
  });
  const body = await readBody(req);
  let payload: any;
  try {
    payload = JSON.parse(body);
  } catch {
    sendJson(res, 400, { error: { message: "Invalid JSON body" } });
    return;
  }

  const incoming: Message[] = Array.isArray(payload?.messages) ? payload.messages : [];
  const lastUser = [...incoming].reverse().find((m) => m.role === "user");
  if (!lastUser) {
    sendJson(res, 400, { error: { message: "No user message provided" } });
    return;
  }

  // Prior turns become history; the final user message drives this turn.
  const history: Message[] = incoming
    .filter((m) => m !== lastUser && m.role !== "system")
    .map((m) => ({ role: m.role, content: m.content ?? "" }));

  // Resolve /skill and @mentions here rather than only in the REPL. Without
  // this the grammar existed but only one client could speak it: "@notes.txt"
  // typed into the desktop app reached the model as literal text, which looks
  // like the feature is broken rather than absent. Anything unrecognised is
  // left verbatim, so an email address is still never eaten.
  const ctx = mentionContext(registry);
  // What "@canvas" means this turn: the file the desktop has pinned beside
  // the thread. Client-supplied, never inferred -- and it resolves through
  // the same sandbox every attachment does, so a bad path is a refusal.
  ctx.canvasPath =
    typeof payload?.canvas_path === "string" && payload.canvas_path.trim()
      ? payload.canvas_path.trim()
      : null;
  // "@canvas" on a message that is not about the open file (note-home.ts):
  // the window tags every message while a canvas is open. Words about
  // where Enio works ("bring it here", said with a file open) keep the
  // tag, and the turn is the coder's with the file as before, but the turn
  // loop reads the words without it first (`screenWords`, screen-ask.ts):
  // taken off here, "put the code here" and "bring back the old header"
  // reached a model with no file and no coder whenever the harness did not
  // answer them, which is most of the time.
  let said = String(lastUser.content ?? "");
  let screenWords: string | null = null;
  if (ctx.canvasPath) {
    const before = [...history].reverse().find((m) => m.role === "assistant" && typeof m.content === "string" && m.content && !RESTORED_LINE.test(m.content));
    const read = beside(said, String(before?.content ?? ""));
    said = read.said;
    screenWords = read.screenWords;
    if (!read.canvas) ctx.canvasPath = null;
  }
  const mentions = parseMentions(said, ctx);
  const prompt = mentions.text;
  // A message typed in an app's own window is that app's (apps/): the
  // client says which, it is checked against what is installed, and the
  // turn goes to the agent that keeps apps with no routing. An @mention
  // in the message still wins: that is the person choosing someone else.
  const inApp = typeof payload?.app === "string" && !mentions.specialist ? appById(payload.app) : null;
  const appRow = payload?.app_row as { collection?: unknown; id?: unknown } | undefined;
  const overrides = {
    specialist: inApp ? KEEPER : mentions.specialist,
    skills: mentions.skills,
    files: mentions.files,
    servers: mentions.servers,
    // Only when it actually resolved into this turn's files: a pinned canvas
    // the message never referred to is not what the turn is about.
    canvasPath: ctx.canvasPath && mentions.files.includes(ctx.canvasPath) ? ctx.canvasPath : null,
    ...(screenWords !== null ? { screenWords } : {}),
    ...(inApp
      ? {
          app: inApp.id,
          appRow: typeof appRow?.collection === "string" && typeof appRow?.id === "string" ? { collection: appRow.collection, id: appRow.id } : null,
        }
      : {}),
    // The provider that answers in place of Enio's own model, when a
    // person has turned one on (cloudChat). Read here and nowhere else: a
    // message somebody sent to a conversation is the one thing a cloud
    // model answers, and this is where those arrive.
    cloud: cloudChat()?.id ?? null,
    // The scratch file of the picture this message carried, when the
    // window's camera was on (set below, from the request alone).
    camera: null as string | null,
  };

  // One turn asked of a provider the press named: the arrow under a reply
  // ("Ask Gemini"). It rides on a message somebody sent to a conversation
  // and on nothing else, it is that turn's only, and the setting for who
  // answers chat is neither read for it nor changed. A name that cannot
  // answer is refused here, before anything is asked of anybody: falling
  // back to Enio's own model would be the answer the person asked not to
  // get again.
  if (payload?.by !== undefined && payload.by !== null) {
    const once = turnProvider(payload.by);
    if (!once.ok) {
      sendJson(res, 400, { error: { message: once.why } });
      return;
    }
    overrides.cloud = once.id;
  }

  // A client may pin the turn to a stored conversation. Without it, the boot
  // session applies — which is what keeps plain OpenAI clients working.
  // setMemorySession follows so a `remember` during this turn carries the
  // conversation's provenance rather than the boot session's.
  const conversationId =
    typeof payload?.conversation_id === "string" && payload.conversation_id
      ? payload.conversation_id
      : sessionId;
  // Learn how (learn-store.ts): the window asks the conversation's request
  // again after a cloud model answered how it is done. The turn is shown
  // that example as the call it was, goes to the agent the example is for,
  // and is asked in the thread as it stood when the request was first made,
  // which is empty: its own earlier "I cannot" is the one thing the model
  // must not be shown again (asksAgain). The window names the turn; whether
  // it counts is settled against this conversation and this request. Not
  // while a cloud model answers the conversation, which is shown no lesson.
  const learned = overrides.cloud ? null : learnedFor(payload?.learn, conversationId, prompt);
  if (learned) {
    history.length = 0;
    Object.assign(overrides, { specialist: learned.owner, lesson: learned });
  }
  setMemorySession(conversationId);
  setPlanSession(conversationId);
  setBrowseSession(conversationId);
  setConversationSession(conversationId);
  // So a process this turn leaves running can say which conversation asked
  // for it -- three anonymous servers is the state this list exists to avoid.
  setShellSession(conversationId);
  // What the window says is running in the person's own terminal, for this
  // turn only (tools/shell.ts); cleared below however the turn ends.
  setTerminalFacts(payload?.terminal);
  // A picture from the window's camera, sent with this message because a
  // person has the camera on there (camera.ts). It is this turn's only,
  // it is told to the turn here and nowhere else, and it is a file for as
  // long as one read takes: the picture is of a person, and what is kept
  // of it is what was read off it, never the picture.
  const frame = await holdFrame(payload?.camera);
  if (frame) overrides.camera = frame.path;
  const dropFrame = () => frame?.drop();

  const id = `chatcmpl-${randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);

  if (payload?.stream) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });

    const emit = (delta: Record<string, unknown>) => {
      res.write(
        `data: ${JSON.stringify({
          id,
          object: "chat.completion.chunk",
          created,
          model: "enio",
          choices: [{ index: 0, delta, finish_reason: null }],
        })}\n\n`,
      );
    };

    emit({ role: "assistant", content: "" });

    // The window's Stop closes this stream, and that used to be all it did:
    // the turn went on to its end, the model writing a reply nobody was
    // reading and calling whatever tools came next, with the person's next
    // message waiting behind it on the one model server. A stream closed
    // before it was finished is a stop, and the turn is told so.
    let hungUp = false;
    res.on("close", () => {
      if (!res.writableEnded) hungUp = true;
    });
    // What the person had been shown when they stopped, kept as the reply:
    // the window keeps it too and sends it back as the thread, and a
    // conversation opened again should not have lost it.
    let shown = "";

    // Throttled: a reasoning delta can arrive per token, and a frame each would
    // be more traffic than the answer.
    let thoughtChars = 0;
    let lastThinkAt = 0;
    let lastArgs: Record<string, unknown> = {};

    try {
      const result = await runTurn(
        prompt,
        history,
        registry,
        conversationId,
        {
          onContent: (d) => {
            shown += d;
            emit({ content: d });
          },
          shouldStop: () => hungUp,
          // Reasoning is stripped before it reaches any client, which is right
          // -- it is not the answer. But it is also the entire wait: the model
          // can spend a minute in <think> while the window shows nothing, and
          // a spinner that cannot say how long it has been spinning is
          // indistinguishable from one that is stuck. Only the running size is
          // sent, never the text.
          onReasoning: (d) => {
            thoughtChars += d.length;
            const now = Date.now();
            if (now - lastThinkAt >= 250) {
              lastThinkAt = now;
              res.write(`: think ${thoughtChars}\n\n`);
            }
          },
          // Surfaced as a comment frame so clients that don't understand it ignore
          // it, rather than rendering tool chatter as assistant text.
          onToolStart: (name, args) => {
            lastArgs = args;
            res.write(`: tool ${name}\n\n`);
          },
          // The pages this turn actually read. Recovered from the tool's own
          // output, so what is cited is exactly what the model was given --
          // see sources.ts. Tool calls run one at a time, which is what makes
          // pairing the end with the args from the start safe.
          onToolEnd: (name, result) => {
            // What the call WAS, alongside what it found. The badge showed a
            // bare tool name, which cannot answer "which command, and did it
            // work" -- the only question a run_command badge raises.
            res.write(
              `: call ${JSON.stringify({
                name,
                detail: callDetail(name, (lastArgs ?? {}) as Record<string, unknown>),
                status: callStatus(String(result ?? "")),
              })}\n\n`,
            );
            const found = extractSources(name, lastArgs, result);
            if (found.length > 0) {
              res.write(`: sources ${JSON.stringify({ tool: name, items: found })}\n\n`);
            }
            // What the turn CREATED, recovered from the tool's own words --
            // the same contract as sources: the model announces nothing, the
            // harness parses what actually happened. A comment frame, so
            // clients with no canvas lose nothing.
            const made = extractArtifacts(name, result);
            if (made.length > 0) {
              res.write(`: artifact ${JSON.stringify({ tool: name, items: made })}\n\n`);
            }
          },
          // Same channel, same reason. A widget is decoration for a client that
          // can draw it; the tool's text has already gone to the model and to
          // every client that cannot, so dropping this loses nothing.
          // Which agent took the turn. It decides which tools existed, so a
          // reply that could not do something is only explicable with it --
          // and it was already computed and handed to the CLI, reaching every
          // client except the one most people use.
          onRoute: (specialist) => res.write(`: route ${specialist}\n\n`),
          // The app the turn was in, beside the route and by the same rule:
          // the harness states it. JSON, because a name has spaces.
          onApp: (app) => res.write(`: app ${JSON.stringify(app)}\n\n`),
          // And who answered, when it was a cloud model: said on the reply
          // itself, by the harness.
          onCloud: (by) => res.write(`: cloud ${JSON.stringify(by)}\n\n`),
          onWidget: (widget) => res.write(`: widget ${JSON.stringify(widget)}\n\n`),
          // Addressed to the user, not the model — which is the whole point of
          // keeping it out of the prompt. Newlines are escaped because an SSE
          // comment ends at one.
          onNotice: (text) =>
            res.write(`: notice ${text.replace(/\r?\n/g, " ")}\n\n`),
          // The model's own closing notes, taken off the reply: the client
          // takes them off what it drew and offers them apart. What a
          // stopped turn is stored as follows, so it is what was shown.
          onAsides: (notes) => {
            for (const note of notes) {
              const at = shown.lastIndexOf(note);
              if (at >= 0) shown = shown.slice(0, at).trimEnd();
            }
            res.write(`: asides ${JSON.stringify(notes)}\n\n`);
          },
          // The reply so far is withdrawn: the client clears its bubble and
          // shows the reason at the top of what streams next.
          onRestart: (reason) => {
            shown = "";
            res.write(`: restart ${reason.replace(/\r?\n/g, " ")}\n\n`);
          },
          // Where the answer came from, stated by the harness. Same channel
          // as route: provenance the model cannot misattribute.
          onBasis: (basis) => res.write(`: basis ${basis}\n\n`),
          // The reply's mood label, for a client with a face to make. Same
          // channel and same contract as basis: the harness states it, the
          // model never names it, and a client without a face ignores it.
          onMood: (mood) => res.write(`: mood ${mood}\n\n`),
          onPanel: (panel, view) => res.write(`: panel ${panel}${view ? ` ${view}` : ""}\n\n`),
          // How full the window is after any folding. On the comment channel
          // like the rest, so a client that does not render it is unaffected
          // and the CLI needs no fallback.
          onContext: (usage) => res.write(`: context ${usage.tokens} ${usage.budget}\n\n`),
        },
        overrides,
      );
      // The file the HARNESS saved, announced through the same frame as one
      // a tool wrote — the client cares that a document exists, not which
      // half of the system persisted it.
      if (result.handoffFile) {
        res.write(
          `: artifact ${JSON.stringify({ tool: "harness", items: [{ type: "document", path: result.handoffFile }] })}\n\n`,
        );
      }
    } catch (err) {
      if (hungUp) {
        // Nobody is on the other end to be told. The turn stopped before
        // it stored a reply, so the part that was read is stored here.
        if (shown.trim()) logMessage(conversationId, "assistant", shown.trim());
        setTerminalFacts(null);
        dropFrame();
        res.end();
        return;
      }
      emit({ content: `\n[error: ${(err as Error).message}]` });
    }
    res.write(
      `data: ${JSON.stringify({
        id,
        object: "chat.completion.chunk",
        created,
        model: "enio",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      })}\n\n`,
    );
    setTerminalFacts(null);
    dropFrame();
    res.write("data: [DONE]\n\n");
    res.end();
    return;
  }

  const result = await runTurn(prompt, history, registry, conversationId, {}, overrides).finally(() => {
    setTerminalFacts(null);
    dropFrame();
  });

  sendJson(res, 200, {
    id,
    object: "chat.completion",
    created,
    model: "enio",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: result.reply },
        finish_reason: "stop",
      },
    ],
    // Not part of the OpenAI schema, but useful and ignored by clients that
    // don't look for it.
    x_tools_used: result.toolsUsed,
    x_mood: result.mood ?? null,
  });
}


