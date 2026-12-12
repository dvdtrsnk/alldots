import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Pool, PoolClient } from "pg";
import { runInTenant } from "@alldots/shared";
import type { AppModuleKey } from "../appModules/appModuleCatalog.js";
import { createUser } from "../auth/usersStore.js";
import { createBlob } from "../blobs/blobsStore.js";
import * as databasesStore from "../chokePoint/databasesStore.js";
import { createItemWithClient, updateItemWithClient } from "../chokePoint/itemWrites.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { createRelationWithClient } from "../chokePoint/relationOps.js";
import * as propertiesStore from "../chokePoint/propertiesStore.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../db/pool.js";
import { audioKindForDuration } from "../inbox/inboxAttachmentMetadata.js";
import { listInboxAttachments, recordInboxAttachmentMetadata } from "../inbox/inboxAttachmentsStore.js";
import { countOpenInboxCards, listInboxCards } from "../inbox/inboxCardsStore.js";
import {
  createConfirmProposalRouteHandler,
  createInboxCardsCountRouteHandler,
  createInboxCardsRouteHandler,
} from "../inbox/inboxRouteHandlers.js";
import { createInboxItemWithClient } from "../inbox/inboxStore.js";
import {
  createAlldotsTickAction,
  type AlldotsTickActionConfig,
  type ComputeAlldotsProposalFn,
} from "../inbox/inboxTickAction.js";
import { createInboxTypeWithClient } from "../inbox/inboxTypesStore.js";
import { createJournalPeriodReadRouteHandler } from "../journal/journalRouteHandlers.js";
import { recomputeJournalInboxDay } from "../inbox/journalInboxCompute.js";
import { ensureItemAutomation } from "../library/itemAutomationStore.js";
import { getOverviewSummary } from "../overview/overviewSummary.js";
import { seedSystem } from "../seed/seedSystem.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "../testSupport/testDb.js";
import { createTranscriptRecord } from "../testSupport/transcriptFixtures.js";
import { matchTranscriptToEvent } from "../transcription/transcriptEventMatch.js";
import { proposeSpeakerMappings } from "../transcription/transcriptSpeakerSuggestion.js";
import {
  createFilesTranscriptionTriggerAction,
  createTranscriptionRequeueSweepAction,
} from "../transcription/transcriptionActions.js";
import {
  transcriptionCreateJobKey,
  transcriptionJobKey,
  transcriptionSourceLink,
  TRANSCRIPTION_OWNER_PROCESS,
} from "../transcription/transcriptionJob.js";
import type { ItemRow } from "../types.js";

// While `transcripts` is off the Inbox produces no recording card, the recording, Event and speaker cards are left out
// of the cards, their count (the Inbox badge of the clients) and the Overview and refuse to be confirmed, and the Files
// transcription trigger and the requeue sweep enqueue nothing. Work already queued stays queued, and everything resumes
// with the switch. Every switch goes through the production route, in tenants of their own on the runtime role; a new
// tenant starts with every app module off.

const SEEDING_HOOK_TIMEOUT_MS = 90_000;
const RECORDED_AT = "2026-11-03T13:32:00.000Z";
const INBOX_ITEM_DAY = "2026-11-05";
const RECORDING_SECONDS = 1380;
const VOICE_NOTE_SECONDS = 20;
const ALL_OFF: Record<AppModuleKey, boolean> = { books: false, movies: false, recipes: false, transcripts: false };
const APP_MODULE_DISABLED = { status: 403, code: "app_module_disabled" };

interface TenantFixture {
  tenantId: string;
  userId: string;
  config: AlldotsTickActionConfig;
}

let adminPool: Pool;
let dataPool: Pool;
let tenant: TenantFixture;
let otherTenant: TenantFixture;

async function seedTenant(): Promise<TenantFixture> {
  const tenantId = await createTestTenant(adminPool);
  // The tick writes its texts in the language of the tenant's user.
  const user = await createUser(adminPool, {
    tenantId,
    email: `${randomUUID()}@example.test`,
    passwordHash: "unused",
    locale: "en",
  });
  await runInTenant(tenantId, () => seedSystem(dataPool, createViewTypeRegistry()));
  return runInTenant(tenantId, () =>
    withTransaction(dataPool, async (client) => {
      const id = async (moduleId: string) => {
        const database = await databasesStore.getDatabaseByModuleId(client, moduleId);
        if (!database) throw new Error(`Database '${moduleId}' was not seeded`);
        return database.id;
      };
      return {
        tenantId,
        userId: user.id,
        config: {
          inboxDatabaseId: await id("inbox"),
          inboxItemTypesDatabaseId: await id("inboxItemTypes"),
          processingProposalsDatabaseId: await id("processingProposals"),
        },
      };
    }),
  );
}

