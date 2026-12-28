import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createAgentRun, finishAgentRun, withTransaction } from "@alldots/data";
import {
  FakeCalendarProvider,
  remoteEvent,
  syncAccountCalendars,
  syncedEventId,
} from "@alldots/data/testSupport/accountCalendarFixture";
import { setAppModulesForTest } from "@alldots/data/testSupport/appModuleFixtures";
import { addMailAccount, copyConversations, receiveMail } from "@alldots/data/testSupport/projectMailFixtures";
import { addAgentSetup } from "@alldots/data/testSupport/projectMoveAgentFixtures";
import { createFullProject, PRIVATE_TEXTS } from "@alldots/data/testSupport/projectMoveFixtures";
import { purgeDeletedTenants } from "@alldots/data/testSupport/projectReturnFixtures";
import { runTransferStrictly } from "@alldots/data/testSupport/projectTransferFixtures";
import { drainSyncJobs, findStrings } from "@alldots/data/testSupport/returnedContentFixtures";
import {
  differenceOf,
  readSnapshotRow,
  snapshotTenant,
  type TenantSnapshot,
} from "@alldots/data/testSupport/tenantSnapshot";
import { TRANSFER_TABLE_CLASSES } from "@alldots/data/testSupport/transferClassification";
import { itemBody, movedItemsHarness, type Person } from "./movedItemsHarness.js";

const harness = movedItemsHarness();
const { newPerson, call } = harness;
const idBody = z.object({ id: z.string() });

/** A full project and beside it one of everything else the preview of a share names. */
async function addProject(person: Person, label: string) {
  const { adminPool, runtimePool: pool } = harness;
  const { world } = person;
  await setAppModulesForTest(pool, person.tenantId, { transcripts: true });
  const full = await createFullProject(pool, world);
  const { root, sub } = full.projects;
  await addAgentSetup(pool, person, root);
  await world.run(async () => {
    const run = await createAgentRun(pool, { projectItemId: root, triggeredBy: "user", task: "Report" });
    await finishAgentRun(pool, run.id, "done", "The report of the first week");
  });

  const send = async (method: string, path: string, body: unknown, headers?: Record<string, string>) => {
    const answer = await call(person, method, path, body, headers);
    expect(answer.status, `${method} ${path} ${JSON.stringify(answer.body)}`).toBeLessThan(300);
    return answer.body;
  };
  const page = z
    .object({ pages: z.tuple([z.object({ pageItemId: z.string() })]) })
    .parse(await send("POST", `/api/items/${root}/page/subpages`, { title: "Plan" })).pages[0].pageItemId;
  for (const markdown of ["First line\n", "Second line\n"]) {
    await send("POST", `/api/items/${page}/page/insert`, { placement: "end", markdown });
  }
  const upload = async (name: string, content: string) =>
    idBody.parse(await send("POST", "/api/files", content, { "Content-Type": "text/plain", "X-Filename": name })).id;
  const file = await upload("quote.txt", `quote of ${label}`);
  await world.link("files", "projects", file, root);
  const recording = await upload("walk.txt", `recording of ${label}`);
  await world.link("files", "projects", recording, root);
  await world.run(() =>
    withTransaction(pool, (client) =>
      client.query("INSERT INTO recording_requests (file_item_id, project_item_id) VALUES ($1, $2)", [recording, root]),
    ),
  );
  const transcript = await world.newLinkedItem("transcripts", "project", root, { name: "Walk" });
  const event = await world.newLinkedItem("events", "project", sub, { name: "Sowing", date: "2027-03-01" });
  const healthRecord = await world.newLinkedItem("healthRecords", "projects", root, { name: "Knee" });

  const fake = new FakeCalendarProvider();
  fake.addCalendar({ remoteId: "work", url: "/cal/work/", name: "Work", color: null, readOnly: false, ctag: null });
  const guest = { email: "guest@example.test", name: null, role: null, status: "accepted" as const };
  fake.putEvent("work", remoteEvent("meeting", { name: "Meeting", date: "2027-02-01" }, { attendees: [guest] }));
  fake.putEvent("work", remoteEvent("visit", { name: "Visit", date: "2027-02-02" }));
  await syncAccountCalendars(pool, person.tenantId, person.userId, fake);
  const meeting = await syncedEventId(adminPool, person.tenantId, "meeting");
  const visit = await syncedEventId(adminPool, person.tenantId, "visit");
  for (const id of [meeting, visit]) await world.link("events", "project", id, root);

  const account = await addMailAccount(pool, person);
  const conversation = await receiveMail(pool, account, { id: `<${label}@x>`, day: 1, file: true });
  await world.link("threads", "project", conversation.threadItemId, root);
  return {
    full,
    root,
    page,
    file,
    recording,
    transcript,
    event,
    healthRecord,
    meeting,
    visit,
  };
}

