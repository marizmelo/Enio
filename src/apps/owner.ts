import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { installedApps } from "./manifest.js";

/**
 * Which app an automation belongs to, asked by the scheduler when a run
 * ends (tasks.ts), so that the app can say what it did.
 *
 * Its own file, apart from automation.ts, because the scheduler reads it:
 * nothing a schedule can reach may lead to making, changing or deleting an
 * app, and this file reaches only the loader. It reads the same
 * `automation.json` that automation.ts writes; the folder is the app, so
 * the claim is looked up there on each call and kept nowhere.
 */
export function ownerOf(pipelineId: string): { id: string; name: string } | null {
  const owner = appsThatRun().find((a) => a.pipeline === pipelineId);
  return owner ? { id: owner.id, name: owner.name } : null;
}

/**
 * The apps that own an automation, each with which one. Asked by a turn
 * too: "run Good Morning" in the conversation is read against these names
 * (run-ask.ts), and a turn may reach only the loader from here for the
 * reason the scheduler may.
 */
export function appsThatRun(): Array<{ id: string; name: string; pipeline: string }> {
  const out: Array<{ id: string; name: string; pipeline: string }> = [];
  for (const app of installedApps()) {
    try {
      const file = join(app.dir, "automation.json");
      if (!existsSync(file)) continue;
      const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      if (typeof raw.pipeline === "string" && raw.pipeline) out.push({ id: app.id, name: app.manifest.name, pipeline: raw.pipeline });
    } catch {
      // A file that cannot be read claims nothing.
    }
  }
  return out;
}

/**
 * What the person is told when an app's automation has run on its
 * schedule: the app's name over what its last step said, or over the fact
 * that it did not work. Written by the harness from the run; no model
 * decides whether to tell them, or what.
 */
export function runNotice(appName: string, run: { ok: boolean; reply: string; error: string }): { title: string; body: string } {
  const one = (text: string): string => text.replace(/\s+/g, " ").trim();
  if (run.ok && one(run.reply)) return { title: appName, body: one(run.reply) };
  const why = one(run.error).replace(/^n\d+ FAILED:\s*/u, "");
  return { title: appName, body: why ? `It did not work this time: ${why}` : "It ran and said nothing." };
}
