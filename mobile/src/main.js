// The phone app's entry: the window's own page, told where a pairing is
// kept and how a code is scanned. Nothing here imports React or draws
// anything; mount() does, from the window's sources.
import { Capacitor } from "@capacitor/core";
import { setPairingScanner, setPairingStore } from "@/lib/host";
import { mount } from "@/mount";
import { keychain, scanPairingCode } from "./device.js";

// Only on a phone. Served to a browser (serve.mjs) both plugins fall back
// to a web stand-in, and the one for storage is the page's own
// localStorage: the key in plain text, which is the thing device.js is
// there to avoid. A browser keeps no pairing and is asked again.
if (Capacitor.isNativePlatform()) {
  setPairingStore(keychain);
  setPairingScanner(scanPairingCode);
}
mount();