function inTenant<T>(t: TenantFixture, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return runInTenant(t.tenantId, () => withTransaction(dataPool, fn));
}

const setModules = (t: TenantFixture, patch: Partial<Record<AppModuleKey, boolean>>) =>
  setAppModulesForTest(dataPool, t.tenantId, patch);

const databaseIdOf = (t: TenantFixture, moduleId: string) =>
  inTenant(t, async (client) => {
    const database = await databasesStore.getDatabaseByModuleId(client, moduleId);
    if (!database) throw new Error(`Database '${moduleId}' was not seeded`);
    return database.id;
  });

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
  tenant = await seedTenant();
  otherTenant = await seedTenant();
}, SEEDING_HOOK_TIMEOUT_MS);

beforeEach(async () => {
  await setModules(tenant, ALL_OFF);
  await setModules(otherTenant, ALL_OFF);
});

afterAll(async () => {
  await dataPool?.end();
  await adminPool?.end();
});

const cardsOf = (t: TenantFixture) =>
  inTenant(t, (client) => itemsStore.getAllItemsInDatabase(client, t.config.processingProposalsDatabaseId));

/** The cards `write` adds to the tenant. */
async function newCards(t: TenantFixture, write: () => Promise<unknown>): Promise<ItemRow[]> {
  const before = new Set((await cardsOf(t)).map((card) => card.id));
  await write();
  return (await cardsOf(t)).filter((card) => !before.has(card.id));
}

const readCard = (t: TenantFixture, cardId: string) =>
  inTenant(t, async (client) => {
    const card = await itemsStore.getItemById(client, t.config.processingProposalsDatabaseId, cardId);
    if (!card) throw new Error(`Card ${cardId} is missing`);
    return card;
  });

const modelIsNeverCalled = vi.fn<ComputeAlldotsProposalFn>(() => {
  throw new Error("The model must not be called for a recording card");
});

/** Runs the tick for `itemId` and returns the cards it wrote. */
function tickWrote(t: TenantFixture, itemId: string, compute: ComputeAlldotsProposalFn = modelIsNeverCalled) {
  return newCards(t, () =>
    runInTenant(t.tenantId, () =>
      createAlldotsTickAction(dataPool, compute)(t.config, {
        heartbeatId: "hb",
        projectItemId: randomUUID(),
        itemId,
      }),
    ),
  );
}

async function onlyCard(cards: ItemRow[]): Promise<ItemRow> {
  const [card, ...rest] = cards;
  if (!card || rest.length > 0) throw new Error(`Expected one card, found ${cards.length}`);
  return card;
}

/** An Inbox item holding one audio attachment whose metadata the metadata job has written. */
async function audioItem(
  t: TenantFixture,
  options: { seconds: number; text?: string; type?: string },
): Promise<string> {
  return inTenant(t, async (client) => {
    const blob = await createBlob(client, {
      mimeType: "audio/mp4",
      byteSize: 4096,
      storageKey: `blobs/${randomUUID()}`,
    });
    const item = await createInboxItemWithClient(client, {
      inboxDatabaseId: t.config.inboxDatabaseId,
      date: INBOX_ITEM_DAY,
      time: "09:00",
      ...(options.text === undefined ? {} : { text: options.text }),
      ...(options.type === undefined ? {} : { type: options.type }),
      attachments: [{ blobId: blob.id, source: "share" }],
    });
    const [attachment] = await listInboxAttachments(client, [item.id]);
    if (!attachment) throw new Error("The attachment was not stored");
    await recordInboxAttachmentMetadata(client, {
      attachmentId: attachment.attachmentId,
      metadata: {
        pages: null,
        durationSeconds: options.seconds,
        audioKind: audioKindForDuration(options.seconds),
        recordedAt: RECORDED_AT,
      },
      thumbnail: null,
      reduced: null,
    });
    return item.id;
  });
}