type Row = Record<string, unknown>;
const rowsOf = (snapshot: TenantSnapshot, table: string): Row[] => (snapshot.get(table) ?? []).map(readSnapshotRow);
const idsOf = (snapshot: TenantSnapshot, table: string): string[] =>
  rowsOf(snapshot, table).flatMap((row) => (typeof row.id === "string" ? [row.id] : []));
const textOf = (snapshot: TenantSnapshot, ...tables: string[]): string =>
  tables.flatMap((table) => snapshot.get(table) ?? []).join("\n");
const names = (snapshot: TenantSnapshot): unknown[] =>
  rowsOf(snapshot, "items").map((row) => (row.properties as Row).name);

/** What the move writes in the owner's tenant about itself; every other table that stays is as it was. */
const RECORDS = [
  "moved_create_keys",
  "moved_ids",
  "personal_space_links",
  "project_transfer_blobs",
  "project_transfer_copies",
  "project_transfer_pages",
  "project_transfer_parked_rows",
  "shared_health_record_items",
  "shared_health_records",
  "shared_project_places",
  "sync_changes",
];

/** The log, search rows, which jobs write, and what a return records of itself. */
const NOT_COMPARED = [
  "item_search_index",
  "mail_thread_change_counters",
  "mail_thread_changes",
  "moved_ids",
  "notifications",
  "sync_changes",
];

/** What names a row of a table that moves and whose rows have no id. */
const KEYS: Readonly<Record<string, readonly string[]>> = {
  agent_database_grants: ["project_item_id", "database_id"],
  idempotency_keys: ["key"],
  project_agent_guidance: ["project_item_id"],
  project_kept_dates: ["item_id"],
  recording_requests: ["file_item_id"],
  rollup_dependencies: ["rollup_property_id"],
  task_recurrence: ["item_id"],
};

const keyOf = (table: string, row: Row): string => {
  const columns = KEYS[table];
  if (!columns) throw new Error(`Nothing names a row of ${table}`);
  return JSON.stringify(columns.map((column) => row[column]));
};

