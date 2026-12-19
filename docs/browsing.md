---
title: Browsing
layout: default
nav_order: 14
---

# Browsing

Three ways to reach the web, in increasing order of involvement.

| Tool | For |
|---|---|
| `web_search` | Finding pages *and reading the top few*. Works with no setup. |
| `web_fetch` | One page, plain HTML, no session. The quick path. |
| `browse` | Reading a page and following links, keeping the session between calls. |

## `browse`

```
you › what changed in the latest Node release
  → researcher
  ⚒ web_search {"query":"node.js release notes"}
  ⚒ browse {"url":"https://nodejs.org/en/about"}
  ⚒ browse {"link":2}
```

A page comes back as readable text plus its links as a **numbered list**, and
the agent follows one with `link: 7` rather than composing a URL. That is the
same trick as clicking by name: choosing from a short list is something a small
model does reliably; writing a URL from memory is not.

The session persists across calls, so following a trail through a site is one
journey rather than a series of unrelated fetches. Each conversation gets its
own tab, sharing one browser profile — so two conversations never read each
other's pages, while a login would apply everywhere.

**It is read-only by default.** It navigates and reads; it does not click
buttons, submit forms or type.

## Acting on pages

```sh
export ENIO_BROWSER_ACT=1
```

With that set, the page's controls come back numbered too, and the agent can
act on one:

```
Controls — click one with control: <number>, or add text: to type into it
1. textbox: Search Wikipedia
2. button: Sign in
3. select: Language (English | Deutsch | Français)
```

`control: 1` with `text: "grey-cowled wood rail"` and `enter: true` types into
the search box and submits; `control: 2` alone clicks. Each action re-reads the
page, so what comes back is what the page looks like now. This is the same
closed-list trick as links and menu items: choosing `control: 7` is selection,
composing a CSS selector is generation. A control that has left the page fails
by name — never by hitting whatever moved into its place.