const recordingItem = (t: TenantFixture, text?: string) =>
  audioItem(t, { seconds: RECORDING_SECONDS, ...(text === undefined ? {} : { text }) });

async function tasksType(t: TenantFixture): Promise<string> {
  const type = await inTenant(t, (client) =>
    createInboxTypeWithClient(client, {
      inboxItemTypesDatabaseId: t.config.inboxItemTypesDatabaseId,
      name: "Errand",
      emoji: "📌",
      status: "active",
      processingMethod: "database",
      targetDatabase: "tasks",
    }),
  );
  return type.id;
}

const taskProposal: ComputeAlldotsProposalFn = () => Promise.resolve({ properties: { name: "Buy milk" } });

/** A pending proposal into Tasks, the card of a type the app module does not own. */
async function taskCard(t: TenantFixture): Promise<string> {
  const type = await tasksType(t);
  const itemId = await inTenant(t, async (client) => {
    const item = await createInboxItemWithClient(client, {
      inboxDatabaseId: t.config.inboxDatabaseId,
      date: "2026-11-15",
      time: "12:30",
      text: "Buy milk",
      type,
    });
    return item.id;
  });
  return (await onlyCard(await tickWrote(t, itemId, taskProposal))).id;
}

const entrySchema = z.object({
  id: z.string(),
  status: z.string().nullable(),
  text: z.string().nullable(),
  proposalSummary: z.object({ entityKind: z.string().nullable() }).nullable(),
});

const identityOf = (t: TenantFixture) => ({ user: { id: t.userId, locale: "en" } });

/** What every surface of the Inbox answers for the tenant: the cards, their `total`, the count and the Overview. */
async function surfaces(t: TenantFixture) {
  const cards = await runInTenant(t.tenantId, () =>
    createInboxCardsRouteHandler(dataPool)({ identity: identityOf(t) }),
  );
  const count = await runInTenant(t.tenantId, () =>
    createInboxCardsCountRouteHandler(dataPool)({ identity: identityOf(t) }),
  );
  const body = z.object({ cards: z.array(z.object({ cardId: z.string() })), total: z.number() }).parse(cards.body);
  const overview = await runInTenant(t.tenantId, () => getOverviewSummary(dataPool, { ownerUserId: t.userId }));
  const store = await inTenant(t, async (client) => ({
    list: await listInboxCards(client, { ownerUserId: t.userId, locale: "en" }),
    count: await countOpenInboxCards(client, { ownerUserId: t.userId }),
  }));
  expect(count.body).toEqual({ total: body.total });
  expect(overview.inboxPending).toBe(body.total);
  expect(store.count).toBe(body.total);
  expect(store.list.total).toBe(body.total);
  expect(store.list.cards.map((card) => card.cardId)).toEqual(body.cards.map((card) => card.cardId));
  return { ids: body.cards.map((card) => card.cardId).sort(), total: body.total };
}

const confirmRoute = (t: TenantFixture, id: string) =>
  runInTenant(t.tenantId, () =>
    createConfirmProposalRouteHandler(dataPool)({ params: { id }, body: {}, identity: identityOf(t) }),
  );

/** The keys of the transcription jobs, whichever tenant queued them; the key names the Files item. */
async function queuedJobKeys(fileItemId: string): Promise<string[]> {
  const { rows } = await adminPool.query<{ key: string }>(
    "SELECT key FROM graphile_worker.jobs WHERE key = ANY($1::text[]) ORDER BY key",
    [[transcriptionCreateJobKey(fileItemId), transcriptionJobKey(fileItemId)]],
  );
  return rows.map((row) => row.key);
}

async function transcriptionJobCount(): Promise<number> {
  const { rows } = await adminPool.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM graphile_worker.jobs WHERE key LIKE 'transcription-%'",
  );
  return rows[0]?.count ?? 0;
}

const bothJobKeys = (fileItemId: string) => [transcriptionCreateJobKey(fileItemId), transcriptionJobKey(fileItemId)];

