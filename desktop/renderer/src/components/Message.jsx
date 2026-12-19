import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Thinking } from "@/components/Thinking";
import { Widget } from "@/components/Widget";
import { AttachmentPreviews } from "@/components/AttachmentPreviews";
import { SendToAi } from "@/components/SendToAi";
import { TeachPanel } from "@/components/TeachPanel";
import { StepsPanel } from "@/components/StepsPanel";
import { SourcesFooter } from "@/components/Sources";
import { MessageActions } from "@/components/MessageActions";
import { saveExemplar } from "@/lib/conversations";
import { ChevronDown, ChevronRight, Cloud, Code, FileText, FolderOpen, Info, Plug, SquareTerminal } from "lucide-react";
import { cn } from "@/lib/utils";
import { escapeHtml, renderMarkdownish } from "@/lib/markdown";
import { panelDestination } from "@/lib/panels";
import { getApps, madeAt, openAsProject, openInEditor, storeFolder } from "@/lib/computer-apps";
import { cdInFull } from "@/lib/store-paths";
import { openTerminalAt, terminalAvailable, toTerminal } from "@/lib/terminal";
import { RememberPopover } from "@/components/RememberPopover";
import { copyText, openExternal } from "@/lib/outside";

/**
 * One turn. User text is rendered through the same escaping path as model
 * output -- it is echoed back into innerHTML either way, so treating it as
 * trusted just because the user typed it would be a mistake.
 */
