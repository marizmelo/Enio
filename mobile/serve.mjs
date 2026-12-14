// Serves www/ to a browser on this computer, to look at the phone app's
// page without a simulator. A browser has no keychain and no camera, so the
// pairing is pasted and is kept nowhere: reload and it is asked for again.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "www");
const port = Number(process.env.PORT ?? 8791);
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };

createServer(async (req, res) => {
  const name = new URL(req.url ?? "/", "http://localhost").pathname.replace(/^\/+/, "") || "index.html";
  const file = path.join(root, name);
  // Only what the build wrote, never a path that climbs out of www/.
  if (!file.startsWith(root + path.sep) || !TYPES[path.extname(file)]) {
    res.writeHead(404).end();
    return;
  }
  try {
    const bytes = await readFile(file);
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)], "Cache-Control": "no-store" }).end(bytes);
  } catch {
    res.writeHead(404).end();
  }
}).listen(port, "127.0.0.1", () => console.log(`Phone page on http://localhost:${port}`));
