# Working on enio

A local AI agent: tools, memory, skills, automations. Runs against Maple
(Apple Silicon) or any OpenAI-compatible server.

```sh
npm run typecheck
npm test          # 2843 tests, no model server needed — the model is stubbed
npm run build     # tsc; dist/ is what actually runs
npm run lint      # the renderer only; tsc does not see desktop/renderer
npm run reference # writes docs/reference.md from the code; run it after adding anything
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
| `docs/reference.md` | Developers | What exists: every part, in tables. Generated; never edited by hand. |
| `CLAUDE.md` | You, now | Before changing code — it lists what must not be casually undone |
| `DECISIONS.md` | You, later | Before proposing an architectural change |

`docs/` is checked by `src/docs.test.ts`: every environment variable, tool,
script and agent it names must exist, every page needs Pages front matter, and
internal links must resolve. Prose drifts silently otherwise — the README
accumulated four false claims in a single session before that test existed.

**`docs/reference.md` is written by the code, and adding something to
Enio means writing it again.** It is the one place that lists what Enio is
made of: every agent, tool, step of an automation, notification, kind of
field, pack, panel and group of HTTP paths. `src/reference.ts` builds it
from the tables those already live in, `npm run reference` writes the
file, and `src/reference.test.ts` fails when the file is not what the code
says, naming the command. Never edit the page by hand: change the table,
or the sentence in `reference.ts`, and run the command. Three things on it
are lists with a sentence per row because the code has no table for them
(`CAPABILITY_KEYS`, `ROUTE_AREAS`, `ADDING`), and the test holds each to
the sources both ways, so a new key in `GET /capabilities` or a new first
path segment fails until it has its sentence. What no test can catch is a
KIND of capability nothing lists yet: that needs a closed table in the
code, a section in `reference.ts` that reads it, and the page written
again, in the same change. Notifications were that case: a function with
two callers and nothing saying so, until `src/notices.ts`.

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
machine: what Enio provides for it, the Tailscale setup, and the bearer-token
auth. It describes Enio's way in, not the alternatives to it. Relevant to code changes in one respect —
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

**The Schedule node on the canvas is that property drawn, not a step.**
The owner looked for a schedule among the steps and found none: it was
set only from a chip on the list of saved automations. The editor's list
of steps now opens with **Schedule** (`ScheduleNode` in
`PipelinesDialog.jsx`, `lib/schedule.js`). Five things not to undo. It is
the window's: it is held apart from the steps (`schedNode`), is never in
the graph that is saved, run, reviewed or handed back to a conversation,
and is no row of `ABILITIES`, so the composer is never offered it and the
executor never sees it. It writes by the route the chip uses, when the
automation is saved, so the agent's rule that a schedule waits for a run
that worked is asked as before and a refusal is said with the automation
saved all the same. One per automation. An untouched node writes nothing
(`scheduleOnSave`): a schedule made in the terminal is not replaced by
the pickers' nearest guess, and one turned off on an app's page is not
turned on by a save of its steps. And only a node the person took off
the canvas clears a schedule: a canvas with no node says nothing about
one. The pickers are the chip's and still never show cron. Driven in the
bundle in a plain browser against a scratch agent and a stand-in model at
1280 wide: added, drawn joined to the first step, a run that counted one
step, saved (the task read back from the agent), opened again with its
node, removed and updated (no task left). Not seen: the Electron window,
the editor's own window, a schedule firing, an app's own automation, a
custom cron opened in it, and the refusal for an automation whose only
run failed.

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

**Facts a person kept in one press are recalled together.** "Remember
this" distils a reply into up to five sentences, and each was a row found
later by its own nearness to a message. The owner's memory held "He died
on 4 December 2026 after being beaten by three minors" and "His family
demanded action from city leaders" as facts of their own, each recallable
with nobody in it: the distiller is told every fact must stand alone and
the 4B does not hold to it. Two things, and four not to undo. A distilled
fact that opens by pointing back (a closed list of pronouns,
`joinedWhereTheyPointBack` in `memory/distil.ts`) is put onto the fact
before it, joined and never rewritten: which name "he" stands for is a
judgement, and the sentence before already says. And the facts of one
save share a group (`group_id` on `facts`, set by `POST /memory/facts`
when more than one is kept), and a found fact is shown with the others of
its group, in the order saved, as one line, once (`withTheirGroups` in
`store.ts`). Only where a model reads memory (`buildMemoryBlock`):
`searchFacts`, the recall tool and the Memory panel list rows as before,
because forgetting, pinning and correcting are done to a row. A closed or
forgotten fact is not brought back by its group. A fact with no group is
as it was, which is every fact saved before this and every one a tool
wrote; nothing regroups old rows, since which were saved together is not
recorded. And the group is not a route to more memory: it adds only what
the person kept beside what was found. Not measured on a model: the
memory block is longer per hit (up to five sentences where there was
one, against `config.memoryBlockChars`), and what any agent does with a
fact shown as a paragraph has not been replayed. Known and left: the
group is by save and not by subject, so two unrelated facts kept from
one reply come up together; and a fact tied for the limit of eight no
longer counts its siblings against it.

**What a person writes about Enio is theirs, and only the agent that talks
says it.** Memory → About Enio keeps lines a person writes about Enio
himself ("likes jazz"), each the end of a sentence that starts with his
name (`src/memory/about-enio.ts`, the `about_enio` table). None ships, and
with no line kept nothing changes anywhere, routing included. Eight things
not to undo. Only the person writes one: no tool, turn, automation or
schedule adds, changes or forgets a line, and `about-enio.test.ts` walks
the sources for it (the turn loop takes three names from the file, none of
which writes). A line rides on the message it is near, like what memory
recalls, and never on every turn: that was the persona field DECISIONS.md
declined in September. Near is cosine against the line as stored, not as
shown (as shown, every line carries the same name and full stop, and 7
related lines of 18 came up where the bare form found 15), over two floors
read off `scripts/about-enio-pick-bench.mjs`: `TASTE_FLOOR` for a question
about a taste of his, and a higher `RELATED_FLOOR` for anything else,
because a taste that rides along on another message is worked into the
reply ("good morning" became a lovely rainy morning on the 4B). It goes
only to the agent that talks (the generalist, a cloud turn, the single
agent with routing off), never to an agent that acts, a step of an
automation, a run nobody is at, or a message that asks for something to be
done (`asksToAct`): a taste must never choose what an action acts on. A
question about him (`aboutHimAsked`) is the generalist's ahead of the
router while a line is kept, because the router sent "what music do you
like?" to the operator. The lines stay third-person facts, under a head
that says whose they are and to say them as I (`SECTION_HEAD`), never "you
are". A question sure to be about a taste of his, with no line near, is
told nothing is kept and given the sentence to say (`NOTHING_KEPT`); "do
you like X?" is as often about the person's thing, so it is told nothing
then. And a line about who made him or which model he runs on is refused,
because IDENTITY says those. `enio reindex` leaves the lines, which are not
derived; the Memory group of an export carries them. Measured on the 4B
(15 December 2026, five made-up lines, fifteen requests asked twice, both
asks identical, so one sample each): a taste question with a line named it
6 of 6, one with none said it had not made up its mind 10 of 10, and
replies disclaiming preferences went from 14 of 30 to 2 of 30, both "do you
like poetry?". Not seen: a person's own lines, a real cloud turn, the
Electron window (a plain browser at 800 and 375 wide, a scratch agent, a
stand-in model). Known and left: "tea or coffee?" has no "you" and goes to
the librarian, which answered "Coffee" against "prefers tea to coffee".
Replay both benches and read the replies before moving a floor, a grammar
or the wording.

**Everything degrades, nothing fails.** No vision model → OCR. No OCR →
dimensions. No embeddings → lexical matching. A tool that can only fail is
*withheld* rather than offered, because a dead-end tool burns the model's
limited attention. An attachment must never be able to fail a turn.

**Irreversible actions are opt-in.** No tool sends mail (next entry), and a
person's Send does nothing until sending is turned on, by a person's switch
or by `ENIO_EMAIL_SEND=1` (the entry after it).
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
message; `docs/remote-access.md` says so and must keep saying so. One
thing reaches `sendDraft` with no press on the message, since 19 December
2026: a mail step a person set to send without asking (next entry).

**A mail step sends, or tells, only where a person set that on the step.**
The owner's morning briefing ran on a schedule, wrote its message, and
the message sat in the outbox with nothing saying so: "it seems I have to
press send email every time; because it is a scheduled automation, will
it work?" It would not have. Offered a notification or a send with no
press, they asked for both as a setting on the step. **When the message
is written** on an Email or Send email step (`send` on the node,
`src/step-send.ts`, the window's `lib/step-send.js`): unset, the message
waits as every step's did; `notify`, it waits and a run on a schedule
says so in a notification; `send`, the run sends it. Ten things not to
undo. Only a person sets it: `send` is a field like `account`, the
composer's schema has none, it is stripped from the examples the composer
is shown, and a described change that makes the step another kind drops
it. Only on a step whose agent is the mail agent, asked at the save. The
send is the harness's, after the step's turn has ended
(`settleStepMessages`, called by the executor and nothing else): no tool
sends, and a turn still ends on the message written, so no model reports
a send. Only to an address written in the step's own stored words
(`addressesOnStep`), never one that flowed in: the step's own check lets
a message be written to an address the step before it produced, and a
page that step read must not choose who gets mail nobody reads first.
Only one message: two under a step send neither. Only while sending is
on, by the switch a person made; this file names no `setSending`. And
`sendDraft` asks what it asks of a press: the allow-list, the account,
the revision. Never a fallback and never tried twice: what is not sent
waits for a Send, with the reason under the step (`mail` on the step's
result, kept with the run), in the step's reply for the step after it,
and on the message (`noteOnDraft`, which moves no revision). A message a
run sent says so under "How this was written" (`SENT_BY_RUN`). It is said
where it is set: the canvas draws "Sends without asking" on the step and
the panel says who it may go to, read off the box by the same reading the
agent makes (a test holds the two). And a notification is for a run
nobody is at (`by === "schedule"`): pressed in the editor or asked for in
a conversation, the card is in front of the person. The row is
`step-message` in `notices.ts`. Whoever holds a key that can save an
automation can save such a step, and it then mails the addresses in it on
every run; `docs/remote-access.md` says so. `step-send.test.ts` runs the
executor against a scripted model and a stand-in mail bridge (sent, not
sent for each reason, the switch untouched), and walks the sources for
who names `sendDraft` and who imports the file; the address guard was
taken out once to see two tests fail. Driven in the bundle in a plain
browser against a scratch agent, a stand-in model and a stand-in mail
server on loopback, at 1280 wide: the mark on the step, the menu and its
sentence, a run that sent (the server received the message in both forms,
the card said Sent, the step's line said the run sent it), and the same
run with sending off (nothing received, the reason under the step, the
card waiting with Turn sending on). A sent step's reply is written again
from the message as it went (`reply` on what `settleStepMessages`
returns): the turn's own says "It has not been sent", which the first
drive showed beside "Sent". Not seen: a real send from a run, a scheduled
run (the tests pass `by` by hand and inject the notifier), the
notification itself, the Electron window. Not built: a step that
sends to somebody the run works out (a list, a row's address), Bcc, and a
notification for a run started from the terminal. Known and left: the
words that go are a model's, unread, and the checks on a step's reply
(links it was never given, what it was not handed) name what is wrong
under the step and do not hold the send.

**Whether Send works is a person's switch, kept on the computer it is
for.** It was `ENIO_EMAIL_SEND=1` and a restart. The owner met it as a
sentence on a message card in a run ("Start Enio with ENIO_EMAIL_SEND=1 to
send") and asked for a way to turn it on from Settings and from the mail
step. So it is kept as desktop control is (`src/sending.ts`): the variable
when it is set, and otherwise a switch recorded in the machine state dir
(`sending.json`). It is pressed in four places: **Settings → Sending
mail** (and the same line on This computer), **Turn sending on** on a
waiting message's card, the note on a **Send email** step in the
Automations editor, and `enio sending on|off` in a terminal. Seven things
not to undo. The switch sends nothing: a message still waits for its own
Send at the revision the person read, so turning it on from a card is two
presses, and the second names who it goes to. Turning it ON is answered to
Enio's own key only (`routes/sending-routes.ts`; a caller that showed no
key counts as a device): a paired phone can press Send while it is on, and
must not be what makes that so. Turning it off is taking a consent back,
which anybody who can reach Enio may do. While the variable is set it
decides, and the route refuses in a sentence, in place of a switch that
says yes and changes nothing; every place that draws the switch says the
variable decides. It is read at each call and never kept (`sendingOn`),
because it is pressed while Enio runs. It is machine state, so it is not
exported and not loaded: a consent is given on the computer it is for. No
tool, turn, automation or schedule names `setSending`; `sending.test.ts`
walks the sources for it (the switch's own file, its route, the terminal's
command). And every waiting card hears the switch (`enio:sending-changed`)
and looks again, so one pressed in Settings is seen under a reply. Driven
in the bundle in a plain browser against a scratch agent with made-up SMTP
settings and a stand-in model that calls the mail tool, at 1280 wide: the
card under a run's mail step with Send off and **Turn sending on**, the
press (Send then on, the message still "Not sent"), the switch on both
Settings pages both ways with the card behind it following, and the note
on the step before and after. Not seen: a real Send after the switch (the
transport was made up and Send was not pressed), the refusal on a real
paired phone (held by a test), the Electron window.

**A message is sent in two forms, and the second is a drawing of the
first.** The owner's first real briefing arrived in Gmail with its
asterisks showing, and they asked for the body to be formatted for the
provider. A send now carries the body as stored and that body drawn as
HTML (`mailHtml` in `src/mail-html.ts`): paragraphs with their line
breaks, bold, italic, lists, quotes, links. Six things not to undo. The
text form is the body with its marks taken off and nothing else changed
(`mailText`): it was the stored row as typed for one day, and the owner's
next message, sent by a script that knows no HTML, arrived as "**Title**:"
beside addresses Gmail had made links of, "a mix of markdown and HTML".
So neither form shows a mark, a client picks one, and where only text can
go the text goes clean; the stored row is as written, and a message with
no marks is sent as it stands. Neither form adds or drops a word (a test
holds the two to each other). Everything in the body is escaped before a
tag is written, and a link is a web or mail address or it is not a link.
One form for every provider, plain tags with their style written on them;
no template language and no branch by who receives it (DECISIONS.md). It
is made where the message is sent (`sendDraft`), once, for all three
routes: SMTP, a sign-in, and the script, which is handed `html` and sends
it as `htmlBody`. A script deployed before this ignores the argument and
sends the text, so an older script is never a failed send; it answers no
`formatted`, and the outcome on the card then says it went as plain text
and how to deploy the script again (`WENT_PLAIN`). How a message came to
say what it says is kept with it and sent to nobody (`notes` on its
origin, `HowWritten` on the card): who wrote it and for what, and for a
step's message whether the body is the step before's own words and what
the harness had noted under that step. Every sentence there is the
harness's. And `SCRIPT_VERSION`
did not move: no operation was added, and a bump refuses every reconnect
until the redeploy. A numbered list starts at the number written and a
blank line between items does not end it: closed there, every item was
number 1. Not seen: a drawn message in any real mail client. The tests
read the HTML; nobody has looked at one in Gmail, Outlook or Apple Mail,
in light or dark, and the owner's own account is a script at an older
version, so theirs goes as text until it is deployed again. The card shows
the drawing: it showed the text as written, and the owner, reading
"**Title**:" on a message not yet sent, said they still saw markdown in
the email. `draftView` carries `html` (the same `mailHtml` a send
carries), the sheet opens on it with **Edit the text** a press away
(going back to reading saves first, since the drawing is of the stored
row), a card in a run's panel draws it (`showBody`), and the panel prints
only the first line of a step that left a message (`saidShown`), where it
had printed the message again as text above its card. Seen in the bundle
in a plain browser against a scratch agent with made-up SMTP settings.

**No account comes with Enio.** The address Enio sends from is one each
person makes for their own install (a new Google account, connected under
Settings) and it lives in `accounts.json` in the data folder and nowhere
else. The owner asked whether theirs shipped; it did not, and nothing had
been holding that. `shipped-account.test.ts` does: a new data folder has no
account, and nothing that ships (sources, examples, packs, scripts, docs,
the installer) names a mailbox at a personal mail provider. A fixture or a
page uses example.com. It is an optional step, said where a person sets
Enio up: the installer's last screen, `docs/getting-started.md`, and "An
address for Enio" in `docs/accounts.md`, which also says to connect it
signed in to Google as the new account, because a browser signed in as the
person connects theirs as Enio's. Do not add a default address, a shared
one, or a Google client of the project's for everybody to sign in through.

**A cloud model's key goes in and never comes back out, and no tool sends
with it.** Keys for "ask a bigger model" are saved in the window
(Connections → AI Models → Cloud) to `cloud.json`, owner-only. `GET /cloud` says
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
person pressed the button. There are six other sends, and each has its own
entry below: a draft of an app or a described change to one, held to the same and to more ("No cloud
model stands behind Enio's own"), a draft of an automation, held as an
app's is ("An automation can be drafted by a cloud model the press
names"), a Summarize step of an automation that a person set to a
provider, which is the one send a run makes with no press ("A Summarize
step is answered by the model set on it"), how a request is done, asked under a reply that did nothing
("Learn how is one press under a reply that did nothing"), a picture for a photo face, which asks
for an image and has a sender of its own ("The pictures a photo face is
made from can be asked of an image model"), and the conversation itself while a person
has a cloud model turned on for it ("A cloud model answers the conversation
only while a person has it turned on"). That last one is not a press on a
payload; it is a setting that stands, and it replaced the rule that stood
here until December 2026, that nothing but a file a person read ever left.
What is kept from that rule is everything round the setting. A second
setting stands beside it and starts far less: Learn how's one question,
asked with no press when Enio is stuck ("Stuck is what the harness can
tell", below). `cloud.test.ts`
holds a test that no tool's name looks like a way to the cloud; do not add
one, and do not make a send a fallback, or something a model or a saved
key starts. A step of an automation sends in one case, the Summarize step
a person set to a provider, and a schedule sends only by running that
step: both were refused here until 19 December 2026, when the owner chose
them ("Scheduled runs too"). No other step sends. Data leaving the machine
is the decision that has to stay loud. Which model answers is the person's
setting, not a constant here: the default goes stale the day a provider
ships its next one. A provider is added by one row in `API_TARGETS` with its
request style read from that provider's own reference, never assumed from
another's: Grok documents a different form from OpenAI's, and GitHub Copilot
has no key at all, only its CLI.

**Teach writes a file and reads an answer; a person sends it and a person
keeps what is kept.** Under a reply, Teach puts the turn to a bigger model
to learn what the reply should have been and whose miss it was
(`src/teach.ts`). It is three presses: the harness writes a hand-off file
from the trace, the hand-off's own button sends it, and the corrected reply
is saved as an exemplar by the route the thumbs-up uses. Five things not to
undo. `teach.ts` sends nothing and asks no model, so this is not a third
place a send to a cloud model is written; `teach.test.ts` walks its source
and the route's for a sender, and holds that only the route reaches it. The
file is the harness's, from the trace, and not a model's composition as the
ask-bigger-model hand-off is: what the turn was given has to be what it was
given. Whose miss it was is read off what the bigger model says it would
have called, against who holds that tool today (`readTeaching`): a tool
this agent holds or none is the model's, another agent's is routing,
nobody's is a capability Enio lacks, and "not enough" is Enio's. Every
sentence of the verdict is the harness's; the model's words are shown as
its words. An example is offered only for the model's miss: an example
cannot give an agent a tool, and saved for the other three it teaches the
model to answer without one. And which turn an answer is about is read off
the name of the file the run was started with (`TEACH_FILE`), never taken
from the caller. The file is placed by `placeOwnFile` and not through the
asset scope, which is one variable for the process: a press can arrive
while another conversation's turn is writing. Nothing here has been run on
a real model, cloud or local: whether one answers in the five labelled
parts, and whether a kept example moves the 4B, are both unknown; the
window was driven in a plain browser against a stand-in. The
lesson a bigger model gives is shown and not kept, because a preference is
in every prompt of every agent and none of that was measured. Not built: a
local bigger model as the one asked, a way to teach from the terminal, and
anything that keeps a verdict.

**A lesson is the calls a turn made, shown to Enio's own model only where
a check measured that it helps.** Train my model: a cloud model does a task
with Enio's tools in an ordinary conversation, and the harness reads a
lesson off that turn's trace (`lessonFromTurn` in `src/lesson-store.ts`):
the request, each call with the arguments the tool was given, the first
line of what came back. It is shown to the agent that owns those tools as
the calls they were, just before the message (`lessonAsCalls`,
`TurnOverrides.lesson`), the way an earlier form is shown to the keeper.
Lessons also ship (`examples/lessons/`, one file each, format in
`src/lessons.ts`). Nine things not to undo. No model writes any of it and
none is asked: what a lesson says is what happened. A turn is refused with
a conversation before it (a trace holds no thread), with calls that are two
agents' work, with a call that failed, never ran or was refused, and with a
card nobody accepted: a plan has to have been approved and to have run,
which is the one thing that vouches for a lesson's command. Whether a
lesson helps is measured on a request that is not its own
(`variations`): with the lesson shown, its own request is answered one
message up, and doing it again measures copying, which is the Reminders
guide again. A verdict is one model's (`lesson_verdicts`, or `measured` in
a file), and a lesson is shown only when the model that is running has
`helps` and a person kept it; `shown` on a row of `lessonRows` is the one
place that says, and a contributor's `reported` shows a lesson to nobody. A
check is never a turn of the running agent: it is a process of its own on
a scratch folder (`lesson-check-worker.ts`, started by `checkLesson`),
because a turn writes its trace whatever its tools do and a replay
recorded as a clean turn would be mined as one; every tool in it is a
stand-in, and it is given the model server as an address, so its exit
stops nothing. A value carried from a lesson into a call for another
request is a miss (`copiedFromLesson`), never a pass. Not the
researcher's (`HARNESS_CALLS_FIRST`): the harness searches before the
model is asked, and with a lesson shown the model fetched the search
result and not the page the question gave, 0 of 4 either way; a kind of
request that fails there is fixed where the harness makes its call. A file
that ships is refused whole when it does not fit and is never written by
anything but the bench's `--write-measured` and the maintainer's write
after a check ("A lesson of the maintainer's ships by two presses",
below); what this machine found of it
and the switch that turns it off are the person's, in the database. And
nothing of a person's leaves by any press: `enio lessons export` writes a
draft into a checkout they are standing in, which the loader passes over
until it is redone on a made-up task. No tool, turn, automation or
schedule makes, checks, keeps or exports a lesson, and nothing here names
a provider; `lesson-store.test.ts` walks the sources for both. Nothing
here starts a training run.
Measured once, on the 4B, 12 December 2026: the operator did 1 of 16
requests without its lesson and 15 of 16 with (DECISIONS.md has every
call). Not measured: a lesson shown for a request it does not fit, any
thread, more than one call, any agent but the operator, any other model.
The judge compares an attempt to the lesson and cannot tell a command
that works from one with the right words, so every check prints its
calls: read them, not the count. A lesson is also a row for training
(`lessonConversation`, `trainingLessons`, `--from-lessons` on
`scripts/train-adapter.mjs`): derived when asked for, off unless the flag
is passed, the person's kept ones and the shipped ones counted apart in
`enio train material`, and marked like a mined turn so a run is never
validated on another model's calls. A lesson that ends on a card has no
closing row, because the harness speaks after a card and the model is
never asked. No run has used them, and only the coder has a curriculum.

**A kept lesson is shown for its own sentence and nothing nearer.** A
message looks one up (`lessonFor`, asked by the turn loop ahead of its
router, next entry): a lesson whose row says `shown`, whose every tool
its own agent holds, and which is for
this request by its words (`fitsLesson` in `lessons.ts`). That is one of
the requests it was checked on, word for word, or the lesson's own
request with another value where a variation shows which words are the
value ("Set the volume to … percent"). Six things not to undo. Never by
meaning: that was the design, and measured it does not tell a request a
lesson is for from one beside it. By cosine, requests the lessons are for
scored 0.70 to 0.96 against them, and "rename the folder on my Desktop
to Receipts" scored 0.91 against the lesson that makes a folder; at a
floor of 0.8 it missed 13 of the 32 requests the lessons are for and
showed a lesson for 11 of 55 that none fits, where exact words show one
for 32 of 32 and 0 of 55 (`scripts/lesson-pick-bench.mjs`, no model
needed). A shown example is
imitated, so this is the saved-script lesson again: matched exactly or
not at all, small words kept, and nothing asked "and then" something
else. A form with nothing in front of its value is not a form: the verb
was in the value, and "read this page out loud" fitted the lesson that
says a sentence. One lesson at most, the person's before one that
shipped, word for word before another value. Never a step of an
automation, a run nobody is at, a cloud turn or a check's own turn. It
was measured with nothing before it, so on a later message of a
conversation the model is shown the lesson and that turn and not the
thread (`alone` in `agent.ts`): the request is a lesson's own sentence,
which says what is meant by itself. (First messages only, until the owner
saved a lesson and sent the same request with another number as the next
message.) A percent sign on a number is the word "percent". The
conversation never holds it (`history` is not touched), so nothing that
reads what the person said reads an example's folder or number as
theirs. A call that carries the lesson's value and not the request's
does not run (`copiedFromLesson`, in front of `executeCall` with the day
and the address): a lesson teaches how and must never supply what. And
looking one up cannot cost a turn: anything wrong is no lesson, which a
test holds by taking a table away. The loop takes `lessonFor` from the
store and nothing that makes, checks, keeps or exports one;
`lesson-store.test.ts` reads the import. Run on the 4B routed as in the
app, eleven first messages, tools stood in
(`scripts/lesson-turn-bench.mjs`): shown exactly where wanted 10 of 11,
and the call was the lesson's with the request's value 6 of 7. The miss
was the router's: "Make a folder called Client files on my Desktop" went
to the coder, which refused, and a lesson is shown only to the agent it
is for. Do not fix that by moving the router's examples for one
sentence; the next entry is what was done about it, and that bench has
not been run since. Not seen: a kept lesson in the real window, a card approved
and run from one, a person's own lesson shown (every one here shipped),
any turn after the first.

**A kept lesson's own sentence says whose the request is, and the router
is not asked.** The lesson was looked up after the route, for the agent
the turn had gone to. So a match saved none of the router's time, and a
wrong route hid the lesson (the one miss above). On 18 December 2026 the
owner said to move it: the turn loop asks `lessonFor` with no agent yet
(`byLesson` in `agent.ts`), in the place where the router would have been
asked, and a match is the route, recorded as the turn's `router` step
with `via: "lesson"` and the lesson's id. Six things not to undo. It
stands in for the router and nothing else: a route the harness settles
from a fact (an agent named, a skill's pin, a waiting message, a note for
the Notes app, a question about Enio, the app this conversation made) is
settled first, and so is every reading that answers ahead of routing (an
alarm, a saved script, a page to go to). The match is the one a shown
lesson has always had, and must stay it: being routed by a lesson is held
to exact words or its sentence with another value, never anything
nearer, because a route decided here is not checked by anybody. Only a
lesson that would be shown routes: `shown` for the model that is running,
its tools held by its own agent as the registry stands (asked by name,
since `getSpecialist` answers an agent that is not there with the
generalist), and never the researcher's. Not where no lesson is shown: a
step of an automation, a run nobody is at, a check's own turn, a cloud
turn. Looking one up cannot cost the turn here either: anything wrong is
no lesson and the router is asked. And the lessons are read once: what
was found ahead is what the turn shows, asked again only where the two
can differ (the keeper's turn handed to the generalist, tools an
`@server` added). The loop still takes `lessonFor` and nothing else from
the store. What it costs was named when this was left open: a form can
be one word of frame, so with the shipped `app-quit` lesson shown, "Quit
smoking" is the operator's with an example of quitting an app in front of
it, where the router might have sent it to the generalist. Before, both
had to agree. `lessons.test.ts` runs routed turns against a scripted
model: the lesson's sentence went to the operator with no request but the
turn's own, the folder sentence went to the operator, a request no
lesson fits and a near one ("rename the folder…") were the router's, and
taking the lookup out fails the first two. `scripts/lesson-pick-bench.mjs`
is as it was (32 of 32, 0 of 55). Not run: `scripts/lesson-turn-bench.mjs`
on the 4B, which is the measurement of whether the eleventh turn is now
right and of what the model does with a request routed this way; no real
window; and the time saved is the router's own average and not a
measurement of a turn with and without. Known and left: a route the
harness settles without the router (a skill's pin, a note for the Notes
app, a question about Enio, the app this conversation made) still writes
a `router` step, and what it holds is the last thing `route()` decided in
the process, another turn's. Read with that in mind until it is fixed.
Both are the next steps at the end of this change's entry in DECISIONS.md.

**A skill with words is attached by the harness, and its words never
choose the agent.** A skill in the catalogue is a line the model is meant
to act on by calling `read_skill`: a judgement and then a round. Over a
fortnight of the owner's turns (137, to 18 December 2026) it made that
call no times, and a skill was loaded once, by its name typed. So a skill
may name `words` in its front matter (up to eight, the format a pack's
have), and a turn whose message holds one is given that skill whole in
place of the catalogue (`skillByWords`, `attachedSkillBlock` in
`skills.ts`), the shape an invoked skill has always had. This is a pack's
guide again. Six things not to undo. Only for the agent the turn went to,
among the skills it holds: a word is as often a mention as a request (in
the owner's messages "folder" and "browser" were in coding messages, and
"hello" was a lesson's last word), so words narrow what an agent is shown
and are never a route, where a lesson's whole sentence is. One at most,
the longest matching phrase, and none when two tie. Never a skill marked
for explicit use only. Whole or not at all (`SKILL_SHARE`, a quarter of
the budget): on a small window the catalogue line is what is left. Not
over a skill the person invoked, not a step of an automation, a run
nobody is at, or a cloud turn. And it is not an invoked skill to anything
else: `overrides.skills` is untouched, so the researcher's seeded search
still runs and nothing that asks "did the person invoke a skill" hears
yes; the trace has its own step, `skill_attached`, which the Skills
panel counts as a use. Six shipped skills have words, chosen to be said
only when the skill is wanted (`csv`, `commit this`, `catch me up`);
`computer-control`, `delegate-coding` and `ask-bigger-model` have none.
Against the owner's 115 messages of that fortnight they attached nothing,
rightly or wrongly: no false fire, and no evidence they fire. Not run on
any model: what the 4B does with a skill it was handed and did not ask
for, whether dropping the catalogue for that turn costs anything, and
what a body in the system message costs the server's reuse (a pack's
guide has the same cost). A guide that shows a call gets the call back
("A guide that showed the call"): a skill given words should say limits
and preferences. Replay with and without before adding words to a skill
the operator holds.

**A lesson of the maintainer's ships by two presses, from a checkout, and
the switch for it is a terminal's.** The owner asked for a "teach Enio
mode" for them only: what they teach their own Enio should be able to
ship with Enio. The way there existed and was four steps by hand (export
a draft, redo it, run the bench, write the verdict). `src/lesson-ship.ts`
is those steps for a lesson the person already keeps: fitted to the
file's format, checked on Enio's own model on requests that are not its
own, and then written into `examples/lessons/` with what the check
found. `enio lessons ship ID NAME` in a terminal; **Save for everyone…**
on a kept lesson in Train my model and on the card that has just saved
one. Nine things not to undo. The check writes nothing, in the store or
on disk: the file is written by a second press (`writeShip`, or the
terminal's y, or `--yes`), made under the check's calls, because
`helps` in `measured` shows the lesson to everybody on that model and
the judge cannot tell a command that works from one with the right
words. `helps` and `known` are written (the second is a task for the
exam, shown to nobody); `no_help` is not. A new file only, never over
one that is there, and read back through the loader, which takes it away
again if it would be refused. Checked on two requests that are not the
lesson's own: the ones typed, the ones it already had, or, where its one
value is a number that went into the steps, its own sentence with two
other numbers of that size (`numberVariations`), which is the one case
where what to check on is not a guess. Every string is held to what a
shipped lesson may hold (`notForShipping`) with every reason given at
once; what that cannot see, a real person's name in a request, is said
beside the write (`READ_FIRST`), and the request is shipped as it was
typed, typos included: reword it by teaching the sentence again. Nothing
leaves the computer: the file is in the checkout until somebody commits
and pushes. The window's half is offered only where three things hold:
this Enio runs from a checkout, the switch is on, and the request showed
Enio's own key and not a paired device's (`maintainer` in
`routes/lessons-routes.ts`; no key checked counts as a device). The
switch is `maintainer.json` in the machine state dir, so it is not
exported and not loaded, and it is written by `enio lessons maintainer
on` and by nothing else: no route. The terminal's command needs no
switch, as `enio lessons export` needs none. The person's own lesson is
left as it was, and is still the one shown to them first. And no tool,
turn, automation or schedule reaches the file: the terminal, the job
file and the route do, it asks no model itself, and
`lesson-ship.test.ts` walks the sources for all of it. Run on the
owner's model from the terminal with nothing written: their "set volume
to 45 percent" was 0 of 2 without and 2 of 2 with, on 30 and 65. Driven
in the bundle in a plain browser against a scratch agent with its
lessons folder pointed at a scratch one and a stand-in model, at 1280
and 375 wide: the form opened from Train my model and from the card that
saved a lesson, Check it, the calls, the write, the file on disk and the
lesson listed under Came with Enio. Not seen: the Electron window, a
write into the real `examples/lessons/`, a lesson with typed requests on
the real model, `known`, and a phone refused in a real pairing (held by
a test). Not built: rewording the request on the way, a fixture made for
a lesson whose tools have no stand-in, and the same for router examples,
pack guides or skill words, each of which needs a bench of its own.

**Train my model is a window over the same presses, and "Show how" sends
nothing.** The dialog (`TrainDialog.jsx`, the graduation cap in the top
bar, `train` in `PANELS`) is `enio lessons` drawn: its routes
(`routes/lessons-routes.ts`) call the store and one job file and nothing
else. Seven things not to undo. Show how names no provider and has no
sender: `POST /lessons/practice` makes a conversation and records it as an
exercise, the window puts the task in the message box, and the person
sends it. It is answered by a cloud model only because they turned one on
for chat, so the chat route, its one line that reads the setting and
`cloud-chat.test.ts` are as they were; the button is off, with the reason,
while chat is on Enio's own model. A task is typed with another request of
its kind before anything is asked (`startPractice`), and a lesson made
from that conversation is checked on it (`keepCandidate`): the window
never offers a check on the lesson's own request. A practice conversation
is an exercise and not what the person asked of Enio, so the suggestions
for what to automate, the gap ledger and memory's indexing pass it over by
the `practice_sessions` table; it stays in History, marked, because its
cards live there. A check from the window is one job for the whole agent
(`lesson-jobs.ts`): a press starts it and is answered at once, the window
reads how far it has got, a second press is a 409, and it is refused while
a reply is being written (`turnRunning`, counted in `server.ts`), because
the two share one model server. What a job found is kept by the rules the
terminal's commands use, written a second time there and in
`lessons-cli.ts`: change one, change the other. Every sentence about a
lesson (why it is not shown, what was refused) is the agent's and the
window draws it as it came; the window words only what was found and
where a shown lesson appears (`lib/lessons.js`), from fields. And the
window never says the model was trained or changed: a lesson is an example
shown before a request, and the dialog's first paragraph says so. The
walk in `lesson-store.test.ts` now lists who may reach each file: the
store by the turn loop (for `lessonFor` only), the terminal, the job file
and the route; a check by the terminal and the job file; the job file by
the route; and none of them imports a sender or hands a turn a provider.
Driven in the bundle in a plain browser against a second agent on a
scratch folder with a stand-in model, at 1280, 1000, 700 and 375 wide: a
lesson made from a practice reply, checked ("helps", with both attempts'
calls shown), kept, and Show how with a made-up key turned on for chat
(the conversation opened with the task in the box; nothing was sent). Not
seen: any of it in the Electron window or against a real cloud model, a
check from the window on the real 4B, Score my model run to its end, Stop,
and a check that outlives the dialog being closed.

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
desktop control off — it is that the person did not choose it. Asked for,
an open is greenlit and the inside of the app is the plan (the owner's
rule, 15 December 2026): a `propose_plan` whose every step only opens an
app the person named is marked `asked` by the harness (`markPlanOpens`),
opens them as `open_app` would, with no card, and ends the turn on what
opened (`final`: the operator's floor does not count a plan as work, and
floored "Safari is open" under an app that had opened); one step in an
app, or one app nobody named, and the whole plan waits as before, and a
model that writes `asked` itself is written over. A message that is only
an open ("Open Safari.", "hey Enio, can you open Safari for me?") is
opened before any model (`openOnlyName`). Both grammars for opening, the
computer's and Enio's own apps', read the message through one function
that takes off what is said round a request (`plainRequest` in
`app-pick.ts`), so they cannot read one message as two apps; change it
for one and it changes for both. Without it a spoken request's full stop
made the name "Safari.", and "for me" made it "Safari for me", each
resolved to nothing, and the 4B answered "Opening Safari." with nothing
called, twice in two turns. A message that is only a web page to go to
("open Safari and navigate to app.com", "go to apple.com in Chrome") is
read the same way and proposed as one `open -a` step with no model round
(`goToRequest`, `goToStep`): a card, not an open, because the page is the
inside of the app. It goes ahead of the flow draft, which read that
sentence as two requests joined and asked the composer, and it reads
through `plainRequest` too, which also takes off "let's try this again,"
when something follows it. A model's AppleScript that only goes to a page
is compiled to the same step (`pageGoneTo`): it wrote `tell application
"Safari" to go to …`, a command Safari does not have, and the approved
plan failed on it. A proposed
plan of any kind ends the turn (`final` again): the model does not get to
report on steps that have not run. What a run did is written into the
thread from the steps' own results (`recordPlanOutcome`). A plan keeps the
request it was written for, which is what **Try again** asks again and
what lets the same request later find the script saved from it
(`matchSavedRecipe`) with no model round. That match *offers*, unless
the person greenlit that script ("Auto-run applies only to recipes a
person marked safe", below): the words are the
harness's reading, and only the person's own press says that reading may
run something.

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
Scripts in an automation came later as a design of their own, a step with
its own vouching (next entry). It is not a plan's script node let through,
and a plan's steps are not turned into one.

**A step in an app on this computer runs what a person tried, as it
stands.** The owner asked for "steps for computer apps: pick an app and
ask to perform a task", and on 15 December 2026 picked how it runs:
written in the editor, tried once, run as written, kept on the step. Two
others were offered and not chosen. One was a plan written at every run
for a person to approve, which a run has no sheet to show. The other was
a script kept as a saved script. A model's script running with no press
behind it was never offered ("Auto-run applies only to recipes a person
marked safe"). **Use a computer app** (`COMPUTER_STEP` in `abilities.ts`,
`src/computer-step.ts`) works like this. A person picks an app off the
disk (`appsOnDisk`, which asks System Events nothing, so the menu is no
permission prompt) and says the task. **Write the script** asks the
operator for one `propose_plan` call (`writeComputerStep` in
`computer-step-write.ts`) and shows its steps on the step. **Try it now**
runs them and, when every one ran, keeps a mark of them in the machine
state dir (`tried-scripts.json`). Eight things not to undo. A run asks no
model. The executor runs the stored scripts (`runTriedScripts`) only when
three things hold: the mark of exactly those scripts for that app is kept,
auto-run is on, and desktop control is on. Otherwise it fails and says
which. Each is asked at every run, never read off a save. The mark is the
app plus each script's kind and text, and not its summary, so a renamed
script stays tried and a changed character does not. Nothing that flowed
in goes into a script. This is the saved-script lesson: one press must not
vouch for values nobody saw run. What the scripts print flows out,
defanged where it is made (`replyOf`, `failureOf`), because it reaches the
next step's prompt, and a failed run reaches a conversation, without
passing `executeCall`. Only a person's press tries. `tryScripts` and the
mark's writer are named by the route and nothing else, and
`computer-step.test.ts` walks the sources for it. A try needs desktop
control, as approving a plan does. Whoever holds the bearer token can try,
which runs what the request carries; `docs/remote-access.md` says so.
Writing runs nothing and leaves nothing waiting. The turn is `assembled`,
so no shortcut that acts on a chat message fires: an app asked for is not
opened, no alarm is set, no greenlit script runs. It is offered
`propose_plan` alone, because `mac_recipe` would run a safe script and
`open_app` opens. It runs in a hidden child session. The plans it proposed
are settled at once as declined, in the editor's words
(`WRITTEN_FOR_STEP`), and only those: the plan session is one variable for
the process. A plan with a `source` is refused, because the harness
compiled it for one moment or one request. The step is a person's: the
composer is never offered it (`composerHidden`), an app's automation may
not hold it (`APP_SCOPE`), and an automation holding one teaches the
composer nothing (`loadPipelineExamples`). A described change that rewords
it drops its scripts (`applyChanges`), because a review row cannot show
them; the person's own typing keeps them, because the panel shows them.
The Scripts tab's switch governs it, and that tab says so. The step offers
to turn the switch on, saying what else that lets run, as the greenlight
card does. A tried mark is this computer's. It is machine state, so it is
not exported and not loaded, and an automation loaded elsewhere is tried
again there. `run_pipeline` and a schedule both run a vouched automation
holding one with nobody there. That is the point of it, and it is the rule
a safe saved script already had. Run on the agent with shell scripts
through the real `runScript` and a scripted model writing, and driven in
the bundle in a plain browser against a scratch agent and a stand-in model,
at 1280 and 700 wide: written, tried, refused with the switch off, run with
what it printed passed on, refused for one changed character, saved and
opened again, and run from a chat card. Not seen: the 4B writing scripts
for a task, an AppleScript step tried and then run on a schedule, and the
Electron window.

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
`browse` holds its half of that: a password field is never among a page's
numbered controls (`isPasswordField` in `tools/browse.ts`, by type and by
what the field says it is for), the reading says the page has one, and the
same check is made again on the element just before anything is typed,
because a page can change a box after it was listed. It was a sentence with
nothing behind it until December 2026: a password box was a numbered
`textbox`. One function is sent to the page for both; do not write the check
a second time. A browser or a tab that has gone is forgotten
(`forgetBrowser`), so the next call opens another, and the user agent is
read off the Chromium that is running (`userAgentFor`), never typed in.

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
Bridge typing sets the field's selected text rather than synthesizing
keystrokes, so the text goes in at the cursor and replaces only a selection,
as a keyboard's would: it works without fronting the app and *structurally
refuses password fields* (`AXSecureTextField` by role) — do not replace it
with an event-posting path, which would need a third TCC permission for
unverifiable delivery (see the Peekaboo entry in DECISIONS.md). Nor with
setting the field's whole value, which it did until December 2026: with no
field named the target is the app's focused element, and in an app a plan
opened behind the person's windows that was a document of theirs. The whole
value is set only where inserting cannot work, and only for a one-line field
or an empty one: AppKit's one-line fields take a selection only while they
are being edited, and Chromium's answer an insert with success and change
nothing, so an insert counts once the value is seen to change. The answer
says when a line was replaced; anything else that holds text is refused. A
search box's query is selected first, because the next search replaces it.
`ax-bridge.test.ts` holds all of it in a window of its own. It points
`ENIO_DIR` at the installed runtime and `ax.test.ts` points it at an empty
folder: every suite redirects the data folder, the runtime is otherwise
found under it, and until December 2026 each bridge test returned early
there and passed having run nothing. A click still compiles
to a script so the approval sheet keeps showing the text that actually runs,
and names reaching the shell go through `quoted form of`. Actions are
compiled at *propose* time so the sheet shows the text that will actually
run.

A screenshot goes through the bridge too (`capture`): ScreenCaptureKit leaves
enio's app out of the picture, where the old path hid the app through System
Events and showed it again, which stays as the fallback. The bridge's own
packages, and mlx-whisper, whose internals the wake word imports, are
installed only from files of exact pins (`scripts/requirements-bridge.txt`,
`scripts/requirements-voice.txt`); `python-pins.test.ts` holds that. Both
fail quietly when a release moves under them: a bridge command degrades to
its fallback, and a wake check that fails is "did not wake", unreported. So
a bare `pip install` of either is not a simplification, and a new version is
bumped on purpose and run once (DECISIONS.md, "Screenshots leave enio out
without hiding it").

**A plan works behind the person's windows where it can, and says where
it cannot.** The owner asked (15 December 2026) for Enio's work to stop
taking their keyboard, and one login has one keyboard focus, so a second
display would not have given that (DECISIONS.md, "A plan leaves the
person's keyboard where it is"). An app opened by a plan the model has
just composed is launched behind (`open -g`) when the person did not ask
to open it and no other step needs an app in front: one that takes the
keyboard, or one that presses a control in it (`openBehind` and
`pressesInApp` in `plan-front.ts`, applied by `propose_plan` before the
plan is stored). Typing goes in behind, through the bridge. And the card
says when a plan takes the keyboard, and the sheet says which step
(`takesKeyboard`, written twice: there and in the window's
`lib/plan-front.js`, and `plan-front.test.ts` runs both on the same
scripts). Five things not to undo. Only the harness's own open step is
rewritten, known by its exact shape, and only before the plan is stored: a
model's script, a saved script and a Run again copy run as they were
shown. Whether the person asked is the harness's (`opensAsked`, written
over the call by `markPlanOpens`), and unknown is asked. The Apple menu is
never pressed, in the compile and in the bridge. A menu step brings its
app forward before it reads the item (`ax_bridge.py menu`, by
`AXFrontmost`) and gives the keyboard back only when nothing ran: a
command on the window in front does nothing while its app is behind, and
whether it is turned on cannot be read from there (in a window of a test's
own it read as on, was pressed, was answered as done and did nothing), so
do not make a menu step stay behind on what the item says. And an AX
action counts as staying behind only once it has been tried, on a control
whose command goes to the window in front as well as on one of the app's:
pressing a window's close button brought TextEdit forward, and a button
with no target of its own did nothing behind and was answered as
verified. Key steps still bring their app forward, because Return means
three things and AX has an action for one of them. Run on the owner's Mac
with another app in front, in Calculator and TextEdit, from a script and
once from a card in the bundle in a plain browser against a scratch agent;
the menu step's way back to the front only in the test's window, with
`ENIO_TEST_FRONT=1`. Not seen: the Electron window, any other app, and an
app that makes no window until it is brought forward.

**The hidden screen is where Enio's windows go, never its keyboard, and
only the person moves it.** The owner asked (15 December 2026) for Enio to
act on their screen or on a hidden one, with a sign of what is there, a
way to bring it to them, and the same by voice. With the switch on, a
display no monitor shows is held by a helper for as long as `enio serve`
runs (`scripts/hidden_screen.py`, `src/hidden-screen.ts`), and an app a
plan opens that the request did not ask to see is moved there the moment
its window appears. Ten things not to undo. Which apps is the harness's,
read off the text that runs (`planApps`, `keptFor`) and decided with the
helper: named by the run, not the person's, not asked for, started while
it ran, and kept until its process ends or it is brought to them,
whatever kind of app it is while a run goes on (Docker gives up its Dock
icon when its dashboard closes, and opens it again in the same process);
with no run left, one that has neither a Dock icon nor a window is let
go, by an answer of its own that lists none, with a minimized or
full-screen window counted, and never on a question it was too busy to
answer. The
person's, to a run, is every app running when it began (of
any kind: a menu-bar app of theirs too), started beside it, or brought to
them, by name as well as by process, so a step that quits one and opens
it again does not take it; a run that begins after it was quit may. By
name only an app counts (`an_app`): an extension or a service inside
another app's bundle can carry that app's name (an extension of
Messages called "Messages" runs with the app closed), and counted it made
the app the person's to every run. An app is known by its bundle's name as well as the name it gives
itself (Visual Studio Code calls itself Code), and is said by the first.
One a step gives by the path to its bundle is said by the bundle's name,
however long the path (`bundleName`): capped at 80 characters before the
path was cut down, a step that opened an app from a long folder named no
app, and its run kept nothing.
The model chooses none of it. Asked for is read when the plan is proposed, by
`openAsked` with the reply before in view ("ok, open it"), for every app
the plan names, written over whatever the call carried (`appsAsked`), and
kept with the plan (`asked` on `plans`) for its approval and Run again,
when that reply is gone, under the name it was said by and the name the
step opens (`askedAs`: "Kindle" opens Amazon Kindle); an asked app's
launch is waited for like the run's own. A plan of nothing but opens, the harness's step that goes to a
page among them (`opensOnly`), keeps nothing and counts what it opens as
asked for, and so does `open_app`: an app asked for that an earlier run
kept comes back to the person as the run starts. A run the person is
watching (a step tested, a step in an app tried, the run that saves a
script) keeps nothing and brings back what it names (`watched`). The
setting and Bring here are the person's: the switch on This computer and
its Try again, the indicator's menu, their words through a closed grammar
ahead of routing (`screen-ask.ts`, which is how voice reaches it, in an
app's window too and with a file open beside the thread, where the turn
reads them without the "@canvas" tag first and stays the coder's with the
file unless the harness answers them: `screenWords`), and
`POST /screen`; no tool, turn of a model, automation or schedule turns it
on or off or presses Bring here, and `hidden-screen.test.ts` walks the
sources for it. What else goes back to the person's screen is the
harness's reading of what is theirs: an asked app as its run starts, a
kept app they bring forward (below), anybody else's window that lands
there. The grammar reads only what is surely this screen: "this screen",
"the main screen", "my monitor", "a virtual display" and "a separate
screen" are the person's own as often and are the model's, so is "work on
my screen" with the screen off, a thing said with "the" brings only an
app of that whole name ("put the code here" is not Visual Studio Code)
unless the hidden screen is named, "bring that window here" is the
model's, and so is a name that is not the whole name of an app on this
computer ("get the link from the hidden screen", and "the file", which
Bluetooth File Exchange has a word of: `namesAnApp`). A person is never
an app ("bring me back": "me" is Microsoft Excel's first letters, which
count only beside a word of the name said whole), and a name two apps
there fit is asked about, never said to be absent. `screen-ask.test.ts`
holds both lists, so add the sentence there before widening it. One process holds it
(`holdScreenHere`, called by `enio serve` alone, once it is listening):
the terminal's chat and `enio daemon` run plans on the person's screen,
and words there that name the hidden screen or ask to work on it point to
the app, because a second helper would be a second screen. A second `enio
serve` on the same state folder is the same case, and is held off by a
lease: the kernel's lock on that folder itself, taken by its open
(`O_EXLOCK`, opened to be searched, which is all reading the setting in
it asks), which the kernel gives one process at a time and takes back
when that process ends, however it ends, and not when a program it
started runs on. The folder is what scopes it: a process pointed at
another (every test suite is, the real helper's included) holds a screen
of its own. The second says another Enio holds it (`HELD_ELSEWHERE`),
works on the person's screen whatever the shared setting says, asks again
every few seconds, and takes the lease over once the holder has gone,
making the screen if the setting says so, and only when the lock is had:
an error says nothing about who holds it. A holder whose folder was moved
and made again locks the new one at its next look and follows its setting
both ways (the screen made when it asks for one; let go, with what was
kept brought back, when it does not), and lets its screen go when another
process locked that first; a lock met with no other folder at the path is
its own, and a path that will not say what is at it (an ACL can deny that
of a folder that still locks) is another's folder, never none. Only the boot makes the folder: one moved
away while Enio runs stays away. Where no lock can be had at boot (a file
system with no locks, a folder this process is shut out of), each process
holds the screen with no lease, says why in its log, and goes on asking:
one screen held is better than none, and the first that can lock keeps
it, making the screen the setting asks for, while the others let theirs
go. It was a socket in the temp folder, then a file in this folder, and
every way those went wrong was a file outliving or overtaking a process:
do not go back to a lease that has to be cleaned up after. In
that process switches are made one at
a time (`inTurn`): the helper let go has ended before the next is made,
each answers only its own commands, and words that switch it are answered
after the switches already asked for (`screenSettled`). It does not give
Enio a keyboard and nothing may say it does: a step that presses keys
takes the person's while it runs, and when a step leaves it with an app
on the hidden screen the helper gives it back after the last step that
types or presses in an app (`hold`: `takesKeyboard` of "keys", or
`pressesInApp`; a step that only brings its app forward brings forward
what it needs), never in between, where the plan's next keys would land
in the person's app, and to the last app of theirs in front, or the one
they were in when the step began if that has quit, a menu-bar app's
window included, never a launch a run will keep, which can come forward
before it is kept (`to_keep`); the card's "takes your keyboard" still holds. A kept app
that comes forward with no step in hand comes to the person, because they
brought it forward or a run the helper was not told of did, and what they
type next goes to it; just after a step, or while a kept app's own launch
is finishing (`settling`: five seconds from its first window or from
one more, a splash's main window, each only if it shows in its first
twenty seconds, and not one a step of a run that names the app made;
twenty while it has none; a read it did not answer shows nothing), it is
that launch, and the keyboard goes back instead. What the person brings
forward has its minimized windows left to macOS, which does there what it
does on their screen (the Dock icon brings one back, a thumbnail that one,
Command-Tab none), and what comes back is moved to them by the look for
strays: asking back the first one brought a window nobody clicked, made
main over the one they did, because a window on its way back from the
Dock reads as minimized after its app is in front, and waiting for it is a
guess at a time macOS was never measured to take. Enio's own Bring brings
the first back when nothing else would show; just after a click in the
Dock it can bring it beside the clicked one, which is said and left. Every command of a run carries the run's id,
a start not answered in time is ended all the same, and an ended run is
kept a moment for a launch its last step started and told nothing more,
so two runs at once are told apart and none stays open in the helper.
Everything degrades: a Mac that cannot make one, a helper that fails or
dies, and no Accessibility grant are said by the switch, with Try again
where the screen can be made, and a plan then runs on the person's
screen, never a failed plan; a Mac whose macOS has no way to make one is
known from the helper's first try (`lasting`) and not tried again while
Enio runs, and neither the switch nor the words offer it; a run the helper refuses runs on the
person's screen, and a step answered late leaves the rest of its run
untold, never stopped. While the screen is locked macOS moves no window:
what a run opens stays where macOS put it and goes to the hidden screen at
unlock, with nothing said. One identity, three serials: macOS keeps a
root-owned colour profile for each display it has seen, so a display per
run would leave one each time. The display stays where macOS puts it and
the pointer is put back at the edge, because moving the display pins it
until its process ends, and an event tap is a fourth grant. A window of
anybody else's whose middle lands there is moved to the person's screen,
by its middle so a window parked half off an edge stays put. And a
screenshot is not of it: the whole screen is the main display, and the
window in front passes over a window whose middle is on the hidden screen,
by the display's identity in the bridge (`window_seen`) and by where the
agent was told it is in the fallback (`onHiddenScreen`, read again when
the displays are arranged again), which then takes the whole of the
person's screen and says why, because an app a step brought forward there
stacks its windows above the person's. The helper's
bookkeeping is driven command by command against made-up apps by the
tests, each fix taken out once to see its check fail; the agent's side
against a stand-in helper; the real helper with the session locked and
again unlocked, and once all three parts of its test on the real screen
(`ENIO_TEST_SCREEN=1`: a window a run opened behind kept and brought
back, one opened in front kept with the keyboard held and then given
back, one asked for back on the person's screen); the window in the bundle in a plain
browser against a scratch agent (switch, boot, a plan's app kept from a
card, Bring here, the words); the menu again from the keyboard in the
phone page against a scratch agent with no runtime; and Try again in the
phone page against a stand-in helper that failed its first start; and by
the owner in the dev window, once: a plan's TextEdit kept off their
displays and listed by the indicator. Not seen: Bring here pressed in the
Electron window, the pointer at the edge, and a screenshot passing over a
real window there. Not explained: the owner's
own run of the real test failed at its first wait, the helper having kept
the app and listed no window of it for twelve seconds with the display in
its place; two traced runs and 48 launches of a probe app did not bring
it back, so a wait that runs out now says what the agent holds and what
macOS answers. The suite gives its agents no runtime unless that variable
is set: with the installed one, only the setting being off kept a holder
with no stand-in from making a real display.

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

A person vouches in one of three ways, and each is a press of theirs: the
safe tick on the Scripts tab, and **Run without asking next time** under a
plan that ran all the way through (`greenlightPlan` in `plans.ts`, `POST
/plans/:id/greenlight`), which saves the steps that ran as a safe script
with the request they answered. The owner asked for it on 15 December 2026,
"no way to greenlit a plan as safe to run everytime", and decided that the
press also turns auto-run on when it is off, and that a greenlit script
then runs at once for its exact words (`runWithoutAsking`, the
`ran_without_asking` step), where the match had only ever offered. The card
says what turning the switch on also lets run, and the switch on the
Scripts tab stays the one way to stop all of it. The third is a browser:
a page asked for is the harness's one step, `open -a <browser> <address>`
(`goToRequest`), and its plan carries `go:<browser>`, so the press under it
greenlights the browser and not the address (`pagesWithoutAsking`), and any
page asked for in it is shown at once. Eight things not to undo. Only what
ran, all of it: a plan that stopped part-way, or has not run, is refused.
Only what the model wrote or the person saved: a plan with any other source
is refused, because the harness compiled it for that one request (a
reminder holds its date, an alarm its moment, a shortcut is run only as a
plan a person approves, an app opened is a first step), and a model's plan
with a pack step carries the action's name for that reason. A browser is
greenlit only by a page it showed, by its unedited step, never by a name
sent to `/automation`, which can only take one off. Exact words only for a
script, by the matcher that offers. Not in a run nobody is at
(`unattended`) or a step of an automation. The turn that runs one records a
plan, proposed and approved in one breath, and a trace step that is not
`plan_run`, which the lesson and learn stores read as a card's outcome. A
card that ran without asking says so and has **Ask first next time**
(`askFirstAgain`), and the reply is the steps' own results. And no value is
put into a script: the address varies only because the harness writes that
one command for it. A slot in a person's script (a number in "delete the
files older than 3 days", an address in a download) would let one press
vouch for values nobody saw run, so it is not built. Not seen: any of it
in the Electron window, the press on a real Safari.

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

**Enio's own server is one of two programs, and the second is found, never
fetched.** A catalogue entry may say `runtime: "llamacpp"` (Qwen4-35B-A3B
is the one that does): Enio then starts `llama-server` where it would have
started `mlx_lm.server`, on the same address, and everything above the
model client is as it was (`src/llama-runtime.ts`). What not to undo: Enio
never downloads or installs the program: weights come from a closed
list at a pinned commit, and a binary that then runs as the person is
another kind of download, which the package manager already does with a
signature. With none on the machine the model is still listed, its row says
what is missing in one sentence with the command in it (`cannotServe`), and
a switch is refused before anything is written, for the reason
`cannotSwitch` is. Such an entry names its files and the commit
(`files`, `revision`): a GGUF repo is every quantisation side by side, the
one in the list is about a terabyte, and `downloadArgs` builds the request
from the entry and never from the HTTP body. It is on this machine when
every file is in the pinned snapshot, not when the repo's folder exists.
The server is told apart by its alias (`LLAMA_ALIAS`): a `llama-server`
the person runs for another tool is never waited for, counted or stopped.
Requests name the alias and not the repo id, because `mlx_lm.server`
answers a name it has not loaded by fetching it. Both places that spawn
the server (`enio up`, which the window launches, and `startMaple`) take
their command from `modelServerCommand`: with one of them written out by
hand a model starts from a terminal and not from the window, which is the
bug `currentModelPath` was added for. And the arguments that make a model
fit are the entry's own, as measured (`serverArgs`): `--lazy-mode on` with
the token table kept off the GPU is what holds 17GB where the file is
28GB, and it is not a default for every GGUF. Fit is judged by
`residentBytes` where an entry gives it (`fitOf`); by its download this
model is "too big" for the machine it was measured on. The tool schema is
sent open to it (`enforcesSchema` in `model.ts`), since llama.cpp makes a
grammar of it ("Through llama.cpp every form came back empty", below). It
is never what `recommendUpgrade` suggests: that function stands on bigger
being more capable, and a 3-bit build does not earn that by its size. Not
built: the same on Linux (`canRunMaple` still gates Enio's own server to
Apple Silicon), a second GGUF, a draft model or adapters under llama.cpp,
and any check that the server already running is the runtime the chosen
model needs (a `model.json` edited by hand under a running server is
answered by the wrong one).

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

**A code folder Enio made becomes a project by one press, and a code
project's files are read before the coder's first word.** "Build me a todo
app" made a folder in the asset store with no project round it, and the
evening after was a list of what a code project has and that folder did
not: where a command runs, what a bare path means, a check after an edit,
a router that knows it is code. The card under the reply that made the
code has **Open as a project** (`src/made-project.ts`, `POST
/projects/from-made`): a code project of that one folder, opened, with the
conversation moved into it (`adoptConversation`), which is the one way a
conversation comes to belong to a project it was not started under. Five
things not to undo. It is a person's press and nothing else reaches it:
the rule above is unchanged, and `made-project.test.ts` walks the sources
for any other caller and for a tool that makes, attaches to or opens a
project. The folder is the store's to work out from the file, never the
request's, and only a folder the store holds as code is taken, so the
route cannot be made to attach anything else; it is the nearest folder
above the file with a toolchain's file in it, because the owner's asset
held two apps. A second press opens the same project. In a code project
with one folder the prompt names its files (`sourceFiles`: names only, in
a fixed order, nothing installed, built or binary; names and not sizes,
which would change the prompt on every edit) and says a file not on the
list is not there. And the files last changed are read by the harness
before the model's first round (`filesToReadFirst`: whole files, newest
first, within 15% of the budget, never cut, configuration left out), for
every coder turn there but a bare greeting (`onlyGreets`) and a step of an
automation. Those reads are not the model having done anything: they are
kept out of every "did a tool run" check (`readFirst`), or "I will now
launch it" with nothing called passes as a turn that acted. What it
measured is under "Things that have bitten before". Not built: a project
for a folder that is not code, moving the folder out of the asset store
to a home the person picks, and the same reads for a code project of
several folders.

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

**Asked how to set something up, the harness answers, and the way in is a
link from a closed list.** "How do I connect Google Calendar?" was answered
by the model in prose about a window it has never been shown, with nothing
to press. What is in a panel is a fact the harness holds, so a closed
grammar (`setup-help.ts`) reads the question and a row of `SETUP_TOPICS`
writes the steps; the reply ends on a link to the panel on a line of its
own, which the window draws as a button and the terminal says as the place
in words (`inWords`). A new panel is a new row. Four things not to undo. A
question does not open the panel: asked to do it ("connect my gmail") the
panel grammar opens the place as before, asked how the answer is what is
read, and a dialog over it hides it. The button opens a panel and nothing
else, and no row's text may say more was done. A link is pressable only
when its panel and view are on the list, which the agent holds
(`PANELS` and `PANEL_VIEWS` in `panels.ts`) and the window holds again
(`lib/panels.js`), because the reply streams before it is whole and the
window is where a link is drawn; `panels.test.ts` holds the two lists to
each other and to the doors in `App.jsx`. And the grammar reads only a
question whose object is the thing connected, with nothing after it but
"to Enio": "how do I add an event to my calendar" and "…my gmail to
Outlook" are other questions, and a miss costs nothing. Do not make this a
tool, a widget of its own, or a guide the model answers from (DECISIONS.md).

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
the jobs until choosing is built (the page's button turns desktop
control off, which is taking a consent back and not choosing a home, and
its hidden-screen switch says where windows go, which is not a home for
a job either): a default home is state that decides a later turn, which
DECISIONS already declined once for a turn's answer, so when it comes it is
a setting the person makes on purpose, in one place, never something kept
from a reply. Linux has the same jobs with its own apps and no claim that
Enio can use them.

**An app Enio has actions for is a pack, and a pack adds no tool.** A pack
is a folder (`packs/`, format in `packs/README.md`, loader in `packs.ts`):
which app, the job it serves, a switch, and a short closed list of actions,
each a script file. Reminders is the first and Shortcuts the second; the
apps still typed into `RECIPES` and `machine.ts` are the ones not moved yet,
and they move one at a time. Four things not to undo. A pack never becomes a tool or an MCP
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

**An alarm is Enio's own, read off the words, and a model never names
the moment.** "Put a alarm for 9.55am for me." became a plan to click
through Calendar's menus, and then one for the Clock app, which takes no
command from anything (no scripting dictionary, no CLI; DECISIONS.md,
"Enio's own alarms and timers"). An alarm or timer is a row of Enio's own
(`alarms` in memory.db, `src/alarms.ts`), read by a closed grammar
(`alarmRequest` in `src/alarm-ask.ts`) and set by the harness with no
model asked, ahead of routing; listed and cancelled the same way; rung by
a clock in `enio serve` and in `enio daemon`. Nine things not to undo. It
is set at once, with no approval card: it is Enio's data, as a note in
Enio's notes is, and the card under the reply has Cancel. Every reply
that sets one says the day and time that were read and where it rings
(`RINGS_WHERE`: on this computer, only while Enio is running and the
computer is awake), because an alarm a person believes in and that does
not ring is the failure here. What the grammar is not sure of is said to
be unread and sets nothing: a time it cannot read, one that repeats, one
already gone today. A request that names another place ("in the Clock
app", "on my phone"), or that goes on to ask for something else, is left
to the model as before, and a miss costs nothing; `alarms.test.ts` holds
both lists, so add the sentence there before widening it. A count is read
as a word as well as a digit ("three minutes from now", "twenty five
minutes", "seven thirty"): a spoken request arrives as a transcript, and
the first build read digits and round numbers only, so the owner's first
spoken alarm was "I could not read when". The message right after that
reply is read as its answer (`alarmAnswer`): the time where it stands,
after "timer for" anywhere in the message or as the whole of it, and
nothing that is more than a time. Which turn that is, is told by the
trace (the turn before was the harness's `alarm_unread` and nothing
else), so it holds for one turn and a lost trace leaves the message to
be routed as before; the same words with no question before them are
not a request ("So I thought about the timer for five minutes" went to
the model, which proposed nothing). An hour with no
am or pm is the next time a clock shows it, and "wake me" is the morning,
which is not the reminder's reading ("at 5" is 17:00) and must not be
made the same. No tool sets, lists, cancels or rings one, and the
operator's ceiling did not move: a model reaches an alarm only as an
`alarm` step of `propose_plan`, which a person approves, and the step
carries words for the time that the harness reads (`alarmStep`); what
runs is the harness's own command with the label quoted, a length of time
kept as a length so a late approval does not shorten it. `alarm` is among
the plan tool's own step keys (`CORE_STEP_KEYS`), so no pack can take it,
and `when` is shared with the Reminders pack's argument. It is claimed
before it rings by one UPDATE (`claimDue`), so two programs watching the
clock ring it once; one more than five minutes late is said once as
missed and never rings. The notification is a row of `notices.ts` and is
still nobody's model's: the person named the moment and the harness
writes the words. It rings for a minute at most, and Stop is the row
going from ringing to rang, read between sounds, so every Stop (the bar
in the window, the card, "stop the alarm", `enio alarm cancel`, the
route) is the same write. And the bar that says one is ringing does not
take the keyboard: a person typing a message would stop it with their
next space. The sound is Enio's own, written from numbers
(`alarmSound`: four beeps near 2 kHz at nine tenths of full scale, about
a second, so Stop is heard within one play) into the data folder and
played by the system's player. It was the system's Glass chime, which
the owner called not loud or noticeable; measured, its loudest tenth of
a second was 14 dB under this one. Enio does not touch the computer's
volume, so a muted computer rings silently, and the docs say so. Alarms
is always in the top bar (`AlarmBell.jsx`), with a form that sets
another and stays open: it was drawn only while something was set, which
left nothing to press for the first one. The form and `POST /alarms`
take the time in words (`when`, `setAlarmSaid`) by the reader the
conversation uses, and the answer carries the moment read; a moment
(`at`) is taken as given. The requests are written out in
`docs/alarms.md`, which is the API's page for this until there is one
for the whole API. Not in a step of an automation, a run nobody is at, or a turn
the person sent to another agent by name. Driven on a scratch agent with
no model behind it, in the bundle in a plain browser at 1280 and 375
wide: the owner's sentence set it and said tomorrow, a timer rang (the
sound's player ran, the bar and the card said so), Stop from the bar and from
the route, two alarms and "cancel the alarm" cancelled neither, one named
by its time was cancelled, and a conversation opened again showed the
alarm still set. The two spoken sentences that failed in the owner's
window were then sent as text to a scratch agent and set a timer each;
neither has been said aloud to it since. The form was driven the same
way at 1280 wide: three added one after another, an unreadable time
refused in the agent's sentence, and the timer among them rang with the
new sound's file in the player. Nobody has yet heard it from across a
room. Not seen: the notification itself, a ring left to run
its minute, a missed alarm after a real sleep, `enio daemon` and the app
up together, the Electron window, Linux's sound. Not measured: the
`alarm` step is one more property every operator turn is shown, and no
model has been asked with it there; whether the 4B uses it, and whether
it moved any other plan, is unknown. The wording that sent the first
request to Calendar's menus (`propose_plan` says to prefer click and
menu steps; the operator's role never says terminal) is as it was:
`scripts/plan-kind-bench.mjs` is the measurement, written and unrun. Not
built: repeating alarms, waking a sleeping computer, snooze, a ring on
the phone, the ring written into the conversation.

**A name the app already has is copied from the app's list, never
composed.** Running a shortcut is a step whose one value is the shortcut's
name, and that is not the model's to write: an argument that says `from`
names a reading of its own pack, and before the step is compiled the
harness runs that reading and takes the name from its rows (`heldToLists`
in `packs.ts`). The same name, however cased or quoted, becomes the app's
own spelling; any other is refused with the names to copy from, and
nothing is proposed. Three things not to undo. Never a near match: the
step ends in something running, and "Dark Mode" is one word from "Dark
Mode On" and from "Dark Mode Off" (the saved-script lesson, below). A list
that cannot be read is a refusal and not the guess let through: the run
needs the access the reading does, so a plan proposed past it is a card
that fails when approved. And a shortcut is run only as a plan a person
approves, whatever it is called and however harmless it looks: what a
shortcut does is not known from here, so there is no reading that runs
one, no grammar that proposes one with no model round, and it is not a
step of an automation. Shortcuts has no guide: one has to be replayed with
and without before it ships (`packs/README.md`), and nothing about this
pack has been run on the model. That includes what adding it moved: the
list `mac_recipe` chooses from is one line longer and `propose_plan` has
one more step kind, for every operator turn, and neither was replayed.
Listing was run once on the owner's Mac; running one was not.

**Enio's own are apps; Notes, Mail and Chrome are computer apps.** An app
is a folder of the person's (`<dataDir>/apps/<id>/`: `app.json`,
`SKILL.md`, `data.db`), with collections, views and a guide; the schema is
`src/apps/schema/`, copied from betalaunch so the two can meet later. What
used to be `src/apps.ts` and `/apps` (the editor picker) is
`src/computer-apps.ts` and `/computer/apps`, and the window says "the
Contacts app on this computer". `open_app` and `mac_recipe` keep their
names: model-facing. `GET /apps` still answers `editors` beside the new
list, because a window packaged before the rename maps over it unguarded.
A pack (above) is for a computer app; do not merge the two because both
are folders.

**An app adds no tool and no router entry; the harness picks the app.**
Every app is reached through one specialist, `keeper`
(`src/apps/keeper.ts`), with four generic tools (`show_view`,
`find_records`, `add_record`, `change_record`) whose descriptions are
built for the turn from the one app in scope (`forApp`). Which app is a
lookup in `app-pick.ts`: the app the person is inside, one the message
names, one whose own `words` are in it, the one that covers the others by
`uses`, and otherwise a question with the apps as buttons that re-send the
request with the app said in words. A router entry per app is ten
near-identical descriptions; a tool per action is the ceiling gone at the
third app. `keeper` and the four tools are absent with no app added and
with routing off, and adding or removing an app rebuilds the registry
before the route answers. Apps reach each other's rows only through a
declared `uses`, and `access: read` is enforced where the row is written.
The model never writes a query: a view's `keep` and `computed` are
formulas the harness evaluates (`schema/compute.ts`, no `eval`), and a
reference is given by title and resolved by the harness.

**The model fills a form; a person saves the row.** `add_record` and
`change_record` write a proposal and end the turn on a form card
(`ToolOutput.final`); the row is written by `POST
/apps/:id/proposals/:pid/save`, one-shot, and the outcome goes into the
conversation assembled from the row. This is the outbox again. No tool
writes a row. The one save with nobody pressing is a step of an automation
that tells an app something, and there the harness presses, on a form held
to stricter checks than a card ("A step that tells an app something writes
one row", below).

**A form holds only what the person said, and which row is theirs to
say.** Told "I talked to Tom today about the renewal", the keeper also
filled in a next step and a follow-up day four days out, and the prompt
already said not to. So each value is held to the words by its field's
type (`src/apps/said.ts`): a date is one of the days the request names,
worked out by the harness; a number, address, link or phone number is
written in it; a line of text is mostly its words or its field is named; a
required `longText` that is mostly not theirs is replaced by their own
sentence. A reference has to be named by the request (`warranted` in
`tools/records.ts`): shown both Anas, the model passed one of them for
"Ana", so two is a question with a button each, and nobody is said so with
an offer to add them. A new row whose title is one already there is a
change to that row, when the title is the person's: one the model made up
picks no row (`titleIsTheirs`), and what came with it is a new row. The
rows the harness looks up for a turn do not count
as said, and the related rows of a named person are shown only for a
question: shown while logging, their old summary was copied into the new
one.

**Told something, the keeper cannot read.** On a turn that tells the app
something (`tellsApp` in `app-pick.ts`, a closed grammar) `show_view` and
`find_records` are withheld: offered them, the model searched for what it
had just been told and answered with what it found. A told turn that calls
nothing is sent back once (`keeperIdle`) and then ends on a floor reply
that says nothing was filled in. Replay `scripts/app-bench.mjs` and read
the forms, not the count, before changing the keeper's prompt, `tellsApp`
or `said.ts`: a case was counted as passed while its form held a
follow-up nobody asked for. Its first nineteen cases are first messages,
and all nineteen passed while the second message in the real window
failed; the cases "after a saved card" are the ones in a thread
(`app-bench.mjs 3 - after` replays only those), and a reply taken back
first is printed and counted as a miss there.

**An earlier form is shown to the keeper as the call it was.** A thread
reaches a turn as text, so a form filled in two messages ago is a reply
reading "I filled in a new person for Contacts…" with "You saved Bruno
Dias to Contacts." under it, and the model answered the next thing told
in those words with nothing called: three threaded requests of four.
`formsAsCalls` (`tools/records.ts`) turns those lines back into the
`add_record` or `change_record` they were, with a result saying what
became of the form, at the model boundary and for the keeper only. Do not
hide the lines instead: with the earlier request left unanswered the model
did it again, a second Bruno Dias. It reads the harness's own wording
back, so a change to what `addRecord`, `changeRecord` or `recordOutcome`
say is a change to it; `app-pick.test.ts` runs the real tools through it.
And a reply from the keeper that says a row was written is never true
(`claimsRowWritten`): it is sent back like a told turn that called
nothing. Any other harness reply that ends a turn (the outbox's, a
plan's) sits in a thread the same way; when one of those agents starts
answering in the harness's words, this is the fix to reach for.

**An app's view goes by the width of its own box; only the tabs go by the
window.** The app's view is a panel a person drags, so a wide window can
hold a narrow app. What is inside it (views as a column or a strip, the
open row beside the list or as a sheet over it, a table or a list of rows)
is container queries on `AppSurface` and `RecordTable`, never `sm:` or
`md:`. The one thing that asks the window is `useNarrow`: under 900 wide
the app and the conversation cannot sit side by side, and they become tabs
with the open row as a third (`AppTabs`). Two panels that do not fit lie
one over the other; three are tabs, because a stack has to be unwound to
get back to the conversation and the open row is what the next message is
about. Both panels stay mounted and the one not in front is hidden: do not
unmount it, and do not key the panel group on the width, or the open row,
the search and the thread's place are lost every time the window crosses
the line. Nor on being in an app: keyed so, entering an app was a new chat
column, and a form card waiting there lost what had been typed into it. The
canvas is the one panel an app does put away, so what is typed in it is
saved before the app opens (`saveHandle`). The row's sheet is drawn inside the app's box and not with
`ui/sheet`, which is modal and would hold the keyboard the conversation
needs. `inert` on what lies under it is the one thing done in JavaScript
(`useBoxBelow`), at the same width the classes use: change one, change the
other. The row takes the keyboard when it has the box to itself (a sheet,
or the tab in front) and gives it back to the row that opened it; never
from the conversation, and a box that is not drawn measures zero, which is
not narrow. Check a change at 375, 700, 1000 and 1280 wide, with a row open
(DECISIONS.md has how).

**The chat beside an app can be put away, and put away is hidden.** Chat in
the app's header, or ⌘J, hides the conversation's column and its handle and
the app takes the window (`chatShut` in `App.jsx`, `lib/app-chat.js`). The
column is hidden with the class the tabs use and stays mounted, for the
reason the tabs do: a waiting form keeps what was typed into it, the
message box its draft, and a reply being written goes on. Do not do it by
leaving the panel out, and do not collapse it to nothing wide, which is a
column still drawn. The button is in the app's header and not in the
column, because a control inside what it closes is gone when it is wanted
back. Three things not to undo. A reply that arrives behind it is a dot on
the button and never opens it: the person closed it. What is remembered
per app is written only by the person's press; an app asked for in the
conversation opens beside it (`fromChat`), and New chat or a conversation
picked from the history shows it, each for that visit only. And in the
tabs there is no button: the conversation is already one press away, and
the key goes to the Chat tab and back. Where the keyboard goes after is
part of it: to the message box on the way in, and on the way out to the
button or the tab, only when the column held it, found by the panel's own
mark (`data-panel-id`) because the message box is not inside the thread's
box. `app-chat.test.ts` holds only what is remembered (anything that
cannot be read is the chat showing); the rest is checked by driving the
bundle (DECISIONS.md has what was driven).

**A person arranges the window; the app and what the model reads of it do
not move.** Arrange, on an app's row in the Apps list, picks what a view is
drawn as (a table, a list, cards, or a board grouped by one choice field),
picks and orders a view's columns, what a narrow list says under a row's
name, and the order of a row's page with fields put out of the way. It is kept in `layout.json`
beside the app (`src/apps/layout.ts`) and never in `app.json`. Five things
not to undo. `show_view` and `find_records` run the view as the app
declares it: the keeper was measured on those tables, and a column dragged
out of sight to tidy a window was not taken from an answer.
`app-layout.test.ts` holds the two readings byte for byte with and without
a layout; only the route the window draws from calls `arrangedTable`.
Nothing here is a change to the app: no review, no version, no row
touched, and `cannotChange` is not asked, so an app that came with Enio is
arranged although it cannot be changed. Do not move it into the design to
save a file: what the compiler writes for apps already made would move
with it. The layout is fitted to the app as it is on every read and the
file is left alone (`fitLayout`), so a field that was removed is passed
over and is back in its place when Put back returns it; a fit written back
would forget it. A needed field is never put out of the way, at the fit
and again in the window (`pageFields`): a form that asks for a field it
does not draw cannot be finished. And a row is still sent whole: the page
is ordered by the window, and nothing is cut from what an edit posts back,
for the reason a removed field's values stay in the row. No tool, turn,
automation or schedule reads or writes a layout. It is a page of the Apps
dialog (`AppArrange.jsx`) and not a button on the app's own page, where it
was first built and the owner moved it the same day: the app's page is for
its rows. So the page brings its own look at the rows, and each look is
the component the app draws with (`RecordTable`, `RecordDetail`), never a
second drawing of a table that could disagree with the first. An app open
behind the dialog is told by `enio:app-arranged`, which takes the layout
and reads the view again; it is not `enio:app-changed`, because the app is
as it was and an open form must not be refitted for a moved column. Every
move a drag makes an arrow makes too, because a drag here is the browser's
own, which a keyboard cannot start. A kind is the window's as well, and
these hold for it. The manifest's `type` stays "table" for
every view, which is what the keeper is shown and what a reply's card
draws: a kind written into `app.json` would be a change to the app, with a
review, for something that changes no row and no answer. The kinds are a
closed list held twice, `VIEW_KINDS` in `apps/layout.ts` and in the
window's `lib/app-layout.js`, and `app-layout.test.ts` holds the two to
each other; one reader draws them (`RecordView.jsx`), on the app's page
and beside the Arrange controls, and a kind it does not know is a table. A
board is kept only with a shown choice-of-one field to go by (`by`); with
that field gone it is a table until Put back, and the file is left alone.
The field's cell rides in each row without becoming a column, and which
row goes under which option is the window's (`groupRows`), with the rows
that hold no option under a last column so the board counts what the view
counts. And a card on a board is not dragged to another column: that
writes a row, and a person's write of a row is its form. Driven in the
bundle in a plain browser at the four widths, on a made-up app; not in the
Electron window, not by touch, and not on an app with a worked-out column.

**An app's folder is the truth; the cross-app index is derived.**
`index.db` holds row titles for finding a name in a message, is written on
each save, and is rebuilt from the app files whenever its stamp is out of
step (a folder copied in, edited by hand or removed). Never read a row's
content from it, and never put app rows in `memory.db`: they are the
person's data, like notes, and travel with the folder. Deleting an app is for good, and it is the one place rows are deleted: a
person's press on a dialog that says what goes (its records, counted; the
automation it owns; changes not applied), with the keyboard on Keep. It was
a move to `.removed/` with a Put back, and the owner deleted an app that
kept nothing, read "removed just now, its records kept", and found its
automation still under Automations. The route still moves the folder out
first (one rename, so a refusal leaves everything as it was), then deletes
it, then deletes the automation: in another order an automation could be
gone from an app that stayed. `.removed/` and Put back serve only what was
kept before this, each with its own delete. No tool, turn, automation or
schedule deletes an app.

**A person edits a design; the harness writes the app from it.** An app
made in the window (Apps → New app) is a design (`src/apps/design.ts`):
what it keeps, each thing's fields with a kind from a closed list of
thirteen, which views are ticked, and how the person would ask for it.
The page is one of two ways at a time, picked by a switch: described (the
box alone until a draft holds something, then a summary and the form) or
by hand (the form alone). Both stay mounted and one is hidden, because
the described half is what hears a draft still being written.
The harness writes everything a model reads or the loader checks:
`normalizeDesign` gives the ids, and `compileDesign` writes what a row is
called by, each view whole from one of six templates (its columns, its
order, the formula that keeps a row), the words, the guide and the front
matter of `SKILL.md`. No formula, id or line of the guide comes from a
model or is typed by a person, and the guide shows no call (the Reminders
guide, below). `normalizeDesign` never refuses, because the editor saves
mid-word and a save cannot be a refusal: it makes what arrived whole and
says in notes what it changed. `checkManifest` (`check.ts`) is what
refuses, and it gives every reason at once, where the loader stops at its
first. Three things not to undo. In a draft an id
follows its label on every save: fixed at the first one it would be `fol`
for "Follow up on", for as long as the keeper is shown it. The text rules
guard formats the harness reads back: a form's account is `- <label>:
<value>` with options joined by ", " and a change written `<old> → <new>`,
so a field's name holds no colon and an option no ", " and no " → " (a
change to an option called "Won → Lost" read back as a change to "Lost").
And a view is on from the start only where the fields leave no doubt:
"due" never is, because one date and one tick gave a plant with "Last
watered" and "Needs repotting" a view the keeper would have answered from.

**Nothing is an app until Add, and no tool makes one.** A draft is one
file, `<appsDir>/.drafts/<id>/draft.json`, written whole or not at all; a
save names its revision, and an old one is answered with the newest. Add
(`addDraft` in `drafts.ts`) compiles and checks again against the apps as
they are now, writes the app inside the draft's own folder, moves it in
with one rename, and reads it back as the loader would; refused, it is
renamed back and the draft is as it was. No half of an app is ever where
the loader looks. Something already at the app's place is never stepped
round and never written over: it is somebody's, broken or not, and it is
looked for with `lstat`, because a dangling link is nothing to
`existsSync` and then fails the rename in the system's own words. Whatever
names a draft or a removed app is held to its pattern before a path is
built on it. Put back is the same one rename, checked the same way, with
every open data file closed first, and it never adds a shared app unasked.
Each of these is a person's press on an authed route. No tool, turn,
automation or schedule makes, saves, adds or puts back an app, and "build
me a todo app" in a conversation is the coder's as often as it is this:
asking which is a slice of its own (DECISIONS.md).

**A model returns an outline, and the harness mends it per field, never
per reply.** "Describe it" (`src/apps/author.ts`) asks for what the app
keeps and nothing else: a name, the things, and each thing's fields with a
kind from the closed list. A cloud model may also add views from the six
templates; Enio's model is never asked for any. The icon is asked of
neither: a draft with none gets one looked up from the names of its things
(`iconFor` in `icons.ts`, a closed table), and one a person picked is
kept. Both are also asked for one sentence a person might say to the app,
which becomes its routing example unless the person typed their own: it
is mended like a field (quotation marks out, then made one line), and
with none that can be kept the harness writes "Add a new <thing>". So a
drafted app can be added as it comes, and its line in the router's prompt
may be a model's; the editor shows it for that reason. The rest is compiled
as it is for a design made by hand, so the worst a bad answer can do is
name a field badly, which is seen in the editor before anything exists.
One bad part is mended or dropped and said in a note, and the rest is
kept. Every string a model wrote is made one line, defanged and cut before
it is kept, and defanged again after a character is taken out of it: with
its double quote removed, `<|im_"start|>` is a control token. A kind
nobody knows is text, and so is a word that could mean two ("time"); a
placeholder of the prompt's own shape is kept as nothing; over a cap the
first are kept and the rest named. What a model may say a thing is called
by is narrower than what a person may pick: one of its fields that is a
name, and otherwise the thing is entries. A row told again under a title
already there is a change to that row, so a gym log a model called by its
Date kept one workout a day. Wrong toward entries costs a name the person
picks; wrong the other way costs rows. Enio's answer may be mended
(`repairJson`) and kept as far as it closed; a cloud answer that does not
parse, or was cut off, is a failed draft. The second way of asking is a
new question from the start, never the first reply with a correction, and
no prompt holds a filled-in app. Neither author has been run on a real
model: `scripts/build-bench.mjs` is written and unrun, `TYPE_SYNONYMS` is
a guess at what the model writes, and there is no number for either. Run
the bench and read the drafts it prints, not its count, before changing
`OUTLINE_SYSTEM`, `THINGS_SYSTEM`, `FIELDS_SYSTEM` or the synonyms.

