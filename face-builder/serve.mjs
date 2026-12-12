// A local server for working on the face builder, and nothing else.
//
// Enio will serve the built page itself, behind its token. Until that route
// exists this stands in for it, and it sends the policy that route will send:
// scripts from here only, WebAssembly allowed, no eval. MediaPipe running
// under that policy is one of the things this page is here to find out.
//
// It listens on loopback only and hands out a closed list of files: the
// build, the landmark model from Enio's data folder, and pictures from one
// folder to try the page on (face-builder/samples, which git ignores, or
// FACE_SAMPLE_DIR).
import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, "dist");
const dataDir = process.env.ENIO_DATA_DIR || path.join(homedir(), ".enio");
const model = path.join(dataDir, "avatar", "models", "face_landmarker.task");
const samples = process.env.FACE_SAMPLE_DIR || path.join(here, "samples");
const port = Number(process.env.PORT || 8790);

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "connect-src 'self' blob:",
  "img-src 'self' blob: data:",
  "media-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join("; ");

const FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/bundle.js": ["bundle.js", "text/javascript; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
  "/wasm/vision_wasm_internal.js": ["wasm/vision_wasm_internal.js", "text/javascript; charset=utf-8"],
  "/wasm/vision_wasm_internal.wasm": ["wasm/vision_wasm_internal.wasm", "application/wasm"],
};
const PICTURES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

function resolve(pathname) {
  if (FILES[pathname]) return [path.join(dist, FILES[pathname][0]), FILES[pathname][1]];
  if (pathname === "/model/face_landmarker.task") return [model, "application/octet-stream"];
  const sample = /^\/sample\/([A-Za-z0-9._-]{1,80})$/.exec(pathname);
  if (sample && samples) {
    const type = PICTURES[path.extname(sample[1]).toLowerCase()];
    if (type && !sample[1].startsWith(".")) return [path.join(samples, sample[1]), type];
  }
  return null;
}

createServer((req, res) => {
  const { pathname } = new URL(req.url, "http://127.0.0.1");
  const found = req.method === "GET" ? resolve(pathname) : null;
  if (!found || !existsSync(found[0]) || !statSync(found[0]).isFile()) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "content-security-policy": CSP });
    res.end(pathname === "/model/face_landmarker.task" ? "The landmark model is not installed." : "Not found.");
    return;
  }
  res.writeHead(200, {
    "content-type": found[1],
    "content-length": statSync(found[0]).size,
    "content-security-policy": CSP,
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  });
  createReadStream(found[0]).pipe(res);
}).listen(port, "127.0.0.1", () => {
  console.log(`face builder on http://127.0.0.1:${port}`);
});
