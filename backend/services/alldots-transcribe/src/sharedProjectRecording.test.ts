import type { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  TRANSCRIPT_DURATION_SECONDS_COMPUTED_KEY,
  TRANSCRIPTION_OWNER_PROCESS,
  createItemWithClient,
  withTransaction,
  writeComputed,
} from "@alldots/data";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "@alldots/data/testSupport";
import { shareWithEditor } from "@alldots/data/testSupport/projectReturnFixtures";
import { newShareOwner, type ShareOwner } from "@alldots/data/testSupport/projectTransferFixtures";
import { writeTranscriptContent } from "@alldots/data/testSupport/transcriptFixtures";
import { runInTenant } from "@alldots/shared";
import { runEventMatch } from "./eventRecommendationStep.js";

const START = "2026-03-10T12:00:00.000Z";

let admin: Pool;
let pool: Pool;
let owner: ShareOwner;

beforeAll(async () => {
  admin = getTestPool();
  pool = await createRuntimeRolePool(admin, "alldots_data");
});
beforeEach(async () => {
  await resetDatabase(admin);
  owner = await newShareOwner(admin, pool);
});
afterAll(async () => {
  await pool?.end();
  await admin?.end();
});

const asOwner = <T>(fn: () => Promise<T>): Promise<T> => runInTenant(owner.tenantId, fn);

/** A new transcript of the owner's recording of one hour from `START`, run through the pipeline's match step. */
async function matchRecording(): Promise<{ events: number; cards: number }> {
  return asOwner(async () => {
    const databaseId = owner.world.databaseId("transcripts");
    const transcript = await withTransaction(pool, async (client) => {
      const item = await createItemWithClient(
        client,
        { databaseId, properties: { date: START } },
        { allowedSystemKeys: ["date"], systemOwnerProcess: TRANSCRIPTION_OWNER_PROCESS },
      );
      // What the steps before the match leave behind, which a suggestion card is built from.
      await writeTranscriptContent(client, databaseId, item.id, {
        segments: [{ speaker: "A", text: "Hello.", startsAt: 0, endsAt: 1 }],
      });
      await writeComputed(client, databaseId, item.id, TRANSCRIPT_DURATION_SECONDS_COMPUTED_KEY, 3600);
      return item;
    });
    await runEventMatch(
      {
        pool,
        transcriptId: transcript.id,
        lockTranscription: async () => transcript,
        readSource: async () => ({ source: transcript, durationSeconds: 3600 }),
      },
      {
        complete: async () => {
          throw new Error("One candidate at most: no model call is made");
        },
      },
    );
    const count = async (sql: string, params: unknown[]) =>
      (await admin.query<{ n: number }>(sql, params)).rows[0]?.n ?? -1;
    return {
      events: await count(
        `SELECT count(*)::int AS n FROM item_relations r
           JOIN items i ON i.id IN (r.item_a, r.item_b) AND i.id <> $1
           JOIN databases d ON d.id = i.database_id AND d.owner_module_id = 'events'
          WHERE $1 IN (r.item_a, r.item_b)`,
        [transcript.id],
      ),
      cards: await count(
        `SELECT count(*)::int AS n FROM items i JOIN databases d ON d.id = i.database_id
          WHERE i.tenant_id = $1 AND d.owner_module_id = 'processingProposals'`,
        [owner.tenantId],
      ),
    };
  });
}

describe("a personal recording beside a shared project", () => {
  it("is linked to the event while it is personal and stays unmatched once only a shared one overlaps it", async () => {
    const project = await owner.world.newProject({ name: "Garden", status: "inProgress" });
    await asOwner(async () => {
      const { cp } = owner.world;
      const eventsId = owner.world.databaseId("events");
      const event = await cp.createItem({
        databaseId: eventsId,
        properties: { name: "Planting", type: "meeting", date: START },
      });
      const property = await cp.getPropertyByKey(eventsId, "project");
      await cp.createRelation({ relationPropertyId: property!.id, callerItemId: event.id, targetItemId: project });
    });
    expect(await matchRecording()).toEqual({ events: 1, cards: 0 });

    await shareWithEditor(admin, pool, owner, project);

    expect(await matchRecording()).toEqual({ events: 0, cards: 0 });
  });

  it("gets a card and no link when an event of one's own overlaps it beside the shared one", async () => {
    const project = await owner.world.newProject({ name: "Garden", status: "inProgress" });
    const own = await asOwner(async () => {
      const { cp } = owner.world;
      const eventsId = owner.world.databaseId("events");
      const meeting = (name: string) =>
        cp.createItem({ databaseId: eventsId, properties: { name, type: "meeting", date: START } });
      const shared = await meeting("Planting");
      const property = await cp.getPropertyByKey(eventsId, "project");
      await cp.createRelation({ relationPropertyId: property!.id, callerItemId: shared.id, targetItemId: project });
      return (await meeting("Dentist")).id;
    });
    await shareWithEditor(admin, pool, owner, project);

    expect(await matchRecording()).toEqual({ events: 0, cards: 1 });
    const { rows } = await admin.query<{ context: unknown }>(
      `SELECT i.properties -> 'context' AS context FROM items i JOIN databases d ON d.id = i.database_id
        WHERE i.tenant_id = $1 AND d.owner_module_id = 'processingProposals'`,
      [owner.tenantId],
    );
    expect(JSON.stringify(rows[0]?.context)).toContain(own);
  });
});
