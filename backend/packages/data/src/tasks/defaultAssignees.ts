import { currentActingUserId } from "@alldots/shared";
import type { ItemPreWritePreparation, ItemPreWriteTransform } from "../chokePoint/hooks.js";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";

/**
 * A new task of a space without the key `assignees` is assigned to the person who makes it. `[]` and `null` are the
 * caller's choice of nobody and stay. A writer that names who asked (`requestedByUserId`) makes the task theirs. Else no
 * person makes a task of a project's agent (a writer with `agentProjectItemId`, also when a person approved the write)
 * or of work without an acting user. An occurrence of a series takes its series' assignees or none, so the Tasks module's own writes get no default. The Tasks database of a
 * personal tenant has no `assignees`.
 */
export const defaultAssigneesTransform: ItemPreWriteTransform = async ({ client, database, stored, patch, writer }) => {
  if (stored !== null || Object.hasOwn(patch, "assignees")) return patch;
  if (writer.systemProcess === "taskSeries") return patch;
  const userId = writer.requestedByUserId ?? (writer.agentProjectItemId === undefined ? currentActingUserId() : null);
  if (userId === null) return patch;
  const property = await getPropertyByKey(client, database.id, "assignees");
  if (property?.type !== "member") return patch;
  return { ...patch, assignees: [userId] };
};

/** A patch of a stored task gets no default. */
export const prepareDefaultAssignees: ItemPreWritePreparation = ({ patch }) =>
  Promise.resolve({ patch, deferredKeys: [] });
