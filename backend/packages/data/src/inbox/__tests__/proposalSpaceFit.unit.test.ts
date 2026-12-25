import { describe, expect, it } from "vitest";
import type { ProposalEnvelope, ProposalStep } from "../proposalEnvelope.js";
import { createdItemsOf, planSpaceConfirmation, withProject, type SpaceConfirmPlan } from "../proposalSpaceFit.js";

const PERSONAL_ITEM = "6f1f5f0a-32cd-4a44-9b5c-0d6f3b1d1a10";
const PROJECT = "0d1c3f0e-0a4b-4f7e-8f64-6f7b2f5f2c11";

function singleStep(databaseKey: string, envelope: Partial<ProposalEnvelope>): SpaceConfirmPlan | null {
  return planSpaceConfirmation({
    kind: "inbox",
    envelope: { entityKind: "database", target: PERSONAL_ITEM, properties: { name: "Something" }, ...envelope },
    targetDatabaseKey: databaseKey,
  });
}

const multiStep = (operations: ProposalStep[]): SpaceConfirmPlan | null =>
  singleStep("events", { properties: {}, operations });

const create = (ref: string, databaseKey: string, step: Partial<ProposalStep> = {}): ProposalStep => ({
  ref,
  op: "create",
  databaseKey,
  role: "secondary",
  properties: { name: ref },
  ...step,
});

const EVENT = create("event", "events", { role: "primary" });

describe("what of a card goes into a space", () => {
  it.each(["tasks", "events", "people", "companies"])("takes a card that creates one item in %s", (databaseKey) => {
    expect(singleStep(databaseKey, {})).toEqual({
      steps: [
        {
          ref: "primary",
          op: "create",
          databaseKey,
          role: "primary",
          properties: { name: "Something" },
          relations: {},
        },
      ],
      pageSections: null,
      omitted: [],
    });
  });

  it.each([
    ["a card that creates a project", () => singleStep("projects", {})],
    ["a card for an MCP server", () => singleStep("mcpServers", {})],
    [
      "a card for a database without a key",
      () => planSpaceConfirmation({ ...databaseCard(), targetDatabaseKey: null }),
    ],
    ["a page card", () => singleStep("tasks", { entityKind: "pageContent" })],
    ["a recording card", () => singleStep("files", { entityKind: "transcription" })],
    ["a mail thread's card", () => planSpaceConfirmation({ ...databaseCard(), kind: "mailThread" })],
    ["a transcript's card", () => planSpaceConfirmation({ ...databaseCard(), kind: "transcript" })],
    [
      "an update beside the created item",
      () => multiStep([EVENT, { ref: "change", op: "update", itemId: PERSONAL_ITEM, role: "secondary" }]),
    ],
    [
      "an update as the primary step",
      () =>
        multiStep([create("event", "events"), { ref: "change", op: "update", itemId: PERSONAL_ITEM, role: "primary" }]),
    ],
    ["an attachment to file", () => multiStep([EVENT, { ref: "file", op: "fileFromAttachment", role: "secondary" }])],
    ["two companies", () => multiStep([EVENT, create("seeds", "companies"), create("soil", "companies")])],
    ["a project beside the event", () => multiStep([EVENT, create("project", "projects")])],
    [
      "a link as the primary step",
      () => multiStep([create("event", "events"), { ref: "link", op: "link", itemId: PERSONAL_ITEM, role: "primary" }]),
    ],
  ])("refuses %s", (_name, plan) => {
    expect(plan()).toBeNull();
  });

  it("does not count a step the person switched off", () => {
    const plan = multiStep([
      EVENT,
      { ref: "change", op: "update", itemId: PERSONAL_ITEM, role: "secondary", enabled: false },
    ]);

    expect(plan?.steps.map((step) => step.ref)).toEqual(["event"]);
  });

  it("leaves out unseeded values, new options and relations to existing items, each named once", () => {
    const plan = singleStep("people", {
      properties: {
        name: "Jana",
        relationship: { newOption: "Trainer" },
        contact: "pigeon",
        phones: "123",
        emails: "jana@example.test",
        birthday: null,
        nickname: "J",
        height: null,
      },
      relations: { events: [PERSONAL_ITEM], companies: [], projects: [PERSONAL_ITEM] },
    });

    expect(plan).toMatchObject({
      steps: [
        { properties: { name: "Jana", phones: "123", emails: "jana@example.test", birthday: null }, relations: {} },
      ],
      omitted: ["relationship", "contact", "nickname", "events"],
    });
    expect(plan?.steps[0]?.properties).not.toHaveProperty("nickname");
  });

  it("keeps the relations between the card's own steps and names those that lead elsewhere", () => {
    const plan = multiStep([
      create("event", "events", {
        role: "primary",
        relations: { people: [{ ref: "jana" }, { ref: "known" }], actionItems: [{ ref: "todo" }] },
      }),
      create("jana", "people"),
      create("todo", "tasks"),
      { ref: "known", op: "link", itemId: PERSONAL_ITEM, role: "secondary", relations: { companies: [PERSONAL_ITEM] } },
    ]);

    expect(plan?.steps.map((step) => [step.ref, step.relations])).toEqual([
      ["event", { people: [{ ref: "jana" }], actionItems: [{ ref: "todo" }] }],
      ["jana", {}],
      ["todo", {}],
    ]);
    expect(plan?.omitted).toEqual(["people", "companies"]);
  });

  it.each([
    ["company", { company: [{ ref: "firm" }] }, {}],
    ["meetings", {}, { meetings: [{ ref: "event" }] }],
  ])("does not name the company an event has through the chosen project (%s)", (_side, ofEvent, ofCompany) => {
    const plan = multiStep([
      create("event", "events", { role: "primary", relations: ofEvent }),
      create("firm", "companies", { relations: ofCompany }),
    ]);

    expect(plan).toMatchObject({ steps: [{ relations: {} }, { relations: {} }], omitted: [] });
  });

  it("names an event's company that exists already", () => {
    const plan = multiStep([create("event", "events", { role: "primary", relations: { company: [PERSONAL_ITEM] } })]);

    expect(plan).toMatchObject({ steps: [{ relations: {} }], omitted: ["company"] });
  });

  it("links every created item to the chosen project in place of the card's own", () => {
    const plan = multiStep([
      create("event", "events", {
        role: "primary",
        relations: { project: [PERSONAL_ITEM], people: [{ ref: "jana" }] },
      }),
      create("jana", "people", { relations: { projects: [PERSONAL_ITEM] } }),
    ]);

    expect(plan?.omitted).toEqual([]);
    expect(withProject(plan!, PROJECT).map((step) => step.relations)).toEqual([
      { people: [{ ref: "jana" }], project: [PROJECT] },
      { projects: [PROJECT] },
    ]);
  });
});

