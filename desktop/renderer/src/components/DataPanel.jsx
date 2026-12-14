import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { amountText, getData, heldText, replacesText, reviewFile, sizeText, startExport, startLoad, waitForJob } from "@/lib/data";

/**
 * Your data: an export of what Enio holds to one zip, and a load from one.
 *
 * Drawn in the Mac app only. The file is a path on this computer that the
 * window's own save or open panel gives, and the agent refuses both to
 * anything but the main key, which a phone is never given.
 *
 * Two things the page must keep saying. The group that holds keys is off
 * until ticked, on the way out and on the way in, and ticked it says the
 * file is not encrypted. And a load says what it replaces before the press:
 * what is replaced is exported first by the agent, and the page says where.
 */
function Group({ id, label, detail, says, warn, checked, disabled, onChange }) {
  return (
    <label className={`flex items-start gap-2.5 px-3 py-2 text-xs ${disabled ? "opacity-50" : ""}`}>
      <input
        type="checkbox"
        className="mt-0.5"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(id, e.target.checked)}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-3">
          <span className="text-sm font-medium">{label}</span>
          <span className="shrink-0 text-[11px] text-muted-foreground">{detail}</span>
        </span>
        <span className="block text-[11px] text-muted-foreground">{says}</span>
        {warn && <span className="mt-0.5 block text-[11px] text-destructive">{warn}</span>}
      </span>
    </label>
  );
}

