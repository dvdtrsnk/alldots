// The part `files` of a shared project. Until its bytes can cross, a project with a file is refused.
import { CORE_TASK_NAMES } from "@alldots/queue";
import { FILES_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { requireDatabaseId } from "../systemSchema.js";
import { finds, holdsItemsOf, refusingPart } from "./part.js";

const BLOB_WRITER = "blobs/blobReferenceWriteHook.ts#blobReferenceItemCreateHook";

export const filesPart = refusingPart(
  "files",
  {
    tables: {
      blobs: { class: "refused", columns: { id: "row" }, keys: { blobs_pkey: "part" } },
    },
    properties: {
      "files.file": { holds: ["blob"], writer: BLOB_WRITER },
    },
    tasks: { [CORE_TASK_NAMES.BLOBS_UNREFERENCED_SWEEP]: "none" },
  },
  async (client, { itemIds, schema }) =>
    (await finds(
      client,
      `SELECT 1 FROM item_relations edge
         JOIN items file ON file.tenant_id = edge.tenant_id AND file.id = CASE WHEN edge.item_a = ANY($1::uuid[]) THEN edge.item_b ELSE edge.item_a END
        WHERE edge.tenant_id = app_tenant_default() AND (edge.item_a = ANY($1::uuid[]) OR edge.item_b = ANY($1::uuid[]))
          AND file.database_id = $2 AND file.deleted_at IS NULL`,
      [itemIds, requireDatabaseId(schema, FILES_MODULE_ID)],
    )) ||
    (await finds(
      client,
      `SELECT 1 FROM items i
         JOIN properties p ON p.tenant_id = i.tenant_id AND p.database_id = i.database_id AND p.type IN ('file', 'files', 'image')
        WHERE i.tenant_id = app_tenant_default() AND i.id = ANY($1::uuid[])
          AND coalesce(i.properties -> p.key, 'null'::jsonb) NOT IN ('null'::jsonb, '[]'::jsonb)`,
      [itemIds],
    )),
  async (client, schema) =>
    (await holdsItemsOf(client, schema, FILES_MODULE_ID)) ||
    (await finds(client, "SELECT 1 FROM blobs WHERE tenant_id = app_tenant_default()", [])) ||
    (await finds(
      client,
      `SELECT 1 FROM items i
         JOIN properties p ON p.tenant_id = i.tenant_id AND p.database_id = i.database_id AND p.type IN ('file', 'files', 'image')
        WHERE i.tenant_id = app_tenant_default()
          AND coalesce(i.properties -> p.key, 'null'::jsonb) NOT IN ('null'::jsonb, '[]'::jsonb)`,
      [],
    )),
);
