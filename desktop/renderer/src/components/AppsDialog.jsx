import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Pencil, Plus, SlidersHorizontal, Trash2, Undo2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AppIcon } from "@/components/AppIcon";
import { cn } from "@/lib/utils";
import { AppEditor } from "@/components/AppEditor";
import { AppArrange } from "@/components/AppArrange";
import { addApp, deleteRemoved, discardDraft, listApps, listDrafts, newDraft, putBackApp, removeApp, startChange, undoAppChange } from "@/lib/apps";
import { ago } from "@/lib/when";

const HEADING = "text-xs font-medium uppercase tracking-wide text-muted-foreground";
const SMALL_BUTTON = "h-6 px-2 text-xs pointer-coarse:h-10 pointer-coarse:px-4";

/** When an app was removed. The agent says it as text, and the text may be
 *  the stamp on the folder the app was moved to, which is a time with its
 *  colons and its dot made dashes (a folder name cannot hold a colon). What
 *  cannot be read as a time either way is shown as it came. */
/**
 * What deleting takes, said before the press and counted by the agent: the
 * app's own records, the automation it owns, and changes to it that were
 * never applied. Only what there is, so an app that keeps nothing is not
 * said to have records.
 */
function whatGoes({ app, kept }) {
  if (kept) return "It was removed earlier and its folder was kept. Deleting it deletes that folder, any records in it, and the automation it owned. This cannot be undone.";
  const parts = [];
  if (app.records > 0) parts.push(app.records === 1 ? "its 1 record" : `its ${app.records} records`);
  if (app.automation) parts.push(`its automation "${app.automation.name}", with its schedule and its runs`);
  if (app.changing) parts.push("the changes to it that are not applied yet");
  const along = parts.length === 0 ? "" : `, along with ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`}`;
  return `${app.name} is deleted for good${along}. This cannot be undone.`;
}

const removedWhen = (text) => {
  const iso = String(text ?? "").replace(/T(\d\d)-(\d\d)-(\d\d)(?:-(\d+))?Z$/, (_, h, m, sec, ms) => `T${h}:${m}:${sec}${ms ? `.${ms}` : ""}Z`);
  const at = Date.parse(iso);
  return Number.isNaN(at) ? String(text ?? "") : ago(at, { justNow: "just now" });
};

/**
 * Enio's own apps: the ones added, and the ones that come with Enio and
 * could be.
 *
 * Adding and removing are here and nowhere else in the window, because
 * both are a person's act: no agent adds an app, and none removes one.
 * Adding says what else comes with it, in the app's own words (an app that
 * uses Contacts brings Contacts along). Deleting is for good: the app, its
 * records and the automation it owns, after a dialog that says which of
 * those there are. An app another one uses is refused with the name of the
 * one that uses it. Removing used to move the folder aside with a Put back;
 * the owner deleted an app that kept nothing and read "removed just now,
 * its records kept" with its automation still running. What is under
 * Removed now is only what was kept before that, and it can be put back or
 * deleted from there.
 *
 * Making one is here too. New app opens the editor in place of the list,
 * on a draft; a draft left half made waits under Unfinished. The editor
 * saves as it goes, so closing this dialog (or going back to the list)
 * first waits for the edit on its way: a save that fails is said and the
 * dialog stays, and a second press leaves anyway, because a person is never
 * held in a dialog by an agent that has stopped answering. That holds for
 * an agent that does not answer at all, too: a second press made while the
 * first is still waiting leaves.
 *
 * Changing one that exists is here as well, in the same editor. Change
 * opens it on a working copy of the app, and nothing about the app moves
 * until the review at the end of it is approved; an app left with a working
 * copy says so on its row, with the way back in and the way to drop it. An
 * app that cannot be changed here keeps the button, switched off, with the
 * reason: one that only vanished would look like a thing nobody built. The
 * reason is the button's title, and the button can still be pressed (a
 * finger has no title to read, and neither has the keyboard), which puts
 * the reason on the row.
 *
 * Arranging one is here too (the sliders on its row, AppArrange.jsx), and
 * it is not Change: it orders what the app's window shows and touches
 * neither the app nor a row, so it has no working copy, no review and
 * nothing to wait on when it is left, and it is offered for an app that
 * cannot be changed.
 */
export function AppsDialog({ open, onOpenChange, onOpenApp, onChanged }) {
  const [apps, setApps] = useState([]);
  const [shipped, setShipped] = useState([]);
  const [problems, setProblems] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [drafts, setDrafts] = useState([]);
  const [removed, setRemoved] = useState([]);
  const [discarding, setDiscarding] = useState(null);
  // The app whose working copy is about to be dropped, and the app whose
  // reason for not being changed is shown: each an id, or null.
  const [dropping, setDropping] = useState(null);
  const [why, setWhy] = useState(null);
  // What the last approved change did, said once on the list it returns to.
  const [said, setSaid] = useState("");
  // "list", "edit" with the draft the editor is on, or "arrange" with the
  // app whose window is being arranged ({ id, name }).
  const [mode, setMode] = useState("list");
  const [arranging, setArranging] = useState(null);
  const [draftId, setDraftId] = useState(null);
  // In "edit": the app the draft is a working copy of ({ id, name }), or
  // null for an app being made; and the review to open on, when the working
  // copy was made to be reviewed (an undo).
  const [changing, setChanging] = useState(null);
  const [startWith, setStartWith] = useState(null);
  const editor = useRef(null);
  // The list is on screen as it was when it was last read, and is being
  // read again: when the dialog opens, and when the editor gives way to it.
  // Until that answers its rows can be seen and not pressed. A row then is
  // not yet true (Continue on changes just discarded, Undo on an app that
  // has changes waiting), and the press landed on what was no longer there.
  const [reading, setReading] = useState(false);
  const reads = useRef(0);
  // The line that says what an approved change did takes the keyboard: the
  // button that was pressed went with the review, and left to itself the
  // keyboard is then on the dialog, which is nowhere.
  const saidRef = useRef(null);
  useEffect(() => {
    if (said) saidRef.current?.focus();
  }, [said]);
  // The last press to leave was answered "not saved", so the next one
  // leaves anyway.
  const forced = useRef(false);
  // The press to leave that is still waiting on the editor, if one is.
  const waiting = useRef(null);

  const load = useCallback(async () => {
    try {
      const body = await listApps();
      setApps(body.apps ?? []);
      setShipped(body.shipped ?? []);
      setProblems(body.problems ?? []);
      // One call draws the whole dialog. An agent older than this window
      // answers without the two lists, and may not have them to ask for.
      const more = body.drafts && body.removed ? body : await listDrafts().catch(() => ({}));
      setDrafts(more.drafts ?? []);
      setRemoved(more.removed ?? []);
      setError("");
    } catch (err) {
      setError(String(err?.message ?? err));
    }
  }, []);
  /** The list read again over what is on screen from before. Once that is
   *  answered or refused the rows can be pressed again: an agent that could
   *  not be reached is said on the line above them, and a press will say it
   *  again. (While it has not answered at all nothing is lost by the wait:
   *  every press on a row asks the agent something, and the ways out of the
   *  dialog are not among the rows.) Only the newest reading lets go, so one
   *  that answers late does not open the rows under a later one still out. */
  const reload = useCallback(async () => {
    const mine = ++reads.current;
    setReading(true);
    await load();
    if (mine === reads.current) setReading(false);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    setRemoving(null);
    setDiscarding(null);
    setDropping(null);
    setWhy(null);
    setSaid("");
    setMode("list");
    setArranging(null);
    setDraftId(null);
    setChanging(null);
    setStartWith(null);
    forced.current = false;
    waiting.current = null;
    reload();
  }, [open, reload]);

  // `changed` is whether the apps themselves did: a draft is not one, and
  // the window has nothing to learn from its coming or going.
  const act = async (id, work, changed = true) => {
    if (busy) return;
    setBusy(id);
    setError("");
    try {
      await work();
      await load();
      if (changed) onChanged?.();
    } catch (err) {
      setError(String(err?.message ?? err));
    } finally {
      setBusy(null);
    }
  };

  const edit = (id, app = null, review = null) => {
    forced.current = false;
    waiting.current = null;
    setSaid("");
    setDraftId(id);
    setChanging(app ? { id: app.id, name: app.name } : null);
    setStartWith(review);
    setMode("edit");
  };
  /** Into the editor on a working copy: `open` answers with the draft. */
  const openChange = async (app, open) => {
    if (busy) return;
    setBusy(`change:${app.id}`);
    setError("");
    try {
      const { draft, preview = null } = await open();
      edit(draft.id, app, preview);
    } catch (err) {
      // Refused with its sentence (the app cannot be changed here, or has
      // nothing to undo). The list may be what is out of date, so it is
      // read again; first, because reading it clears the line.
      await load();
      setError(String(err?.message ?? err));
    } finally {
      setBusy(null);
    }
  };
  const change = (app) => openChange(app, async () => ({ draft: await startChange(app.id) }));
  const undo = (app) => openChange(app, () => undoAppChange(app.id));
  const startNew = async () => {
    if (busy) return;
    setBusy("new");
    setError("");
    try {
      edit((await newDraft()).id);
    } catch (err) {
      setError(String(err?.message ?? err));
    } finally {
      setBusy(null);
    }
  };
  /** Back to the list. `why` is a sentence the editor left with (the
   *  changes it was on are gone): said once the list is read, because
   *  reading it clears the line. */
  const toList = (why) => {
    setMode("list");
    setArranging(null);
    setDraftId(null);
    setChanging(null);
    setStartWith(null);
    reload().then(() => typeof why === "string" && why && setError(why));
  };
  /** Back from arranging. Nothing waits on it (every move was kept as it
   *  was made), and the keyboard goes back to the button that was pressed:
   *  left alone it is on the dialog, which is nowhere. */
  const doneArranging = () => {
    const id = arranging?.id;
    setMode("list");
    setArranging(null);
    reload().then(() => requestAnimationFrame(() => id && document.querySelector(`[data-testid="arrange-${CSS.escape(id)}"]`)?.focus()));
  };
  const leave = async (then) => {
    if (mode !== "edit" || forced.current || waiting.current) {
      forced.current = false;
      waiting.current = null;
      return then();
    }
    // Marked before the wait and not after it: a save that never answers
    // never gets as far as setting `forced`, and Back, Escape and the close
    // button all waited on it for good. It is a token and not a yes, so a
    // first press answered late, after a second one has left or another
    // draft has been opened, does not leave again.
    const mine = (waiting.current = {});
    const ok = (await editor.current?.leave()) !== false;
    if (waiting.current !== mine) return;
    waiting.current = null;
    forced.current = !ok;
    if (ok) then();
  };

  const nameOf = (id) => apps.find((a) => a.id === id || a.module === id)?.name ?? shipped.find((s) => s.id === id)?.name ?? id;
  const toAdd = shipped.filter((s) => !s.installed);
  // A working copy of an app is that app's row, never a second app of the
  // same name under Unfinished.
  const copies = new Set(apps.map((a) => a.changing).filter(Boolean));
  const unfinished = drafts.filter((d) => !copies.has(d.id));
  // For a button that does nothing while another press is being answered
  // (its own press checks `busy`) and keeps the keyboard meanwhile.
  const off = busy ? { "aria-disabled": true } : {};

  // The one press here that cannot be taken back. `removing` is the app
  // (or the kept folder) the dialog is asking about.
  const going = removing?.app ?? removing?.kept ?? null;
  const confirmDelete = () => {
    const target = removing;
    if (!target) return;
    act(target.app ? target.app.id : target.kept.key, async () => {
      const res = await (target.app ? removeApp(target.app.id) : deleteRemoved(target.kept.key));
      if (res?.note) setSaid(res.note);
    }).then(() => setRemoving(null));
  };

  return (
    <>
    <Dialog open={Boolean(going)} onOpenChange={(next) => !next && !busy && setRemoving(null)}>
      <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-md" data-testid="delete-confirm">
        <DialogHeader>
          <DialogTitle>Delete {going?.name || going?.id}?</DialogTitle>
          <DialogDescription data-testid="delete-what">{removing ? whatGoes(removing) : ""}</DialogDescription>
        </DialogHeader>
        {/* Keep is first, so it is what the keyboard lands on: a Return
            still on its way from the press that asked must not delete. */}
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" className="pointer-coarse:h-10 pointer-coarse:px-4" onClick={() => setRemoving(null)} data-testid="delete-keep">
            Keep
          </Button>
          <Button size="sm" variant="destructive" className="pointer-coarse:h-10 pointer-coarse:px-4" disabled={Boolean(busy)} onClick={confirmDelete} data-testid="delete-yes">
            {busy ? "Deleting…" : "Delete"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : leave(() => onOpenChange(false)))}>
      {/* The margin is said again because a bare max-w replaces the
          dialog's own, and under 640 wide that left it edge to edge. */}
      <DialogContent
        // The editor keeps its height, so its footer does not move as the
        // page above it grows.
        // Arranging is wider: it is the controls and, beside them, the
        // app's own rows drawn as they will be.
        className={cn("flex max-h-[85dvh] max-w-[calc(100%-2rem)] flex-col max-sm:p-4 sm:max-w-2xl", mode !== "list" && "h-[85dvh]", mode === "arrange" && "sm:max-w-5xl")}
        // A press that misses the editor is not a wish to leave it.
        onInteractOutside={(e) => mode === "edit" && e.preventDefault()}
        data-testid="apps-dialog"
      >
        {mode === "arrange" && arranging ? (
          <>
            <DialogHeader>
              <div className="flex items-center gap-1 max-sm:justify-center">
                <Button size="icon" variant="ghost" className="-ml-2 size-8 pointer-coarse:size-10" title="Back to apps" aria-label="Back to apps" onClick={doneArranging}>
                  <ArrowLeft className="size-4" />
                </Button>
                <DialogTitle className="min-w-0 truncate">Arrange {arranging.name}</DialogTitle>
              </div>
              <DialogDescription className="max-sm:sr-only">
                What each view is drawn as, what it shows and in what order, and how a row's page is laid out. It arranges the window: {arranging.name} and its rows stay as they are.
              </DialogDescription>
            </DialogHeader>
            <AppArrange key={arranging.id} appId={arranging.id} onDone={doneArranging} />
          </>
        ) : mode === "edit" ? (
          <>
            <DialogHeader>
              <div className="flex items-center gap-1 max-sm:justify-center">
                <Button size="icon" variant="ghost" className="-ml-2 size-8 pointer-coarse:size-10" title="Back to apps" aria-label="Back to apps" onClick={() => leave(toList)}>
                  <ArrowLeft className="size-4" />
                </Button>
                <DialogTitle className="min-w-0 truncate">{changing ? `Change ${changing.name}` : "New app"}</DialogTitle>
              </div>
              {/* Not drawn at a phone's width: the page under it is long and
                  the dialog is short, and three lines of it are a field. */}
              <DialogDescription className="max-sm:sr-only">
                {changing
                  ? `Nothing changes in ${changing.name} until you have read what would change and approved it. Its rows are never rewritten.`
                  : "Say what data it holds and how you will ask for it. Enio works out the rest, and nothing is an app until you add it."}
              </DialogDescription>
            </DialogHeader>
            <AppEditor
              key={draftId}
              ref={editor}
              draftId={draftId}
              startWith={startWith}
              ofApp={Boolean(changing)}
              onBack={toList}
              onApplied={(appId, what) => {
                // The window's own copy of what apps there are, and the
                // list this goes back to, both read again.
                onChanged?.();
                toList();
                setSaid(what?.undo ? `${what.name} is as it was before its last change.` : `${what?.name ?? "The app"} was changed.`);
              }}
              // A failure that is over is not one to leave over: left set,
              // the first press after a later failed save left without a
              // word, and what was typed went with it.
              onSaved={() => (forced.current = false)}
              onDone={(appId, note) => {
                onChanged?.();
                // Added, with something about it left undone: said on the
                // list, where it stays read, not behind the app as it opens.
                if (note) {
                  toList();
                  setSaid(note);
                  return;
                }
                onOpenApp?.(appId);
                onOpenChange(false);
              }}
            />
          </>
        ) : (
          <>
            <DialogHeader className="sm:flex-row sm:items-start sm:justify-between sm:gap-4 sm:pr-8">
              <div className="flex min-w-0 flex-col gap-2">
                <DialogTitle>Apps</DialogTitle>
                <DialogDescription>
                  Things Enio keeps for you, each with its own records and views. Open one to work in it, or just ask: Enio finds the app a request
                  belongs to.
                </DialogDescription>
              </div>
              <Button size="sm" className="shrink-0 self-center pointer-coarse:h-10 pointer-coarse:px-4 sm:self-start" disabled={busy === "new"} onClick={startNew} data-testid="apps-new">
                <Plus className="size-3.5" /> New app
              </Button>
            </DialogHeader>

            <div className="-mr-2 flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto pr-2">
              {error && <p className="text-sm text-destructive">{error}</p>}
              {said && (
                <p className="text-sm outline-none" role="status" data-testid="apps-said" tabIndex={-1} ref={saidRef}>
                  {said}
                </p>
              )}

              {/* Each list on its own, and not the box they are in: the two
                  lines above stay in reach while the rows are read again,
                  and one of them is where the keyboard is put. */}
              <section className="flex flex-col gap-2" inert={reading} aria-busy={reading}>
                <h3 className={HEADING}>Yours</h3>
                {apps.length === 0 && <p className="text-sm text-muted-foreground">No app yet. Add one below, or make your own with New app.</p>}
                {apps.map((app) => {
                  // An agent older than this window says nothing of changing
                  // an app, and then there is no button to offer.
                  const knows = typeof app.canChange === "boolean";
                  const whyId = `why-${app.id}`;
                  return (
                    // Wraps: with three buttons the text beside them had a
                    // word to a line at a phone's width, so there the
                    // buttons take the line under it.
                    <div key={app.id} className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-lg border p-3" data-testid={`app-${app.id}`}>
                      <AppIcon name={app.icon} className="mt-0.5 size-5 shrink-0" />
                      <div className="min-w-40 flex-1">
                        <p className="flex items-center gap-2 text-sm font-medium">
                          {app.name}
                          {app.module && (
                            <Badge variant="secondary" className="font-normal" title="Other apps can use what this one holds">
                              shared
                            </Badge>
                          )}
                        </p>
                        <p className="text-xs text-muted-foreground">{app.description}</p>
                        {app.uses.length > 0 && (
                          <p className="mt-1 text-xs text-muted-foreground">
                            Uses {app.uses.map((u) => `${nameOf(u.module)} (${u.access === "readwrite" ? "reads and changes" : "reads"})`).join(", ")}
                          </p>
                        )}
                        {app.changing && dropping !== app.id && (
                          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs" data-testid={`changing-${app.id}`}>
                            <span className="min-w-32 flex-1">Changes not applied yet</span>
                            {/* Off while something else is asked, without
                                `disabled`: that takes the keyboard from a
                                button that has it and leaves it on the page.
                                The same for Undo and Change below. */}
                            <Button size="sm" variant="outline" className={cn(SMALL_BUTTON, "aria-disabled:opacity-50")} onClick={() => !busy && edit(app.changing, app)} {...off}>
                              Continue
                            </Button>
                            <Button size="sm" variant="ghost" className={SMALL_BUTTON} onClick={() => setDropping(app.id)}>
                              Discard changes
                            </Button>
                          </div>
                        )}
                        {app.changing && dropping === app.id && (
                          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                            <span className="min-w-40 flex-1">Discard the changes to {app.name}? The app stays as it is.</span>
                            <Button
                              size="sm"
                              variant="destructive"
                              className={SMALL_BUTTON}
                              disabled={busy === app.id}
                              // The app itself did not change, so the window has nothing to learn.
                              onClick={() => act(app.id, () => discardDraft(app.changing), false).then(() => setDropping(null))}
                            >
                              Discard
                            </Button>
                            <Button size="sm" variant="ghost" className={SMALL_BUTTON} autoFocus onClick={() => setDropping(null)}>
                              Keep
                            </Button>
                          </div>
                        )}
                        {app.canUndo && !app.changing && (
                          <Button size="sm" variant="ghost" className={cn(SMALL_BUTTON, "-ml-2 mt-1 gap-1 aria-disabled:opacity-50")} onClick={() => undo(app)} data-testid={`undo-${app.id}`} {...off}>
                            <Undo2 className="size-3" /> Undo last change
                          </Button>
                        )}
                        {/* Always there for a screen reader, which is told it
                            describes the button; drawn once the button is
                            pressed. */}
                        {knows && !app.canChange && (
                          <p id={whyId} className={cn("mt-1 text-xs text-muted-foreground", why !== app.id && "sr-only")} data-testid={`why-${app.id}`}>
                            {app.whyNot || `${app.name} cannot be changed here.`}
                          </p>
                        )}
                      </div>
                      <div className="ml-auto flex shrink-0 items-center gap-1">
                        <Button
                          size="sm"
                          variant="outline"
                          className="mr-2 pointer-coarse:h-10"
                          onClick={() => {
                            onOpenApp?.(app.id);
                            onOpenChange(false);
                          }}
                        >
                          Open
                        </Button>
                        {/* Only an app with a view has anything to arrange;
                            one that keeps nothing has none. */}
                        {(app.views?.length ?? 0) > 0 && (
                          <Button
                            size="icon"
                            variant="ghost"
                            className="size-8 aria-disabled:opacity-50 pointer-coarse:size-10"
                            title={`Arrange ${app.name}: what its views show, and a row's page`}
                            aria-label={`Arrange ${app.name}`}
                            onClick={() => {
                              if (busy) return;
                              setSaid("");
                              setArranging({ id: app.id, name: app.name });
                              setMode("arrange");
                            }}
                            data-testid={`arrange-${app.id}`}
                            {...off}
                          >
                            <SlidersHorizontal className="size-3.5" />
                          </Button>
                        )}
                        {knows &&
                          (app.canChange ? (
                            <Button
                              size="icon"
                              variant="ghost"
                              className="size-8 aria-disabled:opacity-50 pointer-coarse:size-10"
                              title={`Change ${app.name}`}
                              aria-label={`Change ${app.name}`}
                              onClick={() => change(app)}
                              data-testid={`change-${app.id}`}
                              {...off}
                            >
                              <Pencil className="size-3.5" />
                            </Button>
                          ) : (
                            // Off, and still a stop for Tab and a target for a
                            // finger: `disabled` would make it neither, and
                            // the reason would be a title nobody can reach.
                            <Button
                              size="icon"
                              variant="ghost"
                              className="size-8 opacity-50 hover:bg-transparent pointer-coarse:size-10"
                              title={app.whyNot || undefined}
                              aria-label={`Change ${app.name}`}
                              aria-disabled="true"
                              aria-describedby={whyId}
                              onClick={() => setWhy((id) => (id === app.id ? null : app.id))}
                              data-testid={`change-${app.id}`}
                            >
                              <Pencil className="size-3.5" />
                            </Button>
                          ))}
                        <Button size="icon" variant="ghost" className="size-8 pointer-coarse:size-10" title={`Delete ${app.name}`} aria-label={`Delete ${app.name}`} onClick={() => setRemoving({ app })} data-testid={`delete-${app.id}`}>
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </section>

              {unfinished.length > 0 && (
                <section className="flex flex-col gap-2" inert={reading}>
                  <h3 className={HEADING}>Unfinished</h3>
                  {unfinished.map((draft) => {
                    const name = draft.name || "Untitled app";
                    return (
                      <div key={draft.id} className="flex items-start gap-3 rounded-lg border border-dashed p-3" data-testid={`draft-${draft.id}`}>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">{name}</p>
                          <p className="text-xs text-muted-foreground">edited {ago(draft.updatedAt, { justNow: "just now" })}</p>
                          {discarding === draft.id && (
                            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                              <span className="min-w-40 flex-1">Discard {name}? What you put in it is deleted.</span>
                              <Button
                                size="sm"
                                variant="destructive"
                                className={SMALL_BUTTON}
                                disabled={busy === draft.id}
                                onClick={() => act(draft.id, () => discardDraft(draft.id), false).then(() => setDiscarding(null))}
                              >
                                Discard
                              </Button>
                              <Button size="sm" variant="ghost" className={SMALL_BUTTON} onClick={() => setDiscarding(null)}>
                                Keep
                              </Button>
                            </div>
                          )}
                        </div>
                        <Button size="sm" variant="outline" className="pointer-coarse:h-10" onClick={() => edit(draft.id)}>
                          Resume
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          className="size-8 pointer-coarse:size-10"
                          title={`Discard ${name}`}
                          aria-label={`Discard ${name}`}
                          onClick={() => setDiscarding(draft.id)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    );
                  })}
                </section>
              )}

              {toAdd.length > 0 && (
                <section className="flex flex-col gap-2" inert={reading}>
                  <h3 className={HEADING}>Comes with Enio</h3>
                  {toAdd.map((app) => {
                    const brings = app.uses.filter((u) => !apps.some((a) => a.module === u.module));
                    return (
                      <div key={app.id} className="flex items-start gap-3 rounded-lg border border-dashed p-3" data-testid={`shipped-${app.id}`}>
                        <AppIcon name={app.icon} className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium">{app.name}</p>
                          <p className="text-xs text-muted-foreground">{app.description}</p>
                          {app.uses.map((u) => (
                            <p key={u.module} className="mt-1 text-xs text-muted-foreground">
                              Uses {nameOf(u.module)}
                              {u.reason ? `: ${u.reason}` : ""}
                            </p>
                          ))}
                          {brings.length > 0 && (
                            <p className="mt-1 text-xs text-muted-foreground">Adding it adds {brings.map((u) => nameOf(u.module)).join(" and ")} too.</p>
                          )}
                        </div>
                        <Button size="sm" disabled={busy === app.id} onClick={() => act(app.id, () => addApp(app.id))}>
                          <Plus className="mr-1 size-3.5" /> {busy === app.id ? "Adding…" : "Add"}
                        </Button>
                      </div>
                    );
                  })}
                </section>
              )}

              {removed.length > 0 && (
                <section className="flex flex-col gap-2" inert={reading}>
                  <h3 className={HEADING}>Removed</h3>
                  {removed.map((app) => (
                    <div key={app.key} className="flex items-center gap-3 rounded-lg border border-dashed p-3" data-testid={`removed-${app.key}`}>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{app.name || app.id}</p>
                        <p className="text-xs text-muted-foreground">removed {removedWhen(app.removedAt)}</p>
                      </div>
                      <Button size="sm" variant="outline" className="pointer-coarse:h-10" disabled={busy === app.key} onClick={() => act(app.key, () => putBackApp(app.key))}>
                        {busy === app.key ? "Putting back…" : "Put back"}
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-8 pointer-coarse:size-10"
                        title={`Delete ${app.name || app.id} for good`}
                        aria-label={`Delete ${app.name || app.id} for good`}
                        onClick={() => setRemoving({ kept: app })}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  ))}
                </section>
              )}

              {problems.length > 0 && (
                <section className="flex flex-col gap-1.5">
                  <h3 className={HEADING}>Could not be read</h3>
                  {problems.map((p) => (
                    <p key={`${p.path}:${p.reason}`} className="rounded-md border border-destructive/30 px-3 py-2 text-xs">
                      <span className="font-mono">{p.path}</span>
                      <br />
                      <span className="text-muted-foreground">{p.reason}</span>
                    </p>
                  ))}
                </section>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
    </>
  );
}
