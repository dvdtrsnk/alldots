// The part `habits` of a shared project: its owner's habits on the series that move. In a space each member tracks their
// own, and only the owner's cross; those of the others end with their memberships.
import type { PoolClient } from "pg";
import { TASKS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { insertRows, takeRows } from "../movedRows.js";
import { requireDatabaseId, type SystemSchema } from "../systemSchema.js";
import type { PartInsert, PartReturn, TransferPart } from "./part.js";

/**
 * Takes the owner's habits of the series that leave with `itemIds`: those whose series row points at one of them, and
 * those of a series without a row that one of them is a stored day of.
 */
async function takeHabits(
  client: PoolClient,
  ownerUserId: string,
  itemIds: readonly string[],
  schema: SystemSchema,
): Promise<string[]> {
  return takeRows(
    client,
    "task_habits",
    `x.user_id = $1::uuid AND (
       EXISTS (SELECT 1 FROM task_recurrence series
                WHERE series.tenant_id = x.tenant_id AND series.series_id = x.series_id
                  AND series.item_id = ANY($2::uuid[]))
       OR (NOT EXISTS (SELECT 1 FROM task_recurrence series
                        WHERE series.tenant_id = x.tenant_id AND series.series_id = x.series_id)
           AND EXISTS (SELECT 1 FROM items task
                        WHERE task.tenant_id = x.tenant_id AND task.database_id = $3 AND task.id = ANY($2::uuid[])
                          AND task.properties ->> 'seriesId' = x.series_id::text)))`,
    [ownerUserId, itemIds, requireDatabaseId(schema, TASKS_MODULE_ID)],
  );
}

export const habitsPart: TransferPart = {
  name: "habits",
  classes: {
    tables: {
      task_habits: {
        class: "moves",
        columns: {
          user_id: "user",
          series_id: { holds: ["row"], never: "names no item" },
          schedule_epochs: [],
        },
      },
    },
    tasks: {},
  },
  related: () => Promise.resolve([]),
  async take({ client, transfer }, set): Promise<PartInsert> {
    const habits = await takeHabits(client, transfer.ownerUserId, set.itemIds, set.schema);
    return ({ client: target }) => insertRows(target, "task_habits", habits);
  },
  async takeBack({ client, transfer }, itemIds, space): Promise<PartReturn> {
    const habits = await takeHabits(client, transfer.ownerUserId, itemIds, space);
    return ({ client: target }) => insertRows(target, "task_habits", habits);
  },
};
