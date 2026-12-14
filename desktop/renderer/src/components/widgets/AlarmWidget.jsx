import { useCallback, useEffect, useState } from "react";
import { AlarmClock, BellRing, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { alarmsChanged, cancelAlarm, clockOf, labelOf, oneAlarm, untilOf, whenOf } from "@/lib/alarms";

/**
 * An alarm or timer of Enio's own, under the reply that set it.
 *
 * The card is not what rings: the agent does, whether or not this window
 * is open. It asks the agent what the alarm is now instead of trusting
 * what it was drawn with, because a card stays in the thread long after
 * its alarm rang, was missed, or was cancelled from somewhere else.
 */
const SAYS = {
  rang: (a) => `Rang at ${clockOf(a.at)}`,
  missed: () => "Missed: Enio was not running, or the computer was asleep",
  cancelled: () => "Cancelled",
};

export function AlarmWidget({ id, ...first }) {
  const [alarm, setAlarm] = useState({ id, ...first });
  // The agent's clock, as an offset from this device's: a phone a minute
  // out must not say an alarm is a minute nearer than it is.
  const [skew, setSkew] = useState(0);
  const [, tick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(() => {
    oneAlarm(id)
      .then((d) => {
        setAlarm(d.alarm);
        if (typeof d.now === "number") setSkew(d.now - Date.now());
      })
      .catch(() => {
        /* The card keeps what it was drawn with; a press will say why. */
      });
  }, [id]);

  useEffect(() => {
    refresh();
    // A card that has just been drawn is an alarm the bell may not know.
    alarmsChanged(id);
    const onChanged = (e) => {
      if (e.detail?.from !== id) refresh();
    };
    window.addEventListener("enio:alarms-changed", onChanged);
    // "Cancel the 7am alarm", said in the conversation, has no press
    // behind it: every card asks again when a reply ends.
    window.addEventListener("enio:turn-done", refresh);
    return () => {
      window.removeEventListener("enio:alarms-changed", onChanged);
      window.removeEventListener("enio:turn-done", refresh);
    };
  }, [id, refresh]);

  const live = alarm.status === "waiting" || alarm.status === "ringing";
  const now = Date.now() + skew;
  const left = alarm.at - now;
  // Counted down while it waits, by the second in its last minute, and
  // asked about again once its time has come.
  useEffect(() => {
    if (!live) return;
    if (alarm.status === "ringing" || left <= 0) {
      const again = setInterval(refresh, 2000);
      return () => clearInterval(again);
    }
    const every = left < 90_000 ? 1000 : 20_000;
    const timer = setInterval(() => tick((n) => n + 1), every);
    return () => clearInterval(timer);
  }, [live, alarm.status, left <= 0, left < 90_000, refresh]);

  const press = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const d = await cancelAlarm(id);
      setAlarm(d.alarm);
      alarmsChanged(id);
    } catch (err) {
      setError(String(err?.message ?? err));
    } finally {
      setBusy(false);
    }
  };

  const ringing = alarm.status === "ringing";
  const Icon = ringing ? BellRing : alarm.timer ? Timer : AlarmClock;
  const label = labelOf(alarm);
  const status = ringing ? "Ringing now" : alarm.status === "waiting" ? (left > 0 ? `Rings ${untilOf(alarm.at, now)}` : "Due now") : (SAYS[alarm.status]?.(alarm) ?? alarm.status);

  return (
    <div
      className={`mt-2 flex max-w-xl items-center gap-3 rounded-lg border bg-background px-3 py-2.5 ${ringing ? "border-destructive/60" : ""}`}
      data-testid="alarm"
      data-status={alarm.status}
    >
      <Icon className={`size-4 shrink-0 ${ringing ? "animate-pulse text-destructive" : live ? "" : "text-muted-foreground"}`} />
      <div className="min-w-0 flex-1">
        <p className={`truncate text-sm font-medium ${live ? "" : "text-muted-foreground"}`}>
          {alarm.timer ? "Timer" : "Alarm"} · {whenOf(alarm.at, now)}
          {label ? ` · ${label}` : ""}
        </p>
        <p className={`truncate text-xs ${error ? "text-destructive" : "text-muted-foreground"}`} aria-live="polite">
          {error || status}
        </p>
      </div>
      {live && (
        <Button size="sm" variant={ringing ? "default" : "outline"} disabled={busy} onClick={press}>
          {ringing ? "Stop" : "Cancel"}
        </Button>
      )}
    </div>
  );
}
