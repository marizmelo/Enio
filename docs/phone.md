---
title: Enio on a phone
layout: default
nav_order: 27
---

# Enio on a phone

Enio runs on your computer. The phone app is the same window, talking to that Enio from wherever you are: you send a message, Enio works on the computer at home, and what it would do there waits for your approval on the phone.

It is not a remote desktop. You do not see or steer the screen live. You ask, Enio proposes a plan, you approve it, and you can ask for a screenshot to see what happened. For driving the Mac by hand, or for a locked screen, keep using Chrome Remote Desktop or Screen Sharing beside it.

The app is not in any store. You build it from this repository, and it has run in the iOS Simulator only: see [What has not been tried](#what-has-not-been-tried).

## How the phone finds the computer

Chrome Remote Desktop uses your Google account for two jobs. Here they are two separate things.

| Job | Here |
|---|---|
| Find the computer and get through your home router | [Tailscale](https://tailscale.com): the same Tailscale account on the computer and the phone |
| Prove this phone may command the computer | A key made for this one phone, handed over once as a QR code |

Enio runs no server of its own, and nothing of it is on the open internet. Every exchange is a request the phone starts, over HTTPS, to the computer's private Tailscale name. The computer never calls the phone, so a waiting plan raises no notification: you see it when you open the app.

## Set it up

### 1. Keep Enio running

In the Mac app: **Settings**, **Remote access**, turn on **Keep Enio running in the background**.

With it on, closing the window leaves Enio running (the menu bar icon is the way back), Enio opens when you log in, starts itself again if it stops, and keeps the Mac from sleeping. The display can still sleep. With it off, closing the window quits Enio as before.

It is the Mac app that stays up, not a separate service, because macOS gives Accessibility, Automation and Screen Recording to the app you granted them to.

### 2. Put both on Tailscale

Install Tailscale on the Mac and on the phone and sign in to the same account on both. In Tailscale's admin console, on the DNS page, turn on MagicDNS and HTTPS certificates. Tailscale says this publishes the machine's name in public certificate logs, so do not give the Mac a name you would mind being seen.

Then, on the Mac:

```sh
tailscale serve --bg 8787
tailscale serve status
```

That gives Enio an address like `https://your-mac.your-tailnet.ts.net`, reachable only from devices on your Tailscale account. Enio itself keeps listening on this computer only; Tailscale passes requests in. It stays on across restarts until you run `tailscale serve reset`.

If the `tailscale` command is not found, the Mac App Store app has it at `/Applications/Tailscale.app/Contents/MacOS/Tailscale`, and the standalone app installs it from its Settings.

A phone refuses plain `http://` to another device, which is why the address has to be the `https://` one and not the computer's IP.

### 3. Pair the phone

In the Mac app: **Settings**, **Remote access**. Enter the address from step 2 and save it. When Tailscale is set up, Enio fills it in for you to check. Then press **Pair a phone**: Enio makes a key for that phone and shows it as a QR code.

On the phone, open Enio and press **Scan the code**. You can also paste the code, or type the address and the key.

The code is shown once. Enio keeps only a fingerprint of the key, so a second phone gets its own code.

## What works from the phone

- The conversation, and your earlier ones.
- A plan for the computer: read its steps, change them, **Run it** or discard it. Nothing runs before that, as on the Mac.
- A screenshot: ask for one and it is drawn in the conversation.
- A message Enio wrote, a form it filled in for one of your apps: the same cards, with the same buttons.
- Notes, apps, automations, memory, settings.

Left out for now, and not shown: the terminal, the face, the camera, dictation, voice conversation and the wake word, attaching a file, picking a folder for a project, and opening a file beside the conversation. Reading a reply aloud works.

## When the Mac is locked

A locked Mac still answers. Reading mail, searching the web and writing a note need no screen. What needs the screen says so: asked for a screenshot, Enio answers that the screen is locked and takes none, and a plan step that fails while the screen is locked says the lock may be why.

Enio cannot unlock the Mac, and after a restart it does not run until somebody logs in.

## A lost phone

In the Mac app: **Settings**, **Remote access**, and **Remove** the phone. Its key stops working at once.

A phone's key can do nearly everything Enio's own key can: see [what the key can do](remote-access.md#what-the-key-can-do). The one thing it cannot do is pair or remove devices. If somebody else may have used the phone while it was paired, also run `enio token --rotate` on the computer and restart Enio.

**Forget this computer**, in the phone's Settings, removes the key from the phone only.

## Building the app

You need Xcode for iOS, or Android Studio for Android.

```sh
cd desktop && npm install
cd ../mobile && npm install
npm run ios
```

`npm run ios` builds the page from the window's own sources and opens the project in Xcode; run it from there on a simulator or on your own phone. `npm run android` does the same for Android Studio.

The Simulator runs on the same Mac, so it reaches Enio at `http://127.0.0.1:8787` with no Tailscale. The pairing code carries the `https://` address, so in the Simulator copy the code, paste it, and change its address to that one before pressing Pair.

To look at the phone's page in a browser on the computer, `npm run build` and then `node serve.mjs`. A browser keeps no pairing, so it asks again after a reload.

## Putting it on your own phone

These are Apple's and Google's ordinary steps for an app you build yourself. They have not been done with this app yet.

### iPhone

You need a Mac with Xcode, a cable, and an Apple account. A free account is enough to try it.

1. Do the three setup steps above first, so there is something to pair with.
2. Run `npm run ios` in `mobile/`. Xcode opens the project.
3. In Xcode, select the **App** target, open **Signing & Capabilities**, and choose your **Team**. If Xcode says the bundle identifier is not available, change it to one of your own, such as `com.yourname.enio`: an identifier belongs to the first Apple account that used it.
4. Plug the phone in. The first time, the phone asks you to turn on **Developer Mode** (Settings, Privacy & Security) and restarts.
5. Pick your phone as the destination at the top of the Xcode window and press Run.
6. If the phone says the developer is not trusted, open Settings, General, VPN & Device Management on the phone and trust your account.
7. Open Enio on the phone and scan the pairing code.

With a free Apple account the app stops opening after seven days and has to be run from Xcode again. The pairing is kept in the phone's keychain and should survive that; it has not been tried. With a paid developer account it lasts a year.

After you update Enio, run `npm run ios` again and press Run: the phone app is built from the same sources as the Mac window, and an old one can ask the computer for things it no longer has, or miss what is new.

### Android

You need Android Studio. On the phone, turn on Developer options and USB debugging. Run `npm run android` in `mobile/`, pick the phone in Android Studio and press Run.

The Android project has never been built, so expect to fix something on the first try.

### TestFlight and the stores

Not set up. Nothing here uploads the app anywhere, and there are no store listings. Sharing it through TestFlight needs a paid Apple developer account and an app record of your own.

## What has not been tried

Said plainly, because none of it shows until a real phone is used:

- The app has run in the iOS Simulator against an Enio on the same Mac. It has not run on a real phone, and never through Tailscale.
- The camera scan has not been tried; the Simulator has no camera. Pasting and typing the code were.
- The Android project has never been built.
- Whether a long reply arrives smoothly through Tailscale has not been seen.
- Keeping Enio running was tried in a development run: the window closed, Enio stopped and came back. Opening at login was not tried, and the window may show itself then.
- A locked screen: what Enio says about one has only been tested, never seen on a locked Mac.
