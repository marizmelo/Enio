---
title: Models
layout: default
nav_order: 12
---

# Models

## Switching

The model is a **setting**, not a launch flag. The desktop app's status bar has
a picker listing what this machine can serve right now: any MLX chat model
already in your Hugging Face cache, plus Maple when its bundled weights are
installed, plus Qwen 4 once it is downloaded (it is served by
[llama.cpp](#a-model-llamacpp-serves)). One click switches.

Switching restarts the model server underneath the agent — your conversation,
pending approvals and history all stay up. The choice persists in
`~/.enio/model.json`, so it survives a restart.

That menu is deliberately only what is already here, because those switch
instantly and cannot fail on a network. Anything that would have to be fetched
lives one item further down, under **Other local models…**, which opens
**Connections** on its **AI Models** tab.

If a model fails to load, the switch reverts — on disk and running — so a bad
choice cannot become what every boot serves.

To try one without changing what the machine boots tomorrow:

```sh
ENIO_MODEL=mlx-community/Qwen3-4B-Instruct-2507-4bit node dist/index.js start
```

Started that way, the model is fixed for the run: the menu names it and says
why it cannot be changed, and `enio models use` is refused. The same holds
whenever Enio is pointed at a model server it did not start (Ollama, LM
Studio, llama.cpp, a custom endpoint): which model runs is chosen on that
server, and nothing here writes to `~/.enio/model.json`.

## Getting another model

**Model ▸ Other local models…** opens **Connections → AI Models** on its
**Local** side (the plug in the status bar opens the same dialog). It lists
everything Enio offers to fetch, with its size,
what it is good for, and whether it fits in this machine's memory. **Get**
downloads it into your Hugging Face cache with a progress bar, and you can stop
part-way — the cache resumes rather than starting over.

A finished download does not switch to what it just fetched. Those are separate
acts on purpose: switching restarts the model server, and doing that as a side
effect of "get me this one for later" would end a conversation mid-sentence.
The new model simply appears in **On this machine**.

### The list

| Model | Size | Notes |
|---|---|---|
| `mlx-community/Qwen3-4B-Instruct-2507-4bit` | 2.3GB | **The default.** Measured here: routed 8/8 at 426ms median. |
| `mlx-community/Qwen3-0.6B-4bit` | 0.3GB | Not for chatting: the optional draft model for speculative decoding (off by default, see below). |
| `mlx-community/Qwen3-1.7B-4bit` | 1.0GB | Smallest that still routes and calls tools. For 8GB machines. |
| `mlx-community/Llama-3.2-3B-Instruct-4bit` | 1.8GB | Small and quick. Shorter context than the Qwen3 models. |
| `mlx-community/Mistral-7B-Instruct-v0.3-4bit` | 4.1GB | Strong plain prose. Weaker at picking tools than the Qwen3 models. |
| `mlx-community/Qwen2.5-7B-Instruct-4bit` | 4.3GB | The older generation. Steadier, no thinking mode. |
| `mlx-community/Qwen3-8B-4bit` | 4.6GB | Better at multi-step tool use, at roughly half the speed of 4B. |
| `mlx-community/Qwen3-14B-4bit` | 8.3GB | Noticeably better judgement. Wants 24GB and patience. |
| `mlx-community/Qwen3-30B-A3B-4bit` | 17.2GB | Mixture of experts: 3B active, so quicker than its size suggests. |
| `unsloth/Qwen4-35B-A3B-GGUF` | 28.7GB | Mixture of experts served by llama.cpp, which has to be installed. Holds 17.2GB in memory, so it needs 24GB. See [below](#a-model-llamacpp-serves). |

Sizes are measured from the repositories, not estimated, so the progress bar
and the fit warning agree with what actually arrives. Maple is not in this list: `enio addons add maple` installs it (about 5GB), and it then appears under **On this machine**.

{: .note }
Only Maple and Qwen3-4B have been measured *in Enio*. The rest are listed
because they load and call tools, not because their tool use was benchmarked
here — see [the routing comparison](#which-model-to-run) for what "measured"
means.

### Why the list is closed

You cannot type a repository id into the picker. Two reasons, and the second is
the load-bearing one:

- A model id with a typo is a five-gigabyte download of something that may not
  load, and no way to tell which until the ninety seconds are up.
- The download endpoint takes its argument from an HTTP request. Accepting any
  id would make it a general-purpose downloader pointed at your disk, reachable
  by anything that can reach the agent.

Every entry was checked against the Hugging Face API: the repository exists, the
size is its real total, and **its chat template supports tools**. That last
check is the one you cannot see without doing it — a model without tool support
loads fine, chats fine, and never calls a single tool, which reads as Enio being
broken rather than as the wrong model. `gemma-3-4b-it` was dropped from the list
for exactly that reason.

Anything else `mlx_lm` can load still works; it just has to arrive by other
means. Download it however you like and it appears in the picker, because that
list is scanned from your cache:

```sh
~/.enio/runtime/.venv/bin/python scripts/hf_download.py <org>/<repo>
```

Vision, speech and embedding models in your cache are filtered out of the
picker — they have their own servers, and offering one would be offering a
ninety-second failed load.

### A model llama.cpp serves

One entry in the list is not an MLX model. Qwen4-35B-A3B cannot be loaded by
the MLX runtime Enio installs, and the MLX builds of it hold 32GB or more in
memory. llama.cpp can leave the model's 11.5GB token table on disk and read it
as needed, which brings what is held in memory down to 17.2GB: a tight fit on
a 24GB Mac, where it was measured.

Enio does not install llama.cpp. Do that once:

```sh
brew install llama.cpp
```

It needs version 1.1.1 or later. Until it is there, the model's row says so in
a sentence with the command in it, and a switch to it is refused before
anything changes. Enio finds `llama-server` on your `PATH` or in Homebrew's
usual places; `ENIO_LLAMA_SERVER` names another build.

After that it is a model like the others:

- **Get** fetches two files, one 3-bit build of the model (28.7GB), at a pinned
  commit. The repository holds every other build beside it, and none of those
  are downloaded.
- Switching to it stops the MLX server and starts `llama-server` on the same
  address; switching back does the reverse. Loading takes about 45 seconds
  with the files already read once, longer from a cold disk.
- It answers at about 21 tokens a second on an M4.
- With it loaded, a 24GB machine has little left. Close what you can; a second
  large program open beside it means swapping.

This is not the same as `ENIO_BACKEND=llamacpp`, which points Enio at a
llama.cpp server you start and manage yourself with any model you like. Here
Enio starts the server, stops it, and only ever stops the one it started: a
`llama-server` of your own, for another tool, is left alone.

## Will it fit?

Every downloadable model is marked against **this machine's** memory, because
whether a model fits is a fact about the machine rather than about the model.

| Marking | Meaning |
|---|---|
| *(nothing)* | Comfortable. |
| **tight fit** | Within memory, but close. Expect swapping if much else is open. |
| **too big for this machine** | Larger than memory. It will load, by swapping to disk. |

The estimate is the weights plus about a quarter again for the prompt cache and
runtime, plus 3GB for everything else the machine is doing. A model that leaves
part of itself on disk is marked by what it holds in memory, not by what it
downloads: Qwen 4 is 28.7GB on disk and is judged as 17.2GB. On Apple Silicon all
of it competes for the same unified memory, so a model that fits in RAM on paper
is one that makes the whole desktop swap.

Nothing is blocked. It is a rule of thumb, and you know things it does not —
that you will quit everything else, that the machine is headless, that you want
it anyway. The failure being warned about is gradual rather than loud: a model
slightly too large does not refuse to load, it just makes tokens arrive every
few seconds, which reads as Enio being slow rather than as a choice you can
undo.

## Will it be usable?

Fitting is half the question. On Apple Silicon, **capacity decides whether a
model loads and memory bandwidth decides whether it is usable** — generation
reads every active weight once per token, so tokens-per-second is bounded by
the chip's bandwidth divided by the bytes read per token. The most expensive
mistake in local AI is a model your hardware can hold but cannot run: a dense
70B fits on a big MacBook and then generates about four tokens a second — a
model you watch, not one you use.

Each downloadable model therefore also shows an **estimated speed for this
Mac's chip** — `~30 tok/s · responsive`, or in red, *you'll watch it, not use
it*. Believe these numbers over your instincts; the biggest model in the list
is rarely the one you want. Two things worth knowing:

- **Mixture-of-experts models break the size rule.** Qwen3 30B A3B downloads
  17GB but reads only ~2GB of experts per token, so it generates *faster*
  than dense models a third its size. Speed cannot be read off the download.
- The estimate is theoretical bandwidth times a measured efficiency factor —
  a rule of thumb, like the fit column, and shown only when the chip is one
  Enio knows. An unknown chip gets no number rather than a wrong one.

## The context budget

This is the number the meter measures against, and it is **not** the model's
advertised context length.

It is the band where a model still *recalls* what it was told. Maple was
measured with a planted fact: answered correctly 4 times out of 4 at around 1.5k
tokens, 0 out of 4 by 12k. Filling a declared 128k window would not produce an
error — it would quietly stop remembering, which is the failure you cannot see
from the outside.

| Model | Budget | Where it came from |
|---|---|---|
| Maple | 2,000 | Measured, planted-fact recall |
| Qwen3 family | 12,000 | **Not measured** — a conservative step up |
| Qwen 4 | 8,000 | The default for anything else. Its server is started with a 16,384-token window |
| Anything else | 8,000 | **Not measured** — a conservative default |

{: .warning }
Only Maple's number is measured. The others are deliberate under-estimates
pending the same test. Guarding the reverse direction matters more than the
forward one: switching *back* to Maple while carrying a larger model's budget
would degrade answers with nothing visibly failing.

Override it per run when you have reason to:

```sh
ENIO_CONTEXT_BUDGET=6000 node dist/index.js chat
```

The budget resolves per model at call time, not once at startup — otherwise
switching models mid-session would keep the old number.

## Which model to run

Qwen3 4B Instruct is the shipped default: it is the entry actually measured
in Enio (routed 8/8 at 426ms median), it is reliable at multi-step tool use,
and its weights are a 2.3GB download.

Maple (20B total, ~1B active, ternary, ~218 tok/s) is the optional
alternative, added with `enio addons add maple`: fastest per token and lightest to run given
its capability. Raw decode speed is not the same as finishing a task, though —
on the measured routing comparison both scored 8/8 correct, and the dense 4B
was about twice as fast *per decision*, because a short output is dominated by
prompt processing rather than token generation. Maple also holds far less
context (see the budget table above). Try both — switching costs one click and
a model load.

## One model for chat and vision?

Not by swapping the model. mlx-lm — the server enio runs — accepts text
only: its `/v1/chat/completions` refuses any non-text content part, and its
Qwen3-VL support explicitly drops the vision tower and serves the language
half. Point it at a VL checkpoint and you get the text model at the same
speed, with no vision.

Multimodality is a change of *server*, not of model. `Qwen3-VL-4B-Instruct`
is the multimodal sibling of the default chat model — same family, same size,
2.9GB against 2.3GB — and `mlx_vlm.server` can serve both roles, speaking the
same OpenAI API with `tools` and streaming. No code change is needed to try
it:

```sh
enio vision --install                       # once, if you have not
APC_ENABLED=1 ~/.enio/vision-venv/bin/python -m mlx_vlm.server \
  --model mlx-community/Qwen3-VL-4B-Instruct-4bit --port 8082 --host 127.0.0.1

ENIO_BACKEND=custom \
ENIO_BASE_URL=http://127.0.0.1:8082/v1 \
ENIO_MODEL=mlx-community/Qwen3-VL-4B-Instruct-4bit \
enio serve
```

It behaves well: routing matches, tool calls come back correctly shaped with
no JSON repair, and it quotes `edit_file`'s `old_string` more accurately than
the default model does. Screenshots get described rather than OCR'd.

**The reason it is not the default** is prompt caching. mlx-lm reuses a shared
prefix, so enio's large system prompt is processed once and every later turn
skips it — measured at 6.7s for the first request and 0.32s for the next with
a different question. mlx-vlm 0.6.10 only matches a prompt it has seen in
full: an identical request replays in 0.33s, but change the question and it is
6.85s again, with the cache reporting no additional matched tokens. Since
every real turn ends in a different message, that is the whole system prompt
re-processed on every single turn.

If a later mlx-vlm gains prefix reuse, this becomes the better choice on both
counts — one model instead of two, and vision that actually sees.

## When the local model is not enough

A small model has a long tail it cannot do — a 5,000-word memo, a deep
architecture review. The graceful answer is packaging, not pretending: pick
**Ask a cloud AI** on the launcher (or say it in chat), and Enio writes
a *handoff file* — your request restated, plus everything a frontier model
cannot see from here: the relevant context from your conversation, files,
and project, made self-contained.

There is also an ↗ under every reply. An answer that missed is the other
time a bigger model earns its cost, and whether it missed is your call, not
the model's — so the button is always there. When this machine can genuinely
run something bigger, the arrow offers both directions and names the
difference that matters: **package for a cloud AI** (most capable — your
words leave this machine when you paste them) or **try a bigger local
model** (stays private), named concretely — the one model from the
catalogue that is more capable than what is running *and* decodes at a
pace you would sit through, with its estimated speed. On machines where no
such model exists — most hit the bandwidth wall before the capacity wall —
the local option is withheld rather than greyed, and the arrow goes
straight to the cloud handoff.

The reply that wrote a handoff gets an **Ask** button. If you have the
provider's own CLI agent installed — `claude`, `codex`, `gemini` or `copilot` — Enio
runs the handoff through it as a background job: the button shows the
elapsed time, and the answer comes back as a file beside the handoff
(`answer-…-claude.md`), one click from the canvas. The agent runs under
*your* account and *its* sign-in — Enio needs no API key for this — and it is
forced into non-interactive, read-only mode, so it can only answer, never
act on your machine. The one you pick becomes the default until you pick
another. When a run finishes, **Remember** beside its answer distils it into
facts you approve (see [Memory](memory.md)).

The arrow under any reply does this in one press, without the skill: **Ask
Claude, installed here** has Enio write the conversation up as a file
(the request, what Enio replied, the messages before it; no model composes
it) and runs it through the CLI. The answer is shown under the
conversation and kept as a file beside the hand-off.

The button's menu offers only what can answer from this machine: each CLI
that is installed and each provider you saved a key for. **Add or
review…** opens Connections, AI Models, where every way is listed with
what it needs. To paste the file into something else yourself, **Copy** is
on the file's own panel.

### With an API key instead

If you would rather use a provider's API than its CLI, save a key under
**Connections → AI Models → Cloud**. Connections is the plug in the status bar:
three tabs, **Integrations** for your accounts, **MCP servers**, and **AI
Models** with a **Local | Cloud** switch; the hand-off button's menu has **Cloud model
keys…**, which opens it too. Four are listed: **Claude API** (Anthropic),
**OpenAI API**, **Gemini API** (a key from Google AI Studio) and **Grok API**
(xAI). For each:

- **Paste the key and press Save.** The field is cleared at once and the key
  is never shown again, only that one is saved. It is kept in `cloud.json` in
  Enio's data folder, readable by your account only. **Remove key** deletes it.
- **Check the key** asks the provider which models the key can use. It costs
  nothing, and it tells you straight away if the key was not accepted, or if
  the model in the box is not one the key can use. Grok has no such list to
  ask for, so its key is first tried when you send something.
- **Model** is which model answers. It starts at the provider's default; type
  another, or pick one from the list a check brought back.

A provider with a key then appears on the **Ask** button under its name,
marked **your key**: the run is the same background job, and the provider
bills that key for it.

A key already exported in the environment Enio was started in
(`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY`) is
shown as available and **not used** until you press **Use that key**; it is
never copied into the file, and **Stop using it** turns it off again.

**GitHub Copilot has no API key.** It is used through its own CLI, signed in
as you, like Claude Code, Codex and the Gemini CLI: install `copilot` and it
appears on the **Ask** button with no key to save.

Saving a key sends nothing, and no agent can send with one: Enio's agents can
write a hand-off, and none of them can send it. The key file is kept from the
agent that runs shell commands in two ways: a command that names it is
refused, and exported keys are left out of what a command runs in. That is a
guard, not a wall. That agent runs as you, so treat a key saved here as you
would any key in a file in your home folder.

Whichever way it travels, the payload is the handoff file you can read first,
and it leaves this machine on your click, or on a request from whoever holds
Enio's own API key (the one `enio token` prints, not a provider's), who can
also send other text to the provider. Keep Enio's key to yourself (see
[Phone and remote access](remote-access.md)) and the decision, and the data, stay yours.

## A cloud model answers the conversation

Everything above sends one file on one press. This is the other thing a
saved key can do, and it is a different kind of choice: you turn it on, and
from then on a cloud model answers your messages in place of the model on
this computer, until you turn it off.

**It is off until you turn it on.** Saving a key does not turn it on.

**To turn it on:** open the model menu in the status bar. It is one list,
**Who answers**, with one mark, on whichever model answers you. Under
**Cloud**, pick **Claude API**, **OpenAI API** or **Gemini API** (only the
ones that hold a key are listed; the line under them, **Set up a cloud
model…** or **Add another cloud model…**, opens the place to save a key).
To turn it off, pick a model under
**On this computer** in the same menu: the one marked **loaded** answers at
once, and another is loaded first, which takes a minute or so. While a
cloud model is on, the name in the status bar is the cloud model's, with a
cloud beside it.

**What changes while it is on:**

- Each message you send, the conversation before it, what Enio remembers
  that is relevant to it, and the notes of an open project are sent to the
  provider. So is what Enio's tools return while the model works: a file it
  reads, a page it fetches, the result of an inbox search. That is the point
  of the mode, and it is the cost. The provider bills your key for it.
- The cloud model is told everything Enio can do and holds every tool at
  once, where Enio's own model works through one [agent](agents.md) at a
  time. The tools still run on this computer.
- Every reply it wrote carries a filled badge with the model's name, and
  still does when you open the conversation again later. In the terminal's
  chat each such turn prints a line saying so.

**What does not change:** everything that asks you first still asks you
first. A message is written for you to send, never sent. A record in one of
your [apps](apps.md) is a form you save. Anything that changes your Mac is
a plan you approve, and only with [computer control](mac-control.md) on. A
tool that is switched off is switched off for the cloud model too.

**What it does not cover.** Automations, scheduled runs and watches still
run on the model on this computer, including an automation you start from
a cloud conversation. So does what Enio saves to memory after a reply.

**Making or changing an app by describing it** follows this choice: while a
cloud model answers your conversations, it also writes the draft of a new
app and a described change in the [app editor](apps.md), and a line there
says so. It is still a press of yours each time, with what is sent said
beside it. To have Enio's own model write one, pick a model under **On
this computer** first.

**If the provider fails**, the reply says so, and that Enio's own model was
not asked instead. Nothing switches over on its own in either direction.

Limits worth knowing: a very long conversation is sent from its newest end,
with a notice saying how many of the oldest messages were left out; a
picture reaches the provider as the text Enio read from it, not as a
picture; one turn takes at most 24 rounds of tool calls; Grok cannot be
picked here. With Gemini a reply appears all at once, not word by word.

Whoever holds Enio's own API key can turn this on (see
[Phone and remote access](remote-access.md)).

This is new and has been run only against stand-ins for the providers, not
against a real one. Try it first on a conversation you would not mind
sending.

## Apple Intelligence: the model your Mac already has

On macOS 26 and later with Apple Intelligence turned on, enio can run on
Apple's own on-device model instead of downloading one. It runs on the
Neural Engine — nothing to fetch, and the GPU stays free — and on this
project's test Mac it answered at 46–57 tokens a second, faster than the
default 4B on the same machine's GPU. It is the path for small-memory Macs
where the MLX models cannot fit in GPU memory.

```sh
ENIO_BACKEND=apple ENIO_MODEL=apple-foundation enio start
```

Put those two lines (as `export`s) in `~/.enio/env` to make it the default.
enio compiles a small bridge on first use (the Command Line Tools are
enough — no Xcode) and starts it like any model server. Tools work — the
agents route, read files, run commands and edit as usual.

The honest limits: it is one fixed ~3B model with a window of roughly four
thousand tokens (enio budgets under it, and trims what it sends), it has
Apple's content guardrail (a declined request is reported as such rather
than hanging), and the model picker has nothing to switch to while this
backend is active. It is a weaker agent than the 4B — more apt to guess a
path or reach for the wrong tool — so on a Mac where the 4B fits, keep the
4B; this is the path for the Mac where it does not.

