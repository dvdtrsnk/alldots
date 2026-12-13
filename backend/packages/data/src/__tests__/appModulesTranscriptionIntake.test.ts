import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Pool, PoolClient } from "pg";
import { runInTenant, type SempMessageRef } from "@alldots/shared";
import { listAppModuleHiddenItemIds } from "../appModules/appModuleHiddenItems.js";
import type { AppModuleKey } from "../appModules/appModuleCatalog.js";
import { createUser } from "../auth/usersStore.js";
import { createBlob } from "../blobs/blobsStore.js";
import * as databasesStore from "../chokePoint/databasesStore.js";
import { createItemWithClient, updateItemWithClient } from "../chokePoint/itemWrites.js";
import * as itemsStore from "../chokePoint/itemsStore.js";
import { createRelationWithClient, deleteRelationWithClient } from "../chokePoint/relationOps.js";
import * as propertiesStore from "../chokePoint/propertiesStore.js";
import * as relationsStore from "../chokePoint/relationsStore.js";
import { createViewTypeRegistry } from "../chokePoint/viewTypeRegistry.js";
import { withTransaction } from "../db/pool.js";
import { audioKindForDuration } from "../inbox/inboxAttachmentMetadata.js";
import { listInboxAttachments, recordInboxAttachmentMetadata } from "../inbox/inboxAttachmentsStore.js";
import { listInboxCards } from "../inbox/inboxCardsStore.js";
import { countOpenInboxCards } from "../inbox/openInboxCount.js";
import { createInboxProposalGetTool } from "../inbox/inboxAgentTools.js";
import {
  createConfirmProposalRouteHandler,
  createDeleteInboxItemRouteHandler,
  createEditInboxItemRouteHandler,
  createInboxCardsCountRouteHandler,
  createInboxCardsRouteHandler,
  createItemOriginRouteHandler,
  createRecomputeProposalRouteHandler,
  createReviseProposalRouteHandler,
} from "../inbox/inboxRouteHandlers.js";
import { createInboxItemWithClient } from "../inbox/inboxStore.js";
import {
  createAlldotsTickAction,
  type AlldotsTickActionConfig,
  type ComputeAlldotsProposalFn,
} from "../inbox/inboxTickAction.js";
import { createInboxTypeWithClient } from "../inbox/inboxTypesStore.js";
import { isProposalTargetClosed } from "../inbox/proposalClosedTargets.js";
import { splitInboxSourceWithClient } from "../inbox/proposalSplit.js";
import { loadInboxCardThreadContext } from "../inbox/threadCardContext.js";
import { createJournalPeriodReadRouteHandler } from "../journal/journalRouteHandlers.js";
import { recomputeJournalInboxDay } from "../inbox/journalInboxCompute.js";
import { ensureItemAutomation, markItemAutomationError } from "../library/itemAutomationStore.js";
import { getOverviewSummary } from "../overview/overviewSummary.js";
import { seedSystem } from "../seed/seedSystem.js";
import { setInboxCardsInvalidationHook, type InboxCardsInvalidationEvent } from "../realtimeHook.js";
import { readSempRefContext } from "../semp/sempRefReadContext.js";
import { openInboxCardThread } from "../testSupport/inboxCardThreadFixtures.js";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "../testSupport/testDb.js";
import { createTranscriptRecord } from "../testSupport/transcriptFixtures.js";
import { matchTranscriptToEvent } from "../transcription/transcriptEventMatch.js";
import {
  proposeSpeakerMappings,
  transcriptSpeakerSuggestionJobKey,
} from "../transcription/transcriptSpeakerSuggestion.js";
import {
  createFilesTranscriptionTriggerAction,
  createTranscriptionRequeueSweepAction,
} from "../transcription/transcriptionActions.js";
import { transcriptCardRecomputeJobKey } from "../transcription/transcriptCardRecompute.js";
import {
  transcriptionCreateJobKey,
  transcriptionJobKey,
  transcriptionSourceLink,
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

const editItem = (t: TenantFixture, itemId: string) =>
  runInTenant(t.tenantId, () =>
    createEditInboxItemRouteHandler(dataPool)({
      params: { id: itemId },
      body: { text: "Retrospective" },
      identity: identityOf(t),
    }),
  );

const deleteItem = (t: TenantFixture, itemId: string) =>
  runInTenant(t.tenantId, () =>
    createDeleteInboxItemRouteHandler(dataPool)({ params: { id: itemId }, body: undefined, identity: identityOf(t) }),
  );

const confirmRoute = (t: TenantFixture, id: string) =>
  runInTenant(t.tenantId, () =>
    createConfirmProposalRouteHandler(dataPool)({ params: { id }, body: {}, identity: identityOf(t) }),
  );

const recomputeRoute = (t: TenantFixture, id: string) =>
  runInTenant(t.tenantId, () =>
    createRecomputeProposalRouteHandler(dataPool)({ params: { id }, body: {}, identity: identityOf(t) }),
  );

const reviseRoute = (t: TenantFixture, id: string, body: Record<string, unknown>) =>
  runInTenant(t.tenantId, () =>
    createReviseProposalRouteHandler(dataPool)({ params: { id }, body, identity: identityOf(t) }),
  );

/**
 * The transcription jobs queued for a Files item, whichever tenant queued them, as the revision each key stands at. A
 * repeat enqueue under a key replaces its job and raises the revision, so an unchanged revision is a job nobody queued
 * again.
 */
async function queuedJobs(fileItemId: string): Promise<Record<string, number>> {
  const { rows } = await adminPool.query<{ key: string; revision: number }>(
    "SELECT key, revision FROM graphile_worker.jobs WHERE key = ANY($1::text[]) ORDER BY key",
    [[transcriptionCreateJobKey(fileItemId), transcriptionJobKey(fileItemId)]],
  );
  return Object.fromEntries(rows.map((row) => [row.key, row.revision]));
}

const queuedJobKeys = async (fileItemId: string) => Object.keys(await queuedJobs(fileItemId));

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

  it("leaves a card whose item is edited while transcripts is off computing, until a tick runs for the item once it is on", async () => {
    await setModules(tenant, { transcripts: true });
    const itemId = await recordingItem(tenant, "Standup");
    const card = await onlyCard(await tickWrote(tenant, itemId));
    await setModules(tenant, { transcripts: false });

    await runInTenant(tenant.tenantId, () =>
      createEditInboxItemRouteHandler(dataPool)({
        params: { id: itemId },
        body: { text: "Retrospective" },
        identity: identityOf(tenant),
      }),
    );

    // The edit sent the card back to the tick, which writes nothing while the app module is off, and nothing runs a
    // tick when it is switched on.
    expect(await tickWrote(tenant, itemId)).toEqual([]);
    expect((await readCard(tenant, card.id)).properties.status).toBe("computing");
    await setModules(tenant, { transcripts: true });
    expect((await readCard(tenant, card.id)).properties.status).toBe("computing");

    await tickWrote(tenant, itemId);

    expect((await readCard(tenant, card.id)).properties).toMatchObject({
      status: "proposed",
      proposal: { entityKind: "transcription", properties: { name: "Retrospective" } },
    });
  });

  it("is announced after an edit and after a delete of its Inbox item for a card that the gate then hides while transcripts is off, and not once it is on", async () => {
    for (const transcriptsOn of [false, true]) {
      await setModules(tenant, { transcripts: true });
      const itemId = await recordingItem(tenant, "Standup");
      const card = await onlyCard(await tickWrote(tenant, itemId));
      await setModules(tenant, { transcripts: transcriptsOn });
      const events: InboxCardsInvalidationEvent[] = [];
      setInboxCardsInvalidationHook((event) => events.push(event));
      try {
        await editItem(tenant, itemId);
        await deleteItem(tenant, itemId);
      } finally {
        setInboxCardsInvalidationHook(() => {});
      }
      const hidden = await inTenant(tenant, (client) => listAppModuleHiddenItemIds(client, [card.id], { lock: "" }));

      // The announcements name the card whatever the switch says; the realtime gate decides on this same id.
      expect(events.map(({ op, cardId }) => ({ op, cardId }))).toEqual([
        { op: "updated", cardId: card.id },
        { op: "closed", cardId: card.id },
      ]);
      expect(hidden.has(card.id)).toBe(!transcriptsOn);
    }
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
  /** The Inbox item the recording card was proposed for. */
  recordingItemId: string;
  event: string;
  speaker: string;
  clarification: string;
}

const cardIdsOf = (cards: TranscriptCards) => [cards.recording, cards.event, cards.speaker, cards.clarification];

const CARD_KINDS = [
  { kind: "recording", pick: (cards: TranscriptCards) => cards.recording, confirmsOnceOn: true },
  { kind: "transcript Event", pick: (cards: TranscriptCards) => cards.event, confirmsOnceOn: true },
  { kind: "speaker", pick: (cards: TranscriptCards) => cards.speaker, confirmsOnceOn: true },
  { kind: "speaker clarification", pick: (cards: TranscriptCards) => cards.clarification, confirmsOnceOn: false },
];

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
  const recordingItemId = await recordingItem(t);
  const recording = await onlyCard(await tickWrote(t, recordingItemId));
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
  return {
    recording: recording.id,
    recordingItemId,
    event: event.id,
    speaker: speaker.id,
    clarification: clarification.id,
  };
}

describe("recording, Event and speaker cards in the Inbox", () => {
  it("leaves them out of the cards, their count and the Overview while transcripts is off, and lists and counts them unchanged once on", async () => {
    const offBefore = await surfaces(tenant);
    const cards = await transcriptionCards(tenant);
    const control = await taskCard(tenant);
    const hiddenIds = cardIdsOf(cards);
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
    expect(ids.filter((id) => cardIdsOf(cards).includes(id))).toEqual([]);
    expect((await surfaces(otherTenant)).ids).toEqual(expect.arrayContaining(cardIdsOf(otherCards)));
  });

  it.each(CARD_KINDS)(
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

/** The jobs that re-run a transcript card from a message, whichever tenant queued them. */
async function transcriptCardRecomputeJobCount(cardId: string): Promise<number> {
  const { rows } = await adminPool.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM graphile_worker.jobs WHERE key LIKE $1",
    [`${transcriptCardRecomputeJobKey({ proposalId: cardId, instructionEntryId: "" })}%`],
  );
  return rows[0]?.count ?? 0;
}

describe("the other channels that tell a recording, Event or speaker card, and the other actions on one", () => {
  const refTo = (id: string): SempMessageRef => ({
    kind: "item",
    itemId: id,
    databaseId: tenant.config.processingProposalsDatabaseId,
  });

  it.each(CARD_KINDS)(
    "keeps a $kind card out of a Semp ref, the hidden items and an agent's read while transcripts is off, and tells it once on",
    async ({ pick }) => {
      const id = pick(await transcriptionCards(tenant));
      const control = await taskCard(tenant);
      const observe = () =>
        inTenant(tenant, async (client) => {
          const load = async (cardId: string) => {
            const card = await itemsStore.getItemById(client, tenant.config.processingProposalsDatabaseId, cardId);
            if (!card) throw new Error(`Card ${cardId} is missing`);
            return card;
          };
          return {
            ref: await readSempRefContext(client, refTo(id)),
            hidden: [...(await listAppModuleHiddenItemIds(client, [id, control], { lock: "" }))],
            hiddenWithLock: [...(await listAppModuleHiddenItemIds(client, [id, control], { lock: " FOR SHARE" }))],
            closed: await isProposalTargetClosed(client, await load(id)),
            controlClosed: await isProposalTargetClosed(client, await load(control)),
          };
        });
      await setModules(tenant, { transcripts: false });

      expect(await observe()).toEqual({
        ref: null,
        hidden: [id],
        hiddenWithLock: [id],
        closed: true,
        controlClosed: false,
      });

      await setModules(tenant, { transcripts: true });
      const on = await observe();

      expect(on).toMatchObject({ hidden: [], hiddenWithLock: [], closed: false, controlClosed: false });
      expect(on.ref).toMatchObject({ state: "active" });
    },
  );

  it("answers inbox.proposal.get and gives no card context for a recording card while transcripts is off, and tells it once on", async () => {
    const { recording, recordingItemId } = await transcriptionCards(tenant);
    const thread = await openInboxCardThread(dataPool, tenant.tenantId, {
      sourceId: recordingItemId,
      cardId: recording,
    });
    const answer = () =>
      runInTenant(tenant.tenantId, () => createInboxProposalGetTool(dataPool)(thread.runId, { proposalId: recording }));
    const context = () => inTenant(tenant, (client) => loadInboxCardThreadContext(client, recordingItemId));
    await setModules(tenant, { transcripts: false });

    expect(await answer()).toEqual({ error: true, result: "Proposal not found" });
    expect(await context()).toBeNull();

    await setModules(tenant, { transcripts: true });
    const told = await answer();

    expect(told.error).toBe(false);
    expect(z.object({ envelope: z.object({ entityKind: z.string() }) }).parse(JSON.parse(told.result))).toEqual({
      envelope: { entityKind: "transcription" },
    });
    expect(await context()).toMatchObject({ card: "open", proposalId: recording });
  });

  it.each([
    { kind: "recording", pick: (cards: TranscriptCards) => cards.recording },
    { kind: "transcript Event", pick: (cards: TranscriptCards) => cards.event },
  ])(
    "answers the origin of the item a confirmed $kind card created as for a missing origin while transcripts is off, and names the card once on",
    async ({ pick }) => {
      const id = pick(await transcriptionCards(tenant));
      await confirmRoute(tenant, id);
      const { resultItemId } = z.object({ resultItemId: z.string() }).parse((await readCard(tenant, id)).properties);
      const origin = () =>
        runInTenant(tenant.tenantId, () =>
          createItemOriginRouteHandler(dataPool)({
            params: { id: resultItemId },
            body: null,
            identity: identityOf(tenant),
          }),
        );
      await setModules(tenant, { transcripts: false });

      await expect(origin()).rejects.toMatchObject({ status: 404, code: "not_found" });

      await setModules(tenant, { transcripts: true });

      expect(await origin()).toMatchObject({ status: 200, body: { proposalId: id } });
    },
  );

  describe("an action on a card", () => {
    // The revision with a message alone is how a person sends a transcript card back to the pipeline: it records the
    // instruction and queues the recompute of the card.
    const message = (id: string) => reviseRoute(tenant, id, { message: "Name the meeting after its budget" });
    const ACTIONS = [
      {
        action: "recompute of a recording card",
        card: "recording",
        run: (id: string) => recomputeRoute(tenant, id),
      },
      {
        action: "revision of a recording card to a new envelope",
        card: "recording",
        run: async (id: string) =>
          reviseRoute(tenant, id, {
            entityKind: "database",
            target: await databaseIdOf(tenant, "tasks"),
            properties: { name: "Stand-up" },
          }),
      },
      { action: "message to a transcript Event card", card: "event", run: message },
      { action: "message to a speaker card", card: "speaker", run: message },
      { action: "message to a speaker clarification card", card: "clarification", run: message },
    ] as const;

    it.each(ACTIONS)(
      "refuses the $action with 403 app_module_disabled and changes nothing while transcripts is off, and performs it once on",
      async ({ card, run }) => {
        const id = (await transcriptionCards(tenant))[card];
        await setModules(tenant, { transcripts: false });
        const stored = await readCard(tenant, id);
        const jobs = await transcriptCardRecomputeJobCount(id);

        await expect(run(id)).rejects.toMatchObject(APP_MODULE_DISABLED);

        expect(await readCard(tenant, id)).toEqual(stored);
        expect(await transcriptCardRecomputeJobCount(id)).toBe(jobs);

        await setModules(tenant, { transcripts: true });
        await run(id);

        expect((await readCard(tenant, id)).version).not.toBe(stored.version);
      },
    );

    it("refuses to split a recording card with 403 app_module_disabled and changes nothing while transcripts is off, and splits it once on", async () => {
      const { recording, recordingItemId } = await transcriptionCards(tenant);
      const tasksId = await databaseIdOf(tenant, "tasks");
      await setModules(tenant, { transcripts: false });
      const stored = await readCard(tenant, recording);
      const cardCount = (await cardsOf(tenant)).length;
      const split = () =>
        inTenant(tenant, (client) =>
          splitInboxSourceWithClient(client, tenant.config, {
            proposalId: recording,
            subjectItemId: recordingItemId,
            threadId: randomUUID(),
            messageId: randomUUID(),
            cards: [
              { entityKind: "database", target: tasksId, properties: { name: "First" } },
              { entityKind: "database", target: tasksId, properties: { name: "Second" } },
            ],
          }),
        );

      await expect(split()).rejects.toMatchObject(APP_MODULE_DISABLED);

      expect(await readCard(tenant, recording)).toEqual(stored);
      expect(await cardsOf(tenant)).toHaveLength(cardCount);

      await setModules(tenant, { transcripts: true });

      expect((await split()).siblings).toHaveLength(1);
      expect(await cardsOf(tenant)).toHaveLength(cardCount + 1);
    });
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

  it("leaves the jobs it queued before the app module was switched off as they are, and queues them again once it is on", async () => {
    await setModules(tenant, { transcripts: true });
    const fileItemId = await audioFile(tenant);
    await fire(tenant, fileItemId);
    const queued = await queuedJobs(fileItemId);
    expect(Object.keys(queued)).toEqual(bothJobKeys(fileItemId));

    await setModules(tenant, { transcripts: false });
    await fire(tenant, fileItemId);

    expect(await queuedJobs(fileItemId)).toEqual(queued);

    await setModules(tenant, { transcripts: true });
    await fire(tenant, fileItemId);

    expect(await queuedJobs(fileItemId)).not.toEqual(queued);
  });
});

describe("the requeue sweep", () => {
  /** A transcript whose pipeline failed, as the pipeline leaves it: written by its own process, automation `error`. */
  async function failedTranscript(t: TenantFixture): Promise<{ fileItemId: string; transcriptsId: string }> {
    const fileItemId = randomUUID();
    const transcriptsId = await databaseIdOf(t, "transcripts");
    const transcript = await runInTenant(t.tenantId, () =>
      createTranscriptRecord(dataPool, transcriptsId, {
        name: "recording",
        status: "processing",
        link: transcriptionSourceLink(fileItemId),
      }),
    );
    await inTenant(t, async (client) => {
      await ensureItemAutomation(client, transcript.id);
      await markItemAutomationError(client, transcript.id, "failed");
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

  it("leaves a job it queued before the app module was switched off as it is, and queues it again once it is on", async () => {
    await setModules(tenant, { transcripts: true });
    const { fileItemId, transcriptsId } = await failedTranscript(tenant);
    await sweep(tenant, transcriptsId);
    const queued = await queuedJobs(fileItemId);
    expect(Object.keys(queued)).toEqual([transcriptionJobKey(fileItemId)]);

    await setModules(tenant, { transcripts: false });
    await sweep(tenant, transcriptsId);

    expect(await queuedJobs(fileItemId)).toEqual(queued);

    await setModules(tenant, { transcripts: true });
    await sweep(tenant, transcriptsId);

    expect(await queuedJobs(fileItemId)).not.toEqual(queued);
  });
});

describe("the speaker suggestion trigger", () => {
  const PERSON_WRITER = { writerKind: "user" } as const;

  interface SpeakerFixture {
    transcriptId: string;
    eventId: string;
    peopleRelationId: string;
    nextPersonId: () => Promise<string>;
  }

  interface SpeakerJob {
    key: string;
    queue_name: string | null;
    max_attempts: number;
    revision: number;
  }

  /**
   * A transcript with segments, linked to an Event, as it stands when the pipeline has finished while transcripts is on.
   * The Transcripts `event` edge is written then, because a person cannot write it while the app module is off.
   */
  async function speakerFixture(t: TenantFixture): Promise<SpeakerFixture> {
    await setModules(t, { transcripts: true });
    const transcriptsId = await databaseIdOf(t, "transcripts");
    const eventsId = await databaseIdOf(t, "events");
    const peopleId = await databaseIdOf(t, "people");
    const transcript = await runInTenant(t.tenantId, () =>
      createTranscriptRecord(dataPool, transcriptsId, { name: "Weekly sync", segments: SEGMENTS }),
    );
    const { eventId, peopleRelationId } = await inTenant(t, async (client) => {
      const event = await createItemWithClient(client, {
        databaseId: eventsId,
        properties: { name: "Weekly sync", date: "2026-10-16" },
      });
      const relationId = async (databaseId: string, key: string) => {
        const property = await propertiesStore.getPropertyByKey(client, databaseId, key);
        if (!property) throw new Error(`Property '${key}' was not seeded`);
        return property.id;
      };
      await createRelationWithClient(client, {
        relationPropertyId: await relationId(transcriptsId, "event"),
        callerItemId: transcript.id,
        targetItemId: event.id,
      });
      return { eventId: event.id, peopleRelationId: await relationId(eventsId, "people") };
    });
    const nextPersonId = () =>
      inTenant(t, async (client) => {
        const person = await createItemWithClient(client, { databaseId: peopleId, properties: { name: "Alice" } });
        return person.id;
      });
    await clearSpeakerJobs(transcript.id);
    return { transcriptId: transcript.id, eventId, peopleRelationId, nextPersonId };
  }

  async function clearSpeakerJobs(transcriptId: string): Promise<void> {
    await adminPool.query("DELETE FROM graphile_worker._private_jobs WHERE key = $1", [
      transcriptSpeakerSuggestionJobKey(transcriptId),
    ]);
  }

  async function speakerJobs(transcriptId: string): Promise<SpeakerJob[]> {
    const { rows } = await adminPool.query<SpeakerJob>(
      `SELECT key, queue_name, max_attempts, revision FROM graphile_worker.jobs
        WHERE task_identifier = 'transcriptSpeakerSuggestion' AND key = $1`,
      [transcriptSpeakerSuggestionJobKey(transcriptId)],
    );
    return rows;
  }

  /** The participant write of a person: the edge `PUT` and `DELETE` of the participants sheet. */
  const addParticipant = (t: TenantFixture, fixture: SpeakerFixture, personId: string) =>
    inTenant(t, (client) =>
      createRelationWithClient(
        client,
        { relationPropertyId: fixture.peopleRelationId, callerItemId: fixture.eventId, targetItemId: personId },
        undefined,
        PERSON_WRITER,
        t.userId,
      ),
    );

  const removeParticipant = (t: TenantFixture, fixture: SpeakerFixture, personId: string) =>
    inTenant(t, (client) =>
      deleteRelationWithClient(
        client,
        { relationPropertyId: fixture.peopleRelationId, callerItemId: fixture.eventId, targetItemId: personId },
        undefined,
        PERSON_WRITER,
        t.userId,
      ),
    );

  const participantIds = (t: TenantFixture, fixture: SpeakerFixture) =>
    inTenant(t, async (client) => {
      const definition = await relationsStore.getRelationDefinitionByPropertyId(client, fixture.peopleRelationId);
      if (!definition) throw new Error("The Events people relation has no definition");
      const edges = await relationsStore.listRelationsForItem(client, definition.id, fixture.eventId);
      return edges.map((edge) => relationsStore.otherSide(edge, fixture.eventId));
    });

  it("queues nothing for a participant that is added or removed while transcripts is off, and one job each once it is on", async () => {
    const fixture = await speakerFixture(tenant);
    const personId = await fixture.nextPersonId();
    await setModules(tenant, { transcripts: false });

    await addParticipant(tenant, fixture, personId);

    expect(await participantIds(tenant, fixture)).toEqual([personId]);
    expect(await speakerJobs(fixture.transcriptId)).toEqual([]);

    await removeParticipant(tenant, fixture, personId);

    expect(await participantIds(tenant, fixture)).toEqual([]);
    expect(await speakerJobs(fixture.transcriptId)).toEqual([]);

    await setModules(tenant, { transcripts: true });
    await addParticipant(tenant, fixture, personId);

    expect(await speakerJobs(fixture.transcriptId)).toEqual([
      {
        key: transcriptSpeakerSuggestionJobKey(fixture.transcriptId),
        queue_name: `transcript-speaker-suggestion:${tenant.tenantId}`,
        max_attempts: 3,
        revision: expect.any(Number),
      },
    ]);

    await clearSpeakerJobs(fixture.transcriptId);
    await removeParticipant(tenant, fixture, personId);

    expect(await speakerJobs(fixture.transcriptId)).toHaveLength(1);
  });

  it("follows the switch of the tenant that wrote the edge, not another tenant's", async () => {
    const fixture = await speakerFixture(tenant);
    const otherFixture = await speakerFixture(otherTenant);
    const personId = await fixture.nextPersonId();
    const otherPersonId = await otherFixture.nextPersonId();
    await setModules(tenant, { transcripts: false });

    await addParticipant(tenant, fixture, personId);
    await addParticipant(otherTenant, otherFixture, otherPersonId);

    expect(await speakerJobs(fixture.transcriptId)).toEqual([]);
    expect(await speakerJobs(otherFixture.transcriptId)).toHaveLength(1);
  });

  it("leaves the job it queued before the app module was switched off as it is", async () => {
    const fixture = await speakerFixture(tenant);
    const firstId = await fixture.nextPersonId();
    const secondId = await fixture.nextPersonId();
    await addParticipant(tenant, fixture, firstId);
    const queued = await speakerJobs(fixture.transcriptId);
    expect(queued).toHaveLength(1);

    await setModules(tenant, { transcripts: false });
    await addParticipant(tenant, fixture, secondId);

    expect(await speakerJobs(fixture.transcriptId)).toEqual(queued);
  });
});
