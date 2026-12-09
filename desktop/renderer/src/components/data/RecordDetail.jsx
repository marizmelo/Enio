import { useEffect, useState } from "react";
import { RecordTable } from "@/components/data/RecordTable";
import { pageFields } from "@/lib/app-layout";

/**
 * One row in full: every field that holds something, and the rows
 * elsewhere in the app that point at it (a person's conversations, under
 * the person). Read-only; editing is the form.
 *
 * `page` is how the person arranged this page (lib/app-layout.js): the
 * order of the fields, and the ones put out of the way. Those are not
 * gone: a line under the rest says how many there are and shows them, for
 * this row, until another is opened. A field that is out of the way and
 * holds nothing is not counted, as an empty field never was.
 */
export function RecordDetail({ row, onOpenRelated, page = null }) {
  const [all, setAll] = useState(false);
  const id = row?.id ?? null;
  useEffect(() => setAll(false), [id]);
  if (!row) return null;
  const { shown, tucked } = pageFields(row.fields, page);
  const fields = all ? [...shown, ...tucked] : shown;
  return (
    <div className="flex flex-col gap-4" data-testid="record-detail">
      <dl className="grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-4 gap-y-2 text-sm">
        {fields.map((f) => (
          <div key={f.id} className="contents">
            <dt className="text-xs leading-5 text-muted-foreground">{f.label}</dt>
            <dd className="min-w-0 whitespace-pre-wrap break-words">{f.value}</dd>
          </div>
        ))}
      </dl>
      {tucked.length > 0 && (
        <button
          type="button"
          className="-mt-2 self-start rounded text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline pointer-coarse:min-h-10"
          aria-expanded={all}
          data-testid="record-more"
          onClick={() => setAll((v) => !v)}
        >
          {all ? "Show fewer" : `${tucked.length} more ${tucked.length === 1 ? "field" : "fields"}`}
        </button>
      )}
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
