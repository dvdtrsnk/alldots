import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { z } from "zod";
import { runInTenant, type SpaceMemberRole } from "@alldots/shared";
import {
  createRuntimeRolePool,
  createTestTenant,
  getTestPool,
  resetDatabase,
  setAppModulesForTest,
} from "@alldots/data/testSupport";
import {
  createChokePoint,
  createUser,
  getDatabaseByModuleId,
  hashPassword,
  inPlace,
  listPlaces,
  loadFullModuleRegistry,
  LocalFsBlobStorageWriter,
  login,
  provisionTenant,
  recomputeRollupCell,
  withTransaction,
  writeOwnPersonalValues,
  type PasswordResetMailer,
} from "@alldots/data";
import { createDispatcher } from "../app.js";
import { createSeededSpace } from "@alldots/data/testSupport/spaceFixtures";

// The routes of task and event series answer the item as the member who wrote may read it: with that member's own
// values of the personal properties, and with no other member's.

const PASSWORD = "s3cret-password";
const noopMailer: PasswordResetMailer = { async sendPasswordResetEmail() {} };
const moduleRegistry = await loadFullModuleRegistry();

const answerBody = z.object({
  id: z.string(),
  version: z.string(),
  properties: z.record(z.string(), z.unknown()),
  computed: z.record(z.string(), z.unknown()),
});
type Answer = z.infer<typeof answerBody>;
const databaseList = z.object({ databases: z.array(z.object({ id: z.string(), key: z.string().nullable() })) });

interface Caller {
  userId: string;
  tenantId: string;
  headers: Record<string, string>;
}

let adminPool: Pool;
let runtimePool: Pool;
let server: Server;
let baseUrl: string;
let spaceId: string;
let owner: Caller;
let editor: Caller;
let tasksDatabaseId: string;
let eventsDatabaseId: string;

async function newCaller(): Promise<Caller> {
  const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
  const email = `${randomUUID()}@example.test`;
  const user = await createUser(adminPool, {
    tenantId,
    email,
    passwordHash: await hashPassword(PASSWORD),
    locale: "en",
  });
  await provisionTenant(runtimePool, tenantId);
  const { token } = await runInTenant(tenantId, () =>
    login(adminPool, { email, password: PASSWORD, platform: "ios", ip: "127.0.0.1" }),
  );
  return { userId: user.id, tenantId, headers: { Authorization: `Bearer ${token}` } };
}

async function addMember(member: Caller, role: SpaceMemberRole): Promise<void> {
  await adminPool.query(
    "INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, $3, 'active')",
    [spaceId, member.userId, role],
  );
}

