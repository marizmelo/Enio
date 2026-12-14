import type { IncomingMessage, ServerResponse } from "node:http";
import { statSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { readBody, sendJson } from "../http-util.js";
import { groupById, surveyHere } from "../data-groups.js";
import { defaultGroups, suggestedName } from "../data-export.js";
import { NotAnExport, reviewFile } from "../data-load.js";
import { Busy, dataJob, startExport, startLoad } from "../data-jobs.js";
import type { RouteContext } from "./index.js";

/**
 * A person's data over HTTP: what is here, an export of it to a zip, the
 * review of a zip, and a load from one.
 *
 * Every path is the main key's and no device's, for the reason pairing is:
 * an export with its keys group ticked is a file of every key Enio holds,
 * and a load can replace every conversation. A paired phone is refused.
 * Whoever holds the main key can do both; `docs/remote-access.md` says so.
 *
 * The file is a path on this computer that the window's own save or open
 * panel gave. It is held to a shape (absolute, a .zip, in a folder that is
 * there), not to a place: the person picked it.
 */
const refuse = (res: ServerResponse, status: number, message: string) => sendJson(res, status, { error: { message } });

async function bodyOf(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  try {
    const parsed = JSON.parse((await readBody(req)) || "{}") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** A path a zip may be written to or read from, or the sentence that says why not. */
function zipPath(value: unknown): { file: string } | { error: string } {
  if (typeof value !== "string" || !value || value.length > 2000 || value.includes("\0")) return { error: "Say which file." };
  if (!isAbsolute(value)) return { error: "The file has to be given with its whole path." };
  if (!/\.zip$/i.test(value)) return { error: "The file has to be a .zip." };
  if (isDir(value)) return { error: "That is a folder." };
  if (!isDir(dirname(value))) return { error: "The folder that file is in cannot be found." };
  return { file: value };
}

const ids = (value: unknown): string[] | null =>
  Array.isArray(value) && value.length <= 64 && value.every((v) => typeof v === "string" && !!groupById(v)) ? (value as string[]) : null;

export async function handle(req: IncomingMessage, res: ServerResponse, url: URL, ctx?: RouteContext): Promise<boolean> {
  if (url.pathname !== "/data" && !url.pathname.startsWith("/data/")) return false;
  if (ctx?.caller !== "main") {
    refuse(res, 403, "Exporting and loading Enio's data is done on the computer Enio runs on, not from a paired device.");
    return true;
  }

  if (req.method === "GET" && url.pathname === "/data") {
    sendJson(res, 200, { groups: surveyHere(), ticked: defaultGroups(), suggested: suggestedName(), job: dataJob() });
    return true;
  }

  if (req.method === "GET" && url.pathname === "/data/job") {
    sendJson(res, 200, { job: dataJob() });
    return true;
  }

  if (req.method !== "POST") {
    refuse(res, 404, "No such path.");
    return true;
  }
  const body = await bodyOf(req);
  if (!body) {
    refuse(res, 400, "The request could not be read.");
    return true;
  }
  const at = zipPath(body.file);
  if ("error" in at) {
    refuse(res, 400, at.error);
    return true;
  }

  if (url.pathname === "/data/review") {
    try {
      sendJson(res, 200, await reviewFile(at.file));
    } catch (err) {
      if (err instanceof NotAnExport) refuse(res, 400, err.message);
      else throw err;
    }
    return true;
  }

  if (url.pathname === "/data/export" || url.pathname === "/data/load") {
    const groups = ids(body.groups);
    if (!groups?.length) {
      refuse(res, 400, "Nothing was chosen.");
      return true;
    }
    // A reply being written is adding to what would be read or replaced.
    if (ctx.turnRunning?.()) {
      refuse(res, 409, "Enio is writing a reply. Try again when it is done.");
      return true;
    }
    try {
      if (url.pathname === "/data/export") sendJson(res, 202, { job: startExport(at.file, groups) });
      else if (typeof body.mark !== "string") refuse(res, 400, "Look at the file first.");
      // The tools follow what was loaded: an app, an account, an MCP server.
      else sendJson(res, 202, { job: startLoad(at.file, groups, body.mark, ctx.rebuildRegistry) });
    } catch (err) {
      if (err instanceof Busy) refuse(res, 409, err.message);
      else refuse(res, 400, (err as Error).message);
    }
    return true;
  }

  refuse(res, 404, "No such path.");
  return true;
}