describe("the recording card the Inbox produces", () => {
  it("is not produced while transcripts is off, and the first tick once it is on proposes it", async () => {
    const itemId = await recordingItem(tenant, "Standup with the team");

    expect(await tickWrote(tenant, itemId)).toEqual([]);

    await setModules(tenant, { transcripts: true });
    const card = await onlyCard(await tickWrote(tenant, itemId));

    expect(card.properties).toMatchObject({
      kind: "inbox",
      status: "proposed",
      proposal: { entityKind: "transcription", properties: { name: "Standup with the team" } },
    });
    expect(modelIsNeverCalled).not.toHaveBeenCalled();
  });

  it("follows the switch of the tenant it is produced for, not another tenant's", async () => {
    const itemId = await recordingItem(tenant);
    const otherItemId = await recordingItem(otherTenant);
    await setModules(otherTenant, { transcripts: true });

    expect(await tickWrote(tenant, itemId)).toEqual([]);
    expect((await tickWrote(otherTenant, otherItemId)).map((card) => card.properties.status)).toEqual(["proposed"]);
  });

  it("leaves a card that exists as it is while transcripts is off, and revises it on the first tick once it is on", async () => {
    await setModules(tenant, { transcripts: true });
    const itemId = await recordingItem(tenant, "Standup");
    const card = await onlyCard(await tickWrote(tenant, itemId));
    await inTenant(tenant, (client) =>
      updateItemWithClient(client, {
        databaseId: tenant.config.inboxDatabaseId,
        itemId,
        propertiesPatch: { text: "Retrospective" },
      }),
    );
    await setModules(tenant, { transcripts: false });
    const stored = await readCard(tenant, card.id);

    expect(await tickWrote(tenant, itemId)).toEqual([]);
    expect(await readCard(tenant, card.id)).toEqual(stored);

    await setModules(tenant, { transcripts: true });
    await tickWrote(tenant, itemId);

    expect((await readCard(tenant, card.id)).properties).toMatchObject({
      proposal: { entityKind: "transcription", properties: { name: "Retrospective" } },
    });
  });

  it("still computes a short voice note while transcripts is off", async () => {
    const type = await tasksType(tenant);
    const itemId = await audioItem(tenant, { seconds: VOICE_NOTE_SECONDS, text: "Buy milk", type });
    const compute = vi.fn<ComputeAlldotsProposalFn>(taskProposal);

    const card = await onlyCard(await tickWrote(tenant, itemId, compute));

    expect(compute).toHaveBeenCalledOnce();
    expect(card.properties).toMatchObject({ status: "proposed", proposal: { properties: { name: "Buy milk" } } });
  });
});

/** The cards the transcription pipeline and the Inbox leave for a transcript or a recording. */
interface TranscriptCards {
  recording: string;
  event: string;
  speaker: string;
  clarification: string;
}

/** A recording start on a day of its own, so the match never finds the Event an earlier card of the tenant created. */
let recordingDay = 0;
const nextRecordingStart = () => new Date(Date.UTC(2024, 2, 1 + recordingDay++, 12)).toISOString();

const SEGMENTS = [
  { speaker: "SPEAKER_00", text: "Thanks for joining, Bob.", startsAt: 0, endsAt: 1 },
  { speaker: "SPEAKER_01", text: "Happy to, Alice.", startsAt: 1, endsAt: 2 },
];

/**
 * One card of each kind, made as the pipeline and the tick make them, while transcripts is on: a recording card, the
 * create-Event card of a transcript, a speaker mapping that proposes a person and a speaker card that waits for a
 * clarification. A transcript with a linked Event and a participant is what gives a speaker a candidate.
 */
