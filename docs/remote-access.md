---
title: Remote access
layout: default
nav_order: 22
---

# Reaching the agent from anywhere

The agent's HTTP endpoint binds to `127.0.0.1:8787`. To use it from your phone or a laptop elsewhere, you need a way through NAT.

## Read this first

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

## How this problem is normally solved

Your mini sits behind NAT with no publicly reachable address. Chrome Remote Desktop and similar tools use **WebRTC**:

- **STUN** tells each peer what its address looks like from the outside. Both then transmit at once, punching a hole through both NATs — each side's outbound packet makes its router accept the other's inbound. Succeeds maybe 80–90% of the time.
- **TURN** relays traffic when that fails. Symmetric NAT and carrier-grade NAT assign a different port per destination, so the discovered mapping is useless to anyone else. A relay always works; it costs bandwidth and latency.
- **ICE** gathers every candidate path and picks the best one that connects.

There is always a cloud rendezvous server in the middle — before a peer-to-peer link exists, the two machines need somewhere to exchange candidates. "Works on any network" means a reliable third party plus fallbacks, not serverless magic.

You don't need to build any of that. Two options below do it for you.

---

## Option A — Tailscale (recommended)

WireGuard mesh with the same NAT-traversal ideas underneath: its coordination server for signaling, DERP relays as the TURN equivalent. Only your own devices can reach the mini, which means a compromised key alone isn't enough.

```sh
brew install --cask tailscale     # on the mini
tailscale up
tailscale ip -4                   # e.g. 100.x.y.z
```

Install Tailscale on your phone and sign in with the same account. There are two ways to let it in.

**With HTTPS, the agent still on loopback.** This is the one the [phone app](phone.md) needs, since a phone refuses plain `http://` to another device. In Tailscale's admin console, on the DNS page, turn on MagicDNS and HTTPS certificates, then:

```sh
tailscale serve --bg 8787
tailscale serve status            # shows the https://your-mini.your-tailnet.ts.net address
tailscale serve reset             # turns it off again
```

Tailscale passes requests from your own devices to `127.0.0.1:8787`; the agent's bind address does not change, and nothing is exposed on your LAN. Point a client at `https://your-mini.your-tailnet.ts.net/v1`.

**Without HTTPS**, for a client that takes plain `http://`, bind the agent to the tailnet interface:

```sh
ENIO_AGENT_HOST=0.0.0.0 enio serve
```

Point your client at `http://100.x.y.z:8787/v1` with the API key. With MagicDNS enabled it's `http://your-mini:8787/v1`.

Binding to `0.0.0.0` also exposes the port on your local LAN. If that matters, use Tailscale's ACLs to restrict which devices can reach it, or bind to the tailnet IP specifically: `ENIO_AGENT_HOST=100.x.y.z`.

## Option B — Cloudflare Tunnel

Different mechanism entirely: no hole punching. A daemon on the mini opens a persistent *outbound* connection to Cloudflare's edge and holds it open; inbound requests arrive at Cloudflare and ride back down it. Outbound is always allowed, so this works behind any NAT with no port opened. You need a domain on Cloudflare.

```sh
brew install cloudflared
cloudflared tunnel login
cloudflared tunnel create maple
cloudflared tunnel route dns maple maple.yourdomain.com
cloudflared tunnel run --url http://127.0.0.1:8787 maple
```

The agent stays on loopback — `cloudflared` reaches it locally. Your client uses `https://maple.yourdomain.com/v1`, with TLS terminated by Cloudflare.

**Add Cloudflare Access on top.** Without it the URL is publicly reachable and the API key is the only thing standing between the internet and shell execution. Access puts SSO in front, so an attacker needs to defeat both. Zero Trust → Access → Applications → self-hosted, pointing at that hostname.

## Option C — don't tunnel

If you only need it on your own LAN, `ENIO_AGENT_HOST=0.0.0.0` plus the API key is enough, and there's no third party involved at all.

---

## Client configuration

Any OpenAI-compatible client:

| | |
|---|---|
| Base URL | `http://100.x.y.z:8787/v1` or `https://maple.yourdomain.com/v1` |
| API key | output of `enio token` |
| Model | `enio` |

```sh
curl https://maple.yourdomain.com/v1/chat/completions \
  -H "Authorization: Bearer $(enio token)" \
  -H "Content-Type: application/json" \
  -d '{"model":"enio","messages":[{"role":"user","content":"hello"}]}'
```

## If something breaks

**401 on every request** — the key is wrong or missing. `enio token` prints the current one; it changes if you ever ran `--rotate` or deleted the data directory.

**Connection refused through the tunnel** — the agent is probably still on `127.0.0.1` while the tunnel points elsewhere. Cloudflare wants loopback (correct); Tailscale needs `ENIO_AGENT_HOST` set.

**Works on wifi, fails on cellular** — carrier-grade NAT defeating hole punching. Tailscale falls back to DERP relays automatically; if it doesn't, check `tailscale netcheck`.

**Streaming stalls mid-response** — a proxy buffering SSE. Cloudflare handles `text/event-stream` correctly by default; a proxy in between may not.
