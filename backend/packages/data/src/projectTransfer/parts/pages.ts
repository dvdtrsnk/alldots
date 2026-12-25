// The part `pages` of a shared project. Until a page can cross as a new document, a project with one is refused.
import { CORE_TASK_NAMES } from "@alldots/queue";
import { PAGES_MODULE_ID } from "../../seed/pagesModuleKey.js";
import { finds, holdsItemsOf, refusingPart } from "./part.js";

export const pagesPart = refusingPart(
  "pages",
  {
    tables: {
      docs: {
        class: "refused",
        columns: { id: "row", item_id: "item", last_edited_by_user: "user" },
        keys: { docs_pkey: "part" },
      },
      doc_updates: { class: "refused", columns: { doc_id: "row" }, keys: { doc_updates_pkey: "part" } },
      doc_snapshots: { class: "refused", columns: { doc_id: "row" }, keys: { doc_snapshots_pkey: "part" } },
      doc_snapshot_history: {
        class: "refused",
        columns: { id: "row", doc_id: "row" },
        keys: { doc_snapshot_history_pkey: "part" },
      },
      doc_history_updates: { class: "refused", columns: { doc_id: "row" }, keys: { doc_history_updates_pkey: "part" } },
    },
    properties: {
      "pages.parentItemId": { holds: ["item"], writer: "docs/lockLiveItem.ts#lockLiveItem" },
    },
    tasks: {
      [CORE_TASK_NAMES.ITEM_SEARCH_PAGE_TEXT]: "part",
      [CORE_TASK_NAMES.PAGE_TITLE_MIRROR]: "part",
      [CORE_TASK_NAMES.DOC_COMPACTION_SWEEP]: "none",
      [CORE_TASK_NAMES.DOC_HISTORY_CLEANUP]: "none",
      [CORE_TASK_NAMES.PAGE_ORPHAN_SWEEP]: "none",
    },
  },
  // The Pages database is made with the tenant's first page.
  async (client, { itemIds, schema }) =>
    (await finds(client, "SELECT 1 FROM docs WHERE tenant_id = app_tenant_default() AND item_id = ANY($1::uuid[])", [
      itemIds,
    ])) ||
    (await finds(
      client,
      `SELECT 1 FROM items WHERE tenant_id = app_tenant_default() AND database_id = $2 AND deleted_at IS NULL
          AND properties ->> 'parentItemId' = ANY($1::text[])`,
      [itemIds, schema.databases.get(PAGES_MODULE_ID) ?? null],
    )),
  async (client, schema) =>
    (await finds(client, "SELECT 1 FROM docs WHERE tenant_id = app_tenant_default()", [])) ||
    (await holdsItemsOf(client, schema, PAGES_MODULE_ID)),
);
