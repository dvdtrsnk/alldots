// People's derived `lastContact`: the tenant-zone date of the latest past Event, Email or Transcript a person
// took part in. A source in a database a disabled app module owns (Transcripts while it is off) counts for nothing.
// `recomputePersonLastContact` writes it (as the `people` owner process), and for a shared project's copy of a person so
// does `projectTransfer/copyRecord.ts`, with the date of the original. The hooks, the daily sweep and the
// switch of an app module only queue that recompute. The recompute a write queues leaves a trashed person alone; the
// one the switch of an app module queues writes it too, so the Trash never shows the date of a hidden recording.
import type { Pool, PoolClient } from "pg";
import { DateTime } from "luxon";
import { z } from "zod";
import { CORE_TASK_NAMES, enqueueJob } from "@alldots/queue";
import { requireSingleRow, withTransaction, type Queryable } from "../db/pool.js";
import { appModuleClosedSql } from "../appModules/closedAppModuleDatabases.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { lockItemById, setTrashedItemProperty } from "../chokePoint/itemsStore.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { updateItemWithClient } from "../chokePoint/itemWrites.js";
import { dayBounds, instantToWallClock, wallClockToInstant } from "../calendarTime.js";
import { ValidationError } from "../errors.js";
import { getSystemTimezone } from "../systemSettings.js";
import { assertValidTimezone } from "../timezone.js";
import { tenantLane } from "../tenancy/tenantLane.js";
import { forEachActiveTenant } from "../tenancy/forEachActiveTenant.js";
import { LAST_CONTACT_FLOOR_KEY, LAST_CONTACT_PROPERTY_KEY } from "./lastContactKeys.js";
import { getTenantKind } from "../auth/usersStore.js";
import { EMAILS_MODULE_ID } from "../seed/emailModuleKeys.js";
import { EVENTS_MODULE_ID, PEOPLE_MODULE_ID, TRANSCRIPTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";

export { LAST_CONTACT_PROPERTY_KEY };

const LAST_CONTACT_LANE = "people-last-contact";

const SOURCE_RELATIONS: ReadonlyArray<{ moduleId: string; key: string }> = [
  { moduleId: EVENTS_MODULE_ID, key: "people" },
  { moduleId: EMAILS_MODULE_ID, key: "senderPeople" },
  { moduleId: EMAILS_MODULE_ID, key: "recipientsPeople" },
  { moduleId: TRANSCRIPTS_MODULE_ID, key: "speakers" },
];

export interface SourceRelation {
  relationDefinitionId: string;
  sourceDatabaseId: string;
  sourceModuleId: string;
  /** `b` when the source property is side A of its definition, so the person is `item_b`. */
  personSide: "a" | "b";
}

interface LastContactSources {
  peopleDatabaseId: string;
  eventsDatabaseId: string | null;
  relations: SourceRelation[];
}

const SOURCE_RELATION_ROW = z.object({
  relation_definition_id: z.string(),
  source_database_id: z.string(),
  source_module_id: z.string(),
  source_is_a: z.boolean(),
});

/** Without `relationDefinitionId`, all of them; a source whose database or property is missing is absent. */
async function querySourceRelations(client: Queryable, relationDefinitionId: string | null): Promise<SourceRelation[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT rd.id AS relation_definition_id, d.id AS source_database_id, d.owner_module_id AS source_module_id,
            rd.property_id_a = p.id AS source_is_a
     FROM properties p
     JOIN databases d ON d.tenant_id = p.tenant_id AND d.id = p.database_id AND d.system
     JOIN relation_definitions rd ON rd.tenant_id = p.tenant_id AND (rd.property_id_a = p.id OR rd.property_id_b = p.id)
     JOIN databases pd ON pd.tenant_id = p.tenant_id AND pd.system AND pd.owner_module_id = $3
       AND pd.id::text = p.config ->> 'targetDatabaseId'
     WHERE p.tenant_id = app_tenant_default() AND p.type = 'relation'
       AND (d.owner_module_id, p.key) IN (SELECT * FROM unnest($1::text[], $2::text[]))
       AND ($4::uuid IS NULL OR rd.id = $4::uuid)
     ORDER BY rd.id`,
    [
      SOURCE_RELATIONS.map((source) => source.moduleId),
      SOURCE_RELATIONS.map((source) => source.key),
      PEOPLE_MODULE_ID,
      relationDefinitionId,
    ],
  );
  return rows.map((raw) => {
    const row = SOURCE_RELATION_ROW.parse(raw);
    return {
      relationDefinitionId: row.relation_definition_id,
      sourceDatabaseId: row.source_database_id,
      sourceModuleId: row.source_module_id,
      personSide: row.source_is_a ? "b" : "a",
    };
  });
}

export async function findLastContactSourceRelation(
  client: Queryable,
  relationDefinitionId: string,
): Promise<SourceRelation | null> {
  return (await querySourceRelations(client, relationDefinitionId))[0] ?? null;
}

async function resolveLastContactSources(client: PoolClient): Promise<LastContactSources | null> {
  const people = await getDatabaseByModuleId(client, PEOPLE_MODULE_ID);
  if (!people) return null;
  const events = await getDatabaseByModuleId(client, EVENTS_MODULE_ID);
  return {
    peopleDatabaseId: people.id,
    eventsDatabaseId: events?.id ?? null,
    relations: await querySourceRelations(client, null),
  };
}

export function peopleLastContactJobKey(personId: string): string {
  return `people-last-contact:${personId}`;
}

/** Called in the same transaction as the write that triggered it. */
export async function enqueuePersonLastContactRecompute(client: Queryable, personId: string): Promise<void> {
  await enqueueJob(
    client,
    CORE_TASK_NAMES.PEOPLE_LAST_CONTACT_RECOMPUTE,
    { personId },
    { jobKey: peopleLastContactJobKey(personId), maxAttempts: 3, queueName: tenantLane(LAST_CONTACT_LANE) },
  );
}

export function peopleLastContactTranscriptsJobKey(tenantId: string): string {
  return `people-last-contact-transcripts:${tenantId}`;
}

/**
 * Called in the same transaction as the change of the `transcripts` switch. One pending job per tenant: a second change
 * before it runs collapses onto it, and every recompute it makes reads the switch when it runs, so the last change
 * decides.
 */
export async function enqueueTranscriptPeopleLastContactRecompute(client: Queryable): Promise<void> {
  const { rows } = await client.query<{ tenant_id: string | null }>("SELECT app_tenant_default()::text AS tenant_id");
  const { tenant_id: tenantId } = requireSingleRow(rows, "last contact recompute tenant");
  if (tenantId === null) throw new Error("A last contact recompute was queued without a tenant");
  await enqueueJob(
    client,
    CORE_TASK_NAMES.PEOPLE_LAST_CONTACT_TRANSCRIPTS_RECOMPUTE,
    {},
    {
      jobKey: peopleLastContactTranscriptsJobKey(tenantId),
      maxAttempts: 3,
      queueName: tenantLane(LAST_CONTACT_LANE),
    },
  );
}

async function listLinkedPersonIds(client: Queryable, sources: LastContactSources, itemId: string): Promise<string[]> {
  const { personB, personA } = definitionsBySide(sources);
  if (personB.length === 0 && personA.length === 0) return [];
  const { rows } = await client.query<{ person_id: string }>(
    `SELECT DISTINCT CASE WHEN ir.item_a = $1 THEN ir.item_b ELSE ir.item_a END AS person_id
     FROM item_relations ir
     WHERE ir.tenant_id = app_tenant_default()
       AND ((ir.relation_definition_id = ANY($2::uuid[]) AND ir.item_a = $1)
         OR (ir.relation_definition_id = ANY($3::uuid[]) AND ir.item_b = $1))
     ORDER BY person_id`,
    [itemId, personB, personA],
  );
  return rows.map((row) => row.person_id);
}

export async function enqueueLinkedPeopleLastContactRecompute(client: PoolClient, itemId: string): Promise<void> {
  const sources = await resolveLastContactSources(client);
  if (!sources) return;
  for (const personId of await listLinkedPersonIds(client, sources, itemId)) {
    await enqueuePersonLastContactRecompute(client, personId);
  }
}

function definitionsBySide(sources: LastContactSources): { personB: string[]; personA: string[] } {
  return {
    personB: sources.relations.filter((r) => r.personSide === "b").map((r) => r.relationDefinitionId),
    personA: sources.relations.filter((r) => r.personSide === "a").map((r) => r.relationDefinitionId),
  };
}

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const TIME_OF_DAY_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface ContactMoment {
  instantMs: number;
  date: string;
}

/**
 * `null` for an unreadable value. A date-only `date` starts at an Event's valid `HH:MM` `timeFrom`, else at the
 * start of the day. A date-time is an instant when it has an offset, otherwise wall-clock time in `zone`.
 */
export function readContactMoment(date: unknown, timeFrom: unknown, zone: string): ContactMoment | null {
  if (typeof date !== "string") return null;
  try {
    if (DATE_ONLY_PATTERN.test(date)) {
      const start =
        typeof timeFrom === "string" && TIME_OF_DAY_PATTERN.test(timeFrom)
          ? wallClockToInstant(date, timeFrom, zone)
          : dayBounds(date, zone).start;
      return { instantMs: start.toMillis(), date };
    }
  } catch (error) {
    // An impossible calendar date (2026-02-30) is unreadable user input, like any other malformed value.
    if (error instanceof ValidationError) return null;
    throw error;
  }
  if (!DATE_TIME_PATTERN.test(date)) return null;
  const parsed = DateTime.fromISO(date, { zone });
  if (!parsed.isValid) return null;
  const instantMs = parsed.toMillis();
  return { instantMs, date: instantToWallClock(new Date(instantMs), zone).date };
}

interface SourceDateRow {
  database_id: string;
  date: string | null;
  time_from: string | null;
}

/**
 * A source in a database a disabled app module owns (the Transcripts database while it is off) is left out. The switch
 * is read in this statement without a lock: a change of the `transcripts` switch queues the recompute of the people a
 * transcript names, which runs after the change committed and reads the switch again, so a value computed from the old
 * switch is replaced. The recompute a write queues skips a trashed person; the one the switch queues writes it too
 * (`handlePeopleLastContactTranscriptsRecomputeTask`).
 */
async function latestContact(
  client: PoolClient,
  sources: LastContactSources,
  personId: string,
  zone: string,
  nowMs: number,
): Promise<ContactMoment | null> {
  const { personB, personA } = definitionsBySide(sources);
  if (personB.length === 0 && personA.length === 0) return null;
  const { rows } = await client.query<SourceDateRow>(
    `SELECT s.database_id, s.properties ->> 'date' AS date, s.properties ->> 'timeFrom' AS time_from
     FROM item_relations ir
     JOIN items s ON s.tenant_id = ir.tenant_id AND s.database_id = ANY($4::uuid[]) AND s.deleted_at IS NULL
       AND s.id = CASE WHEN ir.relation_definition_id = ANY($2::uuid[]) THEN ir.item_a ELSE ir.item_b END
     JOIN databases sd ON sd.tenant_id = s.tenant_id AND sd.id = s.database_id
     WHERE ir.tenant_id = app_tenant_default()
       AND ((ir.relation_definition_id = ANY($2::uuid[]) AND ir.item_b = $1)
         OR (ir.relation_definition_id = ANY($3::uuid[]) AND ir.item_a = $1))
       AND s.properties ->> 'date' IS NOT NULL
       AND NOT ${appModuleClosedSql("sd", "")}`,
    [personId, personB, personA, [...new Set(sources.relations.map((r) => r.sourceDatabaseId))]],
  );
  let latest: ContactMoment | null = null;
  for (const row of rows) {
    const moment = readContactMoment(
      row.date,
      row.database_id === sources.eventsDatabaseId ? row.time_from : null,
      zone,
    );
    if (moment === null || moment.instantMs > nowMs) continue;
    if (latest === null || moment.instantMs > latest.instantMs) latest = moment;
  }
  return latest;
}

async function readTenantZone(client: Queryable): Promise<string> {
  const zone = await getSystemTimezone(client);
  assertValidTimezone(zone);
  return zone;
}

export interface LastContactClockOptions {
  /** Test seam for the clock. */
  now?: Date;
}

export interface RecomputeLastContactOptions extends LastContactClockOptions {
  /**
   * Also writes the value of a trashed person, which the choke point's item update refuses: the one allowed write of
   * a trashed row (`setTrashedItemProperty`, no hooks) for the key this process owns. For the recompute the switch of
   * an app module queues, since a stored value that came from a hidden source is readable in the Trash.
   */
  includeTrashedPerson?: boolean;
}

async function hasSharedCopy(client: PoolClient, personId: string): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1 FROM project_transfer_copies
      WHERE tenant_id = app_tenant_default() AND kind = 'person' AND original_id = $1 LIMIT 1`,
    [personId],
  );
  return rows.length > 0;
}