**No cloud model stands behind Enio's own; a cloud draft is a send the
person picked and read.** (The first half read "Enio's model is never
backed by a cloud model" until a cloud model could answer the conversation,
next entry. It still means what it meant: nothing of Enio's falls back to a
provider. What changed is that a person can put one in front.) Who
writes a draft is whoever answers the conversation: Enio, unless
a person has a cloud model turned on for chat, and then that provider
(`currentAuthor`, `current` on `GET /apps/authors`). There was a "Written
by" menu, on Enio every time; the owner asked, the day cloud chat first
ran, that making and changing an app "just use Enio's current model by
default", and then whether a menu made sense at all. It did not: it was
the model menu again in a second place. The editor has a line that says
who writes and where to change it (`useWriter`, `WrittenBy` in
`AppEditor.jsx`), and nothing to pick. That is all the setting does here:
a saved key alone moves nothing, and every press names its writer. Enio
failing ends on its own sentence, with the draft as it was and nothing
sent; the route takes `by` as it was sent and never picks a writer, so a
request that names nobody is Enio's model whatever is turned on for chat.
Do not make a route read the setting: every caller that names nobody would
be a billed send the day chat is turned on. What a
provider is sent is the text of one function, `cloudText`: fixed
instructions, the description (600 characters at most), and the names of
what the shared apps keep, things and fields. No row, no path, nothing
that says who the person is. The window shows that text before the press,
and the start names it by its mark (`markOf`): a start whose mark is not
the text's sends nothing, and the string that was checked is the string
that is sent. `cloudText` reads the shared apps from their folders on each
call, so "one function, called in both places" was two texts when
Contacts' file changed between the preview and the press. The mark ties
the press to the text and is not a second key: whoever holds the bearer
token can ask for it and start a billed draft, as they can a hand-off, and
`docs/remote-access.md` says so and must keep saying so. An answer for a
draft that moved while it was written is held, and nothing takes its
place: a second start over one is refused until it is used or discarded,
and it goes over things made by hand only when the press says `replace`.
It goes with its draft, with nothing said, when the draft is added or
discarded (`dropRun`), and it does not outlive a restart, which is known
and left. `app-author.test.ts` holds that a send of a file, a draft or a
described change is written in five places only, the hand-off, the author,
`revise-app.ts` (its own entry, below), `automation-author.ts` (an
automation's draft, its own entry) and `learn.ts` (Learn how, its own
entry), that a picture for a face is
asked for in a sixth by a sender of its own (`askForPicture`, one caller,
`avatar-generate.ts`), and that nothing
a tool, a turn, an automation or a schedule can reach leads to any of them: of
everything those reach, the turn loop reaches `cloud.ts` through one file,
`cloud-chat.ts`, which takes from it the one request a chat turn makes. Do
not add another, a fallback, a writer chosen or remembered in the editor,
or a CLI agent as the writer.

