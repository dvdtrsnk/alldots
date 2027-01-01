import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { ensureJournalPeriodDoc, withTransaction } from "@alldots/data";
import {
  FakeCalendarProvider,
  remoteEvent,
  syncAccountCalendars,
  syncedEventId,
} from "@alldots/data/testSupport/accountCalendarFixture";
import { setAppModulesForTest } from "@alldots/data/testSupport/appModuleFixtures";
import { addMailAccount, copyConversations, receiveMail } from "@alldots/data/testSupport/projectMailFixtures";
import { runTransferStrictly } from "@alldots/data/testSupport/projectTransferFixtures";
import { drainSyncJobs } from "@alldots/data/testSupport/returnedContentFixtures";
import { movedItemsHarness, type Person } from "./movedItemsHarness.js";
import { sempChatProcess, type SempChatProcess } from "./sempChatProcess.js";

const idBody = z.object({ id: z.string() });
const itemBody = z.object({
  id: z.string(),
  properties: z.record(z.string(), z.unknown()),
  relations: z.record(z.string(), z.array(z.object({ id: z.string() }).loose())).optional(),
});
type Item = z.infer<typeof itemBody>;
const itemsBody = z.object({ items: z.array(itemBody) });
const connectBody = z.object({
  tenants: z.array(
    z.object({
      tenant: z.string(),
      error: z.null(),
      schema: z.object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) }),
    }),
  ),
});
const batchBody = z.object({ entries: z.array(z.object({ status: z.literal(200), body: z.unknown() })) });
const habitsBody = z.object({ today: z.string(), habits: z.array(z.record(z.string(), z.unknown())) });
const placesBody = z.object({
  places: z.array(
    z.object({ projectId: z.string(), areas: z.array(z.string()), parentProjectId: z.string().nullable() }),
  ),
});
const linkGroup = z.object({ databaseKey: z.string().nullable(), count: z.number() });
/** The person's own links of a shared project, or the related records of a personal one. */
const linksBody = z.union([
  z.object({ links: z.array(linkGroup) }).transform(({ links }) => links),
  z.array(linkGroup),
]);

const DAY = "2027-03-10";
const NEXT_WEEK = "2027-03-20";
const harness = movedItemsHarness();
const { newPerson, call } = harness;

async function send(person: Person, method: string, path: string, body?: unknown, headers?: Record<string, string>) {
  const answer = await call(person, method, path, body, headers);
  expect(answer.status, `${method} ${path} ${JSON.stringify(answer.body)}`).toBeLessThan(300);
  return answer;
}

/** The projects of one day: two of the person's own and one that belongs to somebody else when projects are shared. */
interface World {
  person: Person;
  projects: { garden: string; house: string; club: string };
  /** The space of each project; empty while all are personal. */
  spaces: Map<string, string>;
  meeting: string;
}

async function newProjectWithTask(owner: Person, name: string): Promise<string> {
  const project = await owner.world.newProject({ name });
  await owner.world.newLinkedItem("tasks", "project", project, { name: `Task of ${name}`, date: DAY });
  await owner.world.newLinkedItem("tasks", "project", project, { name: `Later in ${name}`, date: NEXT_WEEK });
  return project;
}

/** Shares the project as its owner does, over HTTP, with `member`, who accepts; returns the space. */
async function shareWith(owner: Person, projectId: string, member: Person): Promise<string> {
  await send(owner, "POST", `/api/projects/${projectId}/sharing`, {
    invitations: [{ email: member.email, role: "editor" }],
  });
  await runTransfers(projectId);
  const { sharing } = z
    .object({ sharing: z.object({ state: z.literal("shared"), spaceId: z.string() }) })
    .parse((await send(owner, "GET", `/api/projects/${projectId}/sharing`)).body);
  const { invitations } = z
    .object({ invitations: z.array(z.object({ id: z.string(), project: idBody.nullable() })) })
    .parse((await send(member, "GET", "/api/space-invitations")).body);
  const offer = invitations.find((invitation) => invitation.project?.id === projectId);
  await send(member, "POST", `/api/space-invitations/${offer?.id}/accept`);
  return sharing.spaceId;
}

/** Runs the waiting transfers of the item, and the jobs they queue, as the worker does. */
async function runTransfers(itemId: string): Promise<void> {
  const { adminPool, runtimePool } = harness;
  const { rows } = await adminPool.query<{ id: string }>(
    "SELECT id FROM project_transfers WHERE project_item_id = $1 AND state IN ('preparing', 'settling')",
    [itemId],
  );
  for (const { id } of rows) await runTransferStrictly(runtimePool, id);
  await copyConversations(adminPool, runtimePool);
  await drainSyncJobs(adminPool, runtimePool);
}