export function Message({
  role,
  content,
  agent = null,
  /** The app of Enio's own the turn was in, when it was in one. */
  app = null,
  /** The cloud model that answered in place of Enio's own, when one did. */
  cloud = null,
  tools = [],
  /** The same calls with what each one was and how it went, so a badge can
   *  be opened. Absent on a turn that predates this, which is why the badge
   *  only becomes a button when there is something behind it. */
  calls = [],
  widgets = [],
  sources = [],
  artifacts = [],
  files = [],
  // The camera's picture this message was sent with (lib/camera.js). The
  // window's own copy: a conversation opened again has none.
  seen = null,
  notices = [],
  // The closing notes the model put under its own answer, taken off the
  // reply by the agent. Offered shut: they are about the reply, and one
  // that mattered is a press away.
  asides = [],
  // A guard withdrew the reply mid-stream and re-answered. Rendered ABOVE
  // the bubble, unlike notices (footers about attachment quality), because
  // it is a retraction: it has to be read before the answer, not after.
  withdrawn = null,
  thinking = 0,
  startedAt = null,
  error = false,
  streaming = false,
  onOpenFile,
  onOpenArtifact,
  onAskBigger,
  askable = [],
  onAskCloud,
  onCloudSetup,
  installed = [],
  onAskLocal,
  upgrade = null,
  onTryUpgrade,
  // Voice conversation is using the speaker: read-aloud would talk over
  // it and into what must not be an open mic.
  speakDisabled = false,
  // For "remember this": the question this answered (context for the
  // distillation) and the conversation it belongs to (so the facts are
  // filed under it). Absent on user messages, which are not rememberable.
  question = null,
  sessionId = null,
  projectId = null,
  onProjectOpened,
  // Where the answer's substance came from: web | files | memory | model.
  // Stated by the harness from what ran, never by the reply.
  basis = null,
  // Opens a part of the app named by an enio://panel link in the reply.
  onOpenPanel = null,
}) {
  const [remembering, setRemembering] = useState(false);
  const [teaching, setTeaching] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  // Which tool badge is open, if any. One at a time: the panel sits under the
  // whole row, so two open at once would read as one list.
  const [openTool, setOpenTool] = useState(null);
  const isUser = role === "user";
  const waiting = streaming && !isUser && !error && content.length === 0;
  // Where the store is on disk, for a command in the reply that steps into
  // it (lib/store-paths.js). Asked only by a reply that names the store.
  const [storeRoot, setStoreRoot] = useState("");
  const namesStore = !isUser && content.includes("assets/");
  useEffect(() => {
    let live = true;
    if (namesStore) storeFolder().then((f) => live && setStoreRoot(f));
    return () => {
      live = false;
    };
  }, [namesStore]);

  // A created file named in the reply becomes a live link to the canvas.
  // Exact, not guessed: only paths this turn's tools actually wrote are
  // linkified, so prose that merely resembles a filename stays prose. Runs
  // on the rendered HTML because the paths were escaped with everything
  // else, making the escaped string a safe literal to match.
  let html = renderMarkdownish(isUser ? content : cdInFull(content, storeRoot));
  const linked = new Set();
  if (!isUser && onOpenArtifact) {
    for (const a of artifacts) {
      const needle = escapeHtml(a.path);
      if (!html.includes(needle)) continue;
      linked.add(a.path);
      html = html
        .split(needle)
        .join(
          `<a data-canvas-file="${needle}" title="Open in canvas" class="cursor-pointer font-mono underline decoration-dotted underline-offset-2">${needle}</a>`,
        );
    }
  }
  // The chip is the fallback for files the reply never named -- when the
  // text carries the link, a second button saying the same thing is noise.
  const chipArtifacts = artifacts.filter((a) => !linked.has(a.path));

  return (
    <div className={cn("flex flex-col gap-1.5", isUser ? "items-end" : "items-start")}>
      {isUser && files.length > 0 && <AttachmentPreviews names={files} onOpen={onOpenFile} />}
      {/* What the camera showed when this was sent: the picture Enio was
          given, so "what is this?" can be checked against what was held up. */}
      {isUser && seen && (
        <img
          src={seen}
          alt="What your camera showed when you sent this message"
          title="What your camera showed when you sent this message"
          className="h-20 w-auto rounded-md border object-cover"
          data-testid="camera-seen"
        />
      )}
      {(agent || app || cloud || tools.length > 0) && (
        <div className="flex flex-wrap gap-1">
          {/* Who answered, stated by the harness rather than by the reply --
              the router's pick decides which tools even existed this turn,
              so a reply that could not do something is only explicable with
              it. Same rule as the MCP badge: provenance a model cannot
              misattribute. */}
          {/* An app answers as itself. One agent serves every app, and its
              name says nothing to the person who asked Contacts; the route
              is still on the trace for anybody debugging. No "@": an app is
              not something a message is addressed to that way. */}
          {/* A cloud model answered: the conversation and what the tools
              returned were sent to its provider. Said on every such reply
              and filled, where the other labels are outlines, because it
              is the one that says something left this computer. */}
          {cloud && (
            <Badge
              className="gap-1 text-[11px]"
              data-testid="reply-cloud"
              title={`Answered by ${cloud.model || "a cloud model"} through the ${cloud.name}. This conversation, and what Enio's tools returned in it, was sent to the provider.`}
            >
              <Cloud className="size-3" />
              {cloud.model || cloud.name}
            </Badge>
          )}
          {app ? (
            <Badge variant="outline" className="text-[11px]" data-testid="reply-app" title={agent && !cloud ? `Answered by the ${agent} agent` : undefined}>
              {app.name}
            </Badge>
          ) : cloud ? null : agent ? (
            <Badge variant="outline" className="text-[11px]">
              @{agent}
            </Badge>
          ) : null}
          {/* Provenance, in one word. Four closed cases the harness derives
              from what actually ran -- the model will call anything its own,
              this cannot. "from the model" is the one that matters most: it
              is the honest name for "the weights alone", and the reader
              should be able to see it at a glance. */}
          {!isUser && basis && (
            <Badge
              variant="outline"
              className={`text-[11px] ${
                basis === "model" ? "border-amber-500/50 text-amber-700 dark:text-amber-400" : "text-muted-foreground"
              }`}
              title={
                basis === "web"
                  ? "Answered from pages read on the web this turn"
                  : basis === "files"
                    ? "Answered from files read this turn"
                    : basis === "memory"
                      ? "Answered from a fact in Enio's memory — something you or it chose to keep"
                      : basis === "conversation"
                        ? "Answered from something said earlier in this conversation"
                        : "Answered by the model alone — nothing was looked up. Treat specifics with care."
              }
            >
              {basis === "web"
                ? "from the web"
                : basis === "files"
                  ? "from files"
                  : basis === "memory"
                    ? "from memory"
                    : basis === "conversation"
                      ? "from this conversation"
                      : "from the model"}
            </Badge>
          )}
          {countCalls(tools).map(({ name, calls: count }) => {
            // `server__tool` is the wire format every MCP tool is named by
            // (wireName in tools/mcp.ts); no built-in contains the separator,
            // and a test pins that. Naming the server here is the honest
            // channel for provenance: the reply is written by a model that
            // will claim third-party content as its own, this is not.
            const at = name.indexOf("__");
            const server = at > 0 ? name.slice(0, at) : null;
            const mine = calls.filter((c) => c.name === name);
            const failed = mine.some((c) => c.status === "failed" || c.status === "refused");
            return (
              <Badge
                key={name}
                variant="secondary"
                // A badge is a button only when there is something behind it:
                // a turn restored from before call details existed has the
                // name and nothing else, and a control that opens an empty
                // panel is worse than a label.
                onClick={mine.length > 0 ? () => setOpenTool(openTool === name ? null : name) : undefined}
                className={`font-mono text-[11px] ${mine.length > 0 ? "cursor-pointer hover:bg-secondary/70" : ""} ${
                  failed ? "text-destructive" : ""
                }`}
                title={
                  server
                    ? `from the "${server}" MCP connection`
                    : mine.length > 0
                      ? "Click to see what it ran"
                      : undefined
                }
              >
                {server && <Plug className="mr-1 inline size-3 opacity-60" />}
                {server ? `${server} · ${name.slice(at + 2)}` : name}
                {count > 1 && <span className="ml-1 opacity-60">×{count}</span>}
              </Badge>
            );
          })}
        </div>
      )}

      {/* What the opened badge actually ran. Below the badges rather than in a
          tooltip, because a command is often long and always worth reading in
          full -- and because "did it work" is half the question. */}
      {openTool && calls.some((c) => c.name === openTool) && (
        <div className="flex w-full max-w-[85%] flex-col gap-1 rounded-md border bg-muted/30 p-2">
          {calls
            .filter((c) => c.name === openTool)
            .map((c, i) => (
              <div key={i} className="flex items-start gap-2">
                <span
                  className={`mt-1 size-1.5 shrink-0 rounded-full ${
                    c.status === "failed" || c.status === "refused"
                      ? "bg-destructive"
                      : c.status === "background"
                        ? "bg-emerald-500"
                        : "bg-muted-foreground/50"
                  }`}
                />
                <div className="min-w-0 flex-1">
                  <p className="break-all font-mono text-[11px] leading-relaxed">
                    {c.detail || "(no arguments)"}
                  </p>
                  {c.status !== "ok" && (
                    <p className="text-[10px] text-muted-foreground">
                      {c.status === "background"
                        ? "left running in the background"
                        : c.status === "refused"
                          ? "refused"
                          : "failed"}
                    </p>
                  )}
                </div>
              </div>
            ))}
        </div>
      )}


      {/* Images come BEFORE the text: the text is a reading of the picture,
          so the evidence sits above the claim — see the shot first, then what
          the model made of it. Other widgets stay below (the text is the
          answer; they are a quicker view of the same answer). */}
      {widgets.some((w) => w.type === "image") && (
        <div className="flex w-full max-w-[85%] flex-col gap-2">
          {widgets
            .filter((w) => w.type === "image")
            .map((w, i) => (
              <Widget key={`image-${i}`} widget={w} onOpenFile={onOpenFile} />
            ))}
        </div>
      )}

      {withdrawn && !isUser && (
        <div className="flex max-w-[85%] items-start gap-2 rounded-md border border-dashed border-amber-500/50 bg-amber-500/5 px-3 py-2 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
          <span>{withdrawn}</span>
        </div>
      )}
      {waiting ? (
        <Thinking startedAt={startedAt} chars={thinking} />
      ) : (
        <div
          className={cn(
            "max-w-[85%] rounded-lg px-3.5 py-2.5 text-sm leading-relaxed",
            isUser
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-foreground",
            error && "bg-destructive/10 text-destructive",
            // A trailing block cursor once tokens are arriving, so a pause
            // mid-answer still reads as movement.
            streaming &&
              "after:ml-0.5 after:inline-block after:h-4 after:w-1.5 after:translate-y-0.5 after:animate-pulse after:bg-current",
          )}
          onClick={(e) => onBodyClick(e, onOpenArtifact, onOpenPanel)}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      )}

      {/* Only once the answer is complete: buttons that appear mid-stream
          invite copying half a sentence. A user's own message is always
          complete, and worth copying too -- a long prompt is often the thing
          you want to reuse or edit. Reading it back is not, so that button is
          only on the replies. */}
      {!waiting && !streaming && !error && content.trim() && (
        <MessageActions
          content={content}
          canSpeak={!isUser && !speakDisabled}
          onAskBigger={!isUser ? onAskBigger : undefined}
          askable={!isUser ? askable : []}
          onAskCloud={!isUser ? onAskCloud : undefined}
          onCloudSetup={!isUser ? onCloudSetup : undefined}
          installed={!isUser ? installed : []}
          onAskLocal={!isUser ? onAskLocal : undefined}
          gap={basis === "model"}
          upgrade={upgrade}
          onTryUpgrade={!isUser ? onTryUpgrade : undefined}
          onRemember={!isUser && !error ? () => setRemembering((v) => !v) : undefined}
          remembering={remembering}
          onGoodAnswer={
            !isUser && question ? () => saveExemplar(question, content) : undefined
          }
          onTeach={!isUser && question ? () => setTeaching((v) => !v) : undefined}
          teaching={teaching}
          // A reply still being written has no record yet, and one with no
          // question before it (a harness line) has no turn to find.
          onSteps={!isUser && question && !streaming ? () => setStepsOpen((v) => !v) : undefined}
          stepsOpen={stepsOpen}
        />
      )}
      {stepsOpen && (
        <StepsPanel question={question ?? ""} answer={content} sessionId={sessionId} onClose={() => setStepsOpen(false)} />
      )}
      {teaching && (
        <TeachPanel
          question={question ?? ""}
          answer={content}
          sessionId={sessionId}
          onOpenArtifact={onOpenArtifact}
          onClose={() => setTeaching(false)}
        />
      )}
      {remembering && (
        <RememberPopover
          question={question ?? ""}
          answer={content}
          sessionId={sessionId}
          onClose={() => setRemembering(false)}
        />
      )}

      {/* Files this reply created, as buttons rather than prose: the text
          may name the file, but a name in a sentence is not a way to open
          it. Click pins the file in the canvas. */}
      {!isUser && <MadeFiles artifacts={artifacts} chips={chipArtifacts} sessionId={sessionId} projectId={projectId} onProjectOpened={onProjectOpened} onOpenArtifact={onOpenArtifact} />}

      {/* A handoff file's next step is leaving the machine, so the reply
          that wrote one gets a send button — keyed on the filename the
          skill mandates, which is the harness detecting from tool output,
          never from the model announcing itself. */}
      {!isUser &&
        artifacts
          .filter((a) => /(^|\/)handoff-[^/]*\.md$/i.test(a.path))
          .slice(0, 1)
          .map((a) => (
            <SendToAi key={a.path} path={a.path} onOpenArtifact={onOpenArtifact} />
          ))}

      <SourcesFooter sources={sources} onOpenFile={onOpenFile} />

      {/* Addressed to the reader, not the model: how the attachment was read
          and what would read it better. Kept out of the prompt on purpose --
          telling the model its eyesight is limited makes it announce the
          limitation rather than answer. */}
      {!isUser && asides.length > 0 && (
        <details className="w-full max-w-[85%] text-xs text-muted-foreground" data-testid="reply-asides">
          <summary className="cursor-pointer select-none">
            {asides.length === 1 ? "Enio's note on this reply" : `Enio's notes on this reply (${asides.length})`}
          </summary>
          <ul className="mt-1 flex list-none flex-col gap-1 border-l pl-3">
            {asides.map((note, i) => (
              <li key={i} className="whitespace-pre-wrap">{String(note).replace(/^[\s>*_]+|[\s*_]+$/g, "")}</li>
            ))}
          </ul>
        </details>
      )}

      {notices.length > 0 && (
        <div className="flex w-full max-w-[85%] flex-col gap-1">
          {notices.map((n, i) => (
            <div
              key={i}
              className="flex items-start gap-2 rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground"
            >
              <Info className="mt-0.5 size-3.5 shrink-0" />
              <span className="[&>code]:rounded [&>code]:bg-muted [&>code]:px-1">{noticeWithLinks(n, onOpenPanel)}</span>
            </div>
          ))}
        </div>
      )}

      {/* Below the text, never instead of it. The sentence is the answer; this
          is the same answer in a form that is quicker to read. */}
      {widgets.some((w) => w.type !== "image") && (
        <div className="flex w-full max-w-[85%] flex-col gap-2">
          {widgets
            .filter((w) => w.type !== "image")
            .map((w, i) => (
              // By the thing it is, not where it sits: the thread is keyed
              // by position, so a card kept its state across a change of
              // conversation and could run the steps of the plan that had
              // been in its place.
              <Widget key={w.id ? `${w.type}-${w.id}` : `${w.type}-${i}`} widget={w} onOpenFile={onOpenFile} sessionId={sessionId} />
            ))}
        </div>
      )}
    </div>
  );
}

