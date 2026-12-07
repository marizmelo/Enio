import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ALLOWED_METHODS } from "./cors.js";

/**
 * A request from the window with a method the preflight does not list is
 * refused by the browser before it is sent, and nothing anywhere says so.
 * So the list is held to what the window actually sends.
 */
// The tests run from dist/, and the window's sources are not copied there.
const RENDERER = fileURLToPath(new URL("../desktop/renderer/src", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    return /\.jsx?$/.test(name) ? [full] : [];
  });
}

/** Every method the window's sources send, with each file that sends it,
 *  and the ones that are named as an argument to the apps' own helper. */
function scan(): { files: string[]; sent: Map<string, Set<string>>; viaHelper: Set<string> } {
  const files = sources(RENDERER);
  // Every file, not the last one seen: a method that leaves the list is
  // then reported for each file that would stop working.
  const sent = new Map<string, Set<string>>();
  const note = (method: string, file: string): void => void sent.set(method.toUpperCase(), (sent.get(method.toUpperCase()) ?? new Set<string>()).add(file));
  const viaHelper = new Set<string>();
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/\bmethod:\s*["'`]([A-Za-z]+)["'`]/g)) note(m[1]!, file);
    // The apps' own client names its method as an argument, `json("PUT",
    // body)`. Read only as `method: "PUT"`, every PUT, PATCH and POST of
    // that file went unseen, the routes that change an app among them.
    for (const m of text.matchAll(/\bjson\(\s*["'`]([A-Za-z]+)["'`]/g)) {
      note(m[1]!, file);
      viaHelper.add(m[1]!.toUpperCase());
    }
  }
  return { files, sent, viaHelper };
}

/** What is sent and not allowed: a line for each file that sends it. */
const refused = (sent: Map<string, Set<string>>, allowed: readonly string[]): string[] =>
  [...sent].flatMap(([method, by]) => (allowed.includes(method) ? [] : [...by].map((file) => `${method} is sent by ${file.slice(RENDERER.length + 1)} and is not in ALLOWED_METHODS`)));

test("every method the window sends is one the preflight allows", () => {
  const { files, sent, viaHelper } = scan();
  // An empty folder would pass, and has before (CLAUDE.md, the instant).
  assert.ok(files.length > 50, `found only ${files.length} window sources under ${RENDERER}`);
  assert.ok(sent.has("DELETE") && sent.has("POST"), "the scan found no requests: the pattern no longer matches the sources");
  // The helper renamed, or its method moved, fails here and does not empty the scan.
  assert.ok(viaHelper.has("PUT") && viaHelper.has("PATCH"), "lib/apps.js sends its methods through json(): the scan no longer sees them");
  assert.deepEqual(refused(sent, ALLOWED_METHODS), []);
});

test("a method taken off the list is reported for the file that names it only as an argument", () => {
  // This test's own test. lib/apps.js writes no `method: "PATCH"` anywhere,
  // so with PATCH off the list it is named only if the scan reads json().
  const APPS = join(RENDERER, "lib", "apps.js");
  assert.doesNotMatch(readFileSync(APPS, "utf8"), /\bmethod:\s*["'`]PATCH["'`]/, "lib/apps.js now writes the method out too, so it no longer shows this: hold it with another file");
  const without = (method: string): string[] =>
    refused(
      scan().sent,
      ALLOWED_METHODS.filter((allowed) => allowed !== method),
    );
  assert.ok(without("PATCH").includes("PATCH is sent by lib/apps.js and is not in ALLOWED_METHODS"), without("PATCH").join("\n"));
  assert.ok(without("PUT").includes("PUT is sent by lib/apps.js and is not in ALLOWED_METHODS"), without("PUT").join("\n"));
});
