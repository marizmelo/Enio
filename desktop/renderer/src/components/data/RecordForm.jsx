import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { collectionRows } from "@/lib/apps";

// Under a finger the text is 16px and the field is tall enough to hit: a
// phone zooms the page in on a field with smaller text and leaves it there.
const INPUT =
  "w-full min-w-0 rounded-md border bg-background px-2 py-1.5 text-sm outline-none focus:ring-1 focus:ring-ring disabled:opacity-60 pointer-coarse:min-h-10 pointer-coarse:text-base";

/** A reference is chosen from the rows it can point at, by name. Loaded
 *  when the form is drawn; the value held is the row's id. */
function ReferenceInput({ app, field, value, titles, onChange, disabled }) {
  const [options, setOptions] = useState(null);
  useEffect(() => {
    let live = true;
    collectionRows(app, field.collection)
      .then((t) => live && setOptions(t.rows.map((r) => ({ id: r.id, title: r.title }))))
      .catch(() => live && setOptions([]));
    return () => {
      live = false;
    };
  }, [app, field.collection]);
  // The row already chosen is offered even before the list arrives, so a
  // form drawn with a value never shows as empty.
  const known = options ?? (value && titles?.[value] ? [{ id: value, title: titles[value] }] : []);
  return (
    <select className={INPUT} value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">—</option>
      {known.map((o) => (
        <option key={o.id} value={o.id}>
          {o.title}
        </option>
      ))}
    </select>
  );
}

function FieldInput({ app, field, value, titles, onChange, disabled }) {
  const text = value ?? "";
  switch (field.type) {
    case "longText":
      // Said again for a finger, or INPUT's own touch height replaces it.
      return <textarea className={cn(INPUT, "min-h-20 resize-y pointer-coarse:min-h-20")} value={text} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
    case "number":
      return <input type="number" className={INPUT} value={text} disabled={disabled} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))} />;
    case "boolean":
      return <input type="checkbox" className="size-4 pointer-coarse:size-5" checked={Boolean(value)} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />;
    case "date":
      return <input type="date" className={INPUT} value={String(text).slice(0, 10)} disabled={disabled} onChange={(e) => onChange(e.target.value || null)} />;
    case "datetime":
      return (
        <input
          type="datetime-local"
          className={INPUT}
          value={String(text).replace(" ", "T").slice(0, 16)}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value ? e.target.value.replace("T", " ") : null)}
        />
      );
    case "select":
      return (
        <select className={INPUT} value={text} disabled={disabled} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">—</option>
          {(field.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      );
    case "multiSelect": {
      const chosen = Array.isArray(value) ? value : [];
      return (
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {(field.options ?? []).map((o) => (
            <label key={o.value} className="flex items-center gap-1.5 text-sm pointer-coarse:min-h-10">
              <input
                type="checkbox"
                className="size-3.5 pointer-coarse:size-5"
                disabled={disabled}
                checked={chosen.includes(o.value)}
                onChange={(e) => onChange(e.target.checked ? [...chosen, o.value] : chosen.filter((v) => v !== o.value))}
              />
              {o.label}
            </label>
          ))}
        </div>
      );
    }
    case "reference":
      return field.many ? (
        <input className={INPUT} value={Array.isArray(value) ? value.map((id) => titles?.[id] ?? id).join(", ") : ""} disabled />
      ) : (
        <ReferenceInput app={app} field={field} value={value} titles={titles} onChange={onChange} disabled={disabled} />
      );
    default:
      return (
        <input
          type={field.type === "email" ? "email" : field.type === "url" ? "url" : field.type === "phone" ? "tel" : "text"}
          // A name is not a sentence to correct, and an address is not a word.
          autoCapitalize={field.type === "text" ? "words" : "none"}
          autoCorrect="off"
          spellCheck={false}
          className={INPUT}
          value={text}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
      );
  }
}

/**
 * The form of a collection, generated from its fields: the one way a row
 * is filled in, in a reply's card and in an app's own window. It holds no
 * state of its own; whoever draws it holds the values and does the saving.
 * `marked` are the fields somebody else filled in (the agent), drawn so
 * the eye goes to them before Save is pressed.
 */
export function RecordForm({ app, fields = [], values = {}, titles = {}, marked = [], onChange, disabled = false }) {
  const shown = fields.filter((f) => !f.showWhen || f.showWhen.in.includes(values[f.showWhen.field]));
  return (
    <div className="flex flex-col gap-3" data-testid="record-form">
      {shown.map((field) => {
        // Several boxes are a group with a caption, not one labelled
        // control: a label around them all names only the first box, and
        // puts each option's own label inside another.
        const many = field.type === "multiSelect";
        const Wrap = many ? "div" : "label";
        const caption = `field-${field.id}-caption`;
        return (
        <Wrap
          key={field.id}
          className={cn("flex gap-1.5", field.type === "boolean" ? "flex-row items-center" : "flex-col")}
          {...(many ? { role: "group", "aria-labelledby": caption } : {})}
        >
          <span id={many ? caption : undefined} className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {field.label}
            {field.required && <span className="text-destructive">*</span>}
            {/* The window follows the system's appearance with no class on
                the page, so dark: (which waits for one) never applies. */}
            {marked.includes(field.id) && (
              <span className="rounded bg-amber-500/15 px-1 text-[10px] text-amber-700 [@media(prefers-color-scheme:dark)]:text-amber-400">filled in</span>
            )}
          </span>
          <FieldInput
            app={app}
            field={field}
            value={values[field.id]}
            titles={titles}
            disabled={disabled}
            onChange={(next) => onChange?.({ ...values, [field.id]: next })}
          />
        </Wrap>
        );
      })}
    </div>
  );
}

const empty = (value) => value === undefined || value === null || value === "";

/**
 * What a form holds that is needed and not there: what keeps Save off.
 *
 * `stored` is the row as it was before this form, given when the form is a
 * change to a row and left out for a new one. A field can be made needed
 * after rows exist, and the agent asks that of new rows only: a row that
 * never had one keeps saving. So a needed field that was already empty in
 * the stored row does not hold Save off here either, or nothing else about
 * that row could be changed until a value was made up for it. One that had
 * a value and was emptied in the form still does.
 */
export const missingFields = (fields, values, stored = null) =>
  fields.filter((f) => f.required && empty(values[f.id]) && !(stored && empty(stored[f.id]))).map((f) => f.label);
