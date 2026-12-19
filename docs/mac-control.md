---
title: Controlling your computer
layout: default
nav_order: 11
---

# Controlling your computer

Enio can read from your computer's apps, open them, and — with your approval —
click buttons, choose menu commands and type. Today this is built on macOS
(AppleScript, the accessibility tree, per-app Automation permissions); the
ideas — propose, approve, then run — are not Mac-specific. This page covers
what it can do, what needs permission, and where the line is between "it just
does that" and "it asks first".

## The two switches

They answer different questions, and they are deliberately not one switch.

| | Question it answers | Default |
|---|---|---|
| **Desktop control** | May it change anything at all? | off |
| **Run safe scripts automatically** | May a *vouched* script, a site in a browser you greenlit, or a step of an automation you tried, run without asking? | off |

The first is one deliberate click: pick **Control my computer** (or **Screenshot**)
on the launcher and press **Enable desktop control**. The consent is recorded
machine-wide and survives restarts; macOS still asks its own per-app
Automation and Screen Recording permissions on first use, which is the layer
that actually protects each app's data. `ENIO_DESKTOP=1` remains the
environment-variable form of the same switch, and wins when set:

```sh
cd desktop && ENIO_DESKTOP=1 npm start
```

To take it back, **Settings → This computer** says whether desktop control is
on and has **Turn off**. While `ENIO_DESKTOP` is set it decides, and that page
says so.

