// What the move of a project does with every tenant table, every column that can hold an id, every unique key that does
// not begin with the tenant and every queue task: the lists of the parts, and here what no part of a project touches.
// `listUnclassified` compares them with the catalog, so something new without a class stops the move and fails a test.
import type { PoolClient } from "pg";
import { CORE_TASK_NAMES, type CoreTaskName } from "@alldots/queue";
import type { ColumnClass, IdKind, PartClasses, TableEntry, TaskClass } from "./parts/part.js";
import { TRANSFER_PARTS } from "./transferParts.js";

const libraryImage = { holds: ["blob"], never: "the library never moves" } as const satisfies ColumnClass;
const mailItem = { holds: ["item"], never: "mail never moves" } as const satisfies ColumnClass;

/**
 * Tables of the tenant or its owner alone: mail, credentials, settings, the Inbox, the library, exports. A share moves
 * no mail row; the return takes the mail a space keeps itself (`returnMail.ts`).
 */
const STAYING: PartClasses = {
  tables: {
    app_preferences: { class: "stays", columns: { user_id: "user" } },
    credential_access_log: {
      class: "stays",
      columns: { item_id: { holds: ["item"], never: "names an item with a credential" } },
      keys: { credential_access_log_pkey: "rowStays" },
    },
    external_credentials: {
      class: "stays",
      columns: { item_id: "item" },
      keys: { external_credentials_pkey: "rowStays" },
    },
    inbox_attachments: {
      class: "stays",
      columns: {
        attachment_id: [],
        inbox_item_id: "item",
        blob_id: "blob",
        metadata: [],
        thumbnail_blob_id: "blob",
        reduced_blob_id: "blob",
        extraction: [],
      },
      keys: { inbox_attachments_pkey: "rowStays" },
    },
    library_cover_candidates: {
      class: "stays",
      columns: { item_id: "item" },
      keys: { library_cover_candidates_pkey: "rowStays" },
    },
    mail_account_server_settings: {
      class: "stays",
      columns: { mailbox_item_id: "item" },
      keys: { mail_account_server_settings_pkey: "rowStays" },
    },
    mail_account_sync_state: {
      class: "stays",
      columns: { item_id: "item", pass_lease_token: [] },
      keys: { mail_account_sync_state_pkey: "rowStays", mail_account_sync_state_graph_subscription_id_uq: "rowStays" },
    },
    mail_attachments: {
      class: "stays",
      columns: { id: "row", message_item_id: "item", blob_id: "blob" },
      keys: { mail_attachments_pkey: "rowStays" },
    },
    moved_ids: {
      class: "stays",
      columns: {
        space_tenant_id: { holds: ["tenant"], never: "names a space that has ended" },
        old_id: { holds: ["item", "database", "row"], never: "names what a space called it" },
        new_id: { holds: ["item", "database", "row"], never: "names what the owner calls it" },
      },
    },
    mail_drafts: {
      class: "stays",
      columns: {
        email_item_id: "item",
        mailbox_item_id: mailItem,
        thread_id: [],
        source_email_item_id: "item",
        to_recipients: [],
        cc_recipients: [],
        bcc_recipients: [],
        agent_run_id: [],
        conversation_id: [],
        reply_to_space_id: { holds: ["tenant"], never: "names a space" },
        reply_to_email_id: [],
      },
      keys: { mail_drafts_pkey: "rowStays" },
    },
    mail_folder_sync_state: {
      class: "stays",
      columns: { item_id: "item", client_backfill_lease_token: [] },
      keys: { mail_folder_sync_state_pkey: "rowStays" },
    },
    mail_message_content_cache: { class: "stays", columns: { item_id: "item" } },
    mail_message_flag_sync_state: {
      class: "stays",
      columns: { message_item_id: "item" },
      keys: { mail_message_flag_sync_state_pkey: "rowStays" },
    },
    mail_message_meta: {
      class: "stays",
      columns: { item_id: "item", thread_id: "row", envelope: [], mailbox_item_id: mailItem },
      keys: { mail_message_meta_pkey: "rowStays", mail_message_meta_mailbox_message_uq: "rowStays" },
    },
    mail_message_move_sync_state: {
      class: "stays",
      columns: {
        message_item_id: mailItem,
        mailbox_item_id: mailItem,
        source_evidence: [],
        operation_token: [],
        operation_evidence: [],
      },
    },
    mail_oauth_states: {
      class: "stays",
      columns: { id: "row", user_id: "user", mailbox_item_id: "item" },
      keys: { mail_oauth_states_pkey: "rowStays" },
    },
    mail_sent_copies: {
      class: "stays",
      columns: { id: "row", mailbox_item_id: "item" },
      keys: { mail_sent_copies_pkey: "rowStays" },
    },
    mail_thread_aliases: { class: "stays", columns: { from_thread_id: [], to_thread_id: "row" } },
    mail_thread_change_counters: { class: "stays", columns: { epoch: [] } },
    mail_thread_changes: { class: "stays", columns: { thread_id: [] } },
    mail_threads: {
      class: "stays",
      columns: { id: "row", item_id: mailItem },
      keys: { mail_threads_pkey: "rowStays" },
    },
    manifest_drift_findings: {
      class: "stays",
      columns: { id: "row", payload: [] },
      keys: { manifest_drift_findings_pkey: "rowStays" },
    },
    notification_preferences: { class: "stays", columns: { user_id: "user" } },
    // Mail alone reads it, and a space has none, so the copy of a person gets no row.
    person_email_index: { class: "stays", columns: { item_id: "item" } },
    push_deliveries: {
      class: "stays",
      columns: { id: "row", notification_id: "row", push_subscription_id: "row" },
      keys: { push_deliveries_pkey: "rowStays", push_deliveries_pair_idx: "rowStays" },
    },
    // Rows of a space alone: a share finds none, and the return erases them.
    shared_mail_messages: { class: "stays", columns: { email_id: "row", user_id: [], source_email_id: [] } },
    shared_mail_sources: {
      class: "stays",
      columns: { thread_id: [], user_id: [], source_thread_id: [], project_item_id: [] },
    },
    tenant_app_modules: { class: "stays", columns: {} },
    tenant_exports: {
      class: "stays",
      columns: { id: "row", requested_by: "user" },
      keys: { tenant_exports_pkey: "rowStays" },
    },
    tenant_keys: { class: "stays", columns: {} },
    tenant_observability_checks: {
      class: "stays",
      columns: { id: "row", detail: [] },
      keys: { tenant_observability_checks_pkey: "rowStays" },
    },
  },
  properties: {
    "books.cover": libraryImage,
    "books.coverOverride": libraryImage,
    "movies.cover": libraryImage,
    "movies.coverOverride": libraryImage,
    "recipes.photo": libraryImage,
    "folders.providerId": [],
    "mcpServers.connectionConfig": [],
    "sleepNights.skippedTriggerIds": [],
    "sleepSettings.shortcutTriggers": [],
    "sleepSettings.wakeCodes": [],
    "subscribedEvents.recurrenceId": [],
    "systemSettings.seededDefaultInboxTypes": [],
    // A hint to one person about their own thread. The copy of a thread in a space is made without it.
    "threads.suggestedProject": { holds: ["item", "tenant"], never: "mail never moves" },
  },
  tasks: {
    [CORE_TASK_NAMES.MAIL_LINK_PERSON_EMAILS]: "stays",
    [CORE_TASK_NAMES.MAILBOX_REMOVAL]: "stays",
    [CORE_TASK_NAMES.LIBRARY_METADATA_PROCESS]: "stays",
    [CORE_TASK_NAMES.MAIL_ACCOUNT_SYNC]: "stays",
    [CORE_TASK_NAMES.MAIL_ACCOUNT_SYNC_SWEEP]: "none",
    [CORE_TASK_NAMES.MAIL_SENT_COPY]: "none",
    [CORE_TASK_NAMES.SHARE_MAIL_THREAD]: "stays",
    [CORE_TASK_NAMES.SHARE_MAIL_REPLY]: "stays",
    [CORE_TASK_NAMES.SHARED_MAIL_SETTLE]: "none",
    [CORE_TASK_NAMES.SHARED_MAIL_BYTES]: "none",
    [CORE_TASK_NAMES.MAIL_SEARCH_REINDEX_SWEEP]: "none",
    [CORE_TASK_NAMES.MAIL_OAUTH_STATES_SWEEP]: "none",
    [CORE_TASK_NAMES.MAIL_CONTENT_CACHE_SWEEP]: "none",
    [CORE_TASK_NAMES.NOTIFICATION_FANOUT]: "none",
    [CORE_TASK_NAMES.PUSH_DISMISS]: "none",
    [CORE_TASK_NAMES.PUSH_BADGE_REFRESH]: "none",
    [CORE_TASK_NAMES.OBSERVABILITY_CHECK_SYSTEM]: "none",
    [CORE_TASK_NAMES.INBOX_ATTACHMENT_METADATA]: "stays",
    [CORE_TASK_NAMES.INBOX_VOICE_NOTE_TRANSCRIBE]: "stays",
    [CORE_TASK_NAMES.INBOX_SPACE_CONFIRM_SETTLE]: "stays",
    [CORE_TASK_NAMES.EXTERNAL_SIGN_IN_STATES_SWEEP]: "none",
    [CORE_TASK_NAMES.AUTH_RECORDS_SWEEP]: "none",
    [CORE_TASK_NAMES.QUEUE_FAILED_JOBS_PRUNE]: "none",
    [CORE_TASK_NAMES.TENANT_EXPORT]: "none",
    [CORE_TASK_NAMES.TENANT_EXPORT_EXPIRY_SWEEP]: "none",
    [CORE_TASK_NAMES.TENANT_PURGE]: "none",
    [CORE_TASK_NAMES.PEOPLE_LAST_CONTACT_RECOMPUTE]: "stays",
    [CORE_TASK_NAMES.PEOPLE_LAST_CONTACT_SWEEP]: "none",
    [CORE_TASK_NAMES.PEOPLE_LAST_CONTACT_TRANSCRIPTS_RECOMPUTE]: "none",
  },
};

