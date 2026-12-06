---
title: Notes
layout: default
nav_order: 10
---

# Notes

A note-taking surface where the AI helps in place: highlight a passage and
tighten it, expand it, rewrite it to an instruction, continue from the
cursor, or open a comment thread on it and discuss. Notes is the first part
of Enio that behaves like an app rather than a chat — the interface does
the asking, so what reaches the model is a small, bounded request it
answers reliably.

Open Notes from the notebook icon in the status bar. **New note** creates one
and opens it in the canvas immediately with its placeholder title selected —
type to name it. **The first line is the note's name**: the list, the
canvas header, everything follows the `#` heading, so renaming a note is
editing its first line. There is no naming dialog, because the page is
where the name belongs. (The filename underneath never changes — it is a
stable internal id, which is what keeps comment anchors and exports
simple.)

## Asking for a note in chat

"Write a note with my grocery list: milk, eggs, bread" could mean a note
here or a note in the Notes app on your Mac, and the words do not say which.
So Enio asks, once: **Where should this note go?** with two buttons, **Enio's
notes** and **The Notes app**. Typing "Enio" or "the app" answers it too.

- **Enio's notes** — the note is written straight away and listed in Notes;
  in the app it also opens beside the chat. When you give what it says ("…:
  milk, eggs, bread") it holds that and nothing else: if what was written for
  it adds a time, an amount or details you never said, it is written again,
  and failing that your own words are kept as the note and the reply says so.
  When you ask Enio to come up with it ("a packing list for a weekend at the
  beach"), what it writes is what you get.
- **The Notes app** — Enio proposes the steps on your Mac as a plan, for you
  to approve ([Controlling your computer](mac-control.md)). Nothing runs until you do.

Say where in the first place and nothing is asked: "write a note **in Enio**
with…", "make a new note **in the Notes app**…". With desktop control off
there is only one place a note can go, so it goes into Enio's notes without
the question. A note you already saved a script for is offered as that script.

The question is asked only of a message that opens by asking for a note
("write a note…", "can you jot down a note…", "note: …"). A note that is
really something else goes where it always did: "send Ana a note" is a
message, "note that I prefer short answers" is something to remember, "add a
note in the README" is a file, "a note with what's on my calendar tomorrow"
needs the calendar read first. English phrasings only for now.

With a note open beside the chat, what you type changes that note, as
before. Asking for another note is the exception: it is a new note.

## Where notes live

Notes are markdown files in a managed `.notes/` folder inside your
workspace. Managed means Enio's own surfaces are the only things that
write there: the canvas saves, chat edits a pinned note when you ask, and
the selection verbs splice in what you accept. The folder is deliberately
kept out of file listings and @-mentions, and the canvas never offers
"Open with…" or "Show in Finder" for a note — handing a note to an
external editor is exactly what the convention prevents, because it is
what keeps comment anchors trustworthy.

To take a note elsewhere, use **Save a copy** — the export is yours, the
original stays managed. Discard moves the note (and its comments) to the
macOS Trash, where Put Back restores both.

**Back up `.notes/`.** It is real writing in a hidden folder — include it
when you back up your workspace. (A project's *notes field* is a different
thing: that is project configuration, not this collection.)

## The selection verbs

Select text in the canvas editor and the verb row activates:

- **Tighten** — the same thing in fewer words.
- **Expand** — more detail, built only from what is already there.
- **Rewrite…** — your instruction, applied to the selection and nothing else.
- **Continue** — writes what naturally follows the cursor.

Every verb shows a **preview** — the selection next to its replacement —
and nothing changes until you press Accept. A small local model's rewrite
varies; a bad one should cost a glance, never a keystroke. Accept keeps a
one-step Undo. The verbs work on any text file in the canvas, not only
notes.

## Discussing a passage

**Discuss** opens a comment thread anchored to the selected text, with an
optional opening question — the AI answers in the thread, grounded in the
passage and its surroundings. Threads live under the editor; clicking a
thread's quote selects that passage in the note.

Anchors follow the text: edit around a quoted passage and the thread stays
attached (a `≈` marks an approximate match after heavy reflow). Delete the
passage and the thread shows *passage removed* — it is kept, and restoring
the text re-attaches it. Comments are stored beside the note inside
`.notes/` and travel with your workspace backup.

## Chat still works

A pinned note is still the canvas: *"make the intro shorter"* in the
conversation edits it through the agent, exactly like any other document.
The verbs are for the edits where naming the text beats describing it.
