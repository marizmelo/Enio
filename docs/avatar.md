---
title: Avatar
layout: default
nav_order: 23
---

# Avatar

A face for Enio in the app: it speaks the replies the voice already
speaks, looks at you while you talk, glances down while it works, and
wears a mood the harness picked — never one the model claimed. It is a
photograph bent live, or a 3D head; a new install has the first, a face
called Enio, with nothing to set up.

<img src="assets/screens/avatar.png" style="border: 1px solid #e7e7e4; border-radius: 8px" alt="The Enio window with the avatar open as a side panel: the conversation on the left, and on the right the face called Enio, a photograph on a blue background.">

*The face called Enio in the side panel, beside the conversation.*

It adds no new mechanics. The voice loop, the sentence-by-sentence speech
and the turn stream are what they were; the face is one more thing reading
them. Everything it shows comes from events the window already receives.

## Turning it on

Click the face button in the status bar, or ask in chat — "open avatar",
"show your face". It appears as a thumbnail over the thread; hover it to
expand it into a side panel, shrink it back, or hide it. Off by default,
for the same reason replies are not read aloud until you ask: a face that
appears unasked is startling. The window remembers your choice.

**Which face you get.** The first time you turn it on, the face is
**Enio**, the [photo face](#a-face-from-a-photo) that comes with Enio.
That is only what is worn while nobody has picked: choose another in the
**Faces** menu and that is the face from then on, the 3D head included. A
computer that already has a 3D head set up keeps showing the 3D head.

Turning the face on turns **Read replies aloud** on with it, so the face
speaks in the [built-in voice](chatting.md#spoken-replies); mute the speaker and the face still reacts, silently. While
anything is being read — a reply, or a message you asked for with the
speaker button under it — the speaker in the composer becomes a stop
button, and Escape stops it too.

## Talking with it

**Talk**, at the bottom of the face's window, starts a spoken conversation:
you speak, Enio answers aloud, and it listens again. The pill that replaces
the button shows whose turn it is, interrupts when you click it mid-reply,
and has an × beside it to end the conversation. See
[Voice conversation](chatting.md#voice-conversation) for how the turn-taking
works. Hiding the face ends the conversation, so the microphone is never
left open behind a window with no way to close it.

## Installing a face

This is about the 3D head. Enio comes with a photo face and needs nothing
installed to show one; the 3D head is a file of tens of megabytes that
does not ship in the app, downloaded once into `~/.enio/avatar/`. Once
one is set up, pick **3D head** in the **Faces** menu.

- **The default head** — `enio addons add avatar`, or the *Set up* button in
  the empty thumbnail. A 21 MB download: a male head built from MakeHuman's
  CC0 assets with Blender and the MPFB extension, by a script in this repo
  (see below), so it is yours to use and redistribute.
- **Bring your own** — any GLB that meets the requirements below:

  ```bash
  enio avatar use ~/Downloads/me.glb
  ```

  [Avaturn](https://avaturn.me) makes one from a photo (free for
  non-commercial use; export a *Type 2* avatar as GLB). Then, if it is a
  female body form, `enio avatar body F` so the idle poses fit.
- **A file somewhere else** — `ENIO_AVATAR=/path/to/face.glb` in the
  environment points the agent at it without copying.

`enio avatar` shows what is installed; `enio avatar remove` drops the file
you brought and falls back to the default.

### What the file needs

The face is driven by the open-source
[TalkingHead](https://github.com/met4citizen/TalkingHead) library, which
expects:

- a Mixamo-compatible rig whose root object is named `Armature`, with
  `LeftEye` and `RightEye` bones;
- the 52 ARKit face blend shapes and the 15 Oculus viseme shapes
  (`viseme_sil`, `viseme_PP`, … `viseme_U`);
- plain geometry — no Draco or meshopt compression.

### Building a CC0 face yourself

The default head comes out of one command, given Blender 4.2 or later with
the MPFB extension installed:

```bash
/Applications/Blender.app/Contents/MacOS/Blender -b -P scripts/avatar/build-enio-head.py -- ~/enio-head.glb
```

The script fetches TalkingHead's rig, weights and target files and the four
MakeHuman asset packs it needs (about 330 MB, once), builds the human,
rigs it, dresses it, bakes the Meta visemes and ARKit face units into every
part, fixes the materials the glTF exporter would otherwise make
transparent, re-orients the spine so the library's standing pose lands as
a near-zero change, and writes the GLB. Body shape, skin, hair and outfit
are variables at the top of the script; `HEAD_GENDER=0` builds a woman.
Three knobs tune the eyes for the library's idle gaze, which sits a little
below the camera: HEAD_EYE_OPEN makes the resting opening taller than
MakeHuman's default (0.6), HEAD_LID_FOLLOW is how much of the eyelid motion
the look-down and look-up shapes keep (0.3 — the library adds its own
lid-follow on top), and HEAD_BLINK_LOWER is how far the lower lid joins a
blink (0.3).
TalkingHead's own
[MPFB guide](https://github.com/met4citizen/TalkingHead/blob/main/blender/MPFB/MPFB.md)
documents the same steps by hand.

## What drives the face

| You see | Because |
|---|---|
| Eyes on you | a turn started, or your words landed |
| A glance up | the model is thinking (once per stretch, not per token) |
| A look down | a tool is running; a failed call brings the eyes back up |
| Brows up, eye contact | voice mode is listening, and the microphone hears you |
| The mouth moving | a sentence is being spoken |
| A reset to neutral | the harness withdrew the reply and is correcting it |
| Eyes closing | nobody has touched the window — no pointer, key, turn or speech — for fifteen minutes |

The **mood** is one of four labels — neutral, happy, sorry, unsure — chosen
by the harness per reply:

1. a failed tool call the reply owns up to is *sorry*;
2. a reply the abstention grammar recognises ("I don't have anything on
   that") is *unsure*;
3. otherwise the nearest authored example decides, when its margin over the
   runner-up clears `ENIO_MOOD_MARGIN` (0.03, the knee of
   `scripts/mood-bench.mjs`); below it the face stays neutral.

The label travels with the reply, is recorded as a `mood` step in the trace
and comes back when you reopen a conversation. The model is never asked how
it feels; asking would cost tokens on every turn and would be the
self-judgement a small model gets wrong.

## Speech timing

The voice hands back audio and nothing else, so the mouth is shaped from
each sentence's words shared across the clip's length. Sentence-sized
clips keep the error small. When the speech route can also return
per-phoneme timing, the face will use it; `capabilities.voice.timings`
says whether it can.

## A face from a photo

The 3D head is one kind of face. The other is a photograph: a portrait
that is bent, live, by the same events that drive the 3D head. It blinks,
breathes, looks about, mouths the words, and wears the same moods. You
pick which one Enio wears, and can go back at any time.

**Choosing.** Hover the face and open **Faces** (the person icon). The
menu lists **3D head**, every photo face you have saved, and **Enio**, the
face that comes with Enio, with a tick on the one showing. Picking one
changes it at once.

**Zooming.** With a photo face in the side panel, scroll up over it to
bring the head nearer and down to move it away: a mouse wheel, or two
fingers on a trackpad. It stops at a head about a seventh of the panel's
shorter side one way and a little bigger than that side the other, and
never at less than half or more than three times the size
the face was saved at, so no face can be scrolled down to a speck or up to
a cheek. Every face opens a little nearer than the size it was saved at,
by the same amount for all of them: the face called Enio and a face you
made at the builder's own **Head size** are the same size in the panel.
Once a face is anything but that, a **Reset zoom**
button appears with the others when you hover the face; its tip says how
far in you are. The zoom is this window's, remembered for each face, and
it is not part of the face: the builder's **Head size** is. The thumbnail
is not zoomed by it and keeps the size the face asks for (**Compact
zoom**, below), and the 3D head has no zoom.

**The face called Enio.** One photo face is not yours: it comes with Enio
and is the same on every computer. It is picked and opened in the builder
like any other, and nothing about it is ever changed: not its picture, not
how it is shown, and it is never deleted. What you change with it open is
kept only as a face of your own: give it another name and press **Save as
new face**. Its portrait cannot be replaced, and **Prompt…** is off while
it is open: for a face from another picture, pick **New face** in the
builder's list. No face of yours can be called Enio, new or renamed. (You can
still zoom it in the panel, above: that is this window's, not the face's.)

**Making one.** **Faces → Face builder…** opens the builder in a window of
its own. Choose a portrait, give the face a name, and press **Save and use
in Enio**. A face cannot be saved without both, and the builder says which
is missing. The builder shows the face moving exactly as Enio will draw it,
and its **Speak** box says a line in Enio's own voice, with the lips timed
as they are in Enio. Without the voice add-on it offers the computer's
voices instead, which try the mouth and are not what Enio sounds like.

![The face builder: Enio's face on a blue stage at the left; at the right the Try it tab, with sliders for eyes closed, mouth open, smile, brows, where the eyes look, turn, nod and tilt, and the face's name with Save as new face under them.](images/face-builder.png)

**Saving again.** Open a face you made in the builder, change anything
about it (the portrait, a point, a setting under **In Enio**, its name) and
press **Save**: the face itself is saved, and if it is the one Enio wears,
Enio shows it at once with the builder still open. A face that was saved
from somewhere else since you opened it is not written over; the builder
says so. To keep a face as it was and save your changes beside it, give
them another name and press **Save as new face**. A name is one face: a
save under a name another face already has is refused, capitals and
spacing aside, and the builder says so under the name before you press.
Faces saved under one name before this are kept, and the lists say when
each of those was saved. The builder's list and the **Faces** menu show
the newest first; pick any face in either to put it on, or open it in the
builder and press **Use in Enio**. Nothing is removed until you open a
face in the builder and press **Delete…**, which asks first and says
which one goes. After a delete the builder shows the face called Enio, and
if the face deleted was the one Enio wore, Enio wears that one.

**Changing how a face is shown.** The **In Enio** tab holds how a face is
shown and not what it is: the head's size, the zoom of the small avatar,
the edge fade, what it does left alone, how long its eyes stay on you,
whether they follow the pointer, the teeth and how far the lips move.
Change any of those on a face of your own and press **Save**.
There is room for 100; past that, delete one to save another. The builder
opens on the face Enio is wearing.

**One portrait is the face.** The blink, the mouth and the teeth are drawn
from it, and nothing else is needed. The best portrait is straight on,
looking at the camera, at rest with the mouth closed, the whole head in the
frame, on a plain background. The eyes follow where the photograph looks: a
portrait that glances aside gives a face that never quite meets your eye.

**Advanced: more pictures of the same face.** Under the portrait, shut
until you open it, and optional. A closed mouth has no teeth to show and
open eyes have no eyelids, so the builder paints those; an extra picture
lends the real part it shows instead: its teeth when the mouth opens that
way, its lids when the eyes close. Add several at once, named for what they
show, or one at a time beside its kind:

| File name | What it shows |
|---|---|
| `mouth-ah` | Mouth open, as in "ah" |
| `mouth-ee` | Teeth together, lips apart, as in "ee" |
| `mouth-oo` | Lips rounded, as in "oo" |
| `mouth-mm` | Lips pressed together |
| `mouth-ff` | Lower lip under the upper teeth |
| `smile`, `smile-teeth` | A smile, mouth closed and teeth showing |
| `eyes-closed`, `eyes-half` | Eyes shut, and half shut |
| `brows-up`, `brows-down` | Brows raised, and drawn together |

Take them in one sitting: the same camera position, light, hair and
background, changing only the part named. `mouth-ah` and `mouth-ee` matter
most, then `eyes-closed`. A picture whose head is turned or tilted
differently from the portrait is left out, and the builder says so beside
it; the rest of the face is unaffected.

**With no photograph.** An image model can make the portrait, and what it
has to be told is exact: straight on, at rest, mouth closed, eyes open, the
whole head in the frame, a flat background. **Prompt…**, under the
portrait, writes that for you. Say what the face looks like in a few words
(gender, age, ethnicity, skin, hair, eyes, features, clothing, background,
style; leave blank whatever you do not care about) and it gives the prompt
for the portrait with a **Copy** button, and a list of what to leave out,
for a tool that has a box for that. Use it in any image tool and choose the
picture it makes as the portrait.

The same dialog has **Advanced: the other pictures**, shut until you open
it: one prompt for each picture in the table above, each with **Copy**, and
**Copy all**. They are written as edits of the portrait ("this same
picture, with only the mouth changed"), so give the portrait back to the
image tool with each.

If a key is saved under **Connections → AI Models → Cloud** for OpenAI, Google
or Grok, each prompt also has a **Generate** button, and the picture that
comes back lands in its place like one you picked. Claude's API makes no
pictures, so its key adds nothing here. What to know before pressing:

- Each press is one request to the provider you chose, billed to your key.
  There is no button that makes the whole set: twelve pictures are twelve
  presses, one at a time, and **Stop** ends the one under way.
- It sends the prompt you see. For every picture but the portrait it also
  sends the portrait, at up to 1024 pixels, because that is the picture
  being changed. If your portrait is a photograph of you, that photograph
  goes to the provider.
- The model asked is shown beside the provider and can be changed; what
  you type is kept for next time.
- Nothing is saved until you save the face. Look at each picture first:
  one whose head moved is left out of the face, as any picture is, and a
  provider may decline to edit a photograph of a real person.

The request forms are written from each provider's reference. None has
been run against a real provider yet, and no image model has been tried
with these prompts.

**When a point is in the wrong place.** The builder finds the face in
each picture by itself: 478 points, placed afresh on every picture you
add. Now and then one lands badly, such as a lip corner in a shadow or an
eyelid under a fringe, and the face moves oddly there. Press the target
beside a picture to see its points over it, and drag any of them to where
it belongs.

- The points near the one you drag come along, so one pull moves a whole
  lip or lid. **Pull** sets how far that reaches, down to one point alone.
- **Eyes**, **Brows**, **Mouth**, **Nose** and **Outline** show one part
  close up and leave the rest alone.
- The arrow keys move the chosen point a pixel at a time, and `[` and `]`
  choose the one before or after it.
- **Undo** steps back, and **Find again** puts every point back where the
  builder finds it.
- The face beside the picture moves with your points as you go. If a point
  is taken past its neighbours the builder says the face folds there.

What you moved is saved with the face.

**How it behaves** is kept with the face:

- **While idle** — *Looking around* (the default), *Attentive*, *Bored*
  (heavy lids, slow), or *Still* (it blinks and breathes and nothing else).
- **Eyes on you** — while Enio talks or listens it looks straight at you,
  and keeps looking for this many seconds after the last word (10 unless
  you change it) before its eyes wander again.
- **Eyes follow the pointer** — with the pointer over the face, its eyes
  follow it. On unless you turn it off, under **In Enio** or **Try it**.
- **Compact zoom** — how many times bigger the head is drawn when the
  avatar is in its small size than in the panel. It starts at 1.50, half
  as big again, so the face fills the thumbnail and not the air round it;
  1.00 is the same framing in both. **Show as compact** draws the
  builder's face that way while you set it, and is for that page only.
- **Teeth up / down** — where the teeth sit behind the lips. They are
  placed from the lips' edges by one rule, and on some faces that shows
  too much of them or too little. To the right the top teeth go up and
  the bottom teeth go down by the same amount; to the left they come
  together. It is under **In Enio** and again under **Try it**, *By
  hand*, beside the control that opens the mouth.
- **Lip movement** — how far the lips move for each sound. The
  shapes are one size for every face, and on some portraits that pulls the
  lips thin or wide where at rest they are the photograph's own. Turn it
  down until talking looks like the same mouth; lips still close fully on
  b, m and p.

**Setting the builder up.** It is not an add-on yet. `npm run face-builder`
in the Enio folder builds its page, and the model that finds a face in a
picture (MediaPipe's `face_landmarker.task`, about 4 MB) goes in
`~/.enio/avatar/models/`. Until both are there the menu says which is
missing. The model runs in the builder only, on this computer; a saved
face needs neither to be shown.

**Where it is kept.** `~/.enio/avatar/faces/<id>/`: the pictures, and
`face.json` with where the face is in each. Pictures are drawn afresh
before they are stored, so what a camera wrote into the file (where, when,
on what) is not kept, and the agent refuses a picture that carries any.
Deleting a face in the builder deletes its pictures.

## Privacy

The model file is a local file served to the window over the authed
loopback route, like every other request. The face reads events already in
the window. Nothing leaves the machine.

A photo face is photographs of a person, kept unencrypted under
`~/.enio/avatar/faces/` and served over the same authed route. The face
called Enio is the exception: its picture is part of Enio and is in
`examples/faces/`. The builder
finds the face on this computer, and its window can reach Enio's `/avatar`
paths and nothing else.

One thing can leave, and only when you press it: **Generate** in the
builder's **Prompt…** sends the prompt shown, and for every picture but
the portrait the portrait itself, to the image provider you picked, with
the key you saved for it. Nothing else does: no tool, automation or
schedule can start it, and it never happens because a key is saved.

## Limitations

- Lip-sync is approximate (see above) and the shape rules are English.
- A photo face is a photograph bent, not a head: it turns a few degrees
  and no further, it has no shoulders (so no shrug), and with one portrait
  alone the teeth are painted and the closed eyes are a guess.
- The face lives inside the chat window. A floating always-on-top
  companion window is a later step.
