// Composition point for the choke point's per-process hook registries: the one place that imports every
// domain's hook and registers it, so chokePoint/ never has to. Side-effect only. `index.ts` imports it first,
// so every process registers before any write; a test that deep-imports a choke-point module (bypassing the
// barrel) must import this file itself.
import { defaultAssigneesTransform, prepareDefaultAssignees } from "./tasks/defaultAssignees.js";
import {
  applyRecurrenceCommand,
  validateRecurrenceCommand,
  prepareRecurrenceCommand,
  projectRecurrenceApproval,
} from "./tasks/taskRecurrenceOwner.js";
import {
  sharedCopyEdgeChangedHook,
  sharedCopyEdgeDeleteHook,
  sharedCopyEdgeWriteHook,
  sharedCopyItemRestoreHook,
  sharedCopyItemUpdateHook,
  sharedCopyItemDeleteHook,
  sharedCopyItemPurgeHook,
} from "./projectTransfer/sharedCopyHooks.js";
import {
  sharedHealthEdgeChangedHook,
  sharedHealthItemDeleteHook,
  sharedHealthItemPurgeHook,
  sharedHealthItemRestoreHook,
} from "./projectTransfer/sharedHealthRecords/hooks.js";
import { eraseRecordsOfMember, queueAccountErasure } from "./projectTransfer/sharedHealthRecords/lifecycle.js";
import { forgetPlacesOfMember, sharedProjectPlacePurgeHook } from "./projects/sharedProjectPlacesHooks.js";
import { registerAccountErasureHook, registerMembershipEndHook } from "./tenancy/membershipsStore.js";
import { inboxTypeLockWriteHook, inboxTypeLockChangedHook } from "./inbox/inboxTypeLockHook.js";
import { inboxTypeEdgeChangedHook } from "./inbox/inboxTypeEdgeHook.js";
import { prepareProjectWrite, projectWriteTransform } from "./projects/projectWriteTransform.js";
import { projectPersonalPinHook } from "./projects/projectPersonalPinHook.js";
import { pointerRivalEdgeWriteHook } from "./projectTransfer/pointerEdges.js";
import { projectTreeEdgeDeleteHook, projectTreeEdgeWriteHook } from "./projects/projectTreeGuard.js";
import {
  projectSpaceEdgeChangedHook,
  projectSpaceEdgeWriteHook,
  projectSpaceNameUpdateHook,
  projectSpaceItemCreateHook,
  projectSpaceItemRestoreHook,
  projectSpaceProjectPurgePreLockHook,
  projectSpaceRootPreLockHook,
  projectSpaceTaskPurgePreLockHook,
} from "./projectTransfer/projectSpaceGuard.js";
import { taskTreeEdgeDeleteHook, taskTreeEdgeWriteHook } from "./tasks/taskTreeGuard.js";
import {
  taskCascadeExpansion,
  taskTreeCompletionHook,
  taskTreeItemDeletePreLockHook,
  taskTreeItemPurgePreLockHook,
  taskTreeItemRestorePreLockHook,
  taskTreeItemUpdatePreLockHook,
} from "./tasks/taskTreeCascade.js";
import {
  projectTreeEdgeChangedHook,
  projectTreeItemDeleteHook,
  projectTreeItemRestoreHook,
} from "./projects/projectTreeInvalidation.js";
import { booksPreWriteTransform } from "./library/booksPreWriteTransform.js";
import { libraryCoverPreWriteTransform, prepareLibraryCoverWrite } from "./library/libraryCoverHooks.js";
import { BOOKS_MODULE_ID, MOVIES_MODULE_ID } from "./seed/libraryModuleKeys.js";
import {
  mailboxConnectionLimitCreateHook,
  mailboxConnectionLimitUpdateHook,
} from "./mail/mailboxConnectionLimitHook.js";
import {
  mailboxServiceItemCreateHook,
  mailboxServiceItemUpdateHook,
  mailboxServiceItemUpdatePreLockHook,
} from "./mail/mailboxServiceHooks.js";
import { sanitizeMailHtml } from "./mail/htmlSanitize.js";
import { EMAILS_MODULE_ID, MAILBOXES_MODULE_ID, THREADS_MODULE_ID } from "./seed/emailModuleKeys.js";
import {
  keptMailEdgeDeleteHook,
  keptMailEdgeWriteHook,
  keptMailItemCreateHook,
  keptMailItemPreLockHook,
} from "./mail/sharedMail/sharedMailWriter.js";
import { registerItemReadProjection, registerSpaceOwnerOnlyProperties } from "./chokePoint/hooks.js";
import { registerRelatedRowContributor } from "./chokePoint/relatedContributors.js";
import { personMailThreadsRelatedRow } from "./mail/threadRelatedCount.js";
import { threadTaskPeopleEdgeChangedHook } from "./mail/threadTaskPeople.js";
import {
  type ItemCreateHook,
  type ItemDeleteHook,
  type ItemPreWritePreparation,
  type ItemPreWriteTransform,
  type ItemPurgeHook,
  type ItemRestoreHook,
  type ItemDeletePreLockHook,
  type ItemRestorePreLockHook,
  type ItemPurgePreLockHook,
  type ItemUpdateHook,
  type PersonalValueWriteHook,
  type ItemUpdatePreLockHook,
  type RelationEdgeBeforeLinkBreakHook,
  type RelationEdgeChangedHook,
  type RelationEdgeDeleteHook,
  type RelationEdgeWriteHook,
  registerItemCreateHook,
  registerItemPreWriteTransform,
  registerItemUpdateCommand,
  registerItemPatchApprovalContribution,
  registerItemUpdateHook,
  registerPersonalValueWriteHook,
  registerItemUpdatePreLockHook,
  registerItemDeletePreLockHook,
  registerItemRestorePreLockHook,
  registerItemPurgePreLockHook,
  registerRelationEdgeWriteHook,
  registerRelationEdgeDeleteApprovalGuard,
  registerRelationEdgeDeleteHook,
  registerRelationEdgeBeforeLinkBreakHook,
  registerRelationEdgeChangedHook,
  registerAutomationBatchReader,
  registerItemRestoreHook,
  registerItemDeleteHook,
  registerItemDeleteApprovalGuard,
  registerItemCascadeExpansion,
  registerItemDeleteImpactReader,
  registerItemPurgeHook,
} from "./chokePoint/hooks.js";
import { readAutomationForItems } from "./library/itemAutomationStore.js";
import { linkRuleItemCreateHook, linkRuleItemHook, linkRuleItemRestoreHook } from "./valueLinks/linkRuleItemHook.js";
import { linkRuleEdgeHook, linkRuleEdgeLockHook } from "./valueLinks/linkRuleEdgeHook.js";
import { eventAttachmentLinkReleaseEdgeChangedHook } from "./blobs/eventAttachmentLinkRelease.js";
import { valueLinkSourceDeleteHook } from "./valueLinks/valueLinkSourceDeleteHook.js";
import {
  mcpServerDeleteApprovalGuard,
  mcpServerItemCreateHook,
  mcpServerItemPurgePreLockHook,
  mcpServerItemTrashHook,
  mcpServerItemUpdateHook,
} from "./mcp/mcpServerWriteHook.js";
import {
  spaceSettingsDeleteApprovalGuard,
  spaceSettingsItemDeleteHook,
  spaceSettingsItemRestorePreLockHook,
} from "./tenancy/spaceSettingsGuard.js";
import { SYSTEM_SETTINGS_MODULE_ID } from "./systemSettings.js";
import { MCP_SERVERS_MODULE_ID } from "./seed/mcpModuleKeys.js";
import { recipePhotoWriteHook } from "./recipes/recipePhotoHook.js";
import { recipeSourceUrlWriteHook } from "./recipes/recipeSourceUrlHook.js";
import { mailMessageFlagsItemUpdateHook } from "./mail/mailMessageFlagSyncStore.js";
import { mailItemPurgeHook } from "./mail/mailPurgeHook.js";
import {
  cancelledOccurrencePurgeHook,
  cancelledOccurrencePurgePreLockHook,
  cancelledOccurrenceRestoreHook,
  trashedRegularDayHook,
  cancelledOccurrenceRestorePreLockHook,
} from "./calendar/cancelledOccurrences.js";
import {
  mailThreadChangeEdgeChangedHook,
  mailThreadChangeItemDeleteHook,
  mailThreadChangeItemRestoreHook,
  mailThreadChangeItemUpdateHook,
} from "./mail/mailThreadChangeHooks.js";
import { mailboxDeleteApprovalGuard, mailboxDeleteHook } from "./mail/mailboxDeleteHook.js";
import {
  COMPANIES_MODULE_ID,
  EVENTS_MODULE_ID,
  FILES_MODULE_ID,
  JOURNAL_MODULE_ID,
  PEOPLE_MODULE_ID,
  PROJECTS_MODULE_ID,
  TASKS_MODULE_ID,
} from "./seed/tenDatabaseKeys.js";
import { registerItemSearchGroup, registerThreadSearchGroup } from "./search/searchGroupRegistry.js";
import { sempThreadSearchGroup } from "./search/sempThreadSearch.js";
import { mailGlobalSearchGroup } from "./mail/mailGlobalSearchGroup.js";
import { registerCalendarFeedConsumer } from "./calendar/calendarSubscriptionSweep.js";
import { importSubscribedEvents } from "./calendar/subscribedEventsImport.js";
import { eventTimePreWriteTransform, prepareEventTime } from "./calendar/eventTime.js";
import { prepareZonedEventEdit, zonedEventEditTransform } from "./calendar/zonedEventEdit.js";
import {
  eventPushEdgeChangedHook,
  eventPushItemCreateHook,
  eventPushItemDeleteHook,
  eventPushItemRestoreHook,
  eventPushItemUpdateHook,
} from "./calendar/sync/eventPushHooks.js";
import {
  boundEventPushItemDeleteHook,
  boundEventPushItemRestoreHook,
  boundEventPushItemUpdateHook,
} from "./calendar/sync/boundEventPushHooks.js";
import { boundEventReplyPersonalWriteHook } from "./calendar/sync/boundEventReplyHooks.js";
import {
  boundEventDeleteGuard,
  boundEventDeletePreLockHook,
  boundEventEdgeDeleteApprovalGuard,
  boundEventEdgeDeleteHook,
  boundEventEdgeWriteHook,
  boundEventRestoreGuard,
  boundEventRestorePreLockHook,
  boundEventUpdateGuard,
  boundEventUpdatePreLockHook,
  eventDeleteApprovalGuard,
} from "./calendar/boundEventWriteGuard.js";
import { sharedCompanionDeleteHook, sharedCompanionRestoreHook } from "./calendar/sharedCompanionJob.js";
import { eventIcalIdentityTransform, prepareEventIcalIdentity } from "./calendar/eventIcalIdentityTransform.js";
import { nextOccurrenceDateTransform, prepareNextOccurrenceDate } from "./calendar/nextOccurrenceDateTransform.js";
import {
  seriesOccurrenceDeletePreLockHook,
  seriesOccurrenceFollowItemUpdateHook,
  seriesOccurrenceFollowPersonalWriteHook,
  seriesOccurrenceUpdatePreLockHook,
} from "./calendar/eventOccurrenceFollow.js";
import {
  nextOccurrenceSeriesItemDeleteHook,
  nextOccurrenceSeriesItemRestoreHook,
  nextOccurrenceSeriesItemUpdateHook,
} from "./calendar/nextOccurrenceSeriesHooks.js";
import { eventValidationItemCreateHook, eventValidationItemUpdateHook } from "./calendar/eventValidationHook.js";
import { eventRecurrenceItemCreateHook, eventRecurrenceItemUpdateHook } from "./calendar/eventRecurrenceHook.js";
import { daysElsewhereTransform, prepareDaysElsewhere } from "./calendar/eventDaysElsewhere.js";
import {
  exceptionStartTransform,
  prepareExceptionStart,
  prepareSyncedRecurrence,
  syncedEventItemCreateHook,
  syncedEventItemUpdateHook,
  syncedRecurrenceTransform,
} from "./calendar/syncedEventFields.js";
import {
  eventReminderValuesItemCreateHook,
  eventReminderValuesItemUpdateHook,
  eventReminderValuesPersonalWriteHook,
} from "./calendar/eventReminderValuesHook.js";
import { eventParticipantEdgeWriteHook } from "./calendar/eventParticipantEdgeHook.js";
import { defaultCalendarCreateHook } from "./calendar/defaultCalendarCreateHook.js";
import {
  accountCalendarEventDeleteHook,
  accountCalendarEventDeletePreLockHook,
  accountCalendarEventEdgeDeleteApprovalGuard,
  accountCalendarEventEdgeDeleteHook,
  accountCalendarEventEdgeWriteHook,
  accountCalendarEventUpdateHook,
  accountCalendarEventUpdatePreLockHook,
} from "./calendar/accountCalendarWriteGuard.js";
import { eventInvitationItemDeleteHook, eventInvitationItemUpdateHook } from "./calendar/eventInvitationHooks.js";
import {
  calendarItemCreateHook,
  calendarItemUpdateHook,
  calendarItemUpdatePreLockHook,
} from "./calendar/calendarRowHooks.js";
import { personBirthdayItemCreateHook, personBirthdayItemUpdateHook } from "./calendar/personBirthdayHook.js";
import {
  calendarItemDeleteHook,
  calendarItemDeletePreLockHook,
  calendarItemRestoreHook,
  calendarItemRestorePreLockHook,
} from "./calendar/calendarTrashHooks.js";
import { CALENDARS_MODULE_ID } from "./seed/calendarsKeys.js";
import { taskAssignedCreateHook, taskAssignedUpdateHook } from "./tasks/taskAssignedHook.js";
import {
  remindersResyncCreateHook,
  remindersResyncDeleteHook,
  remindersResyncRestoreHook,
  remindersResyncUpdateHook,
  remindersResyncPersonalWriteHook,
  resyncRemindersOfFormerMember,
} from "./calendar/remindersResyncHooks.js";
import {
  calendarSubscriptionUrlTransform,
  prepareCalendarSubscriptionUrl,
} from "./calendar/calendarSubscriptionUrlTransform.js";
import { taskRecurrenceItemUpdateHook } from "./tasks/taskRecurrenceItemUpdateHook.js";
import { seriesTaskFollowPersonalWriteHook } from "./tasks/taskOccurrenceFollow.js";
import { prepareTaskProposal, taskPreWriteTransform } from "./tasks/taskPreWriteTransform.js";
import { taskSourceEventLinkDetachEdgeChangedHook } from "./tasks/taskSourceEventLinkDetach.js";
import { taskHostEventEdgeChangedHook, taskHostEventScheduleItemUpdateHook } from "./tasks/taskHostEventHooks.js";
import { taskCompletedInEventHook } from "./tasks/taskCompletedInEventHook.js";
import { eventHostedTasksDeleteHook, eventHostedTasksRestoreHook } from "./tasks/eventHostedTasksHooks.js";
import {
  taskDeleteImpactReader,
  taskSeriesItemDeleteHook,
  taskSeriesItemDeletePreLockHook,
  taskSeriesItemPurgePreLockHook,
  taskSeriesItemRestoreHook,
  taskSeriesItemRestorePreLockHook,
} from "./tasks/taskSeriesTrash.js";
import { threadValueEdgeDeleteHook, threadValueEdgeWriteHook } from "./mail/threadValueEdges.js";
import {
  mailboxlessProjectPurgePreLockHook,
  mailboxlessThreadEdgeDeleteHook,
  mailboxlessThreadRestoreHook,
} from "./mail/mailboxlessThreads.js";
import { transcriptSpeakerEdgeWriteHook } from "./transcription/transcriptionSpeakerEdges.js";
import { transcriptProblemDeleteHook } from "./transcription/transcriptProblemDeleteHook.js";
import { transcriptSpeakerSuggestionEdgeChangedHook } from "./transcription/transcriptSpeakerSuggestion.js";
import { transcriptRestoreHook } from "./transcription/transcriptRestoreHook.js";
import {
  transcriptCompanyLinkReleaseEdgeChangedHook,
  transcriptCompanyLinkReleaseItemDeleteHook,
} from "./transcription/transcriptCompanyLinkRelease.js";
import { itemSearchCreateHook, itemSearchUpdateHook } from "./search/itemSearchIndexer.js";
import {
  itemSearchDeleteHook,
  itemSearchEdgeChangedHook,
  itemSearchInboxCreateHook,
  itemSearchInboxUpdateHook,
  itemSearchRestoreHook,
  itemSearchTitleUpdateHook,
} from "./search/itemSearchFanout.js";
import {
  libraryRatingItemCreateHook,
  libraryRatingItemUpdateHook,
  libraryWatchedWithEdgeWriteHook,
} from "./library/libraryRatingHooks.js";
import { journalItemCreateHook } from "./journal/journalWriteHook.js";
import { journalItemRestoreHook } from "./journal/journalRestoreHook.js";
import { inboxItemCreateHook } from "./inbox/inboxCreateHook.js";
import { idempotentResponsesPurgeHook } from "./inbox/idempotentResponsesPurgeHook.js";
import {
  proposalReferenceHoldCreateHook,
  proposalReferenceHoldUpdateHook,
  proposalReferenceItemDeleteHook,
  proposalReferenceItemRestoreHook,
  proposalReferenceItemUpdateHook,
} from "./inbox/proposalReferenceInvalidation.js";
import { journalDayRelinkItemCreateHook } from "./inbox/journalDayRelinkHook.js";
import { journalInboxClosedTargetsHider } from "./inbox/journalInboxClosedTargets.js";
import { transcriptionCheckpointsHider } from "./transcription/transcriptsAppModule.js";
import { registerClosedComputedValueHider } from "./appModules/closedComputedValues.js";
import { inboxTypeItemCreateHook, inboxTypeItemUpdateHook } from "./inbox/inboxTypeWriteHook.js";
import {
  inboxSourceEdgeDeleteHook,
  inboxSourceEdgeWriteHook,
  inboxTypeEdgeDeleteHook,
  inboxTypeEdgeWriteHook,
} from "./inbox/inboxSourceWriteHook.js";
import { blobReferenceItemCreateHook, blobReferenceItemUpdateHook } from "./blobs/blobReferenceWriteHook.js";
import { filesItemPreWriteTransform } from "./blobs/filesItemPreWriteTransform.js";
import {
  peopleLastContactEdgeChangedHook,
  peopleLastContactItemDeleteHook,
  peopleLastContactItemRestoreHook,
  peopleLastContactItemUpdateHook,
} from "./people/lastContactHooks.js";
import { projectDerivedValueEdgeChangedHook } from "./derived/projectDerivedValueHook.js";
import { PAGES_MODULE_ID } from "./seed/pagesModuleKey.js";
import {
  hostItemDeleteHook,
  hostItemRestoreHook,
  pageItemDeleteHook,
  pageItemPurgePreLockHook,
  pageItemRestoreHook,
} from "./docs/pageTrash.js";
import { mailboxItemRestoreHook } from "./mail/mailboxRestoreHook.js";
import {
  keepWakeDaysInOnePlan,
  prepareSleepWrite,
  sleepItemCreateHook,
  sleepItemUpdateHook,
  sleepNightUpdatePreLockHook,
  sleepPreWriteTransform,
  sleepResyncCreateHook,
  sleepResyncDeleteHook,
  sleepResyncRestoreHook,
  sleepResyncUpdateHook,
} from "./sleep/sleepWriteHooks.js";
import { SLEEP_NIGHTS_MODULE_ID, SLEEP_PLANS_MODULE_ID, SLEEP_SETTINGS_MODULE_ID } from "./seed/sleepModuleKeys.js";
import {
  appBlockingItemCreateHook,
  appBlockingItemDeleteHook,
  appBlockingPreWriteTransform,
  prepareAppBlockingWrite,
} from "./appBlocking/appBlockingWriteHooks.js";
import { APP_BLOCKING_PAUSES_MODULE_ID, APP_BLOCKING_SETTINGS_MODULE_ID } from "./seed/appBlockingModuleKeys.js";

