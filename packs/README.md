# App packs

One folder per app. A pack says how the app is found on this computer, what
Enio can do in it, and how to use it. `src/packs.ts` loads these and holds the
reasons; `DECISIONS.md` ("App packs") holds what was considered and declined.

Only the packs in this folder are loaded. A pack written by somebody else is
a script that runs as the person, so that door is not open yet.

```
reminders/
  pack.json           the app, the job it serves, its actions
  open.applescript    one script per action
  add.applescript
  SKILL.md            optional: how to use the app, for the model
```

## pack.json

```json
{
  "pack": 1,
  "id": "reminders",
  "name": "Reminders",
  "job": "todos",
  "app": { "macos": ["Reminders.app"] },
  "asks": "The first time, macOS asks whether Enio may control Reminders.",
  "words": ["reminder", "reminders", "remind", "remind me"],
  "actions": [ … ]
}
```

| Field | What it is |
|---|---|
| `pack` | The format. `1` is the only one. |
| `id` | The folder's name. |
| `job` | Which row of **Settings → This computer** the app is a home for: `notes`, `calendar`, `todos`, `mail`, `contacts`, `files`, `browser`, `editor`, `screen`, `shortcuts`. |
| `app` | How the app is found: bundle names on macOS. |
| `asks` | What the system itself asks the first time, in a sentence. |
| `words` | Whole words that say a message is about this app. Needed only with a `SKILL.md`. |
| `actions` | Up to six. |

A pack adds no tool. Its readings join the list `mac_recipe` chooses from, and
its changes are step kinds of `propose_plan`.

## An action that reads

```json
{
  "name": "open_reminders",
  "does": "reads",
  "summary": "Reminders not yet completed, with the day each is due",
  "can": "read open reminders, sorted by the day each is due",
  "checked": "Run once on a real Reminders, counts only.",
  "script": "open.applescript",
  "shape": "due-by-day",
  "note": "…said above the result, for the model that answers from it…"
}
```

| Field | What it is |
|---|---|
| `summary` | For the model: the line it picks the reading by. Up to 120 characters. |
| `can` | For the person: what Enio can do, as the This computer page says it. |
| `checked` | How this was seen to work. Left out, the page says "not yet checked to work". |
| `script` | A file of this folder. A reading takes no arguments and changes nothing. |
| `shape` | Optional. What the harness makes of the raw result before the model sees it. |
| `note` | Optional. Up to 400 characters. |

Shapes are code in the harness, because each is arithmetic the model gets
wrong; a pack can only name one.

| Shape | The script returns | The model is given |
|---|---|---|
| `due-by-day` | One row per item: `YYYY-MM-DD HH:MM`, a tab, the name. `-` for no date; `?` when dates could not be read. | The items under headings by day, with "none" written out. |

## An action that changes

```json
{
  "name": "reminder",
  "does": "changes",
  "noun": "reminder",
  "summary": "Set a single reminder, with or without a day and a time",
  "can": "set a reminder",
  "script": "add.applescript",
  "args": [
    { "name": "title", "type": "text", "key": "reminder", "description": "…" },
    { "name": "date", "type": "date", "key": "when", "optional": true, "description": "…" },
    { "name": "list", "type": "text", "key": "list", "optional": true, "description": "…" }
  ],
  "example": { "summary": "remind to call Tom", "reminder": "Call Tom", "when": "today 5pm" },
  "plan": "Add a reminder{{#list}} to the {{list}} list{{/list}} in Reminders",
  "step": "Remind: {{title}}{{#date}}, {{date}}{{/date}}{{#list}}, in the {{list}} list{{/list}}",
  "grammar": "reminder",
  "drops": ["remind me to", "reminder"]
}
```

A change is never run by Enio. It becomes one step of a plan, and a plan runs
when a person approves it.

