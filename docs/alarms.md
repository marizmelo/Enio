---
title: Alarms and timers
layout: default
nav_order: 29
---

# Alarms and timers

Ask for one in a conversation and it is set, with no plan to approve:

- "Set an alarm for 7:30 am"
- "Wake me up at 6 tomorrow"
- "Alarm for 5:15 pm called Pick up Ana"
- "Set a timer for 10 minutes"
- "What alarms do I have?"
- "Cancel the 7am alarm", "cancel all alarms", "stop the alarm"

The reply says the day and the time that were read, and the card under it
has **Cancel**.

## In the window

**Alarms** is always in the top bar, a small clock. Press it to see what
is set and to add one yourself: type when ("7:30 am", "tomorrow at 6",
"10 minutes"), what it is for if you like, and **Add**. The list stays
open, so you can add as many as you want, one after another, and each row
has its own **Cancel**. With something set, the button shows the next
one's time and how many more there are.

These are **Enio's own alarms**. They are not put in the Clock app,
Calendar or Reminders, so they work the same on macOS and Linux, need no
permission, and are never a guess at another app's window.

## Where and when one rings

An alarm rings **on this computer, and only while Enio is running and the
computer is awake**: the desktop app open (or kept running in the
background), or `enio serve` or `enio daemon` in a terminal.

- It plays Enio's own alarm sound, four sharp beeps repeated for up to a
  minute, and shows a notification. How loud it is follows the computer's
  volume, which Enio does not change: a muted computer rings silently.
  **Stop**
  is in the window's top bar, on the alarm's card, and in the terminal
  (`enio alarm cancel ID`). Saying "stop the alarm" in the conversation
  stops it too.
- A sleeping computer runs no alarm, and Enio cannot wake one. An alarm
  that came due more than five minutes before Enio could ring it is
  **missed**: you are told so once, and it does not ring late.
- It does not ring on your phone. For that, use the phone's own clock, or
  a reminder ("remind me to call Tom at 5pm"), which the Reminders app
  syncs.

## How a time is read

- "7:30 am", "19:30", "9.55am", "noon", "half past six", "tomorrow at 6",
  "on Friday at 10", "in 20 minutes".
- An hour with no am or pm is **the next time a clock shows it**: "alarm
  for 7" said at ten at night is seven in the morning; said at two in the
  afternoon it is seven that evening. Asked to be woken ("wake me at 7"),
  it is the morning. With a day and no half of the day ("tomorrow at 3"),
  one to seven is the afternoon and eight to twelve the morning. The
  reply always says which was taken.
- Numbers can be words, which is how a spoken request arrives: "three
  minutes from now", "twenty five minutes", "seven thirty".
- A time Enio cannot read sets nothing, and the reply says how to say it.
  Your next message is then read as the answer, so the time alone is
  enough: "five minutes", "7:30 am", "make it 6 tomorrow".
- An alarm rings once. One that repeats ("every weekday at 7") is not
  built yet, and Enio says so.
- A request that names another place ("in the Clock app", "on my phone")
  is not taken as one of Enio's alarms.

## From a terminal

```sh
enio alarm                          # what is set
enio alarm add "7:30 am" Wake up    # words, read as the conversation reads them
enio alarm add "tomorrow at 6"
enio timer "10 minutes" Tea
enio alarm cancel 3f2a              # the start of an ID from the list, or: all
enio alarm all                      # ones that rang, were missed or cancelled too
```

## Over HTTP

For a script or another program. Every request carries Enio's key
(`Authorization: Bearer <key>`, see [Remote access](remote-access.md));
bodies and answers are JSON.

| Request | What it does |
|---|---|
| `GET /alarms` | What can still ring, soonest first: `{ "alarms": [...], "now": <ms>, "ringsWhere": "…" }`. `?all=1` also lists ones that rang, were missed or were cancelled; `?session=<conversation id>` only those set in one conversation. |
| `POST /alarms` | Sets one. Give `when` (words, read as the conversation reads them) or `at` (a moment: milliseconds since 1970, or an ISO date). Optional: `label` (80 characters at most), `timer` (with `at`, true to call it a timer). Answers `201` with `{ "alarm": {...} }`, `200` when that same alarm was already set, `400` with the reason when the time is not read or has passed. |
| `GET /alarms/<id>` | One alarm, whatever became of it. |
| `POST /alarms/<id>/cancel` | Cancels one that is waiting; stops one that is ringing. One already settled is answered as it stands. |

An alarm is `{ "id", "at", "label", "timer", "status", "sessionId",
"createdAt", "settledAt" }`. `at` is milliseconds since 1970, and `status`
is one of `waiting`, `ringing`, `rang`, `missed`, `cancelled`. Call
`POST /alarms` once for each alarm you want; up to fifty can wait at once.

```sh
KEY=$(enio token)
curl -s http://127.0.0.1:8787/alarms -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" -d '{"when": "7:30 am", "label": "Wake up"}'
curl -s http://127.0.0.1:8787/alarms -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" -d '{"when": "in 10 minutes", "label": "Tea"}'
curl -s http://127.0.0.1:8787/alarms -H "Authorization: Bearer $KEY"
curl -s -X POST http://127.0.0.1:8787/alarms/<id>/cancel -H "Authorization: Bearer $KEY"
```

The answer to a `when` carries the moment that was read (`alarm.at`):
check it, as you would read the reply in a conversation. Any
OpenAI-compatible client can also just say it: a chat message "set an
alarm for 7:30 am" sets one and answers in words.

## In a plan

When a request is not read as an alarm outright, the operator agent can
still set one as a step of a plan (`alarm`, with the time in `when`). That
plan waits for your approval like any other, and its sheet shows the
command that will run, with the time written out.
