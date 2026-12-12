import { DateTime } from "luxon";
import type {
  ItemPreWritePreparation,
  ItemPreWriteTransform,
  ItemPreWriteTransformContext,
} from "../chokePoint/hooks.js";
import type { ItemRow } from "../types.js";
import type { WriterKind } from "../chokePoint/writerKind.js";
import { ValidationError } from "../errors.js";
import { assertValidTimezone, normalizeWallClockTime } from "../timezone.js";
import { getSystemTimezone } from "../systemSettings.js";
import { deriveTaskTime } from "./deriveTaskTime.js";
import { firstPlannedDay, taskSinceRule } from "./taskSinceRule.js";
import { appendLog, readTrail, trailToStored, withBaseTime, withSegment, type Trail } from "./taskTrail.js";
import { firstOccurrenceAfter } from "./nextDueDate.js";
import { getTaskRecurrenceBySeriesId } from "./taskRecurrenceStore.js";
import { computeTaskHostState, loadHostEventsRelation, readLiveHostEvents } from "./taskHostEventState.js";

const CALENDAR_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** A task closed for good on a day: done, or one the person decided not to do. */
const isClosedStatus = (status: unknown): boolean => status === "done" || status === "wontDo";

/**
 * Judges the resulting state of a create or patch (stored values merged with the patch) and returns normalized
 * `date`, `timeFrom`, `timeTo`, the derived `time` and a non-blank `name`. See
 * docs/architecture/domain-calendar-tasks-and-media.md#pre-write-transform.
 *
 * A write naming `status` must name a nonempty string; one that does not leaves it alone, so a legacy task
 * without one can still be written. Schedule validation runs only when its keys are named, so a status-only write
 * does not revalidate a legacy schedule.
 */
export const prepareTaskWrite = async ({
  stored,
  patch,
}: Pick<ItemPreWriteTransformContext, "stored" | "patch">): Promise<Record<string, unknown>> => {
  const creating = stored === null;
  const nameNamed = patch.name !== undefined;
  const timeNamed = patch.date !== undefined || patch.timeFrom !== undefined || patch.timeTo !== undefined;
  if (Object.hasOwn(patch, "status")) assertStatusNamed(patch.status);
  if (!creating && !nameNamed && !timeNamed) return patch;
  if (nameNamed) assertNonBlankName(patch.name);
  if (!creating && !timeNamed) return patch;
  return deriveTimeAndCheckSchedule(stored, patch);
};

/** Only system writers (the Tasks module, the nightly job) may set `missed`; leaving it is an ordinary write. */
function assertMissedWritable(patch: Record<string, unknown>, writerKind: WriterKind): void {
  if (patch.status === "missed" && writerKind !== "system") {
    throw new ValidationError("Status 'missed' is set only by the system", { field: "status" });
  }
}

export const prepareTaskProposal: ItemPreWritePreparation = async ({ stored, patch }) => {
  // A proposal is always a user's or an agent's write.
  assertMissedWritable(patch, "user");
  let prepared = await prepareTaskWrite({ stored, patch });
  const oldStatus = stored?.properties.status;
  const status = Object.hasOwn(patch, "status") ? patch.status : oldStatus;
  const enteringClosed = isClosedStatus(status) && !isClosedStatus(oldStatus);
  const leavingClosed =
    stored !== null && Object.hasOwn(patch, "status") && status !== oldStatus && status === "notDone";
  if (leavingClosed && !Object.hasOwn(patch, "completedOn")) prepared = { ...prepared, completedOn: null };
  return {
    patch: prepared,
    deferredKeys: enteringClosed && !Object.hasOwn(patch, "completedOn") ? ["completedOn"] : [],
  };
};

/** `applyTaskRules`, then `effectiveDate` for a create and for a write naming `date`. */
export const taskPreWriteTransform: ItemPreWriteTransform = async (context) =>
  withEffectiveDate(context, await applyTaskRules(context));

/**
 * The `effectiveDate` from the task's live host events and `date`. A create reads no host events (its edges come
 * later) and stores no key without a `date`. Other writes leave it to the host state recomputation.
 */
async function withEffectiveDate(
  context: ItemPreWriteTransformContext,
  output: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { stored, patch, client } = context;
  if (stored !== null && !Object.hasOwn(patch, "date")) return output;
  const date = Object.hasOwn(output, "date") ? output.date : stored?.properties.date;
  const taskDate = typeof date === "string" && date !== "" ? date : null;
  const relation = stored === null ? null : await loadHostEventsRelation(client);
  const hostEvents = stored !== null && relation ? await readLiveHostEvents(client, relation, stored.id) : [];
  // The zone is read only when there is an event whose end it places.
  const timezone = hostEvents.length > 0 ? await getSystemTimezone(client) : "UTC";
  const { effectiveDate } = computeTaskHostState({ date: taskDate, hostEvents, timezone, now: new Date() });
  if (stored === null && effectiveDate === null) return output;
  return { ...output, effectiveDate };
}

