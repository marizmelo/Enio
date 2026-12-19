import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody, sendJson } from "../http-util.js";
import { JobBusy, jobState, startCheck, startScore, startShip, stopJob, writeShip, startWiden } from "../lesson-jobs.js";
import { maintainerOn, numberVariations, suggestedName } from "../lesson-ship.js";
import {
  LESSON_STATUSES,
  cloudTurns,
  keepCandidate,
  lessonFromTurn,
  lessonRow,
  lessonRows,
  practiceRows,
  setOff,
  setStatus,
  setVariations,
  startPractice,
  type LessonRow,
  type LessonStatus,
} from "../lesson-store.js";
import { HARNESS_CALLS_FIRST, LESSON_AREAS, LessonRefused, formsOf } from "../lessons.js";
import { startSession } from "../memory/store.js";
import { currentModelId } from "../model-settings.js";
import type { RouteContext } from "./index.js";

/**
 * Train my model, for the window. Thin routes over what `enio lessons`
 * already does (lessons-cli.ts): every one is a person's press, and the
 * machine is lesson-store.ts and lesson-jobs.ts.
 *
 * Nothing here asks a cloud model or names a provider. "Show how" is a
 * conversation the window opens with the task in the message box; the
 * person sends it as any message, and it is answered by whoever answers
 * the conversation. `POST /lessons/practice` only records that the
 * conversation is an exercise. A check asks Enio's own model, in another
 * process, and is refused while a reply is being written: the two would
 * share one model server, and what the check found would be about a model
 * that was busy.
 */
const ID = /^[a-z][a-z0-9-]{2,48}$/;

/** Whether this caller is offered the maintainer's presses: Enio's own key
 *  and not a paired device's (a phone must not write into a checkout), with
 *  the switch on. No key checked at all is taken for a device. */
const maintainer = (ctx?: RouteContext): boolean => ctx?.caller === "main" && maintainerOn();

/** A row as the window draws it. `forms` is the sentence it is shown for
 *  with another value, so the window can say where a kept lesson appears. */
const forWindow = (row: LessonRow) => ({
  id: row.lesson.id,
  area: row.lesson.area,
  owner: row.lesson.owner,
  task: row.lesson.task,
  calls: row.lesson.calls.map((c) => ({ name: c.name, args: c.args, result: c.result })),
  closing: row.lesson.closing,
  variations: row.lesson.variations,
  forms: formsOf(row.lesson).map((f) => [...f.before, "…", ...f.after].join(" ")),
  pool: row.pool,
  status: row.status,
  verdict: row.verdict,
  from: row.from,
  runs: row.runs,
  reported: row.reported,
  shown: row.shown,
  why: row.why,
  // Saved from a conversation on its own request (Learn how): the window
  // says so beside what was found, because that count is not a check.
  learned: row.learned,
  script: row.script,
  // Requests of its kind it could be checked on, where it has none: what
  // came with a cloud model's answer, or what the harness can write.
  suggest: row.suggest,
  // An agent the harness calls first is shown no lesson, so there is
  // nothing a check of one could find.
  checkable: !HARNESS_CALLS_FIRST.has(row.lesson.owner),
});

const AREAS = Object.entries(LESSON_AREAS).map(([id, owner]) => ({
  id,
  owner,
  // An area whose agent the harness calls first has no lessons
  // (HARNESS_CALLS_FIRST says what was measured).
  lessons: !HARNESS_CALLS_FIRST.has(owner),
}));

