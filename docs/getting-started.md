---
title: Getting started
layout: default
nav_order: 2
---

# Getting started

## Requirements

Everywhere: **Node.js 22+** and **git**.

**On a brand-new Mac**, install two things before anything else — the `git
clone` below is itself the first thing that fails without them:

1. The Xcode Command Line Tools: run `xcode-select --install` in Terminal and
   finish the dialog it opens. This is what actually provides `git` — a fresh
   Mac has a `git` command that only exists to offer this install.
2. Node.js 22+, from [nodejs.org](https://nodejs.org) (or `brew install node`
   if you use Homebrew).

The installer checks for both and lists everything missing in one pass, so if
in doubt, just run it — it tells you exactly what to install and resumes where
it stopped when you re-run it.

| Platform | Model | Free disk needed | Notes |
|---|---|---|---|
| **macOS, Apple Silicon** | local, via MLX | ~15GB | The fast path. 16GB RAM recommended; 8GB swaps. |
| **macOS, Intel** | Ollama | ~2GB | MLX needs Apple Silicon. See [On an Intel Mac](#on-an-intel-mac). |
| **Linux** | Ollama | ~2GB | Fully supported. |
| **Windows** | Ollama | ~2GB | Use WSL2 — `install.ps1` isn't written yet. |

Optional everywhere: Docker, for keyless web search.

## Install

```sh
git clone https://github.com/marizmelo/Enio enio
cd enio
bash install.sh
```

That's the whole thing. It checks your hardware, installs `uv`, downloads a
model **sized to your machine** — Qwen3 4B normally, Qwen3 1.7B on Macs with
less than 12GB of memory, where the larger model cannot fit in GPU memory —
builds the agent, runs the tests, and offers the desktop app.

Everything optional installs later, the day you want it, with `enio addons`:
web search (SearXNG via Docker), browser rendering for JavaScript-heavy
pages, image descriptions, voice input for the app's microphone button, a
3D face for the app, the inspector UI, and the Maple model.

Want a double-clickable app in your Dock? On a Mac with Apple Silicon,
download it: the `.dmg` on the
[latest release](https://github.com/marizmelo/Enio/releases/latest). Open it
and drag Enio to Applications. It is a launcher: it finds the enio you
installed (asking once if it cannot), starts everything, and remembers the
location for next time. The install above still has to exist — the app
starts enio, it does not contain it. To build the same app yourself,
`cd desktop && npm run dist` puts it in `desktop/build/`, with a `.dmg`
beside it.

```sh
bash install.sh --yes        # no prompts, accept every default
bash install.sh --minimal    # core only, skip the optional parts
```

It's idempotent. If the model download (about 2.3GB, or 1GB for the smaller model) dies halfway, re-run and it resumes.
Optional components that fail are listed at the end and don't block anything
else.

**First run takes a while** on Apple Silicon — mostly the weights. Later runs
start in about 30 seconds.

The installer sets up Qwen3 4B Instruct to give you something that works
immediately, and Maple is an optional extra you add later with `enio addons`. Neither is a commitment:
see [Models](models.md) for what else runs and how to switch, which takes one
click.

## On an Intel Mac

Enio runs on an Intel Mac too. Enio's own model runtime (MLX) needs Apple
Silicon, so the model is served by [Ollama](https://ollama.com) instead.
Memory, the agents and the tools work the same.

1. Do the steps for a brand-new Mac under [Requirements](#requirements), if
   you have not already.
2. Install Ollama from [ollama.com/download](https://ollama.com/download) and
   open it, so it is running when the installer looks for it.
3. Run the three commands under [Install](#install). The installer sees the
   Intel chip, sets Enio up for Ollama, and offers to pull `qwen3:8b` (about
   5GB), a model that can call tools. If you skip it, `ollama pull qwen3:8b`
   does it later.
4. Start it with `enio start`, which starts Ollama first if it is not
   already running, and offers to pull `qwen3:8b` if it is not there yet.

The app on the release is built for Apple Silicon and does not open on an
Intel Mac, and `cd desktop && npm run dist` builds the same kind. Run the
window from the enio folder instead:

```sh
npm run desktop
```

It finds Ollama the way `enio start` does, and starts it if it is not
running. If the model is not pulled yet, the window says so and gives the
command that pulls it.

Not on an Intel Mac, because each needs Apple Silicon: Enio's own model
server and the models it runs, and speech recognition, which dictation, the
voice conversation, the wake word and recording a meeting all use.

## Run it

```sh
enio start
```

One command on every platform. It brings the configured backend up, waits for
it, and opens chat. Ctrl-C stops it.

The installer creates the `enio` command for you, with `npm link` or, where
that is not allowed, a link in `~/.local/bin`. If it could do neither it says
so, and `node dist/index.js start` from the enio folder does the same thing.

Or the desktop app, which does the same in a window:

```sh
cd desktop && npm start
```

To let it change things on your computer, pick **Control my computer** on the
launcher and press **Enable desktop control**, or launch it with the desktop
flag — see [Controlling your computer](mac-control.md):

```sh
cd desktop && ENIO_DESKTOP=1 npm start
```

It only stops what it started. An Ollama that was already running is left alone
on exit, because it's a shared service and something else may be using it.

## The first conversation

```
› fix the typo in notes.md — it says "recieve"
  → coder
  ⚒ read_file {"path":"notes.md"}
  ⚒ edit_file {"path":"notes.md","old_string":"recieve","new_string":"receive"}

Fixed "recieve" → "receive" in notes.md.
```

`→ coder` is the router choosing an agent. `⚒` lines are tools running.

The file tools are locked to `~/enio-workspace`, and shell commands start
there. The file tools refuse a path outside it and shell commands go through
an allowlist, so put things you want it to work on in that folder — or attach
a folder from anywhere on disk to a
[conversation](chatting.md#files-and-attachments) or a [project](projects.md):
the file tools then read and write there too.

## An address for Enio (optional)

Enio can have an email address and a calendar of its own: what it sends
from, and what it can be invited to. None comes with it. If you want one,
make a new Google account for Enio and connect it under **Settings → Connect
Enio's account**; [Accounts](accounts.md#an-address-for-enio) has the steps.
Skip it and nothing else changes: Enio works without any account, and your
own connect under **Connections** whenever you like.

## What Enio found on this computer

**Settings → This computer** lists, job by job, the places a thing could be
done here and what Enio can do in each one today: notes, calendar, reminders
and todos, mail, contacts, files, the browser, the code editor, the screen.
`enio machine` prints the same in a terminal (`enio machine --json` for the
data).

Each row is something Enio looked up, never something a model said: an app on
disk, an account you connected and what you allowed it, a switch that is on or
off. Three things to know when reading it:

- **"Enio can…" means now.** It follows what is connected and switched on at
  the moment you open the page. An app that is found and that Enio cannot use
  yet says so, and so does an account connected since Enio started.
- **A plan is called a plan.** Where Enio can only propose a change by writing
  the steps for a window itself, the row says the steps are a guess and often
  fail. A reminder is not one of those: Enio builds its one step from your
  words.
- **Nothing is checked behind your back.** The page does not ask macOS whether
  Enio is allowed into an app; the first use of each one asks, as below.

The page is read-only. It is the first half of a setup: what is here. Choosing
which place Enio uses when you do not say is not on it yet; under each job it
states what happens today.

An app can be turned off, one at a time, for the apps Enio has a full
description of. Reminders and Shortcuts are the two so far: `enio packs off
reminders`, and the page says it is turned off ([Controlling your computer](mac-control.md#turning-reminders-off)).

## Permissions, on a Mac

Enio asks macOS for three separate things, and they are genuinely separate —
granting one does not grant another.

| Permission | Needed for | Prompted by |
|---|---|---|
| **Automation** | Reading Mail, Calendar, Notes, Reminders, Finder | macOS, per app, on first use |
| **Accessibility** | Reading a window's buttons, clicking by name | You, in System Settings |
| **Screen Recording** | `take_screenshot` | macOS, on first use |

Accessibility is the one that needs a manual step, because macOS will not
prompt for it the way it prompts for the others. The desktop app shows a notice
with a button that opens the right pane; grant it to **whatever runs Enio** —
the desktop app itself, or your terminal if you use the CLI.

Until it's granted, the two window-reading scripts are simply not offered.
Everything else keeps working.

## Where things live

| | |
|---|---|
| `~/enio-workspace` | Files the agent can read and write |
| `~/.enio` | Database, token, settings, logs |
| `~/.enio/runtime` | The model runtime and weights |
| `~/.enio/model.json` | Which model is selected |
| `~/.enio/automation.json` | Whether safe scripts run automatically |
