// The part `events` of a shared project. Until events and their calendar bindings can cross, a project with an event is
// refused. An event that only a task names stays behind a pointer.
import { CORE_TASK_NAMES } from "@alldots/queue";
import { CALENDARS_MODULE_ID, SUBSCRIBED_EVENTS_MODULE_ID } from "../../seed/calendarsKeys.js";
import { EVENTS_MODULE_ID } from "../../seed/tenDatabaseKeys.js";
import { requireDefinition } from "../systemSchema.js";
import { finds, holdsItemsOf, refusingPart } from "./part.js";

const ACCOUNT_ROWS_STAY = { class: "stays" } as const;

export const eventsPart = refusingPart(
  "events",
  {
    tables: {
      calendar_event_push_state: { class: "refused", columns: { event_item_id: "item", lease_id: [] } },
      event_remote_state: {
        class: "refused",
        columns: { event_item_id: "item", calendar_item_id: "item", base_snapshot: [] },
      },
      bound_event_push_state: {
        class: "refused",
        columns: { event_item_id: "item", source_binding_id: [], lease_id: [] },
      },
      bound_event_remote_state: {
        class: "refused",
        columns: {
          calendar_item_id: "item",
          base_snapshot: [],
          space_tenant_id: { holds: ["tenant"], never: "names the space the event already is in" },
          space_event_id: { holds: ["item"], never: "names an event of a space" },
        },
      },
      bound_event_kept_days: {
        class: "refused",
        columns: {
          account_item_id: { holds: ["item"], never: "names a calendar account, which never moves" },
          space_tenant_id: { holds: ["tenant"], never: "names the space of the bound series" },
          space_event_id: { holds: ["item"], never: "names an event of a space" },
          kept: [],
          base: [],
          trashed: [],
        },
      },
      bound_event_sync_records: {
        class: "refused",
        columns: { event_item_id: "item", binding_id: [], fingerprint: [], replaced_values: [] },
      },
      event_merge_proposals: {
        class: "refused",
        columns: {
          id: "row",
          event_item_id: "item",
          space_tenant_id: { holds: ["tenant"], never: "names the space of the proposed event" },
          space_event_id: { holds: ["item"], never: "names an event of a space" },
        },
      },
      calendar_account_sync_state: { ...ACCOUNT_ROWS_STAY, columns: { account_item_id: "item", apply_pass_id: [] } },
      calendar_feed_state: { ...ACCOUNT_ROWS_STAY, columns: { calendar_item_id: "item" } },
      calendar_push_channels: {
        ...ACCOUNT_ROWS_STAY,
        columns: { account_item_id: "item", calendar_item_id: "item" },
      },
      calendar_remote_state: { ...ACCOUNT_ROWS_STAY, columns: { calendar_item_id: "item" } },
    },
    properties: {
      "events.seriesId": {
        holds: ["item"],
        writer: "calendar/materializeEventOccurrence.ts#materializeEventOccurrence",
      },
      "events.recurrence": [],
      "events.exceptionDates": [],
      "events.recurrenceId": [],
    },
    tasks: {
      [CORE_TASK_NAMES.CALENDAR_SUBSCRIPTION_SWEEP]: "none",
      [CORE_TASK_NAMES.CALENDAR_ACCOUNT_SYNC]: "stays",
      [CORE_TASK_NAMES.CALENDAR_ACCOUNT_SYNC_SWEEP]: "none",
      [CORE_TASK_NAMES.CALENDAR_ACCOUNT_CLEANUP]: "stays",
      [CORE_TASK_NAMES.CALENDAR_EVENT_PUSH]: "part",
      [CORE_TASK_NAMES.CALENDAR_BOUND_EVENT_PUSH]: "part",
      [CORE_TASK_NAMES.CALENDAR_SPACE_EVENT_PAIRING]: "part",
      [CORE_TASK_NAMES.CALENDAR_MERGE_PROPOSALS]: "part",
      [CORE_TASK_NAMES.CALENDAR_BOUND_EVENT_REPLY]: "part",
      [CORE_TASK_NAMES.CALENDAR_INVITATION_RESPOND]: "part",
      [CORE_TASK_NAMES.CALENDAR_ATTENDEES_CHANGE]: "part",
      [CORE_TASK_NAMES.CALENDAR_PUSH_CHANNELS]: "stays",
      [CORE_TASK_NAMES.CALENDAR_PUSH_CHANNELS_SWEEP]: "none",
    },
  },
  (client, { itemIds, schema }) =>
    finds(
      client,
      `SELECT 1 FROM item_relations edge
         JOIN items event ON event.tenant_id = edge.tenant_id AND event.id = edge.item_b AND event.deleted_at IS NULL
        WHERE edge.tenant_id = app_tenant_default() AND edge.relation_definition_id = $2 AND edge.item_a = ANY($1::uuid[])`,
      [itemIds, requireDefinition(schema, "projects.events").id],
    ),
  async (client, schema) =>
    (await holdsItemsOf(client, schema, EVENTS_MODULE_ID)) ||
    (await holdsItemsOf(client, schema, CALENDARS_MODULE_ID)) ||
    (await holdsItemsOf(client, schema, SUBSCRIBED_EVENTS_MODULE_ID)),
);