async function sent(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | null> {
  try {
    const body = JSON.parse((await readBody(req)) || "{}") as unknown;
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    /* said below */
  }
  sendJson(res, 400, { error: { message: "That request could not be read." } });
  return null;
}

export async function handle(req: IncomingMessage, res: ServerResponse, url: URL, ctx?: RouteContext): Promise<boolean> {
  if (url.pathname !== "/lessons" && !url.pathname.startsWith("/lessons/")) return false;
  const path = url.pathname;
  const model = currentModelId();
  const registry = ctx?.registry?.();
  const needsRegistry = () => {
    if (registry) return registry;
    sendJson(res, 503, { error: { message: "Enio's tools are not loaded yet. Try again in a moment." } });
    return null;
  };
  try {
    if (req.method === "GET" && path === "/lessons") {
      sendJson(res, 200, { model, areas: AREAS, lessons: lessonRows(model).map(forWindow), job: jobState(), maintainer: maintainer(ctx) });
      return true;
    }
    // The maintainer's: one of their lessons made one that comes with Enio
    // (lesson-ship.ts). Answered to Enio's own key, with the switch on, in
    // a checkout; to anybody else these say only that it is not offered.
    if (path === "/lessons/ship" || path === "/lessons/ship/write") {
      if (req.method === "GET" && path === "/lessons/ship") {
        const on = maintainer(ctx);
        const row = on ? lessonRow(url.searchParams.get("id") ?? "", model) : null;
        // What the form opens on. A name and, where the lesson's one value
        // is a number, the two requests it would be checked on.
        sendJson(res, 200, {
          maintainer: on,
          ...(row && row.pool === "own" ? { name: suggestedName(row.lesson.task), variations: row.lesson.variations.length >= 2 ? row.lesson.variations : (numberVariations(row.lesson) ?? []) } : {}),
        });
        return true;
      }
      if (req.method !== "POST") {
        sendJson(res, 404, { error: { message: "Not found" } });
        return true;
      }
      if (!maintainer(ctx)) {
        sendJson(res, 403, { error: { message: "Making a lesson one that comes with Enio is the maintainer's, on their own computer. It is turned on from a terminal there: enio lessons maintainer on" } });
        return true;
      }
      if (path === "/lessons/ship/write") {
        sendJson(res, 200, { job: writeShip() });
        return true;
      }
      const r = needsRegistry();
      const body = r ? await sent(req, res) : null;
      if (!r || !body) return true;
      if (ctx?.turnRunning?.()) throw new JobBusy("Enio is writing a reply. Check it when the reply has finished.");
      const variations = Array.isArray(body.variations) ? body.variations.map((v) => String(v ?? "")) : [];
      sendJson(res, 202, { job: await startShip(String(body.id ?? ""), String(body.name ?? ""), variations, Number(body.reps) || 3, r) });
      return true;
    }
    if (req.method === "GET" && path === "/lessons/job") {
      sendJson(res, 200, { job: jobState() });
      return true;
    }
    if (req.method === "DELETE" && path === "/lessons/job") {
      sendJson(res, 200, { stopped: stopJob(), job: jobState() });
      return true;
    }
    if (req.method === "GET" && path === "/lessons/practice") {
      const r = needsRegistry();
      if (r) sendJson(res, 200, { practice: practiceRows(r) });
      return true;
    }
    if (req.method === "POST" && path === "/lessons/practice") {
      const body = await sent(req, res);
      if (!body) return true;
      // A refusal leaves a conversation with no message in it, which no
      // list shows.
      const made = startPractice(startSession(), String(body.area ?? ""), body.task, Array.isArray(body.variations) ? body.variations : []);
      sendJson(res, 200, made);
      return true;
    }
    if (req.method === "GET" && path === "/lessons/replies") {
      const r = needsRegistry();
      if (r) {
        sendJson(res, 200, {
          replies: cloudTurns(r).map((t) => ({
            turnId: t.id,
            question: t.question,
            held: t.held ? `mine-${t.id}` : null,
            why: t.why,
            calls: t.lesson?.calls.map((c) => c.name) ?? null,
            owner: t.lesson?.owner ?? null,
          })),
        });
      }
      return true;
    }
    if (req.method === "POST" && path === "/lessons/from") {
      const r = needsRegistry();
      const body = r ? await sent(req, res) : null;
      if (!r || !body) return true;
      const turnId = Number(body.turnId);
      if (!Number.isInteger(turnId) || turnId <= 0) throw new LessonRefused("That is not a reply.");
      const lesson = keepCandidate(lessonFromTurn(turnId, r), turnId);
      sendJson(res, 200, { lesson: forWindow(lessonRow(lesson.id, model)!) });
      return true;
    }
    if (req.method === "POST" && path === "/lessons/score") {
      const body = await sent(req, res);
      if (!body) return true;
      if (ctx?.turnRunning?.()) throw new JobBusy("Enio is writing a reply. Run this when it has finished.");
      const area = typeof body.area === "string" && body.area ? body.area : null;
      sendJson(res, 202, { job: await startScore(area) });
      return true;
    }

    const one = /^\/lessons\/([a-z0-9-]+)\/(variations|status|switch|check|widen)$/.exec(path);
    if (one && ID.test(one[1]!)) {
      const [, id, what] = one as unknown as [string, string, string];
      if (what === "variations" && req.method === "PUT") {
        const body = await sent(req, res);
        if (!body) return true;
        setVariations(id, Array.isArray(body.variations) ? body.variations.map((v) => String(v ?? "")) : []);
        sendJson(res, 200, { lesson: forWindow(lessonRow(id, model)!) });
        return true;
      }
      if (what === "status" && req.method === "POST") {
        const body = await sent(req, res);
        if (!body) return true;
        const status = String(body.status ?? "");
        if (!(LESSON_STATUSES as readonly string[]).includes(status)) throw new LessonRefused("A lesson of yours is a candidate, kept or struck.");
        setStatus(id, status as LessonStatus);
        sendJson(res, 200, { lesson: forWindow(lessonRow(id, model)!) });
        return true;
      }
      if (what === "switch" && req.method === "POST") {
        const body = await sent(req, res);
        if (!body) return true;
        setOff(id, body.off === true);
        sendJson(res, 200, { lesson: forWindow(lessonRow(id, model)!) });
        return true;
      }
      // A check on other requests of the lesson's kind, which it keeps
      // only if the check found help (the store's rule, in lesson-jobs.ts).
      if (what === "widen" && req.method === "POST") {
        const r = needsRegistry();
        const body = r ? await sent(req, res) : null;
        if (!r || !body) return true;
        if (ctx?.turnRunning?.()) throw new JobBusy("Enio is writing a reply. Check it when the reply has finished.");
        sendJson(res, 202, { job: await startWiden(id, Array.isArray(body.variations) ? body.variations.map((v) => String(v ?? "")) : [], Number(body.reps) || 1, r) });
        return true;
      }
      if (what === "check" && req.method === "POST") {
        const r = needsRegistry();
        const body = r ? await sent(req, res) : null;
        if (!r || !body) return true;
        if (ctx?.turnRunning?.()) throw new JobBusy("Enio is writing a reply. Check it when the reply has finished.");
        sendJson(res, 202, { job: await startCheck(id, Number(body.reps) || 1, r) });
        return true;
      }
    }
  } catch (err) {
    if (err instanceof JobBusy) sendJson(res, 409, { error: { message: err.message } });
    else if (err instanceof LessonRefused) sendJson(res, 400, { error: { message: err.message } });
    else {
      console.error("lessons:", (err as Error).message);
      sendJson(res, 500, { error: { message: "That could not be done. Nothing was changed." } });
    }
    return true;
  }
  sendJson(res, 404, { error: { message: "Not found" } });
  return true;
}