async function send(
  caller: Caller,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<unknown> {
  const response = await fetch(`${baseUrl}/api/spaces/${spaceId}/api${path}`, {
    method,
    headers: { ...caller.headers, "Content-Type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${text}`);
  return JSON.parse(text);
}

const answerOf = async (...args: Parameters<typeof send>): Promise<Answer> => answerBody.parse(await send(...args));

function day(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

interface Write {
  name: string;
  run: (caller: Caller) => Promise<Answer>;
}

/** The answer of each write equals the read that follows it, holds the editor's values for the editor only. */
async function expectAnswersAsRead(writes: Write[], own: Record<string, unknown>): Promise<void> {
  for (const { name, run } of writes) {
    for (const caller of [editor, owner]) {
      const answer = await run(caller);
      const read = await answerOf(caller, "GET", `/items/${answer.id}`);
      expect(
        { properties: answer.properties, computed: answer.computed, version: answer.version },
        `${name} by ${caller === editor ? "the editor" : "the owner"}`,
      ).toEqual({ properties: read.properties, computed: read.computed, version: read.version });
      for (const [key, value] of Object.entries(own)) {
        if (caller === editor) expect(answer.properties[key], `${name}: ${key}`).toEqual(value);
        else expect(answer.properties[key], `${name}: ${key}`).not.toEqual(value);
      }
      // The version of the answer is the one the next write of the caller names.
      await send(caller, "PATCH", `/items/${answer.id}`, {
        properties: { name: `${name} again` },
        ifVersion: answer.version,
      });
    }
  }
}

describe("the answers of the series routes in a space", () => {
  beforeAll(async () => {
    adminPool = getTestPool();
    runtimePool = await createRuntimeRolePool(adminPool, "alldots_data");
    await resetDatabase(adminPool);
    const dispatch = await createDispatcher(runtimePool, {
      passwordResetMailer: noopMailer,
      appBaseUrl: "http://localhost",
      setupToken: "unused-setup-token",
      moduleRegistry,
      blobStorage: new LocalFsBlobStorageWriter(join(tmpdir(), `alldots-test-blobs-${randomUUID()}`)),
      maxFileSizeBytes: 10 * 1024 * 1024,
    });
    server = createServer(dispatch);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("expected a bound TCP address");
    baseUrl = `http://127.0.0.1:${address.port}`;
    owner = await newCaller();
    editor = await newCaller();
    spaceId = await createSeededSpace(runtimePool, { ownerUserId: owner.userId, name: "Shared" });
    await addMember(editor, "editor");
    const { databases } = databaseList.parse(await send(owner, "GET", "/databases"));
    const idOf = (key: string): string => {
      const found = databases.find((database) => database.key === key);
      if (!found) throw new Error(`The space has no ${key} database`);
      return found.id;
    };
    tasksDatabaseId = idOf("tasks");
    eventsDatabaseId = idOf("events");
  }, 180_000);

  afterAll(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await runtimePool?.end();
  });

  it("shows a member's alarm and note after storing a day of a task series and skipping an occurrence", async () => {
    const planned = await answerOf(owner, "POST", `/databases/${tasksDatabaseId}/items`, {
      properties: { name: "Water plants", date: day(0) },
    });
    const current = await answerOf(owner, "PATCH", `/items/${planned.id}`, {
      properties: { recurrence: { preset: "daily" } },
      ifVersion: planned.version,
    });
    const seriesId = z.string().parse(current.properties.seriesId);
    const own = { alarm: true, privateNote: "editor's note" };
    await send(editor, "PUT", `/items/${current.id}/personal`, { values: own });

    let offset = 10;
    let currentId = current.id;
    await expectAnswersAsRead(
      [
        {
          name: "skipping the current occurrence",
          run: async (caller) => {
            const next = await answerOf(caller, "POST", `/tasks/${currentId}/recurrence/skip`, {});
            currentId = next.id;
            return next;
          },
        },
        {
          name: "storing a later day",
          run: (caller) => answerOf(caller, "POST", `/tasks/series/${seriesId}/occurrences/${day(offset++)}`, {}),
        },
        {
          name: "storing a day with a body",
          run: (caller) =>
            answerOf(caller, "POST", `/tasks/series/${seriesId}/occurrences/${day(offset++)}`, { timeFrom: "10:00" }),
        },
      ],
      own,
    );
  }, 60_000);

  it("shows a member's alert and note after storing a day of an event series and splitting it", async () => {
    const series = await answerOf(owner, "POST", `/databases/${eventsDatabaseId}/items`, {
      properties: {
        name: "Standup",
        date: "2027-03-01",
        timeFrom: "09:00",
        timeTo: "09:30",
        recurrence: { kind: "weekdays", days: ["mon", "tue", "wed", "thu", "fri"] },
      },
    });
    const own = { alertMinutes: 15, privateNote: "editor's note" };
    await send(editor, "PUT", `/items/${series.id}/personal`, { values: own });

    let date = 2;
    await expectAnswersAsRead(
      [
        {
          name: "storing a day of the series",
          run: (caller) => answerOf(caller, "POST", `/events/series/${series.id}/occurrences/2027-03-0${date++}`, {}),
        },
      ],
      own,
    );

    const key = { "Idempotency-Key": randomUUID() };
    const split = (): Promise<Answer> =>
      answerOf(editor, "POST", `/events/series/${series.id}/split`, { from: "2027-03-08" }, key);
    for (const [name, answer] of [
      ["splitting", await split()],
      ["the split repeated", await split()],
    ] as const) {
      const read = await answerOf(editor, "GET", `/items/${answer.id}`);
      expect(answer.properties, name).toEqual(read.properties);
      expect(answer.version, name).toBe(read.version);
      expect(answer.properties, name).toMatchObject(own);
    }
    const ownerSplit = await answerOf(owner, "POST", `/events/series/${series.id}/split`, { from: "2027-03-04" });
    expect(ownerSplit.properties.alertMinutes).not.toBe(own.alertMinutes);
    expect(ownerSplit.properties.privateNote).not.toBe(own.privateNote);
  }, 60_000);

  // The one personal write that carries `ifVersion` is made for a request that followed its item into the space.
  it("hides a rollup over a switched-off app module in the item of a refused personal write", async () => {
    const task = await answerOf(owner, "POST", `/databases/${tasksDatabaseId}/items`, {
      properties: { name: "Probed", date: day(0) },
    });
    await adminPool.query("UPDATE databases SET schema_locked = false WHERE id = $1", [tasksDatabaseId]);
    await runInTenant(spaceId, async () => {
      await setAppModulesForTest(runtimePool, { transcripts: true });
      const chokePoint = createChokePoint(runtimePool);
      const target = await withTransaction(runtimePool, (client) => getDatabaseByModuleId(client, "transcripts"));
      if (!target) throw new Error("The space has no Transcripts database");
      await chokePoint.createRelationProperty({
        sourceDatabaseId: tasksDatabaseId,
        key: "probe",
        name: "Probe",
        targetDatabaseId: target.id,
        cardinality: "many_to_many",
      });
      const rollup = await chokePoint.createProperty({
        databaseId: tasksDatabaseId,
        key: "probeCount",
        name: "Probe count",
        type: "rollup",
        config: { relationPropertyKey: "probe", aggregation: "count" },
      });
      await recomputeRollupCell(runtimePool, rollup.id, task.id);
    });
    await setAppModulesForTest(runtimePool, spaceId, { transcripts: false });

    const user = { userId: editor.userId, personalTenantId: editor.tenantId };
    const place = (await listPlaces(runtimePool, user)).find((candidate) => candidate.tenantId === spaceId);
    if (!place) throw new Error("The editor has no place in the space");
    await expect(
      inPlace(user, place, () => writeOwnPersonalValues(runtimePool, task.id, { alarm: true }, user.userId, "999999")),
    ).rejects.toMatchObject({ details: { current: { computed: { probeCount: { value: null, hidden: true } } } } });
  }, 60_000);
});
