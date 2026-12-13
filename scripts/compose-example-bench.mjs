#!/usr/bin/env node
/**
 * Does a saved automation teach Enio's own composer?
 *
 *   ENIO_BENCH_SERVER_OK=1 node scripts/compose-example-bench.mjs "a request" "another"   # needs Enio running
 *
 * An automation that was saved and has run once is one of the examples the
 * composer is shown (loadPipelineExamples). That is how a draft a cloud
 * model wrote is meant to help the next compose, and nobody has measured
 * that it does. This composes each request twice on the model that is
 * running, with no example and with the nearest ones, and prints both
 * graphs. Ask it requests that are NOT a saved one's own: with an example
 * shown, its request is answered in the prompt, and composing it again
 * measures copying.
 *
 * It asks the running agent over HTTP with the local token, as
 * flow-bench.mjs does: composing needs the live registry, and building one
 * here would start every MCP server the person has configured.
 *
 * There is no count: read the graphs.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

if (process.env.ENIO_BENCH_SERVER_OK !== "1") {
  console.error("Not started: composing on the model server somebody is chatting with slows every turn of theirs. When nobody is using this one, run it again with ENIO_BENCH_SERVER_OK=1.");
  process.exit(1);
}
const requests = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (requests.length === 0) {
  console.error('Give it requests: node scripts/compose-example-bench.mjs "find news about X and write me a summary"');
  process.exit(1);
}
const base = process.env.ENIO_AGENT_URL ?? "http://127.0.0.1:8787";
const dataDir = process.env.ENIO_DATA_DIR ?? join(homedir(), ".enio");
let token = "";
try {
  token = readFileSync(join(dataDir, "token"), "utf8").trim();
} catch {
  console.error(`No token at ${join(dataDir, "token")}: start Enio once first.`);
  process.exit(1);
}

async function compose(prompt, examples) {
  const started = Date.now();
  const res = await fetch(`${base}/pipelines/compose`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ prompt, ...(examples ? {} : { examples: "none" }) }),
  });
  return { composed: await res.json().catch(() => ({ ok: false, reason: `HTTP ${res.status}` })), secs: ((Date.now() - started) / 1000).toFixed(1) };
}

for (const request of requests) {
  console.log(`━━ ${request}`);
  for (const arm of ["without", "with"]) {
    const { composed, secs } = await compose(request, arm === "with");
    if (!composed.ok) {
      console.log(`   ${arm.padEnd(7)} ${secs}s  REFUSED: ${composed.reason}`);
      continue;
    }
    console.log(`   ${arm.padEnd(7)} ${secs}s`);
    for (const n of composed.nodes) console.log(`            ${n.id} ${n.abilityId}: ${n.prompt}`);
    console.log(`            edges: ${composed.edges.map((e) => `${e.from}→${e.to}`).join(", ") || "(none)"}`);
  }
  console.log("");
}
