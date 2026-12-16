import { useCallback, useEffect, useState } from "react";
import { ChevronRight, Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { askFirstInBrowser, deleteRecipe, listRecipes, saveRecipe, setAutoRun } from "@/lib/recipes";

const BLANK = { name: "", summary: "", script: "" };

/**
 * The recipe list, and the one place a person curates what the model can pick.
 *
 * Recipes exist because the model cannot reliably write AppleScript but can
 * reliably choose from a short list. That makes the *contents* of the list the
 * thing that decides what the agent can do — so it has to be readable and
 * editable by the person, not only appendable by the approval flow.
 *
 * Built-ins are shown but locked. They are code, and a list you can only see
 * half of cannot be curated; seeing the script is the honest answer to "what
 * does this actually do".
 *
 * Saving runs the script first and refuses to store one that failed. That is
 * the same rule approving a plan obeys, and it is not belt-and-braces: a
 * recipe is *selected* from then on rather than re-authored, so one that never
 * worked would be re-run verbatim forever, failing identically, with nothing
 * positioned to notice.
 *
 * A panel rather than its own dialog since the surfaces were consolidated: a
 * saved script is a thing that RUNS, so it belongs beside the automations
 * rather than in a drawer of its own. What must not blur in the move is that
 * these can act on the machine — hence the auto-run switch stays inside this
 * panel, governing only what is listed here.
 */
export function RecipesPanel({ open }) {
  const [builtin, setBuiltin] = useState([]);
  const [saved, setSaved] = useState([]);
  const [canRun, setCanRun] = useState(true);
  const [autoRun, setAuto] = useState(false);
  // Browsers greenlit under a page they showed: a site asked for in one of
  // them opens without asking while the switch is on.
  const [pages, setPages] = useState([]);
  const [editing, setEditing] = useState(null);
  // Which row is open. Inline rather than a nested sheet: a sheet on top of a
  // dialog is two layers to dismiss for something that is just a script.
  const [openName, setOpenName] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [output, setOutput] = useState("");

  const refresh = useCallback(async () => {
    try {
      const data = await listRecipes();
      setBuiltin(data.builtin ?? []);
      setSaved(data.saved ?? []);
      setCanRun(data.desktopActions !== false);
      setAuto(data.autoRun === true);
      setPages(Array.isArray(data.pages) ? data.pages : []);
    } catch {
      setBuiltin([]);
      setSaved([]);
    }
  }, []);

  useEffect(() => {
    if (open) {
      refresh();
      setEditing(null);
      setOpenName(null);
      setError("");
      setOutput("");
    }
  }, [open, refresh]);

  const commit = async () => {
    setBusy(true);
    setError("");
    setOutput("");
    try {
      // The vouch was for the script as it stood: an edit to the text takes
      // it back, an edit to the summary alone does not. The kind is kept
      // either way, or a shell script would be re-run as AppleScript.
      const stored = editing.existing ? saved.find((r) => r.name === editing.name) : null;
      const res = await saveRecipe(editing.name, {
        summary: editing.summary,
        script: editing.script,
        kind: stored?.kind,
        safe: stored?.safe === true && stored.script.trim() === editing.script.trim(),
      });
      setOutput(res.ran ? `Ran successfully.\n${res.output ?? ""}`.trim() : "Saved.");
      setEditing(null);
      await refresh();
    } catch (err) {
      // The script's own failure is the useful part, not the status code.
      setError(err?.detail ? `${err.message}\n\n${err.detail}` : String(err?.message ?? err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (name) => {
    setBusy(true);
    try {
      await deleteRecipe(name);
      await refresh();
    } catch (err) {
      setError(String(err?.message ?? err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        {!canRun && (
          <p className="mb-3 rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
            Saved scripts need desktop control to run or be saved. Turn it on from{" "}
            <span className="text-foreground">Control my computer</span> on a new chat, or start enio with{" "}
            <code className="rounded bg-muted px-1">ENIO_DESKTOP=1</code>.
          </p>
        )}

        {editing ? (
          <div className="flex flex-col gap-2">
            <input
              autoFocus
              value={editing.name}
              disabled={editing.existing}
              onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              placeholder="short_name"
              className="h-9 rounded-md border bg-background px-2 font-mono text-sm disabled:opacity-60"
            />
            <input
              value={editing.summary}
              onChange={(e) => setEditing({ ...editing, summary: e.target.value })}
              placeholder="What it does, in a few words — the agent reads this to choose it"
              className="h-9 rounded-md border bg-background px-2 text-sm"
            />
            <textarea
              value={editing.script}
              onChange={(e) => setEditing({ ...editing, script: e.target.value })}
              placeholder={'tell application "Notes" to get name of notes 1 thru 5'}
              spellCheck={false}
              className="min-h-[180px] rounded-md border bg-muted px-2 py-1.5 font-mono text-[12px] leading-relaxed"
            />
            <p className="text-xs text-muted-foreground">
              Saving runs it once. If it fails it is not saved — a recipe that never
              worked would be re-run exactly the same way every time after.
            </p>
          </div>
        ) : (
          <>
            {/* One switch for the machine, next to the per-recipe ones it
                governs -- a checkbox that does nothing until this is on
                should say so where it is ticked. It stays in THIS panel and
                names what it covers. On the Automations tab it governs one
                thing, a step in an app on this computer, whose scripts run
                as they were tried (computer-step.ts); nothing in Skills is
                governed by it. */}
            <label className="mb-3 flex items-start gap-2 rounded-md border px-3 py-2 text-xs">
              <input
                type="checkbox"
                checked={autoRun}
                disabled={busy || !canRun}
                className="mt-0.5"
                onChange={async (e) => {
                  // Read before the await. React puts a controlled box back
                  // to its prop once the handler yields, so read afterwards
                  // this was always false: the switch was stored on and
                  // drawn off until the panel was opened again.
                  const next = e.target.checked;
                  setBusy(true);
                  try {
                    await setAutoRun(next);
                    setAuto(next);
                  } catch (err) {
                    setError(String(err?.message ?? err));
                  } finally {
                    setBusy(false);
                  }
                }}
              />
              <span>
                <span className="text-foreground">Run safe scripts automatically</span>
                <br />
                <span className="text-muted-foreground">
                  Only scripts on this tab that you ticked “safe”, sites in the browsers
                  listed under this, and the scripts you tried for a step of an automation in
                  an app on this computer. A plan Enio has just written always asks first,
                  whatever this says.
                </span>
              </span>
            </label>

            {pages.length > 0 && (
              <div className="mb-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <span>Sites open without asking in</span>
                {pages.map((browser) => (
                  <span key={browser} className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5">
                    <span className="text-foreground">{browser}</span>
                    <button
                      className="rounded-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
                      disabled={busy}
                      aria-label={`Ask first before opening sites in ${browser}`}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          const data = await askFirstInBrowser(browser);
                          setPages(Array.isArray(data.pages) ? data.pages : []);
                        } catch (err) {
                          setError(String(err?.message ?? err));
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            <p className="mb-1.5 text-xs font-medium text-muted-foreground">Yours</p>
            {saved.length === 0 ? (
              <p className="mb-4 text-xs text-muted-foreground">
                None yet. Under a plan that ran, press “Run without asking next time”, or
                choose “Save as script” before running one, or write one here.
              </p>
            ) : (
              <ul className="mb-4 flex flex-col gap-1.5">
                {saved.map((r) => (
                  <li key={r.name} className="rounded-md border px-3 py-2">
                    <div className="flex items-center gap-2">
                      <button
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        onClick={() => setOpenName(openName === r.name ? null : r.name)}
                        aria-expanded={openName === r.name}
                      >
                        <ChevronRight
                          className={`size-3 shrink-0 transition-transform ${openName === r.name ? "rotate-90" : ""}`}
                        />
                        <code className="text-xs">{r.name}</code>
                        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                          {r.summary}
                        </span>
                      </button>
                      {/* Vouching is per recipe and reversible here: the
                          checkbox is the whole difference between "this
                          worked once" and "run it without asking". */}
                      <label className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={r.safe === true}
                          disabled={busy}
                          onChange={async (e) => {
                            setBusy(true);
                            try {
                              await saveRecipe(r.name, {
                                summary: r.summary,
                                script: r.script,
                                kind: r.kind,
                                safe: e.target.checked,
                              });
                              await refresh();
                            } catch (err) {
                              setError(String(err?.message ?? err));
                            } finally {
                              setBusy(false);
                            }
                          }}
                        />
                        safe
                      </label>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setEditing({ ...r, existing: true })}
                      >
                        Edit
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => remove(r.name)}
                        aria-label={`Delete ${r.name}`}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                    {openName === r.name && (
                      <pre className="mt-2 overflow-x-auto rounded bg-muted px-2 py-1.5 text-[12px] leading-relaxed">
                        <code>{r.script}</code>
                      </pre>
                    )}
                  </li>
                ))}
              </ul>
            )}

            <p className="mb-1.5 text-xs font-medium text-muted-foreground">
              Built in — always available, not editable
            </p>
            <ul className="flex flex-col gap-1.5">
              {builtin.map((r) => (
                <li key={r.name} className="rounded-md border border-dashed px-3 py-2">
                  <div className="flex items-center gap-2">
                    <button
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      onClick={() => setOpenName(openName === r.name ? null : r.name)}
                      aria-expanded={openName === r.name}
                      title="Built in — the agent can always use this; it just can't be edited here."
                    >
                      <ChevronRight
                        className={`size-3 shrink-0 transition-transform ${openName === r.name ? "rotate-90" : ""}`}
                      />
                      <code className="text-xs">{r.name}</code>
                      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                        {r.summary}
                      </span>
                    </button>
                    {r.needsApp && (
                      <Badge variant="secondary" className="text-[10px]">
                        needs app
                      </Badge>
                    )}
                    {/* Withheld from the agent entirely until macOS allows the
                        read, so saying so here explains an absence the user
                        would otherwise have to guess at. */}
                    {!r.available && (
                      <Badge variant="secondary" className="text-[10px]">
                        needs Accessibility
                      </Badge>
                    )}
                  </div>
                  {openName === r.name && (
                    <>
                      {/* Read-only, and the placeholders are honest: the
                          recipe interpolates the app you name and a clamped
                          count, so this is the shape rather than a literal. */}
                      <pre className="mt-2 overflow-x-auto rounded bg-muted px-2 py-1.5 text-[12px] leading-relaxed">
                        <code>{r.script}</code>
                      </pre>
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        Built in, so not editable here. Write your own with “New recipe”.
                      </p>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}

        {error && (
          <pre className="mt-3 overflow-x-auto whitespace-pre-wrap rounded-md border border-destructive/40 px-3 py-2 text-xs text-destructive">
            {error}
          </pre>
        )}
        {output && !editing && (
          <pre className="mt-3 overflow-x-auto whitespace-pre-wrap rounded-md border px-3 py-2 text-xs text-muted-foreground">
            {output}
          </pre>
        )}
      </div>

      <div className="flex shrink-0 justify-end gap-2">
        {editing ? (
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button
              disabled={
                busy || !editing.name.trim() || !editing.summary.trim() || !editing.script.trim()
              }
              onClick={commit}
            >
              {busy ? "Running…" : "Test and save"}
            </Button>
          </>
        ) : (
          <Button variant="outline" disabled={!canRun} onClick={() => setEditing({ ...BLANK })}>
            <Plus className="mr-1 size-3.5" />
            New recipe
          </Button>
        )}
      </div>
    </div>
  );
}
