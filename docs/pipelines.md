---
title: Launcher and automations
layout: default
nav_order: 6
---

# Launcher and automations

Two ways to make a small model more accurate by narrowing *before* the model
runs: pick the ability yourself, and chain abilities into a flow the harness
executes.

## The launcher

A new chat opens on a grid of tiles — every ability Enio has, named the way
you think of them. Picking a tile does two things a typed message cannot:

- **It removes the routing guess.** A tile pins the agent through the same
  `@mention` grammar you could type by hand; the classifier never runs.
- **It states the expectation.** "Create document" means a markdown file gets
  saved; "Email" asked to send something means a message written for you to
  send, never one Enio sends itself.

Picking a tile **locks onto that ability**: the grid gives way to that one
ability and three things it is good at, under *Try saying*. The message box
takes focus with the agent already pinned, so you can simply start typing —
or click a suggestion, which fills the rest of the sentence for you. Either
way **nothing sends until you send it**. **← All abilities** goes back to the
grid and unpins.

Unconfigured abilities stay visible, greyed, with the setup path one click
away (an environment variable, `enio login`, an MCP server). The model is
only ever shown tools that work — a dead-end tool burns its attention — but a
*person* is shown what could work, because a person can act on "Click Enable
desktop control below (or set `ENIO_DESKTOP=1`)" where a model can only fail. Tiles marked *soon* (images,
video) are honest signposts, not features.

## Automations

"Build an automation" — on the launcher, or the workflow button in the status bar
once a conversation is underway — opens a canvas where abilities chain into
one flow:
describe what you want — *"research a topic and write a document about it"* —
and a draft graph appears, ready to edit. Add steps from the list on the
left, rewire the connections, click a step to edit its guidance, then run.

The list holds every kind of step, grouped by what it is for: **Think**,
**Find**, **Make**, **Mail and calendar**, **This computer**, **Remember**,
**Your apps**. A step that cannot be added yet is still listed, dimmed, with
a word for why: **set up** (hover for what it needs) or **soon**.

### Two kinds: an app's, and Enio's

The list of saved automations is in two parts, and which part an automation
is in decides what it can reach.

