import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { readOpenSyncRecords } from "../calendar/sync/boundEventOpenRecords.js";
import type { BoundWorld, Person } from "./boundEventWorld.js";

// What a run of the calendar sync leaves behind, in a form in which two worlds that went through the same can be compared:
// ids are named by what they are of.

const itemRow = z.object({ id: z.uuid(), deleted: z.boolean(), properties: z.record(z.string(), z.unknown()) });
const stateRow = z.object({
  calendar: z.string(),
  remote_id: z.string(),
  etag: z.string().nullable(),
  space_tenant_id: z.uuid(),
  space_event_id: z.uuid(),
  base_snapshot: z.record(z.string(), z.unknown()),
});
const pushRow = z.object({ event_item_id: z.uuid(), status: z.string() });
const idRow = z.object({ id: z.uuid(), name: z.string() });
const toldRow = z.object({ source_id: z.uuid(), n: z.number() });

/** The original day of an item of a series, or `event` for the Event itself. */
function nameOfItem({ properties }: z.infer<typeof itemRow>): string {
  const start = properties.recurrenceId ?? properties.occurrenceDate;
  return typeof start === "string" ? start.slice(0, 10) : "event";
}

export function boundSyncEnds(admin: Pool, pool: Pool) {
  async function calendarsOf({ tenantId }: Pick<Person, "tenantId">) {
    const { rows } = await admin.query(
      "SELECT calendar_item_id AS id, remote_id AS name FROM calendar_remote_state WHERE tenant_id = $1",
      [tenantId],
    );
    return z.array(idRow).parse(rows);
  }

  /** How many versions the people's calendars have brought into a space whose states do not name them yet. */
  async function openRecords(people: readonly Pick<Person, "tenantId">[]): Promise<number> {
    let count = 0;
    for (const person of people) {
      const ids = (await calendarsOf(person)).map(({ id }) => id);
      count += (await runInTenant(person.tenantId, () => readOpenSyncRecords(pool, ids))).size;
    }
    return count;
  }

  /**
   * The Events of the space, what waits for a calendar, what the members were told, what is stored of their copies, and
   * what these calendars of theirs have. A source's state has the record of its pairing only until its next version. How
   * often a calendar was written does not count: of an ETag only whether the state has that of the event.
   */
  async function endOf({ space, owner, a, b }: BoundWorld, calendars: readonly (readonly [Person, string])[]) {
    const people = [owner, a, b];
    const stored = await admin.query(
      "SELECT id, deleted_at IS NOT NULL AS deleted, properties FROM items WHERE tenant_id = $1 AND properties ? 'date'",
      [space],
    );
    const items = z.array(itemRow).parse(stored.rows);
    const names = new Map([[space, "space"], ...items.map((item) => [item.id, nameOfItem(item)] as const)]);
    for (const person of people) {
      names.set(person.tenantId, "own");
      for (const { id, name } of await calendarsOf(person)) names.set(id, name);
    }
    const named = (value: unknown): unknown =>
      JSON.parse(
        JSON.stringify(value).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, (id) => names.get(id) ?? "unknown"),
      );
    const nameOf = (id: string) => names.get(id) ?? "unknown";
    const byName = <T>(rows: readonly T[], of: (row: T) => string) =>
      [...rows].sort((one, other) => (of(one) < of(other) ? -1 : 1));
    const etags = new Map(
      calendars.flatMap(([{ fake }, calendar]) =>
        fake.events(calendar).map(({ remoteId, etag }) => [`${calendar} ${remoteId}`, etag] as const),
      ),
    );
    const states = [];
    const told = [];
    for (const person of people) {
      const found = await admin.query(
        `SELECT c.remote_id AS calendar, s.remote_id, s.etag, s.space_tenant_id, s.space_event_id,
                CASE WHEN EXISTS (SELECT 1 FROM space_event_bindings b
                                   WHERE b.calendar_item_id = s.calendar_item_id AND b.role = 'sourceOfTruth')
                     THEN s.base_snapshot - 'pairedCopy' ELSE s.base_snapshot END AS base_snapshot
           FROM bound_event_remote_state s JOIN calendar_remote_state c ON c.calendar_item_id = s.calendar_item_id
          WHERE s.tenant_id = $1 ORDER BY c.remote_id, s.remote_id`,
        [person.tenantId],
      );
      states.push(
        z
          .array(stateRow)
          .parse(found.rows)
          .map(({ etag, ...row }) =>
            named({ ...row, isCurrent: etag !== null && etag === etags.get(`${row.calendar} ${row.remote_id}`) }),
          ),
      );
      const notices = await admin.query(
        `SELECT source_id, count(*)::int AS n FROM notifications
          WHERE tenant_id = $1 AND kind = 'calendar_change_overwritten' GROUP BY source_id`,
        [person.tenantId],
      );
      told.push(
        byName(
          z
            .array(toldRow)
            .parse(notices.rows)
            .map(({ source_id: id, n }) => `${nameOf(id)} ${n}`),
          String,
        ),
      );
    }
    const pushes = await admin.query(
      "SELECT event_item_id, status FROM bound_event_push_state WHERE tenant_id = $1 AND status <> 'none'",
      [space],
    );
    return {
      items: byName(
        items.map((item) => ({ name: nameOfItem(item), deleted: item.deleted, properties: named(item.properties) })),
        ({ name, deleted }) => `${name} ${deleted}`,
      ),
      states,
      told,
      provider: calendars.map(([{ fake }, calendar]) =>
        fake.events(calendar).map(({ remoteId, fields }) => ({ remoteId, fields })),
      ),
      pushes: byName(
        z
          .array(pushRow)
          .parse(pushes.rows)
          .map((row) => `${nameOf(row.event_item_id)} ${row.status}`),
        String,
      ),
    };
  }

  return { openRecords, endOf };
}
