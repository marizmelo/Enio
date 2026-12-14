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

The `coder` agent has `run_command`. Anyone who can reach this endpoint **with the API key** can run shell commands as your user on the machine. Treat the key like an SSH private key.

The endpoint requires a bearer token on every `/v1/*` request. Print it with:

```sh
enio token
enio token --rotate    # invalidate the old one
```

The token is a 32-byte random value in `~/.enio/token`, mode 0600, generated on first `serve`. Send it as `Authorization: Bearer <key>` — that's what an OpenAI-compatible client sends for its API key, so most tools work by pasting it into their existing "API key" field.

Auth is enforced even on loopback, deliberately. A web page you have open *can* issue requests to `127.0.0.1`, and origin checks aren't a real boundary against no-cors posts or DNS rebinding.

What the key can do is what the app can do, and that includes the outbox: whoever holds it can list the messages Enio has written (`GET /outbox`), edit one, and send one (`POST /outbox/<id>/send`) when sending is switched on with `ENIO_EMAIL_SEND=1`. No route writes a new message — one can only come from a turn — but a waiting message is one request away from being sent, so treat the key as you would the mailbox's own password.

It also includes a cloud model's key, in one direction. A key saved under Connections → AI Models → Cloud is never returned by any route: `GET /cloud` says only whether one is held. But whoever holds Enio's key can replace or remove it (`POST /cloud/key`), switch on a key exported in Enio's environment (`POST /cloud/env`), and send text to the provider with it (`POST /cloud/send`, or a hand-off run), which is billed to that key. They can also see which providers hold a key, and which model each would ask (`GET /apps/authors`) — the names, never the key. Rotating Enio's key does not rotate the provider's.

It also includes Train my model. Whoever holds the token can make a lesson from a reply a cloud model gave, start a check of one (requests to the model on this machine, which slows a chat while it runs), and keep or strike a lesson, which decides what Enio's own model is shown before a matching first message. None of those routes sends anything or reaches a provider.

It includes one more file that can be sent that way. `POST /teach` writes a hand-off file from Enio's own record of one turn: the request, each step, the reply, and the instructions that turn was given, which hold whatever memory recalled for it. The route sends nothing. But the file is then one hand-off run away from a provider, for the same holder, and it says more than a conversation's text does.

And one that needs no file to exist first. `POST /handoffs/from-conversation` writes a stored conversation up as a hand-off file (one request of it, what Enio replied, and the messages before) and runs it through a CLI agent installed on your machine, under that agent's own sign-in. Whoever holds Enio's key can start that for any conversation; the answer comes back as a file. In the app this is **Ask …, installed here** under a reply.

And whoever holds Enio's key can have a cloud model answer your conversations. One request turns it on for a provider that holds a key (`POST /cloud/chat`), and it stays on until it is turned off the same way or in the model menu. While it is on, every message sent to a conversation goes to that provider with the conversation before it, what memory holds for it, and whatever Enio's tools return while the model works — a file read, an inbox search — and is billed to the provider's key. Nothing else asks first, so this is the widest thing the key can start: the same holder can then send a message that has the cloud model read a file or a mailbox, and the result leaves the machine. What still holds under it is what holds under Enio's own model: the model itself cannot send a message, save a row or change the computer. Each of those still takes its own request (the send, the save, the approval described on this page), which the same holder can make. Each reply written this way is marked with the model's name, in the window and in the stored conversation, which is how you would see that it had been switched on.

The same holder can also have one message answered by a cloud model without turning anything on: a chat request that names a provider holding a key (`by` on `POST /v1/chat/completions`) is answered by that provider for that turn, with the same conversation, memory and tool results leaving, billed the same way. In the app this is the arrow under a reply.

And it includes your [apps](apps.md). Whoever holds the key can read every row of every app (`GET /apps/<app>/views/<view>`), add, change and delete rows, save a form Enio filled in and left waiting, and add or remove an app. A removed app is moved aside, not deleted, and the newest change to an app's rows can be undone (`POST /apps/<app>/undo`), but nothing asks first.

