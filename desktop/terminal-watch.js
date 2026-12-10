/**
 * What is running in the window's terminals: which program, and which
 * ports it listens on.
 *
 * Facts the window looks up, never text anybody reads: the process table
 * and the list of listening sockets, joined to the shells by process id.
 * It is what puts a program's name and port on a tab, asks before a tab
 * with a server in it is closed, and lets the coder be told that a server
 * is already up where it was about to start one (src/tools/shell.ts).
 *
 * The parsing is here, apart from the running of `ps` and `lsof`, so it
 * can be held to their output as text.
 */
const path = require("node:path");

/** A program's name as it may be shown and sent: a plain word, or nothing. */
function programName(raw) {
  const base = path.basename(String(raw ?? "").trim()).replace(/^-/, "");
  return /^[A-Za-z0-9._+-]{1,40}$/.test(base) ? base : "";
}

/** `ps -axo pid=,ppid=,comm=` as rows. */
function processes(psText) {
  const rows = [];
  for (const line of String(psText ?? "").split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), comm: m[3].trim() });
  }
  return rows;
}

/** Everything started under a shell, nearest first. The shell itself is not in it. */
function under(rows, root) {
  const out = [];
  const seen = new Set([root]);
  let frontier = [root];
  while (frontier.length > 0) {
    const next = [];
    for (const row of rows) {
      if (frontier.includes(row.ppid) && !seen.has(row.pid)) {
        seen.add(row.pid);
        out.push(row);
        next.push(row.pid);
      }
    }
    frontier = next;
  }
  return out;
}

/** `lsof -nP -iTCP -sTCP:LISTEN -Fpn`: which process listens on which ports. */
function listening(lsofText) {
  const by = new Map();
  let pid = null;
  for (const line of String(lsofText ?? "").split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid) {
      const port = Number(/:(\d+)$/.exec(line)?.[1]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
      const ports = by.get(pid) ?? [];
      if (!ports.includes(port)) ports.push(port);
      by.set(pid, ports);
    }
  }
  return by;
}

/** `lsof -a -d cwd -Fpn -p …`: the folder each process is in. */
function folders(lsofText) {
  const by = new Map();
  let pid = null;
  for (const line of String(lsofText ?? "").split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid && line.length > 1) by.set(pid, line.slice(1));
  }
  return by;
}

/**
 * One row per terminal. `running` is the program in front, or "" for a
 * shell at its prompt; `ports` are what anything under the shell listens
 * on; `serving` says where each of those was started, which is the folder
 * that matters and not the one the tab was opened in.
 */
function stateOf(terms, psText, listenText, cwdText) {
  const rows = processes(psText);
  const ports = listening(listenText);
  const where = folders(cwdText);
  return terms.map((t) => {
    const kids = under(rows, t.pid);
    const shell = programName(t.shell);
    const front = programName(t.process);
    const running = kids.length === 0 ? "" : front && front !== shell ? front : programName(kids.at(-1).comm) || "a program";
    const serving = [];
    for (const kid of kids) {
      const its = ports.get(kid.pid);
      if (its) serving.push({ program: programName(kid.comm) || running, cwd: where.get(kid.pid) ?? "", ports: [...its].sort((a, b) => a - b) });
    }
    return { id: t.id, running, ports: [...new Set(serving.flatMap((s) => s.ports))].sort((a, b) => a - b), serving };
  });
}

/** Run the three lookups and join them. `run(file, args)` answers stdout, or "" when it fails. */
async function watch(terms, run) {
  if (terms.length === 0) return [];
  const psText = await run("/bin/ps", ["-axo", "pid=,ppid=,comm="]);
  const busy = terms.some((t) => under(processes(psText), t.pid).length > 0);
  // The socket list is the slow one, and a row of idle prompts has none.
  const listenText = busy ? await run("/usr/sbin/lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"]) : "";
  const pids = [...listening(listenText).keys()].filter((pid) => terms.some((t) => under(processes(psText), t.pid).some((k) => k.pid === pid)));
  const cwdText = pids.length > 0 ? await run("/usr/sbin/lsof", ["-a", "-d", "cwd", "-Fpn", "-p", pids.join(",")]) : "";
  return stateOf(terms, psText, listenText, cwdText);
}

module.exports = { programName, processes, under, listening, folders, stateOf, watch };