A password field is never one of the controls. It is left off the list, the
page is said to have one, and nothing is typed into a box that has become a
password field since the page was read. Signing in is yours to do, in the
window described under [Staying logged in](#staying-logged-in).

**Why it is off by default.** A reader that cannot act is immune to a page's
instructions in a way no prompt wording achieves — that is the boundary
described in [Agents and routing](agents.md), and turning this on softens it: a
hostile page could talk the model into clicking things, in a session that may
be logged in somewhere. The blast radius stays the browser — `browse` still has
no shell, no filesystem, no email — but inside the browser, enabling this means
trusting the pages you send the agent to. Local and internal addresses stay
unreachable regardless: every request, including form submissions, passes the
same host guard.

## Staying logged in

The agent's browser is its own — a bundled Chromium with its own cookie jar.
It never opens, reads, or imports from your everyday browser. To give it a
login, log in for it:

```sh
enio login github.com
```

That opens a **visible** window. You log in there yourself — the password goes
from your keyboard to the site, never through enio or the model — then close
the window. The cookies the site set are saved to `browser-state.json` in the
data directory, readable only by you, and every later `browse` starts from
them. What the agent's browser picks up while browsing (cookie-consent
choices, a site's own session cookies) is saved the same way, so it survives a
restart. The agent does not sign in anywhere itself: it is never offered a
password field to type into.

`ENIO_BROWSER_PERSIST=0` turns the saved state off entirely, for setups where
cookies on disk are unwelcome; the browser then starts fresh every run and
`enio login` refuses to run.

Two caveats. A saved login raises what `ENIO_BROWSER_ACT` can do — that is the
point, and it is why both are deliberate choices rather than defaults.
And some providers detect automated browsers and refuse their login pages;
a site that blocks the window is a site this cannot help with.

Page text is labelled as data where it enters the model, and is never edited to
remove instruction-shaped sentences — silently rewriting what a page said would
make the trace a lie. The real defence is that the agent reading it cannot act;
see [Agents and routing](agents.md).

One structural exception is edited: chat-template control tokens. A page
containing the literal `<|im_start|>` could otherwise forge a conversation-turn
boundary — an attack no "this is data" label stops, because it happens below the
level the model reasons about. Those tokens are neutralised in place
(`<|im_start|>` becomes `⟨im_start⟩`) in every page, file and OCR result before
the model sees it: the words and the token's name stay, only the exact string
the tokenizer treats as special is gone.

Local and internal addresses are refused before any request: loopback, private
ranges, and the cloud-metadata address. That guard matters more here than for a
hand-typed fetch, because the URL often comes from a page's own link list.

Needs Enio's own browser, which is an add-on: a download of about 270MB.

```sh
enio addons add browser
```

Without it, `browse` isn't offered at all. `enio addons` shows whether it is
there. The browser has to be the one this version of Enio drives, so updating
Enio (running `install.sh` again) fetches the right one when you have added
the browser before, and downloads nothing when you have not. If an update
could not fetch it, `enio addons` says so under the browser's row, and the
same command puts it right.

## Search

`web_search` returns the ranked list **and the text of the top three results**,
in one call. The intended sequence is search, then fetch the best hit — and a
small model reliably stops after the first step and writes a summary of the
search snippets, which reads like an answer and is assembled from search-engine
blurbs. Doing the second step for it removes a decision it gets wrong. Page text
is clipped hard, because the context budget is small.

Pages that return 404 are refused rather than read. A browser renders an error
page exactly as happily as an article, so without checking the status the model
reads "Page Not Found" as content and reasons from it.

**Search works out of the box.** With nothing configured and the browser
add-on installed, `web_search` makes the search in Enio's own browser, on
Bing: a search page loaded the way a browser loads it, with no cookie kept and
none of Enio's logins sent. Without the browser, or when that search fails, it
uses DuckDuckGo's HTML-only endpoint — the page it serves to clients that
cannot run JavaScript. Plain HTML over a plain fetch, no key, no container.
Adverts are dropped before the model sees them: an advert handed to a model as
a result is an advert it will summarise as a recommendation.

Those two are last in the order, not first. Anything configured wins:

| Order | Provider | Set |
|---|---|---|
| 1 | SearXNG | `SEARXNG_URL` |
| 2 | Brave | `BRAVE_API_KEY` |
| 3 | Tavily | `TAVILY_API_KEY` |
| 4 | Enio's browser (Bing) | nothing — the default where the browser is installed; `ENIO_SEARCH_BROWSER=0` turns it off |
| 5 | DuckDuckGo | nothing — the default without the browser, and what is tried when the browser's search fails |

A search in the browser takes a few seconds where the plain page takes a
fraction of one. Enio answers no "are you a person" check on either: a search
that meets one is said to have been turned away.

```sh
docker run -d --name searxng -p 8888:8080 searxng/searxng
export SEARXNG_URL=http://localhost:8888
```

SearXNG is still the one to run if you search a lot. It aggregates ~70 engines
behind one local API and absorbs the maintenance burden of engines changing
their markup — which is exactly the burden the DuckDuckGo path carries itself.

**DuckDuckGo's plain page turns a computer away after several searches in a
short time.** It answers with a check for a person and no results, usually for
some minutes to an hour. Enio says so in place of "no results", sends no search
there for three minutes after one, and the reply says the search could not be
made. If it happens to you often (a scheduled automation that searches, several
searches in one conversation), install the browser add-on or set one of the
three providers above.

**The news of the day.** A request for today's news that names no subject
("the important news for the day", "today's headlines") is searched for as
"top news today", which returns the outlets' own front pages, and each front
page is read as its stories: the headline, its address, and the line the page
puts under it. Name a subject ("today's news about Tesla") and your words are
what is searched, with the pages read as pages.

**Why have the fragile one at all?** Because the alternative was worse. With no
key and no Docker, `web_search` used to be withheld entirely, which left the
model reaching for `web_fetch` and `browse` — and that means *guessing a URL*. A
4B model guessing `cnet.com/best-products/best-bluetooth-speakers-under-150-dollars`,
landing on a 404 and reporting that no such page exists is the failure this
removes. A search that occasionally breaks beats a URL that is always a guess,
and when it does break the result is one provider returning nothing rather than
a confident wrong answer.

Scraping Google or Bing is still not offered. They actively defend against it
and a headless browser only delays the breakage.
