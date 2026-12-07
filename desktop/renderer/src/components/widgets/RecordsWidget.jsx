import { Table2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RecordTable } from "@/components/data/RecordTable";

/**
 * Rows from one of the person's own apps, under the reply that read them.
 *
 * The reply above is the model's reading of these rows; the table is the
 * rows themselves, drawn by the agent's harness, so a count or a date said
 * wrongly in the prose is checked by looking down. The first few rows
 * only: the button opens the app at the same view for the rest.
 */
export function RecordsWidget({ app, appName, view = null, collection = null, title, columns = [], rows = [], total = 0 }) {
  const open = (row) =>
    window.dispatchEvent(new CustomEvent("enio:open-app", { detail: { app, view, row: row ? { id: row.id, collection } : null } }));
  return (
    <div className="mt-2 max-w-3xl rounded-lg border bg-background" data-testid="records-card">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b px-3 py-2">
        <Table2 className="size-4 shrink-0 text-muted-foreground" />
        <p className="min-w-32 flex-1 truncate text-sm font-medium">{title}</p>
        <span className="text-xs text-muted-foreground">
          {appName} · {total}
        </span>
        <Button size="sm" variant="ghost" className="pointer-coarse:h-10" onClick={() => open(null)}>
          Open
        </Button>
      </div>
      <RecordTable dense columns={columns} rows={rows} onSelect={open} empty="Nothing matches." />
      {total > rows.length && (
        <p className="border-t px-3 py-1.5 text-xs text-muted-foreground">
          {rows.length} of {total} shown. Open {appName} for the rest.
        </p>
      )}
    </div>
  );
}
