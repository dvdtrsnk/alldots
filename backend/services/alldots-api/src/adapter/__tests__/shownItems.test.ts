import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { runInTenant } from "@alldots/shared";
import { createTestTenant, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import { ConflictError, ForbiddenError, type ItemRow } from "@alldots/data";
import { toItemEnvelope } from "../itemEnvelope.js";
import { conflictAsShown, toShownItemEnvelope } from "../shownItems.js";

let pool: Pool;
let tenantId: string;

const SHOWN_ROW: ItemRow = {
  id: randomUUID(),
  databaseId: randomUUID(),
  properties: { name: "Row" },
  computed: { count: { value: null, hidden: true } },
  createdAt: "2026-10-01T10:00:00.000Z",
  updatedAt: "2026-10-01T10:00:00.000Z",
  deletedAt: null,
  version: "3",
  createdBy: null,
  lastEditedBy: null,
};

describe("the projection of the adapter", () => {
  beforeAll(async () => {
    pool = getTestPool();
    await resetDatabase(pool);
    tenantId = await createTestTenant(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("leaves a row that is projected already as it is", async () => {
    const envelope = await runInTenant(tenantId, () => toShownItemEnvelope(pool, SHOWN_ROW));

    expect(envelope).toEqual(toItemEnvelope(SHOWN_ROW));
  });

  it.each([
    ["an error that is no conflict", new ForbiddenError("Locked", { field: "name" }, "schema_locked")],
    ["a conflict that carries no item", new ConflictError("Stored already", { seriesId: "one" })],
    ["another conflict", new ConflictError("Sent already", { draftId: "one" }, "mail_draft_already_sent")],
  ])("leaves %s as it is, with its status, code and details", async (_name, error) => {
    const shown = await runInTenant(tenantId, () => conflictAsShown(pool, error));

    expect(shown).toBe(error);
  });
});
