import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, GraduationCap, Loader2, MessageSquare, Square } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { fetchCloud, CLOUD_CHANGED } from "@/lib/cloud";
import {
  AREA_NAMES,
  checkLesson,
  fetchJob,
  fetchLessons,
  fetchPractice,
  fetchReplies,
  fetchShip,
  foundText,
  lessonFromReply,
  saveVariations,
  scoreModel,
  setLessonStatus,
  shownWhere,
  startPractice,
  startShip,
  stopJob,
  switchLesson,
  widenLesson,
  writeShip,
} from "@/lib/lessons";

/**
 * Train my model.
 *
 * A cloud model does a task with Enio's tools in an ordinary conversation;
 * Enio reads a lesson off what it did (the request and the calls), checks
 * on its own model whether showing the lesson helps, and shows the ones a
 * person keeps. Nothing here changes the model's weights, and the window
 * does not say it does: a lesson is an example shown before a request.
 *
 * Nothing here sends anything. "Show how" opens a conversation with the
 * task in the message box, and the person sends it; it is answered by a
 * cloud model only because they turned one on for chat. A check asks
 * Enio's own model. Every sentence about a lesson (why it is not shown,
 * what was found) is the agent's, drawn as it came.
 */
const areaName = (id) => AREA_NAMES[id] ?? id;
const argText = (args) => {
  const text = JSON.stringify(args);
  return text.length > 260 ? `${text.slice(0, 260)}…` : text;
};

