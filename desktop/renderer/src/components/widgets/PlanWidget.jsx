import { useEffect, useState } from "react";
import { Check, ListChecks, Pencil, Play, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { agentBase, agentToken } from "@/lib/host";
import { frontLine, takesKeyboard } from "@/lib/plan-front";

const KIND_LABEL = { applescript: "AppleScript", shell: "shell", python: "Python" };

/**
 * An action the model wants to take, waiting on the user.
 *
 * The thread gets a small card; the decision happens in a sheet, because
 * approving something that will change the machine deserves the whole panel
 * rather than a button squeezed between messages.
 *
 * Every step shows the exact script that will run, and every step is editable.
 * The summary beside it was written by the model, and the model is the part
 * that has proven unreliable — so what is consented to is the text, not the
 * description of it, and being able to fix the text is the difference between
 * approving and starting over.
 *
 * Each step can also be run on its own. Approving a whole plan to discover
 * whether its third step works is a bad trade once steps have side effects,
 * and worse now that a step can be Python.
 *
 * Four things can be done with a plan: run it, change it, discard it, or
 * have it written again. "Try again" sets this one aside and asks the
 * same request again in the thread, so the new plan arrives as any plan
 * does. A plan that is one known step -- a script the person saved, or an
 * app Enio would open -- can be run from the card: there is nothing in
 * the sheet they have not already read or kept. A plan the model has just
 * composed is run from the sheet, where its scripts are.
 *
 * A plan that ran can be run again, as a new plan: the card takes the
 * copy's id and opens the sheet on it, with every step editable again. Its
 * approval is a second one, made on the copy (`/plans/:id/again`), because
 * the machine after a run is not the one the plan was approved against. A
 * plan that stopped part-way can also be asked for again, and the thread
 * above it holds which step failed and what it said.
 *
 * A plan that ran all the way through can be greenlit: one press under it
 * says the same request runs without asking next time
 * (`/plans/:id/greenlight`), and turns automatic running on if it was off,
 * which the line under the press says. A page shown in a browser greenlights
 * the browser, for any address, because the address is the one thing the
 * harness's step for it varies. A card that ran without asking says so, and
 * takes the greenlight back with one press (`/plans/:id/ask-first`).
 *
 * Changing a plan happens in the Automations editor, where its steps are
 * laid out as steps: Edit hands them over, and "Use in chat" there hands
 * the changed steps back to this card. The sheet stays the place a plan
 * is read through and run.
 *
 *   enio:flow-outcome  this card → thread: what the run did, as a reply
 *   enio:resend        this card → thread: the request, asked again
 *   enio:open-plan     this card → editor: these steps, to be changed
 *   enio:plan-edited   editor → this card: the steps as changed
 */
export function PlanWidget({ id: firstId, summary, steps: firstSteps = [], request = null, source = null, sessionId = null, ran: ranFirst = null, doubts = [] }) {
  // The plan this card stands for. Run again makes a new one, and the card
  // follows it: the plan that ran is settled for good.
  const [id, setId] = useState(firstId);
  const [proposed, setProposed] = useState(firstSteps);
  const [again, setAgain] = useState(false);
  const [open, setOpen] = useState(false);
  // A card for something that already ran without asking arrives settled,
  // with what ran: there is nothing on it to approve.
  const [state, setState] = useState(ranFirst?.status ?? "pending");
  const [results, setResults] = useState(ranFirst?.results ?? []);
  const [unasked, setUnasked] = useState(Boolean(ranFirst));
  // What the greenlight press, or the press that takes it back, answered.
  const [greenlit, setGreenlit] = useState(null);
  // What the agent said of keeping a saved script as an example too
  // (lesson-store.ts, keepFromScript): kept, with the sentence it is shown
  // for, or not kept, with the agent's own reason.
  const [example, setExample] = useState(null);
  const [askedFirst, setAskedFirst] = useState(null);
  const [lighting, setLighting] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [naming, setNaming] = useState(false);
  const [safe, setSafe] = useState(false);
  // Edited copies. The proposal is what arrived; this is what will run.
  const [steps, setSteps] = useState(firstSteps);
  const [tests, setTests] = useState({});
  const [testing, setTesting] = useState(null);
  // Steps changed in the editor come back here. They are not stored until
  // the plan is run: the card holds them, as it holds a hand edit.
  useEffect(() => {
    const onEdited = (e) => {
      if (e.detail?.id !== id || !Array.isArray(e.detail.steps) || e.detail.steps.length === 0) return;
      setSteps(e.detail.steps);
      setTests({});
    };
    window.addEventListener("enio:plan-edited", onEdited);
    return () => window.removeEventListener("enio:plan-edited", onEdited);
  }, [id]);
  // The press that saved a script also kept the plan as a lesson. The
  // Learn card under the conversation may be offering to save that same
  // plan, so it is told to look again.
  const keptExample = (ex) => {
    setExample(ex);
    if (ex?.kept) window.dispatchEvent(new CustomEvent("enio:lesson-kept", { detail: { sessionId } }));
  };
  const openEditor = () => {
    setOpen(false);
    window.dispatchEvent(
      new CustomEvent("enio:open-plan", { detail: { id, summary, request, sessionId, steps } }),
    );
  };

  const settled = ["approved", "saved", "declined", "failed", "retried"].includes(state);
  const ran = ["approved", "saved", "failed"].includes(state);
  // Whether a step will take the person's keyboard when it runs, read off
  // the text that will run, edits included (lib/plan-front.js). Said
  // before anything runs; once it has, it is no longer a warning.
  const keyboard = !settled && steps.some((st) => takesKeyboard(st) !== null);
  const savedName = typeof source === "string" && source.startsWith("saved:") ? source.slice(6) : null;
  // A page to show, which the harness wrote from the request: the browser.
  const pageIn = typeof source === "string" && source.startsWith("go:") ? source.slice(3) : null;
  // One step whose text the person has already seen, or the harness's own
  // one command for what they asked: run from the card.
  const known = savedName !== null || source === "open" || pageIn !== null;
  // Compared as they would run: a step with no kind is AppleScript, and
  // the editor hands every step back with its kind written out.
  const asRun = (list) =>
    JSON.stringify(list.map((st) => ({ summary: st.summary ?? "", script: st.script ?? "", kind: st.kind ?? "applescript" })));
  const edited = asRun(steps) !== asRun(proposed);
  const ranClean = (state === "approved" || state === "saved") && results.length > 0 && results.every((r) => r.ok);
  // What the server will greenlight (plans.ts): a page shown as the
  // harness wrote it, a script the person saved, or a plan the model wrote
  // for a request. Not what the harness compiled for one moment (a
  // reminder, an alarm, a shortcut), whose source is its own.
  // What the agent could tell was wrong with the steps as proposed, before
  // anything ran (plan-check.ts): its sentences, drawn as they came. Said
  // of those steps only: changed here, they are other steps, and a copy
  // run again is of steps that already ran.
  const doubted = !settled && !edited && !again && Array.isArray(doubts) ? doubts.filter((d) => typeof d === "string" && d) : [];
  const canGreenlight =
    ranClean && !unasked && !greenlit && !askedFirst && (pageIn !== null ? !edited : savedName !== null || (!source && Boolean(request)));

  const post = async (path, body) => {
    const token = await agentToken();
    const res = await fetch(`${agentBase()}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error?.message ?? `Failed (${res.status})`);
    return data;
  };

  const act = async (action, extra) => {
    // One at a time: Enter held in the name field ran a plan twice.
    if (state === "running") return;
    setState("running");
    setError("");
    try {
      // The edited steps travel with the decision: what is on screen is what
      // is being approved.
      // Only when they were changed. Unchanged, the server runs the text
      // it stored, so a card can never run steps it is not showing.
      const data = await post(`/plans/${id}/${action}`, { ...extra, ...(edited ? { steps } : {}) });
      setResults(data.results ?? []);
      setState(data.status ?? "approved");
      if (data.example) keptExample(data.example);
      // What ran is said in the thread, by the server that ran it.
      if (data.reply && (data.sessionId ?? sessionId)) {
        window.dispatchEvent(
          new CustomEvent("enio:flow-outcome", {
            detail: { sessionId: data.sessionId ?? sessionId, reply: data.reply },
          }),
        );
      }
    } catch (err) {
      setState("pending");
      setError(String(err?.message ?? err));
    }
  };

  const tryAgain = async () => {
    setState("running");
    setError("");
    try {
      const data = await post(`/plans/${id}/retry`);
      setState("retried");
      setOpen(false);
      window.dispatchEvent(
        new CustomEvent("enio:resend", { detail: { sessionId, text: data.request ?? request } }),
      );
    } catch (err) {
      setState("pending");
      setError(String(err?.message ?? err));
    }
  };

  // A new plan with the steps that ran, on this card, in the sheet.
  const runAgain = async () => {
    if (state === "running") return;
    setError("");
    try {
      const data = await post(`/plans/${id}/again`);
      const next = Array.isArray(data.steps) ? data.steps : steps;
      setId(data.id);
      setProposed(next);
      setSteps(next);
      setResults([]);
      setTests({});
      setNaming(false);
      setName("");
      setSafe(false);
      setUnasked(false);
      setGreenlit(null);
      setAskedFirst(null);
      setAgain(true);
      setState("pending");
      setOpen(true);
    } catch (err) {
      setError(String(err?.message ?? err));
    }
  };

  const greenlight = async () => {
    if (lighting) return;
    setLighting(true);
    setError("");
    try {
      const lit = await post(`/plans/${id}/greenlight`);
      setGreenlit(lit);
      if (lit.example) keptExample(lit.example);
      setAskedFirst(null);
    } catch (err) {
      setError(String(err?.message ?? err));
    } finally {
      setLighting(false);
    }
  };

  const askFirst = async () => {
    if (lighting) return;
    setLighting(true);
    setError("");
    try {
      setAskedFirst(await post(`/plans/${id}/ask-first`));
      setGreenlit(null);
    } catch (err) {
      setError(String(err?.message ?? err));
    } finally {
      setLighting(false);
    }
  };

  // Asked again in the thread, under the run that failed: the plan stays
  // as it ran, and the new one arrives as any plan does.
  const askAgain = () => {
    setOpen(false);
    window.dispatchEvent(new CustomEvent("enio:resend", { detail: { sessionId, text: request } }));
  };

  const testStep = async (i) => {
    setTesting(i);
    setError("");
    try {
      const data = await post(`/plans/${id}/test`, {
        index: i,
        script: steps[i].script,
        kind: steps[i].kind,
      });
      setTests((t) => ({ ...t, [i]: data }));
    } catch (err) {
      setTests((t) => ({ ...t, [i]: { ok: false, output: String(err?.message ?? err) } }));
    } finally {
      setTesting(null);
    }
  };

  const editStep = (i, script) =>
    setSteps((prev) => prev.map((s, n) => (n === i ? { ...s, script } : s)));

  const label = {
    approved: unasked ? "Ran without asking" : "Ran",
    saved: "Saved and ran",
    declined: "Discarded",
    retried: "Set aside",
    failed: "Stopped part-way",
  }[state];

  // Said from what the server answered, never assumed: whether automatic
  // running was off, and what else that turned back on.
  const greenlitSaid = (g) => {
    const what =
      g.kind === "page"
        ? `A site you ask for in ${g.browser} now opens without asking.`
        : g.replaced
          ? `Next time you ask for exactly this, these steps run without asking, in place of your script “${g.name}”.`
          : `Next time you ask for exactly this, it runs without asking, as your script “${g.name}”.`;
    const others = g.others > 0 ? `, which also lets the ${g.others === 1 ? "one other thing" : `${g.others} other things`} you greenlit before run without asking` : "";
    const switched = g.autoRunWasOff ? ` Automatic running was off and is on now${others}.` : "";
    const held = g.running ? "" : " It still asks while automatic running is held off on this computer.";
    return `${what}${switched}${held}`;
  };
  const askedSaid = (a) =>
    a.kind === "page" ? `A site in ${a.browser} asks first again.` : `Your script “${a.name}” asks first again.`;
  const greenlightLine = (className) =>
    canGreenlight || greenlit || askedFirst || unasked ? (
      <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground ${className}`}>
        {askedFirst ? (
          <span>{askedSaid(askedFirst)}</span>
        ) : greenlit ? (
          <>
            <span className="min-w-0">{greenlitSaid(greenlit)}</span>
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={lighting} onClick={askFirst}>
              Undo
            </Button>
          </>
        ) : unasked ? (
          <>
            <span>Ran without asking, as you set it to.</span>
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={lighting} onClick={askFirst}>
              Ask first next time
            </Button>
          </>
        ) : (
          <Button size="sm" variant="outline" className="h-7 text-xs" disabled={lighting} onClick={greenlight}>
            <Check className="mr-1 size-3.5" />
            {pageIn !== null ? `Open sites in ${pageIn} without asking` : "Run without asking next time"}
          </Button>
        )}
      </div>
    ) : null;

  return (
    <>
      <div className="my-2 rounded-md border">
      <div className="flex items-center gap-3 px-3 py-2">
        <ListChecks className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm">{summary}</p>
          <p className="text-xs text-muted-foreground">
            {settled
              ? label
              : savedName
                ? `Your saved script “${savedName}” · ${edited ? "changed · " : ""}${keyboard ? "takes your keyboard · " : ""}nothing has run`
                : `${steps.length} step${steps.length === 1 ? "" : "s"} · ${again ? "again · " : ""}${edited ? "changed · " : ""}${keyboard ? "takes your keyboard · " : ""}nothing has run`}
          </p>
          {!open && error && <p className="text-xs text-destructive">{error}</p>}
        </div>
        {known && !settled && (
          <Button size="sm" disabled={state === "running"} onClick={() => act("approve")}>
            <Play className="mr-1 size-3.5" />
            {state === "running" ? "Running…" : "Run"}
          </Button>
        )}
        <Button
          size="sm"
          variant={settled ? "ghost" : known ? "outline" : "default"}
          onClick={() => setOpen(true)}
        >
          {settled ? "View" : "Review"}
        </Button>
        {ran && (
          <Button size="sm" variant="outline" onClick={runAgain}>
            <RotateCcw className="mr-1 size-3.5" />
            Run again
          </Button>
        )}
        {!settled && (
          <Button size="sm" variant="outline" disabled={state === "running"} onClick={openEditor}>
            <Pencil className="mr-1 size-3.5" />
            Edit
          </Button>
        )}
        {known && !settled && (
          <Button size="sm" variant="ghost" disabled={state === "running"} onClick={() => act("decline")}>
            <X className="mr-1 size-3.5" />
            Discard
          </Button>
        )}
      </div>
        {doubted.length > 0 && (
          <div className="border-t px-3 py-2 text-xs" data-testid="plan-doubts">
            <p className="font-medium text-amber-700 dark:text-amber-500">Enio is not sure this will work. Nothing has run.</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
              {doubted.map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {greenlightLine("-mt-1 mb-2 px-1")}
      {example && (
        <p className="-mt-1 mb-2 px-1 text-xs text-muted-foreground" data-testid="plan-example">
          {example.kept
            ? example.form
              ? `Also kept as an example: “${example.form}” with another number is written from these steps, and still asks before it runs.`
              : "Also kept as an example of how this is done."
            : `Saved as a script, and not kept as an example: ${example.why}`}
        </p>
      )}

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="w-full sm:max-w-xl">
          <SheetHeader>
            <SheetTitle>{settled ? label : again ? "Run this plan again?" : "Approve this plan?"}</SheetTitle>
            <SheetDescription>{summary}</SheetDescription>
          </SheetHeader>

          {/* The steps, and what each one actually runs. Scrolls on its own so
              the footer's buttons stay reachable on a long plan. */}
          <div className="flex-1 overflow-y-auto px-4">
            <ol className="space-y-3">
              {steps.map((step, i) => {
                const result = results.find((r) => r.step === i + 1);
                const test = tests[i];
                const front = settled ? null : frontLine(step);
                return (
                  <li key={i} className="rounded-md border">
                    <div className="flex items-start gap-2 border-b px-3 py-2">
                      <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] tabular-nums">
                        {i + 1}
                      </span>
                      <p className="min-w-0 flex-1 text-sm">{step.summary}</p>
                      <Badge variant="secondary" className="text-[10px]">
                        {KIND_LABEL[step.kind ?? "applescript"]}
                      </Badge>
                      {result && (
                        <span
                          className={
                            result.ok ? "text-xs text-emerald-600" : "text-xs text-destructive"
                          }
                        >
                          {result.ok ? "ok" : "failed"}
                        </span>
                      )}
                    </div>

                    {front && <p className="border-b px-3 py-1.5 text-xs text-muted-foreground">{front}</p>}

                    {settled ? (
                      <pre className="overflow-x-auto bg-muted px-3 py-2 text-[12px] leading-relaxed">
                        <code>{step.script}</code>
                      </pre>
                    ) : (
                      <textarea
                        value={step.script}
                        spellCheck={false}
                        onChange={(e) => editStep(i, e.target.value)}
                        className="min-h-[72px] w-full resize-y bg-muted px-3 py-2 font-mono text-[12px] leading-relaxed outline-none focus:bg-background"
                      />
                    )}

                    {!settled && (
                      <div className="flex items-center gap-2 border-t px-3 py-1.5">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={testing !== null || state === "running"}
                          onClick={() => testStep(i)}
                        >
                          {testing === i ? "Running…" : "Test this step"}
                        </Button>
                        {test && (
                          <span
                            className={`text-xs ${test.ok ? "text-emerald-600" : "text-destructive"}`}
                          >
                            {test.ok ? "worked" : "failed"}
                          </span>
                        )}
                      </div>
                    )}

                    {(result || test) && (
                      <pre className="overflow-x-auto border-t px-3 py-2 text-[12px]">
                        <code>{(result ?? test).output}</code>
                      </pre>
                    )}
                  </li>
                );
              })}
            </ol>

            {/* A plan that stopped part-way must say so plainly: the steps
                above it already happened and cannot be assumed undone. */}
            {state === "failed" && (
              <p className="mt-3 text-sm text-destructive">
                Stopped at step {results.length} of {steps.length}. Earlier steps already ran.
              </p>
            )}
            {again && !settled && (
              <p className="mt-3 text-xs text-muted-foreground">
                The steps that ran last time. Change any of them, or take out the ones that already did their work, before you run it.
              </p>
            )}
            {/* Changing a plan by describing the change lives in the
                editor, where what would change is shown before it is
                made. Here a rewrite replaced the steps at once. */}
            {!settled && (
              <div className="mt-3 flex items-center gap-2">
                <Button size="sm" variant="outline" disabled={state === "running"} onClick={openEditor}>
                  <Pencil className="mr-1 size-3.5" />
                  Change it in the editor
                </Button>
                <span className="text-xs text-muted-foreground">
                  Move, add or remove steps, or describe a change and see it first.
                </span>
              </div>
            )}
            {edited && !settled && (
              <p className="mt-2 text-xs text-muted-foreground">
                Edited. What you see here is what will run.
              </p>
            )}
            {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
          </div>

          <SheetFooter className="flex-col items-stretch gap-2">
            {settled && greenlightLine("")}
            {settled ? (
              <div className="flex flex-wrap items-center gap-2">
                {ran && (
                  <Button onClick={runAgain}>
                    <RotateCcw className="mr-1 size-3.5" />
                    Change and run again
                  </Button>
                )}
                {state === "failed" && request && (
                  <Button variant="outline" onClick={askAgain}>
                    Ask for a new plan
                  </Button>
                )}
                <Button variant="ghost" onClick={() => setOpen(false)}>
                  Close
                </Button>
              </div>
            ) : (
              <>
                {naming && (
                  <label className="flex items-start gap-2 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={safe}
                      className="mt-0.5"
                      onChange={(e) => setSafe(e.target.checked)}
                    />
                    {/* Vouching, not merely saving. Saving records that it
                        worked; this says you are willing to have it repeat
                        without being asked — and only ever this script. */}
                    <span>
                      Safe to run on its own — let Enio use this script without asking, when
                      automatic running is on.
                    </span>
                  </label>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <Button disabled={state === "running"} onClick={() => act("approve")}>
                    <Play className="mr-1 size-3.5" />
                    Run {steps.length === 1 ? "it" : "all steps"}
                  </Button>

                  {naming ? (
                    <>
                      <input
                        autoFocus
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="script name"
                        className="h-9 rounded-md border bg-background px-2 text-sm"
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && name.trim() && state !== "running") act("save", { name, safe });
                        }}
                      />
                      <Button
                        variant="outline"
                        disabled={!name.trim() || state === "running"}
                        onClick={() => act("save", { name, safe })}
                      >
                        <Check className="mr-1 size-3.5" />
                        Save and run
                      </Button>
                    </>
                  ) : (
                    <Button
                      variant="outline"
                      disabled={state === "running"}
                      onClick={() => setNaming(true)}
                    >
                      Save as script
                    </Button>
                  )}

                  {request && (
                    <Button variant="ghost" disabled={state === "running"} onClick={tryAgain}>
                      <RotateCcw className="mr-1 size-3.5" />
                      Try again
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    disabled={state === "running"}
                    onClick={() => act("decline")}
                  >
                    <X className="mr-1 size-3.5" />
                    Discard
                  </Button>
                </div>
              </>
            )}
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </>
  );
}
