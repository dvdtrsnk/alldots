// The part `recordings` of a shared project. Until recordings and transcripts can cross, a project with a transcript, or
// with a task a transcript keeps the state of, is refused.
import { CORE_TASK_NAMES } from "@alldots/queue";
import { requireDefinition } from "../systemSchema.js";
import { TRANSCRIPTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { finds, holdsItemsOf, refusingPart } from "./part.js";

export const recordingsPart = refusingPart(
  "recordings",
  {
    tables: {
      recording_requests: {
        class: "refused",
        columns: { file_item_id: "item", event_item_id: "item", project_item_id: "item" },
      },
      transcript_action_item_states: {
        class: "refused",
        columns: { transcript_item_id: "item", task_item_id: "item", owner_person_id: "item" },
      },
    },
    tasks: {
      [CORE_TASK_NAMES.TRANSCRIPTION_JOB]: "part",
      [CORE_TASK_NAMES.TRANSCRIPTION_CREATE]: "part",
      [CORE_TASK_NAMES.TRANSCRIPT_CARD_RECOMPUTE]: "stays",
      [CORE_TASK_NAMES.TRANSCRIPT_SPEAKER_SUGGESTION]: "part",
    },
  },
  async (client, { itemIds, schema }) =>
    (await finds(
      client,
      `SELECT 1 FROM item_relations edge
         JOIN items transcript ON transcript.tenant_id = edge.tenant_id AND transcript.id = edge.item_b AND transcript.deleted_at IS NULL
        WHERE edge.tenant_id = app_tenant_default() AND edge.relation_definition_id = $2 AND edge.item_a = ANY($1::uuid[])`,
      [itemIds, requireDefinition(schema, "projects.transcripts").id],
    )) ||
    (await finds(
      client,
      `SELECT 1 FROM transcript_action_item_states
        WHERE tenant_id = app_tenant_default() AND task_item_id = ANY($1::uuid[])`,
      [itemIds],
    )) ||
    (await finds(
      client,
      `SELECT 1 FROM recording_requests WHERE tenant_id = app_tenant_default() AND project_item_id = ANY($1::uuid[])`,
      [itemIds],
    )),
  async (client, schema) =>
    (await holdsItemsOf(client, schema, TRANSCRIPTS_MODULE_ID)) ||
    (await finds(client, "SELECT 1 FROM recording_requests WHERE tenant_id = app_tenant_default()", [])),
);
