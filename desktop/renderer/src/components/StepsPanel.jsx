import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { fetchSteps, stepTitle, tookText } from "@/lib/steps";

/**
 * How a reply was made: each step of its turn, in order.
 *
 * The badges over a reply name the tools and open what each was asked; this
 * is the rest of it: what came back, what the model wrote between calls,
 * what Enio itself decided (the route, a plan's outcome), and how long each
 * took. It is the trace the inspector draws, read for one turn, because the
 * inspector is a separate program and the question is asked here, under
 * the reply. Read only: nothing in it can be run again from here.
 */
export function StepsPanel({ question, answer, sessionId, onClose }) {
  const [turn, setTurn] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    fetchSteps(sessionId, question, answer)
      .then((t) => live && setTurn(t))
      .catch((err) => live && setError(String(err?.message ?? err)));
    return () => {
      live = false;
    };
  }, [sessionId, question, answer]);

  return (
    <div className="flex w-full max-w-[85%] flex-col gap-2 rounded-md border bg-muted/30 p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <p className="font-medium">
          How this reply was made
          {turn && (
            <span className="ml-2 font-normal text-muted-foreground">
              {[turn.agent && `@${turn.agent}`, turn.model, tookText(turn.durationMs)].filter(Boolean).join(" · ")}
            </span>
          )}
        </p>
        <button type="button" onClick={onClose} aria-label="Close the steps" className="rounded p-0.5 text-muted-foreground hover:text-foreground">
          <X className="size-3.5" />
        </button>
      </div>
      {error && <p className="text-muted-foreground">{error}</p>}
      {!turn && !error && <p className="text-muted-foreground">Reading the steps…</p>}
      {turn && turn.steps.length === 0 && <p className="text-muted-foreground">This turn recorded no steps.</p>}
      {turn && turn.steps.length > 0 && (
        <ol className="flex flex-col gap-2">
          {turn.steps.map((step, i) => (
            <li key={step.seq} className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className={step.kind === "tool" ? "font-mono text-[11px]" : ""}>
                  <span className="mr-1.5 text-muted-foreground">{i + 1}.</span>
                  {stepTitle(step)}
                  {step.error && <span className="ml-1.5 text-destructive">failed</span>}
                  {step.scavenged && <span className="ml-1.5 text-muted-foreground">(call read from the reply's text)</span>}
                  {step.repaired && <span className="ml-1.5 text-muted-foreground">(arguments mended)</span>}
                </span>
                <span className="shrink-0 text-[10px] text-muted-foreground">{tookText(step.durationMs)}</span>
              </div>
              <Part label={step.kind === "harness" ? "Decided" : "Asked with"} text={step.args} />
              {/* The script behind a reading: the trace keeps its name
                  only, so this is the script as it is now, and says so. */}
              {step.ran && (
                <Part
                  label={`The script it ran (${step.ran.kind}; ${step.ran.saved ? "a saved script, as it is saved now" : "built in, as it is in this version"})`}
                  text={step.ran.script}
                  open
                />
              )}
              <Part label="Wrote" text={step.said} />
              <Part label="Came back" text={step.output} />
              <Part label="Error" text={step.error} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** One field of a step. Short ones are shown; a long one opens on a press,
 *  because a page read is thousands of characters and the list has to stay
 *  a list. */
function Part({ label, text, open = false }) {
  if (!text) return null;
  const long = !open && (text.length > 240 || text.split("\n").length > 4);
  const body = (
    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-background/60 p-2 font-mono text-[11px] leading-relaxed">
      {text}
    </pre>
  );
  if (!long) {
    return (
      <div className="ml-4 flex flex-col gap-0.5">
        <span className="text-[10px] text-muted-foreground">{label}</span>
        {body}
      </div>
    );
  }
  return (
    <details className="ml-4">
      <summary className="cursor-pointer text-[10px] text-muted-foreground">
        {label} ({text.length.toLocaleString()} characters)
      </summary>
      {body}
    </details>
  );
}