/**
 * One transaction under the person row lock; writes only when the value changes, and leaves the person's `version` and
 * `updated_at` as they are, since a derived value is no edit. A missing person is a no-op, and so
 * is a trashed one unless `includeTrashedPerson`; a People database without the property is an error.
 */
export async function recomputePersonLastContact(
  pool: Pool,
  personId: string,
  options: RecomputeLastContactOptions = {},
): Promise<void> {
  const nowMs = (options.now ?? new Date()).getTime();
  await withTransaction(pool, async (client) => {
    const sources = await resolveLastContactSources(client);
    if (!sources) return;
    const person = await lockItemById(client, sources.peopleDatabaseId, personId);
    if (!person || (person.deletedAt && !options.includeTrashedPerson)) return;
    if (!(await getPropertyByKey(client, sources.peopleDatabaseId, LAST_CONTACT_PROPERTY_KEY))) {
      throw new Error("The People database has no lastContact property");
    }
    const zone = await readTenantZone(client);
    const latest = await latestContact(client, sources, personId, zone, nowMs);
    const floor = person.computed[LAST_CONTACT_FLOOR_KEY];
    // Only a copy in a space has a floor that counts: in a personal tenant the person is nobody's copy.
    const least = typeof floor === "string" && (await getTenantKind(client)) === "space" ? floor : null;
    const stored = person.properties[LAST_CONTACT_PROPERTY_KEY];
    const current = typeof stored === "string" ? stored : null;
    // A person copied into a shared project may have their latest Event or Transcript there, so their date does not go
    // back. The recompute an app module's switch queues is not held, as it takes away a hidden recording's date.
    const held = !options.includeTrashedPerson && (await hasSharedCopy(client, personId)) ? current : null;
    const derived = [latest?.date, held, least].filter((date) => typeof date === "string").sort();
    const next = derived.at(-1) ?? null;
    if (next === current) return;
    if (person.deletedAt) {
      await setTrashedItemProperty(client, sources.peopleDatabaseId, personId, LAST_CONTACT_PROPERTY_KEY, next, {
        keepVersion: true,
      });
      return;
    }
    await updateItemWithClient(
      client,
      {
        databaseId: sources.peopleDatabaseId,
        itemId: personId,
        propertiesPatch: { [LAST_CONTACT_PROPERTY_KEY]: next },
      },
      { allowedSystemKeys: [LAST_CONTACT_PROPERTY_KEY], systemOwnerProcess: PEOPLE_MODULE_ID, keepVersion: true },
    );
  });
}