**App automations** each belong to one of [your apps](apps.md): the one made
when an app that does something is added. An app automation acts in that app
and the data shared with it, and nowhere else. It holds a plain instruction
(**Summarize**, on Enio's own model only) and the steps under **Your apps** that are in an app (below),
each always in the app that owns it. **Run an app** is not one of them.
Every other step is listed dimmed with the word **enio**,
and a save that holds one is refused. A plain instruction there is also not
given what reaches past the app: it cannot start another automation, look
up the weather, or read what Enio remembers about you.

**Enio automations** are the ones you make here. One acts across everything
Enio can do, and in any of your apps: every step in the list can be added,
and a step under **Your apps** has an **App** menu with each app that keeps
something. Left on *Not set*, the step is in the app its own words name
("…in Contacts"), the way a message is. When the words do not settle it, the
step fails and asks you to pick.

**Your apps** holds seven steps. Six are in an app, and you pick the one
that does what you want:

| Step | What it does | Who does it |
|---|---|---|
| **Show a view** | Writes out one of the app's views as it is when the step runs: pick the app and the view from the step's menus. It takes no words. | Enio itself; no model is asked |
| **Find rows** | Looks in the app for what the step describes and says what is there. It never adds or changes anything, whatever the step says. | The app's agent |
| **Add a row** | Adds one row from what the step says. If a row with that name is already there it is left as it is, and the step says so. | The app's agent fills in the row; Enio saves it |
| **Change a row** | Changes the one row the step names, and only what the step says. | The app's agent fills in the change; Enio saves it |
| **Delete a row** | Deletes the one row whose whole name the step writes out ("Delete Tom Reed"). | Enio itself; no model is asked |
| **Use an app** | Any of the middle three, read from how the step is worded. It is the step Enio drafts with when you describe an automation. | As above |

The seventh, **Run an app**, runs what an app does by itself: pick an app
that does something, and its own steps run here in order, each with the
reach it has in the app. The step hands on what the app's last step said.
Nothing from the steps before flows into the app's steps, and the run is
not added to the list on the app's page. If one of the app's steps fails,
this step fails with the app's name and the reason.

**Delete a row** is held to more than a delete in the app is, because nobody
is looking. The name has to be written out in full in the step itself: a
name that only came from the step before does not count, two names delete
nothing, and neither does a name two rows share. A row that other rows
point at (a person with conversations logged against them) is not deleted:
do that in the app, where you can see them. A delete has **Undo** under the
step's output, like a row a step added.

**Use an app** does one of two things, and which is read from how the step
is worded. What follows holds for **Find rows**, **Add a row** and **Change
a row** too, each for its half. It reaches what a message typed in that app reaches, which
includes an app it shares data with (Follow-ups reads Contacts). The step
appears once an app that keeps something is added.

*Asked something* ("Who is due a follow-up this week?", "List the plants
that need water"), it looks: it opens one of the app's views or finds the
rows that match, and its reply is what it found, for you or for the next
step. A step that opens "Make a list of…" is asked something too.

*Told something* ("Add Bruno Dias, bruno@example.com", "Log a call with Ana
Costa today about the renewal", "Change Tom Reyes's company to Northwind"),
it adds or changes **one row**. In a conversation Enio fills in a form and
you save it. A run has nobody to show a form to, so Enio saves it, and
holds the row to more than it holds a form you would read:

- The row holds only what the step says, and what the step before it
  handed on. A value that is in neither is left out.
- A choice from a list has to be said in the step's words. On a form
  you would see "talked" read as *Call* and correct it; here nobody would,
  so say "a call".
- Everything the row needs has to be in the step. A row that is missing
  something it needs is not written.
- A person or other row the step points at has to be named so that one row
  fits. With two Anas, or a name nobody has, the step fails and says which;
  it does not pick.
- One step writes one row. For two rows, use two steps.

A step that could not write its row **fails**, with "Nothing was written."
and the reason, and what comes after it does not run. A row that is already
there, or already says what the step says, is a finished step: an
automation that adds the same person every morning does not fail every
morning after the first.

The step's output is Enio's account of the row as it was saved (each field,
or each change as old → new), not a summary by the model. Click the step
after a run and **Undo** is under that output: it takes the row back, as
Undo on a row you saved yourself does, for as long as nothing else in the
app has changed since.

The design rule that makes this work at this model size: **the model never
owns the graph.** Composing is classification into the closed list of
abilities — a step it invents is refused, not improvised around — and what it
produces is a draft on an editable canvas, never something that executes.
When you press run, the *harness* walks the graph in order; each step runs as
one ordinary narrow turn with its agent pinned, and what a step produces
(a document, a screenshot, a draft) flows to the next one.

A step's prompt is **guidance, not a script**: inside a step the agent keeps
its normal tools and judgement, exactly as in chat. Which also means every
safety gate applies unchanged — a step that writes an email does not send it:
it waits for you, under the run's outcome when you ran it from a conversation
and in the [outbox](accounts.md) (`enio outbox`) otherwise, unless you set
that step to send (next paragraph). An automation can never reach a tool chat
could not.

**What becomes of a mail step's message is a setting on the step.** Pick an
Email or Send email step and choose under **When the message is written**:

- **Wait for my Send** — as above, and what every step does until you change
  it.
- **Tell me when it is ready** — the message waits, and when the automation
  runs on its schedule a notification says one is waiting. Open the
  automation and its last run to read and send it.
- **Send without asking** — the run sends the message it wrote, a scheduled
  run included, with nobody reading it first. Only to an address written in
  that step's own box ("send to ana@example.net"): a message addressed to
  anybody else waits for your Send, and so does one written while
  [sending](accounts.md) is off, with the reason shown under the step and in
  a notification after a scheduled run. One message per step. The step on the
  canvas says "Sends without asking", the run says under the step that it was
  sent with no press, and the message's card keeps that under "How this was
  written".

Use the last for a message to yourself, such as a morning briefing. The words
that go are the ones Enio's model wrote that morning; put a step you trust in
front of it.

A *Control my computer* step can read (today's calendar, your reminders, what
is on screen) and can run a script you saved and marked safe. A plan it writes
on the spot needs your approval, and a run has nowhere to ask for it: that
step **fails and says so**, and the plan is discarded. To have an automation
do something in an app on this computer, use the step made for it,
[**Use a computer app**](#a-step-in-an-app-on-this-computer): its scripts are
written and tried in the editor, before any run.

**A step is finished when it did its work, not when it stopped talking.** A
calendar step asked to add something has to add it; a mail step asked for a
message has to write one; a search step has to search. A step that ends on a
question, an offer or a description of what it would do is run once more, told
that nobody is there to answer. If it still has not done it, the step fails
and quotes what it said. Inside a run a step is told not to ask first: the
step is your go-ahead, so say in it what you want added or written. Three more
things hold in a step:

- A Code step that only asks to be told something ("run the tests and explain
  any failure") cannot change files. One that asks for a change can.
- A message is written only to an address the step gives, one a step before it
  found, or one read from the mailbox. An address nobody gave is not guessed.
- An event or a todo for "Friday" or "tomorrow" is checked against the
  calendar before it is added, and refused if the date is another day.

Connections are typed: a step that produces a document can feed one that
accepts documents, and a connection that makes no sense is refused when you
draw it — so a chain that would fail at step three is impossible to build,
rather than discovered at step three.

If a step fails, everything downstream of it is skipped and the partial
results are kept; running again is a fresh run.

**Change it by describing the change.** Above the canvas is a box: "add a
step that gives me the three main points", "make the document step write it
in Portuguese", "remove the summarising step". Press **See the change** and
nothing changes yet — you get the steps side by side, each one marked
**kept**, **changed**, **added** or **removed**, and a changed step shown as
it is now above what it would become. **Approve changes** puts it on the
canvas (it runs nothing); **Discard** leaves the canvas as it was; and after
approving, **Revert last change** takes it back. A step your request did not
mention cannot change: Enio lists edits to the steps you have and the editor
applies them, it does not rewrite the automation. A new step is connected
only where it fits — to a step that produces what it takes — and when it fits
nowhere the row says so, for you to connect by hand. Whose account a step
uses is still set on the step, from its Account menu, never by asking.

**Run first, save after.** A canvas runs without a name — press Run and watch
it work. Save unlocks once a run has executed, because an automation earns its
place by working, not by being written down: the run you just watched comes
along with the save, so the automation arrives already trusted (see below).
After the first save the button reads Update, and the name — any text you
like — can be changed in place. Saving the same name again updates that
automation rather than creating a copy.

**Stop.** A running automation can be stopped at any time. The step in flight
is abandoned mid-stream, nothing after it starts, and the run is recorded as
cancelled — a stopped run never counts as the automation having worked.

**What a run did.** Press Run and a panel opens under the canvas. It lists
the steps in the order they run, each with which agent ran it, how long it
took and everything it said, as it arrives. Under a step is what the step
made: the files it wrote, by path; a row it wrote in one of your apps, with
its **Undo**; and a message it wrote, as the card you send it from. The
panel's first line says how the run went ("Ran: 2 of 2 steps finished",
"Did not finish: 1 of 2 steps finished", "Stopped by you"), and a step
that did not run says why. Click a step in the panel to select it on the
canvas. The line's arrow shuts the panel and opens it again. A web address
in what a step said opens in your browser when you click it.

**A mail step that only says where.** When an Email or Send email step
says only where to send ("send to ana@example.net", "email this to …",
or the address alone), the message is what the step before it said, word
for word, links included, and no model is asked: it goes to the address
written on the step, under the step's **Subject**. Enio's own notes
about that step (a link it left out, say) stay out of the message and are
kept on its card under "How this was written". Say anything about
what to write ("send ana@example.net a one-line summary") and Enio writes
the body as before. To reshape what goes out, put a Summarize step in
between: the mail step then carries that.

**A subject for the message.** An Email or Send email step has a
**Subject** box. What you type there is the subject of the message the
step writes, whoever writes the body. It is needed: an automation is not
saved, and a canvas is not run from the editor, while a step that writes
a message has no subject. That is every Send email step, and an Email
step whose words ask for a message; an Email step that only reads the
mailbox needs none. An automation saved before the box existed still
runs, and its message is named for the automation and the day ("Morning
briefing, 19 December") until you open it and give it a subject. In a
terminal the subject is `--subject`.

**Run from one step.** Point at a step on the canvas and a small play button
appears at its corner (it is also there on the step you have selected, and
the keyboard reaches it). It runs that step and every step after it. The
steps before it are not run again: what they said in the run the panel is
showing is what flows in, so a search that took a minute and came back right
is not made again to try a change to the step after it. In the panel those
steps read "not run again: from an earlier run", and the first line says
"Ran from …". A step can be started from only when every step that feeds it
finished in the run shown; otherwise the button says to run the whole
automation once. A run like this is part of a run: it does not count as the
automation having worked, so it unlocks no schedule and no skill. A step that
writes a message writes a new one each time it runs.

No step is shown what Enio remembers, and no step can look it up by itself.
A step works from its own words and from what the steps before it produced,
so a fact you kept last month is never reported as today's news. To bring
something remembered into a flow, add a **Search memory** step (under
**Remember**) and write what to look for: *"my sister's birthday"*, *"what I
said about the offsite"*. Enio looks it up itself, with no model asked, and
hands on the facts you kept and the earlier conversations that match, marked
as being from memory. Connect it to the step that should use them. A pinned
fact is found there by what it says, like any other. In a conversation
nothing changes: memory is beside your message as before.

A step can only pass on a link it was given: one in its own words, in what
the steps before it produced, or in something it read. A link that is in
none of those was made up by the model, so Enio takes it out of the step's
reply and says so in a line under it.

A **Summarize** step that was handed something by the steps before it is
read once more. A name, a date, a time, a number, an email address or a
phone number that is in nothing the step was given is listed in a line
under its reply, starting "Not in anything this step was given". Nothing is
taken out: the list can be wrong about a total the step added up or a name
spelt another way, so it is there for you to check. A description made of
ordinary words is not caught by this: "regularly has kittens available",
about a page that said none were, names nothing that can be looked up. So
for facts about what a search found, ask the **Web search** step for them:
it is the step that reads the pages.

A message a step writes is not sent by the run. It waits, and its card
under the step is where you read it, change it, **Send** it or **Discard**
it; `enio outbox` in a terminal lists the same messages. A run asked for in
a conversation puts the card in that conversation as well.

**Earlier runs.** Every run of a saved automation is kept with what each
step replied, the files it produced and the messages it left waiting.
Opening a saved automation lays its latest run over the canvas and shows
that run's first line under it; the panel opens by itself only when the run
left a message waiting for you. The menu on that line lists the last ten
runs, each with when it ran, how it ended and who started it: *run by you*
(Run in the app), *asked for in a conversation*, *on its schedule*, or
*from the terminal*. Pick one to read it; a message card there shows the
message as it stands now, sent or not. A run on a schedule is read the same
way, the next time you open the automation. A canvas you ran and never
saved keeps its run only while the editor is open.

Documents land in one dated folder per run under `assets/` in your workspace
(`~/enio-workspace` unless you moved it with `ENIO_WORKSPACE`), whether or
not a project is open; see [Assets](assets.md).

**Whose account a step uses.** A step that reads email, sends email or
works with the calendar has an **Account** choice under its guidance: *Not
set*, *Enio's own*, *Mine*, or one connected account by name. A step runs
with nobody there to ask and no conversation behind it, so this is where
you say whose mailbox it reads or whose address it sends from.

- *Not set* uses what a conversation would: your default account if you
  chose one, otherwise your account for reading and Enio's own for sending.
- *Enio's own* and *Mine* are resolved when the step runs, so they keep
  working after you replace an account.
- The setting is the choice. Guidance that opens "check the work inbox"
  does not switch away from it, and the agent cannot pick another account
  inside the step.
- If the account was removed, or was connected without the permission the
  step needs, the step **fails and says so**. It does not use a different
  account instead.

Each step starts fresh: an account named in one step's guidance applies to
that step, not to the ones after it.

### A step in an app on this computer

**Use a computer app**, under **This computer**, does one thing in an app on
this computer, the same way every time. Pick the app from the step's **App**
menu, which lists what is in your Applications folders, and say what to do
in it: *"make a note called Groceries with milk and eggs"*.

Then press **Write the script**. Enio's own model writes the scripts for
that, and they appear on the step: each one with what it does, what it runs
as (AppleScript, Shell or Python) and its whole text. Writing runs nothing.
Read them, change any of them, remove one or add one by hand. **Write it
again** asks for new ones, and **Put the last ones back** returns the ones it
replaced.

**Try it now** runs them on this computer, now, in order, and stops at the
first one that fails. What each one printed is shown under it. When every
one ran all the way through, the step says **Tried on this computer**, and
from then on every run of the automation runs exactly those scripts. No model
is asked when it runs.

A run runs them only when three things hold, and otherwise the step fails and
says which:

- **They are the scripts that were tried.** Change a character of one, the
  order, what one runs as, or the app, and they are not tried any more. Try
  them again. Renaming what a script does is not a change. Whether a script
  was tried is kept on this computer only.
- **"Run safe scripts automatically" is on.** It is the switch on the
  **Scripts** tab, and this step obeys it at every run. The step offers to
  turn it on, and says what else that lets run: the scripts you ticked safe
  on that tab run without asking too.
- **Desktop control is on.**

Nothing from the steps before goes into the scripts, so what came before
cannot change what runs. What the scripts print goes on to the next step;
when they print nothing, the step says what it did ("Done in Notes: …"). A
script that fails during a run fails the step with its name and what it
said, and nothing after it runs.

It is a step you add yourself. Enio does not put one into an automation it
drafts, and changing the automation by describing the change can reword the
step but not touch its scripts: new words drop them, to be written and tried
again. Changing the words by hand keeps them, since you can see what they do.
The scripts are kept on the step, not on the Scripts tab.

## Summarize steps

Most steps are an ability — search, write, screenshot. A **Summarize** step
(called Prompt before) is the one that isn't: a plain instruction with no
tools of its own, for the places where a flow needs shaping rather than
doing — *"keep only the three most relevant findings"* between a search
step and a document step, or *"decide whether this needs a reply"* after
reading email. It takes whatever the previous steps produced and hands text
onward: the same things said another way, or several inputs put together.
You'll find it in the canvas palette but not on the launcher — on its own
it is just chat.

### Which model answers it

A Summarize step has a **Model** setting. It starts on **Enio's model**,
whichever one Enio is using when the step runs, and nothing leaves the
computer. The menu also lists each cloud model you have saved a key for
(Connections → AI Models → Cloud). Pick one and that step is answered by it,
on every run, including runs on a schedule with nobody there. You set it on
the step yourself: Enio never puts it into an automation it drafts, a saved
key alone changes no step, and a cloud model turned on for chat changes none
either.

What a cloud step sends is one request: Enio's fixed instructions for the
step, today's date, the step's own words, and the text the steps before it
produced. Files those steps made are not sent, and neither is anything else
of yours. The model has no tools. It is told to use only what it was handed
and to say so when something asked for is not there. Its answer is held to
the same checks as any step's: a link it was not given is taken out, and
what else it was not given is listed under it.

The canvas shows **Sends to** and the provider's name on such a step, and a
run says who answered it. If the provider fails, or its key has been
removed, the step fails and says so; Enio's own model is not asked instead,
and a step set to Enio's model is never sent anywhere when that model fails.
An automation that belongs to an app cannot hold a cloud step.

The **Ask a cloud AI** step is no longer on the list of steps to add. An
automation that already has one runs as before.

### What it keeps asking for

`enio suggest` also lists a skill the model has reached for in three or
more turns that is not installed: the model already decided that know-how
should exist, and named it.

### What it couldn't answer

A step's prompt may carry <code>&#123;&#123;gaps&#125;&#125;</code>, which enio replaces at run time with
the three questions asked most that nothing in memory covered (see
[Memory](memory.md)). The bundled `research-gaps` example is two steps —
research them on the web, then remember what was found — and the pages
the first step read travel with the facts the second step keeps, so each
one lands in memory with its source.

## Enio learns your flows

There is nothing to manage here — no example library, no separate concept.
**An automation that has run successfully teaches the composer.** The next time
you describe a flow, your proven automations are the examples the draft is
shaped by, alongside the few that ship with Enio (`examples/automations/`).
The compose prompt you typed rides along as the automation's description, so
the composer knows what request each flow answers.

### Having a cloud model draft one

If a cloud model answers your conversations (the model menu at the foot of
the window), **Compose** offers to have it draft the steps. Nothing is sent
by that press: you are shown the whole text first. It holds Enio's
instructions, the list of steps an automation can use on this computer,
and your description. None of your saved automations, accounts or app
data is in it. **Send** makes one billed request, and the draft lands on
the canvas like any other; **Use Enio's own model** composes it locally
instead. If the provider fails, nothing is drafted and Enio's own model is
not asked in its place.

Once you save that automation and it runs successfully, it is one of the
examples Enio's own model is shown, so a flow a bigger model worked out
can teach the local one to compose the next. Whether it does has not been
measured yet.

An automation that was saved but never ran teaches nothing, and a failed run
doesn't count — abandoned drafts and broken flows must not shape the next
draft. It is the saved-script rule again: reality vouches, not saving.

**Suggest from my history** (in the Automations window) goes one step further:
Enio mines its own traces for tool sequences you have repeated at least three
times and offers each as a draft graph. The mapping from tools to steps is a
fixed lookup, never a guess, and a draft opens unsaved — you name it, save
it, and one successful run later it too teaches the composer. It runs when
you click, never in the background.

## A plan from chat

Every message goes to one agent, and the agents' tools do not overlap. So a
request like *"search the web for budget laptops and email me a summary"*
has no right agent: the one that can search cannot send, and the one that
can send cannot search. Ask that in chat and Enio does not pick one of them.
It answers with a **plan**: the steps, which agent runs each, and a card that
says nothing has run yet.

The card under that reply is where the plan is run, and the conversation is
where its answer arrives:

1. **Review** the steps in the reply. If the drafter put a price, a year or
   a count into a step that you never gave, the reply says so under that
   step.
2. **Edit**, if a step is wrong: the plan opens on the automation canvas,
   where you change a step's guidance, add or remove steps, or rewire them.
   **Use in chat** brings the changed plan back to the card, its steps
   listed in the order they will run.
3. **Run** it from the card. Nothing runs before this, and every safety gate
   still applies inside each step. Each step ticks as its agent works, and
   **Stop** ends it at the next safe point.
4. **Read the outcome** as the next reply in the thread: the steps in the
   order they ran, each with the agent that ran it, what that agent said,
   and the files it made. A step
   that failed says so, and so do the steps left waiting behind it. So does
   a step that finished without making the thing it was for, such as a
   document step that wrote no document. A follow-up message can build on
   that reply like any other.
5. **Save** it from the card once it has run, if you want it again or on a
   schedule. The run you just watched is what vouches for it, and it
   vouches once: after you save, the card offers Save again only once it
   has run again.

The automation window is for changing a plan and keeping it. A plan opened
from a conversation is not run there, because its answer would never reach
the conversation that asked.

Enio drafts a plan on its own only when a message joins two things ("and",
"then") *and* the steps need more than one agent. Two things for the same
agent are an ordinary turn, since one agent already does several things in a
row. To ask for a plan outright, start the message with `plan:`. To skip one,
start with `@` and an agent's name. `ENIO_FLOW_PLANS=0` turns this off.

The card and the outcome both come back when you reopen the conversation.
The card remembers that it ran and holds the steps that ran last, your
edits included, so **Run again** runs what it shows, and **Save** keeps
them with that run as their proof, as it would have before you left. An
edit you did not run is not kept: reopened, the card has the plan as it
last ran, or as it was drafted if it never ran.

## Agents can run your automations

Ask in chat — *"run the ai-news-brief automation"* — and the generalist runs it
with the `run_pipeline` tool. Selection, never authoring: the model picks
from the closed list of **your saved automations that have already run
successfully**, and an unknown or unproven name gets a refusal that lists
what is eligible. Each step still runs as an ordinary turn, so every gate
holds — the tool grants orchestration convenience, not one new capability.
An automation step cannot start another automation; one hop is the rule
everywhere.

**Save as skill** goes one step further: on any proven automation the canvas
offers a button that writes a [skill](skills.md) naming when to use the flow
and how to trigger it. After that, plain words are enough — *"give me my
morning brief"* finds the skill and runs the automation, no automation vocabulary
required. The export never overwrites an existing skill, and if you later
rename or delete the automation the skill's trigger fails honestly (the refusal
lists what is available) rather than improvising the steps by hand.

Steps that need an outside connection get it automatically: an ability that
declares an [MCP server](mcp.md) requirement — home automation and Home
Assistant, today — inherits that server's tools inside its step, exactly the
way `@server` grants them for one chat turn.

## Scripts: saved computer actions

The panel's second tab is **Scripts** — the tested ones Enio picks by name
instead of writing AppleScript from scratch. They live here rather than in a
drawer of their own because they are the same kind of thing as an automation:
something that *runs*, chosen from a list you curate, vouched by having worked
once. A *Control my computer* step reaches for exactly this list, so the tab
is where you see and edit what such a step can do. (The tab appears on macOS
only: the built-in scripts are AppleScript, and a saved one needs desktop
control, which is macOS only. A script saved from a plan is AppleScript, shell
or Python; one written on the tab is AppleScript.)

The switch that lets a vouched script run without asking lives on that tab. On
the Automations tab it covers one thing, the scripts you tried for a
[step in an app on this computer](#a-step-in-an-app-on-this-computer), and
nothing in [Skills](skills.md) is covered by it — a plan Enio has just written
still goes to the approval sheet, whatever the switch says. See
[Controlling your computer](mac-control.md).

## Triggers

A saved automation can fire three ways, and all three are properties of the
same flow rather than separate things to manage:

- **On command** — press Run on the canvas, or ask in chat by name
  (`run_pipeline`, described above).
- **On a schedule** — add **Schedule** from the top of the editor's list of
  steps, or use the clock chip on the automation's row; both set the same
  schedule, and an automation has one. Pick how it
  repeats (every hour, every day, weekdays, specific days of the week, or
  monthly) and the time of day; the chip then reads back in plain words —
  *Daily at 9:00 AM* — with the next fire in its tooltip, and *Remove* clears
  it. On the canvas the schedule is drawn joined to the steps a run starts
  with. It is not a step: nothing runs it, and it is set when you press Save
  or Update, and cleared when you take it off the canvas and press Update.
  No cron anywhere: the expression is how schedules are stored, not how
  they are shown (the CLI still accepts one for anything exotic, and such a
  schedule reads *Custom schedule* in the panel). The chip stays disabled
  until the automation has run successfully once — a schedule fires
  unattended, so it takes the same vouching as everything else here. Deleting
  an automation asks first, in a dialog that says what goes with it (its
  schedule and its runs), and is for good.
- **By phrase** — *Save as skill*, described above: plain words in chat find
  and run the flow.

The scheduled trigger is deterministic — when the clock fires, the harness
walks the graph directly, with no model and no routing between the schedule
and the flow you built. The steps inside run as ordinary turns, exactly as
when you press run yourself. Schedules fire while the desktop app is open (or
`enio serve` / `enio daemon` runs); see [when automations run](#when-automations-run) for the
machinery, and [from the CLI](#from-the-cli) for scheduling from a terminal,
where a single prompt is saved as a one-step automation.

Renaming an automation carries its schedule along, and deleting one removes
its schedule with it — a schedule pointing at a flow that no longer exists
could only fail at the exact moment nobody is watching.

## From the CLI

The panel is the place to build a graph, but a one-step automation is often
all you want, and a machine running headless has no panel at all:

```sh
enio automation new morning-brief \
  --prompt "Summarise what is still open" --agent coder --cron "0 9 * * 1"
enio automation new inbox-digest \
  --prompt "Summarise new mail" --agent mail --account mine

enio automations                              # what exists, and when it next runs
enio automation run morning-brief             # now, ignoring the schedule
enio automation schedule morning-brief --cron "30 7 * * *"
enio automation unschedule morning-brief      # keeps the automation
enio automation runs morning-brief            # recent runs and outcomes
enio automation rm morning-brief              # removes it and any schedule
```

`--agent` picks who runs the step, from the seven built-in agents; without it
the step is a plain prompt, run by the `generalist`. `--account` says whose account the
step uses: `enio`, `mine`, or a connected account by its label or address
(`--account work`). It is the same choice as the Account menu on a step in
the app. Multi-step automations are built in
the panel — a graph is not something to type — and everything above works on
them just the same.

The CLI takes cron because a terminal is where that notation belongs; the app
keeps its calendar and repeat pickers. Either way it is the same automation
and the same schedule, so one shows what the other did.

## When automations run

**The scheduler runs inside the desktop app** (and inside `enio serve`), so a
schedule set in the panel fires while Enio is open — no second process to
remember. `enio daemon` is the headless alternative for a machine where the
app isn't running; to survive reboots, wrap it in a launchd plist (macOS) or
a systemd user unit (Linux).

Running both is safe. A **lease** in the database decides which process fires:
one holds it and schedules, the other stands by and takes over within a couple
of minutes if the holder goes away (about 30 seconds on a clean quit). Fires
that land exactly in a handover gap are dropped, not replayed — a task runs
once or not at all, never twice.

The scheduler re-reads schedules every 30 seconds, so adding or removing one
takes effect without a restart.

Overlapping runs are **skipped rather than stacked** — a turn can take tens of
seconds, and a `*/1 * * * *` schedule would otherwise pile up until nothing
finishes. A failing run is recorded and the others keep running.

A schedule is validated when you set it, not at 3am when it silently fails to
fire.
