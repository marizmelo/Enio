import { useCallback, useEffect, useRef, useState } from "react";
import { Monitor, MonitorDot, MonitorOff, MonitorUp } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { bringHere, canTryAgain, pressed, screenChanged, screenLine, screenNow, setScreenWhere } from "@/lib/hidden-screen";
import { hasBridge } from "@/lib/host";
import { cn } from "@/lib/utils";

/**
 * The hidden screen, in the top bar: there only while Enio works on one,
 * with what is on it, a Bring here for each app, Bring all here, and the
 * way back to working on the person's screen.
 *
 * The owner asked for an indicator while Enio works hidden and a way to
 * bring that work to them (15 December 2026). Not drawn while Enio works
 * on the person's screen: then there is nothing hidden to show, and the
 * switch that turns it on is under Settings, This computer, or said in
 * words ("work on the hidden screen").
 *
 * The agent holds the screen and knows what is on it; this asks every few
 * seconds while it is on, because an app can arrive there at any step of
 * a plan, and after a reply, which may have switched it.
 *
 * Every action is a menu item, so the keyboard reaches it: a menu takes
 * Tab away, and a plain button inside one is out of reach. A press keeps
 * the menu open, so what came of it is read where it was pressed. Away
 * from the computer (the phone, a browser), "here" is not where the
 * person is: the words say the computer's screen.
 */
