import { z } from "zod";

// The writes that take what their caller last read, each driven over HTTP only, so the same cases run on the personal
// paths and on the paths of a space.

export type Send = (method: string, path: string, body?: unknown) => Promise<Response>;

/** The body a stale `PATCH /api/items/:id` answers with. */
export const versionConflictBody = z
  .object({
    error: z
      .object({
        code: z.literal("version_conflict"),
        details: z
          .object({
            currentItem: z.strictObject({
              id: z.string(),
              databaseId: z.string(),
              properties: z.record(z.string(), z.unknown()),
              computed: z.record(z.string(), z.unknown()),
              createdAt: z.string(),
              updatedAt: z.string(),
              deletedAt: z.null(),
              version: z.string(),
              createdBy: z.string().nullable(),
              lastEditedBy: z.string().nullable(),
              // An item of a space says whether it is a copy of a health record.
              sharedRecord: z.null().optional(),
            }),
          })
          .strict(),
      })
      .strict(),
  })
  .strict();

const databaseList = z.object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) });
const itemBody = z.object({ id: z.string(), version: z.string() });
const subpageBody = z.object({ pages: z.tuple([z.object({ pageItemId: z.string() })]) });

/** A write prepared so that somebody else has written since its caller read `stale`. */
export interface ExpectingWrite {
  /** The item a conflict answers with. */
  itemId: string;
  stale: string;
  current: string;
  /** Without `expected` the request carries no expectation. */
  write: (expected?: unknown) => Promise<Response>;
}

export interface ExpectingWriteCase {
  title: string;
  field: "ifVersion" | "expectedTargetItemId";
  /** Values of `field` the route refuses with 400; none when the field is a query parameter, which is always text. */
  malformed: readonly unknown[];
  prepare: (send: Send) => Promise<ExpectingWrite>;
}

async function accepted<T>(schema: z.ZodType<T>, response: Response): Promise<T> {
  const text = await response.text();
  if (!response.ok) throw new Error(`The fixture request answered ${response.status}: ${text}`);
  return schema.parse(JSON.parse(text));
}

async function newItem(send: Send, databaseKey: string, properties: Record<string, unknown>) {
  const { databases } = await accepted(databaseList, await send("GET", "/api/databases"));
  const database = databases.find((entry) => entry.key === databaseKey);
  if (!database) throw new Error(`There is no ${databaseKey} database`);
  return accepted(itemBody, await send("POST", `/api/databases/${database.id}/items`, { properties }));
}

async function repeatingTask(send: Send): Promise<{ itemId: string; stale: string; current: string }> {
  const { id } = await newItem(send, "tasks", { name: "Water the plants", date: "2026-10-22" });
  const path = `/api/tasks/${id}/recurrence`;
  const seen = await accepted(itemBody, await send("PUT", path, { preset: "weekly" }));
  const written = await accepted(itemBody, await send("PUT", path, { preset: "monthly" }));
  return { itemId: id, stale: seen.version, current: written.version };
}

const withField = (field: string, expected: unknown): Record<string, unknown> =>
  expected === undefined ? {} : { [field]: expected };

export const EXPECTING_WRITES: readonly ExpectingWriteCase[] = [
  {
    title: "PUT of a repetition",
    field: "ifVersion",
    malformed: [1, null],
    prepare: async (send) => {
      const task = await repeatingTask(send);
      return {
        ...task,
        write: (expected) =>
          send("PUT", `/api/tasks/${task.itemId}/recurrence`, { preset: "daily", ...withField("ifVersion", expected) }),
      };
    },
  },
  {
    title: "DELETE of a repetition",
    field: "ifVersion",
    malformed: [],
    prepare: async (send) => {
      const task = await repeatingTask(send);
      return {
        ...task,
        write: (expected) =>
          send(
            "DELETE",
            `/api/tasks/${task.itemId}/recurrence${typeof expected === "string" ? `?ifVersion=${expected}` : ""}`,
          ),
      };
    },
  },
  {
    title: "PATCH of a page title",
    field: "ifVersion",
    malformed: [1, null],
    prepare: async (send) => {
      const host = await newItem(send, "projects", { name: "Garden" });
      const created = await send("POST", `/api/items/${host.id}/page/subpages`, { title: "Plan" });
      const { pageItemId } = (await accepted(subpageBody, created)).pages[0];
      const page = async () => accepted(itemBody, await send("GET", `/api/items/${pageItemId}`));
      const rename = (title: string, expected?: unknown) =>
        send("PATCH", `/api/items/${pageItemId}/page/title`, { title, ...withField("ifVersion", expected) });
      const stale = (await page()).version;
      await accepted(z.unknown(), await rename("Spring plan"));
      return {
        itemId: pageItemId,
        stale,
        current: (await page()).version,
        write: (expected) => rename("Autumn plan", expected),
      };
    },
  },
  {
    title: "PUT of a single-valued relation",
    field: "expectedTargetItemId",
    malformed: ["not-a-uuid", 1],
    prepare: async (send) => {
      const task = await newItem(send, "tasks", { name: "Water the plants" });
      const [seen, written, target] = [
        await newItem(send, "projects", { name: "Garden" }),
        await newItem(send, "projects", { name: "Balcony" }),
        await newItem(send, "projects", { name: "Greenhouse" }),
      ];
      const set = (targetItemId: string, expected?: unknown) =>
        send("PUT", `/api/items/${task.id}/relations/project`, {
          targetItemId,
          ...withField("expectedTargetItemId", expected),
        });
      await accepted(z.unknown(), await set(seen.id));
      await accepted(z.unknown(), await set(written.id));
      return {
        itemId: task.id,
        stale: seen.id,
        current: written.id,
        write: (expected) => set(target.id, expected),
      };
    },
  },
];
