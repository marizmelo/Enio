import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlarmClock, BellRing, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { addAlarm, alarmsChanged, cancelAlarm, clockOf, labelOf, liveAlarms, untilOf, whenOf } from "@/lib/alarms";
import { cn } from "@/lib/utils";

/**
 * Alarms, in the top bar: what is set, a form to set another, and the way
 * to stop one that is ringing.
 *
 * Always there. It was drawn only while an alarm was set, so there was
 * nothing to press to set the first one, and the owner asked for it to be
 * visible and to add several by hand. With none set it is the icon alone,
 * like the buttons beside it (it said "Alarms" for a day; the owner asked
 * for the icon only);
 * with some, the next one's time beside it.
 *
 * The form takes the time in words and the agent reads them, with the
 * reader the conversation uses, so "7:30 am" means here what it means in
 * a message; the row that appears says the day and time that were read.
 * The menu stays open after Add, because the next thing wanted is as
 * often another one.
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
  const [when, setWhen] = useState("");
  const [label, setLabel] = useState("");
  const [adding, setAdding] = useState(false);
  const [said, setSaid] = useState(null);
  const whenRef = useRef(null);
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

  const add = async (e) => {
    e.preventDefault();
    if (adding || !when.trim()) return;
    setAdding(true);
    setSaid(null);
    try {
      const d = await addAlarm(when.trim(), label.trim());
      setSaid({ ok: true, text: d.already ? "That one is already set." : `Set: ${whenOf(d.alarm.at, Date.now() + skew)}.` });
      setWhen("");
      setLabel("");
      alarmsChanged();
      refresh();
      whenRef.current?.focus();
    } catch (err) {
      // The agent's own sentence: which time it could not read, or why not.
      setSaid({ ok: false, text: String(err?.message ?? err) });
    } finally {
      setAdding(false);
    }
  };
  // A menu reads typing as a search of its items and takes the arrow
  // keys; in a text box they are the person's.
  const typed = (e) => e.stopPropagation();

  if (!ready) return null;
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
              "flex shrink-0 items-center gap-1 text-[11px] tabular-nums [-webkit-app-region:no-drag]",
              // The icon alone, as the record button beside it is, until
              // something is set: then the next one's time is said too.
              !first
                ? "size-7 justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                : "rounded-full border px-2 py-0.5",
              first && (isRinging ? "border-destructive/60 bg-destructive/10 text-destructive" : "border-border text-muted-foreground hover:bg-muted"),
            )}
            title={isRinging ? "An alarm is ringing" : alarms.length === 0 ? "Alarms and timers" : `${alarms.length} alarm${alarms.length === 1 ? "" : "s"} set`}
            aria-label="Alarms and timers"
          >
            {isRinging ? <BellRing className="size-3 animate-pulse" /> : first?.timer ? <Timer className="size-3" /> : <AlarmClock className={first ? "size-3" : "size-4"} />}
            {isRinging ? "Ringing" : !first ? null : nextIn !== null && nextIn < 3_600_000 && first.timer ? untilOf(first.at, now).replace(/^in /, "") : clockOf(first.at)}
            {alarms.length > 1 && !isRinging ? ` +${alarms.length - 1}` : ""}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-80">
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Alarms and timers</DropdownMenuLabel>
          {alarms.length === 0 && <p className="px-2 py-1.5 text-sm text-muted-foreground">No alarm is set.</p>}
          <ul className="max-h-60 overflow-y-auto">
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
          <DropdownMenuSeparator />
          <form onSubmit={add} className="space-y-1.5 px-2 py-1.5" data-testid="alarm-add">
            <Input
              ref={whenRef}
              value={when}
              onChange={(e) => setWhen(e.target.value)}
              onKeyDown={typed}
              placeholder="When: 7:30 am, tomorrow at 6, 10 minutes"
              aria-label="When"
              className="h-8"
              maxLength={120}
            />
            <div className="flex gap-1.5">
              <Input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                onKeyDown={typed}
                placeholder="What for (optional)"
                aria-label="What for"
                className="h-8"
                maxLength={80}
              />
              <Button type="submit" size="sm" className="h-8" disabled={adding || !when.trim()}>
                Add
              </Button>
            </div>
            <p className={cn("min-h-4 text-xs", said?.ok === false ? "text-destructive" : "text-muted-foreground")} aria-live="polite">
              {said?.text ?? ""}
            </p>
          </form>
          {ringsWhere && <p className="px-2 pb-1.5 text-xs text-muted-foreground">{ringsWhere}</p>}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
