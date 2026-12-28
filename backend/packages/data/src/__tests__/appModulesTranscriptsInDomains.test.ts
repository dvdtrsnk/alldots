import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { runInTenant } from "@alldots/shared";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { PERSON_READER } from "../agentGrants/agentDatabaseAccess.js";
import { createUser } from "../auth/usersStore.js";
import { createMaterializeEventOccurrenceRouteHandler } from "../calendar/eventOccurrenceRouteHandlers.js";
import { readCalendarTimeline } from "../calendar/timelineRead.js";
import type {
  CalendarEventOccurrence,
  CalendarTimelineEntry,
  CalendarTimelineItem,
} from "../calendar/timelineSources.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { listRelatedWithClient } from "../chokePoint/relatedOps.js";
import { createRelationWithClient } from "../chokePoint/relationOps.js";
import { withTransaction } from "../db/pool.js";
import { createJournalPeriodReadRouteHandler } from "../journal/journalRouteHandlers.js";
import { createCollectionMetadataResolver, type CollectionMetadataResolver } from "../manifest/collectionMetadata.js";
import { loadFullModuleRegistry } from "../manifest/fullModuleRegistry.js";
import { seedSystem } from "../seed/seedSystem.js";
import { TRANSCRIPTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { pinServerDay } from "../testSupport/pinServerDay.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "../testSupport/testDb.js";
import { createTranscriptRecord } from "../testSupport/transcriptFixtures.js";

// A transcript also shows inside other databases' reads: the calendar timeline and the occurrences of a recurring Event
// carry the transcript of an Event and its status, the Journal day lists the same, and the related collections of a
// Project, a Person, a Company and an Event list the Transcripts. While the `transcripts` app module is off none of
// them shows one. Each case reads the same world with the app module on, off and on again through the production
// switch, so what is hidden is told again once it is on and nothing was changed to hide it.

pinServerDay("2026-09-01");

const SEEDING_TIMEOUT_MS = 180_000;
const DAY = "2026-10-16";
const SERIES_FIRST_DAY = "2026-10-12";
const OCCURRENCE_DAY = "2026-10-14";
const WEEKDAYS = { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri"] };

const journalDaySchema = z.object({
  events: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      transcript: z.object({ id: z.string(), status: z.string().nullable() }).strict().nullable(),
    }),
  ),
});

let admin: Pool;
let runtime: Pool;
let tenant: string;
let userId: string;
let cp: ChokePoint;
let resolver: CollectionMetadataResolver;

interface World {
  transcriptsDatabaseId: string;
  project: string;
  person: string;
  company: string;
  /** On `DAY`, with the Project and the Person, and the first live transcript linked to it. */
  event: string;
  transcript: string;
  /** A weekday series, its occurrence of `OCCURRENCE_DAY` is an item, and a transcript is linked to that item. */
  series: string;
  occurrence: string;
  occurrenceTranscript: string;
}

let world: World;

function inTenant<T>(fn: () => Promise<T>): Promise<T> {
  return runInTenant(tenant, fn);
}

function modules(transcripts: boolean): Promise<void> {
  return setAppModulesForTest(runtime, tenant, { transcripts });
}

async function databaseId(moduleId: string): Promise<string> {
  const database = await inTenant(() => withTransaction(runtime, (client) => getDatabaseByModuleId(client, moduleId)));
  if (!database) throw new Error(`The ${moduleId} database was not seeded`);
  return database.id;
}

async function link(moduleId: string, key: string, callerItemId: string, targetItemId: string): Promise<void> {
  const property = await inTenant(async () => cp.getPropertyByKey(await databaseId(moduleId), key));
  if (!property) throw new Error(`${moduleId} has no ${key} property`);
  await inTenant(() =>
    withTransaction(runtime, (client) =>
      createRelationWithClient(client, { relationPropertyId: property.id, callerItemId, targetItemId }),
    ),
  );
}

/** The read as the app module is on, off and on again. */
async function acrossTheSwitch<T>(read: () => Promise<T>): Promise<{ opened: T; closed: T; reopened: T }> {
  await modules(true);
  const opened = await read();
  await modules(false);
  const closed = await read();
  await modules(true);
  const reopened = await read();
  return { opened, closed, reopened };
}