async function newWorld(shared: boolean): Promise<World> {
  const { adminPool, runtimePool: pool } = harness;
  const person = await newPerson();
  await setAppModulesForTest(pool, person.tenantId, { habits: true, transcripts: true });
  const clubOwner = shared ? await newPerson() : person;
  if (shared) await setAppModulesForTest(pool, clubOwner.tenantId, { transcripts: true });
  const projects = {
    garden: await newProjectWithTask(person, "Garden"),
    house: await newProjectWithTask(person, "House"),
    club: await newProjectWithTask(clubOwner, "Club"),
  };

  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
  const boss = { email: "boss@example.test", name: "Boss", role: null, status: null };
  fake.putEvent("work", remoteEvent("meeting", { name: "Handover", date: DAY }, { organizer: boss }));
  await syncAccountCalendars(pool, person.tenantId, person.userId, fake);
  const meeting = await syncedEventId(adminPool, person.tenantId, "meeting");
  await person.world.link("events", "project", meeting, projects.house);

  const spaces = new Map<string, string>();
  if (shared) {
    const neighbour = await newPerson();
    spaces.set(projects.garden, await shareWith(person, projects.garden, neighbour));
    spaces.set(projects.house, await shareWith(person, projects.house, neighbour));
    spaces.set(projects.club, await shareWith(clubOwner, projects.club, person));
  }
  return { person, projects, spaces, meeting };
}

