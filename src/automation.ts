import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";

/**
 * Whether a vouched-for recipe may run without asking again.
 *
 * Two switches, deliberately, because they answer different questions.
 * ENIO_DESKTOP asks *can this act at all*; auto-run asks *may it act without
 * stopping to ask*. Collapsing them would mean turning on the ability to
 * change the machine and the ability to do it unattended in the same gesture,
 * which is exactly the kind of bundled consent this codebase already refused
 * once for reads and writes.
 *
 * The line that matters, and it is not negotiable by any setting: auto-run
 * applies **only to what a person explicitly marked safe**: a script they
 * ticked, or greenlit under a run of it that worked, and a browser they
 * greenlit under a page it went to. A plan the model has just composed
 * always goes to the approval sheet, however this is set. Auto is a
 * statement about a specific script someone read and vouched for, never
 * about the model's judgement in general.
 *
 * The press under a run that worked marks it and turns this on as well
 * (plans.ts, greenlightPlan). The owner asked for one way to greenlight a
 * plan (15 December 2026), and a mark that did nothing until a second
 * switch in another tab was turned on was two consents for one intent.
 * This stays the one place that stops all of it at once.
 *
 * Persisted machine-wide, next to the model choice, for the same reason: a
 * decision about how this machine behaves has to outlive the process that
 * made it, and it is not per-data-directory.
 */

const SETTING_FILE = "automation.json";

interface AutomationSetting {
  autoRun?: boolean;
  /** Browsers in which a page the person asks for is gone to unasked. */
  pages?: string[];
}

function stored(): AutomationSetting {
  try {
    const parsed = JSON.parse(readFileSync(join(config.machineStateDir, SETTING_FILE), "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as AutomationSetting) : {};
  } catch {
    return {};
  }
}

// Written whole from what was read: each half is a person's decision, and
// writing one must not forget the other. The first version wrote
// `{ autoRun }` alone, which was right while that was all there was.
function store(next: AutomationSetting): void {
  mkdirSync(config.machineStateDir, { recursive: true });
  writeFileSync(join(config.machineStateDir, SETTING_FILE), JSON.stringify(next, null, 2) + "\n");
}

/** What the environment says, when it says anything: it wins over the
 *  stored switch, so a greenlight pressed under ENIO_AUTO_RUN=0 is kept
 *  and does nothing until the variable is gone. */
export function autoRunFromEnv(): boolean | null {
  const env = process.env.ENIO_AUTO_RUN ?? process.env.MAPLE_AUTO_RUN;
  return env == null ? null : env === "1" || env.toLowerCase() === "true";
}

export function autoRunEnabled(): boolean {
  // Off is the correct default for a setting that removes a question.
  return autoRunFromEnv() ?? stored().autoRun === true;
}

export function setAutoRun(on: boolean): void {
  store({ ...stored(), autoRun: on });
}

const MAX_PAGES = 12;

/**
 * The browsers a person said may go to a page without asking.
 *
 * Only a press under a page that one of them went to puts a browser here
 * (plans.ts, greenlightPlan); no tool, turn, automation or route that takes
 * a name adds one. What goes without asking is the harness's own step,
 * `open -a <browser> <address>`, read off the person's words with nothing a
 * model wrote in it, so the address is the one thing that changes and the
 * greenlight holds for every address (agent.ts, goToRequest).
 */
export function pagesWithoutAsking(): string[] {
  const list = stored().pages;
  if (!Array.isArray(list)) return [];
  const names = list.filter((b): b is string => typeof b === "string" && b.trim().length > 0 && b.length <= 80);
  return [...new Set(names)].slice(0, MAX_PAGES);
}

export function setPageWithoutAsking(browser: string, on: boolean): void {
  const kept = pagesWithoutAsking().filter((b) => b !== browser);
  store({ ...stored(), pages: on ? [...kept, browser].slice(-MAX_PAGES) : kept });
}

/** Whether a page asked for in this browser is gone to with no card. */
export function goesWithoutAsking(browser: string): boolean {
  return autoRunEnabled() && pagesWithoutAsking().includes(browser);
}

/**
 * Whether desktop control is enabled by a recorded user click, as the
 * user-shaped equivalent of ENIO_DESKTOP=1.
 *
 * The env var is developer UX; the launcher's "Enable desktop control"
 * button writes this instead — one deliberate act, persisted machine-wide
 * like the model choice, still followed by macOS's own per-app Automation
 * and Screen Recording prompts. Consent stays a user act either way; only
 * the shell it requires changed. The env var wins when present, same rule
 * as every other machine setting, so a one-off ENIO_DESKTOP=0 run can
 * force it off without erasing the recorded choice.
 *
 * Deliberately NOT offered for ENIO_BROWSER_ACT: that flag gates a security
 * boundary (a reader immune to a page's instructions becoming clicks in a
 * logged-in session), and lowering it should stay a step harder than one
 * click on the surface the page's own text can talk the user toward.
 */

const DESKTOP_FILE = "desktop-control.json";

export function desktopControlStored(): boolean {
  try {
    const raw = readFileSync(join(config.machineStateDir, DESKTOP_FILE), "utf8");
    return (JSON.parse(raw) as { enabled?: boolean }).enabled === true;
  } catch {
    return false;
  }
}

export function setDesktopControl(on: boolean): void {
  // Self-sufficient on purpose: consent recorded from a fresh client must
  // not depend on anything else having created the directory first.
  mkdirSync(config.machineStateDir, { recursive: true });
  writeFileSync(
    join(config.machineStateDir, DESKTOP_FILE),
    JSON.stringify({ enabled: on }, null, 2) + "\n",
  );
}