/**
 * Copy a fenced code block.
 *
 * Delegated from the container because the markdown is injected as a string
 * and there is no element to attach a handler to. Routed through the main
 * process for the same reason the message-level copy is: the renderer's
 * clipboard API is blocked under this CSP.
 */
/**
 * Clicks inside the rendered answer.
 *
 * The body is injected as a string, so there is no React left to hang a
 * handler on and both of these arrive by delegation. A link goes to the real
 * browser through the main process: the renderer has no navigation of its own,
 * and a page loading inside the chat window would be a trap with no way back.
 */
/**
 * A notice may offer a part of the app -- "Connect yours in [Connections]
 * (enio://panel/accounts/add)" -- the same link the panel grammar's replies
 * carry. Notices are plain text otherwise, so this is the one piece of
 * markup they get: a tool's honest "not yours" is more useful when the
 * remedy is a click away rather than a name to go looking for.
 */
/** A file that is read, not run: it belongs in the canvas. */
const READ_NOT_RUN = /\.(md|markdown|txt|pdf|docx?|rtf|eml|csv|png|jpe?g|gif|webp|bmp|tiff?|svg)$/i;

/**
 * What a reply made, under it.
 *
 * One file, or a set of documents, is a chip each: a click pins it in the
 * canvas. Several files with source among them are an app, and six chips
 * with a long path each said nothing about how to work on it: one press
 * opens the whole folder in the code editor instead (the agent works out
 * the folder from the file), with the files a line below for whoever wants
 * one of them in the canvas, and the folder's full path under it for a
 * terminal. With no code editor on the machine there is nothing to press,
 * so the chips stay, over the same path.
 */
