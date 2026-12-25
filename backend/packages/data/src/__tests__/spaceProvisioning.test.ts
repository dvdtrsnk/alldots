import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DatabaseError, type Pool } from "pg";
import { runAsSystem, runInTenant } from "@alldots/shared";
import { createUser } from "../auth/usersStore.js";
import { createChokePoint } from "../chokePoint/chokePoint.js";
import { createPool, withTransaction } from "../db/pool.js";
import { runSeed } from "../db/runSeed.js";
import { ValidationError } from "../errors.js";
import { KNOWN_OWNER_PROCESS_IDS } from "../manifest/knownActionIds.js";
import { findOrphanedOwnerProcessIds } from "../manifest/moduleRegistryDriftCheck.js";
import { createSpace } from "../tenancy/createSpace.js";
import { listUserSpaces } from "../tenancy/spaceProfilesStore.js";
import { provisionTenant } from "../tenancy/provisionTenant.js";
import { getSystemTimezone } from "../systemSettings.js";
import { countBackendsWaitingForLock, holdTableWrites, waitForBackendBlockedBy } from "../testSupport/lockWaits.js";
import { failingStatement } from "../testSupport/lostConnection.js";
import { createTestTenant, getTestPool, resetDatabase } from "../testSupport/testDb.js";

let adminPool: Pool;
let dataPool: Pool;

const SPACE_DATABASES = [
  "calendars",
  "companies",
  "emails",
  "events",
  "files",
  "mcpServers",
  "people",
  "projects",
  "subscribedEvents",
  "systemSettings",
  "tasks",
  "threads",
  "transcripts",
];

const SPACE_HEARTBEATS = [
  "Manifest drift check",
  "Module registry drift check",
  "Files transcription trigger",
  "Transcription requeue sweep",
  "Tasks day rollover",
  "Refresh next occurrence of recurring events",
];

/** A personal tenant provisioned as production does, whose user speaks `locale`. */
async function newOwner(locale: "cs" | "en", timezone?: string): Promise<{ userId: string; tenantId: string }> {
  const tenantId = await createTestTenant(adminPool, { status: "provisioning" });
  const user = await createUser(adminPool, {
    email: `${randomUUID()}@example.test`,
    passwordHash: "unused",
    tenantId,
    locale,
  });
  await provisionTenant(dataPool, tenantId);
  if (timezone !== undefined) {
    // The time zone has no writer yet; a raw write stands in for the owner having changed it.
    await adminPool.query(
      `UPDATE items SET properties = jsonb_set(properties, '{timezone}', to_jsonb($2::text))
        WHERE tenant_id = $1 AND database_id = (SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = 'systemSettings')`,
      [tenantId, timezone],
    );
  }
  return { userId: user.id, tenantId };
}

async function spaceIdsOf(userId: string): Promise<string[]> {
  const { rows } = await adminPool.query<{ tenant_id: string }>(
    "SELECT tenant_id FROM tenant_memberships WHERE user_id = $1 AND tenant_id IN (SELECT id FROM tenants WHERE kind = 'space')",
    [userId],
  );
  return rows.map((row) => row.tenant_id);
}

async function backendsBlockedBy(pid: number): Promise<number[]> {
  const { rows } = await adminPool.query<{ pid: number }>(
    "SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND $1::int = ANY(pg_blocking_pids(pid))",
    [pid],
  );
  return rows.map((row) => row.pid);
}

const tenantCount = async (): Promise<number> =>
  (await adminPool.query<{ n: number }>("SELECT count(*)::int AS n FROM tenants")).rows[0]?.n ?? -1;

async function column(sql: string, tenantId: string): Promise<string[]> {
  const { rows } = await adminPool.query<{ value: string }>(sql, [tenantId]);
  return rows.map((row) => row.value);
}