// Each list below is the complete, ordered set of rules for one write event: hooks run sequentially in list order
// inside the writer's transaction, and the first rejection rolls the write back. Order matters only within a list.

/** Per owning module, in run order; each transform receives the previous one's output. */
const itemPreWriteTransforms: readonly (readonly [string, ItemPreWriteTransform, ItemPreWritePreparation])[] = [
  // Before the Tasks transform: once a preparation defers a key, no later one of its module can be prepared.
  [TASKS_MODULE_ID, defaultAssigneesTransform, prepareDefaultAssignees],
  [TASKS_MODULE_ID, taskPreWriteTransform, prepareTaskProposal],
  [
    BOOKS_MODULE_ID,
    booksPreWriteTransform,
    async (context) => ({
      patch: await booksPreWriteTransform(context),
      deferredKeys: [],
    }),
  ],
  // Library cover properties, after the Books year rule above.
  [BOOKS_MODULE_ID, libraryCoverPreWriteTransform, prepareLibraryCoverWrite],
  [MOVIES_MODULE_ID, libraryCoverPreWriteTransform, prepareLibraryCoverWrite],
  [PROJECTS_MODULE_ID, projectWriteTransform, prepareProjectWrite],
  [
    FILES_MODULE_ID,
    filesItemPreWriteTransform,
    async ({ stored, patch }) => ({
      patch,
      deferredKeys: stored === null && !Object.hasOwn(patch, "type") && Object.hasOwn(patch, "file") ? ["type"] : [],
    }),
  ],
  // Events: the time transform first, so the iCalendar sequence compares normalized times.
  [EVENTS_MODULE_ID, eventTimePreWriteTransform, prepareEventTime],
  // A user's or agent's time edit of an Event with its own zone, read in the tenant's zone, is stored in the Event's.
  [EVENTS_MODULE_ID, zonedEventEditTransform, prepareZonedEventEdit],
  [EVENTS_MODULE_ID, eventIcalIdentityTransform, prepareEventIcalIdentity],
  // A `recurrence` edit of a synced series clears its raw rule, before the next occurrence day reads the rule.
  [EVENTS_MODULE_ID, syncedRecurrenceTransform, prepareSyncedRecurrence],
  // A new start time of a series is its exceptions' too, in the Event's zone and unless the edit above cleared them.
  [EVENTS_MODULE_ID, exceptionStartTransform, prepareExceptionStart],
  // A series keeps leaving out its days that are in another project, whatever list a write gives it.
  [EVENTS_MODULE_ID, daysElsewhereTransform, prepareDaysElsewhere],
  // The next occurrence day of a recurring Event, after the time transform normalized it.
  [EVENTS_MODULE_ID, nextOccurrenceDateTransform, prepareNextOccurrenceDate],
  // A calendar subscription's `subscriptionUrl` is normalized and judged before the row is written.
  [CALENDARS_MODULE_ID, calendarSubscriptionUrlTransform, prepareCalendarSubscriptionUrl],
  // Sleep databases: HH:MM times, valid values, one settings item and one exception per night.
  [SLEEP_SETTINGS_MODULE_ID, sleepPreWriteTransform, prepareSleepWrite],
  [SLEEP_PLANS_MODULE_ID, sleepPreWriteTransform, prepareSleepWrite],
  [SLEEP_NIGHTS_MODULE_ID, sleepPreWriteTransform, prepareSleepWrite],
  // App blocking databases: refused while the app module is off, then the shape rules.
  [APP_BLOCKING_SETTINGS_MODULE_ID, appBlockingPreWriteTransform, prepareAppBlockingWrite],
  [APP_BLOCKING_PAUSES_MODULE_ID, appBlockingPreWriteTransform, prepareAppBlockingWrite],
];

