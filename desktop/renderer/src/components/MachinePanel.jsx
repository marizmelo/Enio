import { useCallback, useEffect, useRef, useState } from "react";
import { getMachine } from "@/lib/machine";
import { setDesktopControl, setSending } from "@/lib/capabilities";
import { canTryAgain, pressed, screenChanged, screenLine, screenNow, setScreenWhere } from "@/lib/hidden-screen";
import { hasBridge } from "@/lib/host";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

/**
 * This computer, as Enio sees it: for each job, the places it could be
 * done here and what Enio can do in each one today.
 *
 * Read-only about the jobs on purpose. It is the first half of a setup --
 * what is here -- and the second half, choosing which place Enio uses, is
 * the person's and is not on this page yet. The one thing that can be
 * changed here is desktop control, and only off: it is given on the
 * launcher, where what it allows is spelled out, and this is where the
 * page says it is on, so this is where it is taken back. Every line comes from the agent, which looks it
 * up (a bundle on disk, a tool it holds, a grant on an account): the page
 * draws what it is given and words nothing itself, so it cannot say Enio
 * can do something the agent did not say.
 *
 * The hidden screen's switch is here too: it is how Enio works on this
 * computer, not a home for a job, and the top bar's indicator, which says
 * what is on the screen, is only drawn while it is on.
 */
const KIND = { enio: "Enio", app: "On this computer", account: "Account", system: "On this computer" };

function Home({ home }) {
  return (
    <li className={`flex flex-col gap-0.5 py-2 ${home.found ? "" : "opacity-60"}`}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium">{home.name}</span>
        <span className="shrink-0 text-[10px] uppercase tracking-wide text-muted-foreground">
          {home.found ? KIND[home.kind] ?? "" : "Not here"}
        </span>
      </div>
      {home.can.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-xs">
          {home.can.map((line) => (
            <li key={line}>Enio can {line}.</li>
          ))}
        </ul>
      )}
      {home.needs && <p className="text-[11px] text-muted-foreground">{home.needs}</p>}
    </li>
  );
}

/**
 * Where Enio works: on the person's screen, or on a hidden screen of its
 * own (src/hidden-screen.ts). Not drawn for an agent without the routes.
 */
function ScreenSetting({ onError }) {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  // A look asked before a press began or ended is older than the press:
  // drawn, the switch went back the way it was while it was being made.
  const pressing = useRef(false);
  const presses = useRef(0);

  const look = useCallback(() => {
    const asked = presses.current;
    screenNow()
      .then((s) => !pressing.current && presses.current === asked && setState(s))
      .catch(() => {
        /* Not knowing costs the switch, never the page. */
      });
  }, []);

  useEffect(() => {
    look();
    // Switched by the indicator, by words in the conversation (a reply
    // ends), or by its helper going: the page is open while any of it
    // happens, so it looks again on each and every few seconds.
    window.addEventListener("enio:screen-changed", look);
    window.addEventListener("enio:turn-done", look);
    const every = setInterval(look, 3_000);
    return () => {
      window.removeEventListener("enio:screen-changed", look);
      window.removeEventListener("enio:turn-done", look);
      clearInterval(every);
    };
  }, [look]);

  // While it is being made, look again until it is on or has failed.
  useEffect(() => {
    if (state?.status !== "starting") return;
    const again = setTimeout(look, 1000);
    return () => clearTimeout(again);
  }, [state, look]);

  if (!state) return null;
  const atComputer = hasBridge();
  const flip = async (on) => {
    if (pressing.current) return;
    pressing.current = true;
    presses.current++;
    setBusy(true);
    setState((s) => pressed(s, on ? "hidden" : "mine"));
    let failed = false;
    try {
      setState(await setScreenWhere(on ? "hidden" : "mine"));
      screenChanged();
    } catch (err) {
      onError?.(String(err?.message ?? err));
      failed = true;
    } finally {
      pressing.current = false;
      presses.current++;
      setBusy(false);
    }
    if (failed) look();
  };

  return (
    <div className="space-y-1.5 rounded-md border p-3">
      <div className="flex items-center justify-between gap-3">
        <label className="text-sm font-medium" htmlFor="hidden-screen">
          Work on a hidden screen
        </label>
        {/* On but no longer possible (the runtime gone, say) is still a switch to turn off. */}
        <Switch id="hidden-screen" checked={state.where === "hidden"} disabled={busy || (!state.can && state.where !== "hidden")} onCheckedChange={flip} />
      </div>
      <div className="flex items-start justify-between gap-3">
        <p className={`text-xs ${state.where === "hidden" && state.status === "failed" ? "text-destructive" : ""}`}>
          {screenLine(state, { atComputer })}
        </p>
        {/* A screen that failed is not made again by itself. Pressed, the
            line says it is being made, and this goes. */}
        {canTryAgain(state) && (
          <Button size="sm" variant="outline" className="h-7 shrink-0" disabled={busy} onClick={() => flip(true)}>
            Try again
          </Button>
        )}
      </div>
      <p className="text-[11px] text-muted-foreground">
        A screen no monitor shows, made while Enio runs. Apps a plan opens go there instead of over your work, unless
        you asked to see them; apps you already have open stay where they are. While it is on, a screen button at the
        top says what is on it and brings it {atComputer ? "to you" : "to the computer's screen"}. A plan that presses
        keys still takes your keyboard while those steps run, and Enio gives it back to the app you were in after the
        last of them. Moving windows needs Accessibility access. The screen is this app&rsquo;s: a plan run from a
        terminal, or by a second Enio on this computer while this one runs, works on your screen. You can also say &ldquo;work on the hidden screen&rdquo;, &ldquo;bring it
        here&rdquo; or &ldquo;work on my screen&rdquo;.
      </p>
    </div>
  );
}

