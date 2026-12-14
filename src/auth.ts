import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { IncomingMessage } from "node:http";
import { config } from "./config.js";

/**
 * Bearer-token auth for the HTTP endpoint.
 *
 * Why this exists even though the server binds to loopback: a web page you have
 * open can issue requests to 127.0.0.1. Origin checks help but are not a
 * boundary — no-cors form posts and DNS rebinding both get around them. The
 * only thing that actually gates access is a secret the caller must present.
 *
 * That matters more here than in most local servers, because the agent behind
 * this endpoint can run shell commands. An unauthenticated `/v1/chat/completions`
 * is remote code execution wearing a chat interface.
 */

const tokenPath = () => join(config.dataDir, "token");

/** 32 bytes of CSPRNG output, base64url. Generated once and reused. */
export function ensureToken(): string {
  const path = tokenPath();
  if (existsSync(path)) {
    const existing = readFileSync(path, "utf8").trim();
    if (existing.length >= 32) return existing;
  }

  const token = randomBytes(32).toString("base64url");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, token + "\n", { mode: 0o600 });
  // writeFileSync's mode is ignored when the file already exists, so set it.
  chmodSync(path, 0o600);
  return token;
}

export function readToken(): string | null {
  const path = tokenPath();
  if (!existsSync(path)) return null;
  const value = readFileSync(path, "utf8").trim();
  return value.length >= 32 ? value : null;
}

/** Constant-time compare, guarded for length so it can't throw. */
function tokensMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Accepts the token as `Authorization: Bearer <token>` — what every
 * OpenAI-compatible client already sends for its API key, so existing tools
 * work by pasting the token into their "API key" field — or as `X-API-Key`
 * for clients that don't have an API key field at all.
 */
export function extractToken(req: IncomingMessage): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === "string") {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match?.[1]) return match[1].trim();
  }
  const header = req.headers["x-api-key"];
  if (typeof header === "string" && header.trim()) return header.trim();
  return null;
}

/** The main key and nothing else: what the inspector asks, which is on
 *  loopback and is the maintainer's. The agent's own endpoint asks whoAsks. */
export function isAuthorized(req: IncomingMessage, expected: string): boolean {
  const provided = extractToken(req);
  if (!provided) return false;
  return tokensMatch(provided, expected);
}

/**
 * A key for one device: a phone that was paired with this Enio.
 *
 * There was one key, and a phone would have had to be given it. A phone is
 * the thing that gets lost, and the only answer to a lost key was to
 * rotate it under everything else that uses it. So a device has a key of
 * its own, made when it is paired and taken away by itself.
 *
 * What is kept is the key's hash, never the key: the file says which
 * devices there are and cannot be used to be one. A device key opens what
 * the main key opens, with one exception that is the point of having two
 * kinds: it cannot add or remove a device (routes/devices-routes.ts), so a
 * phone in the wrong hands cannot make itself a second key to outlive the
 * first. That is a guard and not a wall. The key still reaches an agent
 * that runs shell commands as the person, and a shell can read this folder;
 * docs/remote-access.md says so, and says to rotate the main key as well
 * when a device may have been used by somebody else.
 */
export interface Device {
  id: string;
  name: string;
  /** When it was paired, and when its key was last shown. ISO, or null. */
  made: string;
  seen: string | null;
}

interface Stored extends Device {
  hash: string;
}

/** Whoever showed a key: the main one, a device, or nobody. */
export type Caller = { kind: "main" } | { kind: "device"; id: string };

const devicesPath = () => join(config.dataDir, "devices.json");
const MOST_DEVICES = 20;
const hashOf = (key: string): string => createHash("sha256").update(key).digest("hex");

interface DevicesFile {
  /** Where a device reaches this Enio, as the person gave it. */
  address: string | null;
  devices: Stored[];
}

function isStored(value: unknown): value is Stored {
  const d = value as Partial<Stored> | null;
  return (
    !!d &&
    typeof d.id === "string" &&
    /^[a-f0-9]{12}$/.test(d.id) &&
    typeof d.name === "string" &&
    typeof d.hash === "string" &&
    /^[a-f0-9]{64}$/.test(d.hash) &&
    typeof d.made === "string" &&
    (d.seen === null || typeof d.seen === "string")
  );
}

