import { z } from "zod";
import type { FieldType } from "./fields.js";

/**
 * Standard modules: the few kinds of data many apps need and nobody should
 * model twice. The mechanism is betalaunch's (shared/modules): a module is
 * a whole app with a FIXED, KNOWN set of fields, one instance per person;
 * another app declares that it `uses` it and addresses its records as
 * `module.collection` (`contacts.people`), so a follow-ups app writes to
 * the same people the mail agent reads addresses from. It is the only way
 * two apps meet: no app reads another's tables.
 *
 * The contract is the field ids and their types. Renaming one breaks every
 * app that uses the module; adding a field is fine, and the person may add
 * their own. The five names are betalaunch's; only contacts is shipped
 * here, and an app that names another is refused until that one is.
 */
export const MODULE_IDS = ["contacts", "calendar", "tasks", "places", "notes"] as const;
export const ModuleId = z.enum(MODULE_IDS);
export type ModuleId = z.infer<typeof ModuleId>;

export interface ModuleContract {
  /** The collection `module.<primary>` — what an app means by "the module's records". */
  primary: string;
  /** collection id → field id → type. What an instance must still hold. */
  collections: Record<string, Record<string, FieldType>>;
}

export const MODULE_CONTRACTS: Partial<Record<ModuleId, ModuleContract>> = {
  contacts: {
    primary: "people",
    collections: {
      people: {
        name: "text",
        phone: "phone",
        email: "email",
        company: "text",
        role: "text",
        photo: "image",
        tags: "text",
        notes: "longText",
        birthday: "date",
      },
    },
  },
};

/** Split `contacts.people` into its module and collection; null for a
 *  plain collection slug. */
export function parseCollectionRef(ref: string): { module: ModuleId; collection: string } | null {
  const dot = ref.indexOf(".");
  if (dot < 0) return null;
  const module = ref.slice(0, dot);
  if (!(MODULE_IDS as readonly string[]).includes(module)) return null;
  return { module: module as ModuleId, collection: ref.slice(dot + 1) };
}