/**
 * A one-off `notDone` task given a day before today lands on today at once, as the nightly rollover would have moved
 * it: `date` today with the time it was given, and `since` (with `sinceTime`) keeping the day and time it was
 * planned for, so the days between show it as not done. A task that already has a `since` keeps it, one in an Event is placed by its Events and a
 * recurring occurrence keeps its date. A system writer's patch and any other patch are returned as they are.
 */
async function rollPastDate(context: ItemPreWriteTransformContext): Promise<Record<string, unknown>> {
  const { stored, patch, client } = context;
  const planned = patch.date;
  // System writers (the nightly rollover, series handovers, sync) place a task where they mean it.
  if (context.writer.writerKind === "system") return patch;
  if (
    typeof planned !== "string" ||
    !CALENDAR_DATE_PATTERN.test(planned) ||
    !DateTime.fromISO(planned, { zone: "utc" }).isValid
  ) {
    return patch;
  }
  const old = stored?.properties ?? {};
  const status = Object.hasOwn(patch, "status") ? patch.status : (old.status ?? "notDone");
  const seriesId = Object.hasOwn(patch, "seriesId") ? patch.seriesId : old.seriesId;
  if (status !== "notDone" || (typeof seriesId === "string" && seriesId !== "")) return patch;
  const zone = await getSystemTimezone(client);
  assertValidTimezone(zone);
  const today = DateTime.now().setZone(zone).toFormat("yyyy-MM-dd");
  if (planned >= today) return patch;
  if (stored !== null) {
    const relation = await loadHostEventsRelation(client);
    if (relation && (await readLiveHostEvents(client, relation, stored.id)).length > 0) return patch;
  }
  // The times the write names are checked as for any other day before they are put aside.
  await prepareTaskWrite({ stored, patch });
  const rolled: Record<string, unknown> = { ...patch, date: today };
  if (old.since == null || old.since === "") {
    rolled.since = planned;
    const from = normalizeWallClockTime(patch.timeFrom !== undefined ? patch.timeFrom : (old.timeFrom ?? null), {
      field: "timeFrom",
    });
    const to = normalizeWallClockTime(patch.timeTo !== undefined ? patch.timeTo : (old.timeTo ?? null), {
      field: "timeTo",
      allow2400: true,
    });
    const trail = withBaseTime(readTrail(old.sinceTime), from, to);
    rolled.sinceTime = trailToStored(trail);
  }
  return rolled;
}