function timelineEntries(from: string, to: string): Promise<CalendarTimelineEntry[]> {
  return inTenant(() =>
    withTransaction(runtime, async (client) => (await readCalendarTimeline(client, { from, to, shape: "full" })).items),
  );
}

function eventEntry(entries: CalendarTimelineEntry[], id: string): CalendarTimelineItem | CalendarEventOccurrence {
  const entry = entries.find((candidate) => candidate.kind === "event" && candidate.id === id);
  if (entry?.kind !== "event") throw new Error(`The timeline has no Event ${id}`);
  return entry;
}

async function journalEvents(day: string): Promise<z.infer<typeof journalDaySchema>["events"]> {
  const answer = await inTenant(() =>
    createJournalPeriodReadRouteHandler(runtime)({ params: { type: "day", period: day } }),
  );
  expect(answer.status).toBe(200);
  return journalDaySchema.parse(answer.body).events;
}

/** The collections related to the item, as the signed-in person reads them. */
async function relatedKeysAndCounts(itemId: string): Promise<[string | null, number][]> {
  const rows = await inTenant(() => cp.listRelatedCollections(itemId, resolver, PERSON_READER));
  if (rows === null) throw new Error(`Item ${itemId} is not found`);
  return rows.map((row) => [row.databaseKey, row.count]);
}

/** The first parameter of every statement a related read sends: the database or the id it asks about. */
async function firstParametersOfRelatedRead(itemId: string): Promise<unknown[]> {
  const firstParameters: unknown[] = [];
  await inTenant(() =>
    withTransaction(runtime, async (client) => {
      const watched = new Proxy(client, {
        get(target, key) {
          const value: unknown = Reflect.get(target, key, target);
          if (typeof value !== "function") return value;
          if (key !== "query") return value.bind(target);
          return (...args: unknown[]) => {
            if (Array.isArray(args[1])) firstParameters.push(args[1][0]);
            return Reflect.apply(value, target, args);
          };
        },
      });
      await listRelatedWithClient(watched, itemId, resolver, PERSON_READER);
    }),
  );
  return firstParameters;
}

async function buildWorld(): Promise<World> {
  await modules(true);
  const transcriptsDatabaseId = await databaseId(TRANSCRIPTS_MODULE_ID);
  const create = async (moduleId: string, properties: Record<string, unknown>) =>
    (
      await inTenant(async () =>
        cp.createItem({ databaseId: await databaseId(moduleId), properties }, userId, userId, { writerKind: "user" }),
      )
    ).id;
  const company = await create("companies", { name: "Acme" });
  const project = await create("projects", { name: "Pricing project" });
  await link("projects", "company", project, company);
  const person = await create("people", { name: "Petr Other" });
  const event = await create("events", { name: "Pricing review", date: DAY, timeFrom: "10:00", timeTo: "11:00" });
  await link("events", "project", event, project);
  await link("events", "people", event, person);

  const transcript = (
    await inTenant(() =>
      createTranscriptRecord(runtime, transcriptsDatabaseId, { name: "Pricing recording", status: "done" }),
    )
  ).id;
  await link("events", "transcript", event, transcript);

  const series = await create("events", {
    name: "Weekly sync",
    date: SERIES_FIRST_DAY,
    timeFrom: "09:00",
    timeTo: "09:30",
    recurrence: WEEKDAYS,
  });
  const materialized = await inTenant(() =>
    createMaterializeEventOccurrenceRouteHandler(runtime)({
      params: { seriesId: series, date: OCCURRENCE_DAY },
      identity: { user: { id: userId } },
    }),
  );
  const occurrenceTranscript = (
    await inTenant(() =>
      createTranscriptRecord(runtime, transcriptsDatabaseId, { name: "Sync recording", status: "processing" }),
    )
  ).id;
  await link("events", "transcript", materialized.item.id, occurrenceTranscript);

  return {
    transcriptsDatabaseId,
    project,
    person,
    company,
    event,
    transcript,
    series,
    occurrence: materialized.item.id,
    occurrenceTranscript,
  };
}

beforeAll(async () => {
  admin = getTestPool();
  runtime = await createRuntimeRolePool(admin, "alldots_data");
  cp = createChokePoint(runtime);
  resolver = await createCollectionMetadataResolver(await loadFullModuleRegistry());
  await resetDatabase(admin);
  tenant = await createTestTenant(admin);
  userId = (
    await createUser(admin, {
      tenantId: tenant,
      email: `${randomUUID()}@example.test`,
      passwordHash: "unused",
      locale: "en",
    })
  ).id;
  await inTenant(() => seedSystem(runtime));
  world = await buildWorld();
}, SEEDING_TIMEOUT_MS);

