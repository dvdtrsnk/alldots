// The addresses of members' calendars, as a job of a member's personal tenant leaves them in the space before it binds a
// copy there. A binding without them counts as lying outside the organizer's calendar.
import type { Pool } from "pg";
import { getActiveSpaceMembership } from "../../tenancy/membershipsStore.js";
import { putCalendarAddresses } from "../calendarBindingStore.js";
import { inSpaceAsMember } from "./boundEventSync.js";

/** Writes nothing when the user is no active member of the space. Call it with no transaction open. */
export async function storeCalendarAddresses(
  pool: Pool,
  spaceId: string,
  userId: string,
  copies: readonly { calendarItemId: string; calendarAddresses: readonly string[] }[],
): Promise<void> {
  await inSpaceAsMember(pool, { spaceId, userId }, async (client) => {
    if ((await getActiveSpaceMembership(client, spaceId, userId, { lock: "share" })) === null) return;
    for (const { calendarItemId, calendarAddresses } of copies) {
      await putCalendarAddresses(client, userId, calendarItemId, calendarAddresses);
    }
  });
}