/** The day itself; returns what each step answered, without the ids, versions and times that differ by nature. */
async function liveTheDay({ person, projects, spaces, meeting }: World, semp: SempChatProcess) {
  const { adminPool, runtimePool: pool } = harness;
  const { garden, house, club } = projects;
  const answers: Record<string, unknown> = {};
  const inProject = (projectId: string, path: string) => {
    const spaceId = spaces.get(projectId);
    return spaceId === undefined ? path : `/api/spaces/${spaceId}${path}`;
  };
  // Only a task of a shared project has assignees, who are members.
  const shown = ({ properties: { seriesId: _series, icalUid: _uid, assignees: _members, ...properties } }: Item) =>
    properties;
  const make = async (key: string, properties: Record<string, unknown>, projectId?: string) => {
    const connected = await connect();
    const tenant = connected.find((entry) => entry.tenant === (spaces.get(projectId ?? "") ?? "personal"));
    const databaseId = tenant?.schema.databases.find((database) => database.key === key)?.id;
    const relations = projectId === undefined ? [] : [{ propertyKey: "project", targetItemIds: [projectId] }];
    const path = `/api/databases/${databaseId}/items`;
    const created = await send(person, "POST", projectId === undefined ? path : inProject(projectId, path), {
      properties,
      relations,
    });
    return itemBody.parse(created.body);
  };
  const connect = async () => connectBody.parse((await send(person, "GET", "/api/sync/connect")).body).tenants;

  // The app connects: one request, and one for the projects and tasks of every tenant.
  const tenants = await connect();
  const databasesOf = (key: string) =>
    tenants.map(({ tenant, schema }) => ({
      tenant,
      id: schema.databases.find((database) => database.key === key)?.id,
    }));
  const listAll = async (key: string, body: Record<string, unknown> = {}): Promise<Item[]> => {
    const entries = databasesOf(key).map(({ tenant, id }) => ({
      tenant,
      method: "POST",
      path: `/api/databases/${id}/query`,
      body: { limit: 100, ...body },
    }));
    const read = batchBody.parse((await send(person, "POST", "/api/batch-read", { entries })).body);
    return read.entries.flatMap((entry) => itemsBody.parse(entry.body).items);
  };
  const names = (items: Item[]) => items.map((item) => String(item.properties.name)).sort();
  // The system projects are each tenant's own and are never merged into the list.
  answers.projects = names((await listAll("projects")).filter((item) => item.properties.systemActive === undefined));
  answers.tasks = (await listAll("tasks")).map(shown).sort((a, b) => String(a.name).localeCompare(String(b.name)));

  // Places: an area and a parent for a project of the person's own and for the other one.
  const parent = await make("projects", { name: "Everything" });
  const tags = await person.world.run(async () => {
    const property = await person.world.cp.getPropertyByKey(person.world.projectsDatabaseId, "tags");
    if (!property) throw new Error("Projects has no areas");
    return (await person.world.cp.addPropertyOption(property.id, { label: "Outdoors" })).key;
  });
  const place = async (projectId: string): Promise<{ areas: unknown; parent: unknown }> => {
    if (spaces.has(projectId)) {
      await send(person, "PUT", `/api/shared-projects/${projectId}/place`, {
        areas: [tags],
        parentProjectId: parent.id,
      });
      const { places } = placesBody.parse((await send(person, "GET", "/api/shared-projects/places")).body);
      const own = places.find((candidate) => candidate.projectId === projectId);
      return { areas: own?.areas.map((area) => area === tags), parent: own?.parentProjectId === parent.id };
    }
    const { version } = z
      .object({ version: z.string() })
      .parse((await send(person, "GET", `/api/items/${projectId}`)).body);
    await send(person, "PATCH", `/api/items/${projectId}`, { properties: { tags: [tags] }, ifVersion: version });
    await send(person, "PUT", `/api/items/${projectId}/relations/parent`, { targetItemId: parent.id });
    const stored = itemBody.parse((await send(person, "GET", `/api/items/${projectId}`)).body);
    return {
      areas: z
        .array(z.string())
        .parse(stored.properties.tags)
        .map((area) => area === tags),
      parent: (await person.world.parentOf(projectId)) === parent.id,
    };
  };
  answers.places = [await place(garden), await place(club)];

  // A page of the diary links the garden, and the garden shows the page.
  const diary = await person.world.run(() =>
    withTransaction(pool, async (client) => ({ id: (await ensureJournalPeriodDoc(client, "day", DAY)).itemId })),
  );
  await send(person, "PUT", `/api/items/${diary.id}/relations/project/${garden}`, {});
  const linksPath = spaces.has(garden) ? `/api/projects/${garden}/personal-links` : `/api/items/${garden}/related`;
  const { body: linked } = await send(person, "GET", linksPath);
  answers.diaryAtProject = linksBody
    .parse(linked)
    .filter((group) => group.databaseKey === "journal")
    .map((group) => group.count);
  const entries = itemsBody.parse(
    (
      await send(person, "POST", `/api/databases/${person.world.databaseId("journal")}/query`, {
        include: { relations: { project: [] } },
        limit: 100,
      })
    ).body,
  ).items;
  const entry = entries.find((candidate) => candidate.id === diary.id);
  answers.projectAtDiary = entry?.relations?.project?.map((target) => target.id === garden);

  // A habit on a repeating task of the club.
  const watering = await make("tasks", { name: "Water the pitch", date: DAY }, club);
  await send(person, "PUT", inProject(club, `/api/tasks/${watering.id}/recurrence`), { preset: "daily" });
  const repeating = itemBody.parse((await send(person, "GET", inProject(club, `/api/items/${watering.id}`))).body);
  const series = z.string().parse(repeating.properties.seriesId);
  await send(person, "PUT", inProject(club, `/api/tasks/series/${series}/habit`));
  const { habits } = habitsBody.parse((await send(person, "GET", inProject(club, "/api/habits"))).body);
  answers.habits = habits.map(({ seriesId, currentItemId, ...habit }) => ({
    ...habit,
    same: seriesId === series && currentItemId === watering.id,
  }));

  // A task with a page goes into the garden and out again.
  const loose = await make("tasks", { name: "Buy seeds", date: DAY });
  await send(person, "POST", `/api/items/${loose.id}/page/insert`, { placement: "end", markdown: "Two bags\n" });
  const visited = [];
  for (const [from, to] of [
    [null, garden],
    [garden, null],
  ] as const) {
    const path = `/api/items/${loose.id}/move-to-project`;
    await send(person, "POST", from === null ? path : inProject(from, path), { projectId: to });
    await runTransfers(loose.id);
    const here = (rest: string) => (to === null ? rest : inProject(to, rest));
    const item = itemBody.parse((await send(person, "GET", here(`/api/items/${loose.id}`))).body);
    const page = (await send(person, "GET", here(`/api/items/${loose.id}/page.md`))).body;
    const inGarden = itemsBody.parse(
      (
        await send(person, "POST", inProject(garden, `/api/databases/${databaseIn(garden, "tasks")}/query`), {
          filter: { type: "relation_contains", property: "project", value: garden },
          limit: 100,
        })
      ).body,
    );
    visited.push({ item: shown(item), page, inGarden: names(inGarden.items) });
  }
  answers.moves = visited;
  function databaseIn(projectId: string, key: string): string | undefined {
    const tenant = spaces.get(projectId) ?? "personal";
    return databasesOf(key).find((database) => database.tenant === tenant)?.id;
  }

  // Semp lists the week.
  const [week = []] = await semp.chat(person, [
    {
      name: "database_query",
      args: {
        databaseId: person.world.databaseId("tasks"),
        filter: { type: "date_range", property: "date", value: { from: "2027-03-08", to: "2027-03-14" } },
        limit: 50,
      },
    },
  ]);
  answers.semp = week
    .map(
      (row) =>
        z
          .object({ properties: z.object({ name: z.string() }).loose() })
          .loose()
          .parse(row).properties.name,
    )
    .sort();

  // A mail about the garden arrives, and the person adds its conversation to the project.
  const account = await addMailAccount(pool, person);
  const mail = await receiveMail(pool, account, { id: `<${randomUUID()}@x>`, day: 1, file: true });
  const gardenSpace = spaces.get(garden);
  if (gardenSpace === undefined) {
    await send(person, "PUT", `/api/items/${mail.threadItemId}/relations/project/${garden}`, {});
  } else {
    await send(person, "PUT", `/api/mail/threads/${mail.threadId}/space-project`, {
      spaceId: gardenSpace,
      projectId: garden,
    });
    await runTransfers(garden);
  }
  const conversations = itemsBody.parse(
    (
      await send(person, "POST", inProject(garden, `/api/databases/${databaseIn(garden, "threads")}/query`), {
        filter: { type: "relation_contains", property: "project", value: garden },
        limit: 10,
      })
    ).body,
  ).items;
  answers.mail = conversations.map((conversation) => conversation.properties.name);

  // A person is brought into the project.
  const ada = await make("people", { name: "Ada", phones: "+420 700 000 000" });
  const adaThere = spaces.has(garden)
    ? z
        .object({ copy: z.object({ itemId: z.string() }) })
        .parse((await send(person, "POST", `/api/shared-projects/${garden}/copies`, { itemId: ada.id })).body).copy
        .itemId
    : ada.id;
  await send(person, "PUT", inProject(garden, `/api/items/${garden}/relations/people/${adaThere}`), {});
  const brought = itemBody.parse((await send(person, "GET", inProject(garden, `/api/items/${adaThere}`))).body);
  answers.person = shown(brought);

  // The meeting somebody else organizes is recorded.
  const recorded = await send(person, "POST", inProject(house, "/api/recordings"), `ID3 recording ${randomUUID()}`, {
    "Content-Type": "audio/mpeg",
    "X-Filename": "handover.mp3",
    "X-Event-Id": meeting,
  });
  const { fileItemId } = z.object({ fileItemId: z.string() }).parse(recorded.body);
  const { rows: requests } = await adminPool.query<{ event: string | null }>(
    "SELECT event_item_id AS event FROM recording_requests WHERE file_item_id = $1",
    [fileItemId],
  );
  const event = itemBody.parse((await send(person, "GET", inProject(house, `/api/items/${meeting}`))).body);
  answers.meeting = {
    status: recorded.status,
    forTheEvent: requests.map((request) => request.event === meeting),
    event: shown(event),
  };
  return answers;
}