/** Per owning module; a pre-lock hook only takes the locks that must precede the item's row lock. */
const itemUpdatePreLockHooks: readonly (readonly [string, ItemUpdatePreLockHook])[] = [
  // Lock order: the default mark before the calendar's row.
  [CALENDARS_MODULE_ID, calendarItemUpdatePreLockHook],
  // Lock order: the night's lock before the exception's row, as the PUT does.
  [SLEEP_NIGHTS_MODULE_ID, sleepNightUpdatePreLockHook],
  // Lock order: the mailbox's sync guard, the calendar sync guard and the sync state row before the Mailboxes row, as
  // a removal takes them.
  [MAILBOXES_MODULE_ID, mailboxServiceItemUpdatePreLockHook],
  // Lock order: an Event's account calendar before the Event's row, as a calendar trash takes them.
  [EVENTS_MODULE_ID, accountCalendarEventUpdatePreLockHook],
  // Lock order: a bound Event's member membership and binding before the Event's row, as its sync takes them.
  [EVENTS_MODULE_ID, boundEventUpdatePreLockHook],
  // Lock order: a series' row before its occurrence item's, as a series change its occurrences follow takes them.
  [EVENTS_MODULE_ID, seriesOccurrenceUpdatePreLockHook],
  // Lock order: the task tree lock before a completed task's row, as a move takes it before the rows of its edge, so
  // the subtasks the completion cascade reads cannot move under it.
  [TASKS_MODULE_ID, taskTreeItemUpdatePreLockHook],
];