/** Every table of the owner before and after the move, and the space, against the class each table has. */
function expectClassesKept(before: TenantSnapshot, after: TenantSnapshot, space: TenantSnapshot): void {
  const changes = differenceOf(before, after);
  const inSpace = new Set(rowsOf(space, "items").map((row) => row.id));
  const records = textOf(after, "personal_space_links", "project_transfer_copies", "project_transfer_parked_rows");
  const withOwner = new Set(idsOf(after, "items"));
  expect([...before.keys(), ...after.keys()].filter((table) => !TRANSFER_TABLE_CLASSES.has(table))).toEqual([]);
  for (const [table, kind] of TRANSFER_TABLE_CLASSES) {
    const { removed, added } = changes.get(table) ?? { removed: [], added: [] };
    const here = new Set(idsOf(after, table));
    const there = new Set(idsOf(space, table));
    expect(
      [...here].filter((id) => there.has(id)),
      `${table}: rows in both tenants`,
    ).toEqual([]);
    const gone = idsOf(before, table).filter((id) => !here.has(id) && !there.has(id));
    const unaccounted = gone.filter((id) => {
      if (records.includes(id)) return false;
      const row = removed.find((candidate) => candidate.id === id);
      // A cut edge is a pointer with both ends, or leads to the copy of its other end.
      const ends = [row?.item_a, row?.item_b].filter((end) => typeof end === "string");
      return ends.length !== 2 || !ends.every((end) => inSpace.has(end) || records.includes(end));
    });
    if (table === "notifications") {
      // The link of one about a moved item leads into the space.
      const withoutLink = ({ link_href: _link, ...row }: Row) => row;
      expect(added.map(withoutLink), `${table} stay`).toEqual(expect.arrayContaining(removed.map(withoutLink)));
    } else if (table === "personal_space_links") {
      // A pointer follows an end that moves: only the tenants it names change.
      const ends = ({ item_a_tenant_id: _a, item_b_tenant_id: _b, ...row }: Row) => row;
      expect(added.map(ends), `${table} stay`).toEqual(expect.arrayContaining(removed.map(ends)));
    } else if (kind === "stays") {
      expect(removed, `${table} stays`).toEqual([]);
      if (added.length > 0) expect(RECORDS, `${table} stays`).toContain(table);
    } else if (kind === "moves") {
      expect(unaccounted, `${table} moves`).toEqual([]);
      const kept = [...rowsOf(after, table), ...rowsOf(space, table)];
      const lost = removed.filter(
        (row) =>
          !("id" in row) &&
          !kept.some((other) => keyOf(table, other) === keyOf(table, row)) &&
          !(KEYS[table] ?? []).some((column) => records.includes(String(row[column]))),
      );
      expect(lost, `${table} moves`).toEqual([]);
    } else if (kind === "rebuilt") {
      // Gone from the owner only with its item, or written anew.
      const left = removed.filter(
        (row) =>
          withOwner.has(String(row.item_id ?? row.event_item_id)) &&
          !added.some((other) => (row.id === undefined ? other.item_id === row.item_id : other.id === row.id)),
      );
      expect(left, `${table} is rebuilt`).toEqual([]);
    } else if (kind === "refused") {
      expect([...removed, ...added, ...rowsOf(space, table)], `${table} is refused`).toEqual([]);
    } else if (kind === "copied" && table !== "blobs") {
      expect(gone, `${table} is copied`).toEqual([]);
    } else if (kind === "parked") {
      const parked = rowsOf(after, "project_transfer_parked_rows").filter((row) => row.table_name === table);
      expect(parked, `${table} is parked`).toHaveLength(removed.length);
      expect(space.has(table), `${table} is parked`).toBe(false);
    }
  }
}

/** A row without what says only when, how often and under which key of the disk it was written. */
function comparable(row: Row): string {
  const { created_at: _c, updated_at: _u, version: _v, computed: _k, last_version: _l, ...rest } = row;
  return JSON.stringify(rest);
}

/** The rows of each compared table that only one of the two snapshots has. */
function contentDifference(before: TenantSnapshot, after: TenantSnapshot, blobs: ReadonlyMap<string, string>) {
  const changed: Record<string, { removed: string[]; added: string[] }> = {};
  for (const [table, difference] of differenceOf(before, after)) {
    if (NOT_COMPARED.includes(table) || table === "blobs") continue;
    const removed = difference.removed.map((row) => {
      let text = comparable(row);
      for (const [old, current] of blobs) text = text.replaceAll(old, current);
      return text;
    });
    const added = difference.added.map(comparable);
    // One for one, so that a row there is twice shows.
    const only = (rows: string[], others: string[]) => {
      const rest = [...others];
      return rows.filter((row) => {
        const at = rest.indexOf(row);
        if (at >= 0) rest.splice(at, 1);
        return at < 0;
      });
    };
    const left = { removed: only(removed, added), added: only(added, removed) };
    if (left.removed.length + left.added.length > 0) changed[table] = left;
  }
  return changed;
}

