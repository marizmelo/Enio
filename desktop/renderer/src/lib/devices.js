/**
 * Paired devices, over the agent's API. Every path here is the main key's:
 * the Mac app has it, a paired phone does not, and the agent refuses a
 * device that asks (routes/devices-routes.ts).
 */
import qrcode from "qrcode-generator";
import { agentBase, agentHeaders } from "./host.js";

async function answer(res) {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message ?? `The request was refused (${res.status}).`);
  return body;
}

export async function getDevices() {
  return answer(await fetch(`${agentBase()}/devices`, { headers: await agentHeaders() }));
}

export async function setAddress(address) {
  return answer(
    await fetch(`${agentBase()}/devices/address`, {
      method: "PUT",
      headers: await agentHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ address }),
    }),
  );
}

/** Pairs a device. The answer holds its key, once: { device, pairing }. */
export async function pairDevice(name) {
  return answer(
    await fetch(`${agentBase()}/devices`, {
      method: "POST",
      headers: await agentHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ name }),
    }),
  );
}

export async function removeDevice(id) {
  return answer(await fetch(`${agentBase()}/devices/${id}`, { method: "DELETE", headers: await agentHeaders() }));
}

/**
 * A QR code's squares for some text: rows of true (dark) and false.
 * Medium error correction: the code is read off a screen at arm's length,
 * and a higher level makes a denser code for nothing.
 */
export function qrRows(text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_r, row) => Array.from({ length: n }, (_c, col) => qr.isDark(row, col)));
}

/** "3 days ago", for when a device was paired or last here. */
export function ago(iso, now = Date.now()) {
  const at = Date.parse(iso ?? "");
  if (!Number.isFinite(at)) return null;
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 2) return "just now";
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? "an hour ago" : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}
