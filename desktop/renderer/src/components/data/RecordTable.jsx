import { useRef, useState } from "react";
import { GripVertical } from "lucide-react";
import { cn } from "@/lib/utils";
import { rowPress, ROW_PRESSED } from "@/lib/row-press";

const blank = <span className="text-muted-foreground/50">—</span>;

/**
 * Rows of a collection as a table: the one way a list of records is drawn,
 * in a reply's card and in an app's own window alike. The cells arrive as
 * text the agent already worked out (a reference by name, a day with its
 * weekday), so nothing here formats a value or compares a date.
 *
 * In a box too narrow for columns the same rows are drawn one under the
 * other, each with its name and then what it holds, said with the column's
 * label. It goes by the width of its own box, not the window's: the same
 * table sits in a card in the conversation, beside an open row, and in a
 * panel a person can drag, and each of those is narrow at a different
 * window size. Scrolling five columns sideways in 300 pixels is the
 * alternative, and it hides the column a person came for.
 *
 * `under` is what that list says under a row's name, when a person picked
 * it (lib/app-layout.js); with none given it is every column after the
 * first, as it always was.
 *
 * `onMoveColumn(from, to)` is there while the person is arranging the
 * view: the headings can then be dragged onto one another. It is one of
 * two ways to do the same thing (the other is the arrows in the panel
 * beside this), because a drag is something a keyboard and a finger on
 * glass cannot do here. The headings are still drawn over no rows, so a
 * view can be arranged before it holds anything.
 *
 * `list` draws the rows one under the other at any width: a person picked
 * a list for this view (RecordView.jsx), where otherwise it is only what a
 * table becomes in a narrow box. The same lines either way, so the list a
 * person picked and the one a narrow window gives are one drawing.
 */
export function RecordTable({ columns = [], rows = [], selectedId = null, onSelect, dense = false, empty = "Nothing here yet.", under = null, onMoveColumn = null, list = false }) {
  // Which heading is being dragged, and which one it is over.
  const from = useRef(-1);
  const [over, setOver] = useState(-1);
  if (rows.length === 0 && (list || !onMoveColumn)) return <p className="px-3 py-6 text-center text-sm text-muted-foreground">{empty}</p>;
  const [lead, ...rest] = columns;
  const said = under ?? rest;
  const heading = (i) =>
    onMoveColumn
      ? {
          draggable: true,
          onDragStart: (e) => {
            from.current = i;
            e.dataTransfer.effectAllowed = "move";
            // Firefox starts no drag with nothing set.
            e.dataTransfer.setData("text/plain", columns[i].id);
          },
          onDragOver: (e) => {
            if (from.current === -1) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (over !== i) setOver(i);
          },
          onDrop: (e) => {
            e.preventDefault();
            const was = from.current;
            from.current = -1;
            setOver(-1);
            if (was !== -1 && was !== i) onMoveColumn(was, i);
          },
          onDragEnd: () => {
            from.current = -1;
            setOver(-1);
          },
        }
      : {};
  const rowClass = (row) => cn("border-b last:border-b-0", onSelect && ROW_PRESSED, selectedId === row.id && "bg-muted");
  const opens = (row) => rowPress(row, { onSelect, selectedId });
  return (
    <div className="@container">
      {!list && (
        <div className="overflow-x-auto @max-md:hidden">
          <table className={cn("w-full border-collapse text-left", dense ? "text-xs" : "text-sm")} data-testid="record-table">
            <thead>
              <tr className="border-b text-[11px] uppercase tracking-wide text-muted-foreground">
                {columns.map((c, i) => (
                  <th
                    key={c.id}
                    {...heading(i)}
                    className={cn(
                      "whitespace-nowrap font-medium",
                      dense ? "px-2 py-1.5" : "px-3 py-2",
                      onMoveColumn && "cursor-grab select-none active:cursor-grabbing",
                      // Where it would land, said on the side it lands on.
                      over === i && from.current !== i && (from.current > i ? "shadow-[inset_2px_0_0_0_var(--color-primary)]" : "shadow-[inset_-2px_0_0_0_var(--color-primary)]"),
                    )}
                    data-testid={onMoveColumn ? "column-heading" : undefined}
                  >
                    {onMoveColumn && <GripVertical className="-ml-1 mr-0.5 inline size-3 align-[-1px] text-muted-foreground/60" aria-hidden="true" />}
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} {...opens(row)} className={rowClass(row)}>
                  {columns.map((c, i) => (
                    <td key={c.id} className={cn("max-w-64 truncate align-top", dense ? "px-2 py-1.5" : "px-3 py-2", i === 0 && "font-medium")}>
                      {row.cells?.[c.id] || blank}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">{empty}</p>}
      <ul className={cn(!list && "@md:hidden", dense ? "text-xs" : "text-sm")} data-testid="record-list">
        {rows.map((row) => {
          const held = said.filter((c) => c.id !== lead?.id && row.cells?.[c.id]);
          return (
            <li key={row.id} {...opens(row)} className={cn(rowClass(row), dense ? "px-2 py-1.5" : "px-3 py-2.5 pointer-coarse:py-3")}>
              <p className="truncate font-medium">{(lead && row.cells?.[lead.id]) || blank}</p>
              {held.length > 0 && (
                <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                  {held.map((c) => (
                    <span key={c.id} className="min-w-0 max-w-full truncate">
                      <span className="text-muted-foreground/60">{c.label}</span> <span className="text-foreground/80">{row.cells[c.id]}</span>
                    </span>
                  ))}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
