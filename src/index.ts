#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { homedir } from "node:os";

/**
 * uv, wherever it actually is. install.sh puts it in ~/.local/bin and uses
 * it from there during its own run — but a terminal that never sourced the
 * profile has no such PATH entry, and a bare spawn("uv") died as an
 * unhandled 'error' event (spawn uv ENOENT) instead of a sentence.
 */
function uvBin(): string {
  const installed = join(homedir(), ".local", "bin", "uv");
  return existsSync(installed) ? installed : "uv";
}

/** Exit code of a spawned child, with a spawn failure as 127 rather than an
 *  unhandled 'error' event crashing the CLI. */
function spawnExit(child: ReturnType<typeof spawn>): Promise<number> {
  return new Promise((r) => {
    child.on("error", () => r(127));
    child.on("exit", (c) => r(c ?? 1));
  });
}
import { existsSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { ensureToken } from "./auth.js";
import { join } from "node:path";
import { activeBackend, config, ensureDirs, projectRoot } from "./config.js";
import { sendingOn, sendingSetByEnv, setSending } from "./sending.js";
import { canRunMaple, whyNoMaple } from "./platform.js";
import { registerModelClient, unregisterModelClient } from "./model-clients.js";
import {
  ensureBackend,
  modelServerCommand,
  modelServerPid,
  venvPythonPath,
  WAIT_FOR_EXISTING_TICKS,
  type RunningBackend,
  moveOffHeldPort,
} from "./runtime.js";
import { cannotServe } from "./llama-runtime.js";
import { catalogueModel } from "./model-catalogue.js";
import {
  availableModels,
  cannotSwitch,
  currentModelId,
  currentModelLabel,
  deleteModelWeights,
  modelWeightsBytes,
} from "./model-settings.js";
import { builtinSkillsDir, findSkill, loadSkills, skillContents, skillsDir } from "./skills.js";
// Only the scheduler itself: `enio daemon` hosts it. The task CLI is gone --
// a schedule is a property of an automation now, set in the app or over the
// API, not a separate thing with its own verbs.
import { addTask, listTasks, removeTask, startScheduler, validateSchedule } from "./tasks.js";
import {
  deletePipeline,
  getPipeline,
  listPipelines,
  listRuns,
  runPipeline,
  savePipeline,
} from "./pipelines.js";
import { ABILITIES } from "./abilities.js";
import { analyse, draftSkill } from "./suggest.js";
import { visionStatus } from "./vision.js";
import { mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { BACKENDS } from "./backends.js";
import {
  addPreference,
  listExemplars,
  listPreferences,
  removePreference,
} from "./memory/learning.js";
import { repl } from "./repl.js";
import { serve } from "./server.js";
import { inspect } from "./inspect.js";
import { serverIsUp } from "./model.js";
import {
  forgetFact,
  indexPending,
  rememberFact,
  resetDerived,
  searchGraph,
  stats,
} from "./memory/store.js";
import { buildRegistry } from "./tools/index.js";
import { closeMcp } from "./tools/mcp.js";

const [, , command = "chat", ...rest] = process.argv;

/**
 * The ability a CLI-built step runs as, from the agent the user named.
 *
 * A node carries an ability, and the ability decides which agent runs it --
 * so "--agent coder" has to become an ability whose specialist is the coder.
 * Preferring the bare `@agent ___` template picks the general-purpose tile
 * for that agent rather than a narrow one like "Search my project", which
 * would quietly scope the step.
 */
function abilityForAgent(agent: string | undefined) {
  if (!agent) return ABILITIES.find((a) => a.id === "prompt") ?? ABILITIES[0]!;
  const mine = ABILITIES.filter((a) => a.specialist === agent);
  return mine.find((a) => new RegExp(`^@${agent} ___$`).test(a.promptTemplate)) ?? mine[0] ?? null;
}

/** The name that makes a task a pipeline's schedule -- the same reserved
 *  shape the panel uses, so a CLI schedule shows up on the clock chip. */
function schedulePipeline(id: string, name: string, cron: string): string {
  const next = validateSchedule(cron);
  if (!next.ok) throw new Error(`${next.reason} — cron is "minute hour day month weekday".`);
  removeTask(`auto-${id}`);
  addTask({ name: `auto-${id}`, pipeline: name, schedule: cron });
  // Local time, not ISO: cron fires in the machine's timezone, and printing
  // UTC made a 09:00 schedule report "16:00" -- a number the user cannot
  // reconcile with what they asked for.
  return `"${name}" runs ${cron} — next ${localTime(next.next)}`;
}

/** When something happens, in the timezone the schedule actually uses. */
function localTime(at: Date): string {
  return at.toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** The cron a pipeline is scheduled with, or null. */
function scheduleFor(id: string): string | null {
  const row = listTasks().find((t) => t.name === `auto-${id}`);
  return row?.enabled ? row.schedule : null;
}

async function main(): Promise<void> {
  ensureDirs();

  switch (command) {
    case "start":
      await startEverything(rest.includes("--think"));
      break;

    case "chat": {
      const cont = rest.indexOf("--continue");
      await repl({
        showThinking: rest.includes("--think"),
        // Bare --continue resumes the latest; --continue <id-prefix> picks one.
        resume:
          cont === -1
            ? undefined
            : rest[cont + 1] && !rest[cont + 1]!.startsWith("--")
              ? rest[cont + 1]
              : "latest",
      });
      break;
    }

    case "chats": {
      const { listConversations } = await import("./memory/store.js");
      const all = listConversations();
      if (all.length === 0) {
        console.log("No stored conversations yet.");
        break;
      }
      for (const c of all) {
        const when = new Date(c.lastAt).toISOString().replace("T", " ").slice(0, 16);
        console.log(`${c.id.slice(0, 8)}  ${when}  ${String(c.messages).padStart(3)} msgs  ${c.title}`);
      }
      console.log(`\nContinue one:  enio chat --continue <id>`);
      break;
    }

    case "serve": {
      // A headless server can start scoped: --project activates before
      // anything listens, so every conversation it hosts is tagged and the
      // coder's tools see the attached folders from the first request.
      const proj = rest.indexOf("--project");
      if (proj !== -1) {
        const ref = rest[proj + 1];
        if (!ref || ref.startsWith("--")) {
          console.error("Usage: enio serve --project <name|id>");
          process.exit(1);
        }
        const { openProject } = await import("./project.js");
        const { buildIndexInBackground } = await import("./project-index.js");
        try {
          const opened = openProject(ref);
          buildIndexInBackground(opened);
          console.log(`project: ${opened.name} (${opened.type})`);
        } catch (err) {
          console.error((err as Error).message);
          process.exit(1);
        }
      }
      await serve();
      break;
    }

    case "projects": {
      const { listProjects } = await import("./project.js");
      const all = listProjects();
      if (all.length === 0) {
        console.log("No projects yet. Create one:  enio project new <name>");
        break;
      }
      for (const p of all) {
        const opened = p.lastOpenedAt
          ? new Date(p.lastOpenedAt).toISOString().replace("T", " ").slice(0, 16)
          : "never";
        console.log(
          `${p.id.slice(0, 8)}  ${p.type.padEnd(8)}  ${String(p.attachments.length).padStart(2)} attached  ${opened}  ${p.name}` +
            (p.description ? `  ${p.description}` : ""),
        );
      }
      console.log(`\nOpen one:  enio project open <name>`);
      break;
    }

    case "project": {
      const projectApi = await import("./project.js");
      const sub = rest[0];
      const argAfter = (flag: string): string | undefined => {
        const at = rest.indexOf(flag);
        const value = at === -1 ? undefined : rest[at + 1];
        return value && !value.startsWith("--") ? value : undefined;
      };

      try {
        switch (sub) {
          case "new": {
            const name = rest[1];
            if (!name || name.startsWith("--")) {
              console.error(`Usage: enio project new <name> [--type code|planning] [--desc "..."]`);
              process.exit(1);
            }
            const created = projectApi.createProject({
              name,
              type: argAfter("--type"),
              description: argAfter("--desc"),
            });
            console.log(`Created project "${created.name}" (${created.type})`);
            console.log(`  attach folders:  enio project attach ${created.name} <path> [--note "..."]`);
            console.log(`  start working:   enio project open ${created.name}`);
            break;
          }

          case "attach": {
            const [, ref, path] = rest;
            if (!ref || !path || path.startsWith("--")) {
              console.error(`Usage: enio project attach <name|id> <path> [--note "what this is for"]`);
              process.exit(1);
            }
            const target = projectApi.findProject(ref);
            if (!target) {
              console.error(`No project matches "${ref}".`);
              process.exit(1);
            }
            const attachment = projectApi.attachPath(target.id, path, argAfter("--note") ?? "");
            console.log(
              `Attached ${attachment.kind} as "${attachment.alias}"` +
                (attachment.note ? ` — ${attachment.note}` : ""),
            );
            break;
          }

          case "instructions": {
            const ref = rest[1];
            const target = ref ? projectApi.findProject(ref) : null;
            if (!target) {
              console.error(`Usage: enio project instructions <name|id>`);
              process.exit(1);
            }
            // $EDITOR on a temp file, like git commit: the cap is enforced on
            // save, and a refused save loses nothing — the text is echoed.
            const { spawnSync } = await import("node:child_process");
            const { mkdtempSync, readFileSync: readTmp, writeFileSync: writeTmp } = await import("node:fs");
            const { tmpdir } = await import("node:os");
            const dir = mkdtempSync(join(tmpdir(), "enio-instructions-"));
            const file = join(dir, "INSTRUCTIONS.md");
            writeTmp(file, target.instructions);
            const editor = process.env.EDITOR ?? process.env.VISUAL ?? "vi";
            const run = spawnSync(editor, [file], { stdio: "inherit" });
            if (run.status !== 0) {
              console.error(`${editor} exited with ${run.status}; nothing saved.`);
              process.exit(1);
            }
            const text = readTmp(file, "utf8").trim();
            try {
              projectApi.updateProject(target.id, { instructions: text });
              console.log(`Saved (${text.length} characters).`);
            } catch (err) {
              console.error((err as Error).message);
              console.error(`\nYour text, so it is not lost:\n${text}`);
              process.exit(1);
            }
            break;
          }

          case "delete": {
            const ref = rest[1];
            const target = ref ? projectApi.findProject(ref) : null;
            if (!target) {
              console.error(`Usage: enio project delete <name|id>`);
              process.exit(1);
            }
            projectApi.deleteProject(target.id);
            console.log(
              `Deleted project "${target.name}". Its conversations are kept — see enio chats.`,
            );
            break;
          }

          case "open": {
            const ref = rest[1];
            if (!ref || ref.startsWith("--")) {
              console.error(`Usage: enio project open <name|id>`);
              process.exit(1);
            }
            const opened = projectApi.openProject(ref);
            const { buildIndexInBackground } = await import("./project-index.js");
            buildIndexInBackground(opened);
            const { latestSessionForProject } = await import("./memory/store.js");
            const resume = latestSessionForProject(opened.id);
            await repl({
              showThinking: rest.includes("--think"),
              resume: resume ?? undefined,
            });
            break;
          }

          default:
            console.error(
              `Usage:\n` +
                `  enio project new <name> [--type code|planning] [--desc "..."]\n` +
                `  enio project attach <name|id> <path> [--note "..."]\n` +
                `  enio project instructions <name|id>\n` +
                `  enio project open <name|id>\n` +
                `  enio project delete <name|id>\n` +
                `  enio projects`,
            );
            process.exit(1);
        }
      } catch (err) {
        console.error((err as Error).message);
        process.exit(1);
      }
      break;
    }

    case "inspect":
      await inspect();
      break;

    case "up":
      await startModelServer();
      break;

    case "index": {
      const report = await indexPending((m) => console.log(m));
      console.log(
        `\nIndexed ${report.sessions} session(s): ` +
          `${report.summaries} summaries, ${report.triples} triples.`,
      );
      break;
    }

    case "reindex": {
      console.log("Discarding the derived graph and rebuilding from the raw log...");
      resetDerived();
      const report = await indexPending((m) => console.log(m));
      console.log(
        `\nRebuilt from ${report.sessions} session(s): ${report.triples} triples.`,
      );
      // The gap ledger is derived from the traces the same way the graph is
      // derived from the transcripts, so a full rebuild replays it too.
      const { rebuildGaps } = await import("./memory/gaps.js");
      console.log(`Gaps: ${rebuildGaps()} question(s) nothing covered, replayed from the traces.`);
      // The library index is derived the same way -- the files on disk are
      // the source of truth -- so a full rebuild owns it too.
      const { resetLibrary, scanLibrary } = await import("./library.js");
      console.log("Rebuilding the document library from disk...");
      resetLibrary();
      const lib = await scanLibrary({ onProgress: (m) => console.log(m) });
      console.log(`Library: ${lib.files} file(s), ${lib.chunks} chunk(s) indexed.`);
      break;
    }

    case "library": {
      const { libraryRoot, libraryStatus, scanLibrary } = await import("./library.js");
      if (rest[0] === "scan") {
        const report = await scanLibrary({ onProgress: (m) => console.log(m) });
        console.log(
          `Scanned ${report.files} file(s): ${report.indexed} (re)indexed, ` +
            `${report.removed} removed, ${report.chunks} chunk(s).`,
        );
        break;
      }
      const status = libraryStatus();
      console.log(`Library at ${libraryRoot()}`);
      if (status.categories.length === 0) {
        console.log(
          `Empty. Drop files there to make them searchable; ` +
            `each subfolder you create is a category.`,
        );
        break;
      }
      for (const cat of status.categories) {
        console.log(`  ${cat.name.padEnd(16)} ${cat.files} file(s), ${cat.chunks} chunk(s)`);
      }
      console.log(`${status.docs} document(s), ${status.chunks} chunk(s) total.`);
      if (status.pendingEmbeddings > 0) {
        console.log(
          `${status.pendingEmbeddings} chunk(s) awaiting embeddings (keyword-only until then); ` +
            `they retry on the next scan.`,
        );
      }
      break;
    }

    case "remember": {
      const text = rest.join(" ").trim();
      if (!text) {
        console.error('Usage: enio remember "some durable fact"');
        process.exit(1);
      }
      const corrects = rest.includes("--corrects");
      const fact = rest.filter((a) => a !== "--corrects").join(" ").trim();
      const result = await rememberFact(fact, { pinned: true, source: "cli", corrects });
      console.log(result.stored ? `Remembered: ${fact}` : `Not stored (${result.reason}).`);
      for (const old of result.superseded) console.log(`  replaces: ${old}`);
      break;
    }

    case "forget": {
      const target = rest.join(" ").trim();
      console.log(forgetFact(target) ? "Forgotten." : "No matching fact.");
      break;
    }

    case "sources": {
      // How each place knowledge came from has fared: a counter, read
      // before it is used for anything, because a month of single-user
      // data is what it takes for these numbers to mean something.
      const { sourceLedger } = await import("./memory/sources-ledger.js");
      const rows = sourceLedger();
      if (rows.length === 0) {
        console.log("No sourced knowledge yet: facts with an origin, or good answers that read a page, show up here.");
        break;
      }
      console.log(`${"source".padEnd(36)} facts  live  superseded  pinned  good answers`);
      for (const r of rows) {
        console.log(`${r.source.slice(0, 35).padEnd(36)} ${String(r.facts).padStart(5)} ${String(r.live).padStart(5)} ${String(r.superseded).padStart(11)} ${String(r.pinned).padStart(7)} ${String(r.good).padStart(13)}`);
      }
      break;
    }

    case "accounts": {
      // Whose account is which, from the terminal: the same two facts the
      // panel edits, because a headless install has no panel.
      const acc = await import("./accounts.js");
      const sub = rest[0];
      if (sub === "owner" && rest[1] && rest[2]) {
        const a = acc.setAccountOwner(rest[1], rest[2] as "agent" | "user", rest.slice(3).join(" ") || undefined);
        console.log(a ? `${acc.describeAccount(a)}` : "No such account.");
        if (!a) process.exit(1);
        break;
      }
      if (sub === "default" && rest[1]) {
        acc.setDefaultAccount(rest[1] === "none" ? null : rest[1]);
        console.log(rest[1] === "none" ? "No default account." : `Default: ${rest[1]}`);
        break;
      }
      const all = acc.listAccounts();
      if (all.length === 0) {
        // None ships: the address Enio sends from is one each person makes
        // for it, so "none" here is the state of every new install.
        console.log("No accounts connected, and none comes with Enio. In the app, Settings connects an address of Enio's own and Connections connects yours. See docs/accounts.md.");
        break;
      }
      const dflt = acc.defaultAccountId();
      for (const a of all) {
        console.log(`${a.id === dflt ? "*" : " "} ${a.id}  ${acc.describeAccount(a)}\n      ${a.grants.join(", ")}`);
      }
      console.log(`\n  enio accounts owner <id> agent|user [label]   whose account it is\n  enio accounts default <id|none>              the account a conversation uses unless told otherwise`);
      break;
    }

    case "outbox": {
      // The messages Enio wrote and nobody has sent yet, from a terminal:
      // a headless install has no card to press Send on. The same store
      // and the same checks as the window's buttons.
      const box = await import("./outbox.js");
      const sub = rest[0];
      const show = (d: ReturnType<typeof box.getDraft> & object) =>
        `${d.id.slice(0, 8)}  ${d.status.padEnd(9)} from ${box.draftSender(d)}\n` +
        box
          .renderDraft(d)
          .split("\n")
          .map((l) => `    ${l}`)
          .join("\n") +
        (d.lastError ? `\n    ! ${d.lastError}` : "") +
        (d.result ? `\n    ${d.result}` : "");
      if (sub === "show" || sub === "send" || sub === "drop") {
        const draft = rest[1] ? box.findDraft(rest[1]) : null;
        if (!draft) {
          console.error(rest[1] ? `No one waiting message starts with "${rest[1]}". List them with: enio outbox` : `Usage: enio outbox ${sub} ID`);
          process.exit(1);
        }
        if (sub === "show") {
          console.log(show(draft));
          break;
        }
        // The revision read here is the one acted on: this command printed
        // nothing first, so what goes is what the list showed.
        const done = sub === "send" ? await box.sendDraft(draft.id, draft.revision) : box.discardDraft(draft.id);
        if (!done.ok) {
          console.error(done.message);
          process.exit(1);
        }
        console.log(box.recordDraftOutcome(done.draft) || done.draft.result || done.draft.status);
        break;
      }
      const drafts = box.listDrafts({ status: sub === "all" ? undefined : "pending" });
      if (drafts.length === 0) {
        console.log(sub === "all" ? "Nothing has been written." : "Nothing is waiting to be sent.");
        break;
      }
      console.log(drafts.map(show).join("\n\n"));
      console.log(
        `\n  enio outbox show ID    the whole message\n  enio outbox send ID    send it${sendingOn() ? "" : " (sending is off: enio sending on)"}\n  enio outbox drop ID    discard it\n  enio outbox all        sent and discarded ones too`,
      );
      break;
    }

    case "machine": {
      // What is on this computer and what Enio can do with each thing: the
      // page under Settings, for an install that has no window.
      const { describeMachine, thisMachine } = await import("./machine.js");
      const registry = await buildRegistry();
      if (rest[0] === "--json") console.log(JSON.stringify(thisMachine(registry), null, 2));
      else console.log(describeMachine(thisMachine(registry)));
      process.exit(0);
    }

    case "packs": {
      // The app packs: which apps Enio has actions for, and the switch
      // for each. `enio packs off reminders` is the person's standing
      // answer to "may Enio use this app", and it is theirs alone.
      const { describePacks, packStatus, setPackOn } = await import("./packs.js");
      if (rest[0] === "on" || rest[0] === "off") {
        if (!rest[1] || !setPackOn(rest[1], rest[0] === "on")) {
          console.error(`No app pack named "${rest[1] ?? ""}". One of: ${packStatus().packs.map((p) => p.id).join(", ") || "(none)"}`);
          process.exit(1);
        }
        console.log(`${rest[1]} is ${rest[0]}. A running Enio uses this from its next message.`);
        process.exit(0);
      }
      if (rest[0] === "--json") console.log(JSON.stringify(packStatus(), null, 2));
      else console.log(describePacks(packStatus()));
      process.exit(0);
    }

    case "gaps": {
      // What was asked that nothing covered: the questions memory should
      // have had an answer to. Most asked first.
      const { openGaps, forgetGap } = await import("./memory/gaps.js");
      if (rest[0] === "forget" && rest[1]) {
        console.log(forgetGap(Number(rest[1])) ? "Forgotten (reindex re-derives it)." : "No such gap.");
        break;
      }
      const open = openGaps(50);
      if (open.length === 0) {
        console.log("No open gaps: nothing has been asked that memory did not have.");
        break;
      }
      const when = (ts: number) => new Date(ts).toISOString().slice(0, 10);
      for (const g of open) {
        console.log(`#${String(g.id).padEnd(4)} ×${String(g.count).padEnd(3)} ${when(g.lastAt)}  ${g.question.replace(/\s+/g, " ").slice(0, 90)}`);
      }
      console.log(`\nA gap closes when a fact carrying its words is remembered.  enio gaps forget <id>  drops one.`);
      break;
    }

    case "graph": {
      const query = rest.join(" ").trim();
      if (!query) {
        console.error('Usage: enio graph "topic"');
        process.exit(1);
      }
      const hits = await searchGraph(query, 30);
      if (hits.length === 0) {
        console.log(`Nothing in the graph about "${query}".`);
        break;
      }
      for (const h of hits) {
        console.log(
          `${h.subject}  --${h.relation}-->  ${h.object}   (${h.confidence.toFixed(2)})`,
        );
      }
      break;
    }

    case "skills": {
      if (rest.includes("--install-examples")) {
        // Kept because the docs and old scripts name it, but there is nothing
        // to install any more: the bundled skills are read from the checkout.
        console.log(
          `The bundled skills are already available — they are read from\n` +
            `${builtinSkillsDir()}, so updating enio updates them.\n\n` +
            `Editing one makes your own copy in ${skillsDir()}, which takes\n` +
            `precedence from then on. Run 'enio skills' to see what you have.`,
        );
        break;
      }

      /**
       * Removes copies in the user's dir that are byte-identical to the
       * bundled skill of the same name.
       *
       * Those exist because installing used to copy the examples out. They
       * are pure shadow: the same bytes, standing in front of the built-in
       * and stopping any future improvement from reaching it. Removing one
       * loses nothing by construction — the identical content is still there
       * — and an edited copy is never touched, because it is no longer
       * identical and is the user's own work from that moment on.
       */
      if (rest.includes("--tidy")) {
        const removed: string[] = [];
        const kept: string[] = [];
        if (existsSync(builtinSkillsDir())) {
          for (const entry of readdirSync(builtinSkillsDir()).sort()) {
            const shipped = join(builtinSkillsDir(), entry, "SKILL.md");
            const mine = join(skillsDir(), entry, "SKILL.md");
            if (!existsSync(shipped) || !existsSync(mine)) continue;
            if (readFileSync(shipped, "utf8") === readFileSync(mine, "utf8")) {
              rmSync(join(skillsDir(), entry), { recursive: true, force: true });
              removed.push(entry);
            } else {
              kept.push(entry);
            }
          }
        }
        if (removed.length > 0) {
          console.log(
            `Unmodified copies removed, so these track updates again: ${removed.join(", ")}`,
          );
        }
        if (kept.length > 0) {
          console.log(`Your edited versions kept (they override the bundled ones): ${kept.join(", ")}`);
        }
        break;
      }

      const newName = rest[rest.indexOf("--new") + 1];
      if (rest.includes("--new")) {
        if (!newName || newName.startsWith("--")) {
          console.error(`Usage: enio skills --new <name> [--project <name|id>]`);
          process.exit(1);
        }
        // --project scaffolds into that project's own skills dir, where it
        // shadows any global skill of the same name while the project is open.
        let root = skillsDir();
        const projRef = rest[rest.indexOf("--project") + 1];
        if (rest.includes("--project")) {
          if (!projRef || projRef.startsWith("--")) {
            console.error(`Usage: enio skills --new <name> --project <name|id>`);
            process.exit(1);
          }
          const { findProject } = await import("./project.js");
          const target = findProject(projRef);
          if (!target) {
            console.error(`No project matches "${projRef}".`);
            process.exit(1);
          }
          root = join(target.dir, "skills");
        }
        const dir = join(root, newName);
        if (existsSync(dir)) {
          console.error(`${dir} already exists.`);
          process.exit(1);
        }
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, "SKILL.md"),
          `---\nname: ${newName}\ndescription: >-\n  When this skill applies. Be specific and concrete — this single line is\n  the ONLY thing the model sees until it decides to load the skill, so it\n  has to carry the whole decision.\n---\n\n# ${newName}\n\nWrite the instructions here as if briefing a capable new colleague who has\nnever done this task at your organisation.\n\n## Method\n\nThe steps, in order.\n\n## Rules\n\nThe things that are easy to get wrong, and what to do instead.\n`,
        );
        console.log(`Created ${join(dir, "SKILL.md")}`);
        console.log(`Edit it, then run 'enio skills' to check it loads.`);
        break;
      }

      const set = loadSkills();
      const target = rest.find((a) => !a.startsWith("--"));

      if (target) {
        const skill = findSkill(target, set);
        if (!skill) {
          console.error(`No skill named "${target}".`);
          process.exit(1);
        }
        console.log(`${skill.name}\n${"-".repeat(skill.name.length)}`);
        console.log(`${skill.description}\n`);
        console.log(skill.body);
        const extra = skillContents(skill);
        if (extra.length) console.log(`\nFiles: ${extra.join(", ")}`);
        break;
      }

      if (set.skills.length === 0 && set.problems.length === 0) {
        console.log(
          `No skills installed.\n\n` +
            `  enio skills --install-examples   copy the bundled examples\n` +
            `  enio skills --new <name>         scaffold your own\n\n` +
            `They live in ${skillsDir()}`,
        );
        break;
      }

      for (const skill of set.skills) {
        const flags = [
          skill.manualOnly ? "manual-only" : null,
          skill.allowedTools ? `tools: ${skill.allowedTools.join(",")}` : null,
        ].filter(Boolean);
        console.log(`${skill.name}${flags.length ? `  (${flags.join("; ")})` : ""}`);
        console.log(`  ${skill.description}\n`);
      }
      for (const p of set.problems) {
        console.error(`\x1b[33mskipped\x1b[0m ${p.path}\n  ${p.reason}\n`);
      }
      break;
    }

    /**
     * Automations from the CLI.
     *
     * Retiring the task commands took scheduling out of the CLI with them --
     * the app and the HTTP API were the only ways left, which is wrong for a
     * tool that runs headless. These are the same automations the app builds:
     * one row in `pipelines`, and a schedule is a task named `auto-<id>`
     * pointing at it, which is exactly the mapping the panel uses.
     *
     * A CLI-built automation is one step, because a graph is not something to
     * type. Multi-step editing stays in the canvas, and this can schedule,
     * run and remove whatever was built there.
     */
    case "automations": {
      const all = listPipelines();
      if (all.length === 0) {
        console.log(
          `No automations.\n\n  enio automation new NAME --prompt "..." [--agent coder]\n` +
            `  enio suggest      find candidates in what you have already repeated`,
        );
        break;
      }
      for (const p of all) {
        const schedule = scheduleFor(p.id);
        // The cron AND the next fire: the expression is what you edit, the
        // date is what you can check against what you meant.
        const next = schedule ? validateSchedule(schedule) : null;
        const when = schedule
          ? `${schedule}${next?.ok ? `  next ${localTime(next.next)}` : "  (invalid)"}`
          : "on demand";
        console.log(`${p.name.padEnd(20)} ${String(p.nodes.length).padStart(2)} step(s)  ${when}`);
        if (p.description) console.log(`  ${p.description}`);
      }
      break;
    }

    case "automation": {
      const [action, name, ...opts] = rest;
      const flag = (f: string) => {
        const i = opts.indexOf(f);
        return i >= 0 ? opts[i + 1] : undefined;
      };
      const found = () => {
        const hit = listPipelines().find((p) => p.name === name);
        if (!hit) {
          console.error(`No automation named "${name}". List them with: enio automations`);
          process.exit(1);
        }
        return hit;
      };

      if (action === "new") {
        const prompt = flag("--prompt");
        if (!name || !prompt) {
          console.error(`Usage: enio automation new NAME --prompt "..." [--agent NAME] [--account WHOSE] [--subject "..."] [--cron "0 9 * * 1"]`);
          process.exit(1);
        }
        // Whose account the step uses: enio, mine, or a connected account
        // by its label or address. The same closed choice as the app's
        // dropdown, typed.
        const whose = flag("--account");
        if (opts.includes("--account") && (whose === undefined || whose.startsWith("--"))) {
          console.error("--account needs a value: enio, mine, or a connected account's label or address.");
          process.exit(1);
        }
        const { stepAccountFor, listAccounts } = await import("./accounts.js");
        const account = whose === undefined ? undefined : stepAccountFor(whose);
        if (account === null) {
          const names = listAccounts().map((a) => a.label ?? a.email);
          console.error(`No account called "${whose}". Use enio, mine${names.length > 0 ? `, or one of: ${names.join(", ")}` : ""}.`);
          process.exit(1);
        }
        const agent = flag("--agent");
        const ability = abilityForAgent(agent);
        if (!ability) {
          const agents = [...new Set(ABILITIES.map((a) => a.specialist))].join(", ");
          console.error(`No agent named "${agent}". One of: ${agents}`);
          process.exit(1);
        }
        try {
          const pipeline = savePipeline({
            name: name!,
            // A step that writes a message is saved with its subject, which
            // is the person's to give (subjectMissing says so when it is not).
            nodes: [{ id: "n1", abilityId: ability.id, prompt, ...(account ? { account } : {}), ...(flag("--subject")?.trim() ? { subject: flag("--subject")!.trim() } : {}) }],
            edges: [],
          });
          console.log(
            `Created "${pipeline.name}" — one step, ${ability.title}` +
              `${account ? `, using ${account === "agent" ? "Enio's own account" : account === "user" ? "your account" : `the account ${whose}`}` : ""}.`,
          );
          const cron = flag("--cron");
          if (cron) console.log(schedulePipeline(pipeline.id, pipeline.name, cron));
          else console.log(`Schedule it with: enio automation schedule ${pipeline.name} --cron "0 9 * * 1"`);
        } catch (err) {
          console.error((err as Error).message);
          process.exit(1);
        }
        break;
      }

      if (action === "schedule") {
        const cron = flag("--cron");
        if (!cron) {
          console.error(`Usage: enio automation schedule NAME --cron "0 9 * * 1"`);
          process.exit(1);
        }
        const p = found();
        try {
          console.log(schedulePipeline(p.id, p.name, cron));
        } catch (err) {
          console.error((err as Error).message);
          process.exit(1);
        }
        break;
      }

      if (action === "unschedule") {
        const p = found();
        console.log(removeTask(`auto-${p.id}`) ? `"${p.name}" no longer runs on a schedule.` : "It had no schedule.");
        break;
      }

      if (action === "run") {
        const p = found();
        const registry = await buildRegistry((m) => console.log(m));
        // Step names rather than the node ids the events carry: the ids are
        // canvas bookkeeping, and a CLI run should read like the flow.
        const titleOf = (nodeId: string) =>
          p.nodes.find((n) => n.id === nodeId)?.prompt.replace(/\s+/g, " ").slice(0, 60) ?? nodeId;
        const result = await runPipeline(p, registry, (e) => {
          if (e.type === "node_started") console.log(`  → ${titleOf(e.nodeId)}`);
          if (e.type === "node_failed") console.log(`    failed: ${e.error}`);
          if (e.type === "node_skipped") console.log(`    skipped`);
        }, null, "terminal");
        console.log(`\n${result.status}`);
        if (result.status !== "succeeded") process.exit(1);
        break;
      }

      if (action === "runs") {
        const p = found();
        for (const r of listRuns(p.id)) {
          const at = new Date(r.startedAt).toISOString().slice(0, 16).replace("T", " ");
          const secs = r.finishedAt ? Math.round((r.finishedAt - r.startedAt) / 1000) : 0;
          console.log(`${at}  ${r.status.padEnd(9)} ${secs}s`);
        }
        break;
      }

      if (action === "rm" || action === "remove") {
        const p = found();
        deletePipeline(p.id);
        console.log(`Removed "${p.name}" and any schedule it had.`);
        break;
      }

      console.error(`Usage: enio automation <new|schedule|unschedule|run|runs|rm> NAME [...]`);
      process.exit(1);
      break;
    }

    case "daemon": {
      console.log("Starting the scheduler. Ctrl-C to stop.\n");
      const backend = await ensureBackend({
        log: (m) => console.log(`\x1b[2m${m}\x1b[0m`),
        confirm: async () => false,
      });
      const scheduler = startScheduler((m) =>
        console.log(`\x1b[2m${new Date().toISOString().slice(11, 19)}\x1b[0m ${m}`),
      );
      // Alarms ring from whichever of this and the window's agent claims
      // them first (alarms.ts), so one set from a terminal rings headless.
      const { startAlarms } = await import("./alarms.js");
      const alarms = startAlarms((m) => console.log(`\x1b[2m${new Date().toISOString().slice(11, 19)}\x1b[0m ${m}`));
      const shutdown = () => { scheduler.stop(); alarms.stop(); backend.stop(); process.exit(0); };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
      await new Promise(() => {}); // run until interrupted
      break;
    }

    case "suggest": {
      const { proposals, turnsExamined, usedEmbeddings } = await analyse();
      if (turnsExamined < 5) {
        console.log(
          `Only ${turnsExamined} turns recorded so far — not enough to see a pattern.\n` +
            `Use enio for a while and try again.`,
        );
        break;
      }
      console.log(
        `Examined ${turnsExamined} turns` +
          `${usedEmbeddings ? "" : " (lexical matching — embeddings unavailable)"}.\n`,
      );
      if (proposals.length === 0) {
        console.log(`Nothing repeated often enough to be worth automating yet.`);
        break;
      }

      proposals.forEach((p, i) => {
        console.log(`\x1b[1m${i + 1}. ${p.title}\x1b[0m  \x1b[2m[${p.kind}]\x1b[0m`);
        console.log(`   ${p.reason}`);
        for (const e of p.evidence) console.log(`   \x1b[2m· ${e}\x1b[0m`);
        if (p.cron) console.log(`   suggested schedule: ${p.cron}`);
        if (p.tools?.length) console.log(`   tools: ${p.tools.join(", ")}`);
        console.log("");
      });

      if (rest.includes("--write")) {
        mkdirSync(skillsDir(), { recursive: true });
        for (const p of proposals.filter((p) => p.kind === "skill")) {
          const dir = join(skillsDir(), p.suggestedName);
          if (existsSync(dir)) { console.log(`skipped ${p.suggestedName} (exists)`); continue; }
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, "SKILL.md"), draftSkill(p));
          console.log(`drafted ${join(dir, "SKILL.md")}`);
        }
        console.log(`\nThese are starting points. Edit them — you know your method, enio only saw the pattern.`);
      } else {
        console.log(`Run 'enio suggest --write' to scaffold drafts for the skills.`);
      }
      break;
    }

    case "voice": {
      const { whisperInstalled } = await import("./voice.js");

      if (rest.includes("--install")) {
        // Shares the vision venv: both are MLX packages pinned to the same
        // stack, and a third venv would be a third copy of mlx to update.
        const { mkdirSync } = await import("node:fs");
        mkdirSync(config.visionVenvDir, { recursive: true });
        if (!existsSync(join(config.visionVenvDir, "bin", "python"))) {
          const venv = spawn(uvBin(), ["venv", "--python", "3.12", config.visionVenvDir], {
            stdio: "inherit",
          });
          const code = await spawnExit(venv);
          if (code !== 0) {
            console.error(
              "Could not create the venv — uv was not found. Install it:  curl -LsSf https://astral.sh/uv/install.sh | sh",
            );
            process.exit(1);
          }
        }
        // From a file of exact pins: the wake word reaches into mlx-whisper's
        // internals, and a release that moves them silences it with nothing
        // reported (scripts/requirements-voice.txt says which).
        const pip = spawn(
          uvBin(),
          [
            "pip",
            "install",
            "--python",
            join(config.visionVenvDir, "bin", "python"),
            "-r",
            join(projectRoot, "scripts", "requirements-voice.txt"),
          ],
          { stdio: "inherit" },
        );
        const code = await spawnExit(pip);
        if (code !== 0) {
          console.error("mlx-whisper install failed.");
          process.exit(1);
        }
        console.log(`\nInstalled. The microphone button appears in the desktop app.`);
        console.log(`${config.voiceModel} downloads on first use (~500MB).`);
        break;
      }

      const file = rest.find((a) => !a.startsWith("--"));
      if (file) {
        const { transcribeWav } = await import("./voice.js");
        const started = Date.now();
        const result = await transcribeWav(file);
        if (result.error) {
          console.error(result.error);
          process.exit(1);
        }
        console.log(result.text);
        console.log(`\x1b[2mtranscribed in ${((Date.now() - started) / 1000).toFixed(1)}s\x1b[0m`);
        break;
      }

      if (rest.includes("--voices")) {
        const { kokoroVoices } = await import("./voice.js");
        const voices = await kokoroVoices();
        if (voices.length === 0) {
          console.log(`No voices — the model could not be loaded.`);
          break;
        }
        console.log(voices.join("\n"));
        console.log(`\nENIO_TTS_VOICE picks one. Currently ${config.kokoroVoice}.`);
        break;
      }

      console.log(`speech in      ${whisperInstalled() ? "ready" : "not installed — enio voice --install"}`);
      console.log(`model          ${config.voiceModel}`);
      console.log(`speech out     ${config.ttsEngine}${config.ttsEngine === "kokoro" ? ` (${config.kokoroVoice})` : ""}`);
      console.log("");
      console.log(`Dictation runs on demand and nothing stays resident. Replies are`);
      console.log(`only spoken when you turn it on in the desktop app.`);
      console.log(`enio voice --voices lists the ${config.ttsEngine === "kokoro" ? "28 Kokoro voices" : "system voices"}.`);
      break;
    }

    case "vision": {
      const target = rest.find((a) => !a.startsWith("--"));
      if (target) {
        const { readImage } = await import("./vision.js");
        const { safePath } = await import("./tools/fs.js");
        const started = Date.now();
        const result = await readImage(safePath(target));
        console.log(`${result.text}\n`);
        console.log(
          `\x1b[2mread by ${result.method} in ${((Date.now() - started) / 1000).toFixed(1)}s\x1b[0m`,
        );
        break;
      }

      // mlx-vlm lives in its own venv, deliberately: it depends on mlx-lm, and
      // installing it beside the Maple runtime risks pip replacing the editable
      // checkout that carries the tool-parser patch.
      if (rest.includes("--install")) {
        const { mkdirSync } = await import("node:fs");
        mkdirSync(config.visionVenvDir, { recursive: true });
        console.log(`Installing mlx-vlm into ${config.visionVenvDir}`);
        const venv = spawn(uvBin(), ["venv", "--python", "3.12", config.visionVenvDir], {
          stdio: "inherit",
        });
        const venvCode = await spawnExit(venv);
        if (venvCode !== 0) {
          console.error(
            "Could not create the venv — uv was not found. Install it:  curl -LsSf https://astral.sh/uv/install.sh | sh",
          );
          process.exit(1);
        }
        const pip = spawn(uvBin(), ["pip", "install", "--python", join(config.visionVenvDir, "bin", "python"), "mlx-vlm"], {
          stdio: "inherit",
        });
        const pipCode = await spawnExit(pip);
        if (pipCode !== 0) {
          console.error("mlx-vlm install failed.");
          process.exit(1);
        }
        console.log(`\nInstalled. Start it with:  enio vision --serve`);
        console.log(`The model (${config.visionMlxModel}) downloads on first use.`);
        break;
      }

      if (rest.includes("--serve")) {
        const { mlxVisionPort, mlxVisionServeArgs } = await import("./vision.js");
        const python = join(config.visionVenvDir, "bin", "python");
        if (!existsSync(python)) {
          console.error(`mlx-vlm is not installed.\n  enio vision --install`);
          process.exit(1);
        }
        const port = mlxVisionPort();
        console.log(`Starting mlx-vlm on 127.0.0.1:${port}`);
        console.log(`  model ${config.visionMlxModel}`);
        console.log(`  first run downloads the weights; later runs load from cache\n`);
        // Foreground on purpose. It holds the model for as long as it runs --
        // there is no per-request unload the way Ollama has -- so stopping it
        // is how the memory comes back, and that should be a visible ctrl-C
        // rather than something buried in a background process.
        const server = spawn(python, mlxVisionServeArgs(), { stdio: "inherit" });
        await new Promise((r) => server.on("exit", r));
        break;
      }

      const status = await visionStatus();
      console.log(`mode           ${status.mode}`);
      console.log(`backend        ${status.backend}${status.active ? ` (using ${status.active})` : " (none reachable)"}`);
      console.log(`mlx-vlm        ${status.mlxInstalled ? "installed" : "not installed — enio vision --install"}`);
      console.log(`mlx server     ${status.mlxReachable ? "reachable" : "not running — enio vision --serve"}`);
      console.log(`mlx model      ${status.mlxModel}`);
      console.log(`ollama         ${status.ollamaReachable ? "reachable" : "not running"}`);
      console.log(`ollama model   ${status.model}${status.modelPulled ? " (pulled)" : " (not pulled)"}`);
      console.log(`ocr            ${status.ocrReady ? "ready" : "language data not cached"}`);
      console.log("");
      if (status.active === "mlx") {
        console.log(`Ready. Images are described by mlx-vlm — the same runtime as the`);
        console.log(`chat model. It holds the model while it runs, so stop it when done.`);
      } else if (status.active === "ollama") {
        console.log(`Ready. Images are described on demand and the model unloads`);
        console.log(`immediately after, so nothing sits alongside your chat model.`);
      } else {
        console.log(`No vision server, so images fall back to OCR — no model, no network,`);
        console.log(`and fine for a screenshot of text. To describe what an image shows:`);
        console.log("");
        console.log(`  enio vision --install     # mlx-vlm, same framework as Maple`);
        console.log(`  enio vision --serve       # then leave it running`);
        console.log("");
        console.log(`Or, if you already run Ollama:  ollama pull ${status.model}`);
      }
      break;
    }

    // The switch a person's Send is held to (sending.ts). A terminal is a
    // person at this computer, as the Settings switch is.
    case "sending": {
      const want = rest[0];
      if (want === "on" || want === "off") {
        setSending(want === "on");
        if (sendingSetByEnv()) console.log("Saved. ENIO_EMAIL_SEND is set in this shell and decides it while it is.");
      } else if (want) {
        console.error("Use: enio sending [on|off]");
        process.exit(1);
      }
      console.log(
        sendingOn()
          ? "Sending is on: Send works on a message Enio wrote. Enio still sends nothing by itself, except from a mail step of an automation that you set to send without asking."
          : "Sending is off: messages Enio writes wait as drafts. `enio sending on` turns it on.",
      );
      break;
    }

    case "token": {
      if (rest.includes("--rotate")) {
        const path = join(config.dataDir, "token");
        if (existsSync(path)) unlinkSync(path);
        const fresh = ensureToken();
        console.log(`New API key: ${fresh}`);
        console.log(`Any client using the old key must be updated.`);
        break;
      }
      console.log(ensureToken());
      break;
    }

    case "skills-new":
    case "skills-init": {
      console.error(`Use: enio skills --new <name>  /  enio skills --install-examples`);
      process.exit(1);
      break;
    }

    case "train": {
      // The self-improvement loop, driven by a person. Status shows what
      // has accumulated and what failed; run is the only thing that trains,
      // and it is never scheduled — an hour of GPU is the user's call.
      const {
        adapterHistory, activeAdapterVersion, curriculumSpecialists, excludeTurn, failureCases,
        materialSince, mineableTurns, rollbackAdapter, retireAdapter, stagedRuns, trainerFor,
      } = await import("./adapters.js");
      const { currentModelId } = await import("./model-settings.js");
      const sub = rest[0];
      const name = rest[1];
      const pct = (g: { toolRight: number; total: number; abstainRight?: number; abstainTotal?: number }) =>
        `${g.toolRight}/${g.total}` + (g.abstainTotal ? ` · abstains ${g.abstainRight}/${g.abstainTotal}` : "");

      if (sub === "run" && name) {
        const trainer = trainerFor();
        if (!trainer.available) {
          console.error(trainer.reason);
          process.exit(1);
        }
        const run = spawnSync(
          process.execPath,
          [join(projectRoot, "scripts", "train-adapter.mjs"), name, ...rest.slice(2)],
          { stdio: "inherit" },
        );
        process.exit(run.status ?? 1);
      }
      if (sub === "history" && name) {
        const history = adapterHistory(name);
        if (history.length === 0) {
          console.log(`No versions yet for ${name}. Train one:  enio train run ${name}`);
          break;
        }
        for (const h of history) {
          const when = new Date(h.trainedAt).toISOString().slice(0, 16).replace("T", " ");
          console.log(
            `${h.active ? "*" : " "} v${h.version}  ${when}  ${h.rows} rows  ` +
              `gate ${pct(h.gate.adapter)} vs base ${pct(h.gate.base)}  (${h.trainer}, ${h.base})`,
          );
        }
        console.log(`\n* active.  enio train rollback ${name}  ·  enio train off ${name}`);
        break;
      }
      if (sub === "rollback" && name) {
        const r = rollbackAdapter(name);
        console.log(r.ok ? `Rolled ${name} back to version ${r.version}.` : r.error);
        if (!r.ok) process.exit(1);
        break;
      }
      if (sub === "off" && name) {
        console.log(retireAdapter(name) ? `${name} now serves from the bare base model.` : `${name} had no adapter installed.`);
        break;
      }
      if (sub === "runs" && name) {
        // Every run's numbers, installed or not: the record a single
        // pass/fail line loses, and the weights are all still there.
        const runs = stagedRuns(name);
        if (runs.length === 0) {
          console.log(`No measured runs yet for ${name}.`);
          break;
        }
        for (const r of runs) {
          const when = new Date(r.at).toISOString().slice(0, 16).replace("T", " ");
          const a = r.adapter;
          const b = r.base;
          console.log(
            `${r.passed ? "✓" : " "} ${when}  seed ${r.seed.padEnd(4)} ${String(r.rows).padStart(4)} rows  ` +
              `tools ${a.toolRight}/${a.total} (base ${b.toolRight})  abstains ${a.abstainRight ?? "-"}/${a.abstainTotal ?? "-"} (base ${b.abstainRight ?? "-"})  ${r.run}`,
          );
        }
        console.log(`\nWeights: ~/.enio/adapters/<model>/${name}/runs/<run>/  ·  ✓ passed the gate`);
        break;
      }
      if (sub === "material" && name) {
        // What --from-traces would train on, for a person to read before a
        // run: a test conversation looks exactly like a real one to the
        // traces, and only the person who had it knows which it was.
        const turns = mineableTurns(name);
        // Lessons are counted apart: they are another model's calls, not
        // this one's, and the person's never leave this machine.
        const { lessonsForTraining } = await import("./lessons-cli.js");
        const lessonsLine = lessonsForTraining(name);
        if (turns.length === 0) {
          console.log(`No clean ${name} turns produced by ${currentModelId()} in the traces yet.`);
          console.log(lessonsLine);
          break;
        }
        console.log(`Clean ${name} turns produced by ${currentModelId()} — what --from-traces would learn from:\n`);
        for (const t of turns) {
          const when = new Date(t.startedAt).toISOString().slice(0, 16).replace("T", " ");
          console.log(`#${t.id}  ${when}  ${t.question.replace(/\s+/g, " ").slice(0, 70)}`);
          console.log(`      ${t.firstTool ?? "-"} → ${t.reply.replace(/\s+/g, " ").slice(0, 90)}`);
        }
        console.log(`\nStrike one that was a test, not real work:  enio train exclude ${name} <turn-id>`);
        console.log(lessonsLine);
        break;
      }
      if (sub === "exclude" && name) {
        const id = Number(rest[2]);
        if (!Number.isInteger(id) || id <= 0) {
          console.error(`Usage: enio train exclude ${name} <turn-id>   (ids from: enio train material ${name})`);
          process.exit(1);
        }
        const list = excludeTurn(name, id);
        console.log(`Turn #${id} will not be mined for ${name}. Excluded: ${list.join(", ")}`);
        break;
      }
      if (sub === "failures" && name) {
        const cases = failureCases(name);
        if (cases.length === 0) {
          console.log(`No failed ${name} turns in the traces.`);
          break;
        }
        console.log(`Turns that went wrong — candidates for the ${name} curriculum (scripts/adapter-data/${name}.mjs):\n`);
        for (const c of cases) {
          console.log(`#${c.turnId}  ${c.question.slice(0, 90)}`);
          console.log(`      ${c.reasons.join("; ")}`);
        }
        console.log(`\nA failure is what training removes, not what it learns from: author the corrected turn, then  enio train run ${name}`);
        break;
      }

      // Status.
      const trainer = trainerFor();
      console.log(`trainer: ${trainer.available ? trainer.id : "none — " + trainer.reason}\n`);
      for (const spec of curriculumSpecialists()) {
        const active = activeAdapterVersion(spec);
        const material = materialSince(spec);
        const failed = failureCases(spec, 100).length;
        const installed = active
          ? `v${active.version} installed (gate ${pct(active.gate.adapter)} vs base ${pct(active.gate.base)})`
          : "no adapter installed";
        console.log(`${spec.padEnd(12)} ${installed}`);
        console.log(`             ${material.clean} clean turns on this model ${material.since ? "since it was trained" : "in the traces"} · ${failed} failed turns to learn from`);
      }
      console.log(
        `\n  enio train run <agent> [--from-traces] [--seeds 7,11]   train, gate, install (never automatic)\n` +
          `  enio train runs <agent>                  every run's gate numbers; weights are all kept\n` +
          `  enio train material <agent>              the turns --from-traces would learn from\n` +
          `  enio train exclude <agent> <turn-id>     strike a test conversation from that list\n` +
          `  enio train failures <agent>              what went wrong, for the curriculum\n` +
          `  enio train history|rollback|off <agent>`,
      );
      break;
    }

    case "alarm":
    case "alarms":
    case "timer": {
      // Enio's own alarms, typed: what is set, setting one, cancelling
      // one. Also what an alarm step of an approved plan runs.
      const { alarmCommand } = await import("./alarms-cli.js");
      const code = alarmCommand(command === "timer" ? ["timer", ...rest] : rest);
      await closeMcp();
      process.exit(code);
    }

    case "lessons": {
      // Train my model, typed: lessons read off a cloud model's replies,
      // checked on Enio's own model, kept by the person. No run of
      // training is started from here or from anywhere.
      const { lessonsCommand } = await import("./lessons-cli.js");
      const code = await lessonsCommand(rest);
      await closeMcp();
      process.exit(code);
    }

    case "export":
    case "import": {
      // The Settings page's Export and Load, typed. A person's commands:
      // nothing a turn or a schedule can reach leads here.
      const { exportCommand, importCommand } = await import("./data-cli.js");
      const code = command === "export" ? await exportCommand(rest) : await importCommand(rest);
      await closeMcp();
      process.exit(code);
    }

    case "models": {
      // The ollama list / ollama rm of enio's own store. Weights live in the
      // shared HF cache (Maple in its runtime checkout); listing walks real
      // bytes so the sizes are what deletion would actually free.
      if (rest[0] === "rm" && rest[1]) {
        const result = deleteModelWeights(rest[1]);
        if (!result.ok) {
          console.error(result.error);
          process.exit(1);
        }
        console.log(`Deleted ${rest[1]} — freed ${(result.freedBytes / 1024 ** 3).toFixed(1)}GB.`);
        break;
      }

      if (rest[0] === "use" && rest[1]) {
        const wanted = rest[1];
        // Selecting with nothing serving only writes the choice, and that
        // too is a choice this Enio would not act on.
        const refused = cannotSwitch() ?? cannotServe(wanted);
        if (refused) {
          console.error(refused);
          process.exit(1);
        }
        if (!availableModels().includes(wanted)) {
          console.error(`Not on this machine. One of:\n  ${availableModels().join("\n  ")}`);
          process.exit(1);
        }
        if (wanted === currentModelId()) {
          console.log(`${wanted} is already selected.`);
          break;
        }
        const { switchModel } = await import("./runtime.js");
        const { setModelId } = await import("./model-settings.js");
        if (modelServerPid() === null) {
          // Nothing serving: selecting is just persisting the choice — booting
          // a ~90s model server as a side effect of "use" would surprise.
          setModelId(wanted);
          console.log(`Selected ${wanted}. It loads on the next enio start.`);
          break;
        }
        console.log(`Switching the running server to ${wanted}…`);
        try {
          await switchModel(wanted, {
            log: (m) => console.log(`  ${m}`),
            // The list above is pre-downloaded models only; nothing to confirm.
            confirm: async () => false,
          });
          console.log(`Now serving ${wanted}.`);
        } catch (err) {
          console.error((err as Error).message);
          process.exit(1);
        }
        break;
      }
      const current = currentModelId();
      for (const id of availableModels()) {
        const mark = id === current ? "*" : " ";
        const bytes = modelWeightsBytes(id);
        const size = bytes > 0 ? `${(bytes / 1024 ** 3).toFixed(1)}GB` : "not downloaded";
        console.log(`${mark} ${id.padEnd(48)} ${size}`);
      }
      console.log(`\n* selected.`);
      console.log(`  enio models use <id>   select (switches the running server, or applies next start)`);
      console.log(`  enio models rm <id>    delete weights — the selected model is refused, use another first`);
      break;
    }

    case "addons": {
      // Optional capabilities, moved out of the installer so a first install
      // asks nothing it does not need to. The work happens in
      // scripts/addons.sh; this command is the catalogue and the runner.
      const { avatarInstalled } = await import("./avatar.js");
      const { browserInstall, browserInstallNote } = await import("./tools/browser.js");
      // `note` is a line under the row for an add-on that is neither simply
      // there nor simply absent.
      const addons: Array<{
        name: string;
        what: string;
        installed: () => boolean | null;
        note?: () => string | null;
      }> = [
        {
          name: "search",
          what: "SearXNG web search, no API key (needs Docker)",
          // Presence can't be probed without a network call; the env var is
          // the honest local signal.
          installed: () => (process.env.SEARXNG_URL ? true : null),
        },
        {
          name: "browser",
          what: "a browser of Enio's own, for JavaScript-heavy pages (Chromium, ~270MB)",
          // The Chromium the package drives, not the package's folder: the
          // folder is there after any install, and was ticked with no
          // browser on the machine at all.
          installed: () => browserInstall() === "ready",
          // Only where a browser was chosen and is no longer the right one.
          // Never having added it is the empty box and needs no sentence.
          note: () => (browserInstall() === "browser-stale" ? browserInstallNote() : null),
        },
        {
          name: "vision",
          what: "moondream image descriptions via Ollama (~1.7GB; OCR works without it)",
          installed: () => null,
        },
        {
          name: "voice",
          what: "mlx-whisper speech-in — the mic button in the app (~500MB on first use)",
          installed: () => existsSync(join(config.visionVenvDir, "bin", "python")),
        },
        {
          name: "inspector",
          what: "trace viewer + knowledge graph UI (enio inspect)",
          installed: () => existsSync(join(projectRoot, "ui", "dist")),
        },
        {
          name: "maple",
          what: "the Maple model, ternary 20B-A1B (~5GB, Apple Silicon)",
          installed: () => existsSync(join(config.runtimeDir, "maple-2bit-mlx", "config.json")),
        },
        {
          name: "avatar",
          what: "a 3D face for the app: the default Enio head (or bring your own: enio avatar use <file.glb>)",
          installed: () => avatarInstalled(),
        },
      ];

      const sub = rest[0];
      if (sub === "add" && rest[1]) {
        const wanted = addons.find((a) => a.name === rest[1]);
        if (!wanted) {
          console.error(`No add-on named "${rest[1]}". One of: ${addons.map((a) => a.name).join(", ")}`);
          process.exit(1);
        }
        const script = join(projectRoot, "scripts", "addons.sh");
        const run = spawnSync("bash", [script, wanted.name], { stdio: "inherit" });
        process.exit(run.status ?? 1);
      }

      for (const a of addons) {
        const state = a.installed();
        const mark = state === true ? "✓" : state === false ? " " : "·";
        console.log(`${mark} ${a.name.padEnd(10)} ${a.what}`);
        const note = a.note?.();
        if (note) console.log(`  ${"".padEnd(10)} ${note}`);
      }
      console.log(`\nInstall one with:  enio addons add <name>`);
      break;
    }

    case "avatar": {
      // The face's model file: what is installed, whose, and swapping it.
      // Every rule lives in avatar.ts; this is a status line and three verbs.
      const { avatarStatus, useAvatarFile, setAvatarBody, removeAvatar, BODIES } = await import("./avatar.js");
      const { activeAvatar } = await import("./avatar-faces.js");
      const sub = rest[0];
      try {
        if (sub === "use" && rest[1]) useAvatarFile(rest[1]);
        else if (sub === "body" && rest[1]) setAvatarBody(rest[1].toUpperCase());
        else if (sub === "remove") removeAvatar(rest[1] === "default" ? "default" : "custom");
        else if (sub) {
          console.error(`Usage: enio avatar [use <file.glb> | body ${BODIES.join("|")} | remove [custom|default]]`);
          process.exit(1);
        }
      } catch (err) {
        console.error((err as Error).message);
        process.exit(1);
      }
      const a = avatarStatus();
      if (!a.installed) {
        // With no 3D head a new install wears the photo face that comes
        // with Enio, so "no avatar" would be untrue of what the window shows.
        const shown = activeAvatar();
        console.log(shown.face ? `No 3D head installed. Enio shows the photo face "${shown.face.name}".` : "No avatar installed.");
        console.log("  enio addons add avatar        download the default Enio head");
        console.log("  enio avatar use <file.glb>    use your own (ARKit + Oculus blend shapes, Mixamo rig)");
      } else {
        console.log(`${a.source} avatar · body ${a.body} · ${(a.bytes / 1_000_000).toFixed(1)} MB`);
        console.log(`  ${a.path}`);
        if (a.custom && a.default) console.log("  the custom file is in use; enio avatar remove falls back to the default");
      }
      break;
    }

    case "backends": {
      const current = activeBackend();
      for (const b of Object.values(BACKENDS)) {
        const mark = b.id === current.id ? "*" : " ";
        console.log(`${mark} ${b.id.padEnd(10)} ${b.label}`);
        console.log(`    ${b.baseUrl}  ·  default model: ${b.model}`);
        console.log(`    ${b.notes}\n`);
      }
      console.log(`Switch with:  ENIO_BACKEND=ollama ENIO_MODEL=qwen3:8b enio chat`);
      break;
    }

    case "personality": {
      // How replies are shaped: four axes, derived from memory unless set.
      const { personalityView, setAxis, setCuriosity, AXIS_NAMES, AXES } = await import("./personality.js");
      const sub = rest[0];
      try {
        if (sub === "set" && rest[1] && rest[2]) {
          setAxis(rest[1], rest[2]);
        } else if (sub === "reset") {
          for (const axis of rest[1] ? [rest[1]] : AXIS_NAMES) setAxis(axis, "auto");
        } else if (sub === "curiosity" && rest[1]) {
          setCuriosity(rest[1]);
        } else if (sub) {
          console.error(
            `Usage: enio personality [set <axis> <level> | reset [axis] | curiosity quiet|flag]\n` +
              AXIS_NAMES.map((a) => `  ${a.padEnd(11)} ${AXES[a].join(" | ")}`).join("\n"),
          );
          process.exit(1);
        }
      } catch (err) {
        console.error((err as Error).message);
        process.exit(1);
      }
      const v = personalityView();
      for (const axis of AXIS_NAMES) {
        const why = v.sources[axis] === "explicit" ? "set by you" : v.sources[axis] === "none" ? "auto — no signal" : `auto — from ${v.sources[axis]}`;
        console.log(`${axis.padEnd(11)} ${v.effective[axis].padEnd(18)} ${why}`);
      }
      console.log(`${"curiosity".padEnd(11)} ${v.curiosity.padEnd(18)} ${v.curiosity === "flag" ? "says so when a turn lands in the gap ledger" : "silent about gaps"}`);
      for (const c of v.conflicts) console.log(`  conflicts with preference: "${c}"`);
      for (const a of v.unrendered) console.log(`  ${a}: "${v.effective[a]}" has no prompt line — measured to change what the model does, so it is shown, not sent`);
      console.log(v.block ? `\n${v.block}` : "\n(nothing rendered: every axis is neutral or already covered by a preference)");
      break;
    }

    case "prefs": {
      const prefs = listPreferences();
      console.log(
        prefs.length === 0
          ? "No standing instructions set."
          : prefs.map((p) => `${String(p.id).padStart(3)}  ${p.text}`).join("\n"),
      );
      break;
    }

    case "pref": {
      const text = rest.join(" ").trim();
      if (!text) {
        console.error('Usage: enio pref "answer concisely"');
        process.exit(1);
      }
      const result = addPreference(text);
      console.log(result.added ? `Set: ${text}` : `Not set (${result.reason}).`);
      break;
    }

    case "unpref":
      console.log(removePreference(rest.join(" ").trim()) ? "Removed." : "No match.");
      break;

    case "examples": {
      const examples = listExemplars();
      console.log(
        examples.length === 0
          ? "No examples saved. Use /good in chat after a good answer."
          : examples
              .map((e) => `${String(e.id).padStart(3)}  Q: ${e.question}\n     A: ${e.answer.slice(0, 120)}...`)
              .join("\n\n"),
      );
      break;
    }

    case "stats":
      console.log(
        Object.entries(stats())
          .map(([k, v]) => `${k.padEnd(12)} ${v}`)
          .join("\n"),
      );
      break;

    case "tools": {
      const registry = await buildRegistry((m) => console.log(m));
      for (const t of registry.all) {
        const tag = t.origin === "mcp" ? ` [mcp:${t.server}]` : "";
        console.log(`${t.name}${tag}\n  ${t.description.split("\n")[0]}\n`);
      }
      await closeMcp();
      break;
    }

    case "mcp": {
      const { addServer, readMcpConfig, removeServer, setServerDisabled } = await import(
        "./mcp-config.js"
      );
      const [action, name, ...restArgs] = rest;

      if (action === "list" || !action) {
        const { servers } = readMcpConfig();
        const entries = Object.entries(servers);
        if (entries.length === 0) {
          console.log(`No MCP servers configured.\n\n  enio mcp add <name> <command> [args...]`);
          break;
        }
        for (const [n, cfg] of entries) {
          const state = cfg.disabled ? "disabled" : "enabled";
          const allow = cfg.tools ? `  tools: ${cfg.tools.join(", ")}` : "";
          console.log(`${n.padEnd(20)} ${state}`);
          console.log(`  ${cfg.command} ${(cfg.args ?? []).join(" ")}${allow}\n`);
        }
        break;
      }

      try {
        if (action === "add") {
          if (!name || restArgs.length === 0) {
            console.error(`Usage: enio mcp add <name> <command> [args...] [--tools a,b]`);
            process.exit(1);
          }
          // --tools takes the allowlist; everything else is the command line.
          const toolsAt = restArgs.indexOf("--tools");
          const allow = toolsAt >= 0 ? restArgs[toolsAt + 1]?.split(",").filter(Boolean) : undefined;
          const cmdArgs = (toolsAt >= 0 ? restArgs.slice(0, toolsAt) : restArgs).slice(1);
          addServer(name, {
            command: restArgs[0]!,
            ...(cmdArgs.length > 0 ? { args: cmdArgs } : {}),
            ...(allow && allow.length > 0 ? { tools: allow } : {}),
          });
          console.log(`Added ${name}. Tools connect on the next start (or instantly in the app).`);
          if (!allow) {
            console.log(
              `Tip: a typical server exposes 10-30 tools, which floods a small model.\n` +
                `Consider: enio mcp rm ${name} && enio mcp add ${name} ... --tools the,few,you,want`,
            );
          }
          break;
        }
        if (action === "rm" || action === "remove") {
          removeServer(name ?? "");
          console.log(`Removed ${name}.`);
          break;
        }
        if (action === "enable" || action === "disable") {
          setServerDisabled(name ?? "", action === "disable");
          console.log(`${action === "disable" ? "Disabled" : "Enabled"} ${name}.`);
          break;
        }
      } catch (err) {
        console.error((err as Error).message);
        process.exit(1);
      }
      console.error(`Usage: enio mcp <list|add|rm|enable|disable> [...]`);
      process.exit(1);
      break;
    }

    case "mcp-init": {
      const path = config.mcpConfigPath;
      if (existsSync(path)) {
        console.log(`${path} already exists — leaving it alone.`);
        break;
      }
      writeFileSync(
        path,
        JSON.stringify(
          {
            mcpServers: {
              filesystem: {
                command: "npx",
                args: [
                  "-y",
                  "@modelcontextprotocol/server-filesystem",
                  join(config.workspace),
                ],
                tools: ["read_file", "list_directory", "search_files"],
                disabled: true,
              },
              // Playwright MCP adds real browser interaction — clicking, forms,
              // multi-step navigation — which web_fetch_rendered cannot do.
              //
              // It exposes 60+ tools. Without the allowlist below it alone is
              // roughly four times the entire tool budget, and the failure mode
              // is not an error: the model quietly picks wrong tools. Add to
              // this list one at a time, and only when you hit something the
              // current set can't do.
              playwright: {
                command: "npx",
                args: ["-y", "@playwright/mcp@latest", "--headless"],
                tools: [
                  "browser_navigate",
                  "browser_snapshot",
                  "browser_click",
                  "browser_type",
                ],
                disabled: true,
              },
            },
          },
          null,
          2,
        ) + "\n",
      );
      console.log(
        `Wrote a starter config to ${path}.\n` +
          `It has one example server, disabled. Edit it and set "disabled": false.`,
      );
      break;
    }

    case "watches": {
      const { listWatches } = await import("./heartbeat.js");
      const watches = listWatches();
      if (watches.length === 0) {
        console.log('No watches. Add one with: enio watch add "does X have a new release"');
        break;
      }
      for (const w of watches) {
        const checked = w.lastCheckedAt ? new Date(w.lastCheckedAt).toLocaleString() : "never";
        console.log(
          `${String(w.id).padStart(3)}  ${w.enabled ? " " : "(off) "}${w.prompt}\n` +
            `     last checked ${checked}` +
            (w.lastReport ? ` — ${w.lastReport.slice(0, 100).replace(/\n/g, " ")}` : ""),
        );
      }
      break;
    }

    case "watch": {
      const { addWatch, removeWatch, runHeartbeat } = await import("./heartbeat.js");
      const sub = rest[0];
      if (sub === "add") {
        const prompt = rest.slice(1).join(" ").trim();
        if (!prompt) {
          console.error('Usage: enio watch add "does X have a new release"');
          process.exit(1);
        }
        const w = addWatch(prompt);
        console.log(
          `Watching (#${w.id}): ${w.prompt}\n` +
            `The daemon checks every "${config.heartbeatSchedule || "(heartbeat is off)"}" and notifies only when something changed.\n` +
            `Run 'enio daemon' if it is not already running, or 'enio watch run' to check now.`,
        );
      } else if (sub === "rm") {
        const id = Number(rest[1]);
        if (!Number.isInteger(id)) {
          console.error("Usage: enio watch rm <id>");
          process.exit(1);
        }
        console.log(removeWatch(id) ? `Removed watch ${id}.` : `No watch ${id}.`);
      } else if (sub === "run") {
        const results = await runHeartbeat((m) => console.log(m));
        const alerts = results.filter((r) => r.alerted);
        console.log(
          results.length === 0
            ? "Nothing to check — add a watch first."
            : alerts.length === 0
              ? `\nAll quiet — ${results.length} watch(es) checked, nothing new.`
              : `\n${alerts.length} of ${results.length} had news:\n` +
                alerts.map((r) => `  #${r.watch.id}: ${r.report.slice(0, 200)}`).join("\n"),
        );
        break;
      } else {
        console.error("Usage: enio watch <add|rm|run> ...");
        process.exit(1);
      }
      break;
    }

    case "login": {
      const raw = rest[0];
      if (!raw) {
        console.error("Usage: enio login <url>    e.g. enio login github.com");
        process.exit(1);
      }
      const { playwrightAvailable, loginBrowser, browserStatePath, browserInstallNote } = await import(
        "./tools/browser.js"
      );
      if (!playwrightAvailable()) {
        // Says which of the three it is: the fix is one command either way,
        // but "was updated" is not "was never added".
        console.error(browserInstallNote() ?? "The browser is switched off (ENIO_DISABLE_BROWSER=1).");
        process.exit(1);
      }
      if (!config.browserPersist) {
        console.error("ENIO_BROWSER_PERSIST=0 is set, so a login would not be kept.");
        process.exit(1);
      }
      const target = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
      console.log(
        `Opening a browser window at ${target}.\n` +
          `Log in there, then close the window. The session is saved to\n` +
          `${browserStatePath()} (readable only by you), and the agent's\n` +
          `browser will use it. Your everyday browser is never touched.`,
      );
      await loginBrowser(target);
      console.log("Saved.");
      break;
    }

    case "help":
    case "--help":
    case "-h":
      printHelp();
      break;

    default:
      console.error(`Unknown command: ${command}\n`);
      printHelp();
      process.exit(1);
  }
}



