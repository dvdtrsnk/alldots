import { z } from "zod";

/**
 * What one Semp turn wrote to an item, kept on the reply so the change can be drawn and reverted. Stored as JSONB and
 * carried in tool result details, so every reader parses it with these schemas.
 */

const textRunSchema = z.strictObject({
  insert: z.string(),
  attributes: z.record(z.string(), z.unknown()).optional(),
});

export const sempBlockStateSchema = z.strictObject({
  type: z.string(),
  indent: z.number().int(),
  done: z.boolean().optional(),
  toggle: z.boolean().optional(),
  text: z.array(textRunSchema),
  pageId: z.string().optional(),
});
export type SempBlockState = z.infer<typeof sempBlockStateSchema>;

export const sempBlockEditSchema = z.strictObject({
  id: z.string(),
  /** `null` for a block the turn added. */
  before: sempBlockStateSchema.nullable(),
  /** `null` for a block the turn removed. */
  after: sempBlockStateSchema.nullable(),
  /** The block before it at the time of the first write; `null` at the start of the page. */
  prevId: z.string().nullable(),
});
export type SempBlockEdit = z.infer<typeof sempBlockEditSchema>;

const createdStateSchema = z.strictObject({
  properties: z.record(z.string(), z.unknown()),
  blocks: z.array(z.strictObject({ id: z.string(), state: sempBlockStateSchema })),
  /** The items it was linked with then, and those the reply linked it with later. */
  links: z.array(z.string()).default([]),
});
export type SempCreatedState = z.infer<typeof createdStateSchema>;

export const sempChangeEditSchema = z.strictObject({
  properties: z.record(z.string(), z.strictObject({ before: z.unknown(), after: z.unknown() })).optional(),
  relations: z
    .array(
      z.strictObject({
        relationPropertyId: z.uuid(),
        targetItemId: z.uuid(),
        op: z.enum(["put", "delete"]),
        /** What a removed edge carried. */
        metadata: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .optional(),
  blocks: z.array(sempBlockEditSchema).optional(),
  /** For an item the reply created or restored: what it held after the reply's last write, so a later edit is noticed. */
  created: createdStateSchema
    .extend({
      /**
       * The other items the same write created or brought back from the trash, each with what it held then; no `state`
       * where no content may be kept. Absent on an entry that did not record them.
       */
      brought: z.array(z.strictObject({ itemId: z.uuid(), state: createdStateSchema.optional() })).optional(),
    })
    .optional(),
  /** Set when part of the write has no inverse, so the entry is shown but not reverted. */
  irreversible: z.boolean().optional(),
});
export type SempChangeEdit = z.infer<typeof sempChangeEditSchema>;

export const sempRecordedChangeSchema = z.strictObject({
  itemId: z.uuid(),
  databaseId: z.uuid(),
  change: z.enum(["created", "updated", "deleted", "restored"]),
  changedKeys: z.array(z.string()),
  before: z.record(z.string(), z.unknown()).optional(),
  /** Absent when the content is not stored (a sensitive database, or past the size cap). */
  edit: sempChangeEditSchema.optional(),
});
export type SempRecordedChange = z.infer<typeof sempRecordedChangeSchema>;
