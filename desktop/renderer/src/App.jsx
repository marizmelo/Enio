import { Fragment, useCallback, useEffect, useReducer, useRef, useState } from "react";
import { EMPTY_QUEUE, isFull, nextUp, queueReducer } from "./lib/message-queue.js";
import { MessageQueue } from "./components/MessageQueue.jsx";
import { TooltipProvider } from "@/components/ui/tooltip";
import { StatusBar } from "@/components/StatusBar";
import { Message } from "@/components/Message";
import { Composer } from "@/components/Composer";
import { EmptyState } from "@/components/EmptyState";
import { cloudOnNextSend, streamTurn } from "@/lib/agent";
import { cameraFrame } from "@/lib/camera";
import { watchAgent } from "@/lib/agent-status";
import { CLOUD_CHANGED, fetchCloud } from "@/lib/cloud";
import { askFromConversation, fetchHandoffs } from "@/lib/handoffs";
import { AskedLocal } from "@/components/AskedLocal";
import { appendMention, attachedFiles, enableDesktopControl, fetchCapabilities } from "@/lib/capabilities";
import { FilesDialog } from "@/components/FilesDialog";
import { CommandsDialog } from "@/components/CommandsDialog";
import { AgentsDialog } from "@/components/AgentsDialog";
import { listCommands } from "@/lib/commands";
import { FileViewer } from "@/components/FileViewer";
import {
  attachToConversation,
  conversationAttachments,
  conversationMessages,
  createConversation,
  detachFromConversation,
  listConversations,
  pendingPlans,
  pendingDrafts,
} from "@/lib/conversations";
import { HistoryDialog } from "@/components/HistoryDialog";
import { ProjectsDialog } from "@/components/ProjectsDialog";
import { PipelinesDialog } from "@/components/PipelinesDialog";
import { LearnCard } from "@/components/LearnCard";
import { TrainDialog } from "@/components/TrainDialog";
import { ConnectionsDialog } from "@/components/ConnectionsDialog";
import { SettingsDialog } from "@/components/SettingsDialog";
import { listAccounts as listGoogleAccounts } from "@/lib/accounts";
import { CanvasPanel } from "@/components/CanvasPanel";
import { TerminalPanel } from "@/components/TerminalPanel";
import { terminalAvailable } from "@/lib/terminal";
import { BootScreen } from "@/components/BootScreen";
import { startMeetingRecorder } from "@/lib/meeting-recorder";
import { createMeetingControl } from "@/lib/meeting-control";
import { X } from "lucide-react";
import {
  cancelMeeting,
  meetingState as fetchMeetingState,
  sendSegment,
  startMeeting as startMeetingApi,
  stopMeeting as stopMeetingApi,
} from "@/lib/meetings";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import {
  attachToProject,
  closeProject as closeProjectApi,
  currentProject,
  openProject as openProjectApi,
  projectState,
} from "@/lib/projects";
import { PermissionNotice } from "@/components/PermissionNotice";
import { currentModel } from "@/lib/recipes";
import { MemoryDialog } from "@/components/MemoryDialog";
import { NotesDialog } from "@/components/NotesDialog";
import { AppsDialog } from "@/components/AppsDialog";
import { AppSurface } from "@/components/AppSurface";
import { AppTabs, paneProps, tabId } from "@/components/AppTabs";
import { useNarrow } from "@/lib/narrow";
import { chatClosedFor, chatMark, rememberChatClosed } from "@/lib/app-chat";
import { cn } from "@/lib/utils";
import { AppIcon } from "@/components/AppIcon";
import { pendingForms } from "@/lib/apps";
import { liveAlarms } from "@/lib/alarms";
import { SkillsDialog } from "@/components/SkillsDialog";
import { onSpeaking, primeSpeech, speak, stopSpeaking, takeFirstClause, takeSentences, warmSharedOutput, warmVoice } from "@/lib/speech";
import { transcribe as transcribeAudio } from "@/lib/dictation";
import { startUtteranceRecorder } from "@/lib/utterance-recorder";
import { createVoiceLoop } from "@/lib/voice-loop";
import { setVoiceLevel } from "@/lib/voice-meter";
import {
  checkStop,
  checkWake,
  choiceFrom,
  holdFor,
  readStopSetting,
  readWakeChoice,
  wakeChime,
  wakeWanted,
  writeStopSetting,
  writeWakeChoice,
} from "@/lib/wake-word";
import { bringForward } from "@/lib/outside";
import { outputContext } from "@/lib/audio-out";
import { AvatarPane } from "@/components/AvatarPane";
import { createAvatarDirector } from "@/lib/avatar-director";
import { avatarCapability, invalidateAvatarModel } from "@/lib/avatar-assets";

import { ago } from "@/lib/when";

// Whether this window has shells to show is fixed when it loads: the bridge
// is there or it is not.
const hasTerminal = terminalAvailable();
// A reply's shell block draws its "To terminal" button only where there is
// a terminal: the block is a string of markup and asks nothing (markdown.js).
if (hasTerminal && typeof document !== "undefined") document.documentElement.dataset.terminal = "on";

