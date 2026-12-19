import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
} from "@xyflow/react";
import {
  AppWindow,
  ArrowUpRight,
  Brain,
  Camera,
  ChevronRight,
  Clock,
  Code,
  FilePen,
  FileSearch,
  Globe,
  History,
  Inbox,
  LayoutGrid,
  Loader2,
  MousePointerClick,
  Pencil,
  PencilLine,
  Search,
  Table as TableIcon,
  Check,
  Play,
  Plus,
  Send,
  ShoppingCart,
  Sparkles,
  Square,
  SquareTerminal,
  Trash2,
  Undo2,
  Wand2,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { listAccounts } from "@/lib/accounts";
import {
  composePipeline,
  draftAutomation,
  previewAutomation,
  deletePipeline,
  getPipeline,
  listPipelines,
  listRuns,
  runDraft,
  runPipeline,
  savePipeline,
  savePipelineAsSkill,
  stopPipeline,
  suggestPipelines,
  revisePipelineGraph,
  revisePlanSteps,
  testPlanStep,
} from "@/lib/pipelines";
import { automationChanges, edgesDiffer, planChanges } from "@/lib/changes";
import { APP_STEP_HINTS, appsForStep, automationsByKind, groupAbilities, namesApp, outsideApp, planGroups, stepHint, stepPrompt, stepSaid, stepStart, unavailableWord } from "@/lib/palette";
import { SEND_CHOICES, SUBJECT_CHARS, isSendChoice, sendMark, sendNote, subjectOf } from "../lib/step-send";
import { listApps, listWriters, undoChange } from "@/lib/apps";
import { CLOUD_CHANGED } from "@/lib/cloud";
import { ChangeProposal } from "@/components/ChangeProposal";
import { clearSchedule, listTasks, setSchedule } from "@/lib/tasks";
import {
  DAY_NAMES,
  SCHEDULE_NODE,
  composeSchedule,
  describeSchedule,
  firstSteps,
  parseSchedule,
  scheduleNodeData,
  scheduleNodeLine,
  scheduleOnSave,
} from "@/lib/schedule";
import { RecipesPanel } from "@/components/RecipesPanel";
import { ComputerStepPanel, stopComputerWrites } from "@/components/ComputerStepPanel";
import { RunPanel, StepText } from "@/components/RunPanel";
import { getSending, setSending } from "@/lib/capabilities";
import { cannotStartAt, leftWaiting, newRun, runFromRecord, runReducer, stepsFrom, tookBack as runTookBack } from "@/lib/run-view";

const ICONS = {
  "pencil-line": PencilLine,
  "arrow-up-right": ArrowUpRight,
  globe: Globe,
  "file-search": FileSearch,
  "file-pen": FilePen,
  code: Code,
  inbox: Inbox,
  send: Send,
  "app-window": AppWindow,
  camera: Camera,
  brain: Brain,
  "shopping-cart": ShoppingCart,
  "layout-grid": LayoutGrid,
  table: TableIcon,
  search: Search,
  plus: Plus,
  pencil: Pencil,
  trash: Trash2,
  play: Play,
  "mouse-pointer-click": MousePointerClick,
};

const STATUS_RING = {
  running: "ring-2 ring-amber-400 animate-pulse",
  finished: "ring-2 ring-emerald-500",
  failed: "ring-2 ring-destructive",
  skipped: "opacity-40",
};

/**
 * One ability as a canvas node: icon, title, status ring while running, and
 * the first line of its guidance. Ports are untyped visually — the wiring
 * rule (outputs ∩ inputs ≠ ∅) is enforced on connect and again server-side.
 */
/** The kinds of step by id, for a canvas node: the library draws a node
 *  from its data alone, and what a node shows of its prompt needs the
 *  step's template (stepSaid). */
const StepKinds = createContext(new Map());
/** The cloud models a step can be set to, by id: a step drawn on the
 *  canvas says where it sends, and the canvas is handed nothing else. */
const StepModels = createContext(new Map());

/**
 * Starting a run at one step, for the button a step shows when it is
 * pointed at: `start(id)` runs that step and the ones after it, `why(id)`
 * is the reason it cannot (or ""), and `off` is true while nothing may be
 * started. Null where the canvas runs nothing (a plan's steps, a canvas
 * being handed back to a conversation).
 */
const StepRun = createContext(null);

function AbilityNode({ id, data, selected }) {
  const Icon = ICONS[data.icon] ?? Sparkles;
  const kinds = useContext(StepKinds);
  const models = useContext(StepModels);
  const stepRun = useContext(StepRun);
  const why = stepRun ? stepRun.why(id) : "";
  return (
    <div
      className={`group relative w-44 rounded-lg border bg-background px-3 py-2 text-left shadow-sm ${
        STATUS_RING[data.status] ?? ""
      } ${selected ? "border-foreground/40" : ""}`}
    >
      {stepRun && !stepRun.off && (
        // Shown when the step is pointed at, picked, or reached with the
        // keyboard. `nodrag` keeps the press from starting a drag of the
        // step. A step that cannot be started from says why when pressed:
        // a dimmed button with no reason is a dead end.
        <button
          type="button"
          className={`nodrag nopan absolute -right-2.5 -top-2.5 flex size-6 items-center justify-center rounded-full border bg-background shadow-sm transition-opacity hover:bg-muted focus-visible:opacity-100 group-hover:opacity-100 ${
            selected ? "opacity-100" : "opacity-0"
          } ${why ? "text-muted-foreground" : ""}`}
          aria-label="Run from this step"
          aria-disabled={why ? true : undefined}
          title={why || "Run from this step: it and the steps after it run. The steps before it keep the output shown."}
          onClick={(e) => {
            e.stopPropagation();
            stepRun.start(id);
          }}
          data-testid="step-run-from"
        >
          <Play className="size-3" />
        </button>
      )}
      <Handle type="target" position={Position.Left} className="!bg-muted-foreground" />
      <div className="flex items-center gap-1.5">
        {data.status === "running" ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin" />
        ) : (
          <Icon className="size-3.5 shrink-0" />
        )}
        <span className="truncate text-xs font-medium">{data.title}</span>
      </div>
      <p className="mt-1 line-clamp-2 text-[10px] leading-tight text-muted-foreground">
        {data.computerApp ? `${data.computerApp}: ` : ""}
        {stepSaid(kinds.get(data.abilityId), data.prompt).words}
      </p>
      {sendMark(data.send) ? (
        // Said on the step itself: a run of this one sends mail, or tells
        // the person, with nobody opening a panel to find that out.
        <p className="mt-1 flex items-center gap-1 text-[10px] font-medium leading-tight" data-testid="step-send-mark">
          <ArrowUpRight className="size-3 shrink-0" />
          <span className="truncate">{sendMark(data.send)}</span>
        </p>
      ) : null}
      {data.model ? (
        // Said on the step itself: this one leaves the computer every
        // time it runs, and nobody opens a panel to find that out.
        <p className="mt-1 flex items-center gap-1 text-[10px] font-medium leading-tight" data-testid="step-sends">
          <ArrowUpRight className="size-3 shrink-0" />
          <span className="truncate">Sends to {models.get(data.model)?.name ?? "a cloud model"}</span>
        </p>
      ) : null}
      <Handle type="source" position={Position.Right} className="!bg-muted-foreground" />
    </div>
  );
}

const KIND_LABEL = { applescript: "AppleScript", shell: "shell", python: "Python" };

/**
 * One step of a computer plan on the canvas: what it does, which
 * interpreter runs it, and the first line of the text that runs.
 *
 * A plan is not an automation underneath -- its steps are scripts, run in
 * order by the plan's own approval, where an automation's are agents. It
 * is laid out here as steps all the same, because this is where a person
 * changes a list of steps: by hand, or by asking and seeing what would
 * change. The handles are for show: a plan's order is its only wiring.
 *
 * Steps go top to bottom. Left to right, in the app's own window the
 * canvas beside the step panel is about 330 points wide: three steps
 * fitted only at half size and a fourth was cut off at both edges.
 */
function ScriptNode({ data, selected }) {
  return (
    <div
      className={`w-60 rounded-lg border bg-background px-3 py-2 text-left shadow-sm ${
        selected ? "border-foreground/40" : ""
      }`}
    >
      <Handle type="target" position={Position.Top} isConnectable={false} className="!bg-muted-foreground" />
      <div className="flex items-center gap-1.5">
        <SquareTerminal className="size-3.5 shrink-0" />
        <span className="truncate text-xs font-medium">
          {data.index}. {data.summary || "(no summary)"}
        </span>
      </div>
      <p className="mt-1 truncate font-mono text-[10px] leading-tight text-muted-foreground">
        {KIND_LABEL[data.kind ?? "applescript"]} · {String(data.script ?? "").split("\n")[0]}
      </p>
      <Handle type="source" position={Position.Bottom} isConnectable={false} className="!bg-muted-foreground" />
    </div>
  );
}

/** A plan's steps as canvas nodes, top to bottom in the order they run. */
function planNodes(steps) {
  return steps.map((step, i) => ({
    id: `s${i + 1}`,
    type: "script",
    position: { x: 40, y: 40 + i * 84 },
    draggable: false,
    data: { index: i + 1, summary: step.summary ?? "", script: step.script ?? "", kind: step.kind ?? "applescript" },
  }));
}
// A short plan is not blown up to fill the canvas: past full size its
// steps ran under the zoom buttons in the corner.
const PLAN_FIT = [{}, { maxZoom: 1 }];
/** Why an agent step cannot go into a computer plan, said when one is picked. */
const agentStepNote = (ability) =>
  `${ability.title} is an agent step. A computer plan runs scripts only, so it cannot be added to this plan. It can be a step of an automation.`;
const planEdges = (nodes) =>
  nodes.slice(1).map((n, i) => ({ id: `${nodes[i].id}-${n.id}`, source: nodes[i].id, target: n.id }));
/** What the canvas may change of a plan's steps by itself: which one is
 *  picked, and the size it measured. Never a position or a removal. */
const PLAN_CHANGES = new Set(["select", "dimensions"]);
const planSteps = (nodes) => nodes.map((n) => ({ summary: n.data.summary, script: n.data.script, kind: n.data.kind }));

/**
 * When the automation runs by itself. Drawn on the canvas, and not a step:
 * it is held apart from the steps (`schedNode`), never saved or run with
 * them, and what it holds is written as the automation's schedule when
 * the automation is saved (lib/schedule.js).
 */
function ScheduleNode({ data, selected }) {
  return (
    <div
      data-testid="schedule-node"
      className={`w-44 rounded-lg border border-dashed bg-background px-3 py-2 text-left shadow-sm ${
        selected ? "border-foreground/40" : ""
      }`}
    >
      <div className="flex items-center gap-1.5">
        <Clock className="size-3.5 shrink-0" />
        <span className="truncate text-xs font-medium">Schedule</span>
      </div>
      <p className="mt-1 line-clamp-2 text-[10px] leading-tight text-muted-foreground">{scheduleNodeLine(data)}</p>
      <Handle type="source" position={Position.Right} isConnectable={false} className="!bg-muted-foreground" />
    </div>
  );
}

/** The Schedule node placed left of the steps it starts. */
const scheduleFlowNode = (stepNodes, data) => {
  const placed = stepNodes.filter((n) => n.position);
  return {
    id: SCHEDULE_NODE,
    type: "schedule",
    position: {
      x: (placed.length ? Math.min(...placed.map((n) => n.position.x)) : 0) - 240,
      y: placed.length ? Math.min(...placed.map((n) => n.position.y)) : 0,
    },
    data,
  };
};

const nodeTypes = { ability: AbilityNode, script: ScriptNode, schedule: ScheduleNode };

function agoShort(ts) {
  if (!ts) return null;
  const days = Math.floor((Date.now() - ts) / 86_400_000);
  if (days < 1) return "today";
  if (days === 1) return "yesterday";
  return days < 30 ? `${days}d ago` : `${Math.floor(days / 30)}mo ago`;
}

/** Column-per-topological-rank layout for composed graphs; no layout dep. */
function layout(nodes, edges) {
  const rank = new Map(nodes.map((n) => [n.id, 0]));
  for (let pass = 0; pass < nodes.length; pass++) {
    for (const e of edges) {
      rank.set(e.to, Math.max(rank.get(e.to) ?? 0, (rank.get(e.from) ?? 0) + 1));
    }
  }
  const perRank = new Map();
  return nodes.map((n) => {
    const r = rank.get(n.id) ?? 0;
    const row = perRank.get(r) ?? 0;
    perRank.set(r, row + 1);
    return { ...n, position: n.position ?? { x: 40 + r * 230, y: 40 + row * 120 } };
  });
}

