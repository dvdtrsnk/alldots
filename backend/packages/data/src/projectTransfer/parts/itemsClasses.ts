// What the move does with the tables, columns, keys and jobs of the part `items`.
import { CORE_TASK_NAMES } from "@alldots/queue";
import type { ColumnClass, PartClasses } from "./part.js";

const TRANSFER_TABLE = "written by the transfer alone, which knows both tenants";

const transferItem = { holds: ["item"], never: TRANSFER_TABLE } as const satisfies ColumnClass;
const transferCopy = { holds: ["item", "database"], never: TRANSFER_TABLE } as const satisfies ColumnClass;
const parkedIds = {
  holds: ["item", "database", "property", "relationDefinition", "view", "row"],
  never: TRANSFER_TABLE,
} as const satisfies ColumnClass;
/** The key of a create that a job makes can have the id of what it was made from. */
const createKey = {
  holds: ["item", "row"],
  never: "is compared with the key of a repeated create alone",
} as const satisfies ColumnClass;
const transferTenant = { holds: ["tenant"], never: TRANSFER_TABLE } as const satisfies ColumnClass;
/** A card is found by what it names, and the move, which waits for its writer, ends or patches it. */
const cardReference = {
  holds: ["item"],
  never: "names nothing that `referencedItemIds` or `results` of the card do not name",
} as const satisfies ColumnClass;

