import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { ModuleRegistry } from "@alldots/module-registry";
import { runInTenant } from "@alldots/shared";
import { PERSON_READER, type DatabaseReader } from "../agentGrants/agentDatabaseAccess.js";
import {
  listAgentDatabaseGrantsForProject,
  setAgentDatabaseGrantForProjectSettings,
} from "../agentGrants/agentDatabaseGrantsForProject.js";
import { allowItemsForTurn, clearForRun } from "../agentGrants/agentRunReadAllowancesStore.js";
import { getAgentRunDetail } from "../agentRuns/agentRunDetail.js";
import { createAgentRun, getAgentRun } from "../agentRuns/agentRunsStore.js";
import {
  APP_MODULES_WITH_DATABASES,
  type AppModuleKey,
  type AppModuleWithDatabases,
} from "../appModules/appModuleCatalog.js";
import { isBlobHeldOnlyByHiddenItems } from "../blobs/closedBlobs.js";
import {
  computeDestructiveResourceProjection,
  type DestructiveOperationCheck,
} from "../chokePoint/destructiveProjection.js";
import { createItemWithClient, updateItemWithClient } from "../chokePoint/itemWrites.js";
import { getDatabaseByModuleId } from "../chokePoint/databasesStore.js";
import { findFileItemByBlobId, findItemsDeletedBefore } from "../chokePoint/itemsStore.js";
import { itemDeleteWithClient, restoreItemWithClient } from "../chokePoint/itemTrash.js";
import {
  createRelationIfAbsentWithClient,
  createRelationWithClient,
  deleteRelationWithClient,
  setRelationWithClient,
  updateRelationWithClient,
} from "../chokePoint/relationOps.js";
import { changeValueLinkWithClient } from "../chokePoint/valueLinkOps.js";
import type { WriterIdentity } from "../chokePoint/writerKind.js";
import { requireAffectedRows, withTransaction } from "../db/pool.js";
import { computePageRestoreProjection } from "../docs/docPageRestore.js";
import { createDocStore, type DocStore } from "../docs/docStore.js";
import { computePageReplaceProjection } from "../docs/pageReplaceApproval.js";
import { locateLibraryItem } from "../library/libraryAutomationRouteHandlers.js";
import { createInboxProposalGetTool } from "../inbox/inboxAgentTools.js";
import { reviseProposalWithClient } from "../inbox/proposalActions.js";
import { recomputeProposalWithClient } from "../inbox/proposalRecompute.js";
import { splitInboxSourceWithClient } from "../inbox/proposalSplit.js";
import { reviseProposalFromThreadWithClient } from "../inbox/proposalThreadRevision.js";
import { readProposalRelationCatalog } from "../inbox/proposalWorkspaceContext.js";
import { listInboxCards } from "../inbox/inboxCardsStore.js";
import { countOpenInboxCards } from "../inbox/openInboxCount.js";
import { createInboxTypesRouteHandler, createItemOriginRouteHandler } from "../inbox/inboxRouteHandlers.js";
import { createJournalPeriodReadRouteHandler } from "../journal/journalRouteHandlers.js";
import { confirmProposalWithClient } from "../inbox/proposalConfirm.js";
import { listWritableProposalTargets } from "../inbox/proposalOperations.js";
import { loadInboxCardThreadContext } from "../inbox/threadCardContext.js";
import { createProjectAgentSummaryRouteHandler } from "../mcp/projectAgentSummaryRouteHandler.js";
import { generatePermissionManifest } from "../manifest/permissionManifest.js";
import { generateSchemaProjection } from "../manifest/schemaProjection.js";
import type { CollectionMetadataResolver } from "../manifest/collectionMetadata.js";
import type { BlobStorageWriter } from "../mail/blobStorage.js";
import { decideAndEnqueueApprovalRequest } from "../mcp/approvalDecisionAction.js";
import {
  countPendingApprovalRequests,
  getApprovalRequestForOwner,
  listApprovalRequestsPage,
  listApprovalRequestStatesByIds,
  listApprovalRequestStatesByIdsForOwner,
  listPendingApprovalRequests,
} from "../mcp/approvalRequestsStore.js";
import { listApprovalRequestsQueue, listApprovalRequestsQueuePage } from "../mcp/approvalRequestsQueue.js";
import { getProjectAgentSummary } from "../mcp/projectAgentSummary.js";
import { computeBadgeForUser, loadBadgeCounts } from "../notifications/badgeCount.js";
import { handleNotificationFanoutTask } from "../notifications/notificationFanoutJob.js";
import { patchNotificationPreferences } from "../notifications/notificationPreferencesStore.js";
import {
  getNotificationById,
  listResolvedNotificationIds,
  listUnreadNotificationsForUser,
  markAllNotificationsRead,
  resolveNotificationsBySource,
  visitNotification,
} from "../notifications/notificationsStore.js";
import type { PushSenders } from "../push/pushSenders.js";
import { upsertWebPushSubscription } from "../push/pushSubscriptionsStore.js";
import { INBOX_MODULE_ID, PROCESSING_PROPOSALS_MODULE_ID } from "../seed/inboxPipelineKeys.js";
import { JOURNAL_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import { getSystemHealthReport } from "../observability/systemHealthReport.js";
import { getOverviewSummary } from "../overview/overviewSummary.js";
import {
  createProjectGuidanceDriftReadRouteHandler,
  createResolveGuidanceDriftFindingRouteHandler,
} from "../guidanceDrift/guidanceDriftFindingsRouteHandlers.js";
import {
  createProjectAgentGuidanceReadRouteHandler,
  createProjectAgentGuidanceSaveRouteHandler,
} from "../projectAgentGuidance/projectAgentGuidanceRouteHandlers.js";
import { createActionQueueAffinity } from "../scheduler/actions.js";
import {
  createHeartbeatHistoryTool,
  createHeartbeatListTool,
  createHeartbeatTriggerTool,
} from "../scheduler/heartbeatAgentTools.js";
import {
  createHeartbeatCreateTool,
  createHeartbeatSetEnabledTool,
  createHeartbeatUpdateTool,
} from "../scheduler/heartbeatWriteAgentTools.js";
import { createProjectHeartbeatsRouteHandler } from "../scheduler/projectHeartbeatsRoute.js";
import {
  createHeartbeat,
  manualHeartbeatFireJobKey,
  sweepDueHeartbeats,
  triggerOnItemEventHeartbeats,
} from "../scheduler/schedulerStore.js";
import { createTriggerHeartbeatRouteHandler } from "../scheduler/triggerHeartbeatRoute.js";
import { searchItemGroups, type SearchItemGroupsInput } from "../search/searchItemsQuery.js";
import { validateSempMessageRefs } from "../semp/sempMessageRefs.js";
import { resolveSempHistoryContexts } from "../semp/sempRefHistory.js";
import { readSempRefContext } from "../semp/sempRefReadContext.js";
import { getSempStatusReport, readSempStatusReport } from "../semp/sempStatusReport.js";
import { getSempStatusSummary } from "../semp/sempStatusSummary.js";
import { listSempThreads, type SempThreadListRow } from "../semp/sempThreadsListStore.js";
import { listSempThreadMessages } from "../sempThreads/sempThreadsStore.js";
import { getProfileAccountSummary } from "../tenancy/profileAccountSummary.js";
import { computeDeleteImpact } from "../trash/deleteImpact.js";
import { purgeExpiredArchivedDatabases } from "../trash/purgeArchivedDatabases.js";
import { purgeExpiredTrash } from "../trash/purgeExpiredTrash.js";
import {
  createTrashDatabasesRouteHandler,
  createTrashItemsRouteHandler,
  createTrashRestoreRouteHandler,
} from "../trash/trashRouteHandlers.js";
import { seedAppModuleLeakChannels, type AppModuleLeakChannels } from "../testSupport/appModuleLeakChannels.js";
import {
  APP_MODULES_WITHOUT_SYSTEM_PROJECT,
  seedAppModuleLeakData,
  seedAppModuleLeakWorld,
  systemOf,
  type AppModuleLeakData,
  type AppModuleLeakWorld,
} from "../testSupport/appModuleLeakFixtures.js";
import { seedGuidanceWithDriftFinding } from "../testSupport/appModuleLeakGuidance.js";
import { seedAppModuleLeakRaised, type AppModuleLeakRaised } from "../testSupport/appModuleLeakRaised.js";
import { storeInIdOrder, type ReorderableTable } from "../testSupport/heapOrder.js";
import {
  failReply,
  nameTestProject,
  raiseAtProject,
  raisedIdsOf,
  type RaisedAtProject,
  type RaisedAtReply,
} from "../testSupport/raisedProblemFixtures.js";
import {
  allAppModules,
  createRuntimeRolePool,
  createTestProjectItem,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "../testSupport/testDb.js";
import { writeTranscriptContent } from "../testSupport/transcriptFixtures.js";
import { TRANSCRIPTION_OWNER_PROCESS, transcriptionSourceLink } from "../transcription/transcriptionJob.js";
import {
  createCreateTranscriptionRouteHandler,
  createEventTranscriptActionItemsRouteHandler,
  createRerunTranscriptionRouteHandler,
  createTranscriptActionItemStateRouteHandler,
  createTranscriptActionItemTaskRemoveRouteHandler,
  createTranscriptActionItemTaskRouteHandler,
  createTranscriptDeleteRouteHandler,
  createTranscriptDetailRouteHandler,
  createTranscriptListRouteHandler,
  createTranscriptSpeakerAssignRouteHandler,
  createTranscriptSpeakerCandidatesRouteHandler,
  createTranscriptSpeakersRouteHandler,
  createTranscriptSummariesRouteHandler,
} from "../transcription/transcriptionRouteHandlers.js";
import type { DatabaseRow, ItemRow } from "../types.js";

// A disabled app module closes its databases to every reader, and the surfaces below tell nothing of what it holds,
// whether through a satellite, a path, a count or a message, while nothing is deleted: switching it on again gives back
// what every surface said before.
// Each app module of the catalog is seeded through the production writes, then every surface is read with the app
// module on, read again with it off, and read a third time after it was switched on again. A surface that is only
// read must name no value of `secrets` while the app module is off and must name the ones it names while it is on; a
// surface that is written to must refuse each write with the app module's own code, change nothing, and answer the
// write while it is on.
//
// What this proves, and what it does not. The surfaces are the service calls an entry point makes (the generic reads of
// the person, of an agent run's project and of an external client, the requested and the projected writes, the
// membership writes of a curated view, the page calls, the Inbox card actions, the heartbeat tools, the trash, the Semp
// history, status and threads list, the problems and notifications that a failed heartbeat, reply, run or guidance
// finding of a system project raised and the last activity of the agents service that a run of such a project or
// heartbeat moves, search, delete impact, the Library locate, the origin of an item, the Inbox entries of a Journal
// day, the approval requests of a run with their notifications, the system health report, the permission manifest of a
// project and the route handlers keyed by the id of a system project, of one of its heartbeats or of one of its drift
// findings), so a gate removed from one of them fails the row of that call. It does not drive the HTTP routes, the
// gateway's operations or the `/mcp` tools:
// their wiring is checked by `appModulesBypassRoutes.test.ts` and `genericOperationAppModules.test.ts`. The Inbox tick
// (`readTickSnapshot` is private to its action), the notification writers that are given a database, and the realtime
// channels (`appModulesLeakMatrixRealtime.test.ts`) have their own tests, and a gate that only they reach is not
// removed by a row here. The surfaces' mutation results are in the
// handover of the issue, with the gates no row notices.
//
// What hangs under an item of the app module, or under what it hides, is closed with it although it lies in no database
// the app module owns: the Pages subpages of the item (an item of the Pages database), the live and archived inline
// databases the item owns, and the items and pages of those. The last surface reads each of them with the person, an
// agent's project and an external client and asserts that every one is told it does not exist.
//
// Adding an app module that owns a database to the catalog is covered by the rows, but not for free. Its rows run in a
// file of its own, `appModulesLeakMatrix<Key>.test.ts` next to this one, which calls `registerLeakMatrix("<key>")` like
// the others; `appModulesLeakMatrixFiles.unit.test.ts` fails until it is there. The fixture seeds
// exactly one database per app module and needs a select property and an item that holds a choice in it (a select only
// the system writes is written by its process), and it throws otherwise, so an app module with several databases needs
// the fixture extended first. An app module that owns no database (`APP_MODULES_WITH_DATABASES` leaves it out: Finance)
// has nothing to hide, so it has no rows. `LIBRARY_APP_MODULES` names the app modules whose items the Library locate
// finds. An app module whose database has no system project (`APP_MODULES_WITHOUT_SYSTEM_PROJECT`: Transcripts is
// declared next to the core databases) gets the same data without the project and what hangs off it (its run,
// heartbeat, guidance, Event and the archived inline database below it), so the rows that probe the project are asked
// of the others only and the counts that include the project drop by it. The routes of the transcripts are a row of
// their own, asked of Transcripts only.

const SEEDING_TEST_TIMEOUT_MS = 300_000;
const CASE_TEST_TIMEOUT_MS = 120_000;
const NOW = new Date("2026-12-11T10:00:00Z");
const PERSON: DatabaseReader = PERSON_READER;
const EXTERNAL: DatabaseReader = { externalClient: true };
const ALL_ON = allAppModules(true);

/** An id that names nothing, fixed so that what is said about it reads the same in every snapshot. */
const MISSING_ID = randomUUID();

const metadataResolver: CollectionMetadataResolver = {
  resolve: () => ({
    icon: null,
    color: null,
    overviewOrder: null,
    switcherOrder: null,
    clientVisible: true,
    overviewHidden: false,
  }),
  collectionFilter: () => undefined,
  overviewHideable: () => false,
};

let adminPool: Pool;
let dataPool: Pool;
let world: AppModuleLeakWorld;
const fixtures = new Map<AppModuleKey, AppModuleLeakData>();
const channels = new Map<AppModuleKey, AppModuleLeakChannels>();
const raised = new Map<AppModuleKey, AppModuleLeakRaised>();
/**
 * A project that owns no database, with a user's heartbeat that watches nothing, guidance and a drift finding, for the
 * routes keyed by a project id. Every raise point has failed at it, as it has at each app module's system project, so
 * that what an app module hides can be told from what any project raises.
 */
let control: {
  projectItemId: string;
  heartbeatId: string;
  findingId: string;
  raised: RaisedAtProject;
  /** A reply that failed in an ordinary chat thread, which no app module hides. */
  chatReply: RaisedAtReply;
};

const inTenant = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(world.tenantId, fn);
const inTransaction = <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> =>
  inTenant(() => withTransaction(dataPool, fn));
const setModules = (modules: Partial<Record<AppModuleKey, boolean>>): Promise<void> =>
  setAppModulesForTest(dataPool, world.tenantId, modules);

interface Failure {
  error: { name: string; status: unknown; code: unknown; message: string; details: unknown };
}
type Attempt<T> = { ok: T } | Failure;

function failureOf(error: unknown): Failure {
  if (!(error instanceof Error)) throw error;
  return {
    error: {
      name: error.name,
      status: "status" in error ? error.status : undefined,
      code: "code" in error ? error.code : undefined,
      message: error.message,
      details: "details" in error ? error.details : undefined,
    },
  };
}

async function attempt<T>(call: () => Promise<T>): Promise<Attempt<T>> {
  try {
    return { ok: await call() };
  } catch (error) {
    return failureOf(error);
  }
}

/** One read in the tenant's scope. */
const read = <T>(call: () => Promise<T>): Promise<Attempt<T>> => attempt(() => inTenant(call));

class RolledBack<T> extends Error {
  constructor(readonly value: T) {
    super("The transaction is only observed");
  }
}

/** What `call` answers in a transaction that is rolled back whether it answered or refused, so nothing is kept. */
async function observed<T>(call: (client: PoolClient) => Promise<T>): Promise<Attempt<T>> {
  try {
    await inTransaction(async (client) => {
      throw new RolledBack(await call(client));
    });
  } catch (error) {
    if (error instanceof RolledBack) return { ok: error.value };
    return failureOf(error);
  }
  throw new Error("The transaction ended without the rollback");
}

/** What `JSON.stringify` makes of a `T`: a date is its ISO string, and a key that held `undefined` may be missing. */
type Plain<T> = T extends Date ? string : T extends object ? { [Key in keyof T]: Plain<T[Key]> } : T;

/** What a surface answered, as the plain data a client would receive. */
function plain<T>(value: T): Plain<T> {
  return JSON.parse(JSON.stringify(value));
}

function okOf<T>(value: Attempt<T>): T {
  if (!("ok" in value)) throw new Error(`Expected an answer, got ${JSON.stringify(value)}`);
  return value.ok;
}

function failureOfAttempt(value: Attempt<unknown>): Failure["error"] {
  if (!("error" in value)) throw new Error(`Expected a refusal, got ${JSON.stringify(value).slice(0, 300)}`);
  return value.error;
}

/** The refusal with the ids it names replaced, so refusals about different objects compare. */
function refusalShape(value: Attempt<unknown>, ...ids: string[]): string {
  const { name, status, code, message, details } = failureOfAttempt(value);
  let text = JSON.stringify({ name, status, code, message, details });
  for (const id of ids) text = text.replaceAll(id, "<id>");
  return text;
}

const LOWER = (text: string): string => text.toLowerCase();

/** `ids` without `hidden`. */
const without = (ids: readonly string[], hidden: readonly string[]): string[] =>
  ids.filter((id) => !hidden.includes(id));

/** `value` with the ids a refusal repeats because the request named them replaced; answers are left as they are. */
function withoutEchoes(value: unknown, ids: readonly string[]): unknown {
  if (Array.isArray(value)) return value.map((entry) => withoutEchoes(entry, ids));
  if (typeof value !== "object" || value === null) return value;
  if ("error" in value) {
    let text = JSON.stringify(value);
    for (const id of ids) text = text.replaceAll(id, "<id>");
    return JSON.parse(text) as unknown;
  }
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withoutEchoes(entry, ids)]));
}

interface Surface {
  name: string;
  /** The app modules the surface is asked of; every app module when it is left out. */
  appliesTo?: (key: AppModuleKey) => boolean;
  run(f: AppModuleLeakData): Promise<void>;
}

interface SurfaceDefinition<T> {
  name: string;
  /** See `Surface.appliesTo`. */
  appliesTo?: Surface["appliesTo"];
  /** What the surface answers, in the tenant's scope. Read with the app module on, off, and on again. */
  observe(f: AppModuleLeakData): Promise<T>;
  /** The values of `f.secrets` the surface shows while the app module is on, so a clean answer is not an empty one. */
  shows(f: AppModuleLeakData): string[];
  /** The values of `f.secrets` a refusal may repeat while the app module is off, because the request named them. */
  echoes?(f: AppModuleLeakData): string[];
  /** What the surface answers while the app module is off, beyond that it names no secret. */
  expectClosed(closed: Plain<T>, open: Plain<T>, f: AppModuleLeakData): void;
  /** More probes that only make sense while the app module is off; they must leave the observation unchanged. */
  whileClosed?(f: AppModuleLeakData): Promise<void>;
}

/** The tables stored the other way round between two observations: the listings that end in the id, and the items. */
const LISTED_TABLES: readonly ReorderableTable[] = [
  "agent_runs",
  "approval_requests",
  "databases",
  "items",
  "mcp_tool_registrations",
  "project_heartbeats",
  "views",
];