/** Verify the runtime exists before trying to use it, with an actionable error. */
function requireRuntime(): string {
  // Telling someone on Linux to run install.sh for a runtime that can never
  // exist on their machine wastes their time. Say what is actually true.
  if (!canRunMaple()) {
    console.error(
      `\n${whyNoMaple()}\n\n` +
        `Everything else in enio works here. Use Ollama instead:\n\n` +
        `    ollama pull qwen3:8b\n` +
        `    ENIO_BACKEND=ollama enio start\n\n` +
        `See 'enio backends' for the others.\n`,
    );
    process.exit(1);
  }

  const venvPython = venvPythonPath();
  // Asked only of a model the MLX runtime serves: one served by llama.cpp
  // needs no venv, and what it does need is said where its command is built.
  if (catalogueModel(currentModelId())?.runtime !== "llamacpp" && !existsSync(venvPython)) {
    console.error(
      `\nNo model runtime found at ${config.runtimeDir}\n\n` +
        `Install it with:   bash install.sh\n` +
        `Point elsewhere:   ENIO_DIR=/path/to/runtime\n` +
        `Or use another engine:\n` +
        `                   ENIO_BACKEND=ollama enio chat\n`,
    );
    process.exit(1);
  }
  return venvPython;
}

/** Foreground model server — logs to this terminal, runs until interrupted. */
async function startModelServer(): Promise<void> {
  if (config.backendId !== "maple") return startOtherServer();
  if (await serverIsUp()) {
    console.log(`Model server already running at ${config.modelBaseUrl}`);
    return;
  }

  // This is the path the desktop app takes, and the one where starting a
  // duplicate hurts most. A server reading 5GB of weights does not answer HTTP
  // for a minute or more, so serverIsUp() alone reports "nothing there" and a
  // second launch adds another five-gigabyte process beside the first.
  const loading = modelServerPid();
  if (loading !== null) {
    console.log(`A model server is already starting (pid ${loading}) — waiting for it`);
    for (let i = 0; i < WAIT_FOR_EXISTING_TICKS; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      if (await serverIsUp()) {
        console.log(`Ready at ${config.modelBaseUrl}`);
        return;
      }
      if (modelServerPid() === null) break; // it died; start our own below
    }
  }

  requireRuntime();
  // Docker Desktop on 8080 was the live case: the server would try to bind,
  // exit 1, and the launcher waited on a port nothing would ever answer.
  await moveOffHeldPort((m) => console.log(m));
  console.log(`Starting ${currentModelLabel()} on ${config.modelBaseUrl} ...`);

  // Inheriting is right in a terminal, where the whole point of `enio up` is
  // watching the log. It is wrong when the desktop launched us, because then
  // the inherited handles are pipes into that app -- and when the app quits,
  // the model server dies on SIGPIPE at its next log write, however carefully
  // everything upstream decided to leave it running for somebody else.
  const toTerminal = process.stdout.isTTY;
  const log = toTerminal ? null : openSync(join(config.dataDir, "model-server.log"), "a");
  // Through the setting, like every other path that spawns the server. This
  // one had the Maple path written out, so `enio up` -- the path the desktop
  // takes -- quietly ignored a switched model and booted Maple over it.
  // And through the one function that knows which runtime a model is
  // served by: with the MLX command written out here, a model served by
  // llama.cpp started from a terminal's `enio start` and not from the window.
  let command: ReturnType<typeof modelServerCommand>;
  try {
    command = modelServerCommand();
  } catch (err) {
    console.error(`\n${(err as Error).message}\n`);
    process.exit(1);
  }
  const child = spawn(command.bin, command.args, {
    cwd: command.cwd,
    stdio: toTerminal ? "inherit" : ["ignore", log!, log!],
  });
  child.on("exit", (code) => process.exit(code ?? 0));

  // Node does not pass its own termination on to children. Without this, a
  // SIGTERM to this wrapper leaves the model server running and reparented --
  // several gigabytes still resident with nothing left that knows about it.
  // Ctrl-C in a terminal happens to work anyway, because the tty signals the
  // whole foreground group; a programmatic kill does not.
  // Named for Activity Monitor. Everything enio runs is prefixed "Enio" so one
  // search finds all of it, and each says which part it is.
  process.title = "Enio Launcher";

  // This wrapper is what the desktop launches, so it stands in for the app as
  // a user of the server.
  registerModelClient();

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      // Someone else is still using it -- a CLI session, or another window.
      // Leave it running: it will be adopted by the next launch, and reaped by
      // whichever process turns out to be last.
      if (unregisterModelClient().length > 0) {
        console.log("Leaving the model server up — another enio process is using it");
        process.exit(0);
      }
      try {
        child.kill(signal);
      } catch {
        /* already gone */
      }
      process.exit(0);
    });
  }

  // First load pages ~5GB off disk, so allow a generous window.
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    if (await serverIsUp()) {
      console.log(`\nReady. In another terminal: enio chat\n`);
      return;
    }
  }
  console.error("Server did not become ready within two minutes.");
}

