import type { Pool } from "pg";
import { readPageBlocks } from "@alldots/block-model";
import * as Y from "yjs";
import { z } from "zod";
import { CORE_TASK_NAMES } from "@alldots/queue";
import { runInTenant, runMemberlessContentWork } from "@alldots/shared";
import { withTransaction } from "../db/pool.js";
import { createSubpageWithClient } from "../docs/pageOperations.js";
import { handleSyncSharedCopiesOfMemberTask, handleSyncSharedCopyTask } from "../projectTransfer/syncSharedCopy.js";
import { writePageTextBlocks } from "./pageFixtures.js";
import {
  asEditor,
  endShare,
  shareWithEditor,
  spaceWorld,
  type SharedProject,
  type SpaceWorld,
} from "./projectReturnFixtures.js";
import {
  clearQueue,
  newShareOwner,
  queuedJobs,
  runTransferStrictly,
  type ShareOwner,
} from "./projectTransferFixtures.js";

/** What member a adds in project A, and A's name: none of it may reach project B. */
export const PLANTED = {
  project: "Plantedalpha",
  phone: "+420 999 000 111",
  birthday: "1977-07-07",
  relationship: "Plantedrelation",
  email: "planted.extra@leak.example",
  note: "Plantednote",
  subpageTitle: "Plantedsubtitle",
  subpageText: "Plantedsubtext",
  web: "https://plantedweb.example",
  ico: "99887766",
  companyNote: "Plantedfirmnote",
  companySubpageTitle: "Plantedfirmsubtitle",
  companySubpageText: "Plantedfirmsubtext",
  newCompany: "Plantednewco",
} as const;

/** What the owner has of the person before anything is shared, all of which project B shows. */
export const OWNED = {
  phone: "+420 111 222 333",
  email: "petra@green.example",
  note: "Ownsentencekept",
  company: "Seeds Ltd",
  web: "https://seeds.example",
} as const;

export interface TwoProjects {
  owner: ShareOwner;
  memberA: ShareOwner;
  memberB: ShareOwner;
  projectA: string;
  projectB: string;
  person: string;
  company: string;
}

/** An owner with projects A and B, and one person with their company in both. */
export async function twoProjects(
  adminPool: Pool,
  pool: Pool,
  owner: ShareOwner,
  options: { personInB?: boolean } = {},
): Promise<TwoProjects> {
  const memberA = await newShareOwner(adminPool, pool);
  const memberB = await newShareOwner(adminPool, pool);
  const { cp } = owner.world;
  const make = async (moduleId: string, properties: Record<string, unknown>) =>
    (await owner.world.run(() => cp.createItem({ databaseId: owner.world.databaseId(moduleId), properties }))).id;
  const projectA = await make("projects", { name: PLANTED.project });
  const projectB = await make("projects", { name: "Beta" });
  const company = await make("companies", { name: OWNED.company, web: OWNED.web });
  const person = await make("people", { name: "Petra Green", phones: OWNED.phone, emails: OWNED.email });
  await owner.world.run(() => writePageTextBlocks(pool, person, [OWNED.note]));
  await owner.world.link("people", "companies", person, company);
  await owner.world.link("projects", "people", projectA, person);
  if (options.personInB !== false) await owner.world.link("projects", "people", projectB, person);
  return { owner, memberA, memberB, projectA, projectB, person, company };
}

export async function copyIn(adminPool: Pool, shared: SharedProject, originalId: string): Promise<string> {
  const { rows } = await adminPool.query<{ copy_id: string }>(
    "SELECT copy_id FROM project_transfer_copies WHERE space_tenant_id = $1 AND original_id = $2",
    [shared.spaceId, originalId],
  );
  const copy = rows[0]?.copy_id;
  if (copy === undefined) throw new Error("There is no copy");
  return copy;
}

export interface ProjectASpace {
  shared: SharedProject;
  space: SpaceWorld;
  person: string;
  company: string;
}

export async function shareA(adminPool: Pool, pool: Pool, world: TwoProjects): Promise<ProjectASpace> {
  const shared = await shareWithEditor(adminPool, pool, world.owner, world.projectA, world.memberA);
  return {
    shared,
    space: await spaceWorld(pool, shared),
    person: await copyIn(adminPool, shared, world.person),
    company: await copyIn(adminPool, shared, world.company),
  };
}

export function shareB(adminPool: Pool, pool: Pool, world: TwoProjects): Promise<SharedProject> {
  return shareWithEditor(adminPool, pool, world.owner, world.projectB, world.memberB);
}

/** A new subpage of the copy, made and written by the member. */
export async function memberSubpage(pool: Pool, a: ProjectASpace, parent: string, title: string, text: string) {
  const { pages } = await asEditor(a.shared, () =>
    withTransaction(pool, (client) => createSubpageWithClient(client, { parent: { itemId: parent }, title }, "user")),
  );
  const subpage = pages[0]?.pageItemId;
  if (!subpage) throw new Error("No subpage was made");
  await asEditor(a.shared, () => writePageTextBlocks(pool, subpage, [text]));
  return subpage;
}

