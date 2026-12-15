import "../domainWriteHooks.js";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { CORE_TASK_NAMES, runOnce } from "@alldots/queue";
import { getPropertyByKey } from "../chokePoint/propertiesStore.js";
import { withTransaction } from "../db/pool.js";
import { ingestEmailMessage } from "../mail/ingest.js";
import type { MailArrival } from "../mail/mailArrival.js";
import { resolveMailModuleIds } from "../mail/mailModuleIds.js";
import { reindexPersonEmails } from "../mail/personEmailIndexStore.js";
import { createProjectMailSignalsReplaceRouteHandler } from "../mail/projectMailSignalsRoutes.js";
import { createActionRegistry } from "../scheduler/actions.js";
import { createCoreTaskList } from "../worker.js";
import { createMoveFixtureMailbox, MOVE_FIXTURE_OWN_ADDRESS } from "./mailThreadMoveFixtures.js";
import { createProjectTreeWorld, type ProjectTreeWorld } from "./projectTreeFixtures.js";

const USER = { writerKind: "user" } as const;

export interface ReceivedThread {
  threadId: string;
  threadItemId: string;
}

export interface ReceiveInput {
  /** Default: an address of no signal. */
  from?: string;
  subject?: string;
  bodyText?: string;
  /** Default `backfill`, which queues no triage task. */
  arrival?: MailArrival;
}

/**
 * A project tree world with a mailbox and helpers that build mail state only through production writes: ingest for
 * messages, the signals route handler for signals, the choke point for companies, people and the edges between them.
 * `pool` must be a runtime-role pool so row-level security applies to every helper.
 */
export interface MailProjectTreeWorld {
  tree: ProjectTreeWorld;
  /** A project of the given status (default `inProgress`), under the system writer. */
  project(name: string, status?: string): Promise<string>;
  /** Ingests one inbox message of a new thread. */
  receive(input?: ReceiveInput): Promise<ReceivedThread>;
  /** Replaces the project's saved signals through the route handler. */
  saveSignals(
    projectId: string,
    signals: { domains?: string[]; addresses?: string[]; keywords?: string[] },
  ): Promise<void>;
  /** A person with `address` among the project's people. */
  addPerson(projectId: string, address: string): Promise<string>;
  newCompany(name: string, web?: string): Promise<string>;
  /** `Projects.company` from the project's side; the company then holds the project in its `projects`. */
  addProjectToCompany(projectId: string, companyId: string): Promise<void>;
  removeProjectFromCompany(projectId: string, companyId: string): Promise<void>;
  /** `Threads.company`, as the user writes it. */
  setThreadCompany(threadItemId: string, companyId: string): Promise<void>;
  /** The projects the thread holds as its own value (`Threads.project`), sorted. */
  threadProjects(threadItemId: string): Promise<string[]>;
  /** Runs `fn` in the tenant's scope in one transaction on the runtime-role pool. */
  read<T>(fn: (client: PoolClient) => Promise<T>): Promise<T>;
  /** Runs the queued link propagation jobs, and the jobs they queue, until none is left. */
  runPropagation(): Promise<void>;
}

