import { useEffect, useState } from "react";
import { BookOpen, Bot, Brain, Briefcase, CircleHelp, Disc, FolderOpen, GraduationCap, History, LayoutGrid, MessageSquarePlus, NotebookPen, Plug, ScanFace, Settings, SquareTerminal, TerminalSquare, Workflow, X } from "lucide-react";
import { ModelPicker } from "@/components/ModelPicker";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { TipButton } from "@/components/TipButton";
import { AlarmBell } from "@/components/AlarmBell";
import { HiddenScreen } from "@/components/HiddenScreen";
import { cn } from "@/lib/utils";
import { openExternal } from "@/lib/outside";

/**
 * The documentation, on the published site.
 *
 * It was the repository folder while Pages was off, so the link could not be
 * dead. The site is up now, and it is the same files with a sidebar and
 * search. enio.live and not the github.io address: today it redirects there
 * with the path kept, and if it becomes the site's custom domain it is the
 * address itself. The tray's Documentation item (desktop/main.js) says the
 * same; change both together.
 */
const DOCS_URL = "https://enio.live/docs/";

const DOT = {
  ready: "bg-emerald-500",
  failed: "bg-destructive",
  starting: "bg-amber-500 animate-pulse",
};

/**
 * Backend lifecycle, pushed from the main process over IPC. It stays visible
 * rather than disappearing once ready, because the one question this window
 * cannot answer on its own is whether the model is actually up.
 */
