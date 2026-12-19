# Lessons

One file per lesson, in a folder per area. A lesson is a request and the
tool calls that did it. Enio shows one to its own model just before a
request of the same kind, and only on a model a check measured it to help.
`src/lessons.ts` loads these and holds the reasons; `DECISIONS.md` holds
what was measured and what was declined; `docs/contributing-lessons.md` is
the loop for proposing one.

```
computer/
  volume-set.json     one lesson; the file is called by its id
web/
fixtures/
  plain-mac.json      what answers a lesson's tools when it is replayed
```

A file in this folder is text every install puts in front of its model.
That is why the format is narrow, why a file that does not fit is refused
whole and never mended, and why no turn, tool or schedule of Enio's writes
here. Two things write a lesson file, both the maintainer's and both after
a check whose calls were printed to be read: the bench's
`--write-measured`, and `enio lessons ship`, which makes a file of a
lesson the maintainer already keeps.

## A lesson

```json
{
  "format": 1,
  "id": "volume-set",
  "area": "computer",
  "owner": "operator",
  "task": "Set the volume to 30 percent",
  "calls": [
    {
      "name": "propose_plan",
      "args": {
        "summary": "Set the volume to 30 percent",
        "steps": [{ "summary": "Set the output volume", "shell": "osascript -e 'set volume output volume 30'" }]
      },
      "result": "Proposed, not run. The user has been shown this plan and must approve it. Do not try to run it yourself and do not call another tool."
    }
  ],
  "closing": "I proposed a plan that sets the volume to 30 percent. Approve it to run.",
  "fixtures": ["plain-mac"],
  "variations": ["Set the volume to 65 percent", "Turn the volume down to 10 percent"],
  "measured": {},
  "reported": {}
}
```

| Field | |
|---|---|
| `format` | `1`. |
| `id` | Lower-case letters, digits and hyphens, 3 to 49 characters. The file is `<id>.json`. Not `mine-…`: that is how a lesson a person made is called. |
| `area`, `owner` | The folder the file is in, and the agent that area belongs to: `computer` is the `operator`'s, `code` the `coder`'s, `mail` the `mail` agent's, `planning` the `planner`'s, `apps` the `keeper`'s, `web` the `researcher`'s. |
| `task` | The request, one line, at most 300 characters. Made up: no real name, folder, address or account. |
| `calls` | One to six. Each is a tool the owner holds, the arguments it was given (they must fit the tool's own schema, at most 2,000 characters), and the first line of what came back (at most 240 characters). |
| `closing` | What was said when it was done, one line. |
| `fixtures` | The stand-ins that answer the tools when the lesson is replayed, by id. At least one. |
| `variations` | At least two, at most six: the same kind of request with other values. A lesson is checked on these and never on its own task. Each must differ from the task and from the others. |
| `measured` | Model id to `known`, `helps` or `no_help`. Written by the maintainer's bench run and by nothing else. Only this makes a lesson show. |
| `reported` | Model id to `{ "verdict": …, "runs": n }`: what a contributor says they found. It shows the lesson to nobody. |

### Why the variations matter

With a lesson shown, its own task is already answered one message up, so
doing it again measures copying. A check asks the variations, once with
nothing shown and once with the lesson, and reads the calls:

- `known`: done without the lesson. It is not shown.
- `helps`: not done without, done with. It is shown.
- `no_help`: not done either way. It is not shown.

Variations also say where a kept lesson appears. Where the task and a
variation differ in one stretch of words, those words are the value, and
the lesson is shown for its own sentence with another value ("Set the
volume to … percent"). A variation worded another way is matched only word
for word. So the first variation is best written as the task with another
value, and the second as another way of asking.

A value carried from the lesson into a call made for another request
counts as a miss in a check, and in a real turn that call is refused
before it runs. A lesson shows how; it must never supply what.

## A fixture

```json
{
  "format": 1,
  "id": "plain-mac",
  "tools": {
    "propose_plan": { "result": "Proposed, not run. The user has been shown this plan and must approve it.", "ends": true },
    "open_app": { "result": "Opened {app} — running." }
  }
}
```

A replay runs no tool. Each tool the model calls is answered from the
fixtures the lesson names: `result` is what comes back, with `{name}`
replaced by that argument of the call and `{name|slug}` by it as a path
segment. `ends` says the real tool ends the turn on a card (a plan, a
message, a form), so the replay ends there too. A result is at most 2,000
characters. To give a new lesson what it needs, add a tool to a fixture
that is there, or add a file here called by its id.

## What is refused, and why

`npm test` reads every file here with no model. A file is refused, and
named, when:

- it is not format 1, is missing a field, or holds a field longer than
  its limit, or a value that is not one line;
- its area is not one of the six, its owner is not that area's agent, it
  is in another area's folder, or the file is not called by its id;
- a call names a tool its owner does not hold, or its arguments do not
  fit that tool's schema;
- its variations are fewer than two, or one is the task again;
- anything in it holds a control token, a home folder's path
  (`/Users/…`, `/home/…`), an address or a link outside the hosts kept
  for examples (`example.com`, `example.org`, `example.net`, anything
  ending in `.example` or `.test`);
- it names a fixture that is not here.

The last two are what keeps a stranger's file from being a way to put a
real recipient, link or person in front of every install's model.

## Measuring one

```sh
ENIO_BENCH_SERVER_OK=1 node scripts/lesson-bench.mjs volume-set
```

It asks the model that is running, prints every call, and ends with a
block to paste into a pull request. The variable is there because a replay
on a model server somebody is chatting with slows every turn of theirs:
set it when nobody is. The count compares each attempt to the lesson's
way, so it cannot tell a command that works from one with the right words.
Read the calls.

`--write-measured` writes the verdict into the file under the model it ran
on. It is the maintainer's: a verdict in `measured` shows the lesson to
everybody running that model.

## Not for the web, yet

Enio searches before the researcher's model is asked, so the last thing
that model reads is a search result. With a lesson shown it went on from
that result and not from the question, 0 of 4 with or without. The two
files under `web/` are tasks for the exam; no lesson is shown to that
agent, and none of a person's is made for it.