const itemDeletePreLockHooks: readonly (readonly [string, ItemDeletePreLockHook])[] = [
  // The root of a project space is refused before anything is locked, also when an agent's request is judged.
  [PROJECTS_MODULE_ID, projectSpaceRootPreLockHook],
  // Lock order: the default mark before the calendar's row.
  [CALENDARS_MODULE_ID, calendarItemDeletePreLockHook],
  // The task tree before any task row, as an edge writer takes it before it locks the tasks of the edge.
  [TASKS_MODULE_ID, taskTreeItemDeletePreLockHook],
  // The whole recurring task series, before the cascade locks the named task.
  [TASKS_MODULE_ID, taskSeriesItemDeletePreLockHook],
  // Lock order: an Event's account calendar before the Event's row, as a calendar trash takes them.
  [EVENTS_MODULE_ID, accountCalendarEventDeletePreLockHook],
  // See the update hook of the same name.
  [EVENTS_MODULE_ID, boundEventDeletePreLockHook],
  // Lock order: a series' row before its occurrence item's, as a series change its occurrences follow takes them.
  [EVENTS_MODULE_ID, seriesOccurrenceDeletePreLockHook],
];

const itemRestorePreLockHooks: readonly (readonly [string, ItemRestorePreLockHook])[] = [
  // See the delete hook of the same name.
  [PROJECTS_MODULE_ID, projectSpaceRootPreLockHook],
  // The settings item of a space is refused before the restore locks its row.
  [SYSTEM_SETTINGS_MODULE_ID, spaceSettingsItemRestorePreLockHook],
  [CALENDARS_MODULE_ID, calendarItemRestorePreLockHook],
  // See the update hook of the same name.
  [EVENTS_MODULE_ID, boundEventRestorePreLockHook],
  // Lock order: a series' row before its occurrence item's, as the trash and the purge of the occurrence take them.
  [EVENTS_MODULE_ID, cancelledOccurrenceRestorePreLockHook],
  [TASKS_MODULE_ID, taskTreeItemRestorePreLockHook],
  [TASKS_MODULE_ID, taskSeriesItemRestorePreLockHook],
];

