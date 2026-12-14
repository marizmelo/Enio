import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody, sendJson } from "../http-util.js";
import { TooManyDevices, addDevice, listDevices, pairingAddress, removeDevice, setPairingAddress } from "../auth.js";
import { suggestedAddress } from "../tailnet.js";
import type { RouteContext } from "./index.js";

/**
 * Paired devices over HTTP: the list, pairing one, removing one, and the
 * address a device is told to find this Enio at.
 *
 * Every path here is the main key's and no device's. A device key opens
 * the rest of Enio; what it must not be able to do is make another key, or
 * remove the one that would be used to shut it out. So the check is on
 * whose key the request showed, and a request that shows nobody's (a
 * caller that did not say) is a device's: the refusal is the default.
 *
 * The key of a new device is in the answer to the request that made it and
 * is not kept: there is no route that reads one back.
 */
export async function handle(req: IncomingMessage, res: ServerResponse, url: URL, ctx?: RouteContext): Promise<boolean> {
  if (url.pathname !== "/devices" && !url.pathname.startsWith("/devices/")) return false;
  if (ctx?.caller !== "main") {
    sendJson(res, 403, { error: { message: "Devices are paired and removed on the computer Enio runs on, not from a paired device." } });
    return true;
  }

  if (req.method === "GET" && url.pathname === "/devices") {
    const address = pairingAddress();
    // Only looked up while none is kept: it starts a program, and a kept
    // address is the person's answer already.
    sendJson(res, 200, { devices: listDevices(), address, suggested: address ? null : await suggestedAddress() });
    return true;
  }

  if (req.method === "PUT" && url.pathname === "/devices/address") {
    try {
      const body = JSON.parse((await readBody(req)) || "{}") as { address?: unknown };
      sendJson(res, 200, { address: setPairingAddress(body.address ?? null) });
    } catch (err) {
      sendJson(res, 400, { error: { message: (err as Error).message } });
    }
    return true;
  }

  if (req.method === "POST" && url.pathname === "/devices") {
    let name: unknown;
    try {
      name = (JSON.parse((await readBody(req)) || "{}") as { name?: unknown }).name;
    } catch {
      sendJson(res, 400, { error: { message: "The request could not be read." } });
      return true;
    }
    const base = pairingAddress();
    // Refused before a key is made: a key nobody can be handed is a device
    // in the list that nothing will ever be.
    if (!base) {
      sendJson(res, 409, { error: { message: "Say where a device reaches this Enio first: its https address." } });
      return true;
    }
    try {
      const { device, key } = addDevice(name);
      // What the code a phone scans holds (lib/host.js reads it back).
      sendJson(res, 201, { device, pairing: { enio: 1, base, key } });
    } catch (err) {
      sendJson(res, err instanceof TooManyDevices ? 409 : 500, { error: { message: err instanceof TooManyDevices ? err.message : "The device could not be paired." } });
    }
    return true;
  }

  const one = /^\/devices\/([a-f0-9]{12})$/.exec(url.pathname);
  if (one && req.method === "DELETE") {
    if (removeDevice(one[1]!)) sendJson(res, 200, { removed: true });
    else sendJson(res, 404, { error: { message: "No such device." } });
    return true;
  }

  sendJson(res, 404, { error: { message: "No such path." } });
  return true;
}
