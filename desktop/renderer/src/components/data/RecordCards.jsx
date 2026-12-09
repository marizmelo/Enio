import { cn } from "@/lib/utils";
import { rowPress, ROW_PRESSED } from "@/lib/row-press";

const blank = <span className="text-muted-foreground/50">—</span>;

/**
 * Rows of a view as cards: each row a card with its first column as its
 * name and the view's other columns under it, said with their labels. Side
 * by side where the box has room and one under the other where it has
 * not, by the width of its own box (never the window's), for the reason a
 * table goes by its box: the same view sits beside an open row and in a
 * panel a person drags.
 *
 * A card says every column the view has, where a line of a narrow list
 * says a few: a card has the room, and a person who picked cards picked
 * them to read the row without opening it. A column a row holds nothing
 * under is left off that card and not drawn as a dash.
 */
export function RecordCards({ columns = [], rows = [], selectedId = null, onSelect, empty = "Nothing here yet." }) {
  if (rows.length === 0) return <p className="px-3 py-6 text-center text-sm text-muted-foreground">{empty}</p>;
  const [lead, ...rest] = columns;
  return (
    <div className="@container">
      <ul className="grid grid-cols-1 gap-2 p-2 text-sm @md:grid-cols-2 @3xl:grid-cols-3 @6xl:grid-cols-4" data-testid="record-cards">
        {rows.map((row) => {
          const held = rest.filter((c) => row.cells?.[c.id]);
          return (
            <li
              key={row.id}
              {...rowPress(row, { onSelect, selectedId })}
              className={cn("min-w-0 rounded-lg border bg-card p-3", onSelect && ROW_PRESSED, selectedId === row.id && "bg-muted")}
            >
              <p className="truncate font-medium">{(lead && row.cells?.[lead.id]) || blank}</p>
              {held.length > 0 && (
                <dl className="mt-1.5 flex flex-col gap-0.5 text-xs">
                  {held.map((c) => (
                    <div key={c.id} className="flex min-w-0 gap-2">
                      <dt className="shrink-0 text-muted-foreground/70">{c.label}</dt>
                      <dd className="min-w-0 truncate text-foreground/80">{row.cells[c.id]}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
