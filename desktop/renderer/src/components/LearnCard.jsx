import { useEffect, useRef, useState } from "react";
import { Check, Copy, GraduationCap, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { learnOnNextSend } from "@/lib/agent";
import { askHow, learnState, rejectLearned, saveLearned } from "@/lib/learn";

/**
 * Learn how, at the foot of a conversation.
 *
 * When Enio's own model did nothing for a request, or its plan failed, a
 * cloud model can be asked how it is done. One press sends; what leaves is
 * said in a line above the button, in the agent's words. The answer is
 * never run, and it is shown here as it came before anything is tried:
 * the person tries it, or asks again with a line of their own. Tried, the
 * request is asked again of Enio's own model with the answer as its
 * example, the plan it proposes goes to the usual card to be read, changed
 * and approved, with the answer still shown beside it, and once that has
 * run this card offers to save it as a lesson.
 *
 * Every state is the agent's, read again whenever the thread changes: this
 * window decides nothing about which turn was which. What it keeps is only
 * what the person put aside here ("Not now"), for this visit.
 */
export function LearnCard({ sessionId, tick, streaming }) {
  const [st, setSt] = useState({ state: "none" });
  const [busy, setBusy] = useState(null); // provider name while asking, "save" while saving
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(null); // { updated }
  const [aside, setAside] = useState(() => new Set());
  // The person's own line for the cloud model: more context, another way.
  const [note, setNote] = useState("");
  // The plan the answer's steps were put on, by a press here.
  const [placed, setPlaced] = useState(null);
  const asking = useRef(null);

  useEffect(() => {
    if (streaming || !sessionId) return;
    let live = true;
    learnState(sessionId)
      .then((next) => live && setSt(next ?? { state: "none" }))
      .catch(() => live && setSt({ state: "none" }));
    return () => {
      live = false;
    };
  }, [sessionId, tick, streaming]);

  // Another conversation: nothing of this one's is carried over.
  useEffect(() => {
    setSaved(null);
    setError("");
    setBusy(null);
    setNote("");
    asking.current?.abort();
  }, [sessionId]);

  // A new answer is a new card: one put aside does not hide the next.
  const key = `${st.state}:${st.turn ?? ""}:${st.why ?? ""}:${st.ready ? "ready" : ""}`;
  if (saved) {
    return (
      <Box>
        <Head>
          <Check className="size-3.5 text-emerald-600" />
          {saved.updated ? "The lesson now holds the steps that ran." : "Saved as a lesson."}
        </Head>
        <p className="text-muted-foreground">
          Your own model is shown it the next time you send this sentence
          {saved.form ? `, or “${saved.form}” with another number` : ""}. It is under Train my model, where it can be
          struck.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => window.dispatchEvent(new CustomEvent("enio:train", { detail: {} }))}>
            Open Train my model
          </Button>
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setSaved(null)}>
            Close
          </Button>
        </div>
      </Box>
    );
  }
  if (streaming || st.state === "none" || aside.has(key)) return null;

  const putAside = () => setAside((s) => new Set(s).add(key));
  const again = (turn, request) => {
    learnOnNextSend(turn, request);
    window.dispatchEvent(new CustomEvent("enio:resend", { detail: { text: request, sessionId } }));
  };

  const ask = async (provider) => {
    if (busy) return;
    setBusy(provider.name);
    setError("");
    const control = new AbortController();
    asking.current = control;
    try {
      await askHow(sessionId, provider.id, note, control.signal);
      // The answer is shown, not tried: the next press is the person's.
      setNote("");
      setSt((await learnState(sessionId)) ?? { state: "none" });
    } catch (err) {
      if (err?.name !== "AbortError") setError(String(err?.message ?? err));
    } finally {
      asking.current = null;
      setBusy(null);
    }
  };

  const save = async () => {
    if (busy) return;
    setBusy("save");
    setError("");
    try {
      const done = await saveLearned(sessionId);
      setSaved({ updated: Boolean(done.updated), form: st.form ?? null });
      setSt({ state: "none" });
    } catch (err) {
      setError(String(err?.message ?? err));
    } finally {
      setBusy(null);
    }
  };

  const reject = async () => {
    putAside();
    if (st.state === "save") await rejectLearned(sessionId).catch(() => {});
  };

  if (st.state === "cannot") {
    return (
      <Box>
        <Head onClose={putAside}>
          <GraduationCap className="size-3.5 text-sky-600" />
          It ran, and it cannot be kept as a lesson
        </Head>
        <p className="text-muted-foreground">{st.why}</p>
      </Box>
    );
  }

  if (st.state === "ask") {
    const providers = st.providers ?? [];
    const answer = st.answer ?? null;
    const waiting = st.why === "waiting";
    // The answer's steps go onto the waiting plan's card, as steps changed
    // in the editor do. Nothing runs: the card holds them, and the person
    // reads and runs them there.
    const canPlace = waiting && !st.ready && !st.follows && st.plan && answer?.asPlan && placed !== st.plan;
    const place = () => {
      window.dispatchEvent(new CustomEvent("enio:plan-edited", { detail: { id: st.plan, steps: answer.asPlan } }));
      setPlaced(st.plan);
    };
    const head = st.ready
      ? `${answer?.by ?? "The cloud model"} answered. Nothing of it has run.`
      : waiting && placed === st.plan
        ? "The answer's steps are on the plan above. Nothing has run."
        : waiting
        ? st.follows
          ? "Your own model proposed the steps it was shown."
          : "Your own model's plan is not the same as the answer it was shown."
        : st.why === "failed"
          ? "That plan did not work."
          : st.why === "discarded"
            ? "That plan was discarded. Nothing ran."
            : "Enio's own model did not do this.";
    const says = st.ready
      ? "Read it. Try it, and your own model is asked again with this answer as its example; the plan it proposes is yours to read, change and approve as usual. Or ask again, with a line of your own."
      : waiting && placed === st.plan
        ? "Review on the plan shows them, each can be tested alone, and Run it runs them. What runs is what a lesson would hold."
        : waiting
        ? "The plan above is the one that would run. Compare the two before running it: Review or Edit on the plan changes its steps, and what runs is what a lesson would hold."
        : answer
          ? "The answer is still here. Ask again with a line of your own, or have your own model try it once more: it does not always write the same plan."
          : "A cloud model can be asked how it is done. Its answer is shown here first. Your own model then tries again with it as its example, and the plan it proposes is yours to read, change and approve as usual.";
    return (
      <Box>
        <Head onClose={busy ? undefined : putAside}>
          <GraduationCap className="size-3.5 text-sky-600" />
          {head}
        </Head>
        <p className="text-muted-foreground">{says}</p>
        {answer && <Answer answer={answer} />}
        {providers.length > 0 && (
          <>
            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={300}
              disabled={Boolean(busy)}
              className="h-7 text-xs"
              aria-label="A line for the cloud model"
              placeholder={answer ? "Ask it differently: more context, another way to do it, a detail it needs" : "Add a line for the cloud model, if it helps (optional)"}
            />
            <p className="text-muted-foreground">
              <span className="font-medium text-foreground">What is sent:</span> {st.leaves}
            </p>
          </>
        )}
        {error && <p className="text-destructive">{error}</p>}
        <div className="flex flex-wrap items-center gap-2">
          {busy && busy !== "save" ? (
            <>
              <span className="flex items-center gap-1.5 text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> Asking {busy}…
              </span>
              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => asking.current?.abort()}>
                Stop
              </Button>
            </>
          ) : (
            <>
              {st.ready && (
                <Button size="sm" className="h-7 text-xs" onClick={() => again(st.turn, st.request)}>
                  Try it on my own model
                </Button>
              )}
              {answer && !st.ready && !waiting && (
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => again(st.turn, st.request)}>
                  Try it again on my own model
                </Button>
              )}
              {canPlace && (
                <Button size="sm" className="h-7 text-xs" onClick={place}>
                  Put these steps on the plan
                </Button>
              )}
              {providers.map((p) => (
                <Button key={p.id} size="sm" variant={st.ready || waiting ? "outline" : "default"} className="h-7 text-xs" onClick={() => ask(p)} title={`${p.name} (${p.model})`}>
                  {st.again ? `Ask ${p.name} again` : `Ask ${p.name} how`}
                </Button>
              ))}
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={putAside}>
                Not now
              </Button>
            </>
          )}
        </div>
      </Box>
    );
  }

  // save, or update
  const update = st.state === "update";
  return (
    <Box>
      <Head onClose={busy ? undefined : putAside}>
        <GraduationCap className="size-3.5 text-sky-600" />
        {update ? "You changed the steps, and they ran. Update the lesson?" : "It worked. Save it as a lesson?"}
      </Head>
      <p className="text-muted-foreground">
        {update
          ? "The lesson your own model was shown would hold these steps from now on."
          : `Your own model did this with ${st.by}'s answer as its example. Saved, it is shown these steps the next time you send this sentence${st.form ? `, or “${st.form}” with another number in that place (the number is the one thing read as a value; it was not tried with another)` : ""}, and you approve the plan as now.`}
      </p>
      <Steps steps={st.steps ?? []} />
      <p className="text-muted-foreground">
        These are the steps that ran, with any change you made on the plan before approving. To correct a lesson later,
        change the plan it leads to before approving it, and this card offers to update the lesson.
      </p>
      {error && <p className="text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" className="h-7 text-xs" onClick={save} disabled={Boolean(busy)}>
          {busy === "save" ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
          {update ? "Update lesson" : "Save lesson"}
        </Button>
        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={reject} disabled={Boolean(busy)}>
          {update ? "Keep the lesson as it was" : "Don't save"}
        </Button>
      </div>
    </Box>
  );
}

/** A plan's steps, each with the text it runs, which can be copied. */
function Steps({ steps }) {
  const [copied, setCopied] = useState(-1);
  const copy = (text, i) =>
    navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(i);
        setTimeout(() => setCopied(-1), 1500);
      },
      () => {},
    );
  return (
    <ol className="flex flex-col gap-1.5">
      {steps.map((s, i) => (
        <li key={i} className="rounded border bg-muted/40 px-2 py-1.5">
          <div className="flex items-start gap-2">
            <span className="min-w-0 flex-1 break-words font-medium">
              {i + 1}. {s.summary || "Step"}
            </span>
            {s.does && (
              <button type="button" className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground" onClick={() => copy(s.does, i)} aria-label={`Copy step ${i + 1}`} title="Copy">
                {copied === i ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              </button>
            )}
          </div>
          {s.does && <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-words font-mono text-[11px] text-muted-foreground">{s.does}</pre>}
        </li>
      ))}
    </ol>
  );
}

/** What the cloud model answered, as it came: an example, never run. */
function Answer({ answer }) {
  return (
    <div className="flex flex-col gap-1.5" data-testid="learn-answer">
      <div className="font-medium">
        {answer.by} ({answer.model}) answered{answer.summary ? `: ${answer.summary}` : ""}
      </div>
      <Steps steps={answer.steps ?? []} />
    </div>
  );
}

function Box({ children }) {
  // The card arrives after the reply it is under, so the thread has already
  // scrolled to its end without it. Brought into view once, and only when
  // the person is at the foot of the thread: somebody reading further up
  // is left where they are.
  const box = useRef(null);
  useEffect(() => {
    const el = box.current;
    if (el && el.getBoundingClientRect().top < window.innerHeight + 80) el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, []);
  return (
    <div ref={box} className="flex w-full max-w-[85%] flex-col gap-2 rounded-md border bg-background p-3 text-xs shadow-sm">
      {children}
    </div>
  );
}

function Head({ children, onClose }) {
  return (
    <div className="flex items-center gap-2">
      <span className="flex min-w-0 items-center gap-2 font-medium">{children}</span>
      {onClose && (
        <button className="ml-auto text-muted-foreground hover:text-foreground" onClick={onClose} title="Not now" aria-label="Not now">
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}
