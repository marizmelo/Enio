/**
 * What the phone gives the window's code that a browser cannot: somewhere
 * safe to keep the pairing, and a camera to read its code with.
 *
 * The pairing holds a key that can ask Enio for anything, so it is kept in
 * the device's keychain (iOS) or keystore (Android) and never in the web
 * view's own storage, which any script on the page could read and which is
 * in a device backup as plain text.
 */
import { CapacitorBarcodeScanner, CapacitorBarcodeScannerTypeHint } from "@capacitor/barcode-scanner";
import { SecureStoragePlugin } from "capacitor-secure-storage-plugin";

const KEY = "enio.pairing";

export const keychain = {
  // The plugin throws for a key that was never set. That is "not paired".
  async load() {
    try {
      return (await SecureStoragePlugin.get({ key: KEY })).value;
    } catch {
      return null;
    }
  },
  async save(pairing) {
    await SecureStoragePlugin.set({ key: KEY, value: JSON.stringify(pairing) });
  },
  async clear() {
    try {
      await SecureStoragePlugin.remove({ key: KEY });
    } catch {
      // Nothing was kept.
    }
  },
};

/** The text of a scanned QR code, or null when the person backed out. */
export async function scanPairingCode() {
  const result = await CapacitorBarcodeScanner.scanBarcode({
    hint: CapacitorBarcodeScannerTypeHint.QR_CODE,
    scanInstructions: "Point at the code Enio shows on your computer",
  });
  return result?.ScanResult ? String(result.ScanResult) : null;
}
