/**
 * The steps of an automation's graph in the order the executor runs them.
 *
 * The executor's schedule is Kahn's over the edges, starting from the steps
 * nothing feeds, in the order they are listed (validatePipeline in
 * src/pipelines.ts). The list is not that order: a step added on the canvas
 * goes at the end of it, wherever it is wired in, and a plan's card that
 * numbered its steps by the list showed a step that ran first as the last
 * one. This is the same schedule written again, because the window cannot
 * import the agent's code; src/flow.test.ts holds the two to each other,
 * so change them together.
 *
 * A graph the executor would refuse still comes back whole: a step in a
 * loop, or one of two that share an id, keeps its place in the list after
 * what could be scheduled.
 */
export function runOrder(nodes, edges = []) {
  if (!Array.isArray(nodes)) return [];
  const ids = nodes.map((n) => n.id);
  if (new Set(ids).size !== ids.length) return nodes;
  const known = new Set(ids);
  const wired = (Array.isArray(edges) ? edges : []).filter((e) => e && known.has(e.from) && known.has(e.to));
  const indegree = new Map(ids.map((id) => [id, 0]));
  for (const e of wired) indegree.set(e.to, indegree.get(e.to) + 1);
  const queue = ids.filter((id) => indegree.get(id) === 0);
  const order = [];
  while (queue.length > 0) {
    const id = queue.shift();
    order.push(id);
    for (const e of wired) {
      if (e.from !== id) continue;
      const left = indegree.get(e.to) - 1;
      indegree.set(e.to, left);
      if (left === 0) queue.push(e.to);
    }
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const placed = new Set(order);
  return [...order.map((id) => byId.get(id)), ...nodes.filter((n) => !placed.has(n.id))];
}
