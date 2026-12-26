// Queues the sending of a member's own `response` on a space Event (`boundEventReplyJob.ts`), in the transaction of
// the member's write. Only a member who holds a binding of the Event's series to answer through
// (`getActiveAnsweringBinding`) has their answer sent, and the job sends it only when the copy's account attends the
// meeting; a system writer's write of a member's value is stored only.
import { currentTenantScope } from "@alldots/shared";
import type { PersonalValueWriteHook } from "../../chokePoint/hooks.js";
import { boundMasterIdOf, isEventsDatabase } from "../boundEventWriteGuard.js";
import { getActiveAnsweringBinding } from "../calendarBindingStore.js";
import { enqueueCalendarBoundEventReply } from "./calendarAccountSyncEnqueue.js";

export const BOUND_EVENT_RESPONSE_PROPERTY_KEY = "response";

export const boundEventReplyPersonalWriteHook: PersonalValueWriteHook = async ({
  client,
  database,
  item,
  userId,
  writer,
  values,
}) => {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant" || writer.writerKind === "system") return;
  if (!isEventsDatabase(database) || !Object.hasOwn(values, BOUND_EVENT_RESPONSE_PROPERTY_KEY)) return;
  // Not locked: the job reads the binding again before it sends anything.
  if ((await getActiveAnsweringBinding(client, scope.tenantId, boundMasterIdOf(item), userId)) === null) return;
  await enqueueCalendarBoundEventReply(client, item.id, userId);
};
