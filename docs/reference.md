---
title: Reference for developers
layout: default
nav_order: 23
---

# Reference for developers

What Enio is made of, part by part: its agents, their tools, the steps an automation can have, what notifies you, the apps, the window, and the HTTP paths. For how the parts meet on one request, read [How Enio fits together](how-it-fits.md) first.

This page is written from the code by `npm run reference` and is not edited by hand. A test fails when it is out of step, so a part added to Enio is added here in the same change.

Words: users see agents, automations and scripts; the code says specialists, pipelines and recipes.

## What one installation has

Read from `src/server.ts`.

`GET /capabilities` answers with what this installation has right now. It is what the window draws its menus from, and the place to ask what an installation can do. The tables on the rest of this page are what Enio can be; this is what one machine is.

| Key | What it holds |
|---|---|
| `tools` | Every tool registered right now, built in or from an MCP server. A tool this machine withholds is absent. |
| `skills` | The installed skills, by name and description. |
| `agents` | The agents a message can go to: the built-in ones, the keeper once an app keeps records, and custom ones. |
| `servers` | The MCP servers connected. |
| `files` | Files in the workspace an @mention can name. |
| `generated` | Which of those the open project made. |
| `attachments` | Files attached to conversations, kept apart from the workspace's own. |
| `voice` | Whether transcription and speech are available. |
| `camera` | Whether a picture from the window's camera can be read, and whether a vision model is on this computer to describe one. Absent on an agent that would drop the picture unread. |
| `avatar` | Whether a 3D head is installed and its form, which kind of face is shown (the 3D head or a photo face), and whether the face builder can open. |
| `project` | The project open now, or null. |
| `computerApps` | The apps on this computer that can open a file. |
| `apps` | Enio's own apps that have been added. |
| `memory` | Whether recall is searching by meaning or by keyword only. |
| `abilityCategories` | The groups the steps of an automation are sorted into. |
| `abilities` | Every step kind and launcher tile, each with whether it is available on this machine today. |

## Agents

Read from `src/specialists.ts`, `src/apps/keeper.ts`.

A message goes to exactly one agent, and no agent hands work to another. The code calls an agent a specialist. Each is the same model with its own prompt and its own tools, six at most.

| Agent | Takes | Tools |
|---|---|---|
| `researcher` | Questions about the outside world: news, current events, announcements, documentation, or anything needing a web lookup. | `web_search`, `web_fetch`, `browse`, `recall`, `weather`, `read_skill` |
| `coder` | Reading, writing, running, debugging or explaining code and files in the working folders. | `read_file`, `edit_file`, `write_file`, `run_command`, `search_code`, `read_skill` |
| `librarian` | Anything about the user themselves, their preferences, earlier conversations, the documents in their library, or finding a file on this computer by name. | `recall`, `remember`, `set_preference`, `library_search`, `find_file`, `read_skill` |
| `mail` | Anything about email — finding, summarising, sending — and files in the connected Google Drive: Docs, Slides, Sheets. | `search_email`, `read_email`, `send_email`, `search_drive`, `read_drive`, `read_skill` |
| `planner` | The user's calendar, schedule, appointments, todos, reminders, or looking up a contact's details. | `read_calendar`, `add_event`, `list_todos`, `add_todo`, `find_contact`, `read_skill` |
| `operator` | Creating or changing things in Mac apps: open an app, write a note, set a reminder or an alarm, check the screen, control Finder or Music, run a Shortcut. | `mac_recipe`, `open_app`, `propose_plan`, `take_screenshot`, `read_image`, `read_skill` |
| `generalist` | Conversation, reasoning, explanation, the user's saved automations, or anything that doesn't fit the others. | `recall`, `current_time`, `weather`, `read_image`, `read_skill`, `run_pipeline` |
| `keeper` | The person's own apps and the records in them. Absent until an app that keeps records is added; its description is written from what the apps hold. | `show_view`, `find_records`, `add_record`, `change_record`, `read_skill` |

A custom agent is one a person made (Agents in the window): a name, a description, a prompt and tools picked from the list below. It is stored in the data folder, not in the code.