export function HiddenScreen({ ready }) {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(null);
  const [said, setSaid] = useState(null);
  const alive = useRef(true);
  // A look that was asked before a press began or ended is older than what
  // the press drew or was answered: drawn, it put the screen back as it was
  // while the press was still being answered.
  const pressing = useRef(false);
  const presses = useRef(0);

  const refresh = useCallback(() => {
    if (!ready) return;
    const asked = presses.current;
    screenNow()
      .then((s) => alive.current && !pressing.current && presses.current === asked && setState(s))
      .catch(() => {
        /* An agent that is restarting: the next look will find it. */
      });
  }, [ready]);

  /** A press, with every look asked meanwhile let go: `act` returns
   *  whether to look again once it is over. */
  const press = async (which, act) => {
    if (pressing.current) return;
    pressing.current = true;
    presses.current++;
    setBusy(which);
    setSaid(null);
    let again = false;
    try {
      again = await act();
    } finally {
      pressing.current = false;
      presses.current++;
      setBusy(null);
    }
    if (again) refresh();
  };

  useEffect(() => {
    alive.current = true;
    refresh();
    const onChanged = () => refresh();
    window.addEventListener("enio:screen-changed", onChanged);
    // A reply may have switched it ("work on the hidden screen") or run a
    // plan that put an app there.
    window.addEventListener("enio:turn-done", onChanged);
    return () => {
      alive.current = false;
      window.removeEventListener("enio:screen-changed", onChanged);
      window.removeEventListener("enio:turn-done", onChanged);
    };
  }, [refresh]);

  const hidden = state?.where === "hidden";
  // Held by another Enio on this computer: this one takes the screen over
  // on its own a few seconds after that one quits, and nothing in this
  // window is told.
  const waiting = state?.elsewhere === true;
  useEffect(() => {
    // Often while it is on, since that is when something can arrive, or
    // while it may be taken over; now and then otherwise, for a switch
    // made in a terminal.
    const every = setInterval(refresh, hidden || waiting ? 3_000 : 30_000);
    return () => clearInterval(every);
  }, [hidden, waiting, refresh]);

  const bring = (app, shownAs) =>
    press(app ?? "all", async () => {
      try {
        const d = await bringHere(app);
        setState(d);
        // Answered, with nothing to bring: it had gone (quit, or brought by
        // a word) since the menu was drawn. Not answering is an error, below.
        if (d.brought?.length === 0) setSaid(app ? `${shownAs ?? app} is no longer on the hidden screen.` : "Nothing is on the hidden screen now.");
        screenChanged();
        return false;
      } catch (err) {
        setSaid(String(err?.message ?? err));
        return true;
      }
    });

  /** The switch from here: "mine" turns it off, "hidden" makes it again
   *  after it failed (nothing tries again by itself). Turning it off is
   *  not drawn before it is answered: drawn, the indicator was gone with
   *  its menu, and a press that failed said so nowhere. */
  const switchTo = (where) =>
    press(where, async () => {
      if (where === "hidden") setState((s) => pressed(s, where));
      try {
        setState(await setScreenWhere(where));
        screenChanged();
        return false;
      } catch (err) {
        setSaid(String(err?.message ?? err));
        return true;
      }
    });

  if (!ready || !hidden) return null;
  const apps = Array.isArray(state.apps) ? state.apps : [];
  const atComputer = hasBridge();
  const bringWord = atComputer ? "Bring here" : "Bring to the computer's screen";
  const keep = (act) => (e) => {
    e.preventDefault();
    act();
  };
  const on = state.status === "on";
  const Icon = !on ? (state.status === "starting" ? Monitor : MonitorOff) : apps.length > 0 ? MonitorDot : Monitor;

  return (
    // What came of a press is said where it was pressed, and only until
    // the menu is closed: opened again later, it would be about an app
    // that has since gone or come back.
    <DropdownMenu onOpenChange={() => setSaid(null)}>
      <DropdownMenuTrigger asChild>
        <button
          data-testid="hidden-screen"
          className={cn(
            "relative flex shrink-0 items-center gap-1 text-[11px] tabular-nums [-webkit-app-region:no-drag]",
            apps.length === 0
              ? "size-7 justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              : "rounded-full border border-border px-2 py-0.5 text-muted-foreground hover:bg-muted",
            !on && state.status !== "starting" && "text-destructive",
          )}
          title={
            !on
              ? screenLine(state, { atComputer })
              : apps.length === 0
                ? "Enio works on a hidden screen; nothing is on it"
                : `On the hidden screen: ${apps.map((a) => a.full ?? a.name).join(", ")}`
          }
          aria-label="Hidden screen"
        >
          <Icon className={cn(apps.length > 0 ? "size-3" : "size-4", (state.working || state.status === "starting") && "animate-pulse")} />
          {apps.length > 0 ? apps.length : null}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Hidden screen</DropdownMenuLabel>
        <p className={cn("px-2 pb-1.5 text-sm", !on && state.status !== "starting" && "text-destructive")}>{screenLine(state, { atComputer })}</p>
        {on && apps.length === 0 && (
          <p className="px-2 pb-1.5 text-xs text-muted-foreground">
            Nothing is on it. Apps Enio opens for a job go there; apps you ask it to open come to {atComputer ? "you" : "the computer's screen"}.
          </p>
        )}
        {canTryAgain(state) && (
          // Pressed, the line above says it is being made, and this goes.
          <DropdownMenuItem data-testid="hidden-screen-again" disabled={busy !== null} onSelect={keep(() => switchTo("hidden"))}>
            <Monitor className="size-3.5" />
            Try again
          </DropdownMenuItem>
        )}
        {!atComputer && (
          <p className="px-2 pb-1.5 text-xs text-muted-foreground">These happen at the computer, not on this device.</p>
        )}
        {apps.length > 0 && (
          <div className="max-h-60 overflow-y-auto">
            {apps.map((a) => (
              <DropdownMenuItem
                key={a.pid}
                data-testid="hidden-screen-app"
                disabled={busy !== null}
                onSelect={keep(() => bring(a.name, a.full ?? a.name))}
                aria-label={`${bringWord}: ${a.full ?? a.name}`}
              >
                <MonitorDot className="size-3.5 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{a.full ?? a.name}</p>
                  <p className="text-xs text-muted-foreground">{a.windows === 1 ? "1 window" : `${a.windows} windows`}</p>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">{busy === a.name ? "Bringing…" : bringWord}</span>
              </DropdownMenuItem>
            ))}
          </div>
        )}
        {apps.length > 1 && (
          <DropdownMenuItem disabled={busy !== null} onSelect={keep(() => bring(null))}>
            <MonitorUp className="size-3.5" />
            {busy === "all" ? "Bringing…" : atComputer ? "Bring all here" : "Bring all to the computer's screen"}
          </DropdownMenuItem>
        )}
        {apps.length > 0 && (
          <p className="px-2 py-1 text-xs text-muted-foreground">
            Or say &ldquo;bring it here&rdquo; to Enio{atComputer ? "" : ": it comes to the computer's screen"}.
          </p>
        )}
        {said && (
          <p className="px-2 py-1 text-xs text-destructive" aria-live="polite">
            {said}
          </p>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem data-testid="hidden-screen-mine" disabled={busy !== null} onSelect={keep(() => switchTo("mine"))}>
          {busy === "mine" ? "Switching…" : atComputer ? "Work on my screen" : "Work on the computer's screen"}
        </DropdownMenuItem>
        <p className="px-2 pb-1 text-xs text-muted-foreground">Or say &ldquo;work on my screen&rdquo;.</p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