export const ITEMS_CLASSES: PartClasses = {
  tables: {
    items: {
      class: "moves",
      columns: {
        id: "row",
        database_id: "database",
        properties: { byKey: "properties" },
        computed: { byKey: "computed" },
        created_by: "user",
        last_edited_by: "user",
      },
      keys: { items_pkey: "rowMoves" },
    },
    item_relations: {
      class: "moves",
      columns: {
        id: "row",
        relation_definition_id: "relationDefinition",
        item_a: "item",
        item_b: "item",
        metadata: [],
      },
      keys: { item_relations_pkey: "rowMoves", item_relations_relation_definition_id_item_a_item_b_key: "rowMoves" },
    },
    // Those of an inline database of the project; a system database is found by its key.
    databases: {
      class: "moves",
      columns: {
        id: "row",
        parent_item_id: { holds: ["item"], writer: "chokePoint/databasesStore.ts#holdLiveParentItem" },
        owner_project_item_id: { holds: ["item"], never: "only the seed names one, a system project" },
      },
      keys: { databases_pkey: "rowMoves" },
    },
    properties: {
      class: "moves",
      columns: {
        id: "row",
        database_id: "database",
        config: {
          holds: ["database", "relationDefinition", "option"],
          writer: "chokePoint/databasesStore.ts#getDatabaseForKeyShare",
        },
      },
      keys: { properties_pkey: "rowMoves", properties_database_id_key_key: "rowMoves" },
    },
    relation_definitions: {
      class: "moves",
      columns: { id: "row", property_id_a: "property", property_id_b: "property" },
      keys: {
        relation_definitions_pkey: "rowMoves",
        relation_definitions_property_id_a_key: "rowMoves",
        relation_definitions_property_id_b_key: "rowMoves",
      },
    },
    rollup_dependencies: {
      class: "moves",
      columns: {
        rollup_property_id: "property",
        relation_definition_id: "relationDefinition",
        source_database_id: "database",
      },
      keys: { rollup_dependencies_pkey: "rowMoves" },
    },
    views: {
      class: "moves",
      columns: {
        id: "row",
        database_id: "database",
        config: { holds: ["item", "database"], writer: "chokePoint/viewsStore.ts#holdNamedItems" },
        creator_project_item_id: "item",
      },
      keys: {
        views_pkey: "rowMoves",
        views_one_default_per_db: "rowMoves",
        views_database_system_key_uq: "rowMoves",
      },
    },
    // Only a curated view has rows, and it belongs to no database, so it stays.
    view_items: {
      class: "parked",
      columns: { view_id: "view", item_id: "item" },
      keys: { view_items_pkey: "rowStays" },
    },
    task_recurrence: {
      class: "moves",
      columns: {
        item_id: "item",
        rule: [],
        series_id: { holds: ["row"], never: "names no item" },
        template: [],
        trashed_active_item_id: "item",
      },
      keys: { task_recurrence_pkey: "rowMoves" },
    },
    project_kept_dates: { class: "moves", columns: { item_id: "item", kept_date: [] } },
    idempotency_keys: {
      class: "moves",
      columns: {
        database_id: { holds: ["database"], never: "is written with the item, whose key to its database holds it" },
        item_id: "item",
        key: createKey,
      },
    },
    value_links: {
      class: "moves",
      columns: { id: "row", item_id: "item" },
      keys: { value_links_pkey: "rowMoves" },
    },
    value_link_sources: {
      class: "moves",
      columns: { id: "row", link_id: "row", source_item_id: "item" },
      keys: { value_link_sources_pkey: "rowMoves" },
    },
    // Those on an inline database of the project; one on a database that stays is parked.
    agent_database_grants: { class: "moves", columns: { project_item_id: "item", database_id: "database" } },
    item_search_index: {
      class: "rebuilt",
      columns: { item_id: "item", database_id: "database" },
      keys: { item_search_index_pkey: "rowMoves" },
    },
    member_property_values: {
      class: "rebuilt",
      columns: {
        user_id: "user",
        item_id: "item",
        property_id: "property",
        value: { holds: ["option"], never: "a personal property has fixed options" },
        copied_from: { holds: ["item"], never: "names a personal Event, and the move builds these rows without it" },
      },
    },
    item_origins: {
      class: "parked",
      columns: {
        item_id: "item",
        proposal_id: { holds: ["item"], never: "an Inbox card never moves" },
        inbox_item_id: "item",
        source_transcript_id: "item",
      },
    },
    project_mail_signals: { class: "parked", columns: { project_item_id: "item" } },
    space_profiles: { class: "stays", columns: { project_item_id: "item" } },
    sync_changes: {
      class: "stays",
      columns: {
        user_id: [],
        message: {
          holds: ["item", "database"],
          never: "the reset row of the move makes a client read everything again",
        },
      },
      keys: { sync_changes_pkey: "rowStays" },
    },
    idempotent_responses: {
      class: "stays",
      columns: {
        user_id: [],
        body: { holds: ["item"], never: "the answer a repeated request gets for a day, as it was given" },
      },
    },
    notifications: {
      class: "stays",
      columns: {
        id: "row",
        user_id: "user",
        payload: { holds: ["item", "tenant"], never: "tells what happened before the move" },
        source_id: { holds: ["item", "row"], never: "tells what happened before the move" },
        link_href: { holds: ["item"], never: "tells what happened before the move" },
      },
      keys: { notifications_pkey: "rowStays" },
    },
    personal_space_links: {
      class: "stays",
      columns: {
        id: "row",
        database_key: {
          holds: ["database"],
          never: "is the key of a database, or its id when it has none; " + TRANSFER_TABLE,
        },
        item_a_tenant_id: transferTenant,
        item_a: transferItem,
        item_b_tenant_id: transferTenant,
        item_b: transferItem,
        metadata: [],
      },
    },
    shared_project_places: {
      class: "stays",
      columns: {
        space_tenant_id: transferTenant,
        project_item_id: transferItem,
        parent_project_id: transferItem,
        areas: [],
      },
    },
    project_returned_pages: { class: "stays", columns: { page_id: "item", item_id: transferItem } },
    project_returned_values: {
      class: "stays",
      columns: {
        id: { holds: ["row"], never: "names no item" },
        item_id: "item",
        property_id: "row",
        value: [],
        project_id: transferItem,
      },
      keys: { project_returned_values_pkey: "rowStays" },
    },
    project_transfer_copies: {
      class: "stays",
      columns: {
        space_tenant_id: transferTenant,
        original_id: transferCopy,
        copy_id: transferCopy,
        base: { holds: ["option"], never: "names options by key, for comparison alone" },
        offer: { holds: ["option"], never: "names options by key, for the copy that is being written" },
        shown_project_ids: transferItem,
      },
    },
    // The copies of health records: written by their own module, and erased before a project goes back.
    shared_health_records: {
      class: "stays",
      columns: {
        item_id: transferItem,
        user_id: "user",
        source_item_id: transferItem,
        removed_project_ids: transferItem,
      },
    },
    shared_health_record_items: {
      class: "stays",
      columns: {
        item_id: transferItem,
        record_item_id: transferItem,
        source_item_id: transferItem,
        source_blob_id: { holds: ["blob"], never: "names a blob of the tenant the record comes from" },
      },
    },
    project_transfer_parked_rows: {
      class: "stays",
      columns: { id: "row", space_tenant_id: transferTenant, item_id: transferItem, parked_row: parkedIds },
    },
    moved_create_keys: {
      class: "stays",
      columns: { key: createKey, item_id: transferItem, space_tenant_id: transferTenant },
    },
    task_habits: {
      class: "stays",
      columns: { series_id: { holds: ["row"], never: "names no item" }, schedule_epochs: [] },
    },
  },
  properties: {
    "tasks.sinceTime": { holds: ["item"], writer: "tasks/taskHostEventState.ts#recomputeTaskHostState" },
    "tasks.seriesId": {
      holds: ["row"],
      never: "names no item; the writer of a stored day holds the series' current task",
    },
    "tasks.recurrence": [],
    "tasks.assignees": { holds: ["user"], never: "only a space has it" },
    "processingProposals.proposal": cardReference,
    "processingProposals.aiProposal": cardReference,
    "processingProposals.userOverrides": cardReference,
    "processingProposals.userEditedKeys": [],
    "processingProposals.referencedItemIds": {
      holds: ["item"],
      writer: "inbox/proposalReferenceInvalidation.ts#holdReferencedItems",
    },
    "processingProposals.results": {
      holds: ["item"],
      never: "written by the confirm, which made or locked each of them",
    },
    "processingProposals.resultItemId": {
      holds: ["item"],
      never: "written by the confirm, which made or locked it",
    },
    "processingProposals.history": cardReference,
    "processingProposals.candidates": cardReference,
    "processingProposals.typeCandidates": [],
    "processingProposals.recognizedTypeId": [],
    "processingProposals.invalidReason": cardReference,
    "processingProposals.context": cardReference,
    "processingProposals.spaceConfirm": { holds: ["item", "tenant"], never: "names a project of a space" },
    "processingProposals.splitFromProposalId": { holds: ["item"], never: "an Inbox card never moves" },
  },
  // The date of the original of a person's copy, which names nothing.
  computed: { "people.lastContactFloor": [] },
  tasks: {
    [CORE_TASK_NAMES.ITEM_SEARCH_BACKFILL]: "ends",
    [CORE_TASK_NAMES.ITEM_SEARCH_REINDEX_DEPENDENTS]: "requeued",
    [CORE_TASK_NAMES.ROLLUP_RECOMPUTE]: "requeued",
    [CORE_TASK_NAMES.ROLLUP_RECOMPUTE_FULL]: "requeued",
    // The move does not start while a column of the project is being converted.
    [CORE_TASK_NAMES.PROPERTY_TYPE_MIGRATION]: "stays",
    [CORE_TASK_NAMES.VALUE_LINKS_PROPAGATE]: "ends",
    [CORE_TASK_NAMES.DERIVED_VALUES_INVALIDATE]: "ends",
    [CORE_TASK_NAMES.TASK_HOST_EVENT_ENDED]: "requeued",
    [CORE_TASK_NAMES.JOURNAL_INBOX_RECOMPUTE]: "stays",
    [CORE_TASK_NAMES.REMINDERS_RESYNC]: "none",
    [CORE_TASK_NAMES.FORMER_MEMBER_UNASSIGN]: "none",
    [CORE_TASK_NAMES.ITEM_TRASH_PURGE_SWEEP]: "none",
    // Run in the personal tenant of an original, which is copied and stays.
    [CORE_TASK_NAMES.SYNC_SHARED_COPY]: "stays",
    [CORE_TASK_NAMES.SYNC_SHARED_COPIES_OF_MEMBER]: "none",
    [CORE_TASK_NAMES.DELETE_SHARED_HEALTH_BYTES]: "none",
    [CORE_TASK_NAMES.ERASE_SHARED_HEALTH_OF_ACCOUNT]: "none",
    [CORE_TASK_NAMES.FORGET_SHARED_PROJECT_PLACES]: "none",
    // Run in the personal tenant for a diary entry, which stays.
    [CORE_TASK_NAMES.LINK_JOURNAL_SHARED_EVENTS]: "stays",
    [CORE_TASK_NAMES.PROJECT_TRANSFER]: "none",
    [CORE_TASK_NAMES.PROJECT_TRANSFER_SWEEP]: "none",
  },
};
