// Builds the phone app's page into www/: the window's own sources
// (desktop/renderer/src), entered through mobile/src/main.js.
//
// The same three steps as desktop/build.mjs, with that project's own lint,
// Tailwind and esbuild, because the bundle is that project's code: one tree
// and one set of rules, so a fix to a form is a fix on the phone too.
// What differs is the entry (a keychain and a camera in place of the Mac
// app's bridge) and the page's policy on where it may connect.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.join(here, "..", "desktop");
const renderer = path.join(desktop, "renderer", "src");
const outdir = path.join(here, "www");
// esbuild is the desktop project's: one version builds both pages.
const { build } = createRequire(path.join(desktop, "package.json"))("esbuild");

mkdirSync(outdir, { recursive: true });

function run(bin, args, cwd) {
  const result = spawnSync(path.join(desktop, "node_modules", ".bin", bin), args, { cwd, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${bin} failed.`);
}

// The same patch desktop/build.mjs makes, for the same white page: see there.
const talkingheadPatch = {
  name: "talkinghead-no-worklet",
  setup(b) {
    b.onLoad({ filter: /@met4citizen[\\/]talkinghead[\\/]modules[\\/]talkinghead\.mjs$/ }, async (args) => {
      const needle = "const workletUrl = new URL('./playback-worklet.js', import.meta.url);";
      const source = await readFile(args.path, "utf8");
      if (!source.includes(needle)) throw new Error(`talkinghead: worklet line not found in ${args.path}`);
      return { contents: source.replace(needle, "const workletUrl = null;"), loader: "js" };
    });
  },
};

run("eslint", ["renderer/src"], desktop);
run("tailwindcss", ["--input", path.join(renderer, "styles", "globals.css"), "--output", path.join(outdir, "styles.css"), "--minify"], desktop);

const result = await build({
  entryPoints: [path.join(here, "src", "main.js")],
  bundle: true,
  minify: true,
  sourcemap: false,
  target: "es2022",
  format: "iife",
  outfile: path.join(outdir, "bundle.js"),
  jsx: "automatic",
  loader: { ".js": "jsx", ".jsx": "jsx", ".svg": "text" },
  alias: { "@": renderer },
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [talkingheadPatch],
  metafile: true,
  logLevel: "info",
});

copyFileSync(path.join(here, "src", "index.html"), path.join(outdir, "index.html"));
for (const [file, info] of Object.entries(result.metafile.outputs)) console.log(`${file}: ${(info.bytes / 1024).toFixed(1)} KiB`);
