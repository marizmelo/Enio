import { useEffect, useRef, useState } from "react";
import { Check, Copy, GraduationCap, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cloudOnNextSend, learnOnNextSend } from "@/lib/agent";
import { askHow, askHowUnpressed, learnState, rejectLearned, saveLearned } from "@/lib/learn";
import { fetchShip } from "@/lib/lessons";

/**
 * Learn how, at the foot of a conversation.
 *
 * When Enio's own model did nothing for a request, its plan failed, or the
 * plan that waits is one the agent has doubts about, a cloud model can be
 * asked how it is done. One press sends; what leaves is said in a line
 * above the button, in the agent's words. With "ask by itself when stuck"
 * turned on (Connections, AI Models, Cloud) the agent says so in the state
 * (`auto`) and that first ask is made here with no press, once: whether it
 * may be sent is the agent's to decide again when it arrives. A smaller
 * choice hands the one turn to a cloud model instead, which is the arrow
 * under a reply: the conversation is sent, and it acts through Enio's
 * tools with every approval as before. The answer is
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
 *
 * A run of any other kind that did not finish (an automation drafted in
 * the conversation, a plan further down one) gets the smaller choice
 * alone (`do`): nobody is asked how, because that question is for one
 * request and one plan on this computer.
 */
export function LearnCard({ sessionId, tick, streaming, doers = [] }) {
  const [st, setSt] = useState({ state: "none" });
  const [busy, setBusy] = useState(null); // provider name while asking, "save" while saving
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(null); // { updated, already, form, lesson, suggest }
  // Whether the agent offers the maintainer's press here: making this
  // lesson one that comes with Enio. Asked once a lesson is saved; false
  // on every install but a maintainer's own checkout.
  const [canShip, setCanShip] = useState(false);
  useEffect(() => {
    if (!saved?.lesson) return undefined;
    let live = true;
    fetchShip()
      .then((d) => live && setCanShip(Boolean(d?.maintainer)))
      .catch(() => live && setCanShip(false));
    return () => {
      live = false;
    };
  }, [saved?.lesson]);
  // A lesson was kept from somewhere else (the plan's card, with a script):
  // what this card offers is read again.
  const [kept, setKept] = useState(0);
  useEffect(() => {
    const onKept = (e) => {
      if (!e.detail?.sessionId || e.detail.sessionId === sessionId) setKept((n) => n + 1);
    };
    window.addEventListener("enio:lesson-kept", onKept);
    return () => window.removeEventListener("enio:lesson-kept", onKept);
  }, [sessionId]);
  const [aside, setAside] = useState(() => new Set());
  // The person's own line for the cloud model: more context, another way.
  const [note, setNote] = useState("");
  // The plan the answer's steps were put on, by a press here.
  const [placed, setPlaced] = useState(null);
  const asking = useRef(null);
  // The requests asked about here with no press, so one is asked once
  // however often the state is read; and which one, to say so on the card.
  const unpressed = useRef(new Set());
  const [byItself, setByItself] = useState(null);

  useEffect(() => {
    if (streaming || !sessionId) return;
    let live = true;
    learnState(sessionId)
      .then((next) => live && setSt(next ?? { state: "none" }))
      .catch(() => live && setSt({ state: "none" }));
    return () => {
      live = false;
    };
  }, [sessionId, tick, streaming, kept]);

  // Another conversation: nothing of this one's is carried over.
  useEffect(() => {
    setSaved(null);
    setError("");
    setBusy(null);
    setNote("");
    asking.current?.abort();
  }, [sessionId]);

  // Asked with no press, when the agent says the person has that turned
  // on. Once for a request from this window; the agent holds it to once
  // from anywhere, and to a reply given since it started.
  const autoKey = st.state === "ask" && st.auto ? `${sessionId}:${st.turn}` : null;
  const askRef = useRef(null);
  useEffect(() => {
    if (!autoKey || streaming || unpressed.current.has(autoKey)) return;
    unpressed.current.add(autoKey);
    setByItself(autoKey);
    askRef.current?.(st.auto, true);
    // Keyed on the request and not on the state object, which is read
    // afresh whenever the thread changes.
  }, [autoKey, streaming]);

  // A new answer is a new card: one put aside does not hide the next.
  const key = `${st.state}:${st.turn ?? ""}:${st.why ?? ""}:${st.ready ? "ready" : ""}`;
  if (saved) {
    return (
      <Box>
        <Head>
          <Check className="size-3.5 text-emerald-600" />
          {saved.updated ? "The lesson now holds the steps that ran." : saved.already ? "Already kept as a lesson, with the script you saved." : "Saved as a lesson."}
        </Head>
        <p className="text-muted-foreground">
          Your own model is shown it the next time you send this sentence
          {saved.form ? `, or “${saved.form}” with another number` : ""}. It is under Train my model, where it can be
          struck.
        </p>
        {saved.lesson && !saved.updated && (
          <p className="text-muted-foreground" data-testid="learn-similar">
            {saved.suggest?.length > 0
              ? `It can cover similar requests too, like ${saved.suggest.map((s) => `“${s}”`).join(" and ")}: a check asks your own model those, and keeps them with the lesson only if it helps.`
              : "To have it cover similar requests, give it the same sentence with another value and check it on your own model."}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => window.dispatchEvent(new CustomEvent("enio:train", { detail: {} }))}>
            Open Train my model
          </Button>
          {saved.lesson && !saved.updated && (
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              data-testid="learn-widen"
              onClick={() => window.dispatchEvent(new CustomEvent("enio:train", { detail: { widen: saved.lesson } }))}
            >
              Make it reusable…
            </Button>
          )}
          {canShip && saved.lesson && (
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              data-testid="learn-ship"
              onClick={() => window.dispatchEvent(new CustomEvent("enio:train", { detail: { ship: saved.lesson } }))}
            >
              Save for everyone…
            </Button>
          )}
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

  const ask = async (provider, noPress = false) => {
    if (busy) return;
    setBusy(provider.name);
    setError("");
    const control = new AbortController();
    asking.current = control;
    try {
      if (noPress) await askHowUnpressed(sessionId, control.signal);
      else await askHow(sessionId, provider.id, note, control.signal);
      // The answer is shown, not tried: the next press is the person's.
      if (!noPress) setNote("");
      setSt((await learnState(sessionId)) ?? { state: "none" });
    } catch (err) {
      // With no press, a refusal is the agent saying it was already asked
      // (another window did): nothing to tell the person.
      if (err?.name !== "AbortError" && !(noPress && /Nobody is asked by itself/.test(String(err?.message)))) setError(String(err?.message ?? err));
    } finally {
      asking.current = null;
      setBusy(null);
    }
  };

  // Handed to a cloud model for this one turn: the request is sent again
  // as the person's message with the provider named on it, as the arrow
  // under a reply does.
  const doIt = (provider) => {
    cloudOnNextSend(provider.id, st.request);
    window.dispatchEvent(new CustomEvent("enio:resend", { detail: { text: st.request, sessionId } }));
  };

  askRef.current = ask;

  const save = async () => {
    if (busy) return;
    setBusy("save");
    setError("");
    try {
      const done = await saveLearned(sessionId);
      setSaved({ updated: Boolean(done.updated), already: Boolean(done.already), form: st.form ?? null, lesson: done.lesson ?? null, suggest: Array.isArray(done.suggest) ? done.suggest : [] });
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
    // Who could be handed this one turn: what the window already reads for
    // the arrow under a reply (a key is held, and it can answer a turn).
    const answer = st.answer ?? null;
    const waiting = st.why === "waiting";
    // A plan of Enio's own model waits that the agent has doubts about.
    const guess = st.why === "guess";
    // Said while it is being asked, from this window's own doing, and ever
    // after from what the agent kept with the answer.
    const asked = answer ? Boolean(answer.unpressed) : byItself === `${sessionId}:${st.turn}`;
    // The answer's steps go onto the waiting plan's card, as steps changed
    // in the editor do. Nothing runs: the card holds them, and the person
    // reads and runs them there.
    const canPlace = ((waiting && !st.ready) || guess) && !st.follows && st.plan && answer?.asPlan && placed !== st.plan;
    const place = () => {
      window.dispatchEvent(new CustomEvent("enio:plan-edited", { detail: { id: st.plan, steps: answer.asPlan } }));
      setPlaced(st.plan);
    };
    const head = (waiting || guess) && placed === st.plan
      ? "The answer's steps are on the plan above. Nothing has run."
      : guess && !answer
        ? "Enio is not sure of the plan above."
      : st.ready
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
    const says = (waiting || guess) && placed === st.plan
      ? "Review on the plan shows them, each can be tested alone, and Run it runs them. What runs is what a lesson would hold."
      : guess && !answer
        ? "The plan says why. A cloud model can be asked how this is done before you run anything: its answer is shown here, beside the plan, and nothing of it runs by itself."
      : guess
        ? st.follows
          ? "The plan above has the same steps as this answer."
          : "Compare it with the plan above. Its steps can be put on that plan, where you read and run them; or your own model can be asked again with this answer as its example."
      : st.ready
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
        {asked && (
          <p className="text-muted-foreground" data-testid="learn-unpressed">
            {busy ? "Asked" : "This was asked"} without waiting for you, as you set it to. It is turned off under Connections, AI Models,
            Cloud.
          </p>
        )}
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
                // Beside a plan that waits, putting the answer's steps on it
                // is the short way: one main button, not two.
                <Button size="sm" variant={canPlace && guess ? "outline" : "default"} className="h-7 text-xs" onClick={() => again(st.turn, st.request)}>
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
                <Button key={p.id} size="sm" variant={st.ready || waiting || answer ? "outline" : "default"} className="h-7 text-xs" onClick={() => ask(p)} title={`${p.name} (${p.model})`}>
                  {st.again ? `Ask ${p.name} again` : `Ask ${p.name} how`}
                </Button>
              ))}
              {doers.map((p) => (
                <Button
                  key={`do-${p.id}`}
                  size="sm"
                  variant="ghost"
                  className="h-7 text-xs"
                  onClick={() => doIt(p)}
                  title={`${p.name} (${p.model}) answers this one reply with Enio's tools. The conversation and what the tools read for that reply are sent to it. A plan it writes still waits for your approval.`}
                >
                  Have {p.name} do it this once
                </Button>
              ))}
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={putAside}>
                Not now
              </Button>
            </>
          )}
        </div>
        {doers.length > 0 && !busy && (
          <p className="text-muted-foreground" data-testid="learn-do-leaves">
            <span className="font-medium text-foreground">Have it do it</span> sends more: this conversation, and what Enio's
            tools read for that one reply. It works through Enio's tools, so a plan it writes still waits for you, and what
            ran can be kept as a lesson.
          </p>
        )}
      </Box>
    );
  }

  // A run that did not finish, of a kind the rest of this card is not
  // for: an automation drafted in the conversation, a plan further down a
  // conversation. Nobody is asked how here. What is offered is the arrow
  // under a reply, where it can be found: the request handed to a cloud
  // model for one reply, with the conversation.
  if (st.state === "do") {
    const flow = st.what === "automation";
    return (
      <Box>
        <Head onClose={putAside}>
          <GraduationCap className="size-3.5 text-sky-600" />
          {flow ? "Those steps did not finish." : "That plan did not work."}
        </Head>
        <p className="text-muted-foreground" data-testid="learn-do">
          {doers.length > 0
            ? `A cloud model can be handed this request for one reply. It answers in place of your own model, through Enio's tools, and whatever it proposes still waits for you${
                flow ? ". If what it does is one plan on this computer, and that plan runs, it can be saved as a lesson for this sentence" : ""
              }.`
            : "A cloud model can be handed a request like this for one reply, once a key is saved for one."}
        </p>
        {doers.length > 0 && (
          <p className="text-muted-foreground">
            <span className="font-medium text-foreground">What is sent:</span> this conversation, and what Enio's tools read
            for that one reply.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {doers.map((p, i) => (
            <Button key={p.id} size="sm" variant={i === 0 ? "default" : "outline"} className="h-7 text-xs" onClick={() => doIt(p)} title={`${p.name} (${p.model})`}>
              Have {p.name} do it this once
            </Button>
          ))}
          {doers.length === 0 && (
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => window.dispatchEvent(new CustomEvent("enio:open-cloud-models"))}>
              Set up a cloud model…
            </Button>
          )}
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={putAside}>
            Not now
          </Button>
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
          : `${
              st.via === "cloud"
                ? `${st.by} did this, through Enio's tools. Your own model has not been asked with these steps shown.`
                : st.via === "placed"
                  ? `The plan ran with steps you put on it after ${st.by} answered. Your own model has not been asked with these steps shown.`
                  : `Your own model did this with ${st.by}'s answer as its example.`
            } Saved, it is shown these steps the next time you send this sentence${st.form ? `, or “${st.form}” with another number in that place (the number is the one thing read as a value; it was not tried with another)` : ""}, and you approve the plan as now.`}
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
      {answer.similar?.length > 0 && (
        <p className="mt-1 break-words text-muted-foreground" data-testid="learn-gave-similar">
          It also gave requests of the same kind, to check a saved lesson on: {answer.similar.map((s) => `“${s}”`).join(" and ")}.
        </p>
      )}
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
