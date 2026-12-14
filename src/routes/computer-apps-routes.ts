import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { readBody, sendJson } from "../http-util.js";
import { FILE_GONE, appsStatus, openInEditor, setEditor } from "../computer-apps.js";
import { safePath } from "../tools/fs.js";
import { editorFolder } from "../assets.js";
import { madeCode, projectHolding } from "../made-project.js";
import { activeProject } from "../project.js";

/**
 * The apps on this computer that Enio hands work to, over the authed
 * loopback: which editor, and "open this there". The path arrives in the
 * same alias grammar the tools use and goes through safePath, so a client
 * can only open what the person attached or Enio wrote -- never an
 * arbitrary string handed to a shell.
 *
 * These were `/apps` until Enio had apps of its own (src/apps/). "App"
 * alone now means one of those, and a program on the machine is a computer
 * app, in the window and here. `/apps/editor` and `/apps/open` still
 * answer: the installed window is frozen at packaging time and runs
 * against this code, so a window built before the rename would lose its
 * "Edit in…" buttons the next time the app was restarted. Neither name can
 * be an app's id (RESERVED_APP_IDS). Take both out once no such window is
 * installed.
 */
export async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (url.pathname === "/computer/apps") {
    if (req.method !== "GET") return false;
    sendJson(res, 200, appsStatus());
    return true;
  }
  if (url.pathname === "/computer/apps/editor" || url.pathname === "/apps/editor") {
    if (req.method !== "POST") return false;
    const body = JSON.parse((await readBody(req)) || "{}") as { id?: unknown };
    try {
      setEditor(body.id == null || body.id === "" ? null : String(body.id));
      sendJson(res, 200, appsStatus());
    } catch (err) {
      sendJson(res, 400, { error: { message: (err as Error).message } });
    }
    return true;
  }
  // Where a file's folder is on disk, in full: what the editor would be
  // handed, and what a terminal needs. A reply names its files the way
  // the tools address them ("assets/2026-…/app"), which is relative to a
  // workspace a terminal is not in; the window shows this under the reply.
  if (url.pathname === "/computer/apps/folder") {
    if (req.method !== "GET") return false;
    try {
      const abs = safePath(String(url.searchParams.get("path") ?? ""));
      // Gone is an answer of its own: the card under a reply says so, where
      // any other refusal leaves the line away.
      if (!existsSync(abs)) {
        sendJson(res, 404, { error: { message: FILE_GONE } });
        return true;
      }
      const isFolder = statSync(abs).isDirectory();
      // Whether that folder is a code project Enio made, and the project
      // it is already attached to: what the card under the reply offers.
      const made = isFolder ? null : madeCode(String(url.searchParams.get("path") ?? ""));
      const held = made ? projectHolding(made.folder) : null;
      sendJson(res, 200, {
        folder: editorFolder(abs) ?? (isFolder ? abs : dirname(abs)),
        code: Boolean(made),
        project: held ? { id: held.id, name: held.name, open: activeProject()?.id === held.id } : null,
      });
    } catch (err) {
      sendJson(res, 400, { error: { message: (err as Error).message } });
    }
    return true;
  }
  if (url.pathname === "/computer/apps/open" || url.pathname === "/apps/open") {
    if (req.method !== "POST") return false;
    const body = JSON.parse((await readBody(req)) || "{}") as { path?: unknown; line?: unknown; editor?: unknown };
    let abs: string;
    try {
      abs = safePath(String(body.path ?? ""));
    } catch (err) {
      sendJson(res, 400, { error: { message: (err as Error).message } });
      return true;
    }
    // An editor handed a path that is not there opens an empty tab under
    // that name, and the press reads as having worked.
    if (!existsSync(abs)) {
      sendJson(res, 404, { error: { message: FILE_GONE } });
      return true;
    }
    const line = Number(body.line);
    const result = openInEditor(abs, {
      line: Number.isFinite(line) && line > 0 ? line : undefined,
      editorId: body.editor ? String(body.editor) : null,
      // Worked out here from the resolved path, never taken from the
      // body: a client says which file, and the store says which folder.
      folder: editorFolder(abs),
    });
    if (!result.ok) {
      sendJson(res, 409, { error: { message: result.reason } });
      return true;
    }
    sendJson(res, 200, result);
    return true;
  }
  return false;
}
