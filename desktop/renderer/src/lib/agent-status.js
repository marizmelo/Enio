import { agentBase, agentHeaders } from "./host.js";

/**
 * Whether Enio is up, for a window with no main process to tell it.
 *
 * The Mac app is told by its launcher, which started the agent and watches
 * it. A phone started nothing: all it can know is whether the computer it
 * was paired with answers, so it asks, and says which computer when
 * nothing does. Two misses before "not answering", as the launcher's own
 * watch has it: a phone's network drops for a moment far more often than
 * an agent stops.
 *
 * Returns the function that stops the asking.
 */
export function watchAgent(setStatus, { every = 5000, fetcher = globalThis.fetch } = {}) {
  let live = true;
  let misses = 0;
  let phase = "starting";
  const where = () => {
    try {
      return new URL(agentBase()).host;
    } catch {
      return "that address";
    }
  };
  const say = (next) => {
    if (!live) return;
    // Only a change is said, so a healthy connection re-renders nothing.
    if (next.phase === phase && next.phase !== "starting") return;
    phase = next.phase;
    setStatus(next);
  };
  const ask = async () => {
    let up = false;
    let tools = null;
    try {
      const ping = await fetcher(`${agentBase()}/ping`);
      up = ping.ok;
      if (up && phase !== "ready") {
        const health = await fetcher(`${agentBase()}/health`, { headers: await agentHeaders() });
        // Up, and this key is no longer taken: a different thing to fix.
        if (health.status === 401) {
          say({ phase: "failed", message: "Enio answered and did not take this device's key. It may have been removed: pair again on the computer." });
          return;
        }
        if (health.ok) tools = (await health.json().catch(() => ({})))?.tools ?? null;
      }
    } catch {
      up = false;
    }
    misses = up ? 0 : misses + 1;
    if (up) say({ phase: "ready", message: "", tools });
    else if (misses >= 2 || phase === "starting") say({ phase: misses >= 2 ? "failed" : "starting", message: misses >= 2 ? `Enio at ${where()} is not answering. Is this device on your private network?` : `Reaching Enio at ${where()}…` });
  };
  say({ phase: "starting", message: `Reaching Enio at ${where()}…` });
  ask();
  const timer = setInterval(ask, every);
  return () => {
    live = false;
    clearInterval(timer);
  };
}
