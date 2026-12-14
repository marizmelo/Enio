import { execFile } from "node:child_process";

/**
 * This computer's name on the person's Tailscale network, as an address a
 * phone could be told: a guess offered in the pairing form, which the
 * person can change. Null when Tailscale is not here or says nothing.
 *
 * Read from the Tailscale program's own account of itself and from
 * nowhere else. Nothing is turned on, signed in to or changed: whether
 * this Enio is reachable at that name is the person's to set up
 * (docs/remote-access.md), and the form says so.
 */
const PROGRAMS = ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"];

/** The address in what `tailscale status --json` printed, or null. */
export function tailnetAddress(printed: string): string | null {
  let status: { Self?: { DNSName?: unknown } };
  try {
    status = JSON.parse(printed) as typeof status;
  } catch {
    return null;
  }
  const name = typeof status?.Self?.DNSName === "string" ? status.Self.DNSName.replace(/\.$/, "").toLowerCase() : "";
  // A host name and only that: it is put into an address a key is sent to.
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(name)) return null;
  return `https://${name}`;
}

const ask = (program: string): Promise<string | null> =>
  new Promise((done) => {
    execFile(program, ["status", "--json"], { timeout: 2000, maxBuffer: 4_000_000 }, (err, stdout) => done(err ? null : stdout));
  });

export async function suggestedAddress(): Promise<string | null> {
  for (const program of PROGRAMS) {
    const printed = await ask(program);
    const address = printed === null ? null : tailnetAddress(printed);
    if (address) return address;
  }
  return null;
}
