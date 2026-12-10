#!/usr/bin/env node
/**
 * Make node-pty's spawn helper runnable.
 *
 * The terminal panel starts a shell through node-pty, which on macOS
 * launches it by way of a small program of its own, `spawn-helper`. The
 * package ships that file without the execute bit and sets it in an install
 * script; with install scripts held back (npm's allowScripts) the bit is
 * never set, and every shell then fails with "posix_spawnp failed", which
 * says nothing about a permission. The main process sets it too, but a
 * packaged app is copied with the modes its files had, so it is done here
 * before either `start` or `dist`.
 *
 * Idempotent, and scoped to this project's node_modules.
 */
import { chmodSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "node_modules", "node-pty");
for (const dir of [path.join(root, "build", "Release"), ...prebuilt()]) {
  const helper = path.join(dir, "spawn-helper");
  if (existsSync(helper)) chmodSync(helper, 0o755);
}

function prebuilt() {
  const dir = path.join(root, "prebuilds");
  return existsSync(dir) ? readdirSync(dir).map((name) => path.join(dir, name)) : [];
}
