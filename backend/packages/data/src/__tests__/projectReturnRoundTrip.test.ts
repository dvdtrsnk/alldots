import "../domainWriteHooks.js";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeComputed } from "../chokePoint/itemsStore.js";
import { confirmProposalWithClient } from "../inbox/proposalConfirm.js";
import { withTransaction } from "../db/pool.js";
import { PARKED_TABLES } from "../projectTransfer/parkedRowsStore.js";
import { addMailAccount, copyConversations, receiveMail } from "../testSupport/projectMailFixtures.js";
import { addAgentSetup } from "../testSupport/projectMoveAgentFixtures.js";
import { createFullProject, createTaskCard, type FullProject } from "../testSupport/projectMoveFixtures.js";
import { addParkedEdgeAndViewItem, addTaskFollowingAnEvent, endShare } from "../testSupport/projectReturnFixtures.js";
import {
  newShareOwner,
  prepareShare,
  runTransferStrictly,
  type ShareOwner,
} from "../testSupport/projectTransferFixtures.js";
import { createTranscriptRecord } from "../testSupport/transcriptFixtures.js";
import { differenceOf, snapshotTenant, type TenantSnapshot } from "../testSupport/tenantSnapshot.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../testSupport/testDb.js";

/**
 * The log, the search rows and what the return records of the transfers themselves; jobs are in no tenant table.
 */
const NOT_COMPARED = [
  "sync_changes",
  "item_search_index",
  "project_transfers",
  "moved_ids",
  "mail_thread_changes",
  "mail_thread_change_counters",
];

let adminPool: Pool;
let pool: Pool;
let owner: ShareOwner;
let project: FullProject;
let confirmedCard: string;
let openCard: string;
let followingTask: string;
let before: TenantSnapshot;
let after: TenantSnapshot;
let parked: string[];

async function cardOf(id: string): Promise<Record<string, unknown>> {
  const { rows } = await adminPool.query<{ properties: Record<string, unknown> }>(
    "SELECT properties FROM items WHERE tenant_id = $1 AND id = $2",
    [owner.tenantId, id],
  );
  if (!rows[0]) throw new Error("The card is gone");
  return rows[0].properties;
}

/** A transcript of the project that quotes other items, and one that stays whose action item became a moved task. */
async function addParkedTranscriptionRows(): Promise<void> {
  const transcripts = owner.world.databaseId("transcripts");
  const [moved, staying] = await owner.world.run(async () => [
    (await createTranscriptRecord(pool, transcripts, { name: "Planning" })).id,
    (await createTranscriptRecord(pool, transcripts, { name: "Somewhere else" })).id,
  ]);
  await owner.world.link("projects", "transcripts", project.projects.root, moved);
  await owner.world.run(() =>
    withTransaction(pool, async (client) => {
      await writeComputed(client, transcripts, moved, "suggestSpeakers", { proposedSpeakers: [] });
      // A request that stays and names the project, which the move takes from it until the return.
      await client.query("INSERT INTO recording_requests (file_item_id, project_item_id) VALUES ($1, $2)", [
        staying,
        project.projects.root,
      ]);
      await client.query(
        `INSERT INTO transcript_action_item_states (transcript_item_id, action_item_id, state, task_item_id)
         VALUES ($1, 0, 'added', $2)`,
        [staying, project.tasks.subtask],
      );
    }),
  );
}

/** A row without the columns that only say when and how often it was written. */
function withoutTimes(table: string, row: Record<string, unknown>): string {
  const { created_at: _created, updated_at: _updated, version: _version, computed: _computed, ...rest } = row;
  const properties = rest.properties;
  // The instructions move under a new version each way, which the record of versions follows.
  if (table === "project_agent_guidance_versions") delete rest.last_version;
  // The day of a task whose event is linked again is computed by a job of the move.
  if (table === "items" && rest.id === project.tasks.subtask && typeof properties === "object" && properties !== null) {
    const { effectiveDate: _effective, hiddenUntil: _hidden, ...kept } = properties as Record<string, unknown>;
    return JSON.stringify({ ...rest, properties: kept });
  }
  // The days a series skips because their stored task stayed in the space's place remain skipped.
  if (table === "task_recurrence" && rest.series_id === project.seriesId && Array.isArray(rest.skipped_dates)) {
    const days = rest.skipped_dates.filter((day) => day !== "2027-01-07" && day !== "2027-01-08");
    return JSON.stringify({ ...rest, skipped_dates: days });
  }
  // The owner's place keeps the root's parent, so the return makes that edge anew.
  if (table === "item_relations" && rest.item_a === project.projects.parent && rest.item_b === project.projects.root) {
    delete rest.id;
  }
  return JSON.stringify(rest);
}

