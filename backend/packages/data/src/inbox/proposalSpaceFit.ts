import { deriveEventTimeProperties } from "../calendar/eventTime.js";
import { TIMELINE_VISIBILITIES } from "../calendar/timelineVisibilityKeys.js";
import { COMPANIES_MODULE_ID, EVENTS_MODULE_ID, PEOPLE_MODULE_ID, TASKS_MODULE_ID } from "../seed/tenDatabaseKeys.js";
import type { ProposalEnvelope, ProposalPageSection, ProposalStep } from "./proposalEnvelope.js";
import { effectiveStepRelations, selectActiveSteps } from "./proposalStepGraph.js";
import { SINGLE_STEP_REF } from "./proposalOverrides.js";

// What of a card goes into a space. It is read off the card alone, so the card list and the confirmation leave out the
// same for every space.

interface SpaceDatabaseFields {
  /** The writable values of the space's seed; a select names its seeded options. */
  values: Readonly<Record<string, readonly string[] | null>>;
  /** The seed's relations to another of these databases that a step may write. */
  relations: readonly string[];
  /** The two sides of an Event's company, which the choke point refuses on an Event that has a project. */
  inheritedRelations: readonly string[];
  projectRelation: string;
}

/** The databases a card may write to in a space, with what their seed (`seedTenDatabases.ts`) gives every space. */
export const SPACE_CONFIRM_DATABASES: ReadonlyMap<string, SpaceDatabaseFields> = new Map<string, SpaceDatabaseFields>([
  [
    TASKS_MODULE_ID,
    {
      values: {
        name: null,
        status: ["notDone", "done", "wontDo", "missed"],
        date: null,
        timeFrom: null,
        timeTo: null,
        flagged: null,
        manualOrder: null,
        description: null,
        completedOn: null,
        notifications: null,
        alarm: null,
        assignees: null,
        privateNote: null,
        timelineVisibility: TIMELINE_VISIBILITIES,
      },
      relations: ["people", "parent", "subtasks", "sourceEvents"],
      inheritedRelations: [],
      projectRelation: "project",
    },
  ],
  [
    EVENTS_MODULE_ID,
    {
      values: {
        name: null,
        type: ["meeting", "standup", "event"],
        date: null,
        endDate: null,
        timeFrom: null,
        timeTo: null,
        place: null,
        url: null,
        description: null,
        alertMinutes: null,
        travelMinutes: null,
        recurrence: null,
        recurrenceEnd: null,
        privateNote: null,
        timelineVisibility: TIMELINE_VISIBILITIES,
        response: ["accepted", "tentative", "declined"],
      },
      relations: ["people", "actionItems"],
      inheritedRelations: ["company"],
      projectRelation: "project",
    },
  ],
  [
    PEOPLE_MODULE_ID,
    {
      values: {
        name: null,
        relationship: [
          "client",
          "closeFriend",
          "parent",
          "girlfriend",
          "therapist",
          "neighbor",
          "colleague",
          "craftsman",
          "doctor",
        ],
        contact: ["phone", "email"],
        phones: null,
        emails: null,
        birthday: null,
        birthdayYearKnown: null,
      },
      relations: ["companies", "events", "tasks"],
      inheritedRelations: [],
      projectRelation: "projects",
    },
  ],
  [
    COMPANIES_MODULE_ID,
    {
      values: { name: null, ico: null, web: null },
      relations: ["people"],
      inheritedRelations: ["meetings"],
      projectRelation: "projects",
    },
  ],
]);

export interface SpaceCreateStep extends ProposalStep {
  databaseKey: string;
}

export interface SpaceConfirmPlan {
  /** `create` steps only, with relations among themselves; `withProject` adds the chosen project. */
  steps: SpaceCreateStep[];
  pageSections: ProposalPageSection[] | null;
  /** The keys of the values that stay behind, each once. */
  omitted: string[];
}

export interface SpaceConfirmCard {
  /** The card's stored `kind`. */
  kind: unknown;
  envelope: ProposalEnvelope;
  /** The key of the database a single-step envelope targets; `null` for a database without one. */
  targetDatabaseKey: string | null;
}

/** The active steps of the card, a single-step envelope as its one `create`. */
function stepsOf({ envelope, targetDatabaseKey }: SpaceConfirmCard): ProposalStep[] {
  if (envelope.operations) return selectActiveSteps(envelope.operations);
  if (targetDatabaseKey === null) return [];
  return [
    {
      ref: SINGLE_STEP_REF,
      op: "create",
      databaseKey: targetDatabaseKey,
      properties: envelope.properties,
      relations: envelope.relations ?? {},
      role: "primary",
    },
  ];
}

function crossingProperties(
  fields: SpaceDatabaseFields,
  properties: Record<string, unknown>,
  omit: (key: string) => void,
): Record<string, unknown> {
  const crossing: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    const options = Object.hasOwn(fields.values, key) ? fields.values[key] : undefined;
    const crosses =
      options !== undefined &&
      (options === null || value === null || (typeof value === "string" && options.includes(value)));
    if (crosses) crossing[key] = value;
    else if (value !== null && value !== undefined) omit(key);
  }
  return crossing;
}

