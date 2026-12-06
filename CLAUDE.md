# Working on enio

A local AI agent: tools, memory, skills, automations. Runs against Maple
(Apple Silicon) or any OpenAI-compatible server.

```sh
npm run typecheck
npm test          # 524 tests, no model server needed — the model is stubbed
npm run build     # tsc; dist/ is what actually runs
npm run lint      # the renderer only; tsc does not see desktop/renderer
```

Always run the tests. They stub the model, so they're fast and need nothing
running.

The lint exists for one bug class the rest of the toolchain cannot see: the
renderer is plain JSX, esbuild treats a bare identifier as a global, so an
unimported component builds green and throws at render. It runs inside the
desktop build too, so that failure is a build failure rather than a white
window.

---

## The four documents

| | For | Read it when |
|---|---|---|
| `README.md` | Users | The pitch and a quickstart. Keep it short — depth belongs in `docs/`. |
| `docs/` | Users | How to use any feature. GitHub Pages serves this folder. |
| `CLAUDE.md` | You, now | Before changing code — it lists what must not be casually undone |
| `DECISIONS.md` | You, later | Before proposing an architectural change |

`docs/` is checked by `src/docs.test.ts`: every environment variable, tool,
script and agent it names must exist, every page needs Pages front matter, and
internal links must resolve. Prose drifts silently otherwise — the README
accumulated four false claims in a single session before that test existed.

`docs/how-it-fits.md` is the map: four figures and one row for every feature.
It repeats the other pages on purpose, so a change to how a feature is reached
is a change there too, and the test cannot see a row that has gone stale. Its
figures (`docs/images/fits-*.svg`) are SVG text edited by hand; the test reads
them for agents and variables, nothing else.

**`DECISIONS.md` is the one that is easy to skip and shouldn't be.** It records
what was *considered and rejected* — which nothing else captures. `git log`
shows what was done, never what was deliberately declined, so without it you
will re-argue settled questions and rediscover dead ends.

It covers: the agent frameworks evaluated and why the loop stayed hand-rolled;
why the knowledge graph is derived rather than authoritative; why skills instead
of more MCP servers; why desktop control is scripting rather than pixel
automation; libraries that turned out to be dead ends (Kùzu, LadybugDB, nut.js);
the bugs that already cost real time; and a list of things deliberately **not**
built, each with the condition under which it would become worth building.

It also ends with genuinely open questions. Those are open, not rhetorical —
treat them as unknowns rather than inheriting them as settled.

**`docs/remote-access.md`** covers reaching the HTTP endpoint from outside the
machine: Tailscale and Cloudflare Tunnel setups, why NAT traversal works the way
it does, and the bearer-token auth. Relevant to code changes in one respect —
anything touching `src/server.ts` or auth should keep it accurate, since the
security model is documented there rather than here.

---

## The constraint everything else follows from

**The model is small.** The default is a 4B (Qwen3 4B Instruct); Maple, the
optional alternative, has ~1B active parameters; everything must still work at
that floor. Nearly every design decision here exists because of that, and most
of them look like over-engineering until you remember it. Never size anything
off model identity — `contextBudget()` is the only knob that follows the
selected model.

Concretely, a ~1B-active model:

- picks tools badly once it can see more than a handful
- emits malformed JSON often enough that repair is a normal path, not an edge case
- loses the thread after three or four tool calls
- produces inconsistent vocabulary when asked to generate freely
- is far better at *classification* than at open generation

If you are about to make something depend on the model reliably making a
judgement call, stop and check whether you can turn it into a choice from a
short closed list instead. That single transformation is behind the specialists,
the router, memory extraction, and skills.

---

## Invariants — do not undo these casually

Each of these was a deliberate decision with a reason. If one is genuinely
wrong, change it and update this file. Do not change one by accident.

**The 16-tool ceiling** (`ENIO_MAX_TOOLS`). Past roughly this many tool
definitions the model picks at random. The failure mode is not an error — it is
quietly choosing wrong tools, which looks like the model being stupid. Every
specialist stays at ≤6 tools; there's a test asserting it. When adding a tool,
ask which specialist owns it, not "where can I fit this".

**Specialists have disjoint tool sets.** That is the whole point. `coder` has no
web access; `researcher` has no shell. Overlap erodes the benefit until you have
one agent with every tool again.

**Users see "agents"; the code says "specialists".** Deliberate, not drift.
"Specialist" describes the architecture accurately and this file, `DECISIONS.md`
and the module names all use it. "Agent" is what anyone who has used an AI
product already understands, so it is what the UI, the CLI help and the
`/capabilities` response say. The line is: anything a user reads says agent,
anything a maintainer reads says specialist. The DB column, the router's own
prompt and its JSON key stay `specialist` — the first needs a migration to
change and the other two are model-facing, where re-wording a working classifier
buys nothing.

**Users see "automations"; the code says "pipelines".** The same split, for
the same reason. "Pipeline" is the accurate word for a graph of nodes the
harness executes, and it is what `src/pipelines.ts`, the DB tables, the HTTP
routes and `docs/pipelines.md` (a published URL) all say. "Automation" is
what someone means when they want a thing that runs itself, so it is what the
UI and the docs prose say. Model-facing text is the exception that proves it:
the tool stays `run_pipeline` — renaming a working classifier's key buys
nothing — but its *description* and the router examples use "automation",
because that is the word arriving in the user's message.

**Users see "scripts"; the code says "recipes".** The third pairing, for the
same reason as the other two. A recipe is a plan the user approved and named,
which enio then selects rather than re-authors; "recipe" describes that
mechanism accurately and is what `plans.ts`, the DB table, the HTTP routes and
`mac_recipe` all say. What the user has is a saved computer script, so the tab
is **Scripts**, the switch says "Run safe scripts automatically", and the docs
say script throughout. `mac_recipe` keeps its name: it is model-facing, and
renaming a working classifier's key buys nothing.

Scheduling is not a separate concept at all. **Tasks were retired as a user
concept** (August 2026): a schedule is a property of an automation, set in the
app or over the API. `src/tasks.ts`, the `tasks` table and `/tasks/schedule`
remain as the machinery, and `enio daemon` still hosts the scheduler — but
there is no `enio task` CLI and no tasks page, because three surfaces
describing a concept the product had stopped presenting is how documentation
starts lying. Watches, which were documented alongside tasks, are their own
thing and kept their own page.

`enio automation` replaced what the task CLI could do, in the automation's own
vocabulary: retiring the old commands had left scheduling reachable only from
the app and the API, which is wrong for something that runs headless. A
CLI-built automation is one step -- a graph is not something to type -- and its
schedule is the same reserved `auto-<pipeline id>` task the panel writes, so
the two surfaces cannot disagree about what is scheduled. The CLI takes cron;
the app keeps its pickers, and the never-show-cron rule stays a *UI* rule.

**One hop only.** Router → specialist → answer. No agent-to-agent conversation.
Every hand-off compounds error and at this model size it compounds fast.

**A request for two specialists gets a draft, never a chain.** Disjoint tools
mean "search the web and email me a summary" has no right route. `flow.ts`
answers it with a pipeline draft — the composer's closed-list choice, shown
as a plan — and the turn ends there. Running is a user act on the card under
that reply, each step its own single hop, and the outcome is written back
into the conversation as a reply the harness assembles from the executor's
results (`flowOutcome`) — never a model's summary of them, and never left on
the Automations canvas, where the first version stranded it. Do not make the
turn run the draft, and do not put the composer in front of every message: alone it called 11 of 127
single-agent requests a flow and costs two seconds, which is why a grammar
check stands in front of it (`scripts/flow-bench.mjs`).

