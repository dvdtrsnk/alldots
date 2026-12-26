import { describe, expect, it } from "vitest";
import { z } from "zod";
import { shareWithEditor } from "@alldots/data/testSupport/projectReturnFixtures";
import { movedItemsHarness, type Person } from "./movedItemsHarness.js";

const copyAnswer = z.object({ copy: z.object({ spaceId: z.uuid(), itemId: z.uuid() }) });

describe("POST /api/shared-projects/:projectId/copies", () => {
  const harness = movedItemsHarness();

  const personOf = async (who: Person, name: string) =>
    (
      await who.world.run(() =>
        who.world.cp.createItem({ databaseId: who.world.databaseId("people"), properties: { name } }),
      )
    ).id;

  it("brings the caller's own person into the project once, and nobody else's", async () => {
    const [owner, editor] = [await harness.newPerson(), await harness.newPerson()];
    const project = await harness.newProject(owner);
    const shared = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, project.id, editor);
    const path = `/api/shared-projects/${project.id}/copies`;
    const post = (body: Record<string, unknown>, who: Person = editor) => harness.call(who, "POST", path, body);
    const itemId = await personOf(editor, "Eda");

    expect((await post({ itemId, dryRun: true })).body).toEqual({ preview: { hasNotes: false, companies: 0 } });
    const first = await post({ itemId });
    expect(first.status).toBe(200);
    const { copy } = copyAnswer.parse(first.body);
    expect(copy.spaceId).toBe(shared.spaceId);
    expect((await post({ itemId })).body).toEqual({ copy });

    expect((await post({ itemId: await personOf(owner, "Ola") })).status).toBe(404);
    expect((await post({ itemId, dryRun: "yes" })).status).toBe(400);
    expect((await post({ itemId }, await harness.newPerson())).status).toBe(404);

    const role = `/api/spaces/${shared.spaceId}/members/${editor.userId}`;
    expect((await harness.call(owner, "PATCH", role, { role: "viewer" })).status).toBe(200);
    const refused = await post({ itemId });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ error: { code: "space_read_only" } });
  });
});