/** The blobs that came back under another id, by the bytes they name. */
function renamedBlobs(before: TenantSnapshot, after: TenantSnapshot): Map<string, string> {
  const current = new Map(rowsOf(after, "blobs").map((row) => [row.content_hash, String(row.id)]));
  return new Map(rowsOf(before, "blobs").map((row) => [String(row.id), current.get(row.content_hash) ?? "lost"]));
}

describe("a project that is shared, worked in, ended and shared again", () => {
  let owner: Person;
  let editor: Person;
  let twin: Person;
  let project: Awaited<ReturnType<typeof addProject>>;
  /** A subproject with a space of its own, which stays there. */
  let sharedBefore: string;
  const snap = (tenantId: string) => snapshotTenant(harness.adminPool, tenantId);

  beforeAll(async () => {
    process.env.MAIL_ATTACHMENTS_DIR = join(tmpdir(), `alldots-test-mail-${randomUUID()}`);
    owner = await newPerson();
    editor = await newPerson();
    twin = await newPerson();
    project = await addProject(owner, "owner");
    sharedBefore = await owner.world.newProject({ name: "Shed" });
    await owner.world.setParent(sharedBefore, project.root);
    await addProject(twin, "twin");
  }, 300_000);

  /** The jobs of the transfer, and those that bring mail and health records after it, as the worker runs them. */
  async function runJobs(projectId: string): Promise<void> {
    const { adminPool, runtimePool } = harness;
    const { rows } = await adminPool.query<{ id: string }>(
      "SELECT id FROM project_transfers WHERE project_item_id = $1 AND state IN ('preparing', 'settling')",
      [projectId],
    );
    expect(rows).toHaveLength(1);
    for (const { id } of rows) await runTransferStrictly(runtimePool, id);
    await copyConversations(adminPool, runtimePool);
    await drainSyncJobs(adminPool, runtimePool);
  }

  async function send(person: Person, method: string, path: string, body?: unknown, headers?: Record<string, string>) {
    const answer = await call(person, method, path, body, headers);
    expect(answer.status, `${method} ${path} ${JSON.stringify(answer.body)}`).toBeLessThan(300);
    return answer;
  }

  /** Shares the project with `member`, who accepts; returns the space. */
  async function shareWith(member: Person, projectId = project.root): Promise<string> {
    await send(owner, "POST", `/api/projects/${projectId}/sharing`, {
      invitations: [{ email: member.email, role: "editor" }],
    });
    await runJobs(projectId);
    const state = await send(owner, "GET", `/api/projects/${projectId}/sharing`);
    const { sharing } = z
      .object({ sharing: z.object({ state: z.literal("shared"), spaceId: z.string() }) })
      .parse(state.body);
    const offers = z
      .object({ invitations: z.array(z.object({ id: z.string(), project: z.object({ id: z.string() }).nullable() })) })
      .parse((await send(member, "GET", "/api/space-invitations")).body).invitations;
    const offer = offers.find((candidate) => candidate.project?.id === projectId);
    await send(member, "POST", `/api/space-invitations/${offer?.id}/accept`);
    return sharing.spaceId;
  }

  async function endSharing(spaceId: string): Promise<void> {
    await send(owner, "POST", `/api/projects/${project.root}/sharing/end`, { trash: false });
    await runJobs(project.root);
    await purgeDeletedTenants(harness.runtimePool);
    expect([...(await snap(spaceId)).keys()]).toEqual([]);
  }

  const versionOf = async (person: Person, path: string) =>
    itemBody.parse((await send(person, "GET", path)).body).version;

  const taskOfTheRoad = { properties: { name: "Bought on the road" } };
  /** What a phone that was offline sends to the address it knows, the same each time it is not sure of the answer. */
  async function sendOfflineDay(version: string) {
    const { subtask, task } = project.full.tasks;
    const created = await send(
      owner,
      "POST",
      `/api/databases/${owner.world.databaseId("tasks")}/items`,
      { ...taskOfTheRoad, relations: [{ propertyKey: "project", targetItemIds: [project.root] }] },
      { "Idempotency-Key": `road-${project.root}` },
    );
    const renamed = await send(owner, "PATCH", `/api/items/${task}`, {
      properties: { name: "Dig deeper", alarm: true },
      ifVersion: version,
    });
    const written = await send(owner, "POST", `/api/items/${project.page}/page/insert`, {
      placement: "end",
      markdown: "Written on the road\n",
    });
    const deleted = await send(owner, "DELETE", `/api/items/${subtask}`);
    return [created, renamed, written, deleted].map((answer) => answer.space);
  }

  it("loses, doubles and shows nothing beyond the project, in every table", { timeout: 600_000 }, async () => {
    const { full, root, page, file, recording, transcript, event, healthRecord, meeting, visit } = project;
    const spaceOfShed = await shareWith(editor, sharedBefore);
    const { contents } = z
      .object({ preview: z.object({ contents: z.object({ shared: z.record(z.string(), z.unknown()) }).loose() }) })
      .parse((await send(owner, "GET", `/api/projects/${root}/sharing/preview`)).body).preview;
    // The project has something of every kind the preview names, so a kind that is added has to be added here.
    expect(Object.entries(contents.shared).filter(([, count]) => count === 0 || count === false)).toEqual([]);
    expect(contents).toMatchObject({
      copied: { people: 1, companies: 2, healthRecords: 1 },
      staysYours: { hasOlderPageVersions: true, agentRuns: 1, mcpTools: 1, trashedItems: 2 },
      notShared: { sharedSubprojects: [{ projectId: sharedBefore, name: "Shed" }] },
      connectedCalendarEvents: 2,
    });

    const { links } = z.object({ links: z.array(z.object({ count: z.number() })) }).parse(contents.staysYours);
    expect(links.filter(({ count }) => count > 0)).not.toEqual([]);

    const ownerBefore = await snap(owner.tenantId);
    const shedBefore = await snap(spaceOfShed);
    const twinBefore = await snap(twin.tenantId);
    const phoneVersion = await versionOf(owner, `/api/items/${full.tasks.task}`);

    const spaceId = await shareWith(editor);
    const ownerShared = await snap(owner.tenantId);
    const spaceBefore = await snap(spaceId);
    expectClassesKept(ownerBefore, ownerShared, spaceBefore);
    const moved = [...full.moved, page, recording, transcript, event, meeting, visit];
    expect(moved.filter((id) => !idsOf(spaceBefore, "items").includes(id))).toEqual([]);
    // The health record, and the file that is of a company too, stay the owner's and are in the space as copies.
    expect(idsOf(ownerShared, "items")).toEqual(expect.arrayContaining([file, healthRecord]));
    expect(names(spaceBefore)).toEqual(expect.arrayContaining(["quote.txt", "Knee"]));
    expect(await findStrings(harness.adminPool, spaceId, Object.values(PRIVATE_TEXTS))).toEqual([]);

    // The invited person reads all of it, and works in it.
    const inSpace = (path: string) => `/api/spaces/${spaceId}${path}`;
    for (const id of moved) await send(editor, "GET", inSpace(`/api/items/${id}`));
    const rename = async (id: string, name: string) =>
      call(editor, "PATCH", inSpace(`/api/items/${id}`), {
        properties: { name },
        ifVersion: await versionOf(editor, inSpace(`/api/items/${id}`)),
      });
    expect(await rename(event, "Sowing by the editor")).toMatchObject({ status: 200 });
    expect(await rename(meeting, "Not theirs")).toMatchObject({
      status: 403,
      body: { error: { code: "calendar_event_locked" } },
    });
    await send(editor, "POST", inSpace(`/api/items/${page}/page/insert`), {
      placement: "end",
      markdown: "Written by the editor\n",
    });
    const spaceTasks = z
      .object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) })
      .parse((await send(editor, "GET", inSpace("/api/databases"))).body)
      .databases.find((database) => database.key === "tasks")?.id;
    await send(editor, "POST", inSpace(`/api/databases/${spaceTasks}/items`), {
      properties: { name: "Made by the editor" },
      relations: [{ propertyKey: "project", targetItemIds: [root] }],
    });

    expect(await sendOfflineDay(phoneVersion)).toEqual([spaceId, spaceId, spaceId, spaceId]);

    await endSharing(spaceId);
    for (const id of moved) {
      expect(await call(editor, "GET", inSpace(`/api/items/${id}`)), id).toMatchObject({ status: 404 });
      expect(await call(editor, "GET", `/api/items/${id}`), id).toMatchObject({ status: 404 });
    }
    // The phone never learned whether its day arrived, and sends its new task again.
    await send(
      owner,
      "POST",
      `/api/databases/${owner.world.databaseId("tasks")}/items`,
      { ...taskOfTheRoad, relations: [{ propertyKey: "project", targetItemIds: [root] }] },
      { "Idempotency-Key": `road-${root}` },
    );
    const ownerBack = await snap(owner.tenantId);
    const markdown = (await send(owner, "GET", `/api/items/${page}/page.md`)).body;
    for (const text of ["First line", "Second line", "Written by the editor", "Written on the road"]) {
      expect(String(markdown).split(text), text).toHaveLength(2);
    }
    const blobs = renamedBlobs(ownerBefore, ownerBack);
    expect([...blobs.values()]).not.toContain("lost");
    const lost = [...TRANSFER_TABLE_CLASSES.keys()].flatMap((table) => {
      const back = new Set(idsOf(ownerBack, table));
      return idsOf(ownerBefore, table).filter((id) => !back.has(blobs.get(id) ?? id));
    });
    expect(lost).toEqual([]);
    const changed = contentDifference(ownerBefore, ownerBack, blobs);
    expect(
      Object.fromEntries(
        Object.entries(changed).map(([table, rows]) => [table, [rows.removed.length, rows.added.length]]),
      ),
    ).toEqual({
      // The two paragraphs, in the page and in its history.
      doc_updates: [0, 2],
      doc_history_updates: [0, 2],
      docs: [1, 1],
      idempotency_keys: [0, 1],
      // The two new tasks, and the stored day of the series, which had no place and got the project in the space.
      item_relations: [0, 3],
      // The renamed event, the renamed task and the deleted subtask; the two new tasks.
      items: [3, 5],
      // A day of the series that was on the other side is a skipped date of the series.
      task_recurrence: [1, 1],
    });
    for (const name of ["Bought on the road", "Made by the editor", "Dig deeper", "Sowing by the editor"]) {
      expect(names(ownerBack).filter((stored) => stored === name)).toEqual([name]);
    }

    // Shared again, with a person whose own tenant holds twins of everything, and ended with nothing changed.
    expect(await snap(twin.tenantId)).toEqual(twinBefore);
    const secondSpace = await shareWith(twin);
    const spaceAgain = await snap(secondSpace);
    expectClassesKept(ownerBack, await snap(owner.tenantId), spaceAgain);
    expect(await findStrings(harness.adminPool, secondSpace, Object.values(PRIVATE_TEXTS))).toEqual([]);
    for (const id of moved.filter((candidate) => candidate !== full.tasks.subtask)) {
      await send(twin, "GET", `/api/spaces/${secondSpace}/api/items/${id}`);
    }
    await endSharing(secondSpace);
    const ownerAgain = await snap(owner.tenantId);
    expect(contentDifference(ownerBack, ownerAgain, renamedBlobs(ownerBack, ownerAgain))).toEqual({});
    expect((await snap(spaceOfShed)).get("items")).toEqual(shedBefore.get("items"));
    // The person with the twins keeps every row and gets only what tells them about the invitation.
    const twinChanges = differenceOf(twinBefore, await snap(twin.tenantId));
    expect([...twinChanges.values()].flatMap(({ removed }) => removed)).toEqual([]);
    expect([...twinChanges.keys()].sort()).toEqual(["notifications", "sync_changes"]);
  });
});