describe("one day of a person with shared projects", () => {
  let semp: SempChatProcess;

  beforeAll(async () => {
    process.env.MAIL_ATTACHMENTS_DIR = join(tmpdir(), `alldots-test-mail-${randomUUID()}`);
    const databaseUrl = harness.runtimePool.options.connectionString;
    if (databaseUrl === undefined) throw new Error("The runtime pool has no URL");
    semp = await sempChatProcess(databaseUrl);
  }, 120_000);

  afterAll(() => semp?.close());

  it("answers every step as on the same day with personal projects", { timeout: 600_000 }, async () => {
    const personal = await liveTheDay(await newWorld(false), semp);
    const task = (name: string, date = DAY) => expect.objectContaining({ name, date });
    const week = ["Buy seeds", "Task of Club", "Task of Garden", "Task of House", "Water the pitch"];
    expect(personal).toEqual({
      projects: ["Club", "Garden", "House"],
      tasks: [
        ...["Club", "Garden", "House"].map((name) => task(`Later in ${name}`, NEXT_WEEK)),
        ...["Club", "Garden", "House"].map((name) => task(`Task of ${name}`)),
      ],
      places: [
        { areas: [true], parent: true },
        { areas: [true], parent: true },
      ],
      diaryAtProject: [1],
      projectAtDiary: [true],
      habits: [expect.objectContaining({ name: "Water the pitch", same: true })],
      moves: [
        { item: task("Buy seeds"), page: "Two bags", inGarden: ["Buy seeds", "Later in Garden", "Task of Garden"] },
        { item: task("Buy seeds"), page: "Two bags", inGarden: ["Later in Garden", "Task of Garden"] },
      ],
      semp: week,
      mail: [expect.any(String)],
      person: expect.objectContaining({ name: "Ada", phones: "+420 700 000 000" }),
      meeting: { status: 201, forTheEvent: [true], event: expect.objectContaining({ name: "Handover" }) },
    });
    const shared = await liveTheDay(await newWorld(true), semp);
    expect(shared).toEqual(personal);
  });
});
