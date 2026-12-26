import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  asEditor,
  endShare,
  shareWithEditor,
  spaceWorld,
  type SharedProject,
} from "@alldots/data/testSupport/projectReturnFixtures";
import { runTransferStrictly } from "@alldots/data/testSupport/projectTransferFixtures";
import { movedItemsHarness, type Person } from "./movedItemsHarness.js";

const answer = z.object({
  pages: z.array(z.object({ id: z.uuid(), title: z.string(), createdAt: z.iso.datetime() })),
});

describe("GET /api/items/:id/returned-pages", () => {
  const harness = movedItemsHarness();

  async function copyOf(shared: SharedProject, originalId: string): Promise<string> {
    const { rows } = await harness.adminPool.query<{ copy_id: string }>(
      "SELECT copy_id FROM project_transfer_copies WHERE space_tenant_id = $1 AND original_id = $2",
      [shared.spaceId, originalId],
    );
    const copy = rows[0]?.copy_id;
    if (copy === undefined) throw new Error("There is no copy");
    return copy;
  }

  /** Changes a value of the space's copy of an original, which differs from the original's afterwards. */
  async function changeCopy(
    shared: SharedProject,
    moduleId: string,
    originalId: string,
    patch: Record<string, string>,
  ) {
    const copy = await copyOf(shared, originalId);
    const space = await spaceWorld(harness.runtimePool, shared);
    await asEditor(shared, () =>
      space.cp.updateItem({ databaseId: space.databaseId(moduleId), itemId: copy, propertiesPatch: patch }),
    );
  }

  it("lists the pages of the caller's own person or company, and shows nobody else any", async () => {
    const [owner, memberA, memberB] = [await harness.newPerson(), await harness.newPerson(), await harness.newPerson()];
    const make = async (moduleId: string, properties: Record<string, unknown>) =>
      (
        await owner.world.run(() =>
          owner.world.cp.createItem({ databaseId: owner.world.databaseId(moduleId), properties }),
        )
      ).id;
    const projectA = await make("projects", { name: "Alpha" });
    const projectB = await make("projects", { name: "Beta" });
    const company = await make("companies", { name: "Seeds", web: "https://seeds.example" });
    const person = await make("people", { name: "Petra", phones: "111" });
    const quiet = await make("people", { name: "Quiet" });
    const task = await make("tasks", { name: "Water" });
    const book = await make("books", { name: "Almanac" });
    await owner.world.link("people", "companies", person, company);
    await owner.world.link("projects", "people", projectA, person);
    await owner.world.link("projects", "people", projectB, person);
    const a = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, projectA, memberA);
    const b = await shareWithEditor(harness.adminPool, harness.runtimePool, owner, projectB, memberB);
    await changeCopy(a, "people", person, { phones: "222" });
    await changeCopy(a, "companies", company, { web: "https://other.example" });
    const end = await endShare(harness.runtimePool, owner, projectA);
    await runTransferStrictly(harness.runtimePool, end.id);
    const path = (id: string) => `/api/items/${id}/returned-pages`;
    const get = (who: Person, url: string) => harness.call(who, "GET", url);

    for (const id of [person, company]) {
      const listed = await get(owner, path(id));
      expect(listed.status).toBe(200);
      expect(answer.parse(listed.body).pages).toMatchObject([{ title: "Alpha" }]);
    }
    expect((await get(owner, path(task))).body).toEqual({ pages: [] });
    expect((await get(owner, path(quiet))).body).toEqual({ pages: [] });

    for (const member of [memberA, memberB]) expect((await get(member, path(person))).status).toBe(404);
    // Asked with the id the space itself knows, so only the route refusing a space answers 404.
    const inB = await copyOf(b, person);
    expect((await get(memberB, `/api/spaces/${b.spaceId}${path(inB)}`)).status).toBe(404);
    expect((await get(owner, `/api/spaces/${b.spaceId}${path(inB)}`)).status).toBe(404);
    expect((await get(owner, path(person.toUpperCase()))).body).toEqual((await get(owner, path(person))).body);

    // A later return adds its page before the earlier one; a trashed one is not listed.
    await changeCopy(b, "people", person, { phones: "333" });
    await runTransferStrictly(harness.runtimePool, (await endShare(harness.runtimePool, owner, projectB)).id);
    const listed = async () => answer.parse((await get(owner, path(person))).body).pages;
    const both = await listed();
    expect(both.map((page) => page.title)).toEqual(["Beta", "Alpha"]);
    const newest = both[0]?.id;
    if (newest === undefined) throw new Error("There is no returned page");
    await harness.call(owner, "DELETE", `/api/items/${newest}`);
    expect((await listed()).map((page) => page.title)).toEqual(["Alpha"]);
    expect((await get(owner, path("00000000-0000-4000-8000-000000000000"))).status).toBe(404);

    // An item of a disabled app module answers like one that does not exist.
    const switchBooks = async (enabled: boolean) => {
      const patched = await harness.call(owner, "PATCH", "/api/app-modules", { modules: { books: enabled } });
      expect(patched.status).toBe(200);
    };
    await switchBooks(true);
    expect((await get(owner, path(book))).status).toBe(200);
    await switchBooks(false);
    expect((await get(owner, path(book))).status).toBe(404);
  });
});
