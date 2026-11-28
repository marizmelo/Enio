/**
 * What a proposed change would do, step by step.
 *
 * A change asked for in words comes back as a whole new list of steps. Put
 * straight onto the canvas it replaces what was there, and the person is
 * left comparing from memory -- which is how a rewrite that also dropped a
 * step gets approved. So the two lists are set side by side first: each
 * step is kept, changed, added or removed, and nothing is applied until
 * the person says so.
 *
 * Two kinds of step are compared here and they are told apart differently:
 *
 * - An automation's steps have ids. The same id is the same step; it is
 *   "changed" when its ability or its guidance differ.
 * - A plan's steps have no ids, only an order. Steps whose text is exactly
 *   equal are lined up first (longest common run), and what is left
 *   between two matches is paired off in order: an old step and a new one
 *   in the same gap are one step changed, anything over is added or
 *   removed.
 *
 * Pure, so it can be tested without a window.
 */

/** Longest common subsequence of two lists under `equal`, as index pairs. */
function alignment(before, after, equal) {
  const n = before.length;
  const m = after.length;
  const len = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      len[i][j] = equal(before[i], after[j]) ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
    }
  }
  const pairs = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (equal(before[i], after[j])) pairs.push([i++, j++]);
    else if (len[i + 1][j] >= len[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

/**
 * Rows for a before/after view.
 *
 * @param before  the steps as they are
 * @param after   the steps as proposed
 * @param sameStep  whether two steps are the same step (by id, or by
 *                  being identical when there is no id)
 * @param sameContent  whether the same step is unchanged
 * @param pairLeftovers  pair an unmatched old step with an unmatched new
 *                       one in the same gap as "changed" (lists with no ids)
 * @returns rows of { status: "same" | "changed" | "added" | "removed", before, after }
 */
export function stepChanges(before, after, { sameStep, sameContent, pairLeftovers = false }) {
  const rows = [];
  const pairs = [...alignment(before, after, sameStep), [before.length, after.length]];
  let i = 0;
  let j = 0;
  for (const [pi, pj] of pairs) {
    const removed = before.slice(i, pi);
    const added = after.slice(j, pj);
    const paired = pairLeftovers ? Math.min(removed.length, added.length) : 0;
    for (let k = 0; k < paired; k++) rows.push({ status: "changed", before: removed[k], after: added[k] });
    for (const step of removed.slice(paired)) rows.push({ status: "removed", before: step, after: null });
    for (const step of added.slice(paired)) rows.push({ status: "added", before: null, after: step });
    if (pi < before.length) {
      rows.push({
        status: sameContent(before[pi], after[pj]) ? "same" : "changed",
        before: before[pi],
        after: after[pj],
      });
    }
    i = pi + 1;
    j = pj + 1;
  }
  return rows;
}

/** An automation's steps: the same id is the same step. */
export function automationChanges(before, after) {
  return stepChanges(before, after, {
    sameStep: (a, b) => a.id === b.id,
    sameContent: (a, b) => a.abilityId === b.abilityId && a.prompt === b.prompt,
  });
}

const kindOf = (step) => step.kind ?? "applescript";
const identical = (a, b) => a.summary === b.summary && a.script === b.script && kindOf(a) === kindOf(b);

/** A plan's steps: no ids, so identical steps line up and the rest pair off. */
export function planChanges(before, after) {
  return stepChanges(before, after, { sameStep: identical, sameContent: identical, pairLeftovers: true });
}

/** A one-line account of a change: "1 changed, 1 added, 2 kept". */
export function changeSummary(rows) {
  const count = (status) => rows.filter((r) => r.status === status).length;
  const parts = [
    [count("changed"), "changed"],
    [count("added"), "added"],
    [count("removed"), "removed"],
    [count("same"), "kept"],
  ]
    .filter(([n]) => n > 0)
    .map(([n, word]) => `${n} ${word}`);
  return parts.length > 0 ? parts.join(", ") : "nothing";
}

/** Whether a proposal changes anything at all. */
export const changesAnything = (rows) => rows.some((r) => r.status !== "same");

/** Whether the wiring between an automation's steps differs. */
export function edgesDiffer(before, after) {
  const key = (e) => `${e.from}>${e.to}`;
  const a = new Set(before.map(key));
  const b = new Set(after.map(key));
  return a.size !== b.size || [...a].some((k) => !b.has(k));
}