/** A space the way a failed `createSpace` leaves it: created, owned, profiled and not seeded. */
async function provisioningSpace(ownerUserId: string, withProfile = true): Promise<string> {
  const tenantId = await createTestTenant(adminPool, { kind: "space", status: "provisioning" });
  await adminPool.query(
    "INSERT INTO tenant_memberships (tenant_id, user_id, role, state) VALUES ($1, $2, 'owner', 'active')",
    [tenantId, ownerUserId],
  );
  if (withProfile) {
    await adminPool.query("INSERT INTO space_profiles (tenant_id, name, locale) VALUES ($1, 'Left over', 'en')", [
      tenantId,
    ]);
  }
  return tenantId;
}

const fingerprint = async (tenantId: string): Promise<unknown[]> => {
  const { rows } = await adminPool.query<Record<string, number>>(
    `SELECT (SELECT count(*)::int FROM databases WHERE tenant_id = $1) AS databases,
            (SELECT count(*)::int FROM properties WHERE tenant_id = $1) AS properties,
            (SELECT count(*)::int FROM items WHERE tenant_id = $1) AS items,
            (SELECT count(*)::int FROM project_heartbeats WHERE tenant_id = $1) AS heartbeats,
            (SELECT count(*)::int FROM tenant_app_modules WHERE tenant_id = $1) AS app_modules`,
    [tenantId],
  );
  return rows;
};

