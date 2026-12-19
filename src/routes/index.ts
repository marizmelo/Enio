import type { IncomingMessage, ServerResponse } from "node:http";
import { handle as meetings } from "./meetings-routes.js";
import { handle as library } from "./library-routes.js";
import { handle as memory } from "./memory-routes.js";
import { handle as handoffs } from "./handoffs-routes.js";
import { handle as notes } from "./notes-routes.js";
import { handle as tasks } from "./tasks-routes.js";
import { handle as skills } from "./skills-routes.js";
import { handle as cloud } from "./cloud-routes.js";
import { handle as accounts } from "./accounts-routes.js";
import { handle as personality } from "./personality-routes.js";
import { handle as avatar } from "./avatar-routes.js";
import { handle as avatarFaces } from "./avatar-faces-routes.js";
import { handle as computerApps } from "./computer-apps-routes.js";
import { handle as computerStep } from "./computer-step-routes.js";
import { handle as apps } from "./apps-routes.js";
import { handle as assets } from "./assets-routes.js";
import { handle as files } from "./files-routes.js";
import { handle as devices } from "./devices-routes.js";
import { handle as outbox } from "./outbox-routes.js";
import { handle as plans } from "./plans-routes.js";
import { handle as teach } from "./teach-routes.js";
import { handle as lessons } from "./lessons-routes.js";
import { handle as automationAuthor } from "./automation-author-routes.js";
import { handle as learn } from "./learn-routes.js";
import { handle as data } from "./data-routes.js";
import { handle as alarms } from "./alarms-routes.js";
import { handle as screen } from "./screen-routes.js";
import { handle as camera } from "./camera-routes.js";
import { handle as sending } from "./sending-routes.js";
import type { Registry } from "../tools/index.js";

/**
 * The per-feature route modules, tried in order after the auth gate.
 * Each returns true when it owned the request. Splitting these out of
 * server.ts is organization, not behavior: every block moved verbatim,
 * and new features add a file here instead of a hundred lines there.
 */
/** What a route module may ask of the server that hosts it. */
export interface RouteContext {
  /** Builds the tool registry again, for a change that adds or removes
   *  tools. Absent when the caller holds a fixed registry. */
  rebuildRegistry?: () => Promise<unknown>;
  /** The registry as it is now, for a route that has to say which agent
   *  holds which tool. */
  registry?: () => Registry;
  /** Whether a reply is being written now, for a route that would ask the
   *  same model server (a lesson's check). */
  turnRunning?: () => boolean;
  /** Whose key the request showed: the main one, or a paired device's.
   *  Absent when no key was checked (a test calling a module directly),
   *  which the one module that reads it takes for a device. */
  caller?: "main" | "device";
}

type FeatureRoute = (req: IncomingMessage, res: ServerResponse, url: URL, ctx?: RouteContext) => Promise<boolean>;

export const FEATURE_ROUTES: FeatureRoute[] = [meetings, library, memory, handoffs, notes, tasks, skills, cloud, accounts, personality, avatar, avatarFaces, computerApps, computerStep, apps, assets, files, devices, outbox, plans, teach, learn, lessons, automationAuthor, data, alarms, screen, camera, sending];
