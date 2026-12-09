import { useRef, useState } from "react";
import { ArrowDown, ArrowUp, Eye, EyeOff, GripVertical, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { LAYOUT_CAPS, VIEW_KINDS, moved, pageFields, withPage, withView } from "@/lib/app-layout";

// What each kind is called on its button, and said under the buttons once
// it is picked. Keyed by the closed list; a kind with no line here would
// be a button with no name, so the panel draws only the ones it has.
const KINDS = {
  table: { label: "Table", said: "A column for each field." },
  list: { label: "List", said: "One under the other, each with a few fields under its name." },
  cards: { label: "Cards", said: "A card each, side by side where there is room." },
  board: { label: "Board", said: "A column for each choice of one field, each with its cards." },
};

/**
 * A list a person puts in order: each line can be dragged onto another, and
 * has an arrow up and an arrow down. The arrows are not a second thought.
 * A drag here is the browser's own, which a keyboard cannot start and a
 * finger on glass does not start either, so every move a drag makes an
 * arrow makes too. `end` is whatever else a line holds (a way to take it
 * out, a way to hide it).
 */
function Sortable({ items, onMove, end, label }) {
  const from = useRef(-1);
  const [over, setOver] = useState(-1);
  // The arrow that was pressed is gone from under the finger when its line
  // moves to an end of the list. The keyboard goes with the line.
  const list = useRef(null);
  const step = (i, to) => {
    onMove(i, to);
    requestAnimationFrame(() => {
      const line = list.current?.children[to];
      const arrow = line?.querySelector(`[data-arrow="${to < i ? "up" : "down"}"]:not([disabled])`) ?? line?.querySelector("[data-arrow]:not([disabled])");
      arrow?.focus({ preventScroll: true });
    });
  };
  return (
    <ul ref={list} className="flex flex-col" aria-label={label}>
      {items.map((item, i) => (
        <li
          key={item.id}
          draggable
          data-testid="arrange-line"
          onDragStart={(e) => {
            from.current = i;
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", item.id);
          }}
          onDragOver={(e) => {
            if (from.current === -1) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (over !== i) setOver(i);
          }}
          onDrop={(e) => {
            e.preventDefault();
            const was = from.current;
            from.current = -1;
            setOver(-1);
            if (was !== -1 && was !== i) onMove(was, i);
          }}
          onDragEnd={() => {
            from.current = -1;
            setOver(-1);
          }}
          className={cn(
            "flex items-center gap-1 rounded-md py-0.5 pl-1 pr-0.5 text-sm hover:bg-muted/60",
            over === i && from.current !== i && (from.current > i ? "shadow-[inset_0_2px_0_0_var(--color-primary)]" : "shadow-[inset_0_-2px_0_0_var(--color-primary)]"),
          )}
        >
          <GripVertical className="size-3.5 shrink-0 cursor-grab text-muted-foreground/60 active:cursor-grabbing" aria-hidden="true" />
          <span className={cn("min-w-0 flex-1 truncate", item.faded && "text-muted-foreground line-through decoration-muted-foreground/40")}>{item.label}</span>
          {item.note && <span className="shrink-0 text-[11px] text-muted-foreground">{item.note}</span>}
          <Button size="icon" variant="ghost" className="size-6 shrink-0 pointer-coarse:size-10" data-arrow="up" disabled={i === 0} onClick={() => step(i, i - 1)} title={`Move ${item.label} up`} aria-label={`Move ${item.label} up`}>
            <ArrowUp className="size-3" />
          </Button>
          <Button size="icon" variant="ghost" className="size-6 shrink-0 pointer-coarse:size-10" data-arrow="down" disabled={i === items.length - 1} onClick={() => step(i, i + 1)} title={`Move ${item.label} down`} aria-label={`Move ${item.label} down`}>
            <ArrowDown className="size-3" />
          </Button>
          {end?.(item, i)}
        </li>
      ))}
    </ul>
  );
}

const Part = ({ title, said, children }) => (
  <section className="flex flex-col gap-1.5">
    <h4 className="text-xs font-medium">{title}</h4>
    <p className="text-xs text-muted-foreground">{said}</p>
    {children}
  </section>
);

/**
 * The controls for arranging one view of an app: what it is drawn as (a
 * table, a list, cards, a board), which fields are its columns and in
 * what order, what a narrow list says under a row's name, and how the
 * page of one of its rows is laid out. AppArrange.jsx draws
 * it beside the app's own rows, and every change is kept and drawn at
 * once.
 *
 * It arranges the window and nothing else. No row is touched and the app
 * is not changed, so there is nothing to review and nothing to approve,
 * and what Enio reads when it answers from this view is as it was
 * (src/apps/layout.ts). That is said on the panel, because a column taken
 * out of sight here is still something a question can be answered from.
 *
 * The kind is the window's too. The app declares every view a table and
 * that is what a model is shown; picking Board here writes nothing to the
 * app. A board needs a choice field to be grouped by, so where what the
 * view lists has none the button is off and says why, in words on the
 * panel: a title is read by a pointer and by nobody else.
 *
 * `table` is the view as drawn now (its columns; `choices`: everything
 * it could show; `as`, and `groups`: the choice fields a board could go
 * by). `fields` are the fields of what the view lists.
 * `onLayout(next, redraw)` is handed the whole next layout; `redraw` says
 * the table has to be read again, which the page of a row never needs.
 */
export function ArrangePanel({ view, collection, table, layout, onLayout, onReset, arranged }) {
  const columns = table?.columns ?? [];
  const choices = table?.choices ?? [];
  const mine = layout?.views?.[view.id] ?? {};
  const shownIds = new Set(columns.map((c) => c.id));
  const spare = choices.filter((c) => !shownIds.has(c.id));
  const full = columns.length >= LAYOUT_CAPS.columns;
  // A column taken out, or added, takes the button that was pressed with
  // it. The keyboard is then nowhere, so the panel takes it.
  const root = useRef(null);
  const hold = () =>
    requestAnimationFrame(() => {
      if (root.current && !root.current.contains(document.activeElement)) root.current.focus({ preventScroll: true });
    });
  const setColumns = (ids) => {
    onLayout(withView(layout, view.id, { columns: ids }), true);
    hold();
  };

  // What the view is drawn as. Read from the layout and not from the
  // table: the table is what the agent last answered, and a board waits
  // for that answer, so by the table the button pressed would not be the
  // one shown pressed.
  const groups = table?.groups ?? [];
  const kind = VIEW_KINDS.includes(mine.as) ? mine.as : "table";
  const by = groups.find((g) => g.id === mine.by) ?? groups[0] ?? null;
  const setKind = (next, field = by) => {
    if (next === "board" && !field) return;
    // A table is no key at all, and only a board has a field it goes by.
    onLayout(withView(layout, view.id, { as: next === "table" ? undefined : next, by: next === "board" ? field.id : undefined }), true);
  };

  // Under the name in a narrow list. With nothing picked it is every
  // column after the first, so that is what the ticks start from.
  const lead = columns[0]?.id ?? null;
  const listed = mine.list ?? columns.slice(1).map((c) => c.id);
  const listable = choices.filter((c) => c.id !== lead);
  const listFull = listed.length >= LAYOUT_CAPS.list;
  // The same ticks under three names: what a table says of a row where it
  // has no room, what a list says of one always, what a board's card says.
  const under =
    kind === "cards"
      ? null
      : kind === "list"
        ? { title: "Under each name", said: `What each ${collection.singular} says under its name. Up to ${LAYOUT_CAPS.list}.` }
        : kind === "board"
          ? { title: "On each card", said: `What a card says under the ${collection.singular}'s name. Up to ${LAYOUT_CAPS.list}.` }
          : { title: "In a narrow list", said: `Where there is no room for a table, each ${collection.singular} is its first column and, under it, what is ticked here. Up to ${LAYOUT_CAPS.list}.` };
  const toggleListed = (id) => onLayout(withView(layout, view.id, { list: listed.includes(id) ? listed.filter((x) => x !== id) : [...listed, id] }), true);

  const page = layout?.pages?.[collection.id] ?? null;
  const { shown, tucked } = pageFields(collection.fields, page);
  const onPage = [...shown, ...tucked];
  const hidden = new Set(tucked.map((f) => f.id));
  const setPage = (order, hide) => onLayout(withPage(layout, collection.id, { order, hidden: hide }), false);
  const order = onPage.map((f) => f.id);

  return (
    <div ref={root} tabIndex={-1} className="flex flex-col gap-5 outline-none" data-testid="arrange-panel">
      <p className="rounded-md bg-muted/50 px-2.5 py-2 text-xs text-muted-foreground">
        This arranges the window. No {collection.singular} is changed, and what Enio reads when it answers from this view stays as it was.
      </p>

      <Part title="Shown as" said={KINDS[kind].said}>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Shown as">
          {VIEW_KINDS.filter((k) => KINDS[k]).map((k) => {
            const off = k === "board" && groups.length === 0;
            return (
              <Button
                key={k}
                size="sm"
                variant={k === kind ? "secondary" : "outline"}
                className="h-7 px-2.5 text-xs aria-disabled:opacity-50 pointer-coarse:h-10 pointer-coarse:px-4"
                aria-pressed={k === kind}
                // Off without `disabled`, so it is still a stop for Tab
                // and the line under the buttons is what it is described by.
                {...(off ? { "aria-disabled": true, "aria-describedby": "arrange-no-board" } : {})}
                onClick={() => !off && setKind(k)}
                data-testid={`arrange-as-${k}`}
              >
                {KINDS[k].label}
              </Button>
            );
          })}
        </div>
        {groups.length === 0 && (
          <p id="arrange-no-board" className="text-xs text-muted-foreground" data-testid="arrange-no-board">
            A board has a column for each choice of one field, and {collection.plural} have no choice field.
          </p>
        )}
        {kind === "board" && by && (
          <div className="mt-1 flex flex-wrap items-center gap-1 text-xs" role="group" aria-label="Grouped by">
            <span className="mr-1 text-muted-foreground">Grouped by</span>
            {groups.length === 1 ? (
              <span className="font-medium">{by.label}</span>
            ) : (
              groups.map((g) => (
                <Button
                  key={g.id}
                  size="sm"
                  variant={g.id === by.id ? "secondary" : "outline"}
                  className="h-6 px-2 text-xs pointer-coarse:h-10 pointer-coarse:px-3"
                  aria-pressed={g.id === by.id}
                  onClick={() => setKind("board", g)}
                  data-testid={`arrange-by-${g.id}`}
                >
                  {g.label}
                </Button>
              ))
            )}
          </div>
        )}
      </Part>

      <Part
        title="Columns"
        said={
          kind === "table"
            ? `What the table shows, left to right. Drag a line, or a heading in the table, or use the arrows. Up to ${LAYOUT_CAPS.columns}.`
            : kind === "cards"
              ? `What each card says, top to bottom. The first is its name. Up to ${LAYOUT_CAPS.columns}.`
              : // A list and a board say the name and what is ticked below;
                // the other columns are the table's, kept for when it is one.
                `The first is each ${collection.singular}'s name. The rest are what this view shows as a table.`
        }
      >
        <Sortable
          label="Columns"
          items={columns.map((c) => ({ id: c.id, label: c.label }))}
          onMove={(a, b) => setColumns(moved(columns.map((c) => c.id), a, b))}
          end={(item) => (
            <Button
              size="icon"
              variant="ghost"
              className="size-6 shrink-0 pointer-coarse:size-10"
              // The last column stays: a table of nothing is not a view.
              disabled={columns.length <= 1}
              onClick={() => setColumns(columns.map((c) => c.id).filter((id) => id !== item.id))}
              title={columns.length <= 1 ? "A view keeps at least one column" : `Take ${item.label} out of the table`}
              aria-label={`Take ${item.label} out of the table`}
            >
              <X className="size-3" />
            </Button>
          )}
        />
        {spare.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1" role="group" aria-label="Add a column">
            {spare.map((c) => (
              <Button
                key={c.id}
                size="sm"
                variant="outline"
                className="h-6 gap-1 px-2 text-xs pointer-coarse:h-10 pointer-coarse:px-3"
                disabled={full}
                onClick={() => setColumns([...columns.map((x) => x.id), c.id])}
                title={full ? `A view shows up to ${LAYOUT_CAPS.columns} columns` : `Add ${c.label} as a column`}
                data-testid="arrange-add"
              >
                <Plus className="size-3" />
                {c.label}
              </Button>
            ))}
          </div>
        )}
      </Part>

      {/* Cards say every column, so there is nothing to pick for them. */}
      {under && (
        <Part title={under.title} said={under.said}>
          <div className="flex flex-col" role="group" aria-label={under.title}>
            {listable.map((c) => {
              const on = listed.includes(c.id);
              return (
                <label key={c.id} className={cn("flex items-center gap-2 rounded-md px-1 py-1 text-sm hover:bg-muted/60 pointer-coarse:min-h-10", !on && listFull && "opacity-50")}>
                  <input type="checkbox" className="size-3.5 accent-primary" checked={on} disabled={!on && listFull} onChange={() => toggleListed(c.id)} />
                  <span className="min-w-0 truncate">{c.label}</span>
                </label>
              );
            })}
          </div>
        </Part>
      )}

      <Part title={`One ${collection.singular}'s page`} said={`The order of the fields when one is open, here and on its form. A field put out of the way is still there, under "more fields".`}>
        <Sortable
          label={`One ${collection.singular}'s page`}
          items={onPage.map((f) => ({ id: f.id, label: f.label, faded: hidden.has(f.id), note: f.required ? "needed" : null, required: f.required }))}
          onMove={(a, b) => setPage(moved(order, a, b), [...hidden])}
          end={(item) => {
            const out = hidden.has(item.id);
            return (
              <Button
                size="icon"
                variant="ghost"
                className="size-6 shrink-0 pointer-coarse:size-10"
                // A needed field stays in sight: a form cannot be saved
                // without it, and one that asked for a field it did not
                // show could not be finished.
                disabled={item.required}
                aria-pressed={out}
                onClick={() => setPage(order, out ? [...hidden].filter((id) => id !== item.id) : [...hidden, item.id])}
                title={item.required ? `${item.label} is needed to save, so it stays on the page` : out ? `Show ${item.label} on the page` : `Put ${item.label} out of the way`}
                aria-label={item.required ? `${item.label} stays on the page` : out ? `Show ${item.label} on the page` : `Put ${item.label} out of the way`}
                data-testid="arrange-eye"
              >
                {out ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
              </Button>
            );
          }}
        />
      </Part>

      <div>
        {/* Off without `disabled`: pressed, it has nothing left to reset,
            and a button switched off under the finger drops the keyboard. */}
        <Button
          size="sm"
          variant="outline"
          className="aria-disabled:opacity-50 pointer-coarse:h-10 pointer-coarse:px-4"
          {...(arranged ? {} : { "aria-disabled": true })}
          onClick={() => arranged && onReset()}
          // A page is of the thing and not of the view, so every view that
          // lists the same thing shares it. Reset takes back what this
          // panel shows, and the title says that the page is part of it.
          title={`This view's kind, columns and list, and one ${collection.singular}'s page, back to how the app comes`}
          data-testid="arrange-reset"
        >
          Reset to how the app comes
        </Button>
      </div>
    </div>
  );
}
