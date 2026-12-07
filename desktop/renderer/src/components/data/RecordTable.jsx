import { cn } from "@/lib/utils";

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
 */
export function RecordTable({ columns = [], rows = [], selectedId = null, onSelect, dense = false, empty = "Nothing here yet." }) {
  if (rows.length === 0) return <p className="px-3 py-6 text-center text-sm text-muted-foreground">{empty}</p>;
  const [lead, ...rest] = columns;
  const rowClass = (row) =>
    cn(
      "border-b last:border-b-0",
      onSelect && "cursor-pointer outline-none hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
      selectedId === row.id && "bg-muted",
    );
  // A row that opens is reached and opened from the keyboard too. It was a
  // click handler on a table row, which a keyboard cannot land on.
  const opens = (row) =>
    onSelect
      ? {
          tabIndex: 0,
          // Which row is the open one, said and not only shaded.
          "aria-current": selectedId === row.id ? "true" : undefined,
          onClick: () => onSelect(row),
          onKeyDown: (e) => {
            if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
            e.preventDefault();
            onSelect(row);
          },
        }
      : {};
  return (
    <div className="@container">
      <div className="overflow-x-auto @max-md:hidden">
        <table className={cn("w-full border-collapse text-left", dense ? "text-xs" : "text-sm")} data-testid="record-table">
          <thead>
            <tr className="border-b text-[11px] uppercase tracking-wide text-muted-foreground">
              {columns.map((c) => (
                <th key={c.id} className={cn("whitespace-nowrap font-medium", dense ? "px-2 py-1.5" : "px-3 py-2")}>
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
      <ul className={cn("@md:hidden", dense ? "text-xs" : "text-sm")} data-testid="record-list">
        {rows.map((row) => {
          const held = rest.filter((c) => row.cells?.[c.id]);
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
