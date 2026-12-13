---
title: Train my model
layout: default
nav_order: 25
---

# Train my model

Your own model is small, and there are tasks it does not do unaided. A
cloud model can do them with Enio's tools. **Train my model** turns what
the cloud model did into a **lesson**: the request and the tool calls that
did it. A lesson is shown to your own model just before a request of the
same kind, and only after a check on your machine measured that showing it
helps.

A lesson is an example in the prompt. It does not change the model's
weights, and nothing here starts a training run.

Open it from the graduation cap in the top bar, or type "open training".

## An exercise

1. **Turn a cloud model on for chat**, in the model menu at the foot of
   the window. See [Models](models.md). While it is on, your messages and
   what Enio's tools return are sent to that provider.
2. In **Exercises**, pick what the task is about and type it: "Set the
   volume to 30 percent".
3. Type the same kind of task with another value: "Set the volume to 65
   percent". The lesson is checked on this one, never on the task itself.
   With the lesson shown, doing the same task again only shows it can be
   copied.
4. Press **Show how**. A new conversation opens with the task in the
   message box. Nothing has been sent: you send it, like any message. What
   the cloud model does is real, and a plan, a message or a form still
   waits for you.
5. Approve the card it ends on. A reply holds a lesson only when it
   worked: every call went through and its card was accepted.
6. Back in Train my model, under **Practice so far**, press **Make a
   lesson**.
7. Under **Lessons**, press **Check**. Enio asks your own model the other
   request twice, once with nothing shown and once with the lesson. It runs
   apart from your conversations with stand-ins for every tool, so nothing
   is opened, sent or written. A chat is slow meanwhile, and a check does
   not start while a reply is being written.
8. Read the calls, then **Keep** it or **Discard** it.

The check says one of three things, for the model that is running:

| | |
|---|---|
| The model does it unaided | The lesson is not needed, and is not shown. |
| Helps | Not done without it, done with it. Kept, it is shown. |
| Does not help | Not done either way. It is not shown. |

Switch models and every lesson is unmeasured again: what helps one model
says nothing about another.

**Read the calls.** The count compares each attempt to the way the lesson
does it. It cannot tell a command that works from one with the right
words, and it counts another way that works as a miss.

## When a kept lesson is shown

On the first message of a conversation, when that message is one of the
requests the lesson was checked on, or the same sentence with another
value. A lesson checked on "Set the volume to 30 percent" and "Set the
volume to 65 percent" is shown for "Set the volume to 45 percent" and not
for "Turn the volume down". Later messages, automations and scheduled runs
are never shown one. Each lesson's row says where it is shown, or why it is
not.

A lesson shows how, never what. If the model answers with the lesson's own
folder name or number in place of yours, that call is refused before it
does anything.

## Lessons that came with Enio

They are listed under **Came with Enio**, each with a switch. One starts
unmeasured on your model until you check it. **Score my model** asks your
model every task that came with Enio with nothing shown, and says how many
it does in each area. It is how to learn what a new model needs.

There are none for the web: Enio searches before that agent's model is
asked, and a lesson was measured to change nothing there.

## From a reply

The **From a reply** tab lists replies a cloud model gave in your ordinary
conversations and says which hold a lesson. Under a reply your own model
got wrong, **Teach** asks a bigger model whose miss it was; when it was the
model's, it offers to bring the request here as an exercise.

## What leaves this computer

Nothing, by anything on this page. The cloud model answers the practice
conversation because you turned it on for chat, as it would any
conversation. Making, checking and keeping a lesson happen on this
machine. A practice conversation stays in History, marked **Practice**,
and is left out of memory and of the suggestions for what to automate.

## Automations

Describing an automation is taught another way, by one that worked. Under
**Automations**, with a cloud model answering your conversations, Compose
can have it draft the steps after showing you what is sent. Save it and
run it once, and it becomes an example Enio's own model is shown the next
time you describe one. More in
[Automations](pipelines.md#having-a-cloud-model-draft-one).

To propose one of your lessons for everybody, see
[Contributing a lesson](contributing-lessons.md).

The same from a terminal is `enio lessons`, in
[Agents and routing](agents.md#lessons-showing-your-model-how-a-task-is-done).
