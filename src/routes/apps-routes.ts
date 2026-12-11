import { rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody, sendJson } from "../http-util.js";
import { appsStatus } from "../computer-apps.js";
import { syncIndex } from "../apps/cross-index.js";
import { authorRun, authors, cancelAuthor, currentAuthor, previewAuthor, startAuthor, useProposal, type StartResult, type UseResult } from "../apps/author.js";
import { approveChange, mendInterrupted, previewChange, startUndo, type ApproveResult } from "../apps/change.js";
import { DRAFT_ID, NOT_OVER_A_CHANGE, addDraft, changeOf, createDraft, discardDraft, getDraft, listChanges, listDrafts, putBack, putBackField, deleteRemoved, removedDirOf, removedApps, saveDescription, saveDoes, saveDraft, startChange, viewDraft } from "../apps/drafts.js";
import { automationOf, deleteOwned, ownAutomation, ownedAt, scheduleOwned, unscheduleOwned } from "../apps/automation.js";
import { appById, collectionOf, forgetLoadedApps, homeName, homeOf, installApp, installedApps, loadApps, removeApp, shippedApps, type InstalledApp } from "../apps/manifest.js";
import { arrangedTable, readLayout, writeLayout } from "../apps/layout.js";
import {
  checkValues,
  closeAppData,
  countRows,
  createRow,
  currentValues,
  deleteRow,
  describeRow,
  getProposal,
  getRow,
  lastChange,
  pendingProposals,
  putAwayForm,
  rowsPointingAt,
  runQuery,
  settleProposal,
  titleOf,
  undoLast,
  updateRow,
  waitingFormsHolding,
  type Proposal,
  type Row,
} from "../apps/records.js";
import { KEEPER } from "../apps/keeper.js";
import { reviseApp } from "../apps/revise-app.js";
import { cannotChange, newestKept } from "../apps/versions.js";
import { currentModelId } from "../model-settings.js";
import { conversationExists, logMessage } from "../memory/store.js";
import { recordTurn } from "../memory/traces.js";
import { formWidget } from "../tools/records.js";
import type { RouteContext } from "./index.js";

/**
 * Enio's own apps, over the authed loopback: which are added, what each
 * holds, and its rows.
 *
 * Every write to a row is one of these routes, and nothing else is. A
 * tool fills a form in and stops (tools/records.ts); the row is written
 * here when a person presses Save, in a card or in the app's own window.
 * So is adding and removing an app: no tool reaches either.
 *
 * Making an app is here too (`/apps/drafts`): a draft is edited by saves
 * that each name the revision they were made from, and becomes an app only
 * on the press that posts to its `add`. What the answers hold is worked out
 * in apps/drafts.ts; this file only says which status a refusal is.
 *
 * A model can fill a draft in from a description (`/apps/drafts/:id/author`,
 * apps/author.ts). These routes are the only way to it: no tool, no step of
 * an automation and no schedule starts one. Who writes is named in every
 * start, and nothing here picks for the caller or tries a second writer
 * when the first fails. What a cloud model would be sent is what `preview`
 * answers, so the window can show it before the press that sends it.
 *
 * Changing an app that has rows is here as well, and it has the shape of
 * making one: the change is made on a working copy (a draft that names its
 * app), and the app itself is written by one press, `approve`, which names
 * the before and after the person was shown. What that before and after
 * is, and every check behind the press, is apps/change.ts. A change
 * described in words (`revise`, apps/revise-app.ts) is asked of Enio's own
 * model unless the press names a provider (`by`), and it only saves to the
 * working copy: it is reviewed and approved like a change made by hand. No
 * tool, no step of an automation and no schedule reaches any of these
 * either.
 *
 * Whoever holds the bearer token can read and change every row
 * (docs/remote-access.md says so). They can also start a draft or a
 * described change with a cloud model that holds a key, which sends the
 * description, or the request and the names of what the app keeps, with
 * that key, and change what an app keeps.
 */

/** The automation an app owned, deleted after the app. A failure here is
 *  logged and not said: the app is gone either way, and the automation is
 *  then an ordinary one under Automations, where it can be deleted. */
function forgetOwned(pipelineId: string, appId: string): void {
  try {
    deleteOwned(pipelineId);
  } catch (err) {
    console.error(`[apps] the automation of ${appId} could not be deleted with it: ${said(err)}`);
  }
}

const appView = (app: InstalledApp) => ({
  id: app.id,
  name: app.manifest.name,
  // What it does by itself, when it does anything: the automation it owns,
  // whether its schedule is on, and what its last runs said.
  automation: automationOf(app.id),
  // How many rows are its own: what deleting it would delete.
  records: countRows(app.id),
  description: app.manifest.description,
  icon: app.manifest.icon,
  // One more at every change that was approved. A window that drew an
  // older one may be showing fields the app no longer has.
  version: app.manifest.version,
  module: app.manifest.module ?? null,
  uses: app.manifest.uses.map((u) => ({ module: u.module, access: u.access, reason: u.reason ?? null })),
  collections: app.collections.map((c) => ({
    id: c.id,
    label: c.label,
    singular: c.singular,
    plural: c.plural,
    titleField: c.titleField ?? null,
    // Whether this app may change the collection's rows: what decides
    // whether its window shows New and Edit at all.
    access: homeOf(app, c.id)?.access ?? "read",
    fields: c.fields
      .filter((f) => !f.hidden)
      .map((f) => ({
        id: f.id,
        label: f.label,
        type: f.type,
        required: f.required,
        ...(f.type === "select" || f.type === "multiSelect" ? { options: f.options.map((o) => ({ value: o.value, label: o.label })) } : {}),
        ...(f.type === "reference" ? { collection: f.collection, many: f.many } : {}),
        ...(f.showWhen ? { showWhen: f.showWhen } : {}),
      })),
  })),
  views: app.views.map((v) => ({ id: v.id, label: v.label, description: v.description ?? null, collection: v.collection, type: v.type })),
  // How the person arranged its window, fitted to the app as it is now.
  // The window's own, kept beside the app: nothing a model reads (layout.ts).
  layout: readLayout(app),
  words: app.manifest.words,
  guide: app.guide,
});

/**
 * An app as the apps dialog lists it: with whether it can be changed here
 * (and the sentence when it cannot), the working copy of a change it has,
 * and whether its last change can be undone.
 *
 * Never allowed to throw: this is the dialog's one call, and an app whose
 * folder reads badly must not be what empties the list. `changes` is the
 * working copies there are, newest first, so two of one app (a folder
 * copied by hand) answer as the one touched last, which is the one
 * `startChange` hands back.
 */
