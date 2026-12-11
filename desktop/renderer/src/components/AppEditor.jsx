import { useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { AppIcon } from "@/components/AppIcon";
import { cn } from "@/lib/utils";
import {
  addDraft,
  appChanged,
  approveChange,
  authorRun,
  cancelAuthor,
  discardDraft,
  getApp,
  getDraft,
  listWriters,
  previewAuthor,
  previewChange,
  putBackField,
  reviseChange,
  rowsChanged,
  saveDescription,
  saveDoes,
  saveDraft,
  startAuthor,
  // Not a hook: under its own name a reader, and any rule about hooks,
  // would take the call inside a press for one.
  useAuthored as takeAuthored,
} from "@/lib/apps";
import { CLOUD_CHANGED } from "@/lib/cloud";
import { DAY_NAMES, composeSchedule, describeSchedule, parseSchedule } from "@/lib/schedule";

// The same field RecordForm draws: 16px and a target a finger can hit, or a
// phone zooms in on the field and stays there.
const INPUT =
  "w-full min-w-0 rounded-md border bg-background px-2 py-1.5 text-sm outline-none focus:ring-1 focus:ring-ring disabled:opacity-60 pointer-coarse:min-h-10 pointer-coarse:text-base";
const CHECK = "size-4 shrink-0 pointer-coarse:size-5";
const ICON_BUTTON = "size-8 shrink-0 pointer-coarse:size-10";
const SMALL_BUTTON = "h-6 px-2 text-xs pointer-coarse:h-10 pointer-coarse:px-4";
const HEADING = "text-xs font-medium uppercase tracking-wide text-muted-foreground";
const HELP = "text-xs text-muted-foreground";

const SAVE_AFTER = 500;
const STALE = "This draft was changed somewhere else; showing the newest.";
// The same thing said of changes to an app, which nobody was told is a draft.
const STALE_CHANGES = "These changes were edited somewhere else; showing the newest.";
const OVERTAKEN = "What you changed while it was being written was replaced by the draft that came back.";

/* ───────────── the local copy of the design ─────────────
 *
 * The design on screen is the server's, plus three things only this editor
 * knows about a row (a thing, a field, an option):
 *
 *   _key  what React calls it. A new row has no id until the server
 *         answers, and in a draft an id follows its label as that is typed
 *         (normalizeDesign in src/apps/design.ts), so the id cannot be the
 *         key: the input would be a new one at every save.
 *   _new  it was added here, so it takes the keyboard when it appears.
 *   _all  a thing made here that has not been given its first view yet.
 *
 * None of them is sent.
 */

let minted = 0;
const mint = () => `row${++minted}`;

const blank = (text) => !String(text ?? "").trim();
const hasOptions = (field) => field.type === "choice" || field.type === "choices";
/** What a row can be called by: something written out on one line. The
 *  server's rule (`names` in src/apps/design.ts), said here so the menu does
 *  not offer a tick box, or a paragraph, only for the server to take the
 *  choice back with a note. */
const canName = (field) => !["yes_no", "choice", "choices", "belongs_to", "long_text"].includes(field.type) && !(field.type === "person" && field.fromContacts);

// A row added and not named yet is the editor's own: there is nothing to
// keep, and nothing for an id to be named after.
const unnamedThing = (t) => !t.id && blank(t.singular) && blank(t.plural);
const unnamedField = (f) => !f.id && blank(f.label);
const unnamedOption = (o) => !o.value && blank(o.label);

function bare(row) {
  const copy = { ...row };
  delete copy._key;
  delete copy._new;
  delete copy._all;
  return copy;
}

/** What is sent: the design with the editor's own marks taken off. */
function toWire(design) {
  return {
    ...design,
    things: design.things.filter((t) => !unnamedThing(t)).map((thing) => ({
      ...bare(thing),
      fields: thing.fields.filter((f) => !unnamedField(f)).map((field) => ({
        ...bare(field),
        ...(field.options ? { options: field.options.filter((o) => !unnamedOption(o)).map(bare) } : {}),
      })),
    })),
  };
}

const squash = (text) => String(text ?? "").trim().replace(/\s+/g, " ");
/** The server trims what it keeps. Taking its text back while a person is
 *  between two words would eat the space they had just typed. */
const typed = (mine, theirs) => (mine !== undefined && squash(mine) === squash(theirs) ? mine : theirs);

function keep(mine, theirs, texts) {
  const row = { ...theirs, _key: mine?._key ?? mint() };
  for (const text of texts) row[text] = typed(mine?.[text], theirs[text]);
  return row;
}

/** The server's rows, each given the key (and the marks) of the row here it
 *  answers. The rows that were sent come back in the order they went; when
 *  the count differs the server left one out or brought one in, and they
 *  are matched by id instead. */
function rows(mine, theirs, unnamed, idKey, merge) {
  const sent = mine.filter((row) => !unnamed(row));
  if (sent.length === theirs.length) {
    let next = 0;
    return mine.map((row) => (unnamed(row) ? row : merge(row, theirs[next++])));
  }
  const known = new Map(sent.filter((row) => row[idKey]).map((row) => [row[idKey], row]));
  return [...theirs.map((row) => merge(known.get(row[idKey]) ?? null, row)), ...mine.filter(unnamed)];
}

/** The server's design made the local one. */
function adopt(mine, theirs) {
  return {
    ...theirs,
    name: typed(mine.name, theirs.name ?? ""),
    description: typed(mine.description, theirs.description ?? ""),
    example: typed(mine.example, theirs.example ?? ""),
    words: theirs.words ?? [],
    things: rows(mine.things, theirs.things ?? [], unnamedThing, "id", (thing, t) => ({
      ...keep(thing, t, ["singular", "plural"]),
      ...(thing?._all ? { _all: true } : {}),
      fields: rows(thing?.fields ?? [], t.fields ?? [], unnamedField, "id", (field, f) => ({
        ...keep(field, f, ["label"]),
        ...(hasOptions(f) ? { options: rows(field?.options ?? [], f.options ?? [], unnamedOption, "value", (o, theirOption) => keep(o, theirOption, ["label"])) } : {}),
      })),
    })),
    views: (theirs.views ?? []).map((v) => {
      const view = mine.views.find((x) => x.id === v.id);
      return view ? { ...v, label: typed(view.label, v.label ?? "") } : v;
    }),
  };
}
const NOTHING = { things: [], views: [] };

/** An offered view as a design holds it. */
function picked(offer) {
  const view = { ...offer, label: "" };
  delete view.on;
  delete view.defaultLabel;
  delete view.description;
  return view;
}

/**
 * A thing made here starts with the view that lists all of it. An app with
 * no view opens on nothing, and that is not something a person chooses by
 * leaving a tick alone. Done once per thing, when its id arrives; after
 * that the tick is theirs.
 */
function firstViews(design, offers, cap) {
  let views = design.views;
  let touched = false;
  const things = design.things.map((thing) => {
    const offer = thing._all && thing.id ? offers.find((o) => o.template === "all" && o.thing === thing.id) : null;
    if (!offer) return thing;
    touched = true;
    if (!views.some((v) => v.id === offer.id) && !(cap && views.length >= cap)) views = [...views, picked(offer)];
    const given = { ...thing };
    delete given._all;
    return given;
  });
  return touched ? { design: { ...design, things, views }, added: views !== design.views } : null;
}

/** A draft nobody put anything in. Leaving one discards it: New app pressed
 *  and thought better of should not leave "Untitled app" in the list. An
 *  icon is left out on purpose. Chosen alone it is not something put in:
 *  the list does not draw it, so a draft kept for it would be that same
 *  "Untitled app" row. `said` is what is in Describe's box as it stands,
 *  not what the draft held when it was read: a description is something
 *  put in, and one typed a moment ago is as much one. */
const untouched = (design, said) =>
  blank(design.name) && blank(design.description) && blank(design.example) && blank(said) && design.things.length === 0 && design.words.length === 0;

const capital = (text) => (text ? text[0].toUpperCase() + text.slice(1) : text);
const atMost = (n, what) => `${n} ${what} at most`;

/** Where an issue is, in the words on screen. An issue's path is the
 *  manifest's (collections.books.fields.title) or the design's, by id or
 *  by position; what it cannot place it shows as it came. */
function whereOf(path, design, manifest) {
  const parts = String(path ?? "").split(".").filter(Boolean);
  const [top, which, sub, subWhich] = parts;
  const at = (list, key) => list?.find((x) => x.id === key) ?? (/^\d+$/.test(key ?? "") ? list?.[Number(key)] : undefined);
  if (top === "collections" || top === "things") {
    const thing = at(design.things, which);
    if (!thing) return "Data for the app";
    const name = capital(thing.plural || thing.singular) || "A thing";
    const field = sub === "fields" ? at(thing.fields, subWhich) : null;
    return field?.label ? `${name}, ${field.label}` : name;
  }
  if (top === "views") {
    const view = at(manifest?.views, which);
    return view?.label ? `Views, ${view.label}` : "Views";
  }
  const sections = { name: "Name", id: "Name", icon: "Icon", description: "What it is for", example: "How you will ask", words: "How you will ask", uses: "Contacts", guide: "The app's guide", module: "The app", "(top)": "The app" };
  return sections[top] ?? (parts.length ? path : "The app");
}

/* ───────────── where the keyboard is ─────────────
 *
 * A button that is pressed and then taken off the page takes the keyboard's
 * place with it. The dialog picks that up and holds it on itself, which is
 * nowhere: Tab starts again from Back to apps, and Shift+Tab does not move.
 * So each press that removes its own button says where the keyboard goes.
 */

/** For a remove button: `[ref, go]`. Call `go` in the press, and what `ref`
 *  is on takes the keyboard once the page has been drawn without the row.
 *  Not in the press itself, where a list at its cap still has its Add
 *  button switched off. `go` is the same function at every draw, so an
 *  answer that arrives later can call the one it was given. */
function useFocusAfter() {
  const target = useRef(null);
  const [due, setDue] = useState(0);
  useEffect(() => {
    if (due) target.current?.focus();
  }, [due]);
  const go = useCallback(() => setDue((n) => n + 1), []);
  return [target, go];
}

/** For a button that opens a confirm: a ref to put on it. When the confirm
 *  goes away with the button still there (Keep), the button has the
 *  keyboard back. It does nothing before a confirm was shown, so it takes
 *  nothing from the name when the editor opens. */
function useAsker(confirming) {
  const asker = useRef(null);
  const shown = useRef(false);
  useEffect(() => {
    if (shown.current && !confirming) asker.current?.focus();
    shown.current = confirming;
  }, [confirming]);
  return asker;
}

/* ───────────── the editor ───────────── */

/**
 * An app being made by hand. The editor is also the review of what will
 * exist: everything the app will be is on this one page, and Add is the
 * only thing that makes it an app.
 *
 * A person types a design (what the app keeps, in their words) and nothing
 * else. Ids, the views' formulas, the guide and the floor of the words are
 * the agent's, worked out again on every save and shown back: the answer to
 * a save is the draft as it stands, with what stops Add (`issues`) and what
 * is only worth reading (`flags`, `notes`).
 *
 * Saving is on its own, half a second after the last change. The server's
 * answer is the truth for everything it worked out; it replaces what is
 * typed here only when nothing was typed since that save left, or an answer
 * that was slow to arrive would take a word back out from under the cursor.
 *
 * A design can also be drafted from a description (`Describe`, at the top).
 * That fills this same draft and nothing else: what comes back is taken the
 * way another window's change is, and it is still Add that makes an app.
 *
 * `ref.leave()` is for whoever holds the editor: it resolves once what was
 * typed is kept (false when it could not be), so a dialog does not close
 * over an edit on its way. `onSaved` is for the same holder: it is called
 * each time the server holds what is on screen again, which is when a
 * failure the holder was told of is over.
 *
 * The same editor changes an app that exists. The draft is then a working
 * copy of that app (`draft.locked`), saved as it is typed like any other,
 * and the app is not touched by any of it: the footer is Review changes,
 * which shows what approving would do (`ChangeReview`, below), and Approve
 * there is the one press that changes the app. `onApplied` is called when
 * it has. `startWith` is a review to open on, for a working copy that was
 * made to be reviewed and not edited (the undo of the last change). Such a
 * copy is never typed into: found again later it opens on its review, and
 * leaving that review any way but Approve discards it. `ofApp` is the
 * holder saying this is a change to an app before the draft has been read,
 * which is when a draft that is gone has to be named. `onBack` can be given
 * a sentence to show on the list it goes back to.
 */
export function AppEditor({ draftId, onDone, onBack, onSaved, onApplied, startWith = null, ofApp = false, ref }) {
  // The draft as the server last gave it, and the copy being typed into.
  const [view, setView] = useState(null);
  const [design, setDesign] = useState(null);
  const [unsaved, setUnsaved] = useState(false);
  const [adding, setAdding] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // For a working copy only. The app as it is installed: undefined until it
  // is read, null when it could not be.
  const [installed, setInstalled] = useState(undefined);
  // { preview, rev, direct?, moved?, error? }: the review on screen. `rev`
  // is the revision the preview was asked at, which is what Approve names.
  const [review, setReview] = useState(null);
  // What the page below is waiting on, when it cannot be typed into:
  // "review", "putback" or "describe".
  const [holding, setHolding] = useState("");
  const [approving, setApproving] = useState(false);
  // Fields of the installed app taken out here, since this editor opened:
  // [{ thing, field }]. Each can be put back as it was while it is here.
  const [takenOut, setTakenOut] = useState([]);
  // The thing whose Add field takes the keyboard after a Put back.
  const [toThing, setToThing] = useState(null);

  const designRef = useRef(null);
  const viewRef = useRef(null);
  const revRef = useRef(0);
  // Every change counts one; `kept` is the count the server holds.
  const edits = useRef(0);
  const kept = useRef(0);
  const timer = useRef(null);
  const sending = useRef(null);
  // Discarded or added: there is no draft left to save to.
  const gone = useRef(false);
  // Read where a save answers, so `save` is not made again (and the
  // unmount save not fired) each time the holder draws itself.
  const savedRef = useRef(onSaved);
  savedRef.current = onSaved;
  // A model is writing this draft, or has an answer waiting to be used.
  // `Describe` keeps it; leaving, discarding and adding read it.
  const authoring = useRef(false);
  // One is writing right now, as far as this window has heard. `Describe`
  // keeps this too; a change and a refused Add read it.
  const writing = useRef(false);
  // Which way a new app is being made, once the person has said: "describe"
  // or "manual". Until then it follows the draft (see `way`).
  const [mode, setMode] = useState(null);
  // What the app does by itself, as it is being typed. Undefined until it
  // is touched here: until then it is what the draft holds.
  const [typedDoes, setTypedDoes] = useState(undefined);
  const doesTimer = useRef(null);
  // The save that has not gone yet. Add reads what the app does from the
  // draft as the agent holds it, so a press inside the wait sends it first.
  const doesWaiting = useRef(null);
  // `Describe`'s own, null until it is on the page: { said, keep, hear }.
  // What is in its box, the way to have the agent hold that (it resolves
  // to why it could not, or to nothing), and the way to have the run read
  // now and not at the next second (true when it has ended).
  const described = useRef(null);
  const discardAsker = useAsker(confirming);
  const [addThingRef, toAddThing] = useFocusAfter();
  const rootRef = useRef(null);
  const holdingRef = useRef("");
  holdingRef.current = holding;
  // Back to editing leaves the review with its button gone: Review changes
  // has the keyboard again.
  const reviewAsker = useAsker(Boolean(review));
  const startRef = useRef(startWith);
  // The review and the approve as `leave` finds them: it is made once, and
  // would otherwise read the ones from the draw it was made at.
  const reviewRef = useRef(null);
  reviewRef.current = review;
  const approvingRef = useRef(false);
  approvingRef.current = approving;
  // `DescribeChange`'s own, null until it is on the page: the way to stop
  // the change it is having made.
  const stopDescribe = useRef(null);

  const put = (next) => {
    designRef.current = next;
    setDesign(next);
  };

  /** `sent` is the edit count the answer is for, or null when the draft is
   *  to be shown as it is whatever was typed (first read, or somebody else
   *  changed it). */
  const take = useCallback((draft, sent) => {
    revRef.current = draft.rev;
    viewRef.current = draft;
    setView(draft);
    // Shown as it is, whatever was typed: what it does is the draft's too.
    if (sent === null) setTypedDoes(undefined);
    const mine = designRef.current;
    if (sent === null || !mine) put(adopt(NOTHING, draft.design ?? {}));
    else if (sent === edits.current) put(adopt(mine, draft.design ?? {}));
    else return;
    const first = firstViews(designRef.current, draft.offers ?? [], draft.choices?.caps?.views);
    if (first) {
      put(first.design);
      if (first.added) edits.current += 1;
    }
  }, []);

  /** Send what was typed until the server holds all of it. One save at a
   *  time, because each names the revision the one before answered with. */
  const save = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = null;
    if (sending.current) return sending.current;
    const run = (async () => {
      let ok = true;
      while (ok && !gone.current && kept.current !== edits.current) {
        const sent = edits.current;
        try {
          take(await saveDraft(draftId, revRef.current, toWire(designRef.current)), sent);
          kept.current = sent;
          setError("");
          savedRef.current?.();
        } catch (err) {
          if (err?.body?.draft) {
            take(err.body.draft, null);
            kept.current = edits.current;
            setNotice(STALE);
            savedRef.current?.();
          } else {
            // The agent cannot tell whose it was once it is gone, and
            // says "that draft". Of changes to an app, it is said as those.
            setError(`Not saved: ${viewRef.current?.locked && err?.status === 404 ? "Those changes are no longer there." : String(err?.message ?? err)}`);
            ok = false;
          }
        }
      }
      setUnsaved(kept.current !== edits.current);
      return ok;
    })();
    // Put down first and cleared afterwards, and only while it is still the
    // one. A save with nothing to send never waits, so when the body cleared
    // this itself (in a `finally`) it did so before the line that put the
    // promise here, and the finished save stayed for good: every later save
    // was answered with it and sent nothing. An edit made while a save was
    // on its way is what calls a save with nothing to send, half a second
    // after the running one has already sent it.
    sending.current = run;
    run.finally(() => {
      if (sending.current === run) sending.current = null;
    });
    return run;
  }, [draftId, take]);

  const change = useCallback(
    (fn) => {
      if (gone.current || !designRef.current) return;
      put(fn(designRef.current));
      edits.current += 1;
      setUnsaved(true);
      // That line is the only word that what was typed was replaced, and
      // it is put up while the person is still typing: the next key wiped
      // it 29 ms after it was drawn. It goes at the next landing, or the
      // next press of Draft. The line before it is kept the same way while
      // a model writes: a save refused then is most often the answer
      // itself, which is not known until the run is next read, up to a
      // second and a dozen keys later (`onLate`, below).
      setNotice((n) => (n === OVERTAKEN || (n === STALE && writing.current) ? n : ""));
      clearTimeout(timer.current);
      // At once while a model is writing. The agent holds an answer for a
      // draft that moved since the press, and it only moves when a save
      // arrives: with the half second kept, a burst of typing was never on
      // the agent when the answer came, and the answer went over it.
      timer.current = setTimeout(save, writing.current ? 0 : SAVE_AFTER);
    },
    [save],
  );

  /** Have the server hold what is on screen before a request that names a
   *  revision. False when it could not; the save has said why. */
  const flush = useCallback(() => (kept.current !== edits.current ? save() : (sending.current ?? Promise.resolve(true))), [save]);

  /**
   * A draft that did not come back from a save: a model's design, or the
   * newest after a refusal. It is the draft now, so it is shown whatever
   * was typed, as a save refused for its revision is. Left alone, the next
   * save would send the design from before it and write over the answer.
   * Resolves true when it was newer than what is here and was taken.
   * `authored` says a model wrote it.
   */
  const land = useCallback(
    async (draft, authored = false) => {
      // A save on its way left from the revision before this one. It is
      // refused, with this same draft as its answer, and has to be heard
      // first: taken before it, the draft would be drawn twice.
      if (sending.current) await sending.current;
      if (gone.current || !draft) return false;
      if (draft.rev <= revRef.current) {
        // That refused save has already shown it, as changed somewhere
        // else. It was changed here, by the answer that was asked for.
        if (authored && draft.rev === revRef.current) setNotice((n) => (n === STALE ? OVERTAKEN : n));
        return false;
      }
      clearTimeout(timer.current);
      timer.current = null;
      const lost = kept.current !== edits.current;
      take(draft, null);
      kept.current = edits.current;
      setUnsaved(false);
      setError("");
      setNotice(lost ? (authored ? OVERTAKEN : STALE) : "");
      savedRef.current?.();
      return true;
    },
    [take],
  );

  useEffect(() => {
    let live = true;
    getDraft(draftId)
      .then(async (draft) => {
        if (!live) return;
        // An undo is reviewed, never edited: one that was left on the app
        // (the window closed with its review up) opens on that review again
        // and not on the page. Typed into, it would still be approved under
        // the undo's heading, and said afterwards to be the app as it was.
        // When the review cannot be had, the page is all there is to show.
        const preview = startRef.current ?? (draft.edits?.undo && !draft.stale ? await previewChange(draftId).catch(() => null) : null);
        if (!live) return;
        take(draft, null);
        // Once: after Back to editing it is the editor's own press that
        // asks for a review, of the working copy as it then stands.
        if (preview) setReview({ preview, rev: draft.rev, direct: true });
        startRef.current = null;
      })
      // The agent cannot tell whose it was once it is gone, and says "that
      // draft". Of changes to an app, it is said as those.
      .catch((err) => live && setError(ofApp && err?.status === 404 ? "Those changes are no longer there." : String(err?.message ?? err)));
    return () => {
      live = false;
    };
  }, [draftId, take]);

  // Which things and fields the app already has is what decides what can
  // be retyped below, and only the app as it is installed can say.
  const changes = view?.locked ? (view.edits?.app ?? "") : null;
  useEffect(() => {
    if (!changes) return undefined;
    let live = true;
    getApp(changes).then(
      (app) => live && setInstalled(app),
      () => live && setInstalled(null),
    );
    return () => {
      live = false;
    };
  }, [changes]);

  useEffect(() => {
    if (toThing) rootRef.current?.querySelector(`[data-thing="${CSS.escape(toThing.id)}"] [data-testid="editor-add-field"]`)?.focus();
  }, [toThing]);

  const leave = useCallback(async () => {
    if (gone.current || !designRef.current) return true;
    if (viewRef.current?.locked) {
      if (kept.current !== edits.current && !(await save())) return false;
      // A review that was opened without the editor (an undo) has two ways
      // out, Approve and Don't undo. Left any other way it is Don't undo:
      // kept, the copy sat on the app as changes not applied, took Undo off
      // its row, and Continue opened it to be typed into. Not under an
      // approve that is on its way, which is about to settle it.
      if (reviewRef.current?.direct && !approvingRef.current) {
        gone.current = true;
        clearTimeout(timer.current);
        await discardDraft(draftId).catch(() => {});
        return true;
      }
      // Leaving while Enio is still making a change that was described is
      // Cancel first: the request is this page's, and left running its
      // answer landed in a copy nobody was looking at, or failed and left
      // one that changes nothing on the app.
      if (holdingRef.current === "describe") stopDescribe.current?.();
      // A working copy that changes nothing is the untouched draft of
      // below: Change pressed and thought better of should not leave the
      // app saying it has changes that are not applied. Asked of the agent,
      // because only it can say what a working copy would change.
      try {
        const preview = await previewChange(draftId);
        if (preview?.nothing && !gone.current && kept.current === edits.current) {
          gone.current = true;
          clearTimeout(timer.current);
          await discardDraft(draftId).catch(() => {});
        }
      } catch {
        // Not answered: the working copy is kept, which loses nothing.
      }
      return true;
    }
    // What is in Describe's box has a write of its own, and leaving waits
    // for it as it waits for a save of what is below.
    const unkept = (await described.current?.keep()) ?? "";
    if (gone.current) return true;
    // Not while a model is writing it: an empty draft is then one that was
    // asked for, and its answer is put on it whether this window is open or
    // not.
    if (!authoring.current && untouched(designRef.current, described.current ? described.current.said() : viewRef.current?.description)) {
      gone.current = true;
      clearTimeout(timer.current);
      await discardDraft(draftId).catch(() => {});
      return true;
    }
    const ok = kept.current === edits.current ? true : await save();
    // Describe has said why, on a line of its own that goes when the text
    // is kept. It is at the top of a long page, so it is brought into view:
    // leaving refused with nothing to be seen is a button that does nothing.
    if (unkept) requestAnimationFrame(() => rootRef.current?.querySelector('[data-testid="author-unkept"]')?.scrollIntoView({ block: "nearest" }));
    return ok && !unkept;
  }, [draftId, save]);
  useImperativeHandle(ref, () => ({ leave }), [leave]);

  // Taken off the screen some other way with a change still waiting: it is
  // sent now, and the request outlives the component.
  useEffect(
    () => () => {
      if (!gone.current && kept.current !== edits.current) save();
    },
    [save],
  );

  const discard = async () => {
    gone.current = true;
    clearTimeout(timer.current);
    // Nothing is left for an answer to go on, so the model is stopped too.
    if (authoring.current) cancelAuthor(draftId).catch(() => {});
    try {
      await discardDraft(draftId);
      onBack?.();
    } catch (err) {
      gone.current = false;
      setConfirming(false);
      setError(String(err?.message ?? err));
    }
  };

  const issues = view?.issues ?? [];
  const brings = view?.brings ?? [];

  const add = async () => {
    if (adding || unsaved || issues.length > 0) return;
    setAdding(true);
    setError("");
    try {
      if (doesWaiting.current) {
        clearTimeout(doesTimer.current);
        await doesWaiting.current();
      }
      const res = await addDraft(draftId, revRef.current);
      gone.current = true;
      // The draft is an app now. A model still writing has nowhere to put
      // its answer.
      if (authoring.current) cancelAuthor(draftId).catch(() => {});
      onDone?.(res.app, res.note);
    } catch (err) {
      // Refused for its revision while a model is writing: its answer
      // landed in the second since this window last asked. That is the
      // draft now and is shown, and the run is read at once so that its own
      // line says what happened, with the keyboard on that line: a second
      // Return on Add would add a draft nobody has read. "Changed somewhere
      // else" was not true; it was changed here, by what was asked for.
      // When the run turns out not to have ended, something else moved the
      // draft, and that is said as it always was.
      if (err?.status === 409 && err.body?.draft && writing.current) {
        take(err.body.draft, null);
        if (await described.current?.hear()) return;
      }
      setError(String(err?.message ?? err));
      if (Array.isArray(err?.body?.issues)) setView((v) => ({ ...v, issues: err.body.issues }));
      // Refused for its revision or its name: the draft is not what this
      // window shows, so show what is there.
      else if (err?.status === 409) getDraft(draftId).then((draft) => take(draft, null), () => {});
    } finally {
      setAdding(false);
    }
  };

  /* ── changing an app that exists ── */

  /** The view as it now is, when the draft itself has not moved: what
   *  stops a review may have changed with the app under it. */
  const refresh = async (draft) => {
    if (!draft || gone.current || (await land(draft))) return;
    viewRef.current = draft;
    setView(draft);
  };

  const startReview = async () => {
    if (holding || approving || gone.current || (viewRef.current?.issues ?? []).length > 0) return;
    setHolding("review");
    setError("");
    try {
      // The review is of what the agent holds, so it holds what is on
      // screen first, a save on its way included. When it cannot, the save
      // has said why; and its answer may be that something now stops this.
      if (!(await flush()) || gone.current || (viewRef.current?.issues ?? []).length > 0) return;
      const rev = revRef.current;
      setReview({ preview: await previewChange(draftId), rev });
    } catch (err) {
      setError(`Not shown: ${said(err)}`);
      if (err?.status === 409) await refresh(err.body?.draft ?? (await getDraft(draftId).catch(() => null)));
    } finally {
      setHolding("");
    }
  };

  const approve = async () => {
    if (approving || !review || review.preview.nothing || (review.preview.refusals ?? []).length > 0) return;
    const { preview, rev } = review;
    setApproving(true);
    setReview((r) => r && { ...r, error: "" });
    try {
      const done = await approveChange(draftId, rev, preview.digest);
      // The working copy went with the change it was.
      gone.current = true;
      clearTimeout(timer.current);
      const id = preview.app ?? view.edits?.app;
      appChanged(id);
      rowsChanged(id);
      // A form that was put away is said so in its conversation, by the
      // agent. The thread that is open hears it here, as it hears a Save.
      for (const away of done?.putAway ?? []) {
        if (away?.session && away?.line) window.dispatchEvent(new CustomEvent("enio:flow-outcome", { detail: { sessionId: away.session, reply: away.line } }));
      }
      onApplied?.(id, { name: preview.name ?? design.name, undo: Boolean(preview.undo) });
    } catch (err) {
      const fresh = err?.body?.preview;
      if (fresh) {
        // What was read is no longer what would happen, so nothing was
        // done. This is what would happen now, to be read again. Only a
        // press answered `moved` is told something changed meanwhile: one
        // refused for what the review itself lists was read as it is.
        const moved = err.body?.error?.code === "moved";
        setReview((r) => r && { ...r, preview: fresh, moved: (r.moved ?? 0) + (moved ? 1 : 0), error: moved ? "" : `Nothing was changed: ${said(err)}` });
      } else if (err?.status === 404) {
        // The working copy is gone (dropped from somewhere else). Left up,
        // this review kept an Approve that could only say so again: it is
        // said once, on the list.
        gone.current = true;
        clearTimeout(timer.current);
        onBack?.(`Nothing was changed: ${said(err)}`);
      } else if (err?.status === 409) {
        // The working copy, or the app under it, is not the one this
        // review was of. There is nothing here to approve again.
        await refresh(err.body?.draft ?? (await getDraft(draftId).catch(() => null)));
        setReview(null);
        setError(`Nothing was changed: ${said(err)}`);
      } else {
        // A press the agent could not write is answered with a sentence
        // that says itself what became of the app: it is as it was, or it
        // could not be put back. "Nothing was changed" over that said the
        // first twice, and was not true of the second.
        const whole = err?.body?.error?.code === "failed";
        setReview((r) => r && { ...r, error: whole ? said(err) : `Nothing was changed: ${said(err)}` });
      }
    } finally {
      setApproving(false);
    }
  };

  /** The way out of a review that was opened without the editor: the
   *  working copy goes, and the app stays as it is. */
  const dropChange = async () => {
    gone.current = true;
    clearTimeout(timer.current);
    try {
      await discardDraft(draftId);
      onBack?.();
    } catch (err) {
      gone.current = false;
      setReview((r) => r && { ...r, error: said(err) });
    }
  };

  /** A field removed by an earlier change, or taken out of this working
   *  copy before this page was opened, back with the id and the kind it
   *  had. The agent does it: only it has the field as it was. */
  const putBack = async (thing, field) => {
    if (holding || gone.current) return;
    setHolding("putback");
    setError("");
    try {
      if (!(await flush()) || gone.current) return;
      await land(await putBackField(draftId, revRef.current, thing, field));
      setToThing({ id: thing });
    } catch (err) {
      setError(said(err));
      if (err?.status === 409) await refresh(err.body?.draft ?? (await getDraft(draftId).catch(() => null)));
      // Refused (a field of that name is beside it), the keyboard goes
      // where it goes when the field is put back: the page was out of reach
      // while the agent was asked, which took it from the button, and
      // nothing gave it back. Last, so it is drawn with the page in reach.
      setToThing({ id: thing });
    } finally {
      setHolding("");
    }
  };

  if (!view || !design || (view.locked && installed === undefined)) {
    return (
      <div className="flex min-h-24 flex-1 flex-col items-start gap-3" data-testid="app-editor">
        {error ? (
          <>
            <p className="text-sm text-destructive">{error}</p>
            <Button size="sm" variant="outline" className="pointer-coarse:h-10" onClick={() => onBack?.()}>
              Back to apps
            </Button>
          </>
        ) : (
          <Spinner className="text-muted-foreground" />
        )}
      </div>
    );
  }

  const caps = view.choices?.caps ?? {};
  const types = view.choices?.types ?? [];
  const icons = view.choices?.icons ?? [];
  const manifest = view.compiled?.manifest ?? {};
  const set = (key) => (e) => {
    const value = e.target.value;
    change((d) => ({ ...d, [key]: value }));
  };
  const setThing = (key, fn) => change((d) => ({ ...d, things: d.things.map((t) => (t._key === key ? fn(t) : t)) }));
  const thingsFull = Boolean(caps.collections) && design.things.length >= caps.collections;
  const addThing = () =>
    change((d) => ({ ...d, things: [...d.things, { id: "", singular: "", plural: "", calledBy: null, fields: [], _key: mint(), _new: true, _all: true }] }));
  const bringNames = brings.map((b) => b.name ?? b.id).join(" and ");

  // A working copy of an app that exists. What the app already has keeps
  // its name and its kind (the agent puts both back whatever is sent, and
  // refuses the review of anything that got past it); what is added here is
  // as free as in a draft. Which is which is the agent's to say
  // (`view.existing`: thing by thing, the fields that are not new, one put
  // back included, since it comes back with the kind its values were
  // written under). Where that is missing it is read off the installed
  // app, and when that could not be read either, everything that has an id
  // is taken to be the app's: too careful, never too free.
  const locked = Boolean(view.locked);
  // The app moved on under this copy. Nothing typed here could be saved,
  // and the one line among the issues says so: it can only be discarded.
  const stale = locked && Boolean(view.stale);
  // A new app is made one of two ways, and the page shows one of them. It
  // used to show both at once, the box to describe it above every control
  // for filling it in by hand, and read as a form with thirty things to do.
  // Described: the box alone, and the rest once a draft has put something
  // in it. By hand: the form alone. A draft opened again goes by what is in
  // it, and a change to an app that exists has only the form.
  const hasThings = design.things.some((t) => !unnamedThing(t));
  const does = typedDoes === undefined ? (view.does ?? null) : typedDoes;
  // Saved a moment after the last key, by a write of its own: it is not
  // part of the design and moves no revision. What comes back is the draft
  // as it now stands, for what stops Add: an app that does something need
  // not keep anything.
  const changeDoes = (next) => {
    setTypedDoes(next);
    clearTimeout(doesTimer.current);
    const send = async () => {
      doesWaiting.current = null;
      try {
        const draft = await saveDoes(draftId, next && !blank(next.prompt) ? next : null);
        if (draft && !gone.current && draft.rev === revRef.current) {
          viewRef.current = { ...viewRef.current, issues: draft.issues, does: draft.does };
          setView((v) => ({ ...v, issues: draft.issues, does: draft.does }));
        }
      } catch (err) {
        setError(err.message || "What it does could not be saved.");
      }
    };
    doesWaiting.current = send;
    doesTimer.current = setTimeout(send, 400);
  };
  const way = locked ? "manual" : (mode ?? ((hasThings || !blank(design.name)) && blank(view.description) ? "manual" : "describe"));
  const showForm = locked || way === "manual" || hasThings || Boolean(does);
  // An app that does something and keeps nothing has no rows to list or to
  // be asked about.
  const onlyDoes = Boolean(does) && !hasThings;
  const pickWay = (id) => {
    setMode(id);
    // After the draw: what is being switched to is not on the page yet.
    requestAnimationFrame(() => rootRef.current?.querySelector(id === "manual" ? '[data-testid="editor-name"]' : '[data-testid="author-description"]')?.focus());
  };
  const appName = design.name || manifest.name || "This app";
  const has = locked && installed ? new Map(installed.collections.map((c) => [c.id, new Set(c.fields.map((f) => f.id))])) : null;
  const marks = locked && view.existing && typeof view.existing === "object" ? view.existing : null;
  const notNew = (thing) => (marks && thing.id && Object.hasOwn(marks, thing.id) && Array.isArray(marks[thing.id]) ? marks[thing.id] : null);
  const removedAll = locked ? (view.removed ?? []).filter((r) => r?.field?.id) : [];
  // Taken out by an earlier change, with rows that still hold a value; and
  // the app's own that this working copy leaves out, as the agent has them.
  const removedBefore = removedAll.filter((r) => !r.pending);
  const leftOut = removedAll.filter((r) => r.pending);
  const existingThing = (thing) => locked && Boolean(thing.id) && (marks ? Object.hasOwn(marks, thing.id) : has ? has.has(thing.id) : true);
  const installedField = (thing, field) => Boolean(has && field.id && has.get(thing.id)?.has(field.id));
  const existingField = (thing, field) => {
    if (!locked || !field.id) return false;
    const mine = notNew(thing);
    if (mine) return mine.includes(field.id);
    return has ? installedField(thing, field) || removedBefore.some((r) => r.thing === thing.id && r.field.id === field.id) : true;
  };
  const thingName = (id) => {
    const thing = design.things.find((t) => t.id === id);
    return capital(thing?.plural || thing?.singular) || installed?.collections.find((c) => c.id === id)?.label || "";
  };
  /** What is no longer among a thing's fields and can be again. */
  const goneFrom = (thing) => {
    if (!locked || !thing.id) return [];
    const there = new Set(thing.fields.map((f) => f.id).filter(Boolean));
    const here = takenOut.filter((t) => t.thing === thing.id && !there.has(t.field.id));
    const mine = new Set(here.map((t) => t.field.id));
    const one = thing.singular.trim() || "row";
    const many = thing.plural.trim() || "rows";
    const waiting = leftOut.filter((r) => r.thing === thing.id && !there.has(r.field.id));
    // No row holds one: there are no values to say anything about.
    const willGo = (label, id) => `${label} will be removed.${waiting.some((r) => r.field.id === id && r.rows === 0) ? "" : " Its values are kept, not shown."}`;
    return [
      // Taken out on this page: nothing has happened to the app, and the
      // field as it was is still here to be put back without asking.
      ...here.map((t) => ({
        id: t.field.id,
        line: willGo(t.field.label, t.field.id),
        putBack: () => {
          setTakenOut((list) => list.filter((x) => x !== t));
          // Where the app has it, among the app's own fields: the agent
          // keeps those in their order, and a row that came back somewhere
          // else would change places under the cursor at the next save.
          const order = installed?.collections.find((c) => c.id === thing.id)?.fields.map((f) => f.id) ?? [];
          const place = order.indexOf(t.field.id);
          setThing(thing._key, (was) => {
            const fields = [...was.fields];
            const next = fields.findIndex((f) => !order.includes(f.id) || order.indexOf(f.id) > place);
            fields.splice(next === -1 ? fields.length : next, 0, { ...t.field, _key: mint() });
            return { ...was, fields };
          });
          setToThing({ id: thing.id });
        },
      })),
      // Taken out of this working copy before this page was opened: the
      // page no longer has the field as it was, and the agent does.
      ...waiting
        .filter((r) => !mine.has(r.field.id))
        .map((r) => ({
          id: r.field.id,
          line: willGo(r.label ?? r.field.label, r.field.id),
          putBack: () => putBack(thing.id, r.field.id),
        })),
      // Removed by an earlier change, with rows that still hold a value.
      ...removedBefore
        .filter((r) => r.thing === thing.id && !there.has(r.field.id) && !mine.has(r.field.id))
        .map((r) => {
          // With its kind: a field removed, added again under the same
          // name and removed again is two lines here, and the name and a
          // count alone do not say which one holds the numbers.
          const kind = types.find((t) => t.id === r.field.type)?.label.toLowerCase();
          return {
            id: r.field.id,
            line: `${r.label ?? r.field.label}${kind ? ` (${kind})` : ""}, removed: ${r.rows} ${r.rows === 1 ? `${one} still has` : `${many} still have`} one.`,
            putBack: () => putBack(thing.id, r.field.id),
          };
        }),
    ];
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="app-editor" ref={rootRef}>
      {review && (
        <ChangeReview
          preview={review.preview}
          name={appName}
          thingName={thingName}
          moved={review.moved ?? 0}
          error={review.error ?? ""}
          approving={approving}
          direct={Boolean(review.direct)}
          onApprove={approve}
          onBack={() => setReview(null)}
          onDrop={dropChange}
        />
      )}
      {/* Hidden while the review is up, not taken away: Back to editing
          returns to the page where it was left, scrolled to the same place
          and with what was open on it still open. */}
      <div className={review ? "hidden" : "contents"}>
        <div className="-mr-2 flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto pr-2">
          {stale ? null : locked ? (
            <DescribeChange draftId={draftId} gone={gone} revRef={revRef} flush={flush} land={land} holding={holding} onHold={setHolding} stopRef={stopDescribe} />
          ) : (
            <>
              <div className="flex gap-1 self-start rounded-md border p-1" role="group" aria-label="How to make it" data-testid="editor-mode">
                {[
                  ["describe", "Describe it"],
                  ["manual", "Enter details manually"],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={way === id}
                    className={cn(
                      "rounded px-3 py-1 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:h-10",
                      way === id ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/50",
                    )}
                    onClick={() => pickWay(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {/* Hidden by hand, not taken away: it is what hears a draft
                  that is still being written, and holds what was typed. */}
              <div className={way === "describe" ? "contents" : "hidden"}>
                <Describe
                  draftId={draftId}
                  stored={view.description ?? ""}
                  hasThings={hasThings}
                  authoring={authoring}
                  writing={writing}
                  described={described}
                  gone={gone}
                  revRef={revRef}
                  flush={flush}
                  land={land}
                  onDraft={() => setNotice((n) => (n === OVERTAKEN ? "" : n))}
                  // The run is heard to have ended on a draft this page already
                  // shows: a save refused while it wrote took it, as "changed
                  // somewhere else". It was the answer that was asked for.
                  onLate={() => setNotice((n) => (n === STALE ? OVERTAKEN : n))}
                />
              </div>
            </>
          )}

          {/* Out of reach while something is being asked of the agent that
              answers with this page as it then is: what was typed meanwhile
              would be typed over what comes back. */}
          {stale && (
            <p className="rounded-md border border-destructive/30 px-3 py-2 text-sm text-destructive" role="status" data-testid="editor-stale">
              {issues[0]?.message ?? "These changes can no longer be applied. Discard them."}
            </p>
          )}
          <div className={cn(showForm ? "flex flex-col gap-6" : "hidden", (holding || stale) && "opacity-60")} inert={Boolean(holding) || stale} aria-busy={Boolean(holding)}>
            {locked && !stale && (
              // "Already an app", not "already has rows": these stay as they
              // are from the moment the app is added, with or without a row,
              // and this page is not told how many rows there are.
              <p className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground" data-testid="editor-locked">
                {appName} is already an app, so its name and what its things are called stay as they are. You can add fields and
                things, rename or remove a field, and change its views.
              </p>
            )}

            {way === "describe" && <Plan design={design} does={does} offers={view.offers ?? []} types={types} onAsk={() => rootRef.current?.querySelector('[data-testid="editor-example"]')?.focus()} />}

            <section className="flex flex-col gap-3">
              <label className="flex flex-col gap-1.5">
                <span className={HELP}>Name</span>
                <input className={INPUT} value={design.name ?? ""} placeholder="Reading list" autoFocus={blank(design.name) && design.things.some((t) => !unnamedThing(t))} disabled={locked} onChange={set("name")} data-testid="editor-name" />
              </label>
              {icons.length > 0 && (
                <div className="flex flex-col gap-1.5" role="group" aria-label="Icon">
                  <span className={HELP}>Icon</span>
                  <div className="flex flex-wrap gap-1">
                    {icons.map((name) => (
                      <button
                        key={name}
                        type="button"
                        aria-label={name.replace(/-/g, " ")}
                        aria-pressed={design.icon === name}
                        disabled={locked}
                        className={cn(
                          "grid size-8 place-items-center rounded-md border border-transparent text-muted-foreground outline-none hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60 pointer-coarse:size-10",
                          design.icon === name && "border-border bg-accent text-foreground",
                        )}
                        onClick={() => change((d) => ({ ...d, icon: name }))}
                      >
                        <AppIcon name={name} className="size-4" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <label className="flex flex-col gap-1.5">
                <span className={HELP}>What it is for</span>
                <input className={INPUT} value={design.description ?? ""} placeholder={manifest.description ?? ""} disabled={locked} onChange={set("description")} />
              </label>
            </section>

            <section className="flex flex-col gap-3">
              <div>
                <h3 className={HEADING}>Data for the app</h3>
                <p className={cn(HELP, "mt-1")}>Each kind of thing this app stores (books, expenses, workouts), and the fields filled in for each one.</p>
              </div>
              {design.things.map((thing) => (
                <Thing
                  key={thing._key}
                  thing={thing}
                  others={design.things.filter((t) => t._key !== thing._key && t.id)}
                  types={types}
                  caps={caps}
                  bringsContacts={brings.some((b) => b.id === "contacts")}
                  onChange={(fn) => setThing(thing._key, fn)}
                  onRemove={() => {
                    change((d) => ({ ...d, things: d.things.filter((t) => t._key !== thing._key) }));
                    toAddThing();
                  }}
                  existing={existingThing(thing)}
                  existingField={(field) => existingField(thing, field)}
                  onTakeOut={(field) => installedField(thing, field) && setTakenOut((list) => [...list.filter((x) => !(x.thing === thing.id && x.field.id === field.id)), { thing: thing.id, field: bare(field) }])}
                  gone={goneFrom(thing)}
                />
              ))}
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" className="pointer-coarse:h-10 pointer-coarse:px-4" disabled={thingsFull} onClick={addThing} ref={addThingRef} data-testid="editor-add-thing">
                  <Plus className="size-3.5" /> {design.things.length > 0 ? "Add another thing" : "Add a thing"}
                </Button>
                {thingsFull && <span className={HELP}>{atMost(caps.collections, "things")}</span>}
              </div>
            </section>

            {!locked && <Does value={does} onChange={changeDoes} />}

            {!onlyDoes && (
            <Views
              offers={view.offers ?? []}
              views={design.views}
              cap={caps.views}
              onChange={(fn) => change((d) => ({ ...d, views: fn(d.views) }))}
            />

            )}

            {!onlyDoes && <Asking design={design} floor={manifest.words ?? []} cap={caps.words} locked={locked} onExample={set("example")} onWords={(fn) => change((d) => ({ ...d, words: fn(d.words) }))} />}

            <Remarks
              flags={view.flags ?? []}
              notes={view.notes ?? []}
              // A copy that can only be discarded has nothing to fix: its
              // one line is said at the top, and not again as a thing to do.
              issues={stale ? [] : issues}
              before={locked ? "Before these changes can be reviewed" : "Before this can be added"}
              where={(path) => whereOf(path, design, manifest)}
            />
          </div>
        </div>

        {notice && <p className={HELP}>{locked && notice === STALE ? STALE_CHANGES : notice}</p>}
        {error && (
          <p className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            <span className="min-w-0 flex-1">{error}</span>
            {unsaved && (
              <Button size="sm" variant="outline" className={SMALL_BUTTON} onClick={save}>
                Try again
              </Button>
            )}
          </p>
        )}

        <div className="flex flex-col gap-2 border-t pt-3">
          {/* A line of its own, and always there: beside the buttons it had
              no room at a phone's width, and one that came and went with
              every save would move them. */}
          <p className={cn(HELP, "min-h-4 text-right")} aria-live="polite">
            {stale ? "" : unsaved && !error ? "Saving…" : showForm && issues.length > 0 ? `${issues.length} to fix before ${locked ? "this can be reviewed" : "it can be added"}` : ""}
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {confirming ? (
              <>
                <span className="min-w-40 flex-1 text-xs">{locked ? `Discard these changes? ${appName} stays as it is.` : "Discard this draft? What you put in it is deleted."}</span>
                <Button size="sm" variant="destructive" className={SMALL_BUTTON} onClick={discard}>
                  Discard
                </Button>
                {/* Keep and not Discard: the press that asked was Return as
                    often as not, and a second one must not delete a draft. */}
                <Button size="sm" variant="ghost" className={SMALL_BUTTON} autoFocus onClick={() => setConfirming(false)}>
                  Keep
                </Button>
              </>
            ) : locked ? (
              <>
                <Button size="sm" variant="ghost" className="-ml-3 pointer-coarse:h-10 pointer-coarse:px-4" ref={discardAsker} onClick={() => setConfirming(true)}>
                  Discard changes
                </Button>
                {/* Not switched off while a save is on its way, as Add is:
                    the press waits for the save and reviews what it left.
                    Off for the length of the wait without `disabled`, which
                    would give the keyboard up. Not there at all for a copy
                    that can only be discarded. */}
                {!stale && (
                  <Button
                    size="sm"
                    className="pointer-coarse:h-10 pointer-coarse:px-4 aria-disabled:opacity-50"
                    disabled={issues.length > 0}
                    ref={reviewAsker}
                    onClick={startReview}
                    data-testid="editor-review"
                    {...(holding ? { "aria-disabled": true } : {})}
                  >
                    {holding === "review" ? "Reading…" : "Review changes"}
                  </Button>
                )}
              </>
            ) : (
              <>
                <Button size="sm" variant="ghost" className="-ml-3 pointer-coarse:h-10 pointer-coarse:px-4" disabled={adding} ref={discardAsker} onClick={() => setConfirming(true)}>
                  Discard draft
                </Button>
                {/* Not there before there is anything to add: beside a lone
                    box to describe the app, a button that cannot be pressed
                    is one more thing to wonder about. */}
                {showForm && (
                  <Button size="sm" className="pointer-coarse:h-10 pointer-coarse:px-4" disabled={adding || unsaved || issues.length > 0} onClick={add} data-testid="editor-add">
                    {adding ? "Adding…" : bringNames ? `Add app and ${bringNames}` : "Add app"}
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ───────────── what will be made ─────────────
 *
 * The draft said back in sentences, above the form that holds it. The form
 * is still the review, and still where anything is changed; this is the
 * same draft for somebody who described an app and wants to know what came
 * of it before reading twenty controls. Every word is written here from the
 * design on the page, so it cannot say something the form does not hold,
 * and it follows each edit as it is typed.
 */

const listed = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
const article = (noun) => (/^[aeiou]/i.test(noun) ? "an" : "a");

function Plan({ design, does, offers, types, onAsk }) {
  const things = design.things.filter((t) => !unnamedThing(t));
  if (things.length === 0 && !does) return null;
  const many = (t) => t.plural || t.singular;
  const one = (t) => t.singular || t.plural;
  const kindOf = (field) => {
    if (field.type === "text") return "";
    if (hasOptions(field)) {
      const options = (field.options ?? []).filter((o) => !unnamedOption(o)).map((o) => o.label);
      return options.length > 0 ? `${field.type === "choices" ? "any of" : "one of"} ${listed(options)}` : "a choice";
    }
    if (field.type === "belongs_to") {
      const to = things.find((t) => t.id && t.id === field.to);
      return to ? `${article(one(to))} ${one(to)}` : "";
    }
    if (field.type === "person" && field.fromContacts) return "a person in your Contacts";
    return types.find((t) => t.id === field.type)?.label.toLowerCase() ?? "";
  };
  const shown = design.views
    .map((v) => v.label || offers.find((o) => o.id === v.id)?.defaultLabel)
    .filter(Boolean);

  return (
    <section className="flex flex-col gap-2 rounded-md border bg-muted/30 px-3 py-3" data-testid="editor-plan" aria-label="What will be made">
      <div className="flex items-center gap-2">
        <AppIcon name={design.icon} className="size-4 shrink-0 text-muted-foreground" />
        <h3 className="min-w-0 truncate text-sm font-medium">{design.name || "No name yet"}</h3>
      </div>
      {does && (
        <p className="text-sm" data-testid="editor-plan-does">
          <span className="font-medium">{describeSchedule(does.cron)}</span>, by itself: {does.prompt}
        </p>
      )}
      {things.length > 0 && <p className="text-sm">Keeps your {listed(things.map(many))}.</p>}
      <ul className={cn("flex flex-col gap-1 text-sm", things.length === 0 && "hidden")}>
        {things.map((thing) => {
          const fields = thing.fields.filter((f) => !unnamedField(f));
          const called = fields.find((f) => f.id && f.id === thing.calledBy);
          return (
            <li key={thing._key ?? thing.id}>
              <span className="font-medium">
                {article(one(thing)).replace(/^a/, "A")} {one(thing)}
              </span>{" "}
              {fields.length > 0 ? (
                <>
                  has{" "}
                  {listed(
                    fields.map((f) => {
                      const kind = kindOf(f);
                      return kind ? `${f.label} (${kind})` : f.label;
                    }),
                  )}
                  .
                </>
              ) : (
                "has nothing to fill in yet."
              )}
              {called ? ` Each is called by its ${called.label}.` : fields.length > 0 ? " Each is an entry of its own." : ""}
            </li>
          );
        })}
      </ul>
      {shown.length > 0 && <p className="text-sm">You can open: {listed(shown)}.</p>}
      {/* The one thing no draft writes, and it is asked for at the foot of
          the page: a drafted app sat with Add switched off and its reason
          a screen and a half below. Said here, with the way to it. */}
      {things.length === 0 ? null : blank(design.example) ? (
        <p className="text-sm" data-testid="editor-plan-ask">
          One thing is left for you:{" "}
          <button type="button" className="rounded-sm underline underline-offset-2 outline-none focus-visible:ring-1 focus-visible:ring-ring" onClick={onAsk}>
            say one thing you would ask it
          </button>
          . That is how Enio learns which messages are for this app.
        </p>
      ) : (
        <p className="text-sm">You would say: “{design.example}”</p>
      )}
      <p className={HELP}>
        {things.length > 0 && "Once it is added you tell it things and ask it things in a conversation, and it fills in a form for you to save. "}
        {does && "Once it is added it runs on that schedule and you get what it says as a notification. Run now on the app's page runs it at once, and the schedule is turned off there. It is also listed under Automations. "}
        Change anything below, then Add app.
      </p>
    </section>
  );
}

/* ───────────── what it does ─────────────
 *
 * One instruction and when it runs. On Add it becomes an automation the app
 * owns (src/apps/automation.ts), so this is the smallest form of one: more
 * steps, another agent or an account are set under Automations afterwards.
 * The schedule is the pickers every schedule in the window uses, and what
 * they write is the only shape the agent keeps.
 */

const REPEATS = [
  ["daily", "Every day"],
  ["weekdays", "Weekdays"],
  ["weekly", "Every week"],
  ["monthly", "Every month"],
  ["hourly", "Every hour"],
];
const EVERY_MORNING = { repeat: "daily", time: "08:00", days: [1], dayOfMonth: 1 };

function Does({ value, onChange }) {
  const form = parseSchedule(value?.cron ?? "") ?? EVERY_MORNING;
  const prompt = value?.prompt ?? "";
  const put = (next) => {
    const whole = { ...form, ...next.form };
    if (whole.repeat === "weekly" && whole.days.length === 0) whole.days = [1];
    onChange({ prompt: next.prompt ?? prompt, cron: composeSchedule(whole) ?? "0 8 * * *" });
  };
  return (
    <section className="flex flex-col gap-3" data-testid="editor-does">
      <div>
        <h3 className={HEADING}>What it does</h3>
        <p className={cn(HELP, "mt-1")}>
          Something the app does by itself. Say what to do one time ("Tell me a joke"), and set when below. Leave this empty for an app that only holds
          data.
        </p>
      </div>
      <textarea
        className={cn(INPUT, "min-h-16 resize-y")}
        rows={2}
        maxLength={600}
        value={prompt}
        placeholder="Say good morning in a randomly chosen language, and name the language."
        aria-label="What it does each time"
        onChange={(e) => put({ prompt: e.target.value })}
        data-testid="editor-does-prompt"
      />
      {!blank(prompt) && (
        <div className="flex flex-wrap items-center gap-2">
          <select className={cn(INPUT, "w-auto")} value={form.repeat} aria-label="How often" onChange={(e) => put({ form: { repeat: e.target.value } })} data-testid="editor-does-repeat">
            {REPEATS.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
          {form.repeat === "weekly" && (
            <select className={cn(INPUT, "w-auto")} value={form.days[0] ?? 1} aria-label="Which day" onChange={(e) => put({ form: { days: [Number(e.target.value)] } })}>
              {DAY_NAMES.map((name, i) => (
                <option key={name} value={i}>
                  {name}
                </option>
              ))}
            </select>
          )}
          {form.repeat === "monthly" && (
            <input
              className={cn(INPUT, "w-20")}
              type="number"
              min={1}
              max={31}
              value={form.dayOfMonth}
              aria-label="Which day of the month"
              onChange={(e) => put({ form: { dayOfMonth: Math.min(31, Math.max(1, Number(e.target.value) || 1)) } })}
            />
          )}
          {form.repeat !== "hourly" && (
            <input className={cn(INPUT, "w-auto")} type="time" value={form.time} aria-label="At what time" onChange={(e) => e.target.value && put({ form: { time: e.target.value } })} data-testid="editor-does-time" />
          )}
          <span className={HELP}>{describeSchedule(value?.cron ?? "0 8 * * *")}</span>
        </div>
      )}
    </section>
  );
}

/* ───────────── describe it ─────────────
 *
 * A first draft, written by a model from a description. It fills the design
 * of this draft and stops there: the person reads it, changes it, and Add is
 * still theirs.
 *
 * Whoever answers the conversation writes it (`useWriter`): Enio's own
 * model, or the cloud model turned on for chat. Nothing is picked here. For
 * a provider the agent is asked first for the text it would send, that text
 * is shown, and the button stays off until the text on screen is the one
 * for this description and this provider. The press names that text by the
 * mark it came with, and the agent sends nothing when the text it would
 * send is by then another one. Enio failing ends on its sentence. Nothing
 * here tries a provider instead.
 *
 * What is typed in the box is kept as it is typed, by a write of its own
 * that is not a save of the design: it was kept nowhere until an answer was
 * applied, so leaving, a draft that failed, and opening the draft again
 * while one was written or waited all came back to an empty box.
 *
 * The writing is the agent's, not this window's. It goes on if the editor
 * is closed, and is found again when the draft is next opened. The fields
 * below are not locked meanwhile: a draft changed before the answer arrives
 * keeps its changes, and the answer is held to be used or not.
 */

const ENIO = { id: "enio", name: "Enio", model: "", kind: "local" };
// The agent's cap (DESCRIPTION_CAP in src/apps/author.ts). What is typed
// past it would be cut there, and the text shown would not be the text sent.
const DESCRIPTION_MAX = 600;
const COUNT_FROM = 500;
const PREVIEW_AFTER = 400;
const POLL_EVERY = 1000;
// A provider's refusal that is about the key or the model, as SendToAi
// reads it: the way out is where keys are saved, not another press.
const KEY_TROUBLE = /did not accept the key|No API key|does not know that model|is not usable/i;
const NOT_DRAFTED = "It could not be drafted. Enter the details manually, or draft again.";
const LOST = "No answer came back: Enio was restarted, or this was stopped somewhere else. Draft again.";
// The run is gone and the draft is not as it was. Not "drafted": another
// window may have taken the answer, or discarded it and changed the draft by
// hand, and this one cannot tell which.
const ELSEWHERE = "It ended somewhere else, and the newest draft is below.";
const MOVED = "This draft was changed somewhere else, so nothing was drafted. Check it below, then draft again.";

const said = (err) => String(err?.message ?? err);
const openKeys = () => window.dispatchEvent(new CustomEvent("enio:open-cloud-models"));

/**
 * Who writes: whoever answers the conversation. Enio's own model, or the
 * cloud model a person turned on for chat, as the agent says it (`current`).
 * There is no menu here. There was one, opened on this same answer, and it
 * was a second place to make a choice the model menu already makes, with
 * rules of its own about what it remembered and when it moved.
 *
 * It follows the setting while the editor is open, because the line under
 * the box always says who it is: a press is for the writer on screen. A
 * press already on its way has taken its writer with it.
 *
 * `listed` is counted up by a caller to have it read again.
 */
function useWriter(listed = 0) {
  const [writer, setWriter] = useState(ENIO);

  useEffect(() => {
    let on = true;
    const read = () =>
      listWriters().then(
        ({ authors, current }) => on && setWriter(authors.find((a) => a.id === current) ?? authors.find((a) => a.id === ENIO.id) ?? ENIO),
        // An agent that cannot say who answers still has Enio.
        () => {},
      );
    read();
    // Who answers was changed a moment ago, or a key saved or removed.
    window.addEventListener(CLOUD_CHANGED, read);
    return () => {
      on = false;
      window.removeEventListener(CLOUD_CHANGED, read);
    };
  }, [listed]);

  return writer;
}

/** The line that says who writes, where the menu was. */
function WrittenBy({ writer, testid }) {
  return (
    <p className={HELP} data-testid={testid}>
      {writer.kind === "api"
        ? `Written by ${writer.name} (${writer.model}), the cloud model that answers your conversations.`
        : "Written by Enio's own model, on this computer."}{" "}
      To have another write it, change who answers in the model menu at the foot of the window.
    </p>
  );
}

function Describe({ draftId, stored, hasThings, authoring, writing, described, gone, revRef, flush, land, onDraft, onLate }) {
  // Asked for again when a start is refused for a key that is not there.
  const [listed, setListed] = useState(0);
  const chosen = useWriter(listed);
  const [description, setDescription] = useState(() => stored.slice(0, DESCRIPTION_MAX));
  // Why the description could not be kept, when it could not.
  const [unkept, setUnkept] = useState("");
  // The outgoing text last fetched, with the provider and the description
  // it was fetched for. It counts only while both are still the ones here.
  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState("");
  const [retries, setRetries] = useState(0);
  // A run that is writing, or one whose answer is held. Any other ending is
  // taken into the editor and forgotten.
  const [run, setRun] = useState(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  // { text, bad?, keys? }: the last thing to tell the person.
  const [told, setTold] = useState(null);
  // The held run (by when it started) whose answer the agent refused to
  // put on the draft without `replace`: the next press on it says so.
  const [mustReplace, setMustReplace] = useState(0);

  // The description as it is typed, ahead of the draw; the text the agent
  // was last sent; and the text the last draft was asked for with. The
  // agent keeps its own form of each (trimmed, defanged), which is why
  // these are compared with each other and never with what it holds.
  const text = useRef(description);
  const keptText = useRef(description);
  const askedText = useRef(description);
  const keepTimer = useRef(null);
  const keeping = useRef(null);
  // Counts the times what the agent holds was put back to an older text
  // under a send that was on its way.
  const unkeeping = useRef(0);
  const box = useRef(null);
  // The run as of the last answer, not the last draw: two answers can land
  // between draws, and the second has to know what the first did.
  const runNow = useRef(null);
  // One press at a time. A ref, because a second press arrives before the
  // draw that would have switched the button off.
  const pressed = useRef(false);
  // The last request to have a finished run forgotten. The next start
  // waits for it: answered late, it would stop the run just started.
  const forgetting = useRef(null);
  const actions = useRef(null);
  const retryRef = useRef(null);
  const draftAsker = useAsker(asking);
  const [status, toStatus] = useFocusAfter();
  const [outgoing, toOutgoing] = useFocusAfter();

  authoring.current = busy || Boolean(run);

  const show = useCallback(
    (next) => {
      runNow.current = next;
      // Here and not at the draw: a key typed between this answer and the
      // draw is one typed while a model writes.
      writing.current = next?.status === "running";
      setRun((was) => (was && next && was.status === next.status && was.startedAt === next.startedAt && was.error === next.error ? was : next));
    },
    [writing],
  );

  /** Send what is in the box until the agent holds it. One at a time, as
   *  the editor's own saves are. Resolves to why it could not be kept, or
   *  to nothing. It names no revision, so it never waits on a save of what
   *  is below and never makes one late. */
  const keep = useCallback(() => {
    clearTimeout(keepTimer.current);
    keepTimer.current = null;
    if (keeping.current) return keeping.current;
    const going = (async () => {
      let why = "";
      while (!why && !gone.current && keptText.current !== text.current) {
        const sent = text.current;
        const turn = unkeeping.current;
        try {
          await saveDescription(draftId, sent);
          // Not when an answer was put on the draft while this was on its
          // way (`typedSince`): the agent took this text first and the
          // answer's older one after it, so it is sent once more.
          keptText.current = unkeeping.current === turn ? sent : null;
        } catch (err) {
          // A draft that is gone has nothing to keep it on. By the code and
          // not the status: an agent from before this write answers 404 too,
          // for a path it does not have, and that is text not kept.
          if (err?.status === 404 && err.body?.error?.code === "not_found") keptText.current = sent;
          else why = said(err);
        }
      }
      setUnkept(why);
      return why;
    })();
    // Put down first and cleared afterwards, for the editor's reason: a
    // send with nothing to send never waits.
    keeping.current = going;
    going.finally(() => {
      if (keeping.current === going) keeping.current = null;
    });
    return going;
  }, [draftId, gone]);

  const describe = (value) => {
    text.current = value;
    setDescription(value);
    clearTimeout(keepTimer.current);
    keepTimer.current = setTimeout(keep, SAVE_AFTER);
  };

  // Taken off the screen with the text still waiting: it is sent now, and
  // the request outlives the section.
  useEffect(
    () => () => {
      clearTimeout(keepTimer.current);
      if (!gone.current && keptText.current !== text.current) keep();
    },
    [keep, gone],
  );

  /** An answer was put on the draft, and with it the description it was
   *  asked for with. What was typed in the box since the press is sent
   *  again, or the draft would open next time on the older text. */
  const typedSince = useCallback(() => {
    if (text.current === askedText.current) return;
    keptText.current = null;
    unkeeping.current += 1;
    keep();
  }, [keep]);

  /** A run that has ended stays with the agent, to be read by whoever
   *  opens the draft next, until it is told the ending was taken. Left, it
   *  would be said again every time this draft is opened. */
  const forget = useCallback(() => {
    forgetting.current = cancelAuthor(draftId).catch(() => {});
    return forgetting.current;
  }, [draftId]);

  /** Call before a button in this section is taken away or switched off.
   *  The keyboard goes to the line that says what happened, never to
   *  another button: an answer arrives when it arrives, and a Return meant
   *  for Cancel must not land on Draft and send the text again. It is left
   *  alone when the person has gone on to something else. */
  const keyboardAway = useCallback(() => {
    if (actions.current?.contains(document.activeElement)) toStatus();
  }, [toStatus]);

  const cloud = chosen.kind === "api";
  // Not while the last asking failed: the box then holds the failure, and
  // a button that came on beside it would send a text that is not shown.
  const shown = cloud && !previewError && preview?.by === chosen.id && preview.description === description ? preview : null;
  const ready = !blank(description) && (!cloud || Boolean(shown));
  const running = run?.status === "running";
  const held = run?.status === "held";
  // Using the held answer would go over things: ones on this page, or ones
  // the agent said the draft has.
  const over = held && (hasThings || mustReplace === run.startedAt);

  // What a provider would be sent, asked for again when what it is made
  // from changes. Asking sends nothing anywhere but the agent.
  useEffect(() => {
    if (!cloud || blank(description)) {
      // A failure was about a text that is no longer being asked for.
      setPreviewError("");
      return undefined;
    }
    let on = true;
    const wait = setTimeout(() => {
      previewAuthor(draftId, chosen.id, description).then(
        (answer) => {
          if (!on) return;
          // No text is no preview. A button that came on beside an empty
          // box would send something nobody was shown.
          if (!answer?.text) return setPreviewError("Enio did not say what would be sent.");
          if (document.activeElement === retryRef.current) toOutgoing();
          setPreviewError("");
          // The mark goes back with the press: it is how the agent knows
          // the text it is about to send is this one.
          setPreview({ by: chosen.id, description, text: String(answer.text), shown: typeof answer.shown === "string" ? answer.shown : "" });
        },
        (err) => on && setPreviewError(said(err)),
      );
    }, PREVIEW_AFTER);
    return () => {
      on = false;
      clearTimeout(wait);
    };
  }, [draftId, cloud, chosen.id, description, retries, toOutgoing]);

  /** What the agent says of this draft's run, made the state here. `from`
   *  is "open" (the editor has just opened), "start" or "poll". */
  const took = useCallback(
    async (body, from) => {
      const next = body?.run ?? null;
      if (next?.status === "running" || next?.status === "held") {
        if (runNow.current?.status !== next.status) {
          keyboardAway();
          setTold(null);
        }
        return show(next);
      }
      const was = runNow.current;
      if (!next) {
        // Nothing on opening is the usual case. Nothing where one was
        // writing is a run that ended and was put away by somebody else: a
        // second window on this draft took its answer, or stopped it, or
        // Enio was restarted. Which it was is read off the draft before a
        // word is said. "No answer came back… Draft again" was said over an
        // answer that had landed, and the press it asked for was refused.
        if (was) {
          const moved = await land(await getDraft(draftId).catch(() => null));
          // A press made during that wait has spoken for the run.
          if (runNow.current !== was) return undefined;
          keyboardAway();
          show(null);
          setTold(moved ? { text: ELSEWHERE } : { text: LOST, bad: true });
        }
        return undefined;
      }
      forget();
      keyboardAway();
      show(null);
      if (next.status === "done") {
        setTold({ text: `${next.name || "Enio"} drafted it. Read it through below: nothing is an app until you add it.` });
        // On opening, the editor has usually read this draft already, and
        // `land` leaves it alone. So it does one that a refused save has
        // shown, and then the line that save left is put right.
        if (!(await land(body.draft ?? (await getDraft(draftId).catch(() => null)), true))) onLate();
        typedSince();
      } else if (next.status === "failed") {
        setTold({ text: next.error || NOT_DRAFTED, bad: true, keys: next.by !== ENIO.id && KEY_TROUBLE.test(next.error ?? "") });
      } else if (from !== "open") {
        setTold({ text: "Stopped." });
      }
      return undefined;
    },
    [draftId, land, show, forget, keyboardAway, typedSince],
  );

  /** For the editor: read the run now, where the poll would at the next
   *  second, and put the keyboard on the line that says what came of it.
   *  True when it has ended, which is when that line has said so. */
  const hear = useCallback(async () => {
    const body = await authorRun(draftId).catch(() => null);
    if (body && !gone.current) await took(body, "poll");
    toStatus();
    return !runNow.current;
  }, [draftId, gone, took, toStatus]);

  described.current = { said: () => text.current, keep, hear };

  // A run started before this editor opened: still writing, or finished
  // while nobody was looking.
  useEffect(() => {
    let on = true;
    authorRun(draftId).then(
      (body) => on && !gone.current && took(body, "open"),
      () => {},
    );
    return () => {
      on = false;
    };
  }, [draftId, gone, took]);

  // Asked each second while one is writing, and not a moment longer: the
  // clock is stopped when the run ends, and when the editor goes.
  useEffect(() => {
    if (!running) return undefined;
    let on = true;
    let waiting = false;
    const tick = setInterval(async () => {
      // Not during a press either. Cancel is the one press made while this
      // runs, and asked in the middle of it the agent answers that there is
      // no run, which reads here as an answer lost.
      if (waiting || gone.current || pressed.current) return;
      waiting = true;
      try {
        const body = await authorRun(draftId);
        if (on) await took(body, "poll");
      } catch (err) {
        // The draft is not there to be written to. Anything else is asked
        // again next second: the writing goes on whatever this window hears.
        if (on && err?.status === 404) await took({ run: null }, "poll");
      } finally {
        waiting = false;
      }
    }, POLL_EVERY);
    return () => {
      on = false;
      clearInterval(tick);
    };
  }, [running, draftId, gone, took]);

  const begin = async (replace) => {
    if (pressed.current || !ready || runNow.current) return undefined;
    pressed.current = true;
    setBusy(true);
    setTold(null);
    // The line about the answer before this one has been read.
    onDraft();
    // As they are at the press. For a provider these are the two the text
    // on screen was fetched for, with the mark that text came with; what is
    // typed after the press is not sent. Enio's model is shown no text, so
    // there is no mark to name.
    const asked = { by: chosen.id, description, ...(cloud && shown?.shown ? { shown: shown.shown } : {}) };
    try {
      // The request names a revision, so the agent holds what was typed
      // first. When it cannot, the editor's own line says why.
      if (!(await flush()) || gone.current) {
        setAsking(false);
        return setTold({ text: "Not drafted: what is below could not be saved first.", bad: true });
      }
      await forgetting.current;
      const started = await startAuthor(draftId, { rev: revRef.current, ...asked, ...(replace ? { replace: true } : {}) });
      askedText.current = asked.description;
      setAsking(false);
      return await took({ run: started }, "start");
    } catch (err) {
      const code = err?.body?.error?.code ?? err?.body?.code;
      // The draft holds something this window did not know of.
      if (code === "has_content" && !replace) return setAsking(true);
      setAsking(false);
      if (code === "busy" || code === "held") {
        // One is already writing this draft, started somewhere else; or
        // its answer is waiting, and this window had not heard. Either is
        // read and shown as what it is, with its own buttons.
        const body = await authorRun(draftId).catch(() => null);
        if (body?.run) return took(body, "start");
      }
      if (code === "stale") {
        await land(err.body?.draft ?? (await getDraft(draftId).catch(() => null)));
        return setTold({ text: MOVED, bad: true });
      }
      if (code === "changed") {
        // Nothing was sent: what would be sent is no longer the text in
        // the box. The box asks for it again, and the button is off until
        // that one is on screen, so the keyboard leaves it for this line.
        keyboardAway();
        setPreview(null);
        setRetries((n) => n + 1);
        return setTold({ text: said(err), bad: true });
      }
      // By the code, not the sentence: the agent's own words for a key
      // that is not there are not a provider's.
      const noKey = code === "no_author" && asked.by !== ENIO.id;
      if (noKey) {
        // Who writes is read again, and with the key gone it is Enio. The
        // keyboard leaves Draft first: a second Return there would be a
        // press on Enio that nobody chose.
        keyboardAway();
        setListed((n) => n + 1);
      }
      return setTold({ text: said(err), bad: true, keys: noKey || (asked.by !== ENIO.id && KEY_TROUBLE.test(said(err))) });
    } finally {
      pressed.current = false;
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (pressed.current) return;
    pressed.current = true;
    // Drawn as off until all of it is done, not only refused: a press on
    // Draft made meanwhile would otherwise do nothing and show nothing.
    setBusy(true);
    try {
      await cancelAuthor(draftId);
      // The answer arrived while the cancel was on its way, and has been
      // taken: there is nothing left to say was stopped.
      if (runNow.current?.status !== "running") return;
      keyboardAway();
      show(null);
      setTold({ text: "Stopped." });
      await forget();
      // It may also have finished before the cancel reached the agent. The
      // draft is then its answer, and this window is showing the one before.
      const draft = await getDraft(draftId).catch(() => null);
      if (await land(draft, true)) setTold({ text: "It had already finished, so its draft is below." });
    } catch (err) {
      setTold({ text: `Not stopped: ${said(err)}`, bad: true });
    } finally {
      pressed.current = false;
      setBusy(false);
    }
  };

  const useIt = async () => {
    if (pressed.current) return;
    pressed.current = true;
    setBusy(true);
    try {
      if (!(await flush()) || gone.current) {
        setTold({ text: "Not used: what is below could not be saved first.", bad: true });
        return;
      }
      // `over` is as the button read when it was pressed: with things
      // below, the press was on "Replace with its answer".
      const draft = await takeAuthored(draftId, revRef.current, over);
      forget();
      keyboardAway();
      show(null);
      setTold({ text: "Its answer is below. Read it through: nothing is an app until you add it." });
      await land(draft, true);
      typedSince();
    } catch (err) {
      const code = err?.body?.error?.code;
      if (err?.status === 409 && code === "has_content") {
        // The draft has things this window did not count, and the press
        // did not say replace. Nothing was replaced. The button now says
        // what the next press does, so the keyboard leaves it for this
        // line: a second Return must not be that press.
        keyboardAway();
        setMustReplace(runNow.current?.startedAt ?? 0);
        setTold({ text: said(err) });
      } else if (err?.status === 409) {
        // Changed again, somewhere else, since the save just made. The
        // answer is still held, and the press is theirs to make again:
        // again, because what is below is now something they have not
        // read, and the button may have become the one that replaces it.
        keyboardAway();
        await land(err.body?.draft ?? (await getDraft(draftId).catch(() => null)));
        setTold({ text: "The draft changed again. Check it below, then choose once more.", bad: true });
      } else if (err?.status === 404) {
        keyboardAway();
        show(null);
        setTold({ text: "Its answer is no longer there. Draft again.", bad: true });
      } else if (code === "failed") {
        // The draft could not be written, and the answer is still held:
        // both buttons stay. The sentence is the agent's, which is also
        // what the held line says from now on.
        if (runNow.current) show({ ...runNow.current, error: said(err) });
        setTold({ text: said(err), bad: true });
      } else {
        setTold({ text: `Not used: ${said(err)}`, bad: true });
      }
    } finally {
      pressed.current = false;
      setBusy(false);
    }
  };

  const discardIt = async () => {
    if (pressed.current) return;
    pressed.current = true;
    setBusy(true);
    try {
      await cancelAuthor(draftId);
      keyboardAway();
      show(null);
      setTold({ text: "Its answer was discarded." });
    } catch (err) {
      setTold({ text: `Not discarded: ${said(err)}`, bad: true });
    } finally {
      pressed.current = false;
      setBusy(false);
    }
  };

  const writer = run?.name || "Enio";
  // A held run that carries a sentence is held because its answer could
  // not be saved, and the draft did not change: the sentence is shown. And
  // the answer replaces the things a draft has, which is said wherever
  // there are any: it is the one way a model's design goes over things
  // made by hand, and it was the one place that did not say so.
  const heldLine = held ? `${run.error || `The draft changed while ${writer} was writing.`}${over ? " Using its answer replaces the things below." : ""}` : "";
  const line = told?.text ?? (running ? `${writer} is writing it.` : heldLine);
  const bad = told ? Boolean(told.bad) : held && Boolean(run.error);
  const big = "pointer-coarse:h-10 pointer-coarse:px-4";
  // Switched off for the length of a press without `disabled`: a button
  // that is disabled while it has the keyboard gives the keyboard up.
  const during = busy ? { "aria-disabled": true } : {};

  return (
    <section className="flex flex-col gap-3" data-testid="editor-describe">
      {/* No heading: the switch above this says "Describe it". */}
      <p className={HELP}>Say what the app should keep track of, and a first draft is written for you to change.</p>
      <div className="flex flex-col gap-1">
        <textarea
          className={cn(INPUT, "min-h-20 resize-y")}
          rows={3}
          maxLength={DESCRIPTION_MAX}
          value={description}
          placeholder="What should this app keep track of? For example: the books I read, when I finished each and who I lent it to."
          aria-label="Describe the app"
          // Where a new app starts. The name used to take the keyboard, and
          // the name is what a draft writes: a person who typed one first
          // had then described the app twice. With things already there the
          // name has it, as before.
          autoFocus={!hasThings}
          onChange={(e) => describe(e.target.value)}
          ref={box}
          data-testid="author-description"
        />
        {description.length > COUNT_FROM && (
          <p className={cn(HELP, "text-right")} aria-live="polite">
            {description.length} of {DESCRIPTION_MAX}
          </p>
        )}
        {unkept && (
          <p className="flex flex-wrap items-center gap-2 text-xs text-destructive" role="status" data-testid="author-unkept">
            <span className="min-w-0 flex-1">What you typed here is not saved yet: {unkept}</span>
            {/* The button goes when it works, so the keyboard goes back to
                the box it was about. */}
            <Button size="sm" variant="outline" className={SMALL_BUTTON} onClick={async () => !(await keep()) && box.current?.focus()}>
              Try again
            </Button>
          </p>
        )}
      </div>

      <WrittenBy writer={chosen} testid="author-by" />

      {cloud && (
        <div className="flex flex-col gap-1.5">
          {/* The model is named here, where the line wraps. The menu above
              cuts a long name at a phone's width, and what was left read as
              another model. */}
          <p className={HELP} data-testid="author-sends">
            This sends the text below to {chosen.name} ({chosen.model}), with your key. Nothing else leaves this computer.
          </p>
          {previewError ? (
            <p className="flex flex-wrap items-center gap-2 text-xs text-destructive">
              <span className="min-w-0 flex-1">The text could not be shown, so nothing can be sent: {previewError}</span>
              <Button size="sm" variant="outline" className={SMALL_BUTTON} ref={retryRef} onClick={() => setRetries((n) => n + 1)}>
                Try again
              </Button>
            </p>
          ) : blank(description) ? (
            <p className={HELP}>The text shows here once there is a description.</p>
          ) : (
            // What was fetched for an earlier description stays, dimmed,
            // until the one for this description arrives. The button is off
            // for exactly as long.
            <pre
              className={cn("max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/30 p-2 font-sans text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring", !shown && "opacity-50")}
              tabIndex={0}
              aria-label={`The text sent to ${chosen.name}`}
              aria-busy={!shown}
              ref={outgoing}
              data-testid="author-outgoing"
            >
              {shown?.text ?? preview?.text ?? "…"}
            </pre>
          )}
        </div>
      )}

      <div className="flex flex-col gap-2" ref={actions}>
        {/* It can take the keyboard (see keyboardAway) and is not a stop
            for Tab. It comes first so that Tab from it goes on to the
            buttons it is about. With nothing to say it is not drawn. */}
        <p
          className={cn("text-xs outline-none empty:hidden", bad ? "text-destructive" : "text-muted-foreground")}
          role="status"
          tabIndex={-1}
          ref={status}
          data-testid="author-status"
        >
          {line}
        </p>
        {told?.keys && (
          <Button size="sm" variant="outline" className={cn(big, "self-start")} onClick={openKeys}>
            Cloud model keys…
          </Button>
        )}

        {held && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" className={cn(big, "aria-disabled:opacity-50")} onClick={useIt} data-testid="author-use" {...during}>
              {over ? "Replace with its answer" : "Use its answer"}
            </Button>
            <Button size="sm" variant="ghost" className={big} onClick={discardIt} data-testid="author-discard">
              Discard it
            </Button>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            className={cn(big, "aria-disabled:opacity-50")}
            // Off while an answer is held: starting again would throw away
            // one that was asked for, and maybe paid for, without a word.
            disabled={running || held || asking || !ready}
            ref={draftAsker}
            onClick={() => (hasThings ? (onDraft(), setAsking(true)) : begin(false))}
            data-testid="author-draft"
            {...during}
          >
            {running ? (
              <>
                <Spinner className="size-3.5" aria-hidden="true" /> Drafting…
              </>
            ) : cloud ? (
              `Draft with ${chosen.name}`
            ) : (
              "Draft"
            )}
          </Button>
          {running && (
            <Button size="sm" variant="ghost" className={big} onClick={cancel} data-testid="author-cancel">
              Cancel
            </Button>
          )}
        </div>

        {asking && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="min-w-40 flex-1">This replaces what is below.</span>
            <Button
              size="sm"
              variant="destructive"
              className={cn(SMALL_BUTTON, "aria-disabled:opacity-50")}
              disabled={!ready}
              onClick={() => begin(true)}
              data-testid="author-replace"
              {...during}
            >
              Replace
            </Button>
            {/* Keep has the keyboard, as where a draft is discarded: a
                second Return must not replace what was made by hand. */}
            <Button size="sm" variant="ghost" className={SMALL_BUTTON} autoFocus onClick={() => !pressed.current && setAsking(false)}>
              Keep
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

/* ───────────── describe the change ─────────────
 *
 * A change to an app that exists, said in a sentence. Enio's own model
 * makes it, on the working copy and nowhere else: what comes back is the
 * page below as it then is, to be read, changed by hand, and reviewed like
 * any other change. Nothing here approves anything.
 *
 * Written by whoever answers the conversation, as a new app is: Enio's own
 * model, or the cloud model turned on for chat. A line says who, and with a
 * provider the line under it says what leaves: the request and the names of
 * what the app keeps, never a record.
 *
 * The page below cannot be typed into while the change is being made (the
 * editor holds it): the answer is the whole working copy, and a word typed
 * meanwhile would be typed over.
 */

// The agent's cap on what it reads of one (src/apps/revise-app.ts).
const INSTRUCTION_MAX = 400;
const CHANGE_MOVED = "This was changed somewhere else, so nothing was changed here. Check it below, then say it again.";

function DescribeChange({ draftId, gone, revRef, flush, land, holding, onHold, stopRef }) {
  const chosen = useWriter();
  const cloud = chosen.kind === "api";
  const [instruction, setInstruction] = useState("");
  const [busy, setBusy] = useState(false);
  // { text, bad? }: the last thing to tell the person, and what the agent
  // had to say about the change it made.
  const [told, setTold] = useState(null);
  const [notes, setNotes] = useState([]);
  // One press at a time. A ref, because Return arrives twice before the
  // draw that would have switched the button off.
  const pressed = useRef(false);
  const breaker = useRef(null);
  const boxRef = useRef(null);
  // The editor can stop the request (leaving is Cancel first), and so does
  // this going off the screen any other way: nobody is left to read the
  // answer, and the agent lets go of the model when the request closes.
  useEffect(() => {
    if (!stopRef) return undefined;
    stopRef.current = () => breaker.current?.abort();
    return () => {
      breaker.current?.abort();
      stopRef.current = null;
    };
  }, [stopRef]);

  const go = async () => {
    const text = squash(instruction);
    if (pressed.current || !text || holding) return;
    pressed.current = true;
    setBusy(true);
    onHold("describe");
    setTold(null);
    setNotes([]);
    const stop = (breaker.current = new AbortController());
    try {
      // The request names a revision, so the agent holds what was typed
      // first. When it cannot, the editor's own line says why.
      if (!(await flush()) || gone.current) return setTold({ text: "Not changed: what is below could not be saved first.", bad: true });
      const answer = await reviseChange(draftId, revRef.current, text, stop.signal, chosen.id);
      await land(answer.draft, true);
      setNotes(answer.notes);
      setInstruction("");
      return setTold({ text: "Changed below. Read it through: nothing changes in the app until you review it and approve." });
    } catch (err) {
      if (stop.signal.aborted) {
        // It may have finished before the cancel reached the agent. The
        // working copy then holds its change, and this page the one before.
        const draft = await getDraft(draftId).catch(() => null);
        return setTold({ text: (await land(draft, true)) ? "It had already finished, so its change is below." : "Stopped." });
      }
      if (err?.status === 409) {
        await land(err.body?.draft ?? (await getDraft(draftId).catch(() => null)));
        return setTold({ text: CHANGE_MOVED, bad: true });
      }
      // The agent's own sentence: what this cannot do yet, or that the
      // model could not work the change out.
      return setTold({ text: said(err), bad: true });
    } finally {
      pressed.current = false;
      breaker.current = null;
      setBusy(false);
      onHold("");
    }
  };

  const big = "pointer-coarse:h-10 pointer-coarse:px-4";
  return (
    <section className="flex flex-col gap-3" data-testid="editor-describe-change">
      <div>
        <h3 className={HEADING}>Describe the change</h3>
        <p className={cn(HELP, "mt-1")}>Say what should be different, and Enio makes that change below for you to read. Or make it by hand. Nothing changes in the app until you review it and approve.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          className={cn(INPUT, "min-w-40 flex-1")}
          value={instruction}
          maxLength={INSTRUCTION_MAX}
          placeholder="Add a rating to books"
          aria-label="Describe the change"
          ref={boxRef}
          // Where the keyboard starts on a working copy, as the name is on
          // a new app: the name and every box above the things are switched
          // off here, and with nothing taking it the keyboard was left on
          // the dialog itself. Under a review opened without the editor
          // this is not drawn, and takes nothing.
          autoFocus
          // Read-only and not disabled while it is made: the field keeps
          // the keyboard, and the sentence stays to be read beside the wait.
          readOnly={busy}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && go()}
          data-testid="change-describe"
        />
        <Button
          size="sm"
          className={cn(big, "aria-disabled:opacity-50")}
          disabled={blank(instruction) && !busy}
          onClick={go}
          data-testid="change-describe-go"
          {...(busy || holding ? { "aria-disabled": true } : {})}
        >
          {busy ? (
            <>
              <Spinner className="size-3.5" aria-hidden="true" /> Changing…
            </>
          ) : (
            "Change"
          )}
        </Button>
        {busy && (
          <Button
            size="sm"
            variant="ghost"
            className={big}
            onClick={() => {
              // This button goes with the wait, so the box has the keyboard
              // first: the sentence is still in it, to say again or change.
              boxRef.current?.focus();
              breaker.current?.abort();
            }}
            data-testid="change-describe-cancel"
          >
            Cancel
          </Button>
        )}
      </div>
      <WrittenBy writer={chosen} testid="change-by" />
      {cloud && (
        <p className={HELP} data-testid="change-sends">
          This sends what you type here and the names of what this app keeps (its things, their fields and their options) to {chosen.name} ({chosen.model}), with your key. No record leaves this computer.
        </p>
      )}
      <p className={cn("text-xs empty:hidden", told?.bad ? "text-destructive" : "text-muted-foreground")} role="status" data-testid="change-describe-status">
        {told?.text ?? (busy ? `${cloud ? chosen.name : "Enio"} is working it out.` : "")}
      </p>
      {notes.map((note, i) => (
        <p key={`${i}:${note}`} className={HELP}>
          {note}
        </p>
      ))}
    </section>
  );
}

/* ───────────── the review ─────────────
 *
 * What approving a working copy would do to the app, before it is done.
 * Every line here is the agent's: it compared the app as it is with the
 * working copy as it stands, counted the rows each change touches, and
 * wrote the sentences. This only lays them out, so what is read is what
 * Approve then names (the preview's `digest`). A preview with refusals has
 * no Approve at all, and one that would change nothing has nothing to
 * approve.
 *
 * `moved` counts the times Approve was answered with a newer preview: what
 * was read was no longer what would happen, so nothing was done, and the
 * new one is drawn with a line saying so. That line takes the keyboard,
 * because Approve is still under it and a second Return must not approve
 * what has not been read.
 *
 * `direct` is a review that was opened without the editor (the undo of the
 * last change). The way out of that one is not to edit, it is to not undo,
 * which discards the working copy: left behind, it would sit on the app as
 * changes not applied, and stop the next Undo.
 */

const STATUS_WORD = { added: "Added", changed: "Changed", removed: "Removed", kept: "Kept" };
const STATUS_TONE = {
  added: "text-emerald-700 [@media(prefers-color-scheme:dark)]:text-emerald-400",
  changed: "text-amber-700 [@media(prefers-color-scheme:dark)]:text-amber-400",
  removed: "text-destructive",
  kept: "text-muted-foreground",
};

function ChangeReview({ preview, name, thingName, moved, error, approving, direct, onApprove, onBack, onDrop }) {
  const [head, toHead] = useFocusAfter();
  const [dropping, setDropping] = useState(false);
  // On opening, and again each time a newer preview replaced the one read.
  useEffect(() => toHead(), [moved, toHead]);

  const rows = preview.rows ?? [];
  const refusals = preview.refusals ?? [];
  const kept = preview.kept ?? 0;
  const forms = preview.forms ?? 0;
  // By thing, in the order the agent sent them. What belongs to no thing
  // (the guide, what the app uses) is the app's own.
  const groups = [];
  for (const row of rows) {
    const key = row.thing ?? "";
    let group = groups.find((g) => g.key === key);
    if (!group) groups.push((group = { key, rows: [] }));
    group.rows.push(row);
  }
  const canApprove = refusals.length === 0 && !preview.nothing;
  const big = "pointer-coarse:h-10 pointer-coarse:px-4";

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3" data-testid="change-review" aria-label={`Changes to ${name}`}>
      <div className="-mr-2 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-2">
        <div className="flex flex-col gap-1 outline-none" tabIndex={-1} ref={head}>
          {moved > 0 && (
            <p className="text-sm font-medium" role="status" data-testid="change-moved">
              Something changed while you were reading. Here it is again.
            </p>
          )}
          <p className="text-sm" data-testid="change-head">
            {preview.nothing
              ? `This would change nothing in ${name}.`
              : preview.undo
                ? `Undoing the last change to ${name} would do this. Nothing has been changed yet.`
                : `Approving would do this to ${name}. Nothing has been changed yet.`}
          </p>
        </div>

        {groups.map((group) => (
          <div key={group.key} className="flex flex-col gap-2" data-testid="change-group">
            <h3 className={HEADING}>{(group.key && thingName(group.key)) || (group.key ? "Another thing" : "The app")}</h3>
            <ul className="flex flex-col gap-2">
              {group.rows.map((row, i) => (
                <li key={`${i}:${row.kind}:${row.field ?? ""}`} className="flex flex-col gap-1 rounded-md border px-3 py-2" data-testid="change-row" data-status={row.status}>
                  <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
                    <span className={cn("shrink-0 text-xs font-medium", STATUS_TONE[row.status])}>{STATUS_WORD[row.status] ?? row.status}</span>
                    {/* break-words: a name with no space in it is as long as
                        it likes, and unbroken it pushed the row past the
                        edge at a phone's width. */}
                    {row.status === "changed" && row.before && row.after ? (
                      <>
                        <span className="min-w-0 break-words text-muted-foreground">{row.before}</span>
                        <span aria-hidden="true">→</span>
                        <span className="sr-only">becomes</span>
                        <span className="min-w-0 break-words">{row.after}</span>
                      </>
                    ) : (
                      <span className="min-w-0 break-words">{row.status === "removed" ? (row.before ?? row.after) : (row.after ?? row.before)}</span>
                    )}
                  </p>
                  {row.data && (
                    <p className="text-xs" data-testid="change-data">
                      {row.data}
                    </p>
                  )}
                  {(row.also ?? []).map((line, n) => (
                    <p key={`${n}:${line}`} className={HELP} data-testid="change-also">
                      <span className="font-medium">Also:</span> {line}
                    </p>
                  ))}
                </li>
              ))}
            </ul>
          </div>
        ))}

        {(kept > 0 || forms > 0) && (
          <div className="flex flex-col gap-1">
            {kept > 0 && (
              <p className={HELP} data-testid="change-kept">
                {kept === 1 ? "1 thing stays as it is." : `${kept} things stay as they are.`}
              </p>
            )}
            {forms > 0 && (
              <p className="text-xs" data-testid="change-forms">
                {forms === 1 ? "1 form waiting in a conversation will be put away." : `${forms} forms waiting in conversations will be put away.`}
              </p>
            )}
          </div>
        )}

        {refusals.length > 0 && (
          <div className="rounded-md border border-destructive/30 px-3 py-2" data-testid="change-refusals">
            <p className="text-xs font-medium text-destructive">This cannot be approved as it is</p>
            <ul className="mt-1 flex flex-col gap-1 text-xs text-destructive">
              {refusals.map((reason, i) => (
                <li key={`${i}:${reason}`}>{reason}</li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
        {direct ? (
          <Button
            size="sm"
            variant="ghost"
            className={cn("-ml-3", big)}
            disabled={approving || dropping}
            onClick={() => {
              setDropping(true);
              Promise.resolve(onDrop()).finally(() => setDropping(false));
            }}
            data-testid="change-drop"
          >
            {preview.undo ? "Don't undo" : "Discard changes"}
          </Button>
        ) : (
          <Button size="sm" variant="ghost" className={cn("-ml-3", big)} disabled={approving} onClick={onBack} data-testid="change-back">
            Back to editing
          </Button>
        )}
        {/* Off for the length of the press without `disabled`: the button
            has the keyboard, and would give it up to the page. */}
        {canApprove && (
          <Button size="sm" className={cn(big, "aria-disabled:opacity-50")} onClick={() => !dropping && onApprove()} data-testid="change-approve" {...(approving || dropping ? { "aria-disabled": true } : {})}>
            {approving ? "Approving…" : "Approve"}
          </Button>
        )}
      </div>
    </section>
  );
}

/* ───────────── data for the app ───────────── */

/** `existing` is a thing of an app that is being changed: it keeps what it
 *  is called and what its rows are called by, and it cannot be removed.
 *  `existingField` says the same of one of its fields, `onTakeOut` hears a
 *  field leave, and `gone` are the fields that can be put back. */
function Thing({ thing, others, types, caps, bringsContacts, onChange, onRemove, existing = false, existingField = () => false, onTakeOut, gone = [] }) {
  const [confirming, setConfirming] = useState(false);
  const removeAsker = useAsker(confirming);
  const [addFieldRef, toAddField] = useFocusAfter();
  const one = thing.singular.trim() || "thing";
  const many = thing.plural.trim() || "things";
  const named = !blank(thing.singular) && !blank(thing.plural);
  const full = Boolean(caps.fields) && thing.fields.length >= caps.fields;
  const set = (key) => (e) => {
    const value = e.target.value;
    onChange((t) => ({ ...t, [key]: value }));
  };
  const setField = (key, fn) => onChange((t) => ({ ...t, fields: t.fields.map((f) => (f._key === key ? fn(f) : f)) }));
  const removeField = (field) =>
    onChange((t) => ({ ...t, fields: t.fields.filter((f) => f._key !== field._key), calledBy: field.id && t.calledBy === field.id ? null : t.calledBy }));
  const addField = () => onChange((t) => ({ ...t, fields: [...t.fields, { id: "", label: "", type: "text", required: false, _key: mint(), _new: true }] }));

  return (
    <div className="flex flex-col gap-3 rounded-lg border p-3" data-testid="editor-thing" data-thing={thing.id || undefined}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="flex min-w-36 flex-1 items-center gap-2">
          <span className="shrink-0 text-muted-foreground">A</span>
          <input className={INPUT} value={thing.singular} placeholder="book" autoCapitalize="none" autoFocus={Boolean(thing._new)} disabled={existing} aria-label="What one of them is called" onChange={set("singular")} />
        </label>
        <label className="flex min-w-36 flex-1 items-center gap-2">
          <span className="shrink-0 text-muted-foreground">many</span>
          <input className={INPUT} value={thing.plural} placeholder="books" autoCapitalize="none" disabled={existing} aria-label="What several of them are called" onChange={set("plural")} />
        </label>
        {/* Not there for a thing the app already has: its rows would be
            rows of nothing. */}
        {!existing && (
          <Button
            size="icon"
            variant="ghost"
            className={ICON_BUTTON}
            title={thing.plural.trim() ? `Remove ${many}` : "Remove this thing"}
            aria-label={thing.plural.trim() ? `Remove ${many}` : "Remove this thing"}
            ref={removeAsker}
            // A card with nothing in it goes at once; one with fields asks.
            onClick={() => (thing.fields.length > 0 ? setConfirming(true) : onRemove())}
          >
            <Trash2 className="size-3.5" />
          </Button>
        )}
      </div>
      {confirming && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="min-w-40 flex-1">
            Remove {many} and {thing.fields.length === 1 ? "its field" : `its ${thing.fields.length} fields`}?
          </span>
          <Button size="sm" variant="destructive" className={SMALL_BUTTON} onClick={onRemove}>
            Remove
          </Button>
          <Button size="sm" variant="ghost" className={SMALL_BUTTON} autoFocus onClick={() => setConfirming(false)}>
            Keep
          </Button>
        </div>
      )}

      <div className="flex flex-col gap-1">
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">A {one} is called by its</span>
          <select
            className={cn(INPUT, "w-auto min-w-40 flex-1")}
            value={thing.calledBy ?? ""}
            disabled={existing}
            onChange={(e) => {
              const value = e.target.value || null;
              onChange((t) => ({ ...t, calledBy: value }));
            }}
          >
            <option value="">nothing, these are entries</option>
            {thing.fields
              .filter((f) => f.id && !blank(f.label) && (canName(f) || f.id === thing.calledBy))
              .map((f) => (
                <option key={f._key} value={f.id}>
                  {f.label}
                </option>
              ))}
          </select>
        </label>
        <p className={HELP}>Things with a name are told apart by that field. Entries are each their own row, even when two look the same.</p>
      </div>

      {thing.fields.length > 0 && (
        <div className="flex flex-col gap-2">
          {thing.fields.map((field) => (
            <Field
              key={field._key}
              field={field}
              one={one}
              called={Boolean(field.id) && thing.calledBy === field.id}
              others={others}
              types={types}
              optionCap={caps.options}
              bringsContacts={bringsContacts}
              existing={existingField(field)}
              onChange={(fn) => setField(field._key, fn)}
              onRemove={() => {
                onTakeOut?.(field);
                removeField(field);
                toAddField();
              }}
            />
          ))}
        </div>
      )}
      {gone.map((was) => (
        <p key={was.id} className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid="editor-removed-field">
          <span className="min-w-40 flex-1">{was.line}</span>
          <Button size="sm" variant="outline" className={SMALL_BUTTON} disabled={full} title={full ? atMost(caps.fields, "fields") : undefined} onClick={was.putBack}>
            Put back
          </Button>
        </p>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" className="pointer-coarse:h-10 pointer-coarse:px-4" disabled={!named || full} onClick={addField} ref={addFieldRef} data-testid="editor-add-field">
          <Plus className="size-3.5" /> Add field
        </Button>
        {full && <span className={HELP}>{atMost(caps.fields, "fields")}</span>}
        {!named && <span className={HELP}>Say what one and several are called first.</span>}
      </div>
    </div>
  );
}

const KIND_STAYS = "A field's kind cannot be changed once the app has rows. Add a new field instead.";

/** `existing` is a field of an app that is being changed: the values rows
 *  hold under it were written as its kind, so the kind and what it points
 *  at stay. Its name, whether it is needed and its options are still free. */
function Field({ field, one, called, others, types, optionCap, bringsContacts, existing = false, onChange, onRemove }) {
  // What only one type has is not carried into another: a choice's options
  // mean nothing on a date.
  const retype = (type) =>
    onChange((f) => ({
      id: f.id,
      label: f.label,
      type,
      // A tick always has an answer (unticked is no), so there is nothing
      // for "needed" to ask of one, and the server never keeps it.
      required: type === "yes_no" ? false : f.required,
      _key: f._key,
      ...(type === "choice" || type === "choices" ? { options: f.options ?? [] } : {}),
      // With one other thing there is nothing to choose between.
      ...(type === "belongs_to" ? { to: f.to ?? (others.length === 1 ? others[0].id : undefined) } : {}),
      ...(type === "person" ? { fromContacts: Boolean(f.fromContacts) } : {}),
    }));
  const known = types.some((t) => t.id === field.type);

  return (
    <div className="flex flex-col gap-2 rounded-md border bg-muted/30 p-2" data-testid="editor-field">
      <div className="flex flex-wrap items-center gap-2">
        <input
          className={cn(INPUT, "min-w-40 flex-1")}
          value={field.label}
          placeholder="Field name"
          aria-label="Field name"
          autoFocus={Boolean(field._new)}
          onChange={(e) => {
            const value = e.target.value;
            onChange((f) => ({ ...f, label: value }));
          }}
        />
        {/* One group, so that when the row is too narrow for both, the
            name has a line and these three share the next: wrapped one by
            one, the remove button ended up on a line by itself. */}
        <div className="flex min-w-0 items-center gap-2">
          <select className={cn(INPUT, "w-auto shrink")} value={field.type} aria-label="Kind of field" disabled={existing} title={existing ? KIND_STAYS : undefined} onChange={(e) => retype(e.target.value)}>
            {!known && <option value={field.type}>{field.type}</option>}
            {types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
          {/* Not offered on a Yes / no: the server does not keep it there,
              so the box would untick itself at the next save. */}
          {field.type !== "yes_no" && (
            <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground pointer-coarse:min-h-10" title={called ? `A ${one} is called by this, so it is always needed.` : undefined}>
              <input
                type="checkbox"
                className={CHECK}
                checked={called || Boolean(field.required)}
                disabled={called}
                onChange={(e) => {
                  const required = e.target.checked;
                  onChange((f) => ({ ...f, required }));
                }}
              />
              needed
            </label>
          )}
          {/* What a row is called cannot leave an app whose rows are called
              by it. */}
          <Button
            size="icon"
            variant="ghost"
            className={ICON_BUTTON}
            title={existing && called ? `A ${one} is called by this, so it cannot be removed.` : "Remove field"}
            aria-label={`Remove ${field.label.trim() || "this field"}`}
            disabled={existing && called}
            onClick={onRemove}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>

      {hasOptions(field) && <Options options={field.options ?? []} cap={optionCap} onChange={(fn) => onChange((f) => ({ ...f, options: fn(f.options ?? []) }))} />}

      {field.type === "belongs_to" &&
        (others.length > 0 ? (
          <label className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>One of your</span>
            <select
              className={cn(INPUT, "w-auto min-w-32 flex-1")}
              value={field.to ?? ""}
              disabled={existing}
              title={existing ? KIND_STAYS : undefined}
              onChange={(e) => {
                const to = e.target.value || undefined;
                onChange((f) => ({ ...f, to }));
              }}
            >
              <option value="">choose…</option>
              {others.map((t) => (
                <option key={t._key} value={t.id}>
                  {t.plural || t.singular}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className={HELP}>Add another thing for this to belong to.</p>
        ))}

      {field.type === "person" && (
        <div className="flex flex-col gap-1">
          <label className="flex items-center gap-2 text-xs text-muted-foreground pointer-coarse:min-h-10">
            <input
              type="checkbox"
              className={CHECK}
              checked={Boolean(field.fromContacts)}
              disabled={existing}
              title={existing ? KIND_STAYS : undefined}
              onChange={(e) => {
                const fromContacts = e.target.checked;
                onChange((f) => ({ ...f, fromContacts }));
              }}
            />
            A person from your Contacts
          </label>
          {field.fromContacts && bringsContacts && <p className={HELP}>Adding this app adds Contacts too.</p>}
        </div>
      )}
    </div>
  );
}

function Options({ options, cap, onChange }) {
  const full = Boolean(cap) && options.length >= cap;
  const add = () => onChange((list) => [...list, { value: "", label: "", _key: mint(), _new: true }]);
  const setOption = (key, fn) => onChange((list) => list.map((o) => (o._key === key ? fn(o) : o)));
  const [addRef, toAdd] = useFocusAfter();
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {options.map((option) => (
        <span key={option._key} className="flex items-center rounded-md border bg-background focus-within:ring-1 focus-within:ring-ring">
          <input
            className="w-28 min-w-0 bg-transparent px-2 py-1 text-xs outline-none pointer-coarse:min-h-10 pointer-coarse:text-base"
            value={option.label}
            placeholder="Option"
            aria-label="Option"
            autoFocus={Boolean(option._new)}
            onChange={(e) => {
              const label = e.target.value;
              setOption(option._key, (o) => ({ ...o, label }));
            }}
            // Return goes on to the next one, as in any list being typed.
            onKeyDown={(e) => e.key === "Enter" && !blank(option.label) && !full && add()}
          />
          <button
            type="button"
            className="grid size-6 shrink-0 place-items-center rounded text-muted-foreground hover:text-foreground pointer-coarse:size-10"
            aria-label={`Remove ${option.label.trim() || "this option"}`}
            onClick={() => {
              onChange((list) => list.filter((o) => o._key !== option._key));
              toAdd();
            }}
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
      <Button size="sm" variant="ghost" className={SMALL_BUTTON} disabled={full} onClick={add} ref={addRef}>
        <Plus className="size-3" /> Add option
      </Button>
      {full && <span className={HELP}>{atMost(cap, "options")}</span>}
    </div>
  );
}

/* ───────────── views ───────────── */

function Views({ offers, views, cap, onChange }) {
  const full = Boolean(cap) && views.length >= cap;
  const setView = (id, fn) => onChange((list) => list.map((v) => (v.id === id ? fn(v) : v)));
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h3 className={HEADING}>Views</h3>
        <p className={cn(HELP, "mt-1")}>
          {offers.length > 0 ? "The lists the app opens on, and what Enio answers a question from. Tick the ones you want." : "The lists this app can show appear here once it keeps something."}
        </p>
      </div>
      {offers.map((offer) => {
        // What is ticked is what was typed here, not what the last answer
        // said: a tick has to show the moment it is made.
        const mine = views.find((v) => v.id === offer.id);
        return (
          <div key={offer.id} className="flex items-start gap-2" data-testid="editor-view">
            {/* Level with the middle of the field beside it. For a finger
                the label is a box as tall as that field with the tick in
                its middle: bare, the tick was 20 across with nothing else
                to press, beside a field that took the miss. */}
            <label className="mt-[9px] grid shrink-0 place-items-center pointer-coarse:mt-0 pointer-coarse:size-10">
              <input
                type="checkbox"
                className={CHECK}
                checked={Boolean(mine)}
                disabled={!mine && full}
                aria-label={`Show ${mine?.label || offer.defaultLabel}`}
                onChange={(e) => {
                  const on = e.target.checked;
                  onChange((list) => (on ? (list.some((v) => v.id === offer.id) ? list : [...list, picked(offer)]) : list.filter((v) => v.id !== offer.id)));
                }}
              />
            </label>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  className={cn(INPUT, "min-w-40 flex-1")}
                  value={mine?.label ?? ""}
                  placeholder={offer.defaultLabel}
                  disabled={!mine}
                  aria-label={`What ${offer.defaultLabel} is called`}
                  onChange={(e) => {
                    const label = e.target.value;
                    setView(offer.id, (v) => ({ ...v, label }));
                  }}
                />
                {offer.template === "quiet" && (
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    after
                    <Days value={mine?.days ?? offer.days ?? 30} disabled={!mine} onChange={(days) => setView(offer.id, (v) => ({ ...v, days }))} />
                    days
                  </label>
                )}
              </div>
              {offer.description && <p className={HELP}>{offer.description}</p>}
            </div>
          </div>
        );
      })}
      {full && <p className={HELP}>{atMost(cap, "views")}</p>}
    </section>
  );
}

/** A number being typed passes through values that are not one (nothing,
 *  then "4" on the way to "45"), so the text is held here and the design
 *  is given only a whole number of days it can keep. */
function Days({ value, disabled, onChange }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <input
      type="number"
      inputMode="numeric"
      min={1}
      max={3650}
      className={cn(INPUT, "w-20")}
      value={text}
      disabled={disabled}
      aria-label="Days"
      onChange={(e) => {
        setText(e.target.value);
        const days = Number(e.target.value);
        if (Number.isInteger(days) && days >= 1 && days <= 3650) onChange(days);
      }}
      onBlur={() => setText(String(value))}
    />
  );
}

/* ───────────── how you will ask ───────────── */

function Asking({ design, floor, cap, locked = false, onExample, onWords }) {
  const [word, setWord] = useState("");
  const own = design.words ?? [];
  // The app's own nouns are words of it whatever a person adds or removes.
  const fixed = floor.filter((w) => !own.includes(w));
  const full = Boolean(cap) && fixed.length + own.length >= cap;
  const [wordRef, toWord] = useFocusAfter();
  const addWord = () => {
    const next = squash(word).toLowerCase();
    setWord("");
    if (next && !full) onWords((list) => (list.includes(next) ? list : [...list, next]));
  };
  return (
    <section className="flex flex-col gap-3">
      <h3 className={HEADING}>How you will ask</h3>
      <label className="flex flex-col gap-1.5">
        <span className={HELP}>One thing you would say to this app</span>
        <input className={INPUT} value={design.example ?? ""} placeholder="I finished Dune last night" disabled={locked} onChange={onExample} data-testid="editor-example" />
        {!locked && <span className={HELP}>Needed before the app can be added: it is how Enio learns to send a message like it to this app.</span>}
      </label>
      <div className="flex flex-col gap-1.5">
        <span className={HELP}>Words that mean a message is about this app</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {fixed.map((w) => (
            <span key={w} className="rounded-full bg-secondary px-2 py-0.5 text-xs text-secondary-foreground" title="From what the app keeps">
              {w}
            </span>
          ))}
          {own.map((w) => (
            <span key={w} className="flex items-center gap-0.5 rounded-full border py-0.5 pl-2 pr-0.5 text-xs">
              {w}
              <button
                type="button"
                className="grid size-4 place-items-center rounded-full text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-60 pointer-coarse:size-10"
                aria-label={`Remove ${w}`}
                disabled={locked}
                onClick={() => {
                  onWords((list) => list.filter((x) => x !== w));
                  toWord();
                }}
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
          <input
            className={cn(INPUT, "w-32")}
            value={word}
            placeholder="Add a word"
            aria-label="Add a word"
            autoCapitalize="none"
            disabled={full || locked}
            ref={wordRef}
            onChange={(e) => (/,$/.test(e.target.value) ? addWord() : setWord(e.target.value))}
            onKeyDown={(e) => e.key === "Enter" && addWord()}
            onBlur={addWord}
          />
        </div>
        {full && !locked && <span className={HELP}>{atMost(cap, "words")}</span>}
      </div>
    </section>
  );
}

/* ───────────── what the agent has to say about it ───────────── */

function Remarks({ flags, notes, issues, where, before = "Before this can be added" }) {
  if (flags.length + notes.length + issues.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      {flags.map((flag, i) => (
        <p key={`${i}:${flag.message}`} className={HELP}>
          {flag.message}
        </p>
      ))}
      {notes.map((note, i) => (
        <p key={`${i}:${note}`} className={HELP}>
          {note}
        </p>
      ))}
      {issues.length > 0 && (
        <div className="rounded-md border border-destructive/30 px-3 py-2" data-testid="editor-issues">
          <p className="text-xs font-medium text-destructive">{before}</p>
          <ul className="mt-1 flex flex-col gap-1 text-xs text-destructive">
            {issues.map((issue, i) => (
              <li key={`${i}:${issue.path}:${issue.message}`}>
                <span className="font-medium">{where(issue.path)}:</span> {issue.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
