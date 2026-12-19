---
title: Remote access
layout: default
nav_order: 22
---

# Reaching Enio from anywhere

Enio runs on your computer and stays there. From somewhere else you reach it in one of two ways: the [phone app](phone.md), which is Enio's own window on a phone, or any client that speaks the OpenAI API.

What Enio gives you for that:

- **A key on every request.** Enio answers only requests that carry its key, even from this computer.
- **A key for each phone.** Pairing makes a key for one device, shown once as a QR code, and removing the device stops it at once.
- **An address filled in for you.** When Tailscale is set up, the pairing form suggests this computer's private `https://` address.
- **Enio kept running.** With the window closed, Enio stays up, opens at login and keeps the Mac awake (Settings, Remote access).
- **Nothing on the open internet.** Enio listens on this computer only (`127.0.0.1:8787`). The way in is [Tailscale](https://tailscale.com), which lets only your own devices through.

## Set it up

Install Tailscale on the computer and on each device you will use, and sign in to the same Tailscale account on all of them. Tailscale has apps for macOS, iPhone, Android, Windows and Linux.

In Tailscale's admin console, on the DNS page, turn on MagicDNS and HTTPS certificates. Then, on the computer:

```sh
tailscale serve --bg 8787
tailscale serve status            # shows the https://your-mac.your-tailnet.ts.net address
tailscale serve reset             # turns it off again
```

Tailscale passes requests from your own devices to Enio; Enio itself keeps listening on this computer only.

**From a phone:** pair it in the Mac app, under Settings, Remote access. [Enio on a phone](phone.md) has every step.

**From another client:** point it at `https://your-mac.your-tailnet.ts.net/v1` with Enio's key (below).

**On your own network only**, with no Tailscale, have Enio listen beyond this computer: `ENIO_AGENT_HOST=0.0.0.0 enio serve`, then use `http://<computer's address>:8787/v1`. Anyone on that network can then reach the port, and the key is all that stands in front of it. A phone refuses plain `http://` to another device, so the phone app needs the Tailscale address.

## Client configuration

Any OpenAI-compatible client:

| | |
|---|---|
| Base URL | `https://your-mac.your-tailnet.ts.net/v1` |
| API key | output of `enio token` |
| Model | `enio` |

```sh
curl https://your-mac.your-tailnet.ts.net/v1/chat/completions \
  -H "Authorization: Bearer $(enio token)" \
  -H "Content-Type: application/json" \
  -d '{"model":"enio","messages":[{"role":"user","content":"hello"}]}'
```

---

## What the key can do

**Everything you can do in the app, and nothing asks first.** That includes running shell commands as you, through the `coder` agent. Treat the key like an SSH private key.

```sh
enio token             # print it
enio token --rotate    # invalidate the old one
```

The key is a 32-byte random value in `~/.enio/token`, readable only by you, made the first time Enio serves. Send it as `Authorization: Bearer <key>`, which is where an OpenAI-compatible client puts its API key. It is required even from this computer, because a web page you have open can send requests to `127.0.0.1`. The one route that needs no key is `/ping`, which answers `{"ok":true}` and nothing else.

What a holder can reach, by area:

| | A holder can | Worth knowing |
|---|---|---|
| **The computer** | Send a message that starts a turn, approve a plan Enio proposed (`POST /plans/<id>/approve`), turn desktop control on (`POST /settings/desktop`), read a picture in the workspace (`GET /files/preview?name=…`). Try the scripts of an automation's [step in an app on this computer](pipelines.md#a-step-in-an-app-on-this-computer) (`POST /pipelines/computer-step/try`), which runs whatever scripts the request carries, now, and lets an automation holding those same scripts run them later. | No route writes a plan; one comes from a turn. A try needs desktop control on, as approving a plan does, and an automation runs tried scripts only while "Run safe scripts automatically" is on (`POST /automation`, which a holder can also turn on). Pictures only, inside the workspace, 20 MB at most. No route starts, types into or reads the window's [terminal](projects.md#a-terminal-in-the-window). |
| **Where Enio works** | Turn the [hidden screen](mac-control.md#a-hidden-screen) on or off (`POST /screen`), see what is on it (`GET /screen`), bring its windows to the screen in front of the computer (`POST /screen/bring`, one app by name, or every one with none named). | None of these runs anything. Bringing a window brings its app forward on the computer, in front of whoever is at it. |
| **[Camera](chatting.md#camera)** | Say what a camera picture would be read as (`GET /camera`), and start or stop the vision model that reads one (`POST /camera`). A message may carry one picture (`camera` on a chat request), which is read for that reply and deleted. | Nothing here opens a camera: only the window on the computer does, by a button. A holder can start the vision model, which loads a few gigabytes of memory and sends nothing anywhere, and can send a picture of their own to be described. |
| **Mail** | List the messages Enio wrote (`GET /outbox`), edit one, send one (`POST /outbox/<id>/send`). | Sending works only while it is turned on (Settings → Sending mail, or `ENIO_EMAIL_SEND=1`). Turning it on (`POST /sending`) is answered to Enio's own key only: a paired device can turn it off, never on. No route writes a new message. Treat the key like the mailbox's password. |
| **Your [apps](apps.md)** | Read, add, change and delete every row (`GET /apps/<app>/views/<view>`), save a form left waiting, add or remove an app, change an app's fields (`POST /apps/drafts/<id>/approve`). | The newest change to rows can be undone (`POST /apps/<app>/undo`), and a change to an app too (`POST /apps/<app>/undo-change`). A change never rewrites a row. |
| **A cloud model's key** | Replace or remove it (`POST /cloud/key`), switch on one exported in Enio's environment (`POST /cloud/env`), see which providers hold one (`GET /cloud`, `GET /apps/authors`). | No route ever returns the key. Rotating Enio's key does not rotate the provider's. |
| **[Photo faces](avatar.md#a-face-from-a-photo)** | List faces, read every picture of one (`GET /avatar/faces/<id>/images/<file>`), add, save again or delete one of yours (`PUT /avatar/faces/<id>`), choose the face Enio wears (`POST /avatar/active`). | Never the face that comes with Enio. |
| **[Alarms and timers](alarms.md)** | See what is set, set one by a moment or by words (`POST /alarms`, [the requests](alarms.md#over-http)), cancel one or stop one that is ringing (`POST /alarms/<id>/cancel`). | An alarm rings on the computer Enio runs on, not on the device that set it: a holder can make that computer sound for up to a minute at a time they pick. |
| **Lessons** | Make a lesson from a reply a cloud model gave, start a check of one, keep or strike one. | A check uses the model on this computer and slows a chat while it runs. None of these sends anything. |

### What a holder can send to a cloud provider

Each of these leaves the computer and is billed to the provider's key you saved. All need a provider that holds a key.

| | Request | What leaves |
|---|---|---|
| **Your conversations, until turned off** | `POST /cloud/chat` | Every message after it, with the conversation before, what memory holds for it, and whatever Enio's tools return while the model works: a file read, an inbox search. This is the widest thing the key can start. Each reply written this way is marked with the model's name, which is how you would see it had been switched on. |
| **One message** | `by` on `POST /v1/chat/completions` | The same, for that one reply. In the app this is the arrow under a reply. |
| **Any text** | `POST /cloud/send`, or a hand-off run | What the request carries. |
| **A record of one turn** | `POST /teach`, then a hand-off run | The request, each step, the reply and the instructions that turn was given, which hold what memory recalled. `POST /teach` itself only writes the file. |
| **A conversation, to an AI installed here** | `POST /handoffs/from-conversation` | One request, Enio's reply and the messages before it, to a CLI agent on your computer under its own sign-in. The answer comes back as a file. |
| **A draft of a new app** | `POST /apps/drafts/<id>/author` | The description (600 characters at most) and the names of what your shared apps keep, never a row. Only the text shown by `…/author/preview`, named by its mark. The mark is not a second key: the same holder can ask for it. It becomes an app only on `POST /apps/drafts/<id>/add`. |
| **A change to an app** | `POST /apps/drafts/<id>/revise` with `by` | The request (400 characters at most) and the names of that app's things, fields and options. Never a record. With no provider named, the model on this computer answers. |
| **A draft of an automation** | `POST /pipelines/compose/cloud` with `by` and the mark from `…/compose/preview` | Enio's instructions, the steps an automation can use here, and the description. Nothing is saved or run. |
| **How a request is done** | `POST /lessons/learn/ask` with `by`, optionally `note` | Enio's instructions, the kind of computer, the plan tool's definition, that conversation's request and the note; asked again, also the earlier answer, and after a failed plan its steps and the first line of the failure. The answer is kept as an example and never run. |
| **How a request is done, without a press, until turned off** | `POST /cloud/stuck` with a provider | Turns on a setting, and nothing leaves at that moment. While it is on, the first time Enio's own model is stuck on a request to do something on this computer, the question in the row above is sent to that provider by itself: the request, the kind of computer and the plan tool's definition, with no note. Once for a request, for a reply given since Enio started, and the card under that reply says it was asked without a press. `POST /cloud/stuck` with no provider turns it off; so does taking the key away. |
| **A step of an automation, on every run** | `POST /pipelines` with `model` on a Summarize step, then a run or a schedule | Enio's instructions for the step, the date, the step's words and the text the steps before it produced, to the provider the step names. Unlike the rows above this is not one send: a saved automation sends again each time it runs, on a schedule too, until the step is set back or the key removed. Only a Summarize step, and never in an automation an app owns. |
| **A mail step that sends, on every run** | `POST /pipelines` with `send` on an Email or Send email step, then a run or a schedule | Not a send to a cloud model: mail. A step saved with `send: "send"` has every run send the message it wrote, with no press, to the addresses written in that step's own prompt, while sending is on. Whoever holds a key that can save an automation can therefore have Enio mail an address of their choosing, with text a step produced, on a schedule. A paired device cannot turn sending on, and can save such a step while it is on. |
| **A picture for a face** | `POST /avatar/generate` | Words the agent writes from a closed list and ten short things said about a face, and for every picture but the portrait, one picture the request supplies. One at a time. The result is stored nowhere. `POST /avatar/prompts` shows the words and sends nothing. |

Under a cloud model, what holds is what holds under Enio's own: the model cannot send a message, save a row or change the computer. Each of those still takes its own request, which the same holder can make.

### A key for each device

The phone app does not hold Enio's own key. Pairing a phone (Settings, Remote access, in the Mac app) makes a key for that one device, shown once as a QR code; Enio keeps a fingerprint of it in `devices.json` in its data folder, with the device's name and when it was last seen. Removing the device there stops its key at once, and no other device has to be paired again.

A device's key is taken everywhere Enio's own key is, with one exception: `/devices`. Only Enio's own key can list, pair or remove devices, or set the address a pairing code carries, so a stolen phone cannot make itself a second key or lock the others out.

And for making a lesson one that comes with Enio (`/lessons/ship`), which writes a file into a checkout of Enio's repository: it is offered to Enio's own key only, and only on a computer where its maintainer turned it on from a terminal. Whoever holds Enio's own key there can write such a file; nothing is sent anywhere by it.

The same holds for `/data`, which exports what Enio holds to a zip and loads one back ([Export and load](export.md)): only Enio's own key can, because an export can hold every key Enio has and a load can replace every conversation. Whoever holds Enio's own key can do both.

Those exceptions are guards and not walls. A device's key still reaches the coder's commands, which run as you and can read Enio's data folder. So a phone that was lost while locked is dealt with by removing it. A phone that somebody else may have used is dealt with by removing it and rotating Enio's own key as well: `enio token --rotate`, then restart Enio.

---

## If something breaks

**401 on every request** — the key is wrong or missing. `enio token` prints the current one; it changes if you ever ran `--rotate` or deleted the data directory.

**The address does not answer** — check `tailscale serve status` on the computer, that the device is signed in to the same Tailscale account, and that Enio is running (`curl -s localhost:8787/ping` on the computer).

**Works on wifi, fails on cellular** — Tailscale falls back to its relays on its own; `tailscale netcheck` says what it found.

**Streaming stalls mid-response** — something between the client and Enio is holding the stream back. Try the address from the computer itself to tell which side it is.