const listedApp = (app: InstalledApp, changes: Array<{ id: string; app: string }> = listChanges()) => {
  let whyNot: string | null;
  let canUndo = false;
  try {
    whyNot = cannotChange(app);
    canUndo = whyNot === null && newestKept(app) !== null;
  } catch {
    whyNot = `${app.manifest.name} cannot be changed here.`;
  }
  return { ...appView(app), canChange: whyNot === null, whyNot, changing: changes.find((c) => c.app === app.id)?.id ?? null, canUndo };
};

const fail = (res: ServerResponse, status: number, message: string, code?: string): true => {
  sendJson(res, status, { error: { message, ...(code ? { code } : {}) } });
  return true;
};

/** What was thrown, for the log. Never for an answer. */
const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * The index brought in step after a press that moved a folder. It is
 * derived, and put right the next time it is read, so one that cannot be
 * written is not what happened to the app: thrown from here, the engine's
 * own line ("attempt to write a readonly database") was the whole answer
 * to an Add that had already said, in words a person can read, why it
 * failed.
 */
function indexed(): void {
  try {
    syncIndex();
  } catch (err) {
    console.error(`[apps] the list of what rows are called could not be brought up to date: ${said(err)}`);
  }
}

/** Which status each refusal to start a draft is. The window reads the
 *  code, since five of them share a status and want different things of
 *  the person: wait, look again, say that replacing is meant, use or
 *  discard the answer that waits, or read again what would be sent. */
const START_REFUSED: Record<Exclude<StartResult, { ok: true }>["code"], number> = {
  not_found: 404,
  empty: 400,
  no_author: 400,
  stale: 409,
  busy: 409,
  held: 409,
  has_content: 409,
  changed: 409,
  is_a_change: 400,
};

/** Which status each refusal to use a held answer is. */
const USE_REFUSED: Record<Exclude<UseResult, { ok: true }>["code"], number> = {
  not_found: 404,
  stale: 409,
  has_content: 409,
  invalid: 400,
  failed: 500,
};

/** Which status each refusal to approve a change is. Three carry more
 *  than their sentence: `moved` and `refused` the before and after as it
 *  is now, `stale` the working copy as it stands. */
const APPROVE_REFUSED: Record<Exclude<ApproveResult, { ok: true }>["code"], number> = {
  not_found: 404,
  stale: 409,
  moved: 409,
  refused: 400,
  failed: 500,
};

/** Whether a draft is the working copy of a change. Anything that would
 *  draft a whole app over one is refused here before any model is asked,
 *  the preview of what a cloud model would be sent included, with the
 *  sentence the save itself refuses with (drafts.ts). */
const isChange = (draft: string): boolean => Boolean(getDraft(draft)?.edits);

/**
 * Enio's model working out a described change, per working copy. Held so
 * that a copy discarded or approved meanwhile takes its writer with it, as
 * a draft does (`dropRun`): the answer would have nowhere to go, and the
 * model would be busy for nobody while the next message waits for it.
 */
const revising = new Map<string, Set<AbortController>>();
const stopRevising = (draft: string): void => {
  for (const control of revising.get(draft) ?? []) control.abort();
};

/** A draft that is gone has nobody to write for. Twice, because the first
 *  call stops a run that is going and leaves it to be read as cancelled,
 *  and the second forgets it. */
const dropRun = (draft: string): void => {
  cancelAuthor(draft);
  cancelAuthor(draft);
};

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

async function bodyOf(req: IncomingMessage): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse((await readBody(req)) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * The body of a request that starts something from it. `bodyOf` reads a
 * body that was too large or cut short as no body at all, which is right
 * where an empty body is itself refused, and wrong where it means "start
 * empty": a design that did not arrive would be answered with a blank
 * draft, saved. Null is a body that was sent and could not be read.
 */
async function sentBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  try {
    const text = (await readBody(req)).trim();
    if (!text) return {};
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return null;
  }
}

const valuesOf = (body: Record<string, unknown>): Record<string, unknown> =>
  body.values && typeof body.values === "object" && !Array.isArray(body.values) ? (body.values as Record<string, unknown>) : {};

const rowView = (app: InstalledApp, ref: string, row: Row) => {
  const collection = collectionOf(app, ref)!;
  return {
    id: row.id,
    collection: ref,
    title: titleOf(collection, row),
    // Only under the fields the app has now. A row keeps what it held under
    // a field that was taken out (records.ts), and a window handed that
    // would post it back with every edit of the row.
    values: currentValues(collection, row.data),
    fields: describeRow(app, ref, row),
    // What each reference in it is called, so a form can show a name for an id.
    titles: Object.fromEntries(
      collection.fields
        .filter((f) => f.type === "reference")
        .flatMap((f) => {
          const target = f.type === "reference" ? collectionOf(app, f.collection) : null;
          const ids = Array.isArray(row.data[f.id]) ? (row.data[f.id] as unknown[]) : [row.data[f.id]];
          return ids.flatMap((id) => {
            const other = target && f.type === "reference" && typeof id === "string" ? getRow(app, f.collection, id) : null;
            return other && target ? [[other.id, titleOf(target, other)] as const] : [];
          });
        }),
    ),
    related: rowsPointingAt(app, ref, row.id).map((g) => ({ collection: g.collection.id, label: g.collection.label, field: g.field, columns: g.table.columns, rows: g.table.rows })),
    updatedAt: row.updatedAt,
  };
};

/**
 * What can be taken back after a write: the newest change in the file the
 * row lives in, which for a module's row is the module's own app.
 *
 * With the version that app was at when the write was answered. An Undo
 * puts the whole row back as it was stored, with no look at the app
 * (records.ts, `undoLast`), which is right while the app is the one the
 * row was written under. Pressed after the app was changed it put back a
 * choice the app no longer lists, or a row of a thing the app no longer
 * has, and answered that it worked. So the press names the version, and
 * one that is no longer the app's is refused (the `undo` route).
 */
const undoFor = (app: InstalledApp, ref: string): { app: string; seq: number; version: number } | null => {
  const home = homeOf(app, ref);
  const homeApp = home ? appById(home.appId) : null;
  const change = homeApp ? lastChange(homeApp) : null;
  return homeApp && change ? { app: homeApp.id, seq: change.seq, version: homeApp.manifest.version } : null;
};