function defineSurface<T>(definition: SurfaceDefinition<T>): Surface {
  return {
    name: definition.name,
    appliesTo: definition.appliesTo,
    async run(f) {
      await setModules(ALL_ON);
      await storeInIdOrder(adminPool, LISTED_TABLES, "ASC");
      const open = plain(await definition.observe(f));
      const openText = LOWER(JSON.stringify(open));
      const hidden = definition.shows(f).filter((secret) => !openText.includes(LOWER(secret)));
      expect(hidden, "values the surface does not show while the app module is on").toEqual([]);

      await setModules({ [f.appModule]: false });
      const closed = plain(await definition.observe(f));
      const scanned = LOWER(JSON.stringify(withoutEchoes(closed, definition.echoes?.(f) ?? [])));
      const leaked = f.secrets.filter((secret) => scanned.includes(LOWER(secret)));
      expect(leaked, "values the surface shows while the app module is off").toEqual([]);
      expect(closed).not.toEqual(open);
      definition.expectClosed(closed, open, f);
      await definition.whileClosed?.(f);

      // The rows are stored the other way round, so an answer whose order leaves ties open can differ from the first one.
      await setModules({ [f.appModule]: true });
      await storeInIdOrder(adminPool, LISTED_TABLES, "DESC");
      expect(plain(await definition.observe(f))).toEqual(open);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The generic reads, as one reader makes them.

interface ReaderCase {
  reader: DatabaseReader;
  /** An agent run's project and run, for what the application layer passes next to the reader. */
  agent?: { projectItemId: string; runId: string };
}

async function genericReads({ reader, agent }: ReaderCase, f: AppModuleLeakData) {
  const cp = world.chokePoint;
  const docs = createDocStore(dataPool);
  const options = agent ? { agentProjectItemId: agent.projectItemId } : {};
  const expansion = { relations: { [f.relationProperty.key]: [] as string[] }, resolver: metadataResolver };
  const projectsExpansion = { relations: { projects: [] as string[] }, resolver: metadataResolver };
  const databaseId = f.database.id;
  const { system } = f;
  const deleteImpactOf = (itemId: string) =>
    read(() =>
      withTransaction(dataPool, (client) => computeDeleteImpact(client, itemId, metadataResolver, reader), {
        isolation: "repeatable_read",
      }),
    );
  return {
    databaseList: await read(() => cp.listDatabases(reader)),
    database: await read(() => cp.getDatabase(databaseId, reader)),
    properties: await read(() => cp.listProperties(databaseId, reader)),
    itemGet: await read(() => cp.findItem(f.item.id, undefined, reader, agent?.runId)),
    itemInDatabase: await read(() => cp.getItem(databaseId, f.item.id, undefined, reader)),
    filesItemGet: await read(() => cp.findItem(f.filesItem.id, undefined, reader, agent?.runId)),
    systemProjectGet: system ? await read(() => cp.findItem(system.project.id, undefined, reader, agent?.runId)) : null,
    list: await read(() => cp.listItems(databaseId, { reader })),
    query: await read(() => cp.queryDatabaseItems(databaseId, {}, undefined, reader)),
    count: await read(() => cp.countItemsBatch([{ databaseId }], { resolver: metadataResolver, ...options }, reader)),
    facets: await read(() => cp.getDatabaseFacets({ databaseId, facets: [f.facetKey] }, options, reader)),
    view: await read(() => cp.getView(f.view.id, reader)),
    viewQuery: await read(() => cp.queryViewItems(f.view.id, {}, undefined, reader)),
    relationsOfPerson: await read(() => cp.listItemRelations(world.person.id, f.relationProperty.id, reader)),
    relationsOfItem: await read(() => cp.listItemRelations(f.item.id, undefined, reader)),
    relatedOfItem: await read(() => cp.listRelatedCollections(f.item.id, metadataResolver, reader)),
    relatedOfPerson: await read(() => cp.listRelatedCollections(world.person.id, metadataResolver, reader)),
    personItem: await read(() => cp.findItem(world.person.id, undefined, reader, agent?.runId)),
    personWithRelations: await read(() => cp.findItem(world.person.id, expansion, reader, agent?.runId)),
    peopleQuery: await read(() => cp.queryDatabaseItems(world.people.id, {}, expansion, reader)),
    peopleFilteredByRelation: await read(() =>
      cp.queryDatabaseItems(
        world.people.id,
        { filter: { type: "relation_contains", property: f.relationProperty.key, value: f.item.id } },
        undefined,
        reader,
      ),
    ),
    peopleFacetsThroughRelation: await read(() =>
      cp.getDatabaseFacets(
        { databaseId: world.people.id, facets: [{ path: [f.relationProperty.key, f.backProperty.key] }] },
        options,
        reader,
      ),
    ),
    filesList: await read(() => cp.listItems(world.files.id, { reader })),
    filesCount: await read(() =>
      cp.countItemsBatch([{ databaseId: world.files.id }], { resolver: metadataResolver, ...options }, reader),
    ),
    projectsList: await read(() => cp.listItems(world.projects.id, { reader })),
    projectsCount: await read(() =>
      cp.countItemsBatch([{ databaseId: world.projects.id }], { resolver: metadataResolver, ...options }, reader),
    ),
    page: await read(() => docs.readPageMarkdown(f.item.id, reader)),
    subpage: await read(() => docs.readPageMarkdown(f.subpage.id, reader)),
    pageSummary: await read(() => docs.getPageSummary(f.item.id, "en", undefined, reader)),
    subpageSummary: await read(() => docs.getPageSummary(f.subpage.id, "en", undefined, reader)),
    pageChanges: await read(() => docs.listPageChanges(f.item.id, recentPageChanges(), reader)),
    subpageChanges: await read(() => docs.listPageChanges(f.subpage.id, recentPageChanges(), reader)),
    missingPageChanges: await read(() => docs.listPageChanges(MISSING_ID, recentPageChanges(), reader)),
    missingDatabase: await read(() => cp.getDatabase(MISSING_ID, reader)),
    // What the person's relations and the Projects of a Person lead to, whichever way they are asked for.
    personRelations: await read(() => cp.listItemRelations(world.person.id, undefined, reader)),
    personWithProjects: await read(() => cp.findItem(world.person.id, projectsExpansion, reader, agent?.runId)),
    peopleWithProjects: await read(() => cp.queryDatabaseItems(world.people.id, {}, projectsExpansion, reader)),
    countGroupedByRelation: await read(() =>
      cp.countItemsBatch(
        [{ databaseId: world.people.id, groupBy: f.relationProperty.key }],
        { resolver: metadataResolver, ...options },
        reader,
      ),
    ),
    peopleSortedByRollup: await read(() =>
      cp.queryDatabaseItems(
        world.people.id,
        { sort: [{ property: f.rollupProperty.key, direction: "desc" }] },
        undefined,
        reader,
      ),
    ),
    // A curated view lies in no database: its members are what the app module hides, live and in the trash.
    curatedView: await read(() => cp.queryViewItems(f.curatedView.id, { includeCount: true }, undefined, reader)),
    curatedViewTrash: await read(() =>
      cp.queryViewItems(f.curatedView.id, { includeCount: true, inTrash: true }, undefined, reader),
    ),
    // The links of a Person that stays visible, whose sources are the app module's items, and the derived company of
    // an Event of its system project.
    valueLinks: await read(async () =>
      Object.fromEntries(
        await cp.getValueLinksForItems([f.holder.id, ...(system ? [system.event.id] : [])], true, undefined, reader),
      ),
    ),
    derivedValues: system
      ? await read(async () => Object.fromEntries(await cp.getDerivedValuesForItems([system.event.id], reader)))
      : null,
    // Derived values a caller computed for itself, without the reader, still lose the system project as a link source.
    valueLinksPreloaded: system
      ? await read(async () =>
          Object.fromEntries(
            await cp.getValueLinksForItems(
              [system.event.id],
              true,
              await cp.getDerivedValuesForItems([system.event.id]),
              reader,
            ),
          ),
        )
      : null,
    // The satellites by the other ways they are asked for: through their database, and for the relations they hold.
    filesItemInDatabase: await read(() => cp.getItem(world.files.id, f.filesItem.id, undefined, reader)),
    systemProjectInDatabase: system
      ? await read(() => cp.getItem(world.projects.id, system.project.id, undefined, reader))
      : null,
    relationsOfFilesItem: await read(() => cp.listItemRelations(f.filesItem.id, undefined, reader)),
    relationsOfSystemProject: system
      ? await read(() => cp.listItemRelations(system.project.id, undefined, reader))
      : null,
    missingItemRelations: await read(() => cp.listItemRelations(MISSING_ID, undefined, reader)),
    // The relation from People into the database is no property of People for the reader, however it is asked for.
    peopleProperties: await read(() => cp.listProperties(world.people.id, reader)),
    relationPropertyGet: await read(() => cp.getProperty(f.relationProperty.id, reader)),
    relationPropertiesByKey: await read(() =>
      cp.findPropertiesByKey(world.people.id, f.relationProperty.key, undefined, reader),
    ),
    // What lies behind the Projects of a Person: their groups, the Persons that hold one, a facet and a nested relation.
    countGroupedByProjects: await read(() =>
      cp.countItemsBatch(
        [{ databaseId: world.people.id, groupBy: "projects" }],
        { resolver: metadataResolver, ...options },
        reader,
      ),
    ),
    peopleWithAProject: await read(() =>
      cp.queryDatabaseItems(
        world.people.id,
        { filter: { type: "relation_is_not_empty", property: "projects" } },
        undefined,
        reader,
      ),
    ),
    peopleFacetsThroughProjects: await read(() =>
      cp.getDatabaseFacets({ databaseId: world.people.id, facets: ["projects"] }, options, reader),
    ),
    filesFacets: await read(() =>
      cp.getDatabaseFacets({ databaseId: world.files.id, facets: [FILES_FACET] }, options, reader),
    ),
    agentProjectWithPeople: await read(() =>
      cp.findItem(
        world.agent.projectItemId,
        { relations: { people: ["projects"] }, resolver: metadataResolver },
        reader,
        agent?.runId,
      ),
    ),
    deleteImpactOfItem: await deleteImpactOf(f.item.id),
    deleteImpactOfFilesItem: await deleteImpactOf(f.filesItem.id),
    deleteImpactOfSystemProject: system ? await deleteImpactOf(system.project.id) : null,
    deleteImpactOfPerson: await deleteImpactOf(world.person.id),
  };
}

/** The live inline database below the item that the relation from People and the heartbeat of the fixture point at. */
function inlineTargetOf(f: AppModuleLeakData) {
  const target = f.liveInlineDatabases.find(({ host }) => host === "item");
  if (!target) throw new Error("The live inline database below the item was not seeded");
  return target;
}

/** The facet of the Files database that counts its items by type. */
const FILES_FACET = "type";

/** The changes of the last second: the pages were written long before, so the history is retained and the list empty. */
const recentPageChanges = () => ({ since: new Date(Date.now() - 1_000), by: "user", limit: 100 }) as const;

type GenericReads = Plain<Awaited<ReturnType<typeof genericReads>>>;

/** The reads every app module is asked, as opposed to the ones that name its system project, which may not exist. */
type AlwaysRead = { [Name in keyof GenericReads]: null extends GenericReads[Name] ? never : Name }[keyof GenericReads];

const INLINE_READERS = ["person", "agent", "external"] as const satisfies readonly ReaderKind[];

function readerCaseOf(kind: ReaderKind): ReaderCase {
  switch (kind) {
    case "person":
      return { reader: PERSON };
    case "agent":
      return {
        reader: world.agent.projectItemId,
        agent: { projectItemId: world.agent.projectItemId, runId: world.agent.runId },
      };
    case "external":
      return { reader: EXTERNAL };
  }
}

/** An inline database to read, and the item it holds, if it holds one. */
interface InlineProbe {
  label: string;
  database: DatabaseRow;
  item: ItemRow | null;
  /** Whether the item is a live item of the database; `false` when it was trashed with its page. */
  itemLive: boolean;
}

/** The live inline databases of the app module, each with its item. */
const liveInlineProbes = (f: AppModuleLeakData): InlineProbe[] =>
  f.liveInlineDatabases.map(({ host, database, item }) => ({ label: host, database, item, itemLive: true }));

/** The archived inline databases of the app module: the empty ones, and the ones that hold an item, trashed or live. */
const archivedInlineProbes = (f: AppModuleLeakData): InlineProbe[] => [
  { label: "archived below the item", database: f.archivedInlineDatabase, item: null, itemLive: false },
  ...f.blobInlineDatabases.map(({ host, database, item }) => ({
    label: `archived with a trashed item below a page of the ${host}`,
    database,
    item,
    itemLive: false,
  })),
  ...(f.system
    ? [
        {
          label: "archived with a live item below the system project",
          database: f.system.archivedInlineWithItem.database,
          item: f.system.archivedInlineWithItem.item,
          itemLive: true,
        },
      ]
    : []),
  ...f.hostedInlineDatabases.map(({ host, database }) => ({
    label: `archived below the ${host}`,
    database,
    item: null,
    itemLive: false,
  })),
];

/**
 * What each reader reads of the inline databases: the record and the place in the listing of the databases, the items
 * by list, query and point read, their count and the page of the item.
 */
async function inlineReads(probes: readonly InlineProbe[]) {
  const cp = world.chokePoint;
  const docs = createDocStore(dataPool);
  const answers = [];
  for (const kind of INLINE_READERS) {
    const { reader, agent } = readerCaseOf(kind);
    const options = agent ? { agentProjectItemId: agent.projectItemId } : {};
    for (const { label, database, item } of probes) {
      answers.push({
        kind,
        label,
        reads: {
          database: await read(() => cp.getDatabase(database.id, reader)),
          databaseList: await read(async () => (await cp.listDatabases(reader)).filter(({ id }) => id === database.id)),
          list: await read(() => cp.listItems(database.id, { reader })),
          query: await read(() => cp.queryDatabaseItems(database.id, {}, undefined, reader)),
          count: await read(() =>
            cp.countItemsBatch([{ databaseId: database.id }], { resolver: metadataResolver, ...options }, reader),
          ),
          point: item === null ? null : await read(() => cp.findItem(item.id, undefined, reader, agent?.runId)),
          page: item === null ? null : await read(() => docs.readPageMarkdown(item.id, reader)),
        },
      });
    }
  }
  return answers;
}

/** The reads that name the closed database or one of its items, and what each reader is told. */
const POINT_READS = [
  "itemGet",
  "itemInDatabase",
  "list",
  "query",
  "count",
  "facets",
  "viewQuery",
  "relationsOfItem",
  "relatedOfItem",
  "page",
  "subpage",
  "pageSummary",
  "subpageSummary",
  "pageChanges",
  "subpageChanges",
  "deleteImpactOfItem",
] as const satisfies readonly (keyof GenericReads)[];

/** The reads of the schema of the closed database: every reader is told it does not exist, as the person is. */
const SCHEMA_READS = ["database", "properties", "view"] as const satisfies readonly (keyof GenericReads)[];

type ReaderKind = "person" | "agent" | "external";

/** What each reader is told about something a disabled app module hides: the person that it does not exist. */
const REFUSALS: Record<ReaderKind, { status: number; code: string }> = {
  person: { status: 404, code: "not_found" },
  agent: { status: 403, code: "forbidden" },
  external: { status: 403, code: "forbidden" },
};

function countOf(value: Attempt<{ databaseId: string; count: number }[]>): number {
  const [entry] = okOf(value);
  if (!entry) throw new Error("The count answered no entry");
  return entry.count;
}

function listLength(value: Attempt<{ items: unknown[] }>): number {
  return okOf(value).items.length;
}

/** The probe is no empty one: while the app module is on its answer holds each of the values. */
function expectOpenShows(name: string, open: unknown, ...values: string[]): void {
  const text = LOWER(JSON.stringify(open));
  expect(
    values.filter((value) => !text.includes(LOWER(value))),
    `values ${name} does not show while the app module is on`,
  ).toEqual([]);
}

/**
 * The global search for the Files item of the app module, as a person or an agent run's project asks for it: the
 * items the group lists and its total.
 */
async function searchesOf(
  f: AppModuleLeakData,
  asker: Pick<SearchItemGroupsInput, "humanActor" | "agentProjectItemId">,
) {
  const groupsFor = async (q: string, scope: SearchItemGroupsInput["scope"]) => {
    const output = await searchItemGroups(dataPool, { q, scope, perGroupLimit: 20, ...asker });
    return Object.fromEntries(
      output.groups.flatMap((group) =>
        "items" in group
          ? [
              [
                group.type,
                { total: group.total, ids: group.items.map((item) => ("itemId" in item ? item.itemId : "?")).sort() },
              ],
            ]
          : [],
      ),
    );
  };
  // The system projects are not searched at all; the Files item is the one satellite a search can find.
  return {
    file: await read(() => groupsFor(f.filesTitle, ["file"])),
    // The Files item that is linked only to the inline databases below the item is a satellite too.
    inlineFile: await read(() => groupsFor(f.inlineFile.title, ["file"])),
  };
}

type Searches = Awaited<ReturnType<typeof searchesOf>>;

function expectSearchClosed(closed: Searches, open: Searches, f: AppModuleLeakData): void {
  const idsOf = (answer: Searches["file"], group: string) => okOf(answer)[group]?.ids ?? [];
  expect(idsOf(open.file, "file")).toEqual([f.filesItem.id]);
  expect(idsOf(closed.file, "file")).toEqual([]);
  expect(okOf(closed.file).file?.total ?? 0).toBe(0);
  expect(idsOf(open.inlineFile, "file")).toEqual([f.inlineFile.item.id]);
  expect(idsOf(closed.inlineFile, "file")).toEqual([]);
  expect(okOf(closed.inlineFile).file?.total ?? 0).toBe(0);
}

/** The app modules whose items `locateLibraryItem` finds: the Library modules, which do not include the others. */
const LIBRARY_APP_MODULES: readonly AppModuleKey[] = ["books", "movies"];

/** What every reader of the generic reads is told while the app module is off, and what it still sees of the rest. */
function expectGenericReadsClosed(
  closed: GenericReads,
  open: GenericReads,
  f: AppModuleLeakData,
  kind: ReaderKind,
): void {
  const { system } = f;
  /** The ids of the system project, which an app module without one has none of. */
  const systemProjectIds = system ? [system.project.id] : [];
  for (const name of POINT_READS) expect(failureOfAttempt(closed[name]), name).toMatchObject(REFUSALS[kind]);
  for (const name of SCHEMA_READS) expect(failureOfAttempt(closed[name]), name).toMatchObject(REFUSALS.person);
  // Satellites answer as an item that does not exist.
  expect(closed.filesItemGet).toEqual({ ok: null });
  if (system) expect(closed.systemProjectGet).toEqual({ ok: null });
  // The relation into the database, and everything built on it, is gone from the open records.
  expect(closed.relationsOfPerson).toEqual({ ok: [] });
  const relatedOf = (answer: GenericReads["relatedOfPerson"]) => okOf(answer) ?? [];
  expect(relatedOf(closed.relatedOfPerson).map((entry) => entry.databaseId)).not.toContain(f.database.id);
  // The Person is related to the item and to the item of an inline database below it: two collections go.
  expect(relatedOf(open.relatedOfPerson).map((entry) => entry.databaseId)).toContain(inlineTargetOf(f).database.id);
  expect(relatedOf(closed.relatedOfPerson).map((entry) => entry.databaseId)).not.toContain(
    inlineTargetOf(f).database.id,
  );
  expect(relatedOf(closed.relatedOfPerson)).toHaveLength(relatedOf(open.relatedOfPerson).length - 2);
  // The listing loses the databases of the app module and the inline databases that hang under what it hides.
  expect(okOf(closed.databaseList)).toHaveLength(
    okOf(open.databaseList).length - f.databases.length - f.liveInlineDatabases.length,
  );
  // What reaches into the closed database through a relation or a rollup of an open one is refused whatever the reader:
  // an expansion as an invalid projection, a filter, a facet, a grouping and a sort as a database nobody may read.
  const INVALID_PROJECTION = { status: 400, code: "validation_failed" };
  const UNREADABLE = { status: 403, code: "forbidden" };
  const reachingIn: readonly (readonly [AlwaysRead, { status: number; code: string }])[] = [
    ["personWithRelations", INVALID_PROJECTION],
    ["peopleQuery", INVALID_PROJECTION],
    ["peopleFilteredByRelation", UNREADABLE],
    ["peopleFacetsThroughRelation", UNREADABLE],
    ["countGroupedByRelation", UNREADABLE],
    ["peopleSortedByRollup", UNREADABLE],
  ];
  for (const [probe, refusal] of reachingIn) {
    expect(failureOfAttempt(closed[probe]), probe).toMatchObject(refusal);
    expect(open[probe], probe).toMatchObject({ ok: expect.anything() });
  }
  // The relations and the Projects of a Person that stays visible lose what leads into the app module.
  expectOpenShows("personRelations", open.personRelations, f.item.id);
  expectOpenShows("personWithProjects", open.personWithProjects, ...systemProjectIds);
  expectOpenShows("peopleWithProjects", open.peopleWithProjects, ...systemProjectIds);
  expect(JSON.stringify(closed.personRelations)).not.toContain(f.item.id);
  const projectIdsOf = (answer: GenericReads["personWithProjects"]) =>
    expandedProjectsSchema.parse(okOf(answer)).relations.projects.map((entry) => entry.id);
  expect(projectIdsOf(closed.personWithProjects)).toEqual(
    projectIdsOf(open.personWithProjects).filter((id) => !systemProjectIds.includes(id)),
  );
  // A curated view lists what it holds without the app module's items, live and in the trash.
  const memberIds = (answer: GenericReads["curatedView"]) =>
    okOf(answer)
      .items.map((item) => item.id)
      .sort();
  expect(memberIds(open.curatedView)).toEqual([f.item.id, f.filesItem.id, ...systemProjectIds, world.person.id].sort());
  expect(memberIds(closed.curatedView)).toEqual([world.person.id]);
  expect(okOf(closed.curatedView).totalCount).toBe(1);
  // The trash listing of a view reads its members through another statement, and answers the trashed ones as well.
  expect(memberIds(open.curatedViewTrash)).toEqual(
    [f.item.id, f.filesItem.id, ...systemProjectIds, world.person.id, f.trashedItem.id, f.trashedFilesItem.id].sort(),
  );
  expect(memberIds(closed.curatedViewTrash)).toEqual([world.person.id]);
  expect(okOf(closed.curatedViewTrash).totalCount).toBe(1);
  // The links of a visible Person keep the source of an open item and lose the app module's, and an Event of the
  // system project has no derived company.
  const linkSources = (answer: GenericReads["valueLinks"], itemId: string, key: string) =>
    (okOf(answer)[itemId]?.[key]?.sources ?? []).map((source) => ("itemId" in source ? source.itemId : source.domain));
  expect(linkSources(open.valueLinks, f.holder.id, "name").sort()).toEqual(
    [f.item.id, ...systemProjectIds, f.filesItem.id].sort(),
  );
  expect(linkSources(closed.valueLinks, f.holder.id, "name")).toEqual([]);
  expect(linkSources(closed.valueLinks, f.holder.id, f.relationProperty.key)).toEqual([world.person.id]);
  if (system) {
    const eventId = system.event.id;
    expect(linkSources(open.valueLinks, eventId, "company")).toEqual([system.project.id]);
    expect(okOf(closed.valueLinks)[eventId]).toBeUndefined();
    const [openPreloaded, closedPreloaded] = [
      open.valueLinksPreloaded ?? failedProbe("valueLinksPreloaded"),
      closed.valueLinksPreloaded ?? failedProbe("valueLinksPreloaded"),
    ];
    expect(linkSources(openPreloaded, eventId, "company")).toEqual([system.project.id]);
    expect(linkSources(closedPreloaded, eventId, "company")).toEqual([]);
    expect(okOf(open.derivedValues ?? failedProbe("derivedValues"))[eventId]?.company).toMatchObject({
      projectIds: [system.project.id],
      values: [{ id: world.company.id }],
    });
    expect(okOf(closed.derivedValues ?? failedProbe("derivedValues"))).toEqual({});
  }
  // The satellites answer as an item that does not exist by whichever way they are asked for.
  expect(closed.missingItemRelations).toEqual({ ok: null });
  for (const name of [
    "filesItemInDatabase",
    "relationsOfFilesItem",
    ...(system ? (["systemProjectInDatabase", "relationsOfSystemProject"] as const) : []),
  ] as const) {
    expect(closed[name], name).toEqual({ ok: null });
    expect(open[name], name).toMatchObject({ ok: expect.anything() });
  }
  // The relation from People into the database is no property of People, however the reader asks for it.
  const propertyIds = (answer: GenericReads["peopleProperties"]) => okOf(answer).map((property) => property.id);
  // So is the one into the inline database below the item, which no app module owns, and the one the seed gave People
  // into the app module's database, if it has one (Transcripts: the transcripts of a Person).
  const databaseIds = f.databases.map((database) => database.id);
  const builtIn = okOf(open.peopleProperties).filter(
    ({ type, config }) => type === "relation" && databaseIds.includes(String(config["targetDatabaseId"])),
  );
  const intoTheApp = [f.relationProperty.id, f.inlineRelation.property.id, ...builtIn.map(({ id }) => id)];
  expect(propertyIds(open.peopleProperties)).toEqual(expect.arrayContaining(intoTheApp));
  expect(propertyIds(closed.peopleProperties)).toEqual(
    propertyIds(open.peopleProperties).filter((id) => !intoTheApp.includes(id)),
  );
  expect(okOf(open.relationPropertyGet)?.id).toBe(f.relationProperty.id);
  expect(closed.relationPropertyGet).toEqual({ ok: null });
  expect(propertyIds(open.relationPropertiesByKey)).toEqual([f.relationProperty.id]);
  expect(propertyIds(closed.relationPropertiesByKey)).toEqual([]);
  // The Projects of the Persons lose the system project, as a count, a group, a facet, a filter and a nested relation.
  const projectsCount = (answer: GenericReads["relatedOfPerson"]) =>
    relatedOf(answer).find((entry) => entry.databaseId === world.projects.id)?.count;
  expect(projectsCount(open.relatedOfPerson)).toBeGreaterThan(systemProjectIds.length);
  expect(projectsCount(closed.relatedOfPerson)).toBe(
    (projectsCount(open.relatedOfPerson) ?? 0) - systemProjectIds.length,
  );
  for (const name of ["countGroupedByProjects", "peopleFacetsThroughProjects", "agentProjectWithPeople"] as const) {
    expectOpenShows(name, open[name], ...systemProjectIds);
    for (const id of systemProjectIds) expect(LOWER(JSON.stringify(closed[name])), name).not.toContain(LOWER(id));
  }
  const facetTotal = (answer: GenericReads["filesFacets"]) => okOf(answer)[0]?.all;
  expect(facetTotal(open.filesFacets)).toBeGreaterThan(0);
  // The Files item that is linked to the item only goes, and so does the one linked to inline databases below it only.
  expect(facetTotal(closed.filesFacets)).toBe((facetTotal(open.filesFacets) ?? 0) - 2);
  const personIds = (answer: GenericReads["peopleWithAProject"]) => okOf(answer).items.map((person) => person.id);
  // The holder has a Project only when the app module has a system project to give it.
  if (system) {
    expect(personIds(open.peopleWithAProject)).toContain(f.holder.id);
    expect(personIds(closed.peopleWithAProject)).not.toContain(f.holder.id);
  } else {
    expect(personIds(open.peopleWithAProject)).not.toContain(f.holder.id);
  }
  expect(personIds(closed.peopleWithAProject)).toContain(world.person.id);
  // The delete impact of an item the app module hides answers as for an item that does not exist, and the one of a
  // Person no longer counts what it holds there.
  expect(closed.deleteImpactOfFilesItem).toEqual({ ok: null });
  expect(okOf(open.deleteImpactOfFilesItem)).not.toBeNull();
  if (system) {
    expect(closed.deleteImpactOfSystemProject).toEqual({ ok: null });
    expect(okOf(open.deleteImpactOfSystemProject ?? failedProbe("deleteImpactOfSystemProject"))).not.toBeNull();
  }
  const relatedKeys = (answer: GenericReads["deleteImpactOfPerson"]) =>
    (okOf(answer)?.related ?? []).map((entry) => entry.databaseKey);
  expect(relatedKeys(open.deleteImpactOfPerson)).toContain(f.database.ownerModuleId);
  expect(relatedKeys(closed.deleteImpactOfPerson)).not.toContain(f.database.ownerModuleId);
  // A page that has no change to report is still told apart from a refused one.
  expect(open.pageChanges).toEqual({ ok: [] });
  expect(open.subpageChanges).toEqual({ ok: [] });
  expectOpenShows("pageSummary", open.pageSummary, f.pageText);
  expectOpenShows("subpageSummary", open.subpageSummary, f.subpageText);
  // Counts of the open databases drop by what only the app module needed.
  expect(countOf(closed.filesCount)).toBe(countOf(open.filesCount) - 2);
  expect(countOf(closed.projectsCount)).toBe(countOf(open.projectsCount) - systemProjectIds.length);
  expect(listLength(closed.filesList)).toBe(listLength(open.filesList) - 2);
  expect(listLength(closed.projectsList)).toBe(listLength(open.projectsList) - systemProjectIds.length);
  // A rollup over the relation reads as hidden, whatever it counted.
  expect(okOf(open.personItem)?.computed[f.rollupProperty.key]).toBe(1);
  expect(okOf(closed.personItem)?.computed[f.rollupProperty.key]).toEqual({ value: null, hidden: true });
  expect(okOf(open.personItem)?.computed[f.inlineRelation.rollupProperty.key]).toBe(1);
  expect(okOf(closed.personItem)?.computed[f.inlineRelation.rollupProperty.key]).toEqual({ value: null, hidden: true });
  // Every reader is told the schema of a closed database as it is told of a database that does not exist.
  const missingDatabase = refusalShape(closed.missingDatabase, MISSING_ID);
  for (const name of ["database", "properties"] as const) {
    expect(refusalShape(closed[name], f.database.id), name).toBe(missingDatabase);
  }
  // The person is refused a closed database and its items as an id that names nothing.
  if (kind === "person") {
    const missingItem = JSON.stringify({
      name: "NotFoundError",
      status: 404,
      code: "not_found",
      message: "Item <id> not found",
      details: { resource: "item", itemId: "<id>" },
    });
    for (const name of [
      "itemGet",
      "itemInDatabase",
      "page",
      "pageSummary",
      "relationsOfItem",
      "relatedOfItem",
      "deleteImpactOfItem",
    ] as const) {
      expect(refusalShape(closed[name], f.item.id), name).toBe(missingItem);
    }
    expect(refusalShape(closed.subpage, f.subpage.id)).toBe(missingItem);
    expect(refusalShape(closed.subpageSummary, f.subpage.id)).toBe(missingItem);
    // A page's changes are refused with the message of a page that does not exist, as the other page reads are.
    expect(refusalShape(closed.pageChanges, f.item.id)).toBe(refusalShape(closed.missingPageChanges, MISSING_ID));
    expect(refusalShape(closed.subpageChanges, f.subpage.id)).toBe(refusalShape(closed.missingPageChanges, MISSING_ID));
    for (const name of ["list", "query", "count", "facets"] as const) {
      expect(refusalShape(closed[name], f.database.id), name).toBe(missingDatabase);
    }
  }
}

/** Everything a requested write could change: the items and the relation edges of the tenant. */
async function storedState(): Promise<unknown> {
  const items = await adminPool.query(
    "SELECT id, database_id, properties, deleted_at, version::text AS version FROM items WHERE tenant_id = $1 ORDER BY id",
    [world.tenantId],
  );
  const edges = await adminPool.query(
    `SELECT relation_definition_id, item_a, item_b, metadata FROM item_relations WHERE tenant_id = $1
      ORDER BY relation_definition_id, item_a, item_b`,
    [world.tenantId],
  );
  const members = await adminPool.query(
    "SELECT view_id, item_id, position FROM view_items WHERE tenant_id = $1 ORDER BY view_id, item_id",
    [world.tenantId],
  );
  return plain({ items: items.rows, edges: edges.rows, members: members.rows });
}

/** The writers that ask for a write on someone's behalf: a person, an agent run and an external `/mcp` client. */
function requestingWriters(): Record<string, WriterIdentity & { writerKind: "user" | "agent" }> {
  return {
    person: { writerKind: "user" },
    agentRun: {
      writerKind: "agent",
      agentRunId: world.agent.runId,
      agentProjectItemId: world.agent.projectItemId,
      onBehalfOfUserId: world.userId,
    },
    externalClient: { writerKind: "agent", externalClient: true, onBehalfOfUserId: world.userId },
  };
}

const WRITTEN = `Written while the app module is off ${randomUUID()}`;
const queueAffinity = createActionQueueAffinity();

/** The writes that are refused with a reason of their own while the app module is on; every other write is accepted. */
const OPEN_REFUSALS: Record<string, { status: number; code: string }> = {
  // The relation from People is many to many, so it is not one a single value is set on.
  setRelation: { status: 400, code: "validation_failed" },
  // The links have no source that is alive.
  relinkLink: { status: 409, code: "value_link_conflict" },
  relinkSatelliteLink: { status: 409, code: "value_link_conflict" },
};

const trashListSchema = z.looseObject({
  items: z.array(
    z.looseObject({ item: z.looseObject({ id: z.string(), computed: z.record(z.string(), z.unknown()).optional() }) }),
  ),
  totalCount: z.number(),
});
const trashDatabasesSchema = z.looseObject({
  databases: z.array(z.looseObject({ id: z.string() })),
  totalCount: z.number(),
});
const restoreSchema = z.looseObject({ results: z.array(z.looseObject({ id: z.string(), status: z.string() })) });
const expandedProjectsSchema = z.looseObject({
  relations: z.looseObject({ projects: z.array(z.looseObject({ id: z.string() })) }),
});
const typesSchema = z.looseObject({ types: z.array(z.looseObject({ id: z.string() })) });
const relationNamesSchema = z.looseObject({
  details: z.looseObject({ relations: z.record(z.string(), z.looseObject({ names: z.array(z.string()) })) }),
});

function bodyOf<T>(schema: z.ZodType<T>, answer: Attempt<{ status: number; body?: unknown }>): T {
  const { status, body } = okOf(answer);
  expect(status).toBe(200);
  return schema.parse(body);
}

/** Ages trashed rows past the retention while `whileAged` runs, then puts their trash time back. */
async function agedPastRetention<T>(itemIds: string[], whileAged: () => Promise<T>): Promise<T> {
  const before = await adminPool.query<{ id: string; deleted_at: string }>(
    "SELECT id, deleted_at::text AS deleted_at FROM items WHERE id = ANY($1::uuid[])",
    [itemIds],
  );
  expect(before.rowCount, "the trashed rows to age").toBe(itemIds.length);
  const aged = await adminPool.query(
    "UPDATE items SET deleted_at = now() - interval '31 days' WHERE id = ANY($1::uuid[])",
    [itemIds],
  );
  expect(aged.rowCount, "the rows aged past the retention").toBe(itemIds.length);
  try {
    return await whileAged();
  } finally {
    for (const row of before.rows) {
      const restored = await adminPool.query("UPDATE items SET deleted_at = $2::timestamptz WHERE id = $1", [
        row.id,
        row.deleted_at,
      ]);
      expect(restored.rowCount, `the trash time of ${row.id} put back`).toBe(1);
    }
  }
}

/** An archived inline database whose purge deadline has passed while `whilePast` runs, then the deadline put back. */
async function purgeDeadlinePassed<T>(databaseIds: string[], whilePast: () => Promise<T>): Promise<T> {
  const before = await adminPool.query<{ id: string; purge_at: string }>(
    "SELECT id, purge_at::text AS purge_at FROM databases WHERE id = ANY($1::uuid[]) AND archived_at IS NOT NULL",
    [databaseIds],
  );
  expect(before.rowCount, "the archived databases").toBe(databaseIds.length);
  const passed = await adminPool.query(
    "UPDATE databases SET purge_at = now() - interval '1 day' WHERE id = ANY($1::uuid[]) AND archived_at IS NOT NULL",
    [databaseIds],
  );
  expect(passed.rowCount, "the purge deadlines passed").toBe(databaseIds.length);
  try {
    return await whilePast();
  } finally {
    for (const row of before.rows) {
      // A database the sweep purged has no deadline to put back.
      await adminPool.query("UPDATE databases SET purge_at = $2::timestamptz WHERE id = $1", [row.id, row.purge_at]);
    }
  }
}

/** The archived inline databases that hang under what the app module hides, with their names. */
function inlineDatabasesOf(f: AppModuleLeakData): { id: string; name: string }[] {
  return [
    { id: f.archivedInlineDatabase.id, name: f.archivedInlineName },
    ...f.blobInlineDatabases.map(({ database, name }) => ({ id: database.id, name })),
    ...(f.system
      ? [{ id: f.system.archivedInlineWithItem.database.id, name: f.system.archivedInlineWithItem.name }]
      : []),
    ...f.hostedInlineDatabases.map(({ database, name }) => ({ id: database.id, name })),
  ];
}

/** Whether the database still exists and is archived, as the superuser reads it. */
async function databaseState(databaseId: string): Promise<"purged" | "archived" | "live"> {
  const { rows } = await adminPool.query<{ archived: boolean }>(
    "SELECT archived_at IS NOT NULL AS archived FROM databases WHERE id = $1",
    [databaseId],
  );
  const row = rows[0];
  return row === undefined ? "purged" : row.archived ? "archived" : "live";
}

/**
 * What the app module left in the trash: an item, a page trashed on its own, a Files item that only the app module
 * links to, a page below that Files item, and the pages below the item and below the Files item that own an archived
 * inline database.
 */
const trashedIdsOf = (f: AppModuleLeakData): string[] => [
  f.trashedItem.id,
  f.trashedSubpage.id,
  f.trashedFilesItem.id,
  f.trashedSatelliteSubpage.id,
  ...f.blobInlineDatabases.map(({ pageId }) => pageId),
];

function fakeStorage(): BlobStorageWriter {
  return {
    writeStream: () => Promise.reject(new Error("not used by the purge")),
    readStream: () => {
      throw new Error("not used by the purge");
    },
    delete: async () => {},
  };
}

async function stillPresent(itemIds: string[]): Promise<string[]> {
  const { rows } = await adminPool.query<{ id: string }>(
    "SELECT id FROM items WHERE id = ANY($1::uuid[]) ORDER BY id",
    [itemIds],
  );
  return rows.map((row) => row.id);
}

async function proposalActionConfig(client: PoolClient): Promise<{ processingProposalsDatabaseId: string }> {
  const proposals = await getDatabaseByModuleId(client, PROCESSING_PROPOSALS_MODULE_ID);
  if (!proposals) throw new Error("The proposals database was not seeded");
  return { processingProposalsDatabaseId: proposals.id };
}

/**
 * The actions on a card other than a confirm: a recompute, a revision from the card and from its thread, and a split
 * of its Inbox item. The card that writes into the database is acted on with an envelope that names an open database,
 * so its stored envelope is what refuses; the card that writes into People with an envelope that names the database,
 * so the new envelope is.
 */
async function proposalWritesOf(f: AppModuleLeakData) {
  const envelope = (target: string) => ({
    entityKind: "database" as const,
    target,
    properties: { name: WRITTEN },
  });
  const thread = (card: AppModuleLeakData["card"]) => ({
    proposalId: card.cardId,
    subjectItemId: card.sourceId,
    threadId: card.threadId,
    messageId: card.messageId,
  });
  const accepted = () => "accepted";
  return {
    recompute: await observed(async (client) =>
      recomputeProposalWithClient(client, await proposalActionConfig(client), f.card.cardId, {}).then(accepted),
    ),
    revise: await observed(async (client) =>
      reviseProposalWithClient(client, await proposalActionConfig(client), f.card.cardId, {
        message: "Retarget",
        ...envelope(world.people.id),
      }).then(accepted),
    ),
    reviseIntoDatabase: await observed(async (client) =>
      reviseProposalWithClient(client, await proposalActionConfig(client), f.openCard.cardId, {
        message: "Retarget",
        ...envelope(f.database.id),
      }).then(accepted),
    ),
    reviseFromThread: await observed(async (client) =>
      reviseProposalFromThreadWithClient(client, await proposalActionConfig(client), {
        ...thread(f.card),
        ...envelope(world.people.id),
      }).then(accepted),
    ),
    reviseFromThreadIntoDatabase: await observed(async (client) =>
      reviseProposalFromThreadWithClient(client, await proposalActionConfig(client), {
        ...thread(f.openCard),
        ...envelope(f.database.id),
      }).then(accepted),
    ),
    split: await observed(async (client) =>
      splitInboxSourceWithClient(client, await proposalActionConfig(client), {
        ...thread(f.card),
        cards: [envelope(world.people.id), envelope(world.people.id)],
      }).then(accepted),
    ),
    splitIntoDatabase: await observed(async (client) =>
      splitInboxSourceWithClient(client, await proposalActionConfig(client), {
        ...thread(f.openCard),
        cards: [envelope(world.people.id), envelope(f.database.id)],
      }).then(accepted),
    ),
    // A sibling of a split card writes into the database; a split of it is refused for being a sibling while the app
    // module is on, and for the database it writes to while it is off, which the check of the card's own target says first.
    splitSibling: await observed(async (client) =>
      splitInboxSourceWithClient(client, await proposalActionConfig(client), {
        ...thread(f.splitSource),
        proposalId: f.siblingCardId,
        cards: [envelope(world.people.id), envelope(world.people.id)],
      }).then(accepted),
    ),
  };
}

/**
 * A new inline database below `hostItemId`, as `database.create` makes it: for an external client with its reader, for the
 * person and an agent run without one. The operation commits itself, so what an accepted one made is put back.
 */
async function createDatabaseBelow(
  writer: ReturnType<typeof requestingWriters>[string],
  hostItemId: string,
): Promise<Attempt<string>> {
  return read(async () => {
    const created = await world.chokePoint.createDatabase(
      { name: WRITTEN, parentItemId: hostItemId },
      undefined,
      writer.externalClient === true ? EXTERNAL : undefined,
    );
    requireAffectedRows(
      await adminPool.query("DELETE FROM databases WHERE id = $1", [created.id]),
      "the inline database the probe made",
    );
    return "accepted";
  });
}

/**
 * The writes to what hangs under the item: its subpages, which are items of the open Pages database, the page below
 * the Files item, the pages two steps below the item, the inline databases new ones are made below, and the items of the
 * live inline databases the item, the Files item and the pages below them own. The Pages database and the Files database
 * stay open, so only the host they hang under refuses these.
 */
async function hangingWrites(
  f: AppModuleLeakData,
  writer: ReturnType<typeof requestingWriters>[string],
): Promise<Record<string, Attempt<string>>> {
  const accepted = () => "accepted";
  const writes: Record<string, Attempt<string>> = {
    trashSubpage: await observed((client) =>
      itemDeleteWithClient(client, f.subpage.databaseId, f.subpage.id, { queueAffinity, writer }).then(accepted),
    ),
    trashSatelliteSubpage: await observed((client) =>
      itemDeleteWithClient(client, f.subpage.databaseId, f.satelliteSubpageId, { queueAffinity, writer }).then(
        accepted,
      ),
    ),
    restoreSubpage: await observed((client) =>
      restoreItemWithClient(
        client,
        f.trashedSubpage.databaseId,
        f.trashedSubpage.id,
        queueAffinity,
        world.userId,
        writer,
      ).then(accepted),
    ),
  };
  // A page two steps below the item is trashed as the page one step below it is, and an inline database below it is made.
  for (const { host, page } of f.deepPages) {
    writes[`trashDeepPage:${host}`] = await observed((client) =>
      itemDeleteWithClient(client, page.databaseId, page.id, { queueAffinity, writer }).then(accepted),
    );
    writes[`createDatabaseBelowDeepPage:${host}`] = await createDatabaseBelow(writer, page.id);
  }
  for (const { host, hostItemId, database, item } of f.liveInlineDatabases) {
    writes[`createDatabaseBelow:${host}`] = await createDatabaseBelow(writer, hostItemId);
    writes[`createBelow:${host}`] = await observed((client) =>
      createItemWithClient(
        client,
        { databaseId: database.id, properties: { name: WRITTEN } },
        { writer, queueAffinity },
      ).then(accepted),
    );
    writes[`updateBelow:${host}`] = await observed((client) =>
      updateItemWithClient(
        client,
        { databaseId: database.id, itemId: item.id, propertiesPatch: { name: WRITTEN } },
        { writer, queueAffinity },
      ).then(accepted),
    );
    writes[`trashBelow:${host}`] = await observed((client) =>
      itemDeleteWithClient(client, database.id, item.id, { queueAffinity, writer }).then(accepted),
    );
  }
  return writes;
}

interface StoredMember {
  item_id: string;
  position: number;
}

/** What a membership write answered, and whether it left the view with other members than it had. */
interface MembershipAttempt {
  answer: Attempt<string>;
  changed: boolean;
}

/**
 * A membership write of the fixture's curated view, asked as the service asks the choke point for it. The choke point
 * commits an accepted write, so the members it left are read for `changed` and then put back as they were, positions
 * included.
 */
async function membershipWrite(f: AppModuleLeakData, write: () => Promise<unknown>): Promise<MembershipAttempt> {
  const viewId = f.curatedView.id;
  const membersOf = async (): Promise<StoredMember[]> =>
    (
      await adminPool.query<StoredMember>(
        "SELECT item_id, position FROM view_items WHERE view_id = $1 ORDER BY item_id",
        [viewId],
      )
    ).rows;
  const before = await membersOf();
  const answer = await read(() => write().then(() => "accepted"));
  const changed = JSON.stringify(await membersOf()) !== JSON.stringify(before);
  // The members are written back with SQL as the admin role, test code only: a removed member that is trashed cannot be
  // added back through the choke point (`addViewItem` refuses a trashed item), and a moved member shifts its neighbours.
  await adminPool.query("DELETE FROM view_items WHERE view_id = $1", [viewId]);
  for (const { item_id, position } of before) {
    await adminPool.query("INSERT INTO view_items (view_id, item_id, position, tenant_id) VALUES ($1, $2, $3, $4)", [
      viewId,
      item_id,
      position,
      world.tenantId,
    ]);
  }
  return { answer, changed };
}

/**
 * The readers the service gives a membership write: the person and an agent run the person's, an external client its own.
 */
const MEMBERSHIP_READERS: Record<string, DatabaseReader> = {
  person: PERSON,
  agentRun: PERSON,
  externalClient: EXTERNAL,
};

/**
 * The membership writes of the fixture's curated view that name what the app module hides: an item it owns, its system
 * project, a Files item linked only to it, the pages below them and an item of an inline database below its item, each
 * as an add, and the members it holds, live and trashed, as a removal and a move.
 */
async function membershipWritesOf(
  f: AppModuleLeakData,
  reader: DatabaseReader,
): Promise<Record<string, MembershipAttempt>> {
  const { chokePoint } = world;
  const viewId = f.curatedView.id;
  const actor = { type: "user" } as const;
  const adds: Record<string, string> = {
    item: f.item.id,
    subpage: f.subpage.id,
    satelliteSubpage: f.satelliteSubpageId,
    inlineItem: inlineTargetOf(f).item.id,
  };
  const members: Record<string, string> = {
    item: f.item.id,
    trashedItem: f.trashedItem.id,
    ...(f.system ? { systemProject: f.system.project.id } : {}),
    filesItem: f.filesItem.id,
    trashedFilesItem: f.trashedFilesItem.id,
  };
  const writes: Record<string, MembershipAttempt> = {};
  for (const [name, itemId] of Object.entries(adds)) {
    writes[`add:${name}`] = await membershipWrite(f, () => chokePoint.addViewItem({ viewId, itemId, actor, reader }));
  }
  for (const [name, itemId] of Object.entries(members)) {
    writes[`remove:${name}`] = await membershipWrite(f, () =>
      chokePoint.removeViewItem({ viewId, itemId, actor, reader }),
    );
    writes[`reorder:${name}`] = await membershipWrite(f, () =>
      chokePoint.reorderViewItem({ viewId, itemId, position: 0, actor, reader }),
    );
  }
  return writes;
}

/**
 * What the gateway projects for an agent's request of an operation that needs approval: a person's requests all, an
 * agent run's only those that name its project, an external client's none.
 */
async function projectedRequests(
  f: AppModuleLeakData,
  who: string,
  relation: { relationPropertyId: string; callerItemId: string; targetItemId: string },
  filesProjectsPropertyId: string,
): Promise<Record<string, Attempt<string>>> {
  if (who === "externalClient") return {};
  const agent = who === "agentRun" ? { agentProjectItemId: world.agent.projectItemId } : {};
  const requests: Record<string, DestructiveOperationCheck> = {
    projectDeleteItem: { operation: "item.delete", input: { itemId: f.item.id }, ...agent },
    projectDeleteSatellite: { operation: "item.delete", input: { itemId: f.filesItem.id }, ...agent },
    projectDeleteRelation: { operation: "relation.delete", input: relation, ...agent },
    projectUnlink: { operation: "link.unlink", input: { itemId: f.item.id, propertyKey: f.facetKey }, ...agent },
    projectUnlinkSatellite: {
      operation: "link.unlink",
      input: { itemId: f.filesItem.id, propertyKey: "type" },
      ...agent,
    },
    // These three name no agent project, so a person's request is the only one that reaches them.
    ...(who === "person"
      ? ({
          projectPatchItem: { operation: "item.patch", input: { itemId: f.item.id, properties: { name: WRITTEN } } },
          projectPatchSatellite: {
            operation: "item.patch",
            input: { itemId: f.filesItem.id, properties: { name: WRITTEN } },
          },
          projectPut: { operation: "relation.put", input: relation },
          projectSet: { operation: "relation.set", input: relation },
          projectPutSatellite: {
            operation: "relation.put",
            input: {
              relationPropertyId: filesProjectsPropertyId,
              callerItemId: f.filesItem.id,
              targetItemId: world.agent.projectItemId,
            },
          },
        } satisfies Record<string, DestructiveOperationCheck>)
      : {}),
  };
  const projected: Record<string, Attempt<string>> = {};
  for (const [name, check] of Object.entries(requests)) {
    projected[name] = await observed((client) =>
      computeDestructiveResourceProjection(client, check).then(() => "accepted"),
    );
  }
  return projected;
}

/** A heartbeat tool's own refusal, which it answers as a result and not as an error. */
class ToolRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolRefusal";
  }
}

/** What a heartbeat tool answered, with the id of a heartbeat it made left out. */
function heartbeatOutcome(answer: { error: boolean; result: string }): string {
  if (answer.error) throw new ToolRefusal(answer.result);
  return "accepted";
}

/**
 * The heartbeat tools of an agent run in the project of its own: a heartbeat that watches the database (and one that
 * watches the live inline database below the item, which no app module owns), a rule that is moved onto each, a switch of
 * one of the app module's heartbeats and a manual fire of the daily one of its system project. Each commits in a
 * transaction of its own, so what an accepted one changed is put back.
 */
async function heartbeatWritesOf(f: AppModuleLeakData) {
  const runId = world.agent.runId;
  const watching = (databaseId: string) => ({ kind: "onItemEvent", databaseId, event: "create" }) as const;
  const daily = { kind: "dailyTime", at: "10:00" } as const;
  const inlineId = inlineTargetOf(f).database.id;
  const created = (databaseId: string) =>
    read(async () => {
      const answer = await createHeartbeatCreateTool(dataPool)(runId, {
        projectItemId: world.agent.projectItemId,
        name: WRITTEN,
        task: "Look",
        rule: watching(databaseId),
      });
      if (!answer.error) {
        const { heartbeatId } = z.object({ heartbeatId: z.uuid() }).parse(JSON.parse(answer.result));
        requireAffectedRows(
          await adminPool.query("DELETE FROM project_heartbeats WHERE id = $1", [heartbeatId]),
          "the heartbeat the probe made",
        );
      }
      return heartbeatOutcome(answer);
    });
  const ruleMoved = (databaseId: string) =>
    read(async () => {
      const answer = await createHeartbeatUpdateTool(dataPool)(runId, {
        heartbeatId: world.visibleHeartbeatId,
        rule: watching(databaseId),
      });
      if (!answer.error) {
        const restored = await createHeartbeatUpdateTool(dataPool)(runId, {
          heartbeatId: world.visibleHeartbeatId,
          rule: daily,
        });
        if (restored.error) throw new Error(`The rule of the visible heartbeat was not restored: ${restored.result}`);
      }
      return heartbeatOutcome(answer);
    });
  const switchedOn = (heartbeatId: string) =>
    read(async () =>
      heartbeatOutcome(await createHeartbeatSetEnabledTool(dataPool)(runId, { heartbeatId, enabled: true })),
    );
  const { system } = f;
  const fired = system
    ? await read(async () => {
        const answer = await createHeartbeatTriggerTool(dataPool)(system.runId, { heartbeatId: system.heartbeatId });
        if (!answer.error)
          await adminPool.query("SELECT graphile_worker.remove_job($1)", [
            manualHeartbeatFireJobKey(system.heartbeatId),
          ]);
        return heartbeatOutcome(answer);
      })
    : null;
  return {
    created: await created(f.database.id),
    ruleMoved: await ruleMoved(f.database.id),
    switched: await switchedOn(f.watchingHeartbeatId),
    fired,
    // The same for the live inline database below the item: it is closed with the item, so it is told the same.
    createdForInline: await created(inlineId),
    ruleMovedToInline: await ruleMoved(inlineId),
    switchedInline: await switchedOn(f.inlineWatchingHeartbeatId),
    // The same requests for a database and a heartbeat that do not exist, which is what the closed ones are told.
    createdForMissing: await created(MISSING_ID),
    switchedMissing: await switchedOn(MISSING_ID),
  };
}

const USER_WRITER: WriterIdentity = { writerKind: "user" };

interface PageWriteCase {
  name: string;
  /** A duplicate and a rename name the subpage; the others name the item that holds the page. */
  onSubpage: boolean;
  /** Whether it leaves the page as it was whatever it answers, so it can be repeated on the app module's own page. */
  repeatable: boolean;
  /** An approval the gateway projects for an agent's call only: no other reader asks for it. */
  agentOnly?: boolean;
  run(docs: DocStore, id: string, reader: DatabaseReader, at: Date): Promise<unknown>;
}

const PAGE_WRITES: PageWriteCase[] = [
  { name: "a new page", onSubpage: false, repeatable: true, run: (docs, id, reader) => docs.ensurePage(id, reader) },
  {
    name: "a new subpage",
    onSubpage: false,
    repeatable: false,
    run: (docs, id, reader) => docs.createSubpage({ parent: { itemId: id }, title: "Child" }, "user", reader),
  },
  {
    name: "an inserted Markdown",
    onSubpage: false,
    repeatable: false,
    run: (docs, id, reader) =>
      docs.insertPageMarkdown(id, { placement: "end", markdown: "Text", origin: "user" }, reader),
  },
  {
    // The page has another etag, which is the replace's own refusal once the page may be written.
    name: "a replaced Markdown",
    onSubpage: false,
    repeatable: true,
    run: (docs, id, reader) =>
      docs.replacePageMarkdown(
        id,
        { markdown: "Text", expectedEtag: "stale", origin: "user", writer: USER_WRITER },
        reader,
      ),
  },
  {
    // The block is not in the page, which is the conversion's own refusal once the page may be written.
    name: "a converted block",
    onSubpage: false,
    repeatable: true,
    run: (docs, id, reader) =>
      docs.convertPageToBlock(
        { parentItemId: id, blockId: MISSING_ID, type: "text", confirmedPageCount: 1 },
        { origin: "user", writer: USER_WRITER },
        reader,
      ),
  },
  {
    name: "a restored version",
    onSubpage: false,
    repeatable: false,
    run: (docs, id, reader, at) => docs.restoreVersion(id, at, reader),
  },
  {
    name: "a duplicate",
    onSubpage: true,
    repeatable: false,
    run: (docs, id, reader) => docs.duplicatePage(id, { origin: "user", locale: "en" }, reader),
  },
  {
    name: "a rename",
    onSubpage: true,
    repeatable: false,
    run: (docs, id, reader) => docs.renamePage({ pageItemId: id, title: "Renamed" }, "user", reader),
  },
  {
    // The approval of an agent's replace, rehearsed before the request is made; the stale etag is the replace's own refusal.
    name: "an approval of a replace",
    onSubpage: false,
    repeatable: true,
    agentOnly: true,
    run: (_docs, id, reader) =>
      inTransaction((client) =>
        computePageReplaceProjection(client, {
          operation: "page.replace",
          input: { itemId: id, markdown: "Text", expectedEtag: "stale" },
          ...(typeof reader === "string" ? { agentProjectItemId: reader } : {}),
        }),
      ),
  },
  {
    name: "an approval of a restore",
    onSubpage: false,
    repeatable: true,
    agentOnly: true,
    run: (_docs, id, reader, at) =>
      inTransaction((client) =>
        computePageRestoreProjection(client, {
          operation: "page.restoreVersion",
          input: { itemId: id, at: at.toISOString() },
          ...(typeof reader === "string" ? { agentProjectItemId: reader } : {}),
        }),
      ),
  },
];

/**
 * The page writes of the three readers on one host page and one subpage, each as what it answered. A world is shared by
 * every surface, so a page that must stay as it is is asked only for the writes that leave a page as it was.
 */
async function pageWritesOn(
  hostId: string,
  subpageId: string,
  which: (write: PageWriteCase) => boolean = () => true,
): Promise<Record<string, Attempt<string>>> {
  const docs = createDocStore(dataPool);
  const readers: Record<string, DatabaseReader> = {
    person: PERSON,
    agent: world.agent.projectItemId,
    external: EXTERNAL,
  };
  const { rows } = await adminPool.query<{ now: Date }>("SELECT clock_timestamp() AS now");
  const at = rows[0]?.now;
  if (!at) throw new Error("The database answered no time");
  const answers: Record<string, Attempt<string>> = {};
  for (const [who, reader] of Object.entries(readers)) {
    for (const write of PAGE_WRITES.filter(which)) {
      if (write.agentOnly === true && who !== "agent") continue;
      answers[`${who}: ${write.name}`] = await read(() =>
        write.run(docs, write.onSubpage ? subpageId : hostId, reader, at).then(() => "accepted"),
      );
    }
  }
  return answers;
}

/** Whether two answers are the same once the ids each names are replaced. */
function sameAnswer(left: Attempt<string>, leftId: string, right: Attempt<string>, rightId: string): boolean {
  if ("ok" in left || "ok" in right) return JSON.stringify(left) === JSON.stringify(right);
  return refusalShape(left, leftId) === refusalShape(right, rightId);
}

// ---------------------------------------------------------------------------------------------------------------
// The channels that tell of an app module's data without reading its databases.

function channelsOf(f: AppModuleLeakData): AppModuleLeakChannels {
  const found = channels.get(f.appModule);
  if (!found) throw new Error(`The channels of ${f.appModule} were not seeded`);
  return found;
}

const ORIGIN_NOT_FOUND = { status: 404, code: "not_found", message: "Item origin not found" };

const originOf = (id: string) => read(() => createItemOriginRouteHandler(dataPool)({ params: { id }, body: null }));

const originSchema = z.object({ body: z.object({ siblings: z.array(z.object({ itemId: z.string() })) }) });

function siblingIdsOf(answer: unknown): string[] {
  return originSchema
    .parse(answer)
    .body.siblings.map((sibling) => sibling.itemId)
    .sort();
}

const journalEntriesSchema = z.array(
  z.looseObject({ id: z.string(), proposalSummary: z.unknown(), openTarget: z.unknown() }),
);

/** The Inbox entries a Journal answer carries: the `inboxItems` of the day item, as the item or the route holds it. */
function journalEntriesOf(answer: unknown): z.infer<typeof journalEntriesSchema> {
  return journalEntriesSchema.parse(answer);
}

/** The id of every request an app module's data was asked about, and of the notification written for it. */
function approvalIdsOf(f: AppModuleLeakData) {
  const { open, ...hidden } = channelsOf(f).approvals;
  return {
    open,
    requests: Object.values(hidden).map(({ id }) => id),
    notifications: Object.values(hidden).map(({ notificationId }) => notificationId),
  };
}

/** What failed at the app module's system project and at the heartbeat of the agent's project that watches its database. */
function raisedOf(f: AppModuleLeakData): AppModuleLeakRaised {
  const found = raised.get(f.appModule);
  if (!found) throw new Error(`What was raised for ${f.appModule} was not seeded`);
  return found;
}

/** The ids of the problems, notifications, runs and tick threads that `raisedOf` names, and of what the control project raised. */
function raisedIdsOfModule(f: AppModuleLeakData) {
  const { project, watching } = raisedOf(f);
  return {
    hidden: raisedIdsOf({ project, heartbeats: [watching] }),
    visible: raisedIdsOf({ project: control.raised, replies: [control.chatReply] }),
  };
}

/** The name the problems of the app module's system project carry as their project. */
function systemProjectNameOf(f: AppModuleLeakData): string {
  const name = systemOf(f).project.properties["name"];
  if (typeof name !== "string" || name === "") throw new Error(`The system project of ${f.appModule} has no name`);
  return name;
}

/** The values of `values` that `answer` names, whichever case it writes them in. */
function namedIn(answer: unknown, values: readonly string[]): string[] {
  const text = LOWER(JSON.stringify(answer));
  return values.filter((value) => text.includes(LOWER(value)));
}

const PUSH_AT = new Date("2026-10-16T14:00:00+02:00");
const PUSH_ENDPOINT = `https://push.example/${randomUUID()}`;

/** The notifications of `ids` a push was sent for when the fan-out job ran for each, with one registration and no earlier delivery. */
async function pushedOf(ids: readonly string[]): Promise<string[]> {
  await adminPool.query("DELETE FROM push_deliveries WHERE tenant_id = $1", [world.tenantId]);
  const sendWebPush = vi.fn<PushSenders["sendWebPush"]>().mockResolvedValue({ outcome: "delivered" });
  const senders = { sendWebPush, sendApns: vi.fn(), now: () => PUSH_AT };
  await inTransaction((client) =>
    upsertWebPushSubscription(client, {
      userId: world.userId,
      sessionId: null,
      endpoint: PUSH_ENDPOINT,
      p256dh: "p256dh-key",
      authSecret: "auth-secret",
    }),
  );
  for (const notificationId of ids) {
    await inTenant(() => handleNotificationFanoutTask(dataPool, { notificationId }, senders));
  }
  return sendWebPush.mock.calls.map(([, payload]) => payload.notificationId).sort();
}

/**
 * The last activity of the `agents` service of the status report before a run starts, and whether the run moves it. The
 * run starts in a transaction that is rolled back, so it is the newest run of the world: it moves the time exactly when
 * it is a run the person may be told of.
 */
async function lastActivityMovedBy(run: {
  projectItemId: string;
  heartbeatId?: string;
  triggeredBy: "supervisor" | "heartbeat";
}) {
  return observed(async (client) => {
    const lastActivity = async (): Promise<string | null> => {
      const { report } = await readSempStatusReport(client);
      const agents = report.services.find((service) => service.key === "agents");
      if (!agents) throw new Error("The status report has no agents service");
      return agents.lastActivityAt;
    };
    const before = await lastActivity();
    await createAgentRun(client, { ...run, task: "Look around" });
    return { before, moved: (await lastActivity()) !== before };
  });
}

/** What the detail of each run counts and lists of its approval requests, and the status it still shows. */
async function runDetailsOf(client: PoolClient, runIds: readonly string[]) {
  const details: Array<{
    displayStatus: string;
    approvals: Awaited<ReturnType<typeof getAgentRunDetail>>["approvals"];
  }> = [];
  for (const runId of runIds) {
    const row = await getAgentRun(client, runId);
    if (row === null) throw new Error(`The run ${runId} does not exist`);
    const { displayStatus, approvals } = await getAgentRunDetail(client, row);
    details.push({ displayStatus, approvals });
  }
  return details;
}

/** What a reference to each request reads as, whether a send accepts it, and whether the history keeps it. */
async function refsToRequestsOf(requestIds: readonly string[]) {
  const refs = requestIds.map((approvalRequestId) => ({ kind: "approvalRequest" as const, approvalRequestId }));
  return {
    contexts: await read(() =>
      inTransaction(async (client) => {
        const contexts: Array<Awaited<ReturnType<typeof readSempRefContext>>> = [];
        for (const ref of refs) contexts.push(await readSempRefContext(client, ref));
        return contexts;
      }),
    ),
    // A refused reference fails the whole send, so each is validated alone.
    accepted: await Promise.all(
      refs.map(
        async (ref) => "ok" in (await read(() => inTransaction((client) => validateSempMessageRefs(client, [ref])))),
      ),
    ),
    history: await read(() =>
      inTransaction(async (client) =>
        (await resolveSempHistoryContexts(client, [refs])).map((page) => (Array.isArray(page) ? page.length : -1)),
      ),
    ),
  };
}

/** What the approval channels tell of the requests of `f`, as the person who owns them reads them. */
async function approvalChannelsOf(f: AppModuleLeakData) {
  const { open, requests, notifications } = approvalIdsOf(f);
  const { decided: decidedRequests, runs: run } = channelsOf(f);
  const decided = [decidedRequests.property.id, decidedRequests.view.id];
  const owner = world.userId;
  const ids = (rows: readonly { id: string }[]): string[] => rows.map(({ id }) => id).sort();
  const page = {
    ownerUserId: owner,
    status: "pending",
    sourceKinds: null,
    search: null,
    order: "asc",
    limit: 100,
  } as const;
  const asked = [open.id, ...requests];
  const answers = await read(() =>
    inTransaction(async (client) => ({
      pending: ids(await listPendingApprovalRequests(client, owner)),
      page: ids((await listApprovalRequestsPage(client, { ...page, cursor: null })).requests),
      queue: ids(await listApprovalRequestsQueue(client, owner, "en")),
      queuePage: ids((await listApprovalRequestsQueuePage(client, { ...page, cursor: null, locale: "en" })).rows),
      count: await countPendingApprovalRequests(client, { ownerUserId: owner, sourceKinds: null }),
      badgeApprovals: (await loadBadgeCounts(dataPool, owner)).pendingApprovals,
      badge: await computeBadgeForUser(dataPool, owner),
      projectPending: (await getProjectAgentSummary(client, world.agent.projectItemId)).attention.pendingApprovals,
      owned: ids(
        (await Promise.all(asked.map((id) => getApprovalRequestForOwner(client, id, owner)))).flatMap((found) =>
          found === null ? [] : [found],
        ),
      ),
      states: ids(await listApprovalRequestStatesByIdsForOwner(client, asked, owner)),
      statesOfAnyOwner: ids(await listApprovalRequestStatesByIds(client, asked)),
      unread: (await listUnreadNotificationsForUser(client, owner))
        .filter(({ kind }) => kind === "approval_pending")
        .map(({ id }) => id)
        .sort(),
      notificationReads: await Promise.all(
        notifications.map(async (id) => (await getNotificationById(client, id)) !== null),
      ),
      // The requests that were approved, whose operation then deleted the property and the view they name.
      decidedPage: ids((await listApprovalRequestsPage(client, { ...page, status: "decided", cursor: null })).requests),
      decidedQueuePage: ids(
        (await listApprovalRequestsQueuePage(client, { ...page, status: "decided", cursor: null, locale: "en" })).rows,
      ),
      decidedOwned: ids(
        (await Promise.all(decided.map((id) => getApprovalRequestForOwner(client, id, owner)))).flatMap((found) =>
          found === null ? [] : [found],
        ),
      ),
      decidedStates: ids(await listApprovalRequestStatesByIdsForOwner(client, decided, owner)),
      // The pending approval a chat thread shows, which names what the request asks to do.
      chatThreads: (
        await listSempThreads(client, {
          kinds: ["chat"],
          subjectInboxItemId: null,
          search: null,
          cursor: null,
          limit: 50,
          locale: "en",
        })
      ).rows.flatMap((row) => (row.pendingApproval === null ? [] : [JSON.stringify(row.pendingApproval)])),
      // The detail of each run that asked: what it counts and lists, and the status that still tells it waits.
      runs: await runDetailsOf(client, [world.agent.runId, run.mcp, run.thread, run.tools]),
    })),
  );
  const decisions = await Promise.all(
    asked.map((id) =>
      observed(
        async (client) =>
          (
            await decideAndEnqueueApprovalRequest(client, {
              approvalRequestId: id,
              decision: "approved",
              decidedByUserId: owner,
            })
          )?.outcome ?? "unknown",
      ),
    ),
  );
  return {
    answers,
    decisions,
    pushed: await pushedOf([open.notificationId, ...notifications]),
    // As the person attaches a reference to each request to a message, reads it and sees it in the history.
    refs: await refsToRequestsOf(asked),
  };
}

/** A version no guidance has, so a save that reaches the stored guidance is refused as a conflict and writes nothing. */
const STALE_GUIDANCE_VERSION = "2000-01-01T00:00:00.000Z";

/**
 * What the routes keyed by a project id (or, for the trigger and the resolution of a drift finding, by the id of one of
 * its heartbeats or findings) answer the signed-in person. The trigger commits the job it queues, so the jobs it left
 * are counted and removed before the next probe. The resolution is asked for a stale version of the guidance, so it
 * ends in a conflict and decides nothing while the project is open.
 */
async function projectIdRoutesOf(projectItemId: string, heartbeatId: string, findingId: string) {
  const params = { id: projectItemId };
  const identity = { user: { id: world.userId, locale: "en" } };
  const trigger = await read(() =>
    createTriggerHeartbeatRouteHandler(dataPool)({ params: { id: heartbeatId }, body: undefined, identity }),
  );
  const jobKey = manualHeartbeatFireJobKey(heartbeatId);
  const queued = (await adminPool.query("SELECT 1 FROM graphile_worker._private_jobs WHERE key = $1", [jobKey])).rows
    .length;
  await adminPool.query("SELECT graphile_worker.remove_job($1)", [jobKey]);
  return {
    guidance: await read(() =>
      createProjectAgentGuidanceReadRouteHandler(dataPool)({ params, body: undefined, identity }),
    ),
    guidanceSave: await read(() =>
      createProjectAgentGuidanceSaveRouteHandler(dataPool)({
        params,
        identity,
        body: {
          sections: { purpose: WRITTEN, allowed: "", notAllowed: "", generalInstructions: "" },
          expectedUpdatedAt: STALE_GUIDANCE_VERSION,
        },
      }),
    ),
    summary: await read(() => createProjectAgentSummaryRouteHandler(dataPool)({ params })),
    heartbeats: await read(() => createProjectHeartbeatsRouteHandler(dataPool)({ params, identity })),
    driftRead: await read(() => createProjectGuidanceDriftReadRouteHandler(dataPool)({ params })),
    driftResolve: await read(() =>
      createResolveGuidanceDriftFindingRouteHandler(dataPool)({
        params: { id: findingId },
        body: { choice: "dismiss", expectedGuidanceUpdatedAt: STALE_GUIDANCE_VERSION },
        identity,
      }),
    ),
    trigger,
    queued,
  };
}

/**
 * The heartbeats of the app module that a change to the items of `databaseId` announces itself to. The jobs this call
 * queued, and no earlier one, are read back in a transaction that is rolled back.
 */
function announcedTo(f: AppModuleLeakData, databaseId: string): Promise<Attempt<string[]>> {
  return observed(async (client) => {
    const queued = async () => {
      const { rows } = await client.query<{ id: string; heartbeat_id: string }>(
        `SELECT id::text, payload -> 'payload' ->> 'heartbeatId' AS heartbeat_id FROM graphile_worker._private_jobs
          WHERE payload -> 'payload' ->> 'heartbeatId' = ANY($1::text[])`,
        [f.heartbeatIds],
      );
      return rows;
    };
    const before = new Set((await queued()).map((job) => job.id));
    await triggerOnItemEventHeartbeats(client, databaseId, "create", MISSING_ID);
    return (await queued())
      .filter((job) => !before.has(job.id))
      .map((job) => job.heartbeat_id)
      .sort();
  });
}

/** The text a speaker of the fixture's transcript says, which a closed route may not tell. */
const TRANSCRIPT_SPOKEN = "Let us start with the budget of the leak matrix.";

/** What the transcript routes need beyond the fixture's transcript: its words, its meeting notes and an Event it is of. */
interface TranscriptRoutesWorld {
  eventId: string;
  eventName: string;
}

let transcriptRoutesWorld: TranscriptRoutesWorld | null = null;

function transcriptRoutesOf(): TranscriptRoutesWorld {
  if (!transcriptRoutesWorld) throw new Error("The transcript routes were not given an Event to read");
  return transcriptRoutesWorld;
}

/**
 * Gives the fixture's transcript what the pipeline writes (the link to the file it was made from, the segments and the
 * meeting notes) and an Event it belongs to, once and while the app module is on, through the production writes. The
 * link and the automation row the fixture already holds are what a rerun needs, so a rerun that is not refused would
 * queue the transcription and answer 202.
 */
async function giveTranscriptRoutesContent(f: AppModuleLeakData): Promise<TranscriptRoutesWorld> {
  if (transcriptRoutesWorld) return transcriptRoutesWorld;
  const eventName = `Leak transcript event ${randomUUID().slice(0, 8)}`;
  await inTransaction((client) =>
    updateItemWithClient(
      client,
      {
        databaseId: f.database.id,
        itemId: f.item.id,
        propertiesPatch: { link: transcriptionSourceLink(f.filesItem.id) },
      },
      { allowedSystemKeys: ["link"], systemOwnerProcess: TRANSCRIPTION_OWNER_PROCESS },
    ),
  );
  await inTransaction((client) =>
    writeTranscriptContent(client, f.database.id, f.item.id, {
      segments: [{ speaker: "SPEAKER_00", text: TRANSCRIPT_SPOKEN, startsAt: 0, endsAt: 3 }],
      meetingNotes: {
        title: f.title,
        summary: "{SPEAKER_00} opens the budget.",
        shortSummary: "{SPEAKER_00} opens the budget.",
        decisions: [],
        actionItems: [{ text: "Send the budget", ownerSpeaker: "SPEAKER_00", due: null, startsAt: 0 }],
      },
    }),
  );
  const event = await inTenant(() =>
    world.chokePoint.createItem({ databaseId: world.events.id, properties: { name: eventName, date: "2026-03-03" } }),
  );
  const eventProperty = await inTenant(() => world.chokePoint.getPropertyByKey(f.database.id, "event"));
  if (!eventProperty) throw new Error("Transcripts has no event relation");
  await inTenant(() =>
    world.chokePoint.createRelation({
      relationPropertyId: eventProperty.id,
      callerItemId: f.item.id,
      targetItemId: event.id,
    }),
  );
  transcriptRoutesWorld = { eventId: event.id, eventName };
  return transcriptRoutesWorld;
}

const transcriptIdentity = () => ({ user: { id: world.userId, locale: "en" } });
const transcriptUrl = (path: string) => ({ req: { url: path }, identity: transcriptIdentity() });

/** What every probe of the transcript routes is asked while the app module is off: the same refusal as a missing id. */
const TRANSCRIPT_NOT_FOUND = { status: 404, code: "not_found" };

const SURFACES: Surface[] = [
  defineSurface({
    name: "the person's generic reads",
    observe: async (f) => ({
      ...(await genericReads({ reader: PERSON }, f)),
      breadcrumbs: await read(() => world.chokePoint.getItemPath(f.item.id, undefined, PERSON)),
      satellitePaths: {
        filesItem: await read(() => world.chokePoint.getItemPath(f.filesItem.id, undefined, PERSON)),
        systemProject: f.system
          ? await read(() => world.chokePoint.getItemPath(systemOf(f).project.id, undefined, PERSON))
          : null,
        pageBelowSatellite: await read(async () =>
          (await world.chokePoint.getItemPath(f.satelliteSubpageId, undefined, PERSON)).map((item) => item.id),
        ),
      },
      schema: await attempt(() =>
        inTransaction((client) =>
          generateSchemaProjection(client, new ModuleRegistry(() => new Set()), { person: true, now: NOW }),
        ),
      ),
      searches: await searchesOf(f, { humanActor: true }),
      libraryLocate: await observed(async (client) => (await locateLibraryItem(client, f.item.id)).id),
    }),
    shows: (f) => [
      f.database.id,
      f.item.id,
      f.title,
      ...(f.text === null ? [] : [f.text]),
      f.view.id,
      f.relationProperty.id,
      f.filesItem.id,
      ...(f.system ? [f.system.project.id] : []),
      f.pageText,
      f.subpageText,
    ],
    echoes: (f) => [f.database.id, f.item.id, f.view.id, f.subpage.id],
    expectClosed: (closed, open, f) => {
      expectGenericReadsClosed(closed, open, f, "person");
      expect(failureOfAttempt(closed.breadcrumbs)).toMatchObject(REFUSALS.person);
      // A satellite has no path: it answers as an item that does not exist, which is an empty chain.
      expect(closed.satellitePaths).toMatchObject({ filesItem: { ok: [] } });
      if (f.system) expect(closed.satellitePaths.systemProject).toEqual({ ok: [] });
      expect(okOf(open.satellitePaths.filesItem).map((item) => item.id)).toEqual([f.filesItem.id]);
      // A page below one is hidden with it and has no path either.
      expect(open.satellitePaths.pageBelowSatellite).toEqual({ ok: [f.filesItem.id, f.satelliteSubpageId] });
      expect(closed.satellitePaths.pageBelowSatellite).toEqual({ ok: [] });
      // The schema no longer lists the database or the relation properties that point into it.
      const databases = okOf(closed.schema).databases.map((database) => database.databaseId);
      expect(databases).not.toContain(f.database.id);
      expect(databases).toHaveLength(
        okOf(open.schema).databases.length - f.databases.length - f.liveInlineDatabases.length,
      );
      expectSearchClosed(closed.searches, open.searches, f);
      // The Library's locate finds the item of a Library app module, and answers as a missing item once it is off.
      const notFound = { status: 404, code: "not_found", message: "Item not found" };
      if (LIBRARY_APP_MODULES.includes(f.appModule)) {
        expect(open.libraryLocate).toEqual({ ok: f.database.id });
      } else {
        expect(failureOfAttempt(open.libraryLocate)).toMatchObject(notFound);
      }
      expect(failureOfAttempt(closed.libraryLocate)).toMatchObject(notFound);
    },
  }),

  defineSurface({
    name: "the Overview summary",
    observe: () => read(() => getOverviewSummary(dataPool, { ownerUserId: world.userId })),
    shows: (f) => [f.database.id],
    expectClosed: (closed, open, f) => {
      const [closedSummary, openSummary] = [okOf(closed), okOf(open)];
      expect(closedSummary.collections).toHaveLength(openSummary.collections.length - f.databases.length);
      // The pending proposal cards of the app module (one into its database, one into the page of its item's subpage,
      // one into the page below its satellite, the sibling of a split card, and the proposed card of its item's entry
      // on the Journal day), the pending request of an MCP run that deletes its item (an approval card) and its
      // automation problem are not counted.
      expect(closedSummary.inboxPending).toBe(openSummary.inboxPending - 6);
      // The problems that a failed heartbeat, run or guidance finding of its system project raised are not counted either.
      expect(closedSummary.problemCount).toBe(
        openSummary.problemCount - 1 - raisedIdsOfModule(f).hidden.activeProblems.length,
      );
    },
  }),

  defineSurface({
    name: "an agent run's reads and its schema projection",
    observe: async (f) => {
      const agent = { projectItemId: world.agent.projectItemId, runId: world.agent.runId };
      // A per-turn allowance opens an item the project could not read, but not an item of a closed database.
      await inTransaction((client) =>
        allowItemsForTurn(client, agent.runId, [f.item.id, f.subpage.id, f.filesItem.id, f.trashedItem.id]),
      );
      try {
        return {
          reads: await genericReads({ reader: agent.projectItemId, agent }, f),
          schema: await attempt(() =>
            inTransaction((client) =>
              generateSchemaProjection(client, new ModuleRegistry(() => new Set()), {
                agentProjectItemId: agent.projectItemId,
                now: NOW,
              }),
            ),
          ),
          searches: await searchesOf(f, { agentProjectItemId: agent.projectItemId }),
        };
      } finally {
        await inTransaction((client) => clearForRun(client, agent.runId));
      }
    },
    shows: (f) => [
      f.database.id,
      f.item.id,
      f.title,
      f.view.id,
      f.relationProperty.id,
      ...(f.system ? [f.system.project.id] : []),
      f.pageText,
    ],
    // A refusal names the database it refuses, as it does for a sensitive database the project may not read.
    echoes: (f) => [f.database.id, f.item.id, f.view.id, f.subpage.id],
    expectClosed: ({ reads, schema, searches }, open, f) => {
      expectGenericReadsClosed(reads, open.reads, f, "agent");
      expectSearchClosed(searches, open.searches, f);
      const databases = okOf(schema).databases.map((database) => database.databaseId);
      expect(databases).not.toContain(f.database.id);
      expect(databases).toHaveLength(
        okOf(open.schema).databases.length - f.databases.length - f.liveInlineDatabases.length,
      );
    },
  }),

  defineSurface({
    name: "an external /mcp client's reads",
    observe: async (f) => ({
      reads: await genericReads({ reader: EXTERNAL }, f),
      schema: await attempt(() =>
        inTransaction((client) =>
          generateSchemaProjection(client, new ModuleRegistry(() => new Set()), { externalClient: true, now: NOW }),
        ),
      ),
    }),
    shows: (f) => [
      f.database.id,
      f.item.id,
      f.title,
      f.view.id,
      f.relationProperty.id,
      ...(f.system ? [f.system.project.id] : []),
      f.pageText,
    ],
    echoes: (f) => [f.database.id, f.item.id, f.view.id, f.subpage.id],
    expectClosed: ({ reads, schema }, open, f) => {
      expectGenericReadsClosed(reads, open.reads, f, "external");
      const databases = okOf(schema).databases.map((database) => database.databaseId);
      expect(databases).not.toContain(f.database.id);
      expect(databases).toHaveLength(
        okOf(open.schema).databases.length - f.databases.length - f.liveInlineDatabases.length,
      );
    },
  }),

  defineSurface({
    name: "requested writes",
    observe: async (f) => {
      const before = await storedState();
      const relation = {
        relationPropertyId: f.relationProperty.id,
        callerItemId: world.person.id,
        targetItemId: f.item.id,
      };
      const filesProjects = await inTenant(() => world.chokePoint.getPropertyByKey(world.files.id, "projects"));
      if (!filesProjects) throw new Error("Files has no projects relation");
      const peopleProjects = await inTenant(() => world.chokePoint.getPropertyByKey(world.people.id, "projects"));
      if (!peopleProjects) throw new Error("People has no projects relation");
      // Edges written from the other end: from the item through the property of its own database (a property of the
      // closed database), and from a Person to the system project, whose two databases are open.
      const fromItem = {
        relationPropertyId: f.backProperty.id,
        callerItemId: f.item.id,
        targetItemId: world.person.id,
      };
      const toSystemProject = f.system
        ? {
            relationPropertyId: peopleProjects.id,
            callerItemId: f.holder.id,
            targetItemId: f.system.project.id,
          }
        : null;
      const writes: Record<string, Record<string, Attempt<string>>> = {};
      for (const [who, writer] of Object.entries(requestingWriters())) {
        const accepted = () => "accepted";
        writes[who] = {
          create: await observed((client) =>
            createItemWithClient(
              client,
              { databaseId: f.database.id, properties: { name: WRITTEN } },
              { writer, queueAffinity },
            ).then(accepted),
          ),
          update: await observed((client) =>
            updateItemWithClient(
              client,
              { databaseId: f.database.id, itemId: f.item.id, propertiesPatch: { name: WRITTEN } },
              { writer, queueAffinity },
            ).then(accepted),
          ),
          trash: await observed((client) =>
            itemDeleteWithClient(client, f.database.id, f.item.id, { queueAffinity, writer }).then(accepted),
          ),
          restore: await observed((client) =>
            restoreItemWithClient(client, f.database.id, f.trashedItem.id, queueAffinity, world.userId, writer).then(
              accepted,
            ),
          ),
          relate: await observed((client) =>
            createRelationWithClient(client, relation, undefined, writer).then(accepted),
          ),
          unrelate: await observed((client) =>
            deleteRelationWithClient(client, relation, undefined, writer).then(accepted),
          ),
          // The satellites sit in open databases, so only what the app module hides about them refuses these.
          replaySatellite: await observed((client) =>
            createItemWithClient(
              client,
              {
                databaseId: world.files.id,
                idempotencyKey: f.filesIdempotencyKey,
                properties: { name: WRITTEN, type: "png" },
              },
              { writer, queueAffinity },
            ).then(accepted),
          ),
          updateSatellite: await observed((client) =>
            updateItemWithClient(
              client,
              { databaseId: world.files.id, itemId: f.filesItem.id, propertiesPatch: { name: WRITTEN } },
              { writer, queueAffinity },
            ).then(accepted),
          ),
          ...(f.system
            ? {
                updateSystemProject: await observed((client) =>
                  updateItemWithClient(
                    client,
                    {
                      databaseId: world.projects.id,
                      itemId: systemOf(f).project.id,
                      propertiesPatch: { name: WRITTEN },
                    },
                    { writer, queueAffinity },
                  ).then(accepted),
                ),
              }
            : {}),
          relateSatellite: await observed((client) =>
            createRelationWithClient(
              client,
              {
                relationPropertyId: filesProjects.id,
                callerItemId: f.filesItem.id,
                targetItemId: world.agent.projectItemId,
              },
              undefined,
              writer,
            ).then(accepted),
          ),
          restoreSatellite: await observed((client) =>
            restoreItemWithClient(
              client,
              world.files.id,
              f.trashedFilesItem.id,
              queueAffinity,
              world.userId,
              writer,
            ).then(accepted),
          ),
          trashSatellite: await observed((client) =>
            itemDeleteWithClient(client, world.files.id, f.filesItem.id, { queueAffinity, writer }).then(accepted),
          ),
          updateEdgeMetadata: await observed((client) =>
            updateRelationWithClient(client, { ...relation, metadata: { note: WRITTEN } }, undefined, writer).then(
              accepted,
            ),
          ),
          createEdgeIfAbsent: await observed((client) =>
            createRelationIfAbsentWithClient(client, relation, undefined, writer).then(accepted),
          ),
          setRelation: await observed((client) => setRelationWithClient(client, relation, writer).then(accepted)),
          unlinkLink: await observed((client) =>
            changeValueLinkWithClient(client, { itemId: f.item.id, propertyKey: "name" }, "unlink", writer).then(
              accepted,
            ),
          ),
          relinkLink: await observed((client) =>
            changeValueLinkWithClient(client, { itemId: f.item.id, propertyKey: "name" }, "relink", writer).then(
              accepted,
            ),
          ),
          unlinkSatelliteLink: await observed((client) =>
            changeValueLinkWithClient(client, { itemId: f.filesItem.id, propertyKey: "name" }, "unlink", writer).then(
              accepted,
            ),
          ),
          relinkSatelliteLink: await observed((client) =>
            changeValueLinkWithClient(client, { itemId: f.filesItem.id, propertyKey: "name" }, "relink", writer).then(
              accepted,
            ),
          ),
          relateFromItem: await observed((client) =>
            createRelationWithClient(client, fromItem, undefined, writer).then(accepted),
          ),
          unrelateFromItem: await observed((client) =>
            deleteRelationWithClient(client, fromItem, undefined, writer).then(accepted),
          ),
          ...(toSystemProject
            ? {
                relateSystemProject: await observed((client) =>
                  createRelationWithClient(client, toSystemProject, undefined, writer).then(accepted),
                ),
                unrelateSystemProject: await observed((client) =>
                  deleteRelationWithClient(client, toSystemProject, undefined, writer).then(accepted),
                ),
              }
            : {}),
          // A relink of a Person's link follows the edge the other Person has into the database.
          relinkRelationLink: await observed((client) =>
            changeValueLinkWithClient(
              client,
              { itemId: f.holder.id, propertyKey: f.relationProperty.key },
              "relink",
              writer,
            ).then(accepted),
          ),
          ...(await hangingWrites(f, writer)),
          ...(await projectedRequests(f, who, relation, filesProjects.id)),
        };
      }
      return {
        writes,
        heartbeats: await heartbeatWritesOf(f),
        unchanged: JSON.stringify(await storedState()) === JSON.stringify(before),
      };
    },
    shows: () => [],
    echoes: (f) => [
      f.database.id,
      f.item.id,
      f.filesItem.id,
      f.trashedFilesItem.id,
      ...(f.system ? [f.system.project.id, f.system.heartbeatId] : []),
      f.watchingHeartbeatId,
      f.inlineWatchingHeartbeatId,
      f.subpage.id,
      f.trashedSubpage.id,
      f.satelliteSubpageId,
      ...f.deepPages.map(({ page }) => page.id),
      ...f.liveInlineDatabases.flatMap(({ hostItemId, database, item }) => [hostItemId, database.id, item.id]),
    ],
    expectClosed: (closed, open, f) => {
      const answers = (observation: typeof open) =>
        Object.values(observation.writes).flatMap((byWriter) => Object.entries(byWriter));
      const countsOf = (observation: typeof open) =>
        Object.fromEntries(
          Object.entries(observation.writes).map(([who, byName]) => [who, Object.keys(byName).length]),
        );
      // Every writer asks for each of these; a person's request also reaches the projections that name no agent project.
      // The three writes that name the system project are asked only where the app module has one.
      const noSystemProject = f.system === null ? 3 : 0;
      expect(countsOf(open)).toEqual({
        person: 61 - noSystemProject,
        agentRun: 56 - noSystemProject,
        externalClient: 51 - noSystemProject,
      });
      expect(countsOf(closed)).toEqual(countsOf(open));
      for (const [name, answer] of answers(open)) {
        expect(answer, name).toEqual(
          name in OPEN_REFUSALS ? { error: expect.objectContaining(OPEN_REFUSALS[name]) } : { ok: "accepted" },
        );
      }
      for (const [name, answer] of answers(closed)) {
        expect(failureOfAttempt(answer), name).toMatchObject({ status: 403, code: "app_module_disabled" });
      }
      expect(JSON.stringify(closed)).not.toContain(WRITTEN);
      // Nothing was written, while the app module was on or off.
      expect([open.unchanged, closed.unchanged]).toEqual([true, true]);
      // The heartbeat tools: allowed while the app module is on, and told what a missing database or heartbeat is told.
      for (const [name, answer] of Object.entries(open.heartbeats)) {
        if (name.endsWith("Missing") || name.endsWith("ForMissing")) continue;
        if (name === "fired" && f.system === null) continue;
        expect(answer, name).toEqual({ ok: "accepted" });
      }
      const missingDatabase = failureOfAttempt(closed.heartbeats.createdForMissing).message;
      expect(missingDatabase).toBe("'rule.databaseId' does not reference an existing database");
      for (const name of ["created", "ruleMoved", "createdForInline", "ruleMovedToInline"] as const)
        expect(failureOfAttempt(closed.heartbeats[name]).message, name).toBe(missingDatabase);
      for (const [answer, heartbeatId] of [
        [closed.heartbeats.switched, f.watchingHeartbeatId],
        [closed.heartbeats.switchedInline, f.inlineWatchingHeartbeatId],
      ] as const) {
        expect(refusalShape(answer, heartbeatId)).toBe(refusalShape(closed.heartbeats.switchedMissing, MISSING_ID));
      }
      if (f.system) {
        expect(refusalShape(closed.heartbeats.fired ?? failedProbe("fired"), f.system.heartbeatId)).toBe(
          refusalShape(closed.heartbeats.switchedMissing, MISSING_ID),
        );
      } else {
        expect(closed.heartbeats.fired).toBeNull();
      }
    },
  }),

  defineSurface({
    name: "the membership writes of a curated view",
    observe: async (f) => {
      const writes: Record<string, Record<string, MembershipAttempt>> = {};
      for (const [who, reader] of Object.entries(MEMBERSHIP_READERS)) writes[who] = await membershipWritesOf(f, reader);
      return { writes };
    },
    shows: () => [],
    // A refusal names the item the request named, never the database it lies in.
    echoes: (f) => [
      f.item.id,
      f.trashedItem.id,
      ...(f.system ? [f.system.project.id] : []),
      f.filesItem.id,
      f.trashedFilesItem.id,
      f.subpage.id,
      f.satelliteSubpageId,
      inlineTargetOf(f).item.id,
    ],
    expectClosed: (closed, open, f) => {
      const attempts = (observation: typeof open) =>
        Object.values(observation.writes).flatMap((byWriter) => Object.entries(byWriter));
      const countsOf = (observation: typeof open) =>
        Object.fromEntries(
          Object.entries(observation.writes).map(([who, byName]) => [who, Object.keys(byName).length]),
        );
      // Four adds, and a removal and a move of each of the members (five, or four without a system project), asked by
      // each reader.
      const total = f.system ? 14 : 12;
      expect(countsOf(open)).toEqual({ person: total, agentRun: total, externalClient: total });
      expect(countsOf(closed)).toEqual(countsOf(open));
      for (const [name, { answer }] of attempts(open)) expect(answer, name).toEqual({ ok: "accepted" });
      // An accepted add of an item that is no member yet changes the members, so the probe sees a change when there is one.
      for (const byName of Object.values(open.writes)) expect(byName["add:subpage"]?.changed).toBe(true);
      for (const [name, { answer, changed }] of attempts(closed)) {
        expect(failureOfAttempt(answer), name).toMatchObject({ status: 403, code: "app_module_disabled" });
        // A refused write left the members as they were.
        expect(changed, name).toBe(false);
      }
    },
  }),

  defineSurface({
    name: "the trash list",
    observe: async (f) => ({
      // The items of the app module that the purge sweep would take up first, were they old enough.
      candidates: await read(async () => {
        const found = await inTransaction((client) => findItemsDeletedBefore(client, new Date()));
        return found
          .map((item) => item.id)
          .filter((id) => trashedIdsOf(f).includes(id))
          .sort();
      }),
      list: await read(() =>
        createTrashItemsRouteHandler(dataPool)({
          req: { url: "/api/trash/items" },
          identity: { user: { id: "reader", locale: "en" } },
        }),
      ),
      account: await read(() => getProfileAccountSummary(dataPool, { userId: world.userId })),
      // The archived inline database the item owns is listed by the databases the trash holds.
      databases: await read(() => createTrashDatabasesRouteHandler(dataPool)()),
    }),
    shows: (f) => [...trashedIdsOf(f), ...inlineDatabasesOf(f).flatMap(({ id, name }) => [id, name])],
    expectClosed: (closed, open, f) => {
      const trashed = trashedIdsOf(f).length;
      expect(okOf(open.candidates)).toHaveLength(trashed);
      expect(closed.candidates).toEqual({ ok: [] });
      const [closedList, openList] = [bodyOf(trashListSchema, closed.list), bodyOf(trashListSchema, open.list)];
      // What the app module left in the trash is neither listed nor counted.
      expect(closedList.totalCount).toBe(openList.totalCount - trashed);
      expect(closedList.items).toHaveLength(openList.items.length - trashed);
      expect(okOf(closed.account).trashItems).toBe(okOf(open.account).trashItems - trashed);
      // A Person in the trash lists the rollups over the item and over an inline database below it as they are while the
      // app module is on, and as hidden values while it is off.
      const rollupsOf = (list: typeof openList) =>
        list.items.find((entry) => entry.item.id === f.trashedPerson.id)?.item.computed;
      for (const rollup of [f.rollupProperty, f.inlineRelation.rollupProperty]) {
        expect(rollupsOf(openList)?.[rollup.key], rollup.key).toBe(1);
        expect(rollupsOf(closedList)?.[rollup.key], rollup.key).toEqual({ value: null, hidden: true });
      }
      // Nor are the archived databases below the item, below its subpage, below a satellite and below a page of one.
      const [closedDatabases, openDatabases] = [
        bodyOf(trashDatabasesSchema, closed.databases),
        bodyOf(trashDatabasesSchema, open.databases),
      ];
      const inlineIds = inlineDatabasesOf(f).map(({ id }) => id);
      expect(inlineIds).toHaveLength(f.system ? 7 : 6);
      for (const id of inlineIds) {
        expect(openDatabases.databases.map((database) => database.id)).toContain(id);
        expect(closedDatabases.databases.map((database) => database.id)).not.toContain(id);
      }
      expect(closedDatabases.totalCount).toBe(openDatabases.totalCount - inlineIds.length);
      expect(okOf(closed.account).trashDatabases).toBe(okOf(open.account).trashDatabases - inlineIds.length);
    },
    whileClosed: async (f) => {
      const ids = trashedIdsOf(f);
      const inlineIds = inlineDatabasesOf(f).map(({ id }) => id);
      const restored = bodyOf(
        restoreSchema,
        await read(() =>
          createTrashRestoreRouteHandler(dataPool)({
            body: { itemIds: ids, databaseIds: [f.database.id, ...inlineIds] },
            identity: { user: { id: world.userId } },
          }),
        ),
      );
      expect(restored.results).toEqual([
        { id: f.database.id, kind: "database", status: "not_found" },
        ...inlineIds.map((id) => ({ id, kind: "database", status: "not_found" })),
        ...ids.map((id) => ({ id, kind: "item", status: "not_found" })),
      ]);
      for (const id of inlineIds) expect(await databaseState(id), id).toBe("archived");

      // Two trashed things of open databases stand for the sweeps: they are purged, and the app module's are not.
      const controlItem = await inTenant(() =>
        world.chokePoint.createItem({
          databaseId: world.people.id,
          properties: { name: `Control trash ${f.appModule}` },
        }),
      );
      await inTenant(() => world.chokePoint.softDeleteItem(world.people.id, controlItem.id));
      const agedControl = await adminPool.query(
        "UPDATE items SET deleted_at = now() - interval '31 days' WHERE id = $1",
        [controlItem.id],
      );
      expect(agedControl.rowCount).toBe(1);
      const controlDatabase = await inTenant(async () => {
        const created = await world.chokePoint.createDatabase({
          name: `Control notes ${f.appModule}`,
          parentItemId: f.holder.id,
        });
        return world.chokePoint.archiveDatabase(created.id);
      });

      const purged = await agedPastRetention(ids, async () => {
        // The sweep does not offer the items as candidates, and a purge asked for one by its id leaves it alone too.
        const swept = await inTenant(() => purgeExpiredTrash(dataPool, fakeStorage()));
        const asked = await Promise.all(
          ids.map((id) => inTenant(() => world.chokePoint.purgeExpiredTrashSubtree(id, new Date()))),
        );
        expect(asked).toEqual(ids.map(() => ({ purgedItemIds: [], blobStorageKeys: [] })));
        return swept;
      });
      expect([purged, await stillPresent([controlItem.id]), await stillPresent(ids)]).toEqual([1, [], [...ids].sort()]);

      // The archived database below the item stays through the sweep of the databases, as the one of an open item goes.
      const sweptDatabases = await purgeDeadlinePassed([...inlineIds, controlDatabase.id], () =>
        inTenant(() => purgeExpiredArchivedDatabases(dataPool, fakeStorage())),
      );
      expect([sweptDatabases, await databaseState(controlDatabase.id)]).toEqual([1, "purged"]);
      for (const id of inlineIds) expect(await databaseState(id), id).toBe("archived");
    },
  }),

  defineSurface({
    name: "the blob read",
    observe: async (f) => ({
      held: await read(() =>
        inTransaction(async (client) => {
          const inlineBlobs = [];
          for (const { host, blobId } of f.blobInlineDatabases) {
            inlineBlobs.push({ host, held: await isBlobHeldOnlyByHiddenItems(client, blobId) });
          }
          return {
            moduleBlob: f.blobId === null ? null : await isBlobHeldOnlyByHiddenItems(client, f.blobId),
            filesBlob: await isBlobHeldOnlyByHiddenItems(client, f.filesBlobId),
            inlineFileBlob: await isBlobHeldOnlyByHiddenItems(client, f.inlineFile.blobId),
            inlineBlobs,
          };
        }),
      ),
      fileName: await read(() =>
        inTransaction((client) =>
          findFileItemByBlobId(client, world.files.id, f.filesBlobId, { hideSatellites: true }),
        ),
      ),
      inlineFileName: await read(() =>
        inTransaction((client) =>
          findFileItemByBlobId(client, world.files.id, f.inlineFile.blobId, { hideSatellites: true }),
        ),
      ),
    }),
    shows: (f) => [f.filesItem.id, f.filesTitle, f.inlineFile.item.id, f.inlineFile.title],
    expectClosed: ({ held, fileName, inlineFileName }, open, f) => {
      // The blobs only hidden items hold are served as a blob that does not exist, and the file is not named.
      // That includes the blob an item of an inline database below the app module's item holds, and the one below a
      // satellite (the Files item that only the app module links to).
      const inlineBlobs = (isHeld: boolean) => f.blobInlineDatabases.map(({ host }) => ({ host, held: isHeld }));
      expect(inlineBlobs(false).map(({ host }) => host)).toEqual(["item", "satellite"]);
      expect(okOf(open.held)).toEqual({
        moduleBlob: f.blobId === null ? null : false,
        filesBlob: false,
        inlineFileBlob: false,
        inlineBlobs: inlineBlobs(false),
      });
      expect(okOf(held)).toEqual({
        moduleBlob: f.blobId === null ? null : true,
        filesBlob: true,
        inlineFileBlob: true,
        inlineBlobs: inlineBlobs(true),
      });
      expect(fileName).toEqual({ ok: null });
      // The Files item that is linked to inline databases below the item only is a satellite, so it names no file either.
      expect(okOf(open.inlineFileName)?.id).toBe(f.inlineFile.item.id);
      expect(inlineFileName).toEqual({ ok: null });
    },
  }),

  defineSurface({
    name: "the Semp ref context",
    observe: async (f) => ({
      contexts: await Promise.all(
        f.semp.refs.map((ref) => read(() => inTransaction((client) => readSempRefContext(client, ref)))),
      ),
      agentContexts: await Promise.all(
        f.semp.refs.map((ref) =>
          read(() =>
            inTransaction((client) =>
              readSempRefContext(client, ref, { agentProjectItemId: world.agent.projectItemId }),
            ),
          ),
        ),
      ),
      history: await read(async () => {
        const page = await inTransaction((client) => listSempThreadMessages(client, f.semp.threadId, 50, null));
        return page.rows.map(({ role, text, context }) => ({ role, text, context }));
      }),
      // The cards of the items the reply changed, which name an item and resolve its label and values.
      changeCards: await read(async () => {
        const page = await inTransaction((client) => listSempThreadMessages(client, f.semp.threadId, 50, null));
        const reply = page.rows.find((row) => row.id === f.semp.replyMessageId);
        if (!reply) throw new Error("The reply of the thread is not in its history");
        return (reply.changes ?? []).map((change) => ({ itemId: change.itemId, label: change.resolved.label }));
      }),
      validated: await read(() => inTransaction((client) => validateSempMessageRefs(client, f.semp.refs))),
      // The Person, whom the app module's system project is related to.
      personRef: await read(() =>
        inTransaction((client) =>
          readSempRefContext(client, { kind: "item", itemId: world.person.id, databaseId: world.people.id }),
        ),
      ),
      // The Inbox item the card was recognized from, which no app module hides, and the card it is related to.
      inboxSource: await read(() =>
        inTransaction(async (client) => {
          const inbox = await getDatabaseByModuleId(client, INBOX_MODULE_ID);
          if (!inbox) throw new Error("The Inbox database was not seeded");
          return readSempRefContext(client, { kind: "item", itemId: f.card.sourceId, databaseId: inbox.id });
        }),
      ),
    }),
    shows: (f) => [
      f.item.id,
      f.title,
      ...(f.system ? [f.system.project.id] : []),
      f.filesItem.id,
      f.pageText,
      f.card.cardId,
    ],
    echoes: (f) => f.semp.refs.flatMap((ref) => ("itemId" in ref ? [ref.itemId] : [])),
    expectClosed: ({ contexts, agentContexts, history, validated, inboxSource, personRef, changeCards }, open, f) => {
      // Every reference to an item the app module hides reads as an item that no longer exists.
      for (const answer of [...contexts, ...agentContexts]) expect(answer).toEqual({ ok: null });
      // The Inbox item is still read, without the card that writes to the app module.
      expect(okOf(open.inboxSource)).not.toBeNull();
      expect(okOf(inboxSource)).not.toBeNull();
      // The Person is still read, without the system project of the app module among the projects it names.
      const projectNames = (answer: typeof personRef) =>
        relationNamesSchema.parse(okOf(answer)).details.relations.projects?.names ?? [];
      expect(projectNames(personRef)).toHaveLength(projectNames(open.personRef).length - (f.system ? 1 : 0));
      expect(okOf(history).filter(({ role }) => role === "user")).toEqual([
        { role: "user", text: `Look at ${f.appModule}`, context: [] },
      ]);
      expect(failureOfAttempt(validated)).toMatchObject({ status: 400, code: "validation_failed" });
      // The reply's cards for the app module's items, live and trashed, are left out, and the one for a Person stays.
      const cardIds = (answer: typeof changeCards) =>
        okOf(answer)
          .map((card) => card.itemId)
          .sort();
      expect(cardIds(open.changeCards)).toEqual([...f.semp.changedItemIds].sort());
      expect(cardIds(changeCards)).toEqual([world.person.id]);
    },
    whileClosed: async (f) => {
      // Nothing stored was changed: the message still carries every reference.
      const { rows } = await adminPool.query<{ context: unknown }>(
        "SELECT context FROM semp_messages WHERE tenant_id = $1 AND thread_id = $2 AND role = 'user'",
        [world.tenantId, f.semp.threadId],
      );
      expect(rows.map((row) => row.context)).toEqual([f.semp.refs]);
    },
  }),

  defineSurface({
    name: "the heartbeat listing",
    observe: async (f) => {
      const list = createHeartbeatListTool(dataPool);
      const history = createHeartbeatHistoryTool(dataPool);
      return {
        chatRun: await read(() => list(world.agent.chatRunId, {})),
        projectRun: await read(() => list(world.agent.runId, {})),
        systemProjectRun: f.system ? await read(() => list(systemOf(f).runId, {})) : null,
        history: await read(() => history(world.agent.chatRunId, { heartbeatId: f.watchingHeartbeatId })),
        inlineHistory: await read(() => history(world.agent.chatRunId, { heartbeatId: f.inlineWatchingHeartbeatId })),
        // The sweep selects what is due; it is asked in a transaction that is rolled back.
        swept: await observed(async (client) =>
          (await sweepDueHeartbeats(client)).fired.map((fired) => fired.id).sort(),
        ),
        // A change to the database announces itself to the heartbeats that watch it. The jobs this call queued, and no
        // earlier one, are read back in the transaction that is rolled back.
        triggered: await announcedTo(f, f.database.id),
        // The same for the live inline database below the item, which no app module owns.
        triggeredInline: await announcedTo(f, inlineTargetOf(f).database.id),
      };
    },
    shows: (f) => [f.watchingHeartbeatId, f.inlineWatchingHeartbeatId, ...f.heartbeatIds],
    echoes: (f) => [f.watchingHeartbeatId, f.inlineWatchingHeartbeatId],
    expectClosed: (closed, open, f) => {
      // Something of the app module was due, so the clean sweep is not an idle one; an app module without a system
      // project owns no timed heartbeat, so nothing of it is due.
      const dueOfModule = okOf(open.swept).filter((id) => f.heartbeatIds.includes(id));
      if (f.system) expect(dueOfModule).not.toEqual([]);
      else expect(dueOfModule).toEqual([]);
      expect(okOf(closed.swept)).toHaveLength(
        okOf(open.swept).length - okOf(open.swept).filter((id) => f.heartbeatIds.includes(id)).length,
      );
      // The heartbeat that watches the database is announced to while the app module is on, and not while it is off.
      expect(okOf(open.triggered)).toContain(f.watchingHeartbeatId);
      expect(closed.triggered).toEqual({ ok: [] });
      // So is the one that watches the inline database below the item, which is closed with the item.
      expect(okOf(open.triggeredInline)).toEqual([f.inlineWatchingHeartbeatId]);
      expect(closed.triggeredInline).toEqual({ ok: [] });
      // A heartbeat of the app module is not found by its id, as one that does not exist.
      expect(closed.history).toEqual({ ok: { error: true, result: `Heartbeat ${f.watchingHeartbeatId} not found` } });
      expect(closed.inlineHistory).toEqual({
        ok: { error: true, result: `Heartbeat ${f.inlineWatchingHeartbeatId} not found` },
      });
    },
  }),

  defineSurface({
    name: "the system health report",
    observe: async () => ({
      // The failed items per database. The rest of the report names no database and moves with the clock.
      errors: await read(async () => (await getSystemHealthReport(dataPool)).itemAutomationErrorsByDatabase),
    }),
    shows: (f) => [f.database.id],
    expectClosed: ({ errors }, open, f) => {
      const counted = okOf(open.errors);
      expect(counted.find(({ databaseId }) => databaseId === f.database.id)).toEqual({
        databaseId: f.database.id,
        errorCount: 1,
      });
      // The databases of the other app modules stay in the report: only this one's leaves it.
      expect(counted.length).toBeGreaterThan(1);
      expect(okOf(errors)).toEqual(counted.filter(({ databaseId }) => databaseId !== f.database.id));
    },
  }),

  defineSurface({
    name: "the routes keyed by a project id",
    // The routes of a system project; an app module without one has none to probe.
    appliesTo: (key) => !APP_MODULES_WITHOUT_SYSTEM_PROJECT.includes(key),
    observe: async (f) => ({
      system: await projectIdRoutesOf(systemOf(f).project.id, systemOf(f).heartbeatId, systemOf(f).guidance.findingId),
      // A project, a heartbeat and a finding that do not exist, which is what the closed ones are told.
      missing: await projectIdRoutesOf(MISSING_ID, MISSING_ID, MISSING_ID),
      // A project that no app module owns.
      visible: await projectIdRoutesOf(control.projectItemId, control.heartbeatId, control.findingId),
    }),
    shows: (f) => [systemOf(f).heartbeatId, systemOf(f).guidance.guidanceText, systemOf(f).guidance.driftClaim],
    echoes: (f) => [systemOf(f).heartbeatId],
    expectClosed: (closed, open, f) => {
      const routes = [
        "guidance",
        "guidanceSave",
        "summary",
        "heartbeats",
        "driftRead",
        "driftResolve",
        "trigger",
      ] as const;
      expect(open.system.queued).toBe(1);
      expect(okOf(open.system.guidance)).toMatchObject({ status: 200 });
      expect(okOf(open.system.guidanceSave)).toMatchObject({ status: 409 });
      expect(okOf(open.system.summary)).toMatchObject({ status: 200 });
      expect(okOf(open.system.heartbeats)).toMatchObject({ status: 200 });
      expect(okOf(open.system.driftRead)).toMatchObject({ status: 200 });
      expect(okOf(open.system.driftResolve)).toMatchObject({ status: 409 });
      expect(okOf(open.system.trigger)).toMatchObject({ status: 202 });
      // Each route answers for the system project as it does for a project that does not exist, and queues nothing.
      for (const route of routes) {
        expect(failureOfAttempt(closed.system[route]), route).toMatchObject({ status: 404, code: "not_found" });
        expect(refusalShape(closed.system[route], systemOf(f).project.id, systemOf(f).heartbeatId), route).toBe(
          refusalShape(closed.missing[route], MISSING_ID),
        );
      }
      expect(closed.system.queued).toBe(0);
      // Another project answers as before whichever app module is off.
      expect(okOf(closed.visible.trigger)).toMatchObject({ status: 202 });
      expect(closed.visible).toEqual(open.visible);
    },
  }),

  defineSurface({
    name: "the permission manifest of a project that watches the database",
    observe: async () => ({
      // What every agent run of the project receives: the heartbeats of the project next to its databases and grants.
      manifest: await read(() =>
        inTransaction((client) => generatePermissionManifest(client, world.agent.projectItemId)),
      ),
    }),
    shows: (f) => [f.watchingHeartbeatId, f.inlineWatchingHeartbeatId],
    expectClosed: ({ manifest }, open, f) => {
      const listed = (answer: typeof manifest) => okOf(answer).heartbeats.map((heartbeat) => heartbeat.id);
      const watching = [f.watchingHeartbeatId, f.inlineWatchingHeartbeatId];
      for (const id of watching) expect(listed(open.manifest)).toContain(id);
      // Only the heartbeats that watch a closed database, an inline one included, are gone: the daily one that names no
      // database stays.
      expect(listed(manifest)).toContain(world.visibleHeartbeatId);
      expect(listed(manifest)).toEqual(listed(open.manifest).filter((id) => !watching.includes(id)));
    },
  }),

  defineSurface({
    name: "the writable proposal targets, the Inbox types and the cards count",
    observe: async (f) => ({
      targets: await read(() => inTransaction((client) => listWritableProposalTargets(client))),
      types: await read(() => createInboxTypesRouteHandler(dataPool)({ identity: { user: { locale: "en" } } })),
      cardsCount: await read(() =>
        inTransaction((client) => countOpenInboxCards(client, { ownerUserId: world.userId })),
      ),
      cards: await read(() =>
        inTransaction((client) => listInboxCards(client, { ownerUserId: world.userId, locale: "en" })),
      ),
      proposal: await read(() => createInboxProposalGetTool(dataPool)(f.card.runId, { proposalId: f.card.cardId })),
      unknownProposal: await read(() => createInboxProposalGetTool(dataPool)(f.card.runId, { proposalId: MISSING_ID })),
      threadContext: await read(() => inTransaction((client) => loadInboxCardThreadContext(client, f.card.sourceId))),
      confirm: await observed(async (client) => {
        await confirmProposalWithClient(
          client,
          await proposalActionConfig(client),
          f.card.cardId,
          undefined,
          world.userId,
        );
        return "accepted";
      }),
      confirmPageCard: await observed(async (client) => {
        await confirmProposalWithClient(
          client,
          await proposalActionConfig(client),
          f.pageCard.cardId,
          undefined,
          world.userId,
        );
        return "accepted";
      }),
      confirmSatellitePageCard: await observed(async (client) => {
        await confirmProposalWithClient(
          client,
          await proposalActionConfig(client),
          f.satellitePageCard.cardId,
          undefined,
          world.userId,
        );
        return "accepted";
      }),
      // The relation properties of People the model may fill: the ones into the database are not among them.
      relationCatalog: await read(() =>
        inTransaction((client) => readProposalRelationCatalog(client, world.people.id)),
      ),
      // The keys of the relation properties of People that point into the database, which the switch does not change.
      relationsIntoDatabase: (
        await adminPool.query<{ key: string }>(
          `SELECT key FROM properties WHERE database_id = $1 AND type = 'relation'
              AND config ->> 'targetDatabaseId' = ANY($2::text[]) ORDER BY key`,
          [world.people.id, f.databases.map((database) => database.id)],
        )
      ).rows.map(({ key }) => key),
      ...(await proposalWritesOf(f)),
    }),
    shows: (f) => [
      f.database.id,
      f.card.cardId,
      f.pageCard.cardId,
      f.satellitePageCard.cardId,
      f.siblingCardId,
      channelsOf(f).approvals.mcp.id,
      ...(f.inboxTypeId === null ? [] : [f.inboxTypeId]),
    ],
    echoes: (f) => [f.card.cardId, f.pageCard.cardId, f.satellitePageCard.cardId, f.siblingCardId, f.database.id],
    expectClosed: (closed, open, f) => {
      expect(okOf(closed.targets).map((target) => target.databaseId)).not.toContain(f.database.id);
      expect(okOf(closed.targets)).toHaveLength(okOf(open.targets).length - f.databases.length);
      // The card into the database, the card into the page of the item's subpage, the card into the page below the Files
      // item (a satellite), the sibling of a split card, the proposed card of the item's entry on the Journal day, and
      // the approval card of the request of an MCP run that deletes the item.
      const approvalCardIds = (list: typeof closed.cards) =>
        okOf(list).cards.flatMap((card) => (card.source === "approval" ? [card.cardId] : []));
      const mcpRequestId = channelsOf(f).approvals.mcp.id;
      expect(approvalCardIds(open.cards)).toContain(mcpRequestId);
      expect(approvalCardIds(closed.cards)).toEqual(without(approvalCardIds(open.cards), [mcpRequestId]));
      expect(okOf(closed.cardsCount)).toBe(okOf(open.cardsCount) - 6);
      expect(okOf(closed.cards).total).toBe(okOf(open.cards).total - 6);
      const [closedTypes, openTypes] = [bodyOf(typesSchema, closed.types), bodyOf(typesSchema, open.types)];
      expect(closedTypes.types).toHaveLength(openTypes.types.length - (f.inboxTypeId === null ? 0 : 1));
      // The card of the app module reads as a proposal that does not exist, and its thread says nothing of it.
      expect(closed.proposal).toEqual({ ok: { error: true, result: "Proposal not found" } });
      expect(closed.unknownProposal).toEqual({ ok: { error: true, result: "Proposal not found" } });
      expect(closed.threadContext).toEqual({ ok: null });
      expect(open.confirm).toEqual({ ok: "accepted" });
      expect(open.confirmPageCard).toEqual({ ok: "accepted" });
      expect(open.confirmSatellitePageCard).toEqual({ ok: "accepted" });
      // The card itself is refused before anything of it is written, not by the write into the database, and so is the
      // card whose page lies under the app module's item and the one whose page lies under its satellite.
      for (const name of ["confirm", "confirmPageCard", "confirmSatellitePageCard"] as const) {
        expect(failureOfAttempt(closed[name]), name).toMatchObject({
          status: 403,
          code: "app_module_disabled",
          details: { field: "target" },
        });
      }
      // So is every other action on a card that writes into the database, and on a card that is moved onto it.
      for (const name of [
        "recompute",
        "revise",
        "reviseIntoDatabase",
        "reviseFromThread",
        "reviseFromThreadIntoDatabase",
        "split",
        "splitIntoDatabase",
      ] as const) {
        expect(open[name], name).toEqual({ ok: "accepted" });
        expect(failureOfAttempt(closed[name]), name).toMatchObject({
          status: 403,
          code: "app_module_disabled",
          details: { field: "target" },
        });
      }
      expect(failureOfAttempt(open.splitSibling)).toMatchObject({ status: 400, code: "validation_failed" });
      expect(failureOfAttempt(closed.splitSibling)).toMatchObject({
        status: 403,
        code: "app_module_disabled",
        details: { field: "target" },
      });
      // The model is not offered the relation from People into the database.
      const catalogKeys = (answer: typeof open.relationCatalog) => okOf(answer).map((entry) => entry.key);
      expect(catalogKeys(open.relationCatalog)).toContain(f.relationProperty.key);
      // Nor is it offered the relations into an inline database that hangs under what the app module hides.
      const hidden = new Set([
        ...open.relationsIntoDatabase,
        f.relationProperty.key,
        f.inlineRelation.property.key,
        f.inlineRelation.filesProperty.key,
      ]);
      expect(catalogKeys(open.relationCatalog)).toContain(f.inlineRelation.property.key);
      expect(catalogKeys(closed.relationCatalog)).toEqual(
        catalogKeys(open.relationCatalog).filter((key) => !hidden.has(key)),
      );
    },
  }),

  defineSurface({
    name: "the Semp status summary",
    observe: async (f) => ({
      summary: await read(() => getSempStatusSummary(dataPool)),
      report: await read(() => getSempStatusReport(dataPool)),
      profile: await read(() => getProfileAccountSummary(dataPool, { userId: world.userId })),
      unread: await read(() => inTransaction((client) => listUnreadNotificationsForUser(client, world.userId))),
      byId: await Promise.all(
        f.notificationIds.map((id) => read(() => inTransaction((client) => getNotificationById(client, id)))),
      ),
      visited: await Promise.all(
        f.notificationIds.map((id) =>
          observed(async (client) => (await visitNotification(client, world.userId, id))?.id ?? null),
        ),
      ),
    }),
    shows: (f) => [f.item.id, ...f.notificationIds],
    expectClosed: (closed, open, f) => {
      // The automation problem of the item is not counted, listed or announced, nor are the problems that a failed
      // heartbeat, run or guidance finding of the system project raised.
      const { hidden } = raisedIdsOfModule(f);
      const problems = 1 + hidden.activeProblems.length;
      expect(okOf(closed.summary).activeCount).toBe(okOf(open.summary).activeCount - problems);
      expect(okOf(closed.report).activeCount).toBe(okOf(open.report).activeCount - problems);
      expect(okOf(closed.report).problems).toHaveLength(okOf(open.report).problems.length - problems);
      // The problem that recovered once, and the one of a dismissed finding, are not listed as resolved either.
      expect(okOf(open.report).resolvedRecent.length).toBeGreaterThan(0);
      expect(okOf(closed.report).resolvedRecent).toHaveLength(
        okOf(open.report).resolvedRecent.length - 1 - hidden.resolvedProblems.length,
      );
      expect(okOf(closed.profile).problemCount).toBe(okOf(open.profile).problemCount - problems);
      // And the notifications of the approval requests that name the app module's data, and the ones the failures raised.
      expect(okOf(closed.unread)).toHaveLength(
        okOf(open.unread).length -
          f.notificationIds.length -
          approvalIdsOf(f).notifications.length -
          hidden.notifications.length,
      );
      // Its notifications are not found by their ids, and a visit does not read them.
      expect(closed.byId).toEqual(f.notificationIds.map(() => ({ ok: null })));
      expect(closed.visited).toEqual(f.notificationIds.map(() => ({ ok: null })));
      expect(open.visited).toEqual(f.notificationIds.map((id) => ({ ok: id })));
    },
  }),

  defineSurface({
    name: "the raised problems and notifications",
    observe: async (f) => {
      // What a failed heartbeat, run or guidance finding of the system project raised, and of the control project.
      const { hidden, visible } = raisedIdsOfModule(f);
      // The problems are warnings, and the default level pushes only critical ones.
      await inTransaction((client) => patchNotificationPreferences(client, world.userId, { problemsLevel: "all" }));
      const asked = [...hidden.notifications, ...visible.notifications];
      return {
        report: await read(() => getSempStatusReport(dataPool)),
        summary: await read(() => getSempStatusSummary(dataPool)),
        overview: await read(() => getOverviewSummary(dataPool, { ownerUserId: world.userId })),
        profile: await read(() => getProfileAccountSummary(dataPool, { userId: world.userId })),
        unread: await read(() => inTransaction((client) => listUnreadNotificationsForUser(client, world.userId))),
        byId: await Promise.all(
          asked.map((id) => read(() => inTransaction((client) => getNotificationById(client, id)))),
        ),
        visited: await Promise.all(
          asked.map((id) =>
            observed(async (client) => (await visitNotification(client, world.userId, id))?.id ?? null),
          ),
        ),
        // What a mark-all-read would read, and what the resolved list holds once every raised notification is resolved
        // by its source, as its recovery does. Both are rolled back.
        markedRead: await observed(async (client) =>
          (await markAllNotificationsRead(client, world.userId)).map(({ id }) => id).sort(),
        ),
        resolved: await observed(async (client) => {
          for (const { sourceTable, sourceId } of [...hidden.notificationSources, ...visible.notificationSources]) {
            await resolveNotificationsBySource(client, { sourceTable, sourceId });
          }
          return (await listResolvedNotificationIds(client, world.userId, "2000-01-01T00:00:00.000Z", 500)).map(
            ({ id }) => id,
          );
        }),
        pushed: await pushedOf(asked),
        // A run of the system project, and one of the visible project's heartbeat that watches its database.
        lastActivity: {
          system: f.system
            ? await lastActivityMovedBy({ projectItemId: f.system.project.id, triggeredBy: "supervisor" })
            : null,
          watching: await lastActivityMovedBy({
            projectItemId: world.agent.projectItemId,
            heartbeatId: f.watchingHeartbeatId,
            triggeredBy: "heartbeat",
          }),
        },
      };
    },
    shows: (f) => {
      const { hidden } = raisedIdsOfModule(f);
      return [
        ...hidden.activeProblems,
        ...hidden.resolvedProblems,
        ...hidden.notifications,
        ...hidden.sources,
        ...raisedOf(f).heartbeatNames,
        ...(f.system ? [systemProjectNameOf(f)] : []),
      ];
    },
    expectClosed: (closed, open, f) => {
      const { hidden, visible } = raisedIdsOfModule(f);
      const listed = (report: Plain<Awaited<ReturnType<typeof getSempStatusReport>>>) =>
        report.problems.map(({ id }) => id);
      const resolved = (report: Plain<Awaited<ReturnType<typeof getSempStatusReport>>>) =>
        report.resolvedRecent.map(({ id }) => id);
      const [openReport, closedReport] = [okOf(open.report), okOf(closed.report)];

      // Every problem is listed while the app module is on, and only the app module's own leave with it, besides the
      // automation problem of the item and the one that recovered, which another gate hides.
      expect(listed(openReport)).toEqual(expect.arrayContaining([...hidden.activeProblems, ...visible.activeProblems]));
      expect(resolved(openReport)).toEqual(
        expect.arrayContaining([...hidden.resolvedProblems, ...visible.resolvedProblems]),
      );
      expect(listed(closedReport).filter((id) => hidden.activeProblems.includes(id))).toEqual([]);
      expect(resolved(closedReport).filter((id) => hidden.resolvedProblems.includes(id))).toEqual([]);
      expect(listed(closedReport)).toEqual(expect.arrayContaining(visible.activeProblems));
      expect(resolved(closedReport)).toEqual(expect.arrayContaining(visible.resolvedProblems));
      expect(without(without(listed(openReport), hidden.activeProblems), listed(closedReport))).toHaveLength(1);
      expect(without(without(resolved(openReport), hidden.resolvedProblems), resolved(closedReport))).toHaveLength(1);
      // Nor do they name the project, its heartbeats, a run or a thread, whether as a name or as an action.
      const systemProjectNames = f.system ? [systemProjectNameOf(f)] : [];
      for (const name of systemProjectNames) {
        expect(openReport.problems.map(({ projectName }) => projectName)).toContain(name);
        expect(closedReport.problems.map(({ projectName }) => projectName)).not.toContain(name);
      }
      expect(namedIn(closedReport, [...hidden.sources, ...raisedOf(f).heartbeatNames, ...systemProjectNames])).toEqual(
        [],
      );

      // Every count is the report's, with the app module on and with it off.
      for (const answer of [open, closed]) {
        const count = okOf(answer.report).activeCount;
        expect(okOf(answer.report).problems).toHaveLength(count);
        expect(okOf(answer.summary).activeCount).toBe(count);
        expect(okOf(answer.overview).problemCount).toBe(count);
        expect(okOf(answer.profile).problemCount).toBe(count);
      }

      // The notifications are listed while it is on, and not found, read by a visit or pushed while it is off. The ones
      // of the control project, which is no app module's, answer as they did.
      const unreadIds = (answer: typeof open) => okOf(answer.unread).map(({ id }) => id);
      expect(unreadIds(open)).toEqual(expect.arrayContaining([...hidden.notifications, ...visible.notifications]));
      expect(unreadIds(closed).filter((id) => hidden.notifications.includes(id))).toEqual([]);
      expect(unreadIds(closed)).toEqual(expect.arrayContaining(visible.notifications));
      const [hiddenCount, visibleCount] = [hidden.notifications.length, visible.notifications.length];
      const found = (answer: typeof open.byId) => answer.map((entry) => okOf(entry) !== null);
      expect(found(open.byId)).toEqual(Array.from({ length: hiddenCount + visibleCount }, () => true));
      expect(found(closed.byId)).toEqual([
        ...Array.from({ length: hiddenCount }, () => false),
        ...Array.from({ length: visibleCount }, () => true),
      ]);
      expect(closed.visited).toEqual([
        ...hidden.notifications.map(() => ({ ok: null })),
        ...visible.notifications.map((id) => ({ ok: id })),
      ]);
      expect(open.pushed).toEqual([...hidden.problemNotifications, ...visible.problemNotifications].sort());
      expect(closed.pushed).toEqual([...visible.problemNotifications].sort());
      expect(namedIn(closed.unread, [...hidden.notifications, ...hidden.sources])).toEqual([]);

      // A mark-all-read reads the ones the person sees and leaves the others unread, and the resolved list holds the
      // others only once the app module is on.
      expect(okOf(open.markedRead)).toEqual(
        expect.arrayContaining([...hidden.notifications, ...visible.notifications]),
      );
      expect(okOf(closed.markedRead).filter((id) => hidden.notifications.includes(id))).toEqual([]);
      expect(okOf(closed.markedRead)).toEqual(expect.arrayContaining(visible.notifications));
      expect(okOf(open.resolved)).toEqual(expect.arrayContaining([...hidden.notifications, ...visible.notifications]));
      expect(okOf(closed.resolved).filter((id) => hidden.notifications.includes(id))).toEqual([]);
      expect(okOf(closed.resolved)).toEqual(expect.arrayContaining(visible.notifications));

      // A run that starts at the system project, or at the heartbeat that watches the database, moves the last activity
      // of the agents service while the app module is on. While it is off the time stays that of the newest run the
      // person may be told of, which is the one the world holds with the app module on as well.
      for (const probe of f.system ? (["system", "watching"] as const) : (["watching"] as const)) {
        const [openProbe, closedProbe] = [
          okOf(open.lastActivity[probe] ?? failedProbe(probe)),
          okOf(closed.lastActivity[probe] ?? failedProbe(probe)),
        ];
        expect(openProbe.before).not.toBeNull();
        expect(openProbe.moved).toBe(true);
        expect(closedProbe).toEqual({ before: openProbe.before, moved: false });
      }
    },
  }),

  defineSurface({
    name: "the Semp threads list",
    observe: async (f) => {
      const listed = (input: { kinds?: SempThreadListRow["kind"][]; search?: string } = {}) =>
        read(() =>
          inTransaction((client) =>
            listSempThreads(client, {
              kinds: input.kinds ?? ["chat", "item", "tick"],
              subjectInboxItemId: null,
              search: input.search ?? null,
              cursor: null,
              limit: 200,
              locale: "en",
            }),
          ),
        );
      const { heartbeatNames } = raisedOf(f);
      const all = okOf(await listed()).rows;
      return {
        // The threads of every kind, by id and kind: the Inbox card threads the list shows carry the ids of cards that
        // the Inbox's own gates close, which this surface does not decide.
        threads: all.map(({ id, kind }) => ({ id, kind })),
        ticks: await listed({ kinds: ["tick"] }),
        // A search by the name of each failing heartbeat, which its tick thread carries as its title.
        searches: await Promise.all(heartbeatNames.map((name) => listed({ search: name }))),
        controlSearch: await listed({ search: "Control check" }),
      };
    },
    shows: (f) => {
      const { project, watching, heartbeatNames } = raisedOf(f);
      return [...(project ? [project.heartbeat.threadId] : []), watching.threadId, ...heartbeatNames];
    },
    expectClosed: (closed, open, f) => {
      const { project, watching, heartbeatNames } = raisedOf(f);
      // The tick thread of the heartbeat of the system project, and of the heartbeat of a visible project whose rule
      // names the database, are the ones of the app module.
      const hiddenThreads = [...(project ? [project.heartbeat.threadId] : []), watching.threadId];
      const rowsOf = (answer: typeof open.ticks) => okOf(answer).rows;
      expect(open.threads.map(({ id }) => id)).toEqual(expect.arrayContaining(hiddenThreads));
      expect(closed.threads).toEqual(open.threads.filter(({ id }) => !hiddenThreads.includes(id)));
      expect(rowsOf(closed.ticks)).toEqual(rowsOf(open.ticks).filter(({ id }) => !hiddenThreads.includes(id)));
      // The control project's tick thread, and those of the other app modules, are still listed.
      const others = APP_MODULES_WITH_DATABASES.filter(({ key }) => key !== f.appModule).flatMap(({ key }) => {
        const other = raised.get(key);
        return other === undefined
          ? []
          : [...(other.project ? [other.project.heartbeat.threadId] : []), other.watching.threadId];
      });
      expect(rowsOf(closed.ticks).map(({ id }) => id)).toEqual(
        expect.arrayContaining([control.raised.heartbeat.threadId, ...others]),
      );
      expect(rowsOf(open.controlSearch).map(({ id }) => id)).toEqual([control.raised.heartbeat.threadId]);
      expect(closed.controlSearch).toEqual(open.controlSearch);
      // A search for the name of a heartbeat finds its tick thread while the app module is on, and nothing while it is off.
      expect(open.searches.map((answer) => rowsOf(answer).map(({ title }) => title))).toEqual(
        heartbeatNames.map((name) => [name]),
      );
      expect(closed.searches.map((answer) => rowsOf(answer))).toEqual(heartbeatNames.map(() => []));
    },
  }),

  {
    // Each call decides for itself whether the page is open, so each is asked, by every reader, on the page of the item,
    // of a subpage and of a satellite. The ones that would change a page are asked of an item of an open database
    // while the app module is on, and the others again once it is back on.
    name: "the page writes of each reader",
    async run(f) {
      await setModules(ALL_ON);
      const docs = createDocStore(dataPool);
      const created = await inTenant(() =>
        docs.createSubpage({ parent: { itemId: f.holder.id }, title: "Control page" }, "user"),
      );
      const controlSubpageId = created.pages[0]?.pageItemId;
      if (!controlSubpageId) throw new Error("The control subpage was not created");
      const control = await pageWritesOn(f.holder.id, controlSubpageId);
      const writeNames = Object.keys(control);
      expect(writeNames).toHaveLength(
        PAGE_WRITES.reduce((count, write) => count + (write.agentOnly === true ? 1 : 3), 0),
      );
      // A page of an open database is written, or refused for the call's own reason, and never as a missing page.
      for (const [name, answer] of Object.entries(control)) {
        const refusal = "error" in answer ? answer.error : undefined;
        expect(refusal?.code, name).not.toBe("not_found");
        expect(refusal?.code, name).not.toBe("forbidden");
      }
      const controlStored = (name: string) => control[name];

      await setModules({ [f.appModule]: false });
      const before = JSON.stringify(await storedState());
      const missing = await pageWritesOn(MISSING_ID, MISSING_ID);
      const onItem = await pageWritesOn(f.item.id, f.subpage.id);
      const onSatellite = await pageWritesOn(f.filesItem.id, f.satelliteSubpageId);
      expect(JSON.stringify(await storedState())).toBe(before);
      for (const name of writeNames) {
        const [who] = name.split(":");
        const write = PAGE_WRITES.find((candidate) => name.endsWith(`: ${candidate.name}`));
        const absent = missing[name];
        const viaItem = onItem[name];
        const viaSatellite = onSatellite[name];
        if (!write || !absent || !viaItem || !viaSatellite) throw new Error(`${name} was not asked`);
        expect(failureOfAttempt(absent), name).toMatchObject({ status: 404, code: "not_found" });
        // A satellite is a page that does not exist to every reader, and the page of an item of the closed database is
        // one that does not exist to the person and one that may not be read to the others. The person is told the
        // same as for an item that does not exist; an agent's restore names the page where a missing item is named.
        const satelliteId = write.onSubpage ? f.satelliteSubpageId : f.filesItem.id;
        const itemId = write.onSubpage ? f.subpage.id : f.item.id;
        if (who === "person") {
          expect(sameAnswer(viaSatellite, satelliteId, absent, MISSING_ID), name).toBe(true);
          expect(sameAnswer(viaItem, itemId, absent, MISSING_ID), name).toBe(true);
        } else {
          expect(failureOfAttempt(viaSatellite), name).toMatchObject({ status: 404, code: "not_found" });
          expect(failureOfAttempt(viaItem), name).toMatchObject(REFUSALS[who === "agent" ? "agent" : "external"]);
        }
      }

      await setModules({ [f.appModule]: true });
      const reopened = await pageWritesOn(f.item.id, f.subpage.id, (write) => write.repeatable);
      // The calls that leave a page as it was answer what they answer for a page of an open database.
      for (const write of PAGE_WRITES.filter((candidate) => candidate.repeatable)) {
        for (const who of ["person", "agent", "external"]) {
          if (write.agentOnly === true && who !== "agent") continue;
          const name = `${who}: ${write.name}`;
          const reopenedAnswer = reopened[name];
          const controlAnswer = controlStored(name);
          if (!reopenedAnswer || !controlAnswer) throw new Error(`${name} was not asked`);
          expect(sameAnswer(reopenedAnswer, f.item.id, controlAnswer, f.holder.id), name).toBe(true);
        }
      }
    },
  },

  defineSurface({
    name: "what reaches into a live inline database through a relation, a rollup or a link",
    observe: async (f) => {
      const cp = world.chokePoint;
      const target = inlineTargetOf(f);
      const relationKey = f.inlineRelation.property.key;
      const answers = [];
      for (const kind of INLINE_READERS) {
        const { reader, agent } = readerCaseOf(kind);
        const options = agent ? { agentProjectItemId: agent.projectItemId } : {};
        answers.push({
          kind,
          reads: {
            personItem: await read(() => cp.findItem(world.person.id, undefined, reader, agent?.runId)),
            relations: await read(() => cp.listItemRelations(world.person.id, f.inlineRelation.property.id, reader)),
            related: await read(() => cp.listRelatedCollections(world.person.id, metadataResolver, reader)),
            properties: await read(() => cp.listProperties(world.people.id, reader)),
            propertyGet: await read(() => cp.getProperty(f.inlineRelation.property.id, reader)),
            propertiesByKey: await read(() => cp.findPropertiesByKey(world.people.id, relationKey, undefined, reader)),
            expanded: await read(() =>
              cp.findItem(
                world.person.id,
                { relations: { [relationKey]: [] as string[] }, resolver: metadataResolver },
                reader,
                agent?.runId,
              ),
            ),
            filtered: await read(() =>
              cp.queryDatabaseItems(
                world.people.id,
                { filter: { type: "relation_contains", property: relationKey, value: target.item.id } },
                undefined,
                reader,
              ),
            ),
            grouped: await read(() =>
              cp.countItemsBatch(
                [{ databaseId: world.people.id, groupBy: relationKey }],
                { resolver: metadataResolver, ...options },
                reader,
              ),
            ),
            faceted: await read(() =>
              cp.getDatabaseFacets(
                { databaseId: world.people.id, facets: [{ path: [relationKey, f.inlineRelation.backProperty.key] }] },
                options,
                reader,
              ),
            ),
            sorted: await read(() =>
              cp.queryDatabaseItems(
                world.people.id,
                { sort: [{ property: f.inlineRelation.rollupProperty.key, direction: "desc" }] },
                undefined,
                reader,
              ),
            ),
            // The Files item that only inline databases below the item link to: a satellite, however it is asked for.
            inlineFile: await read(() => cp.findItem(f.inlineFile.item.id, undefined, reader, agent?.runId)),
            inlineFileRelations: await read(() => cp.listItemRelations(f.inlineFile.item.id, undefined, reader)),
            filesList: await read(() => cp.listItems(world.files.id, { reader })),
          },
        });
      }
      return answers;
    },
    shows: (f) => [
      inlineTargetOf(f).item.id,
      inlineTargetOf(f).database.id,
      f.inlineRelation.property.id,
      f.inlineFile.item.id,
      f.inlineFile.title,
    ],
    // A refusal names the database or the item the request named.
    echoes: (f) => [inlineTargetOf(f).database.id, inlineTargetOf(f).item.id, f.inlineFile.item.id],
    expectClosed: (closed, open, f) => {
      const target = inlineTargetOf(f);
      const INVALID_PROJECTION = { status: 400, code: "validation_failed" };
      const UNREADABLE = { status: 403, code: "forbidden" };
      expect(closed.map(({ kind }) => kind)).toEqual([...INLINE_READERS]);
      for (const { kind, reads } of closed) {
        const openReads = open.find((answer) => answer.kind === kind)?.reads;
        if (!openReads) throw new Error(`${kind} did not read while the app module was on`);
        // The relation is no property of People, an edge nobody can list, no collection the Person is related to.
        const propertyIds = (answer: typeof reads.properties) => okOf(answer).map((property) => property.id);
        expect(propertyIds(openReads.properties), kind).toContain(f.inlineRelation.property.id);
        expect(propertyIds(reads.properties), kind).not.toContain(f.inlineRelation.property.id);
        expect(okOf(openReads.propertyGet)?.id, kind).toBe(f.inlineRelation.property.id);
        expect(reads.propertyGet, kind).toEqual({ ok: null });
        expect(propertyIds(openReads.propertiesByKey), kind).toEqual([f.inlineRelation.property.id]);
        expect(propertyIds(reads.propertiesByKey), kind).toEqual([]);
        expect(JSON.stringify(openReads.relations), kind).toContain(target.item.id);
        expect(reads.relations, kind).toEqual({ ok: [] });
        const related = (answer: typeof reads.related) => (okOf(answer) ?? []).map((entry) => entry.databaseId);
        expect(related(openReads.related), kind).toContain(target.database.id);
        expect(related(reads.related), kind).not.toContain(target.database.id);
        // What reaches in through the relation or the rollup is refused whatever the reader, as it is for a database
        // an app module owns: an expansion as an invalid projection, the others as a database nobody may read.
        expect(failureOfAttempt(reads.expanded), `${kind} expanded`).toMatchObject(INVALID_PROJECTION);
        for (const name of ["filtered", "grouped", "faceted", "sorted"] as const) {
          expect(failureOfAttempt(reads[name]), `${kind} ${name}`).toMatchObject(UNREADABLE);
        }
        for (const name of ["expanded", "filtered", "grouped", "faceted", "sorted"] as const) {
          expect(openReads[name], `${kind} ${name} while on`).toMatchObject({ ok: expect.anything() });
        }
        // The rollup over the relation reads as hidden whatever it counted.
        expect(okOf(openReads.personItem)?.computed[f.inlineRelation.rollupProperty.key], kind).toBe(1);
        expect(okOf(reads.personItem)?.computed[f.inlineRelation.rollupProperty.key], kind).toEqual({
          value: null,
          hidden: true,
        });
        // The Files item that only the inline databases link to answers as an item that does not exist.
        expect(okOf(openReads.inlineFile)?.id, kind).toBe(f.inlineFile.item.id);
        expect(reads.inlineFile, kind).toEqual({ ok: null });
        expect(reads.inlineFileRelations, kind).toEqual({ ok: null });
        expect(
          okOf(reads.filesList).items.map((entry) => entry.id),
          kind,
        ).not.toContain(f.inlineFile.item.id);
        expect(
          okOf(openReads.filesList).items.map((entry) => entry.id),
          kind,
        ).toContain(f.inlineFile.item.id);
      }
    },
  }),

  defineSurface({
    name: "the database listing of a project's agent grants",
    observe: async (f) => ({
      listed: await read(() =>
        inTransaction((client) => listAgentDatabaseGrantsForProject(client, world.agent.projectItemId)),
      ),
      // A grant is written for a database the listing names; the write is rolled back, so nothing is kept.
      grants: await Promise.all(
        f.liveInlineDatabases.map(({ host, database }) =>
          observed(async (client) => {
            const row = await setAgentDatabaseGrantForProjectSettings(client, {
              projectItemId: world.agent.projectItemId,
              databaseId: database.id,
              access: "read",
            });
            return { host, name: row.name };
          }),
        ),
      ),
    }),
    shows: (f) => f.liveInlineDatabases.flatMap(({ database, name }) => [database.id, name]),
    // The grant of a database is refused by naming the database it was asked for.
    echoes: (f) => f.liveInlineDatabases.map(({ database }) => database.id),
    expectClosed: (closed, open, f) => {
      // No inline database that hangs under what the app module hides is listed, whichever of them it is.
      const idsOf = (answer: typeof open.listed) => okOf(answer).map((entry) => entry.databaseId);
      const hanging = [
        ...f.liveInlineDatabases.map(({ database }) => database),
        f.archivedInlineDatabase,
        ...f.hostedInlineDatabases.map(({ database }) => database),
        ...f.blobInlineDatabases.map(({ database }) => database),
        ...(f.system ? [f.system.archivedInlineWithItem.database] : []),
      ];
      for (const { id } of hanging) {
        expect(idsOf(open.listed)).toContain(id);
        expect(idsOf(closed.listed)).not.toContain(id);
      }
      // Nothing else goes: what the listing loses is the inline databases above and the databases of the app module.
      const gone = idsOf(open.listed).filter((id) => !idsOf(closed.listed).includes(id));
      const mayGo = new Set([...hanging, ...f.databases].map(({ id }) => id));
      expect(gone.filter((id) => !mayGo.has(id))).toEqual([]);
      expect(idsOf(closed.listed).filter((id) => !idsOf(open.listed).includes(id))).toEqual([]);
      // A grant for one is refused as a write below a closed database, and accepted while the app module is on.
      expect(open.grants.map((answer) => okOf(answer).host)).toEqual(f.liveInlineDatabases.map(({ host }) => host));
      for (const answer of closed.grants) {
        expect(failureOfAttempt(answer)).toMatchObject({ status: 403, code: "app_module_disabled" });
      }
    },
  }),

  {
    // What hangs under an item of the app module, or under what it hides, is closed with it, though it lies in no
    // database the app module owns.
    //  - A subpage of the item is an item of the Pages database. For every reader it is an item that does not exist:
    //    its point read answers nothing, its list, query and count leave it out, and its page is refused.
    //  - An inline database that the item (or a Files item, or a page below either) owns is closed like a database of
    //    the app module, live or archived: its record, its place in the listing, its items and the pages of its items
    //    are refused to the person as missing and to an agent's project and an external client as forbidden.
    name: "what hangs under the item: its subpages and the inline databases below it",
    async run(f) {
      const subpageReads = async () => {
        const docs = createDocStore(dataPool);
        const cp = world.chokePoint;
        const answers = [];
        for (const kind of INLINE_READERS) {
          const { reader, agent } = readerCaseOf(kind);
          const options = agent ? { agentProjectItemId: agent.projectItemId } : {};
          answers.push({
            kind,
            reads: {
              point: await read(() => cp.findItem(f.subpage.id, undefined, reader, agent?.runId)),
              satellitePoint: await read(() => cp.findItem(f.satelliteSubpageId, undefined, reader, agent?.runId)),
              list: await read(() => cp.listItems(f.subpage.databaseId, { reader })),
              query: await read(() => cp.queryDatabaseItems(f.subpage.databaseId, {}, undefined, reader)),
              count: await read(() =>
                cp.countItemsBatch(
                  [{ databaseId: f.subpage.databaseId }],
                  { resolver: metadataResolver, ...options },
                  reader,
                ),
              ),
              page: await read(() => docs.readPageMarkdown(f.subpage.id, reader)),
              // The pages two steps below the item: the page of its subpage, and the page of an item of an inline database.
              deepPoints: await Promise.all(
                f.deepPages.map(({ page }) => read(() => cp.findItem(page.id, undefined, reader, agent?.runId))),
              ),
              deepPages: await Promise.all(
                f.deepPages.map(({ page }) => read(() => docs.readPageMarkdown(page.id, reader))),
              ),
            },
          });
        }
        return answers;
      };
      const observe = async () => ({
        subpage: await subpageReads(),
        inline: await inlineReads(liveInlineProbes(f)),
        archived: await inlineReads(archivedInlineProbes(f)),
      });
      await setModules(ALL_ON);
      const open = plain(await observe());
      await setModules({ [f.appModule]: false });
      const closed = plain(await observe());
      await setModules({ [f.appModule]: true });
      expect(plain(await observe())).toEqual(open);

      // The subpage of the item and the page below the Files item: every reader is told they do not exist, and the
      // Pages database lists and counts the other pages as before.
      const hiddenPages = [f.subpage.id, f.satelliteSubpageId, ...f.deepPages.map(({ page }) => page.id)];
      expect(f.deepPages.map(({ host }) => host)).toEqual(["subpage", "inlineItem"]);
      expect(closed.subpage.map(({ kind }) => kind)).toEqual([...INLINE_READERS]);
      for (const { kind, reads } of closed.subpage) {
        const openReads = open.subpage.find((answer) => answer.kind === kind)?.reads;
        if (!openReads) throw new Error(`${kind} did not read the subpage while the app module was on`);
        expect(okOf(openReads.point)?.id, kind).toBe(f.subpage.id);
        expect(okOf(openReads.satellitePoint)?.id, kind).toBe(f.satelliteSubpageId);
        for (const name of ["list", "query"] as const) {
          const text = JSON.stringify(openReads[name]);
          expect(text, `${kind} ${name}`).toContain(f.subpage.id);
          expect(text, `${kind} ${name}`).toContain(f.subpageTitle);
        }
        expect(okOf(openReads.page).markdown, kind).toContain(f.subpageText);
        expect(reads.point, kind).toEqual({ ok: null });
        expect(reads.satellitePoint, kind).toEqual({ ok: null });
        for (const [name, closedIds, openIds] of [
          ["list", itemIdsOf(reads.list), itemIdsOf(openReads.list)],
          ["query", itemIdsOf(reads.query), itemIdsOf(openReads.query)],
        ] as const) {
          expect(closedIds, `${kind} ${name}`).toEqual(openIds.filter((id) => !hiddenPages.includes(id)));
        }
        expect(countOf(reads.count), kind).toBe(countOf(openReads.count) - hiddenPages.length);
        expect(failureOfAttempt(reads.page), kind).toMatchObject(REFUSALS[kind]);
        for (const [index, deep] of f.deepPages.entries()) {
          const name = `${kind}: the page of the ${deep.host}`;
          expect(okOf(openReads.deepPoints[index] ?? failedProbe(name))?.id, name).toBe(deep.page.id);
          expect(okOf(openReads.deepPages[index] ?? failedProbe(name)).markdown, name).toContain(deep.text);
          expect(reads.deepPoints[index], name).toEqual({ ok: null });
          expect(failureOfAttempt(reads.deepPages[index] ?? failedProbe(name)), name).toMatchObject(REFUSALS[kind]);
        }
      }

      // Each reader reads each live inline database in every way it is asked for while the app module is on, and the
      // probe is no empty one: the answers name the database, its item and the text of the item's page.
      expect(closed.inline.map(({ kind, label }) => `${kind}: ${label}`)).toEqual(
        INLINE_READERS.flatMap((kind) => f.liveInlineDatabases.map(({ host }) => `${kind}: ${host}`)),
      );
      for (const { kind, label, reads } of open.inline) {
        const inline = f.liveInlineDatabases.find((candidate) => candidate.host === label);
        if (!inline) throw new Error(`${label} was not seeded`);
        const name = `${kind}: ${label}`;
        expect(okOf(reads.database)?.id, name).toBe(inline.database.id);
        expect(okOf(reads.database)?.parentItemId, name).toBe(inline.hostItemId);
        expect(
          okOf(reads.databaseList).map((database) => database.id),
          name,
        ).toEqual([inline.database.id]);
        expect(
          okOf(reads.list).items.map((entry) => entry.id),
          `${name} list`,
        ).toEqual([inline.item.id]);
        expect(
          okOf(reads.query).items.map((entry) => entry.id),
          `${name} query`,
        ).toEqual([inline.item.id]);
        expect(countOf(reads.count), name).toBe(1);
        expect(okOf(reads.point ?? failedProbe(name))?.id, name).toBe(inline.item.id);
        expect(okOf(reads.page ?? failedProbe(name)).markdown, name).toContain(inline.pageText);
      }
      // While it is off the database is a database that does not exist and so is everything in it.
      for (const { kind, label, reads } of closed.inline) {
        const name = `${kind}: ${label}`;
        expect(okOf(reads.databaseList), name).toEqual([]);
        for (const probe of ["database", "list", "query", "count", "point", "page"] as const) {
          // The record is read as a schema is: every reader is told it does not exist.
          const refusal = probe === "database" ? REFUSALS.person : REFUSALS[kind];
          expect(failureOfAttempt(reads[probe] ?? failedProbe(name)), `${name} ${probe}`).toMatchObject(refusal);
        }
      }

      // The archived inline databases are closed too, by their id: the record, the item one of them still holds live
      // and the pages. An item trashed with the page that owns its database is no item of it while the app module is on
      // or off, which is the trash's rule for any item.
      const archivedProbes = archivedInlineProbes(f);
      expect(archivedProbes).toHaveLength(f.system ? 7 : 6);
      expect(closed.archived.map(({ kind, label }) => `${kind}: ${label}`)).toEqual(
        INLINE_READERS.flatMap((kind) => archivedProbes.map(({ label }) => `${kind}: ${label}`)),
      );
      for (const { kind, label, reads } of open.archived) {
        const probe = archivedProbes.find((candidate) => candidate.label === label);
        if (!probe) throw new Error(`${label} was not seeded`);
        const name = `${kind}: ${label}`;
        expect(okOf(reads.database)?.id, name).toBe(probe.database.id);
        expect(okOf(reads.database)?.archivedAt, name).not.toBeNull();
        expect(okOf(reads.database)?.parentItemId, name).toBe(probe.database.parentItemId);
        expect(okOf(reads.databaseList), name).toEqual([]);
        const liveIds = probe.item !== null && probe.itemLive ? [probe.item.id] : [];
        expect(
          okOf(reads.list).items.map((entry) => entry.id),
          `${name} list`,
        ).toEqual(liveIds);
        expect(
          okOf(reads.query).items.map((entry) => entry.id),
          `${name} query`,
        ).toEqual(liveIds);
        if (probe.item !== null) {
          expect(okOf(reads.point ?? failedProbe(name))?.id ?? null, `${name} point`).toBe(
            probe.itemLive ? probe.item.id : null,
          );
        }
      }
      for (const { kind, label, reads } of closed.archived) {
        const probe = archivedProbes.find((candidate) => candidate.label === label);
        if (!probe) throw new Error(`${label} was not seeded`);
        const name = `${kind}: ${label}`;
        expect(okOf(reads.databaseList), name).toEqual([]);
        for (const probeName of ["database", "list", "query", "count"] as const) {
          const refusal = probeName === "database" ? REFUSALS.person : REFUSALS[kind];
          expect(failureOfAttempt(reads[probeName]), `${name} ${probeName}`).toMatchObject(refusal);
        }
        if (probe.item !== null) {
          const point = reads.point ?? failedProbe(name);
          if (probe.itemLive) expect(failureOfAttempt(point), `${name} point`).toMatchObject(REFUSALS[kind]);
          else expect(point, `${name} point`).toEqual({ ok: null });
        }
      }
    },
  },

  defineSurface({
    name: "the origin of an item",
    observe: async (f) => ({
      item: await originOf(f.item.id),
      filesItem: await originOf(f.filesItem.id),
      holder: await originOf(channelsOf(f).origin.visibleItemId),
      closedCardHolder: await originOf(channelsOf(f).origin.closedCard.visibleItemId),
      missing: await originOf(MISSING_ID),
    }),
    // The origin of the holder lists the item and its Files item as its siblings, by id and by title; the origin of
    // the Person that a card writing to the item created names that card.
    shows: (f) => [f.item.id, f.title, f.filesItem.id, f.filesTitle, channelsOf(f).origin.closedCard.proposalId],
    expectClosed: (closed, open, f) => {
      const { origin } = channelsOf(f);
      expect(failureOfAttempt(open.missing)).toMatchObject(ORIGIN_NOT_FOUND);
      for (const answer of [open.item, open.filesItem, open.holder]) {
        expect(okOf(answer)).toMatchObject({ status: 200, body: { proposalId: origin.proposalId } });
      }
      expect(siblingIdsOf(okOf(open.holder))).toEqual([f.item.id, f.filesItem.id].sort());
      expect(okOf(open.closedCardHolder)).toMatchObject({
        status: 200,
        body: { proposalId: origin.closedCard.proposalId, sourceText: origin.sourceText },
      });
      // The item and its satellite answer as an item that does not exist, in the same words.
      expect(refusalShape(closed.item, f.item.id)).toBe(refusalShape(closed.missing, MISSING_ID));
      expect(refusalShape(closed.filesItem, f.filesItem.id)).toBe(refusalShape(closed.missing, MISSING_ID));
      expect(failureOfAttempt(closed.item)).toMatchObject(ORIGIN_NOT_FOUND);
      // A Person that stays visible, created by a card that writes to the app module's item, answers as an item with no
      // origin: the card is one that does not exist for every Inbox read.
      expect(refusalShape(closed.closedCardHolder, origin.closedCard.visibleItemId)).toBe(
        refusalShape(closed.missing, MISSING_ID),
      );
      // What stays visible keeps its origin, without the siblings that are gone.
      expect(okOf(closed.holder)).toMatchObject({
        status: 200,
        body: { proposalId: origin.proposalId, sourceText: origin.sourceText, siblings: [] },
      });
    },
  }),

  defineSurface({
    name: "the Inbox entries of a Journal day",
    observe: async (f) => {
      const { journal } = channelsOf(f);
      const journalDatabase = await inTransaction((client) => getDatabaseByModuleId(client, JOURNAL_MODULE_ID));
      if (!journalDatabase) throw new Error("The Journal database was not seeded");
      const day = (reader: DatabaseReader) =>
        read(async () => (await world.chokePoint.findItem(journal.dayItemId, undefined, reader))?.computed.inboxItems);
      return {
        route: await read(() =>
          createJournalPeriodReadRouteHandler(dataPool)({ params: { type: "day", period: journal.period } }),
        ),
        person: await day(PERSON),
        external: await day(EXTERNAL),
        agent: await day(world.agent.projectItemId),
        listed: await read(
          async () =>
            (await world.chokePoint.listItems(journalDatabase.id, { reader: PERSON, limit: 500 })).items.find(
              (item) => item.id === journal.dayItemId,
            )?.computed.inboxItems,
        ),
        queried: await read(
          async () =>
            (await world.chokePoint.queryDatabaseItems(journalDatabase.id, {}, undefined, PERSON)).items.find(
              (item) => item.id === journal.dayItemId,
            )?.computed.inboxItems,
        ),
        // The search document of the day: what is indexed when the day is computed, whatever the switch says.
        indexed: (
          await adminPool.query<{ body: string | null; vector: string }>(
            "SELECT body, search_vector::text AS vector FROM item_search_index WHERE item_id = $1",
            [journal.dayItemId],
          )
        ).rows[0],
      };
    },
    shows: (f) => [f.item.id, f.title],
    expectClosed: (closed, open, f) => {
      const { journal } = channelsOf(f);
      const routeBody = z.object({
        inbox: z.unknown(),
        item: z.object({ computed: z.object({ inboxItems: z.unknown() }) }),
      });
      const route = { open: routeBody.parse(okOf(open.route).body), closed: routeBody.parse(okOf(closed.route).body) };
      const lists = {
        "route list": [route.open.inbox, route.closed.inbox],
        "route item": [route.open.item.computed.inboxItems, route.closed.item.computed.inboxItems],
        person: [okOf(open.person), okOf(closed.person)],
        external: [okOf(open.external), okOf(closed.external)],
        agent: [okOf(open.agent), okOf(closed.agent)],
        listed: [okOf(open.listed), okOf(closed.listed)],
        queried: [okOf(open.queried), okOf(closed.queried)],
      };
      for (const [name, [openList, closedList]] of Object.entries(lists)) {
        const [shown, hidden] = [journalEntriesOf(openList), journalEntriesOf(closedList)];
        const entry = (entries: typeof shown, id: string) => entries.find((candidate) => candidate.id === id);
        // The entries that target the app module say what they target while it is on, and nothing while it is off.
        expect(entry(shown, journal.closedProposedEntryId)?.proposalSummary, name).not.toBeNull();
        expect(entry(shown, journal.closedConfirmedEntryId)?.openTarget, name).not.toBeNull();
        for (const id of [journal.closedProposedEntryId, journal.closedConfirmedEntryId]) {
          expect(entry(hidden, id), `${name} keeps the entry`).toBeDefined();
          expect(entry(hidden, id)?.proposalSummary ?? null, name).toBeNull();
          expect(entry(hidden, id)?.openTarget ?? null, name).toBeNull();
        }
        // Those that target a Person keep both.
        expect(entry(hidden, journal.openProposedEntryId)?.proposalSummary, name).not.toBeNull();
        expect(entry(hidden, journal.openConfirmedEntryId)?.openTarget, name).not.toBeNull();
        expect(
          hidden.map(({ id }) => id),
          name,
        ).toEqual(shown.map(({ id }) => id));
      }
      // Search finds the day by the text of its entries only, so it names no target either way.
      expect(closed.indexed).toEqual(open.indexed);
      expect(open.indexed?.body).toEqual(expect.stringContaining("entry"));
    },
  }),

  defineSurface({
    name: "the approval requests of a run and their notifications",
    observe: (f) => approvalChannelsOf(f),
    shows: (f) => {
      const { requests, notifications } = approvalIdsOf(f);
      const { decided } = channelsOf(f);
      return [...requests, ...notifications, decided.property.id, decided.view.id];
    },
    expectClosed: ({ answers, decisions, pushed, refs }, open, f) => {
      const { open: asked, requests, notifications } = approvalIdsOf(f);
      const { decided, approvals } = channelsOf(f);
      const decidedIds = [decided.property.id, decided.view.id].sort();
      const [closedAnswers, openAnswers] = [okOf(answers), okOf(open.answers)];
      // The list, the page, the queue and its page, as the person reads them.
      for (const list of ["pending", "page", "queue", "queuePage"] as const) {
        expect(openAnswers[list], list).toEqual(expect.arrayContaining([asked.id, ...requests]));
        expect(closedAnswers[list], list).toEqual(without(openAnswers[list], requests));
      }
      // Every count: the pending count, the badge, its parts and the project's.
      expect(closedAnswers.count).toBe(openAnswers.count - requests.length);
      expect(closedAnswers.badgeApprovals).toBe(openAnswers.badgeApprovals - requests.length);
      expect(closedAnswers.badge).toBe(openAnswers.badge - requests.length);
      expect(closedAnswers.projectPending).toBe(openAnswers.projectPending - requests.length);
      // By id: the request is not found, has no live step state, and the decision answers as for an unknown request.
      expect(openAnswers.owned).toEqual([asked.id, ...requests].sort());
      expect(closedAnswers.owned).toEqual([asked.id]);
      expect(closedAnswers.states).toEqual([asked.id]);
      expect(closedAnswers.statesOfAnyOwner).toEqual([asked.id]);
      // The requests that were decided are hidden too, though the property and the view they name are deleted.
      for (const list of ["decidedPage", "decidedQueuePage", "decidedOwned", "decidedStates"] as const) {
        expect(openAnswers[list], list).toEqual(expect.arrayContaining(decidedIds));
        expect(closedAnswers[list], list).toEqual(without(openAnswers[list], decidedIds));
      }
      expect(decisions).toEqual([{ ok: "decided" }, ...requests.map(() => ({ ok: "unknown" }))]);
      expect(open.decisions).toEqual([{ ok: "decided" }, ...requests.map(() => ({ ok: "decided" }))]);
      // The notifications: not unread, not found by id, and no push for them.
      expect(closedAnswers.unread).toEqual(without(openAnswers.unread, notifications));
      expect(openAnswers.unread).toEqual(expect.arrayContaining(notifications));
      expect(openAnswers.notificationReads.every(Boolean)).toBe(true);
      expect(closedAnswers.notificationReads.some(Boolean)).toBe(false);
      expect(open.pushed).toEqual([asked.notificationId, ...notifications].sort());
      expect(pushed).toEqual([asked.notificationId]);
      // The pending approval of the two chat threads that asked, which names what the request does.
      expect(openAnswers.chatThreads).toHaveLength(closedAnswers.chatThreads.length + 2);
      // The run that asked: what its detail counts and lists leaves out the requests of the app module, and its status
      // still tells that the run waits for a decision. The run of the agent's project also holds the requests of the
      // other app modules and the one that stays open, so its numbers fall by what the app module's requests held.
      const onAgentRun = (
        ["item", "satellite", "relation", "database", "property", "relationProperty", "view"] as const
      ).map((key) => approvals[key].id);
      const [closedRuns, openRuns] = [closedAnswers.runs, openAnswers.runs];
      expect(closedRuns.map((run) => run.displayStatus)).toEqual(openRuns.map(() => "waiting_approval"));
      expect(openRuns.map((run) => run.displayStatus)).toEqual(openRuns.map(() => "waiting_approval"));
      expect(closedRuns[0]?.approvals).toEqual({
        count: openRuns[0]!.approvals.count - onAgentRun.length - decidedIds.length,
        pending: openRuns[0]!.approvals.pending - onAgentRun.length,
        approved: openRuns[0]!.approvals.approved - decidedIds.length,
        rejected: 0,
        requestIds: without(openRuns[0]!.approvals.requestIds, [...onAgentRun, ...decidedIds]),
      });
      expect(openRuns[0]?.approvals.requestIds).toEqual(expect.arrayContaining([...onAgentRun, ...decidedIds]));
      // The runs of an MCP client, of a chat thread and of the heartbeat tools hold only requests of the app module.
      const askedByRun = [
        [approvals.mcp.id],
        [approvals.thread.id],
        [approvals.heartbeatProject.id, approvals.heartbeatRule.id, approvals.heartbeatOf.id],
      ];
      for (const [index, ids] of askedByRun.entries()) {
        const [closedRun, openRun] = [closedRuns[index + 1], openRuns[index + 1]];
        expect(openRun?.approvals.requestIds.slice().sort()).toEqual([...ids].sort());
        expect(openRun?.approvals).toMatchObject({ count: ids.length, pending: ids.length });
        expect(closedRun?.approvals).toEqual({ count: 0, pending: 0, approved: 0, rejected: 0, requestIds: [] });
      }
      // A reference to a request: read as one that does not exist, refused by a send, and left out of the history.
      const [closedRefs, openRefs] = [okOf(refs.contexts), okOf(open.refs.contexts)];
      expect(openRefs.every((context) => context !== null)).toBe(true);
      expect(closedRefs.map((context) => context !== null)).toEqual([true, ...requests.map(() => false)]);
      expect(open.refs.accepted).toEqual([true, ...requests.map(() => true)]);
      expect(refs.accepted).toEqual([true, ...requests.map(() => false)]);
      expect(okOf(open.refs.history)).toEqual([1 + requests.length]);
      expect(okOf(refs.history)).toEqual([1]);
    },
  }),

  defineSurface({
    // The routes the `systemDatabases` manifest declares for the Transcripts database read it with SQL of their own. The
    // reads are asked while the app module is on, off and on again; the writes are asked while it is off only, where each
    // is refused and leaves the stored rows as they were (while it is on they would change them, which the routes' own
    // test asserts).
    name: "the transcript routes",
    appliesTo: (key) => key === "transcripts",
    observe: async (f) => {
      const { eventId } = await giveTranscriptRoutesContent(f);
      const id = f.item.id;
      const identity = transcriptIdentity();
      return {
        list: await read(() => createTranscriptListRouteHandler(dataPool)(transcriptUrl("/api/transcripts"))),
        detail: await read(() => createTranscriptDetailRouteHandler(dataPool)({ params: { id }, identity })),
        speakers: await read(() => createTranscriptSpeakersRouteHandler(dataPool)({ params: { id }, identity })),
        candidates: await read(() =>
          createTranscriptSpeakerCandidatesRouteHandler(dataPool)({ params: { id }, identity }),
        ),
        summaries: await read(() =>
          createTranscriptSummariesRouteHandler(dataPool)(
            transcriptUrl(`/api/transcript-summaries?eventIds=${eventId}`),
          ),
        ),
        eventActionItems: await read(() =>
          createEventTranscriptActionItemsRouteHandler(dataPool)({ params: { id: eventId }, identity }),
        ),
      };
    },
    shows: (f) => [
      f.item.id,
      f.title,
      ...(f.text === null ? [] : [f.text]),
      TRANSCRIPT_SPOKEN,
      transcriptRoutesOf().eventName,
    ],
    // A refusal names nothing but the route's own word for what is missing and, as it does for an id that names nothing,
    // the transcript the request named (the speakers route).
    echoes: (f) => [f.item.id],
    expectClosed: (closed, open, f) => {
      const { eventId } = transcriptRoutesOf();
      const listed = (answer: typeof open.list) =>
        z
          .object({ body: z.object({ transcripts: z.array(z.object({ id: z.string() }).passthrough()) }) })
          .parse(okOf(answer))
          .body.transcripts.map((transcript) => transcript.id);
      expect(listed(open.list)).toContain(f.item.id);
      for (const name of ["list", "detail", "speakers", "candidates", "eventActionItems"] as const) {
        expect(okOf(open[name]), name).toMatchObject({ status: 200 });
        expect(failureOfAttempt(closed[name]), name).toMatchObject(TRANSCRIPT_NOT_FOUND);
      }
      // The summaries are asked for the Event that has a transcript, and say there is none while the app module is off.
      expect(okOf(open.summaries)).toMatchObject({ status: 200, body: { [eventId]: { count: 1 } } });
      expect(okOf(closed.summaries)).toEqual({ status: 200, body: { [eventId]: { count: 0, doneCount: 0 } } });
      expect(namedIn(closed, [TRANSCRIPT_SPOKEN, transcriptRoutesOf().eventName])).toEqual([]);
    },
    whileClosed: async (f) => {
      const id = f.item.id;
      const identity = transcriptIdentity();
      const params = { id, actionItemId: "0" };
      const before = JSON.stringify(await storedState());
      const asked = {
        create: await read(() =>
          createCreateTranscriptionRouteHandler(dataPool)({ params: {}, body: { fileItemId: f.filesItem.id } }),
        ),
        rerun: await read(() => createRerunTranscriptionRouteHandler(dataPool)({ params: { id }, body: undefined })),
        remove: await read(() => createTranscriptDeleteRouteHandler(dataPool)({ params: { id }, identity })),
        assign: await read(() =>
          createTranscriptSpeakerAssignRouteHandler(dataPool)({
            params: { id, speaker: "SPEAKER_00" },
            body: { personId: world.person.id },
            identity,
          }),
        ),
        state: await read(() =>
          createTranscriptActionItemStateRouteHandler(dataPool)({ params, body: { state: "noted" } }),
        ),
        addTask: await read(() => createTranscriptActionItemTaskRouteHandler(dataPool)({ params, body: {}, identity })),
        removeTask: await read(() =>
          createTranscriptActionItemTaskRemoveRouteHandler(dataPool)({ params, body: undefined, identity }),
        ),
      };
      for (const [name, answer] of Object.entries(asked)) {
        expect(failureOfAttempt(answer), name).toMatchObject(
          name === "create" ? { status: 403, code: "app_module_disabled" } : TRANSCRIPT_NOT_FOUND,
        );
      }
      expect(JSON.stringify(await storedState())).toBe(before);
    },
  }),
];

/** The ids of the items a list or a query answered. */
function itemIdsOf<T extends { items: { id: string }[] }>(answer: Attempt<T>): string[] {
  return okOf(answer).items.map((entry) => entry.id);
}

/** Fails a test that reads the answer of a probe the surface did not ask. */
function failedProbe(name: string): never {
  throw new Error(`${name} was not probed`);
}

/**
 * Registers the setup and the rows of one app module. The setup seeds every app module, not only this one: rows compare
 * with what the others left, and a row must not pass because the tenant is emptier.
 */
export function registerLeakMatrix(key: AppModuleWithDatabases["key"]): void {
  beforeAll(async () => {
    adminPool = getTestPool();
    dataPool = await createRuntimeRolePool(adminPool, "alldots_data");
    await resetDatabase(adminPool);
    world = await seedAppModuleLeakWorld(adminPool, dataPool);
    for (const { key: seededKey } of APP_MODULES_WITH_DATABASES) {
      const data = await seedAppModuleLeakData(world, seededKey);
      fixtures.set(seededKey, data);
      channels.set(seededKey, await seedAppModuleLeakChannels(world, data));
      raised.set(seededKey, await seedAppModuleLeakRaised(world, data));
    }
    const projectItemId = await inTenant(() => createTestProjectItem(dataPool));
    await nameTestProject(world, projectItemId, "Control project");
    const heartbeat = await inTenant(() =>
      withTransaction(dataPool, (client) =>
        createHeartbeat(client, {
          projectItemId,
          name: "Control check",
          rule: { kind: "dailyTime", at: "09:00" },
          actionId: "core.agentRun",
          origin: "user",
        }),
      ),
    );
    const { findingId } = await seedGuidanceWithDriftFinding(world, projectItemId, "control");
    control = {
      projectItemId,
      heartbeatId: heartbeat.id,
      findingId,
      raised: await raiseAtProject(world, { id: projectItemId, heartbeatId: heartbeat.id }),
      chatReply: await failReply(world),
    };
  }, SEEDING_TEST_TIMEOUT_MS);

  afterEach(async () => {
    await setModules(ALL_ON);
  });

  afterAll(async () => {
    await dataPool?.end();
  });

  describe(`the app module '${key}'`, () => {
    for (const surface of SURFACES) {
      it.skipIf(surface.appliesTo?.(key) === false)(
        surface.name,
        async () => {
          const f = fixtures.get(key);
          if (!f) throw new Error(`${key} was not seeded`);
          await surface.run(f);
        },
        CASE_TEST_TIMEOUT_MS,
      );
    }
  });
}
