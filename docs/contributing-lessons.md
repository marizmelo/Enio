---
title: Contributing a lesson
layout: default
nav_order: 26
---

# Contributing a lesson

Enio ships with **lessons**: worked examples of a task, shown to its own
model where a check measured that they help. [Train my model](train-my-model.md)
is how you make your own. This page is how one reaches everybody: a pull
request of one JSON file.

A contribution needs no code. It is reviewed as a diff of one file, and
the format is narrow on purpose, because a shipped lesson is text every
install puts in front of its model. The format itself is in
[`examples/lessons/README.md`](https://github.com/marizmelo/Enio/blob/master/examples/lessons/README.md).

## What you can contribute

- **A lesson**: a task, the tool calls that do it, and two more requests
  of the same kind to check it on.
- **A task with no claim that it helps**: the same file. It widens the
  exam that **Score my model** runs, which is useful by itself: it says
  what a model does unaided.

Not the web yet. Enio searches before that agent's model is asked, and a
lesson was measured to change nothing there.

## The loop

1. **Fork the repository** and work in a checkout of it.

2. **Start from a lesson of yours, or write the file by hand.** A lesson
   you made and kept can be written out as a draft:

   ```sh
   enio lessons export mine-512 volume-set
   ```

   This is the only way anything of yours leaves your data folder, and it
   leaves as a file in the checkout you are standing in, for you to read.
   The draft is named `.draft.json` and Enio does not load it. The command
   lists what has to change before it is a lesson.

3. **Redo it on a made-up task.** Your lesson was about your folders and
   your apps. A shipped one holds nothing of a real person: made-up names,
   and `example.com` or a `.example` host for any link or address. Its
   results come from the fixtures in `examples/lessons/fixtures/`, which
   stand in for the tools when a lesson is replayed. Give it two
   variations: the task with another value, and another way of asking.
   Then rename the file to `<id>.json`.

4. **Run the tests.** No model is needed.

   ```sh
   npm test
   ```

   They refuse a file that does not fit the format, names a tool its agent
   does not hold, passes arguments off that tool's schema, or holds a path,
   address or link that is not an example's. The refusal names the file and
   says why.

5. **Check it on your model**, when nobody is chatting with it:

   ```sh
   ENIO_BENCH_SERVER_OK=1 node scripts/lesson-bench.mjs volume-set
   ```

   It asks your model each variation with nothing shown and with the
   lesson, prints every call, and ends with a block to paste.

6. **Say what you found in the file**, under `reported`, with the model's
   id as the bench printed it:

   ```json
   "reported": { "your-model-id": { "verdict": "helps", "runs": 1 } }
   ```

   Leave `measured` empty.

7. **Open the pull request** with the lesson template (add
   `?template=lesson.md` to the compare page's address) and paste the
   bench's output, calls included.

## What happens to it

Your verdict is a report, not a measurement. Before merging, the
maintainer reads the calls and runs the bench on the default model, and
that run writes `measured` for that model. A model the maintainer cannot
run stays `reported`.

- A lesson is **shown** only on a model that has `helps` under
  `measured`, or that a person checked on their own machine.
- A **reported** verdict shows the lesson to nobody. It only says the
  lesson is worth checking on that model.
- On every other model it starts unmeasured, and anyone can check it in
  Train my model, on their own machine, for free.

No test can say whether a lesson is a good example. That is a person
reading the bench's calls: a command with the right words is counted the
same as one that works. If your lesson runs a command, run it once on a
real machine before you propose it.

## For the maintainer: a lesson of your own

A lesson you already keep can go in without the draft. In a checkout:

```sh
enio lessons ship mine-512 volume-quiet
```

It fits the lesson to the file's format, refuses it with every reason if
it holds an address, a link or a home folder's path, and checks it on
your own model, with it shown and without, on requests that are not its
own. Those are the two you type after the name, the ones the lesson
already had, or, when its one value is a number, its own sentence with
two other numbers. Every call is printed. Then it asks before it writes
`examples/lessons/<area>/<name>.json` with what the check found: `helps`
shows the lesson to everybody on that model, `known` makes it a task for
Score my model, and a lesson that did not help is not written.

The request ships as you typed it. Read it and the steps before you
commit: nothing can tell a real person's name from a made-up one.
Nothing leaves your computer until you commit and push.

The window offers the same on a kept lesson, as **Save for everyone…**,
once you turn it on for this computer:

```sh
enio lessons maintainer on
```

It is off on every install, it is not part of an export, and a paired
phone is never offered it.

## What a lesson can and cannot do

A lesson is an example of how. Enio holds it to that:

- It is shown only for the request it was checked on, or the same
  sentence with another value. Nothing is matched by meaning.
- A call that carries the lesson's own value in place of the request's is
  refused before it runs. A lesson cannot supply a recipient, a link or a
  command's target.
- A plan still waits for approval, a message still waits to be sent, and
  a form still waits to be saved. A lesson changes none of that.
- A person can switch any shipped lesson off.
