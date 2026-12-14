---
title: Apps
layout: default
nav_order: 24
---

# Apps

An app is a small database with views and a guide, kept by Enio and yours to
open, fill in and ask about: a list of people, a log of who you spoke to.
Each one works on its own in the window, and Enio can read it and fill in
its forms from chat.

Two come with Enio, and neither is there until you add it:

| App | Holds | Views |
|---|---|---|
| **Contacts** | People: name, phone, email, company, role, tags, notes, birthday | Everyone · By company |
| **Follow-ups** | Conversations: who, the day, what kind, what was said, a next step, a day to follow up | Recent conversations · Follow-ups due · Not spoken to in a month · People |

You can also [make your own](#making-your-own), and
[change one you made](#changing-an-app) after it has rows in it.

These are Enio's own apps. Notes, Mail or Chrome on your Mac are **computer
apps**, and Enio reaches those another way: see
[Controlling your computer](mac-control.md).

## Adding one

Click **Apps** in the status bar (the grid icon), or the **Apps** tile on the
empty chat screen. Under **Comes with Enio**, press **Add**.

Follow-ups logs each conversation against a person, so adding it adds
Contacts too. The list says so before you press.

The bin on an app's row deletes it, for good. A dialog asks first and says
what goes with it, counted for that app: its records, the automation it owns
with its schedule and its runs, and any changes to it that were not applied.
The keyboard starts on **Keep**. After **Delete** nothing of the app is left
and there is no way to bring it back. An app another app uses cannot be
deleted while that one is there; the message names it. An app that comes
with Enio can be added again afterwards, empty.

Before this, removing an app moved its folder to `~/.enio/apps/.removed/`
and kept it. Anything you removed then is still listed under **Removed**,
with **Put back** and a bin that deletes it for good. Put back is refused
when an app of that name is there now, or when the app uses one that is not
added. Nothing new arrives in that list, except an app whose folder could
not be deleted, which says so.

## Making your own

**New app**, at the top of the Apps list, opens an editor in place of the
list. You say what the app keeps and how you will ask for it. Enio works out
the rest, and nothing is an app until you add it.

There are two ways, and a switch at the top of the editor picks one:
**Describe it** has a first draft written for you to change, and **Enter
details manually** is the form by itself. The editor opens on **Describe
it**, and you can switch at any time without losing what you typed in
either. Either way the last press is yours: **Add app**.

### By hand

The editor saves by itself as you type. There is no Save button.

- **Name**, **Icon** and **What it is for**. Two apps cannot have the same
  name, because a message could not say which of the two it meant.
- **Data for the app**: each kind of thing the app holds a list of (books,
  expenses, workouts). Say what one is called and what many are called, then
  add its fields.
- **Views**: the lists the app opens on, and what Enio answers a question
  from. Tick the ones you want.
- **How you will ask**: one thing you would say to this app ("I finished
  Dune last night"). It is needed before the app can be added, because it is
  how Enio learns to send a message like it to this app. Under it are the
  words that mean a message is about this app; Enio starts the list from
  what the app keeps and you can add your own.

A field has a name, a kind, and a **needed** tick for what a new row must
have. The kinds are Text, Long text, Number, Yes / no, Date, Date and time,
Choice, Several choices, Email, Web address, Phone, Person and Belongs to.

- **Choice** and **Several choices** pick from options you list.
- **Belongs to** points at one of the other things in the same app: a loan
  belongs to a book.
- **Person** is someone's name, kept as text. Tick **A person from your
  Contacts** and it is a row of Contacts instead. If Contacts is not added
  the editor says "Adding this app adds Contacts too.", and the button reads
  **Add app and Contacts**.

Under each thing the editor asks what one is called by: one of its fields,
or "nothing, these are entries". In the window's words, "Things with a name
are told apart by that field. Entries are each their own row, even when two
look the same." It matters from chat. Tell Enio about a book whose title is
already there and the card is a change to that book; a second coffee in a
log of expenses has to be a second row. So books are called by their title,
and expenses, workouts and anything else you log are entries.

Views are offered from what the app keeps. Nobody writes a formula: each is
one of six kinds, and you can rename the ones you tick.

| A view like | Shows | Offered when the thing has |
|---|---|---|
| All books | Every one | Anything at all |
| Recent expenses | The newest first | A Date, or a Date and time |
| Books not finished | The ones not ticked yet | A Yes / no field |
| Tasks due | The ones whose day is today or earlier and, when the thing has a Yes / no field, that are not ticked | A Date |
| People with last conversation | Each one, with the day of the last thing logged against it | Another thing that belongs to it, or names it as a person from Contacts, and has a date |
| People with no conversation in 30 days | The ones gone quiet; the number of days is yours to set | The same |

The view that lists all of a thing is ticked when you add the thing. The
rest are yours to tick.

An app holds at most 6 kinds of thing, 16 fields in each, 12 options in a
choice, 8 views and 12 words.

What stands in the way is listed at the bottom under **Before this can be
added**, each line naming where it is, and **Add app** stays off until the
list is empty. Remarks in grey stop nothing. One of them is worth reading: a
word that another app also has means you will be asked which app you mean.

**Add app** adds it and opens it. Nothing needs restarting. **Discard
draft** deletes what you put in, after asking.

### Describing it

**Describe it** shows one box and nothing else: "Say what the app should
keep track of, and a first draft is written for you to change." The name, the icon,
the things and the rest of the form appear under it once a draft has put
something in them, with **Add app**. The box takes 600 characters, for
example "the books I read, when I finished each and who I lent it to". The
box has the keyboard when **New app** opens, so you can start typing: the
name is something a draft writes for you, and you can change it afterwards.

Under the box a line says who writes the draft: "Written by Enio's own
model, on this computer.", or the cloud model by name. It is whoever answers
your conversations, so it is Enio's own model unless you have
[a cloud model turned on for chat](models.md#a-cloud-model-answers-the-conversation).
There is nothing to pick here: to have another write it, change who answers
in the model menu at the foot of the window. (See "With a cloud model" below
for what a provider is sent and where you read it first.) Press **Draft**.

- While it writes the line says "Enio is writing it." and **Cancel** is
  beside the button. The rest of the editor stays open, and the writing goes
  on if you close it: the draft is there when you come back.
- When it lands: "Enio drafted it. Read it through below: nothing is an app
  until you add it."
- If the draft already had things in it, the press asks first: "This
  replaces what is below.", with **Replace** and **Keep**. A name, an
  example and words you had typed are kept either way.

Under the box, once the draft has something in it, is a summary of what
will be made, in sentences: the icon and the name, what the app keeps, what
each thing has and what it is called by, and the views you can open. It is
written from the editor below it and follows every change you make there.
A draft also comes with one thing you would say to the app, under **How
you will ask**: the model's sentence when it gave one that can be kept, and
otherwise a plain one such as "Add a new book". It is how Enio learns which
messages are for this app, so change it to something you would really say.
One you had typed yourself is kept. If the box is empty, the summary says
so with a link to it, because **Add app** stays off until it holds
something.

The icon is picked for you from what the app keeps (books get the open
book, expenses the wallet) unless you had already picked one. No model
chooses it: it is looked up from the names of the things, and an app whose
things are not in that list keeps the box. Pick another under **Icon**.

Enio's model says only what the app keeps: a name, the things, what each
thing is called by, their fields and each field's kind, and that one
sentence. The views, the words
and everything else are worked out by the same code as when you fill the
editor in by hand. A few views are ticked for you, only where the fields
leave no doubt. A due view never is: Enio cannot know that a date is a day
something falls due. What that code had to mend in the answer is listed in
grey at the bottom of the editor, for example
`"Time" was kept as text (it came as "time").`

**A draft from Enio's own model is a first try to read through.** The model
is small. Check each thing, each field and its kind, and above all what each
thing is called by: in a log drafted as named things, a second entry of the
same name would become a change to the first. A person field comes as plain
text; the Contacts tick is yours. How often a draft comes out right has not
been measured yet, so read every one.

If you changed the draft while it was being written, the answer is not put
over your work. The line reads "The draft changed while Enio was writing."
with **Use its answer** and **Discard it**. When there are things below that
the answer would go over, the line adds "Using its answer replaces the
things below." and the button reads **Replace with its answer**. An answer
left waiting is lost if Enio restarts.

When Enio's model cannot do it, the draft is left as it was and one sentence
says what happened, for example "An app stores records you add and look up,
like books or expenses. That description names nothing to store: say what
you want to keep track of, and what to note about each one.", or "Enio's
model could not draft this. Enter the details manually, or pick a bigger
model and draft again." Nothing is sent anywhere when that happens. A cloud
model is never tried in its place.

A description of something that happens, such as "say good morning in a
random language every morning", names nothing to keep. When Enio's model
has found nothing to keep and the description says when something should
happen, the draft is an app that keeps nothing and does one thing: see
[An app that does something by itself](#an-app-that-does-something-by-itself).
The model is asked once more, for a name and for what to do each time.
What it writes is then made an instruction for one time by rule: the when
is taken out ("every morning", "daily at 8am"), so are the words that say
it is an app, and "gives me" becomes "Give me". A step told to do something
"every morning" answers that it cannot set up a routine. The
schedule is not the model's either: it is read off your words by rule ("every
morning" is every day at 8:00, "weekdays at 7:30", "every Monday", "every
hour"), and anything the rule does not read is every day at 8:00, which you
change in the form.

Enio here is the model you chat with. If you pointed Enio at a model server
on another machine with `ENIO_BASE_URL`, the description goes there, as your
messages do.

### An app that does something by itself

Under **What it does** in the editor there is one box and, once something
is in it, when it runs. Say in the box what to do one time ("Tell me a
joke"), not when: what you type there is run as it is. The schedule is
every day, weekdays, every week on a day, every month on a day, or every
hour, with a time. Leave the box empty for an app
that only holds data. An app can do both, and an app with nothing under
**Data for the app** can be added as long as it does something.

What is typed there becomes an [automation](pipelines.md) the app owns, made
when you press **Add app**: one step with your instruction, listed under
**Automations** among the **App automations**. If an automation already has
the app's name, the new one gets a number after it; yours is not touched.

An app's automation acts in the app and the data shared with it, and
nowhere else. When the instruction says something the app keeps ("Tell me
which plants to water"), its step is in the app and reads the app's rows;
otherwise it is a plain instruction ("Tell me a joke"). Under
**Automations** you can change the step from one to the other and add more
of those two. A step that reaches further, such as the web, mail or this
computer, cannot be added to it: make an
[Enio automation](pipelines.md#two-kinds-an-apps-and-enios) for that, which
can use the app as one of its steps. A step in the app looks when it is
asked something, and when it is told something ("Log that I watered the
fern today") it adds or changes one row, held to what the step says. You
can also pick the step by what it does: **Show a view**, **Find rows**,
**Add a row**, **Change a row** and **Delete a row** are each a step under
**Your apps**, and one of your own automations can **Run an app**, which
runs what the app does as one of its steps.
[Automations](pipelines.md#two-kinds-an-apps-and-enios) has what each does,
what a step has to say for its row to be written, and how to take one back.

On the app's page the instruction and its schedule are at the top, with
**Run now** and what the latest runs said. The schedule is on from the
moment the app is added, as you picked it: unlike an automation built under
**Automations**, it does not wait for a first run, because you set when it
runs and pressed **Add app** on it. **Run now** runs it at once, whatever
the schedule says, and changes nothing about the schedule. **Turn schedule
off** stops it running by itself, and **Turn schedule on** brings it back.
A run that finishes may still have said something you did not want, so it
is worth pressing **Run now** once and reading the reply.

When it runs on its schedule you are told what it said: a notification on
your Mac with the app's name as its title and the last step's reply under
it, or "It did not work this time: …" when the run failed. Enio writes it
from the run; nothing has to be set up, and no step for it is added to the
automation. **Run now** shows the reply on the page and sends no
notification. The notification is cut to about 180 characters, appears only
while Enio is running at that hour, and is macOS only: on Linux the reply
is on the app's page and nowhere else. Automations you made under
**Automations** stay as quiet as they were.

You can also ask for a run in the conversation, by the app's name:

```
run Good Morning Multilingual
please run the Good Morning Multilingual app now
```

Enio reads that itself, runs the app's automation as **Run now** does, and
answers with what the run said, or that it did not work. No model decides
which app you meant, so the whole message has to be the request: "run", the
name as it is written, and at most "now" or "again" after it. "Run Good
Morning Multilingual in Spanish" is an ordinary message, answered as before.
Inside the app, "run it" and "run now" are enough. Two cases need the word
**app** after the name, because the words alone could mean something else:
an app with a one-word name (an app called Tests must not take "run the
tests" from your project), and an app that shares its name with an
automation you made yourself. Nothing has to have run before, and the
schedule is not touched.

Asked in **Describe the change** for a notification, or for another
schedule, the answer is a sentence saying that this is not changed there:
that box changes the data an app holds.

Deleting the app deletes its automation with it: the schedule, the runs and
the entry under **Automations**. Deleting the automation there leaves an app
that does nothing. What it does is set when the app is made: **Change** on
an app does not show it, and it is edited under **Automations**.

An app that keeps nothing is never the app a message is "for": there is
nothing in it to ask about, so it is not offered when Enio asks which app.

Not checked yet: what a run answers to an instruction written this way,
a real notification from an app's run (the function is the one watches
use; no run has sent one), the schedule button, which nobody has
pressed, and a run asked for in the conversation, which has been run
against a stand-in model only. The one real run so far
was made before the when was taken out of the instruction, and it answered
that it could not set up a routine.

### With a cloud model

A cloud model writes the draft while it is the one answering your
conversations: save a key under **Connections → AI Models → Cloud** (or switch on
one from Enio's environment there), then pick that provider under **Who
answers** in the model menu at the foot of the window. A saved key alone
changes nothing, and Grok, which cannot answer a conversation yet, cannot
write a draft this way.

Before anything is sent, the editor names the provider and its
model in a line that reads "This sends the text below to …, with your key.
Nothing else leaves this computer." Under it is the exact text, in a box.
Read it. The button, now **Draft with** and the provider's name, stays off
until the text on screen is the one for what you typed.

The text holds:

- fixed instructions: what an app is and how much one may hold, the kinds of
  field, the six kinds of view, the shape of the answer;
- your description;
- one line for each app that other apps can use, naming what it keeps and
  what its fields are called. Today that is Contacts, added or not: "people"
  and the names of their fields.

It holds no row of any app, no path, and nothing that says who you are.

A cloud model may also name views, each one of the six kinds above and only
where the fields allow it. What a view shows is still written by Enio's
code.

One press is one request, billed to your key. If the text changed between
the showing and the press, nothing is sent: "The text that would be sent is
not the text that was shown. Read it again, then draft."

Who writes follows who answers and nothing else: with the cloud model
turned off again, the next draft is Enio's own. An answer that was cut off, or is not something an app can be
made from, is a failed draft and is never patched up. A provider's refusal
is said in one sentence, with the key taken out of anything it quotes.
Drafts from a cloud model have not been measured either. Read them the same
way.

### Unfinished apps

A draft you leave waits in the Apps list under **Unfinished**, by its name
or as "Untitled app", with **Resume** and a bin that asks before it
discards. A draft you put nothing in is not kept.

## Inside an app

Opening an app gives it the window: the app on the left, its chat on the
right. Leave with the back arrow.

- The app's **views** are listed across its top, or down its left side
  when the app has the room. A view is a table: its columns, an order, and
  sometimes a rule for which rows it keeps ("not spoken to in a month").
- **Search** narrows the rows of the view you are on.
- Click a row to read it. **Edit** opens it as a form, **Delete** asks
  first.
- **New person** (or whatever the app's rows are called) opens an empty
  form. A field marked as needed has to be filled before **Save** works.
- After every save, change and delete a bar offers **Undo**. It takes back
  the newest change only.

Nothing in a view is stored twice. "Last spoke" is worked out from the
conversations each time the view is drawn, so it cannot go stale.

### Putting the chat away

An app is not always something to talk to. **Chat**, at the right of the
app's header, puts its chat away and gives the app the whole window; press
it again, or ⌘J (Ctrl+J off a Mac), to bring it back with the keyboard in
the message box.

- Nothing in the chat is lost while it is away: a form waiting for you
  keeps what you typed into it, the message box keeps its draft, the
  thread stays where you were reading, and a reply that was being written
  goes on being written.
- A reply that arrives while the chat is away puts a dot on **Chat**. It
  does not open the chat: you closed it.
- Each app remembers how you left it, in this window. An app you open by
  asking for it in chat ("open contacts", or a card's **Open** button)
  opens beside the chat whatever was remembered, and **New chat** or a
  conversation picked from the history shows the chat again. Neither
  changes what is remembered.

### In a narrow window

An app gives up room in steps, and nothing is lost at any of them:

- A table too narrow for its columns lists each row under its name
  instead of scrolling sideways. Which fields are listed under the name
  is yours to pick ([Arranging an app](#arranging-an-app)).
- Narrower again, the row you open slides over the list as a sheet. The
  list is still there behind it: close the sheet with its **X**, with
  Escape, or by clicking beside it.
- When the window is too narrow for the app and its chat side by side they
  become tabs: the app, the row that is open (it wears the row's name),
  and **Chat**. All three stay as you left them, so you can open a row,
  switch to Chat and say "change her role", and it is still that row.
  There is no **Chat** button to put the chat away here, because it is
  already a tab; ⌘J goes to the Chat tab and back, and a reply that
  arrives behind another tab puts a dot on it.

## From chat

Tell Enio something an app holds and it fills the form in for you:

```
add Bruno Dias from Acme to my contacts
I talked to Tom today about the renewal
Tom Reed moved to Hooli
```

What comes back is a **card with the form filled in, not saved**. Read it,
change anything, and press **Save**, or **Discard**. Nothing is written
until you save. A saved card offers **Undo** and a way into the app.

The reply is labelled with the app's name, **Contacts** or **Follow-ups**,
where other replies name an agent. One agent serves every app, and you
asked the app.

Ask and it reads:

```
who have I not spoken to in a month?
who do I need to follow up with?
what do I have on Lena Park?
```

A view comes back as a table in the reply; click a row to open it in the
app.

In an app's own chat column every message is about that app, and the row
you have open goes with it, so "change her role to COO" means the person on
screen.

### What goes on the card

Only what you said.

- A **day** is one your message names: "today", "yesterday", "next Friday",
  "on the 12th". A follow-up day nobody named is left empty.
- A **number, an email address, a link, a phone number** is on the card
  only if it is written in what you typed.
- A **next step** or any other line is kept when it is in your words, and
  left out when it was made up for you.
- A **summary** that says more than you did is replaced by your own
  sentence.

What was left out is yours to fill in on the card.

### Names

A name is looked up in the app, and you choose when it is not clear:

- **"Ana" is two people** → Enio asks which, with a button for each.
- **Nobody by that name** → it says so, and offers to add them. A
  conversation cannot be logged against someone who is not in Contacts yet.
- **Adding someone who is already there** → the card is a change to the
  person there, never a second one.

### Which app

With more than one app, Enio works out which a message is for, in this
order: the app you are inside; an app you name ("…in Contacts",
"@followups"); an app whose own words are in the message ("contact",
"spoke", "follow-up"); and when two could take it and one of them uses the
other, that one. Otherwise it asks, with the apps as buttons.

"Open contacts" on a Mac could mean Enio's Contacts or the Contacts app on
the computer, so it asks which.

## Arranging an app

An app shows what it says it shows, until you arrange it. In the Apps
list, the sliders on an app's row (**Arrange Reading list**) open a page
with the controls on one side and the app's own rows on the other, drawn
as the app will draw them. An app with several views has a tab for each.

- **Shown as.** What the view is drawn as: a **Table**, a **List** (the
  rows one under the other, each with a few fields under its name),
  **Cards** (a card for each row, side by side where there is room), or a
  **Board** (a column for each choice of one field, with each row as a card
  under the choice it holds). A board needs a choice field to go by, so the
  button is off for a view of things that have none; with more than one,
  **Grouped by** picks which. A choice no row holds is still a column, and
  rows with no choice are under a last column, **No Status**. Whatever the
  kind, the rows and their order are the view's own.
- **Columns.** What the table shows, left to right. Drag a line in the
  list, drag a heading in the table beside it, or use the arrows on a
  line. The **X** takes a column out of the table, and the buttons under
  the list add any other field of the view. Up to eight, and at least one.
  Cards say the same columns, top to bottom, with the first as the card's
  name.
- **In a narrow list.** Where there is no room for a table, each row is
  its first column with a few fields under it. Tick which, up to four. A
  list says the same under each name at any width, and so does a card on a
  board.
- **A row's page.** The order of the fields when a row is open, on the
  page and on its form. The eye puts a field out of the way: it is still
  there, under **N more fields**. A field that is needed to save cannot be
  put out of the way.

So a shelf number or an ID can be a column in the table and stay off the
row's page, or the other way round.

Beside the controls are the looks at the result, from the app's first
rows: the view as you picked it, for a table the same rows as a narrow
list, and the page of the first row. In a narrow window the looks are
under the controls.

A card opens its row, as a line of a table does. A card on a board cannot
be dragged to another column: that would change the row, and a row is
changed on its own form.

Every change is kept as you make it; **Done** or the back arrow returns to
the list. **Reset to how the app comes** takes back the view's kind,
columns and list, and the row's page. The page belongs to what the view lists, so
every view of the same thing shares it. An app that is open behind the
Apps list is redrawn as you go.

Arranging changes the window and nothing else:

- No row is touched, and a field taken out of sight keeps its values.
- There is nothing to review or approve, and it is not a change to the
  app: it works on Contacts and Follow-ups, and on an app the pencil is
  switched off for.
- What Enio reads when you ask about a view is the view as the app
  declares it. A column you took out of the table can still be answered
  from, and a view in a reply is a table drawn the app's way, not yours,
  whatever you picked for the window.
- If the app later loses a field, the arrangement passes over it, and
  picks it up again if the field is put back. A board whose field is gone
  is a table until then.
- An app that keeps nothing has no views, and no sliders.

To add a field, rename one, or change which rows a view keeps, see
[Changing an app](#changing-an-app).

## Changing an app

An app you made can be changed after it has rows in it. The pencil on its
row in the Apps list (**Change Reading list**) opens the same editor, on a
working copy: "Nothing changes in Reading list until you have read what
would change and approved it. Its rows are never rewritten."

The copy saves by itself. Leave it and the app's row says "Changes not
applied yet", with **Continue** and **Discard changes**. A copy you changed
nothing in is not kept. Deleting the app discards the changes with it, and
the dialog says so before you press.

### What can change

The editor says it at the top: "Reading list is already an app, so its name
and what its things are called stay as they are. You can add fields and
things, rename or remove a field, and change its views."

You can add a field or a whole new thing, rename a field, make it needed or
not, remove it, add or rename an option of a choice, and tick, untick or
rename views. What you add in the same change is still open: a new field's
kind can be picked again until you approve.

What stays as it is has its control switched off, or has none. That is so
from the day the app is added, whether or not it has a row yet:

| Stays as it is | Why |
|---|---|
| The app's name, and what a thing is called | Every earlier card and reply in your conversations is written in those words, and Enio reads them back by those words |
| Which field a thing is called by | Each "You saved Dune" in a conversation is that field's value |
| A field's kind | A row holds the value as it was typed for the old kind, and a change never rewrites a row. "Add a new field instead"; the old one and its values stay |
| The order of the fields a thing already has | A new field goes after them |
| A thing itself | It cannot be taken out here yet |
| The icon, what the app is for, the example and the words | They cannot be changed here yet |

An option that a row holds cannot be removed either. The review says how
many hold it, for example "3 books are Reading. Change those first, or
rename the option."

### Removing a field, and Put back

Removing a field takes it out of the app and out of nothing else. Every row
keeps its value, not shown. In the editor the field reads "Pages will be
removed. Its values are kept, not shown.", with **Put back** beside it.

After the change is approved the field is still offered, the next time you
change the app and for as long as a row holds a value for it: "Pages
(number), removed: 3 books still have one." **Put back** returns it to the
working copy as it was, and once that is approved the values show again.

A new field called Pages, added after Pages was removed, is another field.
It starts empty and never shows the old numbers as its own.

### Review changes, then Approve

**Review changes** shows what approving would do: "Approving would do this
to Reading list. Nothing has been changed yet." Enio's own code writes the
review from the app as it is and the copy as it would be, and counts your
rows at that moment. No model is asked.

- **Added** Rating (a number). "The 12 books you have will have none until
  you fill it in."
- **Removed** Pages (a number). "3 books have one. The values are kept, not
  shown, and come back with Put back."
- **Changed** Author (text) → Author (text, needed). "2 books have none.
  They stay as they are; a new one will need it."

A line that begins **Also:** says what follows from a change, such as a view
that goes with a removed field. Under the rows the review says when a form
is waiting in a conversation and would be put away.

A change that cannot be made is listed under **This cannot be approved as it
is**, and then there is no Approve. **Back to editing** returns to the
editor.

**Approve** makes the change, and only the one you read. If what the review
counted moved while you were reading (a row saved, a form filled in),
nothing is changed and the review comes back as it now is: "Something
changed while you were reading. Here it is again." If the copy itself was
edited somewhere else, nothing is changed and you are back in the editor. If
the change cannot be written, the app is as it was and your changes are
still there, and the message says so.

The app as it was before is kept in its folder. Around the change:

- An app that is open redraws with its new fields and keeps the row you had
  open.
- A form waiting on a card that no longer fits is put away unsaved, and its
  conversation is told in one line, for example "Reading list changed, so
  the book form that was waiting here was put away: it held Pages, which the
  app no longer has."
- An **Undo** of a row's save from before the change no longer works:
  "Reading list was changed since, so that can no longer be undone."

### Undo last change

**Undo last change**, on the app's row when no changes are waiting on it,
opens a review of its own: "Undoing
the last change to Reading list would do this. Nothing has been changed
yet." **Approve** undoes it, and the list then says "Reading list is as it
was before its last change." **Don't undo**, or leaving any other way,
changes nothing.

An undo is itself a change. It goes back one change, and pressed again it
brings that change back. A field the undone change removed returns with its
values. Undoing the change that added a thing is refused once the thing has
rows, and it says how many.

### Describing a change

At the top of a working copy is **Describe the change**: "Say what should be
different, and Enio makes that change below for you to read. Or make it by
hand. Nothing changes in the app until you review it and approve." Type it,
for example "Add a rating to books", in 400 characters or fewer, and press
**Change**.

Whoever answers your conversations works it out: Enio's own model, unless
you have
[a cloud model turned on for chat](models.md#a-cloud-model-answers-the-conversation).
A line under the box says who, as it does for a new app, and there is
nothing to pick. With a provider a second line says what leaves: "This sends what you type here and the names of what this
app keeps (its things, their fields and their options) to …, with your key.
No record leaves this computer." The provider is asked once and billed to
your key. If it fails, or answers with something that is not a change, the
line says so and that Enio's own model was not asked instead.

Either way it
returns a short list of edits (add this field, rename that one) and not the
whole app again, so what you did not mention cannot change. The edits are
made on the working copy only: "Changed below. Read it through: nothing
changes in the app until you review it and approve." From there it is
**Review changes** and **Approve**, exactly as for a change made by hand.

It can add a field or a thing, rename a field, make one needed or not,
remove one, and add or rename an option. Asked for something that cannot be
done, it answers with why: "A field's kind cannot be changed. Add a new
field of the kind you want; the old one and its values stay." When the model
cannot work a change out: "Enio's model could not work out that change. Make
it by hand below." **Cancel** stops it, and so does leaving the editor.

How often a described change comes out as you meant it has not been measured
yet, on Enio's model or on a cloud one. The review is where you find out, before anything is changed.

## What an app is on disk

One folder per app, in `~/.enio/apps/`:

| File | Is |
|---|---|
| `app.json` | The definition: collections and their fields, views, the words that mean this app |
| `SKILL.md` | The guide the agent reads when a turn is in this app |
| `data.db` | The rows, a SQLite file |
| `design.json` | In an app made in the window: what you said in the editor. Enio writes the two files at the top from it |
| `layout.json` | How you arranged the app's window: what a view is drawn as, columns, the narrow list, a row's page. Not there until you arrange something, and deleting it puts the window back to how the app comes |
| `.versions/` | The app as it was before each change you approved, one numbered folder each. Nothing prunes them: putting a field back and Undo last change read from here |

Copy the folder to back an app up or move it to another machine. A folder
copied in by hand is listed at once, and its agent and tools join when Enio
next starts (adding one from the window needs no restart). A folder Enio
cannot read is listed under **Could not be read** with the reason, and is
never half-loaded.

Unfinished apps, and changes not applied yet, are kept beside the apps in
`~/.enio/apps/.drafts/`.

An app made in the window can be changed in the window for as long as its
`app.json` is what Enio wrote from its `design.json`. Edit either by hand
and the app goes on working, but the pencil is switched off and says why:
"Reading list's file was edited by hand, so it cannot be changed here." The
guide is different: a `SKILL.md` you edited by hand is left as it is by
every change, and the review says so when the change would otherwise have
rewritten it.

Enio also keeps one index of row titles across all apps, for finding a name
in a message. It is rebuilt from the app folders whenever it is out of step
with them, so the folders are the only thing to back up.

An app is described, not programmed. Fields come from a closed set of types
(text, long text, number, yes/no, date, choice, email, link, phone, a
reference to a row elsewhere, image, file), a view is a table over one
collection, and a formula is a short expression the harness works out
(`days(record.follow_up_on, today) >= 0`), never code that runs. An app
that names something outside that set is refused whole, with the reason.

### Apps working together

An app can use another by declaring it:

```json
"uses": [{ "module": "contacts", "access": "readwrite", "reason": "Each conversation is logged against a person in your Contacts." }]
```

That is the only way one app reaches another's rows, and `access` is
enforced: an app that declared `read` cannot change a row there. Follow-ups
uses Contacts this way, which is why a person added from Follow-ups shows
up in Contacts: it is the same row, kept in Contacts' file. An app you make
uses Contacts the same way when you tick **A person from your Contacts**.

## What is not there yet

- **Changing an app that came with Enio.** The pencil on Contacts is
  switched off: "Contacts came with Enio, and apps that came with Enio
  cannot be changed here yet." An app whose files today's Enio would write
  differently is left alone too, and says it "was made with an earlier Enio,
  and cannot be changed here yet."
- **Changing a kind once the app is added.** A field's kind, the order of
  the fields, what a thing and the app are called, what a thing is called
  by, and the app's icon, description, example and words are fixed from
  then on. A thing cannot be removed.
- **Going back more than one change.** Undo last change goes back one. The
  older versions are kept in the app's folder, and nothing in the window
  browses them yet.
- **Making or changing an app from chat or the terminal.** Both are done in
  the Apps window only.
- **The command-line agents** (Claude Code, Codex, Gemini CLI, Copilot) as
  who writes a draft or a described change, and **a writer of its own for
  apps**: who writes is who answers your conversations. There was a menu to
  pick another for one draft, and it was a second place to make the same
  choice.
- **Picture and file fields** in an app you make. **Contacts** is the only
  app one of yours can use.
- **More than one row from a step of an automation.** A step adds, changes
  or deletes one row. The row's Undo is under the step's output in the
  Automations editor, not on the app's page.
- **What an app does, from a cloud model.** A cloud model drafts what an
  app keeps and nothing else.
- **Bringing people in** from the Contacts app on your Mac or a connected
  account. Enio's Contacts is its own list.
- **Chart and calendar views**, and a gallery of pictures. A view is a
  table, a list, cards or a board, picked when you arrange the app.
- **Moving a card on a board.** A board shows which choice each row holds;
  dragging a card to another column does nothing. Open the row and change
  the choice there.
- **A board by anything but a choice field**: not by a person, a date or a
  tick.
- **Arranging from chat, the terminal or the app's own page**, and
  arranging which rows a view keeps or how it is sorted. Arrange is in the
  Apps list, and it picks a view's kind and orders columns and fields.
- **Mail using your Contacts.** The mail agent does not look names up there
  yet.

## For the curious

The agent that keeps your apps appears only when at least one app is added,
and it is one agent however many apps there are: see
[Agents and routing](agents.md#apps). An app adds no tool. The same four
serve every app, and for the turn they are described in that app's own
collections and fields.

No tool makes or changes an app either. New app, Add app, Approve and Put
back are presses in the window, and so is every draft a model writes: no
agent, automation or schedule can start one.

| Variable | Default |
|---|---|
| `ENIO_APPS_DIR` | `~/.enio/apps`: where your apps live |

The HTTP routes under `/apps` (list, add, remove, rows, views, the waiting
forms, drafts and changes) take the same bearer token as everything else.
See [Phone and remote access](remote-access.md) for what holding that token means.
