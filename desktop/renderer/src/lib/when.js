/**
 * How long ago a conversation was, for the history list and the divider
 * under a restored one.
 *
 * Relative up to five days and a plain date after that: "37d ago" has to be
 * counted back from today to mean anything, and the day itself is what a
 * person is looking for by then. The date is written from the local day's own
 * numbers, month first, so it does not change shape with the machine's
 * locale.
 */
const pad = (n) => String(n).padStart(2, "0");

export function ago(ts, { now = Date.now(), justNow = "now" } = {}) {
  const m = Math.round((now - ts) / 60000);
  if (m < 1) return justNow;
  if (m < 60) return `${m}m ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)}h ago`;
  const days = Math.round(m / 1440);
  if (days <= 5) return `${days}d ago`;
  const d = new Date(ts);
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`;
}