const itemPurgePreLockHooks: readonly (readonly [string, ItemPurgePreLockHook])[] = [
  [PAGES_MODULE_ID, pageItemPurgePreLockHook],
  // See the delete hook of the same name.
  [PROJECTS_MODULE_ID, projectSpaceRootPreLockHook],
  // What a purged project or parent task held in a project space gets the root, once the purge removed its edges.
  [PROJECTS_MODULE_ID, projectSpaceProjectPurgePreLockHook],
  [PROJECTS_MODULE_ID, mailboxlessProjectPurgePreLockHook],
  [TASKS_MODULE_ID, taskTreeItemPurgePreLockHook],
  // Under the lock of the task tree.
  [TASKS_MODULE_ID, projectSpaceTaskPurgePreLockHook],
  [TASKS_MODULE_ID, taskSeriesItemPurgePreLockHook],
  [MCP_SERVERS_MODULE_ID, mcpServerItemPurgePreLockHook],
  // Lock order: a series' row before its occurrence item's, as their trash takes them.
  [EVENTS_MODULE_ID, cancelledOccurrencePurgePreLockHook],
];

/** After a real insert. */
const itemCreateHooks: readonly ItemCreateHook[] = [
  // Events: the date and time rules judge what the transforms stored.
  eventValidationItemCreateHook,
  eventRecurrenceItemCreateHook,
  syncedEventItemCreateHook,
  blobReferenceItemCreateHook,
  mcpServerItemCreateHook,
  // After the blob reference hook.
  recipePhotoWriteHook,
  // Recipe `sourceUrl`, after the photo hook.
  recipeSourceUrlWriteHook,
  itemSearchCreateHook,
  itemSearchInboxCreateHook,
  libraryRatingItemCreateHook,
  journalItemCreateHook,
  journalDayRelinkItemCreateHook,
  inboxItemCreateHook,
  inboxTypeItemCreateHook,
  mailboxConnectionLimitCreateHook,
  // An account created with Calendars on queues its first calendar sync pass.
  mailboxServiceItemCreateHook,
  // A company created with a `web` feeds the resolver rules like an update of its `web`.
  linkRuleItemCreateHook,
  eventReminderValuesItemCreateHook,
  // A new Event gets its calendar, after every Events rule above accepted it.
  defaultCalendarCreateHook,
  // An Event created in a writable account calendar is queued for its provider, once its calendar edge exists.
  eventPushItemCreateHook,
  // Calendars: name, colour and single-default rules.
  calendarItemCreateHook,
  personBirthdayItemCreateHook,
  sleepItemCreateHook,
  appBlockingItemCreateHook,
  // A wake day is in at most one plan; after the sleep validation hook.
  keepWakeDaysInOnePlan,
  // Every change of sleep data, or of the System settings time zone, enqueues the debounced resync push. After the
  // validation and plan hooks, so a refused write enqueues nothing.
  sleepResyncCreateHook,
  // Every write that can change a reminders-feed fire time enqueues the debounced resync push. After the validation
  // hooks, so a refused write throws before it enqueues.
  remindersResyncCreateHook,
  taskAssignedCreateHook,
  // A Processing proposals card holds the items it names.
  proposalReferenceHoldCreateHook,
  // In a project space, an item that ends the transaction without a project gets the root.
  projectSpaceItemCreateHook,
];

