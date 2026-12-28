import "../domainWriteHooks.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import { CORE_TASK_NAMES, runOnce, type TaskList } from "@alldots/queue";
import { setAppModules } from "../appModules/appModulesStore.js";
import { createChokePoint, type ChokePoint } from "../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { createRelationWithClient } from "../chokePoint/relationOps.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { withTransaction } from "../db/pool.js";
import {
  enqueueTranscriptPeopleLastContactRecompute,
  peopleLastContactTranscriptsJobKey,
} from "../people/lastContact.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { createActionRegistry } from "../scheduler/actions.js";
import { seedSystem } from "../seed/seedSystem.js";
import { EVENTS_MODULE_ID, PEOPLE_MODULE_ID, TRANSCRIPTS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { createTranscriptRecord } from "../testSupport/transcriptFixtures.js";
import { createTrashItemsRouteHandler } from "../trash/trashRouteHandlers.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "../testSupport/testDb.js";
import { createCoreTaskList } from "../worker.js";

// A person's `lastContact` counts the transcripts they speak in only while the `transcripts` app module is on. The
// switch goes through the production write (`PATCH /api/app-modules`), which queues one recompute job for the tenant in
// its own transaction; the jobs run through the production task handlers, drained with `runOnce`.

const MARCH_3 = "2025-03-03";
const APRIL_4 = "2025-04-04";
const JUNE_15 = "2025-06-15";
const JANUARY_10 = "2025-01-10";

let admin: Pool;
let pool: Pool;
let chokePoint: ChokePoint;
let taskList: TaskList;

interface Catalog {
  peopleId: string;
  eventsId: string;
  transcriptsId: string;
  eventsPeoplePropertyId: string;
  speakersPropertyId: string;
  /** The recording's participants (`Transcripts.people`), which are not the speakers of its segments. */
  participantsPropertyId: string;
}

async function catalog(tenant: string): Promise<Catalog> {
  return runInTenant(tenant, () =>
    withTransaction(pool, async (client) => {
      const databaseId = async (moduleId: string): Promise<string> => {
        const database = await getDatabaseByModuleId(client, moduleId);
        if (!database) throw new Error(`Database '${moduleId}' was not seeded`);
        return database.id;
      };
      const propertyId = async (databaseId: string, key: string): Promise<string> => {
        const property = await getPropertyByKey(client, databaseId, key);
        if (!property) throw new Error(`Property '${key}' was not seeded`);
        return property.id;
      };
      const peopleId = await databaseId(PEOPLE_MODULE_ID);
      const eventsId = await databaseId(EVENTS_MODULE_ID);
      const transcriptsId = await databaseId(TRANSCRIPTS_MODULE_ID);
      return {
        peopleId,
        eventsId,
        transcriptsId,
        eventsPeoplePropertyId: await propertyId(eventsId, "people"),
        speakersPropertyId: await propertyId(transcriptsId, "speakers"),
        participantsPropertyId: await propertyId(transcriptsId, "people"),
      };
    }),
  );
}

async function createPerson(tenant: string, c: Catalog, name: string): Promise<string> {
  return runInTenant(
    tenant,
    async () => (await chokePoint.createItem({ databaseId: c.peopleId, properties: { name } })).id,
  );
}

async function linkEvent(tenant: string, c: Catalog, personId: string, date: string): Promise<void> {
  await runInTenant(tenant, async () => {
    const event = await chokePoint.createItem({ databaseId: c.eventsId, properties: { name: "Meeting", date } });
    await chokePoint.createRelation({
      relationPropertyId: c.eventsPeoplePropertyId,
      callerItemId: event.id,
      targetItemId: personId,
    });
  });
}

/**
 * One transcript recorded on `date`, in which every given person speaks, written as the pipeline writes it, and
 * with the given participants. Returns its id.
 */
async function recordTranscript(
  tenant: string,
  c: Catalog,
  date: string,
  personIds: string[],
  participantIds: string[] = [],
): Promise<string> {
  return runInTenant(tenant, async () => {
    const transcript = await createTranscriptRecord(pool, c.transcriptsId, {
      name: "Call",
      date: `${date}T10:00:00.000Z`,
      segments: personIds.map((_, index) => ({
        speaker: `SPEAKER_0${index}`,
        text: "Hello",
        startsAt: index,
        endsAt: index + 1,
      })),
    });
    await withTransaction(pool, async (client) => {
      for (const [index, personId] of personIds.entries()) {
        await createRelationWithClient(client, {
          relationPropertyId: c.speakersPropertyId,
          callerItemId: transcript.id,
          targetItemId: personId,
          metadata: { speaker: `SPEAKER_0${index}` },
        });
      }
      for (const personId of participantIds) {
        await createRelationWithClient(client, {
          relationPropertyId: c.participantsPropertyId,
          callerItemId: transcript.id,
          targetItemId: personId,
        });
      }
    });
    return transcript.id;
  });
}

async function trashPerson(tenant: string, c: Catalog, personId: string): Promise<void> {
  await runInTenant(tenant, () => chokePoint.softDeleteItem(c.peopleId, personId));
}

async function restorePerson(tenant: string, c: Catalog, personId: string): Promise<void> {
  await runInTenant(tenant, () => chokePoint.restoreItem(c.peopleId, personId));
}

async function lastContactOf(tenant: string, c: Catalog, personId: string): Promise<unknown> {
  const person = await runInTenant(tenant, () => chokePoint.getItem(c.peopleId, personId));
  if (!person) throw new Error("person not found");
  return person.properties.lastContact ?? null;
}

const trashListSchema = z.object({
  items: z.array(z.object({ item: z.object({ id: z.string(), properties: z.record(z.string(), z.unknown()) }) })),
});

/** The stored `lastContact` of a person in the Trash, as `GET /api/trash/items` lists it. */
async function lastContactInTrash(tenant: string, personId: string): Promise<unknown> {
  const result = await runInTenant(tenant, () =>
    createTrashItemsRouteHandler(pool)({
      req: { url: "/api/trash/items" },
      identity: { user: { id: "reader", locale: "en" } },
    }),
  );
  expect(result.status).toBe(200);
  const listed = trashListSchema.parse(JSON.parse(JSON.stringify(result.body))).items;
  const row = listed.find((entry) => entry.item.id === personId);
  if (!row) throw new Error("the person is not listed in the Trash");
  return row.item.properties.lastContact ?? null;
}

interface QueuedJob {
  key: string | null;
  queue_name: string | null;
}

async function queuedJobs(taskIdentifier: string): Promise<QueuedJob[]> {
  const { rows } = await admin.query<QueuedJob>(
    "SELECT key, queue_name FROM graphile_worker.jobs WHERE task_identifier = $1 ORDER BY key",
    [taskIdentifier],
  );
  return rows;
}

function queuedTenantRecomputes(): Promise<QueuedJob[]> {
  return queuedJobs(CORE_TASK_NAMES.PEOPLE_LAST_CONTACT_TRANSCRIPTS_RECOMPUTE);
}

async function discardQueuedJobs(): Promise<void> {
  await admin.query(
    "SELECT graphile_worker.complete_jobs(ARRAY(SELECT id FROM graphile_worker.jobs WHERE locked_at IS NULL))",
  );
}

/** Runs the queued last contact jobs with the production handlers until none is left; nothing else in the queue runs. */
async function runJobs(): Promise<void> {
  const pending = async (): Promise<number> =>
    (await queuedJobs(CORE_TASK_NAMES.PEOPLE_LAST_CONTACT_RECOMPUTE)).length + (await queuedTenantRecomputes()).length;
  for (let pass = 0; pass < 5 && (await pending()) > 0; pass += 1) {
    await runOnce({ pgPool: admin, taskList });
  }
  expect(await pending()).toBe(0);
}

async function switchTranscripts(tenant: string, enabled: boolean): Promise<void> {
  await setAppModulesForTest(pool, tenant, { transcripts: enabled });
}

beforeAll(async () => {
  admin = getTestPool();
  pool = await createRuntimeRolePool(admin, "alldots_data");
  chokePoint = createChokePoint(pool);
  const full = createCoreTaskList(pool, createActionRegistry());
  const recompute = full[CORE_TASK_NAMES.PEOPLE_LAST_CONTACT_RECOMPUTE];
  const tenantRecompute = full[CORE_TASK_NAMES.PEOPLE_LAST_CONTACT_TRANSCRIPTS_RECOMPUTE];
  if (!recompute || !tenantRecompute) throw new Error("createCoreTaskList has no last contact handler");
  taskList = {
    [CORE_TASK_NAMES.PEOPLE_LAST_CONTACT_RECOMPUTE]: recompute,
    [CORE_TASK_NAMES.PEOPLE_LAST_CONTACT_TRANSCRIPTS_RECOMPUTE]: tenantRecompute,
  };
}, 180_000);

let tenantA: string;
let tenantB: string;

beforeEach(async () => {
  await resetDatabase(admin);
  tenantA = await createTestTenant(admin);
  tenantB = await createTestTenant(admin);
  for (const tenant of [tenantA, tenantB]) {
    await runInTenant(tenant, () => seedSystem(pool, createViewTypeRegistry()));
  }
  await discardQueuedJobs();
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await admin?.end();
});

describe("lastContact while the transcripts app module is off", () => {
  // Each person has a transcript on 3 March, and an Event on the date given.
  it.each([
    { name: "a transcript is the only contact", eventDate: null, whileOn: MARCH_3, whileOff: null },
    { name: "an Event after the transcript", eventDate: JUNE_15, whileOn: JUNE_15, whileOff: JUNE_15 },
    { name: "an Event before the transcript", eventDate: JANUARY_10, whileOn: MARCH_3, whileOff: JANUARY_10 },
  ])("$name: the value follows the switch once the job ran", async ({ eventDate, whileOn, whileOff }) => {
    const c = await catalog(tenantA);
    const person = await createPerson(tenantA, c, "Contact");
    if (eventDate !== null) await linkEvent(tenantA, c, person, eventDate);
    await recordTranscript(tenantA, c, MARCH_3, [person]);
    await switchTranscripts(tenantA, true);
    await runJobs();
    expect(await lastContactOf(tenantA, c, person)).toBe(whileOn);

    await switchTranscripts(tenantA, false);
    await runJobs();
    expect(await lastContactOf(tenantA, c, person)).toBe(whileOff);

    await switchTranscripts(tenantA, true);
    await runJobs();
    expect(await lastContactOf(tenantA, c, person)).toBe(whileOn);
  });

  it("ignores a transcript recorded while the app module is off, and counts it once the app module is on", async () => {
    const c = await catalog(tenantA);
    const person = await createPerson(tenantA, c, "Contact");
    await recordTranscript(tenantA, c, MARCH_3, [person]);
    await runJobs();
    expect(await lastContactOf(tenantA, c, person)).toBeNull();

    await switchTranscripts(tenantA, true);
    await runJobs();
    expect(await lastContactOf(tenantA, c, person)).toBe(MARCH_3);
  });

  it("recomputes every speaker and participant of every transcript and no other person", async () => {
    const c = await catalog(tenantA);
    const [alice, bob, carol, dave, erin] = await Promise.all(
      ["Alice", "Bob", "Carol", "Dave", "Erin"].map((name) => createPerson(tenantA, c, name)),
    );
    if (!alice || !bob || !carol || !dave || !erin) throw new Error("people were not created");
    // Dave and Erin each have an Event contact whose recompute is thrown away, so their stored value is stale (empty)
    // until a job visits them. A transcript names Erin only as a participant, and none names Dave.
    await linkEvent(tenantA, c, dave, JUNE_15);
    await linkEvent(tenantA, c, erin, JANUARY_10);
    await discardQueuedJobs();
    await recordTranscript(tenantA, c, MARCH_3, [alice, bob]);
    await recordTranscript(tenantA, c, APRIL_4, [bob, carol], [erin]);
    await switchTranscripts(tenantA, true);
    await runJobs();
    const lastContacts = () => Promise.all([alice, bob, carol, dave, erin].map((id) => lastContactOf(tenantA, c, id)));
    expect(await lastContacts()).toEqual([MARCH_3, APRIL_4, APRIL_4, null, JANUARY_10]);

    await switchTranscripts(tenantA, false);
    await runJobs();
    expect(await lastContacts()).toEqual([null, null, null, null, JANUARY_10]);

    await switchTranscripts(tenantA, true);
    await runJobs();
    expect(await lastContacts()).toEqual([MARCH_3, APRIL_4, APRIL_4, null, JANUARY_10]);
  });

  it("leaves another tenant's people as they were", async () => {
    const cA = await catalog(tenantA);
    const cB = await catalog(tenantB);
    const personA = await createPerson(tenantA, cA, "Contact");
    const personB = await createPerson(tenantB, cB, "Contact");
    await recordTranscript(tenantA, cA, MARCH_3, [personA]);
    await recordTranscript(tenantB, cB, MARCH_3, [personB]);
    await switchTranscripts(tenantA, true);
    await switchTranscripts(tenantB, true);
    await runJobs();

    // Tenant B's value goes stale on purpose: its switch is off, but the job that change queued is thrown away, so
    // only a recompute of B's person could move it from 3 March to empty.
    await switchTranscripts(tenantB, false);
    await discardQueuedJobs();

    await switchTranscripts(tenantA, false);
    expect(await queuedTenantRecomputes()).toEqual([
      { key: peopleLastContactTranscriptsJobKey(tenantA), queue_name: `people-last-contact:${tenantA}` },
    ]);
    await runJobs();
    expect(await lastContactOf(tenantA, cA, personA)).toBeNull();
    expect(await lastContactOf(tenantB, cB, personB)).toBe(MARCH_3);

    // The premise: a recompute of tenant B's people does move its stale value.
    await runInTenant(tenantB, () => withTransaction(pool, enqueueTranscriptPeopleLastContactRecompute));
    await runJobs();
    expect(await lastContactOf(tenantB, cB, personB)).toBeNull();
  });
});

describe("a person in the trash while the transcripts switch changes", () => {
  // The Trash lists a trashed person's stored properties, so the job writes the value of a trashed person too; the
  // restore queues no recompute, so the value the person comes back with is the one the job wrote.
  it.each([
    { name: "the app module goes off", startsOn: true, inTrash: null, afterRestore: null },
    { name: "the app module goes on", startsOn: false, inTrash: MARCH_3, afterRestore: MARCH_3 },
  ])(
    "shows the value of the switch in the Trash and after the restore ($name)",
    async ({ startsOn, inTrash, afterRestore }) => {
      const c = await catalog(tenantA);
      const person = await createPerson(tenantA, c, "Contact");
      if (startsOn) await switchTranscripts(tenantA, true);
      await recordTranscript(tenantA, c, MARCH_3, [person]);
      await runJobs();
      expect(await lastContactOf(tenantA, c, person)).toBe(startsOn ? MARCH_3 : null);

      await trashPerson(tenantA, c, person);
      expect(await lastContactInTrash(tenantA, person)).toBe(startsOn ? MARCH_3 : null);
      await switchTranscripts(tenantA, !startsOn);
      await runJobs();
      expect(await lastContactInTrash(tenantA, person)).toBe(inTrash);

      await restorePerson(tenantA, c, person);
      expect(await lastContactOf(tenantA, c, person)).toBe(afterRestore);
    },
  );

  it("clears the value of a trashed person whose transcript is no longer linked to it", async () => {
    const c = await catalog(tenantA);
    const person = await createPerson(tenantA, c, "Contact");
    await switchTranscripts(tenantA, true);
    const transcript = await recordTranscript(tenantA, c, MARCH_3, [person]);
    await runJobs();
    expect(await lastContactOf(tenantA, c, person)).toBe(MARCH_3);

    // The edge goes while the person is in the trash, where the recompute it queues leaves the person alone, so no
    // edge leads the job to the person any more and the stored date of the recording stays.
    await trashPerson(tenantA, c, person);
    await runInTenant(tenantA, () =>
      chokePoint.deleteRelation({
        relationPropertyId: c.speakersPropertyId,
        callerItemId: transcript,
        targetItemId: person,
      }),
    );
    await runJobs();
    expect(await lastContactInTrash(tenantA, person)).toBe(MARCH_3);

    await switchTranscripts(tenantA, false);
    await runJobs();
    expect(await lastContactInTrash(tenantA, person)).toBeNull();
  });
});

describe("the recompute job of the transcripts switch", () => {
  // The two longer rows end on a value the stored one differs from, so only the tenant job can move it; the two shorter
  // ones are not palindromes, so a job that kept the first change instead of the last would end on the other value.
  it.each([
    { name: "on, off, on from an empty value", startsOn: false, changes: [true, false, true], expected: MARCH_3 },
    { name: "off, on, off from a settled value", startsOn: true, changes: [false, true, false], expected: null },
    { name: "off, on from a settled value", startsOn: true, changes: [false, true], expected: MARCH_3 },
    { name: "on, off from an empty value", startsOn: false, changes: [true, false], expected: null },
  ])(
    "changes made in a row ($name) queue one job and end with the last one",
    async ({ changes, expected, startsOn }) => {
      const c = await catalog(tenantA);
      const person = await createPerson(tenantA, c, "Contact");
      if (startsOn) await switchTranscripts(tenantA, true);
      await recordTranscript(tenantA, c, MARCH_3, [person]);
      // The speaker edge queued a recompute of the person: run it now, so that it cannot supply the final value.
      await runJobs();
      expect(await lastContactOf(tenantA, c, person)).toBe(startsOn ? MARCH_3 : null);

      for (const enabled of changes) await switchTranscripts(tenantA, enabled);
      expect(await queuedTenantRecomputes()).toEqual([
        { key: peopleLastContactTranscriptsJobKey(tenantA), queue_name: `people-last-contact:${tenantA}` },
      ]);
      await runJobs();
      expect(await lastContactOf(tenantA, c, person)).toBe(expected);
    },
  );

  it("queues nothing for a call that changes no value or only another app module", async () => {
    await switchTranscripts(tenantA, false);
    await setAppModulesForTest(pool, tenantA, { books: true, movies: true, recipes: true, finance: true });
    expect(await queuedTenantRecomputes()).toEqual([]);

    await switchTranscripts(tenantA, true);
    await discardQueuedJobs();
    await switchTranscripts(tenantA, true);
    await setAppModulesForTest(pool, tenantA, { books: false, transcripts: true });
    expect(await queuedTenantRecomputes()).toEqual([]);
  });

  it("queues nothing when the transaction of the switch rolls back", async () => {
    const outcome = await runInTenant(tenantA, () =>
      withTransaction(pool, async (client) => {
        await setAppModules(client, { transcripts: true });
        throw new Error("rolled back on purpose");
      }),
    ).then(
      () => null,
      (error: unknown) => error,
    );
    expect(outcome).toBeInstanceOf(Error);
    expect(await queuedTenantRecomputes()).toEqual([]);
    const stored = await runInTenant(tenantA, () =>
      pool.query<{ enabled: boolean }>("SELECT enabled FROM tenant_app_modules WHERE module_key = 'transcripts'"),
    );
    expect(stored.rows).toEqual([{ enabled: false }]);
  });
});