describe("what members read of a card's items", () => {
  const PERSONAL = new Map([["events", new Set(["alertMinutes"])]]);
  const createdOf = (plan: SpaceConfirmPlan | null, zone?: string) => createdItemsOf(plan!, PERSONAL, zone);

  it("names the primary item first and the others in the order of the steps", () => {
    const plan = multiStep([
      create("jana", "people"),
      create("todo", "tasks"),
      create("event", "events", { role: "primary", relations: { people: [{ ref: "jana" }] } }),
    ]);

    expect(createdOf(plan)).toEqual([
      { databaseKey: "events", primary: true, values: { name: "event" } },
      { databaseKey: "people", primary: false, values: { name: "jana" } },
      { databaseKey: "tasks", primary: false, values: { name: "todo" } },
    ]);
  });

  it("leaves out what is personal, stays behind or is no value", () => {
    const plan = singleStep("events", {
      properties: {
        name: "Visit",
        place: "",
        url: null,
        recurrence: [],
        flagged: true,
        alertMinutes: 30,
        travelMinutes: 0,
        description: false,
      },
    });

    expect(createdOf(plan)).toEqual([
      { databaseKey: "events", primary: true, values: { name: "Visit", travelMinutes: 0 } },
    ]);
    expect(plan?.omitted).toEqual(["flagged"]);
  });

  it.each([
    ["a day alone", { date: "2030-01-15" }, { date: "2030-01-15" }],
    ["its own times", { date: "2030-01-15", timeFrom: "10:00" }, { date: "2030-01-15", timeFrom: "10:00" }],
    ["a time in its date", { date: "2030-01-15T10:00" }, { date: "2030-01-15", timeFrom: "10:00" }],
    [
      "an instant",
      { date: "2030-01-15T23:30:00Z", timeTo: "02:00" },
      { date: "2030-01-16", timeFrom: "00:30", timeTo: "02:00" },
    ],
  ])("gives an event with %s the day and times of the card", (_name, properties, values) => {
    const plan = singleStep("events", { properties });

    expect(createdOf(plan, "Europe/Prague")).toEqual([{ databaseKey: "events", primary: true, values }]);
  });
});

function databaseCard() {
  return {
    kind: "inbox",
    envelope: { entityKind: "database" as const, target: PERSONAL_ITEM, properties: { name: "Something" } },
    targetDatabaseKey: "tasks",
  };
}