/** After the row update. */
const itemUpdateHooks: readonly ItemUpdateHook[] = [
  sharedCopyItemUpdateHook,
  // A user's or agent's change of an Event in a read-only account calendar is refused before any other rule runs.
  accountCalendarEventUpdateHook,
  // Another member's change of a space Event bound to its member's calendar is refused unless the member allows it.
  boundEventUpdateGuard,
  // A cancelled, restored or moved occurrence recomputes its series' next occurrence day.
  nextOccurrenceSeriesItemUpdateHook,
  eventValidationItemUpdateHook,
  eventRecurrenceItemUpdateHook,
  syncedEventItemUpdateHook,
  // After the Event rules, so a refused series change changes no occurrence.
  seriesOccurrenceFollowItemUpdateHook,
  projectSpaceNameUpdateHook,
  blobReferenceItemUpdateHook,
  mcpServerItemUpdateHook,
  recipePhotoWriteHook,
  recipeSourceUrlWriteHook,
  mailMessageFlagsItemUpdateHook,
  // A change of a property a thread list row reads stamps the rows it reaches.
  mailThreadChangeItemUpdateHook,
  taskRecurrenceItemUpdateHook,
  itemSearchUpdateHook,
  itemSearchTitleUpdateHook,
  itemSearchInboxUpdateHook,
  libraryRatingItemUpdateHook,
  inboxTypeItemUpdateHook,
  mailboxConnectionLimitUpdateHook,
  // Switching an account's Mail off pauses its sync and queues the removal of its mail; on resumes the sync.
  mailboxServiceItemUpdateHook,
  linkRuleItemHook,
  peopleLastContactItemUpdateHook,
  eventReminderValuesItemUpdateHook,
  calendarItemUpdateHook,
  personBirthdayItemUpdateHook,
  sleepItemUpdateHook,
  keepWakeDaysInOnePlan,
  // A task's `hiddenUntil` and `effectiveDate` follow its host Events' dates and times (the task's own `date` is
  // handled by the Tasks transform).
  taskHostEventScheduleItemUpdateHook,
  // A task set to `done` before the end of its last host event is completed in that event; back to `notDone` or
  // `wontDo` removes the edge. After the host-state hooks and the recurrence advance.
  taskCompletedInEventHook,
  // A task set to `done` completes its open subtasks, each through its own write.
  taskTreeCompletionHook,
  sleepResyncUpdateHook,
  // A moved Event queues an updated invitation.
  eventInvitationItemUpdateHook,
  // A change of an account calendar Event's provider fields is queued for its provider, after every rule above.
  eventPushItemUpdateHook,
  // A change of a bound space Event is queued for its member's provider.
  boundEventPushItemUpdateHook,
  remindersResyncUpdateHook,
  taskAssignedUpdateHook,
  // A Processing proposals card holds the items it newly names.
  proposalReferenceHoldUpdateHook,
  // An open Processing proposals card that refers to an archived project becomes `invalid` in the same transaction.
  proposalReferenceItemUpdateHook,
];

/**
 * Per trashed row of the cascade. The Event lock order (`valueLinkSourceDeleteHook`, then
 * `transcriptCompanyLinkReleaseItemDeleteHook`, then `eventHostedTasksDeleteHook`) is part of the contract.
 */
const itemDeleteHooks: readonly ItemDeleteHook[] = [
  // The settings item of a space is never trashed.
  spaceSettingsItemDeleteHook,
  // A space's MCP server is trashed by its owner or the system alone.
  mcpServerItemTrashHook,
  // A user's or agent's trash of an Event in a read-only account calendar is refused before any other hook runs.
  accountCalendarEventDeleteHook,
  boundEventDeleteGuard,
  // The day of a trashed exception is kept while the start it names still tells it.
  trashedRegularDayHook,
  nextOccurrenceSeriesItemDeleteHook,
  itemSearchDeleteHook,
  // Where a copy in a shared project is followed or shown.
  sharedCopyItemDeleteHook,
  sharedHealthItemDeleteHook,
  // A user's or agent's trash of a Mailboxes item is refused (only the mailbox removal, as the system writer,
  // trashes it).
  mailboxDeleteHook,
  // A trashed message, mailbox, folder, project, company or person stamps the thread list rows it reaches.
  mailThreadChangeItemDeleteHook,
  valueLinkSourceDeleteHook,
  peopleLastContactItemDeleteHook,
  // A transcript's company link ends when its Event is trashed.
  transcriptCompanyLinkReleaseItemDeleteHook,
  // A trashed page takes its subpages and its block in the parent's document with it.
  pageItemDeleteHook,
  // A trashed item of any database but Pages takes its live subpages with it.
  hostItemDeleteHook,
  // A system, subscription or last own calendar cannot be deleted; the default mark moves to another own calendar
  // and the calendar's live Events are trashed with it.
  calendarItemDeleteHook,
  // Trashing an Event returns its hosted tasks to their day (edges stay). After the host-state hooks, which the
  // recomputations use.
  eventHostedTasksDeleteHook,
  // Deleting any instance of a recurring task series trashes the whole series under one `deletedAt`: turns the
  // repeat rule off and records its instance. After the value-link detach, which makes the attachments' links
  // their own.
  taskSeriesItemDeleteHook,
  sleepResyncDeleteHook,
  appBlockingItemDeleteHook,
  // A trashed Event queues a cancellation.
  eventInvitationItemDeleteHook,
  // A trashed account calendar Event is queued for deletion at its provider.
  eventPushItemDeleteHook,
  boundEventPushItemDeleteHook,
  sharedCompanionDeleteHook,
  transcriptProblemDeleteHook,
  remindersResyncDeleteHook,
  proposalReferenceItemDeleteHook,
  // A trashed project leaves the subtrees of its ancestors.
  projectTreeItemDeleteHook,
];