| Field | What it is |
|---|---|
| `noun` | What one of these is called, for a refusal ("the reminder's time could not be read"). |
| `args` | Up to four. The first is text and is the step's own key. `type` is `text`, `date` or `number`; one date at most. `key` is what the model writes it under on a plan step, and may not be a key a step already has. |
| `from` | On an argument, optional: the name of a reading of this pack that returns one name a line. The text must then be one of those names. See "A name the app already has". |
| `example` | A step as the model should write it. Shown in the plan tool's schema. |
| `plan`, `step` | The plan's sentence and the step's, as templates. |
| `grammar` | Optional. A harness grammar that reads a whole message as this action with no model round. The action must declare exactly the arguments the grammar gives. |
| `drops` | Lead-ins the model writes into the text that are not part of it. Literal words. |

A date is read by the harness wherever the model put it, in its own key or in
the text, and one it cannot read is refused. A repeating one is refused too.

## A name the app already has

Some text is not the person's to make up or the model's to compose: the name
of a shortcut is whatever the Shortcuts app calls it. An argument says so
with `from`:

```json
{ "name": "name", "type": "text", "key": "shortcut", "from": "list_shortcuts", "description": "…" }
```

Before the step is compiled the harness runs that reading and looks for the
name the model wrote among its rows. The same name passes, however it was
cased or quoted, and what goes into the script is the app's own spelling. Any
other is refused with the names to copy from, and nothing is proposed. So is
a list that could not be read: the run needs the same access the reading
does.

Never a near match. A step made this way ends in something running, and
"Dark Mode" is one word from both "Dark Mode On" and "Dark Mode Off".

The reading named has no `shape`, and an action that has a `grammar` cannot
use `from`: a grammar's plan is proposed with no reading run first.

## A script

The script is the file with the values put in. The model never writes any of
it.

| Tag | Becomes |
|---|---|
| `{{title}}` | The value. Text is an AppleScript string, quoted, on one line. A number is its digits. A date is the name of a variable (`theDate` for an argument called `date`) that the harness sets above the script, from numbers. |
| `{{#list}} … {{/list}}` | Kept when the value was given. |
| `{{^list}} … {{/list}}` | Kept when it was not. |
| `{{#date.timed}} … {{/date.timed}}` | Kept when a time was said. |
| `{{#date.allday}} … {{/date.allday}}` | Kept when only a day was said. |

Sections do not nest. What a person approves is the result, so a section that
does not apply is not on the sheet. A list inside a list is written `{ {a} }`,
since `{{a}}` is a tag.

No script may call `do shell script`: a quoted string is safe in AppleScript
and not in a shell command.

## SKILL.md: what the tools cannot say

Optional. The skill format: front matter with `name` (the pack's id) and
`description`, then the text. Up to 700 characters, because it goes into the
prompt whole.

It is not a line in the skill catalogue for the model to pick and fetch. When
a message holds one of the pack's `words`, as a whole word, the harness puts
the text in the role of the agent that holds `mac_recipe` or `propose_plan`,
for that turn. On every other turn it costs nothing.

Write only what the tool descriptions cannot say, which is mostly the limits:
what cannot be done to the app from here, and to say so. Do not say how to
call a tool, and do not show a call. The first Reminders guide showed the
step as an example and the model sent that example as the whole call, with
no `steps`; a second wording without the example did the same. The one that
ships says nothing about how, and setting a reminder was untouched by it.

Replay it before it ships, with and without, on requests it is for and
requests it is not for, more than once. The Reminders numbers are in
`DECISIONS.md`.

## Turning an app off

```sh
enio packs                 # what is installed, and on or off
enio packs off reminders   # Enio stops using the app
enio packs on reminders
```

Off means withheld everywhere: the reading leaves the list, the step kind
leaves the plan tool, the grammar reads nothing, and the This computer page
says the app is turned off. A pack is on until the person turns it off.

## Before a pack ships

- `npm test`: `src/packs.test.ts` loads every pack here, compiles every
  script with `osacompile`, and checks that a reading changes nothing.
- A reading is run once on a real machine. A change is run once, with the
  person's yes, and undone.
- Requests for it are replayed on the model and the replies read, in several
  phrasings. One phrasing passing is how a fix looks finished and is not.
- `checked` says what of that was done. Until it does, the page says so.
