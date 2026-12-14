---
title: Qwen4 35B on a 24GB Mac mini
layout: default
parent: Case studies
nav_order: 1
---

# Qwen4 35B on a 24GB Mac mini

*December 2026*

Qwen4-35B-A3B is a 35-billion-parameter model whose download is 28.7GB. This
is an account of running it on a Mac mini with an M4 and 24GB of memory, and
of putting it through the same tests Enio's default model, a 4B, is held to.

The short version:

- **It runs.** It holds 17.2GB in memory, loads in about 45 seconds and
  answers at 21 to 23 tokens a second.
- **It did not beat the 4B on Enio's tests.** It routed requests better, tied
  on apps and automation steps, took about twice as long and nearly all of
  the machine's memory.
- **It reasons better in conversation.** That is from using it, not from a
  test: none of Enio's benches asks for reasoning.
- **The first run said it was bad at filling in forms.** It was not. The
  server was doing something with the request that Enio's own server never
  had, and the fix was on Enio's side.
- **It is in Enio's model list as an option.** The default is still the 4B.

Everything below was run once, on one machine. The last section says what
that leaves unknown.

---

## The setup

| | |
|---|---|
| Machine | Mac mini, M4, 24GB of memory |
| Model | Qwen4-35B-A3B: a mixture of experts, 35B parameters, about 3B active for each token |
| Build | Unsloth's dynamic 3-bit GGUF (`UD-IQ3_XXS`), two files, 28.7GB |
| Runtime | llama.cpp 1.1.1 from Homebrew (`llama-server`) |
| Disk | 460GB internal, nearly full; a 2TB external SSD over USB to make room |
| Compared with | Qwen3 4B Instruct, 4-bit, on Enio's MLX server: the default, a 2.3GB download |

Enio is a local agent: a model on your own machine, with tools, memory and
automations round it. It is built for a small model. The 4B picks from short
closed lists, and the code round it does the arithmetic, the checking and the
saving. So the question here was not whether a 35B model is more capable than
a 4B one. It was what a model nine times the size buys inside that design.

## Why it should not fit, and why it does

A 28.7GB model does not go into 24GB of memory, and the usual ways of running
this one are worse than that. The MLX runtime Enio installs cannot load it at
all, and the MLX builds of it hold 32GB or more. The 4-bit GGUF builds hold
21GB or more, which on paper is under 24 and in practice leaves nothing for
the rest of the computer.

<a href="images/qwen4-memory.svg"><img src="images/qwen4-memory.svg" alt="Memory held while answering: Qwen3 4B holds 2.3GB; the MLX builds of Qwen4 35B need 32GB or more and the 4-bit GGUF builds 21GB or more; the 3-bit GGUF build holds 17.2GB in memory and leaves an 11.5GB token table on disk, under the 24GB the machine has." style="max-width: 100%"></a>

What makes it fit is that the download is two different things. The first
file, 17.2GB, is the model's layers. The second, 11.5GB, is a per-layer token
table: a lookup that is read a row at a time as tokens go by. llama.cpp can
leave that table on disk and read from it as needed, so only the first file
has to be held.

Three arguments do it:

```sh
--load-mode mmap --lazy-mode on -ot per_layer_token_embd=CPU
```

The weights are mapped and paged in as they are touched, and the table is
kept off the GPU, so it is never pinned in memory. Nothing else was needed:
no raised GPU memory limit, no `sudo`.

The whole command, for a server on a port of its own:

```sh
llama-server \
  --model <snapshot>/UD-IQ3_XXS/Qwen4-35B-A3B-UD-IQ3_XXS-00001-of-00002.gguf \
  --load-mode mmap --lazy-mode on -ot per_layer_token_embd=CPU \
  --reasoning off \
  --temp 0.7 --top-p 0.8 --top-k 20 --min-p 0.0 --presence-penalty 1.5 \
  -c 8192 --port 8091
```

The sampling values are Qwen's own for answering without thinking. Thinking
was off for every test on this page.

### It did not fit on the disk either

Memory was the second problem. The first was storage: the download is 28.7GB
and the Mac's internal disk had about 18GB free. An external SSD (2TB, over
USB) made the room, by taking other things off the internal disk. The model's
two files were downloaded to the internal disk and have been there since.

Did the external drive change the speed? Not in the numbers on this page:
the files were on the internal disk for every measurement. But
where the files live matters more for this model than for most, in two
places:

- **Loading.** 17.2GB has to be read before the first word. The 45 seconds
  below is with the files already read once; from a cold disk it is longer,
  and from a USB drive longer still. A USB SSD on this machine read about 1GB
  a second in November.
- **Writing.** The token table is not loaded. It is read from the disk as
  tokens go by, and with the model loaded there is little memory left for the
  system to keep what it has read. So the drive's speed is part of every
  reply, which is not true of a model that is wholly in memory.

Running it from the external drive was not timed against the internal disk.
If you have the room, keep the files on the fastest disk you have.

## What it was like

| | Measured |
|---|---|
| Load, files already read once | about 45 seconds |
| Reading a prompt | about 210 tokens a second |
| Writing a reply | 21 to 23 tokens a second |
| Memory free while loaded, with a browser and Docker open | 5 to 8% |

