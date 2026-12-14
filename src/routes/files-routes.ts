import type { IncomingMessage, ServerResponse } from "node:http";
import { createReadStream, statSync } from "node:fs";
import { extname } from "node:path";
import { sendJson } from "../http-util.js";
import { safePath } from "../tools/fs.js";

/**
 * A picture's bytes, for a client with no bridge to the disk.
 *
 * The Mac app draws a screenshot by asking its own main process for the
 * file (`read-attachment` in desktop/main.js). The phone app and a browser
 * have no main process, so the same read is here, held to the same rules:
 * a path the agent's own file tools would read (safePath: the workspace,
 * the asset store, the open project's folders, and nothing above any of
 * them), a picture by its extension, and a ceiling on its size.
 *
 * It widens nothing. Whoever holds the key can already have any file the
 * read tool reaches read out in a reply; this hands over fewer (pictures
 * only), and it is what lets "the pixels are the check on the reading"
 * hold off the Mac as it does on it.
 *
 * No SVG: it is a document that can carry script, and served from the
 * agent's own origin it would run there for anybody who opened it.
 */
const PREVIEWABLE: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
};

/** The Mac app's own ceiling for the same read (PREVIEW_LIMIT, desktop/main.js). */
export const PREVIEW_LIMIT = 20 * 1024 * 1024;

type Preview = { ok: true; path: string; mime: string; size: number } | { ok: false; status: number; message: string };

export function previewOf(name: string): Preview {
  const mime = PREVIEWABLE[extname(name).toLowerCase()];
  // Refused by its name before any path is built: the route answers for
  // pictures, and whether some other file exists is not its to say.
  if (!name || !mime) return { ok: false, status: 400, message: "Only a picture can be previewed." };
  let path: string;
  try {
    path = safePath(name);
  } catch {
    return { ok: false, status: 400, message: "That path is outside what Enio can read." };
  }
  try {
    const stat = statSync(path);
    if (!stat.isFile()) return { ok: false, status: 404, message: "No such picture." };
    if (stat.size > PREVIEW_LIMIT) return { ok: false, status: 413, message: "That picture is too large to preview." };
    return { ok: true, path, mime, size: stat.size };
  } catch {
    return { ok: false, status: 404, message: "No such picture." };
  }
}

export async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  if (req.method !== "GET" || url.pathname !== "/files/preview") return false;
  const found = previewOf(url.searchParams.get("name") ?? "");
  if (!found.ok) {
    sendJson(res, found.status, { error: { message: found.message } });
    return true;
  }
  res.writeHead(200, {
    "Content-Type": found.mime,
    "Content-Length": found.size,
    // The type is the one this route chose from the name; a browser must
    // not look inside and decide it is something that runs.
    "X-Content-Type-Options": "nosniff",
    // A screenshot is of somebody's screen. Nothing between here and the
    // client keeps a copy.
    "Cache-Control": "no-store",
  });
  createReadStream(found.path)
    .on("error", () => res.destroy())
    .pipe(res);
  return true;
}