async function applyTaskRules(context: ItemPreWriteTransformContext): Promise<Record<string, unknown>> {
  const { stored, client } = context;
  const patch = await rollPastDate(context);
  assertMissedWritable(patch, context.writer.writerKind);
  let output = await prepareTaskWrite({ stored, patch });
  const old = stored?.properties ?? {};
  const status = Object.hasOwn(patch, "status") ? patch.status : old.status;
  const enteringClosed = isClosedStatus(status) && !isClosedStatus(old.status);
  const leavingClosed =
    stored !== null && Object.hasOwn(patch, "status") && status !== old.status && status === "notDone";
  // A past series occurrence set back from done to notDone is missed once its next date has come.
  const reopenedOccurrence =
    stored !== null &&
    old.status === "done" &&
    status === "notDone" &&
    typeof old.seriesId === "string" &&
    typeof old.occurrenceDate === "string" &&
    CALENDAR_DATE_PATTERN.test(old.occurrenceDate) &&
    DateTime.fromISO(old.occurrenceDate, { zone: "utc" }).isValid;
  const needsDay =
    enteringClosed ||
    reopenedOccurrence ||
    Object.hasOwn(patch, "completedOn") ||
    (stored !== null && Object.hasOwn(patch, "date")) ||
    leavingClosed;
  const timeNamed = Object.hasOwn(patch, "timeFrom") || Object.hasOwn(patch, "timeTo");
  if (!needsDay && !timeNamed) return withTrail(context, output, { leavingClosed, today: "" });
  const now = DateTime.utc();
  let today = "";
  if (needsDay) {
    const zone = await getSystemTimezone(client);
    assertValidTimezone(zone);
    today = now.setZone(zone).toFormat("yyyy-MM-dd");
  }
  if (Object.hasOwn(patch, "completedOn") && patch.completedOn != null) {
    const value = patch.completedOn;
    if (
      typeof value !== "string" ||
      !CALENDAR_DATE_PATTERN.test(value) ||
      !DateTime.fromISO(value, { zone: "utc" }).isValid ||
      value > today ||
      !isClosedStatus(status)
    ) {
      throw new ValidationError("Property 'completedOn' must be a nonfuture completion day of a closed task", {
        field: "completedOn",
      });
    }
  }
  if (enteringClosed) {
    if (Object.hasOwn(patch, "completedOn") && patch.completedOn == null)
      throw new ValidationError("Property 'completedOn' must be a completion day", { field: "completedOn" });
    output = {
      ...output,
      completedOn: Object.hasOwn(patch, "completedOn") ? patch.completedOn : today,
      completedAt: now.toISO(),
    };
  } else if (leavingClosed) {
    output = { ...output, completedOn: null, completedAt: null };
    // A reopened task is on today again, from the day it was first planned for.
    const date = Object.hasOwn(output, "date") ? output.date : old.date;
    const series = Object.hasOwn(output, "seriesId") ? output.seriesId : old.seriesId;
    if (typeof date === "string" && date !== "" && date < today && !(typeof series === "string" && series !== "")) {
      const reopened = { ...old, ...output, status: "notDone", effectiveDate: old.effectiveDate ?? date };
      output = { ...output, date: today, ...firstPlannedDay(reopened, today) };
    }
  }
  if (stored && Object.hasOwn(patch, "date")) output = { ...output, ...taskSinceRule(old, output, today) };
  if (reopenedOccurrence && typeof old.seriesId === "string" && typeof old.occurrenceDate === "string") {
    // The series row is locked after the item the choke point holds (items before `task_recurrence`), so a concurrent
    // rule change commits before this read or waits for this write.
    const series = await getTaskRecurrenceBySeriesId(client, old.seriesId, true);
    if (series) {
      const occurrenceDate = old.occurrenceDate;
      const next = firstOccurrenceAfter(
        series.rule,
        occurrenceDate,
        occurrenceDate,
        occurrenceDate,
        series.anchorDate ?? occurrenceDate,
      );
      if (next !== null && next <= today) output = { ...output, status: "missed" };
    }
  }
  return withTrail(context, output, { leavingClosed, today });
}

/**
 * Records, for a user's or agent's write to a task on a chain of days (it has a `since`), the time that applies from
 * the day it was set, and what changed in its log. A write that already names `sinceTime` (a trusted route writing
 * the trail itself) and a system write are left alone.
 */
function withTrail(
  context: ItemPreWriteTransformContext,
  output: Record<string, unknown>,
  state: { leavingClosed: boolean; today: string },
): Record<string, unknown> {
  const { stored, patch } = context;
  if (stored === null || context.writer.writerKind === "system" || Object.hasOwn(patch, "sinceTime")) return output;
  const old = stored.properties;
  const chainStart = Object.hasOwn(output, "since") ? output.since : old.since;
  if (typeof chainStart !== "string" || chainStart === "") return output;
  const at = new Date().toISOString();
  let trail: Trail = readTrail(Object.hasOwn(output, "sinceTime") ? output.sinceTime : old.sinceTime);
  const before = JSON.stringify(trail);
  const resulting = (key: "timeFrom" | "timeTo"): string | null => {
    const value = Object.hasOwn(output, key) ? output[key] : old[key];
    return typeof value === "string" && value !== "" ? value : null;
  };
  const from = resulting("timeFrom");
  const to = resulting("timeTo");
  const day = typeof output.date === "string" && output.date !== "" ? output.date : old.date;
  const oldFrom = typeof old.timeFrom === "string" && old.timeFrom !== "" ? old.timeFrom : null;
  const oldTo = typeof old.timeTo === "string" && old.timeTo !== "" ? old.timeTo : null;
  if (typeof day === "string" && day !== "" && (from !== oldFrom || to !== oldTo)) {
    trail = appendLog(withSegment(trail, day, from, to), { at, kind: "time", day, from, to });
  }
  // The day the task lands on: a day before today given by the write lands on today.
  const landed = Object.hasOwn(output, "date") ? output.date : patch.date;
  if (
    Object.hasOwn(patch, "date") &&
    typeof landed === "string" &&
    typeof old.date === "string" &&
    old.date !== "" &&
    landed !== old.date
  ) {
    trail = appendLog(trail, { at, kind: "date", fromDay: old.date, day: landed });
  }
  if (state.leavingClosed) trail = appendLog(trail, { at, kind: "reopened", day: state.today });
  if (JSON.stringify(trail) === before) return output;
  return { ...output, sinceTime: trailToStored(trail) };
}

