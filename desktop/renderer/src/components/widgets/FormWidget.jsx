import { useCallback, useEffect, useRef, useState } from "react";
import { ClipboardPen, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RecordForm, missingFields } from "@/components/data/RecordForm";
import { discardForm, getForm, mendChoices, rowsChanged, saveForm, undoChange } from "@/lib/apps";

/**
 * A row the agent filled in, waiting for a person to save it.
 *
 * The agent cannot write a row: its tool stores this form and stops. So
 * the card is not a receipt. Save is the act, and what it saves is what
 * the form holds when pressed, edits included. The card asks the server
 * what the form's state is rather than trusting what it was drawn with:
 * it may have been saved from another window, and a second Save must not
 * add the same person twice (the server refuses it, too).
 *
 * The fields are the app's as it is now, not as it was when the form was
 * filled in. When the app is changed while the card is on screen, the card
 * asks for its form again, and what it held for a field it no longer draws
 * is dropped: left in, it would be posted with every Save and refused each
 * time, for a field nobody can see to clear. A choice of an option the app
 * no longer has is dropped the same way, and so is the way to undo a save
 * made before the change.
 *
 *   enio:flow-outcome  this card → thread: the reply to append
 *   enio:app-rows      this card → an open app window: look again
 *   enio:app-changed   whoever changed the app → this card: ask again
 */