/** Item ids in tables of no tenant, which the move does not write. */
export const GLOBAL_ITEM_COLUMNS: Readonly<Record<string, ColumnClass>> = {
  // An item transfer's is written by `moveItemToProject.ts#startTransfer`; the move reads the item again under lock.
  "project_transfers.project_item_id": {
    holds: ["item"],
    writer: "projectTransfer/startProjectShare.ts#requireShareableProject",
  },
  // Written by the start of an item's move under the project tree lock; the move reads it again under a row lock.
  "project_transfers.target_project_id": {
    holds: ["item"],
    writer: "projectTransfer/moveItemToProject.ts#startTransfer",
  },
  "space_event_bindings.event_id": { holds: ["item"], never: "names an event of a space" },
  "space_event_bindings.calendar_item_id": { holds: ["item"], never: "a calendar never moves" },
};

const LISTS: readonly PartClasses[] = [...TRANSFER_PARTS.map((part) => part.classes), STAYING];

/** Joins the lists; a name in two of them is a mistake that must not decide by order. */
function gather<T>(kind: string, pick: (list: PartClasses) => Readonly<Record<string, T>> | undefined): Map<string, T> {
  const gathered = new Map<string, T>();
  for (const [name, value] of LISTS.flatMap((list) => Object.entries(pick(list) ?? {}))) {
    if (gathered.has(name)) throw new Error(`The ${kind} '${name}' has two classes`);
    gathered.set(name, value);
  }
  return gathered;
}

