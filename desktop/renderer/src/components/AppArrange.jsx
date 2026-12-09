import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { RecordTable } from "@/components/data/RecordTable";
import { RecordView } from "@/components/data/RecordView";
import { RecordDetail } from "@/components/data/RecordDetail";
import { ArrangePanel } from "@/components/data/ArrangePanel";
import { appArranged, getApp, getRecord, saveLayout, viewRows } from "@/lib/apps";
import { isArranged, listColumns, moved, withView, withoutView } from "@/lib/app-layout";

// How many rows a preview draws. Enough to see what a column holds; the
// app's own page is where the rest are.
const SHOWN = 5;

const Preview = ({ title, said, className, box, children }) => (
  <section className={cn("flex min-w-0 flex-col gap-1.5", className)}>
    <h4 className="text-xs font-medium">{title}</h4>
    {said && <p className="text-xs text-muted-foreground">{said}</p>}
    <div className={cn("overflow-hidden rounded-lg border", box)}>{children}</div>
  </section>
);

/**
 * Arranging an app's window, from the Apps list: for each of its views,
 * whether it is drawn as a table, a list, cards or a board, which fields
 * are columns and in what order, what a narrow list says under a row's
 * name, and how the page of a row is laid out.
 *
 * It is here and not on the app's own page. It was first a button beside
 * the app's search, with the panel where an open row is, and the owner
 * moved it: an app's page is for the app's rows, and what changes how the
 * app looks belongs with the other things that do (Change, Undo, Delete).
 * So it brings its own look at the rows: the view drawn from the app's
 * real rows with headings that can be dragged, the same rows as a narrow
 * list, and the page of the first of them. Each is the component the app
 * itself draws with, so what is seen here is what the app will show.
 *
 * Every change is drawn at once and kept behind it, and nothing is
 * reviewed: it changes no row and nothing a model reads
 * (src/apps/layout.ts). An app open behind this is told after each one is
 * kept, so it is already arranged when this closes.
 */