export function FormWidget({ id, app, home = null, appName, singular, recordId = null, title = null, sessionId = null, ...first }) {
  const [form, setForm] = useState({ status: "pending", fields: [], values: {}, titles: {}, changed: [], ...first });
  const [values, setValues] = useState(first.values ?? {});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [undo, setUndo] = useState(null);
  // The fields last drawn, to tell one that has gone from one never shown
  // (a hidden field's value rides along untouched, and must go on doing so).
  const drawn = useRef((first.fields ?? []).map((f) => f.id));

  /** The form as the agent now gives it, made the card's. */
  const take = useCallback((f) => {
    const now = new Set((f.fields ?? []).map((x) => x.id));
    const gone = drawn.current.filter((field) => !now.has(field));
    drawn.current = [...now];
    setForm(f);
    // Only a form that is no longer waiting replaces what is on screen: a
    // waiting one may already hold the person's edits. Those are kept, for
    // every field that is still there, and a choice only while it is still
    // one of its field's options: one that is gone goes back to what the
    // form was filled in with, or to nothing.
    setValues((held) => (f.status !== "pending" ? f.values : mendChoices(f.fields, gone.length > 0 ? Object.fromEntries(Object.entries(held).filter(([key]) => !gone.includes(key))) : held, f.values)));
  }, []);

  // Only the newest asking is heard: an answer that arrives after a later
  // one, or after the card has gone, is for a form that is no longer shown.
  const asked = useRef(0);
  const read = useCallback(() => {
    const mine = ++asked.current;
    return getForm(app, id).then(({ form: f, status }) => {
      if (mine !== asked.current) return;
      if (f) take(f);
      // No form is not a form to draw: the card keeps what it has. But one
      // that is no longer waiting (its thing left the app, and the form was
      // put away) must stop offering Save.
      else if (status && status !== "pending") setForm((was) => ({ ...was, status }));
    });
  }, [app, id, take]);

  useEffect(() => {
    const ask = () =>
      read().catch(() => {
        /* The card keeps what it was drawn with; a press will say why. */
      });
    ask();
    // The app this form is saved through, or the one its row lives in,
    // was changed: the fields here may no longer be its fields.
    const onDefinition = (e) => {
      const changed = e.detail?.app;
      // Undo would put the row back as the app had it before the change,
      // which the agent now refuses: the button goes with the app it was
      // saved under.
      setUndo((u) => (u && (!changed || u.app === changed) ? null : u));
      if (!changed || changed === app || changed === home) ask();
    };
    window.addEventListener("enio:app-changed", onDefinition);
    return () => {
      asked.current += 1;
      window.removeEventListener("enio:app-changed", onDefinition);
    };
  }, [app, home, read]);

  const settle = useCallback(
    (data) => {
      if (data.form) {
        drawn.current = (data.form.fields ?? []).map((f) => f.id);
        setForm(data.form);
        setValues(data.form.values);
      }
      setUndo(data.undo ?? null);
      // Said for the app the row lives in. A person filled in from
      // Follow-ups is a row of Contacts, and a Contacts window listens for
      // Contacts; Follow-ups hears it too, through what it uses.
      rowsChanged(home ?? app);
      if (data.reply && sessionId) {
        window.dispatchEvent(new CustomEvent("enio:flow-outcome", { detail: { sessionId, reply: data.reply } }));
      }
    },
    [app, home, sessionId],
  );

  const run = async (what, work) => {
    if (busy) return;
    setBusy(what);
    setError("");
    try {
      settle(await work());
    } catch (err) {
      setError(String(err?.message ?? err));
      read().catch(() => {});
    } finally {
      setBusy("");
    }
  };

  const waiting = form.status === "pending";
  // For a change, the form as the agent gave it is the row with what was
  // filled in over it, so a needed field empty there was empty in the row
  // (or was emptied on purpose by the change itself).
  const missing = missingFields(form.fields, values, recordId ? form.values : null);
  const what = recordId ? `Change to ${title ?? `this ${singular}`}` : `New ${singular}`;
  const state = { pending: "Not saved · waiting for you", saved: "Saved", discarded: "Discarded · nothing changed", undone: "Undone · back as it was" }[form.status];

  return (
    <div className="mt-2 max-w-xl rounded-lg border bg-background" data-testid="form-card">
      {/* Wraps: in a narrow thread the state goes under the title instead
          of squeezing it to nothing, and the state is the line that says
          whether this is saved. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b px-3 py-2">
        <ClipboardPen className="size-4 shrink-0 text-muted-foreground" />
        <p className="min-w-32 flex-1 truncate text-sm font-medium">{what}</p>
        <span className="text-xs text-muted-foreground">
          {appName} · {state}
        </span>
      </div>
      <div className="px-3 py-3">
        <RecordForm app={app} fields={form.fields} values={values} titles={form.titles} marked={waiting ? form.changed : []} onChange={setValues} disabled={!waiting || busy !== ""} />
      </div>
      {error && <p className="px-3 pb-2 text-xs text-destructive">{error}</p>}
      {waiting ? (
        <div className="flex flex-wrap items-center gap-2 border-t px-3 py-2">
          <Button size="sm" className="pointer-coarse:h-10 pointer-coarse:px-4" disabled={busy !== "" || missing.length > 0} onClick={() => run("save", () => saveForm(app, id, values))}>
            {busy === "save" ? "Saving…" : "Save"}
          </Button>
          <Button size="sm" variant="ghost" className="pointer-coarse:h-10 pointer-coarse:px-4" disabled={busy !== ""} onClick={() => run("discard", () => discardForm(app, id))}>
            Discard
          </Button>
          {missing.length > 0 && <span className="min-w-0 text-xs text-muted-foreground">Needed: {missing.join(", ")}</span>}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 border-t px-3 py-2">
          <Button size="sm" variant="ghost" className="pointer-coarse:h-10" onClick={() => window.dispatchEvent(new CustomEvent("enio:open-app", { detail: { app: home ?? app } }))}>
            Open {appName}
          </Button>
          {undo && form.status === "saved" && (
            <Button
              size="sm"
              variant="ghost"
              className="aria-disabled:opacity-50 pointer-coarse:h-10"
              // Off while it is asked, without `disabled`: an Undo the agent
              // refuses leaves this button up, and it keeps the keyboard.
              {...(busy !== "" ? { "aria-disabled": true } : {})}
              onClick={async () => {
                if (busy !== "") return;
                setBusy("undo");
                try {
                  await undoChange(undo.app, undo.seq, undo.version);
                  setUndo(null);
                  setError("");
                  setForm((f) => ({ ...f, status: "undone" }));
                  rowsChanged(home ?? app);
                } catch (err) {
                  setError(String(err?.message ?? err));
                } finally {
                  setBusy("");
                }
              }}
            >
              <Undo2 className="mr-1 size-3.5" /> Undo
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
