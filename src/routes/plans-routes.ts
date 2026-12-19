import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody, sendJson } from "../http-util.js";
import { desktopEnabled } from "../tools/desktop.js";
import { onScreen } from "../hidden-screen.js";
import { revisePlan } from "../revise.js";
import { keepFromScript } from "../lesson-store.js";
import { currentModelId } from "../model-settings.js";
import {
  againPlan,
  approvePlan,
  askFirstAgain,
  getPlan,
  greenlightPlan,
  listPendingPlans,
  normalizeRecipeName,
  opensAnAppOnly,
  planSteps,
  PLAN_KINDS,
  recordPlanOutcome,
  replacePlanSteps,
  retryPlan,
  runScript,
  settlePlan,
  type PlanKind,
} from "../plans.js";

/**
 * Plans over HTTP: what is waiting, a step tested alone, a rewrite, the
 * decision, try again, run again, and the greenlight under a run that
 * worked, with its way back.
 *
 * Moved out of server.ts as they stood, so that they can be served by a
 * test (plans-routes.test.ts): approving is the one request here that
 * runs scripts on the machine, and its refusals had never been exercised
 * through a real request. The scripts-management routes (/recipes) stay
 * in server.ts.
 */

/** Plans whose steps are running right now, in this process. */
const running = new Set<string>();

