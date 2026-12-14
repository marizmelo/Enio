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
has **Cancel**. While anything is set, a small clock in the top bar shows
the next one; press it for the list.

These are **Enio's own alarms**. They are not put in the Clock app,
Calendar or Reminders, so they work the same on macOS and Linux, need no
permission, and are never a guess at another app's window.

## Where and when one rings

An alarm rings **on this computer, and only while Enio is running and the
computer is awake**: the desktop app open (or kept running in the
background), or `enio serve` or `enio daemon` in a terminal.

- It plays a sound for up to a minute and shows a notification. **Stop**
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

## In a plan

When a request is not read as an alarm outright, the operator agent can
still set one as a step of a plan (`alarm`, with the time in `when`). That
plan waits for your approval like any other, and its sheet shows the
command that will run, with the time written out.