/**
 * What saving or discarding a filled form comes to, written into the
 * conversation it was filled in for. Assembled from the row, never by a
 * model: the turn that filled the form ended on "not saved yet", and
 * without this the thread would say that for good, and the next turn's
 * model would read it as still true.
 */
function recordOutcome(app: InstalledApp, p: Proposal, row: Row | null): string {
  const collection = collectionOf(app, p.ref);
  if (!collection) return "";
  // A row titled by its prose (a conversation, by its summary) is named
  // as what it is: "You saved discussed the quote to Follow-ups" is what
  // the title alone read as.
  const prose = collection.fields.find((f) => f.id === collection.titleField)?.type === "longText";
  const named = (r: Row): string => {
    const title = titleOf(collection, r);
    return prose ? `the ${collection.singular} "${title.length > 60 ? `${title.slice(0, 60)}…` : title}"` : title;
  };
  const reply =
    p.status === "saved" && row
      ? p.recordId
        ? `You saved the change to ${named(row)} in ${homeName(app, p.ref)}.`
        : `You saved ${named(row)} to ${homeName(app, p.ref)}.`
      : `You discarded the ${p.recordId ? "change" : `new ${collection.singular}`}. Nothing in ${homeName(app, p.ref)} changed.`;
  if (!p.sessionId) return reply;
  // The row is written (or the form discarded) by now, so nothing here may
  // turn the answer into a failure: a card pressed after its conversation
  // was deleted was answered 500 for a save that had happened.
  try {
    intoThread(p.sessionId, p.status === "saved" ? "(saved the form)" : "(discarded the form)", reply, "app_record", { app: app.id, proposal: p.id, status: p.status });
  } catch (err) {
    console.error(`[apps] a form of ${app.id} was ${p.status} and its conversation could not be told: ${said(err)}`);
  }
  return reply;
}

/**
 * A line the harness writes into a conversation about a form that was
 * filled in there: as a reply in the thread, and as a turn on record whose
 * one step is the harness's own. The step is not bookkeeping (agent.ts,
 * `BOOKKEEPING_STEPS`): something was done since the request above it, so
 * a typed "try again" is not that request asked a second time.
 *
 * Only into a conversation that is still there, and the thread first. A
 * conversation deleted since has no row for a message to hang on, and the
 * trace would take the turn all the same: a record, with the app's name
 * and a field's in it, of a conversation the person deleted. False when
 * nothing was written.
 */
function intoThread(sessionId: string, question: string, reply: string, step: string, args: Record<string, unknown>): boolean {
  if (!conversationExists(sessionId)) return false;
  logMessage(sessionId, "assistant", reply);
  try {
    recordTurn({
      sessionId,
      question,
      reply,
      specialist: KEEPER,
      systemPrompt: `(harness: ${step})`,
      memoryBlock: "",
      startedAt: Date.now(),
      durationMs: 0,
      iterations: 0,
      model: currentModelId(),
      steps: [{ seq: 0, kind: "harness", name: step, args: JSON.stringify(args), output: reply, error: null, durationMs: 0 }],
    });
  } catch {
    /* Tracing must never cost the outcome its place in the thread. */
  }
  return true;
}

/**
 * Say, in the conversation a form was waiting in, that a change to its app
 * put it away. The form's own account there still ends "not saved yet",
 * and with nothing under it the next turn's model reads that as still
 * true. The line is change.ts's (`putAwayLine`), one the keeper's view of
 * the thread closes the form with; nothing here words it.
 *
 * It must not be what fails the press: the app is changed by now, and a
 * conversation that was deleted since has no thread to write into. True
 * when the line was written, which is what the press may answer with: a
 * line nobody was told is not one to show.
 */
function sayPutAway(appId: string, away: { session: string | null; line: string }): boolean {
  if (!away.session || !away.line) return false;
  try {
    return intoThread(away.session, "(changed the app)", away.line, "app_change", { app: appId });
  } catch (err) {
    console.error(`[apps] a form of ${appId} was put away and its conversation could not be told: ${said(err)}`);
    return false;
  }
}

/**
 * Put away the forms of an app that wait in a conversation which is no
 * longer there. Deleting a conversation does this itself (server.ts); this
 * is for the ones left before it did, and for an app whose file could not
 * be read on that day.
 *
 * Such a form has no card anywhere, and a change to its app counts it like
 * any other: an option only it holds could not be removed, the last change
 * could not be undone, and both said "save or discard it first" to a
 * person with no way to do either. So it goes before anything reads the
 * forms for a change. Nothing is said, there being no thread to say it in,
 * and it never refuses or fails the press it runs ahead of.
 */
function putAwayUnreachable(appId: string | undefined): void {
  try {
    const app = appId ? appById(appId) : null;
    if (!app) return;
    for (const form of waitingFormsHolding(app)) {
      if (form.session && !conversationExists(form.session)) putAwayForm(app, form.id);
    }
  } catch (err) {
    console.error(`[apps] the forms of ${appId} left by deleted conversations could not be put away: ${said(err)}`);
  }
}

/**
 * A write that threw, answered in fixed words. What was thrown names a
 * file on this computer and the system's own code for why, the window
 * shows whatever the answer says, and so the rest goes to the log.
 */
function couldNotWrite(res: ServerResponse, what: string, err: unknown, aChange = true): true {
  console.error(`[apps] ${what}: ${said(err)}`);
  return fail(res, 500, aChange ? "The changes could not be written." : "The draft could not be written.", "failed");
}