## Tools

Read from `src/tool-traits.ts`.

Every built-in tool, registered on this machine or not. **Reads** is where its result comes from, **Acts** is whether a call can change something outside the reply, and **Makes** is what a call leaves behind. No agent holds both a tool that reads the web and a tool that acts.

| Tool | Held by | Reads | Acts | Makes |
|---|---|---|---|---|
| `read_skill` | researcher, coder, librarian, mail, planner, operator, generalist, keeper |  |  |  |
| `current_time` | generalist | live |  |  |
| `weather` | researcher, generalist | live |  |  |
| `remember` | librarian |  | yes |  |
| `set_preference` | librarian |  | yes |  |
| `recall` | researcher, librarian, generalist | memory |  |  |
| `read_file` | coder | files |  |  |
| `write_file` | coder |  | yes | document |
| `edit_file` | coder | files | yes | document |
| `list_dir` | no agent | files |  |  |
| `search_code` | coder | files |  |  |
| `find_file` | librarian | files |  |  |
| `library_search` | librarian | files |  |  |
| `read_image` | operator, generalist | files |  |  |
| `run_command` | coder |  | yes |  |
| `search_email` | mail | files |  |  |
| `read_email` | mail | files |  |  |
| `send_email` | mail |  | yes | email_draft |
| `search_drive` | mail | files |  |  |
| `read_drive` | mail | files |  |  |
| `read_calendar` | planner |  |  |  |
| `list_todos` | planner |  |  |  |
| `find_contact` | planner |  |  |  |
| `add_event` | planner |  | yes |  |
| `add_todo` | planner |  | yes |  |
| `take_screenshot` | operator |  | yes | image |
| `run_applescript` | no agent |  | yes |  |
| `mac_recipe` | operator |  | yes |  |
| `open_app` | operator |  | yes |  |
| `propose_plan` | operator |  | yes | plan |
| `run_pipeline` | generalist |  | yes |  |
| `show_view` | keeper | files |  |  |
| `find_records` | keeper | files |  |  |
| `add_record` | keeper |  | yes |  |
| `change_record` | keeper |  | yes |  |
| `web_search` | researcher | web |  |  |
| `web_fetch` | researcher | web |  |  |
| `web_fetch_rendered` | no agent | web |  |  |
| `browse` | researcher | web |  |  |

A tool held by no agent is not offered on a routed turn. Tools from an MCP server are not in this table; they are named after their server and given to the agents that list it.

## Steps of an automation

Read from `src/abilities.ts`.

A step is one agent turn. The code calls a step kind an ability, and an automation a pipeline. The same list is the launcher's tiles. A step is finished when it called the tools that are its work, never because it replied; a step with none is finished by its reply. Four steps ask no agent when they run: the harness shows a view, deletes a named row, runs what an app does, and runs the scripts a person tried for a step in an app on this computer, which the operator wrote in the editor.

What flows between steps is one of: `text`, `file`, `document`, `image`, `email_draft`, `url`, `plan`.

### Think

| Step | Id | Agent | Takes | Gives | Its work is | Notes |
|---|---|---|---|---|---|---|
| Summarize | `prompt` | `generalist` | text, document, image | text | its reply | not a launcher tile |
| Chat | `chat` | `generalist` | text | text | its reply |  |
| Ask a cloud AI | `ask-bigger-model` | `coder` | text, document | document | its reply |  |

### Find

| Step | Id | Agent | Takes | Gives | Its work is | Notes |
|---|---|---|---|---|---|---|
| Web search | `web-search` | `researcher` | text | text, url | one of `web_search`, `web_fetch`, `web_fetch_rendered`, `browse` |  |
| Search my project | `file-search` | `coder` | text | text, file | one of `search_code`, `read_file`, `run_command` |  |
| Find a file by name | `find-file` | `librarian` | text | text | `find_file` |  |
| My library | `library` | `librarian` | text | text | `library_search` |  |
| Shopping | `shopping` | `researcher` | text | text, url | its reply | needs clicking on web pages turned on |

### Make

