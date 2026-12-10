---
title: Projects
layout: default
nav_order: 5
---

# Projects

A project gives Enio standing context for a body of work: what it is about,
how you want it handled, and which files and folders matter — each with a
note saying what it is for. Conversations started under a project belong to
it: they carry its context for good, and opening one later brings the
project with it.

```sh
enio project new game --type code --desc "my Godot platformer"
enio project attach game ~/code/platformer --note "the game source"
enio project attach game ~/Documents/design.md --note "the design doc"
enio project open game
```

In the desktop app the same lives behind the briefcase icon in the status
bar: create a project, attach files and folders with the picker, write
instructions, and open it. The chip then shows which project is active,
because an open project quietly shapes every turn — and carries an **×** to
leave it, since stepping out should be as easy as stepping in. Leaving lands
you in a fresh chat outside the project — the conversation you were in still
belongs to it, and reopening it from history brings the project back. The
project itself, its instructions and every attached file stay exactly as
they were.

## A project from what Enio built

Ask for an app in an ordinary conversation ("build me a todo app in
React") and Enio makes a folder for it among its assets, with no project
round it. Under that reply, beside **Open in your editor** and
**Terminal**, is **Open as a project**. One press makes a code project of
that folder, opens it, and moves the conversation into it, so you stay
where you are with the project's chip now showing.

It is worth pressing before you ask for changes. In a code project Enio:

- knows which files the folder holds, by name, and is told that a file
  not on that list is not there;
- reads the files you last changed before it answers, so a change is made
  to the file as it is and not as it was three messages ago;
- runs commands in that folder, and after an edit runs the project's
  check when it has one ([Editing and verification](#editing-and-verification)).

Nothing does this for you: a project is only ever opened by you. The
button makes the project the first time and opens the same one after
that. If the folder holds more than one app, the project is the one the
file belongs to (the nearest folder above it with a `package.json` or the
like). Leaving the project and deleting it work as for any other; the
folder and its files stay among your assets.

## Not a mode

Tools like Claude Code make the folder the identity: you `cd` in and enter
code mode. Enio deliberately does not. A project is a *contextual overlay* —
routing keeps working, so a question about email inside a code project still
goes to the mail agent. What the project adds:

- **A prior for the router.** A `code` project makes the ambiguous "fix this"
  mean the coder; it never overrides a plainly different request.
- **Instructions and notes in the prompt.** Every agent sees the project's
  one-line description, its instructions, and the attachment list with your
  notes.
- **Wider (but still granted) file access** — see below.
- **Project skills.** A `skills/` folder inside the project shadows global
  skills by name while it is open. Scaffold one with
  `enio skills --new NAME --project NAME`.

## Types

`general`, `code`, or `planning`. The type is a template and a routing prior,
never a hard mode. You pick it when you create the project (`--type` on
`enio project new`, or the menu beside the name in the app; `general` if you
pick nothing), and the same menu in the project editor changes it later; the
CLI has no command for that. Two example skills ship for them: `delegate-coding` (for
`code` — hand a big change to Claude Code or Gemini CLI if installed, see
below) and `project-planning` (for `planning`). Nothing has to be copied:
like the other bundled skills they are read from the installation and are
there in every project (see [Skills](skills.md)).

## How paths work

Each attachment is addressed by its **alias** — its folder or file name,
shown in the project editor. The alias is the first path segment everywhere:
`read_file` on `platformer/src/player.gd` reads inside the attached folder
whose alias is `platformer`. A new file given a plain relative path
(`notes.md`) becomes an [asset](assets.md): it is saved in the dated asset
store with the request that made it, tagged with this project.

**One exception, for the common case.** A *code* project with exactly one
attached folder treats that folder as the project: a plain code path
(`src/app.js`) means `<alias>/src/app.js`, so "build me an app" lands in the
folder you attached for it rather than somewhere out of sight. Documents
(`.md`, `.txt`) are still assets, and with several folders attached — or
none — every plain path is, because then "plain path" is genuinely
ambiguous. Either way the Assets list shows what was made and where. Conversation attachments stay in
the global workspace and remain readable either way; an attachment can never
fail a turn.

`run_command` runs in the sole attached folder when there is exactly one, and
takes an `in` parameter naming an alias when there are several.

**When an attached folder goes missing.** An attachment remembers where it was
attached from. Move, rename or delete that folder — or unplug the drive it
lives on — and Enio says so rather than treating it as empty: the Files tree
marks it *missing* and shows where it used to be, the project editor shows
the same on its row, and the agent is told it cannot read or write there
until you attach it again. Nothing is created at the old location in the
meantime. Reconnecting the drive is enough on its own; for a moved folder,
detach it in **Projects** and attach it from where it is now.

A command that never exits — a web server, a watch build — is started in the
background instead of being waited on, so the turn can carry on and check it.
Those keep running until you quit Enio, at most three at a time, and the
oldest is replaced rather than piling up. While anything is running the status
bar shows a count — click it for the list, with the command as it ran, where
it ran, what it printed, and a Stop button. No agent can reach that list or
stop anything: starting is a tool call, seeing and stopping are yours. The bundled `local-preview` skill is
what teaches the agent to use it: serve the folder on localhost, curl it to
confirm it answers, and hand you the URL to open. It will not tell you how the
page *looks* — it has no eyes on it, and saying so is part of the skill.

## Editing and verification

Three things the harness does for the coder, because at this model size
asking for them in the prompt measurably did not produce them:

**Look before you guess.** When your message names a file — `src/greet.ts`,
`README.md` — the harness runs `search_code` for that name *before* the
model's first call, so the path it then uses is one it was shown rather than
one it remembered. Every path error in the coder's traces had been a guessed
name. Project-only: without a project open, search is content-only, and "no
matches" for a file that exists would mislead.

**Edits are exact, not rewrites.** The coder changes an existing file with
`edit_file` — an `old_string` that must appear exactly once, and the
`new_string` to put in its place. Zero matches or more than one is an error
naming the file, and nothing is written. Whenever `write_file` does replace
an existing file, the previous version is kept under `~/.enio/stash/`
(the fifty most recent), and the result says so. `write_file` stays for new files
and whole documents. Whole-file rewrites were the only write before, and a
small model asked to fix one line of a long file regenerates the rest and
drifts. (If the model copies the passage out of `read_file`'s numbered
output, gutter included, the gutter is stripped — only on a miss, and only
when every line carries it.)

**The tests run after the edit.** The first time a turn writes a code file,
the harness runs the project's **verify command** and the model sees the
result before it answers — once per turn, not after every write. The command
is the one set in the project editor, or, left blank, detected from the
attached repo: `npm test` when `package.json` has a real test script, else
`npx tsc --noEmit` when there is a `tsconfig.json`; `cargo check`;
`go build ./...`; `python3 -m pytest -q`. Documents (`.md`, `.txt`) trigger
nothing. A saved verify command is checked against the command allowlist
when you save it — a command the shell would refuse is refused in the
dialog, not at 3am.

Conversations can hold standing attachments of their own (**Add to
conversation…** in the composer's paperclip menu) with the same alias grammar, the
same refusals (no attaching `/`, your home folder, or enio's own data), and
the same 120-character note cap — refused, never truncated. When a project is
open, its aliases win a name collision: the project is the context you
deliberately opened, so a conversation attachment can never shadow it.

## Your editor

Enio works beside your editor rather than replacing it. The canvas previews
a file and takes small edits; code is edited where you edit code.

- **Detection.** Enio looks for Cursor, Visual Studio Code, VSCodium, Zed,
  Sublime Text, Nova and BBEdit. One found is used without asking; with
  several, the first **Edit in…** asks once and remembers; **Settings →
  Your apps** shows and changes the choice. With none, files still open in
  the system's default app.
- **From a file.** Open a file in the canvas and press **Edit in Cursor**
  (or whichever). Open with… and Show in Finder stay for everything else.
  A file that is one of several Enio made together (an app, under
  `assets/`) opens with its folder, so the editor shows the whole thing
  and not a lone tab. A document on its own opens alone.
- **From a folder.** Each attached folder in the project editor has **Open
  in Cursor**, which opens the folder as the editor's workspace.
- **From chat.** *"open the project in cursor"*, *"open src/app.js in my
  editor"*, *"open todos/index.html with vs code"* — handled by Enio
  directly, no agent involved; only paths you attached or Enio wrote can
  be opened.
- **After the coder writes.** A reply that made several files with source
  among them has one **Open in Cursor** button under it (or whichever),
  which opens their folder; the files are listed a line below, collapsed.
  Under it is the folder's full path, which a click copies: a reply names
  its files relative to the workspace, and a terminal is not in it.
  A single file is a chip that opens it beside the chat, with a link to
  open it in your editor.

The disk is the shared state: your editor, the canvas and the agent all
read and write the same files, so an edit in either place shows in the
other.

## A terminal in the window

The desktop window has a terminal of your own along its bottom edge: your
login shell, with your `PATH` and your tools, the same as a tab in the
Terminal app.

- **Open it** with the terminal button in the top bar or **Ctrl+`**. The
  same key puts it away. It opens in the first folder of the open
  project, and otherwise in the workspace.
- **From a reply.** A reply that made several files has **Terminal**
  beside **Open in Cursor**: a new tab in the folder those files are in,
  ready for `npm install` or whatever the app needs. A `cd assets/…` line
  in a reply's command is shown with the folder's full path for the same
  reason, so the command can be pasted anywhere.
- **Tabs.** **+** opens another in the same folder, so a dev server can
  run in one while you work in the next. Put away is hidden, not closed:
  what is running goes on running, with what it printed. A tab's **×**
  ends its shell, and so does `exit`. Quitting Enio ends them all.
- **Height.** Drag its top edge, or focus the edge and use the arrow
  keys.

- **What is running.** A tab with a program in it shows a green dot, the
  program's name and the port it listens on, and the terminal button in
  the top bar keeps a dot while anything runs behind a panel you put
  away. A button with the address (`localhost:5173`) opens the page in
  your browser. Closing such a tab, the window or Enio asks first.
- **Send to Enio.** The button beside **+** puts what you selected, or
  the last lines of the tab, into the message box, with the folder and
  what is running. Nothing is sent: you read it, add your question, and
  send it yourself. Only the end is taken (about forty lines), because
  that is where an error is.
- **To terminal.** A block of shell commands in a reply has a **To
  terminal** button beside **Copy**. It puts the command at the prompt of
  the tab in front, or of a new tab when that one is busy running
  something. It is not run: you read it at your prompt and press Return.
  A list of steps arrives as one line joined with `&&`. A block that is
  one command over several lines is put as written, and only into a shell
  that holds a paste at its prompt (zsh does); otherwise you are told to
  copy it.

The terminal is yours and not the agent's. No agent types into it or reads
it: the coder runs its own commands through its allowlist, as before, and
says in the reply what it ran. One fact does reach a turn: where a program
of yours is already listening. Asked to "run the app" while its server is
up in a tab, the coder is refused a second one in that folder and told the
address to give you. It is also not reachable over the network:
the shells live in the desktop window and nothing on Enio's HTTP endpoint
leads to one. A window opened in a browser has no terminal.

## Search

The coder has a `search_code` tool: query in, ranked `path:line` locations
out. It also matches file *names* (the index covers paths), which is what
the look-before-guess seed above relies on. It is deterministic — SQLite full-text search over the attached folders
plus live ripgrep, no embeddings — and its index lives inside the project
folder, refreshed incrementally. In a git repository it indexes what
`git ls-files` reports, so `.gitignore`d build output and `.env` secrets stay
out. PDFs are indexed by their extracted text layer, so "find X in my resume"
works; other binary files and anything over 512KB are skipped. Without a
project open it searches the workspace.

`AGENTS.md` and `CLAUDE.md` files in attached repos get no special treatment:
they are indexed and searchable like any other file, and they are a signal
the repo is set up for the provider CLIs the `delegate-coding` skill knows
how to drive (add `claude` or `gemini` to `ENIO_EXTRA_COMMANDS` to allow
that).

## The caps

The description, instructions, and per-attachment notes load into the model's
context on **every** project turn, and Enio's context budget follows the
selected model — the smallest supported budget is 2,000 tokens. So the fields
are hard-capped (name 60 characters, description 200, instructions 600, note
120) and an overflow is **refused, never silently truncated**: instructions
that quietly lost their second half would degrade exactly when they matter.
The desktop editor shows live counters.

## Consent

Only you can widen what Enio reads. Creating a project, attaching a path and
opening a project are user acts — the CLI or the (authenticated) desktop —
and no tool the model holds can do any of them. Attaching refuses the
filesystem root, your home directory itself, and Enio's own data directory.
The active project is process memory: when Enio restarts it has no project
open, and one is opened again only by you — a click, a command, or launching
the desktop app, which reopens the project you last had open (see
[Resume](#resume)). Deleting a project (**Delete project** in the project editor, which deletes at once
without asking, or `enio project delete NAME`) removes its folder and index, but never
the attached originals. Its conversations stay in history, and what it made
stays in [Assets](assets.md), still tagged with the project's name. Files it
generated before assets existed sit in the project's own folder and do go
with it.

## Resume

Conversations started under a project belong to it. `enio project open`
drops you into the project's most recent conversation; the desktop does the
same, and its history dialog can filter to the current project. A
conversation opens *with* its project: pick any conversation from history
and the scope follows — its project opens, or, for a conversation started
outside any project, the scope closes. The badge naming the project on each
history row is what tells you where a click will land. Launching the desktop
app restores the project you last had **open** — leaving one sticks, so a
left project stays closed across restarts, and if the newest conversation
belongs to a project you left, the app starts a fresh chat rather than
dragging you back in.