/**
 * `enio up` for a model server that is not Enio's own. This is what the
 * window runs, and on an Intel Mac it went on to the MLX runtime, which
 * cannot exist there, and stopped. Ollama, and the bridge to Apple
 * Intelligence, are started the way `enio start` starts them; anything
 * else is said to be the person's to start. A server this process started
 * is held and stopped with it, as Enio's own is; one already running is
 * somebody else's and is left alone.
 */
async function startOtherServer(): Promise<void> {
  const already = await serverIsUp();
  let backend: RunningBackend;
  try {
    backend = await ensureBackend({ log: (m) => console.log(m), confirm: askYesNo });
  } catch (err) {
    console.error(`\n${(err as Error).message}`);
    process.exit(1);
  }
  if (already) return;
  process.title = "Enio Launcher";
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      backend.stop();
      process.exit(0);
    });
  }
  console.log(`\nReady at ${config.modelBaseUrl}. In another terminal: enio chat\n`);
}

/**
 * `enio start` — bring the configured backend up, then open chat.
 *
 * Backend-agnostic: Maple on Apple Silicon, Ollama elsewhere, with a clear
 * message for engines we can't launch. Only stops what it started, since an
 * already-running server usually belongs to something else.
 */
const relativePath = (p: string) => (p.startsWith(projectRoot) ? p.slice(projectRoot.length + 1) : p);