export const TRANSFER_TABLES: ReadonlyMap<string, TableEntry> = gather("table", (list) => list.tables);
export const TRANSFER_PROPERTIES: ReadonlyMap<string, ColumnClass> = gather("property", (list) => list.properties);
export const TRANSFER_COMPUTED_KEYS: ReadonlyMap<string, ColumnClass> = gather("computed key", (list) => list.computed);
export const TRANSFER_TASKS: ReadonlyMap<string, TaskClass> = gather<TaskClass>("task", (list) => list.tasks);

/** The table each kind of id is a key of; a user is also named through the membership in the row's tenant. */
const KIND_TABLES: Readonly<Partial<Record<IdKind, readonly string[]>>> = {
  item: ["items"],
  blob: ["blobs"],
  database: ["databases"],
  property: ["properties"],
  relationDefinition: ["relation_definitions"],
  view: ["views"],
  user: ["tenant_memberships", "users"],
};

/** What the `row` columns name: any other table, or the row itself. */
function isKeyOf(kind: IdKind, column: string, tables: readonly string[]): boolean {
  if (kind === "row") return column === "id" || tables.length > 0;
  const expected = KIND_TABLES[kind];
  return expected !== undefined && tables.length > 0 && tables.every((table) => expected.includes(table));
}

/**
 * Every table, column and unique key of the catalog without a fitting class, and every class of something that is not
 * there; empty when the lists and the catalog agree. Reads the catalog alone, so it works in any scope.
 */