function MadeFiles({ artifacts, chips, onOpenArtifact, sessionId, projectId, onProjectOpened }) {
  const [apps, setApps] = useState(null);
  const [folder, setFolder] = useState("");
  // Whether this is a code project, and the project its folder is in.
  const [made, setMade] = useState({ code: false, project: null });
  const [opening, setOpening] = useState(false);
  const [copied, setCopied] = useState(false);
  const [listed, setListed] = useState(false);
  const [error, setError] = useState("");
  // The files are not on this computer: deleted, or this Enio's data was
  // loaded from a file without its assets.
  const [gone, setGone] = useState(false);
  const asApp = artifacts.length > 1 && artifacts.some((a) => !READ_NOT_RUN.test(a.path));
  const first = artifacts[0]?.path ?? "";
  useEffect(() => {
    let live = true;
    if (asApp) {
      getApps().then((a) => live && setApps(a));
      // A file that has since gone has no folder to name: the card says
      // so and offers nothing to press that would open an empty tab.
      madeAt(first)
        .then((m) => {
          if (!live) return;
          setGone(false);
          setFolder(m.folder);
          setMade({ code: m.code, project: m.project });
        })
        .catch((err) => {
          if (live && err?.status === 404) setGone(true);
        });
    }
    return () => {
      live = false;
    };
    // Asked again when the open project changes: the line says which.
  }, [asApp, first, projectId]);

  const list = (items) => (
    <div className="flex max-w-[85%] flex-wrap gap-1.5">
      {items.map((a) => (
        <button
          key={a.path}
          type="button"
          title={onOpenArtifact ? "Open in canvas" : undefined}
          disabled={!onOpenArtifact}
          onClick={() => onOpenArtifact?.(a.path)}
          className="inline-flex max-w-full items-center gap-1.5 rounded-md border bg-muted/40 px-2.5 py-1.5 text-xs enabled:hover:bg-muted"
        >
          <FileText className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 break-all font-mono">{a.path}</span>
        </button>
      ))}
    </div>
  );
  if (!asApp) return chips.length > 0 ? list(chips) : null;
  if (gone) {
    return (
      <div className="flex max-w-[85%] flex-col gap-1.5" data-testid="made-gone">
        {chips.length > 0 && list(chips)}
        <p className="text-[11px] text-muted-foreground">
          These files cannot be found on this computer. Ask for them again to have them made.
        </p>
      </div>
    );
  }

  // The reply names its files as the tools address them, relative to a
  // workspace a terminal is not in. This is the folder in full, and a
  // press copies it.
  const where = folder ? (
    <button
      type="button"
      data-testid="made-folder"
      title="Copy this path"
      onClick={async () => {
        await copyText(folder);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      className="max-w-full truncate text-left font-mono text-[11px] text-muted-foreground hover:text-foreground"
    >
      {copied ? "Copied" : folder}
    </button>
  ) : null;

  // A shell of the person's own in that folder, where what was made is
  // installed and started. Only in the desktop window, which has the shells.
  const terminal =
    folder && terminalAvailable() ? (
      <button
        type="button"
        data-testid="made-terminal"
        onClick={() => openTerminalAt(folder)}
        title="Opens a terminal in the folder these files are in"
        className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-2.5 py-1.5 text-xs hover:bg-muted"
      >
        <SquareTerminal className="size-3.5 shrink-0 text-muted-foreground" />
        Terminal
      </button>
    ) : null;

  // A code folder with no project round it is worked on blind: nothing
  // says where a command runs or what a bare path means, and nothing
  // checks an edit. One press makes it a project and opens it; the
  // conversation moves into it. Never done unasked (a project is opened by
  // a person), so it is a button and stays one.
  const inProject = made.project && made.project.id === projectId;
  const asProject = async () => {
    setOpening(true);
    try {
      const opened = await openAsProject(first, sessionId);
      setMade({ code: true, project: { id: opened.id, name: opened.name, open: true } });
      setError("");
      onProjectOpened?.(opened);
    } catch (err) {
      setError(String(err?.message ?? err));
    } finally {
      setOpening(false);
    }
  };
  const project = !made.code ? null : inProject ? (
    <span data-testid="made-in-project" className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
      <FolderOpen className="size-3" />
      In project {made.project.name}
    </span>
  ) : (
    <button
      type="button"
      data-testid="made-project"
      onClick={asProject}
      disabled={opening}
      title={
        made.project
          ? "Opens the project this folder is in"
          : "Makes a project of this folder and opens it, so Enio works in it: commands run there and edits are checked"
      }
      className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-2.5 py-1.5 text-xs hover:bg-muted disabled:opacity-60"
    >
      <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
      {made.project ? `Open project ${made.project.name}` : "Open as a project"}
    </button>
  );

  // Found, or several found and none chosen: the press says which is missing.
  const editor = apps && apps.choice !== "none";
  if (!editor) {
    return (
      <div className="flex max-w-[85%] flex-col gap-1.5" data-testid="made-app">
        {chips.length > 0 && list(chips)}
        {(terminal || project) && (
          <div className="flex flex-wrap items-center gap-2">
            {terminal}
            {project}
          </div>
        )}
        {where}
        {error && <p className="text-[11px] text-destructive">{error}</p>}
      </div>
    );
  }

  const open = async () => {
    try {
      await openInEditor(first);
      setError("");
    } catch (err) {
      setError(String(err?.message ?? err));
    }
  };
  const Chevron = listed ? ChevronDown : ChevronRight;
  return (
    <div className="flex max-w-[85%] flex-col gap-1.5" data-testid="made-app">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={open}
          title="Opens the folder these files are in"
          className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-2.5 py-1.5 text-xs hover:bg-muted"
        >
          <Code className="size-3.5 shrink-0 text-muted-foreground" />
          {apps.editor ? `Open in ${apps.editor.name}` : "Open in your code editor"}
        </button>
        {terminal}
        {project}
        <button
          type="button"
          onClick={() => setListed((v) => !v)}
          aria-expanded={listed}
          className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground"
        >
          <Chevron className="size-3" />
          {artifacts.length} files
        </button>
      </div>
      {where}
      {error && <p className="text-[11px] text-destructive">{error}</p>}
      {listed && list(artifacts)}
    </div>
  );
}

function noticeWithLinks(text, onOpenPanel) {
  const parts = [];
  // Two link kinds: a part of the app, and a path to hand to the editor
  // (the coder's "Open in Cursor: a.js · b.js").
  const re = /\[([^\]]+)\]\(enio:\/\/(panel|editor)\/([^)]+)\)/gi;
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const [, label, kind, rest] = m;
    // Not a place the list holds (lib/panels.js): its words, nothing to press.
    const to = /^panel$/i.test(kind) ? panelDestination(`enio://panel/${rest}`) : null;
    if (/^panel$/i.test(kind) && !to) {
      parts.push(label);
      last = re.lastIndex;
      continue;
    }
    const open = () => {
      if (to) onOpenPanel?.(to.panel, to.view);
      else openInEditor(decodeURIComponent(rest)).catch(() => {});
    };
    parts.push(
      <button key={m.index} type="button" className="underline underline-offset-2 hover:text-foreground" onClick={open}>
        {label}
      </button>,
    );
    last = re.lastIndex;
  }
  if (parts.length === 0) return text;
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function onBodyClick(event, onOpenArtifact, onOpenPanel) {
  // A created file's name in the prose IS the reference -- clicking it pins
  // the file in the canvas, same as the chip it replaces.
  const canvasFile = event.target.closest("[data-canvas-file]");
  if (canvasFile) {
    event.preventDefault();
    onOpenArtifact?.(canvasFile.getAttribute("data-canvas-file"));
    return;
  }
  const link = event.target.closest("a[data-link]");
  if (link) {
    event.preventDefault();
    const href = link.getAttribute("href") ?? "";
    // enio://panel/<name>[/add]: the part of the app the reply offered to
    // open, reopenable from the message after the dialog was closed.
    // Checked against the list again here, not only where it was drawn.
    if (/^enio:\/\/panel\//i.test(href)) {
      const to = panelDestination(href);
      if (to) onOpenPanel?.(to.panel, to.view);
      return;
    }
    // enio://editor/<path>: a file the reply offers to open in the editor.
    const editor = /^enio:\/\/editor\/(.+)$/i.exec(href);
    if (editor) {
      openInEditor(decodeURIComponent(editor[1])).catch(() => {});
      return;
    }
    openExternal(href);
    return;
  }
  if (runCodeBlock(event)) return;
  copyCodeBlock(event);
}

// The block's text as it is drawn, which is the path in full where the
// model wrote one from the workspace (store-paths.js).
function runCodeBlock(event) {
  const button = event.target.closest("[data-run-code]");
  if (!button) return false;
  const code = button.closest("div")?.parentElement?.querySelector("code");
  if (code) toTerminal(code.textContent ?? "");
  return true;
}

async function copyCodeBlock(event) {
  const button = event.target.closest("[data-copy-code]");
  if (!button) return;
  const code = button.closest("div")?.parentElement?.querySelector("code");
  if (!code) return;
  await copyText(code.textContent ?? "");
  const previous = button.textContent;
  button.textContent = "Copied";
  setTimeout(() => {
    button.textContent = previous;
  }, 1200);
}

/**
 * One badge per tool, with how many times it ran.
 *
 * A turn that searches four times used to print four identical badges, which
 * says nothing the first one did not and pushes everything else down the
 * screen. Ordered by first use, so the row still reads as the sequence of what
 * happened rather than as an alphabetised inventory.
 */
function countCalls(tools) {
  const order = [];
  const counts = new Map();
  for (const name of tools) {
    if (!counts.has(name)) order.push(name);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return order.map((name) => ({ name, calls: counts.get(name) }));
}
