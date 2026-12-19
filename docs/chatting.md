---
title: Chatting
layout: default
nav_order: 4
---

# Chatting

## `/skill` and `@mention`

Two ways to override the model's judgement — useful precisely *because* the
model is small. The router picking an agent, or the model deciding a skill
applies, are exactly the calls it gets wrong.

```
/commit-message                  run a skill directly, no deciding involved
@coder why does this fail        force an agent, skipping the router
summarise @notes/plan.md         attach a workspace file
@github what changed this week   allow an MCP server's tools this turn
```

Tab completes all of it — `/` lists skills, `@` lists agents, MCP servers
and workspace files.

An invoked skill is injected whole rather than offered through `read_skill`.
The point of asking explicitly is to remove a decision; making the model call a
tool to fetch what you already handed it would put the decision straight back.
Same for attached files.

**Unrecognised mentions stay as ordinary text.** `mariz@example.com` and
`@property` in code are never eaten. A mention that looks deliberate but matches
nothing is reported as a hint rather than silently dropped, so a typo reads as a
typo.

This is also how `disable-model-invocation: true` skills are reached — kept out
of the catalogue, run only when you name them.

## Commands in chat

These are commands of the terminal chat. The desktop app's message box does
not take them: there a message Enio wrote and a plan it proposed have buttons
on their cards, and a `/word` that is not a skill is sent as ordinary text.

