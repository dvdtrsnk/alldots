import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { runInTenant } from "@alldots/shared";
import {
  createChokePoint,
  createItemWithClient,
  getDatabaseByModuleId,
  recomputeRollupCell,
  withTransaction,
} from "@alldots/data";
import {
  a,
  adminPool,
  createInboxItem,
  createInboxType,
  linkProposalSource,
  MAILBOX_PASSWORD,
  PATCH,
  pool,
  POST,
  PUT,
  registerIsolationWorld,
  Request,
  seedDraft,
  send,
  sendOk,
} from "./tenantIsolationHarness.js";

// The answer of a write shows an item as the person may read it: a rollup over a database of a switched-off app module
// is hidden in every route that answers a stored row, and in the item of a version conflict.

const HIDDEN_ROLLUP = { value: null, hidden: true };
const PROBE_KEY = "shownProbeCount";
const STALE_VERSION = "999999";

const idBody = z.object({ id: z.string() });
const computed = z.record(z.string(), z.unknown());
const itemBody = z.object({ computed });
const cardBody = z.object({ card: z.object({ computed }) });
const conflictBody = z.object({
  error: z.object({
    code: z.literal("version_conflict"),
    details: z.object({ currentItem: z.object({ computed }) }),
  }),
});

interface Prepared {
  /** The item the request is about; its database gets the rollup. */
  itemId: string;
  send: () => Promise<Record<string, unknown>>;
}

const probedDatabases = new Set<string>();

/** A rollup over Movies on the item's database. The schema of a system database is unlocked by the test pool. */
async function probe(itemId: string): Promise<void> {
  const { rows } = await adminPool.query<{ database_id: string }>("SELECT database_id FROM items WHERE id = $1", [
    itemId,
  ]);
  const databaseId = rows[0]!.database_id;
  await runInTenant(a.tenantId, async () => {
    const chokePoint = createChokePoint(pool);
    if (!probedDatabases.has(databaseId)) {
      await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = $1", [databaseId]);
      const movies = await withTransaction(pool, (client) => getDatabaseByModuleId(client, "movies"));
      if (!movies) throw new Error("Movies is missing");
      await chokePoint.createRelationProperty({
        sourceDatabaseId: databaseId,
        key: "shownProbe",
        name: "Shown probe",
        targetDatabaseId: movies.id,
        cardinality: "many_to_many",
      });
      await chokePoint.createProperty({
        databaseId,
        key: PROBE_KEY,
        name: "Shown probe count",
        type: "rollup",
        config: { relationPropertyKey: "shownProbe", aggregation: "count" },
      });
      probedDatabases.add(databaseId);
    }
    const rollup = (await chokePoint.listProperties(databaseId)).find((property) => property.key === PROBE_KEY);
    if (!rollup) throw new Error("The probe rollup is missing");
    await recomputeRollupCell(pool, rollup.id, itemId);
  });
}

async function setMovies(on: boolean): Promise<void> {
  await sendOk(a.member, PATCH("/api/app-modules", { modules: { movies: on } }));
}

const bodyOf = async (request: Request): Promise<unknown> => JSON.parse(await sendOk(a.member, request));
const itemAnswer = (request: Request) => async () => itemBody.parse(await bodyOf(request)).computed;

async function conflictAnswer(request: Request): Promise<Record<string, unknown>> {
  const answer = await send(a.member, request);
  expect(answer.status, answer.text).toBe(409);
  return conflictBody.parse(JSON.parse(answer.text)).error.details.currentItem.computed;
}

const inTenant = <T>(work: Parameters<typeof withTransaction<T>>[1]): Promise<T> =>
  runInTenant(a.tenantId, () => withTransaction(pool, work));

async function moduleDatabaseId(moduleId: string): Promise<string> {
  const database = await inTenant((client) => getDatabaseByModuleId(client, moduleId));
  if (!database) throw new Error(`${moduleId} is missing`);
  return database.id;
}

/** A proposal card of the Inbox pipeline; only that pipeline writes one. */
async function createCard(sourceItemId?: string): Promise<string> {
  const cardsId = await moduleDatabaseId("processingProposals");
  const tasksId = await moduleDatabaseId("tasks");
  return inTenant(async (client) => {
    const envelope = { entityKind: "database", target: tasksId, properties: { name: "Probe task" } };
    const card = await createItemWithClient(
      client,
      {
        databaseId: cardsId,
        properties: { kind: "inbox", status: "proposed", proposal: envelope, aiProposal: envelope },
      },
      { allowedSystemKeys: ["kind", "status", "proposal", "aiProposal"] },
    );
    if (sourceItemId !== undefined) await linkProposalSource(client, card.id, sourceItemId);
    return card.id;
  });
}

async function createProject(): Promise<string> {
  const projectsId = await moduleDatabaseId("projects");
  return idBody.parse(await bodyOf(POST(`/api/databases/${projectsId}/items`, { properties: { name: "Probe" } }))).id;
}

/** Only the ingest of a message writes an invitation. */
async function createInvitationItem(): Promise<string> {
  const invitationsId = await moduleDatabaseId("invitations");
  const keys = ["title", "startsAt", "endsAt", "allDay", "organizerEmail", "status", "kind", "uid", "sequence"];
  return inTenant(async (client) => {
    const invitation = await createItemWithClient(
      client,
      {
        databaseId: invitationsId,
        properties: {
          title: "Review",
          startsAt: "2026-10-22T11:00:00.000Z",
          endsAt: "2026-10-22T12:00:00.000Z",
          allDay: false,
          organizerEmail: "olga@example.test",
          status: "pending",
          kind: "invite",
          uid: `${randomUUID()}@example.test`,
          sequence: 0,
        },
      },
      { allowedSystemKeys: keys, systemOwnerProcess: "calendar" },
    );
    return invitation.id;
  });
}