export async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  // The cards a client needs to re-draw after a restart: the approval widget
  // otherwise only ever travelled over the live stream, so a pending plan
  // proposed before a restart had no surface left to decide it from.
  if (req.method === "GET" && url.pathname === "/plans/pending") {
    sendJson(res, 200, { plans: listPendingPlans() });
    return true;
  }

  /**
   * Run one step of a pending plan, without settling it.
   *
   * Approving a whole plan to find out whether its third step works is a bad
   * trade when the steps have side effects, and it is worse now that a step
   * can be Python. Testing is the same consent as approving, scoped to one
   * step the user is looking at: it runs what is in the editor, which may not
   * be what was proposed, and the plan stays pending either way.
   */
  const testMatch = url.pathname.match(/^\/plans\/([0-9a-f-]{8,})\/test$/);
  if (testMatch && req.method === "POST") {
    const plan = getPlan(testMatch[1]!);
    if (!plan) {
      sendJson(res, 404, { error: { message: "No such plan." } });
      return true;
    }
    if (!desktopEnabled()) {
      sendJson(res, 409, {
        error: { message: "Desktop control is off. Turn it on from Control my computer on a new chat in the app, or start enio with ENIO_DESKTOP=1." },
      });
      return true;
    }
    let body: { index?: unknown; script?: unknown; kind?: unknown } = {};
    try {
      body = JSON.parse((await readBody(req)) || "{}");
    } catch {
      /* an empty body just means "the step as stored" */
    }
    const steps = planSteps(plan);
    const index = Number(body.index ?? 0);
    const stored = steps[index];
    const typed = typeof body.script === "string" && body.script.trim() ? body.script : null;
    // A step added in the editor is not stored yet: it is tested from the
    // text that was sent. Only a test that names neither a stored step
    // nor any text has nothing to run.
    if (!stored && !typed) {
      sendJson(res, 400, { error: { message: `No step ${index + 1} in this plan.` } });
      return true;
    }
    const script = typed ?? stored!.script;
    const kind = PLAN_KINDS.includes(body.kind as PlanKind)
      ? (body.kind as PlanKind)
      : (stored?.kind ?? "applescript");
    // Where the person is: they are watching the test. Told to the hidden
    // screen as a run whose every app is theirs, so an app an earlier run
    // kept there comes back to them first, and nothing this opens is kept.
    const step = { script, kind };
    const out = await onScreen([step], null, async (screen) => {
      await screen.beforeStep(step);
      try {
        return await runScript(script, kind);
      } finally {
        await screen.afterStep();
      }
    }, { watched: true });
    sendJson(res, 200, { ok: out.ok, output: out.output });
    return true;
  }

  /**
   * Revise a pending plan by describing the change.
   *
   * Returns the revised steps rather than storing them: the user reads them
   * in the same editor they could have typed, and nothing is committed until
   * they approve. A bad revision costs a glance, not an action -- which is
   * what makes it safe to let the model rewrite its own proposal at all.
   */
  const reviseMatch = url.pathname.match(/^\/plans\/([0-9a-f-]{8,})\/revise$/);
  if (reviseMatch && req.method === "POST") {
    const plan = getPlan(reviseMatch[1]!);
    if (!plan) {
      sendJson(res, 404, { error: { message: "No such plan." } });
      return true;
    }
    let body: { instruction?: unknown; steps?: unknown } = {};
    try {
      body = JSON.parse((await readBody(req)) || "{}");
    } catch {
      /* an empty body is caught by the instruction check below */
    }
    // Revise what is on screen, including edits not yet approved -- otherwise
    // "now make it Python" would silently discard the line just typed.
    const base = Array.isArray(body.steps) && body.steps.length > 0
      ? (body.steps as Array<Record<string, unknown>>).map((st) => ({
          summary: String(st?.summary ?? ""),
          script: String(st?.script ?? ""),
          kind: PLAN_KINDS.includes(st?.kind as PlanKind)
            ? (st.kind as PlanKind)
            : ("applescript" as PlanKind),
        }))
      : planSteps(plan);

    const out = await revisePlan(base, String(body.instruction ?? ""), plan.summary);
    if (!out.ok) {
      sendJson(res, 400, { error: { message: out.reason ?? "Could not revise that." } });
      return true;
    }
    sendJson(res, 200, { steps: out.steps });
    return true;
  }

  const planMatch = url.pathname.match(/^\/plans\/([0-9a-f-]{8,})\/(approve|save|decline)$/);
  if (planMatch && req.method === "POST") {
    const [, id, action] = planMatch;
    const plan = getPlan(id!);
    if (!plan) {
      sendJson(res, 404, { error: { message: "No such plan." } });
      return true;
    }
    if (plan.status !== "pending") {
      // Re-approving a plan would run it twice, which for anything with a side
      // effect is the difference between one email and two.
      sendJson(res, 409, { error: { message: `This plan was already ${plan.status}.` } });
      return true;
    }

    // Not while its steps are running: the run would go on and settle the
    // plan as approved over a card that said it was discarded.
    if (running.has(plan.id)) {
      sendJson(res, 409, { error: { message: "This plan is already running." } });
      return true;
    }

    if (action === "decline") {
      settlePlan(plan.id, "declined");
      sendJson(res, 200, { status: "declined" });
      return true;
    }

    // The flag gates execution, not just proposal. A plan proposed while
    // ENIO_DESKTOP was on must not run after the user turns it off — the plan
    // stays pending rather than settling, so re-enabling the flag revives it.
    //
    // One plan runs without it: opening an app the model went to open
    // unasked. That open ran with no flag and no question before it was
    // made a plan, so asking first cannot be what makes it need the flag.
    // Only as stored, though -- an edited step is whatever was typed.
    // Judged by what would run, not by the label the plan was stored
    // with: the steps can have been edited and stored since (a save that
    // failed on its name keeps the edit), and the label does not change.
    const opensOnly = opensAnAppOnly(plan);
    if (!desktopEnabled() && !opensOnly) {
      sendJson(res, 409, {
        error: {
          message:
            "Desktop control is switched off, so this plan cannot run. " +
            "Turn it on from Control my computer on a new chat in the app, or start enio with ENIO_DESKTOP=1 to approve it.",
        },
      });
      return true;
    }

    // Both approve and save may carry edited steps: what the user reads in the
    // sheet is what they are consenting to, so if they changed it, the changed
    // text is the plan. Stored before running so the record, the approval and
    // the execution are the same thing rather than three versions of it.
    let body: { name?: unknown; safe?: unknown; steps?: unknown } = {};
    try {
      body = JSON.parse((await readBody(req)) || "{}");
    } catch {
      /* no body is the ordinary case: approve exactly what was proposed */
    }

    // The name is checked before anything is stored or run: execution is
    // one-shot, and a refusal here must leave the plan as it was. Checked
    // after the edit was written, a bad name left the edited steps in a
    // plan nobody had run.
    let saveAs: string | undefined;
    if (action === "save") {
      const name = normalizeRecipeName(String(body.name ?? ""));
      if (!name) {
        sendJson(res, 400, { error: { message: "Name is too short." } });
        return true;
      }
      saveAs = name;
    }

    // One run at a time, for every client, and the claim is made before
    // anything is stored. The plan settles only when its steps have
    // finished, so a second request arriving meanwhile (Enter held in a
    // name field, a double click, two windows) passed the "still pending"
    // check and ran every step again -- and, refused later than this,
    // had already written its own steps over the ones that were running.
    // The body was awaited above, so the plan is looked at again here:
    // everything from this check to the claim is synchronous.
    const now = getPlan(plan.id);
    if (!now || now.status !== "pending") {
      sendJson(res, 409, { error: { message: `This plan was already ${now?.status ?? "removed"}.` } });
      return true;
    }
    if (running.has(plan.id)) {
      sendJson(res, 409, { error: { message: "This plan is already running." } });
      return true;
    }
    running.add(plan.id);
    try {
      if (Array.isArray(body.steps) && body.steps.length > 0) {
        const edited = (body.steps as Array<Record<string, unknown>>)
          .map((st) => ({
            summary: String(st?.summary ?? "").trim(),
            script: String(st?.script ?? ""),
            kind: PLAN_KINDS.includes(st?.kind as PlanKind)
              ? (st.kind as PlanKind)
              : ("applescript" as PlanKind),
          }))
          .filter((st) => st.script.trim());
        if (edited.length === 0) {
          sendJson(res, 400, { error: { message: "Every step was emptied." } });
          return true;
        }
        if (!desktopEnabled() && JSON.stringify(edited.map((st) => st.script)) !== JSON.stringify(planSteps(plan).map((st) => st.script))) {
          sendJson(res, 409, {
            error: { message: "Desktop control is switched off, so this step can only run as it was written. Turn it on from Control my computer on a new chat in the app, or start enio with ENIO_DESKTOP=1 to run a changed one." },
          });
          return true;
        }
        replacePlanSteps(plan.id, edited);
        plan.payload = JSON.stringify(edited);
      }

      const outcome = await approvePlan(plan, { saveAs, safe: body.safe === true });
      // What ran, said in the conversation it was proposed in (plans.ts).
      const reply = recordPlanOutcome(plan, outcome);
      // Saved as a script, it is kept as an example as well, so the same
      // sentence with another number is not begun from nothing
      // (lesson-store.ts, keepFromScript). Only a plan the model wrote for
      // the request: what the harness compiled is for that one time.
      const example = outcome.savedAs && !plan.source ? keepFromScript(getPlan(plan.id) ?? plan, currentModelId()) : undefined;
      sendJson(res, 200, { ...outcome, reply, sessionId: plan.sessionId, ...(example ? { example } : {}) });
    } finally {
      running.delete(plan.id);
    }
    return true;
  }

  // Try again: the plan is set aside and the request it was written for
  // comes back, for the client to ask again as an ordinary turn. Nothing
  // is generated here -- a plan is written by a turn, with every guard a
  // turn has, and the person sees it asked.
  const retryMatch = url.pathname.match(/^\/plans\/([0-9a-f-]{8,})\/retry$/);
  if (retryMatch && req.method === "POST") {
    if (running.has(retryMatch[1]!)) {
      sendJson(res, 409, { error: { message: "This plan is already running." } });
      return true;
    }
    const retried = retryPlan(retryMatch[1]!);
    if (retried.ok) sendJson(res, 200, { status: "declined", request: retried.request });
    else sendJson(res, /No such/.test(retried.reason) ? 404 : 409, { error: { message: retried.reason } });
    return true;
  }

  // Run again: a plan that ran comes back as a new plan with the same
  // steps, waiting. Nothing runs here; the copy is approved like any plan,
  // on its own card, so the one-shot rule above still holds for both.
  const againMatch = url.pathname.match(/^\/plans\/([0-9a-f-]{8,})\/again$/);
  if (againMatch && req.method === "POST") {
    if (running.has(againMatch[1]!)) {
      sendJson(res, 409, { error: { message: "This plan is still running." } });
      return true;
    }
    const again = againPlan(againMatch[1]!);
    if (!again.ok) {
      sendJson(res, /No such/.test(again.reason) ? 404 : 409, { error: { message: again.reason } });
      return true;
    }
    const p = again.plan;
    sendJson(res, 200, { id: p.id, summary: p.summary, steps: planSteps(p), request: p.request ?? null, source: p.source ?? null, sessionId: p.sessionId });
    return true;
  }

  // Run without asking next time: a person's press under a run that
  // worked (plans.ts, greenlightPlan). Nothing runs here; what it changes
  // is what the next request for the same thing does. Refused while the
  // plan's steps are still running, since what ran is not known yet.
  const greenMatch = url.pathname.match(/^\/plans\/([0-9a-f-]{8,})\/greenlight$/);
  if (greenMatch && req.method === "POST") {
    if (running.has(greenMatch[1]!)) {
      sendJson(res, 409, { error: { message: "This plan is still running." } });
      return true;
    }
    const given = greenlightPlan(greenMatch[1]!);
    // The press that saves the steps as a safe script keeps them as an
    // example too, by the rule a script saved from the sheet has.
    const lit = given.ok && given.kind === "script" ? getPlan(greenMatch[1]!) : null;
    const example = lit && !lit.source ? keepFromScript(lit, currentModelId()) : undefined;
    if (given.ok) sendJson(res, 200, example ? { ...given, example } : given);
    else sendJson(res, /No such/.test(given.reason) ? 404 : 409, { error: { message: given.reason } });
    return true;
  }

  // Ask first next time: the greenlight taken back, from the card of
  // something greenlit.
  const askMatch = url.pathname.match(/^\/plans\/([0-9a-f-]{8,})\/ask-first$/);
  if (askMatch && req.method === "POST") {
    const taken = askFirstAgain(askMatch[1]!);
    if (taken.ok) sendJson(res, 200, taken);
    else sendJson(res, /No such/.test(taken.reason) ? 404 : 409, { error: { message: taken.reason } });
    return true;
  }

  return false;
}