/** Anything that does not read is no devices: a file that cannot be
 *  understood must never be a key that works. */
function readDevices(): DevicesFile {
  try {
    const raw = JSON.parse(readFileSync(devicesPath(), "utf8")) as Partial<DevicesFile>;
    return {
      address: typeof raw.address === "string" && raw.address ? raw.address : null,
      devices: Array.isArray(raw.devices) ? raw.devices.filter(isStored) : [],
    };
  } catch {
    return { address: null, devices: [] };
  }
}

function writeDevices(file: DevicesFile): void {
  const path = devicesPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(file, null, 2) + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
}

const shown = ({ id, name, made, seen }: Stored): Device => ({ id, name, made, seen });

export function listDevices(): Device[] {
  return readDevices().devices.map(shown);
}

/** One line, nothing a screen would draw oddly, and not empty. */
function deviceName(given: unknown): string {
  const name = String(given ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return name || "A device";
}

export class TooManyDevices extends Error {}

/**
 * Pairs a device. The key is in what this returns and nowhere else: it is
 * shown once, to whoever is pairing, and cannot be read back afterwards.
 */
export function addDevice(given: unknown, now: Date = new Date()): { device: Device; key: string } {
  const file = readDevices();
  if (file.devices.length >= MOST_DEVICES) throw new TooManyDevices(`${MOST_DEVICES} devices are paired already. Remove one first.`);
  const key = randomBytes(32).toString("base64url");
  const stored: Stored = { id: randomBytes(6).toString("hex"), name: deviceName(given), hash: hashOf(key), made: now.toISOString(), seen: null };
  writeDevices({ ...file, devices: [...file.devices, stored] });
  return { device: shown(stored), key };
}

export function removeDevice(id: string): boolean {
  const file = readDevices();
  const kept = file.devices.filter((d) => d.id !== id);
  if (kept.length === file.devices.length) return false;
  writeDevices({ ...file, devices: kept });
  lastNoted.delete(id);
  return true;
}

export function pairingAddress(): string | null {
  return readDevices().address;
}

/**
 * Where a device is told to find this Enio: an https origin, and nothing
 * after it. Held to that because it is printed into the code a phone
 * scans, and the phone then sends its key there with every request.
 */
export function asPairingAddress(given: unknown): string | null {
  let url: URL;
  try {
    url = new URL(String(given ?? "").trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  return url.origin;
}

export function setPairingAddress(given: unknown): string | null {
  const address = given === null || given === "" ? null : asPairingAddress(given);
  if (address === null && given !== null && given !== "") throw new Error("An address is https:// and a name, with nothing after it.");
  writeDevices({ ...readDevices(), address });
  return address;
}

// When each device's "last seen" was last written. A phone in use asks
// many times a minute, and each must not be a write of the file.
const lastNoted = new Map<string, number>();
const NOTE_EVERY_MS = 60_000;

function noteSeen(id: string, now: number): void {
  if (now - (lastNoted.get(id) ?? 0) < NOTE_EVERY_MS) return;
  lastNoted.set(id, now);
  try {
    const file = readDevices();
    const at = new Date(now).toISOString();
    writeDevices({ ...file, devices: file.devices.map((d) => (d.id === id ? { ...d, seen: at } : d)) });
  } catch {
    // When a device was last here is a nicety. It must not refuse a request.
  }
}

/**
 * Who is asking: the main key, a paired device, or nobody (null).
 *
 * The main key is compared first and as it always was. A device's is
 * compared by hash, every stored hash against the one shown and in
 * constant time each, so how long a refusal takes says nothing about how
 * near a guess came or how many devices there are to be.
 */
export function whoAsks(req: IncomingMessage, expected: string, now: number = Date.now()): Caller | null {
  const provided = extractToken(req);
  if (!provided) return null;
  if (tokensMatch(provided, expected)) return { kind: "main" };
  const hash = hashOf(provided);
  let found: string | null = null;
  for (const device of readDevices().devices) {
    if (tokensMatch(hash, device.hash)) found = device.id;
  }
  if (!found) return null;
  noteSeen(found, now);
  return { kind: "device", id: found };
}