function crossingRelations(
  fields: SpaceDatabaseFields,
  step: ProposalStep,
  createdRefs: ReadonlySet<string>,
  omit: (key: string) => void,
): Record<string, Array<{ ref: string }>> {
  const crossing: Record<string, Array<{ ref: string }>> = {};
  for (const [key, targets] of Object.entries(effectiveStepRelations(step))) {
    if (key === fields.projectRelation) continue;
    const created = targets.flatMap((target) =>
      typeof target !== "string" && createdRefs.has(target.ref) ? [target] : [],
    );
    const written = fields.relations.includes(key);
    if (written && created.length > 0) crossing[key] = created;
    if (created.length < targets.length || (created.length > 0 && !written && !fields.inheritedRelations.includes(key)))
      omit(key);
  }
  return crossing;
}

/**
 * What the confirmation of the card into a space writes and what it leaves out, or `null` for a card that may not go
 * into one: its kind is not `inbox`, its primary step does not create into `SPACE_CONFIRM_DATABASES`, an active step
 * updates an item, moves an attachment or creates elsewhere, or two create a company, of which a project has one.
 */
export function planSpaceConfirmation(card: SpaceConfirmCard): SpaceConfirmPlan | null {
  if (card.kind !== "inbox" || card.envelope.entityKind !== "database") return null;
  const steps = stepsOf(card);
  const created = new Map<ProposalStep, { databaseKey: string; fields: SpaceDatabaseFields }>();
  for (const step of steps) {
    if (step.op === "link") continue;
    if (step.op !== "create" || step.databaseKey === undefined) return null;
    const fields = SPACE_CONFIRM_DATABASES.get(step.databaseKey);
    if (fields === undefined) return null;
    created.set(step, { databaseKey: step.databaseKey, fields });
  }
  if (![...created.keys()].some((step) => step.role === "primary")) return null;
  if ([...created.keys()].filter((step) => step.databaseKey === COMPANIES_MODULE_ID).length > 1) return null;

  const omitted = new Set<string>();
  const omit = (key: string) => void omitted.add(key);
  const createdRefs = new Set([...created.keys()].map((step) => step.ref));
  const crossing: SpaceCreateStep[] = [];
  for (const step of steps) {
    const target = created.get(step);
    if (target === undefined) {
      for (const [key, targets] of Object.entries(effectiveStepRelations(step))) if (targets.length > 0) omit(key);
      continue;
    }
    crossing.push({
      ref: step.ref,
      op: "create",
      databaseKey: target.databaseKey,
      role: step.role,
      properties: crossingProperties(target.fields, step.properties ?? {}, omit),
      relations: crossingRelations(target.fields, step, createdRefs, omit),
    });
  }
  return { steps: crossing, pageSections: card.envelope.pageSections ?? null, omitted: [...omitted] };
}

/** An item the confirmation creates in the space, with the values of the card that the space's members read of it. */
export interface SpaceCreatedItem {
  databaseKey: string;
  primary: boolean;
  values: Record<string, unknown>;
}

function isEmptyOrFalse(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === "" ||
    value === false ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** The step's values, a time in an event's `date` as its `timeFrom`; an end the write would add is not the card's. */
function ownValues(step: SpaceCreateStep, zone: string | undefined): Record<string, unknown> {
  const properties = step.properties ?? {};
  if (step.databaseKey !== EVENTS_MODULE_ID) return properties;
  const { date, timeFrom } = deriveEventTimeProperties(null, properties, zone);
  return { ...properties, date, timeFrom };
}

/**
 * The items the plan creates, the primary first. `personalKeys` has the personal properties of each database by its key,
 * whose values become the owner's own. `zone` is the person's; without one an event's `date` may not be an instant.
 */
export function createdItemsOf(
  plan: SpaceConfirmPlan,
  personalKeys: ReadonlyMap<string, ReadonlySet<string>>,
  zone?: string,
): SpaceCreatedItem[] {
  const items = plan.steps.map((step) => ({
    databaseKey: step.databaseKey,
    primary: step.role === "primary",
    values: Object.fromEntries(
      Object.entries(ownValues(step, zone)).filter(
        ([key, value]) => !isEmptyOrFalse(value) && !personalKeys.get(step.databaseKey)?.has(key),
      ),
    ),
  }));
  return items.sort((a, b) => Number(b.primary) - Number(a.primary));
}

/** The relation that links the item of a plan's step to its project. */
export function projectRelationOf(step: ProposalStep): string {
  const fields = step.databaseKey === undefined ? undefined : SPACE_CONFIRM_DATABASES.get(step.databaseKey);
  if (fields === undefined) throw new Error(`Step '${step.ref}' creates outside the databases of a space's cards`);
  return fields.projectRelation;
}

/** The plan's steps, each linked to the chosen project of the space. */
export function withProject(plan: SpaceConfirmPlan, projectId: string): ProposalStep[] {
  return plan.steps.map((step) => ({
    ...step,
    relations: { ...step.relations, [projectRelationOf(step)]: [projectId] },
  }));
}