describe("space provisioning", () => {
  beforeAll(() => {
    adminPool = getTestPool();
    dataPool = createPool(process.env.TEST_DATABASE_URL ?? "", { role: "alldots_data" });
  });

  beforeEach(async () => {
    await resetDatabase(adminPool);
  });

  afterAll(async () => {
    await dataPool.end();
    await adminPool.end();
  });

  describe("createSpace", () => {
    it("creates an active space owned by the caller, in the owner's locale and time zone", async () => {
      const owner = await newOwner("en", "America/New_York");

      const spaceId = await createSpace(dataPool, { ownerUserId: owner.userId, name: "  Family  " });

      const tenants = await adminPool.query<{ kind: string; status: string }>(
        "SELECT kind, status FROM tenants WHERE id = $1",
        [spaceId],
      );
      expect(tenants.rows).toEqual([{ kind: "space", status: "active" }]);
      const memberships = await adminPool.query<{ user_id: string; role: string; state: string }>(
        "SELECT user_id, role, state FROM tenant_memberships WHERE tenant_id = $1",
        [spaceId],
      );
      expect(memberships.rows).toEqual([{ user_id: owner.userId, role: "owner", state: "active" }]);
      const profiles = await adminPool.query<{
        name: string;
        locale: string;
        color: string | null;
        icon: string | null;
      }>("SELECT name, locale, color, icon FROM space_profiles WHERE tenant_id = $1", [spaceId]);
      expect(profiles.rows).toEqual([{ name: "Family", locale: "en", color: null, icon: null }]);
      await expect(runInTenant(spaceId, () => getSystemTimezone(dataPool))).resolves.toBe("America/New_York");
    });

    it("names the calendar in the space locale", async () => {
      const owner = await newOwner("cs");

      const spaceId = await createSpace(dataPool, { ownerUserId: owner.userId, name: "Rodina" });

      expect(
        await column(
          `SELECT i.properties->>'name' AS value FROM items i JOIN databases d ON d.id = i.database_id
            WHERE i.tenant_id = $1 AND d.owner_module_id = 'calendars'`,
          spaceId,
        ),
      ).toEqual(["Sdílený"]);
    });

    it.each([
      ["a blank name", "   "],
      ["a name of 121 characters", "x".repeat(121)],
      ["a missing name", undefined],
      ["a name that is not a string", 7],
    ])("refuses %s and creates no tenant", async (_label, name) => {
      const owner = await newOwner("en");
      const tenants = await tenantCount();

      await expect(createSpace(dataPool, { ownerUserId: owner.userId, name })).rejects.toBeInstanceOf(ValidationError);

      expect(await tenantCount()).toBe(tenants);
      expect(await spaceIdsOf(owner.userId)).toEqual([]);
    });

    it("creates two spaces at once, and a property write of another tenant waits for neither", async () => {
      const owners = [await newOwner("en"), await newOwner("en")];
      const other = await newOwner("en");
      // Every seed stops here, after it wrote the properties of the whole space and before it commits.
      const seeding = await holdTableWrites(adminPool, "tenant_app_modules");
      let spaces: Promise<string[]>;
      let writing: Promise<unknown>;
      try {
        spaces = Promise.all(
          owners.map(({ userId }) => createSpace(dataPool, { ownerUserId: userId, name: "Family" })),
        );
        spaces.catch(() => undefined);
        await expect
          .poll(() => countBackendsWaitingForLock(adminPool), { timeout: 20_000, interval: 25 })
          .toBe(owners.length);
        const seedPids = await backendsBlockedBy(seeding.pid);
        expect(seedPids).toHaveLength(owners.length);

        writing = runInTenant(other.tenantId, async () => {
          const chokePoint = createChokePoint(dataPool);
          const database = await chokePoint.createDatabase({ name: "Beside the seed" });
          return chokePoint.createProperty({
            databaseId: database.id,
            key: "note",
            name: "Note",
            type: "text",
          });
        });
        const blocked = Promise.any(seedPids.map((pid) => waitForBackendBlockedBy(adminPool, pid)));
        const outcome = await Promise.race([writing.then(() => "written"), blocked.then(() => "waits for a seed")]);
        blocked.catch(() => undefined);
        expect(outcome).toBe("written");
      } finally {
        await seeding.release();
      }

      const created = await spaces;
      expect(new Set(created).size).toBe(2);
      for (const spaceId of created) {
        expect(await column("SELECT status AS value FROM tenants WHERE id = $1", spaceId)).toEqual(["active"]);
        expect(
          await column("SELECT owner_module_id AS value FROM databases WHERE tenant_id = $1 ORDER BY 1", spaceId),
        ).toEqual(SPACE_DATABASES);
      }
    });

    it("repeats a transaction that lost a deadlock, and creates one space", async () => {
      const owner = await newOwner("en");
      const deadlock = new DatabaseError("deadlock detected", 0, "error");
      deadlock.code = "40P01";

      const spaceId = await createSpace(
        failingStatement(dataPool, "INSERT INTO tenant_app_modules", { error: deadlock, times: 1 }),
        { ownerUserId: owner.userId, name: "Family" },
      );

      expect(await spaceIdsOf(owner.userId)).toEqual([spaceId]);
      expect(await column("SELECT status AS value FROM tenants WHERE id = $1", spaceId)).toEqual(["active"]);
    });

    it("accepts a name of exactly 120 characters", async () => {
      const owner = await newOwner("en");

      const spaceId = await createSpace(dataPool, { ownerUserId: owner.userId, name: "é".repeat(120) });

      expect(await column("SELECT name AS value FROM space_profiles WHERE tenant_id = $1", spaceId)).toEqual([
        "é".repeat(120),
      ]);
    });
  });

  describe("what a space contains", () => {
    it("holds exactly the databases, calendar, heartbeats and app modules of a space", async () => {
      const owner = await newOwner("en");
      const spaceId = await createSpace(dataPool, { ownerUserId: owner.userId, name: "Family" });

      expect(
        await column(
          "SELECT owner_module_id AS value FROM databases WHERE tenant_id = $1 ORDER BY owner_module_id",
          spaceId,
        ),
      ).toEqual(SPACE_DATABASES);
      expect(
        await column(
          "SELECT properties->>'name' AS value FROM items WHERE tenant_id = $1 AND database_id = (SELECT id FROM databases WHERE tenant_id = $1 AND owner_module_id = 'projects')",
          spaceId,
        ),
      ).toEqual(["Calendar"]);
      // No owning project, so no "MCP" project and no agent instructions.
      expect(
        await column(
          "SELECT coalesce(owner_project_item_id::text, 'none') AS value FROM databases WHERE tenant_id = $1 AND owner_module_id = 'mcpServers'",
          spaceId,
        ),
      ).toEqual(["none"]);
      const calendars = await adminPool.query<{ name: string; default: boolean; kind: string }>(
        `SELECT i.properties->>'name' AS name, (i.properties->>'isDefault')::boolean AS "default", i.properties->>'kind' AS kind
           FROM items i JOIN databases d ON d.id = i.database_id
          WHERE i.tenant_id = $1 AND d.owner_module_id = 'calendars'`,
        [spaceId],
      );
      expect(calendars.rows).toEqual([{ name: "Shared", default: true, kind: "own" }]);
      expect(
        await column("SELECT name AS value FROM project_heartbeats WHERE tenant_id = $1 ORDER BY name", spaceId),
      ).toEqual([...SPACE_HEARTBEATS].sort());
      const appModules = await adminPool.query<{ module_key: string; enabled: boolean }>(
        "SELECT module_key, enabled FROM tenant_app_modules WHERE tenant_id = $1 ORDER BY module_key",
        [spaceId],
      );
      expect(appModules.rows).toEqual([
        { module_key: "appBlocking", enabled: false },
        { module_key: "books", enabled: false },
        { module_key: "finance", enabled: false },
        { module_key: "habits", enabled: false },
        { module_key: "movies", enabled: false },
        { module_key: "recipes", enabled: false },
        { module_key: "transcripts", enabled: true },
      ]);
    });

    it("owns its settings itself, by a process the drift check knows, while a person owns theirs", async () => {
      const owner = await newOwner("en");
      const spaceId = await createSpace(dataPool, { ownerUserId: owner.userId, name: "Family" });
      const settingsOwners = async (tenantId: string) =>
        (
          await adminPool.query<{ key: string; owner: string; owner_process: string | null }>(
            `SELECT p.key, p.owner, p.owner_process FROM properties p JOIN databases d ON d.id = p.database_id
              WHERE d.tenant_id = $1 AND d.owner_module_id = 'systemSettings' AND p.key IN ('name', 'timezone')
              ORDER BY p.key`,
            [tenantId],
          )
        ).rows;

      expect(await settingsOwners(spaceId)).toEqual([
        { key: "name", owner: "system", owner_process: "spaceSettings" },
        { key: "timezone", owner: "system", owner_process: "spaceSettings" },
      ]);
      expect(await settingsOwners(owner.tenantId)).toEqual([
        { key: "name", owner: "user", owner_process: null },
        { key: "timezone", owner: "user", owner_process: null },
      ]);
      expect(
        await runInTenant(spaceId, () =>
          withTransaction(dataPool, (client) => findOrphanedOwnerProcessIds(client, KNOWN_OWNER_PROCESS_IDS)),
        ),
      ).toEqual([]);
    });

    it("attaches every heartbeat to the Calendars project and tells the transcription trigger the attachments relation", async () => {
      const owner = await newOwner("en");
      const spaceId = await createSpace(dataPool, { ownerUserId: owner.userId, name: "Family" });

      const heartbeats = await adminPool.query<{
        project: string | null;
        name: string;
        config: Record<string, unknown>;
      }>(
        `SELECT p.properties->>'name' AS project, h.name, h.action_config AS config
           FROM project_heartbeats h JOIN items p ON p.id = h.project_item_id
          WHERE h.tenant_id = $1`,
        [spaceId],
      );
      expect(new Set(heartbeats.rows.map((row) => row.project))).toEqual(new Set(["Calendar"]));
      const trigger = heartbeats.rows.find((row) => row.name === "Files transcription trigger");
      expect(Object.keys(trigger?.config ?? {}).sort()).toEqual([
        "attachmentsRelationPropertyId",
        "eventsRelationPropertyId",
        "filesDatabaseId",
      ]);
    });

    it("has no relation or property that reaches Journal, Health records or Mailboxes", async () => {
      const owner = await newOwner("en");
      const spaceId = await createSpace(dataPool, { ownerUserId: owner.userId, name: "Family" });

      const dangling = await column(
        `SELECT p.key AS value FROM properties p
          WHERE p.tenant_id = $1 AND p.type = 'relation'
            AND NOT EXISTS (SELECT 1 FROM databases t WHERE t.tenant_id = $1 AND t.id::text = p.config->>'targetDatabaseId')`,
        spaceId,
      );
      expect(dangling).toEqual([]);
      expect(
        await column(
          "SELECT key AS value FROM properties WHERE tenant_id = $1 AND key IN ('healthRecords', 'journal', 'account', 'selfPerson')",
          spaceId,
        ),
      ).toEqual([]);
    });

    it("sees nothing of the owner's personal tenant, and the personal tenant nothing of the space", async () => {
      const owner = await newOwner("en");
      const spaceId = await createSpace(dataPool, { ownerUserId: owner.userId, name: "Family" });
      const idsIn = (tenantId: string): Promise<string[]> =>
        column("SELECT id AS value FROM databases WHERE tenant_id = $1", tenantId);
      const [spaceDatabases, personalDatabases] = [await idsIn(spaceId), await idsIn(owner.tenantId)];
      const visible = (tenantId: string, ids: string[]): Promise<number> =>
        runInTenant(tenantId, () =>
          withTransaction(dataPool, async (client) => {
            const { rows } = await client.query<{ n: number }>(
              "SELECT count(*)::int AS n FROM databases WHERE id = ANY($1::uuid[])",
              [ids],
            );
            return rows[0]?.n ?? -1;
          }),
        );

      expect(spaceDatabases.length).toBeGreaterThan(0);
      expect(await visible(owner.tenantId, spaceDatabases)).toBe(0);
      expect(await visible(spaceId, personalDatabases)).toBe(0);
      expect(await visible(spaceId, spaceDatabases)).toBe(spaceDatabases.length);
    });
  });

  describe("listUserSpaces", () => {
    it("leaves out a space whose profile cannot be read and lists the others", async () => {
      const owner = await newOwner("en");
      const readable = await createSpace(dataPool, { ownerUserId: owner.userId, name: "Readable" });
      const broken = await createSpace(dataPool, { ownerUserId: owner.userId, name: "Broken" });
      // A profile cannot be removed through the API; a raw delete stands in for a damaged space.
      await adminPool.query("DELETE FROM space_profiles WHERE tenant_id = $1", [broken]);

      const spaces = await runAsSystem("test", () => listUserSpaces(dataPool, owner.userId));

      expect(spaces.map((space) => space.id)).toEqual([readable]);
    });
  });

  describe("the deploy seed", () => {
    it("completes a space left in provisioning with the default time zone, then changes nothing", async () => {
      const owner = await newOwner("en");
      const spaceId = await provisioningSpace(owner.userId);
      expect(await spaceIdsOf(owner.userId)).toEqual([spaceId]);
      expect(await runAsSystem("test", () => listUserSpaces(dataPool, owner.userId))).toEqual([]);

      await runSeed(dataPool);

      const status = await adminPool.query<{ status: string }>("SELECT status FROM tenants WHERE id = $1", [spaceId]);
      expect(status.rows).toEqual([{ status: "active" }]);
      expect(
        await column("SELECT owner_module_id AS value FROM databases WHERE tenant_id = $1 ORDER BY 1", spaceId),
      ).toEqual(SPACE_DATABASES);
      await expect(runInTenant(spaceId, () => getSystemTimezone(dataPool))).resolves.toBe("Europe/Prague");
      const before = await fingerprint(spaceId);

      const second = await runSeed(dataPool);

      expect(second.every((result) => result.outcome === "already-provisioned")).toBe(true);
      expect(await fingerprint(spaceId)).toEqual(before);
    });

    it("refuses to seed a space that has no profile and writes nothing", async () => {
      const owner = await newOwner("en");
      const spaceId = await provisioningSpace(owner.userId, false);

      await expect(runSeed(dataPool)).rejects.toThrow(AggregateError);

      expect(await fingerprint(spaceId)).toEqual([
        { databases: 0, properties: 0, items: 0, heartbeats: 0, app_modules: 0 },
      ]);
      expect(await column("SELECT status AS value FROM tenants WHERE id = $1", spaceId)).toEqual(["provisioning"]);
    });
  });
});