/** Per restored row of the cascade; a restore sends no invitation. */
const itemRestoreHooks: readonly ItemRestoreHook[] = [
  sharedCopyItemRestoreHook,
  sharedHealthItemRestoreHook,
  // A space's MCP server is restored by its owner or the system alone.
  mcpServerItemTrashHook,
  // Another member's restore of a bound space Event is refused unless the member allows it.
  boundEventRestoreGuard,
  nextOccurrenceSeriesItemRestoreHook,
  itemSearchRestoreHook,
  transcriptRestoreHook,
  // A restored Journal entry takes its period back, or the restore is refused while another entry holds it.
  journalItemRestoreHook,
  // A restored company feeds the resolver rules like an update of its `web`.
  linkRuleItemRestoreHook,
  peopleLastContactItemRestoreHook,
  pageItemRestoreHook,
  // A restored mailbox without a sync state gets a default one; its folders and messages of its deletion epoch
  // return.
  mailboxItemRestoreHook,
  mailboxlessThreadRestoreHook,
  mailThreadChangeItemRestoreHook,
  // Restore brings back the subpages of the item's deletion epoch.
  hostItemRestoreHook,
  // Restore brings back the calendar's Events of its deletion epoch.
  calendarItemRestoreHook,
  // Restoring an Event removes its hosted tasks' edges instead of relinking, locking the tasks first.
  eventHostedTasksRestoreHook,
  // Restoring any instance of a recurring task series restores it and turns the repeat rule back on.
  taskSeriesItemRestoreHook,
  sleepResyncRestoreHook,
  remindersResyncRestoreHook,
  // A restored account calendar Event is queued for its provider again.
  eventPushItemRestoreHook,
  // Before the push of the restore is recorded, the day is off the list of its series.
  cancelledOccurrenceRestoreHook,
  boundEventPushItemRestoreHook,
  sharedCompanionRestoreHook,
  // A Processing proposals card returns to `proposed` when the item it refers to comes back.
  proposalReferenceItemRestoreHook,
  // A restored project joins the subtrees of its ancestors again.
  projectTreeItemRestoreHook,
  // An item whose project was purged meanwhile gets the root of its project space.
  projectSpaceItemRestoreHook,
];

/** Per row actually removed by the purge. */
const itemPurgeHooks: readonly ItemPurgeHook[] = [
  // Purging a Processing proposals card sweeps the expired stored responses of its card actions.
  idempotentResponsesPurgeHook,
  mailItemPurgeHook,
  // The day of a purged occurrence item stays cancelled on its live series.
  cancelledOccurrencePurgeHook,
  sharedCopyItemPurgeHook,
  sharedHealthItemPurgeHook,
  sharedProjectPlacePurgeHook,
];

const relationEdgeWriteHooks: readonly RelationEdgeWriteHook[] = [
  pointerRivalEdgeWriteHook,
  transcriptSpeakerEdgeWriteHook,
  threadValueEdgeWriteHook,
  libraryWatchedWithEdgeWriteHook,
  inboxTypeEdgeWriteHook,
  inboxTypeLockWriteHook,
  inboxSourceEdgeWriteHook,
  eventParticipantEdgeWriteHook,
  // A user's or agent's move of an Event into a read-only account calendar.
  accountCalendarEventEdgeWriteHook,
  boundEventEdgeWriteHook,
  // The root of a project space stays the root, and gives way to the project an item is put into. Before the tree
  // guard, whose refusals would name another reason.
  projectSpaceEdgeWriteHook,
  // A parent edge of the project hierarchy, from either side, for every writer.
  projectTreeEdgeWriteHook,
  taskTreeEdgeWriteHook,
  sharedCopyEdgeWriteHook,
];

const relationEdgeDeleteHooks: readonly RelationEdgeDeleteHook[] = [
  threadValueEdgeDeleteHook,
  mailboxlessThreadEdgeDeleteHook,
  inboxTypeEdgeDeleteHook,
  inboxSourceEdgeDeleteHook,
  // A user's or agent's move of an Event out of a read-only account calendar.
  accountCalendarEventEdgeDeleteHook,
  boundEventEdgeDeleteHook,
  // Clearing or replacing a parent edge of the project hierarchy takes the tree's locks before the edge row goes.
  projectTreeEdgeDeleteHook,
  taskTreeEdgeDeleteHook,
  sharedCopyEdgeDeleteHook,
];

const relationEdgeChangedHooks: readonly RelationEdgeChangedHook[] = [
  sharedCopyEdgeChangedHook,
  sharedHealthEdgeChangedHook,
  itemSearchEdgeChangedHook,
  inboxTypeLockChangedHook,
  // Removing a `Files.events` edge ends the file's company link. Must precede `linkRuleEdgeHook`: it reads the
  // file's `projects` link, which that hook deletes.
  eventAttachmentLinkReleaseEdgeChangedHook,
  linkRuleEdgeHook,
  // An edge of an Emails or Threads item stamps the thread list rows it changes
  // and publishes their `mailThread` invalidations (the company and project edges, the link engine's included).
  mailThreadChangeEdgeChangedHook,
  peopleLastContactEdgeChangedHook,
  // Removing a transcript's Event edge ends its company link and detaches the Event from the transcript's project
  // and people links.
  transcriptCompanyLinkReleaseEdgeChangedHook,
  // Removing a Tasks `sourceEvents` edge detaches the Event from the task's project and people links of any state.
  // After `linkRuleEdgeHook`, which recomputes the links that are `on`.
  taskSourceEventLinkDetachEdgeChangedHook,
  projectDerivedValueEdgeChangedHook,
  // An edge that reaches a project announces the project's ancestors, whose collections count what lies below them.
  projectTreeEdgeChangedHook,
  // Each reported create or delete of an Inbox type edge (a repeated create included) queues the Inbox tick and
  // the recompute of the item's Journal day.
  inboxTypeEdgeChangedHook,
  // A task's `hiddenUntil` and `effectiveDate` follow its host-event edges.
  taskHostEventEdgeChangedHook,
  // Transcripts `event` and Events `people` edge changes queue the speaker suggestion of the affected transcripts.
  // It touches nothing else, so its position does not matter.
  transcriptSpeakerSuggestionEdgeChangedHook,
  threadTaskPeopleEdgeChangedHook,
  // An Event moved into, out of or between account calendars is queued for its providers.
  eventPushEdgeChangedHook,
  // In a project space, an item whose project was cleared gets the root unless the transaction gives it another.
  projectSpaceEdgeChangedHook,
];

/** A user or agent edge write, before the write ends a value link; lock only. */
const relationEdgeBeforeLinkBreakHooks: readonly RelationEdgeBeforeLinkBreakHook[] = [
  // Takes the item row `linkRuleEdgeHook` locks.
  linkRuleEdgeLockHook,
];

/** After the member's rows are written; the validating hooks first, so a refused write enqueues nothing. */
const personalValueWriteHooks: readonly PersonalValueWriteHook[] = [
  eventReminderValuesPersonalWriteHook,
  projectPersonalPinHook,
  // These two run these hooks again for each stored occurrence they write.
  seriesOccurrenceFollowPersonalWriteHook,
  seriesTaskFollowPersonalWriteHook,
  remindersResyncPersonalWriteHook,
  boundEventReplyPersonalWriteHook,
];