const recomputePayloadSchema = z.object({ personId: z.uuid() }).strict();

export async function handlePeopleLastContactRecomputeTask(pool: Pool, payload: unknown): Promise<void> {
  const { personId } = recomputePayloadSchema.parse(payload);
  await recomputePersonLastContact(pool, personId);
}

/** The people a transcript has a relation edge to, through any relation property of the Transcripts database. */
async function listTranscriptPeopleIds(client: Queryable): Promise<string[]> {
  const { rows } = await client.query<{ person_id: string }>(
    `SELECT DISTINCT p.id AS person_id
     FROM properties tp
     JOIN databases td ON td.tenant_id = tp.tenant_id AND td.id = tp.database_id AND td.system
       AND td.owner_module_id = $1
     JOIN relation_definitions rd ON rd.tenant_id = tp.tenant_id AND tp.id IN (rd.property_id_a, rd.property_id_b)
     JOIN item_relations ir ON ir.tenant_id = rd.tenant_id AND ir.relation_definition_id = rd.id
     JOIN items p ON p.tenant_id = ir.tenant_id
       AND p.id = CASE WHEN rd.property_id_a = tp.id THEN ir.item_b ELSE ir.item_a END
     JOIN databases pd ON pd.tenant_id = p.tenant_id AND pd.id = p.database_id AND pd.system
       AND pd.owner_module_id = $2
     WHERE tp.tenant_id = app_tenant_default()
     ORDER BY person_id`,
    [TRANSCRIPTS_MODULE_ID, PEOPLE_MODULE_ID],
  );
  return rows.map((row) => row.person_id);
}