| Step | Id | Agent | Takes | Gives | Its work is | Notes |
|---|---|---|---|---|---|---|
| Code | `develop-app` | `coder` | text, file | file, text | one of `read_file`, `search_code`, `run_command`, `write_file`, `edit_file` when it asks for work on the project; and one of `write_file`, `edit_file` when it asks for a change |  |
| Create document | `create-document` | `coder` | text, document | document, file | one of `write_file`, `edit_file` |  |
| Create image | `create-image` | `generalist` | text | image | its reply | not built yet |
| Create video | `create-video` | `generalist` | text | file | its reply | not built yet |

### Mail and calendar

| Step | Id | Agent | Takes | Gives | Its work is | Notes |
|---|---|---|---|---|---|---|
| Email | `read-email` | `mail` | text | text | `send_email` when it asks for a message; and one of `search_email`, `read_email`, `send_email`, `search_drive`, `read_drive` |  |
| Calendar | `calendar` | `planner` | text | text | one of `add_event`, `add_todo` when it asks to add something; and one of `read_calendar`, `list_todos`, `find_contact`, `add_event`, `add_todo` |  |
| Send email | `send-email` | `mail` | text, document | email_draft | `send_email` | not a launcher tile |

### This computer

| Step | Id | Agent | Takes | Gives | Its work is | Notes |
|---|---|---|---|---|---|---|
| Control my computer | `control-mac` | `operator` | text | plan, text | `open_app` when it asks to open an app; and one of `mac_recipe`, `propose_plan`, `take_screenshot` when it asks for anything else | needs desktop control turned on |
| Use a computer app | `computer-app` | none | text | text | the scripts a person tried, run as they stand | not a launcher tile; picked by a person, never composed; its scripts written by `operator` in the editor; runs only while safe scripts may run on their own; needs desktop control turned on |
| Screenshot | `screenshot` | `operator` | text | image, file | `take_screenshot` | needs desktop control turned on |
| Automate my house | `automate-house` | `operator` | text | text | its reply | needs the home MCP server |

### Remember

| Step | Id | Agent | Takes | Gives | Its work is | Notes |
|---|---|---|---|---|---|---|
| Search memory | `search-memory` | `librarian` | text | text | its reply | not a launcher tile; picked by a person, never composed |
| Remember | `remember` | `librarian` | text | text | one of `remember`, `set_preference` |  |

### Your apps

| Step | Id | Agent | Takes | Gives | Its work is | Notes |
|---|---|---|---|---|---|---|
| Use an app | `app` | `keeper` | text | text | one of `add_record`, `change_record` when it tells the app something; and one of `show_view`, `find_records` when it asks the app something | not a launcher tile |
| Show a view | `app-view` | none | text | text | done by the harness | not a launcher tile; picked by a person, never composed |
| Find rows | `app-find` | `keeper` | text | text | one of `show_view`, `find_records` | not a launcher tile; picked by a person, never composed |
| Add a row | `app-add` | `keeper` | text | text | `add_record` | not a launcher tile; picked by a person, never composed |
| Change a row | `app-change` | `keeper` | text | text | `change_record` | not a launcher tile; picked by a person, never composed |
| Delete a row | `app-delete` | none | text | text | done by the harness | not a launcher tile; picked by a person, never composed |
| Run an app | `app-run` | none | text | text | done by the harness | not a launcher tile; picked by a person, never composed |

## Notifications

Read from `src/notices.ts`.

A notification is raised by the harness and by nothing else: no tool raises one and no model decides to. The function is `notifyDesktop` in `src/heartbeat.ts`, on macOS only.

| Id | When | What it says | Raised in |
|---|---|---|---|
| `watch` | A watch was checked for the first time, or a later check found something new. | The watch's own report, cut to fit. | `src/heartbeat.ts` |
| `app-run` | An automation that an app owns ran on its schedule. Not for Run now, and not for an automation no app owns. | What the run's last step replied, or that it did not work, under the app's name. Written by the harness (runNotice in src/apps/owner.ts). | `src/tasks.ts` |
| `alarm` | An alarm or timer of Enio's own came due. One that came due while Enio was not running, or the computer was asleep, is said once as missed. | Alarm or Timer, with its label and its time, written by the harness from the row. The person set the time; no model chose it. | `src/alarms.ts` |
| `step-message` | An automation ran on its schedule and a mail step of it left a message waiting: a step the person set to tell them, or set to send without asking when the run could not send it. | The automation's name, who the message is to, and where to send it from, or why it was not sent. Written by the harness; the person chose the setting on the step. | `src/step-send.ts` |

