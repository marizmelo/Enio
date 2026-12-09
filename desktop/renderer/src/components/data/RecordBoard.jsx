import { cn } from "@/lib/utils";
import { rowPress, ROW_PRESSED } from "@/lib/row-press";

const blank = <span className="text-muted-foreground/50">—</span>;

/**
 * Rows of a view as a board: a column for each option of one choice
 * field, and each row a card under the option it holds. `groups` is
 * worked out by lib/app-layout.js (`groupRows`): the options in the app's
 * order, an empty one still a column, and a last one for the rows that
 * hold none.
 *
 * A card is the row's name and, under it, what a line of a narrow list
 * says (`under`): a board's column is about as wide as that list, and the
 * person already picked what fits there.
 *
 * The columns scroll sideways inside this box where it is wide, which is
 * what a board is. In a box too narrow for two of them they lie one under
 * the other, each under its heading: a column 256 wide in a box 300 wide
 * is a board with one column in sight and no sign of the rest.
 *
 * A card opens its row. It cannot be dragged to another column: that
 * would write the row, and every write of a row here is a form a person
 * saves. Changing the choice is the row's own form.
 */
export function RecordBoard({ columns = [], groups = [], under = [], selectedId = null, onSelect, groupedBy = "" }) {
  const lead = columns[0] ?? null;
  return (
    <div className="@container">
      <div className="flex gap-3 overflow-x-auto p-2 text-sm @max-md:flex-col @max-md:overflow-visible" data-testid="record-board" role="group" aria-label={groupedBy ? `By ${groupedBy}` : undefined}>
        {groups.map((group) => (
          <section key={`${group.none ? "none" : "is"}:${group.label}`} className="flex w-64 shrink-0 flex-col gap-2 rounded-lg bg-muted/40 p-2 @max-md:w-auto" data-testid="board-column" aria-label={`${group.label}, ${group.rows.length}`}>
            <h4 className={cn("flex items-baseline gap-2 px-1 text-xs font-medium", group.none && "text-muted-foreground")}>
              <span className="min-w-0 truncate">{group.label}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{group.rows.length}</span>
            </h4>
            {group.rows.length > 0 && (
              <ul className="flex flex-col gap-1.5">
                {group.rows.map((row) => {
                  const held = under.filter((c) => c.id !== lead?.id && row.cells?.[c.id]);
                  return (
                    <li
                      key={row.id}
                      {...rowPress(row, { onSelect, selectedId })}
                      className={cn("min-w-0 rounded-md border bg-card px-2.5 py-2 pointer-coarse:py-3", onSelect && ROW_PRESSED, selectedId === row.id && "bg-muted")}
                    >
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
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
