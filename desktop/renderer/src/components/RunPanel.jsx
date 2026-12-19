import { useEffect, useRef } from "react";
import { Check, ChevronDown, ChevronRight, Loader2, Minus, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MailWidget } from "@/components/widgets/MailWidget";
import { openExternal } from "@/lib/outside";
import { runSummary, runWord, saidShown, skippedText, startedByText, tookText, withAddresses } from "@/lib/run-view";

/** What a step said, as plain text with each web address in it something
 *  to press (lib/run-view.js). It opens in the person's browser, never in
 *  this window. */
export function StepText({ text }) {
  return withAddresses(text).map((part, i) =>
    part.href ? (
      <a
        key={i}
        href={part.href}
        rel="noreferrer"
        className="break-all underline underline-offset-2 hover:text-foreground/70"
        onClick={(e) => {
          e.preventDefault();
          openExternal(part.href);
        }}
      >
        {part.text}
      </a>
    ) : (
      part.text
    ),
  );
}

/**
 * What a run of an automation did, read in the editor it was run from.
 *
 * A run pressed in the editor used to leave a ring on each step and one
 * line for the whole of it; what a step said was a few scrolling lines
 * behind a click on that step, and a message a step wrote was waiting in
 * the outbox with no button for it anywhere in the window. This is the
 * run written out: each step in the order it ran, what it called while it
 * worked, what it said in full, and what it left behind, each with the
 * control that acts on it. A file is named, a row has its Undo, a message
 * has the card that sends it.
 *
 * It is not a conversation and is not drawn as one. Nobody typed a step's
 * prompt and there is nothing to answer here: a run takes no input, so
 * there is no message box, and what the steps said is put into no thread.
 * A run asked for in a conversation is still answered in that
 * conversation (FlowWidget).
 *
 * The same panel reads a past run (lib/run-view.js gives both one shape),
 * so a run a schedule started with nobody there is read here too, and a
 * message it wrote is sent from here.
 *
 * It runs nothing. Run and Stop are the editor's; this only shows.
 */
