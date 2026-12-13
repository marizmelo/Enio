import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, Download, HardDrive, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  cancelModelDownload,
  currentModel,
  deleteModel,
  downloadModel,
  modelDownload,
} from "@/lib/recipes";
import { cn } from "@/lib/utils";
import { modelName } from "@/lib/model-name";
import { MODEL_SWITCHED, switchLocalModel } from "@/lib/model-switch";

const gb = (bytes) => `${(bytes / 1e9).toFixed(1)} GB`;

/**
 * Every model this machine could run: the ones already here, and the ones it
 * would have to fetch.
 *
 * The order is the argument. What is installed comes first and switches on one
 * click, because that is the common act and it is instant. Everything else is
 * below a divider that says once — not once per row — that these have to be
 * downloaded. Repeating "needs download" on eight rows spends eight lines
 * saying what the section heading already said.
 *
 * Downloading and switching stay separate. A finished download does not become
 * the running model, because that would restart the model server mid-sentence
 * as a side effect of "get me this one for later".
 *
 * It was a dialog of its own, opened from the model menu, and is now the
 * Local side of the AI Models tab in Connections. `active` is what `open`
 * was: the list is read, and a download polled, only while it is the thing
 * in front. A switch goes through the window's one switch function, which
 * the menu uses too, so each hears about the other's.
 */