async function startEverything(showThinking: boolean): Promise<void> {
  // A pulled checkout runs last build's code until someone rebuilds; say
  // so up front rather than letting today's symptoms point at yesterday's
  // code. A warning, not a rebuild: see staleness.ts.
  const { distStaleness } = await import("./staleness.js");
  const stale = distStaleness(projectRoot);
  if (stale.stale) {
    console.log(
      `\x1b[33mThe source is newer than the build (${relativePath(stale.newest)} changed after dist/ was built).\x1b[0m\n` +
        `\x1b[33mThis is running the older build. Rebuild with:  npm run build\x1b[0m\n`,
    );
  }
  let backend: RunningBackend;
  try {
    backend = await ensureBackend({
      log: (m) => console.log(`\x1b[2m${m}\x1b[0m`),
      confirm: askYesNo,
    });
  } catch (err) {
    console.error(`\n${(err as Error).message}`);
    process.exit(1);
  }

  const stop = () => backend.stop();
  process.on("exit", stop);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  await repl({ showThinking });
}

/** Yes/no on the terminal. Non-interactive runs decline rather than hang. */
async function askYesNo(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`${question} [y/N] `);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

function printHelp(): void {
  console.log(`
enio — a local agent with tools and persistent memory

  enio start [--think]    start the backend and open chat — the usual entry point
  enio chat [--think]     chat against an already-running model
  enio up                 run the model server in the foreground
  enio serve              expose an OpenAI-compatible endpoint on :${config.agentPort}
  enio inspect            open the trace + knowledge-graph inspector

  enio index              summarise and extract from unindexed conversations
  enio reindex            rebuild the whole graph from the raw log
  enio library            what the document library holds, per category
  enio library scan       index new and changed files in the library folders
  enio stats              what memory currently holds
  enio graph "topic"      show what the graph knows about something
  enio remember "..."     pin a fact by hand (--corrects closes what it replaces)
  enio forget "..."       remove a fact
  enio gaps               what was asked that memory did not have
  enio accounts           connected accounts: whose each is, and the default
  enio machine            what is on this computer, and what Enio can do with each thing
  enio export [FILE.zip]  your conversations, memory, automations, apps and files in one zip
                          (--list, --only a,b, --without a,b; --keys also takes accounts, keys and logins)
  enio import FILE.zip    put back what an export holds; shows what it replaces and asks first
  enio packs              the apps Enio has actions for; "packs off <id>" turns one off
  enio sources            how each source of knowledge has fared (facts kept, superseded, good answers)

  enio prefs              list standing instructions
  enio pref "..."         add one
  enio unpref ID          remove one
  enio personality        how replies are shaped: derived from memory, or set an axis
  enio examples           list saved answer examples

  enio outbox              messages Enio wrote that are waiting for you to send
  enio outbox send|drop|show ID
  enio sending [on|off]    whether Send works here (off until you turn it on)

  enio alarm               alarms and timers that are set
  enio alarm add "WHEN" [LABEL]    e.g. enio alarm add "7:30 am" Wake up
  enio timer "10 minutes" [LABEL]  ·  enio alarm cancel ID|all

  enio automations         list automations and when they run
  enio automation new NAME --prompt "..." [--agent NAME] [--account WHOSE] [--cron "0 9 * * 1"]
  enio automation schedule|unschedule|run|runs|rm NAME
  enio daemon              run the scheduler
  enio suggest [--write]   find what is worth automating

  enio watches             list what the heartbeat is watching
  enio watch add "..."     watch for a change — notifies only when something is new
  enio watch rm ID         stop watching
  enio watch run           check every watch right now

  enio projects            list projects
  enio project new NAME [--type code|planning] [--desc "..."]
  enio project attach NAME PATH [--note "what this is for"]
  enio project instructions NAME    edit the project's standing instructions
  enio project open NAME   open it and chat — resumes its latest conversation
  enio project delete NAME remove the project (conversations are kept)
  enio serve --project NAME  start the endpoint with the project open

  enio skills              list installed skills
  enio skills NAME         show one in full
  enio skills --new NAME   scaffold a new skill
  enio skills --install-examples
  enio vision [IMAGE]      check vision setup, or read one image
  enio login URL          log in to a site in a visible window; the agent's browser keeps the session
  enio token              print the API key for the HTTP endpoint
  enio token --rotate     generate a new one, invalidating the old
  enio backends           list model backends and how to switch
  enio train              the self-improvement loop: what has accumulated, what failed
  enio train run AGENT    train an adapter from the curriculum (+ --from-traces), gate it, install it
  enio train failures|history|rollback|off AGENT
  enio lessons            what Enio's model has been shown how to do, and what a check found
  enio lessons from [TURN]   make a lesson from a reply a cloud model gave
  enio lessons check ID   ask Enio's own model with the lesson and without
  enio lessons for "REQUEST"   which lesson a request would be shown
  enio lessons keep|strike|on|off ID    ·    enio lessons score    ·    enio lessons export ID NAME
  enio models             list downloaded models and their sizes
  enio models use ID      select one — switches the running server, or takes effect next start
  enio models rm ID       delete a model's weights (the selected one is refused)
  enio addons             list optional add-ons and what is installed
  enio addons add NAME    install one: search, browser, vision, voice, inspector, maple, avatar
  enio avatar             the app's 3D face: status · use <file.glb> · body M|F · remove
  enio tools              list every tool, built-in and MCP
  enio mcp                list MCP connections
  enio mcp add NAME CMD [args...] [--tools a,b]
  enio mcp rm|enable|disable NAME
  enio mcp-init           write a starter mcp.json

Config lives in environment variables — see src/config.ts.
Backend:   ${config.backendId} (${config.modelBaseUrl})
Workspace: ${config.workspace}
Data:      ${config.dataDir}
`);
}

main().catch((err) => {
  console.error(`\n${(err as Error).message}\n`);
  process.exit(1);
});