## Enio's own apps

Read from `src/apps/design.ts`.

An app of Enio's own is a folder: what it keeps, its views and a guide. It adds no tool and no agent. The harness writes its files from a design a person edits.

### Kinds of field

| Kind | In the editor |
|---|---|
| `text` | Text |
| `long_text` | Long text |
| `number` | Number |
| `yes_no` | Yes / no |
| `date` | Date |
| `date_time` | Date and time |
| `choice` | Choice |
| `choices` | Several choices |
| `email` | Email |
| `web_address` | Web address |
| `phone` | Phone |
| `person` | Person |
| `belongs_to` | Belongs to |

### Views

A view is one of 6 templates, written whole by the harness: `all`, `recent`, `not_yet`, `due`, `last_per`, `quiet`.

## Apps on this computer

Read from `src/packs.ts`, `packs/README.md`.

A pack is a folder for one app on this computer: which app, the job it serves, and a short list of actions, each a script. A reading joins what `mac_recipe` chooses from and a change is a step kind of `propose_plan`, so a pack adds no tool.

| App | Pack | Job | Action | Does | Seen to work |
|---|---|---|---|---|---|
| Reminders | `reminders` | todos | `open_reminders` | reads | yes |
| Reminders | `reminders` | todos | `reminder` | changes | yes |
| Shortcuts | `shortcuts` | shortcuts | `list_shortcuts` | reads | yes |
| Shortcuts | `shortcuts` | shortcuts | `shortcut` | changes | not yet |

## Parts of the window

Read from `src/panels.ts`.

The parts of the window a reply may link to. A link is pressable only when its panel and view are on this list. Enio's own apps are two more destinations: `apps`, the list of them, and `app/<id>`, one of them.

| Panel | Called | Found at | Views |
|---|---|---|---|
| `accounts` | Accounts | Connections → Integrations | `add` |
| `connections` | Connections | Connections | `add`, `cloud`, `mcp`, `models` |
| `models` | Models | Connections → AI Models |  |
| `memory` | Memory | Memory |  |
| `agents` | Agents | Agents |  |
| `skills` | Skills | Skills |  |
| `automations` | Automations | Automations |  |
| `projects` | Projects | Projects |  |
| `notes` | Notes | Notes |  |
| `history` | History | History |  |
| `files` | Files | Files |  |
| `train` | Train my model | Train my model, in the top bar |  |
| `avatar` | Avatar | the face button in the status bar |  |
| `settings` | Settings | the gear in the status bar | `add` |

## HTTP paths

Read from `src/server.ts`, `src/routes/index.ts`.

Every path but `/ping` needs the bearer token, on loopback too. The paths are grouped here by their first segment; a group's methods and bodies are in the file beside it.

