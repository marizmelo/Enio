import { RecordTable } from "@/components/data/RecordTable";
import { RecordCards } from "@/components/data/RecordCards";
import { RecordBoard } from "@/components/data/RecordBoard";
import { groupRows, listColumns } from "@/lib/app-layout";

/**
 * A view of an app, drawn as the person picked: a table, a list, cards or
 * a board (Apps → Arrange; `table.as`, src/apps/layout.ts). The one place
 * that reads the kind, so the app's own page and the look at it beside
 * the Arrange controls cannot draw the same view two ways.
 *
 * The rows, their order and their columns are the same under every kind;
 * only the drawing differs. A kind this does not know is a table: that is
 * what the view is declared as, and an agent newer than this window may
 * know a kind this window was not built with.
 *
 * `rows` is given when only some of the view's rows are to be drawn (the
 * first few, beside the controls). `onMoveColumn` is passed on to a table
 * and to nothing else: only a table has headings to drag.
 */
export function RecordView({ table, rows = null, selectedId = null, onSelect, empty = "Nothing here yet.", onMoveColumn = null }) {
  if (!table) return null;
  const drawn = rows ?? table.rows ?? [];
  const under = listColumns(table);
  if (table.as === "board" && table.board) {
    // A board over no rows is still its columns, each with nothing in it.
    // Over a search that matched nothing the line says so, under them.
    return (
      <>
        <RecordBoard columns={table.columns} groups={groupRows({ ...table, rows: drawn })} under={under} selectedId={selectedId} onSelect={onSelect} groupedBy={table.board.label} />
        {drawn.length === 0 && <p className="px-3 pb-6 text-center text-sm text-muted-foreground">{empty}</p>}
      </>
    );
  }
  if (table.as === "cards") return <RecordCards columns={table.columns} rows={drawn} selectedId={selectedId} onSelect={onSelect} empty={empty} />;
  return <RecordTable columns={table.columns} rows={drawn} under={under} list={table.as === "list"} selectedId={selectedId} onSelect={onSelect} empty={empty} onMoveColumn={table.as === "list" ? null : onMoveColumn} />;
}