export function LocalModelsPanel({ active: shown, highlight = null }) {
  const [data, setData] = useState(null);
  const [download, setDownload] = useState(null);
  const [switching, setSwitching] = useState("");
  const [error, setError] = useState("");
  const timer = useRef(null);

  const refresh = useCallback(async () => {
    try {
      const next = await currentModel();
      setData(next);
      setDownload(next.download ?? null);
    } catch (err) {
      setError(String(err?.message ?? err));
    }
  }, []);

  useEffect(() => {
    if (shown) {
      setError("");
      refresh();
    }
  }, [shown, refresh]);

  // The menu in the bar loaded another model while this list was up.
  useEffect(() => {
    if (!shown) return undefined;
    window.addEventListener(MODEL_SWITCHED, refresh);
    return () => window.removeEventListener(MODEL_SWITCHED, refresh);
  }, [shown, refresh]);

  // Polled rather than streamed. A download reports progress for minutes on
  // end; a second SSE channel to carry a number that changes twice a second is
  // machinery to maintain for something a one-second poll answers. The poll
  // exists only while a download does.
  const active =
    download?.status === "planning" || download?.status === "downloading";
  useEffect(() => {
    clearInterval(timer.current);
    if (!shown || !active) return undefined;
    timer.current = setInterval(async () => {
      try {
        const { download: next } = await modelDownload();
        setDownload(next);
        // A finished download changes what is installed, so the lists have to
        // be re-read once — not on every tick.
        if (next && next.status !== "planning" && next.status !== "downloading")
          refresh();
      } catch {
        /* the agent went away; the next open re-reads everything */
      }
    }, 1000);
    return () => clearInterval(timer.current);
  }, [shown, active, refresh]);

  const pick = async (id) => {
    if (!data || id === data.current || switching) return;
    setSwitching(id);
    setError("");
    try {
      await switchLocalModel(id);
      await refresh();
    } catch (err) {
      setError(String(err?.message ?? err));
    } finally {
      setSwitching("");
    }
  };

  const fetchModel = async (id) => {
    setError("");
    try {
      const { download: next } = await downloadModel(id);
      setDownload(next);
    } catch (err) {
      setError(String(err?.message ?? err));
    }
  };

  const catalogue = data?.catalogue ?? [];
  const installed = data?.available ?? [];
  // The bundled default and anything already in the cache, with catalogue
  // copy attached where there is any. A model downloaded outside Enio is still
  // listed — it runs, and hiding it would make the list disagree with the
  // machine.
  const installedRows = installed.map((id) => ({
    id,
    ...(catalogue.find((m) => m.id === id) ?? {}),
    label: modelName(id, catalogue),
  }));
  const rest = catalogue.filter((m) => !m.installed);

  return (
    <div className="min-w-0" data-testid="local-models">
        <p className="text-xs text-muted-foreground">
          {data?.machineMemory
            ? `This machine has ${gb(data.machineMemory)} of memory, shared between the model and everything else running.`
            : "What this machine can run."}
        </p>

        {error && (
          <p className="mt-3 rounded border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
            {error}
          </p>
        )}

        {/* min-w-0 on both sections: the dialog was a grid, and a grid item is
            never narrower than its longest unbreakable line. A row's
            description is one line cut with an ellipsis, so without this
            the longest description in the list set the width of every row
            and pushed their right-hand ends out of the dialog. */}
        <section className="mt-4 min-w-0">
          <h3 className="text-xs font-medium text-muted-foreground">
            On this machine
          </h3>
          {/* The rows below switch on a press. Where this Enio cannot
              switch, the agent's reason is said once and the rows are only
              a list of what is on disk. */}
          {data?.cannotSwitch && (
            <p className="mt-1 text-xs text-muted-foreground" data-testid="models-fixed">
              {data.cannotSwitch}
            </p>
          )}
          <ul className="mt-2 space-y-1">
            {installedRows.map((m) => (
              <li key={m.id} className="relative">
                <button
                  type="button"
                  // m.needs: the program that serves this model is not on
                  // this computer. The row says so and is not a switch.
                  disabled={!!switching || !!data?.cannotSwitch || !!m.needs}
                  onClick={() => pick(m.id)}
                  className={cn(
                    "flex w-full items-center gap-3 rounded border p-2.5 text-left text-sm",
                    // Room for the overlaid delete control on deletable rows,
                    // so the trash never covers the row's own status text.
                    m.id !== data?.current && "pr-12",
                    m.id === data?.current
                      ? "border-primary/50 bg-muted/50"
                      : "hover:bg-muted/50",
                    // An already-downloaded upgrade highlights here instead.
                    m.id === highlight && m.id !== data?.current && "border-primary/60 bg-primary/5",
                  )}
                >
                  <span className="w-4 shrink-0 text-primary">
                    {m.id === data?.current ? (
                      <Check className="size-4" />
                    ) : null}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      {m.label}
                    </span>
                    {m.needs ? (
                      <Needs text={m.needs} />
                    ) : m.note ? (
                      // Cut to one line; the whole of it on hover.
                      <span className="block truncate text-xs text-muted-foreground" title={m.note}>
                        {m.note}
                      </span>
                    ) : null}
                  </span>
                  {/* Not in a narrow window: there the badge took the room
                      the model's name needs, and the name was cut to three
                      letters. */}
                  {m.measured && (
                    <Badge variant="secondary" className="hidden shrink-0 text-[10px] sm:inline-flex">
                      measured here
                    </Badge>
                  )}
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {switching === m.id
                      ? "switching…"
                      : m.id === data?.current
                        ? "running"
                        : data?.cannotSwitch || m.needs
                          ? ""
                          : "switch"}
                  </span>
                </button>
                {/* The running model has no delete — the server would reload
                    into nothing. The control is a fixed-size icon overlaid in
                    the gutter the row reserves (pr-12): nothing in the flow,
                    nothing that can cover the row's own text. Confirmation is
                    a native dialog — an in-place armed state was tried twice
                    and its pill landed on the status text both times. */}
                {m.id !== data?.current && (
                  <button
                    type="button"
                    disabled={!!switching}
                    title="Delete this model's weights"
                    onClick={async () => {
                      const size = m.bytes ? ` and free ${gb(m.bytes)}` : "";
                      if (!window.confirm(`Delete ${m.label}'s weights${size}? Downloading it again is the only undo.`)) return;
                      try {
                        await deleteModel(m.id);
                        await refresh();
                      } catch (err) {
                        setError(String(err?.message ?? err));
                      }
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-destructive"
                  >
                    <Trash2 className="size-4" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>

        {rest.length > 0 && (
          <section className="mt-6 min-w-0">
            <h3 className="text-xs font-medium text-muted-foreground">
              Other models
            </h3>
            {/* Said once for the whole section. It is the same fact about
                every row below, and repeating it per row would crowd out the
                thing that does differ — whether it fits. */}
            <p className="mt-1 text-xs text-muted-foreground">
              Not here yet. Each is a one-time download into your Hugging Face
              cache; after that it switches as fast as the rest.
            </p>
            <ul className="mt-2 space-y-1">
              {rest.map((m) => (
                <li
                  key={m.id}
                  className={cn(
                    "flex items-center gap-3 rounded border p-2.5 text-sm",
                    // The model the escalation menu was pointing at, so the
                    // eye lands where the click was aimed.
                    m.id === highlight && "border-primary/60 bg-primary/5",
                  )}
                >
                  <HardDrive className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    {/* Wraps: with the size, the fit and the speed each
                        refusing to shrink, a narrow window left the name
                        no width at all and the row said only "0.3 GB". */}
                    <span className="flex flex-wrap items-center gap-x-2">
                      <span className="font-medium">{m.label}</span>
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                        {gb(m.bytes)}
                      </span>
                      <FitWarning fit={m.fit} />
                      <SpeedNote speed={m.speed} />
                    </span>
                    <span className="block truncate text-xs text-muted-foreground" title={m.note}>
                      {m.note}
                    </span>
                    {/* Before the download and not after it: the model can
                        be fetched without the program, and not run. */}
                    {m.needs && <Needs text={m.needs} />}
                    {download?.id === m.id && <Progress download={download} />}
                  </span>
                  {download?.id === m.id && active ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="shrink-0"
                      onClick={() => cancelModelDownload().then(refresh)}
                    >
                      <X className="size-3.5" /> Stop
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      className="shrink-0"
                      disabled={active}
                      onClick={() => fetchModel(m.id)}
                    >
                      <Download className="size-3.5" /> Get
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
    </div>
  );
}

/**
 * Whether it will fit in memory, said before the download rather than after.
 *
 * Nothing here disables the button. The estimate is a rule of thumb and the
 * person knows things it does not — that they will quit everything else, that
 * the machine is otherwise idle, that they want it regardless. A warning that
 * blocks would be wrong more often than the warning itself is.
 */
/**
 * The other half of "can this Mac run it": fit says whether the weights
 * LOAD, this says whether the tokens come out at a speed you would use.
 * Capacity and bandwidth are different numbers, and the expensive mistake
 * in local AI is a model your hardware can hold but cannot run. An
 * estimate, labelled as one; unknown chips show nothing rather than guess.
 */
function SpeedNote({ speed }) {
  if (!speed || speed.tokensPerSecond === null) return null;
  const cls =
    speed.pace === "slow"
      ? "text-destructive"
      : speed.pace === "usable"
        ? "text-amber-500"
        : "text-muted-foreground";
  const word =
    speed.pace === "slow"
      ? "you'll watch it, not use it"
      : speed.pace === "usable"
        ? "usable"
        : "responsive";
  return (
    <span className={`shrink-0 text-xs tabular-nums ${cls}`} title="Estimated from this machine's memory bandwidth — generation reads every active weight once per token">
      ~{speed.tokensPerSecond} tok/s · {word}
    </span>
  );
}

/** What this computer is missing to run a model, in the agent's own
 *  sentence. Wrapped, never cut: it ends in the command that fixes it. */
function Needs({ text }) {
  return (
    <span className="block text-xs text-amber-500" data-testid="model-needs">
      {text}
    </span>
  );
}

function FitWarning({ fit }) {
  if (fit === "fits" || !fit) return null;
  const over = fit === "over";
  return (
    <span
      className={cn(
        "flex shrink-0 items-center gap-1 text-xs",
        over ? "text-destructive" : "text-amber-500",
      )}
      title={
        over
          ? "Larger than this machine's memory. It will load by swapping to disk, which makes everything slow."
          : "Close to this machine's memory. Expect swapping if much else is open."
      }
    >
      <AlertTriangle className="size-3" />
      {over ? "too big for this machine" : "tight fit"}
    </span>
  );
}

function Progress({ download }) {
  if (download.status === "failed") {
    return (
      <span className="block text-xs text-destructive">{download.error}</span>
    );
  }
  if (download.status === "cancelled") {
    return (
      <span className="block text-xs text-muted-foreground">
        Stopped. Resumes where it left off.
      </span>
    );
  }
  if (download.status === "complete") {
    return <span className="block text-xs text-emerald-500">Downloaded.</span>;
  }
  // Zero total means the file list is still being resolved. Showing 0% then
  // would read as a stalled transfer rather than as a pause before one.
  const pct = download.total
    ? Math.round((download.done / download.total) * 100)
    : null;
  return (
    <span className="mt-1.5 flex items-center gap-2">
      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
        <span
          className={cn(
            "block h-full rounded-full bg-primary transition-all",
            pct === null && "animate-pulse w-1/3",
          )}
          style={pct === null ? undefined : { width: `${Math.max(pct, 2)}%` }}
        />
      </span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {pct === null
          ? "checking…"
          : `${pct}% · ${gb(download.done)} of ${gb(download.total)}`}
      </span>
    </span>
  );
}