Two of those need a sentence each.

**The speed is lower than the model's shape suggests.** Each token passes
through about 3B of the 35B parameters, and by the size of what is touched
Enio's own estimate for this chip was about 38 tokens a second. It writes 21
to 23, because the token table is read on the CPU at every layer. That is the
price of leaving it on disk. For comparison, the 4B wrote 36 tokens a second
on the same machine a month earlier.

**The machine is full.** With the model loaded, a browser and Docker were
enough to bring free memory down to 5 to 8%. It works, and one more large
program would have meant swapping.

### The attempt before this one

A month earlier the same machine had been tried with the previous
generation's 35B model (Qwen3.6-35B-A3B, 4-bit) on colibri, an engine that
keeps a mixture of experts' dense part in memory and streams the experts from
disk. On a Mac that engine had no GPU path for this model family, so it ran
on the CPU:

| | November: Qwen3.6 35B, CPU only | December: Qwen4 35B, llama.cpp |
|---|---|---|
| Writing a reply | 2.2 to 3.0 tokens a second | 21 to 23 tokens a second |
| A short chat, first word | 9 to 13 seconds | not timed alone |
| One of Enio's coder turns (a 1,627-token prompt) | no first word within 250 seconds, twice | at 210 tokens a second, a prompt that size is read in about 8 seconds |
| Memory | 9.4GB of swap when given 16GB to work with | fits, tightly, with no swap seen |

That is not a comparison of two engines. They are different models, and the
November engine's own numbers are for Linux with a discrete GPU, which was
not tried. It is here because it was the answer on this machine until
December: a 35B model was something a 24GB Mac could load and could not use.

## The tests

Enio has benches for the things its model is asked to do. Each runs the real
loop, with the real prompts and tools, against whichever model server it is
pointed at:

- **Routing.** One request, seven agents, which one takes it. Two sets: 46
  held-out requests that appear in none of the router's examples, and 81
  written to sit on the boundary between two agents.
- **A turn in an app.** 23 turns in Enio's own apps (contacts, follow-ups):
  told something, does it fill in the right form; asked something, does it
  read the right view. Judged on what was called and what ended up on screen,
  not on the wording of the reply.
- **A step of an automation.** 32 steps, each run alone the way the
  automation editor runs it: did the step call the tool that is its work.

The 35B ran on a `llama-server` on one port and the 4B on an MLX server on
another, one pass each.

<a href="images/qwen4-scores.svg"><img src="images/qwen4-scores.svg" alt="Bench scores, Qwen3 4B against Qwen4 35B: routing held-out set 44 of 46 against 46 of 46; routing boundary set 74 of 81 against 81 of 81; a turn in an app 22 of 23 against 23 of 23; a step of an automation 31 of 32 against 30 of 32." style="max-width: 100%"></a>

| Bench | Qwen3 4B | Qwen4 35B |
|---|---|---|
| Routing, held-out set | 44 of 46 | **46 of 46** |
| Routing, boundary set | 74 of 81 | **81 of 81** |
| A turn in an app | 22 of 23 | **23 of 23** |
| A step of an automation | **31 of 32** | 30 of 32 |

The 4B's routing figures are from two days before the others, on the same
sets. The app figures are from the replay after the fix described below; the
first comparison that day was 22 of 23 each.

Routing is the one clear difference: the 35B got every request in both sets
right, nine more than the 4B, at a median of about 600 milliseconds a
decision. The other two are level. One turn and one step each way, on a
single pass, is not a difference.

### What the same scores cost

<a href="images/qwen4-cost.svg"><img src="images/qwen4-cost.svg" alt="What the same scores cost, Qwen3 4B against Qwen4 35B: 32 automation steps took 287 seconds against 605; a turn in an app took a median of 3.3 seconds against 4.3; memory held was 2.3GB against 17.2GB." style="max-width: 100%"></a>

| | Qwen3 4B | Qwen4 35B |
|---|---|---|
| 32 automation steps, start to finish | 287 seconds | 605 seconds |
| A turn in an app, median | 3.3 seconds | 4.3 seconds |
| Memory held | 2.3GB | 17.2GB |

The automation steps are where the gap is widest: a little over twice as
long for the same 32 steps. A turn in an app is short, and the gap is a
second.

## The run that looked like a bad model

The first pass of the app bench on the 35B scored 8 of 23. Every form came
back empty. The model called the tool that fills in a form, with no values in
it, again and again until the turn ran out of rounds. Read as a score, that
is a model that cannot fill in a form.

It was the server. Enio's tool for adding a row takes an argument called
`values`, and its schema says only that it is an object. It names no fields,
because the fields are those of whichever app the turn is in. Enio's MLX
server treats a tool's schema as text the model reads. llama.cpp writes a
grammar from it and holds the model's output to that grammar, and in a
grammar an object that names no field is an object that holds none. The only
thing the model was allowed to write was `{}`.

