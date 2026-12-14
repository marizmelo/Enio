/**
 * A person's own data, over the agent's API: what is here by group, an
 * export to a zip, the review of a zip, and a load from one.
 *
 * Every path is the main key's, as pairing is (routes/data-routes.ts): the
 * Mac app has it and a paired phone does not. And the file is a path on the
 * computer, picked in the window's own save or open panel, so all of this
 * is drawn in the Mac app only.
 */
import { agentBase, agentHeaders } from "./host.js";

async function answer(res) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message ?? `The request was refused (${res.status}).`);
  return body;
}

const post = async (path, body) =>
  answer(
    await fetch(`${agentBase()}${path}`, {
      method: "POST",
      headers: await agentHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(body),
    }),
  );

/** { groups, ticked, suggested, job } */
export async function getData() {
  return answer(await fetch(`${agentBase()}/data`, { headers: await agentHeaders() }));
}

export const startExport = (file, groups) => post("/data/export", { file, groups });
export const reviewFile = (file) => post("/data/review", { file });
export const startLoad = (file, groups, mark) => post("/data/load", { file, groups, mark });

/** Asks until the job that was started has ended, telling `onStep` how far it has got. */
export async function waitForJob(onStep, pause = 400) {
  for (;;) {
    const { job } = await answer(await fetch(`${agentBase()}/data/job`, { headers: await agentHeaders() }));
    if (!job) throw new Error("Enio was restarted before it finished.");
    onStep?.(job);
    if (job.state === "done") return job;
    if (job.state === "failed") throw new Error(job.error || "It did not finish.");
    await new Promise((r) => setTimeout(r, pause));
  }
}

export function sizeText(bytes) {
  if (!bytes) return "";
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1e6) return `${Math.round(bytes / 1e3)} KB`;
  if (bytes < 1e9) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${(bytes / 1e9).toFixed(2)} GB`;
}

export const amountText = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** What the tick list says a group holds here. */
export function heldText(group) {
  if (group.empty) return "Nothing here";
  return [amountText(group.count, group.one, group.many), sizeText(group.bytes)].filter(Boolean).join(" · ");
}

/** What a load of a group would do to what is here: null when it only adds. */
export function replacesText(group) {
  if (group.whole) return group.here ? `Replaces the ${amountText(group.here, group.one, group.many)} here.` : null;
  if (group.replaces) {
    return group.replaces === group.count
      ? `Replaces the ${group.count === 1 ? group.one : group.many} of the same name here.`
      : `${group.replaces} of them replace the ones of the same name here.`;
  }
  return group.touches ? "Replaces some of what is here." : null;
}
