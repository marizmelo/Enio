// Builds the face builder into face-builder/dist/: one bundle, one page, one
// stylesheet, and MediaPipe's WebAssembly copied beside them.
//
// Two steps, as in desktop/build.mjs: Tailwind scans the sources for class
// names and writes plain CSS, then esbuild bundles the JS.
//
// Like the desktop renderer this is plain JSX that esbuild bundles without
// checking names, so the lint runs first and fails the build: an unimported
// component otherwise builds green and throws at render.
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const outdir = path.join(here, "dist");
// The animation engine and the drawing are the window's own code, which the
// builder borrows: Enio must be able to play a face with this app absent.
const face = path.join(here, "..", "desktop", "renderer", "src", "lib", "face");
// Words become mouth shapes by the module the window's 3D head already uses,
// taken from the window's own install so there is one copy of it.
const LIPSYNC = "@met4citizen/talkinghead/modules/lipsync-en.mjs";
const desktop = path.join(here, "..", "desktop");
const lipsync = path.join(desktop, "node_modules", ...LIPSYNC.split("/"));
// The page is drawn with the window's own components (shadcn, in
// desktop/renderer/src/components/ui) and its colours, so the two look like
// one product and a restyle is made once. Only those two folders are let
// in: the builder must not come to lean on the rest of the window.
const windowSrc = path.join(desktop, "renderer", "src");
const fromWindow = (name) => path.join(desktop, "node_modules", name);

// MediaPipe loads these two by name from the folder it is pointed at. They
// come out of the installed package, never off a CDN, and a release that
// renames one fails here and not in the page.
const WASM = ["vision_wasm_internal.js", "vision_wasm_internal.wasm"];

// The window's Tailwind, because the classes it writes are the window's
// components': a second copy here could be a second version of them.
function styles() {
  const bin = path.join(desktop, "node_modules", ".bin", "tailwindcss");
  const result = spawnSync(bin, ["--input", path.join(here, "src", "styles.css"), "--output", path.join(outdir, "styles.css"), "--minify"], { cwd: here, stdio: "inherit" });
  if (result.status !== 0) throw new Error("Tailwind build failed.");
}

function lint() {
  const bin = path.join(here, "node_modules", ".bin", "eslint");
  const result = spawnSync(bin, ["src"], { cwd: here, stdio: "inherit" });
  if (result.status !== 0) throw new Error("Lint failed.");
}

async function run() {
  lint();
  if (!existsSync(lipsync)) throw new Error("The window's packages are not installed: run npm install in desktop/ first.");
  mkdirSync(path.join(outdir, "wasm"), { recursive: true });
  styles();
  await build({
    entryPoints: [path.join(here, "src", "main.jsx")],
    bundle: true,
    minify: true,
    sourcemap: false,
    target: "es2022",
    format: "iife",
    outfile: path.join(outdir, "bundle.js"),
    loader: { ".js": "jsx", ".jsx": "jsx" },
    jsx: "automatic",
    alias: {
      "@face": face,
      [LIPSYNC]: lipsync,
      "@/components/ui": path.join(windowSrc, "components", "ui"),
      "@/lib/utils": path.join(windowSrc, "lib", "utils.js"),
      // One React for the page and for the components it borrows: two
      // copies is two sets of hooks, and every borrowed component throws.
      react: fromWindow("react"),
      "react-dom": fromWindow("react-dom"),
      "lucide-react": fromWindow("lucide-react"),
      // What the borrowed resizable panels are made of; the window's copy.
      "react-resizable-panels": fromWindow("react-resizable-panels"),
    },
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "info",
  });
  copyFileSync(path.join(here, "src", "index.html"), path.join(outdir, "index.html"));
  const from = path.join(here, "node_modules", "@mediapipe", "tasks-vision", "wasm");
  for (const name of WASM) {
    const file = path.join(from, name);
    if (!existsSync(file)) throw new Error(`MediaPipe no longer ships ${name}; read its package and update WASM in build.mjs.`);
    copyFileSync(file, path.join(outdir, "wasm", name));
  }
}

run().catch((err) => {
  console.error(err.message ?? err);
  process.exit(1);
});