/** `admin` only counts the queue's jobs, which carry no tenant data. */
export async function createMailProjectTreeWorld(
  pool: Pool,
  admin: Pool,
  tenantId: string,
): Promise<MailProjectTreeWorld> {
  const tree = await createProjectTreeWorld(pool, tenantId);
  const { cp } = tree;
  const run = <T>(fn: () => Promise<T>): Promise<T> => tree.run(fn);
  const mailbox = await run(() =>
    createMoveFixtureMailbox(pool, { name: "Work", kind: "imap", ownAddress: MOVE_FIXTURE_OWN_ADDRESS }),
  );
  const inbox = mailbox.folders.inbox;
  if (inbox === undefined) throw new Error("The fixture mailbox has no inbox");
  const propertyIds = new Map<string, string>();
  const propertyId = async (databaseKey: string, key: string): Promise<string> => {
    const cached = propertyIds.get(`${databaseKey}.${key}`);
    if (cached !== undefined) return cached;
    const found = (await run(() => cp.listProperties(tree.databaseId(databaseKey)))).find((entry) => entry.key === key);
    if (!found) throw new Error(`Missing ${databaseKey} property ${key}`);
    propertyIds.set(`${databaseKey}.${key}`, found.id);
    return found.id;
  };
  const edge = (relationPropertyId: string, callerItemId: string, targetItemId: string) => ({
    relationPropertyId,
    callerItemId,
    targetItemId,
  });
  const threadProject = await propertyId("threads", "project");
  const threadCompany = await propertyId("threads", "company");
  const projectCompany = await propertyId("projects", "company");
  const projectPeople = await propertyId("projects", "people");
  let messages = 0;

  const world: MailProjectTreeWorld = {
    tree,
    project(name, status = "inProgress") {
      return tree.newProject({ name, status });
    },
    async receive(input = {}) {
      messages += 1;
      return run(() =>
        withTransaction(pool, async (client) => {
          const ids = await resolveMailModuleIds(client);
          const folder = await getPropertyByKey(client, ids.emailsDatabaseId, "folder");
          const attachments = await getPropertyByKey(client, ids.emailsDatabaseId, "attachments");
          if (!folder || !attachments) throw new Error("The Emails relations are not seeded");
          const result = await ingestEmailMessage(client, {
            arrival: input.arrival ?? "backfill",
            contentState: "full",
            emailsDatabaseId: ids.emailsDatabaseId,
            filesDatabaseId: ids.filesDatabaseId,
            folderRelationPropertyId: folder.id,
            attachmentsRelationPropertyId: attachments.id,
            mailboxItemId: mailbox.id,
            folderItemId: inbox,
            folderUid: messages,
            messageId: `<project-tree-${messages}-${randomUUID()}@example.test>`,
            subject: input.subject ?? "Hello",
            date: new Date(Date.UTC(2026, 9, 1, 9)),
            envelope: {
              from: { name: "", address: input.from ?? "someone@example.test" },
              to: [{ name: "", address: MOVE_FIXTURE_OWN_ADDRESS }],
            },
            bodyText: input.bodyText ?? "Nothing in particular.",
            attachments: [],
            storage: {
              async writeStream() {
                throw new Error("writeStream is not used by this fixture");
              },
              async delete() {},
              readStream() {
                throw new Error("readStream is not used by this fixture");
              },
            },
            storageKeyPrefix: "mail-project-tree",
          });
          const { rows } = await client.query<Record<string, unknown>>(
            "SELECT t.id, t.item_id FROM mail_message_meta m JOIN mail_threads t ON t.id = m.thread_id WHERE m.item_id = $1",
            [result.itemId],
          );
          const row = z.object({ id: z.uuid(), item_id: z.uuid() }).parse(rows[0]);
          return { threadId: row.id, threadItemId: row.item_id };
        }),
      );
    },
    async saveSignals(projectId, signals) {
      await run(() => createProjectMailSignalsReplaceRouteHandler(pool)({ params: { projectId }, body: signals }));
    },
    async addPerson(projectId, address) {
      const person = (
        await run(() => cp.createItem({ databaseId: tree.databaseId("people"), properties: { name: "Contact" } }))
      ).id;
      await run(() => withTransaction(pool, (client) => reindexPersonEmails(client, person, [address])));
      await run(() => cp.createRelation(edge(projectPeople, projectId, person), USER));
      return person;
    },
    async newCompany(name, web) {
      const properties = { name, ...(web === undefined ? {} : { web }) };
      return (await run(() => cp.createItem({ databaseId: tree.databaseId("companies"), properties }))).id;
    },
    async addProjectToCompany(projectId, companyId) {
      await run(() => cp.createRelation(edge(projectCompany, projectId, companyId), USER));
    },
    async removeProjectFromCompany(projectId, companyId) {
      await run(() => cp.deleteRelation(edge(projectCompany, projectId, companyId), USER));
    },
    async setThreadCompany(threadItemId, companyId) {
      await run(() => cp.createRelation(edge(threadCompany, threadItemId, companyId), USER));
    },
    async threadProjects(threadItemId) {
      const edges = await run(() => cp.listItemRelations(threadItemId, threadProject));
      return (edges ?? []).map((entry) => entry.targetItemId).sort();
    },
    read(fn) {
      return run(() => withTransaction(pool, fn));
    },
    async runPropagation() {
      const taskName = CORE_TASK_NAMES.VALUE_LINKS_PROPAGATE;
      const handler = createCoreTaskList(pool, createActionRegistry())[taskName];
      if (!handler) throw new Error("The link propagation handler is missing");
      const pending = async (): Promise<number> => {
        const { rows } = await admin.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM graphile_worker.jobs WHERE task_identifier = $1`,
          [taskName],
        );
        return rows[0]?.count ?? 0;
      };
      for (let round = 0; round < 60; round += 1) {
        if ((await pending()) === 0) return;
        await runOnce({ pgPool: pool, taskList: { [taskName]: handler } });
      }
      throw new Error("The link propagation queue did not drain");
    },
  };
  return world;
}
