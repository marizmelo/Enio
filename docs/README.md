---
title: Home
layout: default
nav_order: 1
permalink: /docs/
---

# Enio

A local AI agent. It runs a model on your own machine and gives it tools, memory
that persists across conversations, and — on a Mac — the ability to actually do
things in your apps.

No API keys or account needed. Nothing leaves your computer unless you ask for it: a web search, an account you connect, a hand-off to a cloud model.

---

## Start here

| | |
|---|---|
| [Getting started](getting-started.md) | Install it, run it, grant the permissions |
| [How Enio fits together](how-it-fits.md) | One request from start to finish in four figures, and every feature with how to reach it |
| [Chatting](chatting.md) | The conversation loop, `/skill`, `@mention`, commands |
| [Projects](projects.md) | Standing context: instructions, attached folders, project skills |
| [Launcher and automations](pipelines.md) | Pick abilities as tiles, chain them into flows on a canvas |
| [Assets](assets.md) | Everything Enio makes, in one dated place, each with what made it |
| [Controlling your computer](mac-control.md) | Open apps, read windows, propose and approve plans |
| [Models](models.md) | Switching models, and what the context budget means |

## Everything else

| | |
|---|---|
| [Memory](memory.md) | Facts, preferences, examples, and the knowledge graph |
| [Document library](library.md) | Drop-folders whose files become searchable in chat |
| [Notes](notes.md) | A managed notebook: selection verbs, comment threads with the AI |
| [Apps](apps.md) | Small databases with views that Enio keeps: Contacts and Follow-ups, and ones you make and change in the window, filled in from chat and saved by you |
| [Agents and routing](agents.md) | Why there are seven agents and how one gets picked |
| [Contributing a lesson](contributing-lessons.md) | Proposing a lesson for everybody: one JSON file in a pull request |
| [Train my model](train-my-model.md) | A cloud model shows how a task is done; your own model is shown the lessons a check found to help |
| [Browsing](browsing.md) | Reading the web as a session |
| [Skills](skills.md) | Teaching it know-how, in markdown, with no code |
| [Accounts](accounts.md) | Google, by a script you paste or by sign-in — an address of Enio's own that you make for it, what Enio may read and change, and no passwords |
| [Watches](watches.md) | Standing checks that speak up only when something changed |
| [Alarms and timers](alarms.md) | Enio's own alarms: set in a sentence, rung on this computer |
| [Meetings](meetings.md) | Record, transcribe and summarize locally — into memory |
| [Avatar](avatar.md) | A face in the app: install the default, bring your own, what the moods mean |
| [MCP servers](mcp.md) | Adding third-party tools |
| [Configuration](configuration.md) | Every environment variable |
| [Remote access](remote-access.md) | Reaching it from a phone or another network |
| [Export and load](export.md) | Taking what Enio holds to one zip, and putting it back |
| [Enio on a phone](phone.md) | The phone app: pairing, approving a plan away from the computer |
| [Troubleshooting](troubleshooting.md) | When something does not work |
| [Reference for developers](reference.md) | Every agent, tool, automation step, notification and HTTP path, written from the code |
| [Case studies](case-studies.md) | One thing tried on one machine, with what was measured. [Enio sees through the camera](enio-sees-through-the-camera.md), [Qwen4 35B on a 24GB Mac mini](qwen4-on-a-24gb-mac.md) |

---

## What makes it different

**One constraint drives the design: the model is small.** On Apple Silicon Enio's default is
a 4B model, or a 1.7B on Macs with less than 12GB of memory; everywhere else it is the 8B that Ollama serves. A model that size picks tools badly once it can see
more than a handful, writes malformed JSON often enough that repair is a normal
path, and is far better at *choosing from a short list* than at generating
freely.

So nearly everything here turns generation into selection. The router picks one
of seven agents, each with at most six tools. Clicking is done by *name* read
from the accessibility tree, never by pixel coordinate. Memory extraction uses a
closed vocabulary of nine relations. Saved scripts are tested, and the model
selects one rather than writing it again.

**Nothing irreversible happens without you.** The model proposes; a person
approves. It can read your calendar without asking and cannot send an email
at all: it writes the message and you send it. When it wants to do something new on your computer it
writes down the exact script and stops — you read it, edit it if you like, test
a single step, and only then does anything run.

**It degrades rather than fails.** No vision model falls back to OCR, no OCR
falls back to image dimensions, no embeddings falls back to keyword matching. A
tool that cannot work is withheld entirely rather than offered and failing,
because a dead end costs the model attention it does not have to spare.
