---
title: How Enio fits together
layout: default
nav_order: 3
---

# How Enio fits together

Follow one request from the moment you type it to where its result ends up.
Everything else in Enio hangs off that path: what you can add to a message,
which agent takes it, what stops to ask you, and what is kept afterwards.

In the figures a blue outline marks the path every request takes, an amber box
is something that stops and waits for you, and a grey box is set up once. Each
figure opens at full size when you click it.

## One request, start to finish

<div style="overflow-x: auto">
<a href="images/fits-request.svg"><img src="images/fits-request.svg" alt="One request through Enio: where it starts, which agent takes it, what comes back, what waits for you, and where the result ends up." style="min-width: 1040px; max-width: none"></a>
</div>

Read it top to bottom. A message goes to exactly one agent, and no agent hands
work to another. Reading agents answer straight away. The mail agent writing a
message, the operator changing this Mac, and a job for more than one agent each
stop on a card instead, and nothing happens until you press the button. Naming
an agent with `@agent` skips the router. More in [Agents and routing](agents.md)
and [Chatting](chatting.md).


## Three things wait for your yes

<div style="overflow-x: auto">
<a href="images/fits-waiting.svg"><img src="images/fits-waiting.svg" alt="Three things stop and wait for you: a message, a change on this computer, and a job for more than one agent." style="min-width: 1040px; max-width: none"></a>
</div>

The three rows are the amber cards from the first figure. Each one shows you
exactly what will be sent or run before it happens, and the outcome is written
back into the conversation afterwards. In the terminal the same choices are
`/send` and `/drop` for a message, and `/run` (prints the steps), `/run ID`
(runs them) and `/discard` for a plan. More in [Accounts](accounts.md),
[Controlling your computer](mac-control.md) and
[Launcher and automations](pipelines.md).


## What runs without you

<div style="overflow-x: auto">
<a href="images/fits-automations.svg"><img src="images/fits-automations.svg" alt="An automation is made, run once, saved, and then started three ways; a watch only speaks when something changed." style="min-width: 1040px; max-width: none"></a>
</div>

In the app an automation has to run before it can be saved, and run
successfully before it can be scheduled; from the terminal one command makes
and schedules it. A run never sends mail: the message it wrote waits for you. A
watch notifies on its first check, and after that only when something changed.
More in [Launcher and automations](pipelines.md) and [Watches](watches.md).


## What Enio keeps

<div style="overflow-x: auto">
<a href="images/fits-memory.svg"><img src="images/fits-memory.svg" alt="A conversation becomes a transcript, then facts, then a graph; what you tell Enio and what it could not answer feed the same memory." style="min-width: 1040px; max-width: none"></a>
</div>

The transcript is what is true; facts, summaries and the graph are worked out
from it and can be rebuilt. Discarding a conversation asks whether to Keep or
Forget the facts learned from it. A recorded meeting enters memory the same way,
as its transcript and summary. The rows of an [app](apps.md) are kept apart
from all of this, in the app's own folder. More in [Memory](memory.md),
[Notes](notes.md), [Assets](assets.md) and [Document library](library.md).


## Every feature, and how to reach it

Grouped by area. Each row says what the feature does, where to click
or what to type, and what has to be switched on or connected first. **You:**
marks the part that waits for you. A feature that belongs to two areas is
listed in both. This is an index: the page named under each heading has the
detail.