/** Everything member a does in project A: each planted value once. */
export async function memberWorksInA(pool: Pool, a: ProjectASpace): Promise<void> {
  const { space, shared } = a;
  const people = space.databaseId("people");
  const companies = space.databaseId("companies");
  await asEditor(shared, async () => {
    const relationship = await space.cp.getPropertyByKey(people, "relationship");
    if (!relationship) throw new Error("There is no relationship property");
    const option = await space.cp.addPropertyOption(relationship.id, { label: PLANTED.relationship });
    await space.cp.updateItem({
      databaseId: people,
      itemId: a.person,
      propertiesPatch: {
        phones: PLANTED.phone,
        birthday: PLANTED.birthday,
        birthdayYearKnown: true,
        relationship: option.key,
        emails: `${OWNED.email}, ${PLANTED.email}`,
      },
    });
    await space.cp.updateItem({
      databaseId: companies,
      itemId: a.company,
      propertiesPatch: { web: PLANTED.web, ico: PLANTED.ico },
    });
    await writePageTextBlocks(pool, a.person, [PLANTED.note]);
    await writePageTextBlocks(pool, a.company, [PLANTED.companyNote]);
    const added = await space.cp.createItem({ databaseId: companies, properties: { name: PLANTED.newCompany } });
    const link = await space.cp.getPropertyByKey(people, "companies");
    if (!link) throw new Error("There is no companies property");
    await space.cp.createRelation({ relationPropertyId: link.id, callerItemId: a.person, targetItemId: added.id });
  });
  await memberSubpage(pool, a, a.person, PLANTED.subpageTitle, PLANTED.subpageText);
  await memberSubpage(pool, a, a.company, PLANTED.companySubpageTitle, PLANTED.companySubpageText);
}

export async function endA(pool: Pool, world: TwoProjects): Promise<void> {
  const transfer = await endShare(pool, world.owner, world.projectA);
  await runTransferStrictly(pool, transfer.id);
}

const FOLLOWING: readonly string[] = [CORE_TASK_NAMES.SYNC_SHARED_COPY, CORE_TASK_NAMES.SYNC_SHARED_COPIES_OF_MEMBER];

/** Runs the queued jobs that follow originals, as the worker does, until none is left. */
export async function drainSyncJobs(adminPool: Pool, pool: Pool): Promise<void> {
  for (;;) {
    const jobs = (await queuedJobs(adminPool)).filter((job) => FOLLOWING.includes(job.task));
    await clearQueue(adminPool);
    if (jobs.length === 0) return;
    for (const job of jobs) await runSyncJob(pool, job);
  }
}

export async function runSyncJob(pool: Pool, job: { task: string; tenantId: string | null; payload: unknown }) {
  const tenantId = job.tenantId;
  if (tenantId === null) throw new Error("A copy is followed without a tenant");
  const handler =
    job.task === CORE_TASK_NAMES.SYNC_SHARED_COPY ? handleSyncSharedCopyTask : handleSyncSharedCopiesOfMemberTask;
  await runMemberlessContentWork(() => runInTenant(tenantId, () => handler(pool, job.payload)));
}

const nameRowSchema = z.object({ name: z.string() });

/**
 * Where in the tenant any of the strings is, in any column of any tenant table, in the queued jobs of the tenant and in
 * the decoded documents; empty when it is nowhere.
 */
export async function findStrings(
  adminPool: Pool,
  tenantId: string,
  strings: readonly string[],
): Promise<{ where: string; text: string }[]> {
  const found: { where: string; text: string }[] = [];
  const check = (where: string, stored: string) => {
    const lower = stored.toLowerCase();
    for (const text of strings) if (lower.includes(text.toLowerCase())) found.push({ where, text });
  };
  const { rows: tables } = await adminPool.query<{ name: string }>(
    `SELECT c.relname::text AS name FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
        AND obj_description(c.oid, 'pg_class') = 'alldots:tenancy=tenant' ORDER BY 1`,
  );
  if (tables.length === 0) throw new Error("The catalog has no tenant table");
  for (const table of tables.map((row) => nameRowSchema.parse(row).name)) {
    // The name comes from the catalog.
    const { rows } = await adminPool.query<Record<string, unknown>>(`SELECT * FROM "${table}" WHERE tenant_id = $1`, [
      tenantId,
    ]);
    for (const row of rows) {
      for (const [column, value] of Object.entries(row)) {
        if (value === null || column === "tenant_id") continue;
        check(`${table}.${column}`, Buffer.isBuffer(value) ? value.toString("utf8") : JSON.stringify(value));
      }
    }
  }
  const { rows: jobs } = await adminPool.query<{ payload: string }>(
    "SELECT payload::text AS payload FROM graphile_worker._private_jobs WHERE payload ->> 'tenantId' = $1",
    [tenantId],
  );
  for (const job of jobs) check("jobs.payload", job.payload);
  for (const [docId, doc] of await docsOf(adminPool, tenantId)) check(`decoded doc ${docId}`, decoded(doc));
  return found;
}

/** Every document of the tenant with all its stored states and updates applied. */
async function docsOf(adminPool: Pool, tenantId: string): Promise<Map<string, Y.Doc>> {
  const { rows } = await adminPool.query<{ doc_id: string; bytes: Buffer }>(
    `SELECT doc_id, state AS bytes FROM doc_snapshots WHERE tenant_id = $1
     UNION ALL SELECT doc_id, update FROM doc_updates WHERE tenant_id = $1`,
    [tenantId],
  );
  const docs = new Map<string, Y.Doc>();
  for (const row of rows) {
    const doc = docs.get(row.doc_id) ?? new Y.Doc();
    Y.applyUpdate(doc, row.bytes);
    docs.set(row.doc_id, doc);
  }
  return docs;
}

function decoded(doc: Y.Doc): string {
  return JSON.stringify(readPageBlocks(doc));
}
