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

## Learn how, under a reply

You do not have to open Train my model to teach a task. A card appears
under the reply when your own model is stuck on a request to do something
on this computer. Stuck is one of three things, and each is something Enio
can tell, never the model's own opinion of its answer:

- it did nothing ("set volume to 45 percent" answered "no tool is
  available");
- the plan it proposed failed when it ran;
- the plan it proposed has a step Enio can tell is wrong before anything
  runs. The plan's card then says **Enio is not sure this will work**, and
  why: a step that does not compile or parse, a command that is not on
  this computer, an app there is none of, or a button or menu item named
  without Enio having read that window's buttons or menus first. Nothing
  of the plan is run to find out. You can still run it; the card is there
  if you would rather ask first.

A request that asks for more than opening an app, where the app was
opened and nothing else done, counts as the first of these.

The card:

1. **Ask … how.** One press sends one request to the cloud model named on
   the button. What is sent is said on the card: your request, what kind
   of computer this is, and the definition of Enio's plan tool. You can
   add one line of your own in the box. It needs a key saved under
   Connections, AI Models; chat does not have to be on a cloud model.
2. **Read the answer.** It is shown on the card, each step with the text
   it would run, and nothing of it has run. If it is not what you want,
   write a line in the box (more context, another way to do it, an option
   of your own) and ask again; the earlier answer is sent back with your
   line, and after a plan failed so are the steps that failed and the
   first line of the failure.
3. **Try it on my own model.** Your own model is asked the same request
   again with the answer as its example, and proposes a plan. The card
   says whether that plan's steps are the answer's, with the answer still
   shown. If they are not, **Put these steps on the plan** hands the
   answer's steps to the plan's card; nothing runs until you run it.
   Beside a plan Enio is not sure of, that button is there as soon as the
   answer is, with no second try needed.
4. **Read the plan, change it if it is wrong, and approve it**, as with
   any plan. Review opens each step as text you can edit and test alone.
5. Once it has run, the card shows the steps that ran and offers **Save
   lesson**. Saved, your own model is shown those steps the next time you
   send that sentence.

A lesson saved this way is for that sentence, and when the sentence holds
one number that went into the steps, for the same sentence with another
number: saved from "set volume to 45 percent", it is also shown for "set
volume to 60%". Nothing else in a sentence is read as a value. It was tried on its own
request, which shows the example can be followed and nothing about another
request of its kind. To widen it, give it other requests in Train my model
and press Check; what was found before is then forgotten, so it is not
shown again until that check says it helps.

### Have it do it this once

The card has a smaller choice, **Have … do it this once**, for when you
want the thing done more than you want your own model to do it. The cloud
model answers that one reply in place of your own model, with Enio's
tools, exactly as the arrow under a reply does. It sends more than asking
how: this conversation, and whatever Enio's tools read for that reply. It
is marked with the model's name. Everything it does goes through the same
approvals: a plan it writes waits for you like any plan.

Once its plan has run, the card offers to save the steps that ran as a
lesson for that sentence. Such a lesson has not been tried on your own
model, and Train my model says so on its row: "your own model has not yet
been asked with them shown". The same is true of a lesson saved from steps
you put on a plan yourself.

### After any other plan that fails

The whole card above is for the first message of a conversation, done by
the agent that works on this computer. A run of another kind that fails
gets a smaller card: an automation Enio drafted in the conversation whose
steps did not finish, or a plan that failed further down a conversation.
It offers **Have … do it this once** and nothing else. Nobody is asked
how, because that question is about one plan on this computer. If the
cloud model then does the whole request as one plan on this computer, and
that plan runs, the card offers to save it as a lesson for that sentence.

### Asking without waiting

Under Connections, AI Models, Cloud there is a setting, **When Enio is
stuck**. It starts on **Wait for me to ask**, where nothing is sent until
you press. Set to a provider, the first question for a request is sent by
itself, and the card opens already holding the answer, with a line saying
it was asked without waiting for you.

What it sends is what **Ask … how** sends: your request as you typed it,
what kind of computer this is, and the definition of Enio's plan tool. Not
the conversation, no file, nothing a tool read. Each one is billed to the
key you saved. It is sent once for a request; asking again is your press.
It is not sent for a conversation you open again later. The answer is
shown and never run, and any plan still waits for your approval. The
setting never hands a reply to the cloud model: that is always a press.
Taking the provider's key away turns it off.

**Correcting one.** A lesson holds the steps that ran, including any change
you made before approving. To correct it later, send the sentence, change
the plan it leads to before approving, and the card offers to update the
lesson with what ran. To drop it, strike it in Train my model.

The card is offered for the first message of a conversation, and for
things done on this computer. It is not offered while a cloud model answers
the conversation, which needs no example.

## When a kept lesson is shown

When a message is one of the requests the lesson was checked on, or the
same sentence with another value. A lesson checked on "Set the volume to 30 percent" and "Set the
volume to 65 percent" is shown for "Set the volume to 45 percent" and not
for "Turn the volume down". On a later message of a conversation your
model is shown the lesson and that message, not what was said before it.
Automations and scheduled runs are never shown one. Each lesson's row says where it is shown, or why it is
not.

A message that fits a kept lesson also goes straight to the lesson's
agent. Enio does not ask which agent should answer, because the lesson
already says: that question is the slowest part of deciding, and before
this it could send the message to an agent the lesson was not for. A
message you send to an agent by name still goes to that agent.

### Making a lesson cover similar requests

A lesson saved under a reply is shown for its own sentence. To have it
cover the same sentence with other text, another number or another name,
it is checked on two such requests. **Make it reusable…** on the card
that saved it opens the lesson here with the requests already in the box
when there are some to offer:

- the two the cloud model gave with its answer, when you asked it how;
- your sentence with other text, when it quotes one text
  (`write "hello"`);
- your sentence with another number, when it holds one.

Otherwise type them, one a line. The words that differ from your sentence
are what the lesson takes as its value.

**Check on these** asks your own model each request with the lesson shown
and without. If the lesson helps, the requests are kept with it and it is
shown for that sentence with any value in that place. If it does not, or
your model does them unaided, nothing changes: the lesson stays shown for
its own sentence. In a terminal: `enio lessons widen mine-512`.

One lesson has one value in one place. "Write hello" and "write hello and
make it plain text" are two lessons, and a lesson for TextEdit is not
shown for another editor.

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

One thing, by one press: **Ask … how** on the card under a reply sends
what the card says it sends. Nothing else on this page sends anything. The
cloud model answers a practice conversation because you turned it on for
chat, as it would any conversation. Making, checking and keeping a lesson happen on this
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