**A step is finished when it did its work, and nobody answers a step.** The
executor called a step finished when its turn returned, and a turn returns
whatever the agent did. Every step run alone on the model
(`scripts/step-bench.mjs`): asked to add an event, the calendar step read the
calendar and ended on "would you like to confirm?"; the mail step wrote a
send out as a sentence; the Code step, asked to explain a failing test,
rewrote `package.json`. Each was a green step. So each ability names the
tools that are its work (`work` in `abilities.ts`) and the executor judges a
step on what it called, never on its reply, which has too many shapes. A
step that reached none of them is run once more and then fails with what it
said, and what is downstream of it does not run. The second run is a clean
turn with one line added (`again`), not a correction that shows the model
its first reply: shown "would you like to confirm?" and told it was wrong, a
model this size answers the correction. A step that ends in a plan fails
too, because a plan needs approval and a run has no card; do not let it sit
pending, and do not run it. A step that only asks to be told something is
not handed the tools that write (`withholds`): a line in the prompt did not
hold. Making a step act made its mistakes real, which is why two exact
checks sit in front of the tools: an event or todo dated for another day
than the one named is refused (`day-check.ts`, next entry's lesson again),
and a step's message goes only to an address somebody gave. Replay the bench
and read the replies before changing `STEP_RULES`, an ability's `work`, or
either check; the count it prints is a floor.

**Memory extraction uses a closed vocabulary** (`src/memory/schema.ts`, nine
relations, six entity types). Open-ended extraction produces `USES` / `uses` /
`USES_TOOL` as three separate relations and a graph that degrades as it grows.
Adding relations measurably increases confusion — anything that doesn't fit
belongs in `facts`, which is free text.

**Raw transcripts are the source of truth; the graph is derived.** That is what
makes `enio reindex` safe and lets a better model rebuild memory later. Never
make the graph authoritative.

**Everything degrades, nothing fails.** No vision model → OCR. No OCR →
dimensions. No embeddings → lexical matching. A tool that can only fail is
*withheld* rather than offered, because a dead-end tool burns the model's
limited attention. An attachment must never be able to fail a turn.

**Irreversible actions are opt-in.** No tool sends mail (next entry), and a
person's Send does nothing until `ENIO_EMAIL_SEND=1`.
IMAP opens with `EXAMINE` so the *server* refuses changes. Anything that can
change the machine is off until `ENIO_DESKTOP=1`. Clicking and typing on web
pages is off until `ENIO_BROWSER_ACT=1` — that one gates a *security boundary*,
not just reversibility: a reader that cannot act is immune to a page's
instructions, and with the flag on a hostile page can become clicks in a
possibly-logged-in session. The blast radius stays the browser (no shell, no
filesystem — the disjointness test in web.test.ts still holds), but do not
weaken the default or widen what an acting browse can reach. The model deciding
to do something irreversible is exactly the judgement it gets wrong.

The gate is about irreversibility, not about touching apps at all: `mac_recipe`
runs fixed read-only scripts chosen from a closed list, and needs no flag —
macOS still prompts for Automation access, which is the consent that protects
the data. Gating a read identically to arbitrary AppleScript made the safest
capability carry the cost of the most dangerous one.

**The model writes a message; a person sends it.** `send_email` keeps its
name (model-facing) and no longer sends: it writes a row in the outbox
(`src/outbox.ts`) and the turn ends there, on the harness's own account of
the message (`ToolOutput.final`). The only code that reaches SMTP or a
connected account is `sendDraft`, and nothing reaches it from a tool, a
step of an automation or a schedule: an authed route, `enio outbox send`,
`/send` in the terminal, the card's button. `ENIO_EMAIL_SEND` therefore
means "Send works", not "the model's call sends" — do not give any tool a
path to `sendDraft`, and do not let a turn carry on after a message is
written (the model then reports it as sent, which is what the dry run
taught it to do). What is sent is the stored row at the revision the
person was shown: edits are saved to it first, and a send names its
revision. The outcome goes back into the conversation assembled from the
row, never from a model. Whoever holds the bearer token can send a waiting
message; `docs/remote-access.md` says so and must keep saying so.

**A cloud model's key goes in and never comes back out, and no tool sends
with it.** Keys for "ask a bigger model" are saved in the window
(Connections → Cloud models) to `cloud.json`, owner-only. `GET /cloud` says
whether one is held and which model would answer, never the key; anything
shown after a failed request has the key taken out first (`scrub`: a
provider can echo it, and so can the runtime's own error); the window clears
its field the moment a key is saved. A key exported in the environment is
used only once the person says so (`setCloudEnv`): counted at once, it put a
billed sender on the hand-off button with nothing chosen. The shell tool
refuses a command that names `cloud.json` or the token and runs without the
exported keys (`tools/shell.ts`), which is a guard against the one-line read,
not a wall: that tool runs as the person. Do not claim more than that. A hand-off run
through a key (`startApiRun` in `handoffs.ts`) is the same job as one run
through the person's own CLI agent: the reviewed file is what leaves, and a
person pressed the button. `cloud.test.ts` holds a test that no tool's name
looks like a way to the cloud; do not add one, and do not make a send
automatic, a fallback, or a step of an automation. Data leaving the machine
is the decision that has to stay loud. Which model answers is the person's
setting, not a constant here: the default goes stale the day a provider
ships its next one. A provider is added by one row in `API_TARGETS` with its
request style read from that provider's own reference, never assumed from
another's: Grok documents a different form from OpenAI's, and GitHub Copilot
has no key at all, only its CLI.

**An app is opened when the person asked for it; otherwise it is
proposed.** The harness marks every `open_app` call in a conversation with
whether the message asked for that app (`openAsked` in `agent.ts`), written
over whatever the call carried. Unasked and already running, nothing
happens and the model carries on. Unasked and not running, nothing opens
and the model is asked for ONE plan whose first step opens the app and
whose other steps do the rest, so the person approves once; when it does
not come back with a plan (or desktop control is off, so there is no
`propose_plan`), the harness proposes the open alone and the turn ends on
that card. This is not the irreversibility gate —
opening is as reversible as ever, and that plan alone can be run with
desktop control off — it is that the person did not choose it. A proposed
plan of any kind ends the turn (`final` again): the model does not get to
report on steps that have not run. What a run did is written into the
thread from the steps' own results (`recordPlanOutcome`). A plan keeps the
request it was written for, which is what **Try again** asks again and
what lets the same request later find the script saved from it
(`matchSavedRecipe`) with no model round. That match only ever *offers*:
it is the harness's guess from words, and a guess must not run anything,
whatever auto-run says.

**A change asked for in words is shown before it is made, and the model
lists edits, it does not rewrite.** In the Automations editor a plan or an
automation can be changed by describing the change. What comes back is
held beside the canvas as rows -- kept, changed, added, removed
(`lib/changes.js`) -- and applied only on Approve; the canvas as it was is
kept so the change can be reverted. For an automation the model returns
edit / add / remove operations and `applyChanges` applies them
(`pipelines.ts`): asked for the whole revised graph it dropped or
renumbered steps the request never mentioned in 5 of 12 requests, and with
operations a step no edit names cannot change at all. Do not go back to
asking for the whole graph, and do not apply a revision without the
before/after. The account a step uses is never set this way.

**A plan and an automation share an editor, not an engine.** A computer
plan opens in the Automations editor (Edit on its card) with its steps as
script nodes, and is handed back to the card with "Use in chat". It is
still stored in `plans`, still run only by `POST /plans/:id/approve`, and
still held to desktop control and one-shot approval. Nothing in the editor
runs, saves or schedules a plan, and a script node must never reach the
automation executor: that would be scripts running with no approval sheet.
Making script steps real automation steps is a design of its own
(DECISIONS.md), not a shortcut to take from the editor.

**A note with nowhere said is asked about; a note in Enio's notes is
written by the model and placed by the harness.** "Write a note with my
grocery list" was a plan in the Notes app every time, because that request
is nearly word for word the example that routes to the operator, and
nothing told any model that Enio has notes of its own. Which was meant is
not in the words, so it is asked (`src/note-home.ts`): a grammar finds a
note being made, a closed list reads a stated home, and with none the turn
ends on a harness-written question with two buttons. The buttons, and a
typed "Enio" or "the app", re-send the request with its home said in words,
so nothing is kept between the turns and the answer counts only for the
turn right after the question. For Enio's notes the model writes the note's
text and nothing else; `createNote` puts it in the store and the harness
says so, the same division as a message and the outbox. The harness also
reads what the note says against what the person said (`noteAdds`): a
number, a word of when, or a run of words they never gave gets the note
asked for again from the start, and then replaced by their own words. The
model is shown the conversation only for a note that is about it, and never
the harness's own "I wrote this…" replies: shown one, it wrote that sentence
as the next note's title. Do not turn the grammar into a model judgement,
and do not widen it: the first version matched a verb near "a note" and
claimed questions ("how do I make a note?"), other agents' work ("add a note
in the README", "a note with what's on my calendar") and prefaces ("Note:
I'm on macOS 15…"); `note-home.test.ts` holds the list, and a request the
grammar misses costs nothing because it is routed as before. Do not fix any
of this by moving the router's examples, which moves every other request
with them. `scripts/note-bench.mjs` replays the writer; run it, and read
what it wrote, before changing `NOTE_SYSTEM`.

**The agent's browser is its own; logins enter it only through `enio login`.**
Session cookies persist in `browser-state.json` (owner-only, `ENIO_BROWSER_PERSIST=0`
to refuse), and the login flow is a *headed* window the user drives — the
password never passes through enio or the model. Never add a path that reads
the user's everyday browser profile or cookie store, and keep `renderPage`
(the stateless fetch) off the state file: a one-shot render carrying logins
would quietly turn every `web_fetch_rendered` into an authenticated request.

**Clicking is by name, never by coordinate.** `window_controls` and
`menu_items` read the macOS accessibility tree, so a plan step says
`click: "Save"` rather than a pixel. This is the same closed-list
transformation as everything else here, and it fails safely: a name that is no
longer there errors, where a coordinate would quietly hit whatever moved into
it. The tree needs Accessibility permission — separate from Automation (-1743) —
and the AX recipes are withheld until it is granted. Match on the *phrase*
"not allowed assistive access", never the bare -1719: macOS reuses that code
for "Invalid index".

Reading, pressing and typing go through `scripts/ax_bridge.py` (pyobjc) when
it is available, with AppleScript as the fallback. This is not a preference
but a capability difference — Calculator reports zero windows to System Events
and twenty-three named buttons to the AX API — and it is faster besides.
Bridge typing sets the field's value rather than synthesizing keystrokes: it
works without fronting the app and *structurally refuses password fields*
(`AXSecureTextField` by role) — do not replace it with an event-posting path,
which would need a third TCC permission for unverifiable delivery (see the
Peekaboo entry in DECISIONS.md). A click still compiles to a script so the
approval sheet keeps showing the text that actually runs, and names reaching
the shell go through `quoted form of`. Actions are compiled at *propose* time
so the sheet shows the text that will actually run.

**A plan step can be AppleScript, shell or Python** (`kind` on the step,
missing means AppleScript). The model writes Python far better than it writes
AppleScript — that asymmetry is the point, since moving work down from GUI
scripting to a library call improves execution *and* authoring. Approving runs
each step under its own interpreter; a recipe must be one kind, because it
becomes a single script.

**Auto-run applies only to recipes a person marked safe.** Two switches:
`ENIO_DESKTOP` says whether this can act at all, auto-run (`~/.enio/automation.json`)
says whether a *vouched* recipe may act without asking. A plan the model has
just composed always goes to the approval sheet, whatever auto-run says — that
line is not negotiable by any setting. An unmarked recipe now proposes rather
than running silently, which is stricter than it used to be.

**A plan can also be revised by prompt** (`POST /plans/:id/revise`). Framed as
a transformation, not an invention: the current steps go in as JSON and revised
steps come back, with an instruction to leave untouched anything the request
did not mention — much closer to the classification this model size is good at
than "write me a plan". It returns the steps rather than storing them, and the
editor shows them beside the current ones before anything is taken (next
entry but one): a bad rewrite costs a glance, never an action. The plan sheet
used to apply a rewrite at once with Undo; that is gone, and the sheet sends
"change it" to the editor.

**The approval sheet is editable, and each step can be tested alone.** What the
user reads is what they consent to, so edits are written back before the run —
the record, the approval and the execution stay one thing. Testing runs the
editor's text without settling the plan.

**The context budget follows the selected model** (`contextBudget()` in
`model-settings.ts`, not a constant on config). It is the band where recall
still holds, not the model's advertised window: Maple measured 4/4 on a
planted fact near 1.5k tokens and 0/4 by 12k, which is where 2000 came from.
It must stay a function, because the model is switchable at runtime and a
constant would keep a large budget after switching *back* to Maple — which
degrades answers with nothing visible going wrong. Numbers for other models
are a conservative step up and explicitly not measured; `contextBudgetMeasured()`
says which is which.

**Compaction folds to 60% of the budget, not to the brim.** Keeping everything
that fits left nothing for the turn's own work — tool results and the reply are
appended after the fold — and made every later turn re-fold at the ceiling, so
the meter sat at 94/95/96% and never fell. The gap between trigger and target
is the hysteresis.

**The tool ceiling belongs per specialist, not to the registry.** With routing
on the model only ever sees one specialist's ≤6, so capping the registry as
well stacked two limits: one extra desktop tool pushed the total past 16 and
silently truncated the end of the list, which is where the web tools live.
Single-agent mode still caps the registry, because there it *is* what the model
sees.

**Projects are defined and opened by the user, never by the model.** No tool
creates a project, attaches a path, or opens one — the only routes in are the
CLI and the authed HTTP endpoints, which is what keeps the sandbox something
the user grants rather than something the model widens. The active project is
process memory: a server restart forgets it, and reopening is a user act —
which includes launching the desktop app, whose boot restore reopens *the
project the user last chose to have open* (recorded in `project-state.json`,
cleared on close, and reopened through the authed endpoint like any other
open). It must never be inferred from data — restoring the newest
conversation's tag instead meant closing a project never survived a relaunch,
and every new chat afterwards silently inherited a project nobody opened.
A conversation *belongs to* the project it was started under, and the desktop
keeps scope and conversation aligned: opening a conversation opens its project
(the history row wears the project's name, which is what makes that click
informed consent), opening an unowned one closes the scope, and leaving a
project lands in a fresh chat rather than stranding the user in a project's
conversation without its scope. That alignment does not soften the
inferred-from-data rule — boot restore still keys off `project-state.json`,
and when it is empty but the newest conversation is owned, the faithful
restore is a fresh chat, because null-while-owned can only mean the user left.
While
one is open the readable roots are the attached paths (addressed by alias as
the first path segment), the asset store and the project's own out dir
(unprefixed paths — new files become assets, files already in out/ are found
where they are), and a read-only fallback to the global workspace for files
that already exist there — conversation attachments must never fail a turn. A project is *contextual*,
not a mode: routing keeps working, the type only biases the router. And every
always-loaded project field (description, instructions, notes) is hard-capped
at save time, sized to the smallest supported context budget — refuse
overflow, never truncate, and never size anything off the model's identity
instead of `contextBudget()`.

**Everything Enio creates is an asset, and its origin lives with it.** A new
file with no stated home goes into this turn's dated folder under
`<workspace>/assets` (`assets.ts`), one folder per turn or per plan run, so
an app of five files is one asset. The folder's `.asset.json` holds the
request that made it (quoted), the agents, the conversation and the project
— on disk beside the files, not in the database, because the database's
account of a conversation is deleted with the conversation and this is the
part that must outlive it. The list is derived from the folders on every
call. Three things not to undo: the store stays *inside* the workspace, so
safePath's single boundary still contains it; a file written into an
attached folder stays there and the store keeps only a pointer, because
attaching the folder was the instruction; and nothing about an asset is
written by the model — "why" is the request and "what" is read off the
content. A new place that creates files goes through `placeNewFile`, never
`join(config.workspace, name)`: that line is how the workspace root became a
pile of `screen-1786307090790.png` with nothing saying what any of it was.

**What Enio knows about this computer is looked up, and the model cannot
change it.** `machine.ts` answers, job by job, where a thing could be done
here (Enio itself, an app, a connected account) and what Enio can do in each
place today. Every row is a closed table entry and a fact the harness holds:
a bundle on disk, a tool in the live registry, a grant, a switch. It is
shown to the person (Settings → This computer, `enio machine`), not put in
any prompt, and no tool reads or writes it. Three things not to undo. A
`can` line is worded for what was measured, so a plan the model writes for a
window is called a guess that often fails, and something never run is
called unchecked; do not round these up. Nothing is probed: whether macOS
lets Enio into an app is learned when the app is used, and a check at
launch would be a permission prompt nobody chose. And it is read-only about
the jobs until choosing is built (the page's one button turns desktop
control off, which is taking a consent back and not choosing a home): a default home is state that decides a later turn, which
DECISIONS already declined once for a turn's answer, so when it comes it is
a setting the person makes on purpose, in one place, never something kept
from a reply. Linux has the same jobs with its own apps and no claim that
Enio can use them.

**An app Enio has actions for is a pack, and a pack adds no tool.** A pack
is a folder (`packs/`, format in `packs/README.md`, loader in `packs.ts`):
which app, the job it serves, a switch, and a short closed list of actions,
each a script file. Reminders is the first; the apps still typed into
`RECIPES` and `machine.ts` are the ones not moved yet, and they move one at
a time. Four things not to undo. A pack never becomes a tool or an MCP
server of its own: its readings join the list `mac_recipe` chooses from and
its changes are step kinds of `propose_plan`, so the ceiling does not move
when an app is added. The harness writes the script: text is quoted and a
date is built from numbers in `compileAction`, and nothing the model wrote
is ever script text. A pack declares and does not judge: a reading of words
(`GRAMMARS`) and arithmetic on a result (`SHAPES`) stay in the harness as
closed tables, and a pack names an entry. And off means withheld
everywhere: the reading, the step kind, the grammar, the guide, the row on
the This computer page. A pack's `SKILL.md` is its guide: the harness puts
it in the operator's role on a turn whose message holds one of the pack's
words, and on no other turn. It is not a catalogue line the model chooses
and fetches. The conversion changed nothing the model is shown
and nothing that runs, byte for byte, and the next one should be held to
the same before anything about it is improved. Only the packs in the
checkout are loaded: a pack somebody else wrote is a script that runs as
the person and "reads" on it is a claim, so that door stays shut until the
saved-script rule is built for it (DECISIONS.md).

**The model proposes scripts; it does not run them.** No specialist has
`run_applescript`. The operator calls `propose_plan`, which stores the script
and stops; execution happens server-side only after the user approves, and
approving is one-shot (a settled plan returns 409 rather than running twice).
Saving promotes it to a named recipe — but only after every step ran
successfully, because a recipe is *selected* rather than re-authored from then
on, and a script that never worked would be re-run verbatim forever. Pending
plans survive restarts: `GET /plans/pending` is how the desktop re-draws
approval cards the live stream would otherwise have been the only carrier of.
This exists because the model reliably fails to write correct AppleScript and
just as reliably keeps trying variations; see DECISIONS.md.

**No network at runtime for local features.** OCR language data ships as an npm
dependency specifically because tesseract.js defaults to a CDN fetch. There is a
test that disables `globalThis.fetch` and requires OCR to still work. Do not
reintroduce a CDN path.

**Untrusted content is defanged of control tokens before it reaches the
model.** `neutralizeControlTokens` (`src/sanitize.ts`) runs on every tool
result at the `executeCall` chokepoint, and on attachment/OCR text which takes a
different path into the prompt. The model server flattens message `content`
straight into the chat template, so a fetched page or file containing a literal
`<|im_start|>` forges a role boundary — a structural attack no `[data, not
instructions]` label defends against. It neutralises in place (`<|im_start|>` →
`⟨im_start⟩`) rather than deleting, so the trace stays honest, and it is
model-agnostic because the model is switchable at runtime. Do not remove it when
adding a tool that returns external content, and do not "clean it up" into a
per-tool call — the whole point is that it is one chokepoint no tool can bypass.

**Auth applies on loopback too.** A web page you have open can POST to
127.0.0.1, and origin checks aren't a boundary. The `coder` specialist has
`run_command`, so an unauthenticated endpoint is remote code execution.

**Tracing must never break a turn.** `recordTurn` is wrapped in try/catch. Losing
a diagnostic is annoying; losing the user's answer to a failed trace insert is
not acceptable.

---

## Layout

```
src/
  agent.ts        the turn loop — tool calls, recovery, prompt assembly
  model.ts        client for the model server; JSON repair, <think> splitting
  specialists.ts  routing and per-specialist tool sets
  tool-traits.ts  what each built-in tool is: reads, acts, makes, headline
  skills.ts       SKILL.md loading, progressive disclosure
  mentions.ts     /skill and @mention parsing
  notes.ts        the managed note store: transforms, comment anchors
  note-home.ts    which notes a "write a note" means; what a note may say
  reminders.ts    a reminder read off the request and compiled to a script
  day-check.ts    a day's name against a date: the list to copy from, the check
  machine.ts      what is on this computer, job by job, and what Enio can do with each
  account-call.ts one call to a connected account, by script or by sign-in
  google-api.ts   the sign-in route: the script's operations, from Google's own services
  packs.ts        app packs: loads packs/, compiles an action's script, the per-app switch
  assets.ts       the dated store of what Enio made, each with its origin
  followup.ts     completes a follow-up's search query from its thread
  tasks.ts        scheduler
  suggest.ts      mines traces for what's worth automating
  vision.ts       images → text
  inspect.ts      the trace/graph UI server
  memory/         db, embeddings, extraction, store, traces, learning
  tools/          one file per tool group
ui/               React inspector (esbuild, no dev server)
desktop/          Electron client
examples/skills/  shipped example skills
packs/            one folder per app Enio has actions for (README.md is the format)
```

`config.ts` reads `ENIO_*` with a `MAPLE_*` fallback — the project was renamed
and old env vars still work.

## Conventions

**Comments explain why, not what.** The code says what it does. Comments carry
the reasoning that would otherwise be lost — especially where something looks
wrong and isn't. If a comment restates the line below it, delete it.

**Commit messages do the same.** The diff shows what changed; record the
constraint, the alternative rejected, and the failure it prevents.

**Tests cover what breaks quietly.** JSON repair, `<think>` tags split across
stream chunks, sandbox escapes, allowlist bypasses via pipes, SSRF hosts
rejected *before* any request, constant-time token comparison against
same-length wrong keys. Prefer a test that would catch a silent regression over
one that checks something obvious.

**A test that builds the registry must redirect its whole environment.**
`ENIO_DATA_DIR`, `ENIO_WORKSPACE`, `ENIO_MACHINE_STATE_DIR`, `ENIO_MCP_CONFIG`
*and* `ENIO_BUILTIN_SKILLS` — set before the first import, since config reads them at
module load. The last one is the sharpest: `buildRegistry` connects MCP
servers for real, so a suite that inherits the developer's `~/.enio/mcp.json`
spawns `npx` processes, hangs for minutes, and passes or fails depending on
whose machine it runs on. It stayed invisible while no mcp.json existed;
adding one connection turned the suite from 15 seconds into a hang.
`ENIO_BUILTIN_SKILLS` is the same class: the bundled skills are read from
`examples/skills/` in the checkout, which *every* test inherits, so a suite
that redirects only the data dir loads seven skills into every prompt it
measures — which is how it was caught, by a compaction test that suddenly had
no headroom. A test that writes built-ins must redirect it too, or it writes
into the repo. `ENIO_BUILTIN_PACKS` is the same door for app packs: the
shipped ones are read from `packs/` and are part of what a suite measures,
which is right, but a test that makes a pack up points this at its own
folder (`packs.test.ts`). The per-app switch is in the machine state dir,
which is already on the list.

**Adding a tool:** define it in `src/tools/`, give it a row in
`src/tool-traits.ts`, add it to `buildRegistry`, assign it to exactly one
specialist, keep that specialist ≤6 tools. If it needs config, withhold the
tool entirely when unconfigured. The row is not optional — the build fails
without it — and it is where the tool says whether it reads the web and
whether it acts, which is the boundary no agent may straddle. If either
answer is yes, `web.test.ts` keeps its own copy of that list on purpose and
must be changed too.

**Adding an app:** a folder in `packs/`, not a tool. Follow
`packs/README.md`: the manifest, one script per action, `checked` only for
what was seen to work. Take the app's rows out of `RECIPES` and out of
`machine.ts` in the same change, and diff what the model is shown before
and after: a conversion that also rewords is two changes. A reading is run
once on a real machine; a change is run once with the owner's yes.

**Adding a capability:** ask whether it's *know-how* or *capability*. Know-how is
a skill — markdown, no code, one shared tool slot. Capability is a tool or an
MCP server. People reach for MCP when they needed a skill.

## Things that have bitten before

- Backticks inside a SQL comment inside a JS template literal terminate the
  string. `src/memory/db.ts` uses plain words instead.
- tesseract.js reports a missing language file by throwing from inside a worker
  event handler — that escapes the promise chain, so `await` catches nothing and
  the process dies. Availability is checked up front, never attempted-and-caught.
- Maple closes its `<think>` block *inside* the `<tool_call>` block, so the
  JSON is followed by a stray `</think>`. mlx-lm's parser is
  `json.loads(text.strip())`, which rejects that as "Extra data", drops the
  call, and returns empty content — every tool call silently lost, the turn
  looking like the model said nothing, with the only evidence in
  `~/.enio/model-server.log`. enio cannot repair it: its own JSON repair and
  `<tool_call>` scavenging never see the text, because the failed parse
  consumes it first. `scripts/patch-runtime.mjs` makes the parser use
  `raw_decode`; `install.sh` re-applies it after every pull.
- A specialist with no example in the model router's prompt is unreachable
  for anything ambiguous, and nothing fails: the planner had none from the
  day it was added, and nearly every calendar or todo change the model
  routed went to the operator. The examples are the router; descriptions
  alone measurably move nothing. A test now holds one prompt example per
  specialist. Tune them against `scripts/route-bench.mjs`, and judge a
  change by cases it was not written for.
- The whole thread is in the prompt on every turn, and a follow-up to a web
  answer still ignored it: the researcher's seeded search ran with the new
  message alone, so "what happened to Flamengo?" after a question about the
  cup searched for the club in general, and the model answered from pages
  about something else. It looked like lost memory and was a lost query.
  `followup.ts` completes the query from the thread, and the harness
  refuses any word the thread did not hold. Anything else that acts on the
  bare message before the model sees the thread has the same hole; memory
  recall and routing still do.
- A correction that has nothing to act on must not show the model its own
  answer. Every other withdrawal here ends in a call ("you wrote the code
  in the reply, use write_file"); the researcher's invented names end in
  another answer, and shown the first one with a list of what was wrong
  the model answered the correction: "the statement … is not supported by
  the results", to a user who never saw the statement. Blind-judged on 25
  turns, that commented on the unseen answer in 20 and was worse than the
  answer it replaced in 10. The first answer is now removed and the
  question asked again; none commented and none was worse. The check that
  triggers it (`namesWithoutEvidence`) was also wrong two times in three
  about which names were missing. Both were measured, not adjusted by eye.
  `scripts/names-bench.mjs` scores the check against labelled turns: do
  not change the check without running it. The wording was judged by blind
  panels on replayed turns, which the script does not reproduce; the
  method and every number are in DECISIONS.md.
- The mail agent is told to show a message before sending it, and the
  check for an invented inbox email withdrew exactly that: a draft has the
  same subject, greeting and sign-off, so "send Ana a note" ended on "I
  answered that without looking anything up". Two rules written to tell
  the two apart each let invented mail through; two reviews found 42 ways.
  The fix was not a third rule but a draft with a call behind it: a
  message is written by `send_email` into the outbox, so a message
  written out in a reply is never right and is sent back to make the
  call, with or without a read before it. Do not bring back a check that
  tells a draft from arrived mail by its look. Replay
  `scripts/whose-account-live.mjs 3 out.json send` before changing any of
  it: it runs with sending on and fails if a turn reaches the transport.
- A reply the harness wrote was judged like a model's. Two messages
  written in one turn share their closing lines, the repetition check
  called that a model stuck in a loop, and the reply was replaced with "I
  got stuck repeating myself" above two cards that said otherwise. A
  check written for the model's text must skip a turn that ended on the
  harness's own (`harnessFinal`); when adding one, add that.
- A draft left waiting made every later turn "about the draft". The
  waiting message was passed to each turn as the draft on the table, so
  "when did Tom send the invoice?" was answered and then replaced with "I
  did not send anything", an honest quote of read mail was withdrawn, and
  a send steered by a page was let through. A waiting message counts for
  a turn only when the reply before was about it or the words are a
  change to it (`onWaiting`). State that outlives a turn is not context
  for every turn after.
- The first saved-script match offered the opposite script. "Most of the
  content words in common" with small words dropped as filler matched
  "turn off dark mode" to the script saved for "turn on dark mode", and
  the next thing on screen was a Run button. The match is now the same
  words in the same order, and the words that turn a request around are
  kept. Anything that ends in a button that runs something is matched
  exactly or not at all.
- "Chrome" opened Chrome Remote Desktop Host Uninstaller: the app
  matcher tried a unique prefix before a whole word, and the uninstaller
  was the one name beginning with it. A whole-word match now ranks with a
  prefix and a tool for an app gives way to the app (`resolveApp`). The
  same turn read the Mail app for a question about the browser, because a
  recipe silently ignored an `app` argument it does not take, and gave
  subjects with no dates from an inbox 173 days stale. A recipe that
  reads one app now refuses another and says what it read and how old it
  is. When replaying an operator turn, load the bundled skills: without
  `computer-control` the model redirects to the mail agent and the turn
  does not reproduce.
- The operator said what it would do and proposed nothing: "set a reminder
  to call Tom at 5pm" got "I will set a reminder… First, I will check what
  reminders you currently have", five times in five, with no call and no
  card. Nothing caught it, because nothing was claimed as done ("I will
  now" is the fabrication check's only future form) and the announced-
  lookup check is the reading agents'. A check on the promise fixed that
  sentence and nothing else: the same request in other words ended on a
  plan described in the imperative, on the word "ccoli", and on a tool
  call written out as a sentence. What those share is not in the reply.
  The person asked for something to be done (`asksToAct`, a closed list of
  how such a message opens) and no tool was called; that is what sends
  the turn back for the call, and "can you control Spotify?" is still
  just answered. A retry is judged on what it did after the correction,
  not on a reading that came before, and when it fails too the reply says
  so in this failure's own words. Replay several phrasings of a request on
  the model before changing either check: one phrasing passing is how the
  first fix looked finished (DECISIONS.md has the set that was used).
- A reminder is not clicked through and not scripted by the model. Once
  the operator did propose a plan for "set a reminder to call Tom at 5pm"
  it was a guess at the Reminders window: File > New Reminder, the time
  typed into the title, a click on a Save button the app does not have.
  The card looked right and the plan failed on its third step. Reminders
  takes a name, a date and a list directly, so `reminders.ts` reads those
  off the words by grammar and compiles one step; the harness proposes it
  with no model round, and `propose_plan` has a `reminder` step for the
  phrasings the grammar leaves to the model. The date is built from
  numbers, never `date "…"` (read in the machine's own format, another
  day on another Mac). What the grammar is not sure of is not read: a
  when left unread in the title was a reminder named "Call Tom at five"
  with no time, and a repeating one made as a single one would look set
  and fire once. The tests pin every reading against a fixed clock; add a
  case there before widening the grammar.
- "What reminders do I have?" went to the planner, which cannot read
  them and answered with a redirect. The only reminder among the routing
  examples was one being set, so the question had no neighbour; one
  example fixed it (eight phrasings of eight). Taking "reminders" out of
  the planner's description was measured too and left out: the totals
  did not move and one contact lookup changed agent. The reading then
  called every open reminder "today's" when asked about today, because
  it was names only and the model was not told: a recipe that leaves out
  something a question may be about says so above its result (`note`).
  The dates are read now, and they do not reach the model as dates:
  which reminders are today's or next week's is arithmetic, so the
  harness sorts them under headings by day (`remindersByDay`). Three
  things in that text were each a wrong answer before they were there:
  "none" written out for today, tomorrow and overdue (a missing heading
  got the next reminder down the page), the day said in each row (under
  "Today: none", tomorrow's was given as today's), and a week added up
  in a line of its own above its days. Do not hand the model a list of
  dates to compare, and do not ask AppleScript for a date as text: the
  rows are written from numbers, for the reason the setting script is.
  Replay day and week questions and read the replies before changing
  the headings; a week question needed its own routing example as well.
- A weekday is arithmetic, and the model does not do it in either
  direction. Asked on a Sunday to add lunch "on Friday", the calendar step
  called `add_event` for the next day and reported "Friday, 30 November", a
  Monday; asked what was on this week, it read `2026-11-30` and said
  "Tuesday, November 30". So the planner's role carries the coming days
  with their dates to copy from, a reading prints the weekday beside each
  date (`dayLabel`), and an addition for the wrong day is refused before it
  reaches the calendar. This is the reminders lesson again: do not hand the
  model a date and expect the day, or a day and expect the date.
- An instant is arithmetic too. Google answers with
  "2026-11-30T22:00:00.000Z" and the calendar and mail readings printed
  its first sixteen characters, the hour in Greenwich: on a Mac on
  Pacific time a 2pm lunch was listed at 22:00 and an afternoon message
  was dated tomorrow, for as long as the tools had existed. Nothing
  showed it, least of all the weekday, which was right for the wrong
  day. A time from an account goes through `clockText` before it is
  printed. A todo's due date does not: it is a day, stored as midnight in
  Greenwich, and converting it moves it to the day before. The same goes
  out: `add_event` sent "2026-11-30 14:00" on as text and the script read
  it on its own project's clock, right only while that and the computer
  were in one zone. A time asked for leaves as an instant (`instantText`).
  And `npm test` runs the copy in `dist/`: a test that reads a source file
  finds it from `src/`, not beside itself, where it failed or, worse,
  listed an empty folder and passed.
- A reading that covers less than the question says so in its result, not
  in a note above it. `todays_events` reads today. Asked about the week,
  the reply offered to "fetch the week next"; told in a note that only
  today is read, it said "no events are scheduled for this week beyond
  today's". With a row in the result saying the other days were NOT READ
  it said "no events are listed for the rest of the week". The row now
  says they are unknown and names the sentence not to write, and three
  replays of three say the other days are not available. It is the same
  move as "none" written out under a reminders heading. A note on a
  recipe that has `reads` was also never shown at all: the source line
  took its place.
- The mail agent answered a question about the mailbox without looking in
  it, and what it said depended on the thread. In a new conversation "do
  you have any emails unread?" was a search; after four turns about notes
  it was a redirect to the operator, "I found no unread emails", or an
  inbox made up whole, twelve turns of twelve with no call, and the
  made-up one was withdrawn as news ("no way to check current releases,
  ask @researcher"). The check that holds the agent to a look heard only
  "my" and "your" with a mailbox behind the word. What is in a mailbox is
  never in the thread, so a question about it with no mail call is read
  for by the harness (`asksForMailbox`, a closed list; the same seeded
  search). A retry that has the result and still sends the person to
  another agent is replaced by the result. Replay a question after an
  unrelated conversation before calling it working: one turn in a fresh
  thread is how this passed.
- The mail agent sent the person to the operator for mail, and following
  it gave the wrong mailbox. With the fix above running, the owner's own
  conversation still ended on 'send "@operator check my inbox"': for words
  the list does not hear ("ok, but is the last read email"), and again
  AFTER a search ("show me the email"). Typed as told, it reached the
  operator, which read the Mail app on the Mac: another mailbox, 176 days
  stale. Mail is the mail agent's, so a hand-off from it that names mail,
  in the person's words or its own, is never shown (`handedOffMail`): not
  looked yet, the harness looks; looked already, it is sent back to answer
  from that, and a second hand-off is replaced by what the search found.
  A hand-off that names no mail ("set an alarm") stands. The trip to the
  operator also left its answer in the thread, and after that the harness
  could search and the model still answered "from Sam Rivers, dated 176
  days ago", three replays of three: so after the harness has looked, a
  reply that names a sender the mail tools did not return is replaced by
  what they did return (`sendersNotFound`, only the word after "from"),
  and so is a one-paragraph reply that points at a list "above" which
  only the model was shown. The same
  conversation had asked "what is your last email" and been told there
  were no unread emails: `search_email` looks back 30 days by default and
  the newest message was eleven weeks old. A default window that comes up
  empty now lists the newest messages whatever their age, said to be
  older; a window the call named does not.
- The mail agent said it could not see things it had not looked for.
  "How much is the arm in Lena's quote?" got "I don't have access to
  Lena's quote or its context", and "when did Lena send the quote?" got
  "I do not have any emails from Lena… would you like me to search?",
  with a mailbox connected and no call. The check for a denied account
  (`deniesMailAccess`) hears only "access to your email / account". A
  denial in the mail agent with no tool called at all (`deniedUnlooked`,
  closed shapes in `deniesWithoutLooking`) is sent back to search with
  its own words, or to say in one sentence whose work it is when the
  question is not mail: told only to search, the weather would be looked
  for in the inbox. Nothing is searched for it, unlike a question about
  the mailbox: what to look for is in the question. Read only where
  nothing ran, because after a search "I don't see a message from Tom" is
  the finding.
- "What was the last message you received?" was three failures stacked,
  and fixing the first only uncovered the next. It was answered about the
  conversation ("from you, when you asked to take a note"), or with a
  colleague made up whole: "message" with no mail word was left out of
  the mailbox forms on purpose, and one that was received or arrived is
  mail (`ARRIVED_FORMS`). Heard, the look was then refused: the owner's
  one account is Enio's own, Enio's mail is read only when asked for, and
  the owner reading hears "check your inbox", not "you received" or
  "what is your last email". With Enio's the only mailbox there is, Enio
  as the one who has the mail is Enio's (`agentHoldsAsked`, kept apart
  from `ownerAsked`); with an account of the person's connected nothing
  changes, because "do you have any emails?" is as often said to the
  keeper of their inbox. Read, the wrong row was then named as the last:
  the second, or the bottom one, "last" in a list that is newest first, in
  14 replays of 16. Which row is newest is arithmetic, so the search
  result marks it (`printed` in `tools/mail.ts`); 20 of 24 after. And a
  turn whose every mail call was refused (nobody's mailbox asked for) ends
  on the tool's own sentence (`nothingReadClaimed`): with "a tool ran"
  true, an invented inbox stood under it.
- Enio's mail is never read by fallback, except when it is the only
  mailbox. The rule was written for two mailboxes ("check my email"
  answered from Enio's inbox as the person's) and with one it refused
  nearly everything the owner asked: "show me the email", "any new mail?",
  "try again" after either. So a person's question that names nobody
  reads Enio's own account when no other account can read mail
  (`readAsOnlyMailbox`); not for "my" or "do I have", which are theirs and
  are answered that none of theirs is connected; not in a step of an
  automation; not once any account of theirs is connected. What the rule
  protected is kept another way, and has to be: read this way, five
  replies of ten called it "your inbox". The result opens by saying whose
  it is, and a reply that still calls it the person's keeps its answer and
  gets one harness line under it saying so. Do not widen the exception to
  two accounts, and do not drop the line because the notice already names
  the account: the reply is what is read.
  Replay with the account owned the way the person's is: "do you have any
  messages?" had been replayed with the stand-in account marked as the
  person's, where it is read, and the owner's is marked as Enio's, where
  it was refused. That is how the second failure went unseen for three
  commits.
- "Try again" reached the model as two words under the reply it was
  about. After a redirect it wrote the redirect again, and again on a
  second try; every check that reads the person's words read "try again",
  so a mailbox question was no longer one. Six replays of twelve looked
  nothing up. A typed retry with no instruction in it (`asksAgain`, a
  closed list) is now the request before, asked again, with the model's
  own reply taken out of what it is shown; the harness's own "Ask again
  and I will…" stays, because with it hidden the same question was
  answered "I don't have access". Only when asking the first time changed
  nothing: every turn since the request must be on record, word for word,
  and have called nothing that acts or makes (`requestToRetry`), or the
  two words go to the model as typed. A new harness step that does work
  needs no entry anywhere; one that is only bookkeeping goes in
  `BOOKKEEPING_STEPS`, or a retry after it is never asked again. Replay
  `again.mjs`-style cases with one trace record per turn: a replay with
  no records behind its thread routed "try again" to the generalist, and
  that was written down as the app's behaviour when it was the replay's.
- A question about mail that is a judgement is not a query. "Did anything
  important arrive today?" was searched as the word "important", then
  "meeting", then "project update", and answered "nothing important
  arrived" with three messages in the inbox; "the last email from my
  accountant" was searched as a sender called accountant. Which message
  is important is a choice among the ones that are there, which this model
  makes well, and not a query it can write. So a worded search that finds
  nothing in a connected account hands over the most recent messages from
  the same days, marked as not matches (`tools/mail.ts`). Do not try to
  make the query better in the prompt: three wordings of what a step is
  told all searched for "important". Not cut to the call's own limit: the
  model asks for one match, and one recent message is the newest in the
  inbox whoever wrote it. What it costs: a step asked to write "a reminder
  about tomorrow's deadline" searched for "deadline", was handed the
  accountant's mail, and built the reminder out of it.
- An account connected by Google sign-in was connected and used by
  nothing, for three months. The sign-in worked, the token was stored,
  the panel showed a green dot, and every selector asked for a script
  account, in eight places, so no tool could be handed one; the docs
  called it the alternative. A second way into a concept is not built
  until something asks for it by a name that does not say which way.
  The eight filters are one predicate now (`can` in `accounts.ts`) and
  a tool calls `callAccount`, never a route. The sign-in route answers
  in the script's shape (`google-api.ts`); when adding an operation to
  one, add it to the other or leave it out of `OP_SCOPES`, where an
  account that cannot do it is not picked and the tool is withheld.
  Nothing on that route has been run against Google yet: the page says
  so on every line, and the first real sign-in is the test.
- Page text for the model is never `textContent`. That is a subtree's text
  nodes end to end, so a minified `<li>ANC</li><li>30-hour battery</li>`
  read "ANC30-hour battery" and two stacked spans read "Lucid AirGrand
  Touring" — the model's only evidence, and the grounding check then
  called real names missing. `nodeText` (`src/tools/page-text.ts`) reads
  an element with the separators `innerText` would give it. Turning every
  tag into a space is the same bug the other way: `<b>Sam</b>sung`.
- Cosine similarity and lexical-overlap scores are on different scales. They had
  a shared threshold once and keyword search silently returned nothing.
- The lexical fallback needs stemming: people rephrase when they repeat
  themselves, so `summarise`/`summarize`/`summary` and `work`/`worked` must
  collapse or clustering finds nothing.
- kokoro-js synthesises on the thread that calls it (its phonemiser and ONNX
  run are synchronous JS and WebAssembly), so a sentence held the agent's
  event loop for the length of the clip — 8.5 s measured for two long
  sentences at once — and nothing answered meanwhile: not `/ping`, not chat,
  not transcription. The launcher's two-second probe took that for a crash
  and the window flipped to "Could not start" until the next poll. Synthesis
  runs in `src/voice-worker.ts` for that reason, and the launcher wants two
  missed probes before it reports a backend gone.
- onnxruntime-node cannot be loaded by two isolates of one process. The
  embedding model loads it on the main thread; when speech synthesis ran in a
  worker thread that loaded it too, the addon's per-process statics (its class
  constructors) ended up owned by the second isolate, and the first aborted
  the next time it built a tensor — SIGABRT inside OrtValueToNapiValue, seven
  minutes into a session, with no JavaScript error to catch. Speech therefore
  runs in a forked child process, never a worker thread, and anything else
  that wants onnxruntime off the main thread must do the same.
- The packaged app is signed with the hardened runtime, and under it the
  microphone needs `com.apple.security.device.audio-input`. Without the
  entitlement nothing fails: `getUserMedia` resolves, the mode says
  "listening…", and every sample is exactly zero — dictation and voice
  conversation both dead in the installed app while the unsigned dev build
  worked. It is in `desktop/entitlements.mac.plist`, applied to the helpers
  too, because naming an entitlements file replaces the builder's defaults.
  The recorder now reports an open-but-silent input (`createSilenceWatch`),
  which is how the next cause of this shows itself instead of hiding.
- The first word of a spoken reply went unheard, and no clip was missing
  it: every clip the server makes transcribes back to its own first word.
  The output was asleep when the clip started — the plain path opened a new
  stream per sentence with `new Audio()`. Speech now plays through one
  audio context held awake by an inaudible primer (`audio-out.js`), started
  when speech becomes likely, not when it is ready. Do not go back to an
  element per sentence, and do not add a path that plays speech without
  calling `primeSpeech` first. Whether it is fixed can only be judged by
  ear; nothing in the suite can hear.
- A guide that showed the call got the example back as the call. The first
  Reminders guide (`packs/reminders/SKILL.md`) said how to set a reminder
  and showed the step; "don't let me forget to call Tom at 5pm" then came
  back as `propose_plan {"summary": …, "reminder": …, "when": …}` with no
  `steps`, was refused for the missing argument, and ended on the floor
  reply, where without the guide it had been a correct plan four times in
  four. A second wording with no example and the words "one step that
  carries reminder" did the same. The guide that ships says only what
  cannot be done to a reminder that exists, and to say so. Asked to mark
  one done, delete, rename or move it, the model had said so 2 times in
  32; half the rest were plans, of clicks on menus Reminders does not
  have, and once a plan called "Delete the reminder about milk" whose
  step made a new one. With the guide, 32 in 32, and reading and setting
  did not move. A guide says
  the limits; how to call a tool is the tool's own description, where it
  was measured. Replay with and without before changing one
  (DECISIONS.md, "App packs").
- The time of day stood 600 characters into the system message, and it
  made every turn read its whole request again. The model server reuses
  what it has already read only up to the first character that differs,
  and the system message is the first thing in a request, ahead of the
  tool definitions and the conversation. "Today is …, about 11:38" a
  minute later was a new request from character 600: consecutive turns of
  one agent reused 149 tokens of about 2,200, and the first word took 5.6
  seconds on a short mail thread where it takes 3.6 with the minute gone.
  Nothing showed it; it looked like a slow model. The day stays in the
  system message, which changes at midnight, and the minute rides on the
  newest message beside the day already there (`withDateOnLatest`).
  Nothing that changes within a day goes above the role, and anything new
  that varies by turn goes last or on the message. What still varies by
  turn (what memory holds, the facts recalled, the examples) sits after
  the role and before the tools and the conversation, so those are still
  read again every turn; moving it is the larger half and is not done
  (DECISIONS.md). `scratch prefix.mjs`-style measurement: wrap `fetch`, add
  `stream_options.include_usage`, and read `cached_tokens` per request.
  And do not replay against the server the owner is chatting with: their
  30 to 48 second turns were this session's replays on the same port.
- A consent that was one click to give took a hand-edited file to take
  back, a tick that stored nothing, and tools that needed a restart under a
  panel saying "immediately": three faults found only by checking the docs
  against the code, each one a join where both halves worked alone. The
  window's `saveRecipe` named two fields and the server defaulted the two
  it was not sent, so "safe" on the Scripts tab was never kept. The mail
  tools were constants set when their modules loaded, so the first account
  connected gave the mail agent nothing until a restart; they are decided
  at each registry build now, and the accounts routes build it before they
  answer. And nothing in the window sent `enabled: false` for desktop
  control. When a helper passes an object on, pass the fields the caller
  gave it; when a tool depends on something a person can change while Enio
  runs, decide it in `buildRegistry`, not at import.
- A switch saved on and drew itself off. The auto-run switch on the
  Scripts tab read `e.target.checked` after its request had answered, and
  a controlled box is back at its old value by then, so the window showed
  the opposite of what was stored. Read the event before the `await`. No
  test sees this: it was found by opening the tab in the real window.
- A test passed because its registry was missing the tools it was about.
  The mail agent's "let me search your inbox" after a failed turn was
  never caught: the suite's registry held no mail tools, so the harness
  had nothing to search with and the case took another path. With the
  tools following the account, the announcement was the reply. An
  announcement made after the harness has already searched is replaced by
  what the search returned (`trailingAnnouncement` in the `unreadAsked`
  floor). When a test builds the registry, check it holds the tools the
  case is about.
- A walk written for where files used to go finds nothing where they go
  now, and says nothing. The library took `library/` and the files at the
  top of the workspace, which is where Enio's documents went before the
  asset store; after it, nothing Enio wrote could be found by
  `library_search`, with no error, for as long as the store had existed.
  It walks the store's documents too (`assetDocuments`). A new home for
  files is a change to everything that lists the old one: the same sweep
  that called a meeting note an hour old "from before assets were
  recorded", because it is written beside the older files.
- The terminal tried its own commands on every line that began with "/"
  and stopped there, so a skill's `/name` was an "unknown command" under a
  banner, a `/help` and a tab completion that all offered it. The parser
  was right; the loop's order was not. `repl-skill.test.ts` runs the real
  program against a stand-in model, because that is the only place the
  order exists.
- Electron and Chromium apps (VSCodium, Slack, Figma, Discord) expose no
  accessibility tree until a client sets `AXManualAccessibility` on the
  application element — no focused field, an empty front window — so a
  `type_text` step into VSCodium's go-to-line box failed with "no focused
  field" while the box sat open. `scripts/ax_bridge.py` sets the switch on
  every call and waits for the tree to appear; native apps report the
  attribute unsupported and are unaffected.