beforeAll(async () => {
  adminPool = getTestPool();
  await resetDatabase(adminPool);
  pool = await createRuntimeRolePool(adminPool, "alldots_data");
  owner = await newShareOwner(adminPool, pool);
  project = await createFullProject(pool, owner.world);
  await addParkedEdgeAndViewItem(pool, owner, project);
  await addAgentSetup(pool, owner, project.projects.root);
  followingTask = await addTaskFollowingAnEvent(pool, owner, project);
  openCard = await createTaskCard(pool, owner.world, project.projects.root);
  confirmedCard = await createTaskCard(pool, owner.world, project.projects.root);
  await owner.world.run(async () => {
    const databases = await owner.world.cp.listDatabases();
    const cards = databases.find((database) => database.ownerModuleId === "processingProposals");
    if (!cards) throw new Error("There is no database of cards");
    await withTransaction(pool, (client) =>
      confirmProposalWithClient(client, { processingProposalsDatabaseId: cards.id }, confirmedCard),
    );
  });
  // The confirmation writes a page into the task it makes, and a page does not move yet.
  await adminPool.query(
    "DELETE FROM docs WHERE tenant_id = $1 AND item_id IN (SELECT (r ->> 'itemId')::uuid FROM items c, jsonb_array_elements(c.properties -> 'results') r WHERE c.id = $2)",
    [owner.tenantId, confirmedCard],
  );
  await addParkedTranscriptionRows();
  const account = await addMailAccount(pool, owner);
  const conversation = await receiveMail(pool, account, { id: "<round@x>", day: 1, file: true });
  await owner.world.link("threads", "project", conversation.threadItemId, project.projects.root);
  before = await snapshotTenant(adminPool, owner.tenantId);
  const share = await prepareShare(adminPool, pool, owner, project.projects.root);
  await runTransferStrictly(pool, share.id);
  await copyConversations(adminPool, pool);
  const { rows } = await adminPool.query<{ table_name: string }>(
    "SELECT DISTINCT table_name FROM project_transfer_parked_rows WHERE tenant_id = $1",
    [owner.tenantId],
  );
  parked = rows.map((row) => row.table_name).sort();
  const back = await endShare(pool, owner, project.projects.root);
  await runTransferStrictly(pool, back.id);
  after = await snapshotTenant(adminPool, owner.tenantId);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.end();
});

describe("a project shared and ended with nothing changed between", () => {
  // A private note is written only in a space, so nothing of the owner's tenant parks one.
  it("has parked a row of every table that can be parked, and compares each", () => {
    const tables = PARKED_TABLES.filter((table) => table !== "private_notes");
    expect(parked).toEqual([...tables].sort());
    for (const table of tables) {
      expect(before.has(table), table).toBe(true);
      expect(NOT_COMPARED).not.toContain(table);
    }
  });

  it("leaves every table of the owner as it was", () => {
    const changed: Record<string, { removed: string[]; added: string[] }> = {};
    for (const [table, difference] of differenceOf(before, after)) {
      if (NOT_COMPARED.includes(table)) continue;
      // The card that was open is closed as shared; the next test reads it.
      const rows = (side: "removed" | "added") =>
        difference[side].filter((row) => row.id !== openCard).map((row) => withoutTimes(table, row));
      const removed = rows("removed").filter((row) => !rows("added").includes(row));
      const added = rows("added").filter((row) => !rows("removed").includes(row));
      if (removed.length > 0 || added.length > 0) changed[table] = { removed, added };
    }
    // The stored day of the series, which had no place, got the project in the space.
    expect(Object.keys(changed)).toEqual(["item_relations"]);
    expect(changed.item_relations?.removed).toEqual([]);
    expect(changed.item_relations?.added.map((row) => JSON.parse(row) as unknown)).toEqual([
      expect.objectContaining({ item_a: project.projects.root, item_b: project.tasks.storedDay }),
    ]);
  });

  it("keeps the card closed as shared and opens what the confirmed one made", async () => {
    expect(await cardOf(openCard)).toMatchObject({ status: "rejected", invalidReason: { code: "projectShared" } });
    const card = await cardOf(confirmedCard);
    expect(card.results).toHaveLength(1);
    expect(JSON.stringify(card.results)).not.toContain("spaceId");
  });

  it("follows the people of the event again", async () => {
    const { rows } = await adminPool.query<{ state: string }>(
      "SELECT state FROM value_links WHERE tenant_id = $1 AND item_id = $2",
      [owner.tenantId, followingTask],
    );
    expect(rows).toEqual([{ state: "on" }]);
  });
});
