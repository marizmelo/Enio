import { useEffect, useState } from "react";
import { getMachine } from "@/lib/machine";
import { setDesktopControl } from "@/lib/capabilities";
import { Button } from "@/components/ui/button";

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
      </div>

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
        Nothing on this page changes anything.
      </p>
    </div>
  );
}