| | |
|---|---|
| `/good` | save the last answer as an example to imitate later |
| `/pref "be concise"` | add a standing instruction |
| `/pref` | list them |
| `/unpref 3` | remove one |
| `/think` | show the model's reasoning |
| `/send`, `/drop` | send or discard the [message Enio wrote](accounts.md) in this conversation |
| `/run`, `/discard` | print the steps of, or discard, the [plan Enio proposed](mac-control.md) in this conversation; `/run ID`, with the id it printed, runs it |
| `/stats` | what memory holds |
| `/clear` | forget this conversation (not what's on disk) |
| `/quit` | exit and fold this conversation into memory |

## Tool calls and sources

Tools that ran appear as badges above the reply. A tool called more than once
in a turn is one badge with a count — `browse ×3` — rather than three identical
badges saying nothing the first did not.

To see how a reply was made, press the steps button under it (the small tree
icon). It lists each step of that turn in order: what the model wrote, each
tool it called with what it was asked and what came back, what Enio itself
decided (which agent, for one), and how long each took. A long result is
folded until you open it, and a very long one is cut. A step that read an
app on this computer also shows the script it ran, as that script is now.
Nothing there can be
run again; it is a record. What the turn was given to read (its
instructions, what memory held) is in the inspector, `enio inspect`.

Under the answer, **Sources** lists every page the turn read, deduped:
searching and then fetching the top hit is the normal path, and citing it twice
would misstate how much was consulted. They open in your real browser.

Sources come from what the tools returned, so they are the evidence the model
saw rather than a separate account of it. A page that returned 404 is never
cited, and neither is a failed fetch: an answer that looks sourced when the
source is an error message is worse than one that cites nothing.

The answer itself carries no links, and that is deliberate. It used to: the
researcher was asked to link each claim inline to the page it came from, and
a model asked to do that will invent a page when it has none — an answer
given from memory once carried a convincing news URL that did not exist. The
footer cannot do that, because it lists what was actually read; the model
names things, and the footer links them. (If a URL does appear in an answer,
it is still turned into a link — and if nothing this turn read it, the
grounding notice under the reply says so.)

This is worth the space specifically because the model is small. It reads a
page and writes a paragraph, and in the paragraph a summary and an invention
look identical.

### Notes Enio adds about its own answer

A model often closes an answer with a line about the answer itself:
"Note: the above is derived directly from the provided sources." Enio
takes a closing paragraph like that out of the reply and keeps it under
it, behind **Enio's note on this reply**, where you can open it. Nothing
decides whether a note matters; every one is kept. The same notes stay
out of a message an automation writes from that answer, and are listed on
the message's card under **How this was written**.

### Follow-up questions

Every message is answered with the whole conversation behind it. A web
search is a separate matter: it needs words, and a follow-up often leaves
out the ones that matter. Ask "weren't there cup games yesterday?" and then
"what happened to Flamengo?", and the second question says nothing about a
cup.

So when a research question follows earlier ones, Enio completes it from
the conversation before searching. Open the search badge to see the words
that were actually used. Only words already in the conversation can be
added, and a question about something new is searched exactly as you typed
it.

It does not always catch a follow-up. If an answer is about the wrong
thing, open the search badge: the words it searched with will show
whether the question was read as a new one, and saying the subject in the
question fixes it.

### Try again

Type "try again" (or "retry", "one more time") after a reply that missed,
and Enio asks your last request again as you wrote it. A line above the
reply says which request that was. The answer that missed is not shown to
the model the second time, so it is not repeated back to you.

This happens only when the first try changed nothing. If it added an
event, wrote a note, left a message waiting or proposed a plan, "try
again" is passed on as you typed it, so nothing is done twice: say what
should be different. The same goes for "try again with…", which is a new
request, and for a request you sent with an `@mention` or a file.

"Repeat that" (or "do that again", "check it again") works the same way
after a request that only looked something up: the calendar is read
again, the page is fetched again, and you get the new answer. After a
request that did something, it is passed on as you typed it.

## Sending while Enio replies

You do not have to wait for a reply before sending the next message. A
message sent while Enio is still answering is taken at once and shown in a
short list over the message box. When the reply is done the first one in
the list is sent, then the next, in the order you sent them. Enio still
answers one message at a time, each with the whole conversation so far.

- **Take one back.** The × beside a waiting message removes it; the pencil
  puts it back in the message box to change.
- **Stop ends the reply, not only what you see of it.** Stopping tells Enio
  as well as the window: the model is cut off, including while it is still
  reading and has said nothing yet, and no further step of that reply is
  taken. The part you had read is kept as the reply. Something already
  under way when you stopped (a command, a page being fetched) finishes.
- **Stop holds the rest.** If you stop a reply, or it fails, the messages
  behind it wait: they were written for the answer you expected. **Resume**
  sends them, **Clear all** drops them. A message you send while they are
  paused goes at once, ahead of them.
- **They stay with their conversation.** Start a new chat or open another
  conversation and the waiting messages are let go. A reply still being
  written when you leave is finished and kept in the conversation it was
  asked in.

Up to ten messages wait. The list is the window's: it is not kept if the
window is closed. In the desktop window only.

## Reading a reply as it arrives

The thread follows the answer while you are at the bottom, and stops following
the moment you scroll up — so you can read back through a long reply while it is
still being written. A **Jump to latest** button appears while you are scrolled
away; sending a message always returns you to the bottom.

## Spoken replies

The speaker toggle in the composer reads every reply aloud as it arrives,
a sentence at a time, so the first sentence plays while the rest is still
being written. The speaker button under any reply reads that one on its
own. While anything is being read, the composer's speaker becomes a stop
button and Escape stops it too; stopping does not switch spoken replies
off. Pressed while a reply is still being written and read, Escape stops
the reply as well as the reading, as the Stop button does: silencing one
sentence while the next was on its way read as a key that did nothing. A
reply that is not being read aloud is left alone by Escape. The voice is built in: there is nothing to install, and its model is
fetched the first time something is read aloud. With `ENIO_TTS=off` the
buttons are still shown and nothing is read.

Speech starts as early as it can. The voice needs a finished piece of text
before it can say it, and making the sound takes roughly two fifths as long
as the sound lasts, so the first thing spoken is the reply's opening clause
rather than its whole first sentence. The silence the voice leaves at each
end of a sentence is trimmed, which leaves a short natural pause between
sentences. And the audio output is woken before the first word is ready, so
that word is not lost to an output that was still coming up.

## Voice conversation

Press **Talk** on the [avatar](avatar.md)'s window and speak: Enio
transcribes what you said, answers, reads the answer aloud, and listens
again. The control is on the face because the conversation is with the
face. The message box keeps only what belongs to a prompt: the microphone
there dictates into the box, and the arrow sends it.

The pill shows whose turn it is — *listening*, *transcribing*, *thinking*,
*speaking* — and there are two buttons. **Click the pill while it thinks or
speaks to interrupt** (the reply stops mid-sentence, kept as text); **Esc**
does the same, and so does **saying "stop"** (below). **The × beside it
ends the conversation.** Hiding the face ends it too.

While it listens, three small bars move with the sound in the room, so you
can see that you are being heard before you finish a sentence. If the
microphone is open and nothing at all is arriving, the pill says *no sound*
and tells you what to check: the input device and its mute switch, and
Microphone access for Enio in System Settings.

Without a face installed, the same control is the waveform button beside
the speaker toggle in the message box.

It never takes what it hears while it speaks for a request, on purpose. On
speakers, an open microphone would hear Enio's own voice, transcribe it,
and answer itself — so nothing said from the moment you stop talking until
the reply has finished playing is transcribed or sent. Typing a message
while the mode listens is fine — the typed reply is spoken, and listening
resumes.

### Stopping it by voice

While Enio is answering, say **"stop"** ("okay, stop", "please stop") or
its name — **"Enio"**, "Hey Enio" — and it stops: the reply is cut, as a
click on the pill or Esc cuts it, and in a conversation it listens again.
This works in a voice conversation, and for any reply read aloud while the
wake word is on. The microphone is open while Enio speaks for that one
question, did this begin with "stop", which is answered on this computer
the way the wake phrase is; nothing else said then is used, transcribed or
kept, and what you say after the word is not taken as a request. Say the
request once it is listening.

Where it stands: whether Enio hears "stop" over its own voice depends on
the echo cancelling in the window's audio, and that has not been tried on a
real speaker and microphone, only with clips. With headphones there is no
echo to cancel. If Enio cuts itself short, which would be its own voice
being taken for the word, turn **Stop by voice** off under **Settings →
Voice**; Esc and the click stop it either way.

### Wake word

With the wake word on you no longer press anything: say **"Hey Enio"**
or just **"Enio"**, and the conversation opens. Say the
request in the same breath ("Hey Enio, what time is it?") and it is
answered straight away; say the phrase alone and you hear a chime of two
rising notes. **Speak after the chime**: the microphone opens when it has
ended, so the chime is the cue, and something said before or over it loses
its start. After the answer it listens for a follow-up, and with nobody
speaking for eight seconds it goes back to waiting for the phrase.

Hearing the phrase also brings Enio's window to the front, over whatever
app you were using, so the face and the answer are where you can see them.
The keyboard goes with it: what you type next is typed into Enio until you
switch back.

**It is on while the face is shown.** Turning the [avatar](avatar.md) on
turns the wake word on with it, and hiding the face closes the microphone.
Under the face's button there is a small switch with the two ways to talk
to it: **Wake word** (the microphone stays open and Enio answers when you
say the phrase) and **Manual** (the microphone is closed until you press
**Talk**). On the small face the two are in a menu, opened by the arrow at
the end of the button. What you pick there is kept. **Settings → Voice → Wake word** is
the same choice with one difference: turned on there, the wake word also
listens with the face hidden, and the control is then in the message box.

On means the microphone is open, from the moment Enio starts, for as long
as the face is shown (or, turned on in Settings, for as long as the window
is). The control reads **Say "Hey Enio"** on the face, or **Hey Enio**
in the message box when the face is hidden, for as long as it is; pressing
it is the same as saying the phrase, and × ends a conversation and goes
back to waiting. The macOS microphone indicator stays lit the whole time.
With no face shown and nothing turned on in Settings, the microphone is
closed.

What it hears while waiting is checked on this computer for the phrase and
for nothing else. Nothing said in the room is transcribed, shown or kept,
and nothing is sent anywhere; only what follows the phrase becomes a
message. The check is not a transcript read for the name (speech
recognition has never seen the word "Enio" and writes it a different way
each time): each of the three phrases is scored against the sound itself,
and Enio wakes only when one is likely enough.

It waits with the microphone muted while you dictate into the message box
and while a meeting is being recorded. While Enio is reading anything
aloud it does not wake; it listens only for "stop" (above).

Where it stands: the threshold was set on sixteen synthetic voices (macOS's
own), not on anybody's real voice in a real room. If your "Hey Enio" is not
heard, or other words wake it, `ENIO_WAKE_FLOOR` moves the threshold (see
[Configuration](configuration.md)), and
`~/.enio/vision-venv/bin/python scripts/wake-bench.py your-clip.wav` prints
what a recording of yours scores. A name said the Portuguese way scored
lower than an English one in those tests. It needs speech recognition
installed and runs on Apple Silicon only, as dictation does.

The mode needs both halves of the voice stack — speech recognition and a
voice — and the button only exists when both do. Speech recognition is one
install with three ways in: `enio voice --install`, `enio addons add voice`,
or a click on the dimmed microphone in the message box. Dictation needs only
that half. The voice is built in and is there unless `ENIO_TTS=off`. The macOS microphone indicator stays lit for the
whole session: that is the honest signal the mode is on.

With the [avatar](avatar.md) on, the reply is also shown being spoken:
the face mouths the words as they play, looks at you while the mode
listens, and wears the mood the harness gave the reply.

## Camera

Turn the camera on and Enio sees what you are showing it, the way the
other side of a video call would: hold something up and ask "what is
this?", "what does this label say?", "how many fingers am I holding up?".
Type the question or, in a [voice conversation](#voice-conversation), say
it.

The switch is the camera button in the message box. While it is on, a
small view of yourself sits above the message box, with an × that turns
it off; macOS lights the camera's own indicator for as long as it is on.
It is off every time Enio starts, and nothing turns it on but that
button.

It is not a video stream. With each message you send, Enio takes **one
picture**, the moment you send it, and the picture is shown small on your
message so you can see what Enio was given. A model on this computer
writes down what the picture shows, that description goes to Enio's own
model beside your words, and the picture is deleted. The description is
kept with the conversation's trace; the picture is not kept anywhere, and
neither leaves the computer unless you have a
[cloud model answering](models.md#a-cloud-model-answers-the-conversation), which is then sent the
description (never the picture) like the rest of the conversation.

What Enio can make of the picture depends on what is installed:

| | What Enio sees |
|---|---|
| The vision model (`enio vision --install`, once) | A description: you, what you are holding or doing, colours, labels, and any text copied out. Turning the camera on starts the model and turning it off stops it; the view says "Starting the vision model…" for the few seconds that takes. |
| No vision model | Only text that can be read in the picture (a label, a page held up), and only when your question is plainly about what the camera shows. The view says so. |

A look takes time: on a 24 GB M4 the description took 11 to 20 seconds
before the reply began, for every message sent with the camera on. Turn
the camera off when you are done showing things.

What it does not do:

- **It does not watch.** Nothing is seen between messages, so "tell me
  when the kettle boils" is not something it can do, and a movement is
  seen only as the one moment you pressed send.
- **Only the agent that talks is shown the picture.** A request to do
  something (send a message, run a command, add an event) is carried out
  as if the camera were off, so that nothing in the picture chooses what
  an action acts on. A line under the reply says the camera was not
  looked at. Ask about what you are holding first, then ask for the
  action in words.
- **It is the computer's camera.** In the [phone app](phone.md) and in a
  browser the button is not offered.
- **It can be wrong.** A small vision model misreads small print and
  miscounts; treat what it says about a label or a number as a first
  reading.

## What the context meter means

The bar in the status bar is how full the model's *usable* window is — not its
advertised context length, but the band where it still reliably remembers what
it was told. When a conversation outgrows it, older turns are folded into a
summary and the meter drops back down.

Recent turns are kept whole, because that is where pronouns point: a summary of
"the user asked about the deploy script" cannot resolve "run it again".

See [Models](models.md) for how the size of that window is chosen.

## Start from a tile

A new chat opens on the [launcher](pipelines.md): every ability as a tile.
Picking one locks onto that ability — the right agent is pinned, the message
box takes focus, and three things it is good at appear under *Try saying*.
Type straight away, or click a suggestion; nothing sends until you send it,
and **← All abilities** goes back. Greyed tiles are abilities that need
setup, with the steps one click away.

## Files and attachments

Attach a file with the paperclip menu in the composer, by dragging it in, or by pasting an image.
An attachment made this way belongs to **one message**.

**Add to conversation…** in the same menu is the standing version: pick any
folder or file on disk and it stays readable for the whole conversation — a
chip above the composer shows it, with an × to detach. The agent addresses it
by its alias as the first path segment (attach `~/Projects/thesis` and
"summarise thesis/chapter2.md" just works), and reopening the conversation
later brings the access back with it. With a [project](projects.md) open the
same item reads **Add to project…** and the grant lands on the project
instead — standing context follows the widest scope you have open. The roots
the agent can read are always ones you granted by hand; nothing the model
does can add one.
The workspace list in that menu shows a thumbnail for anything previewable —
four screenshots are indistinguishable by name and obvious by picture. With a
[project](projects.md) open, **From project…** opens a browser over the
project's attached folders — walk in, search all of them at once, or attach a
whole folder — and picking a file that already lives in the project
references it in place rather than copying it.

**PDFs are read for real.** An attached or referenced PDF has its text layer
extracted before the model sees it, so questions are answered from the actual
document. A scanned PDF with no text layer says so honestly, and other binary
files are named as unreadable rather than decoded into garbage — garbage in
the prompt is what used to invite the model to invent the contents.

**Every reply says who answered and what it read.** The chip above a reply
— `@researcher`, `@coder` — is the agent the router picked, stated by the
harness rather than by the reply, so it stays true even when the text does
not. A reply from one of your [apps](apps.md) carries the app's name there
instead, without the `@`. The sources under a reply now include files as well as pages: a turn
that read `thesis/chapter2.md` lists it, click opens it in the viewer. Both
exist for the same reason as the MCP badge — at this model size the sentence
cannot be trusted to say where its content came from, so the frame says it.

**Specifics are checked against their sources.** On any turn that read
material — files, tool results, attachments — the hard specifics in the reply
(emails, phone numbers, URLs, figures, names) are checked against what the
turn actually saw. Anything unaccounted for surfaces as a notice under the
reply: *"Not found in this turn's sources: … These may be invented."* It
never blocks or rewrites an answer; it tells you which details to verify
before relying on them.

**Attachments are stored with the conversation they belong to**, under
`~/enio-workspace/attachments/<conversation>/`. They stay inside the workspace
because the filesystem tools are scoped there and a file outside it cannot be
read unless you granted it with **Add to conversation…** or a project; the subfolder is what keeps the workspace from becoming a drawer of
`screenshot-7.png` with nothing recording which question any of them went with.

Clicking any attachment — in the thread, or in the Files dialog — opens it.
Images get a viewer with arrow-key navigation through the rest of that
conversation's files, and a fit/actual-size toggle. Documents get a reader:
markdown rendered, CSV and TSV as a table, everything else as monospace text.
PDFs open in a window of their own, because that is where Chromium's real
viewer lives — selectable text, search and page navigation, rather than an
imitation of them.

The set the arrows walk is the set you opened from. Open a screenshot from a
conversation and you step through that conversation; open one from the
workspace list and you step through the workspace.

The **Files** button in the status bar has two tabs. **Browse** is a tree of
every file Enio can reach — the open project's folders, conversation
attachments, and the workspace — with search across all of it; click a file
and it opens in the canvas, where you can read it, edit it, and save (⌘S)
straight back to disk. With a project open the root is grouped: the project's
folders and the files the agent has generated for it come first, under the
project's name, and the shared workspace sits below as its own section. The
list is re-read each time you open the tab, so a file the agent wrote a
moment ago is there. **New file** creates an empty
text file in the folder you are standing in — a subpath like `src/new.ts`
makes the folders on the way — and opens it in the canvas to write.

**Storage** is where storage is managed. It shows
what this conversation attached, what every other conversation attached —
grouped under the question it was asked with, which is the only grouping that
answers "do I still need this" — and the workspace files that belong to no
conversation. Per file:

| | |
|---|---|
| **+** | attach it to the message you are writing, again |
| **Download** | save a copy wherever you like, through the system panel |
| **Reveal** | show it in Finder |
| **Delete** | remove it — the only one of the four that is not reversible |

A whole conversation's attachments can be removed in one go, and **discarding a
conversation removes its files with it**. Keeping them would leave bytes on disk
that nothing can name any more.

Files from a conversation you already discarded are still listed, marked
*discarded conversation*. Hiding them would mean a storage screen that omits
some of what is stored, and this is now the only place they can be found.

## The canvas

When the agent writes a document — *"build me a resume"* ends in `resume.md`
— the file opens in a panel beside the conversation, not just a sentence in
the reply. It stays pinned until you close it, save a copy somewhere, or
discard it.

The split is adjustable by dragging the divider, and the header's expand
button takes the canvas **fullscreen** — the whole window for writing, one
click to bring the conversation back. [Notes](notes.md) open fullscreen by
default, since opening one is choosing to write.

**It is a real file in a real folder.** A document the agent just wrote is in a dated
folder under `assets/` in your workspace (`~/enio-workspace`), with or without a
project open (see [Assets](assets.md)). The panel's header shows the path,
and clicking it reveals the file in Finder. Everything else follows
from that: the canvas, the agent, and any editor you open the file in are
all reading and writing the same bytes on disk.

**Edit it anywhere.** Type directly in the panel and press Save (or
⌘S); markdown
gets a Preview toggle. Or hand it to a real editor: **Open in app** launches
the system's default editor for that file type, and Finder's full *Open
With* menu is one Reveal away. Edits made outside show up in the panel
within a couple of seconds.

**Or iterate in chat.** With the canvas pinned, your next message carries
one visible word — `@canvas` — which Enio resolves to the pinned file and
to the agent that can edit it. Ask for the change in plain words; the file
is rewritten and the panel reloads. If you had unsaved edits, it asks
before replacing them. Mentioning an agent explicitly wins: `@researcher
what does @canvas claim?` asks about the document instead of rewriting it.

**Leaving.** *Save a copy…* opens the native save dialog (unsaved edits are
saved first, so the copy matches what you see). *Discard* moves the file to
the macOS Trash — Put Back restores it to its folder. *Close* just unpins;
the file stays where it is.

The canvas auto-opens only for documents (`.md`, `.txt`) the agent writes —
code files during project work don't pop panels. Any other text file, or an
image, opens in it by hand: the pencil button in the file viewer.

## Conversations

Every message is logged, so restarting the app restores the thread you were in.
A line reading **earlier conversation · 2h ago** marks where restored history
ends and the present begins — without it, a resumed transcript is
indistinguishable from a live reply.

The history icon in the status bar lists past conversations. Discarding one asks
what should happen to the facts learned from it: **Keep** pins them so they
survive without their transcript, **Forget** deletes them with it. There is no
silent default, because a fact whose transcript is gone cannot be rebuilt by a
reindex.

**Clearing out several at once.** Hovering a row turns its icon into a
checkbox; tick as many as you like and a bar appears with *Select all*,
*Clear* and *Delete*. The bar says how many of them taught Enio something, and
confirming lists **every** conversation by name — selection survives searching
and filtering, so the list in the confirmation is the only place you can be
certain what is about to go. Rows that hold knowledge are marked there with
their fact count, and the same Keep-or-Forget bargain applies to the whole
batch. If one delete fails the others still go, and the dialog says which did
not and why rather than leaving the list disagreeing with what is on disk.