/**
 * The people in the trash that hold a stored `lastContact`. A write's recompute leaves them as they are, so one whose
 * transcript edge is gone (removed or purged while the person was in the trash) can still hold the date of a recording
 * that is now hidden, and no edge leads the job to it.
 */
async function listTrashedPeopleWithLastContactIds(client: Queryable): Promise<string[]> {
  const { rows } = await client.query<{ person_id: string }>(
    `SELECT p.id AS person_id
     FROM items p
     JOIN databases pd ON pd.tenant_id = p.tenant_id AND pd.id = p.database_id AND pd.system
       AND pd.owner_module_id = $1
     WHERE p.tenant_id = app_tenant_default() AND p.deleted_at IS NOT NULL AND p.properties ->> $2 IS NOT NULL
     ORDER BY person_id`,
    [PEOPLE_MODULE_ID, LAST_CONTACT_PROPERTY_KEY],
  );
  return rows.map((row) => row.person_id);
}

async function listPeopleOfTranscriptsRecompute(client: Queryable): Promise<string[]> {
  const personIds = new Set(await listTranscriptPeopleIds(client));
  for (const personId of await listTrashedPeopleWithLastContactIds(client)) personIds.add(personId);
  return [...personIds].sort();
}

const transcriptsRecomputePayloadSchema = z.object({}).strict();

