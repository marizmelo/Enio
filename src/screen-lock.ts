import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { config } from "./config.js";

/**
 * Whether this computer's screen is locked: true, false, or null when it
 * cannot be told (not a Mac, no bridge, the question failed).
 *
 * It matters since Enio can be asked for things by somebody who is not at
 * the computer. A locked screen is then the likeliest reason a screenshot
 * shows nothing of use or a click finds no window, and without this both
 * read as Enio getting it wrong. The harness asks; no model is told to
 * guess from a picture of a lock screen.
 *
 * Null is never treated as locked. Nothing is refused on this answer: it
 * is added to what is said, because which steps still work under a locked
 * screen has not been measured.
 *
 * A file of its own because both a tool and the plan runner ask, and the
 * tools already import the runner.
 */
const bridge = (): string => join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "ax_bridge.py");
const python = (): string => join(config.runtimeDir, ".venv", "bin", "python");

export async function screenLocked(): Promise<boolean | null> {
  if (process.platform !== "darwin") return null;
  if (!existsSync(bridge()) || !existsSync(python())) return null;
  try {
    const { stdout } = await promisify(execFile)(python(), [bridge(), "locked"], { timeout: 5000 });
    const answer = JSON.parse(stdout) as { ok?: unknown; locked?: unknown };
    return answer.ok === true && typeof answer.locked === "boolean" ? answer.locked : null;
  } catch {
    return null;
  }
}

/** What a screenshot says in place of a reading of the lock screen. */
export const LOCKED_SCREEN =
  "This computer's screen is locked, so there is nothing on it to read: a screenshot now would be of the lock screen. " +
  "It has to be unlocked at the computer. Say that, and do not describe the screen.";

/** Added under a step that failed while the screen was locked. It says
 *  what was so, not that it was the cause: that is not known. */
export const LOCKED_STEP = "This computer's screen was locked when this ran. A step that clicks or types in a window may need it unlocked.";

/** A failed step's output with the fact added, when it is one. */
export function withLockNote(output: string, locked: boolean | null): string {
  return locked === true ? `${output}${output.trim() ? "\n" : ""}${LOCKED_STEP}` : output;
}