export function StatusBar({
  phase,
  message,
  // False until Enio has come up once: the strip is still drawn, because it
  // is what the window is dragged by and where the dot is, with nothing in
  // it to press.
  loaded = true,
  context,
  project,
  onNewChat,
  onHistory,
  onSkills,
  onFiles,
  onProjects,
  onPipelines,
  onTrain,
  onMemory,
  onNotes,
  onApps,
  meeting,
  onToggleMeeting,
  onCloseProject,
  running = 0,
  onCommands,
  onAgents,
  onConnections,
  onSettings,
  avatarOn = false,
  onToggleAvatar,
  terminalOn = false,
  terminalBusy = 0,
  onToggleTerminal,
}) {
  return (
    // The window uses titleBarStyle "hiddenInset", so macOS draws its traffic
    // lights over the top-left of the page rather than in a title bar of its
    // own. Nothing reserves that space automatically -- the left padding is
    // what keeps the status dot from sitting underneath the close button.
    // Dragging is restored here too, since with the title bar hidden this
    // strip is the only thing left to move the window by.
    <header
      // The desktop window is never under 700 wide, so max-sm is only ever a
      // phone's browser: no traffic lights to keep clear of there.
      className="flex shrink-0 items-center gap-3 border-b py-2.5 pr-4 pl-[86px] text-xs text-muted-foreground [-webkit-app-region:drag] max-sm:pl-3 max-sm:pr-3"
    >
      <span className="shrink-0 text-sm font-semibold text-foreground">Enio</span>

      {/* no-drag, or the click starts a window drag instead: the whole bar is
          a drag region because the title bar is hidden. */}
      {/* The row scrolls sideways when the window is too narrow for it. It
          used to hold its width and push the last buttons, and the status
          on the right, off the edge where nothing could reach them. */}
      {/* -m-1 p-1: a box that scrolls one way clips both, and the ring
          around a button reached by keyboard was cut off top and bottom.
          The padding holds the ring; the margin gives the space back. */}
      <div
        className={cn(
          "-m-1 flex min-w-0 items-center gap-0.5 overflow-x-auto p-1 [scrollbar-width:none] [-webkit-app-region:no-drag] [&>*]:shrink-0",
          !loaded && "hidden",
        )}
        data-testid="toolbar"
      >
        <TipButton tip="New chat" className="size-7" onClick={onNewChat}>
          <MessageSquarePlus className="size-3.5" />
        </TipButton>
        <TipButton tip="Conversations" className="size-7" onClick={onHistory}>
          <History className="size-3.5" />
        </TipButton>
        {/* The project chip: named when one is open, an icon otherwise. Named
            because the open project silently shapes every turn — routing bias,
            instructions, which folders the tools reach — and state that shapes
            behavior invisibly gets misread as the model acting strangely.
            Ahead of Files because it scopes what Files means. */}
        {project ? (
          <div className="mx-1 flex items-center gap-1 rounded-full border pl-2.5 pr-1 py-1 text-xs text-foreground">
            <button
              onClick={onProjects}
              className="flex items-center gap-1.5 hover:opacity-70"
              title="Project settings"
            >
              <Briefcase className="size-3" />
              <span className="max-w-40 truncate">{project.name}</span>
            </button>
            {/* Leaving is one click because entering was: the chip is scope
                the user granted, and revoking a grant should never be buried
                a dialog deep. This conversation stays the project's — leaving
                lands in a fresh chat outside it, files untouched. */}
            <button
              onClick={onCloseProject}
              className="rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              title={`Leave ${project.name} — starts a new chat outside it`}
            >
              <X className="size-3" />
            </button>
          </div>
        ) : (
          <TipButton tip="Projects" className="size-7" onClick={onProjects}>
            <Briefcase className="size-3.5" />
          </TipButton>
        )}
        {/* The launcher tile only exists before the first message, and a
            pipeline is exactly the thing you reach for mid-conversation --
            "this worked, make it repeatable". */}
        <TipButton tip="Automations" className="size-7" onClick={onPipelines}>
          <Workflow className="size-4" />
        </TipButton>
        {/* The other half of "things that repeat": automations RUN, skills
            INFORM. Two buttons, because those are the two concepts -- saved
            scripts moved inside Automations, where the things that act live. */}
        {onTrain && (
          <TipButton tip="Train my model" className="size-7" onClick={onTrain}>
            <GraduationCap className="size-4" />
          </TipButton>
        )}
        <TipButton tip="Skills" className="size-7" onClick={onSkills}>
          <BookOpen className="size-4" />
        </TipButton>
        {/* The actors themselves, beside the things that shape them:
            automations run, skills inform, agents DO. This was reachable only
            through the "N tools" count on the right, and it was found by
            accident -- a section people create things in needs a front door. */}
        <TipButton tip="Agents" className="size-7" onClick={onAgents}>
          <Bot className="size-4" />
        </TipButton>
        {/* What Enio remembers about you -- and the way to prune it. Beside
            the other standing surfaces because memory speaks in every turn,
            and a thing with that reach must be one click from any thread. */}
        <TipButton tip="Memory" className="size-7" onClick={onMemory}>
          <Brain className="size-4" />
        </TipButton>
        {/* Accounts and servers: what Enio can reach beyond this machine.
            One door, beside the other standing surfaces — it was reachable
            only through the tool count on the right, which is where nobody
            looks for "connect my Google account". */}
        {onConnections && (
          <TipButton tip="Connections" className="size-7" onClick={onConnections}>
            <Plug className="size-4" />
          </TipButton>
        )}
        {/* Enio's own setup, apart from what the user connects: its own
            account today, whatever else is its own as it appears. */}
        {onSettings && (
          <TipButton tip="Settings" className="size-7" onClick={onSettings}>
            <Settings className="size-4" />
          </TipButton>
        )}
        {/* The managed note collection -- the first section that is an app
            rather than a door into the chat room. */}
        <TipButton tip="Notes" className="size-7" onClick={onNotes}>
          <NotebookPen className="size-4" />
        </TipButton>
        {/* The person's own apps: the ones added, and the ones to add. */}
        {onApps && (
          <TipButton tip="Apps" className="size-7" onClick={onApps}>
            <LayoutGrid className="size-4" />
          </TipButton>
        )}
        {/* Start and stop are user acts here, never tool calls -- the one
            design decision that makes a fabricated "I stopped and here is
            the summary" impossible. Hidden entirely when transcription is
            not installed: an affordance that cannot work is not shown. */}
        {onToggleMeeting && (
          <TipButton
            // While the last one is written up a press starts nothing and
            // says why; the tip says it before the press.
            tip={
              meeting?.status === "recording"
                ? "Stop recording"
                : meeting?.status === "transcribing" || meeting?.status === "summarizing"
                  ? "The last meeting is still being written up"
                  : "Record a meeting"
            }
            className={`size-7 ${meeting?.status === "recording" ? "text-destructive" : ""}`}
            onClick={onToggleMeeting}
          >
            <Disc className={`size-4 ${meeting?.status === "recording" ? "animate-pulse" : ""}`} />
          </TipButton>
        )}
        {meeting?.status === "recording" && (
          <RecordingClock startedAt={meeting.startedAt} />
        )}
        {(meeting?.status === "transcribing" || meeting?.status === "summarizing") && (
          <span className="text-xs text-muted-foreground">
            {meeting.status === "transcribing" ? "transcribing…" : "writing notes…"}
          </span>
        )}
        {/* Alarms and timers: what is set, a form to set another, and Stop
            for one that is ringing. Always there, as the way to set one. */}
        <AlarmBell ready={loaded && phase === "ready"} />
        {/* The hidden screen: drawn only while Enio works on one, with what
            is on it and Bring here. */}
        <HiddenScreen ready={loaded && phase === "ready"} />
        <TipButton tip="Files" className="size-7" onClick={onFiles}>
          <FolderOpen className="size-3.5" />
        </TipButton>
        {/* Only in the desktop window: the shells are its main process's,
            and the page served to a browser has none to show. */}
        {onToggleTerminal && (
          <TipButton
            tip={
              terminalBusy > 0 && !terminalOn
                ? `Terminal: ${terminalBusy} still running (⌃\`)`
                : terminalOn
                  ? "Hide terminal (⌃`)"
                  : "Terminal (⌃`)"
            }
            className={cn("relative size-7", terminalOn && "text-foreground")}
            onClick={onToggleTerminal}
          >
            <SquareTerminal className="size-3.5" />
            {/* Something runs behind a panel that was put away. */}
            {terminalBusy > 0 && <span aria-hidden className="absolute right-1 top-1 size-1.5 rounded-full bg-emerald-500" />}
          </TipButton>
        )}
        {/* The face. Shown only when the agent reports one can exist (the
            same rule as the meeting button), but kept while it is not yet
            installed: the card it opens is where setup lives. */}
        {onToggleAvatar && (
          <TipButton
            tip={avatarOn ? "Hide avatar" : "Avatar"}
            className={cn("size-7", avatarOn && "text-foreground")}
            onClick={onToggleAvatar}
          >
            <ScanFace className="size-4" />
          </TipButton>
        )}
        {/* Only when something is actually running. A process an agent started
            outlives its turn, so the one thing this bar must never do is let
            it run unseen -- but an always-present icon for the empty case
            would be a permanent reminder of nothing. The count is the label:
            "is anything running" is the question, and it is answered without
            opening anything. */}
        {running > 0 && (
          <button
            onClick={onCommands}
            className="flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-400"
            title={`${running} process${running === 1 ? "" : "es"} started by an agent — click to see or stop`}
          >
            <TerminalSquare className="size-3" />
            {running}
          </button>
        )}
        {/* Opens in the real browser, not in the app: the renderer has no
            navigation of its own, and a docs page loading inside the chat
            window would be a trap with no way back. */}
        <TipButton
          tip="Documentation"
          className="size-7"
          onClick={() => openExternal(DOCS_URL)}
        >
          <CircleHelp className="size-3.5" />
        </TipButton>
      </div>

      {/* Status sits right, and shrinks first: the title is one word and always
          fits, while the message can be a full sentence about a failure. */}
      {/* This side gives first, and what gives inside it is the model's
          name, which truncates. It used to shrink while the name did not,
          so at the window's minimum width the name pushed the meter and
          the dot off the edge. Only when the name is down to a few letters
          does the row of buttons start to scroll. */}
      <div className="ml-auto flex min-w-20 shrink-[100] items-center gap-2">
        {/* On a phone the row of buttons needs the width more than the
            model's name does; the dot still says whether Enio is up. */}
        <div className={cn("contents max-sm:hidden", !loaded && "hidden")}>
          <ModelPicker backendReady={phase === "ready"} />
          {/* Under 768 the meter was already off the window's edge. */}
          <div className="contents max-md:hidden">
            <ContextMeter context={context} />
          </div>
        </div>
        {/* Rendered only when there is something to say: an empty span still
            costs two flex gaps, which reads as a hole between the model name
            and the tool count now that the ready state sends no prose. */}
        {message && <span className="truncate">{message}</span>}
        {/* The tool count used to sit here as the door to the agents panel.
            Once the panel got its own button on the left, the number was
            answering a question nobody was asking — a raw count carries no
            decision — so it went. The per-agent view is where tools live. */}
        <span className={cn("size-2 shrink-0 rounded-full", DOT[phase] ?? DOT.starting)} />
      </div>
    </header>
  );
}

