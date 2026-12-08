---
title: Meetings
layout: default
nav_order: 19
---

# Meetings

Press the record button (status bar, or the **Record a meeting** tile on a new
chat) and Enio captures the meeting through your computer's microphone. Press it
again to stop. Everything after that is automatic: the audio is transcribed
locally with Whisper, a structured summary is written — decisions, action
items, open questions — and the result opens beside the chat as
`meeting-<date>.md`. The transcript and summary also enter Enio's
[memory](memory.md), so "what did we decide about the budget last week"
works in any later conversation.

## Finding them again

Every meeting is named by what it was about: if you gave no topic, a short
title is derived from the notes and written into the file's `Topic:` line,
so a meeting is never identified by its timestamp alone. The **Notes panel**
(notebook icon, status bar) has a **Meetings** section listing the meeting
notes in your workspace and in the open project by topic and date — click one to open it in the canvas, where the
usual actions apply: edit, Save a copy, Show in Finder, Discard to Trash.
The files stay ordinary markdown in your workspace (or the project's `out/`
when one is open).

Nothing leaves your machine. Recording, transcription and summarization all
run locally; the audio itself is deleted as soon as each piece is
transcribed.

## What to expect

- **Microphone only.** Enio hears what your computer's mic hears — you, and
  whoever is audible in the room. The other side of a headphones call is
  not captured.
- **Where the file lands**: the top of your workspace, or the open project's own
  folder. Other generated documents go to [Assets](assets.md); a meeting
  note does not, and the Assets list shows it as a meeting you recorded.
- **Silence is reported as silence.** A recording with nothing intelligible
  in it produces a file that says so. It is never summarized — small models
  will confidently turn noise into decisions nobody made, so below a
  threshold no summary is attempted at all.
- **Anything the summary states that the transcript does not support** is
  listed under *Verify (not found in transcript)* rather than silently
  trusted.
- If the app dies mid-recording, the server notices the segments stopping
  and finishes the meeting with what it has, noting the early end.
- **The microphone is open only while a meeting is being recorded.**
  Pressing the button again before the microphone has finished opening
  takes the start back: nothing is recorded and no file is written. If
  Enio's agent stops holding the meeting for any reason, the window lets
  the microphone go.
- **While the last meeting is being written up** the button starts
  nothing, and says so. The meeting being written is left alone; start the
  next one when its notes open.
- A red line under the conversation can be dismissed with its **X**, and
  the next press of the button clears it.

Requires speech recognition (`enio voice --install`); the record button
only appears once it is installed.
