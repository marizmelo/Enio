import { Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { changeSummary, changesAnything } from "@/lib/changes";

const KIND_LABEL = { applescript: "AppleScript", shell: "shell", python: "Python" };

const WORD = { same: "Kept", changed: "Changed", added: "Added", removed: "Removed" };
const TONE = {
  same: "text-muted-foreground",
  changed: "text-amber-600",
  added: "text-emerald-600",
  removed: "text-destructive",
};

/**
 * A change that was asked for in words, shown before it is made.
 *
 * The model rewrites the whole list of steps, so what it hands back could
 * differ anywhere, and a person approving "make step two Python" should
 * not have to find out later that step three went missing. Every step is
 * on one row with a word for what would happen to it; a changed step
 * shows what it is now above what it would become. Nothing on the canvas
 * moves until Approve.
 *
 * `kind` says what a step is: an automation step (an ability and its
 * guidance) or a plan step (a summary and the script that runs).
 */
export function ChangeProposal({ kind, rows, instruction, wiringChanged = false, abilityTitle, onApprove, onDiscard }) {
  const anything = changesAnything(rows) || wiringChanged;

  const face = (step, tone) => {
    if (!step) return null;
    if (kind === "plan") {
      return (
        <div className={`rounded border ${tone}`}>
          <p className="flex items-center justify-between gap-2 border-b px-2 py-1 text-xs">
            <span className="min-w-0 truncate">{step.summary || "(no summary)"}</span>
            <span className="shrink-0 text-[10px] text-muted-foreground">
              {KIND_LABEL[step.kind ?? "applescript"]}
            </span>
          </p>
          <pre className="max-h-40 overflow-auto px-2 py-1 text-[11px] leading-relaxed">
            <code>{step.script}</code>
          </pre>
        </div>
      );
    }
    return (
      <div className={`rounded border px-2 py-1 ${tone}`}>
        <p className="text-xs font-medium">{abilityTitle?.(step.abilityId) ?? step.abilityId}</p>
        <p className="whitespace-pre-wrap text-[11px] leading-snug text-muted-foreground">{step.prompt}</p>
      </div>
    );
  };

  return (
    <div className="absolute inset-0 z-10 flex flex-col gap-2 rounded-md border bg-background p-3" data-testid="change-proposal">
      <div className="shrink-0">
        <p className="text-sm font-medium">
          {anything ? "This is what would change" : "This would change nothing"}
        </p>
        <p className="text-xs text-muted-foreground">
          You asked: “{instruction}”. {changeSummary(rows)}
          {wiringChanged ? ", and the connections between steps change" : ""}. Nothing has been
          changed yet.
        </p>
      </div>

      <ol className="min-h-0 flex-1 space-y-2 overflow-y-auto">
        {rows.map((row, i) => (
          <li key={i} className="flex gap-2" data-status={row.status}>
            <span className={`w-16 shrink-0 pt-1 text-[11px] font-medium ${TONE[row.status]}`}>
              {WORD[row.status]}
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              {row.status === "same" && face(row.after, "border-border opacity-60")}
              {row.status === "added" && face(row.after, "border-emerald-500/50 bg-emerald-500/5")}
              {row.unwired && (
                <p className="text-[11px] text-amber-600">
                  Not connected to any step: nothing here produces what this step takes. It would
                  run on its own until you connect it on the canvas.
                </p>
              )}
              {row.status === "removed" && face(row.before, "border-destructive/50 bg-destructive/5 line-through")}
              {row.status === "changed" && (
                <>
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Now</p>
                  {face(row.before, "border-border opacity-70")}
                  <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Would become</p>
                  {face(row.after, "border-amber-500/50 bg-amber-500/5")}
                </>
              )}
            </div>
          </li>
        ))}
      </ol>

      <div className="flex shrink-0 items-center gap-2">
        <Button size="sm" className="gap-1" disabled={!anything} onClick={onApprove}>
          <Check className="size-3.5" /> Approve changes
        </Button>
        <Button size="sm" variant="ghost" className="gap-1" onClick={onDiscard}>
          <X className="size-3.5" /> {anything ? "Discard" : "Close"}
        </Button>
        {anything && (
          <span className="text-[11px] text-muted-foreground">
            Approving changes the steps here. It runs nothing, and you can revert it.
          </span>
        )}
      </div>
    </div>
  );
}