export async function handle(req: IncomingMessage, res: ServerResponse, url: URL, ctx?: RouteContext): Promise<boolean> {
  if (url.pathname !== "/apps" && !url.pathname.startsWith("/apps/")) return false;
  const parts = url.pathname.split("/").filter(Boolean).slice(1).map(decodeURIComponent);

  if (parts.length === 0) {
    if (req.method !== "GET") return false;
    // A change cut off between its files (change.ts, `mendInterrupted`)
    // reads as an app edited by hand, which cannot be changed, so nobody
    // could open the review that would put it right. It is put right
    // before the list says which apps can be changed. An app it cannot
    // put right is listed as it reads: this is the dialog's one call.
    for (const app of installedApps()) {
      try {
        mendInterrupted(app.id);
      } catch {
        /* Listed as it is, with the sentence that says why it cannot be changed. */
      }
    }
    const loaded = loadApps();
    const shipped = shippedApps();
    const changes = listChanges();
    sendJson(res, 200, {
      // A window built before Enio had apps of its own asks this path
      // which code editor to use (computer-apps-routes.ts). It is answered
      // here too until no such window is installed.
      ...appsStatus(),
      apps: loaded.apps.map((app) => listedApp(app, changes)),
      problems: [...loaded.problems, ...shipped.problems],
      shipped: shipped.apps,
      // What is half made and what was removed and kept: the apps dialog
      // draws all of it from this one call.
      drafts: listDrafts(),
      removed: removedApps(),
      // Changes to an app that are started and not applied. Never among
      // the drafts: listed there, one would be a second app of the same
      // name with Add under it.
      changes,
    });
    return true;
  }

  if (parts[0] === "install" && parts.length === 1) {
    if (req.method !== "POST") return false;
    const body = await bodyOf(req);
    let done: ReturnType<typeof installApp>;
    try {
      done = installApp(String(body.id ?? ""));
    } catch (err) {
      // A folder that cannot be written throws from the copy with the
      // place on this computer in its message, which is the log's to keep.
      console.error(`[apps] an app that comes with Enio could not be added: ${said(err)}`);
      // A shared app it brings is copied first, and may be there now.
      forgetLoadedApps();
      await ctx?.rebuildRegistry?.();
      return fail(res, 500, "The app could not be added.", "failed");
    }
    if (!done.ok) return fail(res, 409, done.reason);
    // The record tools and the agent that holds them exist only with an
    // app, so the first one added changes what the next turn is given.
    await ctx?.rebuildRegistry?.();
    sendJson(res, 200, { added: done.added, apps: installedApps().map(appView) });
    return true;
  }

  // Forms waiting to be saved in a conversation: how a card comes back
  // after a restart, when the live stream that carried it is gone.
  if (parts[0] === "pending" && parts.length === 1) {
    if (req.method !== "GET") return false;
    const session = url.searchParams.get("session");
    const forms = installedApps().flatMap((app) =>
      pendingProposals(app)
        .filter((p) => !session || p.sessionId === session)
        .flatMap((p) => formWidget(app, p) ?? []),
    );
    sendJson(res, 200, { forms });
    return true;
  }

  // Who can fill a draft in: Enio, then each cloud model that holds a key.
  // Never a key. "authors" is a reserved id too, so this is no app's path.
  if (parts[0] === "authors") {
    if (parts.length !== 1 || req.method !== "GET") return false;
    // `current` is where the window's menu opens: who answers the
    // conversation. It picks nothing; every start still names its writer.
    sendJson(res, 200, { authors: authors(), current: currentAuthor() });
    return true;
  }

  // An app being made. "drafts" and "removed" are reserved ids
  // (RESERVED_APP_IDS), so neither of these can be an app's own path, and
  // nothing under them falls through to the app routes below.
  if (parts[0] === "drafts") {
    const gone = "That draft is no longer there.";
    if (parts.length === 1) {
      if (req.method === "GET") {
        sendJson(res, 200, { drafts: listDrafts(), removed: removedApps() });
        return true;
      }
      if (req.method !== "POST") return false;
      const body = await sentBody(req);
      if (!body) return fail(res, 400, "That design could not be read, so nothing was started.");
      const draft = createDraft({ design: body.design, description: typeof body.description === "string" ? body.description : undefined });
      sendJson(res, 200, { draft: viewDraft(draft) });
      return true;
    }
    const id = parts[1]!;
    // The app this is the working copy of a change to, when it is one.
    // A working copy is read against its app, so a press cut off between
    // the app's files (change.ts, `mendInterrupted`) is put right before
    // anything below reads the copy. Unmended, an editor that stayed open
    // across the restart was told the app had been edited by hand and that
    // its changes could only be discarded, which was not true and cost the
    // person who believed it their changes. One place, so no press on a
    // copy is the one that forgot.
    let changed: string | undefined;
    try {
      changed = getDraft(id)?.edits?.app;
      if (changed) mendInterrupted(changed);
    } catch {
      /* Read as it is, as the list above does. */
    }
    /** For the log: an id out of a URL is not written there as it came. */
    const named = DRAFT_ID.test(id) ? id : "(not one)";
    if (parts.length === 2) {
      if (req.method === "GET") {
        const draft = getDraft(id);
        if (!draft) return fail(res, 404, gone);
        sendJson(res, 200, { draft: viewDraft(draft) });
        return true;
      }
      if (req.method === "PUT") {
        const body = await bodyOf(req);
        let done: ReturnType<typeof saveDraft>;
        try {
          done = saveDraft(id, Number(body.rev), body.design);
        } catch (err) {
          return couldNotWrite(res, `draft ${named} could not be saved`, err, Boolean(changed));
        }
        if (done.ok) {
          sendJson(res, 200, { draft: viewDraft(done.draft) });
          return true;
        }
        if (done.code !== "stale") return fail(res, done.code === "not_found" ? 404 : 400, done.reason);
        // The newest goes back with the refusal: the editor shows it in
        // place of what it had, with no second request to lose a race in.
        const current = getDraft(id);
        sendJson(res, 409, { error: { message: done.reason }, ...(current ? { draft: viewDraft(current) } : {}) });
        return true;
      }
      if (req.method === "DELETE") {
        // A draft already gone is discarded: the second of two presses is
        // not an error. An id that could never have been one is.
        // The working copy of a change is discarded here too: the changes
        // go, and the app they were for is not touched.
        if (!discardDraft(id) && !DRAFT_ID.test(id)) return fail(res, 404, gone);
        dropRun(id);
        stopRevising(id);
        sendJson(res, 200, { discarded: id });
        return true;
      }
      return false;
    }
    if (parts.length === 3 && parts[2] === "add") {
      if (req.method !== "POST") return false;
      const body = await bodyOf(req);
      // Read before the press: an app that is added has no draft left to
      // read it from.
      const does = getDraft(id)?.does ?? null;
      const done = addDraft(id, Number(body.rev));
      if (!done.ok && (done.code === "not_found" || done.code === "invalid" || done.code === "stale")) {
        // Nothing was written for any of these three.
        const current = done.code === "stale" ? getDraft(id) : null;
        sendJson(res, done.code === "not_found" ? 404 : done.code === "invalid" ? 400 : 409, {
          error: { message: done.reason },
          ...(done.issues ? { issues: done.issues } : {}),
          ...(current ? { draft: viewDraft(current) } : {}),
        });
        return true;
      }
      // Also after an Add that failed late: a shared app it brought first
      // may be there now, and the first app added is what gives the next
      // turn its record tools.
      indexed();
      await ctx?.rebuildRegistry?.();
      if (!done.ok) return fail(res, done.code === "taken" ? 409 : 500, done.reason);
      // It is an app now. A model still writing for the draft has nowhere
      // to put its answer.
      dropRun(id);
      // What it does becomes an automation the app owns. The app is added
      // either way: one that could not be given its automation is an app
      // that does nothing yet, and says so, where taking the app back would
      // lose the rest of what was made.
      let undone = "";
      if (does) {
        try {
          ownAutomation(done.appId, appById(done.appId)?.manifest.name ?? done.appId, does);
        } catch (err) {
          console.error(`[apps] the automation of ${done.appId} could not be made: ${said(err)}`);
          undone = "The app was added, but what it does could not be set up. Make it under Automations.";
        }
      }
      sendJson(res, 200, { app: done.appId, added: done.added, apps: installedApps().map(appView), ...(undone ? { note: undone } : {}) });
      return true;
    }

    // What the app does by itself, kept as it is typed. Like the
    // description it names no revision and moves none.
    if (parts.length === 3 && parts[2] === "does") {
      if (req.method !== "PUT") return false;
      const body = await bodyOf(req);
      if (!("does" in body)) return fail(res, 400, "There was nothing in that to keep, so the draft was left as it is.", "invalid");
      let done: ReturnType<typeof saveDoes>;
      try {
        done = saveDoes(id, body.does);
      } catch (err) {
        console.error(`[drafts] what draft ${DRAFT_ID.test(id) ? id : "(not one)"} does could not be saved: ${said(err)}`);
        return fail(res, 500, "The draft could not be written.", "failed");
      }
      if (!done.ok) return fail(res, done.code === "not_found" ? 404 : 400, done.reason, done.code);
      const current = getDraft(id);
      sendJson(res, 200, { does: done.does, ...(current ? { draft: viewDraft(current) } : {}) });
      return true;
    }

    // What was typed to describe the app, kept as it is typed. It names no
    // revision and moves none (saveDescription says why), so the answer
    // has no draft in it: nothing below it changed.
    if (parts.length === 3 && parts[2] === "description") {
      if (req.method !== "PUT") return false;
      const body = await bodyOf(req);
      // A body that lost its text is not "keep nothing": it would empty
      // the box the next time the draft is opened.
      if (typeof body.description !== "string") return fail(res, 400, "There was no description in that, so the draft's was left as it is.", "invalid");
      let done: ReturnType<typeof saveDescription>;
      try {
        done = saveDescription(id, body.description);
      } catch (err) {
        // Fixed words, as where a model's answer cannot be saved: what was
        // thrown names a file on this computer, the window shows this
        // sentence beside the box, and the rest goes to the log.
        console.error(`[drafts] the description of draft ${DRAFT_ID.test(id) ? id : "(not one)"} could not be saved: ${err instanceof Error ? err.message : String(err)}`);
        return fail(res, 500, "The draft could not be written.", "failed");
      }
      if (!done.ok) return fail(res, done.code === "not_found" ? 404 : 400, done.reason, done.code);
      sendJson(res, 200, { ok: true });
      return true;
    }

    // What approving a working copy would do to its app, row by row.
    // Nothing is written, and nothing is kept of the answer but its
    // digest, which the press below has to name.
    if (parts.length === 3 && parts[2] === "preview") {
      if (req.method !== "GET") return false;
      // Before the forms are counted: one nobody can reach is not in the way.
      putAwayUnreachable(changed);
      const seen = previewChange(id);
      if (seen.ok) {
        sendJson(res, 200, { preview: seen.preview });
        return true;
      }
      // A copy the app has moved on from goes back with the refusal, so
      // the editor can show that it can only be discarded.
      const current = seen.code === "stale" ? getDraft(id) : null;
      sendJson(res, seen.code === "not_found" ? 404 : 409, { error: { message: seen.reason, code: seen.code }, ...(current ? { draft: viewDraft(current) } : {}) });
      return true;
    }

    // The one press that changes an app that has rows. It names the
    // revision and the digest of what was on screen; every check is made
    // again on the disk as it is now (change.ts), and a refusal that has a
    // before and after to show carries it, to be read again.
    if (parts.length === 3 && parts[2] === "approve") {
      if (req.method !== "POST") return false;
      const body = await bodyOf(req);
      // As the review did, so the press sees the forms the review counted.
      putAwayUnreachable(changed);
      const done = approveChange(id, Number(body.rev), textOf(body.digest));
      if (!done.ok) {
        const current = done.code === "stale" ? getDraft(id) : null;
        sendJson(res, APPROVE_REFUSED[done.code], {
          error: { message: done.reason, code: done.code },
          ...(done.preview ? { preview: done.preview } : {}),
          ...(current ? { draft: viewDraft(current) } : {}),
        });
        return true;
      }
      // The working copy went with the change it was.
      stopRevising(id);
      // Before the answer: the window draws the conversation again on it.
      // Only the lines that were written: a form put away for a
      // conversation deleted since told nobody, and its line is not one to
      // answer with.
      const told = done.discarded.filter((away) => sayPutAway(done.app.id, away));
      // Asked for again, never the app as it was read before the press.
      // The registry is not built again: no tool depends on what an app
      // keeps, only on there being one.
      // `putAway` is what was just written into each conversation, so a
      // thread that is open can show it without being read again.
      sendJson(res, 200, { app: listedApp(appById(done.app.id) ?? done.app), version: done.version, putAway: told });
      return true;
    }

    // A field taken out by an earlier change, back in the working copy
    // under the id its values are still kept under. Like any other edit
    // of the copy, nothing is back in the app until it is approved.
    if (parts.length === 3 && parts[2] === "put-back") {
      if (req.method !== "POST") return false;
      const body = await bodyOf(req);
      let done: ReturnType<typeof putBackField>;
      try {
        done = putBackField(id, Number(body.rev), textOf(body.thing), textOf(body.field));
      } catch (err) {
        return couldNotWrite(res, `a field could not be put back in draft ${named}`, err);
      }
      if (done.ok) {
        sendJson(res, 200, { draft: viewDraft(done.draft) });
        return true;
      }
      const current = done.code === "stale" ? getDraft(id) : null;
      sendJson(res, done.code === "not_found" ? 404 : done.code === "stale" ? 409 : 400, { error: { message: done.reason, code: done.code }, ...(current ? { draft: viewDraft(current) } : {}) });
      return true;
    }

    // A change described in words, worked out by whoever the press named:
    // a provider's id in `by`, and Enio's own model for "enio" or nothing.
    // Nothing here picks for the caller (a window from before `by` sends
    // none and is answered by Enio's model, as it always was), and a
    // provider that fails is not followed by Enio. What comes of it is
    // saved to the working copy at the revision named, and that is all; it
    // reaches the app through the same review and the same press as a
    // change made by hand.
    if (parts.length === 3 && parts[2] === "revise") {
      if (req.method !== "POST") return false;
      const body = await bodyOf(req);
      // The window's Cancel breaks the request off and tells nobody else.
      const control = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) control.abort();
      });
      // Let go of while the body was still being read: nobody is waiting.
      if (res.destroyed) control.abort();
      const held = revising.get(id) ?? new Set<AbortController>();
      revising.set(id, held.add(control));
      let done: Awaited<ReturnType<typeof reviseApp>>;
      try {
        const by = textOf(body.by).trim();
        done = await reviseApp(id, Number(body.rev), textOf(body.instruction), control.signal, by && by !== "enio" ? by : null);
      } finally {
        held.delete(control);
        if (held.size === 0) revising.delete(id);
      }
      if (done.ok) {
        sendJson(res, 200, { draft: viewDraft(done.draft), notes: done.notes });
        return true;
      }
      // Gone, not a change, or moved while the model wrote: as the routes
      // beside this answer them. Everything else is a change that could
      // not be worked out, with the sentence that says why. One that was
      // worked out and could not be saved is a failed write like the others
      // on a working copy (`couldNotWrite`), and answers as they do.
      const current = done.code === "stale" ? getDraft(id) : null;
      sendJson(res, done.code === "not_found" ? 404 : done.code === "stale" || done.code === "not_a_change" ? 409 : done.code === "failed" ? 500 : 422, {
        error: { message: done.reason, code: done.code },
        ...(current ? { draft: viewDraft(current) } : {}),
      });
      return true;
    }

    // A model filling the draft in. What it writes lands on the draft and
    // nowhere else: the draft is an app only on the press that posts `add`.
    // Never the working copy of a change: a whole new design over an app
    // that has rows takes out every field it did not think of.
    if (parts[2] === "author") {
      if (parts.length === 3) {
        if (req.method === "POST") {
          const body = await bodyOf(req);
          if (isChange(id)) return fail(res, 400, NOT_OVER_A_CHANGE, "is_a_change");
          // `by` is taken as sent and never filled in here: a body that lost
          // it is refused, not handed to whoever is first on the list.
          // `shown` is the mark of the text the window had on screen, as the
          // preview answered it. For a cloud model a start without it, or with
          // another text's, is refused before anything is sent.
          const started = startAuthor({
            draft: id,
            rev: Number(body.rev),
            by: textOf(body.by),
            description: textOf(body.description),
            replace: body.replace === true,
            ...(typeof body.shown === "string" ? { shown: body.shown } : {}),
          });
          if (started.ok) {
            // Accepted, not done: the model answers after this does, and
            // the window asks how it went.
            sendJson(res, 202, { run: started.run });
            return true;
          }
          const current = started.code === "stale" ? getDraft(id) : null;
          sendJson(res, START_REFUSED[started.code], { error: { message: started.reason, code: started.code }, ...(current ? { draft: viewDraft(current) } : {}) });
          return true;
        }
        if (req.method === "GET") {
          const draft = getDraft(id);
          if (!draft) return fail(res, 404, gone, "not_found");
          const run = authorRun(id);
          // Done is the one ending that changed the draft, so it is the one
          // answered with the draft: the editor takes it from here with no
          // second request to fall behind in.
          sendJson(res, 200, { run, ...(run?.status === "done" ? { draft: viewDraft(draft) } : {}) });
          return true;
        }
        if (req.method === "DELETE") {
          // No run is not an error: a press after the run was put away, or
          // after a restart forgot it. An id that could never be a draft's is.
          if (!cancelAuthor(id) && !DRAFT_ID.test(id)) return fail(res, 404, gone, "not_found");
          sendJson(res, 200, { ok: true });
          return true;
        }
        return false;
      }
      if (parts.length !== 4 || req.method !== "POST") return false;
      if (parts[3] === "preview") {
        const body = await bodyOf(req);
        if (!getDraft(id)) return fail(res, 404, gone, "not_found");
        if (isChange(id)) return fail(res, 400, NOT_OVER_A_CHANGE, "is_a_change");
        const seen = previewAuthor(textOf(body.by), textOf(body.description));
        if (!seen.ok) return fail(res, 400, seen.reason, "no_author");
        // The text, and its mark for the press to name. Nothing here says
        // where Enio's model is: its address is the person's own setting.
        sendJson(res, 200, { text: seen.text, shown: seen.shown });
        return true;
      }
      if (parts[3] === "use") {
        const body = await bodyOf(req);
        if (isChange(id)) return fail(res, 400, NOT_OVER_A_CHANGE, "is_a_change");
        const done = useProposal(id, Number(body.rev), body.replace === true);
        if (done.ok) {
          sendJson(res, 200, { draft: viewDraft(done.draft) });
          return true;
        }
        // As a late save is answered: the newest goes back with the
        // refusal. The answer is still held, to be used at that revision.
        const current = done.code === "stale" ? getDraft(id) : null;
        // Stale and "it replaces what is there now" are both for the person
        // to look and press again. A draft that could not be written is
        // nothing they sent wrong, and the answer is still held for it too.
        sendJson(res, USE_REFUSED[done.code], {
          error: { message: done.reason, code: done.code },
          ...(current ? { draft: viewDraft(current) } : {}),
        });
        return true;
      }
      return false;
    }
    return false;
  }

  if (parts[0] === "removed") {
    // A folder kept from before deleting was for good, deleted for good:
    // the folder, and the automation it says is its.
    if (parts.length === 2 && req.method === "DELETE") {
      const dir = removedDirOf(parts[1]!);
      const owned = dir ? ownedAt(dir) : null;
      let gone: ReturnType<typeof deleteRemoved>;
      try {
        gone = deleteRemoved(parts[1]!);
      } catch (err) {
        console.error(`[apps] a removed app could not be deleted: ${said(err)}`);
        return fail(res, 500, "It could not be deleted. It is as it was.", "failed");
      }
      if (!gone.ok) return fail(res, 404, gone.reason);
      if (owned) forgetOwned(owned, gone.app.id);
      sendJson(res, 200, { deleted: gone.app.key, removed: removedApps() });
      return true;
    }
    if (parts.length !== 3 || parts[2] !== "restore" || req.method !== "POST") return false;
    // Every file, not this app's: an app that is not loaded has no file to
    // name. The folder about to stand at this path brings its own data.db,
    // and a handle may be held for that path from an app of the same id
    // whose folder was moved away by hand. Left open, the rows shown would
    // be that other folder's and every save would fail. Handles open again
    // when they are next asked for.
    closeAppData();
    const done = putBack(parts[1]!);
    if (!done.ok) return fail(res, 409, done.reason);
    indexed();
    await ctx?.rebuildRegistry?.();
    sendJson(res, 200, { restored: done.appId, apps: installedApps().map(appView) });
    return true;
  }

  const app = appById(parts[0]!);
  if (!app) return fail(res, 404, `There is no app "${parts[0]}".`);

  if (parts.length === 1) {
    if (req.method === "GET") {
      sendJson(res, 200, { app: appView(app) });
      return true;
    }
    if (req.method === "DELETE") {
      // Deleted for good: the folder with its rows, and the automation it
      // owns. It used to be moved under `.removed` with a Put back, and the
      // owner's answer to "removed just now, its records kept" under an app
      // that kept nothing, with its automation still listed, was that a
      // delete is confirmed and then gone. The window asks first, saying
      // what goes; this is the press after that.
      //
      // Still two steps, and in this order. The move out of the apps folder
      // is one rename, so the app is either there whole or not there, and a
      // refusal (a shared app in use, a disk that says no) leaves everything
      // as it was. Only then is the folder deleted, and only then the
      // automation: an automation deleted first would be gone from an app
      // that then stayed.
      // Its file is held open, and the folder is about to move.
      closeAppData(app.id);
      // Asked while the folder that says so can still be read.
      const owned = ownedAt(app.dir);
      let done: ReturnType<typeof removeApp>;
      try {
        done = removeApp(app.id);
      } catch (err) {
        // A move the disk refuses leaves the folder where it was.
        console.error(`[apps] ${app.id} could not be deleted: ${said(err)}`);
        return fail(res, 500, `${app.manifest.name} could not be deleted. It is as it was.`, "failed");
      }
      if (!done.ok) return fail(res, 409, done.reason);
      // A folder that will not go is no longer an app and is listed under
      // Removed, where it can be deleted again or put back; its automation
      // is left with it, so that putting it back is whole.
      let left = "";
      try {
        rmSync(done.keptAt, { recursive: true, force: true });
        if (owned) forgetOwned(owned, app.id);
      } catch (err) {
        console.error(`[apps] the folder of ${app.id} could not be deleted after it was removed: ${said(err)}`);
        left = `${app.manifest.name} was removed, but its folder could not be deleted. It is listed under Removed.`;
      }
      // Changes to it that were not applied go with it. Left behind, they
      // would be the changes of whatever app is next given this id.
      for (let copy = changeOf(app.id), n = 0; copy && n < 8; copy = changeOf(app.id), n++) {
        stopRevising(copy.id);
        if (!discardDraft(copy.id)) break;
      }
      indexed();
      await ctx?.rebuildRegistry?.();
      sendJson(res, 200, { removed: app.id, deleted: !left, ...(left ? { note: left } : {}), apps: installedApps().map(appView) });
      return true;
    }
    return false;
  }

  // The schedule of what the app does, turned on or off: a switch of its
  // own, which no run has to come before (apps/automation.ts).
  if (parts[1] === "automation" && parts[2] === "schedule" && parts.length === 3) {
    if (req.method === "DELETE") {
      unscheduleOwned(app.id);
      sendJson(res, 200, { app: appView(app) });
      return true;
    }
    if (req.method !== "POST") return false;
    const done = scheduleOwned(app.id);
    if (!done.ok) return fail(res, done.code === "none" ? 404 : 400, done.reason, done.code);
    sendJson(res, 200, { app: appView(app) });
    return true;
  }

  // The working copy of a change to this app: the one there is, or a new
  // one from the app as it is. Continue is this press too.
  if (parts[1] === "change" && parts.length === 2) {
    if (req.method !== "POST") return false;
    mendInterrupted(app.id);
    // Here too, though nothing is counted yet: Change is the press a
    // change starts with, and the forms should be right from it on.
    putAwayUnreachable(app.id);
    let started: ReturnType<typeof startChange>;
    try {
      started = startChange(app.id);
    } catch (err) {
      return couldNotWrite(res, `a change to ${app.id} could not be started`, err);
    }
    if (!started.ok) return fail(res, started.code === "not_found" ? 404 : 409, started.reason, started.code);
    sendJson(res, 200, { draft: viewDraft(started.draft) });
    return true;
  }

  // Undo the last change to what the app keeps. Not `undo`, just below,
  // which takes back the newest change to a row. Nothing is undone here:
  // the answer is a working copy that is the app as it was before, with
  // what approving it would do, and the press is `approve` like any other.
  if (parts[1] === "undo-change" && parts.length === 2) {
    if (req.method !== "POST") return false;
    // Before the undo is refused for a form waiting on what it would take
    // out: one in a deleted conversation is refused for good otherwise.
    putAwayUnreachable(app.id);
    let started: ReturnType<typeof startUndo>;
    try {
      started = startUndo(app.id);
    } catch (err) {
      return couldNotWrite(res, `an undo of the last change to ${app.id} could not be started`, err);
    }
    if (!started.ok) return fail(res, started.code === "not_found" ? 404 : 409, started.reason, started.code);
    const seen = previewChange(started.draft.id);
    const draft = getDraft(started.draft.id) ?? started.draft;
    if (!seen.ok) {
      sendJson(res, 409, { error: { message: seen.reason, code: seen.code }, draft: viewDraft(draft) });
      return true;
    }
    sendJson(res, 200, { draft: viewDraft(draft), preview: seen.preview });
    return true;
  }

  if (parts[1] === "views" && parts.length === 3) {
    if (req.method !== "GET") return false;
    const view = app.views.find((v) => v.id === parts[2]);
    if (!view) return fail(res, 404, `${app.manifest.name} has no such view.`);
    const search = url.searchParams.get("search") ?? "";
    // Under the columns the person arranged, when they arranged any, and
    // as the kind they picked. Only here: show_view reads the view as the
    // app declares it, a table.
    const drawn = arrangedTable(app, view, { search });
    sendJson(res, 200, {
      view: { id: view.id, label: view.label, collection: view.collection },
      table: drawn.table,
      list: drawn.list,
      choices: drawn.choices,
      arranged: drawn.arranged,
      as: drawn.as,
      board: drawn.board,
      groups: drawn.groups,
    });
    return true;
  }

  // How the window is arranged: a person's drag in the app's own page, kept
  // at once. It changes no row and nothing about the app, so there is no
  // review and no version; what was sent is fitted to the app and answered
  // back as kept, which is how the window learns what was passed over.
  if (parts[1] === "layout" && parts.length === 2) {
    if (req.method === "GET") {
      sendJson(res, 200, { layout: readLayout(app) });
      return true;
    }
    if (req.method === "PUT") {
      const body = await sentBody(req);
      if (!body) return fail(res, 400, "That arrangement could not be read, so nothing was kept.");
      try {
        sendJson(res, 200, { layout: writeLayout(app, body.layout) });
      } catch (err) {
        console.error(`[apps] the layout of ${app.id} could not be written:`, err);
        return fail(res, 500, "The arrangement could not be kept. The window is as it was.");
      }
      return true;
    }
    return false;
  }

  if (parts[1] === "records") {
    const ref = parts.length === 2 || req.method === "GET" || req.method === "DELETE" ? (url.searchParams.get("collection") ?? "") : "";
    if (parts.length === 2 && req.method === "GET") {
      if (!collectionOf(app, ref)) return fail(res, 404, `${app.manifest.name} keeps nothing by that name.`);
      const table = runQuery(app, { collection: ref, columns: [], computed: [], where: [] }, { search: url.searchParams.get("search") ?? "", limit: 500 });
      sendJson(res, 200, { table });
      return true;
    }
    if (parts.length === 2 && req.method === "POST") {
      const body = await bodyOf(req);
      const into = String(body.collection ?? "");
      if (!collectionOf(app, into)) return fail(res, 404, `${app.manifest.name} keeps nothing by that name.`);
      // A person's form names a field by its id and by nothing else. Read
      // by label as well, which is there for the model (records.ts), a
      // value sent under the id of a field that was taken out landed under
      // a newer field of the same name, in that field's kind, with nothing said.
      const checked = checkValues(app, into, valuesOf(body), { whole: true, now: new Date(), byId: true });
      if (checked.problems.length > 0 || checked.unresolved.length > 0) return fail(res, 400, [...checked.problems, ...checked.unresolved.map((u) => `${u.field}: no such row.`)].join(" "));
      const written = createRow(app, into, checked.data);
      if (!written.ok) return fail(res, 403, written.reason);
      sendJson(res, 200, { row: rowView(app, into, written.row), undo: undoFor(app, into) });
      return true;
    }
    if (parts.length === 3) {
      const id = parts[2]!;
      if (req.method === "GET") {
        const row = collectionOf(app, ref) ? getRow(app, ref, id) : null;
        if (!row) return fail(res, 404, "That row is no longer there.");
        sendJson(res, 200, { row: rowView(app, ref, row) });
        return true;
      }
      if (req.method === "PATCH") {
        const body = await bodyOf(req);
        const into = String(body.collection ?? "");
        if (!collectionOf(app, into)) return fail(res, 404, `${app.manifest.name} keeps nothing by that name.`);
        // The window posts the whole row back. What it posts unchanged is
        // not checked again and not written: a value kept under a field
        // that was taken out, a choice that is no longer one, a field made
        // needed since that this row never had. By id only, as a new row is.
        const checked = checkValues(app, into, valuesOf(body), { whole: false, now: new Date(), stored: getRow(app, into, id)?.data, byId: true });
        if (checked.problems.length > 0 || checked.unresolved.length > 0) return fail(res, 400, [...checked.problems, ...checked.unresolved.map((u) => `${u.field}: no such row.`)].join(" "));
        const written = updateRow(app, into, id, checked.data);
        if (!written.ok) return fail(res, 403, written.reason);
        sendJson(res, 200, { row: rowView(app, into, written.row), undo: undoFor(app, into) });
        return true;
      }
      if (req.method === "DELETE") {
        if (!collectionOf(app, ref)) return fail(res, 404, `${app.manifest.name} keeps nothing by that name.`);
        const written = deleteRow(app, ref, id);
        if (!written.ok) return fail(res, 403, written.reason);
        sendJson(res, 200, { removed: id, undo: undoFor(app, ref) });
        return true;
      }
    }
    return false;
  }

  if (parts[1] === "undo" && parts.length === 2) {
    if (req.method !== "POST") return false;
    const body = await bodyOf(req);
    // The version the write was answered at (`undoFor`), when the press
    // names one. A press that names none is taken as before: an Undo
    // handed out by a window from before versions were, which holds none.
    if (body.version !== undefined && body.version !== null && Number(body.version) !== app.manifest.version) {
      return fail(res, 409, `${app.manifest.name} was changed since, so that can no longer be undone.`);
    }
    const done = undoLast(app, Number(body.seq));
    if (!done.ok) return fail(res, 409, done.reason);
    sendJson(res, 200, { undone: done.change });
    return true;
  }

  if (parts[1] === "proposals" && parts.length >= 3) {
    const proposal = getProposal(app, parts[2]!);
    if (!proposal) return fail(res, 404, "That form is no longer there.");
    if (parts.length === 3 && req.method === "GET") {
      // `status` beside it: a form whose thing has left the app has no
      // fields to draw (`form` is null), and a card on screen still has to
      // learn that it is no longer waiting.
      sendJson(res, 200, { form: formWidget(app, proposal), status: proposal.status });
      return true;
    }
    if (parts.length === 4 && req.method === "POST" && (parts[3] === "save" || parts[3] === "discard")) {
      const body = parts[3] === "save" ? await bodyOf(req) : {};
      const done = settleProposal(app, proposal.id, parts[3] === "save" ? { save: valuesOf(body) } : { discard: true });
      if (!done.ok) return fail(res, done.code === "not_found" ? 404 : done.code === "settled" ? 409 : 400, done.reason);
      const reply = recordOutcome(app, done.proposal, done.row);
      sendJson(res, 200, {
        form: formWidget(app, done.proposal),
        reply,
        row: done.row ? rowView(app, proposal.ref, done.row) : null,
        undo: done.row ? undoFor(app, proposal.ref) : null,
      });
      return true;
    }
    return false;
  }

  return false;
}
