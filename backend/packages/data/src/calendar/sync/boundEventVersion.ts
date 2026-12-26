import type { PoolClient } from "pg";
import { listDaysElsewhere } from "../eventDaysElsewhereStore.js";
import { dayOfStart } from "../syncedEventFields.js";
import type { BoundChange } from "./boundEventSync.js";

/** Whether the change is about an exception of a day of the series that is in another project. */
export async function isDayElsewhere(client: PoolClient, masterEventId: string, change: BoundChange): Promise<boolean> {
  const fields = change.kind === "cancel" ? change.live.row.baseSnapshot.fields : change.event.fields;
  const recurrenceId =
    typeof fields === "object" && fields !== null && "recurrenceId" in fields ? fields.recurrenceId : null;
  if (typeof recurrenceId !== "string") return false;
  return (await listDaysElsewhere(client, masterEventId)).has(dayOfStart(recurrenceId));
}