The second lives on the **Scripts** tab of the Automations panel, because it is
a decision you revisit. `ENIO_AUTO_RUN`, when set to `1` or `0`, wins over the
switch. **Run without asking next time** under a plan that ran also turns it
on, and the card says so ([below](#run-without-asking-next-time)). Nothing
turns desktop control on for you: turning both on in one gesture would be
bundled consent.

Why off by default at all: with desktop control on, the shell allowlist grows
`osascript`, `open` and friends — direct execution paths with no approval
sheet between them and your apps. A small model can be talked into things by
content it reads, so the ability to reach your apps is something you grant,
never something that ships pre-granted.

{: .warning }
Auto-run applies **only to what you personally marked safe**: a script you
ticked or greenlit, sites in a browser you greenlit, and the scripts you tried
for a step of an automation. A plan Enio has just written always goes to the
approval sheet, whatever that switch says. That line is not negotiable by any
setting.

## What works without any flag

Reading is not irreversible, so it needs no flag — macOS's own permission
prompts are the consent that protects your data.

**Opening an app you asked for** needs no flag either, and no plan:

```
you › open Spotify
```

The name resolves against what is actually installed, so a typo is refused with
the real list rather than guessed at. Partial names work — "chrome" finds
Google Chrome. Quitting the app undoes it, which is the whole test the
`ENIO_DESKTOP` gate applies. Said aloud, or as "please open Spotify" or "hey
Enio, can you open Spotify for me?", it is the same. Anything done *in* the
app once it is open is a plan for you to approve.

**An app you did not ask for is not opened.** When Enio decides on its own
that something needs an app — you asked for a note, and Notes is closed — it
does not open it. If the app is already open it carries on. If not, opening
it becomes the first step of the plan for the whole job, so there is one plan
to read and one approval: "1. Open Notes, 2. New note, 3. Type the list".
When Enio does not come back with that whole plan, you get the opening alone
as a one-step plan, "Open Notes", with **Run** and **Discard** on the card;
run it, say "go on", and Enio plans the rest. With desktop control switched
off there are no plans to write, so that one-step plan is what you get — and
it is the one plan that runs without desktop control, because it does exactly
what "open Notes" would have done had you typed it.

**Reading from apps** goes through `mac_recipe`, which runs tested scripts
selected by name rather than written on the spot:

| Script | Returns | Needs |
|---|---|---|
| `recent_emails` | The most recent messages in the Mail app's inbox: how old, read or unread, sender, subject | Automation |
| `unread_emails` | The unread messages in the Mail app's inbox, newest first | Automation |
| `unread_count` | How many unread messages are in the Mail app's inbox | Automation |
| `latest_email_body` | Full text of the most recent message in the Mail app | Automation |
| `todays_events` | Events starting today in the first calendar of the Calendar app. Today only: asked about the week, Enio gives today's and says the other days are not read | Automation |
| `open_reminders` | Reminders not yet completed, with the day each is due | Automation |
| `list_shortcuts` | The names of the shortcuts in the Shortcuts app | Automation |
| `recent_notes` | Titles of recent notes | Automation |
| `desktop_files` | Files on the Desktop | Automation |
| `running_apps` | Which apps are open | nothing |
| `window_controls` | An app's front-window buttons and fields, by name | Accessibility |
| `menu_items` | An app's menu commands, as `File > Save` lines | Accessibility |

The last two are the only ones withheld without Accessibility permission.

The mail scripts read the **Mail app**, and say so at the top of what they
return. They cannot read mail shown on a web page: asked for mail "in
Safari", the script refuses instead of reading the Mail app under another
name ("Gmail" is not the Mail app either). Every result opens with how
many messages the inbox holds and how old the newest one is, each row says
how many days old its message is, and when the newest message in the
whole inbox is more than two days old the result says the Mail app is not
showing recent mail — an account that stopped syncing looks like an inbox
otherwise. You see that as a note beside the reply as well.

**"The browser" is yours.** Asked to open "the browser", Enio opens the one
you named; otherwise the one you already have open; otherwise the one your
Mac opens links in. It does not pick one itself, and the result says which
it used and why. A short name finds the app, not a tool for the app:
"Chrome" is Google Chrome, never an uninstaller that happens to start with
the word.

**Screenshots show up in the thread.** Taking one is the exception in this
section: it needs desktop control, and `take_screenshot` is not offered until
that is on. The reply's text is the vision
model's reading of the screen; the desktop also shows the captured image
under it, because a reading is sometimes wrong and the pixels are the check.
Click it to open the full-size capture.

**Screenshots leave enio out.** A screenshot is meant to answer "what is on
my screen", and enio's own window is never that answer — it is in front
because you just typed into it, and leaving it in means the model reads its
own conversation back as evidence. So enio's windows are left out of the
picture, through macOS's ScreenCaptureKit (macOS 14 and later), and nothing
on your screen moves. A screenshot is of your main screen, the one with the
menu bar. Asking for just the front window captures the window you were
looking at before you turned to enio, by itself, so whatever overlaps it is
not in the shot.

Where ScreenCaptureKit cannot be used (an older macOS, or an install from
before it was added, until its next update), enio hides itself for the
length of the capture and comes straight back, whatever the result. Hiding
needs Automation permission; without it you get the shot with enio still in
frame rather than no shot at all.

## Clicking by name, never by coordinate

macOS publishes every button, field and menu item of every window *by name*
through the accessibility tree. Enio reads that list and picks from it, so
"click Save" needs no coordinates and no eyesight.

This fails in the right direction. A click by coordinate lands on whatever
happens to be at those pixels now — after a scroll or a relayout, the wrong
control, silently. A click by name either finds the name or errors.

Reading, pressing and typing go through a small Python helper
(`scripts/ax_bridge.py`) that talks to the accessibility API directly, falling
back to AppleScript when it isn't installed. That matters for more than speed:
some apps — Calculator among them — report **zero windows** to AppleScript's
System Events while exposing every button to the API underneath.

The bridge reads the window you are looking at (the focused one, not just the
first), fetches each element's attributes in one round-trip, names unlabeled
controls from their developer identifiers, and answers instead of hanging when
an app is wedged. Typing through it goes in where the cursor is, as a
keyboard's would, and replaces only what is selected — the app does not need
to be brought forward, and a **password field is refused by role**: the
bridge cannot type into one even if asked. A search box's old query is
replaced, because the next search replaces the last one. Where a field takes
no text at a cursor, a one-line field is set whole and the step says so, and
any other field that holds text is refused rather than written over. A press
that opens a dialog reports itself as *dispatched but unconfirmed* rather
than pretending to know. Several of these techniques are borrowed from
[Peekaboo](https://github.com/steipete/peekaboo) (MIT), reimplemented on the
public API.

## Plans, and the approval sheet

When no saved script covers what you asked, Enio writes down what it *would* do and
stops. It cannot run it; only you can. The reply lists the steps and says
nothing has run; the card under it is where you decide. There are four things
to do with a plan:

- **Run it** — **Review** on the card opens the approval sheet; after reading
  what each step runs, press **Run it** there (**Run all steps** when there is
  more than one). A plan that is a script you saved, or that only opens an app,
  also has **Run** and **Discard** on the card itself.
- **Change it** — **Edit** opens the plan in the Automations editor (below).
- **Discard it** — **Discard**, on the sheet.
- **Try again** — on the sheet: set this plan aside and have Enio write a new one for the
  same request. Your request is asked again in the conversation, and Enio is
  told which plan you turned down so the new one is not the same plan twice.

A plan that has run is not finished with. **Run again** on its card (or
**Change and run again** in its sheet) makes a new plan with the steps that
ran, your edits included, and opens it for you to change and approve again;
the run before stays as it was. Take out any step that already did its work
before you run it. A plan that stopped part-way also has **Ask for a new
plan**, which asks your request again under the failed run, so Enio writes
the new plan with the step that failed and its error in front of it.

An app that has closed since you last used it does not stop a plan: a step
for an installed app that is not running gets an **Open** step in front of
it. A step that goes to a web page becomes one command that opens the page
(`open -a Safari 'https://apple.com'`), which also opens the browser if it is
closed. That holds whether the step typed the address into the browser or
told the browser to go there in AppleScript, where the commands a browser
takes differ from one browser to the next. Both are still a plan on a card,
and nothing runs until you press Run.

A request that is only a page to go to ("go to apple.com", "open Safari and
navigate to app.com", "open github.com in Chrome") gets that one step on a
card straight away, with no plan written by the model: the address and the
browser are read from your words. With no browser named it is the one you
have open, else your default. Anything more ("go to apple.com and find the
store hours") is planned by the model as before, and so is a name that could
be a file ("open notes.txt").

### Working behind your windows

A plan does as much of its work as it can without taking your keyboard, so
you can keep typing in another app while it runs:

- **Typing into a field** goes in through the accessibility bridge, with the
  app left where it is, when the bridge is installed.
- **An app you did not ask to open** is opened behind your windows
  (`open -g`), when nothing else in the plan needs it in front: a menu
  command, a control clicked by name, or a step that takes your keyboard.
  The sheet says so under that step. Ask for it ("open Notes and add milk")
  and it comes to the front as before. A plan that only opens apps, a script
  you saved and a plan you run again open apps the way they always did.
- **The card says when a plan will take your keyboard**, and the sheet says
  which step, under the step: pressing a key, a script that brings an app to
  the front or types into it, and a shell `open` without `-g`. A step with no
  such line can still be a script that does something the line could not
  read, so read the script.

Two kinds of step still bring their app to the front. A step that presses a
key (`press`): Return means a new line in one field and "search" in another,
and there is no pressing it by name that means the same in every app. And a
menu command (`menu`): one that acts on a window, as Close and Save do, does
nothing while its app is behind, and macOS answers that it was done all the
same. When the command turns out to be turned off, nothing runs and your
keyboard goes back to the app you were in.

### A hidden screen

Enio can also work on a screen of its own that no monitor shows, so the apps
a plan opens stay out of your way. Turn it on under **Settings → This
computer → Work on a hidden screen**, or tell Enio, typed or aloud: "work on
the hidden screen". "Work on my screen" turns it off.

While it is on:

- **An app a plan opens that you did not ask to see** goes to the hidden
  screen: it is moved there as soon as its window appears, and the plan works
  in it there. Ask for it ("open Numbers and make a budget", or just "open
  Numbers") and it comes to you as before, from the hidden screen if an
  earlier plan left it there; "ok, open it", after Enio offered to open
  Numbers, asks for it too, because whether you asked is read when the plan
  is proposed. A plan that only opens apps, or goes to a page, opens them
  where you are, and an app you already had open is never moved, even when
  a plan quits it and opens it again.
- **A screen button in the top bar** says what is on the hidden screen. Its
  menu lists each app with **Bring here**, has **Bring all here**, and
  **Work on my screen**. You can also say "bring it here", "bring Numbers
  here", "bring Numbers and Pages here", "bring it here from the hidden
  screen", "bring the hidden screen here", "show me what you're doing" or
  "what's on the hidden screen?". An app goes by its own name or a short
  one ("VS Code" for Visual Studio Code). Brought here, an app is yours
  again and stays where you put it. Its minimized windows stay in the Dock,
  unless it has no other window, when the first of them comes; pressed
  just after you click a window in the Dock, it can bring that first one
  beside the one you clicked. A full-screen window leaves full screen on
  its way to you. Words about your own screens ("this
  screen", "my monitor", "a separate screen") are not read as about this
  one: say "the hidden screen". Asked for something on the hidden screen
  that is not the whole name of an app ("get the link from the hidden
  screen", "get the file from the hidden screen"), Enio's model answers, as
  it would without the hidden screen. A name that fits two apps there
  ("bring Microsoft from the hidden screen", with Word and Excel on it) is
  asked about.
- **An app on the hidden screen that you bring forward yourself**, from the
  Dock or with ⌘-Tab, comes to your screen, because otherwise you would be
  typing into a window you cannot see. So does one that a plan run from the
  terminal brings forward. Not while a step is running, or is holding your
  keyboard for the next one: then the keyboard is the plan's, and the app
  stays on the hidden screen. When the plan is done with your keyboard it
  goes back to the app of yours you were in, not to that one, which stays
  where it is until you bring it with the screen button. And not while
  an app a step opened is still finishing starting (up to twenty seconds
  while it has no window, and a few seconds after its first window, or its
  main window when a splash came first, when that appears within those
  twenty), when it may come forward by itself: then your keyboard goes
  back to you. Its windows you minimized stay in the Dock, as they would
  on your screen: its Dock icon brings one back, a window's thumbnail
  brings that one, and ⌘-Tab none, and what comes back is moved to your
  screen within about a second.
- **The pointer stops at the edge** where the hidden screen begins, as it
  does at an edge with no screen past it, and is put back if it gets over.

What it does not change:

- **Your keyboard.** A Mac has one keyboard focus however many screens it
  has, so a step that presses keys still takes your keyboard while it runs,
  as it does on your screen. When it leaves your keyboard with an app on the
  hidden screen, Enio gives it back to the app of yours you were in last
  (or, if that one has quit, the one you were in when the step began):
  after that step, or, when a later
  step of the plan types or presses a button in an app, after the last of
  those, so the plan's keys never land in your app. Until
  then a key you press goes to the plan's app, out of sight. "The card says
  when a plan will take your keyboard", above, still holds.
- **What Enio sees.** A screenshot is of your main screen, as before, and
  never of the hidden one. Asked for the front window, Enio passes over a
  window on the hidden screen, though an app a step brought forward there
  is in front of yours, and takes the front window you can see; when it
  cannot tell the windows apart that way, it takes your whole screen and
  says why.
- **A window that would land there by itself**, such as an app putting a
  window back where it last was, is moved to your screen, out of full
  screen if it was in it. So is any window of an app Enio did not open
  for the plan.

Plans you approve, a script marked safe that runs without asking, and an
automation's [step in an app on this computer](pipelines.md#a-step-in-an-app-on-this-computer)
work on the hidden screen. Testing a step in the editor, **Try it now** on a
step in an app, and the run that saves a script run where you can see them,
and bring an app they name back from the hidden screen. The hidden screen
lasts while Enio runs; turning it off, or quitting
Enio, puts everything on it on your screen. While your Mac is locked macOS
moves no windows, so a plan approved from your phone opens its apps where
macOS puts them and they are tidied onto the hidden screen once you unlock;
the screen button does not say the Mac was locked.

The hidden screen belongs to Enio's app. A plan you approve in the terminal
(`enio chat`), and an automation that `enio daemon` runs on a schedule, work
on your screen whatever the switch says, and words about the hidden screen,
said in the terminal, tell you to use the app. If a second Enio runs on
the same computer with the same settings folder (a second `enio serve`;
the folder is `~/.enio` unless `ENIO_MACHINE_STATE_DIR` names another),
the first one holds the hidden screen; the second works on your screen and
says another Enio holds it. Once the first one quits, the second takes the
hidden screen over within a few seconds, and makes it if the switch is on.
If the settings folder cannot be opened when Enio starts, each Enio says
why in its log, works on your screen (it cannot read the switch either)
and keeps asking; once the folder can be opened again, one of them takes
the hidden screen, and makes it if the switch is on.

It is made with a part of macOS that Apple has not published (the one
DeskPad and BetterDisplay use) and needs Enio's Python runtime, which
`install.sh` sets up, and Accessibility for that runtime, which typing
through the bridge already needs; without it no window could be moved, so
the switch says so and Enio works on your screen. If a later macOS takes
that part away, the switch says "No hidden screen here" and why, Enio
works on your screen, and nothing offers to try again until Enio starts
again. When the screen could be made but was not (it failed to start, or
went away), the switch and the screen button say so, Enio works on your
screen, and **Try again** on either makes it again.

### Changing a plan

**Edit** on the card opens the plan in the same editor automations use, with
its steps laid out top to bottom in the order they run. There you can:

- **Change a step by hand** — click it to read and edit the exact text it
  runs, choose its interpreter (AppleScript, shell, Python), **test that one
  step alone**, move it earlier or later, remove it, or add a step.
- **Add a step from the list** — the left column lists every kind of step,
  grouped (Think, Find, Make, Mail and calendar, This computer, Remember).
  A plan is made of scripts, so the ones you can add are under **This
  computer**: AppleScript, Shell command, Python. The agent steps are listed
  too, marked **agent**; picking one says why it cannot join a plan.
- **Describe a change** — "do the second step in Python", "add a step that
  closes the window" — and press **See the change**. Nothing changes yet: the
  steps are shown side by side, each marked **kept**, **changed**, **added**
  or **removed**, with a changed step as it is now above what it would become.
  **Approve changes** puts it on the canvas and runs nothing; **Discard**
  leaves it; **Revert last change** takes an approved change back.

**Use in chat** hands the steps back to the plan's card, which then says
"changed". The plan is still run from its card: the sheet shows every step's
final text before you press Run, and what you see there is what runs. Closing
the editor any other way leaves the plan as it was, and asks first if you had
changed it. The plan is never run from the editor, but **Test this step** does
run that one step, there and then.

While a change is being worked out, and while its before and after are on
screen, the rest of the editor is covered: nothing can be edited underneath a
change you have not decided on.

A request for a note is asked about first: Enio has notes of its own, and
"write a note…" does not say whether it means those or the Notes app
([Notes](notes.md)). A plan in the Notes app follows only when you say the app.

A plan and an automation share this editor, not an engine. An automation is a
graph of agent steps that Enio's agents carry out; a plan is a list of scripts
that run on your Mac in order, through the approval described here. A plan
cannot be scheduled or mixed with agent steps yet.

In the terminal there is no card: `/run` prints every step with the exact
text it would run, `/run ID` (the id it printed) runs it, and `/discard`
drops it.

When a plan has run, what it did is written into the conversation: each step,
whether it worked, and what it printed. A plan that stopped part-way says
where, which steps already ran and which did not. Because the output is in
the thread, you can ask about it afterwards.

A step is one action, and can be any of these:

| Step | Example | What it does |
|---|---|---|
| `open` | `"Calendar"` | Opens or fronts an app (behind your windows when you did not ask for it and nothing needs it in front) |
| `click` | `"Save"` | Clicks a control by name |
| `menu` | `"File > New Note"` | Chooses a menu command, with the app brought to the front |
| `type_text` | `"milk, eggs"` | Types at the cursor in the app's focused field (without fronting it, and over a search box's old query, when the bridge is installed) |
| `press` | `"return"` | Presses one named key, with the app brought to the front |
| `script` | AppleScript | For when no named action fits |
| `shell` | `git status` | A shell command |
| `python` | `print(6*7)` | A Python script |

Shell and Python matter more than they look. The model writes Python far better
than it writes AppleScript, so moving work down from GUI scripting to a library
call improves both what runs and what gets written.

**The sheet is a review, not a yes/no.** For every step you can:

- **read** the exact script that will run — never a description of it
- **edit** it, and what you edited is what runs
- **test that one step alone**, without approving the rest
- **change it in the editor** — move, add or remove steps, or describe a
  change and see what it would do before taking it (below)

Steps run in order and stop at the first failure, so a half-finished plan is
visible as a half-finished plan rather than an error with no account of what
already happened.

## Reminders

"Set a reminder to call Tom at 5pm", "remind me to buy milk tomorrow
morning", "add milk to my reminders list": Enio reads what to be reminded of
and when from your words and proposes a plan of one step. That step tells
the Reminders app directly, with no window to click through, and the card
shows what was read:

```
Add a reminder in Reminders
1. Remind: Call Tom, Sat 28 Nov at 17:00
```

Check the date before you run it. **Review** opens the sheet, which shows the script and has **Run it**, and
**Edit** lets you change it.

How a time is read:

- **A time with no day** is today, or tomorrow if that hour has passed.
- **An hour with no am or pm**: one to seven is the afternoon, eight to
  twelve the morning. "At 5" is 17:00; "at 9" is 09:00.
- **"Morning", "afternoon", "evening", "tonight"** are 09:00, 14:00, 18:00
  and 20:00.
- **A day with no time** ("on December 3", "tomorrow") is due that day, with
  no alert at an hour you did not choose.
- **"On Friday"** is the coming Friday. Also read: "in 20 minutes", "in 2
  days", "half past five", "quarter to nine", "the 3rd of January".
- **A list**: "add pay rent to my Bills list in Reminders". The step fails
  when you run it if there is no list of that name.

What is not read is not guessed. A repeating reminder ("every Monday") cannot
be made this way, and Enio says so. A time it is not sure of ("next week",
"at five or six") sends the request to the operator agent to plan as before.
English phrasings only.

"What reminders do I have?" reads the Reminders app: every reminder not yet
completed, and when each is due. You can ask about a day or a week ("any
reminders today?", "what is due next week?"). Enio sorts them by day before
the model sees them: today, tomorrow, the rest of this week, next week,
later, overdue, and the ones with no date. A week runs Monday to Sunday.
A reminder set for a day with no time is listed without an hour. If the
dates cannot be read, you get the names and are told the dates are missing.
The reading can take ten seconds or more: the Reminders app answers slowly,
and more slowly the more reminders it holds, completed ones included.

The first run asks macOS for permission to control Reminders.

Reading and setting are all Enio can do with Reminders. It cannot mark a
reminder done, delete one, rename it or move it to another time, and it says
so when asked instead of proposing a plan that would not work. Do those in
the Reminders app.

### Turning Reminders off

Reminders was the first app Enio treats as one thing with its own switch;
Shortcuts is the second.
`enio packs` lists the apps that have one, and what Enio can do in each:

```sh
enio packs
enio packs off reminders
enio packs on reminders
```

Off means Enio does not use the app at all: it will not read your reminders
or propose one, and says the app is turned off when asked. **Settings → This
computer** shows the same. The switch is yours; nothing Enio runs can change
it. It is on until you turn it off, and a running Enio follows it from the
next message.

## Shortcuts

"What shortcuts do I have?" reads the Shortcuts app and gives their names.
Only the names are read: Enio does not know what a shortcut does, and does
not say.

"Run my Morning Routine shortcut" becomes a plan of one step, and the card
reads:

```
Run the Morning Routine shortcut
```

Nothing runs until you approve it, like any plan, and it needs desktop
control on. A shortcut can do anything you built it to do, including things
that cannot be undone, which is why running one is never automatic.

The name on the card is one of your own shortcuts, spelled as the Shortcuts
app spells it. Enio reads your list before it proposes anything, and a name
that is not on it is not proposed: you are told there is no shortcut by that
name. It has to be the same name, give or take capitals — "Dark Mode" is not
taken for "Dark Mode On". If the list cannot be read, nothing is proposed
and you are told why.

Listing and running are all Enio can do with Shortcuts. It cannot make a
shortcut, change one or delete one; do those in the Shortcuts app. Nothing
is passed into the shortcut. A shortcut that stops to ask you something has
not been tried from here, and neither has one that runs for minutes: a
step that does not finish in time is stopped and reported as failed.

The first run asks macOS for permission to control Shortcuts Events, the
part of Shortcuts that runs them in the background.

Listing has been run on a real Mac. Running one through a plan has not been
checked yet, and **Settings → This computer** says so until it has.

Shortcuts has its own switch, like Reminders: `enio packs off shortcuts`.

## Turning a plan into a saved script

This is the part worth understanding, because it is the only thing in the
design that converts a one-off into permanent capability.

On the sheet, choose **Save as script**, give it a name and press
**Save and run**, and from then on
the model *selects* it by name instead of writing it again. The model
improvises once — expensive and unreliable — you approve once, and after that
it is deterministic with no model involved.

A script is only saved **after every step ran successfully**, and only when its
steps are all one kind (all AppleScript, all shell or all Python), because a
saved script is a single script. A script that
never worked would otherwise be re-run verbatim forever, failing identically,
with nothing positioned to notice.

**The same request later finds the script.** A saved script remembers what
you asked for when the plan was written. Ask for the same thing again and
Enio offers the script straight away, with no new plan written: the card
names it and has **Run** on it. "The same thing" is strict: the same words
in the same order, with the same numbers and quoted names. Only the dressing
may differ — "please", "can you", "the", a plural, capitals, accents. One
word changed is a different request ("turn *off* dark mode" is not "turn
*on* dark mode") and goes to Enio as usual, which can still pick the script
by name. It is not run from the match alone unless you greenlit it
([below](#run-without-asking-next-time)); otherwise one press is the
confirmation. If the script is not what you meant, **Try again** has Enio
write a fresh plan instead. A script saved from an "Open X" plan that Enio
proposed on its way to something else is not found this way: opening the
app was a first step, not the answer to what you asked.

**A saved script is also an example.** Saving a script, from the sheet or by
**Run without asking next time**, also keeps the plan as a
[lesson](train-my-model.md) for Enio's own model. The same words still find
the script. The same sentence with another number ("set volume to *60*
percent" after you saved it for 30) is not the script's: Enio's model writes
a new plan with yours in front of it as the example, and that plan waits for
your approval like any other. The line under the card says which sentence
the example covers.

- It stretches to **a different number only**, and only when the request
  has exactly one number and that number is in the steps. "Turn the volume
  down to 60" is another sentence and is not covered.
- **Nothing adapted runs without asking.** Only the exact request you saw
  run can do that.
- It is kept only for a request that was the **first message of its chat**,
  because an example is shown with no conversation before it. Otherwise the
  script is saved and the card says why no example was kept.
- One of your lessons that already covers the sentence is left as it is.
- The example is listed under **Train my model**, where you can turn it off.
  Deleting the script does not remove it.

Tick **"safe to run on its own"** while saving, and with auto-run enabled Enio
uses that script without asking. Saving records that a script *worked*; ticking
safe records that you are willing to have it repeat unattended. Those are
different judgements, and only you can make the second.

## Run without asking next time

Under a plan that ran all the way through, the card has **Run without asking
next time**. One press saves the steps that ran as a script marked safe, with
the words you asked them for, and from then on the same request runs them at
once: no card to approve, and the reply says what each step did. "The same
request" is the same strict match as the offer above. If a script was already
saved for those words, the steps that just ran take its place, under its name.

If **Run safe scripts automatically** was off, the press turns it on, and the
card says so, with how many things you greenlit before now run without asking
too. Turning the switch off on the Scripts tab stops all of it.

**A page in a browser.** "Open Safari and go to apple.com" is one step Enio
writes itself: `open -a 'Safari' 'https://apple.com'`. Under it, the press
reads **Open sites in Safari without asking**, and what it greenlights is the
browser, not the address: from then on any page you ask for in Safari opens at
once, whatever the site and however you say it ("go to amazon.com in Safari",
"open safari and navigate to github.com"). A page asked for with no browser
named opens in your default browser, so greenlighting that browser covers
those too.

**Taking it back.** A card that ran without asking says so and has **Ask first
next time**; right after the press, **Undo** does the same. On the Scripts tab,
untick the script's safe box, or press × beside a browser under the switch.

**What is never greenlit:**

- a plan that stopped part-way, or has not run yet;
- a reminder, an alarm or a shortcut: a reminder holds the date it was made
  for and an alarm its moment, and a shortcut runs only when you approve it;
- an app Enio opened on the way to something else you asked for;
- a page's step you edited on the sheet: it no longer only shows a page;
- a plan whose steps mix kinds, since a script is one kind;
- a request too short to know it by again.

Nothing runs without asking in a step of an automation or a scheduled run:
a greenlight is for the requests you make. An automation has a way of its
own ([next](#in-an-automation)).

**Why only the address varies.** A saved script runs the text that ran, every
time. One press vouching for a script with a blank in it ("delete the files
older than *N* days", "download *this* and open it") would vouch for values
nobody saw run, so there is no such blank. A browser takes any address because
the one step that shows a page is Enio's own, and it does nothing but show the
page.

Manage them all on the **Scripts** tab of the Automations panel (the workflow
button in the status bar): built-ins are listed but not editable, yours can be
edited, tested, vouched for or deleted. You can also write one from scratch
there — saving runs it once and refuses to store it if it fails.

They sit beside the automations rather than in a drawer of their own because
they are the same kind of thing: something that *runs*, picked by name from a
list you curate. [Skills](skills.md) — know-how in words, which informs but
cannot act — get their own button instead. Two surfaces, one line between
them: one acts, the other advises.

## In an automation

An automation can do something in an app on this computer with the step
**Use a computer app**: pick the app, say what to do in it, and Enio's model
writes the scripts in the editor, where you read them, change them and press
**Try it now**. Every run after that runs exactly the scripts that were
tried, asks no model, and runs them only while desktop control and **Run
safe scripts automatically** are both on. A script changed since it was
tried does not run until it is tried again. See
[Automations](pipelines.md#a-step-in-an-app-on-this-computer).

## When something is refused

| Message | Means |
|---|---|
| "needs Accessibility access" | Grant it in System Settings → Privacy & Security → Accessibility |
| "is not installed" / "is not running" | The app name did not resolve; the real list is in the message. An installed app that is only closed is opened by a step in the plan instead |
| "no control named X" | The name is not in the current window — read `window_controls` again |
| "needs desktop mode" | Desktop control is off. Press **Enable desktop control** on the launcher, or start with `ENIO_DESKTOP=1` ([the two switches](#the-two-switches)) |
| An Electron app (VSCodium, Slack, Figma…) says it has no focused field or no controls | Those apps build their accessibility tree only when asked; Enio asks on every step, and the first action after the app launches can take a second to see it. Retry the step. |
| "no window is visible to scripting" | The app hides its window from System Events; keystrokes still reach it |