[Chat](#chat) · [Voice, face and meetings](#voice-face-and-meetings) · [Agents and routing](#agents-and-routing) · [Skills](#skills) · [Connections](#connections) · [Models and cloud hand-off](#models-and-cloud-hand-off) · [The web](#the-web) · [Your computer](#your-computer) · [Automations, schedules and watches](#automations-schedules-and-watches) · [Accounts, mail and calendar](#accounts-mail-and-calendar) · [Memory](#memory) · [Notes, files and assets](#notes-files-and-assets) · [Apps](#apps) · [Projects and code](#projects-and-code) · [Remote access](#remote-access) · [Install, add-ons and switches](#install-add-ons-and-switches)

### Chat

More in [Getting started](getting-started.md), [Launcher and automations](pipelines.md), [Chatting](chatting.md), [Troubleshooting](troubleshooting.md), [Accounts](accounts.md), [Controlling your computer](mac-control.md).

| Feature | What it does | How to reach it |
|---|---|---|
| **Desktop app** | Chat in a window; it starts the model and the agent, then opens chat. | `npm run desktop`, or `cd desktop && npm start`; type in the message box and send with the arrow.<br>**Needs:** Enio installed with `bash install.sh`. |
| **Terminal chat** | Chat in a terminal; `→ coder` shows the agent picked and `⚒` lines show tools running. | `enio start` (or `node dist/index.js start`), then type at the `›` prompt; Ctrl-C stops it.<br>**Needs:** Enio installed; the installer creates the `enio` command. |
| **Launcher tiles** | A new chat shows every ability as a tile; picking one pins its agent and suggests three prompts. | New chat: click a tile, then type or click a suggestion under *Try saying*; **← All abilities** goes back.<br>**Needs:** Greyed tiles need setup first; tiles marked *soon* are not features.<br>**You:** Nothing sends until you send it. |
| **Agent chip** | The chip above a reply names the agent that answered; one-word messages stay with the current agent. | Automatic: read the chip above a reply, such as `@researcher` or `@coder`. |
| **@agent mention** | Sends one message to the agent you name, skipping the router. | Start the message with `@` and the agent, e.g. `@coder why does this fail`. |
| **/skill** | Runs a skill you name; its text is given whole instead of the model deciding to fetch it. | Type `/` and the skill's name, e.g. `/commit-message`.<br>**Needs:** A skill of that name installed. |
| **@file mention** | Attaches a workspace file to the message, whole. | Type `@` and the file's path in the message, e.g. `summarise @notes/plan.md`.<br>**Needs:** File in the workspace; notes in `.notes/` cannot be mentioned. |
| **@server mention** | Allows one MCP server's tools for this one turn. | Start the message with `@` and the server's name, e.g. `@github what changed this week`.<br>**Needs:** An MCP server of that name connected. |
| **Tab completion and hints** | Tab completes skills, agents, MCP servers and files; a mention that matches nothing is reported as a hint. | Press Tab after `/` or `@` while typing. |
| **Attach to one message** | Attaches a file or image to one message; a PDF's text is extracted, unreadable files are named so. | The paperclip menu in the composer, drag the file in, or paste an image. |
| **Add to conversation…** | Keeps a folder or file readable for the whole conversation, addressed by its alias. | **Add to conversation…** in the composer's paperclip menu; a chip above the composer shows it, × detaches.<br>**Needs:** Refuses `/`, your home folder and Enio's own data.<br>**You:** You pick the folder or file by hand. |
| **Image reading** | A vision model describes an attached image; without one, OCR reads its text and Enio says so. | Attach or paste an image. For descriptions: `enio vision --install` once, then `enio vision --serve`; `enio vision` reports readiness.<br>**Needs:** Vision model is optional; OCR needs nothing. |
| **Open an attachment** | Opens an image viewer, a document reader, or a PDF in a window of its own. | Click any attachment in the thread; arrow keys step through that conversation's files. |
| **Tool badges** | Badges above a reply show the tools that ran, with a count when one ran more than once. | Read them above the reply, e.g. `browse ×3`; an MCP tool reads `demo · echo` with a plug icon. |
| **Sources** | Lists every page and file the turn read, once each; failed fetches are never listed. | **Sources** under the reply: a page opens in your browser, a file opens in the viewer. |
| **Grounding notice** | Flags emails, phone numbers, URLs, figures and names in a reply that the turn's sources do not hold. | Automatic notice under the reply: *"Not found in this turn's sources: … These may be invented."*<br>**Needs:** Only on turns that read files, tool results or attachments. |
| **Account notice** | A line under a mail or calendar reply says whose account was read, searched or sent from. | Automatic, e.g. "Searched your account work (…)" or "Sent from Enio's own account".<br>**Needs:** A connected account. |
| **Honest-reply checks** | A reply that claims an action no tool ran, is empty, or repeats is retried, then replaced honestly. | Automatic. If it happens, say **"propose a plan to …"** or use `@agent` to force another agent. |
| **Follow-up questions** | Completes a research follow-up from the conversation before searching, using only words already said. | Automatic. Open the search badge to see the words searched; say the subject if it was misread.<br>**Needs:** Does not always catch a follow-up. |
| **Try again** | Asks your last request again as written, without showing the model the answer that missed. | Type "try again", "retry" or "one more time"; a line above the reply names the request.<br>**Needs:** Only when the first try changed nothing. |
| **Jump to latest** | The thread follows a reply as it arrives, until you scroll up to read back. | **Jump to latest** appears while you are scrolled away; sending a message also returns to the bottom. |
| **/think** | Shows the model's reasoning. | Type `/think` in the terminal chat. |
| **Memory commands** | Save a liked answer as an example, keep standing instructions, and show what memory holds. | In the terminal chat: `/good`, `/pref "be concise"`, `/pref` to list, `/unpref 3` to remove, or `/stats`. |
| **/clear and /quit** | `/clear` forgets this conversation, not what is on disk; `/quit` exits and folds it into memory. | Type `/clear` or `/quit` in the terminal chat. |
| **/send and /drop** | Sends or discards the message Enio wrote in this conversation, where there is no card. | Type `/send` or `/drop` in the terminal chat.<br>**Needs:** `ENIO_EMAIL_SEND=1` for sending; off by default.<br>**You:** You type `/send` yourself. |
| **/run and /discard** | Prints the proposed plan's exact steps, runs it, or drops it, where there is no card. | In the terminal chat: `/run` prints the steps, `/run ID` runs it, `/discard` drops it.<br>**Needs:** A plan Enio proposed; desktop control on, macOS only.<br>**You:** You type `/run ID` to run it. |
| **Plan from chat** | A request that needs more than one agent is answered with a plan and a card. | Join two things needing different agents ("and", "then"), or start with `plan:`; start with `@agent` to skip.<br>**Needs:** On by default; `ENIO_FLOW_PLANS=0` turns it off.<br>**You:** Nothing runs until you press **Run**. |
| **Plan card** | Where a chat plan is reviewed, changed, run, stopped and kept as an automation. | On the card: **Edit** opens the canvas, **Use in chat** returns; **Run**; **Stop**; **Save** once it has run.<br>**Needs:** An edit you did not run is not kept.<br>**You:** Press **Run** on the card. |
| **Plan outcome** | After a plan runs, the thread lists each step, what it said or printed, files made and failures. | Appears as the next reply; a follow-up message can build on it. |
| **Open a panel by asking** | A sentence in chat opens Connections or Settings directly. | Type "connect my gmail" or "open accounts" for Connections; "open settings" for Settings. |
| **Asked how to connect an account** | A question about connecting Gmail, a calendar or a Google account is answered with the steps and a button that opens the place. | Type "how do I connect Google Calendar?"; the button under the reply opens Connections where an account is added, or Settings for Enio's own.<br>**You:** You connect the account in the panel; the button only opens it. |
| **Conversation's account** | Picks which connected account a conversation uses; the conversation keeps the choice. | Say "use my work email" or "switch to Enio's account".<br>**Needs:** A connected account. |
| **"My" and "your" mail** | For one message, "your" inbox reads Enio's account and "my" inbox or calendar reads yours. | Type "check your email", "check my email" or "what's on my calendar".<br>**Needs:** Reading mail and calendar only; roundabout phrasings can be missed. |
| **Conversation history** | Restarting restores your thread; past conversations can be reopened or discarded. | The history icon in the status bar; restored history is marked **earlier conversation · 2h ago**.<br>**You:** Discarding asks **Keep** or **Forget** for its facts. |
| **Delete several conversations** | Deletes several past conversations at once, after a confirmation that names every one. | In the history list, hover a row and tick its checkbox; the bar offers *Select all*, *Clear*, *Delete*.<br>**You:** Confirm the list; choose Keep or Forget. |
| **Server status** | The app checks the model server and the agent every few seconds and reports either going down. | Read the status bar; by hand, `curl -s localhost:8080/v1/models` and `curl -s localhost:8787/ping`. |
| **Inspector** | A trace of every turn: the agent picked, what memory retrieved, each tool call and timing. | `enio inspect` in a terminal; the model server's log is `~/.enio/model-server.log`.<br>**Needs:** The inspector UI, installed with `enio addons`. |

### Voice, face and meetings

More in [Chatting](chatting.md), [Avatar](avatar.md), [Meetings](meetings.md).

| Feature | What it does | How to reach it |
|---|---|---|
| **Spoken replies** | Reads replies aloud a sentence at a time as they arrive, or one reply on its own. | Speaker toggle in the composer for every reply; speaker button under a reply; stop button or Escape stops.<br>**Needs:** Nothing to install: the voice is built in, and its model is fetched the first time something is read aloud. `ENIO_TTS=off` turns reading off. |
| **Dictation** | Speaks your message into the message box instead of typing it. | The microphone in the message box dictates into the box; the arrow sends it.<br>**Needs:** Speech recognition: `enio voice --install`, `enio addons add voice`, or a click on the dimmed microphone.<br>**You:** You press the arrow to send. |
| **Avatar** | A 3D face that mouths replies and wears a mood; turning it on turns **Read replies aloud** on. | Click the face button in the status bar, or type "open avatar" or "show your face".<br>**Needs:** Off by default; needs a face file; lip-sync is approximate and English. |
| **Face window** | The face sits as a thumbnail over the thread and can become a side panel. | Hover the thumbnail to expand it into a side panel, shrink it back, or hide it.<br>**Needs:** The avatar turned on. |
| **Install the default face** | Downloads the default head, a 21 MB file, into `~/.enio/avatar/`. | `enio addons add avatar`, or the *Set up* button in the empty thumbnail.<br>**Needs:** The default head is not published yet; bring your own meanwhile. |
| **Bring your own face** | Uses a GLB file of yours as the face, shows what is installed, or removes it. | `enio avatar use ~/Downloads/me.glb`; `enio avatar body F`; `enio avatar`; `enio avatar remove`; or `ENIO_AVATAR=/path/to/face.glb`.<br>**Needs:** GLB with `Armature` rig, ARKit and Oculus viseme shapes, no compression. |
| **Build a face yourself** | One Blender command builds the default head from MakeHuman's CC0 assets. | `/Applications/Blender.app/Contents/MacOS/Blender -b -P scripts/avatar/build-enio-head.py -- ~/enio-head.glb`<br>**Needs:** Blender 4.2 or later with MPFB; about 330 MB downloaded once. |
| **Talk** | A spoken conversation: you speak, Enio transcribes, answers aloud, then listens again. | Press **Talk** at the bottom of the face's window; click the pill to interrupt, × to end.<br>**Needs:** Speech recognition (`enio voice --install`) and Microphone access; the voice is built in. |
| **Talk status pill** | Shows whose turn it is, and says *no sound* when the microphone hears nothing. | Read the pill: *listening*, *transcribing*, *thinking*, *speaking*; three bars move while it hears you. |
| **Talk without a face** | The same spoken conversation when no face is installed. | The waveform button beside the speaker toggle in the message box.<br>**Needs:** Speech recognition (`enio voice --install`); the voice is built in. |
| **Face reactions** | The face looks at you, glances up while thinking, looks down during tools and closes its eyes idle. | Automatic while the face is shown.<br>**Needs:** The avatar turned on. |
| **Mood** | Each reply gets one of four moods, neutral, happy, sorry or unsure, which the face wears. | Automatic; it comes back when you reopen a conversation. `ENIO_MOOD_MARGIN` (0.03) sets how clear a match must be.<br>**Needs:** The avatar turned on. |
| **Record a meeting** | Captures a meeting through the computer's microphone; the rest is automatic once you stop. | The record button in the status bar, or the **Record a meeting** tile; press again to stop.<br>**Needs:** `enio voice --install`; microphone only, a headphones call's other side is missed.<br>**You:** You press record and stop. |
| **Meeting note** | Transcribes locally and writes a summary of decisions, action items and open questions as a markdown file. | Opens beside the chat as `meeting-<date>.md`; edit, Save a copy, Show in Finder or Discard to Trash. |
| **Verify section** | Lists anything the summary states that the transcript does not support, for you to check. | Read *Verify (not found in transcript)* inside the meeting note. |
| **Silent or cut-short recordings** | A silent recording says so and is not summarised; a crash finishes the meeting with what was captured. | Automatic; the meeting file says nothing intelligible was recorded, or notes the early end. |
| **Meetings list** | Lists the meeting notes in your workspace and in the open project, by topic and date. | The **Notes panel** (notebook icon, status bar), **Meetings** section; click one to open it in the canvas. |
| **Ask about a meeting** | The transcript and summary enter memory, so later conversations can answer questions about a meeting. | Ask in any later chat, e.g. "what did we decide about the budget last week".<br>**Needs:** A recorded meeting. |

### Agents and routing

More in [Agents and routing](agents.md), [Accounts](accounts.md), [Chatting](chatting.md), [Launcher and automations](pipelines.md), [Configuration](configuration.md), [Models](models.md).

| Feature | What it does | How to reach it |
|---|---|---|
| **Automatic routing** | Every message goes to exactly one agent, which sees only its own tools. | Just send a message; the choice shows as `→ coder`, or a chip like `@researcher` above the reply.<br>**Needs:** On by default. |
| **generalist agent** | Handles conversation, reasoning, running your saved automations, and anything else. | Routed automatically or `@generalist`. Holds `recall`, `current_time`, `weather`, `read_image`, `read_skill`, `run_pipeline`. |
| **researcher agent** | Looks things up in the outside world: news, docs; it has no tool that changes anything. | Routed automatically or `@researcher`. Holds `web_search`, `web_fetch`, `browse`, `recall`, `weather`, `read_skill`. |
| **coder agent** | Reads, edits, runs and debugs code in the working folders. | Routed automatically or `@coder`. Holds `read_file`, `edit_file`, `write_file`, `run_command`, `search_code`, `read_skill`. |
| **librarian agent** | Handles you: preferences, earlier conversations, your library, finding files by name. | Routed automatically or `@librarian`. Holds `recall`, `remember`, `set_preference`, `library_search`, `find_file`, `read_skill`. |
| **mail agent** | Handles email, and files in the connected Google Drive. | Routed automatically or `@mail`. Holds `search_email`, `read_email`, `send_email`, `search_drive`, `read_drive`, `read_skill`.<br>**Needs:** A connected account; tools are withheld until their setup exists.<br>**You:** You send any message it writes. |
| **planner agent** | Reads your calendar, adds events and todos, and looks up contacts through a connected account. | Routed automatically, `@planner`, or the Calendar tile. Holds `read_calendar`, `add_event`, `list_todos`, `add_todo`, `find_contact`, `read_skill`.<br>**Needs:** A connected account; adding needs the **Add and change events** grant. |
| **Day and date checks** | Enio's own code turns a day's name into a date and refuses an event dated another day. | Automatic when a calendar or todo request names one day, like "Friday" or "tomorrow".<br>**Needs:** Only when the request names one day and writes no date. |
| **operator agent** | Does things in Mac apps, and proposes calendar or reminder changes when the planner has no grant. | Routed automatically or `@operator`. Holds `mac_recipe`, `open_app`, `propose_plan`, `take_screenshot`, `read_image`, `read_skill`.<br>**Needs:** macOS only; changes need desktop control on.<br>**You:** You approve each proposed change. |
| **@agent** | Forces one agent for a message, skipping the router. | Start the message with the agent's name: `@coder why does this fail`. Tab after `@` lists agents. |
| **Follow-ups keep their agent** | One-word messages like "ok" stay with the current agent; longer ones are routed with it as context. | Automatic in chat. |
| **Researcher source check** | A researcher answer naming something no search result mentions is held back and rewritten from the results. | Automatic after a search; a one-line note says why the reply took longer.<br>**Needs:** A partial check: it held back three in four invented answers. |
| **Agents and their tools** | Shows each agent with its tools as they stand now, its skills and the automations through it. | Desktop app: click **Agents** in the status bar. A crossed-out tool is withheld until its setup exists. |
| **Run an automation by asking** | The generalist agent runs one of your saved automations when you ask for it by name. | Say "run the ai-news-brief automation" in chat.<br>**Needs:** A saved automation that has already run successfully. |
| **Agents panel** | Lists the agent cards, creates your own agents, and pins skills to any card. | Desktop app: the robot icon in the status bar. |
| **Your own agent** | An agent you create: a description the router reads, an example, instructions and up to five tools. | Agents panel: fill **What requests should come here**, **Example request** and **Instructions**; pick tools from the catalog, and skills.<br>**Needs:** Save refuses over six tools, or web reading combined with acting. |
| **Duplicate an agent** | Starts a new agent of your own from any card, copying description, example, instructions, tools and pins. | Agents panel: **Duplicate** on any card, then choose a name and change the description.<br>**Needs:** Built-in agents themselves stay as shipped. |
| **Fast route tier** | Clear requests are matched to agents' routing examples in milliseconds; only ambiguous ones reach the model router. | Automatic. `ENIO_FAST_ROUTE=0` turns it off; `ENIO_FAST_ROUTE_MARGIN` (`0.06`) is the confidence it needs.<br>**Needs:** On by default. |
| **Routing trace** | Every turn's trace records which routing tier decided and at what margin. | `enio inspect` opens the trace UI, which shows which agent was picked.<br>**Needs:** The inspector UI, an `enio addons` extra. |
| **Routing off** | One agent gets every tool, up to the sixteen-tool cap, instead of routing. | Set `ENIO_ROUTING=0`; `ENIO_MAX_TOOLS` (`16`) is the cap in this mode.<br>**Needs:** Routing is on by default. |
| **Train an agent** | Trains a small adapter on your machine over the selected model, installed only if it passes a gate. | `node scripts/train-adapter.mjs coder`; add `--from-traces` to also learn from your own successful conversations.<br>**Needs:** A Mac with the MLX runtime; no Linux trainer yet.<br>**You:** You start every training run. |
| **enio train** | Shows per agent what has accumulated and what failed, runs training, and manages adapter versions. | `enio train`, then `failures`, `material`, `exclude`, `run` (`--seeds 7,11`), `runs`, `history`, `rollback` or `off` plus the agent name.<br>**Needs:** Training itself needs the MLX runtime on a Mac.<br>**You:** Training runs only when you say so. |
| **Adapters follow the model** | An adapter applies only while the model it was trained on is selected; otherwise the plain model answers. | Automatic when you switch models; adapters live under `~/.enio/adapters/`. |

### Skills

More in [Skills](skills.md), [Chatting](chatting.md), [Projects](projects.md).

| Feature | What it does | How to reach it |
|---|---|---|
| **Write a skill** | A skill is know-how in markdown, no code, telling agents how you want something done. | `enio skills --new commit-message` scaffolds `~/.enio/skills/<name>/SKILL.md` with `name` and `description`; `enio skills` lists what is installed. |
| **/skill** | Runs a named skill directly, injecting its body whole with no deciding by the model. | Type `/commit-message` in chat; Tab after `/` lists skills. |
| **Skill catalogue** | Only each skill's name and description sit in the prompt; the model fetches the body when relevant. | Automatic, through `read_skill`. Write the `description` as the situation the skill covers. |
| **Bundled skills** | Skills shipped with Enio, read from the installation so `git pull` updates them. | Skills panel rows marked **built-in**: commit messages, weekly review, research briefs, previewing a page locally, and so on. |
| **Skills panel** | Lists each skill, where it lives, how many conversations used it and when it was last used. | Desktop app: the **Skills** button in the status bar, beside Automations.<br>**Needs:** The panel does not create or delete skills. |
| **Skill editor** | Edits a skill inside the panel; edits apply on the next message, and a breaking save is refused. | Skills panel: click a skill. Preview, ⌘S, *Tighten*, *Expand*, *Rewrite…*, *Continue*; **← All skills** goes back. |
| **Replace a built-in skill** | Editing a built-in skill saves your own copy, which takes precedence; Reset puts the bundled one back. | Edit it in the Skills panel; the row reads **yours · replaces built-in**. **Reset** on that row undoes it.<br>**Needs:** Reset is refused when no bundled version is behind it. |
| **Broken and missing skills** | Shows a skill whose SKILL.md fails to parse, with the reason, and missing skills the model asked for. | Skills panel: click a broken row to fix it in the editor; requested names are listed. |
| **Show in Finder** | Opens the skill's folder, where its `references/` and `scripts/` live, so any external editor works. | Skills panel: **Show in Finder**. |
| **Agents a skill names** | A skill belongs to the agents it names plus agents naming it; one nobody names belongs to everyone. | Add `agents: [coder]` to the SKILL.md front matter. |
| **Pin a skill** | Attaches a skill to an agent by reference, built-in agents included. | Agents panel: the **pin…** control on any card, or pick skills in the agent editor. |
| **Manual-only skill** | Keeps a skill out of the catalogue so it runs only when you name it. | Set `disable-model-invocation: true` in the front matter, then run it with `/name`. The row shows a *manual* badge. |
| **Project skills** | A `skills/` folder inside a project shadows global skills by name while the project is open. | `enio skills --new NAME --project NAME`; the bundled example skills are there in every project without copying; *project* badge on rows.<br>**Needs:** An open project. |
| **enio suggest** | Finds repeated questions, tool sequences, corrections and skills the model kept requesting, and can scaffold drafts. | `enio suggest`; `enio suggest --write` scaffolds SKILL.md drafts from it.<br>**Needs:** Recorded turns to look through. |
| **Tidy bundled copies** | Removes copies of bundled skills in your folder that are byte-identical to what ships. | `enio skills --tidy`<br>**Needs:** Only for installs older than bundled skills. |

### Connections

More in [MCP servers](mcp.md).

| Feature | What it does | How to reach it |
|---|---|---|
| **Manage connections** | Lists every MCP server with its live status; adding, disabling or removing one reconnects at once. | Desktop app: the plug in the status bar opens **Connections**, or the paperclip menu → **Connection → Manage connections…**. The **MCP servers** section shows a green dot and tool count, or the error string.<br>**Needs:** A server's command runs on your machine when it connects.<br>**You:** Only add servers you trust. |
| **@server** | Allows one MCP server's tools for a single turn. | Type `@github what changed this week` in chat; Tab after `@` lists MCP servers.<br>**Needs:** A connected server of that name. |
| **Connection badge** | Names the connection on the tool badge, so a third-party answer can be told from Enio's. | Read the tool badge on the reply, such as `demo · echo` with a plug icon.<br>**Needs:** The `FROM MCP (<server>):` label the model sees is not reliable. |
| **enio mcp** | Lists, adds, disables and removes MCP connections from the terminal. | `enio mcp`, `enio mcp add github npx -y @modelcontextprotocol/server-github --tools search_repositories,get_file_contents`, `enio mcp disable github`, `enio mcp rm github`. |
| **Connections file** | One file holds every MCP server and drives both the app and the CLI. | Edit `~/.enio/mcp.json` (`mcpServers`: `command`, `args`, `env`, `tools`); `enio mcp-init` writes a starter; `ENIO_MCP_CONFIG` moves it. |
| **Tools allowlist** | Limits a server to the few tools you use, so it does not exhaust the tool budget. | `"tools": [...]` for the server in `~/.enio/mcp.json`, or `--tools` on `enio mcp add`. |
| **enio tools** | Lists everything currently exposed, built-in and MCP. | `enio tools` |
| **Which agent gets a server's tools** | The name you give a server decides it: `filesystem`, `git` or `github` goes to the coder; under any other name its tools reach no built-in agent on their own. | Give the tools to an agent of your own (Agents panel → **New agent**), or reach the server for one turn with `@github what changed this week`.<br>**Needs:** A connected MCP server. |

### Models and cloud hand-off

More in [Models](models.md), [Chatting](chatting.md), [Configuration](configuration.md), [Remote access](remote-access.md).

| Feature | What it does | How to reach it |
|---|---|---|
| **Model picker** | Switches between models this machine can serve now; conversation, pending approvals and history stay up. | Desktop app: the picker in the status bar; one click switches.<br>**Needs:** MLX chat models in your Hugging Face cache; Maple when installed; Qwen 4 once downloaded, with llama.cpp installed. |
| **Context meter** | Shows how full the model's usable window is; older turns fold into a summary when it fills. | The bar in the status bar. `ENIO_HISTORY_WINDOW` (`40`) sets the messages kept before folding. |
| **Default model and Maple** | On Apple Silicon the default is Qwen3 4B Instruct, or Qwen3 1.7B on Macs with less than 12GB of memory; Maple is an optional model, fastest per token, holding less context. | Install Maple with `enio addons add maple`, then switch from the status bar.<br>**Needs:** Maple is optional: about 5GB of weights, Apple Silicon. |
| **Other models…** | Lists the models Enio offers to fetch, with size and purpose, and downloads one with a progress bar. | **Model ▸ Other models…**, then **Get**. The new model appears in **On this machine**.<br>**Needs:** Network. A closed list, and Maple is not in it; only Maple, Qwen3-4B and Qwen 4 are measured in Enio. Qwen 4 also needs llama.cpp (`brew install llama.cpp`), and its row says so when it is missing.<br>**You:** Switching to it is a separate click. |
| **Fit and speed marks** | Marks each downloadable model against this machine's memory and shows an estimated speed for its chip. | In **Other models…**: **tight fit**, **too big for this machine**, `~30 tok/s · responsive`.<br>**Needs:** Rules of thumb; nothing is blocked; speed only for known chips. A model that leaves part of itself on disk is marked by what it holds in memory. |
| **Models panel** | Switches, deletes and downloads models in the app. | The app's Models panel: click a row to switch, the trash on a row (click twice) to delete.<br>**You:** Deleting takes two clicks on the trash. |
| **↗ under a reply** | Offers a bigger model for an answer that missed: a cloud hand-off or a bigger local model. | Click ↗ under any reply; choose **package for a cloud AI** or **try a bigger local model**.<br>**Needs:** The local option appears only when a usable bigger model exists. |
| **Ask a cloud AI** | Writes a handoff file: your request restated, plus relevant context from the conversation, files and project. | Pick **Ask a cloud AI** on the launcher, or say it in chat.<br>**You:** It leaves this machine only on your click. |
| **Ask button** | Runs the handoff through an installed provider CLI as a background job; the answer returns as a file. | Press **Ask** on the reply that wrote a handoff and pick the provider; the button shows elapsed time.<br>**Needs:** `claude`, `codex`, `gemini` or `copilot` CLI installed and signed in.<br>**You:** You press Ask and pick the provider. |
| **Copy and paste instead** | For a provider without an installed CLI: copy the handoff file and paste it into their web app. | The **Ask** button's menu, labeled as exactly that.<br>**You:** You paste it yourself. |
| **Cloud model keys** | Saves an API key for Claude API, OpenAI API, Gemini API or Grok API, for use on Ask and for drafting an app. | **Connections → Cloud models**, also opened by **Cloud model keys…** on the hand-off button and in the app editor: paste, **Save**; **Remove key** deletes it.<br>**Needs:** A provider key; kept in `cloud.json`, never shown again.<br>**You:** Saving sends nothing. A hand-off or a draft of an app leaves on your click, or on a request from whoever holds Enio's own API key. |
| **Check key, choose model** | Asks the provider which models the key can use, at no cost, and sets which model answers. | **Connections → Cloud models**: **Check the key**; type a model or pick one in the **Model** box.<br>**Needs:** Grok has no such list; its key is tried on first send. |
| **Ask with your key** | A provider with a saved key appears on Ask; the same background job, billed to that key. | **Ask** button: pick the provider's name, marked **your key**.<br>**Needs:** A saved key, or an environment key you turned on.<br>**You:** You press Ask. |
| **Draft an app with your key** | A provider with a saved key can write the first draft of a new [app](apps.md); the exact text it will be sent is shown before the press. | **Apps** → **New app** → **Describe it**: pick the provider under **Written by**, read the text, press **Draft with …**.<br>**Needs:** A saved key, or an environment key you turned on. The menu is back on **Enio** each time the editor opens; not measured yet.<br>**You:** You pick the provider and press. |
| **Key from the environment** | A key exported in Enio's environment is shown as available and not used until you say so. | **Connections → Cloud models**: **Use that key**; **Stop using it** turns it off again.<br>**Needs:** `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` or `XAI_API_KEY` exported when Enio started.<br>**You:** You press **Use that key**. |
| **enio models** | Lists downloaded models with sizes, selects one, or deletes a model's weights. | `enio models`, `enio models use <id>`, `enio models rm <id>`.<br>**Needs:** `rm` refuses the selected model; `use` another first. |
| **Try a model once** | Runs with another model without changing what the machine boots tomorrow. | `ENIO_MODEL=mlx-community/Qwen3-4B-Instruct-2507-4bit node dist/index.js start` |
| **Bring your own model** | Anything `mlx_lm` can load appears in the picker once it is in your Hugging Face cache. | `~/.enio/runtime/.venv/bin/python scripts/hf_download.py <org>/<repo>`<br>**Needs:** Not checked by Enio; vision, speech and embedding models are filtered out. |
| **Context budget** | The size the meter measures against: the band where a model still recalls, set per model. | Automatic per model; override one run with `ENIO_CONTEXT_BUDGET=6000 node dist/index.js chat`.<br>**Needs:** Only Maple's 2,000 is measured; Qwen3 12,000 and others 8,000 are not. |
| **Backends** | Chooses which model server answers: the local MLX runtime, Apple Intelligence, Ollama, LM Studio, llama.cpp or any other OpenAI-compatible server. | Set `ENIO_BACKEND`: `maple` (Enio's own MLX server, the default on Apple Silicon), `ollama` (the default everywhere else), `apple`, `lmstudio`, `llamacpp`, or `custom` with `ENIO_BASE_URL` and `ENIO_MODEL`.<br>**Needs:** MLX needs Apple Silicon; Intel Macs, Linux and Windows use Ollama. |
| **Ollama backend** | Runs Enio against Ollama through the same OpenAI-compatible API, whichever engine serves the model. | `ENIO_BACKEND=ollama`; for MLX speeds pick a safetensors tag of a supported architecture.<br>**Needs:** It cannot serve Maple; GGUF tags run on llama.cpp. |
| **Apple Intelligence backend** | Runs Enio on Apple's on-device model with nothing to download; tools still work. | `ENIO_BACKEND=apple ENIO_MODEL=apple-foundation enio start`; put both as `export`s in `~/.enio/env` to make it the default.<br>**Needs:** macOS 26 or later, Apple Intelligence on, Command Line Tools. |
| **Draft model** | Serves a 0.6B draft model beside Qwen3 4B or larger for speed, at a cost in exactness. | Download the 0.6B from the Models panel, then set `ENIO_SPECULATIVE=1`.<br>**Needs:** Off by default; measured to change answers; small machines skip it. |
| **One model, chat and vision** | Serves `Qwen3-VL-4B-Instruct` through `mlx_vlm.server` for both chat and vision; screenshots are described, not OCR'd. | `enio vision --install`, start `mlx_vlm.server` on port 8082, then `ENIO_BACKEND=custom ENIO_BASE_URL=http://127.0.0.1:8082/v1 ENIO_MODEL=mlx-community/Qwen3-VL-4B-Instruct-4bit enio serve`.<br>**Needs:** Not the default: the whole system prompt is re-processed every turn. |
| **Cloud keys over HTTP** | Whoever holds Enio's key can replace, remove, switch on or send with a cloud key, and have it draft an app, never read it. | `GET /cloud`, `POST /cloud/key`, `POST /cloud/env`, `POST /cloud/send`, and for an app `GET /apps/authors`, `POST /apps/drafts/<id>/author`, with Enio's key as `Authorization: Bearer <key>`.<br>**Needs:** Enio's key from `~/.enio/token`; sends and drafts are billed to the provider key. |

### The web

More in [Browsing](browsing.md), [Getting started](getting-started.md), [Configuration](configuration.md).

| Feature | What it does | How to reach it |
|---|---|---|
| **Web search** | Finds pages and returns the ranked list plus the text of the top three results in one call. | Ask a question in chat; the `researcher` agent calls `web_search`.<br>**Needs:** Nothing: DuckDuckGo is the default. |
| **Search clean-up** | Sponsored rows are dropped and pages that return 404 are refused instead of read. | Automatic in `web_search`; nothing to set. |
| **Fetch one page** | Reads one page as plain HTML with no session; the quick path. | Ask in chat; the `researcher` agent calls `web_fetch` for one page. |
| **Browse a site** | Reads a page as text plus numbered links, follows links by number, and keeps the session between calls. | Ask in chat; the `researcher` agent calls `browse`, then follows a link with `link: 7`.<br>**Needs:** Playwright: `enio addons add browser`. |
| **Read-only by default** | `browse` navigates and reads; it does not click buttons, submit forms or type. | Automatic; it stays this way until you set `ENIO_BROWSER_ACT=1`. |
| **Enio's own browser** | Enio browses in a bundled Chromium, one tab per conversation, and never reads your everyday browser. | Automatic whenever `browse` runs; a login applies to every conversation.<br>**Needs:** Playwright installed. |
| **Web add-ons** | Installs keyless web search (SearXNG via Docker) and browser rendering for JavaScript-heavy pages later. | Run `enio addons` in a terminal.<br>**Needs:** Docker for the web search add-on. |
| **Search provider choice** | A configured search provider is used before DuckDuckGo, in the order SearXNG, Brave, Tavily. | Set `SEARXNG_URL`, `BRAVE_API_KEY` or `TAVILY_API_KEY`; SearXNG: `docker run -d --name searxng -p 8888:8080 searxng/searxng`.<br>**Needs:** Optional; Docker for SearXNG, or a Brave or Tavily key. |
| **enio login** | Opens a visible window of Enio's browser where you log in; the cookies are saved for later browsing. | Run `enio login github.com`, log in in the window, then close it.<br>**Needs:** Refuses when `ENIO_BROWSER_PERSIST=0`; some sites block automated browsers.<br>**You:** You type the password into the site yourself. |
| **Saved browser session** | Cookies from logins and consent choices are kept in `browser-state.json`, so sessions survive a restart. | On by default; set `ENIO_BROWSER_PERSIST=0` to start the browser fresh every run. |
| **Acting on pages** | Page controls come back numbered and the agent can click one, or type into it and submit. | `export ENIO_BROWSER_ACT=1`; the agent then uses `control: 1` with `text:` and `enter: true`, or `control: 2` to click.<br>**Needs:** Off by default; a hostile page could talk the model into clicks.<br>**You:** You set the switch; no per-click approval is described. |
| **Address guard** | Loopback, private-range and cloud-metadata addresses are refused before any request, form submissions included. | Automatic on every web request; nothing to switch. |
| **Page text as data** | Page text is labelled as data and left unedited; only chat-template control tokens are neutralised in place. | Automatic on every page, file and OCR result: <code>&lt;&#124;im_start&#124;&gt;</code> becomes `⟨im_start⟩`. |
| **Page load timeout** | Sets how long a page may take to load. | Set `ENIO_BROWSER_TIMEOUT` before starting Enio. |

### Your computer

More in [Controlling your computer](mac-control.md), [Getting started](getting-started.md), [Troubleshooting](troubleshooting.md).

| Feature | What it does | How to reach it |
|---|---|---|
| **Open an app** | Opens an installed app you named straight away, with no plan; partial names work. | Type `open Spotify` in chat; a typo is refused with the list of installed apps.<br>**Needs:** Built on macOS today; no switch needed. |
| **"The browser" is yours** | Asked to open "the browser", Enio opens the one you named, else the open one, else your default. | Ask in chat to open the browser; the result says which it used and why.<br>**Needs:** No switch needed. |
| **Reading from apps** | Tested read-only scripts read Mail, Calendar, Reminders, Shortcuts, Notes, the Desktop and which apps are open. | Ask in chat; Enio picks `recent_emails`, `unread_emails`, `unread_count`, `latest_email_body`, `todays_events`, `open_reminders`, `list_shortcuts`, `recent_notes`, `desktop_files` or `running_apps`.<br>**Needs:** macOS only; Automation permission per app; `running_apps` needs nothing.<br>**You:** Allow the macOS prompt on first use. |
| **Mail app readings** | Reads the Mail app's inbox only, says how old each message is, and refuses mail "in Safari". | Ask about mail in the Mail app; a note beside the reply says when the mail is stale.<br>**Needs:** Automation permission for Mail. |
| **Today's calendar events** | Lists events starting today in the Calendar app's first calendar; other days are said to be not read. | Ask in chat what is on today (`todays_events`).<br>**Needs:** Automation permission for Calendar; today only. |
| **Read reminders** | Lists reminders not yet completed with due days, sorted today, tomorrow, this week, next week, later, overdue. | Ask "What reminders do I have?", "any reminders today?" or "what is due next week?".<br>**Needs:** Automation permission for Reminders; can take ten seconds or more. |
| **Screenshots** | Captures the screen or front window; the reply reads it and the image shows under it. | Pick "Screenshot" on the launcher, or ask what is on your screen; click the image for full size.<br>**Needs:** Screen Recording permission; desktop control on; macOS only.<br>**You:** Allow the macOS Screen Recording prompt once. |
| **macOS permissions** | Three separate macOS grants: Automation, Accessibility and Screen Recording; granting one does not grant another. | Automation and Screen Recording prompt on first use; for Accessibility press the button on the desktop app's notice.<br>**Needs:** Grant to whatever runs Enio: the desktop app or your terminal.<br>**You:** You grant each one in macOS. |
| **Desktop control** | The master switch for whether Enio may change anything on your computer at all. | Launcher: pick "Control my computer" (or "Screenshot"), press "Enable desktop control"; or `cd desktop && ENIO_DESKTOP=1 npm start`. To take it back, "Settings → This computer" has "Turn off".<br>**Needs:** Off by default; macOS only; consent survives restarts. While `ENIO_DESKTOP` is set, it decides.<br>**You:** One click on "Enable desktop control". |
| **Plans** | When no saved script fits, Enio writes the steps it would run and stops; only you run it. | Ask for a change on your computer, or say "propose a plan to …"; a card appears under the reply.<br>**Needs:** Desktop control on; cannot be scheduled or mixed with agent steps.<br>**You:** You run it from the approval sheet. |
| **Unasked app opening** | An app you did not ask for is not opened; opening becomes a plan step you approve. | Card "Open Notes" with "Run" and "Discard"; run it, say "go on", and Enio plans the rest.<br>**Needs:** Runs with desktop control off; no card if the app is open.<br>**You:** Press "Run" on the card. |
| **Approval sheet** | A review of every step: read the exact script, edit it, test one step alone, then Run. | Open it from the plan's card ("Review" shows the script); press Run after reading. Steps stop at the first failure.<br>**Needs:** A plan waiting on its card.<br>**You:** You press Run; what you see runs. |
| **Test this step** | Runs one step alone, there and then, without approving or settling the rest of the plan. | "Test this step" on a step in the editor, or test one step on the approval sheet.<br>**You:** Your press runs that one step. |
| **Edit a plan** | Opens the plan's steps in the Automations editor to change by hand, reorder, add, remove or describe changes. | "Edit" on the card; click a step to edit its text or choose AppleScript, shell or Python.<br>**Needs:** Nothing in the editor runs, saves or schedules a plan. |
| **Add a script step** | The editor's left column lists every kind of step; a plan can take only the script kinds. | Under "This computer" pick AppleScript, Shell command or Python; steps marked "agent" say why they cannot join.<br>**Needs:** A plan open in the editor. |
| **Use in chat** | Hands the edited steps back to the plan's card, which then says "changed"; the plan runs from there. | "Use in chat" in the editor; closing any other way leaves the plan as it was.<br>**You:** Closing with unsaved changes asks first. |
| **Try again** | Sets the plan aside and asks your request again so Enio writes a different plan. | "Try again" on the plan's card, or on a saved-script offer. |
| **Discard a plan** | Drops a proposed plan without running anything. | "Discard" on the approval sheet (on the card itself for a saved script, or a plan that only opens an app), or `/discard` in the terminal chat. |
| **Plan outcome** | After a run, each step, whether it worked and what it printed is written into the conversation. | Read it in the thread and ask about it afterwards; a plan that stopped part-way says where. |
| **Plan step kinds** | A step is one action: `open`, `click`, `menu`, `type_text`, `press`, `script` (AppleScript), `shell` or `python`. | Read the kind on each step; choose AppleScript, shell or Python per step in the editor.<br>**Needs:** Clicking and menus by name need Accessibility. |
| **Clicking by name** | Clicks, menu choices and typing target controls by accessibility name, never by coordinate; password fields are refused. | Runs as plan steps such as `click: "Save"`, through `scripts/ax_bridge.py`, or AppleScript when the helper is missing.<br>**Needs:** Accessibility permission; desktop control on.<br>**You:** Runs only inside a plan you approved. |
| **Window controls and menus** | Lists an app's front-window buttons and fields by name, and its menu commands as `File > Save` lines. | Enio reads `window_controls` and `menu_items` itself when a step clicks by name.<br>**Needs:** Accessibility permission; withheld without it. |
| **Set a reminder** | Reads what and when from your words and proposes a one-step plan that tells the Reminders app directly. | Type "Set a reminder to call Tom at 5pm"; the card "Add a reminder in Reminders" has "Review" and "Edit".<br>**Needs:** Desktop control on; Reminders switched on; English only; no repeating reminders.<br>**You:** Check the date, run it; allow the macOS prompt. |
| **Reminder times and lists** | A time alone is today or tomorrow; "at 5" is 17:00; a day alone has no alert. | Say "tomorrow morning", "on Friday", "in 20 minutes", or "add pay rent to my Bills list in Reminders".<br>**Needs:** An unsure time ("next week") goes to the operator agent to plan. |
| **Reminders limits** | Enio cannot mark a reminder done, delete it, rename it or move it, and says so when asked. | Do those in the Reminders app. |
| **List shortcuts** | Reads the names of the shortcuts in the Shortcuts app; what each one does is not read. | Ask "What shortcuts do I have?".<br>**Needs:** macOS only; Automation permission for Shortcuts Events; Shortcuts switched on. |
| **Run a shortcut** | Proposes a one-step plan that runs one of your shortcuts, named exactly as the Shortcuts app names it. | Type "Run my Morning Routine shortcut"; the card reads "Run the Morning Routine shortcut".<br>**Needs:** Desktop control on; Shortcuts switched on; the same name as in your list. Not yet checked to work.<br>**You:** You run it from the card; a name not on your list is not proposed. |
| **Shortcuts limits** | Enio cannot make, change or delete a shortcut, and passes nothing into one. | Do those in the Shortcuts app. |
| **Save as script** | Turns a plan that ran into a named script Enio selects by name instead of writing it again. | On the approval sheet choose "Save as script", give it a name and press "Save and run".<br>**Needs:** Saved only after every step ran successfully, and only when the steps are all one kind.<br>**You:** You run the plan and choose to save. |
| **Saved-script offer** | Asking for exactly the same thing again offers the saved script at once, with no new plan written. | Type the same request; the card names the script with "Run", and "Try again" for a fresh plan.<br>**Needs:** Same words, order, numbers and quoted names; not "Open X" scripts.<br>**You:** One press of "Run". |
| **Vouch for a script** | Marks a saved script as one you are willing to have repeat unattended. | Tick "safe to run on its own" while saving, or vouch for the script on the "Scripts" tab.<br>**Needs:** Acts only with "Run safe scripts automatically" on.<br>**You:** Only you can tick it. |
| **Run safe scripts automatically** | Lets a script you ticked safe run without asking; never a plan Enio has just written. | Workflow button in the status bar, "Scripts" tab, switch "Run safe scripts automatically".<br>**Needs:** Off by default; kept in `~/.enio/automation.json`; `ENIO_AUTO_RUN` overrides it.<br>**You:** You turn the switch on. |
| **Scripts tab** | Lists built-in and your own scripts; yours can be edited, tested, vouched for, deleted or written from scratch. | Workflow button in the status bar, Automations panel, "Scripts" tab.<br>**Needs:** macOS only; a script written there runs once on save. |
| **Settings → This computer** | Lists, job by job, where a thing could be done here and what Enio can do there. | "Settings → This computer" in the app, or `enio machine` (`enio machine --json` for the data).<br>**Needs:** Read-only; choosing a default place is not on it yet. |
| **App switch (enio packs)** | Lists the apps that have their own switch and turns one off or on: Reminders and Shortcuts so far. | `enio packs`, `enio packs off reminders`, `enio packs on reminders`, the same with `shortcuts`; "Settings → This computer" shows the same.<br>**Needs:** On until you turn it off.<br>**You:** Only you can change it. |
| **Plan commands in terminal** | In the terminal there is no card: commands print a plan's steps, run it or drop it. | `/run` prints every step, `/run ID` runs it, `/discard` drops it.<br>**Needs:** A plan proposed in this conversation.<br>**You:** Typing `/run ID` is the approval. |
| **Refusal messages** | A refusal says why and what to do: grant Accessibility, fix the app name, enable desktop mode, retry. | Read the message: "needs Accessibility access", "is not installed", "no control named X", "needs desktop mode". |
| **Stale Accessibility grant** | "not allowed assistive access" means Accessibility permission is missing or stale, not Automation. | System Settings → Privacy & Security → Accessibility, for whatever runs Enio; if listed, toggle it off and on.<br>**You:** You change it in System Settings. |
| **Accessibility bridge check** | Apps that hide their windows from AppleScript, such as Calculator, are reached only through the accessibility bridge. | Run `~/.enio/runtime/.venv/bin/python -c "import ApplicationServices; print('ok')"`; if it fails, re-run `bash install.sh`. |

### Automations, schedules and watches

More in [Launcher and automations](pipelines.md), [Accounts](accounts.md), [Watches](watches.md), [Skills](skills.md).

| Feature | What it does | How to reach it |
|---|---|---|
| **Plan from chat** | A request that needs two agents is answered with a plan and a card; nothing has run yet. | Join two jobs with "and" or "then", e.g. "search the web for budget laptops and email me a summary".<br>**Needs:** On by default; `ENIO_FLOW_PLANS=0` turns it off.<br>**You:** Press "Run" on the card. |
| **Plan review notes** | A price, year or count the draft added that you never gave is flagged under that step. | Read the steps in the reply before you run; the note sits under that step. |
| **Plan card** | The card runs the plan; each step ticks as its agent works, and it remembers that it ran. | On the card: "Edit", "Run", "Stop" (ends at the next safe point), and "Save" once it has run.<br>**You:** Nothing runs before "Run". |
| **Edit a chat plan** | Opens the plan on the automation canvas to change a step's guidance, add, remove or rewire steps. | "Edit" on the card, change it, then "Use in chat"; a chat plan is not run from the canvas.<br>**Needs:** An edit you did not run is not kept. |
| **Plan outcome in chat** | The next reply lists every step, the agent that ran it, what it said, files made and failures. | Read it in the conversation; a follow-up can build on it, and it comes back when you reopen. |
| **Save a chat plan** | Keeps a plan that has run as an automation you can run again or put on a schedule. | "Save" on the card once the plan has run.<br>**Needs:** The plan must have run. |
| **Force or skip a plan** | A prefix asks for a plan outright, or sends the message to one agent with no plan. | Start the message with `plan:`; to skip one, start with `@` and an agent's name. |
| **App automations and Enio automations** | Two kinds, by who owns one: an app's automation acts in that app and the data shared with it; one you make under Automations acts across everything Enio can do and in any of your apps. | The Automations list shows them under two headings. In an app's automation, steps that reach outside the app are dimmed with **enio**.<br>**Needs:** An app automation is made by adding an app that does something. |
| **App steps** | Seven steps under **Your apps**. Pick one by what it does: **Show a view**, **Find rows**, **Add a row**, **Change a row**, **Delete a row**; or **Use an app**, which reads which of the middle three from the step's words. **Run an app** runs what an app does by itself as one step. A view and a delete ask no model; a row added or changed is saved by Enio, held to what the step itself says. | In the editor, **Your apps**; pick the app in the step's **App** menu (and the view in its **View** menu), or name the app in the step's words. In an app's own automation the step is always in that app, and **Run an app** cannot be added.<br>**Needs:** An app that keeps something; for **Run an app**, one that does something. |
| **Automation canvas** | A canvas where abilities are chained into one flow of steps that you edit, rewire and run. | "Build an automation" on the launcher, or the workflow button in the status bar.<br>**You:** Nothing runs until you press Run. |
| **Describe a flow** | Describe what you want in words and a draft graph appears on the canvas, ready to edit. | On the canvas type e.g. "research a topic and write a document about it".<br>**You:** It is a draft; you press Run. |
| **Step list** | Lists every kind of step in groups; unavailable ones are dimmed and marked "set up" or "soon". | List on the left of the canvas: "Think", "Find", "Make", "Mail and calendar", "This computer", "Remember".<br>**Needs:** Hover a "set up" step for what it needs. |
| **Step guidance** | Each step carries guidance in words; inside it the agent keeps its normal tools and judgement. | Click a step on the canvas and edit its guidance; say what you want added or written. |
| **Typed connections** | Connections between steps are typed, so one that makes no sense is refused when you draw it. | Draw or rewire a connection between two steps on the canvas. |
| **Prompt step** | A plain instruction with no tools that shapes what earlier steps produced and hands text onward. | Add "Prompt" from the canvas palette, e.g. "keep only the three most relevant findings".<br>**Needs:** On the canvas only, not the launcher. |
| **Step account** | Says whose mailbox or calendar a mail or calendar step uses; it never falls back to another account. | "Account" under the step's guidance: "Not set", "Enio's own", "Mine", or a connected account by name.<br>**Needs:** A connected account with the permission the step needs.<br>**You:** You set it on the step, never by asking. |
| **Control my computer step** | A step that reads this computer and can run a script you saved and marked safe. | Add "Control my computer" from the step list; for a new action, save it as a script in chat first.<br>**Needs:** A saved script marked safe, for anything that acts.<br>**You:** Nobody can approve inside a run; such plans fail. |
| **Run an automation** | Enio walks the steps in order, each as one ordinary turn, passing what it produced to the next. | Press Run on the canvas; it works without a name. A failed step skips everything after it.<br>**You:** You press Run. |
| **Stop a run** | Stops a running automation; the step in flight is abandoned and the run is recorded as cancelled. | Stop the automation while it runs; on a chat plan's card, press "Stop". |
| **Step completion rule** | A step is finished when it did its work; one that only asks is rerun once, then fails. | Automatic; a failed step quotes what it said. Say in the step what you want added or written. |
| **Step safeguards** | An asking-only Code step cannot change files; mail goes only to known addresses; wrong-day dates are refused. | Automatic in a run; write the address and the day in the step's guidance. |
| **Message written by a step** | A step that writes an email does not send it; the message waits for you. | Card under the run's outcome in the conversation; otherwise `enio outbox`, then `enio outbox send ID`.<br>**Needs:** An address given or found; Send needs `ENIO_EMAIL_SEND=1`.<br>**You:** You send it from the card or outbox. |
| **Describe a change** | Shows the steps side by side, marked kept, changed, added or removed, before an automation or plan changes. | Box above the canvas: type the change, press "See the change", then "Approve changes" or "Discard"; "Revert last change" undoes.<br>**You:** "Approve changes" applies it and runs nothing. |
| **Save or Update** | Keeps the flow under a name you choose; the run you just watched comes along as its proof. | Save on the canvas after a run; afterwards the button reads Update and the name changes in place.<br>**Needs:** One executed run before Save unlocks. |
| **Execution log** | Every run records each step's reply and files; opening a saved automation shows its latest run. | Open a saved automation and click a step to read its output; or `enio automation runs <name>`. |
| **Run by asking** | Ask by name and the generalist agent runs a saved automation that has already run successfully. | Type "run the ai-news-brief automation" in chat; an unknown or unproven name gets the list of eligible ones.<br>**Needs:** A saved automation with one successful run. |
| **Save as skill** | Writes a skill naming when to use a proven automation, so plain words in chat run it. | "Save as skill" on the canvas, then say e.g. "give me my morning brief".<br>**Needs:** A proven automation; never overwrites an existing skill. |
| **Schedule an automation** | Repeats a saved automation every hour, every day, weekdays, specific days or monthly, at a chosen time. | Clock chip on the automation's row: pick how it repeats and the time; "Remove" clears it.<br>**Needs:** One successful run; app open, or `enio serve` / `enio daemon` running. |
| **Rename or delete** | Renaming an automation carries its schedule along; deleting one removes its schedule with it. | Change the name in place on the canvas; delete it in the app or with `enio automation rm <name>`.<br>**You:** Deleting asks first, in a dialog that says what goes with it, and is for good. |
| **Scheduler** | The clock that fires schedules and watch checks; it runs inside the desktop app and `enio serve`. | Keep the desktop app open, or run `enio serve`, or `enio daemon` on a machine without the app.<br>**Needs:** To survive reboots, wrap `enio daemon` in launchd or systemd. |
| **Scheduler rules** | Two schedulers are safe together, overlapping runs are skipped, and schedule changes are picked up within 30 seconds. | Automatic; a schedule is checked for validity when you set it. |
| **enio automation (CLI)** | Creates one-step automations and lists, runs, schedules and removes any automation from a terminal. | `enio automations`; `enio automation new`, `run`, `schedule --cron`, `unschedule`, `runs`, `rm`, each followed by the name.<br>**Needs:** `new` takes `--prompt`, `--agent`, `--account`, `--cron`; schedules are cron. |
| **Watches** | A standing question Enio checks again and again, telling you only when the answer changed. | `enio watch add "is there a new release of mlx-lm"`; `enio watches`; `enio watch run`; `enio watch rm 3`.<br>**Needs:** The scheduler running: the desktop app open, or `enio serve` or `enio daemon`. |
| **Watch heartbeat** | Every watch is checked on one heartbeat, every 30 minutes by default. | Set `ENIO_HEARTBEAT` to a cron expression, or to `off` to disable it. |
| **Watch alerts** | A check that found something new sends a macOS notification and keeps the alert; otherwise it ends silently. | Read the notification; the first check always notifies, and so does a comparison that failed.<br>**Needs:** Notifications are described for macOS. |
| **Suggest from my history** | Finds tool sequences you repeated at least three times and offers each as a draft graph. | "Suggest from my history" in the automations dialog; a draft opens unsaved for you to name and run.<br>**You:** Runs only when you click. |
| **Learns your flows** | An automation that ran successfully becomes an example the composer uses when drafting your next flow. | Automatic, nothing to manage; the examples that ship are in `examples/automations/`.<br>**Needs:** A successful run; a failed or never-run automation teaches nothing. |
| **&#123;&#123;gaps&#125;&#125; in a step** | A step's prompt can carry <code>&#123;&#123;gaps&#125;&#125;</code>, replaced at run time with three often-asked questions memory could not answer. | Type <code>&#123;&#123;gaps&#125;&#125;</code> in a step's prompt; the bundled `research-gaps` example uses it. |
| **MCP tools in a step** | An ability that declares an MCP server need gets that server's tools inside its step. | Automatic in a step; home automation and Home Assistant today.<br>**Needs:** The server connected; name a `tools` allowlist to keep steps small. |
| **enio suggest** | Lists what you have repeated: questions, tool sequences, corrections, and skills the model asked for that are missing. | Run `enio suggest`; `enio suggest --write` scaffolds SKILL.md drafts from it. |

### Accounts, mail and calendar

More in [Accounts](accounts.md), [Configuration](configuration.md), [Launcher and automations](pipelines.md), [Controlling your computer](mac-control.md), [Agents and routing](agents.md).

| Feature | What it does | How to reach it |
|---|---|---|
| **Your accounts** | Connects your Gmail, Calendar and Drive so Enio can reach what of yours lives online. | Open **Connections** (the plug in the status bar), or type "connect my gmail" or "open accounts" in chat.<br>**Needs:** A Google account, connected by script or Google sign-in.<br>**You:** You authorize at Google and tick the grants. |
| **Enio's own account** | Gives Enio its own identity: the address it sends from, a calendar and a Drive. | Create a Google account for Enio and connect it under **Settings** (the gear); "open settings" opens it.<br>**Needs:** A separate Google account made for Enio.<br>**You:** You authorize at Google and tick the grants. |
| **Access grants** | Sets what an account may read or change in Mail, Calendar and Drive. | Tick boxes when connecting: read grants are ticked by default, the ones that change things are amber and unticked.<br>**You:** You tick each changing grant yourself. |
| **Connecting with a script** | Connects an account through a script you paste and deploy in your own Google account. | Copy the code from Connections, paste at script.new, **Deploy → New deployment → Web app**, paste the `/exec` URL back.<br>**Needs:** Execute as **Me**, access **Anyone**; access is all-or-nothing.<br>**You:** You deploy it and pass Google's unverified-app screen. |
| **Check a script deployment** | Confirms a deployed script answers before Enio relies on it. | Open the `/exec` URL in a private browser window; a working one says **"Enio bridge is running"**.<br>**Needs:** If Google refuses calls, make a **New deployment**. |
| **What the script does** | A fixed list: mail, calendar, Drive, Docs, Slides, Sheets, Tasks, Forms, Contacts and translate; nothing deletes. | Ask in chat or use automation steps once a script account is connected.<br>**Needs:** No Keep, Vids, Photos or Chat; Sheets is append-only. |
| **Script advanced services** | Todos, contacts and Meet links each need one service switched on in the script editor. | In the script editor: **+** next to *Services* → Add → deploy a new version.<br>**Needs:** **Tasks** for todos, **Peopleapi** for contacts, **Calendar API** for Meet. |
| **Upgrading the script** | Replaces the script with newer code when Enio adds operations; the URL stays the same. | Copy the code again from Connections, replace the file, *Deploy → Manage deployments → edit → Version: New version → Deploy*.<br>**Needs:** An account already connected with the script.<br>**You:** You redeploy it yourself. |
| **Register an app** | One-time setup of your own Google Cloud app so accounts can use Google sign-in. | Create a project at console.cloud.google.com, then paste the client ID and secret into Connections under **Register an app**.<br>**Needs:** Gmail, Calendar, Tasks, Drive APIs enabled; **Publish app**, or sign-ins expire weekly. |
| **Sign in with Google** | Adds an account, yours or Enio's, through Google's sign-in page with separately revocable grants. | **Sign in with Google**, tick what Enio may do, press **Connect with Google**, allow it in the browser.<br>**Needs:** **Register an app** first; not yet tested against Google; no contacts.<br>**You:** You press **Allow** in your own browser. |
| **Whose account and label** | Records each account as yours or Enio's by where you connected it, with a label. | Move an account in the Connections or Settings list; `enio accounts`, <code>enio accounts owner &lt;id&gt; agent&#124;user [label]</code>. |
| **Conversation's account** | Picks which connected account a conversation uses; the conversation keeps its choice. | Type "use my work email" or "switch to Enio's account".<br>**Needs:** At least one connected account. |
| **Default account** | The account used when a conversation has made no choice. | Set the default account in the panel; with none, reading uses yours and sending uses Enio's own. |
| **"My" and "your"** | "Check your email" reads Enio's account and "check my email" reads yours, for that one message. | Type "check your email", "anything in your inbox?", "check my email" or "what's on my calendar".<br>**Needs:** Steers reading mail and calendar only; roundabout phrasing is missed. |
| **Only Enio's account connected** | A mail question naming nobody is answered from Enio's mailbox and said to be Enio's. | Ask "any new mail?" or "show me the email"; "my inbox" reads nothing until your account is connected.<br>**Needs:** Only Enio's own account connected. |
| **Account notice under replies** | A line under a mail or calendar reply says whose account was read, searched or sent from. | Read it under the reply, for example "Searched your account work (…)"; it links to connecting yours. |
| **Email through an account** | The mail agent reads and searches the mailbox of a connected account. | Pick the **Email** tile on the launcher, or ask "did anything important arrive today?".<br>**Needs:** An account with the mail grants; it outranks IMAP. |
| **Mail search behaviour** | A search covers the last 30 days, shows recent mail when nothing matches, and marks the newest message. | Ask the mail agent; name a period ("anything today?") to limit it. The notice says what happened.<br>**Needs:** A connected account. |
| **Answers from the mailbox** | A mailbox question is looked up before it is answered and is not handed to another agent. | Ask "what was the last message you received?"; a note says when Enio searched and answered again.<br>**Needs:** A connected account. |
| **Message card** | Enio writes the message and stops; nothing leaves until you press Send. | Ask it to send, reply or draft; the card under the reply has **Send**, **Edit** and **Discard**.<br>**Needs:** `ENIO_EMAIL_SEND=1`, and an account with the send grant or SMTP.<br>**You:** You press **Send** on the card. |
| **Revise a draft in words** | Enio writes the waiting message again from your request; the new card replaces the old one. | Type "make it shorter" or "add that I will bring the wine".<br>**Needs:** A message waiting in the conversation.<br>**You:** The new version still needs **Send**. |
| **Sending switch** | Makes the Send button work; until set, messages are written, shown and kept as drafts. | Set `ENIO_EMAIL_SEND=1`; without it the draft is saved as a `.eml` file among your assets.<br>**Needs:** Off by default; Enio never sends by itself either way. |
| **Allowed recipients** | Limits who a message may go to, checked on every To and Cc address. | Set `ENIO_EMAIL_ALLOWED_TO` to addresses or `@domain`. |
| **Outbox in the terminal** | Lists, shows, sends or discards the messages Enio wrote that are waiting for you. | `enio outbox`, `enio outbox show ID`, `enio outbox send ID`, `enio outbox drop ID`; in the terminal chat, `/send` and `/drop`.<br>**Needs:** `ENIO_EMAIL_SEND=1` for sending.<br>**You:** You run the send command yourself. |
| **Message from an automation** | A step that writes a message does not send it; the message waits for you. | Run from a conversation: the card is under the run's outcome. Scheduled or from the Automations panel: `enio outbox`.<br>**Needs:** An address given, found by an earlier step, or in the mailbox.<br>**You:** You press **Send** or run `enio outbox send ID`. |
| **Account on an automation step** | Says whose mailbox or calendar a mail or calendar step of an automation uses. | **Account** under the step's guidance: *Not set*, *Enio's own*, *Mine* or an account by name; CLI `--account mine`.<br>**Needs:** An account with the permission the step needs, or it fails.<br>**You:** Only you set it, on the step. |
| **Cc on a script account** | A script account sends to the To line only; Enio names the Cc addresses instead. | The reply and the card say so before you send; move those addresses to To.<br>**Needs:** Script accounts only; sign-in and `ENIO_SMTP_*` carry Cc. |
| **Mail app readings** | The operator agent reads the Mail app's inbox, a different mailbox from a connected account. | Ask about mail in the Mail app; it reads recent and unread messages, the unread count and the latest message.<br>**Needs:** macOS; Automation permission, asked the first time. Nothing to switch on. |
| **Mail by hand (IMAP/SMTP)** | Reads mail over IMAP and sends over SMTP with any provider. | Set `ENIO_IMAP_HOST` / `_PORT` / `_USER` / `_PASS`, `ENIO_SMTP_HOST` / `_PORT` / `_USER` / `_PASS` and `ENIO_EMAIL_FROM`; `ENIO_IMAP_FOLDERS` picks folders.<br>**Needs:** A connected account outranks IMAP when both exist. |
| **Calendar** | The planner agent reads your calendar and adds events, with a Meet link on request. | Pick the Calendar tile on the launcher, or ask "what's on my calendar this week".<br>**Needs:** A connected account; adding needs the **Add and change events** grant. |
| **Todos** | The planner agent lists and adds todos in Google Tasks. | Ask "add finish the deck to my todos".<br>**Needs:** Adding needs **Add and change events**; Tasks service or Tasks API enabled. |
| **Contacts lookup** | The planner agent looks up a contact's details in the connected account. | Ask "what's Ana's email".<br>**Needs:** Script account with **Peopleapi** enabled; not available through sign-in. |
| **Day and time checks** | Enio's own code turns a day's name into a date and shows times on this computer's clock. | Automatic when a request names one day ("Friday", "tomorrow"); a date on another day is refused and asked again.<br>**Needs:** "the 12th" or "every Thursday" is taken as given. |
| **Calendar change without grant** | Without a calendar-changes grant, the operator agent proposes the change in the Calendar or Reminders app. | Ask for the calendar or todo change in chat, then approve what the operator proposes.<br>**Needs:** Desktop control on; Mac apps.<br>**You:** You approve the proposed change. |
| **Drive reading** | Finds a Drive file by name and reads Docs, Slides and Sheets as text. | Ask "find my Q3 deck and tell me what it claims".<br>**Needs:** Connected account; script v5 or newer; creating documents from chat is unwired. |
| **Removing an account** | Deletes the account's tokens from this machine so Enio stops using it at once. | **Remove** in Connections or Settings; revoke at myaccount.google.com/permissions, or a script under **Deploy → Manage deployments**.<br>**Needs:** Remove does not revoke the grant at Google.<br>**You:** You press **Remove** and revoke at Google. |
| **Credentials stay with Enio** | The agent never holds a token; no tool can list accounts, read a token or start a sign-in. | Nothing to do; tokens live in `~/.enio/accounts.json`, readable only by your user account. |

### Memory

More in [Memory](memory.md), [Chatting](chatting.md), [Meetings](meetings.md), [Launcher and automations](pipelines.md).

| Feature | What it does | How to reach it |
|---|---|---|
| **Facts** | Stores durable statements about you and brings the relevant ones into later turns. | Say it in chat, e.g. "I'm working on a deploy tool for Acme"; extraction also runs over each finished conversation. |
| **Preferences** | Standing instructions applied to every future conversation; they shape answers rather than inform them. | In the terminal chat: `/pref "be concise"` adds one, `/pref` lists them, `/unpref 3` removes one. |
| **Examples** | Saves an answer you liked; on similar questions later that exchange is shown as a demonstration. | Type `/good` in the terminal chat after a response you like; `enio examples` lists the saved ones. |
| **Memory panel** | Lists everything memory holds and lets you prune it in place. | **Memory** button in the status bar: Facts, Preferences, What it lacked, Behavior, Conversation summaries, and the **Graph** tab.<br>**Needs:** Desktop app |
| **Pin or forget facts** | Pinned facts ride in every turn, the rest only when related; ×N counts turns a fact was used. | Memory panel → **Facts**: pin, unpin, or forget each one. `enio remember "..."` pins a fact by hand. |
| **Correcting a fact** | An explicit correction closes the old fact, which stays struck through and marked *superseded*. | Say "actually, I switched to Ghostty", or run `enio remember "..." --corrects`. Saying the old thing again reopens it. |
| **Asking about the past** | Conversation summaries enter a turn only when the question refers to the past, such as yesterday's work. | Ask with "yesterday", "last time", "remind me", "what did we…"; forget one under Memory → **Conversation summaries**. |
| **Do you know X?** | Every turn carries a map of what memory covers, so anything off it is answered as not remembered. | Automatic; ask "do you know X?" in chat. |
| **Meetings in memory** | A recorded meeting's transcript and summary enter memory, so later conversations can answer about it. | Ask in any later chat, e.g. "what did we decide about the budget last week".<br>**Needs:** Speech recognition (`enio voice --install`) to record a meeting |
| **Forgetting a conversation** | Discarding a conversation asks whether the facts learned from it are pinned or deleted with the transcript. | History icon in the status bar, discard a conversation, then **Keep** or **Forget**. `/clear` leaves what is on disk.<br>**You:** Choose **Keep** or **Forget**; there is no default |
| **Long-conversation fold** | When a conversation outgrows the usable window, older turns fold into a summary; recent turns stay whole. | Automatic; the context meter bar in the status bar drops back down when it happens. |
| **Semantic recall** | Finds memory by meaning with embeddings, and falls back to stemmed keyword matching without them. | Automatic. `/capabilities` reports `memory.semanticRecall` as `true`, `false`, or `null`.<br>**Needs:** Embedding model, downloaded once on first use to `~/.enio/embeddings-cache` |
| **What it lacked** | Records questions answered from nothing, how often and when; a gap closes once a fact covers it. | Memory panel → **What it lacked**, or `enio gaps`. A gap asked three times shows up in `enio suggest`. |
| **Curiosity switch** | With it on, a question that lands in the gap ledger says so in the app. | Memory panel → **Behavior**, the last row, or `enio personality curiosity flag` in a terminal.<br>**Needs:** Starts off (**quiet**). |
| **Behavior** | Four axes (length, warmth, initiative, register), derived from memory or set by hand, shape every agent's replies. | Memory panel → **Behavior** tab, or `enio personality`. Set any axis by hand or return it to auto.<br>**Needs:** Terse, warm and offer follow-ups send no prompt line |
| **Knowledge graph** | Draws the people, projects and tools Enio has heard about and their relations; derived, never authoritative. | Memory panel → **Graph** tab; `enio graph "acme"` in a terminal; also shown in the inspector. |
| **Memory commands** | Terminal commands that show and manage what memory holds. | `enio stats`, `enio graph`, `enio remember`, `enio prefs`, `enio examples`, `enio gaps`, `enio sources`, `enio personality`; `/stats` in the terminal chat. |
| **Transcripts and reindex** | Every message is kept as the source of truth; reindex rebuilds graph, summaries, gap ledger and library index. | Run `enio reindex` in a terminal.<br>**Needs:** Unpinned facts whose transcript was deleted do not survive it |
| **Source counts** | Counts per source the facts it gave, still standing, superseded, pinned, and good answers that read it. | Run `enio sources` in a terminal.<br>**Needs:** A counter only; nothing ranks on it yet |
| **Remember a handoff answer** | Distils a bigger model's answer into facts, each sourced to that agent. | Press **Remember** under a finished handoff.<br>**Needs:** A finished handoff to a bigger model<br>**You:** Approve the facts it distils |
| **&#123;&#123;gaps&#125;&#125; in automations** | A step's prompt placeholder, replaced at run time with the three most-asked questions memory did not cover. | Type <code>&#123;&#123;gaps&#125;&#125;</code> in a step's prompt; the bundled `research-gaps` example researches them, then remembers what was found. |

### Notes, files and assets

More in [Getting started](getting-started.md), [Chatting](chatting.md), [Assets](assets.md), [Notes](notes.md), [Document library](library.md).

| Feature | What it does | How to reach it |
|---|---|---|
| **Workspace** | The folder Enio's file tools and shell commands work in; a path outside it is refused unless you attached that folder to the conversation or a project. | Put things you want it to work on in `~/enio-workspace`; `ENIO_WORKSPACE` moves it.<br>**Needs:** Shell commands go through an allowlist; `ENIO_ALLOW_ANY_COMMAND` lifts it |
| **Attachments** | Attaches a file or image to one message; a PDF is read from its text layer. | The paperclip menu in the composer, drag a file in, or paste an image.<br>**Needs:** Scanned PDFs and other binary files are named as unreadable |
| **@file mention** | Attaches a workspace file to the message by path. | Type `summarise @notes/plan.md`; Tab after `@` lists workspace files.<br>**Needs:** File must be in the workspace |
| **Add to conversation…** | Keeps a folder or file on disk readable for the whole conversation, addressed by its alias. | Paperclip menu → **Add to conversation…**; a chip above the composer shows it, with an × to detach.<br>**Needs:** Refuses `/`, your home folder, and Enio's own data<br>**You:** You pick each folder or file by hand |
| **File viewer** | Opens an attachment: image viewer with arrow keys, document reader, PDFs in a window of their own. | Click any attachment in the thread or in the Files dialog; the pencil button opens it in the canvas. |
| **Canvas** | A document the agent writes opens in a panel beside the chat, editable there and on disk. | Opens for `.md` and `.txt` the agent writes. Type, Save (⌘S), Preview, expand to fullscreen, or **Open in app**.<br>**Needs:** Other text files and images open by the pencil button |
| **@canvas** | With a file pinned in the canvas, your next message asks the agent to rewrite that file. | Type the change in chat; the message carries `@canvas`. `@researcher what does @canvas claim?` asks about it instead.<br>**Needs:** A file pinned in the canvas<br>**You:** Confirm before unsaved edits are replaced |
| **Leaving the canvas** | Saves a copy elsewhere, moves the file to the macOS Trash, or just unpins it. | In the canvas: *Save a copy…*, *Discard*, or *Close*. Put Back in the Trash restores a discarded file. |
| **Files: Browse** | A searchable tree of every file Enio can reach; clicking one opens it in the canvas to edit. | **Files** button in the status bar → **Browse**. **New file** creates an empty text file in the current folder. |
| **Files: Storage** | Shows what each conversation attached and the workspace files that belong to none, with actions per file. | **Files** button → **Storage**. Per file: **+**, **Download**, **Reveal**, **Delete**. A whole conversation's attachments can be removed at once.<br>**You:** **Delete** is not reversible |
| **Assets** | Everything Enio made, one dated folder per turn, plan or automation, with the request that made it. | The folder icon in the status bar opens **Assets**, newest first by day. On disk: `~/enio-workspace/assets/`.<br>**Needs:** Notes keep their own panel; a meeting note is listed as a meeting you recorded; files a shell command creates are not recorded. |
| **Asset row actions** | Opens an asset, goes to the conversation that made it, shows it in Finder, or deletes it. | In **Assets**: click a row to open it (a project opens as its folder in your code editor); **Open its folder in your code editor**; **Go to the conversation**; **Show in Finder**; **Delete**; narrow to a project.<br>**You:** **Delete** takes two clicks |
| **Assets in your folders** | Code written into an attached folder stays there and is listed in Assets as a pointer. | Shown in the **Assets** list; deleting that entry never deletes anything from your folder.<br>**Needs:** A project with an attached folder |
| **Assets: Attachments tab** | Lists the things you attached, grouped by the conversation you attached them to. | **Assets** → **Attachments** tab. |
| **Notes** | A notebook of markdown notes where the AI helps in place; notes open in the canvas fullscreen. | Notebook icon in the status bar. **New note** opens one in the canvas; the first `#` line is its name.<br>**Needs:** Notes live in the managed `.notes/` folder in your workspace |
| **Where should this note go?** | A request for a note that names no place is asked once: Enio's notes or the Notes app. | Type "write a note with…", then press **Enio's notes** or **The Notes app**, or type "Enio" or "the app".<br>**Needs:** English phrasings only; with desktop control off there is no question<br>**You:** Approve the plan when you choose the Notes app |
| **Naming the note's place** | Saying where the note goes in the request skips the question. | Type "write a note **in Enio** with…" or "make a new note **in the Notes app**…".<br>**Needs:** The Notes app needs desktop control on<br>**You:** Approve the plan for the Notes app |
| **Selection verbs** | Rewrites selected text in place, showing a preview before anything changes. | Select text in the canvas editor, then **Tighten**, **Expand**, **Rewrite…** or **Continue**. Works on any text file.<br>**You:** Press Accept on the preview; one-step Undo |
| **Discuss** | Opens a comment thread anchored to selected text; the AI answers grounded in the passage. | Select text and press **Discuss**, with an optional opening question. Threads live under the editor; clicking a quote selects it. |
| **Edit a note from chat** | With a note open beside the chat, what you type in the conversation changes that note. | Open a note, then type e.g. "make the intro shorter". Asking for another note makes a new note. |
| **Export or discard a note** | Exports a copy of a note, or moves the note and its comments to the macOS Trash. | **Save a copy** exports it; Discard trashes it, and Put Back restores both note and comments.<br>**Needs:** Notes never offer "Open with…" or "Show in Finder" |
| **Document library** | Files dropped into the library folder become searchable in chat; answers name the file each passage came from. Documents Enio wrote are indexed too, under `created`. | Drop files into `~/enio-workspace/library/` (each subfolder is a category), then ask "search my library for…".<br>**Needs:** Text files and text-layer PDFs only; over 512 KB skipped |
| **Library indexing** | The library rescans on each search and every 5 minutes; two commands show it and force a scan. | `enio library` shows what it holds per category; `enio library scan` indexes new and changed files now.<br>**Needs:** Without embeddings, new files are keyword-searchable only until a later scan |

### Apps

More in [Apps](apps.md), [Agents and routing](agents.md).

| Feature | What it does | How to reach it |
|---|---|---|
| **Apps list** | Shows the apps you have, the ones that come with Enio and the unfinished; adds and deletes. | **Apps** (grid icon) in the status bar, or the **Apps** tile on the empty chat screen. Press **Add**, or the bin to delete.<br>**Needs:** None is added until you add it; Follow-ups brings Contacts with it. Deleting is for good: the app, its records and its automation, after a dialog that says so.<br>**You:** Only you add or delete an app. |
| **Contacts** | A list of people: name, phone, email, company, role, notes. | Add it from the Apps list, then its tile on the empty chat screen, or type "open contacts".<br>**Needs:** Its own list; nothing is brought in from the Mac's Contacts app or an account |
| **Follow-ups** | A log of who you spoke to and what comes next, with views for what is due and who has gone quiet. | Add it from the Apps list; open it from its tile.<br>**Needs:** Uses Contacts, which is added with it |
| **Make an app** | An editor where you say what an app keeps, tick its views and give one thing you would ask it; Enio's own code writes the rest. | **Apps** → **New app**: **Enter details manually**, fill in **Data for the app**, **Views** and **How you will ask**, then **Add app**.<br>**Needs:** No model is asked. At most 6 kinds of thing, 16 fields in each and 8 views; views are tables.<br>**You:** Nothing is an app until you press **Add app**. |
| **An app that does something by itself** | An app may own one automation with a schedule, with or without any data of its own: a greeting every morning is an app that keeps nothing. | **Apps** → **New app** → **What it does**: say what to do and when, then **Add app**. On the app's page, **Run now** runs it at once, and **Turn schedule off** stops it. In chat, "run" and the app's name runs it too.<br>**Needs:** The schedule is on from Add, as you picked it; no first run is needed. A scheduled run tells you what it said in a macOS notification.<br>**You:** You add the app and turn its schedule off or on. |
| **Unfinished apps** | A draft saves itself as you type and waits in the list until it is added or discarded. | **Apps** → **Unfinished**: **Resume**, or the bin to discard.<br>**Needs:** A draft with nothing put in it is not kept. |
| **Draft an app by describing it** | Enio's own model writes a first draft from your description: the things, their fields and each field's kind. Enio's code works out the rest. | In the editor, **Describe it**: type what the app should keep, leave **Written by** on **Enio**, press **Draft**; **Cancel** stops it.<br>**Needs:** A first try to read through; not measured on a model yet. A failure ends on one sentence and sends nothing anywhere.<br>**You:** Read the draft, change it, press **Add app**. |
| **Draft an app with a cloud model** | A provider you hold a key for writes the draft instead; the exact text it will be sent is shown first. | **Describe it** → **Written by**: pick the provider, read the text in the box, press **Draft with …**.<br>**Needs:** A cloud model key, saved or switched on from the environment. Sends fixed instructions, your description and the names of what Contacts keeps, never a row. Never remembered, never a fallback; not measured yet.<br>**You:** You pick the provider and press, each time; billed to your key. |
| **Inside an app** | The app takes the window with its chat beside it: views, search, a row's detail, a form to add or edit. | Open an app; pick a view; click a row; **Edit**, **Delete**, **New …**; **Chat** (⌘J) puts the chat away and brings it back; the back arrow leaves.<br>**You:** Every save and delete is your press; **Undo** takes back the newest change. |
| **Fill a form from chat** | Told something an app holds, Enio fills the form in and stops; the row is written when you save. | Type "add Bruno Dias from Acme to my contacts" or "I talked to Tom today about the renewal".<br>**Needs:** At least one app added; routing on<br>**You:** Press **Save** or **Discard** on the card. |
| **Only what you said** | A day, a number, an address or a next step you did not give is left off the card. | Nothing to do; fill in what is missing on the card before saving. |
| **Which person?** | A name that is two rows is asked about; a name that is nobody offers to add them. | Press the button with the right name, or **Add …**. |
| **Ask an app** | Reads a view or looks rows up, and answers from them; a view comes back as a table. | Type "who have I not spoken to in a month?" or "what do I have on Lena Park?"; click a row to open it in the app. |
| **Which app?** | With several apps a message is matched to one by rule, and asked about when the rule cannot say. | Name the app ("…in Contacts", "@followups") to skip the question, or press its button. |
| **Enio's or the computer's** | "Open contacts" asks whether you mean Enio's Contacts or the Contacts app on the Mac. | Press **Contacts in Enio** or **The Contacts app**.<br>**Needs:** macOS, and a computer app of the same name |
| **Arrange an app** | Picks what each view is drawn as (a table, a list, cards, or a board grouped by a choice field), and picks and orders each view's columns, what a narrow list says under a row's name, and the order of a row's page, with fields put out of the way; the app's own rows are drawn beside the controls. It arranges the window only: no row changes, and what Enio reads of a view stays as the app declares it. | **Apps** → the sliders on the app's row: pick a view, then **Shown as** for its kind; drag a line or a table heading, or use the arrows; the eye hides a field on a row's page; **Reset to how the app comes**; **Done**.<br>**Needs:** An app with a view; works on the ones that came with Enio too<br>**You:** Kept as you go, with nothing to approve. |
| **Change an app** | Changes an app that has rows, on a working copy: add fields and things, rename or remove a field, change options and views. | **Apps** → the pencil on the app's row; a copy left open shows **Continue** and **Discard changes**.<br>**Needs:** An app made in the window; one that came with Enio cannot be changed yet. Names, kinds and the order of fields stay as they are.<br>**You:** Nothing changes in the app until you approve. |
| **Review changes** | Shows what approving would do, counted from your rows: what is added, changed, removed and kept, and forms that would be put away. | **Review changes** in the editor, then **Approve** or **Back to editing**.<br>**Needs:** A change that cannot be made is listed with the reason, and then there is no **Approve**.<br>**You:** Press **Approve**; the app as it was is kept. |
| **Put back a field** | A removed field's values stay in the rows, not shown; putting the field back shows them again. | In the editor of a change: **Put back** beside the removed field, then review and approve.<br>**Needs:** A row that still holds a value for it. |
| **Undo last change** | Takes an app back to how it was before its last approved change, as a change you review first. | **Apps** → **Undo last change** on the app's row, then **Approve** or **Don't undo**.<br>**Needs:** Not offered while changes are waiting on the app. Goes back one change; pressed again it brings the change back. Refused when it would take out a thing that has rows.<br>**You:** Press **Approve**. |
| **Describe a change to an app** | Enio's own model turns a sentence into a short list of edits on the working copy, for you to review. | In the editor of a change, **Describe the change**: type "Add a rating to books" and press **Change**.<br>**Needs:** Enio's model only, no cloud choice; not measured on a model yet. What cannot be changed is answered with why.<br>**You:** **Review changes** and **Approve**, as for a change made by hand. |
| **An app's folder** | Each app is one folder holding its definition, its guide and its rows. | `~/.enio/apps/<app>/`; copy it to back it up. `ENIO_APPS_DIR` moves the folder.<br>**Needs:** A removed app is kept under `.removed/`, an unfinished one under `.drafts/`, and the app as it was before each change in its own `.versions/` |

### Projects and code

More in [Projects](projects.md), [Chatting](chatting.md).

| Feature | What it does | How to reach it |
|---|---|---|
| **Projects** | Standing context for a body of work: description, instructions, and attached files and folders with notes. | Briefcase icon in the status bar: create a project, attach with the picker, write instructions, and open it.<br>**Needs:** Caps: name 60, description 200, instructions 600, note 120 characters<br>**You:** Only you create, attach and open; no tool can |
| **A project from what Enio built** | Makes a code project of a folder Enio made in a conversation, opens it, and moves the conversation into it. In a code project Enio is told the folder's files by name and reads the ones last changed before it answers. | **Open as a project**, under the reply that made the code.<br>**You:** Only your press does this; no tool can |
| **Project commands** | Creates a project, attaches paths to it and opens it from a terminal. | `enio project new game --type code --desc "..."`; `enio project attach game ~/code/platformer --note "..."`; `enio project open game`. |
| **Active project chip** | Shows which project is active; leaving lands you in a fresh chat outside the project. | The chip in the status bar; press **×** to leave. |
| **Project types** | `general`, `code` or `planning`: a template and a routing prior, never a hard mode. | Pass `--type` to `enio project new`, or pick it in the menu beside the name in the app; the project editor changes it later. |
| **Attached folders** | Each attached folder or file is addressed by its alias as the first path segment. | Attach in the project editor or with `enio project attach`; detach in **Projects**. Example path: `platformer/src/player.gd`.<br>**Needs:** Refuses the filesystem root, your home directory, and Enio's data directory<br>**You:** Attaching is your act; no tool can |
| **Add to / From project…** | Grants a folder to the open project, or references a file in its attached folders in place. | The composer's paperclip menu → **Add to project…** or **From project…** (walk in, search, or attach a whole folder).<br>**Needs:** A project open<br>**You:** You pick what is granted by hand |
| **Where new files go** | Plain-path files become assets tagged with the project; code goes into a sole attached folder. | Automatic. In a `code` project with exactly one attached folder, `src/app.js` means `<alias>/src/app.js`.<br>**Needs:** Documents (`.md`, `.txt`) are still assets |
| **Resume by project** | Conversations belong to their project; opening one opens its project, and launch restores the last open project. | `enio project open` resumes the most recent conversation; the history dialog filters to the project and badges each row. |
| **Missing attached folder** | A moved, renamed, deleted or unplugged folder is marked *missing* rather than treated as empty. | Reconnect the drive, or detach the folder in **Projects** and attach it from where it is now. |
| **Project skills** | A `skills/` folder inside the project shadows global skills by name while the project is open. | Scaffold one with `enio skills --new NAME --project NAME`; the Skills panel marks it with a *project* badge. |
| **Example project skills** | Two example skills ship: `delegate-coding` for `code` projects and `project-planning` for `planning`. | Nothing to copy: like the other bundled skills they are read from the installation and are there in every project. |
| **Code search** | The coder searches attached folders by content and file name, returning ranked `path:line` locations. | Ask the coder to find something; it uses its `search_code` tool. Without a project open it searches the workspace.<br>**Needs:** In a git repository, only what `git ls-files` reports; over 512KB skipped |
| **Look before you guess** | When your message names a file, Enio searches for it before the model's first call. | Name the file in your message, e.g. `src/greet.ts` or `README.md`.<br>**Needs:** A project open |
| **Exact edits and stash** | The coder changes files with exact single-match edits; a replaced file's previous version is kept. | Automatic. Previous versions are kept under `~/.enio/stash/` (the fifty most recent). |
| **Verify command** | After a turn's first code write, the project's test or build command runs and the model sees it. | Set it in the project editor, or leave it blank to detect e.g. `npm test`, `cargo check`, `go build ./...`.<br>**Needs:** A saved command must pass the command allowlist |
| **Running commands** | Commands that never exit run in the background; the status bar shows a count while any run. | Click the count in the status bar for the list: the command, where it ran, what it printed, and Stop.<br>**Needs:** At most three at a time; they run until you quit Enio<br>**You:** Only you can see the list and stop |
| **local-preview skill** | Teaches the agent to serve a folder on localhost, confirm it answers, and hand you the URL. | Bundled `local-preview` skill; the agent serves the folder and gives you the URL to open.<br>**Needs:** It cannot tell you how the page looks |
| **Terminal** | A terminal of your own in the desktop window: your login shell, in tabs, opened where the work is, each tab showing what runs in it and on which port. No agent types into it or reads it, and it is not on the HTTP endpoint; **Send to Enio** puts its last lines in the message box for you to send, and **To terminal** on a reply's shell block puts the command at your prompt for you to run. | The terminal button in the top bar or **Ctrl+`**; **Terminal** under a reply that made an app opens one in that app's folder.<br>**Needs:** the desktop window |
| **Sending while Enio replies** | A message sent during a reply waits in a list over the message box and is sent when the reply is done, in order. Stopping a reply holds the rest. | Type and press Return as usual; × removes a waiting message, **Resume** sends them after a stop.<br>**Needs:** the desktop window |
| **Appearance** | Draws the window light, dark, or the same as the computer. | **Settings → Appearance**.<br>**Needs:** the desktop window |
| **Your editor** | Opens files and folders in your detected code editor, so code is edited where you edit code. | **Edit in Cursor** on a file in the canvas; **Open in Cursor** on an attached folder in the project editor.<br>**Needs:** Detects Cursor, Visual Studio Code, VSCodium, Zed, Sublime Text, Nova, BBEdit |
| **Open in editor by asking** | Opens a file or the project in your editor straight from chat, with no agent involved. | Type "open the project in cursor", "open src/app.js in my editor" or "open todos/index.html with vs code".<br>**Needs:** Only paths you attached or Enio wrote can be opened |
| **Editor choice** | Shows and changes which editor is used; with several found, the first **Edit in…** asks once. | **Settings → Your apps**. |
| **Links to written files** | After the coder writes, the notice under the reply links the written files to your editor. | Click a file link in the notice under the coder's reply. |
| **Delegate to a coding CLI** | The `delegate-coding` example skill hands a big change to Claude Code or Gemini CLI. | The skill is bundled; add `claude` or `gemini` to `ENIO_EXTRA_COMMANDS`.<br>**Needs:** Claude Code or Gemini CLI installed; `ENIO_EXTRA_COMMANDS` set |
| **Deleting a project** | Removes the project's folder and index, never the attached originals; its conversations and assets stay. | Delete the project; the page does not say where the control is.<br>**Needs:** Files it generated before assets existed go with it |

### Remote access

More in [Remote access](remote-access.md), [Configuration](configuration.md).

| Feature | What it does | How to reach it |
|---|---|---|
| **HTTP endpoint** | Serves the agent on `127.0.0.1:8787` for any OpenAI-compatible client. | `enio serve`; in the client set Base URL `http://100.x.y.z:8787/v1`, API key from `enio token`, Model `enio`.<br>**Needs:** A bearer token on every `/v1/*` request, even on loopback. |
| **API key** | Prints or rotates the bearer token; whoever holds it can run shell commands as you. | `enio token`, `enio token --rotate`; send as `Authorization: Bearer <key>` or paste into a client's "API key" field.<br>**Needs:** Generated on first `serve`; kept in `~/.enio/token`. |
| **/ping** | The one route that needs no key; it returns only `{"ok":true}` to show the agent is up. | Request `/ping`; Troubleshooting uses `curl -s localhost:8787/ping`. |
| **Bind address and port** | Sets where the agent listens; by default only this machine can reach it. | `ENIO_AGENT_HOST=0.0.0.0 enio serve`; `ENIO_AGENT_PORT` changes the port from `8787`.<br>**Needs:** Default `127.0.0.1`; binding wider exposes shell commands, prefer a tunnel. |
| **Tailscale (recommended)** | A WireGuard mesh so only your own devices reach the agent from anywhere. | `brew install --cask tailscale`, `tailscale up`, `tailscale ip -4`, then `ENIO_AGENT_HOST=0.0.0.0 enio serve`; client `http://100.x.y.z:8787/v1`.<br>**Needs:** Tailscale on both devices, same account; `0.0.0.0` also exposes the LAN. |
| **Cloudflare Tunnel** | An outbound tunnel to Cloudflare reaches the agent on loopback, behind any NAT. | `brew install cloudflared`, `cloudflared tunnel login`, create and route a tunnel, `cloudflared tunnel run --url http://127.0.0.1:8787 maple`.<br>**Needs:** A domain on Cloudflare; add Cloudflare Access in front. |
| **LAN only** | Reaches the agent from your own network with no tunnel and no third party. | `ENIO_AGENT_HOST=0.0.0.0` plus the API key. |
| **Outbox over HTTP** | With the key, a client can list, edit and send messages Enio wrote; no route writes one. | `GET /outbox`, `POST /outbox/<id>/send`, with `Authorization: Bearer <key>`.<br>**Needs:** `ENIO_EMAIL_SEND=1` for the send to work.<br>**You:** Holding the key is enough to send. |
| **Cloud key over HTTP** | With Enio's key, a client can replace, remove, switch on or use a cloud model's key, and see which providers hold one. | `GET /cloud` (whether one is held), `POST /cloud/key`, `POST /cloud/env`, `POST /cloud/send`; `GET /apps/authors` (which providers could draft an app).<br>**Needs:** Sends are billed to the provider key; no route returns it. |
| **Apps over HTTP** | With the key, a client can read and change every row, make an app, have a cloud model draft one, and approve a change to one. | `GET /apps`, `POST /apps/drafts/<id>/author` (a draft by a model), `POST /apps/drafts/<id>/add`, `POST /apps/drafts/<id>/approve`, with `Authorization: Bearer <key>`.<br>**Needs:** A cloud draft is billed to the provider key and sends only the text the agent showed; it becomes an app only on the add.<br>**You:** Holding the key is enough; nothing asks first. |
| **Remote troubleshooting** | Fixes for 401 errors, connection refused through a tunnel, cellular failures and stalled streaming. | See "If something breaks": `enio token` for 401, `ENIO_AGENT_HOST` for Tailscale, `tailscale netcheck` on cellular. |

### Install, add-ons and switches

More in [Getting started](getting-started.md), [Configuration](configuration.md), [Controlling your computer](mac-control.md), [Browsing](browsing.md), [Projects](projects.md), [Agents and routing](agents.md), [Launcher and automations](pipelines.md), [Models](models.md), [Chatting](chatting.md), [Watches](watches.md), [Troubleshooting](troubleshooting.md).

| Feature | What it does | How to reach it |
|---|---|---|
| **Install** | One script checks hardware, downloads a model sized to the machine, builds the agent and runs tests. | `git clone https://github.com/marizmelo/Enio enio`, `cd enio`, `bash install.sh`; `--yes` skips prompts, `--minimal` installs core only.<br>**Needs:** Node.js 22+ and git; new Mac: `xcode-select --install` first. |
| **Platform support** | Apple Silicon runs a local MLX model; Intel Macs, Linux and Windows use Ollama. | The installer picks for your hardware; on Windows run it inside WSL2.<br>**Needs:** Apple Silicon: ~15GB disk, 16GB RAM recommended; `install.ps1` isn't written. |
| **The enio command** | Lets you type `enio` instead of `node dist/index.js`. | The installer creates it, with `npm link` or a link in `~/.local/bin`. If it could do neither, `node dist/index.js start` from the enio folder does the same. |
| **Add-ons** | Installs optional parts later: web search, browser rendering, image descriptions, voice input, 3D face, inspector UI, Maple. | `enio addons`; the avatar page shows one by name, `enio addons add avatar`.<br>**Needs:** Docker for web search (SearXNG). |
| **Dock app** | A double-clickable launcher that finds your installed Enio and starts everything. | `cd desktop && npm run dist`; move the app from `desktop/build/` to Applications.<br>**Needs:** The install must still exist; the app does not contain Enio.<br>**You:** Asked once where Enio is, if not found. |
| **Where things live** | Enio keeps its files in a workspace folder and its data in `~/.enio`. | `~/enio-workspace` for files, `~/.enio` for database, token, settings and logs, `~/.enio/runtime` for the model. |
| **Setting switches** | Settings are environment variables read at startup; a few choices are stored in `~/.enio`. | Set `ENIO_*` before starting; nearly all also accept a `MAPLE_` prefix; models.md puts `export` lines in `~/.enio/env`.<br>**Needs:** A change takes effect at the next start. |
| **Desktop control switch** | Lets Enio change things on the computer: plans, AppleScript and screenshots. | `cd desktop && ENIO_DESKTOP=1 npm start`, or **Control my computer** on the launcher, then **Enable desktop control**. **Settings → This computer** has **Turn off**.<br>**Needs:** Off by default; macOS only.<br>**You:** Each plan still waits for your approval. |
| **Auto-run switch** | Lets scripts you marked safe run without asking; the variable overrides the Scripts tab switch. | Use **Run safe scripts automatically** on the **Scripts** tab of the Automations panel; `ENIO_AUTO_RUN` set to `1` or `0` overrides it.<br>**Needs:** Off by default; only scripts you ticked "safe".<br>**You:** You mark each script safe yourself. |
| **Page actions switch** | Lets the agent click, type and submit on web pages; browsing is read-only without it. | `export ENIO_BROWSER_ACT=1`<br>**Needs:** Off by default; Playwright installed; means trusting the pages visited. |
| **Saved browser session switch** | Set to `0`, stops saving the agent browser's cookies and logins between runs. | `ENIO_BROWSER_PERSIST=0`; the browser then starts fresh every run and `enio login` refuses to run.<br>**Needs:** Saving is on by default. |
| **Shell allowlist switch** | Lifts the allowlist that limits which shell commands the coder agent may run. | Set `ENIO_ALLOW_ANY_COMMAND`.<br>**Needs:** Unset by default. |
| **Extra shell commands** | Adds named commands to the shell allowlist, such as provider CLIs for the `delegate-coding` skill. | Add `claude` or `gemini` to `ENIO_EXTRA_COMMANDS`.<br>**Needs:** Named only in projects.md, not in Configuration. |
| **Routing switch** | Set to `0`, turns routing off: one agent gets every tool up to the sixteen-tool cap. | `ENIO_ROUTING=0`<br>**Needs:** On (`1`) by default; `ENIO_MAX_TOOLS` sets the cap. |
| **Fast routing switch** | Set to `0`, turns off the quick example match so the model router decides every request. | `ENIO_FAST_ROUTE=0`<br>**Needs:** On (`1`) by default. |
| **Chat plans switch** | Set to `0`, stops Enio drafting a plan when a chat request needs more than one agent. | `ENIO_FLOW_PLANS=0`<br>**Needs:** On (`1`) by default. |
| **Draft model switch** | Set to `1`, serves with a 0.6B draft model: faster answers that are measurably less exact. | `ENIO_SPECULATIVE=1`; download the 0.6B from the Models panel first.<br>**Needs:** Off by default; Qwen3 4B or larger; small machines skip it. |
| **Backend switch** | Chooses the model server: `maple` (the default on Apple Silicon), `ollama` (the default everywhere else), `apple`, `lmstudio`, `llamacpp` or `custom`. | For Apple Intelligence: `ENIO_BACKEND=apple ENIO_MODEL=apple-foundation enio start`.<br>**Needs:** `apple` needs macOS 26+ with Apple Intelligence on. |
| **Voice switch** | The voice for spoken replies is built in; this turns reading aloud off. | Set `ENIO_TTS=off`; `ENIO_TTS_VOICE` picks the voice.<br>**Needs:** Voice conversation also needs speech recognition (`enio voice --install`). |
| **Watch heartbeat switch** | Sets how often watches are checked, or turns the checks off. | `ENIO_HEARTBEAT` takes a cron expression; `off` disables it.<br>**Needs:** Default every 30 minutes; the desktop app open, or `enio serve` or `enio daemon` running. |
| **Other settings** | Paths, model tuning, vision, dictation, the face file and limits are also environment variables. | See Configuration: `ENIO_WORKSPACE`, `ENIO_DATA_DIR`, `ENIO_MODEL`, `ENIO_MAX_TOKENS`, `ENIO_CONTEXT_BUDGET`, `ENIO_VISION_MODE`, `ENIO_VOICE_MODEL`, `ENIO_AVATAR`. |
| **Inspector** | A trace UI showing each turn: the agent picked, memory retrieved, every tool call and timing. | `enio inspect`; port `8788`, changed with `ENIO_INSPECT_PORT`. The model server log is `~/.enio/model-server.log`.<br>**Needs:** The inspector UI is an `enio addons` extra. |
| **Server status check** | The app polls the model server and the agent and clears the error when they return. | Watch the status bar; check by hand with `curl -s localhost:8080/v1/models` and `curl -s localhost:8787/ping`. |
| **Model memory limits** | Caps how much memory the local model's conversation cache may hold. | Lower `ENIO_PROMPT_CACHE_SLOTS`, `ENIO_PROMPT_CACHE_GB` or `ENIO_MAX_TOKENS_WRITE`.<br>**Needs:** Lowering the cache costs speed on follow-up turns. |
| **Troubleshooting page** | Explains claimed actions that did not run, clicking, Accessibility, empty replies, screenshots and missing files. | Open Troubleshooting and find the heading that matches; for a missed action say **"propose a plan to …"**. |