| Paths under | For | In |
|---|---|---|
| `/accounts` | Connected accounts. | `src/routes/accounts-routes.ts` |
| `/agents` | The agents, custom agents, and the skills pinned to one. | `src/server.ts` |
| `/alarms` | Enio's own alarms and timers: what is set, one set for a moment or from words, Cancel, and Stop for one that is ringing. The requests and answers are in docs/alarms.md. | `src/routes/alarms-routes.ts` |
| `/apps` | Enio's own apps: rows, forms waiting to be saved, drafts, changes, versions, what an app does by itself. | `src/routes/apps-routes.ts`, `src/routes/computer-apps-routes.ts` |
| `/assets` | What Enio made, each with the request that made it. | `src/routes/assets-routes.ts` |
| `/automation` | Whether scripts marked safe may run without asking. | `src/server.ts` |
| `/avatar` | The face: the 3D head's file, the photo faces a person made and their pictures, which one is shown, the face builder's page, and the prompts for a face's pictures with the press that has an image provider make one. | `src/routes/avatar-faces-routes.ts`, `src/routes/avatar-routes.ts` |
| `/camera` | The agent's part of the window's camera switch: what a picture is read as now, and the vision model started when the camera is turned on and stopped when it is turned off. It takes no picture; the camera is the window's. | `src/routes/camera-routes.ts` |
| `/capabilities` | The live inventory described above. | `src/server.ts` |
| `/cloud` | Cloud models: whether a key is held (never the key), which model answers, a send a person pressed, and whether one answers the conversation. | `src/routes/cloud-routes.ts` |
| `/commands` | Shell commands still running in the background: a list and a stop. | `src/server.ts` |
| `/computer` | The apps on this computer that open a file, and the ones a step of an automation may be in. | `src/routes/computer-apps-routes.ts`, `src/routes/computer-step-routes.ts` |
| `/conversations` | Past conversations, their messages and attachments, and the account one uses. | `src/routes/accounts-routes.ts`, `src/server.ts` |
| `/data` | A person's own data: what is here by group, an export of the ticked groups to a zip, the review of a zip, and a load from one. The main key only; a device's key is refused. | `src/routes/data-routes.ts` |
| `/devices` | Paired devices (a phone): the list, pairing one, removing one, and the address they are told. The main key only; a device's key is refused. | `src/routes/devices-routes.ts` |
| `/files` | Stored files: a list, a delete, and a picture's bytes for a client with no bridge to the disk. | `src/routes/files-routes.ts`, `src/server.ts` |
| `/handoffs` | Hand-offs to a bigger model. | `src/routes/handoffs-routes.ts` |
| `/health` | Up, and how many tools are registered. | `src/server.ts` |
| `/lessons` | Train my model: the lessons and what is known of each on the model that is running, a practice conversation, a lesson made from a reply, and the check that asks Enio's own model. Under `/lessons/learn`, Learn how: what to offer under a reply that did nothing, the press that asks a cloud model how, and saving the plan that then ran. | `src/routes/learn-routes.ts`, `src/routes/lessons-routes.ts` |
| `/library` | The library of the person's own documents. | `src/routes/library-routes.ts` |
| `/machine` | What is on this computer, job by job. | `src/server.ts` |
| `/mcp` | MCP servers. Every write rebuilds the tool registry. | `src/server.ts` |
| `/meetings` | Meeting recordings. | `src/routes/meetings-routes.ts` |
| `/memory` | What memory holds: facts, preferences, gaps, summaries, the graph. | `src/routes/memory-routes.ts` |
| `/model` | Which model answers: reading it, switching, downloading and deleting one. | `src/server.ts` |
| `/notes` | Enio's notes. | `src/routes/notes-routes.ts` |
| `/outbox` | Messages written and waiting for a person to send. | `src/routes/outbox-routes.ts` |
| `/packs` | The app packs and each one's switch. | `src/server.ts` |
| `/permissions` | Which macOS grants Enio holds. | `src/server.ts` |
| `/personality` | Enio's manner. | `src/routes/personality-routes.ts` |
| `/ping` | Whether the agent is up. The one path that needs no token, and it says nothing else. | `src/server.ts` |
| `/pipelines` | Automations: saving, drafting from words, revising, running, stopping, past runs, and writing and trying the scripts of a step in an app on this computer. | `src/routes/automation-author-routes.ts`, `src/routes/computer-step-routes.ts`, `src/server.ts` |
| `/plans` | Computer plans: the pending ones, testing a step, revising, approving, saving as a script. | `src/routes/plans-routes.ts` |
| `/project` | The project open now, and closing it. | `src/server.ts` |
| `/projects` | Projects: making, changing, opening, attaching folders. | `src/server.ts` |
| `/recipes` | Scripts: the built-in ones and the ones a person saved. | `src/server.ts` |
| `/screen` | Where Enio works: on the person's screen or on a hidden screen of its own, what is on the hidden one, and Bring here. | `src/routes/screen-routes.ts` |
| `/sending` | Whether a person's Send works on this computer: the switch read, and set. Turning it on takes the main key; a device's key is refused. Nothing is sent from here. | `src/routes/sending-routes.ts` |
| `/settings` | The desktop control switch. | `src/server.ts` |
| `/skills` | Skills and their source. | `src/routes/skills-routes.ts` |
| `/tasks` | Schedules, the machinery under an automation's schedule. | `src/routes/tasks-routes.ts` |
| `/teach` | A reply put to a bigger model: writing the file, and reading what the answer says about the turn. | `src/routes/teach-routes.ts` |
| `/v1` | The OpenAI-shaped paths: a turn (/v1/chat/completions), the model list, transcription and speech. | `src/server.ts` |

