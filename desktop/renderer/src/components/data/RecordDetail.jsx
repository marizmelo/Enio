import { RecordTable } from "@/components/data/RecordTable";

/**
 * One row in full: every field that holds something, and the rows
 * elsewhere in the app that point at it (a person's conversations, under
 * the person). Read-only; editing is the form.
 */
export function RecordDetail({ row, onOpenRelated }) {
  if (!row) return null;
  return (
    <div className="flex flex-col gap-4" data-testid="record-detail">
      <dl className="grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-4 gap-y-2 text-sm">
        {row.fields.map((f) => (
          <div key={f.id} className="contents">
            <dt className="text-xs leading-5 text-muted-foreground">{f.label}</dt>
            <dd className="min-w-0 whitespace-pre-wrap break-words">{f.value}</dd>
          </div>
        ))}
      </dl>
      {(row.related ?? []).map((group) => (
        <section key={`${group.collection}:${group.field}`}>
          <h4 className="mb-1 text-xs font-medium text-muted-foreground">
            {group.label} · {group.rows.length}
          </h4>
          <div className="rounded-md border">
            <RecordTable dense columns={group.columns} rows={group.rows} onSelect={onOpenRelated ? (r) => onOpenRelated(group.collection, r.id) : undefined} />
          </div>
        </section>
      ))}
    </div>
  );
}
