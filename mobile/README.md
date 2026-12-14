# Enio on a phone

A [Capacitor](https://capacitorjs.com) shell around the same window the Mac
app shows. There is no second user interface here: `build.mjs` bundles
`../desktop/renderer/src` with a different entry file, and the result runs
in a web view on iOS and Android.

For setting it up and using it, read [docs/phone.md](../docs/phone.md).
This file is for working on it.

## What is in this folder

| | |
|---|---|
| `src/main.js` | The entry. On a real device it hands the window a keychain store and a QR scanner, then mounts the same tree as the Mac app. |
| `src/device.js` | The two things only a device has: the keychain (where the pairing is kept) and the camera scan. |
| `src/index.html` | The page, with its own content security policy: the address of the computer is not known at build time. |
| `build.mjs` | Lint, Tailwind and esbuild over the desktop sources, written to `www/`. Uses the tools installed in `../desktop/node_modules`. |
| `serve.mjs` | Serves `www/` on `127.0.0.1:8791`, to look at the page in a browser. |
| `capacitor.config.json` | The app's id and name. |
| `ios/`, `android/` | The native projects Capacitor generated. Checked in; edited by hand only where noted below. |
| `www/` | Build output. Not checked in. |

## Commands

```sh
cd ../desktop && npm install    # once: the build uses its esbuild, eslint and Tailwind
cd ../mobile && npm install     # once
npm run build                   # www/ only
npm run sync                    # build, then copy www/ into both native projects
npm run ios                     # build, sync, open Xcode
npm run android                 # build, sync, open Android Studio
node serve.mjs                  # the page in a browser, after a build
```

After any change under `desktop/renderer/src`, run `npm run sync` (or
`npm run ios`) and run the app again from Xcode. There is no live reload.

## Rules that are easy to break

These are held in the repository's `CLAUDE.md` ("The window can be away
from the computer") with their reasons. In short:

- **No bridge.** The Mac app's page has `window.maple`, from Electron's
  preload. This build has none and must not be given a fake one. Anything
  a page can do by itself goes through a helper that works in both
  (`lib/outside.js`, `lib/previews.js`); anything that needs the computer's
  microphone, face or file picker is hidden through `fromAfar` in
  `lib/capabilities.js`.
- **One file says where the agent is.** `desktop/renderer/src/lib/host.js`.
  No other source may name the agent's address or read the key; a test
  reads the sources for both.
- **The pairing goes in the keychain,** never in the page's storage.
  `src/main.js` sets the keychain store only on a real device, because the
  plugin's fallback in a browser is plain local storage.
- **No new way to act.** The phone approves plans the computer proposed.
  It adds no tool and no route of its own.

## Things that cost time once

- **An unsigned Simulator build forgets its pairing** at every launch: the
  keychain refuses an app with no signature. Build from Xcode, or with
  `xcodebuild` without `CODE_SIGNING_ALLOWED=NO`.
- **The Simulator reaches the Mac's Enio at `http://127.0.0.1:8787`.**
  `Info.plist` allows plain http to the device itself for that reason
  (`NSAllowsLocalNetworking`). A real phone needs the `https://` address
  Tailscale gives the computer.
- **A field smaller than 16 px makes iOS zoom the page** when it is
  focused. The viewport has `maximum-scale=1`, and the pairing field is
  not made smaller.
- **The top bar sits under the status bar** without the safe-area padding
  on the app's root and on sheets, and the page slides under it when the
  keyboard opens without the `@capacitor/keyboard` plugin.

## By hand in the native projects

- `ios/App/App/Info.plist`: the camera's usage sentence (for the scan) and
  `NSAllowsLocalNetworking`.
- Nothing yet in `android/`. It was generated and has never been built.

## Not done

A real phone, the camera scan, the Android build, an app icon of Enio's
own, TestFlight or any store. See "What has not been tried" in
[docs/phone.md](../docs/phone.md).