## Adding something

Read from `CLAUDE.md`.

| To add | Where | The rule |
|---|---|---|
| A tool | `src/tools/`, `src/tool-traits.ts`, `src/tools/index.ts`, `src/specialists.ts` | Define it, give it a row of traits (the build fails without one), register it, and give it to exactly one agent, which stays at six tools or fewer. Withhold it when what it needs is not configured. |
| An agent | `src/specialists.ts`, `src/routing-fast.ts`, `docs/agents.md`, `docs/images/fits-request.svg` | Six tools at most, and never a tool that reads the web beside one that acts. It needs an example in the router's prompt or it is never reached, a row in the agents page, and a box in the map. |
| A step of an automation | `src/abilities.ts`, `scripts/step-bench.mjs` | One entry: the agent it runs under, what it takes and gives, and the tools that are its work. Replay the bench and read the replies before changing what counts as done. |
| An app on this computer Enio can act in | `packs/`, `packs/README.md` | A folder, not a tool: the manifest and one script per action. It adds to what mac_recipe and propose_plan already offer. |
| An app of Enio's own | `examples/apps/`, `src/apps/design.ts`, `src/apps/schema/` | A folder that validates, or a design made in the window. No tool, no agent and no router entry: the keeper serves every app. |
| A kind of field or view for apps | `src/apps/design.ts`, `src/app-versions.test.ts` | It must leave what the compiler writes for apps already made as it is. The fixture says whether it did. |
| A part of the window a reply may open | `src/panels.ts`, `desktop/renderer/src/lib/panels.js` | A row in both lists; a test holds them to each other. |
| An HTTP path | `src/routes/`, `src/routes/index.ts`, `src/cors.ts`, `docs/remote-access.md` | A file per feature, tried after the token check. A new first path segment needs a row in ROUTE_AREAS in src/reference.ts, and anything that changes who can do what belongs in the remote access page. |
| Something that notifies the person | `src/notices.ts`, `src/heartbeat.ts` | A row saying when and what it says. No tool raises one and no model decides to. |
| A kind of capability nothing here lists | `src/reference.ts`, `CLAUDE.md` | Put it in a closed table in the code, add a section to this page that reads the table, and run npm run reference. No test can catch this one, so it is a rule. |

## Not on this page yet

- The body each HTTP path takes and answers with. The paths are grouped above; their shapes are in the source file named beside each group.
- The events of a streamed turn and of an automation run (RunEvent in src/pipelines.ts, Widget in src/types.ts).
- The requests the harness reads off the words and answers with no model: opening a part of the window, how to connect something, where a note goes, a reminder, running an app by name. Each is a grammar in a file of its own (src/panels.ts, src/setup-help.ts, src/note-home.ts, src/reminders.ts, src/apps/run-ask.ts) and there is no one list of them.
- The `enio` commands of the terminal (src/index.ts; `enio help` lists them).
- The cloud providers a hand-off can use, and which of them can answer a conversation (API_TARGETS in src/cloud.ts; src/cloud-chat.ts for the request each is sent).
- The models Enio offers to download, and which of its two runtimes serves each (CATALOGUE in src/model-catalogue.ts; src/llama-runtime.ts for the one llama.cpp serves). They are in [Models](models.md), which a test holds to the list.
- Environment variables, which are in [Configuration](configuration.md).
