import type { ItemRow } from "../types.js";

/**
 * Returns the day on which the task is displayed, without changing its properties. An occurrence of a series is
 * shown on its `date`, which differs from its `occurrenceDate` once the person moves it; without a date it falls
 * back to the `occurrenceDate`.
 */
export function taskDisplayDay(task: Pick<ItemRow, "properties">): string | null {
  const { occurrenceDate, status, completedOn, effectiveDate, date } = task.properties;
  if (typeof occurrenceDate === "string" && occurrenceDate !== "") {
    return typeof date === "string" && date !== "" ? date : occurrenceDate;
  }
  if ((status === "done" || status === "wontDo") && typeof completedOn === "string" && completedOn !== "")
    return completedOn;
  if (typeof effectiveDate === "string" && effectiveDate !== "") return effectiveDate;
  return typeof date === "string" && date !== "" ? date : null;
}
