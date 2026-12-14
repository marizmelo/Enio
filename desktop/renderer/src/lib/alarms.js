/**
 * Enio's own alarms, over the agent's API, and how the window says one.
 *
 * The agent rings an alarm (a sound and a notification, from its own
 * process); the window only shows what is set and carries Cancel and Stop.
 * So nothing here keeps time that matters: a window that is closed, or a
 * phone that is asleep, changes nothing about when an alarm rings.
 *
 *   enio:alarms-changed   anything that set, cancelled or stopped one →
 *                         every card and the bell: look again
 */
import { agentBase, agentToken } from "./host.js";

async function call(path, init = {}) {
  const token = await agentToken();
  const res = await fetch(`${agentBase()}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? `${path} returned ${res.status}`);
  return data;
}

/** The ones that can still ring, soonest first, with the agent's own clock. */
export const liveAlarms = (sessionId = null) => call(`/alarms${sessionId ? `?session=${encodeURIComponent(sessionId)}` : ""}`);
export const oneAlarm = (id) => call(`/alarms/${id}`);
/** Cancel one that waits; stop one that rings. */
export const cancelAlarm = (id) => call(`/alarms/${id}/cancel`, { method: "POST" });

/** Set one from words, as the conversation reads them: "7:30 am", "10 minutes". */
export const addAlarm = (when, label = "") => call("/alarms", { method: "POST", body: JSON.stringify({ when, label }) });

export const alarmsChanged = (from = null) => window.dispatchEvent(new CustomEvent("enio:alarms-changed", { detail: { from } }));

const pad = (n) => String(n).padStart(2, "0");
export const clockOf = (ms) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Today at 09:55", "Tomorrow at 07:00", "Fri 18 Dec at 07:00". */
export function whenOf(ms, now = Date.now()) {
  const d = new Date(ms);
  const day = (t) => {
    const x = new Date(t);
    return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  };
  const days = Math.round((day(ms) - day(now)) / 86_400_000);
  const name = days === 0 ? "Today" : days === 1 ? "Tomorrow" : `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return `${name} at ${clockOf(ms)}`;
}

/** How long until it rings: "in 40 s", "in 9 min", "in 1 h 25 min", "in 3 days". */
export function untilOf(ms, now = Date.now()) {
  const s = Math.max(0, Math.round((ms - now) / 1000));
  if (s < 60) return `in ${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `in ${m} min`;
  if (m < 48 * 60) return `in ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
  return `in ${Math.round(m / 1440)} days`;
}

/** The label, when it says more than what the thing is. */
export const labelOf = (alarm) => (alarm.label && alarm.label !== "Alarm" && alarm.label !== "Timer" ? alarm.label : "");