export function DataPanel({ onError }) {
  const [here, setHere] = useState(null);
  const [ticked, setTicked] = useState(new Set());
  const [busy, setBusy] = useState("");
  const [exported, setExported] = useState(null);
  // A file that was looked at, with what is ticked of it; then what a load did.
  const [review, setReview] = useState(null);
  const [toLoad, setToLoad] = useState(new Set());
  const [loaded, setLoaded] = useState(null);

  const refresh = async () => {
    const next = await getData();
    setHere(next);
    return next;
  };

  useEffect(() => {
    refresh()
      .then((next) => setTicked(new Set(next.ticked.filter((id) => !next.groups.find((g) => g.id === id)?.empty))))
      .catch((err) => onError?.(String(err?.message ?? err)));
    // Once, when the page is first drawn.
  }, []);

  const guarded = async (work) => {
    onError?.("");
    try {
      await work();
    } catch (err) {
      onError?.(String(err?.message ?? err));
    } finally {
      setBusy("");
    }
  };

  const tick = (set, setter) => (id, on) => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    setter(next);
  };

  const doExport = () =>
    guarded(async () => {
      const file = await window.maple.pickExportFile(here.suggested);
      if (!file) return;
      setExported(null);
      setBusy("Writing the file…");
      await startExport(file, [...ticked]);
      const job = await waitForJob((j) => setBusy(j.written ? `Writing the file… ${sizeText(j.written)}` : "Writing the file…"));
      setExported({ file: job.exported.file, bytes: job.exported.bytes, keys: Object.values(job.exported.groups).some((g) => g.secret) });
    });

  const lookAt = () =>
    guarded(async () => {
      const file = await window.maple.pickImportFile();
      if (!file) return;
      setLoaded(null);
      setBusy("Reading the file…");
      const next = await reviewFile(file);
      setReview(next);
      setToLoad(new Set(next.groups.filter((g) => !g.secret).map((g) => g.id)));
    });

  const doLoad = () =>
    guarded(async () => {
      setBusy("Loading…");
      await startLoad(review.file, [...toLoad], review.mark);
      const job = await waitForJob((j) => setBusy(j.total ? `Loading… ${j.done ?? 0} of ${j.total}` : "Loading…"));
      setLoaded(job.loaded);
      setReview(null);
      await refresh();
    });

  if (!here) return <p className="text-xs text-muted-foreground">Looking at what is here…</p>;

  const keysOut = here.groups.some((g) => g.secret && ticked.has(g.id));
  const keysIn = review?.groups.some((g) => g.secret && toLoad.has(g.id));

  return (
    <div className="space-y-5">
      <section className="space-y-2">
        <h3 className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Export</h3>
        <div className="divide-y rounded-md border">
          {here.groups.map((g) => (
            <Group
              key={g.id}
              id={g.id}
              label={g.label}
              detail={heldText(g)}
              says={g.says}
              warn={g.secret && ticked.has(g.id) ? "The file will hold these as they are. It is not encrypted: keep it where only you can read it." : ""}
              checked={ticked.has(g.id)}
              disabled={g.empty || !!busy}
              onChange={tick(ticked, setTicked)}
            />
          ))}
        </div>
        <p className="text-[11px] text-muted-foreground">
          Never in the file: this Enio&rsquo;s own key, the phones paired with it, and the switches for what Enio may
          do on this computer (desktop control, running scripts without asking, sending). Those are set again on the
          computer they are for. Models and what is installed are downloaded again.
        </p>
        <div className="flex items-center gap-3">
          <Button size="sm" disabled={!!busy || ticked.size === 0} onClick={doExport}>
            Export…
          </Button>
          {keysOut && !busy && <span className="text-[11px] text-destructive">With your keys and logins.</span>}
        </div>
        {exported && (
          <p className="text-xs" role="status">
            Saved {sizeText(exported.bytes)} to <span className="break-all font-mono text-[11px]">{exported.file}</span>
            {exported.keys ? ". It holds your keys and logins." : "."}{" "}
            <button type="button" className="underline" onClick={() => window.maple.revealFoundFile?.(exported.file)}>
              Show it
            </button>
          </p>
        )}
      </section>

      <section className="space-y-2">
        <h3 className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Load from a file</h3>
        {!review && (
          <>
            <p className="text-[11px] text-muted-foreground">
              Puts back what an export holds. You are shown what is in the file and what it would replace before
              anything changes. Load only a file you exported: its apps, skills and MCP servers are used as they come.
            </p>
            <Button size="sm" variant="outline" disabled={!!busy} onClick={lookAt}>
              Choose a file…
            </Button>
          </>
        )}
        {review && (
          <>
            <p className="text-xs">
              <span className="break-all font-mono text-[11px]">{review.file}</span>
              <span className="text-muted-foreground">
                {" "}
                · exported {review.made.slice(0, 10)}
                {review.version ? ` by Enio ${review.version}` : ""}
              </span>
            </p>
            <div className="divide-y rounded-md border">
              {review.groups.map((g) => (
                <Group
                  key={g.id}
                  id={g.id}
                  label={g.label}
                  detail={[amountText(g.count, g.one, g.many), sizeText(g.bytes)].filter(Boolean).join(" · ")}
                  says={replacesText(g) ?? "Nothing here is replaced."}
                  warn={g.secret && toLoad.has(g.id) ? "Keys and logins from the file take the place of the ones here." : ""}
                  checked={toLoad.has(g.id)}
                  disabled={!!busy}
                  onChange={tick(toLoad, setToLoad)}
                />
              ))}
            </div>
            {review.unknown.length > 0 && (
              <p className="text-[11px] text-muted-foreground">
                Also in the file, and left there because this Enio does not know what it is: {review.unknown.join(", ")}.
              </p>
            )}
            <p className="text-[11px] text-muted-foreground">
              What is replaced is exported first to Enio&rsquo;s data folder, so it can be put back by loading that file.
            </p>
            <div className="flex items-center gap-2">
              <Button size="sm" disabled={!!busy || toLoad.size === 0} onClick={doLoad}>
                Load
              </Button>
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setReview(null)}>
                Cancel
              </Button>
              {keysIn && !busy && <span className="text-[11px] text-destructive">With keys and logins.</span>}
            </div>
          </>
        )}
        {loaded && (
          <div className="space-y-2 rounded-md border p-3 text-xs" role="status">
            <p>Loaded {loaded.loaded.map((g) => g.label.toLowerCase()).join(", ")}.</p>
            {loaded.kept && (
              <p className="text-muted-foreground">
                What was here before is in <span className="break-all font-mono text-[11px]">{loaded.kept}</span>. Load
                that file to put it back.
              </p>
            )}
            <p className="text-muted-foreground">The window has to be read again to show it.</p>
            <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
              Reload the window
            </Button>
          </div>
        )}
      </section>

      {busy && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
          <Spinner className="size-3.5" /> {busy}
        </p>
      )}
    </div>
  );
}
