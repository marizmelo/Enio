import { AppDoes } from "@/components/AppDoes";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, MessageSquare, Pencil, Plus, Search, Trash2, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RecordView } from "@/components/data/RecordView";
import { RecordForm, missingFields } from "@/components/data/RecordForm";
import { RecordDetail } from "@/components/data/RecordDetail";
import { AppIcon } from "@/components/AppIcon";
import { paneProps } from "@/components/AppTabs";
import { cn } from "@/lib/utils";
import { useBoxBelow } from "@/lib/narrow";
import { CHAT_KEY_LABEL } from "@/lib/app-chat";
import { createRecord, deleteRecord, getApp, getRecord, mendChoices, undoChange, updateRecord, viewRows } from "@/lib/apps";
import { pageFields } from "@/lib/app-layout";

/**
 * One of the person's own apps, entered: its views down the side, the rows
 * of the one chosen in the middle, and the row that is open (or the form
 * for a new one) beside them. The conversation stays in its column to the
 * right, and while this is open every message there is this app's.
 *
 * Nothing here is drawn from a layout the app wrote. An app declares its
 * collections and its views; the table, the form and the detail are the
 * same three components for every app, generated from those. That is what
 * lets an app be a folder with no code in it.
 *
 * What a person may do is arrange it: which fields a view shows as
 * columns and in what order, whether it is a table, a list, cards or a
 * board, what a narrow list says under a row's name, and the order of a
 * row's page. That is done from the Apps list (Arrange
 * on the app's row, AppArrange.jsx) and not here; this page only draws by
 * it (`app.layout`, src/apps/layout.ts) and is told when it moved.
 *
 * Every write is a press in this window: the agent's tools only ever fill
 * a form in. After one, the newest change can be taken back, until the app
 * itself is changed: the row was written for the app as it then was.
 *
 * The app itself can be changed while this is open (a field added or
 * removed, a view gone). Then the definition is asked for again and what is
 * on screen is fitted to it in place: the view that is chosen stays unless
 * it is gone, the open row is read again, and a form being filled in keeps
 * what was typed for every field that is still there. It is never done by
 * mounting this again, which would lose all three.
 *
 * How much is side by side goes by the width of this box, not the window's,
 * because the box is a panel a person can drag: wide, the views are a column
 * and the open row sits beside the list; narrower, the views become a strip
 * across the top; narrower still, the open row is a sheet over the list,
 * which stays where it was behind it, dimmed and out of reach until the
 * sheet is closed (its X, a press outside it, or Escape).
 *
 * `stacked` is the window saying it has no room for the conversation beside
 * this either. That is three things for one column, and one over another
 * over a third is a stack to unwind, so the window draws tabs instead
 * (AppTabs): `showing` says which of the list and the row this is, and the
 * header is left out because the tabs already name the app and hold the way
 * out.
 *
 * The row is laid over the list by this component and not by a sheet from
 * the window's own kit: a sheet is modal and belongs to the whole window,
 * so it would cover the conversation and hold the keyboard, and the point of
 * an open row is that the next message is about it.
 *
 * The conversation beside this can be put away, and the button for it is in
 * this header and not in the conversation's column: a control that sits in
 * what it closes is gone when it is needed to open it again. `chatOpen` and
 * `chatUnread` are the window's; this only draws them.
 */