export function App() {
  const [status, setStatus] = useState({
    phase: "starting",
    message: "Starting up…",
  });
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [capabilities, setCapabilities] = useState({});
  // The one local model worth escalating to on this machine, or null --
  // computed server-side from the catalogue, bandwidth and current model.
  const [upgrade, setUpgrade] = useState(null);
  // Files attached since startup. capabilities.files is fetched once, so
  // without this a file pasted a moment ago is not recognised as a file --
  // by the composer's chips or by the thread's previews.
  const [sessionFiles, setSessionFiles] = useState([]);
  // Off by default, deliberately. An assistant that starts talking without
  // being asked is startling in a way a silent one never is.
  const [speakReplies, setSpeakReplies] = useState(false);
  // What a turn reads to decide whether its reply is spoken. A ref beside
  // the state because a wake sets it and sends in the same breath: "Hey
  // Enio, what time is it?" is on its way to the agent before React has
  // drawn the switch as on, and a send that read the state would answer the
  // first thing anyone says to it in silence.
  const speakRepliesRef = useRef(false);
  speakRepliesRef.current = speakReplies;
  // Whether the speaker is busy, from the player itself: read-aloud under a
  // message, spoken replies and the voice loop all go through it, so this is
  // the one truth a stop control can trust.
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => onSpeaking(setSpeaking), []);
  const speakingRef = useRef(false);
  speakingRef.current = speaking;
  // Esc is "stop", and means what saying it means. It used to stop the
  // sentence being read and nothing else: the reply went on arriving, the
  // next sentence was read, and to the person the key had done nothing.
  // The listener stays up for the life of the window and reads refs,
  // because the moment that matters most is before a word has been spoken.
  const stopNowRef = useRef(() => false);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "Escape" || e.repeat || e.defaultPrevented) return;
      // A dialog or a menu that is open is what the key is for, and in the
      // terminal it is a key typed to a program.
      if (e.target?.closest?.(".xterm")) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      stopNowRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Voice conversation mode: the loop object lives in a ref (it is not
  // render state), the pill shows voiceState, and sendRef/streamingRef let
  // the loop call the CURRENT send — a useCallback over messages — without
  // rebuilding the loop every turn.
  const [voiceState, setVoiceState] = useState(null); // null = mode off
  // The microphone is open and sending nothing (utterance-recorder.js).
  const [voiceDead, setVoiceDead] = useState(false);
  const voiceLoopRef = useRef(null);
  // The wake word: say "Hey Enio" and the conversation opens. On means
  // the microphone is open, so it follows an act of the person's: the face
  // shown, or the switch in Settings. The loop then rests "armed" where it
  // would otherwise not exist. wakeLoopRef says which kind of loop is live.
  // What the person chose is three-valued (wake-word.js): always, never,
  // or, with nothing chosen, while the face is shown. wakeOn is derived
  // from it further down, where the face is known.
  const [wakeChoice, setWakeChoice] = useState(() => readWakeChoice());
  const wakeLoopRef = useRef(false);
  // Say "stop" while Enio answers. On unless turned off; read from a ref
  // where a loop is built.
  const [stopByVoice, setStopByVoice] = useState(() => readStopSetting());
  // A message is being dictated: that speech is for the message box.
  const [dictating, setDictating] = useState(false);
  // Read-aloud is forced on for a conversation and put back after it. Kept
  // as a flag so a wake and a sleep can each be told twice without the
  // second one overwriting what the person had chosen.
  const speechForcedRef = useRef(false);
  const sendRef = useRef(null);
  const streamingRef = useRef(false);
  const speakPromiseRef = useRef(Promise.resolve());
  const loopTurnRef = useRef(false);
  const prevSpeakRepliesRef = useRef(false);
  // The face: off, a thumbnail over the thread, or a side panel -- remembered
  // per window, off by default for the reason speech is. Its director turns
  // the events below into commands; both live in refs, never render state,
  // so a token arriving does not re-render a WebGL scene.
  const [avatarMode, setAvatarMode] = useState(() => {
    try {
      return localStorage.getItem("enio.avatar-mode") ?? "off";
    } catch {
      return "off";
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("enio.avatar-mode", avatarMode);
    } catch {
      // A window that cannot remember still works.
    }
  }, [avatarMode]);
  // The face implies the voice: a head that mouths in silence is a mime.
  // Turning the avatar on turns Read replies aloud on and warms the voice;
  // turning it off restores the toggle only if the face was what set it.
  // Keyed on the mode alone, so muting by hand while the face is on holds.
  const speakBeforeAvatarRef = useRef(null);
  useEffect(() => {
    if (avatarMode !== "off") {
      if (!speakReplies) {
        speakBeforeAvatarRef.current = false;
        setSpeakReplies(true);
        warmVoice();
      }
    } else if (speakBeforeAvatarRef.current === false) {
      speakBeforeAvatarRef.current = null;
      setSpeakReplies(false);
    }
  }, [avatarMode]);
  const directorRef = useRef(null);
  if (!directorRef.current) directorRef.current = createAvatarDirector();
  const avatarRef = useRef(null);
  const direct = useCallback((event) => {
    for (const cmd of directorRef.current.handle(event, Date.now())) avatarRef.current?.apply(cmd);
  }, []);

  // Defined early and over refs only, so the conversation-switch callbacks
  // below (stable useCallbacks) can capture their first-render instance and
  // still tear down whatever loop exists at call time. A no-op when the
  // mode is off — it must not clobber speakReplies then.
  const forceSpeech = () => {
    if (speechForcedRef.current) return;
    speechForcedRef.current = true;
    prevSpeakRepliesRef.current = speakRepliesRef.current;
    speakRepliesRef.current = true;
    setSpeakReplies(true);
    warmVoice(); // Kokoro's cold load is ~4.5s; pay it now, not mid-reply
    primeSpeech(15000);
  };
  const releaseSpeech = () => {
    if (!speechForcedRef.current) return;
    speechForcedRef.current = false;
    setSpeakReplies(prevSpeakRepliesRef.current);
  };
  /** Close the microphone: the loop is gone, wake word or not. */
  const stopVoice = () => {
    if (!voiceLoopRef.current) return;
    voiceLoopRef.current.stop();
    voiceLoopRef.current = null;
    wakeLoopRef.current = false;
    setVoiceState(null);
    setVoiceDead(false);
    setVoiceLevel(0);
    releaseSpeech();
  };
  /** End the conversation. With the wake word on that is back to waiting
   *  for it, with the microphone still open because the person's setting
   *  says so; without, the microphone closes. */
  const teardownVoice = () => {
    if (!voiceLoopRef.current) return;
    if (wakeLoopRef.current) voiceLoopRef.current.sleep();
    else stopVoice();
  };
  const teardownVoiceRef = useRef(teardownVoice);
  teardownVoiceRef.current = teardownVoice;
  // Which stored conversation this thread is. Minted before the first message
  // rather than at send: attachments are filed under it, and they happen while
  // the message is still being written. An id with no messages behind it costs
  // one row and never appears in the list.
  const [conversationId, setConversationId] = useState(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  // The active project, as the server reports it. Null when nothing is open —
  // which is also every fresh boot, since activation is process memory there.
  const [project, setProject] = useState(null);
  // Standing attachments scoped to the open conversation — loaded whenever
  // the conversation changes, so restore and history switches carry them.
  const [convAttachments, setConvAttachments] = useState([]);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  // Where Connections opens: a tab (list, mcp, models), the cloud side of
  // AI Models, the MCP form, or straight into connecting an account when
  // chat asked for that. The dialog holds the table (`LANDS`).
  const [connectionsView, setConnectionsView] = useState("list");
  // The local model a suggestion under a reply was about, marked in the
  // list of local models while Connections is open for it.
  const [modelHighlight, setModelHighlight] = useState(null);
  // Enio's own setup, split from what the user connects: see SettingsDialog.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsView, setSettingsView] = useState("list");
  // Connected Google accounts, fetched when the backend is ready and again
  // when the Connections dialog closes, for the first-run opening below.
  const refreshAccounts = useCallback(async () => {
    try {
      const next = await listGoogleAccounts();
      // First run: nothing connected yet. Open the Accounts section once, so
      // the agent-versus-yours question is asked before the first "check my
      // email" reads the wrong inbox. Once — a door that reopens every launch
      // is an advert.
      if ((next.accounts ?? []).length === 0 && !localStorage.getItem("enio.accounts-intro-shown")) {
        localStorage.setItem("enio.accounts-intro-shown", "1");
        setConnectionsOpen(true);
      }
    } catch {
      /* The status bar already reports an unreachable agent. */
    }
  }, []);
  // Meeting capture: server-owned state, poll-shaped like the model
  // download (a meeting outlives any one request). The recorder handle
  // lives in a ref because it is imperative machinery, not render state.
  const [meeting, setMeeting] = useState(null);
  const meetingHandledRef = useRef(null);
  // What a press on the record button does, and the recorder behind it
  // (lib/meeting-control.js). Made once: it is what remembers that a start
  // is still landing when the next press comes.
  const meetingControlRef = useRef(null);
  // The pinned canvas: a file the agent wrote (or the user opened) shown
  // beside the thread. Renderer-session state, like widgets -- a restored
  // conversation does not reopen it. rev bumps when the agent rewrites the
  // pinned path, so the panel knows to reload.
  const [canvas, setCanvas] = useState(null); // {path, openedBy, rev}
  // A file a reply made, opened beside the conversation. The canvas reads
  // and saves through the computer's own bridge, so with none (the phone
  // app) a file's name in a reply is a name and not a door to an empty panel.
  const openArtifact = window.maple ? (path) => setCanvas({ path, openedBy: "user", rev: 1 }) : undefined;
  // One of the person's own apps, entered: its window takes the left of
  // the screen and the conversation becomes its column. Entering is a
  // person's act, like opening a project, and like the canvas it is this
  // session's state: a relaunch lands outside.
  const [appOpen, setAppOpen] = useState(null); // {id, view?, row?, nonce}
  const [appsOpen, setAppsOpen] = useState(false);
  // The row open in the app's window, sent with each message from inside it.
  const appRowRef = useRef(null);
  const onAppRow = useCallback((row) => {
    appRowRef.current = row;
  }, []);
  // In a window too narrow for the app and the conversation side by side
  // (lib/narrow.js) they are tabs, with the open row as a third. Which is
  // in front is kept whatever the width, so widening and narrowing again
  // lands where the person was; the other two stay mounted behind it.
  const narrow = useNarrow();
  const [appPane, setAppPane] = useState("list"); // "list" | "row" | "chat"
  const [appRowTab, setAppRowTab] = useState(null); // the open row's name
  // The app saying a row opened or closed. A row closing behind the
  // conversation does not pull the person out of it.
  const onAppPane = useCallback((pane) => setAppPane((now) => (pane === "list" && now === "chat" ? now : pane)), []);
  // The conversation put away beside the app (lib/app-chat.js). This is
  // what holds for the app that is open; what is remembered for the next
  // time is written only by the person's own press.
  const [chatShut, setChatShut] = useState(false);
  // The canvas's own save, while it holds typing that is not on disk.
  const canvasSave = useRef(null);
  const enterApp = useCallback(async (id, view = null, row = null, fromChat = false) => {
    if (!id) return;
    // The canvas is put away while an app has the window, and a panel put
    // away forgets what was typed into it. So what was typed is saved
    // first, as it is before a copy is made of the file. A save that is
    // refused keeps the person where they are, looking at why.
    if (canvasSave.current && (await canvasSave.current()) === false) return;
    appRowRef.current = null;
    setAppPane("list");
    // Asked for in the conversation ("open contacts", a card's button), the
    // app opens beside it whatever was left last time: the conversation
    // going away under the sentence that was just typed into it reads as
    // the window breaking. What is remembered is not touched.
    setChatShut(fromChat ? false : chatClosedFor(id));
    setAppOpen({ id, view, row, nonce: Date.now() });
  }, []);
  const [attachError, setAttachError] = useState("");
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [pipelinesOpen, setPipelinesOpen] = useState(false);
  // Train my model, and the task it opens with when a reply's Teach panel
  // sent the request there.
  const [trainOpen, setTrainOpen] = useState(false);
  const [trainTask, setTrainTask] = useState("");
  // A lesson to open Train my model on, to be made one that comes with
  // Enio: the maintainer's press on the card that saved it.
  const [trainShip, setTrainShip] = useState("");
  // A lesson to open Train my model on, to check it on similar requests.
  const [trainWiden, setTrainWiden] = useState("");
  // A draft plan a reply offered, on its way to the Automations canvas. The
  // nonce makes the same card openable twice: without it the second click
  // hands over an identical object and nothing reloads.
  const [flowDraft, setFlowDraft] = useState(null);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const [agentsOpen, setAgentsOpen] = useState(false);
  // How many processes an agent has left running. Polled, because they start
  // and die outside any stream -- a turn can leave a web server behind and
  // the window would otherwise never learn of it.
  const [running, setRunning] = useState(0);
  // A file opened from the thread. The arrows walk that message's attachments,
  // because those are the ones the question was about.
  const [viewing, setViewing] = useState(null);
  // How full the model's window is, reported by the server after folding.
  const [context, setContext] = useState(null);

  // Saved scripts are AppleScript, so that tab is unfillable off a Mac. Read
  // from the user agent rather than an endpoint because it gates a surface
  // that should not flicker into existence a second after the window opens.
  const isMac = navigator.userAgent.includes("Mac");

  const abortRef = useRef(null);
  const composerRef = useRef(null);
  const scrollRef = useRef(null);
  // Whether the thread should follow new content. A ref rather than state
  // because scroll events fire continuously while tokens stream, and the
  // auto-scroll effect only needs to *read* it -- making it state would
  // re-render the whole thread on every wheel tick.
  const followRef = useRef(true);
  const [showJump, setShowJump] = useState(false);

  // Status arrives two ways: pushed as it changes, and pulled once on mount.
  // The pull matters because the main process may finish starting the backends
  // before this window has loaded, and those pushes would be lost.
  useEffect(() => {
    // No main process to say (the phone app, a browser): the page asks the
    // Enio it was paired with whether it is there.
    if (!window.maple) return watchAgent(setStatus);
    const unsubscribe = window.maple.onStatus(setStatus);
    window.maple.getStatus().then((s) => s && setStatus(s));
    return unsubscribe;
  }, []);

  // Follow the answer as it streams -- but only while the user is at the
  // bottom. This used to set scrollTop unconditionally on every message
  // change, and setMessages runs per streamed token, so scrolling up during a
  // reply was undone within milliseconds: the thread could not be read while
  // it was being written.
  useEffect(() => {
    if (!followRef.current) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  // Near the bottom counts as at the bottom. An exact test never matches
  // during streaming, because content is being appended between the scroll
  // and the check, and fractional device pixels mean the numbers rarely land
  // equal even at rest.
  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    followRef.current = atBottom;
    // React bails out when the value is unchanged, so this costs a render
    // only when crossing the threshold rather than on every tick.
    setShowJump(!atBottom);
  }, []);

  const jumpToLatest = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    followRef.current = true;
    setShowJump(false);
  }, []);

  // The Automations editor has a window of its own in the app
  // (desktop/main.js). Served to a plain browser there is no second
  // window to open, and it is the dialog it was.
  const openAutomations = useCallback((draft = null) => {
    if (window.maple?.openAutomations) {
      window.maple.openAutomations(draft);
      return;
    }
    setFlowDraft(draft);
    setPipelinesOpen(true);
  }, []);
  // What the editor's window hands back is for a card in this one.
  useEffect(
    () => window.maple?.onAutomationsToChat?.((name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }))),
    [],
  );
  useEffect(() => {
    const onFlow = (e) => {
      const d = e.detail;
      if (!Array.isArray(d?.nodes) || d.nodes.length === 0) return;
      openAutomations({
        id: d.id ?? null,
        request: d.request ?? "",
        nodes: d.nodes,
        edges: d.edges ?? [],
        runId: d.runId ?? null,
        nonce: Date.now(),
      });
    };
    // A computer plan's card asking to be changed: its steps go to the
    // same editor, laid out as steps (PipelinesDialog, planEdit).
    const onPlan = (e) => {
      const d = e.detail;
      if (!d?.id || !Array.isArray(d.steps) || d.steps.length === 0) return;
      openAutomations({
        plan: { id: d.id, summary: d.summary ?? "", request: d.request ?? "" },
        steps: d.steps,
        nonce: Date.now(),
      });
    };
    window.addEventListener("enio:open-flow", onFlow);
    window.addEventListener("enio:open-plan", onPlan);
    return () => {
      window.removeEventListener("enio:open-flow", onFlow);
      window.removeEventListener("enio:open-plan", onPlan);
    };
  }, []);

  // What a plan's run did, arriving as a reply in the thread it was run
  // from. Held back while a turn is streaming: that loop redraws the thread
  // from its own copy of the history on every token and would wipe a
  // message appended under it. The server has already stored the reply, so
  // a conversation that was left meanwhile simply shows it when reopened.
  const conversationIdRef = useRef(null);
  conversationIdRef.current = conversationId;
  // Stepped the moment the thread is swapped for another (New chat, a
  // conversation picked from the history). A reply still being written
  // belongs to the thread it was asked in: it went on writing itself, and
  // the whole thread before it, into the conversation just opened. The
  // turn is not stopped for it. It is stored where it was asked and is
  // there when that conversation is opened again.
  const threadEpoch = useRef(0);
  const heldOutcomes = useRef([]);
  const appendOutcome = useCallback((d) => {
    if (d.sessionId !== conversationIdRef.current) return;
    setMessages((prior) => [
      ...prior,
      { role: "assistant", content: d.reply, tools: [], artifacts: d.artifacts ?? [], agent: null, widgets: d.widgets ?? [] },
    ]);
  }, []);
  useEffect(() => {
    const onOutcome = (e) => {
      const d = e.detail;
      if (!d?.reply) return;
      if (streamingRef.current) heldOutcomes.current.push(d);
      else appendOutcome(d);
    };
    window.addEventListener("enio:flow-outcome", onOutcome);
    return () => window.removeEventListener("enio:flow-outcome", onOutcome);
  }, [appendOutcome]);
  useEffect(() => {
    if (streaming || heldOutcomes.current.length === 0) return;
    const held = heldOutcomes.current;
    heldOutcomes.current = [];
    held.forEach(appendOutcome);
  }, [streaming, appendOutcome]);

  // "Try again" on a plan card: the request the plan was written for,
  // asked again as an ordinary message. In the open on purpose -- the
  // thread shows it was asked twice, and the new plan arrives the way any
  // plan does. Held while a reply is streaming; dropped only if the
  // conversation changed, where asking again is one line.
  const heldResend = useRef(null);
  useEffect(() => {
    const onResend = (e) => {
      const d = e.detail;
      if (!d?.text) return;
      if (d.sessionId && d.sessionId !== conversationIdRef.current) return;
      // While a reply is streaming the request waits for it to end: the
      // plan was already set aside, and dropping the request here left a
      // card saying it had been asked again when nothing was.
      if (streamingRef.current) heldResend.current = d;
      else sendRef.current?.(d.text);
    };
    window.addEventListener("enio:resend", onResend);
    return () => window.removeEventListener("enio:resend", onResend);
  }, []);
  useEffect(() => {
    const d = heldResend.current;
    if (streaming || !d) return;
    heldResend.current = null;
    if (!d.sessionId || d.sessionId === conversationIdRef.current) sendRef.current?.(d.text);
  }, [streaming]);

  const backendReady = status.phase === "ready";
  // Whether Enio has come up at all since this window opened. Until it has,
  // the buttons of the top bar and the message box are not drawn: each one
  // opened a panel that asked an agent that was not there yet, and what came
  // back was an empty list or an error over the starting screen. Not
  // `backendReady` itself: an agent that misses two probes mid-session is
  // reported gone for a moment, and the bars must not blink out from under
  // a hand for that.
  const [cameUp, setCameUp] = useState(false);
  if (backendReady && !cameUp) setCameUp(true);
  const loaded = backendReady || cameUp;
  // Open a part of the app by its closed name: the harness asks for it over
  // the stream ("open accounts" in chat), and a reply's enio://panel link asks
  // for it again later. Unknown names do nothing — a newer agent must not
  // break an older window.
  const openPanel = useCallback((panel, view) => {
    const open = {
      accounts: () => { setConnectionsView(view === "add" ? "add-account" : "list"); setConnectionsOpen(true); },
      // A view this window does not know is the dialog as it opens.
      connections: () => { setConnectionsView(["cloud", "mcp", "add", "models"].includes(view) ? view : "list"); setConnectionsOpen(true); },
      settings: () => { setSettingsView(view === "add" ? "add-account" : "list"); setSettingsOpen(true); },
      // The models were a dialog of the model menu's; they are a tab here.
      models: () => { setConnectionsView("models"); setConnectionsOpen(true); },
      memory: () => setMemoryOpen(true),
      agents: () => setAgentsOpen(true),
      skills: () => setSkillsOpen(true),
      automations: () => openAutomations(),
      train: () => setTrainOpen(true),
      projects: () => setProjectsOpen(true),
      notes: () => setNotesOpen(true),
      history: () => setHistoryOpen(true),
      files: () => setFilesOpen(true),
      avatar: () => setAvatarMode((m) => (m === "off" ? "pip" : m)),
      // "open contacts" in chat, or the link in that reply: the view is the
      // app's id. With none, the list of apps.
      app: () => (view ? enterApp(view, null, null, true) : setAppsOpen(true)),
      apps: () => setAppsOpen(true),
    }[panel];
    open?.();
  }, [enterApp]);
  // A card in the thread asking for its app: "Open Contacts" under a saved
  // form, or a row of a table that was shown.
  useEffect(() => {
    const onApp = (e) => {
      const d = e.detail;
      if (d?.app) enterApp(d.app, d.view ?? null, d.row?.id ? d.row : null, true);
    };
    window.addEventListener("enio:open-app", onApp);
    return () => window.removeEventListener("enio:open-app", onApp);
  }, [enterApp]);
  useEffect(() => {
    if (backendReady) refreshAccounts();
  }, [backendReady, refreshAccounts]);
  // The hand-off button under a reply asks for the place a cloud model's
  // key is saved: it sits deep in a message and has no way to open a panel.
  // "Show how in Train my model", under a reply the Teach panel read.
  useEffect(() => {
    const onTrain = (e) => {
      setTrainTask(String(e.detail?.task ?? "").replace(/\s+/g, " ").trim().slice(0, 300));
      setTrainShip(/^mine-\d+$/.test(String(e.detail?.ship ?? "")) ? e.detail.ship : "");
      setTrainWiden(/^mine-\d+$/.test(String(e.detail?.widen ?? "")) ? e.detail.widen : "");
      setTrainOpen(true);
    };
    window.addEventListener("enio:train", onTrain);
    return () => window.removeEventListener("enio:train", onTrain);
  }, []);
  useEffect(() => {
    const onCloud = () => openPanel("connections", "cloud");
    window.addEventListener("enio:open-cloud-models", onCloud);
    return () => window.removeEventListener("enio:open-cloud-models", onCloud);
  }, [openPanel]);
  // "Other local models…" in the model menu, and the bigger model offered
  // under a reply, which names the one it meant. The menu listened for this
  // while the list was its own dialog.
  useEffect(() => {
    const onBrowse = (e) => {
      setModelHighlight(e.detail?.highlight ?? null);
      openPanel("models");
    };
    window.addEventListener("enio:browse-models", onBrowse);
    return () => window.removeEventListener("enio:browse-models", onBrowse);
  }, [openPanel]);

  // Polled, not pushed: a background command starts and dies outside the turn
  // stream, and the count is what puts it in front of the user at all. Cheap
  // (an in-memory list) and slow enough not to matter; the dialog polls faster
  // while it is open.
  useEffect(() => {
    if (!backendReady) return;
    let alive = true;
    const tick = () =>
      listCommands()
        .then((list) => alive && setRunning(list.length))
        .catch(() => {});
    tick();
    const timer = setInterval(tick, 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [backendReady]);


  // Fetched once the agent endpoint is up rather than on mount: before that the
  // token file may not exist yet, and a 401 here would leave the menus empty
  // for the rest of the session with nothing to retry it.
  useEffect(() => {
    if (backendReady) fetchCapabilities().then(setCapabilities);
  }, [backendReady]);

  // Re-read after a model switch: the recommendation is relative to what is
  // running, and yesterday's upgrade is today's current model.
  useEffect(() => {
    if (!backendReady) return undefined;
    let live = true;
    const read = () =>
      currentModel()
        .then((m) => {
          if (live) setUpgrade(m.upgrade ?? null);
        })
        .catch(() => {});
    read();
    window.addEventListener("enio:model-switched", read);
    return () => {
      live = false;
      window.removeEventListener("enio:model-switched", read);
    };
  }, [backendReady]);

  // Mirror the open project's roots into the main process, which owns the
  // file affordances (thumbnails, preview, Save as…, Reveal) and otherwise
  // resolves everything against the workspace alone.
  //
  // Capabilities are refetched with it: the file listing *is* project-scoped
  // (its attached folders appear under their aliases), so opening or closing
  // a project without this left the attach menu offering the previous
  // project's files — or none of the new one's.
  useEffect(() => {
    // Project roots first: the main process resolves previews first-match,
    // and the server gives the project the same precedence.
    window.maple?.setProjectRoots?.(
      [...(project?.attachments ?? []), ...convAttachments],
      project?.outDir ?? null,
    );
    if (backendReady) fetchCapabilities().then(setCapabilities);
  }, [project, convAttachments, backendReady]);

  useEffect(() => {
    setAttachError("");
    if (!backendReady || !conversationId) {
      setConvAttachments([]);
      return;
    }
    conversationAttachments(conversationId)
      .then(setConvAttachments)
      .catch(() => setConvAttachments([]));
  }, [conversationId, backendReady]);

  /** Start/stop are USER acts -- the whole meeting pipeline is harness-owned
   *  from here on, which is what makes a model fabricating "I stopped the
   *  recording, here is the summary" structurally impossible. */
  if (!meetingControlRef.current) {
    meetingControlRef.current = createMeetingControl({
      api: { start: startMeetingApi, stop: stopMeetingApi, cancel: cancelMeeting, state: fetchMeetingState, sendSegment },
      startRecorder: startMeetingRecorder,
      onState: setMeeting,
      onError: setAttachError,
    });
  }
  const toggleMeeting = useCallback(() => meetingControlRef.current.press(), []);

  // Poll while anything is in flight; on done, open the file in the canvas
  // exactly once (re-polls of a finished state must not re-open it).
  useEffect(() => {
    if (!meeting || ["done", "failed", "cancelled"].includes(meeting.status)) return;
    const timer = setInterval(async () => {
      // A request that failed says nothing. "No meeting" is an answer, and
      // one the control has to hear: it is what an agent that was restarted
      // says, and the microphone must not stay open for a meeting nobody
      // holds.
      const control = meetingControlRef.current;
      const asOf = control.moves();
      let state;
      try {
        state = await fetchMeetingState();
      } catch {
        return;
      }
      control.sync(state, asOf);
      if (!state) return;
      if (state.status === "done" && state.file && meetingHandledRef.current !== state.id) {
        meetingHandledRef.current = state.id;
        setSessionFiles((prev) => [...new Set([...prev, state.file])]);
        setCanvas({ path: state.file, openedBy: "agent", rev: 1 });
      }
      if (state.status === "failed" && meetingHandledRef.current !== state.id) {
        meetingHandledRef.current = state.id;
        setAttachError(`Meeting capture failed: ${state.error ?? "unknown error"}`);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [meeting]);

  /** The attach menu's standing scope: the open project when there is one,
   *  else this conversation. Failures surface verbatim — the server's
   *  refusal prose (caps, unattachable roots) is the explanation. */
  const attachStanding = useCallback(async () => {
    setAttachError("");
    const title = project
      ? "Attach files or folders to this project"
      : "Attach files or folders to this conversation";
    const paths = (await window.maple?.pickProjectPaths?.(title)) ?? [];
    if (paths.length === 0) return;
    // Resolved once, before the loop: creating the conversation triggers the
    // per-conversation effect, whose fetch races any optimistic append -- so
    // the list is re-fetched once at the end instead of appended mid-flight.
    let convId = conversationId;
    if (!project && !convId) {
      convId = await createConversation().catch(() => null);
      if (!convId) return;
      setConversationId(convId);
    }
    for (const p of paths) {
      try {
        if (project) await attachToProject(project.id, p, "");
        else await attachToConversation(convId, p, "");
      } catch (err) {
        setAttachError(String(err?.message ?? err));
      }
    }
    if (project) {
      const state = await projectState().catch(() => null);
      if (state?.project) setProject(state.project);
    } else {
      setConvAttachments(await conversationAttachments(convId).catch(() => []));
    }
  }, [project, conversationId]);

  // A stored transcript, plus any approval still waiting on this conversation.
  // The plan card only ever travelled over the live stream, so without asking
  // the server for pending plans a restart would orphan them: still in the
  // database, no surface left to approve or decline from. Re-derived on every
  // restore — once decided, the card simply stops coming back.
  const restoreThread = useCallback(async (convId) => {
    const transcript = await conversationMessages(convId);
    // Marked so the thread can draw a line under them. A restored transcript
    // is pixel-identical to a live reply, and three separate times now a
    // resumed conversation whose tail happened to be a stalled-looking answer
    // was read as the model failing to respond -- the fix is for history to
    // say it is history.
    const msgs = transcript.map((m) => ({
      role: m.role,
      content: m.content,
      // Rebuilt server-side from the trace, so a resumed reply keeps the
      // badges and the pages it read rather than arriving as bare text.
      tools: m.tools ?? [],
      calls: m.calls ?? [],
      agent: m.agent ?? null,
      app: m.app ?? null,
      cloud: m.cloud ?? null,
      sources: m.sources ?? [],
      artifacts: m.artifacts ?? [],
      // Provenance and the face's label, as the server restored them. The
      // basis chip used to vanish on reopen for want of this line.
      basis: m.basis ?? null,
      asides: Array.isArray(m.asides) ? m.asides : [],
      mood: m.mood ?? null,
      // The plan a reply offered, so its card is still a way in.
      widgets: Array.isArray(m.flow?.nodes) ? [{ type: "flow", ...m.flow }] : [],
      restored: true,
    }));
    const lastTs = transcript.length > 0 ? transcript[transcript.length - 1].ts : null;
    if (lastTs) msgs[msgs.length - 1].restoredAt = lastTs;
    try {
      const waiting = (await pendingPlans()).filter((p) => p.sessionId === convId);
      if (waiting.length > 0) {
        msgs.push({
          role: "assistant",
          content:
            waiting.length === 1
              ? "This is still waiting for your approval."
              : "These are still waiting for your approval.",
          widgets: waiting.map((p) => ({
            type: "plan",
            id: p.id,
            summary: p.summary,
            steps: p.steps,
            request: p.request ?? null,
            source: p.source ?? null,
            doubts: p.doubts ?? [],
          })),
        });
      }
    } catch {
      /* The thread is still usable without the cards. */
    }
    // The same for a message Enio wrote and nobody has sent: its card is
    // the only place it can be sent from in this window.
    try {
      const drafts = await pendingDrafts(convId);
      if (drafts.length > 0) {
        msgs.push({
          role: "assistant",
          content:
            drafts.length === 1
              ? "This message is still waiting for you to send it."
              : "These messages are still waiting for you to send them.",
          widgets: drafts.map((d) => ({ type: "mail", ...d })),
        });
      }
    } catch {
      /* As above. */
    }
    // And for a form an agent filled in that nobody has saved: the row is
    // written only from its card.
    try {
      const forms = await pendingForms(convId);
      if (forms.length > 0) {
        msgs.push({
          role: "assistant",
          content: forms.length === 1 ? "This is filled in and not saved yet." : "These are filled in and not saved yet.",
          widgets: forms,
        });
      }
    } catch {
      /* As above. */
    }
    // An alarm set in this conversation that has not rung yet: its card
    // went with the live stream, and it is the way to cancel it from here.
    try {
      const set = (await liveAlarms(convId)).alarms ?? [];
      if (set.length > 0) {
        msgs.push({
          role: "assistant",
          content: set.length === 1 ? "This is still set." : "These are still set.",
          widgets: set.map((a) => ({ type: "alarm", ...a })),
        });
      }
    } catch {
      /* As above. */
    }
    return msgs;
  }, []);

  // Resume the last conversation once the backend is up. The thread you were
  // in comes back as you left it — that is the literal meaning of persisting
  // across restarts. A failure here degrades to an empty chat, never an error.
  useEffect(() => {
    if (!backendReady || conversationId) return;
    (async () => {
      try {
        // Restore the project the user last chose to have OPEN — not one
        // inferred from the newest conversation's tag. Inferring it meant
        // closing a project never survived a relaunch, and every new chat
        // afterwards silently inherited a project nobody had opened.
        const state = await projectState().catch(() => ({}));
        let active = state.project ?? null;
        if (!active && state.lastOpenedId) {
          active = await openProjectApi(state.lastOpenedId)
            .then(() => currentProject())
            .catch(() => null);
        }
        setProject(active);
        if (active?.latestConversation) {
          const msgs = await restoreThread(active.latestConversation);
          setConversationId(active.latestConversation);
          setMessages(msgs);
          return;
        }
        const all = await listConversations();
        if (all.length === 0) {
          // Nothing to resume, but attaching still needs somewhere to file
          // things — so the thread gets its id now rather than on send.
          setConversationId(await createConversation().catch(() => null));
          return;
        }
        // Nothing open, so the newest conversation comes back — unless it
        // belongs to a project. lastOpenedId being null while the newest
        // conversation is owned means the user *left* that project, and a
        // conversation opens only with its scope, so the faithful restore is
        // a fresh chat outside it. Its project's conversations are one
        // history click away, and that click reopens the scope too.
        const latest = all[0];
        if (latest.projectId) {
          setConversationId(await createConversation().catch(() => null));
          return;
        }
        const msgs = await restoreThread(latest.id);
        setConversationId(latest.id);
        setMessages(msgs);
      } catch {
        /* Fresh chat is the fallback for every failure mode here. */
      }
    })();
    // Deliberately re-runs only when the backend comes up, not on every
    // dependency the body reads — this is boot restore, not a live sync.
  }, [backendReady]);

  // A conversation belongs to the project it was started under, so opening
  // one aligns the scope to match: its project opens, or the scope closes for
  // an unowned one. The history row wears the project's name, which is what
  // makes the click informed — there is no "resume the transcript but not the
  // scope" state, because a conversation half in its project answered with
  // the wrong files and nothing visibly wrong.
  const openConversation = useCallback(async (conv) => {
    threadEpoch.current += 1;
    // Picked from the history with the conversation put away beside an app:
    // it is shown, or the press did nothing anyone could see.
    setChatShut(false);
    stopSpeaking();
    direct({ type: "reset" });
    teardownVoiceRef.current();
    followRef.current = true;
    setShowJump(false);
    setCanvas(null);
    if (conv.projectId && conv.projectId !== project?.id) {
      // A deleted project degrades to a scopeless transcript, never an error.
      await openProjectApi(conv.projectId).catch(() => {});
      setProject(await currentProject().catch(() => null));
    } else if (!conv.projectId && project) {
      await closeProjectApi().catch(() => {});
      setProject(null);
    }
    const msgs = await restoreThread(conv.id).catch(() => []);
    setConversationId(conv.id);
    setMessages(msgs);
  }, [restoreThread, project]);

  // After opening a project: land in its latest conversation, or a fresh one
  // that the server will tag with it.
  const projectOpened = useCallback(async () => {
    const active = await currentProject().catch(() => null);
    setProject(active);
    setProjectsOpen(false);
    if (active?.latestConversation) {
      stopSpeaking();
      direct({ type: "reset" });
    teardownVoiceRef.current();
      const msgs = await restoreThread(active.latestConversation).catch(() => []);
      setConversationId(active.latestConversation);
      setMessages(msgs);
    } else {
      setCanvas(null);
      setMessages([]);
      setContext(null);
      setConversationId(await createConversation().catch(() => null));
    }
  }, [restoreThread]);

  // A fresh conversation inside a project, from the dialog's "Start a
  // conversation" — open (idempotent when already open), then a new tagged
  // chat rather than the resume projectOpened would do.
  const startProjectChat = useCallback(async (projectId) => {
    try {
      await openProjectApi(projectId);
      setProject(await currentProject().catch(() => null));
    } catch {
      return; // could not open: the dialog shows the error state
    }
    setProjectsOpen(false);
    stopSpeaking();
    direct({ type: "reset" });
    teardownVoiceRef.current();
    followRef.current = true;
    setShowJump(false);
    setCanvas(null);
    setMessages([]);
    setContext(null);
    setConversationId(await createConversation().catch(() => null));
  }, []);

  const newChat = useCallback(async () => {
    threadEpoch.current += 1;
    setChatShut(false);
    stopSpeaking();
    direct({ type: "reset" });
    teardownVoiceRef.current();
    followRef.current = true;
    setShowJump(false);
    setCanvas(null);
    setMessages([]);
    setContext(null);
    // Created eagerly so the first turn already has an id to log under. An
    // abandoned empty session never shows in the list — it has no messages.
    setConversationId(await createConversation().catch(() => null));
  }, []);

  // A practice conversation from Train my model. One with a reply in it is
  // opened like any other; one nothing has been sent in yet is a fresh
  // thread under the id the agent recorded as an exercise, with the task in
  // the message box for the person to send. Nothing is sent from here.
  const openPractice = useCallback(async (id, task) => {
    setTrainOpen(false);
    const conv = (await listConversations().catch(() => [])).find((c) => c.id === id);
    if (conv) {
      await openConversation(conv);
      return;
    }
    threadEpoch.current += 1;
    setChatShut(false);
    stopSpeaking();
    direct({ type: "reset" });
    teardownVoiceRef.current();
    followRef.current = true;
    setShowJump(false);
    setCanvas(null);
    setMessages([]);
    setContext(null);
    setConversationId(id);
    setInput(task);
  }, [openConversation]);

  // Messages sent while a reply is being written (lib/message-queue.js).
  const [queue, toQueue] = useReducer(queueReducer, EMPTY_QUEUE);
  // Set the moment a turn starts and not a render later: two things send
  // when a reply ends (a held "Try again", the next waiting message), each
  // from an effect of the same commit, and `streaming` reads false in both.
  const turnRunning = useRef(false);

  // `seen` is the camera's picture for this message (lib/camera.js), given
  // by the two places a person's own message comes from: the message box
  // and the voice conversation. A card's button sends none.
  const send = useCallback(
    async (text, { seen = null } = {}) => {
      let trimmed = text.trim();
      if (!trimmed || streaming || turnRunning.current || !backendReady) return;
      turnRunning.current = true;

      // Canvas steering, in the open: one visible word. The server resolves
      // @canvas to the pinned file and, unless the message names an agent
      // explicitly, to the agent that can edit it -- so the bubble reads
      // "make it shorter @canvas" rather than a path and an agent name, and
      // a path no mention grammar could express (spaces) still works.
      // Idempotent: send() rewrites from the raw input each time.
      if (canvas && !/(^|\s)@canvas(\s|$)/i.test(trimmed)) {
        trimmed = `${trimmed} @canvas`;
      }

      // Only what was sent from the composer clears it: a card's button
      // (Try again, the answer to a question) sends its own text, and took
      // a half-typed message with it.
      setInput((typed) => (typed.trim() === text.trim() ? "" : typed));
      // Sending re-follows: whatever you were reading, you want to see your
      // own message land and the answer that follows it.
      followRef.current = true;
      setShowJump(false);
      // Recorded on the message so the thread can show what was attached
      // after the composer has been cleared.
      const files = attachedFiles(trimmed, [
        ...(capabilities.files ?? []),
        ...(capabilities.attachments ?? []),
        ...sessionFiles,
      ]);
      const history = [...messages, { role: "user", content: trimmed, files, ...(seen ? { seen } : {}) }];
      setMessages([...history, { role: "assistant", content: "", tools: [] }]);
      setStreaming(true);
      direct({ type: "turn-start" });

      // First message of a fresh boot with nothing to resume: create the
      // conversation now so this turn is stored from the start.
      let convId = conversationId;
      if (!convId) {
        convId = await createConversation().catch(() => null);
        setConversationId(convId);
      }

      const controller = new AbortController();
      abortRef.current = controller;
      // Only into the thread this was asked in (threadEpoch, above).
      const epoch = threadEpoch.current;
      const show = (next) => {
        const now = conversationIdRef.current;
        if (threadEpoch.current === epoch && (!now || !convId || now === convId)) setMessages(next);
      };

      let assistant = "";
      const tools = [];
      const widgets = [];
      const artifacts = [];
      let agent = null;
      // The app the turn was in, when it was in one: what the reply is
      // labelled with in place of the agent.
      let inApp = null;
      // The cloud model that answered, when one did: the reply says so.
      let cloudBy = null;
      let thinking = 0;
      // Text streamed but not yet handed to the voice.
      let unspoken = "";
      // Whether anything of this reply has been handed to the voice yet:
      // only the very first thing said may be cut at a clause.
      let spoke = false;
      // A reply that will be read aloud is coming. The output takes a
      // moment to wake, and the model takes longer than that to answer.
      if (speakRepliesRef.current) primeSpeech(15000);
      const notices = [];
      // The model's own closing notes, taken off the reply by the agent.
      let asides = [];
      let withdrawn = null;
      let basis = null;
      // The harness's label for the reply's mood; the face wears it.
      let mood = null;
      let announced = false;
      let failed = false;
      // Pages the tools read, in the order they were read. Deduped at render
      // time rather than here, so the search hit that carried a snippet is the
      // one kept when the same page is later fetched in full.
      const sources = [];
      // What each finished call was, so the badges can be opened and read.
      const calls = [];
      const startedAt = Date.now();

      try {
        for await (const event of streamTurn(
          history.map(({ role, content }) => ({ role, content })),
          controller.signal,
          convId,
          canvas?.path ?? null,
          appOpen ? { id: appOpen.id, row: appRowRef.current } : null,
          seen,
        )) {
          if (event.type === "tool") {
            tools.push(event.name);
            direct({ type: "tool-start", name: event.name });
          } else if (event.type === "route") {
            agent = event.route;
            direct({ type: "route", agent: event.route });
          } else if (event.type === "app") {
            inApp = event.app;
          } else if (event.type === "cloud") {
            cloudBy = event.by;
          } else if (event.type === "artifact") {
            for (const item of event.items ?? []) {
              if (!item.path) continue;
              // The chip under the reply: click-to-open for whatever the
              // turn created, document or not.
              if (!artifacts.some((a) => a.path === item.path)) {
                artifacts.push({ type: item.type, path: item.path });
              }
              if (item.type !== "document") continue;
              // Chips + mention resolution for anything the turn wrote,
              // whether or not it opens.
              setSessionFiles((prev) => [...new Set([...prev, item.path])]);
              // Auto-open is documents-only: code files written during
              // project work must not pop panels mid-flow. And a pinned
              // canvas is never stolen -- a second document is reachable
              // through the file viewer.
              if (!/\.(md|txt)$/i.test(item.path)) continue;
              setCanvas((prev) => {
                if (!prev) return { path: item.path, openedBy: "agent", rev: 1 };
                if (prev.path === item.path) return { ...prev, rev: prev.rev + 1 };
                return prev;
              });
            }
          } else if (event.type === "sources") {
            sources.push({ tool: event.tool, items: event.items });
          } else if (event.type === "call") {
            calls.push({ name: event.name, detail: event.detail, status: event.status });
            direct({ type: "call-end", status: event.status });
          } else if (event.type === "widget") {
            widgets.push(event.widget);
          } else if (event.type === "think") {
            thinking = event.chars;
            direct({ type: "think" });
          } else if (event.type === "context") {
            setContext({ tokens: event.tokens, budget: event.budget });
          } else if (event.type === "notice") {
            if (!notices.includes(event.text)) notices.push(event.text);
          } else if (event.type === "panel") {
            openPanel(event.panel, event.view);
          } else if (event.type === "asides") {
            // Off what was drawn, where they were drawn: a reply that
            // streamed carried them, one that was held never did. And not
            // read aloud, where they had not been yet.
            asides = event.notes;
            for (const note of event.notes) {
              const at = assistant.lastIndexOf(note);
              if (at >= 0) assistant = assistant.slice(0, at).trimEnd();
              const waiting = unspoken.lastIndexOf(note);
              if (waiting >= 0) unspoken = unspoken.slice(0, waiting);
            }
          } else if (event.type === "basis") {
            basis = event.basis;
            direct({ type: "basis", basis: event.basis });
          } else if (event.type === "mood") {
            mood = event.mood;
            direct({ type: "mood", mood: event.mood });
          } else if (event.type === "restart") {
            // The server withdrew the reply so far — a guard caught it
            // answering from memory, fabricating an action, or disclaiming a
            // tool it holds. Two answers in one bubble is worse than either
            // alone: the user read "not yet held" above five sources saying
            // the opposite. So the bubble empties, and the reason goes FIRST
            // in the notices, where the retraction is. Anything queued for
            // speech is dropped too; the withdrawn words must not be read out.
            assistant = "";
            unspoken = "";
            spoke = false;
            withdrawn = event.reason;
            // Including what is already queued or playing: the comment above
            // promised it, and a face mouthing withdrawn words made the gap
            // visible. The corrected text re-announces itself.
            stopSpeaking();
            announced = false;
            direct({ type: "restart" });
          } else {
            // The model opens with a blank line or two once its <think> block
            // is stripped. Trimmed at the front only, and on the accumulated
            // text rather than per delta, because a delta is often a bare
            // space between words and trimming those runs them together.
            assistant = (assistant + event.text).replace(/^\s+/, "");
            if (!announced && assistant) {
              announced = true;
              direct({ type: "first-text" });
            }

            // Spoken sentence by sentence as it arrives, so the first words are
            // audible about a second after they appear rather than after the
            // whole answer has finished streaming.
            if (speakRepliesRef.current) {
              unspoken += event.text;
              let { ready, rest } = takeSentences(unspoken);
              // Nothing said yet and no sentence finished: start on the
              // opening clause rather than wait out a long first sentence.
              if (!spoke && ready.length === 0) ({ ready, rest } = takeFirstClause(unspoken));
              if (ready.length > 0) spoke = true;
              unspoken = rest;
              // Tracked in a ref: the voice loop's "speaking" state awaits
              // the LAST of these — every speak() joins one drain, so the
              // latest promise covers the whole queue.
              for (const sentence of ready) speakPromiseRef.current = speak(sentence);
            }
          }
          show([
            ...history,
            {
              role: "assistant",
              content: assistant,
              tools: [...tools],
              calls: calls.map((c) => ({ ...c })),
              widgets: [...widgets],
              artifacts: [...artifacts],
              agent,
              app: inApp,
              cloud: cloudBy,
              sources: sources.map((s) => ({ ...s })),
              thinking,
              notices: [...notices],
              asides: [...asides],
              withdrawn,
              basis,
              mood,
              startedAt,
            },
          ]);
        }

        // Whatever is left over: a final clause with no full stop, or a reply
        // short enough that no sentence ever completed mid-stream.
        if (speakRepliesRef.current && unspoken.trim()) speakPromiseRef.current = speak(unspoken);
      } catch (err) {
        if (err?.name === "AbortError") {
          // Keep whatever streamed in as the final turn, so the conversation
          // stays coherent for the next request.
          if (!assistant) {
            show([
              ...history,
              { role: "assistant", content: "Stopped.", tools, error: true },
            ]);
          }
          toQueue({ type: "turn-ended", stopped: true });
        } else {
          failed = true;
          toQueue({ type: "turn-ended", failed: true });
          show([
            ...history,
            { role: "assistant", content: String(err?.message ?? err), tools, error: true },
          ]);
        }
      } finally {
        turnRunning.current = false;
        setStreaming(false);
        abortRef.current = null;
        // A reply may have set or cancelled an alarm with no card under
        // it ("cancel the alarm"): the bell in the top bar looks again.
        window.dispatchEvent(new CustomEvent("enio:turn-done"));
        direct({ type: "turn-end", error: failed });
      }
    },
    [appOpen, backendReady, canvas, capabilities, conversationId, direct, messages, sessionFiles, speakReplies, streaming],
  );

  // Only when the handoff skill is actually installed: a button that sends
  // "/ask-bigger-model" into a system without the skill produces a model
  // staring at an unparsed slash command.
  //
  // The last real question rides along VERBATIM. Told only "package what I
  // was trying to do above", a 4B in a restored thread packaged a task from
  // its memory block instead of the conversation — background about the
  // user mistaken for the task. Quoting the question puts the target in the
  // message itself: selection, not judgement. Mention sigils are stripped
  // from the quote so it cannot re-steer the turn it rides in.
  const askBigger = (capabilities.abilities ?? []).some(
    (a) => a.id === "ask-bigger-model" && a.availability === "available",
  )
    ? () => {
        const lastQuestion = [...messages]
          .reverse()
          .find((m) => m.role === "user" && !/^\/ask-bigger-model/.test(m.content ?? ""))
          ?.content?.replace(/[@/]/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 240);
        send(
          "/ask-bigger-model @coder The answer was not enough. Package this task " +
            `into a handoff prompt for a bigger model${lastQuestion ? `: "${lastQuestion}"` : "."}`,
        );
      }
    : undefined;

  // The cloud models that could answer a turn: a key is held and Enio can
  // read a tool call from them. With one, the arrow under a reply asks it
  // directly, for that turn, with the conversation (the owner's word for
  // what the hand-off should have been). Read again when keys change.
  const [askable, setAskable] = useState([]);
  useEffect(() => {
    if (!backendReady) return undefined;
    let on = true;
    const read = () =>
      fetchCloud().then(
        (cloud) => on && setAskable((cloud?.targets ?? []).filter((t) => t.kind === "api" && t.available && t.canChat)),
        () => on && setAskable([]),
      );
    read();
    window.addEventListener(CLOUD_CHANGED, read);
    return () => {
      on = false;
      window.removeEventListener(CLOUD_CHANGED, read);
    };
  }, [backendReady]);
  // The request a reply was to: the person's message before it, passing
  // over a request for the old hand-off, which is not what was being asked.
  const requestBefore = (index) =>
    [...messages.slice(0, index)]
      .reverse()
      .find((m) => m.role === "user" && !/^(?:\/ask-bigger-model|(?:@\w+\s+)?The answer was not enough\. Package this task)/.test(m.content ?? ""))
      ?.content ?? null;
  // Asked again, word for word, as a message of the person's: the cloud
  // model is sent the conversation, this request last, and answers in it.
  const askCloud = (provider, index) => {
    const asked = requestBefore(index);
    if (!asked || !provider?.id) return;
    cloudOnNextSend(provider.id, asked);
    send(asked);
  };
  // The AIs installed on this computer that a hand-off can be run through
  // (Claude Code). They have no key here and cannot hold Enio's tools, so
  // the arrow sends them the conversation as a file the agent writes, and
  // the answer comes back as a file, shown at the foot of the thread.
  const [installedAis, setInstalledAis] = useState([]);
  const [askedLocal, setAskedLocal] = useState([]);
  useEffect(() => {
    if (!backendReady) return undefined;
    let on = true;
    fetchHandoffs().then(
      (d) => on && setInstalledAis((d?.agents ?? []).filter((a) => a.kind === "cli" && a.available)),
      () => on && setInstalledAis([]),
    );
    return () => {
      on = false;
    };
  }, [backendReady]);
  const askLocal = async (agent, index) => {
    const asked = requestBefore(index);
    if (!asked || !agent?.id || !conversationId) return;
    const sessionId = conversationId;
    try {
      const { path, run } = await askFromConversation(sessionId, asked, agent.id);
      setAskedLocal((list) => [...list, { sessionId, path, run, agent }]);
    } catch (err) {
      setAskedLocal((list) => [...list, { sessionId, failed: String(err?.message ?? err), agent, path: "", run: null }]);
    }
  };

  const tryUpgrade = upgrade
    ? () =>
        window.dispatchEvent(
          new CustomEvent("enio:browse-models", { detail: { highlight: upgrade.id } }),
        )
    : undefined;

  // --- voice conversation mode -------------------------------------------
  sendRef.current = send;
  streamingRef.current = streaming;

  // From the message box: at once when Enio is free, and otherwise taken
  // and shown as waiting. Only the box waits its turn. A card's button
  // (an answer to a question, Try again) is about the reply it is under.
  const submit = useCallback(
    (text) => {
      const typed = String(text ?? "").trim();
      if (!typed) return;
      // What the camera shows is settled when the message is sent by the
      // person, as what it is about is: "what is this?" typed during a
      // reply is about what was held up then, not a minute later.
      const seen = cameraFrame();
      if (!streaming && !turnRunning.current) return void send(typed, { seen });
      if (isFull(queue)) return;
      // What it is about is settled when it is typed, not when it goes.
      const meant = canvas && !/(^|\s)@canvas(\s|$)/i.test(typed) ? `${typed} @canvas` : typed;
      toQueue({ type: "add", text: meant, seen });
      setInput((now) => (now.trim() === typed ? "" : now));
    },
    [canvas, queue, send, streaming],
  );
  // The next one goes when the reply before it is done.
  useEffect(() => {
    const next = nextUp(queue, { streaming: streaming || turnRunning.current, ready: backendReady });
    if (!next) return;
    toQueue({ type: "took", id: next.id });
    send(next.text, { seen: next.seen ?? null });
  }, [backendReady, queue, send, streaming]);
  // They were written for the conversation they were typed in.
  const queueFor = useRef(null);
  useEffect(() => {
    if (queueFor.current && conversationId !== queueFor.current) toQueue({ type: "clear" });
    queueFor.current = conversationId;
  }, [conversationId]);

  // A turn the loop did NOT start (the user typed) must hold the mic: with
  // speech forced on, the reply will be spoken, and half-duplex means the
  // recorder cannot be listening while that happens. Waiting for the wake
  // word it is held for more: anything read aloud, a dictation, a meeting
  // (holdFor has why each).
  const meetingRecording = meeting?.status === "recording";
  useEffect(() => {
    // Held two ways (holdFor): Enio is making the sound, and the stop word
    // may still be listened for; or the room's speech is for a dictation or
    // a meeting, and the microphone is muted.
    const { held, mute } = holdFor({
      replying: streaming && !loopTurnRef.current,
      speaking,
      dictating,
      meeting: meetingRecording,
      armed: voiceState === "armed",
    });
    voiceLoopRef.current?.setHeld(held, { mute });
  }, [streaming, speaking, dictating, meetingRecording, voiceState]);
  useEffect(() => {
    // Waiting for the wake word is not a conversation: the face does not
    // lean in for a room it is not talking to.
    direct({ type: "voice", state: voiceState === "armed" ? null : voiceState });
  }, [voiceState, direct]);

  /** Build a loop and open the microphone. With `withWake` it rests armed;
   *  false when the microphone was refused and no mode opened. */
  const openVoiceLoop = async ({ withWake }) => {
    const loop = createVoiceLoop({
      // The recorder's level hook: the loop needs it to know somebody is
      // mid-sentence, and the face looks at you while you speak.
      startRecorder: (opts) =>
        startUtteranceRecorder({
          ...opts,
          onLevel: (on) => {
            opts.onLevel?.(on);
            if (loop.state !== "armed") direct({ type: "user-level", speaking: on });
          },
          // The level goes to the talk control without passing through
          // React; "nothing is arriving" is rare and does.
          onMeter: setVoiceLevel,
          onDead: setVoiceDead,
        }),
      transcribe: (wav) => transcribeAudio(wav), // accurate pass, never fast
      sendTurn: async (text) => {
        loopTurnRef.current = true;
        try {
          await sendRef.current(text, { seen: cameraFrame() });
        } finally {
          loopTurnRef.current = false;
        }
      },
      speakDone: () => speakPromiseRef.current,
      isBusy: () => streamingRef.current,
      // The two independent primitives, fired together — an aborted spoken
      // reply must also stop being spoken.
      interruptTurn: () => {
        abortRef.current?.abort();
        stopSpeaking();
      },
      // "Stop", said while Enio answers. Asked of the agent's scorer, so it
      // needs what the wake word needs; without it the microphone is closed
      // while Enio answers, as it always was.
      barge:
        stopByVoice && capabilities.voice?.wake
          ? {
              check: async (wav) => {
                const found = await checkStop(wav);
                if (found.score !== null) console.debug(`[stop] ${found.stop ? "stopped" : "no"} score=${found.score}`);
                return found;
              },
            }
          : null,
      onState: setVoiceState,
      // Never swallowed: a transcription that 500s or a microphone that
      // disappears leaves the pill cycling back to "listening" with no sign
      // anything went wrong, which reads as enio ignoring you.
      onError: (err) => setAttachError(`Voice: ${String(err?.message ?? err)}`),
      wake: withWake
        ? {
            check: async (wav) => {
              // Something was said: if it is the phrase the chime is a
              // third of a second away, and the output it plays through
              // has as often been idle for an hour. Woken now, it is up
              // by the time the check answers. It lets go in seconds.
              void warmSharedOutput();
              const found = await checkWake(wav);
              // The one way to see why "Hey Enio" did or did not land: the
              // score beside the floor it is held to (docs/chatting.md).
              if (found.score !== null) console.debug(`[wake] ${found.woke ? "woke" : "no"} score=${found.score}`);
              return found;
            },
            // Resolves when the chime has ended: the loop opens the
            // microphone then, so the chime is the cue to speak.
            acknowledge: async () => {
              await warmSharedOutput();
              await wakeChime(outputContext());
            },
            // Heard from across the room, Enio is as often behind another
            // app: the window comes forward so the face and the reply are
            // seen. A press of the control lands here too, in a window
            // that is already in front.
            onWake: () => {
              bringForward();
              return forceSpeech();
            },
            onSleep: releaseSpeech,
          }
        : null,
    });
    voiceLoopRef.current = loop;
    wakeLoopRef.current = withWake;
    await loop.start();
    setVoiceDead(false);
    if (loop.state !== "idle") return true;
    // getUserMedia refused — mode never opened.
    if (voiceLoopRef.current === loop) {
      voiceLoopRef.current = null;
      wakeLoopRef.current = false;
      setVoiceState(null);
    }
    return false;
  };

  const enterVoiceMode = async () => {
    if (voiceLoopRef.current) return;
    forceSpeech();
    if (!(await openVoiceLoop({ withWake: false }))) releaseSpeech();
  };

  /** The one control a conversation has: start it, or end it. Waiting for
   *  the wake word, the press is the wake word. */
  const toggleVoice = () => {
    const loop = voiceLoopRef.current;
    if (!loop) return enterVoiceMode();
    if (loop.state === "armed") return loop.wakeNow();
    return teardownVoiceRef.current();
  };

  /**
   * Esc, and the same thing said aloud: stop what Enio is doing with its
   * voice. In a conversation that is the pill's interrupt. A reply being
   * read as it is written ends with its reading (the Stop button, and the
   * speech with it), because a key that silenced one sentence while the
   * next was on its way read as a key that did nothing. With only something
   * being read aloud, the reading stops. A reply nobody is reading aloud is
   * left to the Stop button, as it was.
   */
  stopNowRef.current = () => {
    const loop = voiceLoopRef.current;
    if (loop && ["thinking", "speaking", "transcribing"].includes(loop.state)) {
      loop.interrupt();
      return true;
    }
    if (streamingRef.current && speakRepliesRef.current) {
      abortRef.current?.abort();
      stopSpeaking();
      return true;
    }
    if (speakingRef.current) {
      stopSpeaking();
      return true;
    }
    return false;
  };

  // Null when the agent predates the face: no button, no card.
  const avatarCap = avatarCapability(capabilities);
  const faceShown = avatarMode !== "off" && Boolean(avatarCap);
  // The wake word needs the transcriber's weights to score with and a voice
  // to answer in. False for an agent that predates it: no switch is drawn.
  const wakeAvailable = Boolean(capabilities.voice?.wake && capabilities.voice?.speech);
  const wakeOn = wakeWanted(wakeChoice, faceShown);
  /** The person's switch, in Settings or on the face. A conversation that
   *  is open ends first when the microphone's standing changes, so the loop
   *  that follows is the kind the switch now says. */
  const changeWake = (where, on) => {
    const next = choiceFrom(where, on, wakeChoice);
    if (wakeWanted(next, faceShown) !== wakeOn) stopVoice();
    writeWakeChoice(next);
    setWakeChoice(next);
  };
  const changeStop = (on) => {
    // A loop is built with or without it: the next one has the new answer.
    stopVoice();
    writeStopSetting(on);
    setStopByVoice(on);
  };
  // Armed whenever the wake word is wanted and Enio is up, from launch:
  // the person turned it on, or turned on the face with nothing chosen.
  // Never from anything else. `resting` is in the list so that a
  // conversation begun by hand before it was wanted is followed by armed
  // when it ends.
  const resting = voiceState === null;
  useEffect(() => {
    if (!wakeOn || !wakeAvailable || !backendReady) {
      if (!wakeOn && wakeLoopRef.current) stopVoice();
      return;
    }
    if (voiceLoopRef.current) return;
    warmVoice();
    void openVoiceLoop({ withWake: true }).then((opened) => {
      // The microphone was refused. A switch that reads on over a closed
      // microphone is the one thing it must not say, and "off" is written
      // so the face does not ask for it again at every launch.
      if (!opened) changeWake("settings", false);
    });
  }, [wakeOn, wakeAvailable, backendReady, resting, stopByVoice]);

  // The conversation's control, handed to the face (AvatarTalk). It needs
  // both halves of the voice stack: something to hear with and something to
  // speak with.
  const avatarVoice = {
    available: Boolean(capabilities.voice?.transcription && capabilities.voice?.speech),
    state: voiceState,
    dead: voiceDead,
    onToggle: toggleVoice,
    onInterrupt: () => voiceLoopRef.current?.interrupt(),
    // The two ways to talk to the face, switched on the face: it waits for
    // the phrase, or it waits for a press. Null where there is no scorer.
    mode: wakeAvailable ? (wakeOn ? "wake" : "talk") : null,
    onMode: (mode) => changeWake("face", mode === "wake"),
    stopByVoice: stopByVoice && Boolean(capabilities.voice?.wake),
  };
  // Hiding the face ends the conversation: its control goes with it, and a
  // microphone left open behind a window with no way to close it is the
  // one state this must never reach.
  const hideAvatar = () => {
    teardownVoiceRef.current();
    setAvatarMode("off");
  };
  // Another face was picked, here or in the builder, or the builder was
  // closed: what the agent holds is read back, and the pane draws from that.
  const refreshFaces = useCallback(() => {
    fetchCapabilities().then(setCapabilities);
  }, []);
  useEffect(() => window.maple?.onFaceChanged?.(refreshFaces), [refreshFaces]);
  const installAvatar = useCallback(async () => {
    const result = await window.maple?.installAddon?.("avatar");
    if (result?.ok) {
      invalidateAvatarModel();
      fetchCapabilities().then(setCapabilities);
    }
    return !!result?.ok;
  }, []);

  const inApp = Boolean(appOpen);
  const inAppInfo = inApp ? (capabilities.apps ?? []).find((a) => a.id === appOpen.id) : null;
  // A full-width canvas gives way to an app: one thing fills the window.
  const canvasFull = Boolean(canvas?.full) && !inApp;
  const appTabs = inApp && narrow;
  // A row's tab with no row behind it is the list.
  const pane = appPane === "row" && appRowTab === null ? "list" : appPane;
  // Put away only where there are two columns. In the tabs the conversation
  // is already one press from the front, and a tab that could also be
  // closed is two answers to one question.
  const chatHidden = inApp && !appTabs && chatShut;
  const chatInView = !inApp || (appTabs ? pane === "chat" : !chatShut);
  // Something arrived while the conversation was not in view: a reply
  // still being written when it was put away, a run that finished. Said by
  // a dot on the way back in, never by opening it: the person closed it.
  const mark = chatMark(messages);
  const lastIsReply = messages[messages.length - 1]?.role === "assistant";
  const seenMark = useRef(mark);
  const [chatUnread, setChatUnread] = useState(false);
  useEffect(() => {
    if (chatInView) {
      seenMark.current = mark;
      setChatUnread(false);
    } else if (mark !== seenMark.current && lastIsReply) {
      setChatUnread(true);
    }
  }, [chatInView, mark, lastIsReply]);
  // Where the keyboard goes after the conversation is brought to the front
  // or put away. A column that is not drawn cannot hold it, and a keyboard
  // left on nothing starts again from the top of the window.
  const keyboardTo = useRef(null);
  const paneBeforeChat = useRef("list");
  useEffect(() => {
    if (pane !== "chat") paneBeforeChat.current = pane;
  }, [pane]);
  const toggleChat = useCallback(() => {
    if (!appOpen) return;
    const leaving = chatInView;
    // The whole column, by the panel's own mark: the message box is not
    // inside the thread's box, and it is where the keyboard usually is.
    const heldByChat = Boolean(document.activeElement?.closest?.('[data-panel-id="chat"]'));
    if (narrow) {
      const next = leaving ? paneBeforeChat.current : "chat";
      setAppPane(next);
      keyboardTo.current = leaving ? (heldByChat ? tabId(next) : null) : "chat";
      return;
    }
    setChatShut(leaving);
    rememberChatClosed(appOpen.id, leaving);
    keyboardTo.current = leaving ? (heldByChat ? "app-chat-toggle" : null) : "chat";
  }, [appOpen, chatInView, narrow]);
  useEffect(() => {
    const to = keyboardTo.current;
    keyboardTo.current = null;
    if (!to) return;
    if (to === "chat") composerRef.current?.focus?.();
    else document.getElementById(to)?.focus();
  }, [chatInView, pane]);
  // The terminal: Ctrl+` on every platform, the key code editors use, and
  // not held back by a dialog being absent or present: it shows or hides a
  // strip along the bottom and takes nothing away from what is open.
  const [terminalShown, setTerminalShown] = useState(false);
  const [terminalBusy, setTerminalBusy] = useState(0);
  // "Send to Enio" from the terminal: its text is added to what is being
  // written and the keyboard goes to the box. Nothing is sent.
  useEffect(() => {
    const onCompose = (e) => {
      const text = String(e.detail?.text ?? "");
      if (!text) return;
      setInput((now) => (now.trim() ? `${now.replace(/\s+$/, "")}\n\n${text}` : text));
      composerRef.current?.focus?.();
    };
    window.addEventListener("enio:compose", onCompose);
    return () => window.removeEventListener("enio:compose", onCompose);
  }, []);
  const showTerminal = useCallback(() => setTerminalShown(true), []);
  const hideTerminal = useCallback(() => {
    setTerminalShown(false);
    composerRef.current?.focus?.();
  }, []);
  useEffect(() => {
    if (!hasTerminal) return undefined;
    const onKey = (e) => {
      if (!e.ctrlKey || e.metaKey || e.altKey || e.code !== "Backquote") return;
      e.preventDefault();
      setTerminalShown((v) => {
        if (v) composerRef.current?.focus?.();
        return !v;
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (!inApp) return undefined;
    const onKey = (e) => {
      if (!(isMac ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "j") return;
      // A dialog over the window has the keyboard: what is under it stays
      // as it is until the dialog is answered.
      if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return;
      e.preventDefault();
      toggleChat();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inApp, isMac, toggleChat]);

  return (
    <TooltipProvider delayDuration={300}>
    {/* The insets are zero in the desktop window. On a phone they keep the
        composer off the home bar and the edges out from under a notch. */}
    <div className="flex h-dvh flex-col bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]">
      <StatusBar
        {...status}
        loaded={loaded}
        context={context}
        onNewChat={newChat}
        project={project}
        onProjects={() => setProjectsOpen(true)}
        onCloseProject={async () => {
          // Leaving, not closing: the current conversation belongs to the
          // project, so staying in it scopeless would be the half-state
          // openConversation exists to prevent. The project and its files
          // stay; you land in a fresh chat outside it.
          await closeProjectApi().catch(() => {});
          setProject(null);
          await newChat();
        }}
        onHistory={() => setHistoryOpen(true)}
        onPipelines={() => openAutomations()}
        onTrain={() => setTrainOpen(true)}
        onMemory={() => setMemoryOpen(true)}
        onNotes={() => setNotesOpen(true)}
        onApps={() => setAppsOpen(true)}
        meeting={meeting}
        onToggleMeeting={capabilities.voice?.transcription ? toggleMeeting : undefined}
        onSkills={() => setSkillsOpen(true)}
        onFiles={() => setFilesOpen(true)}
        running={running}
        onCommands={() => setCommandsOpen(true)}
        onAgents={() => setAgentsOpen(true)}
        onConnections={() => openPanel("connections")}
        onSettings={() => setSettingsOpen(true)}
        avatarOn={avatarMode !== "off"}
        onToggleAvatar={avatarCap ? () => (avatarMode === "off" ? setAvatarMode("pip") : hideAvatar()) : undefined}
        terminalOn={terminalShown}
        terminalBusy={terminalBusy}
        onToggleTerminal={hasTerminal ? () => setTerminalShown((v) => !v) : undefined}
      />

      <AgentsDialog
        open={agentsOpen}
        onOpenChange={(open) => {
          setAgentsOpen(open);
          // Creating or deleting an agent changes who "Send to agent" and
          // the @mention palette can name, and both read the cached
          // capabilities — same refetch-on-close as Connections.
          if (!open) fetchCapabilities().then(setCapabilities);
        }}
        onOpenSkills={() => setSkillsOpen(true)}
        onOpenPipelines={() => openAutomations()}
      />

      <AppsDialog
        open={appsOpen}
        onOpenChange={setAppsOpen}
        onOpenApp={(id) => enterApp(id)}
        onChanged={async () => {
          // Adding the first app adds an agent and its tools; removing the
          // one that is open leaves nothing to show.
          const caps = await fetchCapabilities();
          setCapabilities(caps);
          setAppOpen((open) => (open && !(caps.apps ?? []).some((a) => a.id === open.id) ? null : open));
        }}
      />

      <CommandsDialog
        open={commandsOpen}
        onOpenChange={setCommandsOpen}
        onChanged={setRunning}
      />

      {/* Editing happens inside the dialog, not on the conversation canvas:
          a skill is configuration, and that panel is for a document the chat
          and the agent are working on together. */}
      <SkillsDialog open={skillsOpen} onOpenChange={setSkillsOpen} />

      <PipelinesDialog
        open={pipelinesOpen}
        // Closing drops the draft: opening Automations from the toolbar
        // afterwards must land on the list, not on a plan from an hour ago.
        onOpenChange={(next) => {
          setPipelinesOpen(next);
          if (!next) setFlowDraft(null);
        }}
        draft={flowDraft}
        abilities={capabilities.abilities ?? []}
        categories={capabilities.abilityCategories ?? []}
        showRecipes={isMac}
      />
      <TrainDialog
        open={trainOpen}
        onOpenChange={(next) => {
          setTrainOpen(next);
          if (!next) {
            setTrainTask("");
            setTrainShip("");
            setTrainWiden("");
          }
        }}
        task={trainTask}
        ship={trainShip}
        widen={trainWiden}
        onPractice={openPractice}
        onOpenConversation={openPractice}
        onAutomations={() => {
          setTrainOpen(false);
          setTrainTask("");
          openAutomations();
        }}
      />
      <MemoryDialog open={memoryOpen} onOpenChange={setMemoryOpen} />
      <NotesDialog
        open={notesOpen}
        onOpenChange={setNotesOpen}
        onOpen={(path) =>
          // Fullscreen by default: opening from this panel is choosing the
          // document, note or meeting alike. The header toggle brings chat
          // back. The dialog passes full relative paths, .notes/ included.
          setCanvas({ path, openedBy: "user", rev: Date.now(), full: true })
        }
      />
      <SettingsDialog
        open={settingsOpen}
        initialView={settingsView}
        onOpenChange={(open) => {
          setSettingsOpen(open);
          if (!open) refreshAccounts();
        }}
        // Desktop control turned off on the This computer page: the tools
        // went with it, and the tiles follow.
        onChanged={() => fetchCapabilities().then(setCapabilities)}
        wake={
          wakeAvailable
            ? {
                on: wakeOn,
                onChange: (on) => changeWake("settings", on),
                stop: { on: stopByVoice, onChange: changeStop },
              }
            : null
        }
      />
      <ConnectionsDialog
        open={connectionsOpen}
        initialView={connectionsView}
        highlight={modelHighlight}
        onOpenChange={(open) => {
          setConnectionsOpen(open);
          if (!open) setModelHighlight(null);
          if (!open) refreshAccounts();
          // Refetch on close, not only on in-app changes: the same file is
          // editable from the CLI and the API, and the mention menu reads
          // the cached capabilities.
          if (!open) fetchCapabilities().then(setCapabilities);
        }}
        onChanged={() => fetchCapabilities().then(setCapabilities)}
      />

      <ProjectsDialog
        open={projectsOpen}
        onOpenChange={setProjectsOpen}
        activeId={project?.id}
        onOpened={projectOpened}
        onClosed={async () => {
          // The dialog already ended the scope server-side; if the current
          // conversation belongs to a project, land outside it too.
          setProject(null);
          await newChat();
        }}
        onStartChat={startProjectChat}
      />

      {viewing && (
        <FileViewer
          open
          files={viewing.files}
          index={viewing.index}
          onIndex={(index) => setViewing((v) => ({ ...v, index }))}
          onOpenChange={(next) => !next && setViewing(null)}
          onEdit={(p) => {
            setCanvas({ path: p, openedBy: "user", rev: 1 });
            setViewing(null);
          }}
        />
      )}

      <FilesDialog
        open={filesOpen}
        onOpenChange={setFilesOpen}
        conversationId={conversationId}
        project={project}
        // Browse tab: a picked file opens in the canvas to read and edit.
        // Fullscreen, because choosing a file from a tree is choosing to
        // work on it; the header toggle brings the conversation back.
        onOpenInCanvas={(path) => setCanvas({ path, openedBy: "user", rev: Date.now(), full: true })}
        // From an asset to the conversation that made it. Looked up rather
        // than assumed, because opening a conversation opens its project,
        // and that is the conversation's own project, not whichever one
        // happened to be open when the asset was listed.
        onOpenConversation={async (id, projectId) => {
          const conv = (await listConversations().catch(() => [])).find((c) => c.id === id);
          // The list is the recent ones. An older conversation still opens,
          // under the project the asset was made in.
          openConversation(conv ?? { id, projectId });
        }}
        onReuse={(paths) => {
          setSessionFiles((prev) => [...new Set([...prev, ...paths])]);
          setInput((value) => paths.reduce(appendMention, value));
          setFilesOpen(false);
        }}
      />

      <HistoryDialog
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        currentId={conversationId}
        activeProjectId={project?.id}
        onPick={openConversation}
        onDiscarded={(id) => {
          // Discarding took its attachments with it, so this thread cannot
          // keep the id — the folder it was filing into is gone.
          if (id === conversationId) newChat();
        }}
      />

      {/* Split view: the whole thread+composer run becomes the left panel
          when a canvas is pinned. Resizable, and the split remembers where
          you left it (autoSaveId persists to localStorage). Nothing inside
          the left column changes shape or order. */}
      {/* Keyed on the mode: remounting the group is what lets a lone canvas
          panel normalize to the full width, and keeps the saved split layout
          from absorbing a one-panel arrangement. */}
      {/* Inside an app the arrangement is its own: the app on the left,
          the conversation its column on the right. The canvas and the
          avatar's panel wait outside; both come back on leaving. */}
      {/* Too narrow for both: tabs. The two panels below stay where they
          are and the one not in front is hidden, not unmounted, so the open
          row, the search and the thread's place all survive a switch, and
          dragging the window across the line loses nothing. */}
      {appTabs && <AppTabs app={inAppInfo} row={appRowTab} pane={pane} onPane={setAppPane} onLeave={() => setAppOpen(null)} unread={chatUnread} />}
      {/* Not keyed on being in an app: a new key is a new chat column, and
          entering or leaving an app then showed the thread from its top,
          took Undo off a card just saved and dropped what was typed into a
          waiting one. The panels carry ids, and the split is remembered per
          set of them, so the app's split and the canvas's stay apart. */}
      <ResizablePanelGroup
        key={canvasFull ? "canvas-full" : "canvas-split"}
        direction="horizontal"
        autoSaveId={canvasFull ? undefined : "canvas-split"}
        className="min-h-0 flex-1"
      >
      {inApp && (
        <>
          <ResizablePanel id="app" order={0} defaultSize={64} minSize={40} className={cn(appTabs && pane === "chat" && "hidden")}>
            <AppSurface
              key={`${appOpen.id}:${appOpen.nonce}`}
              appId={appOpen.id}
              initialView={appOpen.view}
              initialRow={appOpen.row}
              onClose={() => setAppOpen(null)}
              onRowOpen={onAppRow}
              stacked={appTabs}
              showing={pane === "row" ? "row" : "list"}
              onPane={onAppPane}
              onRowTab={setAppRowTab}
              chatOpen={!chatHidden}
              chatUnread={chatUnread}
              onToggleChat={toggleChat}
            />
          </ResizablePanel>
          <ResizableHandle withHandle className={cn((appTabs || chatHidden) && "hidden")} />
        </>
      )}
      {!canvasFull && (
      <ResizablePanel
        id="chat"
        order={1}
        defaultSize={inApp ? 36 : 58}
        // 30 and not less: at the narrowest window that still splits, less
        // is a column the composer's own buttons do not fit in.
        minSize={inApp ? 30 : 35}
        // Put away is hidden, never unmounted: a form waiting in the thread
        // keeps what was typed into it, the message box keeps its draft,
        // and a reply being written goes on being written.
        className={cn("flex min-w-0 flex-col", ((appTabs && pane !== "chat") || chatHidden) && "hidden")}
      >
      <div className="relative flex min-h-0 flex-1 flex-col" data-testid="chat-column" {...paneProps("chat", appTabs)}>
      <main ref={scrollRef} onScroll={onScroll} className="flex-1 overflow-y-auto">
        {!backendReady ? (
          // Booting used to render the launcher greyed and silent -- which
          // reads as broken, not busy. The main process narrates each phase;
          // this is where that narration belongs.
          <BootScreen status={status} />
        ) : messages.length === 0 && inApp ? (
          // Inside an app the launcher would offer everything else. What
          // belongs here is the one thing this column is for.
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center" data-testid="app-chat-empty">
            <AppIcon name={inAppInfo?.icon} className="size-6 text-muted-foreground" />
            <p className="text-sm font-medium">Ask {inAppInfo?.name ?? "this app"}</p>
            <p className="max-w-xs text-xs text-muted-foreground">
              Messages here go to {inAppInfo?.name ?? "the app"}: add to it, change what is there, or ask what it holds.
            </p>
            {inAppInfo?.example && (
              <button
                className="mt-1 rounded-md border px-3 py-1.5 text-xs hover:bg-muted"
                onClick={() => {
                  setInput(inAppInfo.example);
                  composerRef.current?.focus?.();
                }}
              >
                “{inAppInfo.example}”
              </button>
            )}
          </div>
        ) : messages.length === 0 ? (
          // Tiles prefill and hand over the caret; the user finishes the
          // sentence, so the turn is theirs. The old wiring sent immediately.
          <EmptyState
            abilities={capabilities.abilities ?? []}
            onPrefill={(text) => {
              setInput(text);
              composerRef.current?.focus?.();
            }}
            onOpenPipelines={() => openAutomations()}
            onRecordMeeting={capabilities.voice?.transcription ? toggleMeeting : undefined}
            onOpenNotes={() => setNotesOpen(true)}
            apps={capabilities.apps ?? []}
            onOpenApp={(id) => enterApp(id)}
            onOpenApps={() => setAppsOpen(true)}
            onEnableDesktop={async () => {
              await enableDesktopControl();
              // The registry just changed shape; the tiles follow it.
              setCapabilities(await fetchCapabilities());
            }}
            disabled={!backendReady}
          />
        ) : (
          <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-5">
            {messages.map((m, i) => (
              <Fragment key={i}>
                <Message
                  {...m}
                  // For "remember this": the user message just before this
                  // reply is the question it answered, and the open
                  // conversation is where the facts get filed.
                  question={
                    m.role === "assistant"
                      ? [...messages.slice(0, i)].reverse().find((x) => x.role === "user")?.content ?? null
                      : null
                  }
                  sessionId={conversationId}
                  projectId={project?.id ?? null}
                  // "Open as a project" under a reply: the agent has opened
                  // it and moved this conversation into it, so the window
                  // only takes the scope. The thread stays where it is.
                  onProjectOpened={async () => setProject(await currentProject().catch(() => null))}
                  streaming={streaming && i === messages.length - 1 && m.role === "assistant"}
                  onOpenFile={(names, index) =>
                    setViewing({ files: names.map((path) => ({ path })), index })
                  }
                  onOpenArtifact={openArtifact}
                  onOpenPanel={openPanel}
                  onAskBigger={askBigger}
                  askable={askable}
                  onAskCloud={(provider) => askCloud(provider, i)}
                  installed={installedAis}
                  onAskLocal={(agent) => askLocal(agent, i)}
                  onCloudSetup={() => openPanel("connections", "cloud")}
                  upgrade={upgrade}
                  onTryUpgrade={tryUpgrade}
                  speakDisabled={!!voiceState && voiceState !== "armed"}
                />
                {/* The line under history. Without it a resumed transcript is
                    pixel-identical to a live reply, and a tail that happens to
                    read like a stall gets mistaken for one. */}
                {m.restored && !messages[i + 1]?.restored && (
                  <div className="flex items-center gap-3 py-1 text-[11px] text-muted-foreground">
                    <div className="h-px flex-1 bg-border" />
                    earlier conversation{m.restoredAt ? ` · ${ago(m.restoredAt, { justNow: "just now" })}` : ""}
                    <div className="h-px flex-1 bg-border" />
                  </div>
                )}
              </Fragment>
            ))}
            {/* Learn how: under a request Enio's own model did nothing
                for, a cloud model can be asked how it is done. The agent
                says whether there is anything to offer. */}
            {askedLocal
              .filter((a) => a.sessionId === conversationId)
              .map((a, n) =>
                a.failed ? (
                  <p key={`asked-${n}`} className="text-xs text-destructive" data-testid="asked-local-failed">
                    {a.agent.name} was not asked: {a.failed}
                  </p>
                ) : (
                  <AskedLocal key={a.run.id} asked={a} onOpenArtifact={openArtifact} />
                ),
              )}
            {conversationId && backendReady && <LearnCard sessionId={conversationId} tick={messages.length} streaming={streaming} doers={askable} />}
          </div>
        )}
      </main>

      {/* Only while scrolled away: leaving it up permanently would be a button
          that does nothing most of the time. */}
      {showJump && (
        <button
          onClick={jumpToLatest}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border bg-background px-3 py-1 text-xs shadow-sm hover:bg-muted"
        >
          Jump to latest ↓
        </button>
      )}

      {/* The face, as a thumbnail over the thread. Absolute like the jump
          button: it watches the conversation without taking a column from
          it, and the same component becomes the side panel on expand. */}
      {avatarMode === "pip" && avatarCap && (
        <div className="absolute right-3 top-3 z-10 h-56 w-40">
          <AvatarPane
            ref={avatarRef}
            mode="pip"
            capability={avatarCap}
            director={directorRef.current}
            speakReplies={speakReplies}
            voice={avatarVoice}
            onExpand={() => setAvatarMode("panel")}
            onClose={hideAvatar}
            onInstall={installAvatar}
            onFacesChanged={refreshFaces}
            className="h-full w-full"
          />
        </div>
      )}
      </div>

      {/* Nothing under the starting screen until Enio is up (`loaded`). */}
      {loaded && (
      <>
      {/* Above the composer rather than in the thread: it is a property of the
          app, not of anything that was said, and it must not scroll away. */}
      <div className="shrink-0 px-4 pb-2">
        <PermissionNotice backendReady={backendReady} />
      </div>

      {/* Said until it is dismissed or the next press of what raised it:
          a line that could only be cleared by attaching a file stood under
          the thread long after what it said had stopped being true. */}
      {attachError && (
        <p className="flex shrink-0 items-start gap-2 px-4 pb-1 text-xs text-destructive" role="alert" data-testid="notice-line">
          <span className="min-w-0 flex-1">{attachError}</span>
          <button
            className="grid size-4 shrink-0 place-items-center rounded text-muted-foreground hover:text-foreground pointer-coarse:size-10"
            onClick={() => setAttachError("")}
            title="Dismiss"
            aria-label="Dismiss"
            data-testid="notice-dismiss"
          >
            <X className="size-3" />
          </button>
        </p>
      )}
      {/* Standing conversation attachments: present for the whole thread, so
          they live above the composer rather than inside one message. */}
      {!project && convAttachments.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-4 pb-1.5">
          {convAttachments.map((a) => (
            <span
              key={a.alias}
              title={a.path}
              className="inline-flex items-center gap-1 rounded-full border bg-muted/50 px-2 py-0.5 text-[11px]"
            >
              <span className="font-mono">{a.alias}{a.kind === "folder" ? "/" : ""}</span>
              <button
                className="text-muted-foreground hover:text-destructive"
                title="Detach from this conversation"
                onClick={async () => {
                  await detachFromConversation(conversationId, a.alias).catch(() => {});
                  setConvAttachments((prev) => prev.filter((x) => x.alias !== a.alias));
                }}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <MessageQueue
        queue={queue}
        onRemove={(m) => toQueue({ type: "remove", id: m.id })}
        onEdit={(m) => {
          toQueue({ type: "remove", id: m.id });
          setInput((now) => (now.trim() ? `${now.trimEnd()}\n${m.text}` : m.text));
          composerRef.current?.focus?.();
        }}
        onResume={() => toQueue({ type: "resume" })}
        onClear={() => toQueue({ type: "clear" })}
      />

      <Composer
        ref={composerRef}
        value={input}
        onChange={setInput}
        onSend={(text) => submit(text ?? input)}
        queueFull={isFull(queue)}
        onStop={() => abortRef.current?.abort()}
        disabled={!backendReady}
        streaming={streaming}
        capabilities={capabilities}
        // Setting voice up is an install on the computer, started from it.
        onInstallVoice={
          window.maple?.installVoice
            ? async () => {
                const result = await window.maple.installVoice();
                if (result?.ok) fetchCapabilities().then(setCapabilities);
                return !!result?.ok;
              }
            : undefined
        }
        sessionFiles={sessionFiles}
        conversationId={conversationId}
        conversationAttachments={convAttachments}
        placeholder={
          canvas
            ? canvas.path.startsWith(".notes/")
              ? `Editing note "${canvas.path.split("/").pop().replace(/\.md$/, "")}" — describe a change`
              : `Editing ${canvas.path.split("/").pop()} — describe a change`
            : undefined
        }
        onAttachStanding={attachStanding}
        onManageConnections={() => openPanel("connections", "mcp")}
        onAttached={(names) =>
          setSessionFiles((prev) => [...new Set([...prev, ...names])])
        }
        speakReplies={speakReplies}
        speaking={speaking}
        onStopSpeaking={stopSpeaking}
        onToggleSpeak={() => {
          if (speakReplies) stopSpeaking();
          // Switching it on is the earliest moment we know speech will be
          // wanted, and the user is about to spend a while typing or reading
          // -- which is exactly the load time we would otherwise spend after
          // the answer has already arrived.
          else warmVoice();
          setSpeakReplies((on) => !on);
        }}
        voiceState={voiceState}
        // With a face available the conversation is started from the face,
        // and the message box keeps only what belongs to a prompt: dictate
        // and send. Without one, this is still the only way in.
        voiceInAvatar={Boolean(avatarCap)}
        // Where the conversation's state is drawn: on the face while there
        // is one on screen, here otherwise. An open microphone is never
        // without something on screen that says so and ends it.
        voiceOnFace={avatarMode !== "off" && Boolean(avatarCap)}
        voiceDead={voiceDead}
        onDictating={setDictating}
        onToggleVoice={toggleVoice}
        onVoiceInterrupt={() => voiceLoopRef.current?.interrupt()}
      />
      </>
      )}
      </ResizablePanel>
      )}

      {canvas && !inApp && (
        <>
          {!canvas.full && <ResizableHandle withHandle />}
          <ResizablePanel
            id="canvas"
            order={2}
            defaultSize={canvas.full ? 100 : 42}
            minSize={canvas.full ? 100 : 22}
            maxSize={canvas.full ? 100 : 60}
          >
            <CanvasPanel
              path={canvas.path}
              rev={canvas.rev}
              full={!!canvas.full}
              onToggleFull={() => setCanvas((c) => (c ? { ...c, full: !c.full } : c))}
              onClose={() => setCanvas(null)}
              onDiscarded={() => setCanvas(null)}
              className="h-full"
              // The Skills dialog mounts an editor of its own on top; one
              // ⌘S must not save two different files.
              hotkeys={!skillsOpen}
              saveHandle={canvasSave}
            />
          </ResizablePanel>
        </>
      )}

      {avatarMode === "panel" && avatarCap && !canvasFull && !inApp && (
        <>
          <ResizableHandle withHandle />
          <ResizablePanel id="avatar" order={3} defaultSize={24} minSize={16} maxSize={40}>
            <AvatarPane
              ref={avatarRef}
              mode="panel"
              capability={avatarCap}
              director={directorRef.current}
              speakReplies={speakReplies}
              voice={avatarVoice}
              onCollapse={() => setAvatarMode("pip")}
              onClose={hideAvatar}
              onInstall={installAvatar}
            onFacesChanged={refreshFaces}
              className="h-full w-full rounded-none border-0 border-l shadow-none"
            />
          </ResizablePanel>
        </>
      )}
      </ResizablePanelGroup>
      {/* Under everything and outside the panel group: a sibling of it, so
          showing a terminal re-keys nothing above and no panel is mounted
          again. Mounted while hidden, because its shells go on running. */}
      {hasTerminal && <TerminalPanel shown={terminalShown} onShow={showTerminal} onHide={hideTerminal} onBusy={setTerminalBusy} />}
    </div>
    </TooltipProvider>
  );
}