And it includes the photographs a [photo face](avatar.md#a-face-from-a-photo) is made of. Whoever holds the key can list the faces, read every picture of one (`GET /avatar/faces/<id>/images/<file>`), add or delete a face, save one of yours again with other pictures or settings (`PUT /avatar/faces/<id>`; never the face that comes with Enio), and choose which face Enio wears (`POST /avatar/active`). They can also have an image provider make a picture for a face (`POST /avatar/generate`), which is one more way to spend a cloud key: a request billed to the provider's key, one at a time. What it carries is bounded. The words are written by the agent from a closed list of kinds of picture and ten short things said about a face, 80 characters each, never free text; and for every picture but the portrait, one picture the request supplies, which is sent to the provider to be changed. The picture that comes back is returned to the caller and stored nowhere. `POST /avatar/prompts` shows the words without sending anything, and which providers could be asked — the names and models, never the key.

That includes making an app, which is one more way to spend a cloud key. Whoever holds Enio's key can start a draft of a new app and have a cloud provider write it (`POST /apps/drafts/<id>/author`), which is a request billed to the provider's key. What it carries besides fixed instructions is bounded: the description, 600 characters at most, and the names of what your shared apps keep — Contacts' people and what their fields are called — never a row. The agent sends a provider only the text it showed (`POST /apps/drafts/<id>/author/preview`) and refuses a start that does not name that text by its mark. The mark ties a press to the text that was read; it is not a second key, because whoever holds Enio's key can ask for the mark and then start. One draft has one writer at a time, and nothing limits how many drafts are started. The answer lands on a draft, which becomes an app only on the add (`POST /apps/drafts/<id>/add`) — one more request for the same holder.

And how a request is done: under a conversation whose one request came to nothing, the holder can have a cloud provider asked how (`POST /lessons/learn/ask` with the conversation, a provider named in `by` and optionally one line in `note`), one billed request. What is sent is Enio's instructions, the kind of computer, the plan tool's definition, that conversation's request and the line in `note`; asked again, also the provider's earlier answer, and after a plan failed the steps that failed with the first line of the failure. The answer is kept as an example and nothing in it is run.

And an automation: the holder can have a cloud provider draft one (`POST /pipelines/compose/cloud` with a provider named in `by` and the mark that `POST /pipelines/compose/preview` gave), one billed request. What is sent is Enio's instructions, the list of steps an automation can use on this machine, and the description in the request. Nothing is saved or run by it.

The same holder can have a cloud provider work out a change to an app you already have (`POST /apps/drafts/<id>/revise` with a provider named in `by`), which is also billed to the provider's key. It carries fixed instructions, the request (400 characters at most) and the names of what that app keeps: its things, their fields and their options. Never a record. With no provider named the request is answered by the model on this computer, whatever is turned on for chat, and what comes back is saved to a working copy that changes the app only on its own approval (`POST /apps/drafts/<id>/approve`).

And it includes changing an app you already have: adding, renaming or removing its fields. The change is made on a working copy and applied by one request that names the review it answers (`POST /apps/drafts/<id>/approve`); the review is one the same holder can ask for. A change never rewrites a row, the app as it was is kept in its folder, and the last change can be undone the same way (`POST /apps/<app>/undo-change`, then the approve), but here too nothing asks first.

And it includes the computer itself. Whoever holds the key can approve a plan Enio proposed (`POST /plans/<id>/approve`), which runs its steps on the computer, and can turn desktop control on (`POST /settings/desktop`). No route writes a plan: one comes from a turn, and the same holder can send the message that starts the turn. They can also read a picture in the workspace (`GET /files/preview?name=…`), which is how a screenshot reaches the [phone app](phone.md): pictures only, inside the workspace only, 20 MB at most.

### A key for each device

The phone app does not hold Enio's own key. Pairing a phone (Settings, Remote access, in the Mac app) makes a key for that one device, shown once as a QR code; Enio keeps a fingerprint of it in `devices.json` in its data folder, with the device's name and when it was last seen. Removing the device there stops its key at once, and no other device has to be paired again.

A device's key is taken everywhere Enio's own key is, with one exception: `/devices`. Only Enio's own key can list, pair or remove devices, or set the address a pairing code carries, so a stolen phone cannot make itself a second key or lock the others out.

That exception is a guard and not a wall. A device's key still reaches the coder's commands, which run as you and can read Enio's data folder. So a phone that was lost while locked is dealt with by removing it. A phone that somebody else may have used is dealt with by removing it and rotating Enio's own key as well: `enio token --rotate`, then restart Enio.

It does not include a shell. The desktop window has a [terminal](projects.md#a-terminal-in-the-window), and its shells belong to the window: no route starts one, types into one or reads one, so the key reaches the coder's allowlisted commands and nothing wider.

`/ping` is the one unauthenticated route. It returns `{"ok":true}` and nothing else — no tool count, no model, no version — so clients can check liveness before they have a key.

---

## If something breaks

**401 on every request** — the key is wrong or missing. `enio token` prints the current one; it changes if you ever ran `--rotate` or deleted the data directory.

**The address does not answer** — check `tailscale serve status` on the computer, that the device is signed in to the same Tailscale account, and that Enio is running (`curl -s localhost:8787/ping` on the computer).

**Works on wifi, fails on cellular** — Tailscale falls back to its relays on its own; `tailscale netcheck` says what it found.

**Streaming stalls mid-response** — something between the client and Enio is holding the stream back. Try the address from the computer itself to tell which side it is.
