import { z } from "zod";
import { parseExpr } from "./compute.js";

/**
 * The few shapes every part of an app's definition is built from. Copied
 * from betalaunch (shared/schema/primitives.ts) and cut down to what an
 * Enio app has: there are no pages here, so nothing binds a prop to a
 * store or a route, and a filter's value is always written out.
 */

/** Slugs are the stable identity of every schema entity: a collection, a
 *  field, a view. Predictable and referenceable by name, never random. */
export const Slug = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9_]*$/, "lowercase letters, digits and underscores; must start with a letter");
export type Slug = z.infer<typeof Slug>;

/**
 * A collection reference: one of the app's own collections by slug, or a
 * standard module's collection as `module.collection` (`contacts.people`)
 * when the app declares that it `uses` that module.
 */
export const CollectionRef = z
  .string()
  .min(1)
  .max(129)
  .regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)?$/, "a collection slug, or module.collection for a standard module");
export type CollectionRef = z.infer<typeof CollectionRef>;

/**
 * Filters over a collection, all of which must hold. `equals` matches a
 * field exactly (a select value, a reference's id); `startsWith` a prefix,
 * which is how a date is held against a month ("2026-03").
 */
export const Where = z.array(
  z.object({
    field: Slug,
    equals: z.unknown().optional(),
    startsWith: z.string().optional(),
  }),
);
export type Where = z.infer<typeof Where>;

/** A formula (compute.ts), refused where it is written when it does not
 *  parse: a view that cannot be worked out must not load and then show
 *  blanks. */
export const Formula = z
  .string()
  .min(1)
  .max(300)
  .superRefine((source, ctx) => {
    try {
      parseExpr(source);
    } catch (cause) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: cause instanceof Error ? cause.message : "Invalid formula." });
    }
  });
