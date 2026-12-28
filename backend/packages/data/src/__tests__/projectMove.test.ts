import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runInTenant } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import { ConflictError } from "../errors.js";
import { createConfirmProposalRouteHandler, createReopenProposalRouteHandler } from "../inbox/inboxRouteHandlers.js";
import { readConfirmationResults } from "../inbox/proposalActions.js";
import { listParkedRows, type ParkedRow, type ParkedTable } from "../projectTransfer/parkedRowsStore.js";
import { readSystemSchema, type SystemSchema } from "../projectTransfer/systemSchema.js";
import type { ProjectTransfer } from "../projectTransfer/transferStore.js";
import { beforeStatementsAfter } from "../testSupport/lostConnection.js";
import {
  createFullProject,
  createTaskCard,
  PRIVATE_TEXTS,
  type FullProject,
} from "../testSupport/projectMoveFixtures.js";
import {
  clearQueue,
  MOVE_MARK,
  newShareOwner,
  prepareShare,
  queuedJobs,
  runTransferStrictly,
  transfersOf,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import {
  differenceOf,
  readSnapshotRow,
  snapshotTenant,
  type TableDifference,
  type TenantSnapshot,
} from "../testSupport/tenantSnapshot.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

type Row = Record<string, unknown>;

/** One statement of the move, as its own connection saw the database before it was sent. */
interface Seen {
  statement: string;
  tenant: string;
  tenants: number;
}

let adminPool: Pool;
let pool: Pool;
let owner: ShareOwner;
let project: FullProject;
let openCard: string;
let transfer: ProjectTransfer;
let ownerBefore: TenantSnapshot;
let ownerAfter: TenantSnapshot;
let spaceAfter: TenantSnapshot;
let strangerBefore: TenantSnapshot;
let strangerAfter: TenantSnapshot;
let ownerChanges: Map<string, TableDifference>;
let spaceChanges: Map<string, TableDifference>;
let jobs: Awaited<ReturnType<typeof queuedJobs>>;
let source: SystemSchema;
let target: SystemSchema;
const seen: Seen[] = [];

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  owner = await newShareOwner(adminPool, pool);
  const stranger = await newShareOwner(adminPool, pool);
  project = await createFullProject(pool, owner.world);
  await createFullProject(pool, stranger.world);
  openCard = await createTaskCard(pool, owner.world, project.projects.sub);
  transfer = await prepareShare(adminPool, pool, owner, project.projects.root);

  ownerBefore = await snapshotTenant(adminPool, owner.tenantId);
  strangerBefore = await snapshotTenant(adminPool, stranger.tenantId);
  const spaceBefore = await snapshotTenant(adminPool, transfer.spaceTenantId);
  await clearQueue(adminPool);
  const watched = beforeStatementsAfter(pool, MOVE_MARK, async (statement, client) => {
    const { rows } = await client.query<{ tenant: string; tenants: number }>(
      `SELECT current_setting('app.tenant_id') AS tenant,
              (SELECT count(DISTINCT tenant_id)::int FROM (SELECT tenant_id FROM items UNION ALL SELECT tenant_id FROM databases) x) AS tenants`,
    );
    seen.push({ statement, tenant: rows[0]?.tenant ?? "", tenants: rows[0]?.tenants ?? -1 });
  });

  await runTransferStrictly(watched, transfer.id);

  ownerAfter = await snapshotTenant(adminPool, owner.tenantId);
  spaceAfter = await snapshotTenant(adminPool, transfer.spaceTenantId);
  strangerAfter = await snapshotTenant(adminPool, stranger.tenantId);
  ownerChanges = differenceOf(ownerBefore, ownerAfter);
  spaceChanges = differenceOf(spaceBefore, spaceAfter);
  jobs = await queuedJobs(adminPool);
  const schemaOf = (tenantId: string) =>
    runInTenant(tenantId, () => withTransaction(pool, (client) => readSystemSchema(client)));
  source = await schemaOf(owner.tenantId);
  target = await schemaOf(transfer.spaceTenantId);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

const rowsOf = (snapshot: TenantSnapshot, table: string): Row[] => (snapshot.get(table) ?? []).map(readSnapshotRow);
const changes = (from: Map<string, TableDifference>, table: string): TableDifference =>
  from.get(table) ?? { removed: [], added: [] };
const byId = (rows: Row[]): Map<unknown, Row> => new Map(rows.map((row) => [row.id, row]));
const byItem = (rows: Row[]): Map<unknown, Row> => new Map(rows.map((row) => [row.item_id, row]));
const without = (row: Row | undefined, ...keys: string[]): Row =>
  Object.fromEntries(Object.entries(row ?? {}).filter(([key]) => !["tenant_id", ...keys].includes(key)));
/** The id a database of the owner has in the space. */
function databaseInSpace(id: unknown): unknown {
  const key = [...source.databases].find(([, databaseId]) => databaseId === id)?.[0];
  return key === undefined ? id : target.databases.get(key);
}
const copyOf = (original: string): unknown =>
  rowsOf(ownerAfter, "project_transfer_copies").find((row) => row.original_id === original)?.copy_id;

describe("what arrives in the space", () => {
  it("ends the transfer, activates the space for its owner alone and names its project", async () => {
    expect(await transfersOf(adminPool, project.projects.root)).toMatchObject([
      { state: "done", attempts: 0, error_code: null },
    ]);
    const { rows } = await adminPool.query(
      `SELECT t.status, p.project_item_id, (SELECT json_agg(json_build_array(user_id, role, state))
                FROM tenant_memberships WHERE tenant_id = t.id) AS members
         FROM tenants t JOIN space_profiles p ON p.tenant_id = t.id WHERE t.id = $1`,
      [transfer.spaceTenantId],
    );
    expect(rows).toEqual([
      { status: "active", project_item_id: project.projects.root, members: [[owner.userId, "owner", "active"]] },
    ]);
  });

  it("has every item with its id, version, times and attribution, but for what is personal or private", () => {
    const before = byId(rowsOf(ownerBefore, "items"));
    const arrived = changes(spaceChanges, "items").added;
    const copies = new Set(rowsOf(ownerAfter, "project_transfer_copies").map((row) => row.copy_id));
    const moved = arrived.filter((row) => !copies.has(row.id));
    expect(moved.map((row) => row.id).sort()).toEqual(project.moved);
    expect(arrived).toHaveLength(project.moved.length + Object.keys(project.contacts).length);
    const left: Record<string, string[]> = {
      [project.projects.root]: ["tags", "pinned", "pinnedOrder"],
      [project.tasks.task]: ["notifications", "manualOrder"],
      [project.tasks.seriesTask]: ["notifications"],
    };
    // The one that was put into an event of the owner has no day of its own, and its trail names the event no more.
    const { sinceTime, ...unhosted } = byId(moved).get(project.tasks.subtask)?.properties as Row;
    expect(unhosted).toMatchObject({ hiddenUntil: null, effectiveDate: null });
    expect(sinceTime).toMatchObject({ log: [{ at: expect.any(String), kind: "hosted" }] });
    for (const row of moved.filter(({ id }) => id !== project.tasks.subtask)) {
      const old = before.get(row.id);
      const { database_id: databaseId, properties, ...rest } = without(old, "computed");
      expect(without(row, "computed", "database_id", "properties")).toEqual(rest);
      expect(row.computed).toEqual({});
      expect(row.database_id).toBe(databaseInSpace(databaseId));
      // A moved task is its owner's, so that it stays in their day and in no invited member's.
      const assigned = databaseId === source.databases.get("tasks") ? { assignees: [owner.userId] } : {};
      expect(row.properties).toEqual({ ...without(properties as Row, ...(left[row.id as string] ?? [])), ...assigned });
    }
  });

  it("keeps the owner's pins, order and reminders as their own values", () => {
    const names = new Map([...target.properties].map(([name, property]) => [property.id, name]));
    const values = changes(spaceChanges, "member_property_values").added.map((row) => [
      row.user_id,
      row.item_id,
      names.get(row.property_id as string),
      row.value,
    ]);
    expect(values).toHaveLength(5);
    expect(values).toEqual(
      expect.arrayContaining([
        [owner.userId, project.projects.root, "projects.pinned", true],
        [owner.userId, project.projects.root, "projects.pinnedOrder", 2.5],
        [owner.userId, project.tasks.task, "tasks.notifications", true],
        [owner.userId, project.tasks.task, "tasks.manualOrder", 3],
        [owner.userId, project.tasks.seriesTask, "tasks.notifications", true],
      ]),
    );
  });

  it("has the series, with a day whose stored task stayed as a skipped one", () => {
    const before = rowsOf(ownerBefore, "task_recurrence").find((row) => row.item_id === project.tasks.seriesTask);
    const { notifications: _notifications, alarm: _alarm, ...template } = before?.template as Row;
    expect(changes(spaceChanges, "task_recurrence").added.map((row) => without(row))).toEqual([
      { ...without(before), template, skipped_dates: ["2027-01-05", "2027-01-07", "2027-01-08"] },
    ]);
  });

  it("has the inline database with its columns, options, relations, rollup, view and the grant on it", () => {
    const { plants } = project;
    const contactId = target.properties.get("people.contact")?.id;
    const moved = (table: string, ...left: string[]) =>
      changes(spaceChanges, table)
        .added.filter((row) => row.id !== contactId)
        .map((row) => without(row, ...left))
        .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const stored = (table: string, belongs: (row: Row) => boolean, ...left: string[]) =>
      rowsOf(ownerBefore, table)
        .filter(belongs)
        .map((row) => without(row, ...left))
        .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    expect(moved("databases")).toEqual(stored("databases", (row) => row.id === plants.databaseId));
    const ofPlants = (row: Row) => row.database_id === plants.databaseId && row.id !== plants.propertyIds.stock;
    expect(moved("properties", "config")).toEqual(stored("properties", ofPlants, "config"));
    const views = byId(changes(spaceChanges, "views").added);
    expect(views.size).toBe(2);
    expect(without(views.get(plants.viewId))).toEqual(stored("views", (row) => row.id === plants.viewId)[0]);
    // Of its conditions only the one on a task that moved crosses, and nothing on the column that stays.
    expect(views.get(plants.filteredViewId)).toMatchObject({
      name: "Plants in care",
      creator_project_item_id: null,
      config: {
        sort: [],
        filter: { type: "and", nodes: [{ type: "relation_contains", property: "care", value: project.tasks.task }] },
      },
    });
    const definitions = byId(rowsOf(ownerBefore, "relation_definitions"));
    for (const row of changes(spaceChanges, "relation_definitions").added) {
      expect(without(row)).toEqual(without(definitions.get(row.id)));
    }
    const configs = new Map(changes(spaceChanges, "properties").added.map((row) => [row.id, row.config]));
    expect(configs.get(plants.propertyIds.kind)).toEqual({ options: [{ key: "herb", label: "Herb" }] });
    expect(configs.get(plants.propertyIds.care)).toMatchObject({ targetDatabaseId: target.databases.get("tasks") });
    expect(configs.get(plants.propertyIds.neighbors)).toMatchObject({ targetDatabaseId: plants.databaseId });
    expect(changes(spaceChanges, "rollup_dependencies").added).toMatchObject([
      { rollup_property_id: plants.propertyIds.rollup, source_database_id: plants.databaseId },
    ]);
    expect(changes(spaceChanges, "agent_database_grants").added).toMatchObject([
      { project_item_id: project.projects.root, database_id: plants.databaseId, access: "write" },
    ]);
  });

  it("has the kept date, the create key, and the value link with the source that came along", () => {
    expect(changes(spaceChanges, "project_kept_dates").added).toMatchObject([
      { item_id: project.projects.deep, kept_date: "2027-05-05" },
    ]);
    expect(changes(spaceChanges, "idempotency_keys").added).toMatchObject([
      { key: `dig-${owner.tenantId}`, item_id: project.tasks.task, database_id: target.databases.get("tasks") },
    ]);
    expect(changes(spaceChanges, "value_links").added).toMatchObject([
      { item_id: project.tasks.task, rule_key: "test.inside" },
    ]);
    expect(changes(spaceChanges, "value_link_sources").added).toMatchObject([{ source_item_id: project.projects.sub }]);
  });

  it("copies people and companies with every value, and the owner's own person by name", () => {
    const copies = byId(changes(spaceChanges, "items").added);
    const { person, self, company, employer } = project.contacts;
    expect(copies.get(copyOf(person))).toMatchObject({
      database_id: target.databases.get("people"),
    });
    expect(copies.get(copyOf(person))?.properties).toEqual({
      name: "Petra Green",
      phones: "+420 111 222 333",
      contact: project.signalKey,
      emails: "petra@green.example",
      relationship: "therapist",
      birthday: "1951-02-03",
      birthdayYearKnown: true,
      lastContact: "2026-12-01",
    });
    const contact = rowsOf(spaceAfter, "properties").find(
      (row) => row.id === target.properties.get("people.contact")?.id,
    );
    const options = (contact?.config as { options: Row[] }).options;
    expect(options.map((option) => option.key)).toEqual(["phone", "email", project.signalKey]);
    expect(options.at(-1)).toMatchObject({ label: "Signal" });
    expect(copies.get(copyOf(self))?.properties).toEqual({ name: "Me" });
    expect(copies.get(copyOf(company))?.properties).toEqual({
      name: "Seeds Ltd",
      ico: "12345678",
      web: "https://seeds.example",
    });
    expect(copies.get(copyOf(employer))?.properties).toEqual({ name: "Green Therapy", web: "https://green.example" });
    const originals = [person, self, company, employer];
    expect(originals.some((id) => copies.has(id))).toBe(false);
    const people = [...copies.values()].filter((row) =>
      ["people", "companies"].some((key) => row.database_id === target.databases.get(key)),
    );
    expect(people).toHaveLength(originals.length);
  });

  it("keeps with the owner the values each copy was made with", () => {
    const copies = byId(changes(spaceChanges, "items").added);
    const kept = rowsOf(ownerAfter, "project_transfer_copies").filter((row) => row.kind !== "database");
    expect(kept).toHaveLength(4);
    for (const row of kept) {
      // Beside the values, a person's row names the edge to each company that came with the original.
      const { companyEdges: _edges, ...values } = z.record(z.string(), z.unknown()).parse(row.base);
      expect(values).toEqual(copies.get(row.copy_id)?.properties);
    }
  });

  it("writes in no table beyond these", () => {
    expect([...spaceChanges.keys()].sort()).toEqual([
      "agent_database_grants",
      "databases",
      "doc_snapshot_history",
      "docs",
      "idempotency_keys",
      "item_relations",
      "items",
      "member_property_values",
      "project_kept_dates",
      "properties",
      "relation_definitions",
      "rollup_dependencies",
      "space_profiles",
      "sync_changes",
      "task_recurrence",
      "value_link_sources",
      "value_links",
      "views",
    ]);
  });
});

describe("the edges", () => {
  const edge = (row: Row) => [row.id, row.item_a, row.item_b];

  it("inside the project move, and those to a person or company lead to the copy without a pointer", () => {
    const { projects, tasks, plants, contacts } = project;
    const arrived = changes(spaceChanges, "item_relations").added;
    const before = byId(rowsOf(ownerBefore, "item_relations"));
    const mapped = (id: unknown) => (typeof id === "string" ? (copyOf(id) ?? id) : id);
    // The relation as its property on side A is named, or its id for one of an inline database.
    const nameOf = (schema: SystemSchema, id: unknown) =>
      [...schema.properties].find(([, { definition }]) => definition?.id === id && definition?.side === "a")?.[0] ?? id;
    // A stored day has no project of its own; in the space it gets the shared one.
    // The edge between two copies is a new one too.
    const made = arrived
      .filter((row) => !before.has(row.id))
      .map((row) => [nameOf(target, row.relation_definition_id), row.item_a, row.item_b, row.metadata]);
    expect(made.sort()).toEqual([
      ["people.companies", copyOf(contacts.person), copyOf(contacts.employer), {}],
      ["projects.tasks", projects.root, tasks.storedDay, {}],
    ]);
    const moved = arrived.filter((row) => before.has(row.id));
    for (const row of moved) {
      const old = before.get(row.id);
      expect(nameOf(target, row.relation_definition_id)).toBe(nameOf(source, old?.relation_definition_id));
      expect(edge(row)).toEqual([old?.id, mapped(old?.item_a), mapped(old?.item_b)]);
      expect(without(row, "item_a", "item_b", "relation_definition_id")).toEqual(
        without(old, "item_a", "item_b", "relation_definition_id"),
      );
    }
    const pairs = moved.map((row) => new Set([row.item_a, row.item_b]));
    expect(pairs).toHaveLength(12);
    expect(pairs).toEqual(
      expect.arrayContaining([
        new Set([projects.root, projects.sub]),
        new Set([projects.sub, projects.deep]),
        new Set([projects.sub, tasks.task]),
        new Set([projects.root, tasks.seriesTask]),
        new Set([projects.sub, tasks.dayOfForeignSeries]),
        new Set([tasks.task, tasks.subtask]),
        new Set([plants.rows.basil, tasks.task]),
        new Set([plants.rows.basil, plants.rows.mint]),
        new Set([projects.root, copyOf(contacts.person)]),
        new Set([tasks.task, copyOf(contacts.person)]),
        new Set([tasks.subtask, copyOf(contacts.self)]),
        new Set([projects.root, copyOf(contacts.company)]),
      ]),
    );
  });

  it("to everything that stays become pointers with both ends", () => {
    const { projects, tasks, staying, plants } = project;
    const own = (id: string) => [owner.tenantId, id];
    const shared = (id: string) => [transfer.spaceTenantId, id];
    const pointers = rowsOf(ownerAfter, "personal_space_links").map((row) => [
      `${String(row.database_key)}.${String(row.relation_key)}`,
      [row.item_a_tenant_id, row.item_a],
      [row.item_b_tenant_id, row.item_b],
    ]);
    expect(pointers).toHaveLength(10);
    expect(pointers).toEqual(
      expect.arrayContaining([
        ["journal.project", own(staying.diary), shared(projects.root)],
        ["threads.project", own(staying.mailThread), shared(projects.root)],
        ["tasks.healthRecords", shared(tasks.task), own(staying.healthRecord)],
        ["tasks.subtasks", shared(tasks.task), own(tasks.foreignSubtask)],
        ["projects.subprojects", shared(projects.root), own(projects.trashedSub)],
        ["projects.subprojects", own(projects.parent), shared(projects.root)],
        ["tasks.hostEvents", shared(tasks.subtask), own(staying.event)],
        ["projects.tasks", shared(projects.root), own(tasks.trashedTask)],
        [`${plants.databaseId}.stock`, shared(plants.rows.basil), own(staying.row)],
        [`${staying.databaseId}.work`, own(staying.row), shared(tasks.task)],
      ]),
    );
  });
});

describe("what stays with the owner", () => {
  it("is everything else, unchanged", () => {
    const { projects, tasks, plants, staying } = project;
    expect([...ownerChanges.keys()].sort()).toEqual([
      "agent_database_grants",
      "databases",
      "idempotency_keys",
      "item_origins",
      "item_relations",
      "item_search_index",
      "items",
      "moved_create_keys",
      "personal_space_links",
      "project_kept_dates",
      "project_mail_signals",
      "project_transfer_copies",
      "project_transfer_parked_rows",
      "properties",
      "relation_definitions",
      "rollup_dependencies",
      "shared_project_places",
      "sync_changes",
      "task_recurrence",
      "value_link_sources",
      "value_links",
      "views",
    ]);
    // Items that stay and changed: the card, the trashed row, whose database has moved, and the one with two rollups
    // over a column that left; its other rollup is computed again by a job.
    const items = changes(ownerChanges, "items");
    const changed = [openCard, plants.rows.trashed, staying.row];
    expect(items.removed.map((row) => row.id).sort()).toEqual([...project.moved, ...changed].sort());
    expect(items.added.map((row) => row.id).sort()).toEqual([...changed].sort());
    const counted = byId(items.removed).get(staying.row);
    expect(counted?.computed).toMatchObject({ plantsCount: 1, plantsTotal: 1, workCount: 2 });
    const { plantsCount: _plantsCount, plantsTotal: _plantsTotal, ...computed } = counted?.computed as Row;
    expect(byId(items.added).get(staying.row)).toEqual({ ...counted, computed });
    const trashed = items.added.find((row) => row.id === plants.rows.trashed);
    expect(without(trashed, "database_id")).toEqual(
      without(byId(rowsOf(ownerBefore, "items")).get(plants.rows.trashed), "database_id"),
    );
    expect(trashed?.database_id).toBe(copyOf(plants.databaseId));

    const moved = new Set<unknown>(project.moved);
    const only = (table: string, belongs: (row: Row) => boolean) => {
      const change = changes(ownerChanges, table);
      expect(change.added).toEqual([]);
      expect(change.removed.filter((row) => !belongs(row))).toEqual([]);
      expect(rowsOf(ownerAfter, table).filter(belongs)).toEqual([]);
    };
    only("item_relations", (row) => moved.has(row.item_a) || moved.has(row.item_b));
    const series = changes(ownerChanges, "task_recurrence");
    const foreignSeries = byItem(series.removed).get(tasks.foreignSeriesTask);
    expect(series.removed.map((row) => row.item_id).sort()).toEqual([tasks.seriesTask, tasks.foreignSeriesTask].sort());
    expect(series.added).toEqual([{ ...foreignSeries, skipped_dates: ["2027-01-05"] }]);
    const searchRows = changes(ownerChanges, "item_search_index");
    expect(searchRows.removed.map((row) => row.item_id)).toEqual(
      expect.arrayContaining([projects.root, tasks.task, plants.rows.basil]),
    );
    expect(searchRows.removed.filter((row) => !moved.has(row.item_id))).toEqual([
      { ...searchRows.added[0], database_id: plants.databaseId },
    ]);
    expect(searchRows.added).toMatchObject([{ item_id: plants.rows.trashed, database_id: copyOf(plants.databaseId) }]);
    only("project_kept_dates", (row) => moved.has(row.item_id));
    only("idempotency_keys", (row) => moved.has(row.item_id));
    only("item_origins", (row) => moved.has(row.item_id));
    only("project_mail_signals", (row) => moved.has(row.project_item_id));
    only("agent_database_grants", (row) => moved.has(row.project_item_id));
    only("views", (row) => row.database_id === plants.databaseId);
    only("rollup_dependencies", (row) => row.source_database_id === plants.databaseId);
    only("value_link_sources", (row) => moved.has(row.source_item_id) || row.source_item_id === projects.foreign);
    // The inline database left with its schema. The hidden one of its trashed row has a copy of the plain columns, and
    // the column of the other database that was paired with one that left goes on with a relation of its own.
    const shell = copyOf(plants.databaseId);
    const databases = changes(ownerChanges, "databases");
    expect(databases.removed.map((row) => row.id)).toEqual([plants.databaseId]);
    expect(databases.added).toMatchObject([{ id: shell, name: "Plants", parent_item_id: null, overview_hidden: true }]);
    const properties = changes(ownerChanges, "properties");
    const widowed = properties.removed.filter((row) => row.database_id !== plants.databaseId);
    expect(widowed).toMatchObject([{ database_id: staying.databaseId, key: "plants" }]);
    const copied = properties.added.filter((row) => row.database_id === shell);
    expect(copied.map((row) => row.key).sort()).toEqual(["height", "kind", "name"]);
    const kept = properties.added.filter((row) => row.database_id !== shell);
    expect(kept.map((row) => without(row, "config"))).toEqual(widowed.map((row) => without(row, "config")));
    const definitions = changes(ownerChanges, "relation_definitions");
    expect(definitions.added).toMatchObject([{ property_id_a: widowed[0]?.id, property_id_b: null }]);
    const ofPlants = new Set(properties.removed.map((row) => row.id));
    expect(definitions.removed.filter((row) => !ofPlants.has(row.property_id_a))).toEqual([]);
    only("value_links", (row) => moved.has(row.item_id) || row.item_id === tasks.foreignTask);
  });

  it("includes the parked rows, for the way back", async () => {
    const stored = rowsOf(ownerAfter, "project_transfer_parked_rows");
    expect(new Set(stored.map((row) => row.space_tenant_id))).toEqual(new Set([transfer.spaceTenantId]));
    const of = <T extends ParkedTable>(table: T): Promise<ParkedRow<T>[]> =>
      owner.world.run(() => withTransaction(pool, (client) => listParkedRows(client, transfer.spaceTenantId, table)));
    // The reader of each table takes what the move wrote.
    expect([...new Set(stored.map((row) => row.table_name))].sort()).toEqual([
      "agent_database_grants",
      "item_origins",
      "items",
      "project_mail_signals",
      "properties",
      "relation_definitions",
      "rollup_dependencies",
      "task_recurrence",
      "value_link_sources",
      "value_links",
      "views",
    ]);
    const { projects, tasks, plants, staying } = project;
    expect(await of("item_origins")).toMatchObject([{ item_id: tasks.task, capture_channel: "inbox" }]);
    expect(await of("project_mail_signals")).toMatchObject([
      { project_item_id: projects.root, keywords: [PRIVATE_TEXTS.mailKeyword] },
    ]);
    expect(await of("items")).toMatchObject(
      expect.arrayContaining([
        {
          id: tasks.subtask,
          properties: {
            sinceTime: expect.objectContaining({
              log: [expect.objectContaining({ eventId: staying.event, eventName: PRIVATE_TEXTS.event })],
            }),
          },
        },
      ]),
    );
    expect(await of("agent_database_grants")).toMatchObject([{ database_id: staying.databaseId, access: "read" }]);
    expect(await of("properties")).toMatchObject([
      { id: plants.propertyIds.stock, name: PRIVATE_TEXTS.stayingColumn, database_id: plants.databaseId },
    ]);
    const sources = (await of("value_link_sources")).map((row) => row.source_item_id);
    expect(sources.sort()).toEqual([projects.root, projects.foreign].sort());
    expect(await of("value_links")).toMatchObject([{ item_id: tasks.foreignTask, rule_key: "test.outside" }]);
    const { series_id: foreignSeriesId } =
      rowsOf(ownerAfter, "task_recurrence").find((row) => row.item_id === tasks.foreignSeriesTask) ?? {};
    const series = await of("task_recurrence");
    expect(series).toHaveLength(2);
    expect(series).toEqual(
      expect.arrayContaining([
        { item_id: tasks.seriesTask, template: expect.objectContaining({ notifications: true }) },
        { series_id: foreignSeriesId, skipped_dates: ["2027-01-05"] },
      ]),
    );
    expect(await of("views")).toMatchObject([
      {
        id: plants.filteredViewId,
        creator_project_item_id: projects.foreign,
        config: { sort: [{ property: "stock" }] },
      },
    ]);
    const parkedRollups = (await of("rollup_dependencies")).map((row) => row.rollup_property_id);
    expect(parkedRollups.sort()).toEqual([...project.stayingRollups.plants].sort());
    expect(await of("relation_definitions")).toMatchObject([{ property_id_a: plants.propertyIds.stock }]);
  });

  it("includes the create key of a moved item, with its space", () => {
    expect(rowsOf(ownerAfter, "moved_create_keys").map((row) => without(row, "created_at"))).toMatchObject([
      { key: `dig-${owner.tenantId}`, item_id: project.tasks.task, space_tenant_id: transfer.spaceTenantId },
    ]);
  });

  it("closes the open Inbox card that names the project", () => {
    const card = byId(rowsOf(ownerAfter, "items")).get(openCard);
    expect(card?.properties).toMatchObject({
      status: "rejected",
      invalidReason: { code: "projectShared", itemId: project.projects.sub, label: "Beds" },
    });
  });

  it("is told to read everything again, as the space is", () => {
    const messages = (difference: Map<string, TableDifference>) =>
      changes(difference, "sync_changes").added.map((row) => [row.user_id, row.message]);
    expect(messages(ownerChanges)).toEqual([[null, { type: "reset" }]]);
    expect(messages(spaceChanges)).toEqual([[null, { type: "reset" }]]);
  });
});

describe("what nobody else notices", () => {
  it("leaves another person's tenant with the same names and keys as it was, in every table", () => {
    expect(rowsOf(strangerBefore, "items").length).toBeGreaterThan(project.moved.length);
    expect(strangerAfter).toEqual(strangerBefore);
  });

  it("brings no private text into the space", () => {
    const everything = [...spaceAfter.values()].flat().join("\n");
    const before = [...ownerBefore.values()].flat().join("\n");
    for (const text of Object.values(PRIVATE_TEXTS)) {
      // The text of a page is in no text column, only in the bytes of its document.
      const forms = [text, Buffer.from(text).toString("hex")];
      expect(
        forms.some((form) => before.includes(form)),
        text,
      ).toBe(true);
      expect(forms.filter((form) => everything.includes(form))).toEqual([]);
    }
    const { projects, tasks } = project;
    const staying = [
      ...Object.values(project.staying),
      projects.foreign,
      projects.parent,
      tasks.foreignSubtask,
      tasks.foreignTask,
      tasks.foreignSeriesTask,
    ];
    for (const id of [...staying, ...Object.values(project.contacts), owner.tenantId]) {
      // The create key of the fixture is made of the tenant's id.
      expect(everything.replaceAll(`dig-${owner.tenantId}`, "")).not.toContain(id);
    }
    expect(everything).not.toContain("privateArea");
  });

  it("sees the rows of one tenant in every statement, first the owner's and then the space's", () => {
    expect(seen.length).toBeGreaterThan(50);
    expect(seen.filter((statement) => statement.tenants > 1)).toEqual([]);
    const order = seen.map((statement) => statement.tenant).filter((tenant, index, all) => tenant !== all[index - 1]);
    // Without a tenant until the transfer and its owner are locked.
    expect(order).toEqual(["", owner.tenantId, transfer.spaceTenantId]);
    expect(seen.at(-1)?.statement).toBe("COMMIT");
  });

  it("starts no notification, mail, calendar push, agent run or transcription", () => {
    // Every other table of both tenants is unchanged, as the lists of changed tables above say.
    const ofTenant = (tenantId: string) =>
      [...new Set(jobs.filter((job) => job.tenantId === tenantId).map((job) => job.task))].sort();
    expect(ofTenant(owner.tenantId)).toEqual([
      "itemSearchReindexDependents",
      "journalInboxRecompute",
      "remindersResync",
      "rollupRecompute",
    ]);
    expect(ofTenant(transfer.spaceTenantId)).toEqual([
      "itemSearchBackfill",
      "itemSearchPageText",
      "pageTitleMirror",
      "projectTransfer",
      "remindersResync",
      "rollupRecomputeFull",
      "taskHostEventEnded",
    ]);
    expect(jobs.filter((job) => ![owner.tenantId, transfer.spaceTenantId].includes(job.tenantId ?? ""))).toEqual([]);
  });

  it("gives each half's jobs that half's tenant and nothing of the other one", () => {
    const moved = new Set<unknown>(project.moved);
    for (const job of jobs) {
      const ids = Object.values(job.payload as Row);
      if (job.tenantId === owner.tenantId) expect(ids.filter((id) => moved.has(id))).toEqual([]);
      else expect(ids).not.toContain(owner.tenantId);
    }
    const reindexed = jobs
      .filter((job) => job.task === "itemSearchReindexDependents")
      .map((job) => (job.payload as Row).itemId);
    const { person, self, company } = project.contacts;
    const { healthRecord, mailThread, diary, row } = project.staying;
    expect(reindexed).toEqual(expect.arrayContaining([person, self, company, healthRecord, mailThread, diary, row]));
  });
});

it("says of the result of a confirmed card where it is, and refuses to undo it", async () => {
  const { world } = owner;
  const root = await world.newProject({ name: "Shed" });
  const cardId = await createTaskCard(pool, world, root);
  const identity = { user: { id: owner.userId } };
  await world.run(() => createConfirmProposalRouteHandler(pool)({ params: { id: cardId }, body: {}, identity }));
  const cardProperties = async () => {
    const { rows } = await adminPool.query<{ properties: Row }>("SELECT properties FROM items WHERE id = $1", [cardId]);
    return rows[0]?.properties ?? {};
  };
  const [confirmed] = readConfirmationResults(await cardProperties());
  if (!confirmed) throw new Error("The card has no result");
  // The task of a confirmed card has the captured words as its page, and a project with a page is refused.
  await adminPool.query("DELETE FROM docs WHERE item_id = $1", [confirmed.itemId]);
  const shared = await prepareShare(adminPool, pool, owner, root);

  await runTransferStrictly(pool, shared.id);

  const card = await cardProperties();
  expect(card.status).toBe("confirmed");
  expect(readConfirmationResults(card)).toEqual([{ ...confirmed, spaceId: shared.spaceTenantId }]);
  await expect(
    world.run(() => createReopenProposalRouteHandler(pool)({ params: { id: cardId }, body: {}, identity })),
  ).rejects.toBeInstanceOf(ConflictError);
  expect(await cardProperties()).toEqual(card);
  const { rows } = await adminPool.query("SELECT tenant_id, deleted_at FROM items WHERE id = $1", [confirmed.itemId]);
  expect(rows).toEqual([{ tenant_id: shared.spaceTenantId, deleted_at: null }]);
});

it("lets a card it closed be reopened, which then goes into the project's space", async () => {
  const { world } = owner;
  const root = await world.newProject({ name: "Greenhouse" });
  const cardId = await createTaskCard(pool, world, root);
  const shared = await prepareShare(adminPool, pool, owner, root);
  await runTransferStrictly(pool, shared.id);
  const cardProperties = async () =>
    (await adminPool.query<{ properties: Row }>("SELECT properties FROM items WHERE id = $1", [cardId])).rows[0]
      ?.properties;
  expect(await cardProperties()).toMatchObject({ status: "rejected", invalidReason: { code: "projectShared" } });

  const identity = { user: { id: owner.userId } };
  await world.run(() => createReopenProposalRouteHandler(pool)({ params: { id: cardId }, body: {}, identity }));
  expect((await cardProperties())?.status).toBe("proposed");
  await world.run(() => createConfirmProposalRouteHandler(pool)({ params: { id: cardId }, body: {}, identity }));

  expect((await cardProperties())?.results).toEqual([expect.objectContaining({ spaceId: shared.spaceTenantId })]);
});

it("leads the pointers of an earlier share to the space of an item that is shared later", async () => {
  const { projects, tasks } = project;
  const pointerTo = async (itemId: string) => {
    const { rows } = await adminPool.query(
      "SELECT item_a_tenant_id, item_a, item_b_tenant_id FROM personal_space_links WHERE item_b = $1 AND relation_key = 'subtasks'",
      [itemId],
    );
    return rows;
  };
  const pointer = { item_a_tenant_id: transfer.spaceTenantId, item_a: tasks.task };
  expect(await pointerTo(tasks.foreignSubtask)).toEqual([{ ...pointer, item_b_tenant_id: owner.tenantId }]);
  const later = await prepareShare(adminPool, pool, owner, projects.foreign);

  await runTransferStrictly(pool, later.id);

  expect(await transfersOf(adminPool, projects.foreign)).toMatchObject([{ state: "done" }]);
  expect(await pointerTo(tasks.foreignSubtask)).toEqual([{ ...pointer, item_b_tenant_id: later.spaceTenantId }]);
});

it("does nothing for an unknown transfer", async () => {
  const before = await snapshotTenant(adminPool, owner.tenantId);
  await runTransferStrictly(pool, randomUUID());
  expect(await snapshotTenant(adminPool, owner.tenantId)).toEqual(before);
});