async function transcriptionCards(t: TenantFixture): Promise<TranscriptCards> {
  await setModules(t, { transcripts: true });
  const recording = await onlyCard(await tickWrote(t, await recordingItem(t)));
  const transcriptsId = await databaseIdOf(t, "transcripts");
  const eventsId = await databaseIdOf(t, "events");
  const peopleId = await databaseIdOf(t, "people");
  const eventTranscript = await runInTenant(t.tenantId, () =>
    createTranscriptRecord(dataPool, transcriptsId, { name: "Weekly sync", date: nextRecordingStart() }),
  );
  const [event] = await newCards(t, () =>
    inTenant(t, (client) =>
      matchTranscriptToEvent(client, { transcriptId: eventTranscript.id, durationSeconds: 3600 }),
    ),
  );
  const speakerTranscript = await runInTenant(t.tenantId, () =>
    createTranscriptRecord(dataPool, transcriptsId, { name: "One to one", segments: SEGMENTS }),
  );
  const speakerCards = await newCards(t, () =>
    inTenant(t, async (client) => {
      const meeting = await createItemWithClient(client, {
        databaseId: eventsId,
        properties: { name: "One to one", date: "2026-10-16" },
      });
      const alice = await createItemWithClient(client, { databaseId: peopleId, properties: { name: "Alice" } });
      const link = async (databaseId: string, key: string, callerItemId: string, targetItemId: string) => {
        const property = await propertiesStore.getPropertyByKey(client, databaseId, key);
        if (!property) throw new Error(`Property '${key}' was not seeded`);
        await createRelationWithClient(client, { relationPropertyId: property.id, callerItemId, targetItemId });
      };
      await link(eventsId, "people", meeting.id, alice.id);
      await link(transcriptsId, "event", speakerTranscript.id, meeting.id);
      // Two unmapped speakers: the first is proposed Alice, the second has no candidate left and waits.
      await proposeSpeakerMappings(client, {
        transcriptId: speakerTranscript.id,
        suggestions: [{ speaker: "SPEAKER_00", personId: alice.id, reason: "Greeted by name" }],
      });
    }),
  );
  const speaker = speakerCards.find((card) => card.properties.status === "proposed");
  const clarification = speakerCards.find((card) => card.properties.status === "needsClarification");
  if (!event || !speaker || !clarification) throw new Error("The transcript cards were not written");
  return { recording: recording.id, event: event.id, speaker: speaker.id, clarification: clarification.id };
}

describe("recording, Event and speaker cards in the Inbox", () => {
  it("leaves them out of the cards, their count and the Overview while transcripts is off, and lists and counts them unchanged once on", async () => {
    const offBefore = await surfaces(tenant);
    const cards = await transcriptionCards(tenant);
    const control = await taskCard(tenant);
    const hiddenIds = Object.values(cards);
    const stored = await Promise.all(hiddenIds.map((id) => readCard(tenant, id)));
    const on = await surfaces(tenant);
    expect(on.ids).toEqual(expect.arrayContaining([...hiddenIds, control]));

    await setModules(tenant, { transcripts: false });
    const off = await surfaces(tenant);

    // Only the card into Tasks is new while off. Every card that left the list was open and counted (proposed or
    // waiting for a clarification), so the count dropped by as many; earlier tests left recording cards of their own.
    expect(off.ids).toEqual([...offBefore.ids, control].sort());
    expect(off.total).toBe(offBefore.total + 1);
    expect(on.ids.length - off.ids.length).toBeGreaterThanOrEqual(hiddenIds.length);
    expect(on.total - off.total).toBe(on.ids.length - off.ids.length);
    expect(await Promise.all(hiddenIds.map((id) => readCard(tenant, id)))).toEqual(stored);

    await setModules(tenant, { transcripts: true });

    expect(await surfaces(tenant)).toEqual(on);
    expect(await Promise.all(hiddenIds.map((id) => readCard(tenant, id)))).toEqual(stored);
  });

  it("follows the switch of the tenant it reads, not another tenant's", async () => {
    const cards = await transcriptionCards(tenant);
    const otherCards = await transcriptionCards(otherTenant);
    await setModules(tenant, { transcripts: false });

    const { ids } = await surfaces(tenant);
    expect(ids.filter((id) => Object.values(cards).includes(id))).toEqual([]);
    expect((await surfaces(otherTenant)).ids).toEqual(expect.arrayContaining(Object.values(otherCards)));
  });

  it.each([
    { kind: "recording", pick: (cards: TranscriptCards) => cards.recording, confirmsOnceOn: true },
    { kind: "transcript Event", pick: (cards: TranscriptCards) => cards.event, confirmsOnceOn: true },
    { kind: "speaker", pick: (cards: TranscriptCards) => cards.speaker, confirmsOnceOn: true },
    { kind: "speaker clarification", pick: (cards: TranscriptCards) => cards.clarification, confirmsOnceOn: false },
  ])(
    "refuses to confirm a $kind card with 403 app_module_disabled and writes nothing while transcripts is off",
    async ({ pick, confirmsOnceOn }) => {
      const id = pick(await transcriptionCards(tenant));
      await setModules(tenant, { transcripts: false });
      const card = await readCard(tenant, id);
      const filesId = await databaseIdOf(tenant, "files");
      const eventsId = await databaseIdOf(tenant, "events");
      const peopleId = await databaseIdOf(tenant, "people");
      const written = async () => [
        ...(await inTenant(tenant, async (client) => [
          (await itemsStore.getAllItemsInDatabase(client, filesId)).length,
          (await itemsStore.getAllItemsInDatabase(client, eventsId)).length,
          (await itemsStore.getAllItemsInDatabase(client, peopleId)).length,
        ])),
        await transcriptionJobCount(),
      ];
      const before = await written();

      await expect(confirmRoute(tenant, id)).rejects.toMatchObject(APP_MODULE_DISABLED);

      expect(await readCard(tenant, id)).toEqual(card);
      expect(await written()).toEqual(before);

      await setModules(tenant, { transcripts: true });
      if (!confirmsOnceOn) return;
      expect((await confirmRoute(tenant, id)).status).toBe(200);
      expect((await readCard(tenant, id)).properties.status).toBe("confirmed");
    },
  );

  it("leaves the summary of a recording card out of the Journal day while transcripts is off, and keeps the entry", async () => {
    await setModules(tenant, { transcripts: true });
    const itemId = await recordingItem(tenant, "Standup with the team");
    await tickWrote(tenant, itemId);
    const readEntry = async () => {
      const answer = await runInTenant(tenant.tenantId, () =>
        createJournalPeriodReadRouteHandler(dataPool)({ params: { type: "day", period: INBOX_ITEM_DAY } }),
      );
      const { inbox, item } = z
        .object({ inbox: z.array(entrySchema), item: z.object({ id: z.string() }) })
        .parse(answer.body);
      return { entry: inbox.find((entry) => entry.id === itemId), dayItemId: item.id };
    };
    const { dayItemId } = await readEntry();
    await runInTenant(tenant.tenantId, () => recomputeJournalInboxDay(dataPool, dayItemId));

    expect((await readEntry()).entry).toMatchObject({
      status: "proposed",
      proposalSummary: { entityKind: "transcription" },
    });

    await setModules(tenant, { transcripts: false });
    const off = (await readEntry()).entry;

    expect(off).toMatchObject({ status: "proposed", text: "Standup with the team", proposalSummary: null });

    await setModules(tenant, { transcripts: true });

    expect((await readEntry()).entry?.proposalSummary).not.toBeNull();
  });

  it("queues the transcription of a recording card only when it is confirmed with transcripts on", async () => {
    const { recording } = await transcriptionCards(tenant);
    await setModules(tenant, { transcripts: false });
    await expect(confirmRoute(tenant, recording)).rejects.toMatchObject(APP_MODULE_DISABLED);
    await setModules(tenant, { transcripts: true });

    await confirmRoute(tenant, recording);

    const fileItemId = z
      .object({ resultItemId: z.string() })
      .parse((await readCard(tenant, recording)).properties).resultItemId;
    expect(await queuedJobKeys(fileItemId)).toEqual(bothJobKeys(fileItemId));
  });
});