<a href="images/qwen4-schema.svg"><img src="images/qwen4-schema.svg" alt="One tool definition read two ways: Enio's MLX server leaves the schema as text and the form is filled, 22 of 23 turns; llama.cpp writes a grammar from it, in which an object that names no field may hold none, so forms came back empty and 8 of 23 turns passed; with the argument sent as open the forms are filled and 23 of 23 pass." style="max-width: 100%"></a>

The fix is one property, `"additionalProperties": true`, which says the
object takes any field. Where it goes mattered more than what it is:

- **Written into the tool's definition, it moved the 4B.** A schema is also
  text the model reads, and with those words in the definition the 4B went
  from 22 of 23 to 20 on two passes. Two passes of a bench that does not
  repeat itself exactly are a reason for care, not a measure of harm. But the
  4B's prompt is the one thing every number in Enio was measured on.
- **So it is added where the request is sent**, and only for a server Enio
  does not manage. What the 4B is shown is the same as before, byte for byte,
  and a test holds it there.

Replayed after: the 4B 22 of 23 with the miss it had before, the 35B 23 of 23.

The lesson was written down that day and is the most useful thing to come out
of the exercise: **when a model does badly on a server it was never run on,
look at what the server did with the request before judging the model.**

## The one result that looked better

On the step bench the 35B was marked right on one coder step where the 4B was
marked wrong: faced with a failing test, it edited the code and the test
passed. That row is the 35B's only win on that bench.

Read, the edit was a hack. The test was wrong, and the model bent the code
until a wrong test went green. The bench counts a step by the tool it called,
which is a floor and not a verdict, and says so in its own header. This is
the case that sentence is there for: the count said better, and the reply
said worse.

## Where it is better: reasoning

Used in conversation instead of in a bench, the 35B is the better reasoner of
the two. That is an observation from using it and not a measurement. None of
the benches above asks a model to reason: they ask it to pick an agent, fill
in a form, or call the tool a step is for, and they were all run with
thinking off. So the thing a 35B model is most likely to be better at is the
thing this page has no number for.

## Verdict

The 4B stays the default. On the two benches that measure doing things, the
35B was level with it, at twice the time and seven and a half times the
memory. Its better routing is the one thing it won, on one pass.

A reading of why, which is an interpretation and not a measurement: these
benches measure Enio with a model in it, not the model. The design gives the
model short closed choices and has the code do the rest, so there is less
left for a larger model to be better at. Reasoning is where it was seen to
be better, and Enio has no bench for that.

What a 24GB machine gets from this is a choice it did not have: a 35B model
that answers at a usable speed, for the conversations where that matters more
than having the rest of the machine free.

## What Enio changed because of it

Running it by hand on a side port turned into support for it:

- **A second runtime.** A model in Enio's list can say it is served by
  llama.cpp, and Enio then starts and stops `llama-server` where it would
  have started its MLX server, on the same address. Nothing above the model
  client knows the difference.
- **The program is found, never fetched.** Enio downloads model files from a
  closed list at a pinned commit. A program that then runs as you is a
  different kind of download, and a package manager already does it with a
  signature. So `brew install llama.cpp` is yours to run, and until you have,
  the model's row says what is missing, with the command in it.
- **Two files, not the repository.** The repository holds every build of the
  model side by side, about a terabyte. Enio fetches the two files of one
  build.
- **Fit is judged by what is held, not by the download.** By its 28.7GB this
  model is too big for the machine it was measured on. Enio marks it by its
  17.2GB, as a tight fit.
- **It only stops the server it started.** A `llama-server` of your own, for
  another tool, is left alone.
- **It is never the suggested upgrade.** Enio's suggestion of a bigger model
  rests on bigger being more capable, and a 3-bit build has not earned that
  by its size.

To try it: [Models](models.md#a-model-llamacpp-serves) has the steps. In
short, `brew install llama.cpp`, then **Connections → AI Models → Local →
Get**, then pick it in the model menu.

To point one of Enio's benches at a server you started yourself:

```sh
ENIO_BACKEND=llamacpp ENIO_BASE_URL=http://127.0.0.1:8091/v1 ENIO_MODEL=local \
  node scripts/route-bench.mjs
```

## What was not measured

{: .note }
Every number on this page is one pass on one machine. Treat them as what
happened, not as what will.

- **More than one pass.** The benches do not repeat exactly, and the 4B's own
  score moved by two between passes under a different wording of one schema.
- **Reasoning.** It was seen to be better in use and has no bench behind
  it. Everything here ran with thinking off.
- **The external drive.** The same model loaded from the USB SSD was not
  timed against the internal disk.
- **A long context.** The tests ran with an 8K window; Enio ships the model
  with 16K. Nothing past that was tried, and how well it recalls across a long
  conversation is unknown.
- **Writing code over many turns.** The 4B's hardest case in Enio is an
  evening of edits to one project. The same replay has not been run on the
  35B.
- **Other machines.** 16GB cannot hold it. Whether 32GB or more would let the
  token table sit in memory, and what that does to the speed, was not tried.
- **Other builds.** The 4-bit builds might score better; they do not leave
  this machine standing, so they were not run.
- **The 4B's writing speed the same day.** The 36 tokens a second quoted for
  it is from November.
