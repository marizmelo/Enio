import { agentBase, agentHeaders, hasBridge } from "./host.js";

/**
 * A picture in the workspace as something an <img> can show, or null.
 *
 * In the Mac app the main process reads the file and hands back a data
 * URL. With no bridge (the phone app, a browser) the agent hands out the
 * bytes over HTTP, held to the same rules (routes/files-routes.ts), and
 * they are shown from a blob: the key rides in a header, which an <img>
 * pointed straight at the route could not send.
 *
 * A blob's address holds its bytes until it is let go, so whoever shows
 * one calls releasePreview when it stops.
 */
export async function readPreview(name, fetcher = globalThis.fetch) {
  if (hasBridge()) return (await globalThis.window.maple.readAttachment?.(name)) ?? null;
  try {
    const res = await fetcher(`${agentBase()}/files/preview?name=${encodeURIComponent(name)}`, { headers: await agentHeaders() });
    if (!res.ok) return null;
    return URL.createObjectURL(await res.blob());
  } catch {
    // A thumbnail is a nicety: unreachable is a chip with a name.
    return null;
  }
}

export function releasePreview(src) {
  if (typeof src === "string" && src.startsWith("blob:")) URL.revokeObjectURL(src);
}
