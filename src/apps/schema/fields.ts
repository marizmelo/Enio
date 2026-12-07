import { z } from "zod";
import { CollectionRef, Slug } from "./primitives.js";

const base = {
  id: Slug,
  label: z.string().min(1).max(120),
  description: z.string().max(500).optional(),
  required: z.boolean().default(false),
  /** Hidden from generated forms but still stored and queryable. */
  hidden: z.boolean().default(false),
  /**
   * Shown in a form only while another field of the same record has one of
   * these values. Absent means always shown.
   */
  showWhen: z.object({ field: Slug, in: z.array(z.unknown()).min(1) }).optional(),
};

const option = z.object({ value: Slug, label: z.string(), color: z.string().optional() });

/**
 * Field types are a closed set on purpose: the table, the generated form,
 * the store's check on a value and what the model is told about a
 * collection all key off this union. Adding a type is a change in those
 * four places, not an open extension point.
 *
 * The set is betalaunch's (shared/schema/fields.ts) without the three that
 * only mean something in its cloud: a location picked on a map, a recorded
 * clip, the app's members. An image or a file is a path here.
 */
export const Field = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("text"), defaultValue: z.string().optional(), maxLength: z.number().int().positive().max(10_000).optional() }),
  z.object({ ...base, type: z.literal("longText"), defaultValue: z.string().optional() }),
  z.object({
    ...base,
    type: z.literal("number"),
    defaultValue: z.number().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    integer: z.boolean().default(false),
  }),
  z.object({ ...base, type: z.literal("boolean"), defaultValue: z.boolean().default(false) }),
  /** A day, stored as YYYY-MM-DD. 'now' as the default is today, at write time. */
  z.object({ ...base, type: z.literal("date"), defaultValue: z.union([z.literal("now"), z.string()]).optional() }),
  z.object({ ...base, type: z.literal("datetime"), defaultValue: z.union([z.literal("now"), z.string()]).optional() }),
  z.object({ ...base, type: z.literal("select"), options: z.array(option).min(1), defaultValue: Slug.optional() }),
  z.object({ ...base, type: z.literal("multiSelect"), options: z.array(option).min(1), defaultValue: z.array(Slug).default([]) }),
  z.object({ ...base, type: z.literal("email"), defaultValue: z.string().optional() }),
  z.object({ ...base, type: z.literal("url"), defaultValue: z.string().optional() }),
  z.object({ ...base, type: z.literal("phone"), defaultValue: z.string().optional() }),
  /** Points at a record of another collection; the value is that record's id. */
  z.object({ ...base, type: z.literal("reference"), collection: CollectionRef, many: z.boolean().default(false) }),
  z.object({ ...base, type: z.literal("image"), many: z.boolean().default(false) }),
  z.object({ ...base, type: z.literal("file"), many: z.boolean().default(false) }),
]);

export type Field = z.infer<typeof Field>;
export type FieldType = Field["type"];

export const FIELD_TYPES = [
  "text",
  "longText",
  "number",
  "boolean",
  "date",
  "datetime",
  "select",
  "multiSelect",
  "email",
  "url",
  "phone",
  "reference",
  "image",
  "file",
] as const satisfies readonly FieldType[];