describe("the Files transcription trigger", () => {
  async function audioFile(t: TenantFixture): Promise<string> {
    const filesId = await databaseIdOf(t, "files");
    return inTenant(t, async (client) => {
      const blob = await createBlob(client, {
        mimeType: "audio/mpeg",
        byteSize: 1024,
        storageKey: `blobs/${randomUUID()}`,
      });
      const file = await createItemWithClient(client, {
        databaseId: filesId,
        properties: { name: "recording", file: { blobId: blob.id } },
      });
      return file.id;
    });
  }

  async function fire(t: TenantFixture, fileItemId: string): Promise<void> {
    const { filesId, attachmentsId, eventsId } = await inTenant(t, async (client) => {
      const files = await databasesStore.getDatabaseByModuleId(client, "files");
      const emails = await databasesStore.getDatabaseByModuleId(client, "emails");
      const attachments = emails && (await propertiesStore.getPropertyByKey(client, emails.id, "attachments"));
      const events = files && (await propertiesStore.getPropertyByKey(client, files.id, "events"));
      if (!files || !attachments || !events) throw new Error("The Files transcription trigger was not seeded");
      return { filesId: files.id, attachmentsId: attachments.id, eventsId: events.id };
    });
    await runInTenant(t.tenantId, () =>
      createFilesTranscriptionTriggerAction(dataPool)(
        {
          filesDatabaseId: filesId,
          attachmentsRelationPropertyId: attachmentsId,
          eventsRelationPropertyId: eventsId,
        },
        { heartbeatId: "hb", projectItemId: randomUUID(), itemId: fileItemId },
      ),
    );
  }

  it("enqueues nothing for an audio recording while transcripts is off, and both jobs once it is on", async () => {
    const fileItemId = await audioFile(tenant);

    await fire(tenant, fileItemId);

    expect(await queuedJobKeys(fileItemId)).toEqual([]);

    await setModules(tenant, { transcripts: true });
    await fire(tenant, fileItemId);

    expect(await queuedJobKeys(fileItemId)).toEqual(bothJobKeys(fileItemId));
  });

  it("follows the switch of the tenant it fires for, not another tenant's", async () => {
    const fileItemId = await audioFile(tenant);
    const otherFileItemId = await audioFile(otherTenant);
    await setModules(otherTenant, { transcripts: true });

    await fire(tenant, fileItemId);
    await fire(otherTenant, otherFileItemId);

    expect(await queuedJobKeys(fileItemId)).toEqual([]);
    expect(await queuedJobKeys(otherFileItemId)).toEqual(bothJobKeys(otherFileItemId));
  });

  it("leaves the jobs it queued before the app module was switched off queued", async () => {
    await setModules(tenant, { transcripts: true });
    const fileItemId = await audioFile(tenant);
    await fire(tenant, fileItemId);

    await setModules(tenant, { transcripts: false });

    expect(await queuedJobKeys(fileItemId)).toEqual(bothJobKeys(fileItemId));
  });
});

