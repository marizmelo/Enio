# Contributing to Enio

Thanks for looking. Enio is a local AI agent built to work on a small
model: the default is a 4B, and everything has to hold up there. Most of
what looks like over-engineering in the code follows from that, so read
the section on it below before changing how the model is asked anything.

Security problems go privately, not in an issue: see [SECURITY.md](SECURITY.md).

## Ways to help that need no code

- **A lesson.** A worked example of a task, shown to the model where a
  check measured that it helps. One JSON file per pull request:
  [Contributing a lesson](docs/contributing-lessons.md).
- **A skill.** Know-how written as markdown, which an agent reads when a
  request needs it: [Skills](docs/skills.md), with examples in
  [`examples/skills/`](examples/skills/).
- **A bug report.** Say what you sent, what came back, and what you
  expected, with your platform, the model and the backend. If a reply was
  wrong, say whether it was the wrong agent, a wrong tool call, or a wrong
  answer from the right one.
- **The docs.** Everything a user reads is in [`docs/`](docs/), which is
  also the website.

## Setting up

You need Node.js 22 or newer and git. To run Enio itself, follow
[Getting started](docs/getting-started.md). To work on the code:

```sh
git clone https://github.com/marizmelo/Enio enio
cd enio
npm install
npm run build
npm test
```

The tests stub the model, so they need no model server and nothing else
running. For the desktop app, `npm install --prefix desktop` once, then
`npm run desktop`.

## Before you change code

Read two files first. [`CLAUDE.md`](CLAUDE.md) lists the invariants: the
rules that each exist for a reason and must not be undone by accident.
[`DECISIONS.md`](DECISIONS.md) records what was considered and rejected,
so a settled question is not argued again. If your change undoes one of
those, say so in the pull request and argue it there.

The ones a change most often runs into:

- **The model is small.** It picks tools badly once it sees more than a
  handful, and it is far better at choosing from a short closed list than
  at writing freely. If a change depends on the model making a judgement
  call, turn it into a choice from a list.
- **At most six tools per agent, and no tool shared between agents.** A
  new tool belongs to exactly one agent; ask which agent owns it, not
  where it fits. A test holds the six.
- **The model never does the irreversible part.** It writes a message and
  a person sends it; it proposes a plan and a person approves it; it fills
  in a form and a person saves it. No tool may reach a send, a run or a
  save directly.
- **Untrusted text is defanged in one place.** Everything a tool returns
  passes through `executeCall`, where control tokens are neutralised.
  Do not add a path around it.
- **Everything degrades, nothing fails.** A feature whose requirement is
  missing is withheld or falls back, and never fails the turn.

## Checks before a pull request

```sh
npm run typecheck
npm run build && npm test
npm run lint        # the desktop renderer, which tsc does not see
npm run reference   # rewrites docs/reference.md from the code
```

- **`docs/reference.md` is generated.** Never edit it by hand. Adding a
  tool, an agent, a route, a step of an automation or a panel means
  running `npm run reference` and committing the result with the code;
  the tests fail until you do.
- **The docs are tested.** `src/docs.test.ts` checks that every
  environment variable, tool, script and agent a page names exists, and
  that internal links resolve.
- **Changing what the model is shown** (a prompt, a tool's description,
  a routing example) needs a replay on a real model, not only the tests.
  The benches are in [`scripts/`](scripts/), such as `route-bench.mjs` for
  routing. Read the replies they print, not only the count.

To add a tool, a computer app or an app of Enio's own, follow the steps
under "Adding a tool", "Adding a computer app" and "Adding an app of
Enio's own" in [`CLAUDE.md`](CLAUDE.md).

## Pull requests

- Keep one change to a pull request.
- Write the commit message about why: the constraint, the alternative you
  rejected, the failure it prevents. The diff already shows what changed.
- Comments in code do the same. If a comment restates the line below it,
  leave it out.
- A feature a user can reach needs its page in `docs/`, and its row in
  [How Enio fits together](docs/how-it-fits.md).

## Licence

Enio is licensed under the [Apache License 2.0](LICENSE). Anything you
submit for inclusion is licensed under the same terms, as section 5 of
the licence says.