export function RunPanel({
  run,
  /** Past runs of this automation, newest first, for the picker. */
  runs = [],
  onPick,
  /** How many steps the automation has, for a run in flight. */
  total = 0,
  titleOf,
  agentOf,
  selected = null,
  onSelect,
  onUndo,
  /** A run or an Undo is under way: the Undo buttons wait. */
  busy = false,
  open,
  onToggle,
}) {
  const body = useRef(null);
  const live = Boolean(run?.live);
  const steps = run?.steps ?? [];
  // While a run is in flight the newest step is the one being read, and
  // when it ends the last step is: it is the answer, and a message it
  // wrote is under it. The last step's end and the run's arrive together,
  // so "was in flight a moment ago" counts. Not for a past run, which is
  // read from its top.
  const wasLive = useRef(false);
  const newest = steps.length ? `${steps.length}:${steps[steps.length - 1].status}` : "";
  useEffect(() => {
    const follow = live || wasLive.current;
    wasLive.current = live;
    if (!follow || !open) return;
    const box = body.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [live, open, newest]);

  if (!run) return null;
  const when = whenText(run.startedAt);
  const by = startedByText(run.startedBy);
  // The run in flight is not among the stored ones yet; a draft has none.
  const picked = runs.some((r) => r.id === run.id) ? run.id : "";
  const listed = runs.length > 0 && !live;

  return (
    <section
      className={`flex shrink-0 flex-col overflow-hidden rounded-md border ${open ? "h-[42%] min-h-36" : ""}`}
      aria-label="What the run did"
      data-testid="run-panel"
    >
      {/* It wraps: beside a narrow canvas the list of runs takes a line of
          its own under the summary, which it was otherwise drawn over. */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 bg-muted/40 px-2 py-1">
        <button
          type="button"
          className="flex min-w-0 flex-[1_1_11rem] items-center gap-1.5 text-left text-xs"
          onClick={onToggle}
          aria-expanded={open}
          data-testid="run-panel-toggle"
        >
          {open ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
          {run.status === "running" && live && <Loader2 className="size-3 shrink-0 animate-spin text-amber-500" />}
          <span className="min-w-0 font-medium" role="status" data-testid="run-summary">
            {runSummary(run, total, run.from ? (titleOf?.(run.from) ?? "") : "")}
          </span>
          {/* The list of runs says when and by whom; said here only when
              there is no list (a run in flight, a canvas never saved). */}
          {!listed && (
            <span className="truncate text-muted-foreground">{[live ? "" : when, by].filter(Boolean).join(" · ")}</span>
          )}
        </button>
        {listed && (
          <select
            className="min-w-0 max-w-full flex-[0_1_auto] rounded border bg-transparent px-1 py-0.5 text-[11px]"
            aria-label="Which run to show"
            value={picked}
            onChange={(e) => e.target.value && onPick?.(e.target.value)}
            data-testid="run-picker"
          >
            {!picked && <option value="">This run</option>}
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {[whenText(r.startedAt), runWord(r.status), startedByText(r.startedBy)].filter(Boolean).join(" · ")}
              </option>
            ))}
          </select>
        )}
      </div>

      {open && (
        <div ref={body} className="min-h-0 flex-1 overflow-y-auto px-2 py-1.5">
          {run.error && steps.length === 0 && <p className="text-xs text-destructive">{run.error}</p>}
          {steps.length === 0 && !run.error && (
            <p className="text-xs text-muted-foreground">{live ? "Waiting for the first step…" : "This run recorded no steps."}</p>
          )}
          <ol className="flex flex-col gap-2">
            {steps.map((step, i) => {
              const title = titleOf?.(step.nodeId);
              const agent = agentOf?.(step.nodeId);
              return (
                <li
                  key={step.nodeId}
                  className={`rounded-md border px-2 py-1.5 ${selected === step.nodeId ? "border-foreground/40" : ""}`}
                  data-testid="run-step"
                  data-status={step.status}
                >
                  <button
                    type="button"
                    className="flex w-full flex-wrap items-baseline gap-x-1.5 text-left text-xs"
                    onClick={() => title && onSelect?.(step.nodeId)}
                    title={title ? "Show this step on the canvas" : undefined}
                  >
                    <StatusMark status={step.status} />
                    <span className="min-w-0 truncate font-medium">
                      {i + 1}. {title ?? "A step this automation no longer has"}
                    </span>
                    {step.by ? (
                      // Answered off this computer: said in place of the
                      // agent, from what the run kept, so an old run says
                      // it whatever the step is set to now.
                      <span className="shrink-0 font-medium" data-testid="run-step-by">
                        sent to {step.by}
                      </span>
                    ) : (
                      agent && <span className="shrink-0 text-muted-foreground">@{agent}</span>
                    )}
                    <span className="ml-auto shrink-0 text-[10px] text-muted-foreground" data-testid={step.carried ? "run-step-carried" : undefined}>
                      {step.carried ? "not run again: from an earlier run" : step.status === "running" ? "working…" : tookText(step.ms)}
                    </span>
                  </button>

                  {step.status === "running" && (step.tool || step.content) && (
                    <div className="mt-1 pl-5 text-[11px] leading-snug text-muted-foreground">
                      {step.tool && <p className="font-mono">{step.tool}…</p>}
                      {step.content && <p className="whitespace-pre-wrap">{step.content}</p>}
                    </div>
                  )}

                  {step.status === "finished" && (
                    <p className="mt-1 whitespace-pre-wrap pl-5 text-xs leading-snug" data-testid="run-step-said">
                      {saidShown(step) ? <StepText text={saidShown(step)} /> : "(It finished without saying anything.)"}
                    </p>
                  )}
                  {step.status === "finished" && step.mail && !saidShown(step).startsWith(step.mail) ? (
                    // What the run itself did with the message, when the
                    // step's own line does not already say it: why it was
                    // not sent, or that the person was told. The agent's
                    // sentence. (A message the run sent opens with it.)
                    <p className="mt-1 pl-5 text-xs font-medium leading-snug" data-testid="run-step-mail">
                      {step.mail}
                    </p>
                  ) : null}
                  {step.status === "failed" && (
                    <p className="mt-1 whitespace-pre-wrap pl-5 text-xs leading-snug text-destructive" data-testid="run-step-failed">
                      {step.error || "It failed and gave no reason."}
                    </p>
                  )}
                  {step.status === "skipped" && (
                    <p className="mt-1 pl-5 text-xs text-muted-foreground">{skippedText(step)}</p>
                  )}

                  {step.files.length > 0 && (
                    <p className="mt-1 pl-5 text-[11px] text-muted-foreground">
                      Made:
                      {step.files.map((p) => (
                        <code key={p} className="ml-1.5 break-all rounded bg-muted px-1 py-0.5">{p}</code>
                      ))}
                    </p>
                  )}

                  {step.wrote?.undo && !step.tookBack && (
                    <div className="mt-1 flex items-center gap-2 pl-5 text-[11px] text-muted-foreground">
                      <span className="min-w-0 truncate">
                        {step.wrote.kind === "added" ? "Added" : step.wrote.kind === "removed" ? "Removed" : "Changed"}: {step.wrote.title}
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-5 shrink-0 gap-1 px-1.5 text-[10px] aria-disabled:opacity-50"
                        title={`Take back what this step wrote: ${step.wrote.title}`}
                        onClick={() => onUndo?.(step.nodeId, step.wrote)}
                        data-testid="run-step-undo"
                        {...(busy ? { "aria-disabled": true } : {})}
                      >
                        <Undo2 className="size-3" /> Undo
                      </Button>
                    </div>
                  )}
                  {step.tookBack && (
                    <p className="mt-1 pl-5 text-[11px] text-muted-foreground" role="status">{step.tookBack}</p>
                  )}

                  {/* A message a step wrote is sent from here: a run has no
                      conversation for its card to sit in. The card reads
                      the stored message itself, so one sent or discarded
                      since says so. */}
                  {step.messages.length > 0 && (
                    <div className="pl-5" data-testid="run-step-messages">
                      {step.messages.map((m) => (
                        <MailWidget key={m.id} {...m} showBody />
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}

/** The day and the minute, short: the line shares its row with the summary. */
function whenText(at) {
  if (!at) return "";
  return new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function StatusMark({ status }) {
  const box = "relative top-0.5 size-3.5 shrink-0";
  if (status === "running") return <Loader2 className={`${box} animate-spin text-amber-500`} aria-label="Running" />;
  if (status === "finished") return <Check className={`${box} text-emerald-600`} aria-label="Finished" />;
  if (status === "failed") return <X className={`${box} text-destructive`} aria-label="Failed" />;
  return <Minus className={`${box} text-muted-foreground`} aria-label="Not run" />;
}