export async function listUnclassified(client: PoolClient): Promise<string[]> {
  const problems: string[] = [];
  const columns = await client.query<{
    table_name: string;
    column_name: string;
    is_json_or_id: boolean;
    keys: string[];
  }>(
    `SELECT c.relname::text AS table_name, a.attname::text AS column_name,
            a.atttypid IN ('uuid'::regtype, 'uuid[]'::regtype, 'json'::regtype, 'jsonb'::regtype) AS is_json_or_id,
            ARRAY(SELECT DISTINCT target.relname::text
                    FROM pg_constraint key
                    JOIN pg_class target ON target.oid = key.confrelid
                   WHERE key.contype = 'f' AND key.conrelid = c.oid AND a.attnum = ANY(key.conkey)) AS keys
       FROM pg_class c
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attname <> 'tenant_id'
        AND obj_description(c.oid, 'pg_class') = 'alldots:tenancy=tenant'`,
  );
  const stored = new Map<string, Map<string, { isJsonOrId: boolean; keys: string[] }>>();
  for (const row of columns.rows) {
    const table = stored.get(row.table_name) ?? new Map<string, { isJsonOrId: boolean; keys: string[] }>();
    table.set(row.column_name, { isJsonOrId: row.is_json_or_id, keys: row.keys });
    stored.set(row.table_name, table);
  }
  for (const [name, table] of stored) {
    const entry = TRANSFER_TABLES.get(name);
    if (!entry) {
      problems.push(`table ${name}`);
      continue;
    }
    for (const [column, { isJsonOrId, keys }] of table) {
      const columnClass = entry.columns[column];
      if (
        columnClass === undefined ? isJsonOrId : typeof columnClass === "string" && !isKeyOf(columnClass, column, keys)
      ) {
        problems.push(`column ${name}.${column}`);
      }
    }
  }
  for (const [name, entry] of TRANSFER_TABLES) {
    const table = stored.get(name);
    if (!table) problems.push(`no table ${name}`);
    else
      for (const column of Object.keys(entry.columns))
        if (!table.has(column)) problems.push(`no column ${name}.${column}`);
  }

  const uniqueKeys = await client.query<{ table_name: string; key_name: string }>(
    `SELECT c.relname::text AS table_name, i.relname::text AS key_name
       FROM pg_index x
       JOIN pg_class i ON i.oid = x.indexrelid
       JOIN pg_class c ON c.oid = x.indrelid
       LEFT JOIN pg_attribute first ON first.attrelid = c.oid AND first.attnum = x.indkey[0]
      WHERE c.relnamespace = 'public'::regnamespace AND x.indisunique AND first.attname IS DISTINCT FROM 'tenant_id'
        AND obj_description(c.oid, 'pg_class') = 'alldots:tenancy=tenant'`,
  );
  const storedKeys = new Set(uniqueKeys.rows.map((row) => `${row.table_name}.${row.key_name}`));
  const listedKeys = new Set(
    [...TRANSFER_TABLES].flatMap(([name, entry]) => Object.keys(entry.keys ?? {}).map((key) => `${name}.${key}`)),
  );
  for (const key of storedKeys) if (!listedKeys.has(key)) problems.push(`unique key ${key}`);
  for (const key of listedKeys) if (!storedKeys.has(key)) problems.push(`no unique key ${key}`);
  return problems.sort();
}

/** Every task of `names` without a class. */
export function listUnclassifiedTasks(
  names: readonly string[] = Object.values<CoreTaskName>(CORE_TASK_NAMES),
): string[] {
  return names.filter((name) => !TRANSFER_TASKS.has(name));
}
