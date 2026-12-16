import type { IncomingMessage, ServerResponse } from "node:http";
import { cleanScripts, computerAppIssue, computerScriptsIssue, tryScripts, wasTried } from "../computer-step.js";
import { writeComputerStep } from "../computer-step-write.js";
import { readBody, sendJson } from "../http-util.js";
import type { PlanStep } from "../plans.js";
import { appsOnDisk } from "../tools/ax.js";
import type { RouteContext } from "./index.js";

/**
 * A step of an automation in an app on this computer (computer-step.ts),
 * the four things its editor asks:
 *
 *   GET  /computer/apps/installed                 the apps to pick from, off the disk
 *   POST /pipelines/computer-step/write { app, task }     Enio's operator writes the script; nothing runs
 *   POST /pipelines/computer-step/try   { app, scripts }  runs them now, and notes them as tried when all ran
 *   POST /pipelines/computer-step/tried { app, scripts }  whether these, as they stand, were tried; runs nothing
 *
 * A press each, from the editor. Write and try answer 200 with `ok` for
 * anything they could read, so a failed try still carries what each
 * script said; a body that cannot be read is a 400.
 *
 * Whoever holds the bearer token can try a step, which runs it on this
 * computer, as they can test a plan's step (`/plans/:id/test`); both need
 * desktop control on. docs/remote-access.md says so.
 */
export async function handle(req: IncomingMessage, res: ServerResponse, url: URL, ctx?: RouteContext): Promise<boolean> {
  if (url.pathname === "/computer/apps/installed") {
    if (req.method !== "GET") return false;
    sendJson(res, 200, { apps: await appsOnDisk() });
    return true;
  }
  const paths = ["/pipelines/computer-step/write", "/pipelines/computer-step/try", "/pipelines/computer-step/tried"];
  if (!paths.includes(url.pathname)) return false;
  if (req.method !== "POST") return false;

  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse((await readBody(req)) || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    body = parsed as Record<string, unknown>;
  } catch {
    sendJson(res, 400, { ok: false, reason: "That request could not be read." });
    return true;
  }
  const app = typeof body.app === "string" ? body.app : "";

  // Asked of the text as it stands in the editor, saved or not: the digest
  // is the server's to work out (computer-step.ts, scriptsMark), so the
  // window holds no second copy of how it is made.
  if (url.pathname === "/pipelines/computer-step/tried") {
    const scripts = body.scripts ?? [];
    const tried = !computerAppIssue(app) && !computerScriptsIssue(scripts) && wasTried(app, cleanScripts(scripts as PlanStep[]));
    sendJson(res, 200, { tried });
    return true;
  }

  if (url.pathname === "/pipelines/computer-step/try") {
    // Held to its shape inside, before anything runs.
    sendJson(res, 200, await tryScripts(app, (body.scripts ?? []) as PlanStep[]));
    return true;
  }

  const registry = ctx?.registry?.();
  if (!registry) {
    sendJson(res, 503, { ok: false, reason: "Enio is still starting." });
    return true;
  }
  // The window closing, or Stop, ends the model's turn.
  const control = new AbortController();
  res.once("close", () => {
    if (!res.writableEnded) control.abort();
  });
  const written = await writeComputerStep(app, typeof body.task === "string" ? body.task : "", registry, { signal: control.signal });
  if (!res.writableEnded) sendJson(res, 200, written);
  return true;
}