export function AppSurface({ appId, initialView = null, initialRow = null, onClose, onRowOpen, stacked = false, showing = "list", onPane, onRowTab, chatOpen = true, chatUnread = false, onToggleChat }) {
  const [app, setApp] = useState(null);
  const [error, setError] = useState("");
  const [viewId, setViewId] = useState(initialView);
  const [search, setSearch] = useState("");
  const [table, setTable] = useState(null);
  // null, or { mode: "detail" | "edit" | "new", collection, id?, row?, values }
  const [open, setOpen] = useState(null);
  // On a row's page and its form: whether the fields put out of the way
  // are shown, for the row that is open now.
  const [moreFields, setMoreFields] = useState(false);
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const openRef = useRef(null);
  openRef.current = open;
  const appRef = useRef(null);
  appRef.current = app;
  // Each reading of the rows counts one, and only the newest is heard: rows
  // asked for under a view that has since gone answer late, and with an
  // error that is about nothing on screen.
  const loads = useRef(0);
  // The error line as the last reading of the rows left it, so that a
  // definition read again can take that one back and no other.
  const loadError = useRef("");
  // The same line the classes below draw at (@2xl, 42rem). The classes do
  // the layout; this is only so what lies under the sheet can be made inert,
  // which no class can say.
  const [boxRef, boxNarrow] = useBoxBelow(672);
  const sheetRef = useRef(null);
  // What had the keyboard when the row was opened, to hand it back to.
  const cameFrom = useRef(null);
  const noteOpener = () => {
    if (!sheetRef.current?.contains(document.activeElement)) cameFrom.current = document.activeElement;
  };

  useEffect(() => {
    let live = true;
    setApp(null);
    setError("");
    getApp(appId)
      .then((a) => {
        if (!live) return;
        setApp(a);
        setViewId((v) => (a.views.some((x) => x.id === v) ? v : (a.views[0]?.id ?? null)));
      })
      .catch((err) => live && setError(String(err?.message ?? err)));
    return () => {
      live = false;
    };
  }, [appId]);

  const view = app?.views.find((v) => v.id === viewId) ?? null;
  const collection = view ? app.collections.find((c) => c.id === view.collection) : null;
  const canWrite = collection?.access === "readwrite";

  const load = useCallback(async () => {
    if (!view) return;
    const mine = ++loads.current;
    try {
      const rows = await viewRows(appId, view.id, search);
      if (mine === loads.current) setTable(rows);
    } catch (err) {
      if (mine !== loads.current) return;
      loadError.current = String(err?.message ?? err);
      setError(loadError.current);
    }
  }, [appId, view, search]);

  useEffect(() => {
    load();
  }, [load]);

  // `quiet` is a row read again because something changed under it. Only a
  // person's own press moves the window to the row: a card saved from the
  // conversation must not pull them out of it.
  const openRow = useCallback(
    async (ref, id, quiet = false) => {
      if (quiet !== true) noteOpener();
      try {
        const row = await getRecord(appId, ref, id);
        setOpen({ mode: "detail", collection: ref, id, row, values: row.values });
        setConfirming(false);
        if (quiet !== true) onPane?.("row");
      } catch (err) {
        // A row read again and found gone is not news to report: closing
        // it is the whole outcome. Said, the line stayed up under every
        // later view, since only a write here clears it.
        if (quiet !== true) setError(String(err?.message ?? err));
        setOpen(null);
        onPane?.("list");
      }
    },
    [appId, onPane],
  );
  const closeRow = useCallback(() => {
    setOpen(null);
    setConfirming(false);
    onPane?.("list");
  }, [onPane]);

  // A row a card in the thread pointed at. Once: the pointer is where the
  // window starts, and after that the person's own clicks decide.
  const pointed = useRef(false);
  useEffect(() => {
    if (pointed.current || !initialRow?.id || !app) return;
    const ref = initialRow.collection ?? collection?.id;
    if (!ref) return;
    pointed.current = true;
    openRow(ref, initialRow.id);
  }, [initialRow, app, collection, openRow]);

  // Saved from a card in the thread, or by the agent's form: look again.
  useEffect(() => {
    const onRows = (e) => {
      if (e.detail?.app && app && e.detail.app !== app.id && !app.uses.some((u) => u.module === e.detail.app)) return;
      load();
      const now = openRef.current;
      if (now?.mode === "detail") openRow(now.collection, now.id, true);
    };
    window.addEventListener("enio:app-rows", onRows);
    return () => window.removeEventListener("enio:app-rows", onRows);
  }, [app, load, openRow]);

  // The app was changed (its fields, its options, its views), here or in
  // an app this one uses. Asked for again and fitted to, never mounted
  // again: see the note at the top.
  // Through a ref, so the listener is the same one for as long as the app is
  // open: put up again each time the window handed down a new callback, it
  // would drop the answer that was on its way.
  const fit = useRef(null);
  fit.current = { openRow, closeRow };
  useEffect(() => {
    let live = true;
    let asked = 0;
    const onDefinition = async (e) => {
      const changed = e.detail?.app;
      // The way to take the last write back goes with the app it was
      // written under: what it would put back is the row as that app had
      // it, a field or an option that is gone included, and the agent
      // refuses it now. Before anything is asked, so it goes even when the
      // asking fails.
      setUndo((u) => (u && (!changed || u.app === changed) ? null : u));
      const was = appRef.current;
      if (!was || (changed && changed !== appId && !was.uses.some((u) => u.module === changed))) return;
      const mine = ++asked;
      let a;
      try {
        a = await getApp(appId);
      } catch {
        // Not answered: what is on screen stays, and a press will say why.
        return;
      }
      if (!live || mine !== asked) return;
      // Rows asked for a moment ago, under a view that may be gone, are not
      // heard (the new definition reads them again), and what such a
      // reading already said is taken back. A failed write is left up.
      loads.current += 1;
      setError((line) => (line && line === loadError.current ? "" : line));
      setApp(a);
      setViewId((v) => (a.views.some((x) => x.id === v) ? v : (a.views[0]?.id ?? null)));
      const now = openRef.current;
      if (!now) return;
      const into = a.collections.find((c) => c.id === now.collection);
      // Left open, a row of a thing the app no longer has is drawn nowhere
      // and still holds the list under it out of reach.
      if (!into) return fit.current.closeRow();
      if (now.mode === "detail") return fit.current.openRow(now.collection, now.id, true);
      // A form being filled in. What was typed stays for the fields that
      // are still there; a value under a field that is gone would be posted
      // with Save, for a field nobody can see to clear. The same for a
      // choice of an option that is gone: the box would draw empty over it.
      const fields = new Set(into.fields.map((f) => f.id));
      const fitted = (values) => Object.fromEntries(Object.entries(values ?? {}).filter(([key]) => fields.has(key)));
      setOpen((o) => (o && o.mode !== "detail" && o.collection === now.collection ? { ...o, values: mendChoices(into.fields, fitted(o.values), o.row?.values ?? null) } : o));
      if (now.mode !== "edit") return;
      // The row under the form, read again: what Cancel goes back to, and
      // what "needed" is asked against. A field the form did not have
      // before (one put back, with the values rows kept for it) starts
      // from what the row holds, as every field did when Edit was pressed.
      const had = new Set((was.collections.find((c) => c.id === now.collection)?.fields ?? []).map((f) => f.id));
      try {
        const row = await getRecord(appId, now.collection, now.id);
        const arrived = Object.fromEntries(Object.entries(row.values ?? {}).filter(([key]) => fields.has(key) && !had.has(key)));
        if (live) setOpen((o) => (o && o.mode === "edit" && o.id === now.id ? { ...o, row, values: { ...arrived, ...o.values } } : o));
      } catch {
        // Gone or unread: Save will say so.
      }
    };
    window.addEventListener("enio:app-changed", onDefinition);
    return () => {
      live = false;
      window.removeEventListener("enio:app-changed", onDefinition);
    };
  }, [appId]);

  // What is open rides with the next message, so "change her role" means
  // the row on screen.
  useEffect(() => {
    onRowOpen?.(open?.id && open.mode !== "new" ? { collection: open.collection, id: open.id } : null);
  }, [open?.id, open?.mode, open?.collection, onRowOpen]);
  useEffect(() => () => onRowOpen?.(null), [onRowOpen]);

  // The open row's name, for whoever draws it as a tab.
  const rowLabel = !open
    ? null
    : open.mode === "new"
      ? `New ${app?.collections.find((c) => c.id === open.collection)?.singular ?? "row"}`
      : (open.row?.title ?? "");
  useEffect(() => {
    onRowTab?.(rowLabel);
  }, [rowLabel, onRowTab]);
  useEffect(() => () => onRowTab?.(null), [onRowTab]);

  // The row as a sheet over the list: under it the list can be seen and not
  // reached, by pointer, keyboard or screen reader.
  const sheetUp = !stacked && boxNarrow && Boolean(open);
  // The row with the box to itself, as a sheet or as the tab in front. It
  // takes the keyboard with it, because focus left on what is now inert or
  // hidden is focus nowhere, and Escape would have nothing to be pressed on.
  // Again when a control inside it goes away under the finger (Edit, Save,
  // Cancel, Keep), which drops focus to the page the same way. Never from
  // the conversation: only from nowhere, or from somewhere in this app.
  const rowInFront = Boolean(open) && (stacked ? showing === "row" : boxNarrow);
  const openKey = open ? (open.mode === "new" ? "new" : open.id) : null;
  useEffect(() => setMoreFields(false), [openKey]);
  const openMode = open?.mode ?? null;
  useEffect(() => {
    const sheet = sheetRef.current;
    if (!rowInFront || !sheet) return;
    const at = document.activeElement;
    if (sheet.contains(at)) return;
    if (!at || at === document.body || sheet.closest("[data-testid=app-surface]")?.contains(at)) sheet.focus({ preventScroll: true });
  }, [rowInFront, openKey, openMode, confirming]);
  // And gives it back when it closes, if nothing else took it meanwhile.
  const isOpen = Boolean(open);
  useEffect(() => {
    if (isOpen) return;
    const back = cameFrom.current;
    cameFrom.current = null;
    const at = document.activeElement;
    if (back?.isConnected && back !== document.body && (!at || at === document.body)) back.focus({ preventScroll: true });
  }, [isOpen]);

  const act = async (work) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(String(err?.message ?? err));
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    act(async () => {
      const done =
        open.mode === "new"
          ? await createRecord(appId, open.collection, open.values)
          : await updateRecord(appId, open.collection, open.id, open.values);
      setUndo(done.undo ? { ...done.undo, said: open.mode === "new" ? `Added ${done.row.title}.` : `Saved ${done.row.title}.` } : null);
      setOpen({ mode: "detail", collection: open.collection, id: done.row.id, row: done.row, values: done.row.values });
      await load();
    });

  const remove = () =>
    act(async () => {
      const done = await deleteRecord(appId, open.collection, open.id);
      setUndo(done.undo ? { ...done.undo, said: `Deleted ${open.row.title}.` } : null);
      closeRow();
      await load();
    });

  const takeBack = () =>
    act(async () => {
      await undoChange(undo.app, undo.seq, undo.version);
      setUndo(null);
      closeRow();
      await load();
    });

  // Arranged from the Apps list while this is open: the layout is read
  // again and the view drawn by it. Only the layout is taken, so a row
  // that is open, or a form being filled in, is left exactly as it is.
  const loadNow = useRef(load);
  loadNow.current = load;
  useEffect(() => {
    let live = true;
    const onArranged = async (e) => {
      if (e.detail?.app !== appId) return;
      try {
        const a = await getApp(appId);
        if (!live) return;
        setApp((was) => (was ? { ...was, layout: a.layout } : was));
        loadNow.current();
      } catch {
        // Not read: the page stays as it was drawn, and the next time it
        // is opened it is drawn by what was kept.
      }
    };
    window.addEventListener("enio:app-arranged", onArranged);
    return () => {
      live = false;
      window.removeEventListener("enio:app-arranged", onArranged);
    };
  }, [appId]);

  if (error && !app) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-sm">
        <p className="text-destructive">{error}</p>
        <Button size="sm" variant="outline" onClick={onClose}>
          Back to the conversation
        </Button>
      </div>
    );
  }
  if (!app) return <div className="p-6 text-sm text-muted-foreground">Opening…</div>;

  const openCollection = open ? app.collections.find((c) => c.id === open.collection) : null;
  const openWritable = openCollection?.access === "readwrite";
  // For a row that exists, what is needed is asked against the row as it
  // is stored: a field made needed after the row was written, and empty in
  // it, does not stop anything else about the row being changed.
  const missing = open && open.mode !== "detail" && openCollection ? missingFields(openCollection.fields, open.values, open.mode === "edit" ? (open.row?.values ?? {}) : null) : [];

  const startNew = () => {
    noteOpener();
    setOpen({ mode: "new", collection: collection.id, values: {} });
    onPane?.("row");
  };
  // Whether the open row has the box to itself. Told so by the window
  // (stacked), or left to the box's own width.
  const rowAlone = stacked ? showing === "row" : false;
  const coveredByRow = stacked ? Boolean(open) && rowAlone : false;
  // A sheet being filled in is not thrown away by a stray press outside it.
  const dismissSheet = () => {
    if (open?.mode === "detail") closeRow();
  };

  const layout = app.layout ?? null;
  // The page of the row that is open, as the person ordered it: what the
  // detail and the form both draw from.
  const openPage = openCollection ? (layout?.pages?.[openCollection.id] ?? null) : null;
  const formFields = openCollection ? pageFields(openCollection.fields, openPage) : { shown: [], tucked: [] };

  return (
    <div ref={boxRef} className="@container flex h-full min-h-0 flex-col" data-testid="app-surface">
      {!stacked && (
        <header className="flex shrink-0 items-center gap-3 border-b px-4 py-2.5">
          <Button size="sm" variant="ghost" className="-ml-2 gap-1.5" onClick={onClose} title="Leave the app" aria-label="Leave the app">
            <ArrowLeft className="size-4" />
          </Button>
          <AppIcon name={app.icon} className="size-5 shrink-0" />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-semibold">{app.name}</h2>
            {app.description && <p className="truncate text-xs text-muted-foreground @max-lg:hidden">{app.description}</p>}
          </div>
          {canWrite && collection && (
            <Button size="sm" className="shrink-0 gap-1" onClick={startNew} title={`New ${collection.singular}`}>
              <Plus className="size-3.5" />
              <span className="@max-md:hidden">New {collection.singular}</span>
            </Button>
          )}
          {onToggleChat && (
            <Button
              id="app-chat-toggle"
              data-testid="app-chat-toggle"
              size="sm"
              variant={chatOpen ? "secondary" : "ghost"}
              className="relative -mr-2 shrink-0 gap-1.5"
              onClick={onToggleChat}
              aria-pressed={chatOpen}
              aria-label={chatOpen ? "Hide the chat" : chatUnread ? "Show the chat, new reply" : "Show the chat"}
              title={`${chatOpen ? "Hide the chat" : chatUnread ? "Show the chat: there is a new reply" : "Show the chat"} (${CHAT_KEY_LABEL})`}
            >
              <MessageSquare className="size-4" />
              <span className="@max-lg:hidden">Chat</span>
              {chatUnread && !chatOpen && (
                <span className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-primary ring-2 ring-background" data-testid="app-chat-unread" aria-hidden="true" />
              )}
            </Button>
          )}
        </header>
      )}

      {/* Above the box the row is laid over: what was just done, and the way
          to take it back, must not end up under the row it was done to. */}
      {undo && (
        <div className="flex shrink-0 items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-xs">
          <span className="min-w-0 flex-1 truncate">{undo.said}</span>
          {/* Off while it is asked, without `disabled`: that takes the
              keyboard from the button, and an Undo the agent refuses leaves
              this bar up with the keyboard nowhere. `act` does nothing while
              another press is being answered. */}
          <Button size="sm" variant="ghost" className="h-6 gap-1 px-2 text-xs aria-disabled:opacity-50 pointer-coarse:h-10 pointer-coarse:px-4" onClick={takeBack} {...(busy ? { "aria-disabled": true } : {})}>
            <Undo2 className="size-3" /> Undo
          </Button>
          <button
            className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:text-foreground pointer-coarse:size-10"
            onClick={() => setUndo(null)}
            title="Dismiss"
            aria-label="Dismiss"
          >
            <X className="size-3" />
          </button>
        </div>
      )}
      {error && <p className="shrink-0 border-b px-3 py-1.5 text-xs text-destructive">{error}</p>}

      {app.automation && <AppDoes app={app} onApp={setApp} />}

      {/* relative: what the row is laid over, the views strip included.
          Not there for an app that keeps nothing: it has no view to draw. */}
      <div className={cn(app.views.length === 0 && app.automation ? "hidden" : "relative flex min-h-0 flex-1 flex-col", !stacked && "@3xl:flex-row")}>
        {app.views.length > 1 && (
          <nav
            className={cn(
              "flex shrink-0 gap-1 overflow-x-auto border-b px-2 py-1.5",
              !stacked && "@3xl:w-44 @3xl:flex-col @3xl:gap-0.5 @3xl:overflow-x-visible @3xl:overflow-y-auto @3xl:border-b-0 @3xl:border-r @3xl:p-2",
              stacked && coveredByRow && "hidden",
            )}
            aria-label="Views"
            inert={sheetUp}
          >
            {app.views.map((v) => (
              <button
                key={v.id}
                title={v.description ?? v.label}
                onClick={() => {
                  setViewId(v.id);
                  closeRow();
                  setSearch("");
                }}
                className={cn(
                  "shrink-0 whitespace-nowrap rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-muted pointer-coarse:min-h-10 pointer-coarse:px-3",
                  v.id === viewId && "bg-muted font-medium",
                )}
              >
                {v.label}
              </button>
            ))}
          </nav>
        )}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1">
            <section
              className={cn("flex min-w-0 flex-1 flex-col", stacked && coveredByRow && "hidden")}
              data-testid="app-list"
              inert={sheetUp}
              {...paneProps("list", stacked)}
            >
              <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
                <Search className="size-3.5 shrink-0 text-muted-foreground" />
                <input
                  type="search"
                  enterKeyHint="search"
                  autoComplete="off"
                  aria-label={`Search ${view?.label ?? ""}`}
                  // 16px under a finger: a phone zooms the whole page in on
                  // a field whose text is smaller, and does not zoom back.
                  className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground pointer-coarse:text-base [&::-webkit-search-cancel-button]:hidden"
                  placeholder={`Search ${view?.label ?? ""}`}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                {table && collection && (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {table.total} {table.total === 1 ? collection.singular : collection.plural}
                  </span>
                )}
                {stacked && canWrite && collection && (
                  <Button size="icon" className="size-7 shrink-0 pointer-coarse:size-10" onClick={startNew} title={`New ${collection.singular}`} aria-label={`New ${collection.singular}`}>
                    <Plus className="size-3.5" />
                  </Button>
                )}
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                {table && (
                  // As the person picked for this view: a table, a list,
                  // cards or a board. Picked in the Apps list, drawn here.
                  <RecordView
                    table={table}
                    selectedId={open?.id ?? null}
                    onSelect={(row) => openRow(table.collection, row.id)}
                    empty={search ? "Nothing matches." : view?.description ? `Nothing here. ${view.description}` : "Nothing here yet."}
                  />
                )}
              </div>
            </section>

            {open && openCollection && !stacked && (
              // What dims the list under the sheet, and the press outside
              // that closes it. Not there from @2xl up, where the row is a
              // column and nothing is under it.
              <div className="absolute inset-0 z-10 animate-fade-in bg-black/40 motion-reduce:animate-none @2xl:hidden" data-testid="app-row-scrim" aria-hidden="true"
                // Not the second press of a double-click on the row that
                // opened this: it lands here, on what has just appeared
                // under the pointer, and would close the row again.
                onClick={(e) => e.detail < 2 && dismissSheet()}
              />
            )}
            {open && openCollection && (
              <aside
                ref={sheetRef}
                tabIndex={-1}
                className={cn(
                  "flex min-w-0 shrink-0 flex-col bg-background outline-none",
                  stacked
                    ? cn("w-full", !rowAlone && "hidden")
                    : // Narrow: a sheet from the right, over the list and the
                      // views, the whole box when the box is a phone's width.
                      // From @2xl up: a column beside the list.
                      "absolute inset-y-0 right-0 z-20 w-full max-w-md animate-slide-in border-l shadow-xl motion-reduce:animate-none @2xl:static @2xl:z-auto @2xl:w-80 @2xl:max-w-none @2xl:animate-none @2xl:shadow-none",
                )}
                data-testid="app-row"
                aria-label={rowLabel ?? undefined}
                onKeyDown={(e) => {
                  // Escape leaves a row being read. One being filled in is
                  // left by Cancel, which says what happens to the typing.
                  if (e.key === "Escape" && open.mode === "detail" && !confirming) closeRow();
                }}
                {...paneProps("row", stacked)}
              >
                <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
                  <p className="min-w-0 flex-1 truncate text-sm font-medium">{rowLabel}</p>
                  {open.mode === "detail" && openWritable && (
                    <>
                      <Button size="icon" variant="ghost" className="size-7 pointer-coarse:size-10" title="Edit" aria-label="Edit" onClick={() => setOpen({ ...open, mode: "edit", values: open.row.values })}>
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button size="icon" variant="ghost" className="size-7 pointer-coarse:size-10" title="Delete" aria-label="Delete" onClick={() => setConfirming(true)}>
                        <Trash2 className="size-3.5" />
                      </Button>
                    </>
                  )}
                  <Button size="icon" variant="ghost" className="size-7 pointer-coarse:size-10" title="Close" aria-label="Close" onClick={closeRow}>
                    <X className="size-3.5" />
                  </Button>
                </div>
                {confirming && open.mode === "detail" && (
                  <div className="flex shrink-0 items-center gap-2 border-b bg-destructive/5 px-3 py-2 text-xs">
                    <span className="min-w-0 flex-1">Delete {open.row.title}?</span>
                    <Button size="sm" variant="destructive" className="h-6 px-2 text-xs pointer-coarse:h-10 pointer-coarse:px-4" disabled={busy} onClick={remove}>
                      Delete
                    </Button>
                    <Button size="sm" variant="ghost" className="h-6 px-2 text-xs pointer-coarse:h-10 pointer-coarse:px-4" onClick={() => setConfirming(false)}>
                      Keep
                    </Button>
                  </div>
                )}
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
                  {open.mode === "detail" ? (
                    <RecordDetail row={open.row} onOpenRelated={openRow} page={openPage} />
                  ) : (
                    <>
                      <RecordForm
                        app={appId}
                        // In the person's order. What they put out of the
                        // way is under a line of its own, and its values
                        // are in the form whether it is drawn or not.
                        fields={moreFields ? [...formFields.shown, ...formFields.tucked] : formFields.shown}
                        values={open.values}
                        titles={open.row?.titles ?? {}}
                        disabled={busy}
                        onChange={(values) => setOpen({ ...open, values })}
                      />
                      {formFields.tucked.length > 0 && (
                        <button
                          type="button"
                          className="mt-3 rounded text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline pointer-coarse:min-h-10"
                          aria-expanded={moreFields}
                          data-testid="form-more"
                          onClick={() => setMoreFields((v) => !v)}
                        >
                          {moreFields ? "Show fewer" : `${formFields.tucked.length} more ${formFields.tucked.length === 1 ? "field" : "fields"}`}
                        </button>
                      )}
                    </>
                  )}
                </div>
                {open.mode !== "detail" && (
                  <div className="flex shrink-0 flex-wrap items-center gap-2 border-t px-3 py-2">
                    <Button size="sm" className="pointer-coarse:h-10 pointer-coarse:px-4" disabled={busy || missing.length > 0} onClick={save}>
                      {busy ? "Saving…" : "Save"}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="pointer-coarse:h-10 pointer-coarse:px-4"
                      disabled={busy}
                      onClick={() => (open.mode === "new" ? closeRow() : setOpen({ ...open, mode: "detail", values: open.row.values }))}
                    >
                      Cancel
                    </Button>
                    {missing.length > 0 && <span className="min-w-0 truncate text-xs text-muted-foreground">Needed: {missing.join(", ")}</span>}
                  </div>
                )}
              </aside>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