**A script a person saves is also kept as an example, and the example
never runs anything.** A saved script is found by its exact words and
replayed, which is the right rule for what runs and left a script
teaching nothing: with "set volume to 30 percent" saved, the same
sentence with 60 began from nothing. The owner's word for it (18 December
2026) was that scripts are taken as "do exactly this every time" and not
as examples that worked. So the two presses that save a script from a
plan that ran (Save on the sheet, Run without asking next time) also keep
the plan as a lesson (`keepFromScript` in `lesson-store.ts`, called by
`routes/plans-routes.ts` and nothing else; a test reads the import).
Seven things not to undo. The script's rule is untouched: the same words
are the script's, by `matchSavedRecipe`, ahead of routing as before; the
lesson answers only what the script does not, which is the sentence with
another number (`numberForm`). Nothing adapted runs without asking: what
the lesson leads to is a plan the model wrote, which always waits. Only a
plan the model wrote for the request (no `source`), for the reason a
greenlight has. Only a request with nothing else said before it in its
conversation, because a lesson is shown with no thread; refused, the
script is saved all the same and the card says why in the agent's
sentence. What is shown is the call the model made, read from the trace,
so a `click` stays a click; the stored steps, each as the script it was,
only when the person changed them. No second lesson where one of the
person's already fits the sentence. And the count says what was seen:
done with no example (1 of 1 without), not yet asked with it shown (0 of
0 with), under the verdict `helps` because that is what shows a lesson
(a plan a cloud model wrote is 0 of 0 both ways: nothing was seen of
Enio's own model);
`script` on the row is how the window words it. Keeping the example can
never cost the save: anything wrong is "not kept". Deleting the script
leaves the lesson, which is turned off under Train my model. Run through
the real plan routes with shell steps and a seeded trace. Not run on a
model: whether the 4B, shown its own earlier plan, writes the next number
right more often than with nothing (the shipped lessons were 15 of 16; a
lesson with several steps has not been tried at all). Not seen: the line
under the card in any window.

**Learn how is one press under a reply that did nothing, and what is
saved is the plan that ran.** The owner sent "set volume to 45 percent",
the lesson for "Set the volume to … percent" did not fit by one word, the
4B said no tool was available, and what they expected next was not a
dialog elsewhere: the reply itself should lead to learning it. So at the
foot of a conversation whose one request came to nothing (the operator
called no tool for a request to act, or its plan failed when it ran), a
card offers to ask a cloud model how (`LearnCard.jsx`, `src/learn.ts`,
`src/learn-store.ts`). The answer is one call to `propose_plan`, kept as
an example, never run, and shown on the card as it came, each step with
its text. Trying it is a second press: the request is asked again of
Enio's own model with that example shown as the call it was, the plan it
proposes goes to the approval card like any plan, with the answer still
shown beside it and a line that says whether the plan's steps are the
answer's, and once that has run the card offers to save it as a lesson
for that sentence. (The first build tried the answer the moment it
arrived and showed it nowhere. On the owner's first real press Gemini
answered `osascript -e 'set volume output volume 45'`, the 4B wrote an
AppleScript of its own that does not compile, and nothing on screen said
the two differed.) Ten things not to undo. It is a
press and not a fallback: the owner was asked, automatic or one press, and
said one press; the rule that a send is never something a failure starts
stands. (A week later the owner asked for the automatic one as a
setting, off until turned on, for this one question only: "Stuck is what
the harness can tell", below. With the setting off, which is how an
install starts, this sentence is as it was.) What leaves is the text of one function (`learnText`): fixed
instructions, the kind of computer (system, version, architecture), the
plan tool's definition, and the request, one line of 300 characters; asked
again, also the answer given before (the provider's own words back, or it
gives them again), after a plan failed the steps that failed and the
first line of what the failure said, which can hold a path, and one line
the person typed on the card for it (300 characters, made one line): more
context, another way, an option of their own. The card says so in a
line before the press. No mark, for the reason a described change has
none: the request is the turn's own, read from the trace by the agent, and
the press carries only which conversation and which provider. The provider
is named by the press (`by`); the file never reads who answers chat. Once,
one at a time, no second asking, and a reply that is not one JSON call to
the plan tool, held to the tool's schema and a lesson's size, is a failed
ask and is not mended. Nothing of the answer runs by itself: Enio's own
model writes the plan, and a plan a model has just composed always goes to
the approval sheet. When that plan is not the answer's, one press puts the
answer's steps on the waiting plan's card (**Put these steps on the
plan**), the way steps changed in the editor come back to it: the card
holds them, nothing is stored or run until the person runs it from the
sheet, and the plan is then marked as changed. Only for an answer whose
every step is a plain script (`asPlan`): a click or a reminder is compiled
by the plan tool, and nothing here writes script text. Which answer is
untried is told by turn and not by clock (`after_turn`). A plan that was
discarded leaves no outcome turn, so that is read off the plan: the card
says nothing ran and keeps the answer, to ask about again or try once
more. The retry is told to the turn loop by the chat route and by nothing
else (`learnedFor`, one caller): the window names the turn, and it counts
only for that turn's own conversation and request, word for word, with the
thread cut to nothing, because its own "I cannot" is the one thing the
model must not be shown again (`asksAgain`). Never on a cloud turn. Only
for the first request of a conversation, where the request alone says what
was meant, and only for the operator, where an example in call form was
measured (15 of 16) and the call's result is a sentence the harness
holds; another agent's call has a result nobody has. Every state the card
draws is the agent's, read off the trace on each look: a retry is the turn
whose recorded `lesson_shown` is `learn-<turn>`, and whether its plan ran
is the harness's own outcome turn. What is saved is what ran: a plan the
person changed before approving is marked (`edited` on `plans`, set where
the steps are written back) and the lesson takes the stored steps, each as
the script it was; this holds for a lesson read off a cloud turn too,
which until now took what the model wrote. And a learned lesson is kept at
once with `helps` recorded as 0 of 1 without and 1 of 1 with, on its own
request: that says the example can be followed and nothing about another
request of its kind, which is why it has no variations (`keepLearned`).
It is shown for its own sentence, and for one thing more: when the
request holds exactly one number and that number went into the steps, the
same sentence with another number in its place (`numberForm` in
`lessons.ts`; "set volume to 45 percent" is also "set volume to 60%").
The owner asked for it the day they saved their first one: the number is
a variable of the solution. Only a number, because it is the one value
that can be pointed to without a second request; "set" and "volume" went
into that step as well. (A text the request quotes is offered for a
check and shows the lesson for nothing until one ran: "A lesson is made
reusable by a check", below.) It was not tried with another number, the Save
card says so, the plan still waits for approval, and a call that carries
the lesson's number does not run (`copiedFromLesson`). No range is kept:
"1 to 100" is nowhere, and 250 fits the form. A lesson is corrected the way it was made: shown one of their
own, a person who changes the plan before approving is offered the lesson
with the steps that ran (`replaceCalls`), and only for steps they changed,
never because the model wrote another plan. No tool, turn, automation or
schedule reaches `learn.ts`; `learn.test.ts` walks for it, and holds what
is sent, the refusals and the key taken out of a failure. Whoever holds
the bearer token can start one, billed; `docs/remote-access.md` says so.
Driven in the bundle in a plain browser against a scratch agent and a
stand-in model, at desktop width, 375 wide and 460 tall: the card, the
retry, a step changed on the sheet, Run, Save, the lesson shown in a new
chat, a step changed again there and Update lesson; then the answer shown
beside a waiting plan, Ask again with a line typed (answered by a stand-in
loaded in front of the scratch agent, so the press never left the
machine), Try it on my own model, Put these steps on the plan, Run, and
the Save card holding the answer's steps. Seen once for real, by the
owner: Gemini's answer to `learnText` was a correct one-step plan, and the
4B shown it did not follow it. That is one turn. Not seen: a plan that
fails and is asked about again outside a test, a provider's answer to a
person's line, and any of the second build in the Electron window. Not
measured: how often the 4B follows a cloud model's example; the lessons
that ship were followed 15 times in 16. Not
built: the same for any agent but the operator, for a request in the
middle of a conversation, and from the terminal.

**A lesson is made reusable by a check, and a cloud model only proposes
what to check on.** The owner asked how a new lesson is made, with the
solution called out as reusable: "open textedit write "hello" and make it
plain text" should become "write <any text>". A lesson already had a way
to say which words are its value (a second request of its kind, compared
word for word, `formsOf`), and a learned lesson had none but a number. So
three things were added on 18 December 2026. A cloud model asked how
(`learnText`) is also asked for two more requests of the same kind in
`similar`, the request word for word with only its value changed. The
harness writes two itself where the request quotes one text its steps
used (`quotedVariations`, beside `numberVariations`), since the person put
the marks round the value. And a check can widen a lesson
(`keepWidened`, `startWiden`, `POST /lessons/:id/widen`, `enio lessons
widen ID`): the requests are kept with the lesson only when the check
found that it helps on them. Nine things not to undo. Offered is not
kept: what a cloud model gave rides with the answer (`similar` on
`lesson_examples`) and with the saved lesson (`proposed` on `lessons`),
and nothing that looks a lesson up for a request reads either; a test
reads `lessonFor` for it. The model's list is held by the harness
(`heldSimilar`): a string, one line, defanged, the lesson's own sentence
with one stretch changed, that stretch one the lesson's steps used, at
most eight words, two kept; anything worded another way is dropped with
nothing said, because it has no value anybody can point to. Missing or
malformed, the answer stands without it: the plan is the paid part. Held
again to the lesson as kept, since the steps that ran are not always the
answer's. A quoted text shows a lesson for nothing by itself, where a
number does: it is only what a check is offered on. The check is the real
one, on Enio's own model, never on the lesson's own request. A lesson
that is shown today is never worse off for the press: giving a lesson
requests by `setVariations` forgets what was found, so a lesson that
worked for its sentence would stop being shown until a check and for good
after one that found no help; `keepWidened` writes only on `helps`, and
on `known` or `no_help` the row is as it was, byte for byte. One rule,
called by the window's job and the terminal. A press starts it: the card
that saved a lesson (**Make it reusable…**) opens Train my model on that
lesson with the requests in the box, and **Check on these** is the press;
no tool, turn, automation or schedule widens a lesson, and
`lesson-widen.test.ts` walks the sources. Nothing more leaves than
before: the one text has one more instruction and the same request. What
the form then fits is `fitsLesson`'s as it always was (a value up to the
longest seen and two words more, no "and" in it, nothing asked after it),
so one lesson has one slot: "write hello" and "write hello and make it
plain text" are two lessons, and a text editor is not TextEdit. Run on a
scratch agent with a stand-in model and a stand-in provider, in the
bundle in a plain browser at 1280 and 375 wide: asked how, the two
requests shown with the answer (a third, worded another way, dropped),
tried, run, saved, Make it reusable, Check on these (0 of 2 without, 2 of
2 with), the sentence then sent with a third text and proposed as a plan.
Not seen: a real provider's `similar` (whether one keeps to "word for
word" is unknown), the check on the real 4B for a lesson of several steps
or of `menu` and `type_text` steps, the Electron window. Not built: two
slots in one sentence, a slot that is optional ("if asked, make it plain
text"), the requests asked of a cloud model for a lesson saved with no
ask (do it this once, a saved script), where only a number or a quoted
text is offered and anything else is typed.

**Stuck is what the harness can tell, and only asking how may happen
without a press.** The owner asked for Enio to ask for help when it does
not know something, where it made things up. Learn how (above) already
answered two failures: nothing proposed, and a plan that failed. Three
things were added on 18 December 2026, the owner's "Build 1 to 3". A plan
the harness can tell is wrong says so before it runs (`src/plan-check.ts`,
`doubts` on `plans`, the plan's card), and Learn how offers its card
beside it (`why: "guess"`). The card has a smaller button, **Have … do it
this once**, which is the arrow under a reply, and what that turn's plan
ran can be kept as a lesson (`via: "cloud"`). And a setting, off on a new
install, asks how with no press (`askWhenStuck` in `cloud.ts`, `POST
/cloud/stuck`, Connections, AI Models, Cloud). Twelve things not to undo.
A doubt is a fact and never the model's opinion of its answer: a step
that does not compile or parse, a command `command -v` does not find, an
app macOS has none of, a button or menu item named in a turn that read no
`window_controls` or `menu_items` holding it. Nothing of a plan is run to
find one out: `osacompile`, `bash -n` and `ast.parse` read, the app is
asked for by name and not opened, and a command's name is an argument and
never text bash reads; a check that cannot run is no doubt. The checks are
narrow on purpose (the first word and the first after `;`, `|`, `&&`,
`||`, outside quotes; nothing after `do` or `then`, in a here-document, or
that the script defines), because a wrong doubt is a card that cries wolf
under every plan. Which names were read is the turn loop's, written over
whatever the call carried (`unread`, beside `opensAsked`). A doubted plan
is proposed all the same and can be run: the person may know better. The
doubts are of the steps as proposed and go when the steps are changed
(`replacePlanSteps`). Beside a doubted plan the answer's steps can be put
on that plan at once (`canPlace`), by the press that already did that.
"Do it this once" adds no sender and no route: the card sends the request
again as the person's message with the provider named on it
(`cloudOnNextSend`), who can answer a turn is what the window already
reads from `GET /cloud`, and `learn.ts` names no provider for a turn
(`cloud-chat.test.ts` still holds `turnProvider` to two files). A lesson
from a cloud turn is offered only where Enio's own model was asked that
request first in the same conversation, and only once the plan ran; one
answered by a cloud model from its first message is Train my model's,
with its check. A lesson nobody saw Enio's own model follow says so: kept
as 0 of 1 without and 0 of 0 with (`keepLearned(…, followed)`), which the
window words as "has not yet been asked with them shown"; so is one from
steps a person put on a plan by hand (`via: "placed"`). The setting starts
one thing, `learnText` for the request with no line of the person's, to
the provider the setting names and never the caller's, once for a request
(`asked` in `learn.ts`, marked before the send, so a failed ask is not
made again by itself), only before anybody was asked, and only for a reply
given since the process started (`BOOTED`), so a conversation opened again
or a restart sends nothing. It never picks "do it": that sends a
conversation because something failed, which the cloud-chat entry refuses.
The window asks when the agent's state says it may (`auto`) and the agent
decides again when the ask arrives; the turn loop has no way to it, and
`learn-stuck.test.ts` holds who names the setting (`cloud.ts`, `learn.ts`,
its route). An answer asked for this way is kept as such (`unpressed` on
`lesson_examples`) and the card says so every time it is drawn. Taking the
key away turns the setting off, and the key coming back does not turn it
on. Whoever holds the bearer token can turn it on; `docs/remote-access.md`
says so. Driven in the bundle in a plain browser against a scratch agent,
a stand-in model and a stand-in provider loaded in front of the agent, at
1280 wide and once at 375: all three paths, each to a saved lesson or an
answer shown, and a reload that sent nothing. Not seen: a real provider,
the Electron window, Linux, and Enio's own model, so how often the 4B's
plans raise a doubt, and how often wrongly, is not known. Read the doubts
on real plans before widening a check or adding one. Not built: an
automation offered after a run that worked (the fourth item, left for
later), a doubt for a Python step's missing module, and any of this for an
agent but the operator.

**A run of any kind that failed offers a cloud model, and a draft that
cannot run is not offered.** The owner's first try of the entry above was
"open textedit write "hello" and make that document pain text only". It
never reached the operator: "and" made it a candidate for a draft of an
automation, the composer wrote "Use an app" steps for TextEdit (it has no
step for an app on the computer), the card failed at its first step with
"does not say which app it is for", and nothing was offered under that.
Their rule, the same evening: a plan that fails, no matter the type,
gives the option of a larger model. Six things, and what each must not
become. A draft made from "and" that holds a step in one of the person's
apps whose words settle on no app is dropped before it is shown
(`cannotRunAsDrafted` in `pipelines.ts`, asked by `draftFlow`): the
executor's own lookup, made early, so it is a fact and not a reading of
the request, and the message is routed as it always was. Asked for with
"plan:" the draft is shown. Do not turn this into a rule about which
requests are the operator's: "open my calendar and add lunch on Friday"
is the planner's, and the router decides. A sentence a kept lesson is for
is not put to the composer at all (`keptLessonFits` in `agent.ts`, the
lookup `byLesson` makes, under its conditions): the draft ends the turn
before a lesson is looked up, so a lesson saved for a sentence with "and"
in it was never shown. An app opened and nothing else is nothing done
when the request asked for more than the open (`openOnlyName` is null),
for the Learn card's reading only: the turn's own checks are as they
were. A failed run that is the newest thing in a conversation, where the
whole card is not offered, gets a state of its own (`do`, from
`failedRun` in `learn-store.ts`): an automation's run that failed, or a
plan that failed further down a conversation, with the request read from
where the plan or the draft kept it. It offers one thing, the card's
"Have … do it this once", which is the arrow under a reply: no sender, no
route, nobody asked how, because that question is for one request and
one plan on this computer and a real two-agent request answered as a
script would put a send or a search into a plan step. Not after a run
that finished or that the person stopped, not once anything was said
after it, not where the card was set aside for good. And a cloud turn
that follows a failed draft of the same request can be kept as a lesson
(`draftedFirst`): the draft was Enio's own model's try, which is what
that rule asks for. Only when what the cloud model did is the operator's
alone and its plan ran; the lesson then routes that sentence to the
operator ahead of the composer. Run on the owner's model through a
throwaway agent holding a copy of their apps: their sentence went to the
operator, which opened TextEdit and asked what next, and the card's
state was "ask"; "search the web for budget laptops and write up the
three best" was declined by the composer itself (one agent), as before
this change. Not seen: the `do` card in any window, a cloud model doing
a failed automation's request, and whether Gemini's answer for the
TextEdit sentence is usable. Not built: teaching the composer from a
failed automation (a cloud model drafting it again from the card), and a
lesson from anything further down a conversation.

**An automation can be drafted by a cloud model the press names, and a
draft that ran teaches Enio's own composer.** Compose in the Automations
dialog asks Enio's own model, as before. With a cloud model answering the
conversation, the window offers that provider instead, and then Compose is
two presses: the first fetches the text that would be sent and shows it,
the second sends it (`src/automation-author.ts`, `POST
/pipelines/compose/preview` and `/pipelines/compose/cloud`). This is the
app author's rule again, and seven things hold it. What leaves is the text
of one function, `automationText`: fixed instructions, the steps an
automation may hold on this machine (Enio's own sentences from
`ABILITIES`, which does say which abilities are set up), and the request,
one line of 500 characters at most. No saved automation, no example, no
account, no app's name, no row. The press names the text by its mark and
one whose mark is not the text's sends nothing. The provider is named in
the press (`by`) from those that hold a key; the route passes it on and
picks nothing, the file never reads who answers chat, and a press that
names nobody is refused. Once, with no second asking and no fallback to
Enio's own model, and the sentence says so; one draft at a time for the
whole agent, because each is billed. The reply is read by the reader
Enio's own composer uses (`readComposed`: the closed list of abilities,
the wiring rule, `validatePipeline`) and is not mended: a paid answer that
does not parse is a failed draft. Each step's prompt is made one line,
defanged and cut before it is kept, because it will be put to Enio's own
model as an instruction. And nothing is saved, run or scheduled by a
draft: it goes to the canvas. `automation-author.test.ts` walks the
sources: one route imports the file, nothing a tool, a turn, an automation
or a schedule reaches leads to it, and `pipelines.ts`, which all of those
reach, takes nothing from it. Whoever holds the bearer token can start
one; `docs/remote-access.md` says so. The teaching is what was already
there: an automation saved and run once is an example Enio's own composer
is shown (`loadPipelineExamples`), whoever drafted it. Whether that helps
is not measured: `composePipeline` takes its examples as a parameter so
one request can be composed with and without
(`scripts/compose-example-bench.mjs`, written and unrun). Run it on
requests that are not a saved one's own, and read the graphs. Not run
against a real provider: the tests use a stand-in, and the window was
driven as far as the text shown and Cancel. Not built: a described change
to an automation by a cloud model, and a press of Show how that names its
own provider (the owner's to ask for).

**A Summarize step is answered by the model set on it, and a cloud model
there is a send every run makes.** The Prompt step is called Summarize
(its id is still `prompt`, and its description, which the composer reads,
is as it was), and it has a Model setting: Enio's own model, or a provider
that holds a key (`model` on the node, `MODEL_STEP` in `pipelines.ts`,
`src/step-cloud.ts`). The owner asked for Summarize to take over "Ask a
cloud AI" with a property for which model, and, asked whether a run nobody
is at may send, answered "Scheduled runs too". That reverses a rule this
file held, so the send is narrow. Twelve things not to undo. Only a person
sets it: `model` is a field like `account`, read by nothing a model
returns (`readComposed` drops it), stripped from the examples the composer
is shown, and dropped when a described change makes the step another kind.
Only on the Summarize step, asked at the save and again at the run: a step
that acts, reads the web or holds mail is never answered off this
computer. Never in an automation an app owns (`scopeIssue`, and the run
asks again). A saved key sets no step and neither does a cloud model
turned on for chat: `step-cloud.ts` takes the sender and the list of who
holds a key from `cloud.ts` and never the chat setting, and the executor
hands it a provider from one place, `node.model`. What leaves is the text
of one function (`stepText`): fixed instructions, the day, the step's
words, and the text that flowed in. No file, no path, no row, no account,
no memory, no tool. One request, with a deadline, stopped by the run's
Stop. No fallback either way: a provider that fails, was cut off or lost
its key fails the step in a sentence that says Enio's own model was not
asked instead, and a step on Enio's own model is never sent anywhere. The
answer is text from outside: defanged where it arrives, held to the links
the step was given, and read for what the material never held (below). It
is said: the canvas draws "Sends to" on the step, the step's panel says
what every run sends, a schedule included, and a run keeps who answered
(`by` on the step's result, "sent to … (model)" in the run panel). A
cloud step records no turn, so nothing mines it as Enio's own model's
work. And `ask-bigger-model` is off the editor's list (`paletteHidden`)
and nothing else: it is still a conversation tile, a saved automation that
holds one runs, and the composer is still offered it, which is known and
left. `app-author.test.ts` lists the send as the sixth place and reads
what it takes from `cloud.ts`, its one caller and its one argument;
`step-cloud.test.ts` holds the rest against a stand-in provider. Whoever
holds the bearer token can save such a step, and it then sends on every
run; `docs/remote-access.md` says so. Driven in the bundle in a plain
browser against a scratch agent, a stand-in model and a stand-in provider
loaded in front of the agent, at 1280 wide: the Model menu, "Sends to
Claude API" on the node, a run whose second step said "sent to" and whose
one request held the step's words and the first step's reply, a made-up
link left out of the answer, and the automation saved with the setting
kept. Not seen: a real provider, a scheduled run that sends (held by the
executor's tests only, which do not tell a schedule from a press), the
Electron window, the editor's own window. Not built: a local model other
than the one in use as a choice, files sent with the text, and the
composer told not to draft an "Ask a cloud AI" step.

**A Summarize step transforms, and what it states that it was not given
is named under its reply.** The owner's rule for the step: it should get
what was given and show it another way, or combine inputs, and make up
nothing. On the 4B nothing holds that but checks, so a Summarize step that
was handed something has its reply read for names, dates, times, numbers,
addresses of mail and phone numbers that are in nothing it was given
(`notInMaterial` in `grounding.ts`), and those are listed in a line under
the reply (`notGivenLine`), which flows on with it. For either model: a
cloud answer is read against the step's words and what flowed in, not the
instructions it was sent with. Six things not to undo. Named, never cut: a
link is copied or wrong, so it is taken out, but each check here can be
wrong about a transformation (a total added up, a date worked out, a name
spelt another way), and a sentence cut wrongly costs the answer. Each is
compared the way it can be rewritten without changing: a date by month and
day however written, with its year when it gives one; a number by value,
with or without separators or a currency sign; a phone number by digits.
Today's date and year are given. A count up to ten and the number a list
item opens with are not read. Names go through `namesWithoutEvidence` as
it was measured, a line at a time, with the words a summary is laid out
with (`LAYOUT_WORDS`) handed to it as known, so "Key Takeaways" is no
name. Not a first step: with nothing flowing in it was asked to write.
And only the Summarize step: another step's reply is about work its tools
did. What it does not do is most of what the owner saw. Run over their
recorded reply it names nothing: "regularly has Ragdoll kittens", about a
page that said none were available, is made of ordinary words, and a test
holds that sentence so nobody reads the check as catching it. A small
number is also passed by any material that holds the same digits
anywhere. Not measured on any model: there is one recorded Summarize turn
on this install, so how often the list is wrong on real summaries is not
known. Read it on real runs before making it cut anything.

**A cloud model answers the conversation only while a person has it turned
on, and every gate holds under it.** The owner's ask: use Enio with a
frontier model, shown everything Enio can do, deciding what to reply and
which of Enio's tools to call. It is one setting (`chat` in `cloud.json`,
`setCloudChat`, `POST /cloud/chat`), in the model menu at the foot of the
window: off on a fresh install, on by one press, on until it is turned off.
Saving a key does not turn it on; taking the key away turns it off, and the
key coming back does not turn it on again. While it is on, a message a
person sends to a conversation (the chat route, the terminal's chat) is a
turn answered by that provider's model, and Enio's own model is not asked
at all on that turn: no router, no composer, no fold, no note writer. It is
one agent holding every tool the registry holds, told what Enio is made of
from the tables the parts live in (`cloudRole` in `agent.ts`: the agents
and what each is for, the apps, the accounts, and how acting works here).
The tools still run on this machine. Seven things not to undo.

The turn loop is told; it does not look. A turn is a cloud turn when its
caller named a provider (`TurnOverrides.cloud`), and two callers do, where a
person's message arrives. A step of an automation, a scheduled run and the
heartbeat never do, and the loop reads what it was handed in one line that
leaves those out whatever they carry. (A Summarize step set to a provider
is no turn: the executor makes one request with no tools, and the loop is
not entered.) `cloud-chat.test.ts` walks the
sources for both. Do not let `runTurn` read the setting itself: every caller
would then be a cloud turn the day the switch is on, schedules included.

One turn can be a cloud turn with the setting off: the arrow under a reply
("Ask Gemini API"). The owner pressed the hand-off there, got a file Enio's
own model had written about the task, and said what it should have been:
ask the cloud model that is set up, with the conversation, and have it
reply and act. So the chat route takes a provider named in the body of a
message (`by`), has `turnProvider` in `cloud.ts` say whether it holds a key
and can answer a turn, and hands it to that turn and no other. The window
sends the request before that reply again, word for word, as the person's
message, with the name on it once (`cloudOnNextSend`). Four things not to
undo. It is still a caller naming a provider on a message somebody sent:
the setting is not read for it and not turned on by it, the terminal has
no such press, and a test holds that the name reaches a turn in that one
line. A name that cannot answer is refused before anybody is asked, never
answered by Enio's own model instead. The menu item is the send, so it
names the provider and the model and says the conversation and what the
tools read leave for that one reply. And writing the task up as a file is
still in the menu under it: that is the way for an AI with no key here,
and the only one where nothing leaves until a person has read it. The
menu lists every provider that holds a key and can answer a turn, read
from `GET /cloud` and again when a key changes, and under them a line that
opens Connections, AI Models, on Cloud ("Add another cloud model…", or "Set up a
cloud model…" with none): the owner asked to be shown what is set up and
given the way to more. That line opens a panel and sends nothing. Seen in
the real window as far as the menu and the panel it opens; the press on a
provider was not made, and no turn has been answered this way outside the
tests of the cloud turn itself.

The same menu offers an AI the person has installed (Claude Code), and
that one is not a cloud turn. A CLI agent holds no key here and cannot be
handed Enio's tools, so it is sent a file and answers with one: the
hand-off, with the file written by the harness (`src/handoff-chat.ts`:
fixed instructions, the kind of computer, the request, what Enio replied,
the conversation before it, as stored) and not composed by Enio's own
model, which is what the owner's first press of the old arrow got. One
route writes it and starts the run (`POST /handoffs/from-conversation`),
for an installed CLI only: a provider with a key answers in the
conversation instead. Four things not to undo. It is one press, where a
hand-off is a file read and then sent: the menu line says what leaves and
to whom, as the line for a cloud model does. The file module sends nothing
and asks no model, and a test reads its imports. The answer is drawn under
the thread from the answer file and is not put into the conversation
(`AskedLocal.jsx`): the thread is what Enio's own model reads next, and
another AI's text there would be read as Enio's own reply. So the card is
the window's and is gone when the conversation is opened again; the file
and its answer are in Assets. And the old hand-off's own request and the
prompt written for it are left out of the file and are never the request
(`PACKAGING`). Driven in the bundle in a plain browser against a scratch
agent with a stand-in model and a stand-in `claude` on its PATH: the menu,
the press, the file, the run, the answer drawn. Not run against the real
Claude Code, and what it answers to this file has not been seen.

Every gate is the one Enio's own model is held to, because every call goes
through `runToolCalls` and so through `executeCall`: a message is written
to the outbox and the turn ends there, a row is a form a person saves, a
plan waits for approval, an app nobody asked for is not opened, a send
steered by what was read is refused, an event for the wrong day is refused,
a tool that was withheld or switched off is not there to call, and what a
tool returns is defanged before it goes back. A reply the harness wrote
(`final`) still ends the turn, so this model gets no round in which to say
a message was sent either. No tool was added for it and none may be: a
frontier model that reads a hostile page is steered less often than the 4B,
not never.

What is left out is what was written to hold up a small model: the seeded
searches, the held reply, every withdrawal and second asking, the floor
replies, the grounding notice. Each was measured on the 4B and would be
noise, or wrong, under this one. Do not move a check from that list onto a
cloud turn without measuring it there, and do not read their absence as the
gates being off: the two are different lists, and the second is the one
above.

No fallback, either way. A provider that fails, refuses or is cut off ends
the turn on the harness's own sentence, which says Enio's own model was not
asked instead; and Enio's own model failing never reaches for a provider. A
conversation that quietly came back to the machine is the same switch
thrown the other way.

It is said on every reply. The harness states who answered (`onCloud`, an
`answered_by` step kept with the turn, a filled badge with the model's name
in the window, a line in the terminal), so a conversation opened again
still says what left the machine; and the model is told which model it is,
not that the local one is answering.

An app's rows are reached only in an app the harness picked, by the lookup
a turn in an app has always used and only its sure cases: the person is in
the app, or the message names it or says its words. With none, the four
record tools are not in the request. "The only app there is" settles a
request the router already called an app's; here there is no router, and
with one app added every message would have been its.

And the wire is append-only (`cloud-chat.ts`). Within a turn the system
text, the tool list and every earlier message are sent again byte for byte,
with the model's own blocks returned as they came, thinking and signatures
included: Anthropic's API checks that nothing before them changed, and
Google keeps what it needs on the call itself. So the minute is stamped on
the newest message once, before the first round, and nothing withholds a
tool mid-turn. Each provider's form is read from its own reference, as a
row of `API_TARGETS` says it must be (`turns`): Claude and OpenAI streamed,
Google asked for a whole answer because its page shows tools only that way,
Grok not offered because its page does not name the events. `openChat` is
the one keyed request, and what a failed one says has the key taken out
before it is cut.

What a provider is sent is the conversation as text, the system text (what
Enio is, what memory holds for this turn, the open project's notes), the
tools' definitions, and every tool result of the turn, a file read or an
inbox search included, up to 60,000 characters each. That is the point of
the mode and it is the cost: say so wherever the switch is described.
Whoever holds the bearer token can turn it on; `docs/remote-access.md` says
so and must keep saying so. Known and left: an automation started from a
cloud conversation (`run_pipeline`) runs its steps on Enio's own model;
memory extraction after the turn is Enio's own model; a thread past 400,000
characters is sent from its newest end with a notice; a turn takes 24
rounds at most; an image reaches the provider as the text Enio read off
it. Nothing here has been run against a real provider: every test uses a
stand-in, the request bodies are written from the providers' references,
and for Google what goes back with a call is echoed on the reasoning that
it is what the page describes, with no page showing the shape.

**A change to an app with rows is shown before it is made, and its rows
are never rewritten.** Change opens a working copy of the app in the same
editor. The review (`previewChange` in `change.ts`) sets the app as it is
beside the copy as compiled, counts the rows each difference touches, and
writes every sentence; Approve names the revision and the digest of what
was shown, and a press after anything moved does nothing and answers with
the review again. A difference no row of the review accounts for refuses
the whole change. The comparison of the two compiled manifests is the
guard; the controls the editor switches off and the notes a save leaves
are courtesy. What stays as it is once an app has rows: its name, what its
things are called and called by, the order and the kind of the fields it
has, its things, and for now its icon, description, words and example.
Removing a field takes it out of the definition and out of nothing else.
The values stay in the rows under the field's id and are handed out
nowhere: `getRow`, `listRows` and `updateRow` hand the stored row whole,
and `currentValues` cuts the copy that leaves, for a table, a search, the
keeper's reading or a form. A reader that left the old values out would
have the first edit of a row write it back without them. Put back returns
the field with the id, the kind and the values it had. An id that ever
held a value is never given to something new (`everHeld`: the app, every
kept version, the keys the rows hold), so a new Pages after Pages was
removed is `pages_2` and does not show the old numbers as its own. Values
a person's form posts are taken by field id only; the label is a way in
for the model's calls. Do not fix every id at the first save instead, do
not bar only the ids rows hold today, and do not build the review from the
edits that were asked for: an edit says what was meant, the comparison
says what would happen.

**Every Approve keeps the app as it was, and Undo is an ordinary change.**
The app's three files (`app.json`, `SKILL.md`, `design.json`) go to
`<app>/.versions/<n>/` before anything is touched, `app.json` is written
last, and the result is read back as loaded; when it does not come back as
the new version the three are written back. A press cut off between its
files is put right by `mendInterrupted`, which runs before any route reads
a working copy. Kept versions are never pruned and never written over:
they are where Put back reads a field's definition, what says which ids
were ever in use, and where the labels a field used to have come from.
Undo last change is a working copy of the newest kept version, the same
review, and an Approve that writes a new version, so Undo twice is redo
and there is no second engine. Whether an app can be changed at all is
`cannotChange` (`versions.ts`): its `design.json` must compile to the
`app.json` beside it, which makes that check a promise never to change
what the compiler writes for an app already made. `app-versions.test.ts`
holds a fixture of literal bytes for it; do not update the fixture, give
made apps a way across first. The `made` stamp only chooses the sentence
(an earlier Enio, or a hand edit) and never opens the gate. An app that
came with Enio cannot be changed yet: there is no way from a manifest back
to a design. A failure says what it means for the app in fixed words; what
the system said, and its path, go to the log.

**A change described in words is a list of edits on the working copy, and
only a person's press reaches it.** "Describe the change"
(`src/apps/revise-app.ts`) is the rule for an automation again: the model
returns edits (add a field or a thing, rename a field, make it needed or
not, remove it, add or rename an option) that name their parts by handles
from a list made for the call, and `applyOps` applies all of them or none.
What comes of it is saved to the working copy and nowhere else, and goes
through the same review and the same Approve as a change made by hand.
What cannot be had by describing it (another kind for a field, another
name for a thing, the views, an option taken out) is answered by a closed
grammar before any model is asked (`cannotAsk`), which reads only what it
is sure of: a miss costs nothing, because the request goes to the model as
before. It is written by whoever the press named: Enio's own model, or a
provider in `by`, and the window names whoever answers the
conversation, as it does for a new app. (It was Enio's model only until
the owner asked for both to follow the current model.) A provider is sent
one text, once (`changeText`): the fixed instructions, the handles of what
the app keeps, and the request. No row. It has no mark as a draft's text
has, because it reads nothing that can move between the look and the
press: it is the working copy at the revision the press names, and a moved
revision is refused before anything is asked; the window says in a line
what leaves. A provider is not asked a second time (a second billed
request nobody pressed for), and its failing ends on a sentence that says
Enio's own model was not asked instead. Its reply is read, held to the
handles and applied by the code Enio's is. No tool, turn,
automation or schedule reaches `change.ts` or `revise-app.ts`, and tests
that walk the sources hold that, and that this file takes the sender and
the list of who holds a key from `cloud.ts` and never the chat setting.
Whoever holds the bearer token can start one, billed;
`docs/remote-access.md` says so. It has not been run on a real model:
`scripts/change-bench.mjs` is written and unrun, and there is no number
for it. Run it and read every reply before changing `REVISE_SYSTEM` or the
grammar, and add the sentence to `app-revise.test.ts` before widening the
grammar. It reads the author's prompt too: the list of kinds is taken out
of the text of `FIELDS_SYSTEM`, so rewording that is a change here.

**An app that does something owns an automation, and that is all it
is.** "An app that says good morning in a random language every morning"
keeps nothing, and the builder refused it, because an app was a set of
records. What it needs was already there, so nothing new runs anything: a
draft may hold `does` (an instruction and a schedule, `drafts.ts`), and on
Add the route makes one ordinary automation of one step and writes
`automation.json` in the app's folder saying which one is its
(`src/apps/automation.ts`). It is listed under Automations, among the
app automations, and edited there within what an app's automation may hold
(next entry but one). Six things not to undo. What it does is beside the
design and never in it: in `app.json` it would move what the compiler
writes for apps already made. An app with no things is an app (the two
issues that say otherwise are dropped only when the draft does something)
and is never one a turn is in: the keeper, the picker and the record tools
read `appsWithData`, so a greeting app is not a button on "which app is
this for". The schedule is on from Add and Run now has nothing to do with it. Under
Automations a schedule waits for one run that worked; here the person
picked when it runs and pressed Add app on it, which is its own vouching,
as typing `enio automation add` is. It is turned off and on by its own
button on the app's page, with no run needed first, and Run now runs it at
once and changes nothing else: do not make a run turn the schedule on or
stand in front of it again (both were built, and the owner's answer was
that Run now is what it is in any automation editor). A plain instruction
has no tool that is its work, so a refusal is a finished run and can be
what fires every morning; the page shows what each run said. The automation is saved under a name
nobody has (`freeName`): the same name is the same automation, and an app
called Digest must not replace the person's Digest. When it runs on its
schedule the harness tells the person what it said, in a notification
under the app's name written from the last step's reply (`runNotice` in
`apps/owner.ts`, sent from `runTask`): the result used to land only in the
log of runs, and "gives me Good morning every morning" gave it to a page
nobody had open. No model decides to notify and no tool does it; an
automation no app owns tells nobody, as before; Run now tells nobody,
because the page shows it. `owner.ts` is its own file because the
scheduler reads it and may reach only the loader from there. Deleting the app
deletes the automation, its schedule and its runs, after the folder is gone
(`deleteOwned`): the first version left it under Automations, and the
owner's word for that was that it should not outlive the app. And the schedule
a model's draft carries is read off the description by grammar
(`scheduleFrom`), in the only shapes the window's pickers write
(`DOES_CRON`); the model is asked for a name and the instruction, once, and
only after it has twice found nothing to keep and `happens` says the
description is of something that happens. What it writes is made an
instruction for one time by the harness (`oneTime`): the when is taken out
by the words the schedule is read from, and "gives me" becomes "Give me". A draft's `does` is saved by a
write of its own that moves no revision, so the window sends a waiting one
before Add. Not built: changing what
an app does from Change, a cloud model drafting it. The owner ran it once
in the real window ("Things that have bitten before" says what that found);
`DOES_SYSTEM` has no bench, and what a step answers to a mended
instruction has not been seen.

**An app answers as itself and is run by its name; neither makes it a
second agent, and no model talks to it.** The owner's picture is that an
app is an agent: it knows its fields and views, does what the app can do,
runs what the app does, and Enio delegates to it. That is what a turn in an
app already is, and the delegating is the harness's lookup. Do not make it
a conversation between two models. A first model that passes a request on
rewords it, and `said.ts` holds a form to the person's words, not to a
paraphrase; a model that reports back on what the app did is where "I saved
it" comes from; and every hand-off compounds ("One hop only"). Two things
make the picture true from where the person sits. A reply from a turn in an
app is labelled with the app's name where others name an agent (`onApp`,
and an `in_app` step on the trace so a reopened conversation says the same;
it is in `BOOKKEEPING_STEPS`). The route still says `keeper`: the trace and
the router are the maintainer's. And "run Good Morning", typed, runs the
app's automation with no model asked (`runAsk` in `apps/run-ask.ts`,
`runAppAsked` in `agent.ts`): it is the page's Run now said in words, so
nothing has to have run first and the schedule is not touched, where
`run_pipeline` wants one successful run because there a model picked. The
reply is the harness's account with the last step's own words under it
(`ranReply`), never a summary. The grammar is narrow because what follows
is something running: the whole message is the request, the name is as
written, and the verbs are run, trigger and execute, never start, launch or
open, which ask for a computer app. A one-word name, or a name an
automation of the person's own also has, is matched only with "app" said or
from inside the app: an app called Tests must not take "run the tests" from
the coder. `app-run-ask.test.ts` holds the list of what is left to the
model; add the sentence there before widening it. Not built: deleting a row
from chat. Run against a stand-in model only.

**There are two kinds of automation, and an app's stays in its app.** The
owner's line: an app automation acts across the app and any shared data; an
Enio automation acts across everything Enio can do and across every app
that is added. Which kind one is, is who owns it (`automation.json` in an
app's folder, `apps/owner.ts`), and nothing stored on the automation. Both
are made of steps that are in an app, of which **Use an app** (`APP_STEP`
in `abilities.ts`) was the first and the others are the same thing picked
by kind (two entries on): the keeper, rebuilt for the step around one app, so it reaches that app's
things and what the app declares it `uses`, with the access it declared,
which is what a turn in the app reaches. An automation an app owns holds
those steps and a plain instruction and nothing else (`APP_SCOPE` in
`pipelines.ts`), and its step is in that app whatever the step says. One
of Enio's holds any step, and a step of it names its app: set on the step
from a list, as an account is, or with none set looked up from the step's
own words by `pickApp`, failing when that does not settle it. Five things
not to undo. The rule is asked where an automation is saved and again
where it runs, and the run is the one that counts: ownership is a file and
can arrive after the save. A plain instruction in an app's automation is
not handed the generalist's tools that reach past the app
(`OUTSIDE_AN_APP`): with `run_pipeline` left in, the scope had a way round
it in one step. A test holds every tool of the generalist to that list or
to the list of what stays, so a tool added there fails until somebody says
which. What the step may do is read off its own words, as in a turn: asked
something it is handed the tools that look and not the ones that fill in a
form, told something the other way round (`stepTellsApp`; next entry). The
app is never the model's to choose and never the composer's: the composer's schema has no `app`, and a saved automation is
stripped of it before it becomes an example, as it is of its account. And
on Add an app's one step is a step in the app only when the instruction
says one of the app's own nouns (`aboutItsRows`, a lookup): a step in an
app has to look in it to have done its work, and "say good morning" in an
app that also keeps plants must not fail every morning for not reading
them. Run against a stand-in model only: what the keeper answers as a step
has not been seen on the 4B.

**A step that tells an app something writes one row, and the harness is
what saves it.** A run has no card and nobody reading, so for a "Use an
app" step whose words tell the app something the executor presses Save:
the step's turn fills in a form with the same two tools by the same
checks, and `saveStepForm` (`src/apps/step-write.ts`) saves that form or
fails the step with "Nothing was written." and the reason. No tool writes
a row here either, and `app-step.test.ts` walks the sources to hold that
`saveStepForm` is reached from the executor and nowhere else. What stands
in for the person reading the card is that the form is held to words, and
to more than a card is. Six things not to undo. The words are the step's
own instruction and what flowed into the step, never a model's: the turn
is given them as what was said (`step` on the turn's overrides), and a
form that does not carry the step's instruction as its request is refused
whatever it holds, because a form with no request was held to nothing. A
choice has to have been said: on a card "talked" read as a call is seen
and corrected, here nobody sees it, so a choice whose words are in neither
is left out, and when the row needs it the step fails. Nothing is left to
fill in later: a row short of something it needs is not written. One step,
one row: two forms under one step save neither. A question back ("which
Ana?") or a name nobody has is a failed step with the question in it, not
retried and never a guess; a row already there, or one that already says
so, is a finished step in the tool's own sentence (`nothingToWrite`). And
whatever form is still waiting when the step ends is put away, because
nobody will ever open it. The step's reply is the harness's account of the
row (`Added a person to Contacts:` and its fields, or each change as old →
new), which is what a scheduled run's notification then says, and it
carries the handle of the row's own Undo: a run is taken back by a person,
one row at a time, newest first, from the step's last output in the
editor. A step that opens like a reading ("make a list of who is due") is
a question whatever verbs follow (`MAKES_A_READING`). Not built: more than
one row from a step, an Undo on the app's own page. Nobody has run this on a real model: every test scripts the model's
calls, so whether the 4B fills a form in from a step's instruction, and
what it puts in one from text that flowed in, has not been seen. The
putting away at the end of a step is held by no test (the refusals put
their forms away themselves, and those are tested). Measure with a bench
of steps, and read the rows it wrote, before loosening any check here.

**An app step is picked by what it does, and three of them ask no
model.** Under "Your apps" the editor lists seven steps (`abilities.ts`).
**Use an app** (`APP_STEP`) reads off its words whether it was asked or
told, and is the one the composer is shown and the one Add makes. Five are
the same things picked as a kind, so nothing is read off the wording:
**Show a view**, **Find rows**, **Add a row**, **Change a row**, **Delete a
row** (`IN_APP_STEPS` with `APP_STEP`, which is what `APP_SCOPE` holds
beside a plain instruction). **Run an app** (`APP_RUN`) runs what an app
does by itself and is in no app's own automation. Six things not to undo.
The composer is offered `APP_STEP` alone (`composerHidden`): six
near-identical steps are one a classifier picks among at random. Showing a
view asks no model: which view is a menu on the step (`view` on the node,
never the composer's, stripped from examples as `app` is), and what is
handed on is the harness's own writing-out (`viewAccount`), not the text
the keeper is shown, which tells a model what to say. Deleting asks no
model and has no tool: the row is the one whose whole name the step's own
instruction writes out (`deleteNamedRow` in `apps/step-write.ts`), by a
lookup of its own, because the one a message gets keeps a full stop as
part of a word and gives up on a word many rows share. What flowed into
the step names nothing: a page read by the step before must not choose a
row to delete. Two names, a name two rows share, or a row other rows point
at (asked of every app that can see it), and nothing is deleted; it is
taken back by the row's own Undo. An Add step saves a new row and nothing
else (`only` on `saveStepForm`): `add_record` turns a name already there
into a change to that row, which a card shows before it is saved and a run
does not. Run an app is not a run started from a run, which
`inPipelineRun` refuses: the app's own steps are run by the same loop
(`runWhatAppDoes`), under the app as their owner, so each has the reach it
has in the app, and no model hands anything on. It cannot go deeper,
because what an app does may not hold that step, and that is asked again
when it runs. Nothing flows into the app's steps from the automation that
runs them, and the run is not in the app's list of runs. And one step of
the executor is a function (`runNode`) for that reason only: do not give
it a second caller that passes no owner for an app's steps. No tool was
added for any of this and the keeper's four are as they were. Run against
a scripted model only: whether the 4B, handed `add_record` alone under a
step worded as a question, fills the form in, has not been seen.

**A form the change made impossible is put away in the harness's own
words, and an old form is read by the labels its fields used to have.** A
waiting form that holds something the app no longer has is put away after
the change is known to have landed, and only those forms. Its conversation
is told in one line (`putAwayLine` in `tools/records.ts`), never "You
discarded…": the person discarded nothing. `formsAsCalls` closes the form
that line names (read by nearness, it closed whichever form was last), so
the line and its reader are built from the same pieces: change one, change
the other. A form filled in before a field was renamed is still shown to
the keeper as the call it was. Its lines are read by the label a field has
now, then by one it used to have, taken from the kept versions; letting
old forms fall back to text was declined for the reason in "An earlier
form is shown to the keeper as the call it was", above. The keeper is told
a label beside an id only for a field or option that has gone by another
label, so an app never changed reads byte for byte as it did when the
keeper was measured. The keeper on an app after a rename or a put-away
line has not been replayed on the model; `scripts/app-bench.mjs` on such
an app is the measurement, and nobody has made it.

**The Automations editor has a window of its own, and it is the main
window's page again.** The owner asked for it to be a window like the face
builder's, for the room. It is not built like the builder's. That one is a
page the agent serves, walled off because it runs what the main window's
policy does not allow; the editor runs nothing of the kind, so its window
loads the same file with the same preload and `#automations`
(`openAutomations` in `desktop/main.js`, `AutomationsWindow.jsx`), and
draws the one editor component to the edges (`windowed` on
`PipelinesDialog`). A second page would have been a second copy of
everything the editor draws with. Five things not to undo. Only the main
window opens it, one at a time, and it goes when the main window goes.
What crosses is by name and through the main process: the main window
gives it what to open on (a draft from a reply, a plan's steps), and the
editor hands steps back as one of two events in `TO_CHAT`, or tells a
plan's card that a save kept its run, the third (`enio:flow-saved`), which
brings no window forward: the person is still in the editor. A name not on
that list is dropped. Nothing new runs anything: a plan still runs from
its card with its approval. `fromWindow` still means the main window, so a
shell is opened, typed into and read there only, and the second window is
refused. And a changed plan is asked about once on the way out there too:
the window's own close button asks nobody, so the first close is held and
the editor's own line is shown. Served to a plain browser there is no
second window, and the editor is the dialog it was, which is also what
every drive of the bundle in a browser sees. What the editor reads of the
main window's state (who answers chat, which accounts are connected) is
read again when its window is come back to, since no event reaches it.
`automations-window.test.ts` reads the sources for the first four. Driven
in the real dev window over a debugging port: opened from the main window,
drawn to the edges (1360 by 872), a plan's steps sent in and drawn, steps
handed back and heard by the main window, a name off the list dropped, a
terminal refused. Not driven: the held close, a draft from a reply's card,
a run from that window, the packaged app, Linux and Windows.

**A run is read where it was run, and the panel that shows it runs
nothing.** The owner asked whether Run in the Automations editor should
open a test chat window or run into the Enio window. Neither: a run is
not a conversation (nobody answers a step), so the editor's Run is read in
the editor, in a panel under the canvas (`RunPanel.jsx`,
`lib/run-view.js`), and a run reaches the Enio window only when it was
asked for there, by the card under the draft, as before (DECISIONS.md, "A
run is read where it was run"). The panel lists the steps in run order,
each with its agent, how long it took, what it said as it arrives, and
what it made: files, a row with its Undo, a message as the card it is
sent from. Its first line says how the run went, and a menu on it lists
the last ten runs of a saved automation with who started each. Eight
things not to undo. The panel draws what the executor emitted and what it
stored; it starts no step, and the only writes under it are the ones that
were already a person's: the card's Send, Edit and Discard on the outbox
routes, and a row's Undo. No way from a run to `sendDraft` was added
by the panel (a step set to send is its own entry, above). Which
messages a step left waiting is read from the outbox when the step ends
(`waitingFrom` in `pipelines.ts`: still pending, written by that step or
by a step of the app it ran, since it began), never collected as the tool
is called, because a message the model writes twice replaces its first.
Listing them can never fail a step. A run keeps their ids and nothing
else (`messages` on a step's result), and `runsShown` reads each card
afresh, so a run from last week shows the message as it stands, sent or
discarded, and one that is gone is left out. Who started a run is said by
the caller from a closed list (`RUN_STARTERS`: window, conversation,
schedule, terminal; the `started_by` column), because the executor cannot
tell a press from a schedule; a name off the list is stored as nothing and
said as nothing, and it is never worked out afterwards. The list is held
twice, there and in the window's `STARTED_BY`, and `run-view.test.ts`
holds the two together. A step's reply is drawn as plain text and not as
a reply in a conversation is: a link or a To terminal button there has
its handler in the conversation. One thing in it can be pressed, a web
address (`withAddresses`, `StepText`): the owner's run listed five and
none could be opened. What is pressed is the address as written, http or
https only, opened in the person's browser by the helper every other
link out uses; nothing of markdown is read. A step's failure is said once, at the
step: it was also a line over the canvas, which pushed the canvas down.
The summary line is the window's, from fields (`runSummary`); a failure
and the reason a step did not run are the agent's sentences, drawn as
they came. The panel opens by itself for a run in flight and for a run
that left a message waiting, and is one line otherwise: the canvas is
what was opened. And the canvas is fitted again when the panel opens or
shuts, on the next frame; the runs of a saved automation are read before
its canvas is drawn, because the canvas fits once, to the room it has
then. `mail-compose.test.ts` holds the agent's half (the card on the
event, the ids kept, the card read afresh, who started it);
`run-view.test.ts` the window's model. Driven in the bundle in a plain
browser against a scratch agent and a stand-in model, at 1280 wide: a run
watched live, the message card under its step, the message changed and
saved from the card and then discarded, a step that failed, Stop, an
automation opened again with its panel shut and with it open, an earlier
run picked from the menu; the header's wrap at 1000. That pane draws two
frames a second, so the refit was measured with waits of four seconds.
Not seen: the Electron window, the editor's own window, a real model, a
real Send (sending was off), a row's Undo pressed in the panel, a run on
a schedule or from a conversation in the menu (the stored value is held
by a test), and anything under 1000 wide beyond a look: the editor's
three columns leave the panel a strip there, which is the editor's and
was so before. Known and left: a run nobody asked for in a conversation
has a session of its own, which was listed in History under its first
step's words until the owner said a run should make no conversation: it
is marked now (`RUN_SESSION` in `memory/db.ts`, the parent of a run's
session when no conversation is; the sessions of runs made before are
marked at the next open, told by beginning within 50 ms of their run's
row). Its turns are traced as before, and its message's card is under
its step in the run panel, which is the one place in the window to send
it from; a step's reply still
says "In a terminal, `enio outbox` lists it" above the card; a canvas run
and never saved keeps its run only while the editor is open; a run
started somewhere else while the editor is open is not shown until the
automation is opened again; and a scheduled run of an automation no app
owns still tells nobody.

**A run can start at one step, and what the steps before it said is read
from the agent's own record.** The owner asked to run an automation from
the step they were pointing at. A step on the canvas shows a play button
at its corner when it is pointed at, picked or reached with the keyboard
(`StepRun` in `PipelinesDialog.jsx`); pressed, that step and every step
downstream of it run, and the others do not (`startingAt` in
`pipelines.ts`, `from` on `runPipeline`). Eight things not to undo. What
flows in from a step that is not run is its result in an earlier run, and
the agent reads that from `pipeline_runs` by the run's id: the request
carries a step's id and a run's id and no result, because a result holds
the paths of files a step reads. Which run is the one the panel shows, so
"the output shown" is what the steps start from. Refused before anything
runs when a step that feeds one of these has no finished result there, in
a sentence that names the step: a step whose input never arrived writes
from nothing, which is what the run loop skips a step after a failed one
for. A run of a saved automation starts only from a run of its own. Such a
run is part of a run and vouches for nothing: `from_node` is kept on the
row and `hasSuccessfulRun` leaves it out, so it unlocks no schedule, no
`run_pipeline`, no skill and no example for the composer; the steps before
it were not run, and may have been changed since the run their results
came from. The window does the same (no "seen to work" from it, and the
run a save adopts stays the last whole one). The steps it did not run are
in its record, marked `carried`, so the next start can stand on it and the
panel can say "not run again: from an earlier run"; they are not counted
in "2 of 2 steps finished". Only the editor starts one: a run asked for in
a conversation is the plan that was shown, whole, and a schedule,
`run_pipeline` and the terminal pass no step. Every check of a step holds
as in any run, because the steps that run go through the same loop. And
the canvas keeps its lines as `source` and `target` where the automation
says `from` and `to`: the first build handed the canvas's lines to the
rule that reads the other shape, every step read as a first step, and a
test on the rule alone passed. Run on the agent against a scripted model
(a failed whole run, a start at the second step, a start that stands on
that one, the refusals, the vouching), and driven in the bundle in a plain
browser against a scratch agent and a stand-in model that says which
request it is answering, at 1280 wide: the button on a pointed-at step,
the reason when pressed too early, a whole run, a start at the second step
(the model's log showed the first step was not asked again and the second
was handed what the first had said), the panel's two lines, and Save as
skill still offered after it. Not seen: the Electron window, the editor's
own window, a real model, a step that reads files a carried step made, an
automation with two first steps, and the button reached by keyboard. Known
and left: a step that writes a message writes a new one at each start and
the earlier one stays waiting; a step in an app that writes a row writes
another; and an edit to a step before the one started from is not noticed,
so what flows in is what it said before the edit.

**The terminal in the window is the person's, and nothing of the agent's
reaches it.** The panel along the bottom of the desktop window is a login
shell under a pty (xterm.js in the page, node-pty in the main process,
`desktop/terminal.js`). Four things not to undo. The shells live in the
window's main process and are reached over its own bridge, never through
the agent's HTTP endpoint: a bearer token reaches the coder's allowlisted
`run_command`, and a shell on that endpoint would be an unrestricted one
for whoever is on the other end of a tunnel. `terminal.test.ts` walks the
agent's sources for the pty, the bridge and a `/terminal` path, and holds
each IPC handler to the window's own page (`fromWindow`). Nothing here is
a tool: no agent types into a terminal or reads one, and "the model could
read the error from the terminal" is the conversation DECISIONS.md already
had about a terminal for the model. The panel is a sibling of the panel
group and not a panel in it: wrapped in a vertical group, showing a
terminal would have re-keyed what is above it, which is the remount the
app's tabs were written to avoid. And put away is hidden, with the shells
running; a tab's × or `exit` ends one, a page reload or a quit ends all,
because a shell with no tab is a process nobody can reach. What Enio
knows of a terminal is three things, each short of reading it. The window
looks up what runs under each shell and on which ports
(`desktop/terminal-watch.js`: the process table and the listening sockets,
joined by process id), for the tab, the "still running" question and the
address button. One fact of that goes to a turn, to the harness and not
into a prompt: where a program of the person's already listens, sent with
the chat request, held to a shape (`terminalFactsFrom`), kept for that
turn, and used for one refusal: a background command in that same folder
(`alreadyServing` in `tools/shell.ts`). The refusal's wording has not been
replayed on a model. And **Send to Enio** puts the end of a tab's text in
the message box, defanged as the agent defangs untrusted text
(`withoutControlTokens`, held to `sanitize.ts` by a test) and cut to about
forty lines; the person sends it. Do not make any of the three a way for a
model to read the terminal on its own: a screen holds whatever was printed
a minute ago, keys included. The other direction has one way and it is a
person's press, twice: **To terminal** on a shell block of a reply puts
the command at the prompt (`forPrompt` and `toTerminal` in
`lib/terminal.js`), and Return is theirs. The text is the model's, so
three things hold it. It never ends in a line end, and steps are joined
with `&&`. Control characters are taken out, because an escape can end a
paste and what follows it is then typed. And a block of several lines is
put only into a shell that marks a paste (`bracketedPasteMode`); anywhere
else each line would run as it arrived, so it is not put at all. Never
into a tab with a program in it, which would take the text as its input:
a new tab. Do not add a button that also presses Return, and do not let
anything but the click on that block raise `enio:terminal-paste`. node-pty is the
window's one native module: it is loaded on the first press and not at
launch, so a build of it that will not load costs the terminal and nothing
else, and its `spawn-helper` needs its execute bit, which npm's held-back
install scripts leave off (`scripts/pty-helper.mjs`; every shell otherwise
fails with "posix_spawnp failed"). The package carries the build node-pty
ships (`npmRebuild` is off in `desktop/package.json`): it is an N-API
module, so that build loads in any Electron, and the recompile the builder
would otherwise run needs a Python that still has `distutils` and failed
the whole build on one that does not. A second native module, or one that
is not N-API, needs that looked at again. A reply's `cd assets/…` is drawn with
the folder's full path (`lib/store-paths.js`) and stored as the model
wrote it: the thread is what the model reads next, and the relative form
is the one its tools take. Driven in the real dev window over a debugging
port: typing, two tabs, hide and show, the height, exit, a reload, light
and dark. Not checked: the packaged app (the module unpacked from the asar
and signed under the hardened runtime), Linux and Windows, a paste of many
lines, a program that draws the whole screen.

**A photo face is a person's photographs, made in a window that can reach
nothing else, and picked by a press.** Enio has two kinds of face: the 3D
head (a GLB, TalkingHead) and a photo face, a portrait bent live by
landmarks (`desktop/renderer/src/lib/face/`), with other pictures of the
same face lending the parts a portrait has none of (teeth, closed lids).
Which is shown is `kind` in `avatar.json`, set by `POST /avatar/active` and
nothing else; a photo face that cannot be read is the 3D head again
(`activeAvatar`). With no kind there and no 3D head on the machine, what
is worn is the face that comes with Enio (`DEFAULT_FACE`), and nothing is
written to make it so: written, "nobody picked" would be a pick nobody
made, and it would stand in front of a 3D head set up the next day. Never
over an installed 3D head (setting one up was the choosing, before there
was a menu) and never over "glb" in the sidecar, which is a choice even
with no head. The face is still off until a person turns it on. In the
panel a person can zoom a photo face by scrolling over it, and that is
the window's and not the face's (`lib/face-zoom.js`, kept in the window's
storage by face, sent nowhere): do not keep it with the face, which
would be a write to a face that nobody pressed for. Every face opens there a little nearer than it is kept at,
by one number for all of them (`PANEL_DEFAULT_ZOOM`), which is what Reset
zoom goes back to: do not make one face bigger by its own `headSize` to
get that, which made Enio bigger than every face a person made. It is held to two
caps wherever a zoom arrives (`panelZoom` in `engine/pack.js`: the
multiple, and the size of head it makes, since a face is kept at anything
from a tenth of the stage to all of it), a face's own size is always in
its range, and the compact avatar never reads it. `face-zoom.test.ts`
holds the caps. Seen in the real dev window: a scroll over the panel's
face resized the head, Reset zoom appeared, and the thumbnail kept its own
size; a second agent on an empty data folder reported Enio's face with
nothing written. Not seen there: a head at either cap, a pinch, a real
mouse wheel (the scroll was a tool's), and a new install's own window. Seven things not to undo. No tool, turn, automation or
schedule reaches `avatar-faces.ts`: a face is somebody's photographs, and
`avatar-faces.test.ts` walks the sources. Nothing in a request is a path:
a face's id and a picture's name are made by the agent and held to their
patterns, a picture is handed out only when its face names it, and the
builder's files come from a closed list. A face is its folder
(`<dataDir>/avatar/faces/<id>/`) with `face.json` written last, so
pictures with no face are nobody's and are swept; a save names its
revision. A face of a person's own is saved again as itself: Save in
the builder writes the open face under the id it has (`saveFace`, naming
the revision the page last saw, so a face saved from somewhere else since
is refused and not written over), and the pictures it no longer names
leave its folder after its file is in place. (Until 13 December every
save was a new face and only the settings were written in place, by an
Apply; the owner asked to change the faces they made and save again, and
Apply and its route are gone.) Keeping a face as it was is a press of its
own, **Save as new face**, offered once the name is another: a face
started from the open one (`createFace(from)`, which copies only the
pictures that face names, file for file) and saved under that name. A
picture a save left out is sent again if it comes back into use: the
builder forgets the file it was, because the folder no longer holds it. A
name is one face: a save under a name another face has is refused before
anything is written (`saveFace`, the same name being `sameFaceName`,
capitals and spacing aside; a face saved again keeps its own), and the
builder says so before the press (`takenName`, from the list it was sent,
with the open face left out of it). One face is not a person's: it comes
with Enio (`SHIPPED_FACES`, read from `examples/faces/`, the id and the
name both from that closed table), is listed, opened and worn like any
other, and is never changed: everything that writes, saves or deletes
asks `ownFolder` first, there is no write of settings alone, and nothing
kept beside it is read (a `<dataDir>/avatar/shipped/<id>.json` left by an
earlier Enio is passed over), so it is the same on every computer. Its
name is reserved whether or not the folder is on the machine, for a new
face and for a rename alike. What is changed with it open in the builder
is kept only as a face of the person's own, under another name, and its
portrait cannot be replaced on the page either (Replace and Prompt are off
with it open); do not bring back a way to set how the shipped face is
shown, however small the setting. A picture that carries what a camera wrote beside it is refused
(`pictureKind`), and the builder draws each one afresh so none does. The
builder (`face-builder/`, served from `/avatar/builder/`) runs a model and
a WebAssembly runtime the main window's policy does not allow, so it is a
window of its own and never a dialog, and that window is made with less
than the main one: no preload, a session kept in memory, navigation and
permissions refused, every request that is not for the agent's `/avatar`
paths cancelled, and the agent's key added by the main process on the way
out, so the page never holds it (`openFaceBuilder` in `desktop/main.js`;
a test reads it). Do not loosen the main window's policy to bring the
builder in, and do not give that window a bridge. The builder's page is
drawn with the window's own shadcn components and colours, borrowed at
build time (`face-builder/build.mjs` lets in `components/ui`, `lib/utils`
and `styles/tokens.css`, and uses the window's React and Tailwind), so
nothing is copied and nothing else of the window is reachable from it;
`tokens.css` holds tokens only, because both stylesheets import it. What it needs of Enio
beyond faces is given a path of its own under `/avatar`, never a wider
window: `POST /avatar/speech` is the clip `/v1/audio/speech` gives, a
sentence at a time (`SPEECH_LIMIT`), so a face is tried on the voice it
will have; the pane and the builder play it through one player
(`player/clip-voice.js`) with the window's own estimate of where the words
fall. The window that shows a
face never finds one: it reads the stored landmarks (`engine/pack.js`),
and a key picture that no longer lines up is left out, never a failure of
the face. That is also what makes a point moved by hand in the builder
(`engine/adjust.js`) hold: it is saved as that picture's landmark and
there is no second place a face's shape comes from. A face put on or
deleted in the builder shows in Enio at once, and the page still has no
way to say so: the main process sees the builder's request to
`/avatar/active` answered and tells the main window to read the agent
again, with nothing of the page's in the message. And one loop draws a face in both places (`player/live-face.js`),
so what the builder shows is what Enio shows; a behaviour added to one
and not the other is the bug this prevents. The kinds of key picture and
the idle manners are closed lists held twice (`KEY_ROLES` and
`IDLE_MANNERS` in the engine, `FACE_KEY_ROLES` and `FACE_IDLE` in the
agent) and a test holds them together. While talking or listening, and
for the face's own hold after (ten seconds unless set), the eyes are the
person's (`engine/attention.js`); the mouth is timed off the audio
context's clock, the one the sound plays on. What is not known: how a
face looks with real key pictures. Every check of the blend used a frame
of the face itself fed back as the picture, which lines up perfectly and
is lit the same; two photographs of a person do neither. The landmark
model is not installed by anything (`npm run face-builder` builds the
page, the model was put in `~/.enio/avatar/models/` by hand), nothing
tells another person's photograph from the portrait's, and the packaged
app has not opened the builder. Driven once in the dev window: open the
builder, save, show the face, read a reply aloud, switch both ways.

**The pictures a photo face is made from can be asked of an image model,
and the words are the agent's.** A face wants a portrait and up to eleven
pictures of the same head with one part changed, and somebody with no
photographs has a model make them. `src/avatar-generate.ts` writes the
prompt for each (`promptFor`): the portrait's from ten short things said
about the face (`PICTURE_TRAITS`, 80 characters each, made one line), every
other's as an edit of the portrait that says one change and nothing about
the person. The builder's **Prompt…** shows the portrait's first, since
one portrait is the face, and the others under Advanced, to be copied into any
image tool (`POST /avatar/prompts`, which sends nothing). With a key saved
for a provider that makes pictures, each has a Generate button (`POST
/avatar/generate`), and that is the fourth send. Seven things not to undo.
The words sent are `promptFor`'s and never the request's: a route that took
any text and any picture would be the provider's API with Enio's key on it,
for whoever holds the token. So what a press carries is a kind of picture
from the closed list, the traits, and for every picture but the portrait
the portrait, which leaves because it is the picture being changed; the
builder says so beside the button, and sends it at 1024 pixels at most.
It has no mark as a draft's text has, for the reason a described change has
none: the text reads nothing that can move between the look and the press.
The provider is named by the press (`by`), from those that hold a key and
have an `image` row; a request that names nobody is refused, and the chat
setting is never read. Once, with no second try and no second provider, and
one picture at a time for the whole agent: a second press while one is
being made is a 409, because each is billed, and there is no button that
makes the set. Stop, or the window closing, ends the request. The sender is
`askForPicture` in `cloud.ts`, with the one caller; `app-author.test.ts`
walks for it and `avatar-generate.test.ts` holds what each provider is
sent, that the key is taken out before any cut, and that an address in
place of the bytes is never fetched (Grok answers with one unless asked,
so it is asked for base64). Each provider's form is its own and was read
from its own reference, as a row of `API_TARGETS` says it must be (`image`
on the row, null for Anthropic, which makes none): OpenAI's two Images
paths with the picture as a data URL in JSON, Grok's two with `image.url`,
Google's one Interactions address with the key in its own header. The
model is the person's setting (`pictureModels` in `cloud.json`, set by the
model named with a press), kept apart from the model asked for words. And
what comes back is bytes handed to the builder and nothing until the
person saves the face: drawn afresh there like a picked file, found by the
landmark model, and left out if the head moved. Whoever holds the bearer
token can start one, billed; `docs/remote-access.md` says so and must keep
saying so. Not built: making the whole set by one press, a prompt box of
one's own, keeping the traits with the face. Not known, and it is most of
what matters: nothing has been run against a real provider (the test and
the browser check used stand-ins, and OpenAI's own two pages disagree on
whether an edit is JSON or a form; the reference's JSON was taken), no
image model has been tried with these prompts, and whether a model holds a
head still across twelve edits, or will edit a photograph of a real person
at all, is unseen.

**Connections is three tabs, and the model that answers is still picked
in the model menu.** What the person lets Enio reach is one dialog
(`ConnectionsDialog.jsx`): **Integrations** (their accounts), **MCP
servers**, and **AI Models** with a Local | Cloud switch
(`AiModelsTab.jsx`: the models on this computer, the providers a key is
saved for). It was one scroll of accounts, keys and servers, with the
local models in a dialog of their own behind the model menu; the owner
looked there for cloud models, and after the menu's lines and the two
titles were patched asked for the structure. Six things not to undo. A key
still has one home, the Cloud side, and every sentence that sends a person
to save one names it. Which model answers is not here: the cloud-chat
switch and the pick of a local model stay in the model menu, beside the
conversation, and this dialog is what there is to pick from (its rows
still switch a local model, as the old dialog's did). Enio's own account
is under Settings and has no tab. A tab not in front is hidden, never
taken away (`forceMount`, as a side of AI Models is): a server's command
or a key half typed is still there after a look at another tab; the local
list reads and polls a download only while it is the side shown
(`active`). Where an opening lands is settled while rendering and not in
an effect (`LANDS`, `landed`): the panels mount on that same pass, and an
effect showed last time's "open on the add form" again. And a switch of
the local model is the window's, not the menu's (`lib/model-switch.js`):
the list is no longer the menu's child, so both call one function and the
menu hears every switch by three events, or the bar goes on naming the
model that stopped a minute ago; `model-switch.test.ts` reads both
components for it. The doors are `openPanel` in `App.jsx` and the views
`connections` may be opened at (`PANEL_VIEWS`: `add` is the MCP form,
`mcp`, `models`, `cloud`); "add an integration" asked in chat is an
account now and no longer the MCP form. Not given a tab, each for a
reason in DECISIONS.md: the apps on this computer (Settings, This
computer), installed AIs, website logins, remote access. Driven in the
real dev window over a debugging port: the plug, each tab, both lines of
the model menu, Manage connections… in the paperclip menu, every view a
reply's link may open, a link off the list opening nothing, a typed
server name kept across tabs, the model an upgrade names marked in the
list, and 375, 700, 1000 and 1280 wide. Not done: a model switched or
downloaded from the tab (the code is the old dialog's, moved), the
connect flow gone through to Google, the packaged app.

**A message sent while Enio replies waits its turn in the window, and the
agent is asked one thing at a time as before.** The message box stays on
during a reply; what is sent then is held in a list over it
(`lib/message-queue.js`) and sent when the reply before it is done, in
order. It is the window's and nothing of the agent's changed: a turn is
still one request carrying the thread as it stands when it goes, which is
all the agent was measured on, and two turns at once on one conversation
is something it has never been asked for. Four things not to undo. A reply
that was stopped or that failed holds the rest until Resume: Stop is how a
person says "not this", and what waits behind it can be a request to act.
While they are held a new message goes at once, ahead of them, because it
is as often the correction. Only the message box waits its turn; a card's
button is about the reply it is under. And the waiting messages are let go
when the conversation is left, where a reply still being written is
neither stopped nor drawn into the conversation opened meanwhile
(`threadEpoch` in `App.jsx`: it wrote itself and the whole thread before
it into a new chat, which was there before the queue and is what the
queue made easy to see). Two things send when a reply ends, a held "Try
again" and the next waiting message, each from an effect of the same
commit with `streaming` false in both, so a turn is marked as started in
a ref the moment it starts (`turnRunning`). `message-queue.test.ts` holds
the rules; the window's half was driven against a stand-in model that
answers slowly, in a plain browser. Not checked: with the voice
conversation running, and with a turn that ends on a card.

**The wake word is a person's switch and a score against a closed list,
never a transcript read for the name.** With the wake word on, the voice
loop rests "armed": the microphone is open from launch, and
"Hey Enio" or "Enio" at the start of an utterance opens the
conversation (`voice-loop.js`, `lib/wake-word.js`, `scripts/wake_word.py`,
`POST /v1/audio/wake`). DECISIONS.md had declined it until there was "a
detector that is not whisper"; what was built is whisper asked a different
question, behind the recorder's own endpointing, and that entry says why
the bill it feared did not arrive (a quarter of a second per utterance
heard, nothing while the room is quiet). Eight things not to undo. It is
on while the face is shown and off when it is not, until the person says
which (`readWakeChoice`: "on", "off", or "face" for nothing chosen, which
is also what anything unreadable is). It was off until turned on in
Settings; the owner asked the same day for it to be on by default when the
avatar is activated, and for the switch under the face (`AvatarTalk`:
Wake word or Manual). Turning the face on is a person's act, and the face
says the microphone is open and holds the switch that closes it. So: with
no face and nothing chosen the microphone is closed; "off" holds over the
face, across a relaunch; picked under the face it never outlives the face
(`choiceFrom` writes "face", never "on"); only the switch in Settings
makes it listen with the face hidden; and a refused microphone writes
"off". No
tool, turn, automation or schedule turns it on, wakes it, or calls the
route; a model must never be able to open the microphone, and here that
includes starting a conversation in it. The phrase is not looked for in
text. Whisper has never seen the name: left alone it wrote "NEO", "Anio",
"Inio" and a loop of "eating" for it, and told the name in a prompt it
wrote "Enio" for "India", "Neo", "And you?" and typing noise, and dropped
the name from "Enio, what time is it?" every time. So each phrase is
scored as the opening of the audio by forced decoding (one encoder pass,
three short decoder passes, nothing generated), which is this file's first
rule again: a choice from a short closed list. The phrases are a closed
list in the Python and in the Settings sentence; a new one is added to
both and benched. "Hello Enio" was a third phrase until 18 December
2026, when the owner asked for these two alone; every number below was
measured with it on the list, and the bench has not been run since. A check that fails, hangs or answers in another shape is
"did not wake", in the worker's caller, in the route's client and in the
loop, and is not reported: it is asked for every sentence said in the
room. Nothing said while armed is transcribed, shown, stored or traced;
the clip lives for one check. What was asked in the same breath is
transcribed with the phrase forced as the transcript's opening, and a
phrase the decoder then says back is taken off (`without_echo`), or a bare
"Hey Enio" is sent as the request "Hey Enio". One check at a time,
newest kept: the transcriber's queue is serial and cannot be cancelled.
Armed is held while Enio reads anything aloud, while a message is
dictated and while a meeting records (`holdFor`), and reads "armed" while
it is, because nothing the person did changed. Held for a dictation or a
meeting is a muted microphone; held for Enio's own voice is the next
entry's. And an open
microphone is never without something on screen that says so and ends it:
the control is on the face while a face is shown and in the message box
otherwise, which is the one place the "conversation is started from the
face" rule gives way. A conversation goes back to armed after eight
seconds of nobody speaking; ending one by hand cuts the reply, where
`stop()` lets it finish, because armed leaves the microphone open. The
chime is the cue to speak: for the phrase alone the loop closes the
microphone, plays it, and opens the microphone when it has ended
(`chimed` in `voice-loop.js`, `wakeChime`), so nothing of it is heard as
speech and a request begun before it loses its start. It was 140 ms at a
third of the level, played into the open microphone and so kept under the
recorder's onset debounce, with the request's first words kept; the owner
heard none and asked for a chime and for listening to start after it. The
output it plays through is woken when an utterance is put to the check
(`warmSharedOutput`), because a sound started into an idle output is not
heard. A chime that throws or never ends costs the chime: the wait has a
cap. No chime for a request in the same breath, or one already said while
the phrase was being checked: nothing more is being waited for. Whether a
reply is spoken is read from a ref by `send` and not from state: a wake
sets it and sends in the same breath. A wake also brings the window to
the front (`bringForward` in `lib/outside.js`, `bring-to-front` in
`desktop/main.js`), because whoever says the phrase is as often looking at
another app; the keyboard goes with it, so a false wake takes the next
keys typed, and `docs/chatting.md` says so. It is sent and never awaited,
answered to the main window only, makes no window, and is the page's own
act on its own check: no tool reaches the bridge. Measured (`scripts/wake-bench.py`,
sixteen macOS voices, 13 December 2026): the phrases woke it in 85 clips
of 96, other speech and noise in 2 of 522 (both the most robotic voice:
"Hello, any update?" and "Henny, oh"), a request said in the same breath
was kept in 45 of 48, none was made up after a bare phrase in 48, and a
check took 0.29 s on average. The eleven misses were five of the older
synthetic voices, six of them the bare name. Voices that say the name the
Portuguese way were heard in 7 clips of 16. The floor (-5.2,
`ENIO_WAKE_FLOOR`) sits where those clips put it and nowhere a person's
voice did. Driven in the bundle in a plain browser against a scratch agent,
with a stand-in microphone that plays clips into the real recorder:
"India" ignored, "Hey Enio" woke and chimed, "Hey Enio, what is the
weather tomorrow?" became that message, back to armed after eight seconds,
muted during a dictation (which itself transcribed the clip as "Hey NEO"),
armed again from a reload, and the switch off closed it. Not heard by a
real microphone, by anybody's own voice, across a room, or over music or
a television; not seen in the Electron window, with the face shown, or
during a meeting. Seen there since, same way: the face turned on armed it
with nothing stored, Manual closed it and wrote "off", Wake word under the
face opened it again and stored nothing, and hiding the face closed it.
The window coming forward was run as its mechanism alone, in a
scratch Electron window behind Finder, minimised and hidden (in front and
focused each time); not seen on a real wake, and whether a minimised or
hidden window goes on hearing the phrase was not tried.
The chime was rendered by Chromium's own Web Audio into an offline
context: sound from 10 ms to 306 ms, peak 0.22, silence after, and the
call back after 360 ms. Nobody has heard it: whether it is loud enough
across a room, and whether the output is awake for its first note, are
the owner's ears to say.
Not built: a phrase of the person's own, teaching it one person's voice,
and any of it off Apple Silicon.

**While Enio answers, the microphone hears one word, and Esc means what
the word means.** The loop was half-duplex by a closed microphone, and
stopping a reply was a click. The owner asked for "a way to interrupt or
ask to stop" and for Esc. So with `barge` (`voice-loop.js`) the
microphone is open while Enio thinks and speaks for one question, put to
each utterance and then forgotten: did it begin with "stop" (or "okay
stop", "please stop"), or with the wake phrase (`?for=stop` on the wake
route, `check(..., stop=True)` in `scripts/wake_word.py`). A yes is the
pill's interrupt. Seven things not to undo. Half-duplex still means what
it was written to mean: nothing heard while Enio answers is transcribed,
sent or kept, so the worst Enio's own voice can do through the speakers is
stop Enio, never answer itself. That includes what follows the word or the
phrase: "Enio, what about tomorrow?" said over a reply stops it and is not
sent, because a transcript of it would be Enio's sentences as much as
anybody's (`wakeAnswerFrom` drops the rest). Coming back from it the
recorder is closed and opened, so an utterance begun under Enio's voice
never ends as a request (`openMic`). The word is scored the way the phrase
is, against a floor (`STOP_FLOOR`), and a check that fails, hangs or
answers in another shape is not a stop and is not reported. A dictation
and a meeting are still a muted microphone, whatever else is true
(`holdFor`, `setHeld(…, { mute })`): that speech is not Enio's to hear at
all, and why the loop is held can change while it is held. The recorder
ends an utterance sooner and keeps a shorter one while it listens this way
(`quick`), because "stop" is barely longer than the onset debounce and the
wait after it is how long Enio goes on talking. It has its own switch
(Settings, Stop by voice, on unless turned off): it is the way out for a
room where Enio's voice sets it off. And Esc is the same act
(`stopNowRef` in `App.jsx`): the pill's interrupt in a conversation; for a
reply being read as it is written, the Stop button and the speech
together, because Esc used to silence one sentence while the next was on
its way; the reading alone when only something is being read. Not when a
dialog or a menu is open or the key was typed into the terminal, and a
reply nobody is reading aloud is left to the Stop button. Measured
(`scripts/wake-bench.py --stop`, sixteen macOS voices and twelve clips of
Enio's own voice, 13 December 2026): told to stop, it stopped in 138 clips
of 144: the word alone or after "okay" or "please" in 94 of 96, the name
or "Enio, stop" in 44 of 48. Of 256 sentences of the kind a reply is made
of, none stopped it (the nearest, "To stop the server, press…", scored
-3.75 against a floor of -3.2). Of 33 clips of Enio's own voice, two did,
both written to: a reply that opens "Stop by the store" and one that opens
"Enio is". Other speech and noise stopped it in 3 of 522, all taken for
the wake phrase ("India" twice, which the wake bench had not woken on:
these clips carry the recorder's pre-roll and those did not). A word that
sounds like it, said alone, stopped it in 31 of 112. With Enio's voice
mixed under the word at what a canceller might leave (RMS 0.004, 0.008 and
0.014, the word at 0.05) it stopped in 43, 40 and 36 of 48, where clean it
was 46; at 0.015 the recorder calls Enio's voice speech and the word is
never cut out. A check took 0.35 s. Driven in the bundle in
a plain browser against a scratch agent and a stand-in model that answers
slowly, with clips played into the real recorder: "stop" cut a reply to a
spoken request and went back to listening, cut a reply to a typed message
while armed, Esc cut a typed reply being read at its sixth sentence, and
Esc that closed Settings, or pressed with read-aloud off, cut nothing. Not
known, and it is the whole question: whether a real microphone hears
"stop" over a real speaker. Every clip was clean. That is Chromium's echo
canceller's to decide, it was not tried, and the old entry in DECISIONS.md
says a browser's canceller was not built for this; where it fails the word
is not heard and the click and Esc are what they were. Not seen either:
the Electron window, a stop in the loop's own "speaking" state outside a
test, Enio's voice setting it off on speakers.

**The camera is a person's switch, one picture rides on a message, and
only the agent that talks is told what it showed.** The owner asked for
Enio to use the camera to see what they are doing or holding and answer
"like a video conference". What was built is a call's feel and not a
stream: the camera button in the message box opens the camera in the
window (`lib/camera.js`, `CameraView.jsx`), a small view of the person
says it is open and closes it, and each message sent from the message box
or the voice loop carries one JPEG taken as it is sent. The agent
(`src/camera.ts`) holds it in an owner-only scratch file for one read,
has the vision model write down what it shows (`readFrame`, through
`vision.ts`, which is the "main model never becomes multimodal" rule
again), puts that on the message beside what memory holds (`seenBlock`),
and deletes the file. Eleven things not to undo. Nothing but the window's
button opens a camera: no tool, turn, automation or schedule, no script
or pack, and nothing in the agent names a way to one; `camera.test.ts`
walks the sources for it, and for who imports `camera.ts` (the turn loop,
its route, the chat route). The switch is stored nowhere: off at every
launch, never on because a face is shown or a wake word heard. An open
camera is never without the view that says so and ends it. The turn loop
is told (`TurnOverrides.camera`, set by the chat route and nothing else,
read in one line that leaves out an assembled turn and a run nobody is
at); it does not look for a picture. Only the agent that talks is told
what the camera showed (the generalist, a cloud turn, the single agent
with routing off), after routing, never an agent that acts and never a
message that asks for something to be done (`asksToAct`): what a picture
holds must not choose what an action acts on, and a hostile page held up
to the lens is otherwise a prompt. This is About Enio's rule. A question
that is surely about the picture (`asksAboutSeen`, a closed grammar;
anything naming the screen or a window is left alone) is the generalist's
ahead of the router while a picture rides on it, and when nothing could
be read it ends on the harness's own sentence with no model asked
(`nothingSeen`), because the 4B told "nothing was seen" makes something
up. The reading is text from outside: one line of the person's words goes
into the vision model's question, quoted, and what comes back is defanged
and cut before it is kept. A look can never fail a turn or hold it past
its deadline: anything wrong is no picture. The window draws the picture on the message it rode
on, so a reply that did not read it says so under itself (`notLooked`),
or the thumbnail reads as "Enio saw this". The picture is kept nowhere;
what it was read as is a `camera_seen` step of the trace (bookkeeping, so
a retry after it is still asked again), and the thumbnail on the sent
message is the window's and gone when the conversation is opened again.
The vision model is started by turning the camera on and stopped by
turning it off (`cameraOn`, `cameraOff`), only when it is installed and
its weights are already on this computer (`HF_HUB_OFFLINE=1`: a press
never downloads), only the one Enio started is stopped, and with none the
view says only text is read, which is then read only for a sure
question. A cloud turn is sent the description like any other text of
the turn and never the picture. And a paired phone or a browser is not
offered it (`fromAfar`): it is the computer's camera. The hardened
runtime needs `com.apple.security.device.camera` for the installed app to
be given a camera at all; it is in the entitlements file for the reason
the microphone's is, and what the installed app does without it was not
tried. Run once on the
owner's Mac with the real vision model and a made-up picture (the shipped
face beside a drawn label): the model was up 7 seconds after the press,
a look took 11 to 20 seconds, and the label was copied exactly four times
of four; uncapped it had been 25 to 33 seconds of a description that
repeated itself, which is why a look is capped (`FRAME_TOKENS`) and asked
for four sentences. The same run had the model say the person was holding
the label once and holding nothing three times: what it says about hands
is not to be trusted yet. Driven in the bundle in a plain browser against a scratch
agent, with a stand-in bridge, a stand-in model that says back the block
it was given, the real vision model, and that picture played as the
camera's track, at 1024 wide and at 375 wide in dark: the button, the
view saying the model was starting and then that Enio sees a picture, a
question answered from the description with the router not asked, the
picture on the sent message, a request to act answered with no look and
the line that says so, both ways of turning it off (the track stopped,
the vision model shut down, its port free, no scratch file left, nothing
in the window's storage), and a reload, after which the thumbnails were
gone. Not seen: a real camera, the macOS prompt in
the Electron window, the packaged app with the entitlement, the 4B's
reply with the block in front of it, the router on a seeing-question the
grammar does not hear, and the voice loop with the camera on. Not
measured: what the block costs a reply that is not about the picture
(every message sent with the camera on waits for a look and carries a
description). Not built: watching between messages, video, a picture for
an agent that acts, the phone's camera, a picture sent to a cloud model.

**The window can be away from the computer, and what it reaches there is
the agent's HTTP endpoint and nothing else.** The phone app (`mobile/`, a
Capacitor shell) and a browser run the window's own sources with no
bridge. Eight things not to undo. Where the agent is, and the key that
goes with it, are said in one file (`lib/host.js`): loopback and the
bridge's key in the Mac app, a pairing's anywhere else. `host.test.ts`
reads the sources for the address written out, for the key read off the
bridge, and for an address worked out when a file loads. A pairing is an
https origin and a key, or http to the device itself, held to that shape
because it decides where every later request and the key are sent; on a
phone it is kept in the keychain, never in the page's storage. A device
has a key of its own (`src/auth.ts`, kept as a hash in `devices.json`),
and `/devices` is answered to Enio's own key only, so a paired phone
cannot pair or remove one. That is a guard and not a wall: a device's key
reaches the coder's commands, which can read the data folder, and
`docs/remote-access.md` says so and says to rotate Enio's own key when
somebody else may have used the phone. The inspector takes Enio's own key
only (`isAuthorized`); `whoAsks` is the server's. No bridge is given to
the phone build and none is to be faked: what the bridge did that a page
can do itself goes through a helper (`lib/outside.js` for the clipboard
and a link, `lib/previews.js` for a picture), and what needs the
computer's microphone, face or file picker is taken out of what the
window is told the agent can do (`fromAfar` in `lib/capabilities.js`), in
that one place, so each control hides as it does for an agent that
cannot. `GET /files/preview` hands out pictures inside the workspace and
nothing else; it is the bridge's `read-attachment` with the same rules.
Nothing here is a second way to act: a plan is still proposed by a turn
and approved by a person, and the phone adds no tool. The agent stays on
loopback; HTTPS is Tailscale's, in front (`tailscale serve`). And keeping
Enio up with its window closed is the Mac app's (`desktop/background.js`,
off by default, a person's switch), not a service of its own, because the
grants belong to the app. A locked screen is said and not guessed
(`src/screen-lock.ts`): no screenshot is taken of one, and a failed plan
step says the lock may be why. Only the installed app registers itself to
open at login (`INSTALLED` in `desktop/main.js`): the dev bundle is
renamed Enio, `app.isPackaged` is true there, and the switch once made a
login item of Electron's own bundle. Driven in a browser at 375 wide and
in the iOS Simulator against a scratch agent; keep-running, the restart
and the Remote access panel in the real dev window. Not seen: a real
phone, anything through Tailscale, the camera scan, the Android build,
opening at login, a locked screen (DECISIONS.md, "Enio from a phone", has
the whole list).

**An export is a list of what is taken, and only a person's press makes
or loads one.** Settings, Your data (and `enio export`, `enio import`)
writes what a person ticked into one zip and puts one back
(`src/data-groups.ts`, `data-export.ts`, `data-load.ts`, the `/data`
routes). Nine things not to undo. `GROUPS` is the whole of what a file may
hold: a file nobody named there is not in a zip, which is what keeps out,
with no rule for each, this Enio's own `token`, `devices.json`, `env`, the
machine state (desktop control, auto-run, pack switches, the model
chosen), the runtime and every cache. A consent is given on the computer
it is for, so none is exported and none is loaded; do not add `env` or a
switch to a group. The group that holds keys (`accounts.json`,
`cloud.json`, `browser-state.json`) is off unless ticked, on the way out
and on the way in, and `mcp.json` joins it when a server holds a key
(`holdsKeys`); the zip is not encrypted and every place it is offered says
so. The rows are copied table by table into a new database and never
taken as memory.db with the other tables emptied: deleted rows are still
in a copy's free pages, and "automations only" would have carried every
conversation. A database among the files is SQLite's own copy
(`wholeCopy`), not the bytes under an open handle. A group with nothing
here is left out of the file, or loading it would replace the other
computer's with nothing. Nothing in an archive is a destination: an entry
is `files/<group>/<part>/…`, both names are looked up in the table, the
part says where it lives here, the rest is held to plain names, staged in
a scratch folder, and moved only to a place inside the part's own folder
with links resolved; a part's `not` list is refused coming in as it is
skipped going out. What a load replaces is exported first by the same
code to `<data folder>/exports/before-load-….zip`, and loading that file
is the way back: no second engine. A load replaces by the thing: a
group's rows whole (the ids are the database's own numbers, so two
computers' rows cannot be merged), an app, project or asset of the same
name whole, notes file by file. And `/data` is answered to Enio's own key
only, as `/devices` is: a paired phone can neither export nor load,
`docs/remote-access.md` says so, and no tool, turn, automation or schedule
reaches any of it (`data-export.test.ts` walks the sources). The load's
tests were checked by taking each guard out and watching one fail; the
plain-name check is the exception, because the zip reader refuses a name
that climbs before it is asked. A file to load is
trusted like the data folder: its apps, skills and MCP servers are used as
they come, and the page says to load only a file you exported. After a
load the registry is built again and the window is reloaded; the
scheduler reads its tasks every thirty seconds and needs nothing. Run on
a copy of the owner's data in a scratch folder (646 conversations, four
apps, assets) out and into an empty folder and over a full one, and
driven in the bundle in a plain browser against a scratch agent with a
stand-in bridge. Not seen: the save and open panels in the Electron
window, an export of hundreds of megabytes (the progress line), a load
with a reply being written elsewhere, a file from an older Enio (none
exists yet), and Linux. Not built: a passphrase on the zip, exporting the
`env` file's mail settings, merging two computers' conversations, and the
clean install this is the safety net for.

**An asset is never essential.** Loaded without its assets, an install
holds conversations whose files are not on disk, so every place that takes
a stored path says the file cannot be found and offers nothing that would
open an empty tab: the card under a reply (`made-gone` in `Message.jsx`,
from a 404 on `/computer/apps/folder`), "Open in <editor>" (`FILE_GONE`),
the Assets panel's reveal, and the store's own listing, which is empty
when its folder cannot be read. The canvas and the file viewer already
did. Known and left, each because it changes what a model reads and was
not replayed: the coder is still shown earlier writes whose files are
gone (`earlier-writes.ts`), a command in a conversation whose made folder
is gone runs at the workspace root, a conversation's own attached folder
is not marked missing to the model as a project's is, and an
`enio://editor/` link in a reply still swallows its failure.

**The model proposes scripts; it does not run them.** No specialist has
`run_applescript`. The operator calls `propose_plan`, which stores the script
and stops; execution happens server-side only after the user approves, and
approving is one-shot (a settled plan returns 409 rather than running twice).
Run again on a card that ran is a new plan with the steps that ran
(`againPlan`, `POST /plans/:id/again`), approved again on that copy: do not
make it the same plan reopened, because the machine after a run is not the
one the plan was approved against. A lesson read off a turn whose plan
failed and was then run again as a copy is refused as before; that the copy
worked is not counted for it. Saving promotes it to a named recipe — but only after every step ran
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
  panels.ts       the parts of the window a reply may open or link to: the closed list
  reference.ts    docs/reference.md, written from the tables: what Enio is made of
  notices.ts      what may notify the person: the closed list of who raises one
  setup-help.ts   "how do I connect…": the harness's steps and the way into the panel
  run-made.ts     "launch the app" in a conversation that made one: the coder's
  note-home.ts    which notes a "write a note" means; what a note may say
  reminders.ts    a reminder read off the request and compiled to a script
  alarm-ask.ts    an alarm or timer read off the request; the plan step's command
  alarms.ts       Enio's own alarms: the rows, what the conversation is told, the clock that rings one
  alarms-cli.ts   enio alarm, enio timer: the person's commands
  sending.ts      whether a person's Send works here: the variable, else a switch kept on this computer; sends nothing
  step-send.ts    what becomes of a mail step's message when the person set it: sent by the run to the step's own addresses, or a notification; reached by the executor and nothing else
  mail-html.ts    a message's body drawn for a mail client: the second form every send carries
  asides.ts       the notes a model puts under its own answer: taken off the reply, kept beside it
  day-check.ts    a day's name against a date: the list to copy from, the check
  hidden-screen.ts  where Enio works: the setting, the helper that holds the hidden screen, what a run tells it, Bring here
  screen-ask.ts   "work on the hidden screen", "bring it here": the person's words, and the harness's answer
  camera.ts       a picture from the window's camera: held for one read, what it showed put on the message, the vision model started and stopped with the switch
  open-asked.ts   whether the person asked for an app to be opened; the plan tool and the hidden screen both ask it
  machine.ts      what is on this computer, job by job, and what Enio can do with each
  llama-runtime.ts  the second runtime Enio starts and stops: llama.cpp's server, for the catalogue entries that say so
  computer-apps.ts  the apps on this computer that open a file (the editor picker)
  computer-step.ts  a step in an app on this computer: the tried mark, a try, a run of what was tried
  computer-step-write.ts  the operator writing a step's scripts in the editor; runs nothing
  app-pick.ts     which of Enio's apps a turn is in; told or asked
  account-call.ts one call to a connected account, by script or by sign-in
  google-api.ts   the sign-in route: the script's operations, from Google's own services
  packs.ts        app packs: loads packs/, compiles an action's script, the per-app switch
  assets.ts       the dated store of what Enio made, each with its origin
  cloud-chat.ts   one round of a chat turn asked of a cloud model: each provider's form for tools and their results
  followup.ts     completes a follow-up's search query from its thread
  turn-context.ts what is chosen for a message (memory, examples), carried on the message so the request before is reused
  earlier-writes.ts  the coder's earlier writes, shown to it as the calls they were
  made-project.ts  a code folder Enio made, opened as a project by a press; its file list and what is read first
  teach.ts        a reply put to a bigger model: the file from the trace, the verdict read off the answer
  handoff-chat.ts a conversation written up by the harness for an AI installed here (the arrow under a reply); sends nothing
  lessons.ts      what a lesson is: the format, where each value came from, how one is shown as calls
  lesson-check.ts stand-in tools for a replay, and the judge that reads an attempt against a lesson
  lesson-store.ts a lesson read off a cloud turn's trace; what is kept, the verdict per model, which one a request is shown, the export
  lesson-run.ts   starts a check in its own process on a scratch folder (lesson-check-worker.ts is that process)
  lessons-cli.ts  enio lessons: the person's commands
  lesson-jobs.ts  the one check or exam the window has running; reached by its route and nothing else
  lesson-ship.ts  the maintainer's: a lesson of theirs fitted to the file that ships, and written into the checkout after its check
  learn-store.ts  Learn how: where a conversation stands after a reply that did nothing, the example kept, the lesson saved from the plan that ran
  learn.ts        Learn how's one send: a cloud model asked how a request is done, as one call to the plan tool; reached by its route and nothing else
  plan-check.ts   what the harness can tell is wrong with a plan before it runs: a step that does not parse, a command or app that is not here, a name nobody read; runs nothing
  tasks.ts        scheduler
  suggest.ts      mines traces for what's worth automating
  vision.ts       images → text
  inspect.ts      the trace/graph UI server
  apps/           Enio's own apps: schema, manifest loader, rows, the derived index, keeper, said
  apps/design.ts  what a person edits for an app, and the app.json and SKILL.md compiled from it
  apps/check.ts   an app checked before it is a folder: every reason at once, each with its place
  apps/icons.ts   the icons an app may name; the window draws from the same list
  apps/drafts.ts  drafts and working copies under .drafts; Add, Removed, Put back
  apps/author.ts  a model drafts an app: the outline, its mending, the text a provider is sent
  apps/versions.ts  what an app has been: kept versions, ids ever held, whether it can be changed
  apps/change.ts  the review of a change counted from the rows, Approve, Undo last change
  apps/revise-app.ts  a change described in words: handles, edits, what cannot be asked
  (step-cloud.ts  a Summarize step set to a cloud model: the one text it is sent, the one request; reached by the executor and nothing else)
  (automation-author.ts  an automation drafted by a cloud model a press named: the one text, its mark, the one send)
  (desktop/renderer/src/lib/run-view.js  a run as the editor's panel draws it: built from the executor's events or from a stored run; RunPanel.jsx is the panel)
  apps/automation.ts  the automation an app owns: made on Add, its schedule, deleted with the app
  apps/owner.ts   which app an automation belongs to, and what a scheduled run of it tells the person
  apps/run-ask.ts "run <app>" read off the words, and what the conversation is told about the run
  apps/step-write.ts  the row a step of an automation writes or deletes: saved by the harness, or why not
  apps/layout.ts  how a person arranged an app's window: columns, the narrow list, a row's page; never read by a model
  avatar-faces.ts  photo faces: the folder a face is, its pictures, which face is shown, the builder's files; no tool reaches it
  avatar-generate.ts  the prompts for a face's pictures, written from a few words about it, and the press that has an image provider make one
  (desktop/renderer/src/lib/face/  the photo face's engine and player: plain JS the window and the builder both run)
  (face-builder/  the page a photo face is made in; served by the agent, opened in a window with no bridge)
  memory/         db, embeddings, extraction, store, traces, learning
  memory/about-enio.ts  what the person wrote about Enio: the lines, which a message brings up, what a taste question with none is told
  (desktop/renderer/src/lib/voice-loop.js  the voice conversation's state machine: armed, listening, the half-duplex gate)
  (desktop/renderer/src/lib/wake-word.js   the wake word in the window: the setting, the question put to the agent, the chime)
  (desktop/renderer/src/lib/camera.js      the camera in the window: the switch, the one picture a message carries; CameraView.jsx is the view that says it is on)
  (scripts/wake_word.py   the wake word's detector: each phrase scored against the audio; wake-bench.py sets its floor)
  (desktop/terminal.js    the shells behind the window's terminal panel; the agent has no way to them)
  (desktop/appearance.js  light, dark or the system's: kept by the main process, set on the system theme)
  (desktop/renderer/src/lib/host.js   where the agent is and what key goes with it: the one file that says)
  (desktop/background.js  keep Enio running with the window closed: the setting, and when to start the agent again)
  (mobile/        the phone app: a Capacitor shell that builds the window's own sources; no bridge)
  data-groups.ts  what an export may hold: the closed table of groups, each one's rows and files
  data-export.ts  the ticked groups written to one zip; reached by its route and the terminal only
  data-load.ts    the review of a zip and the load: placed by the table, what is replaced exported first
  data-jobs.ts    the one export or load the window has running
  screen-lock.ts  whether this Mac's screen is locked, and what a screenshot and a failed step say when it is
  (scripts/hidden_screen.py  the hidden screen itself: makes the display, keeps a run's apps on it, brings them back)
  tailnet.ts      the https address Tailscale gives this computer, suggested for a pairing
  tools/          one file per tool group
ui/               React inspector (esbuild, no dev server)
desktop/          Electron client
examples/skills/  shipped example skills
examples/apps/    the apps that come with Enio; none is added until a person adds it
examples/faces/   the photo face that comes with Enio, called Enio; read, never written
examples/lessons/ the lessons and tasks that come with Enio, one file each; fixtures/ answers their tools in a replay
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
which is already on the list. `ENIO_APPS_DIR` and `ENIO_BUILTIN_APPS` are
the same two doors for Enio's own apps: the first is where a person's apps
live (under the data dir unless set, so a redirected data dir covers it),
the second is `examples/apps/`, redirected by a suite that makes an app up.
`ENIO_BUILTIN_FACES` is that door for the photo face that comes with Enio:
`avatar-faces.test.ts` points it at a folder of its own, so the faces it
lists are the ones it made, and reads the real `examples/faces/` in one test.
`ENIO_BUILTIN_LESSONS` is that door for the lessons that come with Enio.
It is read at each call and not at load, so `lesson-store.test.ts` points
it at a folder of its own inside the tests that need a made-up file and
deletes it after; the suites leave it unset otherwise, because that the
real files read and fit their agents is part of what they hold. A suite
that runs a check starts a stand-in model server of its own before config
is imported: the check is another process, and a stubbed `fetch` does not
reach it.
Drafts (`.drafts`) and removed apps (`.removed`) are kept under the first,
so the suites for making and changing an app delete both variables: their
drafts land under the redirected data dir, and the apps that ship are the
real ones, because bringing Contacts along is part of what they measure. A
suite that can reach a model author or a described change
(`app-author.test.ts`, `app-revise.test.ts`, `apps-routes.test.ts`) also
points `ENIO_BASE_URL` at an address nothing listens at and deletes the
providers' key variables, so that nothing a test switches on can send
with a key of the developer's.

**Adding a tool:** define it in `src/tools/`, give it a row in
`src/tool-traits.ts`, add it to `buildRegistry`, assign it to exactly one
specialist, keep that specialist ≤6 tools. If it needs config, withhold the
tool entirely when unconfigured. The row is not optional — the build fails
without it — and it is where the tool says whether it reads the web and
whether it acts, which is the boundary no agent may straddle. If either
answer is yes, `web.test.ts` keeps its own copy of that list on purpose and
must be changed too. Then `npm run reference`: the tool is a row of the
page, and so is anything else added under one of the headings below.

**Adding an app of Enio's own:** two ways, and neither is a tool, an agent
or code. One that ships is a folder in `examples/apps/` that validates
(`src/apps/manifest.ts` refuses, never truncates), with `words`, a routing
`example` and a `SKILL.md`. A person's own is made in the window (Apps →
New app), by hand or from a description, and the harness writes those
files from the design. Only an app made that way can be changed in the
window afterwards: a folder written by hand has no `design.json`, and one
whose `app.json` was edited no longer matches it. If an app needs
something the schema or the design cannot say, that is a change to them,
argued in DECISIONS.md, not a special case in the keeper or the compiler.
A new kind of field or view has to leave what `design.ts` writes for apps
already made as it is; the fixture in `app-versions.test.ts` says whether
it did.

**Adding a computer app:** a folder in `packs/`, not a tool. Follow
`packs/README.md`: the manifest, one script per action, `checked` only for
what was seen to work. Take the app's rows out of `RECIPES` and out of
`machine.ts` in the same change, and diff what the model is shown before
and after: a conversion that also rewords is two changes. A reading is run
once on a real machine; a change is run once with the owner's yes.

**Adding a lesson that ships:** one file in `examples/lessons/<area>/`,
in the format `examples/lessons/README.md` gives, on a made-up task and
the fixtures there; not code. `npm test` refuses a file that does not fit.
A contributor's verdict goes under `reported`, which shows the lesson to
nobody; `measured` is written only by the maintainer's own run of
`scripts/lesson-bench.mjs … --write-measured`, after reading the calls it
printed, because a verdict there shows the lesson to everybody on that
model. The maintainer's own kept lesson goes in by `enio lessons ship ID
NAME`, which is the same check and the same reading with the file
written for them. The example in that README is held to the loader and to the file
that ships by a test, so change them together. The loop for somebody
outside is `docs/contributing-lessons.md`, with the pull request template
beside it.

**Adding a capability:** ask whether it's *know-how* or *capability*. Know-how is
a skill — markdown, no code, one shared tool slot. Capability is a tool or an
MCP server. People reach for MCP when they needed a skill.

**Whatever was added, the reference is written again in the same change.**
A tool, an agent, a step of an automation, a pack action, a panel, a kind
of field or view, an HTTP path, a key in `GET /capabilities`: run
`npm run reference` and commit `docs/reference.md` with the code. The test
says so for all of those. For the two it cannot see, do it unasked:
something that notifies the person gets a row in `src/notices.ts` (a test
does catch a caller with no row), and a kind of capability that fits no
section gets a table and a section of its own ("The four documents",
above). A feature a user can reach also gets its row in
`docs/how-it-fits.md`, which is written by hand and which no test reads
for staleness.

## Things that have bitten before

- Three lease tests failed in the owner's terminal and nowhere else. Each
  read what another process printed, a bare `true` or a number, and with
  `FORCE_COLOR` set, as a terminal that draws colour sets it,
  `console.log` writes those with colour codes round them even into a
  pipe. A process a test reads prints a string (`String(x)`), which is
  never coloured. Run a suite that starts processes once with
  `FORCE_COLOR=1`.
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
- A floored retry stayed in the conversation. When the operator was sent
  back and failed again, the floor's sentence went to the window alone
  (the reply is held) and the retry's text went into the transcript and
  the log above it: "Opening Safari. 1. Open Safari — done. Safari is now
  open." over "nothing has run". The next turn, asked to open Safari
  again, answered with that line word for word. A held reply's retry is
  taken out when a floor replaces it (`retryLogged`). The same turn's
  retry was the right call written as text, `propose_plan:` with its JSON
  on the next line, a shape the recovery did not read (`namedObjectCall`
  in `model.ts`). A week on the retry was the plan's JSON alone, with no
  name over it, and the turn ended on "I did not manage to write the
  steps" with four right steps in the trace: read too now, for the plan
  tool only (`barePlanCall`), because its call ends on a card and a bare
  object read as any other tool's call would act.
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
- "Repeat that", after "What is on my calendar today?", was answered with
  five facts about a football final. What memory holds rides on the
  message just above the person's words (`turn-context.ts`), so "that"
  with nothing else to point at was read as those notes: "The information
  you shared includes…". The retry reading did not take it, twice over:
  "do it again" and its kin are left out of `asksAgain` on purpose, and
  `mac_recipe` is marked as acting (it also runs saved scripts), so even
  "try again" after a built-in reading went to the model as two words.
  The owner expected the reading done again. `asksRepeat` (a closed list
  of its own; `asksAgain` is as it was) is asked again under the retry's
  rule, and a `mac_recipe` call whose recorded name is a built-in reading
  counts as a read (`wasBuiltinReading`); a saved script, or a name that
  cannot be read, still counts as work. Not fixed: any other short message
  that points ("what does that mean", "summarise that") still has the
  notes between it and the reply it is about. That is the cost of the
  notes riding on the message, it was not replayed, and
  `ENIO_NOTES_IN_SYSTEM=1` is the way back.
- "Your calendar (the address of Enio's own account) shows no events
  scheduled", to the owner's "that is your calendar not mine". The check
  for Enio's account called the person's (`misownedAccount`) reads the
  first reply, and here the first reply had read nothing: it was withdrawn
  for that, the harness read Enio's calendar, and the retry's "your
  calendar" stood, because one turn has one withdrawal. The planner's
  reply is now read once more at the end, as the mail agent's is: an
  answer that calls what Enio's own account returned "your calendar" is
  kept, with the harness's line under it saying whose it is, and that no
  account of the person's is connected when none is (`agentAccountAlone`).
  A check that sends a turn back is not run on what comes back; where the
  sentence must never stand, it needs a reading at the end too.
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
- A Web search step searched for its own template. The step's prompt is
  "@researcher Search the web for ___", a step reaches the turn whole
  (only a conversation has its mention taken off), and the seeded search
  ran with every word of it: "@researcher Search the web for ragdoll cats
  in sacramento, where can I buy them?" returned a password library's
  source map and a pet-adoption front page, and the model answered that
  Sacramento has no Ragdoll breeders, four runs of four. The owner read
  one of them as a misspelling confusing it; the same words without the
  lead-in return the breeders' own sites, misspelt or not. Who is
  addressed and the instruction to search are taken off the query
  (`searchWords` in `followup.ts`, a closed list of lead-ins); what the
  query is checked against the search engine, not on the model. The same
  address broke the other steps more quietly. Every reading of how a step
  opens (`stepWork`, `stepWithheld`) was made on the prompt whole, so
  typed in the editor "@planner Add lunch on Friday" was not an addition
  and a step that only read the calendar was finished, "@coder Explain
  why the test fails" kept the tools that write, "@operator Open Safari"
  had `open_app` withheld, and "@mail Write Ana a note" owed no message.
  The executor now takes the address off once (`stepWords` in
  `pipelines.ts`: an agent's name or the step's own skill, at the start
  only), for the model's input and for every reading; the stored prompt
  is as typed. That is also what `scripts/step-bench.mjs` always sent,
  which is why it never showed any of this: a bench types a step the way
  the editor does, or it measures another product. The executor's own
  heading over what flowed in from earlier steps is kept out of the
  search query too. The editor no longer shows either part: the owner's
  word, looking at a new step that read "@researcher Search the web for",
  was not to display the agent and the instruction in the step's box. The
  box and the canvas show the slot alone (`stepSaid` in the window's
  `lib/palette.js`), and the stored prompt is the instruction with the
  words in it and no address (`stepPrompt`), so a model reads of a step
  what it read before; a prompt that does not fit its template (the
  composer's, the terminal's) is shown whole and stored as typed. The
  template keeps its address, because the conversation's tiles put it in
  the message box, where it is the route. Driven in the bundle in a plain
  browser against a scratch agent at 1280 wide: a new Web search step, its
  box, its node, and the prompt a Run sent. The owner then ran the step:
  the search went out as "ragdolls in sacramento" and the reply named two
  breeders. That is one step, once: no other step has been run on a model
  with its address off.
  Not fixed: a "no such thing exists" written from results that never
  mention the subject still stands, and what flowed in from an earlier
  step is still part of a search step's query.
- A Prompt step wrote a link for every name it was handed. The owner's
  Web search step passed on three rescues by name and three addresses;
  the Prompt step after it, asked for "name + short description + url
  link", gave five links, and three were in nothing it had been shown
  (`fluffbuddies.org/ragdolls`, a Yolo County SPCA page, a path on the
  breeder's site). The owner's word: "prompt giving me more info than web
  search itself (made up?)". A step with no web tool has nowhere to get an
  address, and asked for one it composes it from the name. Whether an
  address is real is not known from here; whether it was given is, so the
  executor takes out of a step's reply every link that is in none of what
  the step was given (`heldToGivenLinks` in `grounding.ts`: its own
  words, what flowed in, and everything its turn was shown or called
  with, the model's own text left out) and says so in a line under the
  reply (`linksLeftOut`), which flows on with it. Exact, as anything that
  sends a person somewhere should be: the same address, or the site or
  folder a given page is in, never a longer path on a given site. This
  computer's own addresses are let be. An address is compared with every
  scheme in it taken off, not only the first: a sign-in link copied
  exactly out of a message ("…&continue=https://…") read as made up until
  the address and what it is looked for in were stripped the same way,
  which the owner's recorded mail turns showed and no test had. Only a
  step: in a conversation the
  thread and what memory holds are given too, and a reply there is read by
  somebody. Run over the owner's 43 recorded turns that used tools and
  wrote a link, with the trace as the evidence: the step's three; it also
  named four article addresses a researcher's reply had composed from
  headlines in a conversation, which nothing acts on today. Not fixed:
  the descriptions beside those names were made up as well ("regularly has
  Ragdoll kittens", where the page said 0 available), and nothing
  checkable tells that. A reply that drops a detail from its source is the
  search step's summary, and what is handed on is that summary alone. Not
  run on the model: the check asks none. Driven in the bundle in a plain
  browser against a scratch agent and a stand-in model that wrote one
  given address and one made up: the second left out with the line under
  it, the first drawn as a link that opened a new tab. `npm test` runs
  `dist/` and does not build: a full run here passed on the build before
  the last change, and said nothing about it. The step is called
  Summarize since, and what else it states that it was not given is named
  under its reply ("A Summarize step transforms", above); on this reply
  that names nothing, because the made-up part was descriptions.
- A daily news briefing led with a cup final five months old. The owner's
  automation was Schedule, Web search ("a briefing with the important news
  for the day"), Email, and they read it as the date being ignored. The
  search was right: its first result was that morning's front page, read
  whole. In front of the step stood what memory holds, found by nearness
  to the word "news": seven facts the owner had kept weeks before, the cup
  final and a court case among them. The step's next two searches were for
  those, its reply led with the final as the news of the day, and the mail
  step wrote that up. Read `memory_block` on the turn before deciding a
  search step searched badly. A kept fact is not a finding, and the
  owner's rule, the same hour: no step uses memory but a memory step,
  whose words are what to look for. So no step of an automation is shown
  what memory holds, neither the facts nor the map of what it covers
  (`withoutMemory` on the turn, set by the executor for every step and
  read only for an assembled turn), and none is handed `recall`: left in
  a step's hands the tool is the same door. **Search memory**
  (`MEMORY_STEP` in `abilities.ts`) is the one step that reads it, and it
  asks no model: the harness looks for the step's own words
  (`memoryQuery`, a closed list of openings taken off; what flowed in
  names nothing to look for) and writes out what was found
  (`memoryFor`, `memoryAccount`), under a line that says it was kept
  earlier and is not a finding. Facts, each with what it was saved beside,
  and the conversations that match; not the graph, which is derived and
  found by nearness to anything. A pinned fact is found there by what it
  says, where on a message it rides whatever was asked. The composer is
  not offered the step and it is no launcher tile. Not changed: a
  conversation ("what is the news today?" typed to the researcher still
  has those facts on the message), a scheduled prompt that is not an
  automation, and the examples of replies the person liked, which still
  ride on a step's message. What it costs is known and not measured: a
  step that writes to Ana no longer knows from memory who Ana is, and
  every agent's step has one tool fewer than it was measured with. Not
  run on a model: the owner was using the model server, so what the 4B
  writes from that front page with nothing else in front of it has not
  been seen.
- "(link left out)" five times in a news briefing, and the owner asked
  why. The check was right: the step had written
  `bbc.com/news/world/europe-7345678` for every story and fetched one, a
  404. It had nothing else to write. A page read as text is headlines
  with nowhere to go: the search's own reading of its top results was
  text alone, and `browse` listed a page's links as numbers to follow and
  never their addresses, the first forty in document order, which on a
  front page are its menus; the main stories, each one link round a
  headline and a summary, were dropped for their length. Asked for "a
  link to the news", a model with no address composes one. So the address
  is given: under each page a search reads, and under a page fetched by
  name, the links whose words stand in the text shown (`linksNamedIn` in
  `tools/web.ts`: four words or more, an address short enough to copy,
  six a page), and in `browse` each link with its address, the links of
  what was read first, a card named by its headline. Not shaped like a
  search result, which `sources.ts` would read as one. The same look at
  `browse` found two front pages read as nearly nothing: the "article" was
  the first `<article>` on the page, a 96-character inflation widget on
  one site and a 15-character card on another, so one article counts as
  the page's only when it holds a third of it. Replayed on the 4B through
  a scratch agent on a second copy of the model, the owner's step and one
  that names the BBC front page, once each before and after: before, the
  links were words or were removed; after, five real addresses each, every
  one on its own story. Two requests, once each. What it costs was not
  measured: a search over front pages is about a quarter longer, a page
  read by `browse` about a third, on every researcher turn, and nothing
  but those two steps was replayed. The same replays showed what is not
  fixed: the owner's step, run twice more, once listed five outlets and no
  stories and once pinned the BBC's stories on Reuters and the Wall Street
  Journal, and a description said "June 2024" where the page did not.
- "Links in websearch but not in email." With the addresses given (entry
  above) the search step's reply had five stories, each with a title, a
  description and a real link, and the Email step after it, whose whole
  instruction was "send to" an address, wrote "Here is a summary of recent
  news events" and five sentences: no title, no link. Nobody asked for a
  rewrite. A mail step that says only where to send (`saysOnlyWhere` in
  `pipelines.ts`: the verb, at most a word for what was handed over, and
  addresses) now carries what flowed into it as the body, word for word:
  the executor hands it to the turn (`TurnOverrides.carry`) and the body
  of the model's `send_email` call is written over before the tool runs,
  as an app-open is marked. The model still makes the call and picks the
  subject; the address is checked as in any step; the trace keeps the
  model's call and the tool's result shows what was written. The grammar
  is closed and narrow because a match takes the body out of the model's
  hands: one word of what to write and it is the model's as before, and
  `mail-compose.test.ts` holds both lists. What goes is the reply with
  the harness's own words taken out: the notes it put under the step
  (`withoutNotes`, read back by the shapes `linksLeftOut` and
  `notGivenLine` write, so a change to either is a change there) and the
  "(link left out)" marks, with a line that was only a mark's label
  (`withoutLinkMarks`). The first carried briefing went out ending on
  "[A link was left out of this reply…]". They are kept beside the
  message instead (`messageNotes`), for the person. The step's own closing
  note ("Note: all titles are derived…") was the model's and went too,
  until the next entry. Not run on the model: the test scripts the call. The sending note
  in the editor was also on the Send email step alone, and the owner's
  step is the Email one; it is on both now.
- "The step ended and no message was written", after 86 seconds, on the
  owner's briefing with the step set to send. The mail step said only
  "send to" their address. Its turn searched the mailbox for "new", read
  the briefing it had sent an hour before, and then wrote its call out as
  text, `send_email( to="…", subject="…", body="…" )`, which no recovery
  reads and none should: a call written as a sentence that ends in mail
  is not made for the model. The subject it had settled on was "Urgent:
  New Developments in National Security and Public Safety", from one
  story, and the owner asked for "Morning brief or something like that"
  and whether the step had a subject to set. Nothing in that step was a
  model's to decide. Who it goes to is written on the step, what it says
  flowed in, so the harness writes the message (`writeDraft` and
  `placeDraft` from the executor, ahead of the step's turn) and no model
  is asked: only when the step says only where (`saysOnlyWhere`),
  something flowed in, and an address is written on the step
  (`addressesOnStep`); anything else is the turn as before, with the body
  written over (`carry`). The subject is the step's own (`subject` on the
  node, a person's field like `account`: never the composer's, stripped
  from examples, dropped by a described change, one line, mail steps
  only), or with none set the automation's name and the day
  (`stepSubject`; the day because a mail client threads a daily message
  of one subject into one conversation). Set on a step whose body a model
  writes, it is written over the model's subject (`TurnOverrides.subject`).
  The message says how it was written (`CARRIED_WHOLE_NOTE`). What that
  step lost: it records no turn, so nothing of it is in the trace, and it
  is not shown the examples a turn is. `step-send.test.ts` counts the
  model's requests for it (one, the step before's). The owner's next
  message was "subject is required", so a step that writes a message is
  not saved, and a canvas is not run from the editor, without one
  (`subjectMissing`, asked by `savePipeline` and by the canvas's run route
  when no conversation started it; `--subject` in the terminal). Which
  steps is the executor's own reading (`stepWork`): a Send email step
  always, an Email step when its words ask for a message. Not in
  `validatePipeline`, which stands in front of every run: an automation
  saved before this and a draft run from a conversation's card have
  nobody to type one, and keep `stepSubject`'s. Not seen: the Subject
  box in any window, and a real send of a harness-written message.
- "Enio notes all over chat responses." Enio's own model closes an
  answer with a paragraph about the answer: "Note: The above entries are
  derived directly from the provided news sources.", "*Disclaimer: This
  information is based on publicly available data…*". Nine of the owner's
  researcher answers in eleven ended on one, and a step's went on into the
  message the next step sent. Their rule, said of the harness's notes an
  hour before and then of these: out of the reply, kept with Enio for
  whoever opens how it was written. So a closing paragraph the model
  itself labelled a note is taken off the reply once it is settled
  (`closingAsides` in `asides.ts`): out of what the turn returns, the
  stored message and the thread the next turn reads, which is the shape
  the next reply copied. It is kept as an `asides` step of the trace
  (bookkeeping, so a retry after it is still asked again), offered shut
  under the reply in the window, live and when the conversation is opened
  again, and carried to a message the step after writes
  (`messageNotes`). Five things not to undo. A closed shape at the end
  only: the label is the model's own mark, nothing judges what a note
  says, and one that mattered ("some links were not accessible") is a
  press away. Never the whole reply, never past a length a note has,
  never a cut that leaves a code fence open. Only Enio's own model and
  never a reply the harness wrote. Only when the stored message is that
  reply, so the trace and the transcript still agree word for word. And a
  window that drew the reply as it streamed is told which paragraphs to
  take off (`onAsides`), where a held reply goes out without them. Run
  over the owner's 199 replies of a fortnight it takes seven notes off
  six, each a "Note:" or a "Disclaimer:". Not done: a line in any prompt
  telling the model to write none (it changes what every agent reads, and
  a line there has not held on the 4B). Not taken: a note in the middle of
  a reply, one on a cloud turn, one in the terminal's chat, which prints
  as it streams, and a Summarize step set to a cloud model. Not seen on
  the model: whether replies stop ending this way once the thread no
  longer shows it.
- A news briefing arrived as a paragraph about what the results lacked,
  two links, and "(No specific link provided)" three times. The owner:
  "too much overhead explanation", "too many missing links", "it should
  comfortably find 5 news". Three causes, read off the step's trace. The
  search was the step's whole instruction ("Create a briefing with the
  important news for the day… create a summary -title -short description
  - link to the news"), which the engine reads as a search for briefings:
  four services that make them and one front page, three stories in all.
  One of those headlines ran past the 120 characters a listed address's
  label could be, so it had none, and asked for a link the model composed
  one that never ended; the reply was called degenerate and asked for
  again, and the second was the account of what was missing. So a request
  for the day's news that names no subject is searched for as that
  (`daysNews` in `followup.ts`, `NEWS_QUERY`): a closed vocabulary of the
  words such a request is made of, and one word from outside it ("Tesla",
  "sports") leaves the request searched as typed. Not the instruction
  with its opening taken off, which was tried on the engine and returned
  five articles ranking outlets by trust. The trace says the harness
  chose the query (`seed_query`). A headline's label may be 200
  characters. And testing it found the third: DuckDuckGo turns a caller
  away after several searches in a short time, with HTTP 202 and a puzzle
  for a person, and that page was parsed as "No results for …". The model
  then searched five more times in eight seconds and answered that the
  date was "outside the scope of available data". A turned-away search is
  told apart (`turnedAway`), said in the tool's result with what it does
  and does not mean (`SEARCH_TURNED_AWAY`), and no search is sent for
  three minutes after one. A replay that searches the real engine is a
  dozen searches in a minute: stand the engine's answer in
  (`scripts`-style, the pages still read from the real sites) or the
  replay turns the owner's own Enio away with it, which this one did.
  With the query right the reading was still wrong: three front pages
  read as articles are menus and links to video players, so the model
  opened five front pages itself, forty thousand characters, and its
  reply ran into "EPA EPA EPA…" to the token ceiling, which the loop
  check, a count of repeated sentences, read as one sentence. A search
  for the day's news now reads each front page as its stories
  (`headlinesOf`, `readFrontPages` in `tools/web.ts`: headline, address,
  the line under it, five a page from four outlets, a summary line kept
  only with the card it is in), and one word said over and over is a
  loop (`looksDegenerate`). Replayed on a second copy of the 4B, the
  engine's answer stood in and the pages real, twice: five stories with
  five addresses off the list and nothing browsed. Both first answers
  added detail no page had and were withdrawn by the check for names
  with no evidence, so a briefing is two answers. And the owner asked for
  the search to be the browser's: with no provider set, a search is made
  in the agent's own Chromium on Bing (`browserSearch`), through
  `renderPage`, which carries no cookie and no login, and the plain page
  is the fallback (`ENIO_SEARCH_BROWSER=0` for the plain page alone).
  Bing because of one try each that hour: Google answered with a CAPTCHA
  and DuckDuckGo's own site with nothing. Nothing answers a check for a
  person. Under node's test runner the browser search is off unless
  asked for, so no suite opens a browser on the web.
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
  that varies by turn goes last or on the message. What varies by turn
  (what memory holds, the facts recalled, the examples) was the larger
  half: it sat after the role and before the tools and the conversation,
  and on the owner's install three turns in a row were 3,800 to 5,500
  tokens read afresh, 11 to 17 seconds before a first word. It rides on
  this turn's message now, in front of the person's words
  (`turn-context.ts`), at the model boundary only: the stored conversation,
  the trace, the fold's count and every check that reads what the person
  said have the text they had, and a cloud turn is sent as before. An
  attached file stays in the system message. It was shipped before it was
  replayed: every agent's use of memory was measured with the facts in the
  system message, `ENIO_NOTES_IN_SYSTEM=1` is the way back, and
  `scripts/reuse-bench.mjs` runs one conversation both ways and prints
  each request's tokens, how many the server had already read, and the
  replies, which are what to read. A slot is not a conversation either:
  the server keeps one entry per request it answered, a message is three
  or four requests, and with fewer than four slots the agent's entry is
  gone before the next message looks for it (`promptCacheSlots`). With
  four the router's was the one gone: half the owner's messages make five
  requests or more, the server drops the oldest whatever its size, and of
  42 router requests matched to its log 25 were read whole again, about
  three seconds each where a reused one took half a second. The floor is
  eight now, with the byte cap as what bounds memory, and the one sentence
  of the router's prompt that changes (who handled the conversation so
  far) is said last and no longer ahead of the examples, where a change of
  agent had two thirds of the prompt read again. Asked both ways with an
  agent named, 88 requests once each on the 4B with the built-in agents:
  82 right before, 83 after, three answers differing; `routing.test.ts`
  holds the order. Not measured: the server's memory with eight slots
  over a long session, the owner's own menu of agents and apps, and how
  often the router's prompt is found again in real use (read
  `~/.enio/model-server.log` against the `router` steps for that). And do
  not replay against the server the owner is chatting with: their 30 to
  48 second turns were this session's replays on the same port.
- Stop in the window stopped the window. The stream was closed and the
  turn went on to its end: the model wrote a reply nobody was reading and
  called whatever tools came next, and the person's correction waited
  behind it on the one model server. The chat route now treats a stream
  closed before it was finished as a stop (`hungUp` in `server.ts`), and
  the watched model call looks for a stop on a clock and not only as text
  arrives, because the read of a long request is the larger part of a turn
  and says nothing. A stopped turn stores no reply of its own and records
  no trace; the route stores the part the person had been shown, which is
  what the window keeps and sends back as the thread. A tool already
  running finishes. Checked on a scratch agent against a stand-in model
  that reads for a second and a half: cut while words arrived and cut
  before the first one, the model's request was ended both times. Not
  checked: that mlx-lm stops generating when its caller hangs up during
  the read, and Stop pressed in the real window.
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
- The preflight answer listed GET and POST while the window had grown
  thirty-odd DELETE, PATCH and PUT calls. A browser asks before any
  request that carries the token and refuses a method the answer leaves
  out, before a byte is sent: "Failed to fetch" in the page, nothing in
  any log. It was found by serving the window to a plain browser to look
  at it on a phone's width. The list is `ALLOWED_METHODS` (`cors.ts`) and
  `cors.test.ts` reads the window's sources for the methods it sends. It
  is not a boundary and widening it grants nothing: the token is. The
  test was then blind in the way it was written to catch: it read
  `method: "PUT"` as written, and `lib/apps.js` passes its method to a
  helper, `json("PUT", …)`, so of everything that file sends only its
  DELETE was seen. Nothing was refused, because the list already held
  them. It reads the helper now and fails if the helper stops naming them.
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
- Two apps called Books made a question that never ends. The second
  draft's id was stepped to `books_2`, so nothing collided and Add went
  through; then "Which app is this for: Books or Books?" came back for as
  long as it was pressed, because each button names both. An id stepped
  until it is free says nothing about the name beside it. Equal names are
  refused at Add and at Put back (`nameIssues`, `sameAppName`), compared
  with case, spaces, hyphens and underscores taken out. The loader has no
  such rule, so a folder copied in by hand can still do it. A name that
  only contains another's ("Work contacts") is allowed: telling those
  apart is the picker's work.
- A name with no plain letter in it gave the app the id `app`, which any
  message saying "app" named, and its fields `field` and `field_2`, which
  was all the keeper was shown of them. A slug of nothing is still a word
  somebody says. The id is `app_<hash>` now, and a label that makes no id
  is shown beside it (`hinted` in `tools/records.ts`), for those labels
  only: printed beside every id it rewords Follow-ups in the prompt
  `app-bench.mjs` measured.
- Three requests about a draft answered 200 and should not have. A body
  that could not be read made a blank draft. A save with more notes than fit
  left a draft too large to read back. And a design with 12,000 date
  fields held every request for about twelve seconds before it was
  refused (the code timed, no model in it). A request is refused by count
  before it is made whole (`tooMany`), a body that cannot be read is a
  refusal (`sentBody`), and notes are capped where they are kept
  (`keptNotes`).
- A key that walked out of the kept folder
  (`recipes-x/../../../../elsewhere`) moved a folder from outside in as
  the app, and the test for the pattern that stops it passed without the
  pattern. So did one about a shared app under another id. Take the line
  out and watch the new test fail before trusting it; both of these were
  found that way.
- Put back, after a folder had been moved by hand, showed the other
  folder's rows, and every save then failed with "attempt to write a
  readonly database": the data file was still open from before. The route
  closes every open data file first (`closeAppData`).
- A view spoke for two fields. With a home team and an away team both
  pointing at teams, "Teams with no match in 30 days" listed a team that
  had played away the day before. The label says "as <field>" whenever
  more than one field points at the thing; a view for each would need the
  field in the view's id. Of the same kind: "needed" on a Yes / no made
  "no" impossible to save, so it is never kept. And the rule that a second
  row of one title is a change to the first read only `text` titles, so a
  subscriber called by an Email was filled in as a second one; it is
  every one-line title now. That is also why a thing with no name is
  entries and is never called by a long text: a second "Starbucks" has to
  be a new expense.
- One edit during a save ended saving for the session. The save's promise
  had finished before the line that held it was assigned, so the mark of a
  save in flight was never cleared. Put the mark down first and clear it
  only if it is still the one (`AppEditor.jsx`). Two more of the
  keyboard's, in the same file: in a confirm Keep holds it and never
  Discard, and a button taken away or switched off under a press gives it
  to the status line, not to the next button. The Return that asked is as
  often still on its way, and a Return meant for Cancel must not land on
  Draft and send the text again.
- `repairJson` rewrote what was inside strings. One trailing comma
  anywhere sent the whole reply through the mend, and a choice whose
  options were "None", "Mild" and "Severe" was stored with an option
  called "null"; "True or False" became "true or false". No note and no
  issue, because the result parsed, and a file written by a tool call lost
  the Python in it the same way. `mendOutsideStrings` (`model.ts`) copies
  every quoted span through as it came, once, for every caller. The
  closing fence is cut with `endsWith`: `/\s*```$/` starts again at every
  character of a run of white space, and held the whole process for 21
  seconds on 100,000 characters of it (the regex timed on text written by
  hand, not a model's).
- A piece of a cloud key was shown in an error. A streamed error was cut
  to length and then scrubbed, and a key that lay across the cut was no
  longer the whole key, so nothing matched it and what was left of it was
  shown as the run's error. The same text as an HTTP body had been
  scrubbed correctly, which is why it went unseen; a hand-off had the same
  hole. Take the key out, then cut (`callApi` in `cloud.ts`), never the
  other way, and cut only where the key is held.
- The test that no tool sends to a cloud model passed with a tool sending
  four ways: a dynamic import in backticks, a tool importing the sender, a
  tool taking it off `await import`, and `cloud.ts` exporting it under
  another name. It read import lines. It reads the bare word now, wherever
  it stands, and walks everything a tool, a turn, an automation or a
  schedule can reach, and it first asserts that it found more than a
  hundred sources: `npm test` runs the copy in `dist/`, and a walk that
  came back empty would pass everything. A file that only names a sender
  in a comment is on its list too, which is the price of a list nobody has
  to reason about. The walks for a change to an app
  (`app-revise.test.ts`, `apps-routes.test.ts`) are held the same way.
- The page stays open while a model writes, and three things were lost to
  that. A burst of typing was not yet saved when the answer came, so the
  answer went over it, and the one line that said so was wiped by the next
  key: what is typed while a model writes is saved at once, and an answer
  for a draft that moved is held. The description lived only in the
  editor's state, so leaving, a failed draft and reopening all came back
  to an empty box: it is kept by a write of its own that names no revision
  and moves none, because as a save of the design it would make the answer
  late. And words typed in the box after the press were written over by
  the text the model had been sent (`describedNow`). The agent's half is
  held by `app-author.test.ts` and `app-describe.test.ts`; the window's
  half is in no test and was driven against stand-in models only.
- A reply that parsed was taken for an answer. The prompt's own shape
  given back was a finished draft named "<a short name for the app>".
  Asked about one thing, a reply that gave the whole app again was read
  for its first thing, and invoices came out with the client's Name and
  Email. And `time` was read as a date and time, after which the form
  refused "25:30" and "45 minutes". Each was a draft with no issue on it.
  A placeholder is kept as nothing (`GIVEN_BACK`), a thing is found in the
  reply by its name (`fieldsReply`), and a word that could mean two kinds
  is text with a note.
- A failure was said where it was not known. "What's the weather",
  answered with no things exactly as the prompt asks, ended on the
  sentence that blames Enio's model and points at a bigger one. An HTTP
  500 from a running server said to check that it is running. And with one
  `try` round the asking and the saving, a draft folder that could not be
  written was "did not answer" of a model that had, and a provider's paid
  answer was thrown away under a file path. Each of the five sentences is
  chosen where its cause is known (four in `fromEnio`; no answer at all is
  said by its caller), the asking and the saving are two tries, and an
  answer that cannot be saved is held under fixed words. The window shows
  the sentence it is given and assumes nothing about which it is. The
  sentence for "nothing to keep" then told the owner to say what to keep
  track of, for "an app that gives me Good morning in a random language
  every morning": right about the description and no help with it. A
  second sentence was added that sent the person to Automations, and the
  owner's answer was that this is still an app: "the app owns an
  automation, that is it, we already have everything we need". So a
  description of something that happens (`HAPPENS` in `author.ts`, a closed
  grammar read only after the model has twice found nothing to keep) is
  drafted as an app that keeps nothing and does one thing ("An app that
  does something owns an automation", above).
- The first app that only does something ran as a step that read
  'randomly gives me "Good morning" in different languages (random) every
  morning', answered "I don't have the capability to run a routine that
  triggers randomly every morning", and the page then said "Daily at 8:00
  AM." above that reply. Two faults. The model had been told to leave the
  when out of the instruction and gave the description back with its first
  words cut, so the when is taken out by the harness (`oneTime`), by the
  same words the schedule is read from. And the window turned the schedule
  on after the first run that finished, where a refusal is a finished run.
  The first fix made turning it on a press allowed only after a run, and
  the owner declined that as well: Run now runs it now and says nothing
  about the schedule. The schedule is on from Add and has its own
  button. A sentence that says when is an
  instruction to schedule something, to a model reading it as a step. What
  a person types in the editor's box is run as typed; the line over the box
  says to leave the when out.
- The top bar's buttons and the message box could be pressed while Enio
  was still starting, and each opened a panel that asked an agent that was
  not there yet. They are not drawn until Enio has come up once (`loaded`
  in `App.jsx`); the strip itself stays, because it is what the window is
  dragged by. Once, not `backendReady`: an agent that misses two probes is
  reported gone for a moment, and the bars must not blink out mid-session.
- An automation with no schedule was deleted by one click on its bin, and
  a scheduled one by a second click whose only warning was a tooltip. Every
  delete of an automation asks in a dialog now, saying what goes with it
  (its schedule, its runs), with the keyboard on Keep: the dialog deleting
  an app has. A delete that takes runs and a standing job with it is not a
  one-click act because it has no schedule today.
- A plan opened in the editor showed an empty canvas under "1 step". The
  canvas library draws a step hidden until it has measured it, and hands
  the measurement back as a change; for a plan the editor let only
  selection through (so a step could not be dragged or deleted from the
  canvas) and built new step objects on every render, so whether the
  measurement survived was timing. It had worked when first driven. The
  two kinds a plan's canvas may change by itself are a list now
  (`PLAN_CHANGES`: selection and size). A filter on what a library reports
  is checked against everything it reports, not only what was meant to be
  stopped.
- One press was up to eight answers of 1,500 tokens with no deadline, on
  the server the person chats on. The client puts no timeout on a request,
  so a model server that took one and said nothing held the press, and
  every turn waiting behind it, until somebody cancelled. Each question
  has a ceiling of its own, and a press has one deadline of 90 seconds
  however many questions it asks, for a draft and for a described change
  alike, ending on its own sentence.
- The bench's judge called bad drafts sound and a good one unsound:
  expenses with the prompt's "<first option>" as a category, books called
  by their stars, a mileage log with no destination (it found "to" inside
  "Customer"). A judge that needs the model server to run is one nobody
  runs. It is a module of its own (`scripts/build-bench-judge.mjs`), held
  by `build-bench.test.ts` to drafts and forms written by hand, and the
  bench stops before it asks the model server anything unless
  `ENIO_BENCH_SERVER_OK=1` says nobody is chatting with it (the minute in
  the system message, above). `kindKey` is written in the author and in
  the judge: change them together.
- A field called Constructor was counted as garbage. The counts of what
  rows hold were a plain object read with `out[key] ?? 0`, and for the key
  `constructor` that is Object's own function. The count became a string,
  every `n > 0` was false, an option two rows held was removed with no
  refusal, and a removed field's values were never offered for Put back.
  `design.ts`, `drafts.ts` and `versions.ts` had each guarded that name
  with a test; `records.ts` was the one missed. A table keyed by a
  person's words is read with `Object.hasOwn`, in every file that has one.
  That left every plain `data[field.id]` read: a row with nothing under
  that field showed the person "function Object() { [native code] }", and
  the model the same in a form's account. So the id itself is never such
  a name: one derived from a label steps past anything a plain object
  answers to (`answeredByAll` in `design.ts`, so Constructor is
  `constructor_2`), and the loader refuses a hand-written app that has one.
  An id already pinned is kept, because its rows are under it.
- A row's own Undo still worked after the app was changed, and put back
  what the app no longer had: a choice the app no longer lists, a deleted
  row under a thing that had left (answered 200), and once a value that
  made Put back of its field refuse for good. The Undo handle names the
  app's version now, and a press at another version is refused;
  `undoLast` itself still puts the stored row back whole, and must. A
  handle that outlives a change to what it acts on says what it was issued
  against. Not by the clock: a row's `at` is the caller's, and the suites
  write fixed dates.
- A form left waiting in a conversation that was then deleted was still
  counted. It blocked removing an option, and blocked Undo with "Save or
  discard the form first", to a person with no card anywhere to do
  either. Deleting a conversation puts its forms away, and the ones
  orphaned before that are put away ahead of every press that counts
  forms, with nothing said because there is no thread to say it in. State
  that blocks a person has to be reachable by that person.
- The compiler moved under apps already made. Inside this one piece of
  work it changed four ways (a needed Yes / no lost `required`, a view
  over two pointing fields gained "as <field>", the fallback id gained a
  hash, a thing with no name stopped being called by a long text), and an
  app made before with one of the first two shapes read as "edited by
  hand, so it cannot be changed here" (the other two were not tried).
  That was untrue: Change and Undo refused, and a working copy already
  started had only Discard. The gate was not loosened: let through, the
  compiler's differences would be written into the app unshown. There is
  a fixture of literal bytes and the `made` stamp instead ("Every Approve
  keeps the app as it was", above). An app made before the stamp, in one
  of those shapes, still cannot be changed.
- After a field was renamed the keeper was told only its id. Notes renamed
  Review is still `notes`, and a new Notes is `notes_2`; the keeper's
  account of the app was the same before and after, so a value passed
  under the id it was shown landed under the renamed field. The label goes
  beside the id for a field or option that has gone by another label
  (`fieldHint`), and nowhere else. Whether the keeper reads it is not
  known: `app-bench.mjs` has not been replayed on a renamed app.
- The grammar that refuses a described change refused ordinary ones.
  Written to catch what cannot be done, it took "change books to have a
  rating" for renaming the thing, "put a rating after pages" for a
  reorder and "add a number for the views" for the views, and each got a
  sentence about something else with no model asked. A refusal that fires
  before the model is a wrong answer with nothing behind it. Each of those
  sentences is in the list `app-revise.test.ts` holds of what must not be
  caught. In the same file: a reply that held two changes with no list
  round them had its first taken as all of it, so a reply is one answer or
  it is asked for again. And asking in words for a removed field back
  added an empty field of that name, which then stood in the way of Put
  back, so that request has its own sentence.
- Approve said the wrong thing when the disk refused it. A write that
  failed answered with the system's own line and a full path, and the
  window showed it. A press that had written nothing said the app "could
  not be put back", and left the app filed as its own earlier version, so
  Undo reviewed nothing. And a press cut off between its files was read by
  an editor left open as "edited by hand… Discard these changes." Fixed
  words now, with the rest in the log; the three files are written back
  only when they differ (`sameThree`); and every route under a working
  copy mends first. Checked by nothing: two Enio processes on one data
  folder, and a power cut, since nothing is synced before a rename.
- Leaving the review of an Undo by Escape left its working copy on the
  app, which took Undo off the row, and Continue then opened it to be
  typed into under the undo's heading. Any way out of that review but
  Approve is "Don't undo", and an undo copy that is edited stops being
  one. Undo twice was also not redo when the change had added a thing and
  a field that belongs to it: such a field comes back as a new field, as
  the thing does.
- An entry typed in by hand was written over by the next thing said in
  the conversation. The owner's calorie tracker had one row, called "1".
  Told "I ate a banana and 20g of peanut butter", the model put the food
  under ingredients and wrote "1" as what was eaten; a new row whose
  title is already there is a change to that row, so the card read
  "ingredients: Pizza → banana, 20g of peanut butter" and was saved. The
  rule was written for "Tom Reed moved to Hooli", where the person named
  the row. Here the model did, and `said.ts` would not have stopped it
  either: it reads a name by its share of the words, and "1" has no word
  to count. A title picks a row only when the request names it
  (`titleIsTheirs` in `tools/records.ts`): a name as a reference is
  named, a day or an address as any value is said. So "I ran five
  kilometres" with today's date filled in is a new row too, where it was
  a change to whatever today's row held. Not fixed: the "1" is still on
  the new entry's card, because a line with no word of three letters is
  counted as said. That is `said.ts`, and it is changed with the bench
  replayed. Not replayed for this either: the tests call the tool with
  the model's own recorded call.
- Through llama.cpp every form came back empty. `values` on `add_record`
  and `change_record` is an object whose fields are the app's, so it names
  none, and llama.cpp writes a grammar from a tool's schema: an object with
  no field named is an object that holds none. The model called
  `add_record` with `values: {}` until the turn ran out of rounds, 8 turns
  of 23 on `app-bench.mjs`, and it read as the model being bad at forms.
  Enio's own server does not enforce a schema, which is why nothing showed
  it. The argument is now sent saying it takes any field (`toolsFor` in
  `model.ts`), on every backend but the one Enio manages (`openObjects` in
  `backends.ts`): the schema is also text the model reads, and with those
  words in the tool's own definition the 4B went from 22 of 23 to 20 on two
  passes. So the definition stays as it was measured and is opened where it
  is sent; `tools-for-backend.test.ts` holds the managed server's copy byte
  for byte. With it, Qwen4-35B-A3B through llama.cpp filled 23 of 23. When
  a model does badly on a backend it was never run on, look at what the
  server did with the request before judging the model. Not checked:
  whether Ollama, LM Studio or the Apple bridge enforce a schema; they are
  sent the open form on the reasoning that it is the true one.
- Picking a model in the menu wrote a name nobody chose into the machine's
  model file. The window had been started against a llama-server, with the
  model's name fixed at launch (`ENIO_BACKEND=llamacpp ENIO_MODEL=local`),
  and the menu still listed the MLX models on disk. A pick saved the
  choice, then failed to start a server this Enio was told not to use, and
  the revert that exists so "a bad choice cannot become what every boot
  serves" put back `currentModelId()`: the launch's name, not the file's.
  `~/.enio/model.json` said "local", and the next ordinary launch tried to
  serve a model called that. Whether a switch can be made is known before
  anything is written (`cannotSwitch` in `model-settings.ts`: a server Enio
  does not manage, or a model fixed at launch), and the route, `enio models
  use` and `switchModel` itself each ask it first; `GET /model` carries the
  sentence, and the menu and the Models dialog show it where the choice
  was. A revert restores what was read from the same place it writes to,
  never a value an override can stand in front of. Not closed: with the
  model fixed at launch, the dialog's bin will still delete the weights of
  the model the file names, because the refusal there asks what is
  running.
- "hello" was answered "Which app is this for: Calorie Tracker, Contacts,
  Follow-ups or MorningGlow?", every time, and the owner took it for the
  model they had just switched to being stuck on an old message. No model
  had been asked. A one-word message goes where the conversation last was
  (`route`, "sticky"), the last turn was the keeper's, the message named
  no app, so the harness asked which; and that question is itself a turn
  of the keeper's, so the next "hi" got it again, for as long as the
  thread lived. A route that was only carried forward, to the keeper, with
  no app said, is the generalist's now (`carried` in `agent.ts`). One word
  that names an app is still the answer to the question. When a reply
  repeats under a new model, read `turn_steps` for the turn before
  judging the model: `harness | which_app | 0 ms` was the whole of it.
  It came back a week later for whole sentences ("Okay, how are we doing
  today?", then two more), which the router routes and does not carry.
  The owner's MorningGlow had the routing example "good morning", and the
  fast tier sent all small talk to the keeper on it, at margins of 0.06
  to 0.14. An app's example that is only a greeting is no routing example
  (`appExamples`, read and not compiled, so apps already made are as they
  were), small talk has a generalist example of its own, and the question
  is never asked twice in a row to a routed message (`askedWhichAppLast`).
  The question's trace step now carries how the route was decided, which
  had to be worked out again from a copy of the apps this time.
- The Models dialog's rows ran out of its right edge the day one model's
  description was longer than the dialog. Each description is one line cut
  with an ellipsis, the dialog is a grid, and a grid item is never
  narrower than its longest unbreakable line: the longest description set
  the width of every row, and the badge, "switch" and the bin went with
  it. The sections are `min-w-0`. It was checked in a browser with the row
  in its other state (the wrapped "needs llama.cpp" sentence), which is
  why it was not seen: look at a row in each state it has.
- "Build me a todo app" came back as a Vite and React folder, and a
  click on it in Assets opened a blank browser tab. Anything with an
  index.html was an "app", and an app's page was opened from disk; this
  page is the dev server's template and loads `/src/main.jsx`. What makes
  a folder a project is on disk (a toolchain's file, or a script loaded as
  a module from a file), so `describe` in `assets.ts` reads it and calls
  the asset `code`, and a click opens its folder in the code editor. The
  same request found that "Edit in…" opened one file as a lone tab: a file
  of an asset that holds several now opens with its folder
  (`editorFolder`), stepped into the one folder the model wrapped
  everything in, because that is where `package.json` is. The folder is
  worked out from the resolved path and never taken from a request. Enio
  does not install a project's packages or start its server: that is
  model-written code and a download run on a click, and it is not built.
  Only VSCodium's launcher was run with a folder and a file.
- "Source: ." stood under a reply. The coder has no `list_dir`, so
  `read_file` on a folder answers with a listing, and every `read_file`
  with a result was cited as a file that was read. A listing hands over no
  content, which is the reason `list_dir` is not a file tool; the same
  holds when the listing comes from `read_file` (`folderListing` in
  `sources.ts`, held to the real tool in `assets.test.ts`). It had listed
  "." looking for what it had just written, which is the next entry.
- The coder wrote an app and could never build it. A file with no stated
  home goes into the turn's folder in the store, and a command ran at the
  workspace root: `cd app && npm install` was refused (`cd` is not on the
  allowlist), `in: "app"` was refused (no project is open), and `npm
  --prefix app install` found no `package.json`. Three rounds, then "I did
  not verify the build", with nothing wrong in what it had written. With
  no project open a command now runs where a bare file name is already
  looked for: this turn's folder, else the newest thing the conversation
  made (`commandFolder` in `assets.ts`); `in` is a folder inside it; and
  `cd <one relative folder> && …` is read as `in` (`leadingCd`), the rest
  still held to the allowlist. `cd` itself stays off the list. The result
  ends with `[ran in …]`, under and not over, because a failure is read
  off its first words (`verifyFailed`). What moved for the model: in a
  conversation that has made anything, a bare `ls` shows that folder and
  not the workspace. Not done: verify-after-write still looks for a
  `package.json` at the workspace root, so it does not fire for an app in
  the store. Not replayed on a model: the tests make the owner's three
  calls by hand.
- A reply said the app was in `assets/2026-12-09-1936-react-todo-app/`
  and a terminal could not find it: that is the path as the tools address
  it, relative to the workspace. The model keeps those paths, because
  they are what its tools take; the window shows the folder in full under
  the reply, from the agent (`GET /computer/apps/folder`), and a click
  copies it. That same folder was in no list. The model had written every
  file under a dated store folder of its own naming, a store path is
  accepted as written, and a folder with no origin is not an asset. A
  folder a turn creates in the store is now that turn's asset whoever
  named it (`assetFileWritten`).
- "Do I need to recompile, or is it hot reload?" took 191 seconds and
  rewrote the app. The coder answered correctly in steps, each with its
  command in a fence of one line, and the check for code written into a
  reply instead of into files counted five fences as five files: the
  answer was withdrawn, the model was told to write the files, and it
  wrote all six again into a folder inside the app. Asked again, it
  answered the same way twice and the turn ended on "I wrote that code
  into the reply". A shell's fence is a command for the person and a
  one-line fence with no language is a value to copy; neither is counted
  as a file (`narratesCodeInsteadOfWriting`), and a long script is still
  caught by its length. The owner's reply is the test.
- "Fixed `index.css`" stood over thirteen lines of CSS that were never
  written, and the owner's next message was "still not loading CSS". The
  count of fences had caught that shape only when the `npm run dev` under
  it made a third; with a shell's fence no longer counted (entry above)
  it went through. What makes it the failure was never the count: the
  reply says a file is done and the turn wrote nothing. A block of code
  under a line that names a file and says fixed, updated or written is
  read for that (`filesShownAsDone`), unless the file on disk already
  says the same (`holdsAlready`), which is an account of an earlier turn.
  Run over the owner's ten replies of that evening it withdraws the four
  that claimed a write and none of the others. Not fixed: why the model
  does it so often. After a real write its honest reply is "✅ Updated
  `main.jsx`" over the code, the thread reaches the next turn as text,
  and the next reply has that shape with no call behind it: four turns of
  eight. That is the keeper's lesson ("An earlier form is shown to the
  keeper as the call it was"), and the fix is the next entry but one.
- "Make delete button red" came back as all of `App.jsx` and all of
  `index.css` in the reply, each under a comment that was its path, 102
  seconds of writing. Sent back to make the calls, the model said "I have
  now correctly written the updated files" and called nothing, and the
  turn ended on "nothing was created" with both files on the screen. A
  block of code whose first line is a comment that is a path and nothing
  else is a `write_file` call written out as markdown, so when the retry
  has written nothing the harness makes those calls (`filesNamedInReply`,
  at the floor of the turn) through the tool itself, and the reply is its
  own account of what was written. Three things not to undo. Only over a
  file that is there, with text long enough to be all of it
  (`replacesWholeFile`): a piece of a file under the file's name must
  never replace the file, and where a new file belongs is the tool's to
  decide from a call. Only a path with a folder in it, and a path named
  twice is not taken. And only after the retry: a retry that writes is
  left to it. The model's own "✅ Updated" text is not kept as the reply,
  because it also says what was not done. And only a file the turn read
  before the reply that holds it (`readThisTurn`), which is the fourth
  thing and was found by running it: replayed on the 4B in the owner's
  thread, 14 turns of 14 ended on this write, and what was written was
  the file as the model remembered it. For "change the heading to My
  Tasks" an `App.jsx` of 87 lines became one of 162; four of the five
  kept imported `./App.css`, which the project never had, and the
  stylesheet went from 154 lines to 108. An app that does not build is
  worse than "nothing was created", so written unread it is left unwritten
  and the floor says so. What that costs is in the next entry.
- The coder is shown its earlier writes as the calls they were. A thread
  reaches a turn as text, so an evening of real writes was fifteen replies
  reading "✅ Updated `App.jsx`" over the code, and the next request was
  answered in that shape with nothing called: on the 4B, in the owner's
  own thread, the first response was prose of 5,000 to 8,000 characters
  in 14 turns of 14. `writesAsCalls` (`earlier-writes.ts`) turns each
  earlier turn whose `write_file` or `edit_file` is in the trace back into
  that call, its result, and the reply with the repeated code taken out,
  at the model boundary and for the coder only (`earlierAsCalls` in
  `agent.ts`). With it a small change is a small edit: the heading is one
  line changed, right, 6 turns of 6, and "make delete button red" is one
  `edit_file` in 35 to 82 seconds where it was two files pasted in 100.
  Four things not to undo. A turn is matched to the trace by its question
  and reply word for word, and one that is not stays as text: a call the
  model is shown has to have happened. Newest first, whole turns, within a
  tenth of the context budget, because the fold counted the thread as text
  and does not see what this adds. The result shown is the tool's own
  first line. And it changes what the coder reads on every turn after a
  write, so replay before touching it: the script and its runs were kept
  in a scratch folder and are not in the repo, which is a gap. Not fixed
  by this, and measured: a larger change ("add a button that clears the
  completed todos", "show how many todos are left") was still the whole
  file pasted from memory, 12 turns of 12, and with the rule above that
  turn ended on "nothing was created" after two minutes where it used to
  end on a rewritten file. Reading the files for the model and asking
  again was built twice and taken out: with its first answer in view it
  said "I have now added the button" and called nothing (2 of 2), and
  with the answer hidden the same (6 of 6). And the red delete button was
  not red: the edit styled a `delete` class without looking at `App.jsx`,
  where the button has none, and the reply said it was done. The next
  entry is what moved both. One thing about every count here: the same
  request on the same build came back with the same first response,
  character for character, so "6 of 6" is two requests three times and
  not six samples.
- With the folder open as a code project and its files read before the
  first word, a larger change is made, slowly, and what is not made is
  said. Eight requests on the 4B in the owner's thread, once each, the
  project open ("A code folder Enio made becomes a project", above): the
  files ended right in six. The heading was one line edited in 59
  seconds. The delete button is red, by the rule the button really has;
  the Add button is Create; the heading is centred; the page is dark; and
  the button that clears completed todos works, where before the project
  those were pasted from memory and nothing was written. Three things
  that count against it. The first response was a call in one turn of
  eight: the other seven answered in prose, were sent back, and then
  wrote the whole file with `write_file`, so the median was 219 seconds
  and the clearing button took six minutes and rewrote the stylesheet
  too, dropping one rule and adding a selector that matches nothing.
  Reading the files gave the model the file as it is, and did not make it
  edit. Two requests changed nothing, and that is where three checks came
  from, each a reply that stood before: "I have now updated the CSS" over
  a snippet with nothing called (`changedNothing`, the coder's own, since
  the general check for a claimed action has no verb of editing); two
  files written back exactly as they were, which counted as the write
  that was owed (`SAME_AS_BEFORE`, said in `write_file`'s own result and
  not counted); and a reply saying `App.jsx` now wore a class in a turn
  that wrote only the stylesheet (`filesSaidChanged`). Each sends the
  turn back once and then ends on a sentence that says which file is as
  before. And a turn sent back to write answered "then say which path you
  wrote" with the path in brackets as its whole reply, three turns of
  eight; that reply is now the harness's "Wrote `index.css`."
  (`onlyPaths`). What the model reads is fragile here: with the project
  one folder higher, the same two requests opened with a call and took 67
  to 145 seconds, and one of them was the wrong change. Not replayed: the
  path-only reply, and the check for another file, which stopped
  happening once the prompt moved and is held by tests on the recorded
  reply alone. The replay is still a scratch script.
- "Launch the app for me", after an evening of the coder building a React
  app, went to the operator: launching an app is its work, and the router
  is shown the message and not what the conversation made. The operator
  said it could not, then wrote out a plan to open Notes and type "milk,
  eggs, bread", the example from its own prompt. Which app was meant is a
  fact the harness holds, so a closed grammar reads the request
  (`asksToRunMade` in `run-made.ts`: launch, run, start, serve or preview
  "the app", "the server", "the project", "the site", with nothing naming
  it) and a lookup in the asset store says whether this conversation made
  a code project; then the turn is the coder's and the router is not
  asked. The owner's second try was "launch the todo app for me", which
  the first grammar left alone as a named app, so words before "app"
  are allowed when they are the made thing's own: its folder, its title,
  the request it was made for (`madeCodeWords`).
  "Open" is not a verb of it and a named app is left alone ("launch
  the Notes app"); `run-made.test.ts` holds both lists, and a miss costs
  nothing. It picks who is asked and runs nothing: Enio still does not
  start a project's server on its own. What the coder then does with the
  request has not been seen on the model.
- The coder said "I will now launch the todo app" over the commands for
  it, twice, called nothing, and the turn ended on 'Say "propose a plan
  to …" and I will write out the exact steps', the operator's floor, from
  an agent with no plan to propose. Asked, it could only do the same
  again. An agent without `propose_plan` now ends on the commands it
  wrote, said to be for the person to run, with the claim taken off; in
  the window each has a To terminal button. Not fixed: the coder does not
  call `run_command` in the background for this, and has not been made
  to. Enio starting a project's server is still not built.
- Enio was sent a quit and stayed up overnight on "npm is still running
  in the terminal". The question was written to be skipped for a signal,
  by handlers for SIGTERM, SIGINT and SIGHUP that never ran: Electron
  takes those three itself and turns each into an ordinary quit, so the
  `kill` raised the question, and the Sync dialog then held the main
  process, which is the one that hears signals. The question is the
  non-blocking form now, and `kill -USR2` is the quit that asks nothing
  (`desktop/main.js`). The mechanism was run alone in a scratch Electron
  window: USR2 with the question up takes it down and quits. A handler
  for a signal is checked by sending the signal.
- Enio was quit and the model server stayed, loaded, with no window and
  no agent. The window counted its own agent as "another Enio using the
  model" and left the server for the agent to stop on its way out; the
  agent and the wrapper were ended in the same moment, each read the list
  of users with the other still on it, and neither stopped it (the agent
  also aborted in a native teardown, "mutex lock failed", which is not
  fixed). The window leaves out both of its own children now and stops
  the server itself unless a process it did not start is using it
  (`stopBackends`). The list is read and written back by each process
  with no lock, so two terminal sessions leaving at once can still do
  this. Not seen fixed in a real quit.
- The terminal's last line was cut off at the bottom of the window. The
  padding was on the box the terminal is drawn in, and the fit takes that
  box's whole height for rows. The padding is on a box round it now
  (`TermView`). Measured in a plain browser; a fit is not something a test
  here can see.
- The window said "Model server stopped unexpectedly (code 0)" on every
  model switch, for as long as the new model took to load. A switch stops
  the server the launcher started, on purpose; the launcher saw its child
  exit and nothing answer on the port, and called both a crash. With a
  45-second load it read as the switch failing. The agent now says it is
  switching (`modelSwitching`, on `/ping`, a yes and nothing else) and
  the launcher asks before reporting either. A switch made from another
  process (`enio models use`) is still reported, because nothing the
  launcher can ask knows about it.
- `browse` was withheld on the owner's machine and `enio addons` showed
  the browser ticked. The Playwright package drives one revision of
  Chromium and looks for no other; the package had moved (the add-on
  script ran `npm install playwright`, the next plain install put the
  locked one back), the Chromium on disk was the other revision's, and a
  tool that can only fail is withheld, silently, as designed. The tick
  read the package's folder, which is there after any install. Whether
  the browser is installed is `browserInstall` (`tools/browser.ts`), four
  states read off the disk; `install.sh` fetches the right Chromium only
  for "browser-stale", so an update repairs a browser somebody added and
  downloads nothing for somebody who did not; and both scripts run
  `node_modules/.bin/playwright`, never `npm install playwright` and
  never `npx playwright` (`browser-install.test.ts` reads them). An
  add-on's tick asks for the thing that runs, not for a folder. It also
  meant every browser test had been skipping here: a suite that skips
  what is not installed says nothing when the install breaks.
- The record button was pressed twice quickly and the microphone stayed
  open with nothing recording. A start is two waits (the agent says a
  meeting began, then the microphone opens) and the button reads "Stop
  recording" after the first, so the second press landed where the window
  held no recorder yet. It was read as a new start, the agent refused it,
  and the window answered every failed start by cancelling the meeting:
  the one the first press had made. The same cancel ran for a press while
  the last meeting was being written up, and threw that meeting away,
  under "A meeting is already being recorded. Stop it first.", which the
  agent said of a meeting that stop refuses. And the stop was asked for
  beside the last piece of audio, not after it: asked by the browser the
  window is made of, against the real route, the stop arrived first 27
  times in 30 for a last piece of 20 seconds, and that piece was refused.
  What a press does is `lib/meeting-control.js` now, held by
  `meeting-control.test.ts` with answers the test lets go one at a time.
  Three rules: the microphone is never open without a meeting behind it,
  and goes when the agent stops holding one; a press cancels only a
  meeting that same press started; stop is asked for after the last audio
  has been answered. Anything a press starts that takes two waits has this
  shape: the button changes after the first, and the next press arrives
  before the second.
- Told the name, the transcriber heard it everywhere. The first wake word
  gave whisper "Enio" in a prompt and looked for the name in what it
  wrote: it then wrote "Enio" for "India", "Neo", "And you?", "Video" and
  a clip of typing, and still dropped the name from "Enio, what time is
  it?". A prompt moves the decoder's guess toward a word; it does not
  measure whether the word was said. The phrases are scored against the
  audio instead ("The wake word is a person's switch", above). The second
  half of the same call had its own: after a bare "Hello Enio" and a
  second of silence the decoder wrote "Hello Enio" again as what
  followed, and that was sent as the request. A phrase said back is taken
  off (`without_echo` in `scripts/wake_word.py`). Both were found by
  reading every row `scripts/wake-bench.py` prints, not its count.
- "There is nothing here to save: the plan has to have been approved and
  to have run", in red, under a plan whose three steps said done. The
  owner had Gemini do a request for one reply, the plan ran, they pressed
  **Run without asking next time**, and then **Save lesson** on the card
  under it. The first press had already kept the plan as a lesson
  (`keepFromScript`), so the card was offering a save that no longer
  existed, and the agent answered the second press as if nothing had run.
  The plan's card now tells the Learn card when it keeps an example
  (`enio:lesson-kept`), which reads its state again and goes; and a save
  that finds the newest turn's lesson already kept answers with that
  lesson (`already`), never a refusal. The same press had recorded the
  wrong count: "your own model wrote these steps" (1 of 1 without) for a
  plan a cloud model wrote. A script's lesson from a cloud turn records 0
  of 0 both ways, and the window says a cloud model wrote the steps. Two
  presses that can keep the same thing have to know about each other; a
  card drawn before the first is stale by the second.
- The operator answered with the harness's reply to a plan, and no card
  stood under it. "lets try this again, open safari and navigate to
  app.com" came back as "Here is what I would do. Nothing has run yet…
  It is waiting for you: run it…", the reply to the plan before, word for
  word with the new address, and nothing called; the owner looked for the
  card. Nothing caught it: the reading of a request to act does not hear
  "lets try this again", and nothing was promised in the future tense. A
  reply of the operator's that says a plan waits (`saysPlanWaits`: the two
  sentences only a waiting card makes true) is sent back for the call, and
  floored when the retry does it again, whatever ran beside it. That is a
  check, not the fix the keeper's forms and the coder's writes got (an
  earlier plan shown to the operator as the call it was), which would
  change what the operator reads on every turn after a plan and has not
  been replayed.
- "Put a alarm for 9.55am for me." was a plan of `menu`, `type_text` and
  `click` steps in Calendar that stopped at its second step, and the
  owner read it as AppleScript chosen over a terminal command. No script
  in it was the model's: those steps are Enio's computer use, compiled to
  AppleScript for the sheet, and no reading of the app's menus had run
  first, so the plan was a guess at a window. Read `turn_steps` for the
  plan's steps before deciding which rung failed. The fix for the alarm
  was a rung in front of all three (the harness compiles the action, "An
  alarm is Enio's own", above), which is what a reminder and a shortcut
  already had. An ordinary request with no home in a tool gets the
  window-guess, and the card looks right until it runs. Left as it was: a
  plan may still hold a `menu` or `click` step for an app whose menus
  were never read that turn.
