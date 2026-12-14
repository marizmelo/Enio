/**
 * Enio kept running with its window closed, and started at login.
 *
 * Off unless a person turns it on. With it off the app is what it was: the
 * agent and the model server stop when the last window closes. With it on
 * they are left running behind the menu bar item, an agent that exits is
 * brought back, and the Mac is kept from sleeping, because the point of it
 * is an Enio that answers when nobody is at this computer (the phone app).
 *
 * The app is the host, and not a launchd job, for one reason: macOS
 * charges Accessibility, Automation and Screen Recording to the tree a
 * process was born in (DECISIONS.md, "Accessibility belongs to the process
 * tree, not the toggle"). The grants a person gave are Enio.app's. An agent
 * launchd started would have none of them and would say so nowhere.
 *
 * Kept by the main process: it is read before any window exists, which at
 * login is the whole of the launch.
 */

function readBackground(file, fs) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")).keepRunning === true;
  } catch {
    return false; // never chosen, or a file that does not read
  }
}

function writeBackground(file, fs, on) {
  const keepRunning = on === true;
  fs.writeFileSync(file, JSON.stringify({ keepRunning }, null, 2) + "\n");
  return keepRunning;
}

const WINDOW_MS = 10 * 60 * 1000;
const MOST = 5;

/**
 * How long to wait before bringing a stopped agent back, or null to stop
 * trying. `recent` is when each earlier try was made.
 *
 * A build that exits at once would otherwise be started for ever, each
 * start loading a model: five tries in ten minutes, each waited for twice
 * as long as the last, and then it is left stopped and said to be.
 */
function restartDelay(recent, now) {
  const tries = recent.filter((at) => now - at < WINDOW_MS).length;
  if (tries >= MOST) return null;
  return Math.min(60_000, 2000 * 2 ** tries);
}

module.exports = { readBackground, writeBackground, restartDelay, WINDOW_MS, MOST };