export function MachinePanel({ onError, onChanged }) {
  const [machine, setMachine] = useState(null);
  const [busy, setBusy] = useState(false);

  const turnOff = async () => {
    setBusy(true);
    try {
      await setDesktopControl(false);
      setMachine(await getMachine());
      onChanged?.();
    } catch (err) {
      onError?.(String(err?.message ?? err));
    } finally {
      setBusy(false);
    }
  };

  // The switch a person's Send is held to. It sends nothing: a message
  // Enio wrote still waits for its own Send.
  const sendingTo = async (on) => {
    setBusy(true);
    try {
      await setSending(on);
      setMachine(await getMachine());
    } catch (err) {
      onError?.(String(err?.message ?? err));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    let alive = true;
    getMachine()
      .then((m) => alive && setMachine(m))
      .catch((err) => onError?.(String(err?.message ?? err)));
    return () => {
      alive = false;
    };
  }, [onError]);

  if (!machine) return <p className="text-xs text-muted-foreground">Looking at this computer…</p>;

  return (
    <div className="space-y-4">
      <div className="space-y-1 rounded-md border p-3">
        <p className="text-sm font-medium">{machine.system.version ?? machine.system.label}</p>
        {machine.system.version && <p className="text-[11px] text-muted-foreground">{machine.system.label}</p>}
        <div className="flex items-start justify-between gap-3">
          <p className="text-xs">
            Desktop control is {machine.desktopControl ? "on" : "off"}: Enio{" "}
            {machine.desktopControl ? "may propose changes to apps here, and you approve each one" : "reads apps here and proposes no changes"}.
            {machine.desktopFromEnv && " ENIO_DESKTOP is set for this run and decides it."}
          </p>
          {machine.desktopControl && !machine.desktopFromEnv && (
            <Button size="sm" variant="outline" className="shrink-0" disabled={busy} onClick={turnOff}>
              Turn off
            </Button>
          )}
        </div>
        <p className="text-xs">
          {machine.autoRun
            ? "A script you saved and marked safe may run without asking."
            : "A saved script always asks before it runs."}
        </p>
        <div className="flex items-start justify-between gap-3" data-testid="sending-setting">
          <p className="text-xs">
            Sending mail is {machine.sending ? "on" : "off"}:{" "}
            {machine.sending
              ? "Send works on a message Enio wrote. Each message waits for your Send, except from a mail step of an automation that you set to send without asking."
              : "a message Enio writes is kept as a draft, and Send does nothing until this is on."}
            {machine.sendingFromEnv && " ENIO_EMAIL_SEND is set for this run and decides it."}
          </p>
          {!machine.sendingFromEnv && (
            <Button
              size="sm"
              variant="outline"
              className="shrink-0"
              disabled={busy}
              onClick={() => sendingTo(!machine.sending)}
              data-testid="sending-switch"
            >
              {machine.sending ? "Turn off" : "Turn on"}
            </Button>
          )}
        </div>
      </div>

      <ScreenSetting onError={onError} />

      {machine.jobs.map((job) => (
        <section key={job.id} className="space-y-1.5">
          <h3 className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{job.title}</h3>
          <div className="rounded-md border px-3">
            {job.homes.length === 0 ? (
              <p className="py-2 text-xs text-muted-foreground">Nothing found.</p>
            ) : (
              <ul className="divide-y">
                {job.homes.map((home) => (
                  <Home key={home.id} home={home} />
                ))}
              </ul>
            )}
            {job.unsaid && <p className="border-t py-2 text-[11px] text-muted-foreground">{job.unsaid}</p>}
          </div>
        </section>
      ))}

      <p className="text-[11px] text-muted-foreground">
        Enio has not checked whether the system lets it into these apps: the first use of each one asks.
        Nothing in these lists changes anything.
      </p>
    </div>
  );
}