## Faster answers from a draft model (opt-in)

The Qwen3 4B and larger can be served with a tiny 0.6B **draft model**
beside them: it guesses a couple of tokens ahead and the real model checks
them in one pass. Measured on the 4B: 32 → 45 tokens a second. It is
**off by default**, because a second measurement found it changes the
answers, not only their speed: the same request at temperature 0 came back
differently on repeated calls, occasionally with template tokens leaked
into the text, and with the wrong tool on requests the plain model handles
correctly. Routing runs at temperature 0 precisely so the same request
routes the same way, so that cost lands where it hurts. Set
`ENIO_SPECULATIVE=1` to turn it on (download the 0.6B from the Models
panel first); small machines skip it regardless.

## Managing models from the terminal

Weights go to the shared Hugging Face cache (`~/.cache/huggingface/hub`);
Maple keeps its own checkout under `~/.enio/runtime`.

```sh
enio models                # list what is downloaded, with sizes; * marks the selected one
enio models use <id>       # select — switches the running server, or takes effect next start
enio models rm <id>        # delete a model's weights
```

The selected model is always refused by `rm` — `use` another first, then
delete. In the app, **Connections → AI Models → Local** does all of the same: click a row to switch,
the trash on a row to delete. Downloading new models stays in
that list, which knows what fits this machine.

