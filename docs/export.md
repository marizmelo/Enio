---
title: Export and load
layout: default
nav_order: 28
---

# Export and load

Everything Enio holds for you can be taken to one zip file, and put back from one: to move to another computer, to keep a copy, or to start over and bring back only some of it.

In the Mac app: **Settings**, **Your data**. In a terminal: `enio export` and `enio import`.

## What you can take

You tick what goes in. Everything is ticked to begin with except the last row.

| Group | What it is |
|---|---|
| Conversations | What you and Enio said, what each reply did, the plans and the messages written in them |
| Memory | The facts Enio keeps about you, your preferences, the examples you kept |
| Automations | Your automations, their schedules and past runs, and what Enio watches for you |
| Scripts | The computer scripts you saved |
| Lessons | The lessons you kept for Enio's own model |
| Apps | The apps you added or made, with their records |
| Projects | Their instructions, notes and what Enio made in them. Not the folders you attached: those are yours and stay where they are |
| Skills and agents | The skills you wrote or changed, the agents you made |
| Notes | Enio's notes |
| Library | The documents you put in the library |
| Assets | What Enio made for you and the files you attached. Installed packages (`node_modules`) are left out |
| Faces | The photo faces you made, the 3D head, and which one is shown |
| Meetings | Recordings and what was written from them |
| Settings | Enio's manner and the editor it hands code to |
| MCP servers | The servers you set up |
| Trained adapters | What a training run produced. Large |
| Accounts, keys and logins | Your connected accounts, the keys saved for cloud models, and the website logins made with `enio login` |

### Accounts, keys and logins

This row is off until you tick it, and it says why when you do. With these three files, whoever has the zip can read and send from your connected account, make billed requests on your cloud keys, and be signed in to the sites you logged Enio into. **The zip is not encrypted.** Tick the row to move to a new computer without connecting everything again, and keep the file where only you can read it. Leave it off for a copy you put anywhere else.

MCP servers join this rule when one of them holds a key in its settings: the row is then off until ticked too.

### What is never in the file

- **This Enio's own key, and the phones paired with it.** A new install makes its own key and phones are paired again. Two Enios answering to one key would be one too many.
- **The switches for what Enio may do on this computer:** desktop control, running scripts marked safe without asking, sending mail, acting in a browser, each app's switch. You turn those on again on the computer they are for.
- **The `env` file.** It holds folder paths of this computer and those same switches.
- **The model, and what is installed:** the model runtime, the voice and vision add-ons, the caches. They are downloaded again.

## Exporting

**Settings → Your data → Export…** asks where to save, and writes the file. It is readable by you only.

```sh
enio export                       # everything but keys, to enio-export-<date>.zip here
enio export ~/Desktop/mine.zip    # to a file you name
enio export --list                # what is here, group by group
enio export --only apps,notes     # only these
enio export --without assets      # everything but these
enio export --keys                # also accounts, keys and logins
```

A group with nothing in it is left out of the file.

## Loading a file

**Settings → Your data → Choose a file…** shows what the file holds and what each group would replace here, before anything changes. You tick what to load; keys and logins are off until ticked. **Load** does it.

```sh
enio import mine.zip                 # shows what it holds and what it replaces, then asks
enio import mine.zip --only notes    # only these
enio import mine.zip --keys --yes    # with keys, without being asked
```

What a load replaces:

- **Conversations, memory, automations, scripts, lessons:** the group as it is here goes, and the file's takes its place. They are not mixed: a conversation's number on one computer is another conversation's on the next.
- **Apps, projects, skills, assets, faces, meetings:** an app in the file replaces the app of the same name here, whole. The ones the file does not hold stay.
- **Notes, library, settings:** file by file.

**Before anything is replaced it is exported**, to `exports/before-load-<date>.zip` in Enio's data folder, and the page says where. Loading that file puts back what was there.

After a load in the Mac app, press **Reload the window**. After one in a terminal, quit Enio and open it again.

Load only a file you exported. Its apps, skills and MCP servers are used as they come, and an MCP server is a command Enio starts.

## Without the assets

Assets are the largest group and nothing needs them. A conversation loaded without its assets still opens: where a reply made files, the card under it says **These files cannot be found on this computer**, the file viewer says the file is no longer there, and the Assets panel lists what is on disk. Ask for the file again and Enio makes it again.

## Who can do this

The Mac app and the terminal on the computer Enio runs on. A [paired phone](phone.md) cannot export or load: an export can hold every key, and a load can replace every conversation. See [remote access](remote-access.md) for what Enio's own key can reach.