for (const [moduleId, transform, prepare] of itemPreWriteTransforms) {
  registerItemPreWriteTransform(moduleId, transform, prepare);
}
for (const [moduleId, hook] of itemUpdatePreLockHooks) registerItemUpdatePreLockHook(moduleId, hook);
for (const [moduleId, hook] of itemDeletePreLockHooks) registerItemDeletePreLockHook(moduleId, hook);
for (const [moduleId, hook] of itemRestorePreLockHooks) registerItemRestorePreLockHook(moduleId, hook);
for (const [moduleId, hook] of itemPurgePreLockHooks) registerItemPurgePreLockHook(moduleId, hook);
for (const hook of itemCreateHooks) registerItemCreateHook(hook);
for (const hook of itemUpdateHooks) registerItemUpdateHook(hook);
for (const hook of personalValueWriteHooks) registerPersonalValueWriteHook(hook);
for (const hook of itemDeleteHooks) registerItemDeleteHook(hook);
// A member who goes takes the copies of their health records along.
registerMembershipEndHook(eraseRecordsOfMember);
registerAccountErasureHook(queueAccountErasure);
// A member who goes loses where they had the shared project.
registerMembershipEndHook(forgetPlacesOfMember);
// The devices of a member who goes drop the reminders of the space.
registerMembershipEndHook(resyncRemindersOfFormerMember);
for (const hook of itemRestoreHooks) registerItemRestoreHook(hook);
for (const hook of itemPurgeHooks) registerItemPurgeHook(hook);
for (const hook of relationEdgeWriteHooks) registerRelationEdgeWriteHook(hook);
for (const hook of relationEdgeDeleteHooks) registerRelationEdgeDeleteHook(hook);
for (const hook of relationEdgeChangedHooks) registerRelationEdgeChangedHook(hook);
for (const hook of relationEdgeBeforeLinkBreakHooks) registerRelationEdgeBeforeLinkBreakHook(hook);

// The mail a space keeps is written by `mail/sharedMail/` alone.
registerItemCreateHook(keptMailItemCreateHook);
registerRelationEdgeWriteHook(keptMailEdgeWriteHook);
registerRelationEdgeDeleteHook(keptMailEdgeDeleteHook);
for (const moduleId of [EMAILS_MODULE_ID, THREADS_MODULE_ID]) {
  registerItemDeletePreLockHook(moduleId, keptMailItemPreLockHook);
  registerItemRestorePreLockHook(moduleId, keptMailItemPreLockHook);
}

// Module-specific extensions of update, trash and approval: at most one per module.
registerItemPatchApprovalContribution(TASKS_MODULE_ID, projectRecurrenceApproval);
registerItemUpdateCommand(TASKS_MODULE_ID, {
  key: "recurrence",
  transform: taskPreWriteTransform,
  validate: validateRecurrenceCommand,
  prepare: prepareRecurrenceCommand,
  consume: ({ client, stored, patch, writer }, value) => {
    if (!stored) throw new Error("Task command requires an existing item");
    return applyRecurrenceCommand(client, stored, patch, value, writer);
  },
});
// An agent run's request to trash a Mailboxes item is refused before it is queued for approval.
registerItemDeleteApprovalGuard(MAILBOXES_MODULE_ID, mailboxDeleteApprovalGuard);
registerItemDeleteApprovalGuard(MCP_SERVERS_MODULE_ID, mcpServerDeleteApprovalGuard);
registerItemDeleteApprovalGuard(SYSTEM_SETTINGS_MODULE_ID, spaceSettingsDeleteApprovalGuard);
registerItemDeleteApprovalGuard(EVENTS_MODULE_ID, eventDeleteApprovalGuard);
// The same for its request to take an Event out of its calendar, in the order of the edge delete hooks.
registerRelationEdgeDeleteApprovalGuard(accountCalendarEventEdgeDeleteApprovalGuard);
registerRelationEdgeDeleteApprovalGuard(boundEventEdgeDeleteApprovalGuard);
// A recurring task's trash covers its whole series; the delete impact reader feeds the delete preview and the
// `item.delete` approval projection.
registerItemCascadeExpansion(TASKS_MODULE_ID, taskCascadeExpansion);
registerItemDeleteImpactReader(TASKS_MODULE_ID, taskDeleteImpactReader);
registerAutomationBatchReader(readAutomationForItems);

// Read-time registries.
registerItemReadProjection({
  ownerModuleId: EMAILS_MODULE_ID,
  project: (item) =>
    typeof item.properties.body === "string"
      ? {
          ...item,
          properties: {
            ...item.properties,
            body: sanitizeMailHtml(item.properties.body, { allowRemoteImages: false }),
          },
        }
      : item,
});

// The address of an MCP server often carries the key of the account it connects.
registerSpaceOwnerOnlyProperties(MCP_SERVERS_MODULE_ID, ["connectionConfig"]);

// The Inbox entries of a Journal day quote the proposals of a disabled app module, and the Files item of a recording
// holds the checkpoints of its transcription; a reader is told nothing of either while the app module is off.
registerClosedComputedValueHider(journalInboxClosedTargetsHider);
registerClosedComputedValueHider(transcriptionCheckpointsHider);

registerItemSearchGroup({ type: "task", ownerModuleIds: [TASKS_MODULE_ID] });
registerItemSearchGroup({ type: "event", ownerModuleIds: [EVENTS_MODULE_ID] });
registerItemSearchGroup({ type: "project", ownerModuleIds: [PROJECTS_MODULE_ID] });
registerItemSearchGroup({ type: "contact", ownerModuleIds: [PEOPLE_MODULE_ID, COMPANIES_MODULE_ID] });
registerItemSearchGroup({ type: "journal", ownerModuleIds: [JOURNAL_MODULE_ID] });
registerItemSearchGroup({ type: "file", ownerModuleIds: [FILES_MODULE_ID] });
registerThreadSearchGroup(mailGlobalSearchGroup);
registerThreadSearchGroup(sempThreadSearchGroup);

// A person's related collections list their mail threads under Threads (the People manifest omits the Emails
// collection).
registerRelatedRowContributor(PEOPLE_MODULE_ID, personMailThreadsRelatedRow);

// A downloaded ICS feed becomes the calendar's `subscribedEvents` items. Not a write hook: the feed sweep calls it
// inside its own per-calendar transaction.
registerCalendarFeedConsumer(async (client, feed) => {
  await importSubscribedEvents(client, feed);
});
