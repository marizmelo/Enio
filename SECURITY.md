# Security policy

Enio runs a model with tools on your own computer. Depending on what you
turn on, it can read your files, run commands, read your mail and act in
your apps. A security bug in Enio is a bug on somebody's machine, so a
report goes ahead of other work.

## Reporting a vulnerability

Report privately, not in a public issue, pull request or discussion:
open the repository's **Security** tab and press **Report a
vulnerability**
([direct link](https://github.com/marizmelo/Enio/security/advisories/new)).
Only the maintainer can read what you send there.

A useful report says:

- what someone could do with it, and what they need first (the bearer
  token, a page you open, a file Enio reads, a mail in your inbox)
- the steps, or a proof of concept
- the commit you tested (`git rev-parse --short HEAD`), your operating
  system, and which model and backend Enio was using
- which switches were on (`ENIO_DESKTOP`, `ENIO_BROWSER_ACT`,
  `ENIO_EMAIL_SEND`, a cloud model answering the conversation)

You will get a reply in the advisory. Please give a fix the time it needs
before you publish, and say if you want to be credited.

## Supported versions

Enio has no numbered releases yet. Fixes land on `master`; test against
the latest `master` before you report.

## What counts

These are in scope, and each is a rule the code is meant to hold:

- **Reaching the agent without its key.** Every route but `/ping` needs
  the bearer token, on loopback too. A paired device's key must not
  reach `/devices`.
- **Content that makes Enio act.** A web page, file, attachment, email or
  tool result that forges a role boundary in the prompt (Enio defangs
  control tokens such as `<|im_start|>` in everything a tool returns), or
  that steers a send, a click or a plan.
- **An action without a person's press.** No tool, turn, automation or
  schedule may send mail, save an app's row, run a computer plan, create
  or open a project, or send anything to a cloud model. Each of those
  needs a person to press something.
- **Escaping where Enio may read and write.** A path that leaves the
  workspace or an open project's folders, or a command that gets past the
  coder's allowlist.
- **A secret leaving.** A cloud model's key, the bearer token, or a
  device key shown in a route, an error, a log or a trace. Or a password
  field the browser tool can see or type into.
- **A switch that does more than it says.** `ENIO_DESKTOP`,
  `ENIO_BROWSER_ACT` and `ENIO_EMAIL_SEND` each widen what Enio can do, on
  purpose. A bug that reaches past what the switch describes is in scope.

These are by design, and documented:

- **Whoever holds the bearer token can do what the app can do,** including
  running shell commands as you through the coder, sending a waiting
  message, approving a plan and spending a cloud key. Treat the token like
  an SSH private key. [Reaching the agent from anywhere](docs/remote-access.md#read-this-first)
  lists everything it reaches.
- **The coder runs as you.** Its refusal to name `cloud.json` or the token
  file guards against a one-line read; it is not a wall.
- **What the model says.** A wrong or invented answer is a bug to report
  in an ordinary issue, unless it leads to an action nobody approved.

## How Enio is meant to be safe

- The agent listens on `127.0.0.1` unless `ENIO_AGENT_HOST` says
  otherwise. To reach it from elsewhere, put Tailscale or Cloudflare
  Tunnel in front, as
  [Reaching the agent from anywhere](docs/remote-access.md) describes.
- Anything that can change the computer is off until you turn it on, and
  a plan the model writes is shown to you before it runs.
- The model writes a message; you send it. Sending is off until
  `ENIO_EMAIL_SEND=1`, and IMAP is opened read-only.
- Nothing leaves the machine for a cloud model unless you press for it or
  turn a cloud model on for the conversation, and every reply it writes
  is marked with its name.