export function TrainDialog({ open, onOpenChange, task = "", ship = "", widen = "", onPractice, onOpenConversation, onAutomations }) {
  const [tab, setTab] = useState("exercises");
  const [data, setData] = useState(null);
  const [practice, setPractice] = useState([]);
  const [replies, setReplies] = useState([]);
  const [chat, setChat] = useState(null);
  const [job, setJob] = useState(null);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const [all, rows, turns, cloud] = await Promise.all([
        fetchLessons(),
        fetchPractice().catch(() => []),
        fetchReplies().catch(() => []),
        fetchCloud().catch(() => null),
      ]);
      setData(all);
      setJob(all.job);
      setPractice(rows);
      setReplies(turns);
      setChat(cloud?.chat ?? null);
      setError("");
    } catch (err) {
      setError(String(err?.message ?? err));
    }
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    // Opened to ship a lesson (the card that saved it): on that lesson.
    setTab(ship || widen ? "lessons" : "exercises");
    refresh();
    window.addEventListener(CLOUD_CHANGED, refresh);
    return () => window.removeEventListener(CLOUD_CHANGED, refresh);
  }, [open, refresh, ship, widen]);

  // While a check runs, how far it has got is asked for; when it ends, the
  // lessons are read again, because what it found is in them.
  const running = Boolean(job?.running);
  useEffect(() => {
    if (!open || !running) return undefined;
    const timer = setInterval(async () => {
      const now = await fetchJob().catch(() => null);
      if (!now) return;
      setJob(now);
      if (!now.running) refresh();
    }, 1500);
    return () => clearInterval(timer);
  }, [open, running, refresh]);

  // One press at a time: a second while the first is on its way would be
  // answered about a state the window has not drawn yet.
  const busy = useRef(false);
  const act = (fn) => async () => {
    if (busy.current) return;
    busy.current = true;
    setError("");
    try {
      await fn();
      await refresh();
    } catch (err) {
      setError(String(err?.message ?? err));
    } finally {
      busy.current = false;
    }
  };

  const lessons = data?.lessons ?? [];
  const own = lessons.filter((l) => l.pool === "own");
  // One that somebody reports a verdict for on this model, and that has not
  // been checked here, is the one worth checking first. A report shows a
  // lesson to nobody; it only orders this list.
  const worth = (l) => (l.verdict === "unmeasured" && l.reported ? 0 : 1);
  const shipped = lessons.filter((l) => l.pool === "shipped").sort((a, b) => worth(a) - worth(b));
  const check = (id) => act(async () => {
    setJob(await checkLesson(id));
    setTab("lessons");
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[85vh] w-[92vw] max-w-none flex-col gap-3 overflow-hidden sm:max-w-3xl">
        <DialogTitle className="flex items-center gap-2">
          <GraduationCap className="size-4" />
          Train my model
        </DialogTitle>
        <p className="text-xs text-muted-foreground">
          A cloud model shows how a task is done with Enio&apos;s tools. Enio keeps what it did as a lesson, checks whether
          showing it helps your own model{data?.model ? <> (<span className="font-mono">{data.model}</span>)</> : null}, and
          shows the ones you keep. A lesson is an example shown before a request; the model itself is not changed.
        </p>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        <Tabs value={tab} onValueChange={setTab} className="min-h-0 flex-1">
          <TabsList className="w-full">
            <TabsTrigger value="exercises">Exercises</TabsTrigger>
            <TabsTrigger value="lessons">Lessons{own.length + shipped.length > 0 ? ` (${own.length + shipped.length})` : ""}</TabsTrigger>
            <TabsTrigger value="replies">From a reply</TabsTrigger>
          </TabsList>

          <TabsContent value="exercises" className="min-h-0 overflow-y-auto pr-1">
            <Exercise
              key={task}
              areas={data?.areas ?? []}
              shipped={shipped}
              chat={chat}
              task={task}
              onStart={(area, said, variations) =>
                act(async () => {
                  const made = await startPractice(area, said, variations);
                  onPractice?.(made.sessionId, made.task);
                })()
              }
            />
            <Practice
              rows={practice}
              onOpen={onOpenConversation}
              onMake={(turnId) => act(async () => {
                await lessonFromReply(turnId);
                setTab("lessons");
              })()}
              onSee={() => setTab("lessons")}
            />
            <Score areas={data?.areas ?? []} shipped={shipped} job={job} running={running} onScore={(area) => act(async () => setJob(await scoreModel(area)))()} onStop={act(async () => setJob(await stopJob()))} />
            {/* Automations are taught another way, and it is not a lesson:
                the composer's examples are the automations that have run. */}
            <section className="flex flex-col gap-2 rounded-md border p-3" data-testid="train-automations">
              <h3 className="text-sm font-medium">Automations</h3>
              <p className="text-xs leading-snug text-muted-foreground">
                Describing an automation is taught by one that worked. Under Automations, describe what you want; with a cloud model answering your
                conversations it can draft the steps, after showing you what it is sent. Save it and run it once, and it becomes an example Enio's
                own model is shown the next time you describe one.
              </p>
              <div>
                <Button size="sm" variant="outline" onClick={onAutomations}>
                  Open Automations
                </Button>
              </div>
            </section>
          </TabsContent>

          <TabsContent value="lessons" className="min-h-0 overflow-y-auto pr-1">
            {(job?.kind === "check" || job?.kind === "ship" || job?.kind === "widen") && (
              <JobPanel
                job={job}
                title={job.kind === "ship" ? job.ship?.task : lessons.find((l) => l.id === job.lesson)?.task}
                onStop={act(async () => setJob(await stopJob()))}
                onWrite={act(async () => setJob(await writeShip()))}
              />
            )}
            <h3 className="mt-1 text-sm font-medium">Yours</h3>
            {own.length === 0 && (
              <p className="mt-1 text-xs text-muted-foreground">
                None yet. Do an exercise, and make a lesson from the reply.
              </p>
            )}
            {own.map((l) => (
              <LessonCard
                key={l.id}
                lesson={l}
                running={running}
                onCheck={check(l.id)}
                onStatus={(status) => act(() => setLessonStatus(l.id, status))()}
                onVariations={(list) => act(() => saveVariations(l.id, list))()}
                onWiden={(list) => act(async () => setJob(await widenLesson(l.id, list)))()}
                widenOpen={widen === l.id}
                shipOpen={ship === l.id}
                onShip={data?.maintainer && l.status === "kept" ? (name, list) => act(async () => setJob(await startShip(l.id, name, list)))() : undefined}
              />
            ))}
            <h3 className="mt-4 text-sm font-medium">Came with Enio</h3>
            {shipped.length === 0 && <p className="mt-1 text-xs text-muted-foreground">None came with this Enio.</p>}
            {shipped.map((l) => (
              <LessonCard key={l.id} lesson={l} running={running} onCheck={check(l.id)} onSwitch={(off) => act(() => switchLesson(l.id, off))()} />
            ))}
          </TabsContent>

          <TabsContent value="replies" className="min-h-0 overflow-y-auto pr-1">
            <p className="text-xs text-muted-foreground">
              Replies a cloud model gave in your conversations. One holds a lesson when it was the first message of its
              conversation, every call went through, and a card it ended on was accepted.
            </p>
            {replies.length === 0 && <p className="mt-3 text-xs text-muted-foreground">No reply here was given by a cloud model.</p>}
            <ul className="mt-2 flex flex-col gap-2">
              {replies.map((r) => (
                <li key={r.turnId} className="rounded-md border p-2.5 text-xs">
                  <p className="break-words font-medium">{r.question}</p>
                  {r.held ? (
                    <p className="mt-1 text-muted-foreground">Already a lesson of yours.</p>
                  ) : r.calls ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      <span className="min-w-0 break-words text-muted-foreground">
                        Holds a lesson for the {r.owner}: {r.calls.join(", ")}
                      </span>
                      <Button size="sm" className="h-7 text-xs" onClick={act(async () => { await lessonFromReply(r.turnId); setTab("lessons"); })}>
                        Make a lesson
                      </Button>
                    </div>
                  ) : (
                    <p className="mt-1 text-muted-foreground">{r.why}</p>
                  )}
                </li>
              ))}
            </ul>
            <p className="mt-4 text-xs text-muted-foreground">
              Under a reply your own model got wrong, Teach asks a bigger model whose miss it was. When it was the
              model&apos;s, it offers to bring the request here as an exercise.
            </p>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

/** Pick what the task is about, say it, and say one more of the same kind. */
function Exercise({ areas, shipped, chat, task, onStart }) {
  const usable = areas.filter((a) => a.lessons);
  const [area, setArea] = useState("computer");
  const [said, setSaid] = useState(task);
  const [other, setOther] = useState("");
  const theirs = shipped.filter((l) => l.area === area);
  const ready = said.trim().length > 0 && other.trim().length > 0 && other.trim().toLowerCase() !== said.trim().toLowerCase();
  return (
    <section className="flex flex-col gap-2.5 text-xs">
      <div role="group" aria-label="What the task is about" className="flex flex-wrap gap-1.5">
        {areas.map((a) => (
          <Button
            key={a.id}
            size="sm"
            variant={a.id === area ? "default" : "outline"}
            className="h-7 text-xs"
            aria-pressed={a.id === area}
            disabled={!a.lessons}
            title={a.lessons ? undefined : "Enio looks first here, before its model is asked. A lesson was measured to change nothing, so none is made."}
            onClick={() => setArea(a.id)}
          >
            {areaName(a.id)}
          </Button>
        ))}
      </div>
      {usable.length > 0 && !usable.some((a) => a.id === area) && <p className="text-muted-foreground">Pick what the task is about.</p>}
      <label className="flex flex-col gap-1">
        <span className="font-medium">The task</span>
        <Input value={said} onChange={(e) => setSaid(e.target.value)} maxLength={300} placeholder="Set the volume to 30 percent" className="h-8 text-xs" />
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-medium">The same kind of task, with another value</span>
        <Input value={other} onChange={(e) => setOther(e.target.value)} maxLength={300} placeholder="Set the volume to 65 percent" className="h-8 text-xs" />
        <span className="text-muted-foreground">
          The lesson is checked on this one, never on the task itself: with the lesson shown, doing the same task again
          only shows it can be copied.
        </span>
      </label>
      {theirs.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-muted-foreground">Or a task that came with Enio:</span>
          <div className="flex flex-wrap gap-1.5">
            {theirs.map((l) => (
              <button
                key={l.id}
                type="button"
                className="max-w-full truncate rounded-full border px-2 py-0.5 text-left hover:bg-muted"
                onClick={() => {
                  setSaid(l.task);
                  setOther(l.variations[0] ?? "");
                }}
              >
                {l.task}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" className="h-8 text-xs" disabled={!chat || !ready} onClick={() => onStart(area, said, [other])}>
          <MessageSquare className="size-3.5" />
          Show how
        </Button>
        <span className="min-w-0 flex-1 text-muted-foreground">
          {chat
            ? `Opens a new conversation with the task in the message box. You send it, and ${chat.name ?? chat.id} does it with Enio's tools: what it does is real, and cards still wait for you.`
            : "A cloud model has to be answering the conversation for this. Turn one on in the model menu at the foot of the window, then come back."}
        </span>
      </div>
    </section>
  );
}

/** The practice conversations, and what has come of each. */
function Practice({ rows, onOpen, onMake, onSee }) {
  if (rows.length === 0) return null;
  return (
    <section className="mt-5 text-xs">
      <h3 className="text-sm font-medium">Practice so far</h3>
      <ul className="mt-2 flex flex-col gap-2">
        {rows.map((r) => (
          <li key={r.sessionId} className="rounded-md border p-2.5">
            <div className="flex flex-wrap items-start gap-2">
              <p className="min-w-0 flex-1 break-words font-medium">{r.task}</p>
              <Badge variant="outline" className="shrink-0 text-[10px]">{areaName(r.area)}</Badge>
            </div>
            <p className="mt-1 text-muted-foreground">
              {r.held ? "A lesson of yours was made from it." : r.lesson ? `The reply did it: ${r.lesson.calls.map((c) => c.name).join(", ")}.` : r.why}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {r.held ? (
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onSee}>See the lesson</Button>
              ) : r.lesson ? (
                <Button size="sm" className="h-7 text-xs" onClick={() => onMake(r.turnId)}>Make a lesson</Button>
              ) : null}
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => onOpen?.(r.sessionId, r.task)}>
                Open the conversation
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The exam: what the model does with nothing shown. */
function Score({ areas, shipped, job, running, onScore, onStop }) {
  const withTasks = areas.filter((a) => shipped.some((l) => l.area === a.id));
  if (withTasks.length === 0) return null;
  const asked = shipped.reduce((n, l) => n + l.variations.length, 0);
  return (
    <section className="mt-5 text-xs">
      <h3 className="text-sm font-medium">Score my model</h3>
      <p className="mt-1 text-muted-foreground">
        Asks your own model the tasks that came with Enio, with nothing shown, and says how many it does. {asked} requests,
        on this computer; a chat is slow meanwhile.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" className="h-7 text-xs" disabled={running} onClick={() => onScore(null)}>
          Score my model
        </Button>
      </div>
      {job?.kind === "score" && <JobPanel job={job} onStop={onStop} />}
    </section>
  );
}

/** A check as it runs and when it is done. The calls are the point: the
 *  count compares each attempt to the lesson and cannot tell a command
 *  that works from one with the right words. */
function JobPanel({ job, title, onStop, onWrite }) {
  const verdict = { known: "The model does it without the lesson.", helps: "The lesson helps.", no_help: "The lesson does not help." }[job.verdict];
  const ship = job.kind === "ship" ? job.ship : null;
  const widened = job.kind === "widen" ? job.widen : null;
  return (
    <section aria-live="polite" className="mt-3 rounded-md border bg-muted/30 p-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        {job.running && <Loader2 className="size-3.5 animate-spin" />}
        <span className="min-w-0 flex-1 font-medium">
          {job.kind === "score" ? "Scoring" : `Checking “${title ?? job.lesson}”${ship ? ` to come with Enio as ${job.lesson}` : ""}`} on <span className="font-mono">{job.model}</span>
          {job.running ? `: ${job.runs.length} of ${job.asked} requests` : job.error ? "" : ": done"}
        </span>
        {job.running && (
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={onStop}>
            <Square className="size-3" />
            Stop
          </Button>
        )}
      </div>
      {job.error && <p className="mt-1.5 text-destructive">{job.error}</p>}
      {!job.running && verdict && (
        <p className="mt-1.5">
          {verdict} {job.tally.without[0]} of {job.tally.without[1]} with nothing shown, {job.tally.with[0]} of {job.tally.with[1]} with the lesson.
        </p>
      )}
      {/* The maintainer's second press. Every sentence is the agent's: what
          the finding means for a file that ships, and what a check cannot
          see. The file is written only by the button, after the calls
          below could be read. */}
      {/* A check on other requests of a lesson's kind: what became of them,
          in the agent's sentence. */}
      {widened && !job.running && !job.error && widened.says && (
        <p className="mt-2 rounded border bg-background p-2" data-testid="widen-outcome">{widened.says}</p>
      )}
      {ship && !job.running && !job.error && (
        <div className="mt-2 flex flex-col gap-1.5 rounded border bg-background p-2" data-testid="ship-outcome">
          <p>{ship.says}</p>
          {ship.written ? (
            <p className="font-medium">
              Written: <span className="break-all font-mono">{ship.written}</span>. It is a file in your checkout and nothing has been sent anywhere.
              Commit it for it to come with Enio.
            </p>
          ) : (
            ship.writes && (
              <>
                <p className="text-muted-foreground">{ship.readFirst}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" className="h-7 shrink-0 text-xs" onClick={onWrite} data-testid="ship-write">
                    Write it into the checkout
                  </Button>
                  <span className="min-w-0 break-all font-mono text-[11px] text-muted-foreground">{ship.file}</span>
                </div>
              </>
            )
          )}
        </div>
      )}
      {!job.running && job.byArea && (
        <ul className="mt-1.5">
          {Object.entries(job.byArea).map(([area, [ok, of]]) => (
            <li key={area}>{areaName(area)}: {ok} of {of} requests</li>
          ))}
        </ul>
      )}
      {job.notes.map((n) => <p key={n} className="mt-1 text-muted-foreground">{n}</p>)}
      {job.runs.length > 0 && (
        <>
          <p className="mt-2 text-muted-foreground">
            Each attempt is compared to the way the lesson does it. That cannot tell a command that works from one with the
            right words, and counts another way that works as a miss: read the calls.
          </p>
          <ol className="mt-1.5 flex flex-col gap-1.5">
            {job.runs.map((run, i) => (
              <li key={i} className="rounded border bg-background p-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={run.ok ? "secondary" : "destructive"} className="text-[10px]">{run.ok ? "Done" : "Miss"}</Badge>
                  <span className="text-muted-foreground">{run.arm === "with" ? "lesson shown" : "nothing shown"}</span>
                  <span className="min-w-0 flex-1 break-words">{run.request}</span>
                </div>
                {run.calls.length === 0 && <p className="mt-1 text-muted-foreground">Called nothing.</p>}
                {run.calls.map((c, j) => (
                  <p key={j} className="mt-1 break-all font-mono text-[11px]">{c.name} {argText(c.args)}</p>
                ))}
                {[["Missing", run.missing], ["Not this request's", run.unsaid], ["Copied from the lesson", run.copied]].map(([what, list]) =>
                  list.map((item) => <p key={`${what}${item}`} className="mt-1 break-words text-destructive">{what}: {item}</p>),
                )}
                {run.error && <p className="mt-1 text-destructive">{run.error}</p>}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

/**
 * The maintainer's: a lesson of theirs made one that comes with Enio. Drawn
 * only where the agent says it is offered (Enio's own key, a checkout, a
 * switch turned on from a terminal). The form says what the file is called
 * and which requests the lesson is checked on; the press checks it and
 * writes nothing, and the write is a second press under the check's calls.
 */
function ShipForm({ lesson, running, onShip, onClose }) {
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    fetchShip(lesson.id)
      .then((d) => {
        if (!live) return;
        setName(d.name ?? "");
        setText((d.variations ?? []).join("\n"));
      })
      .catch(() => {})
      .finally(() => live && setReady(true));
    return () => {
      live = false;
    };
  }, [lesson.id]);
  const list = text.split("\n").map((v) => v.trim()).filter(Boolean);
  const named = /^[a-z][a-z0-9-]{2,48}$/.test(name);
  return (
    <div className="mt-2 flex flex-col gap-2 border-t pt-2" data-testid="ship-form">
      <p className="font-medium">Save for everyone</p>
      <p className="text-muted-foreground">
        Makes this lesson one that comes with Enio: a file in your checkout that every install shows its model. It is checked first on your
        own model, on the requests below and never on its own, with it shown and without. Nothing is written until you have read what the
        check did and pressed again, and nothing leaves this computer until you commit and push.
      </p>
      <label className="flex flex-col gap-1">
        <span className="font-medium">File name</span>
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="volume-set" className="h-8 font-mono text-xs" aria-invalid={Boolean(name) && !named} />
        {name && !named && <span className="text-destructive">Lower-case letters, digits and hyphens, three characters or more.</span>}
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-medium">Checked on (two requests or more, one a line)</span>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={Math.max(2, Math.min(6, list.length + 1))}
          placeholder={"The same sentence with another value\nThe same thing asked another way"}
          className="w-full resize-y rounded border bg-background px-2 py-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
        />
        <span className="text-muted-foreground">The same kind of request with other values. These go in the file, so nothing of yours belongs in them.</span>
      </label>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" className="h-7 text-xs" disabled={!ready || running || !named || list.length < 2} onClick={() => onShip(name, list)}>
          Check it
        </Button>
        <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={onClose}>
          Cancel
        </Button>
        {running && <span className="self-center text-muted-foreground">A check is running.</span>}
      </div>
    </div>
  );
}

/** One lesson: what it is, what is known of it, and the presses on it. */
function LessonCard({ lesson, running, onCheck, onStatus, onVariations, onWiden, onSwitch, onShip, shipOpen = false, widenOpen = false }) {
  const [shown, setShown] = useState(widenOpen);
  const box = useRef(null);
  // Opened from the card that saved this lesson, to check it on similar
  // requests: on the requests, and in view.
  useEffect(() => {
    if (!widenOpen) return;
    setShown(true);
    box.current?.scrollIntoView?.({ block: "center" });
  }, [widenOpen]);
  const [shipping, setShipping] = useState(shipOpen);
  useEffect(() => {
    if (shipOpen) setShipping(true);
  }, [shipOpen]);
  const kept = lesson.variations.join("\n");
  // One with nothing to be checked on opens on what it could be: requests
  // of its kind a cloud model gave with its answer, or ones Enio can write
  // (another number, other quoted text). They are in the box and nowhere
  // else until a check has kept them.
  const offered = lesson.variations.length === 0 ? (lesson.suggest ?? []).join("\n") : "";
  const [text, setText] = useState(kept || offered);
  useEffect(() => setText(kept || offered), [kept, offered]);
  const own = lesson.pool === "own";
  // A lesson that is shown today is never worse off for new requests: they
  // are kept only if the check finds it helps on them (the agent's rule).
  const safely = own && lesson.shown && Boolean(onWiden);
  const typed = text.split("\n").map((v) => v.trim()).filter(Boolean);
  const status = { candidate: "Not kept", kept: "Kept", struck: "Struck", on: "On", off: "Off" }[lesson.status] ?? lesson.status;
  return (
    <article ref={box} className="mt-2 rounded-md border p-2.5 text-xs" data-testid={`lesson-${lesson.id}`}>
      <div className="flex flex-wrap items-start gap-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-start gap-1 text-left font-medium"
          aria-expanded={shown}
          onClick={() => setShown((v) => !v)}
        >
          {shown ? <ChevronDown className="mt-0.5 size-3.5 shrink-0" /> : <ChevronRight className="mt-0.5 size-3.5 shrink-0" />}
          <span className="min-w-0 break-words">{lesson.task}</span>
        </button>
        <Badge variant="outline" className="shrink-0 text-[10px]">{areaName(lesson.area)}</Badge>
        {own ? (
          <Badge variant={lesson.status === "kept" ? "secondary" : "outline"} className="shrink-0 text-[10px]">{status}</Badge>
        ) : (
          <Switch checked={lesson.status !== "off"} onCheckedChange={(on) => onSwitch?.(!on)} aria-label={`${lesson.task}: shown when it helps`} />
        )}
      </div>
      <p className="mt-1.5">{foundText(lesson)}</p>
      <p className="mt-0.5 text-muted-foreground">{lesson.shown ? shownWhere(lesson) : lesson.why}</p>
      {shown && (
        <div className="mt-2 flex flex-col gap-1.5 border-t pt-2">
          {lesson.calls.map((c, i) => (
            <div key={i}>
              <p className="break-all font-mono text-[11px]">{c.name} {argText(c.args)}</p>
              <p className="break-words text-muted-foreground">⇢ {c.result}</p>
            </div>
          ))}
          <p className="break-words text-muted-foreground">Said when done: {lesson.closing}</p>
          {own ? (
            <label className="flex flex-col gap-1">
              <span className="font-medium">
                {kept ? "Checked on (one request a line)" : "Similar requests it could cover (one a line)"}
              </span>
              {!kept && (
                <span className="text-muted-foreground">
                  The same sentence with another value: other text, another number, another name. The words that
                  change are what the lesson takes as its value.
                </span>
              )}
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={Math.max(2, Math.min(6, text.split("\n").length))}
                data-testid="lesson-requests"
                className="w-full resize-y rounded border bg-background px-2 py-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
              {text !== kept && safely && typed.length > 0 && (
                <span className="flex flex-wrap items-center gap-2">
                  <Button size="sm" className="h-7 text-xs" disabled={running} onClick={() => onWiden(typed)} data-testid="lesson-widen">
                    Check on these
                  </Button>
                  <span className="min-w-0 flex-1 text-muted-foreground">
                    Asks your own model each one, with the lesson shown and without. They are kept with the lesson only
                    if it helps; otherwise it stays as it is.
                  </span>
                </span>
              )}
              {text !== kept && !(safely && typed.length > 0) && (
                <span className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => onVariations?.(typed)}>
                    Save
                  </Button>
                  <span className="text-muted-foreground">What was found before is forgotten: it was about other requests.</span>
                </span>
              )}
            </label>
          ) : (
            lesson.variations.length > 0 && <p className="break-words text-muted-foreground">Checked on: {lesson.variations.join(" · ")}</p>
          )}
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" className="h-7 text-xs" disabled={running || !lesson.checkable || lesson.variations.length === 0} onClick={onCheck}>
          {lesson.verdict === "unmeasured" ? "Check" : "Check again"}
        </Button>
        {own && lesson.status !== "kept" && (
          <Button size="sm" className="h-7 text-xs" onClick={() => onStatus?.("kept")}>Keep</Button>
        )}
        {own && lesson.status !== "struck" && (
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => onStatus?.("struck")}>
            {lesson.status === "kept" ? "Strike" : "Discard"}
          </Button>
        )}
        {own && !shown && lesson.variations.length === 0 && lesson.status !== "struck" && (
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setShown(true)} data-testid="lesson-reusable">
            Make it reusable…
          </Button>
        )}
        {onShip && !shipping && (
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setShipping(true)} data-testid="ship-open">
            Save for everyone…
          </Button>
        )}
      </div>
      {onShip && shipping && <ShipForm lesson={lesson} running={running} onShip={onShip} onClose={() => setShipping(false)} />}
    </article>
  );
}
