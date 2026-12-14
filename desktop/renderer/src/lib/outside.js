/**
 * The two things the window asks of what is around it: put text on the
 * clipboard, and open an address in a browser.
 *
 * In the Mac app both go through the main process. The page's own clipboard
 * is behind a permission that window does not have, and a link followed
 * inside it would replace the conversation with a page that has no way
 * back. With no bridge (the phone app, a browser) the page does each
 * itself, and each used to do nothing there: `window.maple?.copyText(…)`
 * with no bridge is a button that ticks and copies nothing.
 */
import { hasBridge } from "./host.js";

export async function copyText(text) {
  const value = String(text ?? "");
  if (hasBridge()) return globalThis.window.maple.copyText?.(value);
  return globalThis.navigator?.clipboard?.writeText(value);
}

export function openExternal(url) {
  if (hasBridge()) return globalThis.window.maple.openExternal?.(url);
  // A new browsing context, never this one: the phone's web view hands it
  // to the system browser, and the conversation stays where it was.
  return globalThis.window?.open(url, "_blank", "noopener");
}
