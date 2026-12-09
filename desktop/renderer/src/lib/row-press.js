/**
 * What makes a row of a view something that opens: the same for a line of
 * a table, a line of a list, a card and a card on a board. A row that
 * opens is reached and opened from the keyboard too; it was once a click
 * handler on a table row, which a keyboard cannot land on.
 *
 * In one place because there are four drawings of a row now, and one that
 * opened by pointer only, or did not say which row is the open one, would
 * be found by the person who cannot use the others.
 */
export function rowPress(row, { onSelect, selectedId }) {
  if (!onSelect) return {};
  return {
    tabIndex: 0,
    // Which row is the open one, said and not only shaded.
    "aria-current": selectedId === row.id ? "true" : undefined,
    onClick: () => onSelect(row),
    onKeyDown: (e) => {
      // A key pressed on something inside the row is that thing's.
      if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
      e.preventDefault();
      onSelect(row);
    },
  };
}

/** The classes that go with it: what a row that opens looks like under
 *  the pointer and the keyboard, and when it is the open one. */
export const ROW_PRESSED = "cursor-pointer outline-none hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";
