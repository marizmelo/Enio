import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlarmClock, BellRing, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { alarmsChanged, cancelAlarm, clockOf, labelOf, liveAlarms, untilOf, whenOf } from "@/lib/alarms";
import { cn } from "@/lib/utils";

/**
 * What is set, in the top bar, and the way to stop one that is ringing.
 *
 * Drawn only while there is an alarm to show: a bell that always reads
 * nothing is one more button in a full row. The card under a reply is the
 * other place an alarm can be cancelled, and it scrolls away; this does
 * not, which matters most for the minute one is ringing.
 *
 * The agent keeps the time. This asks it what is set when something
 * changes, a little after the next alarm is due, and now and then for one
 * set from a terminal. While one rings it asks every second or two, so
 * the bar goes when the ring ends by itself.
 */
export function AlarmBell({ ready }) {
  const [alarms, setAlarms] = useState([]);
  const [skew, setSkew] = useState(0);
  const [ringsWhere, setRingsWhere] = useState("");
  const [, tick] = useState(0);
  const [busy, setBusy] = useState(null);
  const alive = useRef(true);

  const refresh = useCallback(() => {
    if (!ready) return;
    liveAlarms()
      .then((d) => {
        if (!alive.current) return;
        setAlarms(Array.isArray(d.alarms) ? d.alarms : []);
        if (typeof d.now === "number") setSkew(d.now - Date.now());
        if (typeof d.ringsWhere === "string") setRingsWhere(d.ringsWhere);
      })
      .catch(() => {
        /* An agent that is restarting: the next look will find it. */
      });
  }, [ready]);

  useEffect(() => {
    alive.current = true;
    refresh();
    const onChanged = () => refresh();
    window.addEventListener("enio:alarms-changed", onChanged);
    // A reply may just have set or cancelled one.
    window.addEventListener("enio:turn-done", onChanged);
    const slow = setInterval(refresh, 30_000);
    return () => {
      alive.current = false;
      window.removeEventListener("enio:alarms-changed", onChanged);
      window.removeEventListener("enio:turn-done", onChanged);
      clearInterval(slow);
    };
  }, [refresh]);

  const ringing = alarms.filter((a) => a.status === "ringing");
  const next = alarms.find((a) => a.status === "waiting") ?? null;
  const now = Date.now() + skew;
  const nextIn = next ? next.at - now : null;

  // Look again just after the next one is due, and keep looking while
  // one rings.
  useEffect(() => {
    if (ringing.length > 0 || (nextIn !== null && nextIn <= 0)) {
      const fast = setInterval(refresh, 1500);
      return () => clearInterval(fast);
    }
    if (nextIn === null) return;
    const due = setTimeout(refresh, Math.min(nextIn + 600, 2_000_000_000));
    // The count in the menu and the pill, by the second near the end.
    const beat = setInterval(() => tick((n) => n + 1), nextIn < 90_000 ? 1000 : 20_000);
    return () => {
      clearTimeout(due);
      clearInterval(beat);
    };
  }, [ringing.length, next?.id, nextIn !== null && nextIn <= 0, nextIn !== null && nextIn < 90_000, refresh]);

  // One press, one or several alarms: Stop on the bar is for every one
  // that is ringing.
  const press = async (...ids) => {
    if (busy) return;
    setBusy(ids[0]);
    try {
      await Promise.all(ids.map((id) => cancelAlarm(id)));
      alarmsChanged();
    } catch {
      /* Still listed, so still pressable. */
    } finally {
      setBusy(null);
      refresh();
    }
  };

  if (alarms.length === 0) return null;
  const first = ringing[0] ?? next;
  const isRinging = ringing.length > 0;

  return (
    <>
      {/* Ringing: said across the top of the window, with the one button
          that matters, wherever the thread has been scrolled to. Drawn on
          the body: the row this sits in scrolls sideways, and a box that
          scrolls clips what is inside it. */}
      {isRinging && createPortal(
        <div
          role="alert"
          data-testid="alarm-ringing"
          className="fixed left-1/2 top-12 z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-lg border border-destructive/60 bg-background px-3 py-2 shadow-lg [-webkit-app-region:no-drag]"
        >
          <BellRing className="size-4 shrink-0 animate-pulse text-destructive" />
          <span className="min-w-0 truncate text-sm font-medium">
            {ringing[0].timer ? "Timer" : "Alarm"} · {clockOf(ringing[0].at)}
            {labelOf(ringing[0]) ? ` · ${labelOf(ringing[0])}` : ""}
            {ringing.length > 1 ? ` (and ${ringing.length - 1} more)` : ""}
          </span>
          {/* Not given the keyboard: a person typing a message when it
              rings would stop it with their next space, unseen. */}
          <Button size="sm" disabled={busy !== null} onClick={() => press(...ringing.map((a) => a.id))}>
            Stop
          </Button>
        </div>,
        document.body,
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            data-testid="alarm-bell"
            className={cn(
              "flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] tabular-nums [-webkit-app-region:no-drag]",
              isRinging
                ? "border-destructive/60 bg-destructive/10 text-destructive"
                : "border-border text-muted-foreground hover:bg-muted",
            )}
            title={isRinging ? "An alarm is ringing" : `${alarms.length} alarm${alarms.length === 1 ? "" : "s"} set`}
          >
            {isRinging ? <BellRing className="size-3 animate-pulse" /> : first.timer ? <Timer className="size-3" /> : <AlarmClock className="size-3" />}
            {isRinging ? "Ringing" : nextIn !== null && nextIn < 3_600_000 && first.timer ? untilOf(first.at, now).replace(/^in /, "") : clockOf(first.at)}
            {alarms.length > 1 && !isRinging ? ` +${alarms.length - 1}` : ""}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-80">
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Alarms and timers</DropdownMenuLabel>
          <ul className="max-h-72 overflow-y-auto">
            {alarms.map((a) => (
              <li key={a.id} className="flex items-center gap-2 px-2 py-1.5" data-testid="alarm-row">
                {a.status === "ringing" ? <BellRing className="size-3.5 shrink-0 text-destructive" /> : a.timer ? <Timer className="size-3.5 shrink-0" /> : <AlarmClock className="size-3.5 shrink-0" />}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">
                    {whenOf(a.at, now)}
                    {labelOf(a) ? ` · ${labelOf(a)}` : ""}
                  </p>
                  <p className="text-xs text-muted-foreground">{a.status === "ringing" ? "Ringing now" : a.at > now ? `Rings ${untilOf(a.at, now)}` : "Due now"}</p>
                </div>
                <Button size="sm" variant="outline" className="h-7" disabled={busy !== null} onClick={() => press(a.id)}>
                  {a.status === "ringing" ? "Stop" : "Cancel"}
                </Button>
              </li>
            ))}
          </ul>
          {ringsWhere && (
            <>
              <DropdownMenuSeparator />
              <p className="px-2 py-1.5 text-xs text-muted-foreground">{ringsWhere}</p>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
