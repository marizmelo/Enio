---
title: Configuration
layout: default
nav_order: 20
---

# Configuration

Every setting is an environment variable read at startup, except the few that
have to outlive the process — among them the model choice, auto-run, the desktop control switch, a cloud model's key, and how replies are
shaped (`personality.json`, see [Memory](memory.md)) — which are stored in
`~/.enio`.

Nearly all also accept a `MAPLE_` prefix instead of `ENIO_` (`ENIO_EXTRA_COMMANDS`, `ENIO_ALLOW_ANY_COMMAND` and `ENIO_DISABLE_BROWSER` do not); the project was renamed
and old variables still work.

## Core

| Variable | Default |
|---|---|
| `ENIO_NAME` | `Enio` — what it calls itself |
| `ENIO_AUTHOR` | the attributed author |
| `ENIO_WORKSPACE` | `~/enio-workspace` — where the file tools read and write; a folder you attach to a conversation or a project is reachable too |
| `ENIO_DATA_DIR` | `~/.enio` — database, token, logs |
| `ENIO_MACHINE_STATE_DIR` | `~/.enio` — machine-wide state; ignores `ENIO_DATA_DIR` on purpose |
| `ENIO_APPS_DIR` | `<data dir>/apps` — where your [apps](apps.md) live, one folder each |
| `ENIO_DIR` | `~/.enio/runtime` — model runtime and weights |

## Model

| Variable | Default |
|---|---|
| `ENIO_BACKEND` | `maple` on Apple Silicon, `ollama` everywhere else. `maple` means Enio's own MLX server, whichever model you picked, not the Maple model. Also `apple` (Apple Intelligence, macOS 26+), `lmstudio`, `llamacpp`, and `custom` for any other OpenAI-compatible server (set `ENIO_BASE_URL` and `ENIO_MODEL`) |
| `ENIO_BASE_URL` | the backend's default endpoint. When that port is held by another program, enio's own server moves to the next free one and remembers it in `~/.enio/model.json`; setting this variable pins the address instead |
| `ENIO_MODEL` | overrides the saved model choice for one run |
| `ENIO_LLAMA_SERVER` | the `llama-server` program on your `PATH`, then Homebrew's usual places. Only used for a model in the list that llama.cpp serves (see [Models](models.md#a-model-llamacpp-serves)); name a path to use another build. A path that is not there counts as not installed |
| `ENIO_MODEL_LABEL` | what the model is called in the prompt |
| `ENIO_TEMP` | `1.0` — classifiers override this to 0 themselves |
| `ENIO_TOP_P` | `0.95` |
| `ENIO_MAX_TOKENS` | reply cap |
| `ENIO_MAX_TOKENS_WRITE` | reply cap for turns that can write files — a whole file travels inside one tool call |
| `ENIO_CONTEXT_BUDGET` | per model — see [Models](models.md) |
| `ENIO_HISTORY_WINDOW` | `40` messages before folding |
| `ENIO_PROMPT_CACHE_GB` | 1/12th of RAM, clamped 1–4 |
| `ENIO_PROMPT_CACHE_SLOTS` | RAM in GB / 6, clamped 8–10 — how many answered requests the model server keeps to resume from; one message is three to five requests or more, so below four the conversation itself is read again every time, and below eight the routing request often is |
| `ENIO_NOTES_IN_SYSTEM` | off — set to `1` to put recalled memory and examples back in the system message. Off, they ride on the message, so follow-up turns start sooner; turn it on only if replies use memory worse |
| `ENIO_EMBED_MODEL` | `Xenova/bge-small-en-v1.5` — the local embedding model behind recall, the document library and fast routing |
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `GEMINI_API_KEY` / `XAI_API_KEY` | unset — a cloud provider's key for hand-offs. One already exported is not used until you press **Use that key** (see [Models](models.md)) |

## Agents and tools

| Variable | Default |
|---|---|
| `ENIO_FAST_ROUTE` | `1` — route by nearest example first, in milliseconds; `0` sends every request to the model router |
| `ENIO_FLOW_PLANS` | `1` — a chat request that needs more than one agent gets a draft plan to review and run (see [Automations](pipelines.md)); `0` routes every message to one agent |
| `ENIO_FAST_ROUTE_MARGIN` | `0.06` — the confidence the fast tier needs before it decides; below it the model decides (see [Agents](agents.md)) |
| `ENIO_MOOD_MARGIN` | `0.03` — the confidence the face's mood label needs before it decides; below it the face stays neutral (see [Avatar](avatar.md)) |

| Variable | Default |
|---|---|
| `ENIO_ROUTING` | `1` — set `0` for one agent with every tool |
| `ENIO_SPECULATIVE` | `0` — set `1` to serve with the draft model, which is faster and measurably less exact (see [Models](models.md)) |
| `ENIO_MAX_TOOLS` | `16` — the registry cap in single-agent mode |
| `ENIO_MAX_ITERS` | tool rounds per turn |
| `ENIO_MCP_CONFIG` | `~/.enio/mcp.json` |
| `ENIO_HEARTBEAT` | `*/30 * * * *` — how often watches are checked, as a cron expression; `off` or `0` stops the checks (see [Watches](watches.md)) |
| `ENIO_BACKGROUND_SETTLE_MS` | `900` — milliseconds a command started in the background is watched before it is reported as started |
| `ENIO_EXTRA_COMMANDS` | unset — more commands for the shell allowlist, separated by commas |
| `ENIO_ALLOW_ANY_COMMAND` | unset — lifts the shell allowlist |