## Trained agents follow the model

An agent trained with an adapter (see [Agents](agents.md)) is trained *over a
specific model*. Adapters live under `~/.enio/adapters/`, keyed by the model
they were trained on: while that model is selected they apply, and after a
switch the agent serves from the plain model until an adapter trained for the
new choice exists. A missing adapter is never an error — it is just the agent
you had before you trained it.

## A note on Ollama's MLX engine

Since v0.30 (May 2026), Ollama on Apple Silicon can serve **safetensors**
models through its own native MLX engine — roughly double the decode speed of
its llama.cpp path, on the architectures it supports (Qwen3.5/Qwen3 MoE,
Gemma 4, and a growing list). Two things matter if you run
`ENIO_BACKEND=ollama` on a Mac:

- **GGUF tags get none of it.** Most of what `ollama pull` lands, including
  the default `qwen3:8b`, is GGUF and still runs on llama.cpp. To get MLX
  speeds, pick a safetensors tag of a supported architecture, and note the
  MLX preview targeted Macs with more than 32GB of memory.
- **It cannot serve Maple.** Maple's architecture exists only in the mlx-lm
  fork the bundled runtime uses; no upstream MLX stack loads it. Ollama-MLX
  is a faster *Ollama*, not an alternative Maple runtime.

Nothing in enio changes either way — the Ollama backend speaks the same
OpenAI-compatible API whichever engine serves the model.