/** The steps that use a connected account, and so can be told whose. */
const ACCOUNT_STEPS = new Set(["read-email", "send-email", "calendar"]);
/** The steps that write a message for the person to send. */
const MESSAGE_STEPS = new Set(["send-email", "read-email"]);

/** Steps handed back to the card they came from, or word that a save kept
 *  the card's run. From the editor's own window the card is in another
 *  window, so the main process carries it. */
const toChat = (windowed, name, detail) => {
  if (windowed && window.maple?.automationsToChat) window.maple.automationsToChat(name, detail);
  else window.dispatchEvent(new CustomEvent(name, { detail }));
};

export function PipelinesDialog({ open, onOpenChange, abilities = [], categories = [], showRecipes = false, draft = null, windowed = false }) {
  const [saved, setSaved] = useState([]);
  const [view, setView] = useState("list"); // list | canvas
  const [current, setCurrent] = useState(null); // {id?, name, vouched?}
  const [nodes, setNodes] = useState([]);
  const [edges, setEdges] = useState([]);
  const [selectedNode, setSelectedNode] = useState(null);
  // The Schedule node, when the canvas has one, and whether the person
  // took one off this canvas (which is what clears a schedule on save).
  const [schedNode, setSchedNode] = useState(null);
  const [schedGone, setSchedGone] = useState(false);
  const [prompt, setPrompt] = useState("");
  // Inline, not window.prompt(): Electron does not implement prompt(), and
  // the throw happened outside every catch — Save and Run silently did
  // nothing, which is the worst possible shape for a button.
  const [name, setName] = useState("");
  // The compose prompt rides along as the pipeline's description: it is what
  // lets a saved flow teach the composer once it has run successfully.
  const [composedFrom, setComposedFrom] = useState("");
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [finale, setFinale] = useState("");
  // Run-before-save: a draft runs without a name, and only a canvas that has
  // actually executed can be saved — the same order recipes earn their keep.
  const [hasRun, setHasRun] = useState(false);
  // From run_started: which id to stop, and which run a save should adopt.
  const [stopTarget, setStopTarget] = useState(null);
  const [lastRunId, setLastRunId] = useState(null);
  // Whether a person's Send works on this computer, for the note on a
  // step that writes a message. Read when the editor opens and again when
  // the switch is pressed anywhere (a card, Settings).
  const [sendSwitch, setSendingNow] = useState(null);
  const [sendingBusy, setSendingBusy] = useState(false);
  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    const look = () => getSending().then((s) => alive && setSendingNow(s));
    look();
    window.addEventListener("enio:sending-changed", look);
    return () => {
      alive = false;
      window.removeEventListener("enio:sending-changed", look);
    };
  }, [open]);
  // Whether the run under way was started at a later step. A ref: the
  // run's events are heard by a function made when the run began.
  const partRun = useRef(false);
  // The run the panel under the canvas shows (lib/run-view.js): the one
  // in flight, the one that just ended, or a past one picked from the
  // list. What each step said, made and left waiting is read there, so
  // "where did my document go" and "where is the message it wrote" have
  // an answer on the screen that ran it.
  const [runShown, setRunShown] = useState(null);
  const [pastRuns, setPastRuns] = useState([]);
  const [runOpen, setRunOpen] = useState(true);
  // null = not asked yet, [] = asked and nothing found — the empty answer is
  // still an answer and deserves its own line.
  const [drafts, setDrafts] = useState(null);
  const [suggesting, setSuggesting] = useState(false);
  // The list view's second face: the saved scripts a flow's steps can reach
  // for. Both tabs hold things that RUN — know-how moved out to its own
  // surface, because a skill informs and cannot act.
  const [tab, setTab] = useState("automations");
  // A computer plan opened from the conversation, being changed here:
  // { id, summary, request }. Its steps are on the canvas as script
  // nodes. Null whenever the canvas holds an automation.
  const [planEdit, setPlanEdit] = useState(null);
  // A change asked for in words. `proposal` is what came back, held
  // beside the canvas until it is approved or discarded; `undoStack` is
  // the canvas as it was before each approved change.
  const [changeText, setChangeText] = useState("");
  const [proposal, setProposal] = useState(null);
  const [revising, setRevising] = useState(false);
  const [undoStack, setUndoStack] = useState([]);
  const [stepTest, setStepTest] = useState(null); // { id, ok, output } | { id, running: true }
  // Bumped whenever the canvas is given something else to show. A change
  // that was asked for, approved or kept for reverting belongs to the
  // canvas it was made on: carried over, "Revert" on automation B put
  // automation A's steps there, and Update then saved them under B's name.
  // Said when an agent step is picked while a computer plan is open.
  const [paletteNote, setPaletteNote] = useState("");
  // Asked once when a changed plan is about to be closed (below, close()).
  const [leaving, setLeaving] = useState(false);
  // Set by every way out that was already answered, so the window's own
  // close is not asked about a second time (see `hold`, below).
  const leavingRef = useRef(false);
  const canvasToken = useRef(0);
  // The canvas fits its view once, when it opens. A step that an approved
  // change added was laid out past the right edge, so the change the
  // person had just approved was the one thing they could not see.
  const flow = useRef(null);
  const [refit, setRefit] = useState(0);
  useEffect(() => {
    if (refit > 0) flow.current?.fitView({ duration: 200, ...PLAN_FIT[planEdit ? 1 : 0] });
    // Only an approved, reverted or added step asks for this; opening a
    // plan fits through the canvas's own first fit.
  }, [refit]);
  // The canvas is given less room, or more, when the panel under it opens
  // or shuts, and the canvas fits only when asked: without this a run's
  // first effect was to push the steps it was running out of sight.
  const panelUp = Boolean(runShown) && !planEdit;
  useEffect(() => {
    if (view !== "canvas") return undefined;
    // On the next frame, when the layout has moved. The library queues a
    // fit and makes it a frame or two later, with the size the canvas has
    // by then.
    const frame = requestAnimationFrame(() => flow.current?.fitView({ duration: 200, ...PLAN_FIT[planEdit ? 1 : 0] }));
    return () => cancelAnimationFrame(frame);
  }, [panelUp, runOpen]);
  const leaveCanvas = useCallback(() => {
    canvasToken.current += 1;
    setSchedNode(null);
    setSchedGone(false);
    // A script being written for a step of this canvas is for nobody now.
    stopComputerWrites();
    setPaletteNote("");
    setLeaving(false);
    setProposal(null);
    setUndoStack([]);
    setChangeText("");
    setRevising(false);
    setStepTest(null);
    // A run belongs to the canvas it ran on.
    setRunShown(null);
    setPastRuns([]);
  }, []);
  // pipelineId -> its auto-schedule task; user-named CLI tasks never land here.
  const [schedules, setSchedules] = useState({});
  const [schedulerRunning, setSchedulerRunning] = useState(true);
  // The inline schedule editor: repeat + time, never a cron field. Cron is
  // the storage format; composeSchedule writes it out of sight.
  const [editorFor, setEditorFor] = useState(null);
  const [editRepeat, setEditRepeat] = useState("daily");
  const [editTime, setEditTime] = useState("09:00");
  const [editDays, setEditDays] = useState([1]);
  const [editDom, setEditDom] = useState(1);
  // The automation the delete dialog is asking about: { id, name, sched }.
  // Every delete asks. It used to be one click for an automation with no
  // schedule, and for a scheduled one a second click on a bin whose only
  // warning was its tooltip; the owner asked for a confirmation, the same
  // one deleting an app has. Deleting takes the runs and the schedule too.
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const counter = useRef(0);
  /** Changes one step's data, for a press whose answer comes later. Once the
   *  canvas has been left the answer is for a canvas nobody has open, and an
   *  id like "n1" may be another automation's step by then. */
  const stepPatcher = useCallback((id) => {
    const token = canvasToken.current;
    return (fields) => {
      if (canvasToken.current !== token) return;
      setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...fields } } : n)));
    };
  }, []);
  useEffect(() => {
    if (!open) stopComputerWrites();
  }, [open]);

  const byId = useMemo(() => new Map(abilities.map((a) => [a.id, a])), [abilities]);
  // The connected accounts, for the picker on a step that uses one. Asked
  // for each time the dialog opens: accounts are connected and removed in
  // another panel while this one is closed.
  const [accounts, setAccounts] = useState([]);
  // Whether the list is known. Until it is, a step's stored account cannot
  // be called "no longer connected": it has simply not been looked up yet.
  const [accountsKnown, setAccountsKnown] = useState(false);
  useEffect(() => {
    if (!open) return;
    setAccountsKnown(false);
    listAccounts()
      .then((d) => {
        // Only the kind a step can use: an account connected another way
        // is listed in Connections and cannot run a step.
        setAccounts((d.accounts ?? []).filter((a) => a.provider === "appsscript"));
        setAccountsKnown(true);
      })
      .catch(() => setAccounts([]));
  }, [open]);
  // The person's own apps, for the picker on a step that names one: the
  // ones that keep something for a step in an app, the ones that do
  // something for the step that runs one (appsForStep). Asked for each time the dialog opens, as the accounts
  // are: apps are added and deleted in another panel.
  const [ownApps, setOwnApps] = useState([]);
  const [ownAppsKnown, setOwnAppsKnown] = useState(false);
  useEffect(() => {
    if (!open) return;
    setOwnAppsKnown(false);
    listApps()
      .then((d) => {
        setOwnApps(d.apps ?? []);
        setOwnAppsKnown(true);
      })
      .catch(() => setOwnApps([]));
  }, [open]);
  // "chat" is the launcher's tile for a plain conversation; as a step it is Prompt.
  const palette = abilities.filter((a) => a.id !== "chat" && !a.paletteHidden);

  const refresh = useCallback(() => {
    listPipelines().then(setSaved).catch(() => setSaved([]));
    listTasks()
      .then((d) => {
        setSchedulerRunning(d.schedulerRunning !== false);
        const map = {};
        for (const t of d.tasks ?? []) {
          // isAutoSchedule is the server's claim check: a user's own
          // "auto-daily" CLI task must not surface as a chip here.
          if (t.isAutoSchedule) map[t.name.slice("auto-".length)] = t;
        }
        setSchedules(map);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (open) {
      refresh();
      setView("list");
      setTab("automations");
      setError("");
      setFinale("");
      setDrafts(null);
      setEditorFor(null);
      setConfirmDelete(null);
      setPlanEdit(null);
      leaveCanvas();
    }
  }, [open, refresh, leaveCanvas]);

  /** Opens the editor seeded from the existing schedule, or sane defaults. */
  const openScheduleEditor = (pipelineId, existingCron) => {
    const form = existingCron ? parseSchedule(existingCron) : null;
    setEditRepeat(form?.repeat ?? "daily");
    setEditTime(form?.time ?? "09:00");
    setEditDays(form?.days?.length ? form.days : [1]);
    setEditDom(form?.dayOfMonth ?? 1);
    setEditorFor((prior) => (prior === pipelineId ? null : pipelineId));
  };

  const saveSchedule = async (pipelineId) => {
    const cron = composeSchedule({
      repeat: editRepeat,
      time: editTime,
      days: editDays,
      dayOfMonth: editDom,
    });
    if (!cron) {
      setError("Pick at least one day.");
      return;
    }
    setError("");
    try {
      await setSchedule(pipelineId, cron);
      setEditorFor(null);
      refresh();
    } catch (err) {
      setError(String(err?.message ?? err));
    }
  };

  const unschedule = async (pipelineId) => {
    setError("");
    try {
      await clearSchedule(pipelineId);
      setEditorFor(null);
      refresh();
    } catch (err) {
      setError(String(err?.message ?? err));
    }
  };

  const toggleEditDay = (day) => {
    setEditDays((prior) =>
      prior.includes(day) ? prior.filter((d) => d !== day) : [...prior, day],
    );
  };

  /** Server graph → React Flow state. The ability's title/icon ride in
   *  node.data so the canvas needs no lookups while dragging. */
  const toFlow = useCallback(
    (pipelineNodes, pipelineEdges) => {
      // An automation's graph is going onto the canvas: whatever plan was
      // being changed here is no longer what it shows.
      setPlanEdit(null);
      const flowNodes = layout(
        pipelineNodes.map((n) => ({
          id: n.id,
          type: "ability",
          position: n.position,
          data: {
            abilityId: n.abilityId,
            title: byId.get(n.abilityId)?.title ?? n.abilityId,
            icon: byId.get(n.abilityId)?.icon,
            prompt: n.prompt,
            account: n.account,
            app: n.app,
            view: n.view,
            model: n.model,
            send: n.send,
            subject: n.subject,
            // A step in an app on this computer: which app, and the
            // scripts that were written and tried for it.
            computerApp: n.computerApp,
            scripts: n.scripts,
            status: null,
          },
        })),
        pipelineEdges,
      );
      setNodes(flowNodes);
      setEdges(pipelineEdges.map((e) => ({ id: `${e.from}-${e.to}`, source: e.from, target: e.to })));
    },
    [byId],
  );

  // A plan handed over from the conversation lands on the canvas as the
  // same fresh draft a compose here produces: unnamed, not yet run, with the
  // request kept as its description. It runs after the reset-on-open effect
  // above, which is what lets it win the view when both fire together.
  const draftNonce = draft?.nonce ?? null;
  // A computer plan handed over from its card: its steps go on the canvas
  // as steps, to be changed and handed back. It is not run from here and
  // not saved from here; both stay with the plan's own approval.
  useEffect(() => {
    if (!open || !draft?.plan || !draft?.steps?.length) return;
    setNodes(planNodes(draft.steps));
    setEdges([]);
    setPlanEdit(draft.plan);
    setCurrent({ name: "" });
    setName("");
    setHasRun(false);
    setLastRunId(null);
    setSelectedNode(null);
    leaveCanvas();
    setView("canvas");
  }, [open, draftNonce]);
  useEffect(() => {
    if (!open || !draft?.nodes?.length) return;
    toFlow(
      draft.nodes.map((n) => ({
        id: n.id,
        abilityId: n.abilityId,
        prompt: n.prompt,
        account: n.account,
        app: n.app,
        view: n.view,
        computerApp: n.computerApp,
        scripts: n.scripts,
        position: undefined,
      })),
      draft.edges ?? [],
    );
    setComposedFrom(draft.request ?? "");
    setPrompt(draft.request ?? "");
    setCurrent({ name: "" });
    setName("");
    // A plan that just ran in the conversation arrives with that run: it
    // has been seen to work, so it can be saved without running it again
    // here, and the save adopts the run so the automation is born vouched.
    setHasRun(Boolean(draft.runId));
    setLastRunId(draft.runId ?? null);
    setSelectedNode(null);
    leaveCanvas();
    setView("canvas");
    // Keyed on the nonce alone: it is what says "a new draft arrived".
    // toFlow changes whenever the abilities list reloads, and re-running on
    // that would wipe edits already made on the canvas.
  }, [open, draftNonce]);

  const fromFlow = useCallback(
    () => ({
      nodes: nodes.map((n) => ({
        id: n.id,
        abilityId: n.data.abilityId,
        prompt: n.data.prompt,
        // Left out when not set, so a step with no choice stays a step
        // with no field.
        ...(n.data.account ? { account: n.data.account } : {}),
        // The same for the app a step is in. Not sent for an app's own
        // automation: there the step is in that app, whatever it says.
        ...(n.data.app && !current?.app ? { app: n.data.app } : {}),
        ...(n.data.view ? { view: n.data.view } : {}),
        // The cloud model a Summarize step is set to. Never for an app's
        // own automation, whose steps stay on this computer.
        ...(n.data.model && !current?.app ? { model: n.data.model } : {}),
        // What becomes of a mail step's message, when the person said.
        ...(isSendChoice(n.data.send) && MESSAGE_STEPS.has(n.data.abilityId) ? { send: n.data.send } : {}),
        // The subject the person gave the step's message, as one line.
        ...(subjectOf(n.data.subject) && MESSAGE_STEPS.has(n.data.abilityId) ? { subject: subjectOf(n.data.subject) } : {}),
        ...(n.data.computerApp ? { computerApp: n.data.computerApp } : {}),
        // The scripts as the panel holds them, and nothing the panel keeps
        // beside them: whether one is being tried is not part of the step.
        ...(Array.isArray(n.data.scripts) && n.data.scripts.length > 0
          ? { scripts: n.data.scripts.map((st) => ({ summary: st.summary ?? "", script: st.script ?? "", kind: st.kind ?? "applescript" })) }
          : {}),
        position: n.position,
      })),
      edges: edges.map((e) => ({ from: e.source, to: e.target })),
    }),
    [nodes, edges, current?.app],
  );

  // A plan opened from a conversation is here to be changed or kept, not
  // run: it runs in the thread it was asked in, and that is where its
  // answer goes. So this hands the graph back instead of offering Run —
  // running it here left the conversation without a reply.
  const fromChat = Boolean(draft?.id) && !current?.id;
  const useInChat = () => {
    const g = fromFlow();
    toChat(windowed, "enio:flow-edited", {
      id: draft.id,
      nodes: g.nodes.map((n) => ({
        id: n.id,
        abilityId: n.abilityId,
        prompt: n.prompt,
        ...(n.account ? { account: n.account } : {}),
        ...(n.app ? { app: n.app } : {}),
        ...(n.view ? { view: n.view } : {}),
        ...(n.computerApp ? { computerApp: n.computerApp } : {}),
        ...(n.scripts ? { scripts: n.scripts } : {}),
        title: byId.get(n.abilityId)?.title ?? n.abilityId,
      })),
      edges: g.edges,
    });
    onOpenChange(false);
  };

  // ---- a plan on the canvas ------------------------------------------------
  const renumber = (ns) => planNodes(planSteps(ns));
  const editStep = (id, patch) =>
    setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)));
  const moveStep = (id, by) => {
    setNodes((ns) => {
      const at = ns.findIndex((n) => n.id === id);
      const to = at + by;
      if (at < 0 || to < 0 || to >= ns.length) return ns;
      const steps = planSteps(ns);
      [steps[at], steps[to]] = [steps[to], steps[at]];
      return planNodes(steps);
    });
    // Ids follow position, so the step that moved has another one now.
    setSelectedNode((cur) => {
      const n = Number(String(cur ?? "").slice(1)) + by;
      return Number.isFinite(n) && n >= 1 ? `s${n}` : null;
    });
    setStepTest(null);
  };
  const removeStep = (id) => {
    setNodes((ns) => renumber(ns.filter((n) => n.id !== id)));
    setSelectedNode(null);
    setStepTest(null);
  };
  const addStep = (kind = "shell") => {
    setPaletteNote("");
    setNodes((ns) => planNodes([...planSteps(ns), { summary: "New step", script: "", kind }]));
    setSelectedNode(`s${nodes.length + 1}`);
    setRefit((n) => n + 1);
  };
  const testStep = async (node) => {
    setStepTest({ id: node.id, running: true });
    try {
      const out = await testPlanStep(planEdit.id, node.data.index - 1, node.data.script, node.data.kind);
      setStepTest({ id: node.id, ok: out.ok, output: out.output });
    } catch (err) {
      setStepTest({ id: node.id, ok: false, output: String(err?.message ?? err) });
    }
  };
  /** Hand the changed steps back to the plan's card, where it is run. */
  const usePlanInChat = () => {
    toChat(windowed, "enio:plan-edited", { id: planEdit.id, steps: planSteps(nodes).filter((s) => s.script.trim()) });
    setLeaving(false);
    leavingRef.current = true;
    onOpenChange(false);
  };
  // A plan's changes live only here until "Use in chat". Back, the close
  // button and a click outside all threw them away without a word, an
  // approved change included; leaving a changed plan is asked about once.
  const planChanged =
    Boolean(planEdit) &&
    JSON.stringify(planSteps(nodes)) !==
      JSON.stringify((draft?.steps ?? []).map((st) => ({ summary: st.summary ?? "", script: st.script ?? "", kind: st.kind ?? "applescript" })));
  const close = () => {
    if (running) return;
    if (planChanged && !leaving) setLeaving(true);
    else {
      setLeaving(false);
      leavingRef.current = true;
      onOpenChange(false);
    }
  };
  // In its own window the way out is the window's close button, which
  // asks nobody. A changed plan is asked about once there too: the first
  // close is held and the same line is shown; the second goes through.
  const heldRef = useRef(false);
  heldRef.current = planChanged && !leaving;
  useEffect(() => {
    if (!windowed) return undefined;
    const hold = (event) => {
      if (leavingRef.current || !heldRef.current) return;
      event.preventDefault();
      event.returnValue = false;
      setLeaving(true);
    };
    window.addEventListener("beforeunload", hold);
    return () => window.removeEventListener("beforeunload", hold);
  }, [windowed]);

  // ---- a change asked for in words -----------------------------------------
  /** Ask for the change and hold what comes back beside the canvas. */
  const previewChange = async () => {
    const instruction = changeText.trim();
    if (!instruction || nodes.length === 0 || running || revising) return;
    const token = canvasToken.current;
    setRevising(true);
    setError("");
    try {
      if (planEdit) {
        const before = planSteps(nodes);
        const after = await revisePlanSteps(planEdit.id, before, instruction);
        if (token !== canvasToken.current) return;
        setProposal({ kind: "plan", instruction, rows: planChanges(before, after), after });
      } else {
        const before = fromFlow();
        const after = await revisePipelineGraph(
          { nodes: before.nodes, edges: before.edges },
          instruction,
        );
        if (token !== canvasToken.current) return;
        // A new step that nothing here can feed and that feeds nothing is
        // left unwired by the server, never wired wrongly. Said on its
        // row: unsaid, it looked connected in a list and ran on its own.
        const wired = new Set(after.edges.flatMap((e) => [e.from, e.to]));
        const rows = automationChanges(before.nodes, after.nodes).map((row) =>
          row.status === "added" && after.nodes.length > 1 && !wired.has(row.after.id) ? { ...row, unwired: true } : row,
        );
        setProposal({
          kind: "automation",
          instruction,
          rows,
          wiringChanged: edgesDiffer(before.edges, after.edges),
          after,
        });
      }
    } catch (err) {
      if (token === canvasToken.current) setError(String(err?.message ?? err));
    } finally {
      if (token === canvasToken.current) setRevising(false);
    }
  };
  /** Take the proposal: the canvas becomes it, and the canvas as it was is
   *  kept so the change can be reverted. */
  const approveChange = () => {
    if (!proposal || running) return;
    setUndoStack((stack) => [...stack, { nodes, edges, hasRun, lastRunId }]);
    if (proposal.kind === "plan") {
      setNodes(planNodes(proposal.after));
    } else {
      // A step put in the middle has no place of its own, and laid out by
      // itself it landed exactly on the step it displaced, hidden under
      // it. When steps were added the whole graph is laid out again.
      const added = proposal.rows.some((r) => r.status === "added");
      toFlow(
        added ? proposal.after.nodes.map((n) => ({ ...n, position: undefined })) : proposal.after.nodes,
        proposal.after.edges,
      );
      // Changed since it last ran: it has not been seen to work as it is.
      setHasRun(false);
      setLastRunId(null);
    }
    setSelectedNode(null);
    setStepTest(null);
    setProposal(null);
    setChangeText("");
    setRefit((n) => n + 1);
  };
  const revertChange = () => {
    const last = undoStack.at(-1);
    if (!last) return;
    setNodes(last.nodes);
    setEdges(last.edges);
    setHasRun(last.hasRun);
    setLastRunId(last.lastRunId);
    setUndoStack((stack) => stack.slice(0, -1));
    setSelectedNode(null);
    setStepTest(null);
    setRefit((n) => n + 1);
  };

  // Who answers the conversation, which is who Compose offers to ask. A
  // cloud model is never asked by Compose alone: the press shows what
  // would be sent, and Send is the press that sends it.
  const [writer, setWriter] = useState(null);
  // Enio's own model as it is named now, and the cloud models that hold a
  // key: what a Summarize step's Model menu lists.
  const [ownModel, setOwnModel] = useState("");
  const [stepModels, setStepModels] = useState([]);
  const stepModelsById = useMemo(() => new Map(stepModels.map((m) => [m.id, m])), [stepModels]);
  const [outgoing, setOutgoing] = useState(null);
  const sending = useRef(null);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!open) return undefined;
    let on = true;
    const read = () =>
      listWriters().then(
        ({ authors, current }) => {
          if (!on) return;
          setWriter(authors.find((a) => a.id === current && a.kind === "api") ?? null);
          setOwnModel(authors.find((a) => a.kind !== "api")?.model ?? "");
          setStepModels(authors.filter((a) => a.kind === "api"));
        },
        () => on && setWriter(null),
      );
    read();
    window.addEventListener(CLOUD_CHANGED, read);
    return () => {
      on = false;
      window.removeEventListener(CLOUD_CHANGED, read);
    };
  }, [open]);

  const lookFirst = async () => {
    if (!prompt.trim() || !writer) return;
    setBusy(true);
    setError("");
    try {
      const preview = await previewAutomation(prompt);
      setOutgoing({ text: preview.text, shown: preview.shown, prompt, by: writer });
    } catch (err) {
      setError(String(err?.message ?? err));
    } finally {
      setBusy(false);
    }
  };

  const compose = async (cloud = null) => {
    if (!prompt.trim()) return;
    leaveCanvas();
    setBusy(true);
    setError("");
    try {
      let draft;
      if (cloud) {
        sending.current = new AbortController();
        setAsking(true);
        draft = await draftAutomation(cloud.prompt, cloud.by.id, cloud.shown, sending.current.signal);
      } else {
        draft = await composePipeline(prompt);
      }
      if (!draft.ok) throw new Error(draft.reason);
      setOutgoing(null);
      toFlow(
        draft.nodes.map((n) => ({ ...n, position: undefined })),
        draft.edges,
      );
      setComposedFrom(prompt.trim());
      // A compose is always a fresh draft. Keeping stale editing state here
      // meant a compose after opening a saved pipeline silently overwrote
      // that pipeline on save, under its old name.
      setCurrent({ name: "" });
      setName("");
      setHasRun(false);
      setLastRunId(null);
      setView("canvas");
    } catch (err) {
      setError(sending.current?.signal.aborted ? "Stopped. Nothing was drafted." : String(err?.message ?? err));
    } finally {
      sending.current = null;
      setAsking(false);
      setBusy(false);
    }
  };

  /** The wiring rule, enforced at the moment of connection so an impossible
   *  chain cannot even be drawn — the same rule the server re-checks. */
  const isValidConnection = useCallback(
    (conn) => {
      const from = byId.get(nodes.find((n) => n.id === conn.source)?.data.abilityId);
      const to = byId.get(nodes.find((n) => n.id === conn.target)?.data.abilityId);
      if (!from || !to) return false;
      return from.outputs.some((p) => to.inputs.includes(p));
    },
    [nodes, byId],
  );

  const addAbilityNode = (ability) => {
    counter.current += 1;
    const id = `n${Date.now().toString(36)}${counter.current}`;
    setNodes((ns) => [
      ...ns,
      {
        id,
        type: "ability",
        position: { x: 60 + ns.length * 40, y: 60 + ns.length * 40 },
        data: {
          abilityId: ability.id,
          title: ability.title,
          icon: ability.icon,
          prompt: stepStart(ability),
          status: null,
        },
      },
    ]);
  };

  const addSchedule = () => {
    setPaletteNote("");
    // One per automation: picked again, the one that is there is shown.
    setSchedNode(
      (cur) => cur ?? scheduleFlowNode(nodes, scheduleNodeData(current?.id ? (schedules[current.id]?.schedule ?? null) : null)),
    );
    setSchedGone(false);
    setSelectedNode(SCHEDULE_NODE);
    setRefit((n) => n + 1);
  };
  const removeSchedule = () => {
    setSchedNode(null);
    setSchedGone(true);
    setSelectedNode((cur) => (cur === SCHEDULE_NODE ? null : cur));
  };
  const patchSchedule = (patch) =>
    setSchedNode((cur) => cur && { ...cur, data: { ...cur.data, form: { ...cur.data.form, ...patch }, changed: true } });

  const persist = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Give the automation a name first.");
      return null;
    }
    setBusy(true);
    setError("");
    try {
      const graph = fromFlow();
      const adopting = !current?.id && lastRunId ? lastRunId : null;
      const pipeline = await savePipeline({
        id: current?.id,
        name: trimmed,
        ...(composedFrom ? { description: composedFrom } : {}),
        // Saving right after a watched draft run brings that run along, so
        // the pipeline arrives already vouched — no ritual second run.
        ...(adopting ? { adoptRunId: adopting } : {}),
        ...graph,
      });
      // Whose it is does not change with a save.
      // Whether it has been seen to work whole is kept across a save of the
      // same automation: the agent still says so (hasSuccessfulRun), and a
      // run started at a later step saves first and then vouches for
      // nothing, which took "Save as skill" away until the editor reopened.
      setCurrent((c) => ({ id: pipeline.id, name: pipeline.name, app: c?.app ?? null, ...(c?.id === pipeline.id && c?.vouched ? { vouched: true } : {}) }));
      setLastRunId(null);
      // A plan's run now vouches for this automation and for nothing else,
      // so its card stops offering it: a second Save there would pass "run
      // it once first" with no run behind it. A reopened card is told by
      // the agent instead (store.ts).
      if (adopting && draft?.id) toChat(windowed, "enio:flow-saved", { id: draft.id, runId: adopting });
      // The Schedule node is written now, by the route the list's chip
      // uses: a schedule belongs to a saved automation. The automation is
      // saved either way; a schedule the agent refuses (no run that
      // worked yet) is said, with the node left as it was.
      const todo = scheduleOnSave(schedNode?.data ?? null, schedules[pipeline.id]?.schedule ?? null, schedGone);
      if (todo?.error) setError(`Saved. ${todo.error}`);
      else if (todo) {
        try {
          if (todo.set) {
            await setSchedule(pipeline.id, todo.set);
            setSchedNode((cur) => cur && { ...cur, data: { ...cur.data, cron: todo.set, changed: false } });
          } else {
            await clearSchedule(pipeline.id);
            setSchedGone(false);
          }
        } catch (err) {
          setError(`Saved, but the schedule was not ${todo.set ? "set" : "removed"}. ${String(err?.message ?? err)}`);
        }
      }
      refresh();
      return pipeline;
    } catch (err) {
      setError(String(err?.message ?? err));
      return null;
    } finally {
      setBusy(false);
    }
  };

  // One press, one answer: a second while the first is being asked would
  // be an Undo of whatever is newest by then.
  const [undoing, setUndoing] = useState(false);
  const takeBack = async (nodeId, wrote) => {
    if (undoing || running || !wrote?.undo) return;
    setUndoing(true);
    let said;
    try {
      await undoChange(wrote.undo.app, wrote.undo.seq, wrote.undo.version);
      said =
        wrote.kind === "added"
          ? `Taken back: ${wrote.title} is not in the app.`
          : wrote.kind === "removed"
            ? `Taken back: ${wrote.title} is in the app again.`
            : `Taken back: ${wrote.title} is as it was.`;
    } catch (err) {
      said = `Not taken back. ${String(err?.message ?? err)}`;
    } finally {
      setUndoing(false);
    }
    setNodes((ns) => ns.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, wrote: null, tookBack: said } } : n)));
    setRunShown((r) => runTookBack(r, nodeId, said));
  };

  const onRunEvent = (event) => {
    // The panel's account of the run, kept beside the rings on the canvas.
    setRunShown((r) => runReducer(r, event, Date.now()));
    if (event.type === "run_started") {
      setStopTarget(event.pipelineId);
      // A run started at a later step is part of a run. It is not the one
      // a save adopts as "seen to work": the last whole run stays that.
      if (!event.from) setLastRunId(event.runId);
      return;
    }
    if (event.nodeId) {
      const status =
        event.type === "node_started"
          ? "running"
          : event.type === "node_finished"
            ? "finished"
            : event.type === "node_failed"
              ? "failed"
              : event.type === "node_skipped"
                ? "skipped"
                : null;
      if (status) {
        setNodes((ns) =>
          ns.map((n) => (n.id === event.nodeId ? { ...n, data: { ...n.data, status } } : n)),
        );
      }
      if (event.type === "node_finished") {
        setNodes((ns) =>
          ns.map((n) =>
            n.id === event.nodeId
              ? { ...n, data: { ...n.data, reply: event.reply, wrote: event.wrote ?? null, tookBack: "" } }
              : n,
          ),
        );
      }
      if (event.type === "node_failed") {
        // Why it failed is said at the step, in the panel. It was also a
        // line over the canvas, which said it twice and pushed the canvas
        // down under the steps it had just fitted.
        setNodes((ns) =>
          ns.map((n) =>
            n.id === event.nodeId ? { ...n, data: { ...n.data, reply: event.error } } : n,
          ),
        );
      }
    }
    if (event.type === "run_finished") {
      // Part of a run vouches for nothing (hasSuccessfulRun): the steps
      // before it were not run.
      if (!partRun.current) {
        setHasRun(true);
        if (event.status === "succeeded") {
          setCurrent((c) => (c?.id ? { ...c, vouched: true } : c));
        }
      }
      // How it ended is the panel's first line (runSummary).
    }
  };

  /** A saved pipeline runs by id (persisting edits first); an unsaved canvas
   *  runs as a draft — proving a flow works comes BEFORE naming it. */
  /** Why a run cannot start at this step, or "". The agent decides; this
   *  is its rule asked early so the step's button can say (run-view.js). */
  // The canvas keeps its lines as source and target; the rule reads them
  // as the automation does, from and to.
  const links = edges.map((e) => ({ from: e.source, to: e.target }));
  const whyNotFrom = (nodeId) => cannotStartAt(nodeId, links, runShown);

  /**
   * `startAt` is a step's id to start there: that step and the ones after
   * it run, and the steps before it are not run again. What flows in from
   * them is their output in the run the panel shows, which the agent reads
   * from its own record of that run. Anything else (the Run button hands
   * its click over) is the whole automation.
   */
  const run = async (startAt) => {
    const startId = typeof startAt === "string" && nodes.some((n) => n.id === startAt) ? startAt : null;
    const only = startId ? stepsFrom(startId, links) : null;
    // The whole canvas from its one first step is the whole run.
    const part = Boolean(only) && only.size < nodes.length;
    if (part) {
      const why = whyNotFrom(startId);
      if (why) {
        setError(why);
        return;
      }
    }
    const from = part ? { nodeId: startId, ...(runShown?.id ? { runId: runShown.id } : {}) } : null;
    let pipelineId = current?.id;
    if (pipelineId) {
      const pipeline = await persist();
      if (!pipeline) return;
      pipelineId = pipeline.id;
    }
    partRun.current = part;
    setRunning(true);
    setFinale("");
    setError("");
    setRunShown(newRun(Date.now(), part ? startId : null, part ? only.size : 0));
    setRunOpen(true);
    // The row a step wrote last time goes with its status: its Undo is for
    // that run, and this one may write another. A step that is not run
    // again keeps what it shows, which is what the others start from.
    setNodes((ns) => ns.map((n) => (part && !only.has(n.id) ? n : { ...n, data: { ...n.data, status: null, wrote: null, tookBack: "" } })));
    try {
      if (pipelineId) await runPipeline(pipelineId, onRunEvent, undefined, from);
      else await runDraft({ ...fromFlow(), ...(from ? { from } : {}) }, onRunEvent);
    } catch (err) {
      setError(String(err?.message ?? err));
    } finally {
      setRunning(false);
      setStopTarget(null);
      refresh();
      // The run just made joins the list the panel picks from. A draft's
      // run is under no saved automation and is listed nowhere.
      if (pipelineId) {
        listRuns(pipelineId)
          .then((runs) => setPastRuns(runs ?? []))
          .catch(() => {});
      }
    }
  };

  /** A step's rings and last output, laid over the canvas from a run. */
  const overlayRun = (record) => {
    setNodes((ns) =>
      ns.map((n) => {
        const r = (record?.nodeResults ?? []).find((x) => x.nodeId === n.id);
        if (!r) return { ...n, data: { ...n.data, status: null, reply: "", wrote: null, tookBack: "" } };
        const status = r.status === "finished" ? "finished" : r.status === "failed" ? "failed" : "skipped";
        return { ...n, data: { ...n.data, status, reply: r.reply || r.error || "", wrote: r.wrote ?? null, tookBack: "" } };
      }),
    );
  };
  /** Another run picked in the panel: the canvas shows that one too. */
  const pickRun = (id) => {
    if (running) return;
    const record = pastRuns.find((r) => r.id === id);
    if (!record) return;
    setRunShown(runFromRecord(record));
    overlayRun(record);
  };

  const stop = async () => {
    if (!stopTarget) return;
    try {
      await stopPipeline(stopTarget);
    } catch (err) {
      setError(String(err?.message ?? err));
    }
  };

  const suggest = async () => {
    setSuggesting(true);
    setError("");
    try {
      setDrafts(await suggestPipelines());
    } catch (err) {
      setError(String(err?.message ?? err));
    } finally {
      setSuggesting(false);
    }
  };

  /** A draft opens unsaved: naming and saving it is the user's act, and the
   *  save is also what makes it teachable once it runs successfully. */
  const openDraft = (draft) => {
    leaveCanvas();
    setCurrent({ name: "" });
    setName("");
    setHasRun(false);
    setLastRunId(null);
    setComposedFrom(draft.title);
    toFlow(draft.nodes, draft.edges);
    setSelectedNode(null);
    setFinale("");
    setError("");
    setView("canvas");
  };

  const openSaved = async (summary) => {
    leaveCanvas();
    try {
      const pipeline = await getPipeline(summary.id);
      // The execution log, read before the canvas is drawn: the latest
      // run is laid over the canvas and written out in the panel under
      // it, so opening an automation answers "what did it do last time"
      // without running anything. Before, because the canvas fits its
      // steps once, to the room it has when it is first drawn: with the
      // panel arriving a moment later the steps were fitted to room the
      // panel then took.
      let runs = [];
      try {
        runs = (await listRuns(pipeline.id)) ?? [];
      } catch {
        /* no runs is not an error */
      }
      // `app` is the app that owns it, when one does: its steps then stay
      // in that app (the palette and the step's App line read it).
      setCurrent({ id: pipeline.id, name: pipeline.name, vouched: summary.vouched === true, app: pipeline.app ?? null });
      setName(pipeline.name);
      setComposedFrom(pipeline.description ?? "");
      setHasRun(false);
      setLastRunId(null);
      toFlow(pipeline.nodes, pipeline.edges);
      // Its schedule, when it has one, is on the canvas with its steps.
      const sched = schedules[pipeline.id];
      setSchedNode(sched ? scheduleFlowNode(pipeline.nodes, scheduleNodeData(sched.schedule)) : null);
      setSelectedNode(null);
      setFinale("");
      setError("");
      setPastRuns(runs);
      const last = runs[0];
      if (last) {
        // Shut unless that run left a message to send: the canvas is what
        // was opened, and one line says how the run went.
        const shown = runFromRecord(last);
        setRunShown(shown);
        setRunOpen(leftWaiting(shown));
        overlayRun(last);
      }
      setView("canvas");
    } catch (err) {
      setError(String(err?.message ?? err));
    }
  };

  const selected = selectedNode ? nodes.find((n) => n.id === selectedNode) : null;
  // What the step panel draws for the selected step is its kind's, as the
  // agent says it (/capabilities): whether it names an app, and whether it
  // takes words at all.
  const selectedKind = selected ? byId.get(selected.data.abilityId) : null;
  const stepApps = appsForStep(selectedKind, ownApps);
  const stepViewApp = selected ? (ownApps.find((a) => a.id === (current?.app?.id ?? selected.data.app)) ?? null) : null;
  // A step's scripts being written or tried: a run now would run what is
  // there before the answer, and a save would keep it.
  const stepBusy = nodes.some((n) => n.data?.writing || n.data?.trying);

  const deleteConfirmed = async () => {
    const target = confirmDelete;
    if (!target || deleting) return;
    setDeleting(true);
    await deletePipeline(target.id).catch(() => {});
    setDeleting(false);
    setConfirmDelete(null);
    refresh();
  };

  return (
    <>
    <Dialog open={Boolean(confirmDelete)} onOpenChange={(next) => !next && !deleting && setConfirmDelete(null)}>
      <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-md" data-testid="delete-automation-confirm">
        <DialogHeader>
          <DialogTitle>Delete {confirmDelete?.name}?</DialogTitle>
          <DialogDescription data-testid="delete-automation-what">
            {confirmDelete
              ? `${confirmDelete.name} is deleted for good${
                  confirmDelete.sched && confirmDelete.ran
                    ? `, along with its schedule (${describeSchedule(confirmDelete.sched)}) and its runs`
                    : confirmDelete.sched
                      ? `, along with its schedule (${describeSchedule(confirmDelete.sched)})`
                      : confirmDelete.ran
                        ? ", along with its runs"
                        : ""
                }. This cannot be undone.`
              : ""}
          </DialogDescription>
        </DialogHeader>
        {/* Keep first, so the keyboard lands on it: a Return still on its
            way from the press that asked must not delete. */}
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(null)} data-testid="delete-automation-keep">
            Keep
          </Button>
          <Button size="sm" variant="destructive" disabled={deleting} onClick={deleteConfirmed} data-testid="delete-automation-yes">
            {deleting ? "Deleting…" : "Delete"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
    <Dialog open={open} onOpenChange={(next) => (next ? !running && onOpenChange(true) : close())}>
      <DialogContent
        // In a window of its own the editor is the window: to its edges,
        // with the window's own close button and no Escape out of it.
        className={windowed ? "flex h-screen w-screen max-w-none flex-col gap-3 rounded-none border-0 shadow-none sm:max-w-none" : "flex h-[80vh] w-[80vw] max-w-none flex-col gap-3 sm:max-w-none"}
        showCloseButton={!windowed}
        onEscapeKeyDown={windowed ? (event) => event.preventDefault() : undefined}
        data-testid={windowed ? "automations-window" : undefined}
      >
        <DialogHeader className="shrink-0">
          <div className="flex items-center gap-3">
            <DialogTitle>
              {view === "canvas" && planEdit ? "Plan" : view === "list" && tab === "recipes" ? "Scripts" : "Automations"}
            </DialogTitle>
            {view === "list" && showRecipes && (
              <nav className="flex gap-1 text-xs">
                {[
                  ["automations", "Automations"],
                  ["recipes", "Scripts"],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTab(id)}
                    className={`rounded px-2.5 py-1 ${
                      tab === id ? "bg-muted font-medium" : "text-muted-foreground hover:bg-muted/50"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </nav>
            )}
          </div>
          <DialogDescription>
            {view === "canvas" && planEdit
              ? `${planEdit.summary} — change a step by hand, or describe a change and see what it would do before taking it. The plan is not run from here, only from its card in the conversation. Testing a step does run that one step.`
              : view === "list" && tab === "recipes"
              ? "Tested computer scripts a step can pick by name instead of writing from scratch — the same list the agent chooses from in chat."
              : "Chain abilities into one flow. Each step runs as its own narrow turn — the graph is yours, and nothing runs until you press run."}
          </DialogDescription>
        </DialogHeader>
        {leaving && planEdit && view === "canvas" && (
          <div
            className="flex shrink-0 flex-wrap items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs"
            data-testid="plan-leaving"
          >
            <span className="mr-auto">This plan was changed here, and its card does not have the changes yet.</span>
            <Button size="sm" className="gap-1" onClick={usePlanInChat}>
              <Check className="size-3.5" /> Use in chat
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setLeaving(false);
                leavingRef.current = true;
                onOpenChange(false);
              }}
            >
              Discard the changes
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setLeaving(false)}>
              Keep editing
            </Button>
          </div>
        )}

        {error && <p className="shrink-0 text-xs text-destructive">{error}</p>}
        {finale && <p className="shrink-0 text-xs text-muted-foreground">{finale}</p>}

        {view === "list" && tab === "recipes" && showRecipes ? (
          <RecipesPanel open={open && tab === "recipes"} />
        ) : view === "list" ? (
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (writer) lookFirst();
                else compose();
              }}
            >
              <input
                autoFocus
                className="min-w-0 flex-1 rounded-md border bg-transparent px-3 py-2 text-sm"
                placeholder="Describe a flow — e.g. research a topic and write a document about it"
                value={prompt}
                onChange={(e) => {
                  setPrompt(e.target.value);
                  // What was shown is for the words it was fetched for.
                  setOutgoing(null);
                }}
              />
              <Button type="submit" disabled={busy || !prompt.trim()} className="gap-1">
                {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Wand2 className="size-3.5" />}
                Compose
              </Button>
            </form>
            <p className="text-[11px] leading-snug text-muted-foreground" data-testid="compose-writer">
              {writer
                ? `Drafted by ${writer.name} (${writer.model}), the cloud model that answers your conversations. You are shown what is sent first.`
                : "Drafted by Enio's own model, on this computer."}{" "}
              An automation you save and run once becomes an example Enio's own model is shown the next time you describe one.
            </p>
            {outgoing && (
              <div className="flex flex-col gap-2 rounded-md border p-3" data-testid="compose-outgoing">
                <p className="text-xs">
                  This is everything {outgoing.by.name} is sent. It is a billed request. Nothing you saved and nothing from your apps or accounts is in it.
                </p>
                <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded bg-muted p-2 text-[11px] leading-snug">{outgoing.text}</pre>
                <div className="flex flex-wrap gap-2">
                  {asking ? (
                    <Button size="sm" variant="outline" onClick={() => sending.current?.abort()}>
                      Stop
                    </Button>
                  ) : (
                    <>
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => setOutgoing(null)}>
                        Cancel
                      </Button>
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => compose()}>
                        Use Enio's own model
                      </Button>
                      <Button size="sm" disabled={busy} onClick={() => compose(outgoing)}>
                        Send to {outgoing.by.name}
                      </Button>
                    </>
                  )}
                </div>
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto rounded-md border">
              {saved.length === 0 ? (
                <p className="p-3 text-xs text-muted-foreground">
                  No saved automations yet. Describe one above, or start from a blank canvas.
                </p>
              ) : (
                // The two kinds, each under its name with what it can reach
                // (lib/palette.js): an app's own automation, and Enio's.
                automationsByKind(saved).map((kind) => (
                  <div key={kind.id} data-kind={kind.id}>
                    <div className="border-b bg-muted/40 px-3 py-1.5">
                      <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{kind.title}</p>
                      <p className="text-[11px] leading-snug text-muted-foreground">{kind.reach}</p>
                    </div>
                    {kind.items.map((p) => {
                  const sched = schedules[p.id];
                  return (
                    <div key={p.id}>
                      <div className="flex w-full items-center gap-2 border-b px-3 py-2 last:border-b-0 hover:bg-muted">
                        <button
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          onClick={() => openSaved(p)}
                        >
                          <ChevronRight className="size-3 shrink-0" />
                          <span className="text-sm">{p.name}</span>
                          {p.app && p.app.name !== p.name ? (
                            <span className="text-xs text-muted-foreground">· {p.app.name}</span>
                          ) : null}
                          <span className="text-xs text-muted-foreground">
                            {p.nodeCount} step{p.nodeCount === 1 ? "" : "s"}
                          </span>
                          {p.lastRunAt && (
                            <span className="text-xs text-muted-foreground">
                              · ran {agoShort(p.lastRunAt)}
                            </span>
                          )}
                        </button>
                        <button
                          className={`flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] ${
                            sched
                              ? "text-foreground"
                              : "text-muted-foreground hover:text-foreground"
                          } disabled:cursor-not-allowed disabled:opacity-40`}
                          disabled={!p.vouched && !sched}
                          title={
                            !p.vouched && !sched
                              ? "Run it successfully once first — a schedule fires unattended"
                              : sched?.nextRun
                                ? `Next run ${new Date(sched.nextRun).toLocaleString()}`
                                : "Run this automation on a schedule"
                          }
                          onClick={() => openScheduleEditor(p.id, sched?.schedule)}
                        >
                          <Clock className="size-3" />
                          {sched ? describeSchedule(sched.schedule) : "Schedule"}
                        </button>
                        <button
                          className="shrink-0 text-muted-foreground hover:text-destructive"
                          title={`Delete ${p.name}`}
                          aria-label={`Delete ${p.name}`}
                          data-testid={`delete-automation-${p.id}`}
                          onClick={() => setConfirmDelete({ id: p.id, name: p.name, sched: sched?.schedule ?? null, ran: Boolean(p.lastRunAt) })}
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                      {editorFor === p.id && (
                        <form
                          className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-2 text-xs"
                          onSubmit={(e) => {
                            e.preventDefault();
                            saveSchedule(p.id);
                          }}
                        >
                          <span className="text-muted-foreground">Repeats</span>
                          <select
                            autoFocus
                            className="rounded-md border bg-background px-2 py-1"
                            value={editRepeat}
                            onChange={(e) => setEditRepeat(e.target.value)}
                          >
                            <option value="hourly">Every hour</option>
                            <option value="daily">Every day</option>
                            <option value="weekdays">Weekdays</option>
                            <option value="weekly">Specific days</option>
                            <option value="monthly">Monthly</option>
                          </select>
                          {editRepeat === "weekly" && (
                            <span className="flex gap-1">
                              {DAY_NAMES.map((label, day) => (
                                <button
                                  key={label}
                                  type="button"
                                  className={`rounded border px-1.5 py-0.5 ${
                                    editDays.includes(day)
                                      ? "bg-foreground text-background"
                                      : "text-muted-foreground hover:text-foreground"
                                  }`}
                                  onClick={() => toggleEditDay(day)}
                                >
                                  {label}
                                </button>
                              ))}
                            </span>
                          )}
                          {editRepeat === "monthly" && (
                            <label className="flex items-center gap-1">
                              <span className="text-muted-foreground">on day</span>
                              <input
                                type="number"
                                min={1}
                                max={31}
                                className="w-14 rounded-md border bg-background px-2 py-1"
                                value={editDom}
                                onChange={(e) => setEditDom(Number(e.target.value))}
                              />
                            </label>
                          )}
                          {editRepeat !== "hourly" && (
                            <label className="flex items-center gap-1">
                              <span className="text-muted-foreground">at</span>
                              <input
                                type="time"
                                className="rounded-md border bg-background px-2 py-1"
                                value={editTime}
                                onChange={(e) => setEditTime(e.target.value)}
                              />
                            </label>
                          )}
                          <span className="ml-auto flex gap-2">
                            <Button size="sm" type="submit">
                              {sched ? "Update" : "Set schedule"}
                            </Button>
                            {sched && (
                              <Button
                                size="sm"
                                variant="ghost"
                                type="button"
                                onClick={() => unschedule(p.id)}
                              >
                                Remove
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              type="button"
                              onClick={() => setEditorFor(null)}
                            >
                              Cancel
                            </Button>
                          </span>
                        </form>
                      )}
                    </div>
                  );
                    })}
                  </div>
                ))
              )}
            </div>

            {!schedulerRunning && Object.keys(schedules).length > 0 && (
              <p className="shrink-0 text-[11px] text-muted-foreground">
                Schedules are paused right now — they fire while Enio is open, or while{" "}
                <code>enio daemon</code> runs.
              </p>
            )}

            {drafts !== null && (
              <div className="max-h-40 shrink-0 overflow-y-auto rounded-md border">
                {drafts.length === 0 ? (
                  <p className="p-3 text-xs text-muted-foreground">
                    Nothing repeated often enough yet — suggestions come from tool sequences
                    you've run at least three times.
                  </p>
                ) : (
                  drafts.map((d, i) => (
                    <button
                      key={i}
                      className="flex w-full items-center gap-2 border-b px-3 py-2 text-left last:border-b-0 hover:bg-muted"
                      onClick={() => openDraft(d)}
                    >
                      <History className="size-3 shrink-0" />
                      <span className="min-w-0 truncate text-sm">{d.title}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{d.reason}</span>
                    </button>
                  ))
                )}
              </div>
            )}

            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                className="gap-1"
                onClick={() => {
                  setCurrent({ name: "" });
                  setName("");
                  setComposedFrom("");
                  setHasRun(false);
                  setLastRunId(null);
                  setNodes([]);
                  setEdges([]);
                  setSelectedNode(null);
                  setPlanEdit(null);
                  leaveCanvas();
                  setView("canvas");
                }}
              >
                <Plus className="size-3.5" /> Blank canvas
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="gap-1"
                disabled={suggesting}
                title="Find repeated tool sequences in your history and turn them into draft automations"
                onClick={suggest}
              >
                {suggesting ? <Loader2 className="size-3.5 animate-spin" /> : <History className="size-3.5" />}
                Suggest from my history
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-2">
          {/* A change asked for in words. What comes back is shown beside
              what is here, and applied only when approved. */}
          <form
            className="flex shrink-0 items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              previewChange();
            }}
          >
            <input
              className="min-w-0 flex-1 rounded-md border bg-transparent px-3 py-1.5 text-xs"
              placeholder={
                planEdit
                  ? "Describe a change to this plan — “do the second step in Python”, “add a step that closes the window”"
                  : "Describe a change to this automation — “add a step that emails me the result”, “make the summary shorter”"
              }
              value={changeText}
              disabled={running || revising || Boolean(proposal)}
              onChange={(e) => setChangeText(e.target.value)}
            />
            <Button
              type="submit"
              size="sm"
              variant="outline"
              className="gap-1"
              disabled={running || revising || Boolean(proposal) || Boolean(stepTest?.running) || !changeText.trim() || nodes.length === 0}
            >
              {revising ? <Loader2 className="size-3.5 animate-spin" /> : <Wand2 className="size-3.5" />}
              {revising ? "Working it out…" : "See the change"}
            </Button>
            {undoStack.length > 0 && !proposal && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="gap-1"
                // While a step is being tested: its result is filed by step
                // number, and a revert renumbers them under it.
                disabled={running || revising || Boolean(stepTest?.running)}
                onClick={revertChange}
              >
                <Undo2 className="size-3.5" /> Revert last change
              </Button>
            )}
          </form>
          <div className="relative flex min-h-0 flex-1 gap-2">
            {/* Over the whole editor, not the canvas alone: with the side
                panels live, a step edited or added while a change was
                being read was thrown away by Approve, unshown. */}
            {proposal && (
              <ChangeProposal
                kind={proposal.kind}
                rows={proposal.rows}
                instruction={proposal.instruction}
                wiringChanged={proposal.wiringChanged}
                abilityTitle={(id) => byId.get(id)?.title ?? id}
                onApprove={approveChange}
                onDiscard={() => setProposal(null)}
              />
            )}
            {revising && !proposal && (
              <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-background/70 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> Working out what would change. Nothing is being changed.
              </div>
            )}
            {/* Every kind of step there is, grouped the way the agent sorts
                them (lib/palette.js). One that cannot be added is still
                listed, dimmed, with a word for why: left off, a person
                looking for "Send email" could not tell an ability that
                needs setting up from one that does not exist. */}
            <div className="flex w-44 shrink-0 flex-col gap-1 overflow-y-auto pr-1" data-testid="step-palette">
              {planEdit ? (
                <button
                  className="mb-1 self-start text-xs text-muted-foreground hover:text-foreground"
                  onClick={close}
                >
                  ← Back to the conversation
                </button>
              ) : (
                <button
                  className="mb-1 self-start text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    if (!running) {
                      leaveCanvas();
                      setView("list");
                      refresh();
                    }
                  }}
                >
                  ← All automations
                </button>
              )}
              {planEdit && (
                <p className="text-[10px] leading-tight text-muted-foreground">
                  The steps run in this order, top to bottom, and stop at the first one that fails.
                </p>
              )}
              {paletteNote && (
                // Sticky: picked from the bottom of the list, a note at its
                // top was said where nobody was looking.
                <p
                  className="sticky top-0 z-10 rounded border border-amber-500/40 bg-background px-2 py-1 text-[10px] leading-tight shadow-sm"
                  data-testid="palette-note"
                >
                  {paletteNote}
                </p>
              )}
              {!planEdit && !fromChat && (
                // Not a step: when the automation runs by itself. First,
                // because it is what starts the others.
                <div className="flex flex-col gap-1" data-group="when">
                  <p className="mt-2 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">When</p>
                  <button
                    disabled={running}
                    title="Run this automation by itself, on the days and at the time you pick. One per automation. It is set when the automation is saved."
                    onClick={addSchedule}
                    data-testid="add-schedule"
                    className="flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-left text-xs hover:bg-muted"
                  >
                    <Clock className="size-3.5 shrink-0" />
                    <span className="truncate">Schedule</span>
                    {schedNode ? (
                      <Check className="ml-auto size-3 shrink-0 text-muted-foreground" />
                    ) : (
                      <Plus className="ml-auto size-3 shrink-0 text-muted-foreground" />
                    )}
                  </button>
                </div>
              )}
              {(planEdit ? planGroups(categories, palette) : groupAbilities(categories, palette)).map((group) => (
                <div key={group.id} className="flex flex-col gap-1" data-group={group.id}>
                  <p className="mt-2 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                    {group.title}
                  </p>
                  {(group.scripts ?? []).map((script) => (
                    <button
                      key={script.kind}
                      title={`Add a step run as ${script.title}`}
                      onClick={() => addStep(script.kind)}
                      className="flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-left text-xs hover:bg-muted"
                    >
                      <SquareTerminal className="size-3.5 shrink-0" />
                      <span className="truncate">{script.title}</span>
                      <Plus className="ml-auto size-3 shrink-0 text-muted-foreground" />
                    </button>
                  ))}
                  {group.items.map((a) => {
                    const Icon = ICONS[a.icon] ?? Sparkles;
                    // In an app's own automation a step that reaches past the
                    // app is listed and cannot be added, with why: left off,
                    // "Web search" would look like something Enio lacks.
                    const outside = !planEdit && outsideApp(a, current?.app);
                    const word = planEdit ? "agent" : outside ? "enio" : unavailableWord(a);
                    return (
                      <button
                        key={a.id}
                        disabled={running || (!planEdit && Boolean(word))}
                        title={
                          planEdit
                            ? `${a.description} An agent step: it runs in an automation, not in a computer plan.`
                            : outside
                              ? `${a.description} This automation belongs to ${current.app.name}: its steps stay in ${current.app.name} and the data shared with it. An Enio automation can use this step.`
                              : word
                                ? `${a.description} ${a.setup?.summary ?? (word === "soon" ? "Not built yet." : "Needs setting up.")}`
                                : a.description
                        }
                        onClick={() => (planEdit ? setPaletteNote(agentStepNote(a)) : addAbilityNode(a))}
                        className={`flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-left text-xs hover:bg-muted ${
                          word ? "opacity-55" : ""
                        }`}
                      >
                        <Icon className="size-3.5 shrink-0" />
                        <span className="truncate">{a.title}</span>
                        {word ? (
                          <span className="ml-auto shrink-0 text-[9px] uppercase tracking-wide text-muted-foreground">{word}</span>
                        ) : (
                          <Plus className="ml-auto size-3 shrink-0 text-muted-foreground" />
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>

            {/* The canvas, and under it what the run did. A column of the
                editor and not a window or a conversation of its own: a run
                takes no input, and the edit, run, read loop stays on one
                screen (RunPanel). */}
            <div className="flex min-h-0 min-w-40 flex-1 flex-col gap-2">
            <div className="min-h-0 flex-1 overflow-hidden rounded-md border">
              <StepKinds.Provider value={byId}>
              <StepModels.Provider value={stepModelsById}>
              <StepRun.Provider value={planEdit || fromChat ? null : { start: run, why: whyNotFrom, off: running || busy || stepBusy }}>
              <ReactFlow
                // A plan's steps are rebuilt when one is moved or added, which
                // drops the canvas's own selection: the panel went on editing
                // a step that no longer looked chosen.
                nodes={
                  planEdit
                    ? nodes.map((n) => ({ ...n, selected: n.id === selectedNode }))
                    : schedNode
                      ? [{ ...schedNode, selected: selectedNode === SCHEDULE_NODE }, ...nodes]
                      : nodes
                }
                // The Schedule node is drawn joined to the steps a run
                // starts with. The lines are the canvas's alone: nothing
                // of them is kept, and they cannot be picked or removed.
                edges={
                  planEdit
                    ? planEdges(nodes)
                    : schedNode
                      ? [
                          ...firstSteps(nodes, edges).map((id) => ({
                            id: `${SCHEDULE_NODE}-${id}`,
                            source: SCHEDULE_NODE,
                            target: id,
                            selectable: false,
                            deletable: false,
                            focusable: false,
                            style: { strokeDasharray: "4 4" },
                          })),
                          ...edges,
                        ]
                      : edges
                }
                nodeTypes={nodeTypes}
                onNodesChange={(all) => {
                  if (running) return;
                  // The Schedule node is not among the steps: what the
                  // canvas says of it (its size, a drag, Delete) is kept
                  // with it.
                  const mine = all.filter((c) => c.id === SCHEDULE_NODE);
                  if (mine.length > 0 && !planEdit) {
                    if (mine.some((c) => c.type === "remove")) removeSchedule();
                    else setSchedNode((cur) => (cur ? (applyNodeChanges(mine, [cur])[0] ?? cur) : cur));
                  }
                  const changes = all.filter((c) => c.id !== SCHEDULE_NODE);
                  if (changes.length === 0) return;
                  setNodes((ns) =>
                    // A plan's steps are removed and moved from the panel
                    // beside the canvas, which keeps their numbers right.
                    // What the canvas measured is kept: a step with no
                    // size on record is drawn hidden, and with the
                    // measurement dropped here whether a plan's steps
                    // showed at all was a matter of timing.
                    applyNodeChanges(planEdit ? changes.filter((c) => PLAN_CHANGES.has(c.type)) : changes, ns),
                  );
                }}
                onEdgesChange={(changes) => !running && !planEdit && setEdges((es) => applyEdgeChanges(changes, es))}
                onConnect={(conn) => !running && !planEdit && setEdges((es) => addEdge(conn, es))}
                isValidConnection={planEdit ? () => false : isValidConnection}
                onNodeClick={(_e, node) => {
                  setPaletteNote("");
                  setSelectedNode(node.id);
                }}
                onPaneClick={() => {
                  setPaletteNote("");
                  setSelectedNode(null);
                }}
                fitView
                // Fitting stops at the smallest zoom, and at the default
                // (half size) a longer automation ran off the canvas.
                minZoom={0.2}
                fitViewOptions={PLAN_FIT[planEdit ? 1 : 0]}
                onInit={(instance) => (flow.current = instance)}
                proOptions={{ hideAttribution: true }}
              >
                <Background gap={16} />
                <Controls showInteractive={false} />
              </ReactFlow>
              </StepRun.Provider>
              </StepModels.Provider>
              </StepKinds.Provider>
            </div>
            {!planEdit && runShown && (
              <RunPanel
                run={runShown}
                runs={pastRuns}
                onPick={pickRun}
                total={nodes.length}
                titleOf={(id) => {
                  const node = nodes.find((n) => n.id === id);
                  return node ? (byId.get(node.data.abilityId)?.title ?? node.data.abilityId) : null;
                }}
                agentOf={(id) => {
                  const node = nodes.find((n) => n.id === id);
                  return node ? (byId.get(node.data.abilityId)?.agent ?? null) : null;
                }}
                selected={selectedNode}
                onSelect={(id) => {
                  setPaletteNote("");
                  setSelectedNode(id);
                }}
                onUndo={takeBack}
                busy={running || undoing}
                open={runOpen}
                onToggle={() => setRunOpen((o) => !o)}
              />
            )}
            </div>

            <div
              className={`flex min-w-0 shrink flex-col gap-2 ${planEdit || selectedKind?.runsScripts ? "w-[min(20rem,38%)]" : "w-56"}`}
            >
              {!planEdit && schedNode && selectedNode === SCHEDULE_NODE ? (
                <>
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-medium">Schedule</span>
                    <button
                      className="text-muted-foreground hover:text-destructive disabled:opacity-40"
                      title="Remove the schedule"
                      aria-label="Remove the schedule"
                      disabled={running}
                      onClick={removeSchedule}
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                  <div className="flex flex-col gap-2 text-xs" data-testid="schedule-panel">
                    <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                      Repeats
                      <select
                        className="rounded-md border bg-background px-2 py-1 text-xs text-foreground"
                        value={schedNode.data.form.repeat}
                        disabled={running}
                        onChange={(e) => patchSchedule({ repeat: e.target.value })}
                      >
                        <option value="hourly">Every hour</option>
                        <option value="daily">Every day</option>
                        <option value="weekdays">Weekdays</option>
                        <option value="weekly">Specific days</option>
                        <option value="monthly">Monthly</option>
                      </select>
                    </label>
                    {schedNode.data.form.repeat === "weekly" && (
                      <span className="flex flex-wrap gap-1">
                        {DAY_NAMES.map((label, day) => {
                          const on = schedNode.data.form.days.includes(day);
                          return (
                            <button
                              key={label}
                              type="button"
                              aria-pressed={on}
                              disabled={running}
                              className={`rounded border px-1.5 py-0.5 text-[11px] ${
                                on ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground"
                              }`}
                              onClick={() =>
                                patchSchedule({
                                  days: on
                                    ? schedNode.data.form.days.filter((d) => d !== day)
                                    : [...schedNode.data.form.days, day],
                                })
                              }
                            >
                              {label}
                            </button>
                          );
                        })}
                      </span>
                    )}
                    {schedNode.data.form.repeat === "monthly" && (
                      <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
                        On day
                        <input
                          type="number"
                          min={1}
                          max={31}
                          disabled={running}
                          className="w-14 rounded-md border bg-background px-2 py-1 text-xs text-foreground"
                          value={schedNode.data.form.dayOfMonth}
                          onChange={(e) => patchSchedule({ dayOfMonth: Number(e.target.value) })}
                        />
                      </label>
                    )}
                    {schedNode.data.form.repeat !== "hourly" && (
                      <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
                        At
                        <input
                          type="time"
                          disabled={running}
                          className="rounded-md border bg-background px-2 py-1 text-xs text-foreground"
                          value={schedNode.data.form.time}
                          onChange={(e) => patchSchedule({ time: e.target.value })}
                        />
                      </label>
                    )}
                    <p className="text-[10px] leading-tight text-muted-foreground" data-testid="schedule-note">
                      {!current?.id
                        ? "Set when you save this automation. Run it once first: a schedule fires with nobody watching, so it needs a run that worked."
                        : schedNode.data.changed
                          ? "Takes effect when you press Update."
                          : parseSchedule(schedNode.data.cron)
                            ? schedules[current.id]?.nextRun
                              ? `Next run ${new Date(schedules[current.id].nextRun).toLocaleString()}.`
                              : "Set."
                            : "Set in a terminal, to a schedule these pickers do not write. Changing one replaces it."}
                      {!schedulerRunning ? " Schedules are paused right now: they fire while Enio is open, or while enio daemon runs." : ""}
                    </p>
                  </div>
                </>
              ) : selected && selected.type === "script" ? (
                <>
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-medium">Step {selected.data.index}</span>
                    <span className="flex items-center gap-1">
                      <button
                        className="rounded border px-1.5 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-40"
                        title="Run this step earlier"
                        disabled={selected.data.index === 1 || Boolean(stepTest?.running)}
                        onClick={() => moveStep(selected.id, -1)}
                      >
                        ↑
                      </button>
                      <button
                        className="rounded border px-1.5 text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-40"
                        title="Run this step later"
                        disabled={selected.data.index === nodes.length || Boolean(stepTest?.running)}
                        onClick={() => moveStep(selected.id, 1)}
                      >
                        ↓
                      </button>
                      <button
                        className="text-muted-foreground hover:text-destructive disabled:opacity-40"
                        title="Remove step"
                        disabled={nodes.length === 1 || Boolean(stepTest?.running)}
                        onClick={() => removeStep(selected.id)}
                      >
                        <X className="size-3.5" />
                      </button>
                    </span>
                  </div>
                  <input
                    className="rounded-md border bg-transparent px-2 py-1 text-xs"
                    placeholder="What this step does"
                    value={selected.data.summary}
                    onChange={(e) => editStep(selected.id, { summary: e.target.value })}
                  />
                  <select
                    className="rounded-md border bg-background px-2 py-1 text-xs"
                    value={selected.data.kind}
                    onChange={(e) => editStep(selected.id, { kind: e.target.value })}
                  >
                    {Object.entries(KIND_LABEL).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                  {/* The exact text that runs: what is read here is what is
                      consented to on the card. */}
                  <textarea
                    className="min-h-40 flex-1 resize-none rounded-md border bg-muted px-2 py-1.5 font-mono text-[11px] leading-relaxed outline-none focus:bg-background"
                    spellCheck={false}
                    value={selected.data.script}
                    onChange={(e) => editStep(selected.id, { script: e.target.value })}
                  />
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={stepTest?.running || !selected.data.script.trim()}
                      onClick={() => testStep(selected)}
                    >
                      {stepTest?.running && stepTest.id === selected.id ? "Running…" : "Test this step"}
                    </Button>
                    {stepTest && !stepTest.running && stepTest.id === selected.id && (
                      <span className={`text-xs ${stepTest.ok ? "text-emerald-600" : "text-destructive"}`}>
                        {stepTest.ok ? "worked" : "failed"}
                      </span>
                    )}
                  </div>
                  {stepTest && !stepTest.running && stepTest.id === selected.id && stepTest.output && (
                    <pre className="max-h-28 overflow-auto rounded-md border px-2 py-1 text-[11px]">
                      <code>{stepTest.output}</code>
                    </pre>
                  )}
                </>
              ) : selected ? (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium">{selected.data.title}</span>
                    <button
                      className="text-muted-foreground hover:text-destructive"
                      title="Remove step"
                      disabled={running}
                      onClick={() => {
                        setNodes((ns) => ns.filter((n) => n.id !== selected.id));
                        setEdges((es) =>
                          es.filter((e) => e.source !== selected.id && e.target !== selected.id),
                        );
                        setSelectedNode(null);
                      }}
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                  {selectedKind?.runsScripts ? (
                    // A step in an app on this computer: its app, its task,
                    // the scripts written for it and the press that tries them.
                    <ComputerStepPanel key={selected.id} node={selected} running={running} patcher={stepPatcher} />
                  ) : (
                    <Textarea
                      className={cn("min-h-28 flex-1 text-xs", selectedKind?.takesWords === false && "hidden")}
                      // Only what the person asks: the agent's address and
                      // the step's own instruction are not shown, and are
                      // put back round the words as they are typed
                      // (stepSaid, stepPrompt).
                      value={stepSaid(selectedKind, selected.data.prompt).words}
                      disabled={running}
                      placeholder={
                        selected.data.abilityId === "app-delete"
                          ? "Which row? Write its whole name out: Delete Tom Reed."
                          : (stepHint(selectedKind) ??
                            "What should this step do? Guidance in plain words — the agent keeps its own tools.")
                      }
                      onChange={(e) => {
                        const { framed } = stepSaid(selectedKind, selected.data.prompt);
                        const prompt = stepPrompt(selectedKind, e.target.value, framed);
                        setNodes((ns) =>
                          ns.map((n) => (n.id === selected.id ? { ...n, data: { ...n.data, prompt } } : n)),
                        );
                      }}
                    />
                  )}
                  {selectedKind?.picksModel && !current?.app ? (
                    <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                      Model
                      <select
                        className="rounded-md border bg-background px-2 py-1 text-xs text-foreground"
                        data-testid="step-model"
                        value={selected.data.model ?? ""}
                        disabled={running}
                        onChange={(e) =>
                          setNodes((ns) =>
                            ns.map((n) =>
                              n.id === selected.id ? { ...n, data: { ...n.data, model: e.target.value || undefined } } : n,
                            ),
                          )
                        }
                      >
                        <option value="">{ownModel ? `Enio's model (${ownModel})` : "Enio's model"}</option>
                        {stepModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} ({m.model})
                          </option>
                        ))}
                        {/* A step set to a provider whose key has since
                            gone still shows it, so that saving does not
                            quietly turn it into Enio's model. The step
                            says why it cannot run when it is run. */}
                        {selected.data.model && !stepModelsById.has(selected.data.model) ? (
                          <option value={selected.data.model}>A cloud model with no key saved now</option>
                        ) : null}
                      </select>
                      <span className="text-[10px] leading-tight" data-testid="step-model-note">
                        {selected.data.model
                          ? `Every run of this step, on a schedule too, sends its words and the text the steps before it produced to ${
                              stepModelsById.get(selected.data.model)?.name ?? "that provider"
                            }. Files are not sent. It has no tools, and if it fails Enio's model is not asked instead.`
                          : stepModels.length > 0
                            ? "Stays on this computer: whichever model Enio is using when the step runs."
                            : "Stays on this computer. To pick a cloud model here, save a key under Connections, AI Models."}
                      </span>
                    </label>
                  ) : null}
                  {MESSAGE_STEPS.has(selected.data.abilityId) && !current?.app ? (
                    <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                      Subject
                      <input
                        className="rounded-md border bg-background px-2 py-1 text-xs text-foreground"
                        data-testid="step-subject"
                        maxLength={SUBJECT_CHARS}
                        placeholder="Morning brief"
                        aria-required="true"
                        aria-invalid={!subjectOf(selected.data.subject) && selected.data.abilityId === "send-email"}
                        value={selected.data.subject ?? ""}
                        onChange={(e) => {
                          const subject = e.target.value.replace(/[\r\n]+/g, " ") || undefined;
                          setNodes((ns) => ns.map((n) => (n.id === selected.id ? { ...n, data: { ...n.data, subject } } : n)));
                        }}
                      />
                      <span className="text-[10px] leading-tight" data-testid="step-subject-note">
                        {subjectOf(selected.data.subject)
                          ? "The subject of the message this step writes."
                          : selected.data.abilityId === "send-email"
                            ? "Needed: this step writes a message, and it is not saved or run without a subject."
                            : "Needed when this step writes a message: it is not saved or run without one. A step that only reads mail needs none."}
                      </span>
                    </label>
                  ) : null}
                  {MESSAGE_STEPS.has(selected.data.abilityId) && !current?.app ? (
                    <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                      When the message is written
                      <select
                        className="rounded-md border bg-background px-2 py-1 text-xs text-foreground"
                        data-testid="step-send"
                        value={isSendChoice(selected.data.send) ? selected.data.send : ""}
                        onChange={(e) => {
                          const send = isSendChoice(e.target.value) ? e.target.value : undefined;
                          setNodes((ns) => ns.map((n) => (n.id === selected.id ? { ...n, data: { ...n.data, send } } : n)));
                        }}
                      >
                        {SEND_CHOICES.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                      {isSendChoice(selected.data.send) ? (
                        <span className="text-[10px] leading-tight" data-testid="step-send-note">
                          {sendNote(selected.data.send, selected.data.prompt, sendSwitch ? sendSwitch.enabled : true)}
                        </span>
                      ) : null}
                    </label>
                  ) : null}
                  {MESSAGE_STEPS.has(selected.data.abilityId) && sendSwitch && !(selected.data.send === "send" && sendSwitch.enabled) ? (
                    // Said on the step, where the message is asked for: a
                    // run writes it and stops, and with sending off the
                    // Send under the run does nothing.
                    <div className="flex flex-col gap-1 text-[10px] leading-tight text-muted-foreground" data-testid="step-sending-note">
                      {sendSwitch.enabled ? (
                        <span>A message this step writes is not sent by the run. It waits for your Send, under the run here or in the outbox.</span>
                      ) : (
                        <>
                          <span>
                            Sending is off on this computer: a message this step writes waits as a draft.
                            {sendSwitch.fromEnv
                              ? " ENIO_EMAIL_SEND is set for this run and decides it."
                              : " Turning it on makes Send work; nothing is sent until you press Send."}
                          </span>
                          {!sendSwitch.fromEnv && (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-6 self-start px-2 text-[11px]"
                              disabled={sendingBusy}
                              data-testid="step-sending-on"
                              onClick={async () => {
                                setSendingBusy(true);
                                setError("");
                                try {
                                  await setSending(true);
                                } catch (err) {
                                  setError(String(err?.message ?? err));
                                } finally {
                                  setSendingBusy(false);
                                }
                              }}
                            >
                              {sendingBusy ? "Turning on…" : "Turn sending on"}
                            </Button>
                          )}
                        </>
                      )}
                    </div>
                  ) : null}
                  {ACCOUNT_STEPS.has(selected.data.abilityId) ? (
                    <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                      Account
                      <select
                        className="rounded-md border bg-background px-2 py-1 text-xs text-foreground"
                        value={selected.data.account ?? ""}
                        disabled={running}
                        onChange={(e) =>
                          setNodes((ns) =>
                            ns.map((n) =>
                              n.id === selected.id
                                ? { ...n, data: { ...n.data, account: e.target.value || undefined } }
                                : n,
                            ),
                          )
                        }
                      >
                        <option value="">Not set (use the default)</option>
                        <option value="agent">Enio's own</option>
                        <option value="user">Mine</option>
                        {accounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.label ? `${a.label} (${a.email})` : a.email}
                          </option>
                        ))}
                        {/* A choice whose account has since been removed is
                            still shown, so that saving does not quietly
                            turn it into another one. The step says why it
                            cannot run when it is run. */}
                        {selected.data.account &&
                        !["agent", "user"].includes(selected.data.account) &&
                        !accounts.some((a) => a.id === selected.data.account) ? (
                          <option value={selected.data.account}>
                            {accountsKnown ? "An account that is no longer connected" : "Loading…"}
                          </option>
                        ) : null}
                      </select>
                    </label>
                  ) : null}
                  {namesApp(selectedKind) ? (
                    current?.app ? (
                      // An app's own automation: the step is in that app,
                      // and there is nothing to pick.
                      <p className="text-[11px] leading-snug text-muted-foreground" data-testid="step-app-fixed">
                        In {current.app.name} and the data shared with it. {APP_STEP_HINTS[selected.data.abilityId] ?? ""}
                      </p>
                    ) : (
                      <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                        App
                        <select
                          className="rounded-md border bg-background px-2 py-1 text-xs text-foreground"
                          data-testid="step-app"
                          value={selected.data.app ?? ""}
                          disabled={running}
                          onChange={(e) =>
                            setNodes((ns) =>
                              ns.map((n) =>
                                n.id === selected.id
                                  ? // Another app is other views: the one picked was the old app's.
                                    { ...n, data: { ...n.data, app: e.target.value || undefined, view: undefined } }
                                  : n,
                              ),
                            )
                          }
                        >
                          {/* A step with no words has nothing to name its
                              app by, so it has no "the app it names". */}
                          <option value="">
                            {selectedKind?.takesWords === false ? "Pick an app" : "Not set (the app the step names)"}
                          </option>
                          {stepApps.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                          {/* An app since deleted is still shown, as an
                              account is: saving must not turn it into
                              another one. The step says why when it runs. */}
                          {selected.data.app && !stepApps.some((a) => a.id === selected.data.app) ? (
                            <option value={selected.data.app}>
                              {!ownAppsKnown
                                ? "Loading…"
                                : ownApps.some((a) => a.id === selected.data.app)
                                  ? "An app that does nothing by itself"
                                  : "An app that is no longer added"}
                            </option>
                          ) : null}
                        </select>
                        {selected.data.abilityId === "app-view" ? null : (
                          <span className="leading-snug">{APP_STEP_HINTS[selected.data.abilityId] ?? ""}</span>
                        )}
                      </label>
                    )
                  ) : null}
                  {selected.data.abilityId === "app-view" ? (
                    <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                      View
                      <select
                        className="rounded-md border bg-background px-2 py-1 text-xs text-foreground"
                        data-testid="step-view"
                        value={selected.data.view ?? ""}
                        disabled={running || !stepViewApp}
                        onChange={(e) =>
                          setNodes((ns) =>
                            ns.map((n) => (n.id === selected.id ? { ...n, data: { ...n.data, view: e.target.value || undefined } } : n)),
                          )
                        }
                      >
                        <option value="">{stepViewApp ? "Pick a view" : "Pick the app first"}</option>
                        {(stepViewApp?.views ?? []).map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.label}
                          </option>
                        ))}
                        {selected.data.view && stepViewApp && !(stepViewApp.views ?? []).some((v) => v.id === selected.data.view) ? (
                          <option value={selected.data.view}>A view the app no longer has</option>
                        ) : null}
                      </select>
                      <span className="leading-snug">{APP_STEP_HINTS["app-view"]}</span>
                    </label>
                  ) : null}
                  {selected.data.reply ? (
                    <div
                      className={cn(
                        "min-h-0 flex-1 overflow-y-auto rounded-md border bg-muted/40 p-2",
                        // Beside a computer step's scripts, which need the
                        // room: given half the column, they were a strip.
                        selectedKind?.runsScripts && "max-h-28 flex-none",
                      )}
                    >
                      {/* The Undo is beside the heading and not under the
                          text: this box is a few lines tall and scrolls,
                          and under the account of a row it was out of
                          sight. A row the step wrote is taken back the way
                          a row a person saved is: the newest change, by
                          its own handle. Refused when something has
                          changed since, and the refusal is what is shown. */}
                      <div className="mb-1 flex min-h-5 items-center justify-between gap-2">
                        <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                          Last output
                        </p>
                        {selected.data.wrote?.undo && !selected.data.tookBack ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-5 gap-1 px-1.5 text-[10px] aria-disabled:opacity-50"
                            data-testid="step-undo"
                            title={`Take back what this step wrote: ${selected.data.wrote.title}`}
                            onClick={() => takeBack(selected.id, selected.data.wrote)}
                            {...(running || undoing ? { "aria-disabled": true } : {})}
                          >
                            <Undo2 className="size-3" /> Undo
                          </Button>
                        ) : null}
                      </div>
                      {selected.data.tookBack ? (
                        <p className="mb-1 text-[11px] leading-snug text-muted-foreground" role="status" data-testid="step-undo-said">
                          {selected.data.tookBack}
                        </p>
                      ) : null}
                      <p className="whitespace-pre-wrap text-[11px] leading-snug">
                        <StepText text={selected.data.reply} />
                      </p>
                    </div>
                  ) : null}
                </>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {planEdit
                    ? "Click a step to read and change the exact text it runs, test it alone, move it or remove it."
                    : "Click a step to edit its guidance. Drag between the dots to connect steps — connections that make no sense are refused."}
                </p>
              )}

              {planEdit ? (
                <div className="mt-auto flex flex-col gap-1.5">
                  <Button
                    size="sm"
                    className="gap-1"
                    disabled={Boolean(proposal) || !nodes.some((n) => n.data.script?.trim())}
                    onClick={usePlanInChat}
                  >
                    <Check className="size-3.5" /> Use in chat
                  </Button>
                  <p className="text-[10px] leading-tight text-muted-foreground">
                    Puts these steps back on the plan's card, where you run it. A step you
                    tested here has already run once.
                  </p>
                </div>
              ) : (
              <div className="mt-auto flex flex-col gap-1.5">
                <input
                  className="rounded-md border bg-transparent px-2 py-1 text-xs"
                  placeholder="Automation name"
                  value={name}
                  disabled={running}
                  onChange={(e) => setName(e.target.value)}
                />
                {fromChat ? (
                  <Button size="sm" className="gap-1" disabled={busy || stepBusy || nodes.length === 0} onClick={useInChat}>
                    <Check className="size-3.5" /> Use in chat
                  </Button>
                ) : running ? (
                  <Button size="sm" variant="destructive" className="gap-1" disabled={!stopTarget} onClick={stop}>
                    <Square className="size-3.5" /> Stop
                  </Button>
                ) : (
                  <Button size="sm" className="gap-1" disabled={busy || stepBusy || nodes.length === 0} onClick={run}>
                    <Play className="size-3.5" /> Run
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || running || stepBusy || nodes.length === 0 || (!current?.id && !hasRun)}
                  title={
                    !current?.id && !hasRun
                      ? "Run it once first — an automation is saved after you've seen it work"
                      : undefined
                  }
                  onClick={persist}
                >
                  {current?.id ? "Update" : "Save"}
                </Button>
                {/* Only a saved, vouched pipeline can teach chat to reach for
                    it — the same rule run_pipeline enforces. */}
                {current?.id && current?.vouched && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || running}
                    title="Write a skill so asking in plain words runs this automation"
                    onClick={async () => {
                      setError("");
                      try {
                        const skill = await savePipelineAsSkill(current.id);
                        setFinale(`Saved as the "${skill.name}" skill — plain chat can trigger it now.`);
                      } catch (err) {
                        setError(String(err?.message ?? err));
                      }
                    }}
                  >
                    Save as skill
                  </Button>
                )}
                {!current?.id && !hasRun && nodes.length > 0 && (
                  <p className="text-[10px] leading-tight text-muted-foreground">
                    {fromChat
                      ? "It runs in the conversation. Save unlocks after you've seen it work there."
                      : "Run it once — Save unlocks after you've seen it work."}
                  </p>
                )}
              </div>
              )}
            </div>
          </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
    </>
  );
}