/**
 * How full the model's usable window is.
 *
 * The budget is not the model's advertised context length, which it cannot
 * actually use -- Maple's measured recall of a planted fact falls from 4/4 at
 * 1.5k tokens to 0/4 at 12k. It is the band where the model still remembers
 * what it was told, so "full" here means "about to be summarised", not "about
 * to error", and it comes from the *selected* model rather than a constant.
 * Hidden until a conversation is underway, since a meter reading zero teaches
 * nobody anything.
 */
function ContextMeter({ context }) {
  if (!context?.tokens) return null;
  const pct = Math.min(100, Math.round((context.tokens / context.budget) * 100));
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="flex shrink-0 items-center gap-1.5">
          <div className="h-1.5 w-10 overflow-hidden rounded-full bg-muted">
            <div
              className={cn(
                "h-full rounded-full transition-all",
                pct >= 90 ? "bg-amber-500" : "bg-muted-foreground/50",
              )}
              style={{ width: `${Math.max(pct, 4)}%` }}
            />
          </div>
          <span className="tabular-nums">{pct}%</span>
        </div>
      </TooltipTrigger>
      <TooltipContent>
        {context.tokens.toLocaleString()} / {context.budget.toLocaleString()} tokens of
        working context. Older turns are summarised past this.
      </TooltipContent>
    </Tooltip>
  );
}

/** Elapsed mm:ss while recording — a wait that visibly counts. */
function RecordingClock({ startedAt }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const s = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return <span className="text-xs tabular-nums text-destructive">{mm}:{ss}</span>;
}
