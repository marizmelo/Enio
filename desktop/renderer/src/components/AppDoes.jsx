import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { getApp, scheduleApp, unscheduleApp } from "@/lib/apps";
import { runPipeline } from "@/lib/pipelines";
import { describeSchedule } from "@/lib/schedule";

/**
 * What an app does by itself: the automation it owns, on the app's page.
 *
 * Everything here is the automation's own machinery, reached from the app:
 * the run is the Automations run, its results are that automation's runs,
 * and the schedule is its schedule.
 *
 * Run now and the schedule have nothing to do with each other. Run now
 * runs it at once, whatever the schedule says, as in any automation
 * editor; the schedule is on from Add, as the person picked it, and is
 * turned off and on by its own button. Two earlier versions tied them
 * together: a run that finished turned the schedule on (the owner's first
 * run finished on a refusal, and the page read "Daily at 8:00 AM." over
 * it), and then a run had to come before the schedule could be turned on.
 * Both made Run now mean something about the schedule, which it does not.
 */
export function AppDoes({ app, onApp }) {
  const does = app.automation;
  const [running, setRunning] = useState(false);
  const [live, setLive] = useState("");
  const [error, setError] = useState("");
  const stop = useRef(null);
  useEffect(() => () => stop.current?.abort(), []);

  const run = async () => {
    if (running) return;
    setRunning(true);
    setError("");
    setLive("");
    const control = new AbortController();
    stop.current = control;
    let worked = false;
    let failed = "";
    try {
      await runPipeline(
        does.pipeline,
        (event) => {
          if (event.type === "node_content") setLive((text) => text + (event.content ?? ""));
          if (event.type === "node_finished") setLive(event.reply ?? "");
          if (event.type === "node_failed") failed = event.error ?? "It did not work.";
          if (event.type === "run_finished") worked = event.status === "succeeded";
        },
        control.signal,
      );
      if (!worked) setError(failed || "It did not finish.");
    } catch (err) {
      if (!control.signal.aborted) setError(err.message || "It could not be run.");
    } finally {
      setRunning(false);
      if (!control.signal.aborted) {
        const now = await getApp(app.id).catch(() => null);
        if (now) {
          onApp?.(now);
          setLive("");
        }
      }
    }
  };

  const turn = async (on) => {
    setError("");
    try {
      onApp?.(await (on ? scheduleApp(app.id) : unscheduleApp(app.id)));
    } catch (err) {
      setError(err.message || `The schedule could not be turned ${on ? "on" : "off"}.`);
    }
  };

  const when = describeSchedule(does.cron);
  return (
    <section className="flex shrink-0 flex-col gap-3 border-b px-3 py-3" data-testid="app-does" aria-label="What it does">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm">{does.prompt}</p>
          <p className="mt-1 text-xs text-muted-foreground" data-testid="app-does-when">
            {does.scheduled ? `${when}. You get what it says as a notification.` : `${when}. The schedule is off.`}
          </p>
        </div>
        <Button
          size="sm"
          variant="ghost"
          className="shrink-0 pointer-coarse:h-10 pointer-coarse:px-4"
          onClick={() => turn(!does.scheduled)}
          data-testid={does.scheduled ? "app-does-off" : "app-does-on"}
        >
          {does.scheduled ? "Turn schedule off" : "Turn schedule on"}
        </Button>
        <Button size="sm" variant="outline" className="shrink-0 pointer-coarse:h-10 pointer-coarse:px-4" onClick={run} {...(running ? { "aria-disabled": true } : {})} data-testid="app-does-run">
          {running ? "Running…" : "Run now"}
        </Button>
      </div>
      {error && (
        <p className="text-xs text-destructive" role="status">
          {error}
        </p>
      )}
      {(live || does.runs.length > 0) && (
        <ul className="flex flex-col gap-2" data-testid="app-does-runs">
          {live && (
            <li className="rounded-md border bg-muted/30 px-3 py-2 text-sm whitespace-pre-wrap">{live}</li>
          )}
          {!live &&
            does.runs.map((r) => (
              <li key={r.id} className="rounded-md border bg-muted/30 px-3 py-2">
                <p className="text-xs text-muted-foreground">
                  {new Date(r.startedAt).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}
                  {r.status !== "succeeded" ? ` · ${r.status}` : ""}
                </p>
                {r.replies.map((reply, i) => (
                  <p key={i} className="mt-1 text-sm whitespace-pre-wrap">
                    {reply}
                  </p>
                ))}
              </li>
            ))}
        </ul>
      )}
    </section>
  );
}