/** `null`, empty and non-strings are refused; which strings are allowed is `assertSelectValuesKnown`'s job. */
function assertStatusNamed(value: unknown): void {
  if (typeof value !== "string" || value === "") {
    throw new ValidationError("Property 'status' must be a task status", { field: "status" });
  }
}

function assertNonBlankName(value: unknown): void {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ValidationError("Property 'name' must be a non-empty title", { field: "name" });
  }
}

/** `""` and `null` switch the date off; any other value must be a real calendar date. `2026-02-30` is refused. */
function normalizeCalendarDate(value: unknown): string | null {
  if (value === null || value === "") return null;
  if (
    typeof value === "string" &&
    CALENDAR_DATE_PATTERN.test(value) &&
    DateTime.fromISO(value, { zone: "utc" }).isValid
  ) {
    return value;
  }
  throw new ValidationError("Property 'date' must be a calendar date YYYY-MM-DD", { field: "date" });
}

/**
 * Recurrence is switched off explicitly (`DELETE /api/tasks/:id/recurrence`), never by clearing the date. A task
 * is recurring while its resulting `seriesId` is nonempty; clearing `seriesId` with the date is allowed.
 */
function assertNotRecurring(storedProperties: Record<string, unknown>, patch: Record<string, unknown>): void {
  const seriesId = Object.hasOwn(patch, "seriesId") ? patch.seriesId : storedProperties.seriesId;
  if (typeof seriesId === "string" && seriesId !== "") {
    throw new ValidationError("A recurring task keeps its date; turn its recurrence off first", { field: "date" });
  }
}

function deriveTimeAndCheckSchedule(stored: ItemRow | null, patch: Record<string, unknown>): Record<string, unknown> {
  const storedProperties = stored?.properties ?? {};
  const dateNamed = patch.date !== undefined;
  const date = normalizeCalendarDate(dateNamed ? patch.date : (storedProperties.date ?? null));
  const namedFrom =
    patch.timeFrom === undefined ? undefined : normalizeWallClockTime(patch.timeFrom, { field: "timeFrom" });
  const namedTo =
    patch.timeTo === undefined ? undefined : normalizeWallClockTime(patch.timeTo, { field: "timeTo", allow2400: true });

  if (dateNamed && date === null) assertNotRecurring(storedProperties, patch);

  const output: Record<string, unknown> = { ...patch };
  if (dateNamed) output.date = date;
  if (namedFrom !== undefined) output.timeFrom = namedFrom;
  if (namedTo !== undefined) output.timeTo = namedTo;

  if (date === null) {
    // A start or end time needs a date. A date switched off here clears the stored times in the same write.
    if (namedFrom) throw new ValidationError("Property 'timeFrom' requires a date", { field: "timeFrom" });
    if (namedTo) throw new ValidationError("Property 'timeTo' requires a date", { field: "timeTo" });
    output.timeFrom = null;
    output.timeTo = null;
    output.time = null;
    return output;
  }

  const timeFrom =
    namedFrom !== undefined
      ? namedFrom
      : normalizeWallClockTime(storedProperties.timeFrom ?? null, { field: "timeFrom" });
  const timeTo =
    namedTo !== undefined
      ? namedTo
      : normalizeWallClockTime(storedProperties.timeTo ?? null, { field: "timeTo", allow2400: true });
  if (
    namedFrom === undefined &&
    Object.hasOwn(storedProperties, "timeFrom") &&
    storedProperties.timeFrom !== timeFrom
  ) {
    output.timeFrom = timeFrom;
  }
  if (namedTo === undefined && Object.hasOwn(storedProperties, "timeTo") && storedProperties.timeTo !== timeTo) {
    output.timeTo = timeTo;
  }
  if (timeTo !== null && timeFrom === null) {
    throw new ValidationError("Property 'timeTo' requires a 'timeFrom'", { field: "timeTo" });
  }
  // Both values are zero-padded HH:MM, so the string order is the clock order; `24:00` sorts after every other time.
  if (timeFrom !== null && timeTo !== null && timeTo <= timeFrom) {
    throw new ValidationError("Property 'timeTo' must be later than 'timeFrom'", { field: "timeTo" });
  }
  output.time = deriveTaskTime(timeFrom, timeTo);
  return output;
}
