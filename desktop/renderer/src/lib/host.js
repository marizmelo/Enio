/**
 * Where the agent is, and the key to show it. The one file that says.
 *
 * In the Mac app both are fixed: the agent is the one this window started,
 * on loopback, and its key is read from disk by the main process. Anywhere
 * else (the phone app, a plain browser) there is no bridge, and both come
 * from a pairing: an address and a device key, handed over once by the QR
 * code the Mac app shows, kept by whatever store the build gives this file.
 *
 * Every client in lib/ takes its address from agentBase() at the moment it
 * asks, never at module load: a pairing arrives after the bundle is read,
 * and a constant worked out before it would point at a loopback that has
 * no agent on it. A test (src/host.test.ts) reads the window's sources and
 * fails when any other file writes the address out.
 */

const LOCAL = "http://127.0.0.1:8787";

// Read at each call and off globalThis: the tests import these files in
// Node, where there is no window until a test makes one.
const bridge = () => globalThis.window?.maple ?? null;

let pairing = null;
let store = null;
const listeners = new Set();

/** True in the Mac app, where the main process holds the key and the files. */
export const hasBridge = () => !!bridge();

export function agentBase() {
  return bridge() ? LOCAL : (pairing?.base ?? LOCAL);
}

export async function agentToken() {
  const maple = bridge();
  if (maple?.getToken) return (await maple.getToken()) ?? null;
  return pairing?.key ?? null;
}

/** Headers for a JSON request to the agent, with the key when there is one. */
export async function agentHeaders(extra = {}) {
  let token = null;
  try {
    token = await agentToken();
  } catch {
    // A key that cannot be read is a request that is refused, which says so.
  }
  return { ...extra, ...(token ? { Authorization: `Bearer ${token}` } : {}) };
}

const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])$/;
const KEY = /^[A-Za-z0-9_-]{32,200}$/;

/**
 * A pairing read from what was scanned or pasted, or null. The QR code
 * holds JSON, {"enio":1,"base":…,"key":…}; a person may also give the two
 * parts themselves.
 *
 * Held to a shape because it decides where every later request and the key
 * with it are sent: an origin and nothing after it, https unless it is this
 * same device (a phone refuses plain http to anywhere else, and a key sent
 * in the clear to a remote address is one anybody on the path can read).
 */
export function pairingFrom(value) {
  let given = value;
  if (typeof given === "string") {
    try {
      given = JSON.parse(given);
    } catch {
      return null;
    }
  }
  if (!given || typeof given !== "object") return null;
  const key = typeof given.key === "string" ? given.key.trim() : "";
  if (!KEY.test(key)) return null;
  let url;
  try {
    url = new URL(String(given.base ?? "").trim());
  } catch {
    return null;
  }
  const secure = url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.test(url.hostname));
  if (!secure || url.username || url.password) return null;
  return { base: url.origin, key };
}

/** The pairing in use, without its key: for a screen that says where. */
export function pairedWith() {
  return pairing ? { base: pairing.base } : null;
}

export function onPairing(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const changed = () => {
  for (const listener of listeners) listener(pairedWith());
};

/**
 * Where a pairing is kept between launches: {load, save, clear}, each may
 * be async. The phone build gives the device's keychain; with none a
 * pairing lasts as long as the page.
 */
export function setPairingStore(next) {
  store = next;
}

/**
 * A way to read a pairing code with the device's camera, when the build
 * has one: a function that resolves the code's text, or null when the
 * person backed out. The phone build gives it; a browser has none and the
 * code is pasted.
 */
let scanner = null;
export function setPairingScanner(next) {
  scanner = typeof next === "function" ? next : null;
}
export const pairingScanner = () => scanner;

/** Reads what the store holds. Anything unreadable is "not paired". */
export async function loadPairing() {
  if (bridge()) return null;
  try {
    pairing = pairingFrom(await store?.load?.());
  } catch {
    pairing = null;
  }
  changed();
  return pairedWith();
}

/**
 * Asks the address whether it is an Enio that takes this key, before
 * anything is kept. Says which half was wrong: an address nobody answers
 * at and a key that was removed are fixed in different places.
 */
export async function checkPairing(candidate, fetcher = globalThis.fetch) {
  let ping;
  try {
    ping = await fetcher(`${candidate.base}/ping`);
  } catch {
    return { ok: false, why: "address" };
  }
  if (!ping.ok) return { ok: false, why: "address" };
  try {
    const res = await fetcher(`${candidate.base}/health`, { headers: { Authorization: `Bearer ${candidate.key}` } });
    if (res.status === 401) return { ok: false, why: "key" };
    return res.ok ? { ok: true } : { ok: false, why: "address" };
  } catch {
    return { ok: false, why: "address" };
  }
}

/** Takes a pairing: checked first, kept only when Enio answered to it. */
export async function pair(value, fetcher = globalThis.fetch) {
  const candidate = pairingFrom(value);
  if (!candidate) return { ok: false, why: "shape" };
  const checked = await checkPairing(candidate, fetcher);
  if (!checked.ok) return checked;
  pairing = candidate;
  try {
    await store?.save?.(candidate);
  } catch {
    // Kept for this launch; the next one asks again.
  }
  changed();
  return { ok: true };
}

export async function unpair() {
  pairing = null;
  try {
    await store?.clear?.();
  } catch {
    // Forgotten here either way.
  }
  changed();
}