describe("the requeue sweep", () => {
  /** A transcript whose pipeline failed, as the pipeline leaves it: written by its own process, automation `error`. */
  async function failedTranscript(t: TenantFixture): Promise<{ fileItemId: string; transcriptsId: string }> {
    const fileItemId = randomUUID();
    const transcriptsId = await databaseIdOf(t, "transcripts");
    await inTenant(t, async (client) => {
      const item = await createItemWithClient(
        client,
        {
          databaseId: transcriptsId,
          properties: { name: "recording", status: "processing", link: transcriptionSourceLink(fileItemId) },
        },
        { allowedSystemKeys: ["status", "link"], systemOwnerProcess: TRANSCRIPTION_OWNER_PROCESS },
      );
      await ensureItemAutomation(client, item.id);
      // Raw SQL: only the pipeline's own failure path sets `error`, and it is not what this test is about.
      await client.query("UPDATE item_automation SET status = 'error' WHERE item_id = $1", [item.id]);
    });
    return { fileItemId, transcriptsId };
  }

  const sweep = (t: TenantFixture, transcriptsDatabaseId: string) =>
    runInTenant(t.tenantId, () =>
      createTranscriptionRequeueSweepAction(dataPool)(
        { transcriptsDatabaseId },
        { heartbeatId: "hb", projectItemId: randomUUID() },
      ),
    );

  it("queues nothing for a failed transcript while transcripts is off, and the next sweep once it is on queues it", async () => {
    const { fileItemId, transcriptsId } = await failedTranscript(tenant);

    await sweep(tenant, transcriptsId);

    expect(await queuedJobKeys(fileItemId)).toEqual([]);

    await setModules(tenant, { transcripts: true });
    await sweep(tenant, transcriptsId);

    expect(await queuedJobKeys(fileItemId)).toEqual([transcriptionJobKey(fileItemId)]);
  });

  it("follows the switch of the tenant it sweeps, not another tenant's", async () => {
    const failed = await failedTranscript(tenant);
    const otherFailed = await failedTranscript(otherTenant);
    await setModules(otherTenant, { transcripts: true });

    await sweep(tenant, failed.transcriptsId);
    await sweep(otherTenant, otherFailed.transcriptsId);

    expect(await queuedJobKeys(failed.fileItemId)).toEqual([]);
    expect(await queuedJobKeys(otherFailed.fileItemId)).toEqual([transcriptionJobKey(otherFailed.fileItemId)]);
  });

  it("leaves a job it queued before the app module was switched off queued", async () => {
    await setModules(tenant, { transcripts: true });
    const { fileItemId, transcriptsId } = await failedTranscript(tenant);
    await sweep(tenant, transcriptsId);

    await setModules(tenant, { transcripts: false });
    await sweep(tenant, transcriptsId);

    expect(await queuedJobKeys(fileItemId)).toEqual([transcriptionJobKey(fileItemId)]);
  });
});