function uploadOf(content: string): Request {
  return {
    method: "POST",
    path: "/api/files",
    body: content,
    headers: { "Content-Type": "audio/mpeg", "X-Filename": "probe.mp3" },
  };
}

const CASES: Array<{ name: string; prepare: () => Promise<Prepared> }> = [
  {
    name: "a duplicate",
    prepare: async () => {
      const eventsId = await moduleDatabaseId("events");
      const event = idBody.parse(
        await bodyOf(
          POST(`/api/databases/${eventsId}/items`, { properties: { name: "Probe event", date: "2026-10-12" } }),
        ),
      );
      return {
        itemId: event.id,
        send: itemAnswer(POST(`/api/calendar/items/${event.id}/duplicate`, { date: "2026-10-20" })),
      };
    },
  },
  {
    name: "an answered invitation",
    prepare: async () => {
      const itemId = await createInvitationItem();
      return {
        itemId,
        send: itemAnswer(POST(`/api/calendar/invitations/${itemId}/respond`, { response: "declined" })),
      };
    },
  },
  {
    name: "a mailbox's new password",
    prepare: async () => {
      const mailbox = idBody.parse(
        await bodyOf(
          POST("/api/mail/mailboxes", {
            provider: "generic",
            address: `${randomUUID()}@probe.example.test`,
            password: MAILBOX_PASSWORD,
            imapHost: "imap.isolation.example.test",
            smtpHost: "smtp.isolation.example.test",
          }),
        ),
      );
      return {
        itemId: mailbox.id,
        send: itemAnswer(PUT(`/api/mail/mailboxes/${mailbox.id}/password`, { password: MAILBOX_PASSWORD })),
      };
    },
  },
  {
    name: "an upload that reuses a file",
    prepare: async () => {
      const upload = uploadOf(`ID3 probe ${randomUUID()}`);
      const file = idBody.parse(await bodyOf(upload));
      return { itemId: file.id, send: itemAnswer(upload) };
    },
  },
  {
    name: "a confirmation",
    prepare: async () => {
      const id = await createCard();
      return { itemId: id, send: itemAnswer(POST(`/api/proposals/${id}/confirm`, {})) };
    },
  },
  {
    name: "a proposal route other than confirm",
    prepare: async () => {
      const id = await createCard();
      return { itemId: id, send: itemAnswer(POST(`/api/proposals/${id}/reset-overrides`, {})) };
    },
  },
  {
    name: "the change of an Inbox type",
    prepare: async () => {
      const { typeId, sourceId } = await inTenant(async (client) => ({
        typeId: await createInboxType(client, "Probe type"),
        sourceId: await createInboxItem(client, "Probe inbox item"),
      }));
      const cardId = await createCard(sourceId);
      return {
        itemId: cardId,
        send: async () =>
          cardBody.parse(await bodyOf(PUT(`/api/inbox/items/${sourceId}/type`, { typeId }))).card.computed,
      };
    },
  },
  {
    name: "personal values",
    prepare: async () => {
      const id = await createProject();
      return { itemId: id, send: itemAnswer(PUT(`/api/items/${id}/personal`, { values: { pinned: true } })) };
    },
  },
  {
    name: "the conflict of a confirmation",
    prepare: async () => {
      const id = await createCard();
      return {
        itemId: id,
        send: () => conflictAnswer(POST(`/api/proposals/${id}/confirm`, { ifVersion: STALE_VERSION })),
      };
    },
  },
  {
    name: "the conflict of the values of a proposal",
    prepare: async () => {
      const id = await createCard();
      const body = { set: { primary: { name: "Other" } }, ifVersion: STALE_VERSION };
      return { itemId: id, send: () => conflictAnswer(PATCH(`/api/proposals/${id}/values`, body)) };
    },
  },
  {
    name: "the conflict of a mail draft",
    prepare: async () => {
      const { draftId } = await seedDraft(a);
      const body = { ifVersion: STALE_VERSION, subject: "Changed" };
      return { itemId: draftId, send: () => conflictAnswer(PATCH(`/api/mail/drafts/${draftId}`, body)) };
    },
  },
];

describe("the answer of a write", () => {
  registerIsolationWorld();

  beforeAll(async () => {
    await setMovies(true);
  });

  it.each(CASES)("of $name hides a rollup over a switched-off app module, and shows it once it is on", async (row) => {
    const answers: unknown[] = [];
    for (const on of [false, true]) {
      await setMovies(true);
      const prepared = await row.prepare();
      await probe(prepared.itemId);
      await setMovies(on);
      answers.push((await prepared.send())[PROBE_KEY]);
    }
    expect(answers[0]).toEqual(HIDDEN_ROLLUP);
    expect(answers[1]).not.toEqual(HIDDEN_ROLLUP);
  });

  it("hides the rollup in an answer stored while the app module was on when a repeated key is answered", async () => {
    await setMovies(true);
    const id = await createCard();
    await probe(id);
    const request: Request = {
      ...POST(`/api/proposals/${id}/reset-overrides`, {}),
      headers: { "Idempotency-Key": randomUUID() },
    };
    const first = itemBody.parse(await bodyOf(request)).computed[PROBE_KEY];
    await setMovies(false);
    const repeated = itemBody.parse(await bodyOf(request)).computed[PROBE_KEY];

    expect(first).not.toEqual(HIDDEN_ROLLUP);
    expect(repeated).toEqual(HIDDEN_ROLLUP);
  });
});