export function AppArrange({ appId, onDone }) {
  const [app, setApp] = useState(null);
  const [viewId, setViewId] = useState(null);
  const [table, setTable] = useState(null);
  // The first row of the view in full, for the look at a row's page.
  const [sample, setSample] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    setApp(null);
    setTable(null);
    setError("");
    getApp(appId)
      .then((a) => {
        if (!live) return;
        setApp(a);
        setViewId(a.views[0]?.id ?? null);
      })
      .catch((err) => live && setError(String(err?.message ?? err)));
    return () => {
      live = false;
    };
  }, [appId]);

  const view = app?.views.find((v) => v.id === viewId) ?? null;
  const collection = view ? (app.collections.find((c) => c.id === view.collection) ?? null) : null;
  const layout = app?.layout ?? null;

  // Only the newest reading is heard: a view picked while another was
  // being read must not be drawn over by the one that answers late.
  const loads = useRef(0);
  const load = useCallback(async () => {
    if (!viewId) return;
    const mine = ++loads.current;
    try {
      const rows = await viewRows(appId, viewId, "");
      if (mine === loads.current) setTable(rows);
    } catch (err) {
      if (mine === loads.current) setError(String(err?.message ?? err));
    }
  }, [appId, viewId]);
  useEffect(() => {
    setTable(null);
    load();
  }, [load]);

  const firstId = table?.rows?.[0]?.id ?? null;
  const firstIn = table?.collection ?? null;
  useEffect(() => {
    let live = true;
    setSample(null);
    if (!firstId || !firstIn) return;
    getRecord(appId, firstIn, firstId)
      .then((row) => live && setSample(row))
      // Not read: the page is still ordered in the list beside it.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [appId, firstIn, firstId]);

  // An arrangement is drawn at once and kept behind it. Each one sent is
  // the whole layout, so only the newest matters: while one is being kept
  // the next waits, and the one after that takes its place. A drag across
  // five columns is then two requests and not five, and an answer for an
  // older arrangement can never land on top of a newer one.
  const keeping = useRef({ busy: false, next: null, redraw: false });
  const keep = async () => {
    const k = keeping.current;
    if (k.busy) return;
    k.busy = true;
    try {
      while (k.next) {
        const sending = k.next;
        k.next = null;
        const kept = await saveLayout(appId, sending);
        // Nothing newer waiting: what the agent kept is what there is. It
        // differs from what was sent only where the app has changed.
        if (!k.next) setApp((a) => (a ? { ...a, layout: kept } : a));
      }
      setError("");
    } catch (err) {
      // Not kept: this goes back to what the agent has.
      k.next = null;
      k.redraw = true;
      setError(`The arrangement was not kept. ${String(err?.message ?? err)}`);
      try {
        const a = await getApp(appId);
        setApp((was) => (was ? { ...was, layout: a.layout } : was));
      } catch {
        // Not answered either: the line above says what happened.
      }
    } finally {
      k.busy = false;
      // Said whether or not this is still on screen: the last drag before
      // Done is kept after the page has gone.
      appArranged(appId);
      if (k.redraw) {
        k.redraw = false;
        await load();
      }
    }
  };
  const arrange = (next, redraw) => {
    setApp((a) => (a ? { ...a, layout: next } : a));
    // The view as it will be, from the cells already here: a column moved
    // or taken out, or another kind picked, is drawn before the agent
    // answers. A column added has no cells yet and shows empty for the
    // moment the reading takes. A board is the one thing that waits for
    // that reading: which column a row goes under is the cell of the field
    // it is grouped by, and the rows here may not hold it, so drawn at once
    // every row would be under "none" for a moment.
    if (redraw && view) {
      const mine = next.views?.[view.id];
      setTable((t) => {
        if (!t) return t;
        const known = new Map([...(t.choices ?? []), ...t.columns].map((c) => [c.id, c]));
        const drawn = { ...t };
        if (mine?.columns) {
          drawn.columns = mine.columns.map((id) => known.get(id)).filter(Boolean);
          drawn.list = mine.list ?? null;
        }
        if (mine?.as !== "board") {
          drawn.as = mine?.as ?? "table";
          drawn.board = null;
        }
        return drawn;
      });
    }
    keeping.current.next = next;
    keeping.current.redraw = keeping.current.redraw || Boolean(redraw);
    keep();
  };

  if (!app) return <p className="py-6 text-sm text-muted-foreground">{error || "Reading the app…"}</p>;
  if (app.views.length === 0)
    return (
      <p className="py-6 text-sm text-muted-foreground" data-testid="arrange-nothing">
        {app.name} has no views, so there is nothing to arrange.
      </p>
    );

  const rows = table?.rows ?? [];
  const asTable = (table?.as ?? "table") === "table";
  const some = rows.slice(0, SHOWN);
  const more = (table?.total ?? rows.length) - some.length;

  return (
    // Goes by its own width, as everything in an app's window does: it is
    // in a dialog, and a dialog is narrow in a window that is not.
    <div className="@container/arrange flex min-h-0 flex-1 flex-col gap-3" data-testid="app-arrange">
      {app.views.length > 1 && (
        <div className="flex shrink-0 flex-wrap gap-1" role="tablist" aria-label="Which view">
          {app.views.map((v) => (
            <Button
              key={v.id}
              size="sm"
              variant={v.id === viewId ? "secondary" : "ghost"}
              className="h-7 px-2.5 text-xs pointer-coarse:h-10 pointer-coarse:px-4"
              role="tab"
              aria-selected={v.id === viewId}
              onClick={() => setViewId(v.id)}
              data-testid={`arrange-view-${v.id}`}
            >
              {v.label}
            </Button>
          ))}
        </div>
      )}
      {error && (
        <p className="shrink-0 text-sm text-destructive" role="alert">
          {error}
        </p>
      )}

      {/* Wide, the looks are beside the controls and each scrolls by
          itself, so a column moved at the bottom of the list is seen at
          the top of the table. Narrow, one column: the controls and then
          the looks, under them. */}
      <div className="-mr-2 flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto pr-2 @3xl/arrange:flex-row @3xl/arrange:overflow-visible">
        <div className="shrink-0 @3xl/arrange:-mr-2 @3xl/arrange:w-80 @3xl/arrange:overflow-y-auto @3xl/arrange:pr-2">
          {view && collection && table ? (
            <ArrangePanel
              // A view picked is a panel begun again: nothing of the last
              // one's keyboard or scroll belongs to it.
              key={view.id}
              view={view}
              collection={collection}
              table={table}
              layout={layout}
              arranged={isArranged(layout, view.id, collection.id)}
              onLayout={arrange}
              onReset={() => arrange(withoutView(layout, view.id, collection.id), true)}
            />
          ) : (
            <p className="text-sm text-muted-foreground">Reading the view…</p>
          )}
        </div>

        {view && collection && table && (
          <div className="@container/looks flex min-w-0 flex-1 flex-col gap-5 @3xl/arrange:overflow-y-auto @3xl/arrange:pr-1" data-testid="arrange-looks">
            <Preview
              title={view.label}
              said={[
                rows.length === 0 ? `No ${collection.singular} yet.` : more > 0 ? `The first ${some.length} of ${table.total ?? rows.length}.` : "",
                // Only a table has headings.
                asTable ? (rows.length === 0 ? "The headings are still yours to order." : "Drag a heading to move its column.") : "",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              <RecordView
                table={table}
                rows={some}
                onMoveColumn={(a, b) => arrange(withView(layout, view.id, { columns: moved(table.columns.map((c) => c.id), a, b) }), true)}
                empty={`No ${collection.singular} yet.`}
              />
            </Preview>

            {/* Where the look above is already a list (no room for a
                table), a second one under it would be the same thing. And
                it is a table's: a list, cards and a board are what they
                are at any width. */}
            {rows.length > 0 && asTable && (
              // The box is what is narrow: the table goes by the width of
              // its own box, so in one this wide it draws itself as a list.
              <Preview title="In a narrow list" said="The same rows where there is no room for a table." className="@max-md/looks:hidden" box="max-w-xs">
                <RecordTable columns={table.columns} rows={some.slice(0, 3)} under={listColumns(table)} />
              </Preview>
            )}

            <Preview title={`One ${collection.singular}'s page`} said={sample ? `${sample.title}, as it opens.` : rows.length === 0 ? "Shown here once there is one." : null}>
              {sample ? (
                <div className="p-3">
                  <RecordDetail row={{ ...sample, related: [] }} page={layout?.pages?.[collection.id] ?? null} />
                </div>
              ) : (
                <p className="px-3 py-4 text-xs text-muted-foreground">{rows.length === 0 ? "Nothing to show yet." : "Reading…"}</p>
              )}
            </Preview>
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2 border-t pt-3">
        <Button size="sm" className="pointer-coarse:h-10 pointer-coarse:px-4" onClick={onDone} data-testid="arrange-done">
          Done
        </Button>
        <span className="min-w-0 truncate text-xs text-muted-foreground">Kept as you go.</span>
      </div>
    </div>
  );
}
