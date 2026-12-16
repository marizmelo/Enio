import { useEffect, useState } from "react";
import { Check, Loader2, Play, Plus, Square, Undo2, Wand2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { computerStepTried, tryComputerStep, writeComputerStep } from "@/lib/pipelines";
import { installedApps } from "@/lib/computer-apps";
import { automation, setAutoRun } from "@/lib/recipes";

/**
 * The step panel for "Use a computer app" (computer-step.ts on the agent).
 *
 * A person picks an app on this computer and says what to do in it. Enio's
 * own model writes the scripts for that, which are shown here whole and can
 * be changed; nothing runs until Try, which runs them now. A run of the
 * automation later runs exactly the scripts that were tried, asking no
 * model, and only while safe scripts may run on their own. The owner chose
 * that line on 15 December 2026: tried once, run as written, kept on the
 * step.
 *
 * What is being written or tried is kept on the step's own data and not in
 * this component, which is drawn again for each step picked: a person can
 * look at another step while one is written, and come back to it.
 */

const KINDS = [
  ["applescript", "AppleScript"],
  ["shell", "Shell"],
  ["python", "Python"],
];

/** One write in flight per step, so Stop and leaving the canvas can end it. */
const writes = new Map();

/** Ends every write in flight: the canvas they were for is going. */
export function stopComputerWrites() {
  for (const control of writes.values()) control.abort();
  writes.clear();
}

const lines = (text, at = 6) => {
  const all = String(text ?? "").trim().split("\n");
  return all.length > at ? `${all.slice(0, at).join("\n")}\n…` : all.join("\n");
};

/**
 * @param node     the step, as it is on the canvas
 * @param running  the automation is running: nothing here may change
 * @param patcher  patcher(id) gives a function that changes that step's
 *                 data, and does nothing once the canvas has been left
 */
export function ComputerStepPanel({ node, running, patcher }) {
  const data = node.data;
  const app = data.computerApp ?? "";
  const scripts = Array.isArray(data.scripts) ? data.scripts : [];
  const busy = running || Boolean(data.writing) || Boolean(data.trying);

  // The apps in the Applications folders, read off the disk. null while
  // they are looked up; a step whose app is not among them keeps it.
  const [apps, setApps] = useState(null);
  useEffect(() => {
    let on = true;
    installedApps().then(
      (list) => on && setApps(list),
      () => on && setApps([]),
    );
    return () => {
      on = false;
    };
  }, []);

  // The switch on the Scripts tab, which this step obeys at every run.
  const [auto, setAuto] = useState(null);
  const [switching, setSwitching] = useState(false);
  const [switchSaid, setSwitchSaid] = useState("");
  useEffect(() => {
    let on = true;
    automation().then(
      (d) => on && setAuto(d),
      () => on && setAuto(null),
    );
    return () => {
      on = false;
    };
  }, []);

  // Whether the scripts as they stand are what ran here. Asked of the agent,
  // which keeps the marks, a moment after the typing stops.
  const [tried, setTried] = useState(null);
  const shape = JSON.stringify([app, scripts.map((s) => [s.kind ?? "applescript", s.script])]);
  useEffect(() => {
    if (!app || scripts.length === 0) {
      setTried(null);
      return undefined;
    }
    let on = true;
    const wait = setTimeout(() => {
      computerStepTried(app, scripts).then(
        (yes) => on && setTried(yes),
        () => on && setTried(null),
      );
    }, 350);
    return () => {
      on = false;
      clearTimeout(wait);
    };
    // The outcome of a try is a reason to ask again: it is what notes them.
  }, [shape, data.tryOutcome]);

  const put = (fields) => patcher(node.id)(fields);
  const setScripts = (next) => put({ scripts: next, before: null });
  const editScript = (i, fields) => setScripts(scripts.map((s, at) => (at === i ? { ...s, ...fields } : s)));

  const write = async () => {
    const task = String(data.prompt ?? "").trim();
    if (!app || !task || busy) return;
    const done = patcher(node.id);
    const control = new AbortController();
    writes.set(node.id, control);
    // What it replaces is kept for one press, to be put back.
    const before = scripts.length > 0 ? scripts : null;
    done({ writing: true, writeSaid: "", tryOutcome: null });
    try {
      const out = await writeComputerStep(app, task, control.signal);
      if (out.ok) done({ writing: false, scripts: out.scripts, before, writeSaid: "" });
      else done({ writing: false, writeSaid: out.said ? `${out.reason} It said: “${out.said}”` : out.reason });
    } catch (err) {
      done({ writing: false, writeSaid: control.signal.aborted ? "Stopped. Nothing was written." : String(err?.message ?? err) });
    } finally {
      if (writes.get(node.id) === control) writes.delete(node.id);
    }
  };

  const stopWriting = () => writes.get(node.id)?.abort();

  const tryIt = async () => {
    if (!app || scripts.length === 0 || busy) return;
    const done = patcher(node.id);
    done({ trying: true, tryOutcome: null });
    try {
      done({ trying: false, tryOutcome: await tryComputerStep(app, scripts) });
    } catch (err) {
      done({ trying: false, tryOutcome: { ok: false, reason: String(err?.message ?? err), results: [] } });
    }
  };

  const letRun = async () => {
    setSwitching(true);
    setSwitchSaid("");
    try {
      const next = await setAutoRun(true);
      setAuto((prior) => ({ ...prior, ...next }));
      // The variable Enio was started with decides it, and the stored
      // switch waits under it: say so rather than show a press that did nothing.
      if (next.autoRun !== true) setSwitchSaid("It is still off: Enio was started with ENIO_AUTO_RUN, which decides it.");
    } catch (err) {
      setSwitchSaid(String(err?.message ?? err));
    } finally {
      setSwitching(false);
    }
  };

  const outcome = data.tryOutcome;
  const listed = apps ?? [];
  const off = auto && auto.desktopActions === false;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5" data-testid="computer-step">
      <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
        App
        {/* A menu is as wide as its longest option unless told otherwise,
            and one app's name pushed the column out of a narrow dialog. */}
        <select
          className="w-full min-w-0 rounded-md border bg-background px-2 py-1 text-xs text-foreground"
          data-testid="computer-step-app"
          value={app}
          disabled={busy}
          onChange={(e) =>
            // Scripts written for one app do something else, or nothing,
            // in another, and a try is of an app and its scripts together.
            put({ computerApp: e.target.value || undefined, scripts: [], before: null, tryOutcome: null, writeSaid: "" })
          }
        >
          <option value="">{apps === null ? "Looking for apps…" : "Pick an app"}</option>
          {listed.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
          {app && apps !== null && !listed.includes(app) ? <option value={app}>{app} (not in Applications)</option> : null}
        </select>
      </label>

      <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
        What to do in it
        <Textarea
          className="min-h-16 text-xs text-foreground"
          data-testid="computer-step-task"
          value={data.prompt ?? ""}
          disabled={busy}
          placeholder="As you would say it to Enio: make a note called Groceries with milk and eggs."
          onChange={(e) => put({ prompt: e.target.value })}
        />
      </label>

      <div className="flex flex-wrap items-center gap-1.5">
        {data.writing ? (
          <>
            <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" disabled>
              <Loader2 className="size-3.5 animate-spin" /> Writing…
            </Button>
            <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs" data-testid="computer-step-stop" onClick={stopWriting}>
              <Square className="size-3" /> Stop
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant={scripts.length > 0 ? "outline" : "default"}
            className="h-7 gap-1 text-xs"
            data-testid="computer-step-write"
            disabled={busy || !app || !String(data.prompt ?? "").trim() || off}
            title={off ? "Desktop control is off" : undefined}
            onClick={write}
          >
            <Wand2 className="size-3.5" /> {scripts.length > 0 ? "Write it again" : "Write the script"}
          </Button>
        )}
        {data.before && !data.writing ? (
          <Button
            size="sm"
            variant="ghost"
            className="h-7 gap-1 text-xs"
            data-testid="computer-step-put-back"
            disabled={busy}
            onClick={() => put({ scripts: data.before, before: null })}
          >
            <Undo2 className="size-3" /> Put the last ones back
          </Button>
        ) : null}
      </div>
      {data.writeSaid ? (
        <p className="text-[11px] leading-snug text-destructive" role="status" data-testid="computer-step-write-said">
          {data.writeSaid}
        </p>
      ) : (
        <p className="text-[10px] leading-snug text-muted-foreground">
          Enio's model writes the script for this. Nothing runs until you try it.
        </p>
      )}

      {scripts.map((s, i) => (
        <div key={i} className="flex flex-col gap-1 rounded-md border p-1.5" data-testid="computer-step-script">
          <div className="flex items-center gap-1">
            <span className="text-[10px] text-muted-foreground">{i + 1}.</span>
            <input
              className="min-w-0 flex-1 rounded border bg-transparent px-1.5 py-0.5 text-[11px]"
              value={s.summary ?? ""}
              disabled={busy}
              placeholder="What it does"
              onChange={(e) => editScript(i, { summary: e.target.value })}
            />
            <select
              className="rounded border bg-background px-1 py-0.5 text-[11px]"
              value={s.kind ?? "applescript"}
              disabled={busy}
              aria-label="Runs as"
              onChange={(e) => editScript(i, { kind: e.target.value })}
            >
              {KINDS.map(([kind, label]) => (
                <option key={kind} value={kind}>
                  {label}
                </option>
              ))}
            </select>
            <button
              className="text-muted-foreground hover:text-destructive disabled:opacity-40"
              title="Remove this script"
              disabled={busy}
              onClick={() => setScripts(scripts.filter((_, at) => at !== i))}
            >
              <X className="size-3.5" />
            </button>
          </div>
          <Textarea
            className="min-h-20 font-mono text-[11px]"
            spellCheck={false}
            value={s.script ?? ""}
            disabled={busy}
            onChange={(e) => editScript(i, { script: e.target.value })}
          />
        </div>
      ))}
      {app ? (
        <button
          className="flex items-center gap-1 self-start text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-40"
          data-testid="computer-step-add-script"
          disabled={busy || scripts.length >= 12}
          onClick={() => setScripts([...scripts, { summary: "", script: "", kind: "shell" }])}
        >
          <Plus className="size-3" /> Add a script by hand
        </button>
      ) : null}

      {scripts.length > 0 ? (
        <div className="flex flex-col gap-1.5 rounded-md border bg-muted/30 p-1.5">
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              className="h-7 gap-1 text-xs"
              data-testid="computer-step-try"
              disabled={busy || scripts.some((s) => !String(s.script ?? "").trim()) || off}
              onClick={tryIt}
            >
              {data.trying ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
              {data.trying ? "Trying…" : "Try it now"}
            </Button>
            <span className="text-[10px] leading-tight text-muted-foreground">Runs the scripts on this computer, now.</span>
          </div>
          <p
            className={cn("text-[11px] leading-snug", tried ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground")}
            role="status"
            data-testid="computer-step-tried"
          >
            {tried ? (
              <>
                <Check className="mr-1 inline size-3" />
                Tried on this computer. Every run does exactly this.
              </>
            ) : tried === false ? (
              "Not tried as it stands. A run needs these exact scripts to have run all the way through here once."
            ) : null}
          </p>
          {outcome ? (
            <div className="flex flex-col gap-1" data-testid="computer-step-outcome">
              {!outcome.ok ? <p className="text-[11px] leading-snug text-destructive">{outcome.reason}</p> : null}
              {(outcome.results ?? []).map((r, i) => (
                <div key={i} className="text-[10px] leading-snug">
                  <span className={r.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}>
                    {i + 1}. {r.ok ? "ran" : "failed"}
                  </span>
                  {r.output && r.output !== "(no output)" ? (
                    <pre className="mt-0.5 max-h-24 overflow-auto whitespace-pre-wrap rounded bg-background p-1 font-mono">{lines(r.output, 12)}</pre>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {off ? (
        <p className="text-[11px] leading-snug text-muted-foreground" data-testid="computer-step-desktop-off">
          Desktop control is off, so this step cannot be written, tried or run. Turn it on from Control my computer on a
          new chat, or start Enio with ENIO_DESKTOP=1.
        </p>
      ) : null}
      {auto && auto.autoRun === false ? (
        <div className="flex flex-col gap-1 rounded-md border border-amber-500/40 p-1.5 text-[11px] leading-snug" data-testid="computer-step-auto-off">
          <span>
            Safe scripts may not run on their own, so this step will not run, tried or not. This is the switch "Run safe
            scripts automatically" under Scripts: turned on, it also lets the scripts you ticked safe there run without
            asking.
          </span>
          <Button size="sm" variant="outline" className="h-7 self-start text-xs" disabled={switching} onClick={letRun} data-testid="computer-step-auto-on">
            Let safe scripts run on their own
          </Button>
          {switchSaid ? <span className="text-muted-foreground">{switchSaid}</span> : null}
        </div>
      ) : null}
      <p className="text-[10px] leading-snug text-muted-foreground">
        Nothing from the steps before goes into these scripts. What they print goes on to the next step.
      </p>
    </div>
  );
}