afterAll(async () => {
  await runtime?.end();
  await admin?.end();
});

describe("the transcripts of an Event while the transcripts app module is off", () => {
  it("leaves the transcript, its id and its status off an Event of the calendar timeline, and shows them once it is on", async () => {
    const { opened, closed, reopened } = await acrossTheSwitch(() => timelineEntries(DAY, DAY));

    const shown = eventEntry(opened, world.event);
    expect(shown.transcript).toEqual({ id: world.transcript, status: "done" });
    // The Event is shown as it was, with its Project and its Person, and no transcript.
    expect(shown.project?.id).toBe(world.project);
    expect(eventEntry(closed, world.event)).toEqual({ ...shown, transcript: null });
    expect(closed.map((entry) => entry.id)).toEqual(opened.map((entry) => entry.id));
    expect(JSON.stringify(closed)).not.toContain(world.transcript);
    expect(reopened).toEqual(opened);
  });

  it("leaves the transcript off the real occurrence of a recurring Event, and shows it once the app module is on", async () => {
    const { opened, closed, reopened } = await acrossTheSwitch(() => timelineEntries(SERIES_FIRST_DAY, "2026-10-16"));

    const shown = eventEntry(opened, world.occurrence);
    expect(shown).toMatchObject({ seriesId: world.series, overridden: true });
    expect(shown.transcript).toEqual({ id: world.occurrenceTranscript, status: "processing" });
    expect(eventEntry(closed, world.occurrence)).toEqual({ ...shown, transcript: null });
    // The other occurrences of the series are virtual and never had one.
    const occurrencesOf = (entries: CalendarTimelineEntry[]) =>
      entries.filter((entry) => entry.kind === "event" && "seriesId" in entry);
    expect(occurrencesOf(opened)).toHaveLength(5);
    expect(occurrencesOf(closed).map((entry) => entry.id)).toEqual(occurrencesOf(opened).map((entry) => entry.id));
    expect(JSON.stringify(closed)).not.toContain(world.occurrenceTranscript);
    expect(reopened).toEqual(opened);
  });

  it("lists no transcript on the Events of a Journal day, and lists it once the app module is on", async () => {
    const { opened, closed, reopened } = await acrossTheSwitch(() => journalEvents(DAY));

    const shown = opened.find((event) => event.id === world.event);
    expect(shown?.transcript).toEqual({ id: world.transcript, status: "done" });
    expect(closed).toEqual(opened.map((event) => ({ ...event, transcript: null })));
    expect(JSON.stringify(closed)).not.toContain(world.transcript);
    expect(reopened).toEqual(opened);
  });
});

describe("the related collections while the transcripts app module is off", () => {
  const VIEWED: { name: string; itemId: (world: World) => string }[] = [
    { name: "a Project", itemId: (w) => w.project },
    { name: "a Person", itemId: (w) => w.person },
    { name: "a Company", itemId: (w) => w.company },
    { name: "an Event", itemId: (w) => w.event },
  ];

  it.each(VIEWED)(
    "lists no Transcripts collection of $name, and lists it once the app module is on",
    async ({ itemId }) => {
      const { opened, closed, reopened } = await acrossTheSwitch(() => relatedKeysAndCounts(itemId(world)));

      expect(opened.map(([key]) => key)).toContain(TRANSCRIPTS_MODULE_ID);
      expect(closed).toEqual(opened.filter(([key]) => key !== TRANSCRIPTS_MODULE_ID));
      expect(reopened).toEqual(opened);
    },
  );

  it("sends no statement about the Transcripts for a Project while the app module is off, and sends them once it is on", async () => {
    const asksAboutTranscripts = (firstParameters: unknown[]) => firstParameters.includes(world.transcriptsDatabaseId);
    const { opened, closed, reopened } = await acrossTheSwitch(() => firstParametersOfRelatedRead(world.project));

    expect(asksAboutTranscripts(opened)).toBe(true);
    expect(asksAboutTranscripts(closed)).toBe(false);
    expect(asksAboutTranscripts(reopened)).toBe(true);
  });
});