## Desktop control

| Variable | Default |
|---|---|
| `ENIO_DESKTOP` | unset — follows the **Enable desktop control** button on the app's launcher ([Controlling your computer](mac-control.md)); `1` turns on plans, AppleScript and screenshots, any other value turns them off. macOS only |
| `ENIO_AUTO_RUN` | unset — the Scripts tab switch decides, and it starts off; `1` or `0` here overrides the switch |

## Email

| Variable | Default |
|---|---|
| `ENIO_IMAP_HOST` / `_PORT` / `_USER` / `_PASS` | unset, except the port, which is `993` — reading mail from any provider by hand. A [connected account](accounts.md) that grants mail outranks them when both exist; with neither, reading is withheld |
| `ENIO_IMAP_FOLDERS` | `INBOX` — the folders that may be read, separated by commas; a search reads the first unless another is named |
| `ENIO_SMTP_HOST` / `_PORT` / `_USER` / `_PASS` | unset, except the port, which is `587` |
| `ENIO_EMAIL_FROM` | the sending address |
| `ENIO_EMAIL_ALLOWED_TO` | recipient allowlist; addresses or `@domain` |
| `ENIO_EMAIL_SEND` | unset — whether Send works then follows the switch under **Settings → Sending mail** (off on a new install). Set to `1` or `0` it decides for that run and the switch changes nothing. Enio never sends by itself either way: it writes the message and [you send it](accounts.md) |

## Vision, voice and web

| Variable | Default |
|---|---|
| `ENIO_VISION_MODE` / `_BACKEND` / `_MODEL` / `_URL` | how images become text |
| `ENIO_VISION_MLX_URL` / `ENIO_VISION_MLX_MODEL` | `http://127.0.0.1:8082` and `mlx-community/Qwen3-VL-4B-Instruct-4bit` — the MLX vision server and the model it serves |
| `ENIO_VISION_VENV` | `~/.enio/vision-venv` — the Python environment the vision and dictation models are installed in |
| `ENIO_VISION_TIMEOUT` | `120000` — milliseconds to wait for a vision model's answer |
| `ENIO_TESSERACT_LANG_PATH` | unset — a folder to read OCR language data from, in place of the copy installed with Enio |
| `ENIO_VISION_KEEP_ALIVE` | `0` — unload immediately after answering |
| `ENIO_VOICE_MODEL` / `ENIO_VOICE_MODEL_FAST` | `mlx-community/whisper-small-mlx` for both — the dictation model, and the one used for the passes made while you are still speaking |
| `ENIO_WAKE_FLOOR` | unset, which is the built-in `-5.2` — how sure the [wake word](chatting.md#wake-word) has to be, as a log-probability: nearer zero is stricter. Lower it a little at a time (`-5.8`, `-6.5`) if your "Hey Enio" is not heard; raise it (`-4.5`) if other words wake it |
| `ENIO_VOICE` | unset — a macOS system voice for `say`, not dictation. Replies are read by the built-in voice, which `ENIO_TTS_VOICE` picks, so this one changes nothing you hear |
| `ENIO_TTS` / `_MODEL` / `_VOICE` | speech |
| `ENIO_AVATAR` | a GLB to use as the app's face, when it is not the default or the one you installed with `enio avatar use` (see [Avatar](avatar.md)) |
| `ENIO_LOCATION` | unset — where you are, for the weather; guessed from this computer's time zone when unset |
| `SEARXNG_URL` | unset — with no provider set, search goes through Enio's own browser where it is installed, and DuckDuckGo's plain page otherwise |
| `ENIO_SEARCH_BROWSER` | on — `0` keeps search out of Enio's browser, so DuckDuckGo's plain page is the default (see [Browsing](browsing.md)) |
| `BRAVE_API_KEY` / `TAVILY_API_KEY` | unset — search through Brave or Tavily, tried in that order after SearXNG (see [Browsing](browsing.md)) |
| `ENIO_BROWSER_ACT` | unset — set `1` to let the browser click and type on pages (see [Browsing](browsing.md)) |
| `ENIO_BROWSER_PERSIST` | on — the browser's cookies and logins are kept between runs; `0` starts it fresh every run |
| `ENIO_DISABLE_BROWSER` | unset — set `1` to withhold the browser tools |
| `ENIO_BROWSER_TIMEOUT` | page load timeout |

## Network

| Variable | Default |
|---|---|
| `ENIO_AGENT_HOST` | `127.0.0.1` |
| `ENIO_AGENT_PORT` | `8787` |
| `ENIO_INSPECT_PORT` | `8788` |

{: .warning }
Binding the agent to anything other than loopback exposes an endpoint that can
run shell commands. Auth applies on loopback too — a web page you have open can
POST to `127.0.0.1`, and origin checks are not a boundary. Prefer a tunnel; see
[Remote access](remote-access.md).