/**
 * Recomputes, one transaction per person, every person a transcript names and every trashed person that holds a value,
 * through the one writer of `lastContact`. Run after the `transcripts` switch changed: the recompute of each person
 * reads the switch then, so the people end up with the value of the last change however many jobs ran. A person whose
 * value does not change is not written. A trashed person is written too (`includeTrashedPerson`), so the Trash does
 * not keep showing the date of a recording the switch hides; the recompute a write queues leaves it alone.
 */
export async function handlePeopleLastContactTranscriptsRecomputeTask(pool: Pool, payload: unknown): Promise<void> {
  transcriptsRecomputePayloadSchema.parse(payload);
  const personIds = await withTransaction(pool, listPeopleOfTranscriptsRecompute);
  for (const personId of personIds) await recomputePersonLastContact(pool, personId, { includeTrashedPerson: true });
}

const SWEEP_BATCH_SIZE = 500;
const SWEEP_WINDOW_MS = 24 * 60 * 60 * 1000;

interface SweepEdgeRow {
  edge_id: string;
  person_id: string;
  database_id: string;
  date: string | null;
  time_from: string | null;
}

function utcDay(ms: number, shiftDays: number): string {
  return DateTime.fromMillis(ms, { zone: "utc" }).plus({ days: shiftDays }).toISODate() as string;
}

/**
 * One committed batch. The text prefilter widens the window by a day on each side because a stored instant's
 * written date can differ from its tenant-zone date; the exact window `(now - 24 h, now]` is checked afterwards.
 */
async function sweepBatch(
  pool: Pool,
  nowMs: number,
  afterEdgeId: string | null,
): Promise<{ lastEdgeId: string | null; count: number }> {
  return withTransaction(pool, async (client) => {
    const sources = await resolveLastContactSources(client);
    if (!sources || sources.relations.length === 0) return { lastEdgeId: null, count: 0 };
    const { personB, personA } = definitionsBySide(sources);
    const zone = await readTenantZone(client);
    const { rows } = await client.query<SweepEdgeRow>(
      `SELECT ir.id AS edge_id, s.database_id, s.properties ->> 'date' AS date,
              s.properties ->> 'timeFrom' AS time_from,
              CASE WHEN ir.relation_definition_id = ANY($1::uuid[]) THEN ir.item_b ELSE ir.item_a END AS person_id
       FROM item_relations ir
       JOIN items s ON s.tenant_id = ir.tenant_id AND s.database_id = ANY($3::uuid[]) AND s.deleted_at IS NULL
         AND s.id = CASE WHEN ir.relation_definition_id = ANY($1::uuid[]) THEN ir.item_a ELSE ir.item_b END
       WHERE ir.tenant_id = app_tenant_default()
         AND (ir.relation_definition_id = ANY($1::uuid[]) OR ir.relation_definition_id = ANY($2::uuid[]))
         AND left(s.properties ->> 'date', 10) BETWEEN $4 AND $5
         AND ($6::uuid IS NULL OR ir.id > $6)
       ORDER BY ir.id LIMIT $7`,
      [
        personB,
        personA,
        [...new Set(sources.relations.map((r) => r.sourceDatabaseId))],
        utcDay(nowMs - SWEEP_WINDOW_MS, -1),
        utcDay(nowMs, 1),
        afterEdgeId,
        SWEEP_BATCH_SIZE,
      ],
    );
    const people = new Set<string>();
    for (const row of rows) {
      const moment = readContactMoment(
        row.date,
        row.database_id === sources.eventsDatabaseId ? row.time_from : null,
        zone,
      );
      if (moment !== null && moment.instantMs > nowMs - SWEEP_WINDOW_MS && moment.instantMs <= nowMs) {
        people.add(row.person_id);
      }
    }
    for (const personId of [...people].sort()) await enqueuePersonLastContactRecompute(client, personId);
    return { lastEdgeId: rows.at(-1)?.edge_id ?? null, count: rows.length };
  });
}

/**
 * Daily, so a future Event that has since passed reaches `lastContact` without another write. One tenant's
 * failure does not skip the others.
 */
export async function handlePeopleLastContactSweep(pool: Pool, options: LastContactClockOptions = {}): Promise<void> {
  const nowMs = (options.now ?? new Date()).getTime();
  await forEachActiveTenant(pool, async () => {
    let after: string | null = null;
    for (;;) {
      const batch = await sweepBatch(pool, nowMs, after);
      if (batch.count < SWEEP_BATCH_SIZE || batch.lastEdgeId === null) return;
      after = batch.lastEdgeId;
    }
  });
}
