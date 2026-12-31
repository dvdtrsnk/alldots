import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteBlocks, insertBlocks, readPageBlocks, type PageBlock } from "@alldots/block-model";
import {
  runAsSystem,
  runInSpace,
  runInTenant,
  type GenericOperationName,
  type SempRecordedChange,
} from "@alldots/shared";
import { createChokePoint } from "../../chokePoint/chokePoint.js";
import { getDatabaseByModuleId } from "../../chokePoint/databasesStore.js";
import { withTransaction } from "../../db/pool.js";
import { loadDocWithClient, mutateDocWithClient } from "../../docs/docPersistence.js";
import { getOrCreateDoc } from "../../docs/docsStore.js";
import { recordPageEdits } from "../../docs/pageEditRecorder.js";
import { createSubpageWithClient, duplicatePageWithClient } from "../../docs/pageOperations.js";
import { sweepOrphanedPages } from "../../docs/pageOrphanSweep.js";
import { activateMembership } from "../../tenancy/membershipsStore.js";
import { endShare } from "../../testSupport/projectReturnFixtures.js";
import {
  newShareOwner,
  runTransferStrictly,
  startShare,
  type ShareOwner,
} from "../../testSupport/projectTransferFixtures.js";
import { createRuntimeRolePool, getTestPool, resetDatabase } from "../../testSupport/testDb.js";
import { revertSempReply } from "../sempChangeReview.js";
import { buildRecordedItemChanges, mergeRecordedChanges, recordedOperationChanges } from "../sempRecordedChanges.js";
import {
  finishPlayedTurn,
  playTurn,
  toolResultEvent,
  toolUseEvent,
  turnEndEvent,
  turnStartEvent,
  userMessageEvent,
} from "./sempReplyTestSupport.js";

// Two owners are provisioned and projects are really shared.
const SETUP_TIMEOUT_MS = 300_000;

type Made = "created" | "restored";
type Place = "personal" | "shared";
type Since = "untouched" | "written in" | "with a subpage of its own" | "moved with its project";

interface Scope {
  tenantId: string;
  /** Runs as the person whose reply it is, or as the other member. */
  as: <T>(user: ShareOwner, work: () => Promise<T>) => Promise<T>;
}

let admin: Pool;
let pool: Pool;
let person: ShareOwner;
let member: ShareOwner;
let cp: ReturnType<typeof createChokePoint>;

const personal = (): Scope => ({
  tenantId: person.tenantId,
  as: (_user, work) => runInTenant(person.tenantId, work, person.userId),
});

const inSpaceOf = (spaceId: string): Scope => ({
  tenantId: spaceId,
  as: (user, work) => runInSpace(spaceId, { userId: user.userId, role: user === person ? "owner" : "editor" }, work),
});

async function newItem(scope: Scope, moduleId: string, name: string, projectId?: string): Promise<string> {
  return scope.as(person, async () => {
    const database = await withTransaction(pool, (client) => getDatabaseByModuleId(client, moduleId));
    const item = await cp.createItem({ databaseId: database!.id, properties: { name } }, person.userId);
    if (projectId !== undefined) {
      const { rows } = await admin.query<{ id: string }>(
        "SELECT id FROM properties WHERE database_id = $1 AND key = 'project'",
        [database!.id],
      );
      await cp.createRelation({ relationPropertyId: rows[0]!.id, callerItemId: item.id, targetItemId: projectId });
    }
    return item.id;
  });
}

const addSubpage = (parentItemId: string, title: string) =>
  withTransaction(pool, (client) =>
    createSubpageWithClient(client, { parent: { itemId: parentItemId }, title }, "user"),
  );

const write = (itemId: string, text: string) =>
  withTransaction(pool, async (client) => {
    const doc = await getOrCreateDoc(client, itemId, "page");
    await mutateDocWithClient(client, doc.id, "user", (live) =>
      insertBlocks(live, null, [{ id: randomUUID(), type: "text", indent: 0, text: [{ insert: text }] }]),
    );
  });

const readBlocks = (itemId: string) =>
  withTransaction(pool, async (client) => {
    const doc = await getOrCreateDoc(client, itemId, "page");
    const loaded = await loadDocWithClient(client, doc.id);
    try {
      return readPageBlocks(loaded);
    } finally {
      loaded.destroy();
    }
  });

const namedPages = async (itemId: string) => (await readBlocks(itemId)).flatMap((block) => block.pageId ?? []);

const isWrittenText = (block: PageBlock) => block.type === "text" && !block.synthetic && block.text.length > 0;

const textsOf = async (itemId: string) =>
  (await readBlocks(itemId)).filter(isWrittenText).map((block) => block.text.map((run) => run.insert).join(""));

const removeTexts = (itemId: string) =>
  withTransaction(pool, async (client) => {
    const doc = await getOrCreateDoc(client, itemId, "page");
    await mutateDocWithClient(client, doc.id, "user", (live) =>
      deleteBlocks(
        live,
        readPageBlocks(live)
          .filter(isWrittenText)
          .flatMap((block) => block.id ?? []),
      ),
    );
  });

/** The only subpage of an item, in the trash or not. */
const subpageOf = async (itemId: string): Promise<string> => {
  const { rows } = await admin.query<{ id: string }>("SELECT id FROM items WHERE properties->>'parentItemId' = $1", [
    itemId,
  ]);
  expect(rows).toHaveLength(1);
  return rows[0]!.id;
};

const pagesDatabaseId = async () =>
  (await withTransaction(pool, (client) => getDatabaseByModuleId(client, "pages")))!.id;

/** One write of the reply, recorded the way the operation tool records it. */
async function recorded(
  operation: GenericOperationName,
  args: unknown,
  work: () => Promise<unknown>,
): Promise<SempRecordedChange[]> {
  const { result, pages, relationSets, brought } = await recordPageEdits(work);
  const items = await withTransaction(pool, (client) =>
    buildRecordedItemChanges(client, operation, args, result, brought),
  );
  return recordedOperationChanges(operation, items, pages, relationSets);
}

/** The message of a finished reply of the person that made `changes` in the scope. */
async function reply(operation: GenericOperationName, changes: SempRecordedChange[], scope: Scope): Promise<string> {
  const setup = { admin, runtime: pool, tenant: person.tenantId };
  const call = { toolCallId: "c-0", name: operation.replace(".", "_"), operation };
  const turn = await playTurn(setup, [
    userMessageEvent(),
    turnStartEvent(1),
    toolUseEvent(call, 5),
    toolResultEvent(call, 9, { details: { error: false, edits: changes } }),
    turnEndEvent(30),
  ]);
  await finishPlayedTurn(setup, turn, "done");
  if (scope.tenantId !== person.tenantId) {
    // Raw SQL: the chat's tool names the project of a change, and no tool runs here.
    await admin.query("UPDATE semp_messages SET changes = $2::jsonb WHERE id = $1", [
      turn.messageId,
      JSON.stringify(changes.map((change) => ({ ...change, spaceId: scope.tenantId }))),
    ]);
  }
  return turn.messageId;
}

/** Undoes the reply twice, as the second call answers as the first. */
async function undo(messageId: string) {
  const call = () => runInTenant(person.tenantId, () => revertSempReply(pool, person.userId, messageId), person.userId);
  const { conflicts } = await call();
  expect((await call()).conflicts).toEqual(conflicts);
  return conflicts;
}

/** The nightly sweep, with every page idle for long enough. */
async function sweepAtNight(tenantId: string): Promise<void> {
  // No production writer back-dates documents.
  await admin.query("UPDATE docs SET last_edited_at = now() - interval '2 hours' WHERE tenant_id = $1", [tenantId]);
  await runAsSystem("test", () => sweepOrphanedPages(pool));
}

async function shareProject(projectId: string): Promise<Scope> {
  const transfer = await startShare(pool, person, projectId);
  await runTransferStrictly(pool, transfer.id);
  await runAsSystem("test", () =>
    withTransaction(pool, (client) => activateMembership(client, transfer.spaceTenantId, member.userId, "editor")),
  );
  return inSpaceOf(transfer.spaceTenantId);
}

describe("undoing a reply that made or restored a subpage", () => {
  beforeAll(async () => {
    admin = getTestPool();
    await resetDatabase(admin);
    pool = await createRuntimeRolePool(admin, "alldots_data");
    // One at a time: concurrent provisioning deadlocks on the catalog locks of the seed.
    person = await newShareOwner(admin, pool);
    member = await newShareOwner(admin, pool);
    cp = createChokePoint(pool);
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    await pool?.end();
    await admin?.end();
  });

  const cases = (["created", "restored"] as const).flatMap((made) =>
    (["personal", "shared"] as const).flatMap((place) =>
      (["untouched", "written in", "with a subpage of its own", "moved with its project"] as const).map(
        (since): [Made, Place, Since] => [made, place, since],
      ),
    ),
  );

  it.each(cases)("a %s subpage in a %s project, %s", async (made, place, since) => {
    const projectId = await newItem(personal(), "projects", `${made} ${place} ${since}`);
    const scope = place === "shared" ? await shareProject(projectId) : personal();
    const other = place === "shared" ? member : person;
    const hostId = await newItem(scope, "tasks", "Roof", projectId);
    let subpageId = "";
    const create = async () => {
      const output = await addSubpage(hostId, "Costs");
      subpageId = output.pages[0]!.pageItemId;
      return output;
    };
    const ownSubpage = async () => {
      await addSubpage(subpageId, "Beams");
    };
    let messageId: string;
    if (made === "created") {
      const args = { parent: { itemId: hostId }, title: "Costs" };
      messageId = await reply(
        "page.createSubpage",
        await scope.as(person, () => recorded("page.createSubpage", args, create)),
        scope,
      );
      if (since === "with a subpage of its own") await scope.as(other, ownSubpage);
    } else {
      const changes = await scope.as(person, async () => {
        await create();
        if (since === "with a subpage of its own") await ownSubpage();
        const databaseId = await pagesDatabaseId();
        await cp.softDeleteItem(databaseId, subpageId);
        return recorded("item.restore", { itemId: subpageId }, () => cp.restoreItem(databaseId, subpageId));
      });
      messageId = await reply("item.restore", changes, scope);
    }
    if (since === "written in") await scope.as(other, () => write(subpageId, "Two hundred for beams"));
    let now = scope;
    if (since === "moved with its project") {
      if (place === "personal") now = await shareProject(projectId);
      else {
        await runTransferStrictly(pool, (await endShare(pool, person, projectId)).id);
        now = personal();
      }
    }

    const conflicts = await undo(messageId);
    // In the person's own tenant nobody else can have written in what came back with a restored subpage.
    const goes =
      since === "untouched" || (since === "with a subpage of its own" && made === "restored" && place === "personal");
    const reason = since === "moved with its project" ? "refused" : "changedSince";
    expect(new Map(conflicts.map((conflict) => [conflict.itemId, conflict.reason]))).toEqual(
      new Map(goes ? [] : [hostId, subpageId].map((itemId) => [itemId, reason])),
    );
    const isLive = async () => (await now.as(person, () => cp.findItemIncludingDeleted(subpageId)))?.deletedAt === null;
    expect(await isLive()).toBe(!goes);
    await sweepAtNight(now.tenantId);
    expect(await isLive()).toBe(!goes);
    await now.as(person, async () => {
      expect(await namedPages(hostId)).toEqual(goes ? [] : [subpageId]);
      if (since === "with a subpage of its own" && !goes) {
        const innerId = await subpageOf(subpageId);
        expect((await cp.findItemIncludingDeleted(innerId))?.deletedAt).toBeNull();
        expect(await namedPages(subpageId)).toEqual([innerId]);
      }
    });
  });

  type Brought = "a restored task" | "a restored page" | "a copied page";
  type Written =
    | "untouched"
    | "written in the page"
    | "written in the page below"
    | "with a line of the reply"
    | "recorded without what came along";

  const broughtCases = (["a restored task", "a restored page", "a copied page"] as const).flatMap((brought) =>
    (["personal", "shared"] as const).flatMap((place) =>
      (
        [
          "untouched",
          "written in the page",
          "written in the page below",
          "with a line of the reply",
          "recorded without what came along",
        ] as const
      ).map((since): [Brought, Place, Written] => [brought, place, since]),
    ),
  );

  it.each(broughtCases)("%s with two pages below in a %s project, %s", async (brought, place, since) => {
    const projectId = await newItem(personal(), "projects", `${brought} ${place} ${since}`);
    const scope = place === "shared" ? await shareProject(projectId) : personal();
    const hostId = await newItem(scope, "tasks", "Roof", projectId);
    const { rootId, changes } = await scope.as(person, async () => {
      const top = brought === "a restored task" ? hostId : (await addSubpage(hostId, "Plan")).pages[0]!.pageItemId;
      const page = (await addSubpage(top, "Costs")).pages[0]!.pageItemId;
      await write(page, "Costs of the beams");
      await addSubpage(page, "Beams");
      if (brought === "a copied page") {
        let copyId = "";
        const copied = await recorded("page.duplicate", { pageItemId: top }, async () => {
          const output = await withTransaction(pool, (client) =>
            duplicatePageWithClient(client, top, { origin: "user", locale: "en" }),
          );
          copyId = output.pageItemId;
          return output;
        });
        return { rootId: copyId, changes: copied };
      }
      const databaseId = (await cp.findItemIncludingDeleted(top))!.databaseId;
      await cp.softDeleteItem(databaseId, top);
      const restored = await recorded("item.restore", { itemId: top }, () => cp.restoreItem(databaseId, top));
      return { rootId: top, changes: restored };
    });
    const pageId = await subpageOf(rootId);
    const belowId = await subpageOf(pageId);
    const all = [...changes];
    if (since === "with a line of the reply") {
      all.push(...(await scope.as(person, () => recorded("page.insert", {}, () => write(pageId, "Beams are extra")))));
    }
    if (since === "recorded without what came along") {
      // What an entry over the size limit loses first.
      for (const { edit } of all) for (const item of edit?.created?.brought ?? []) delete item.state;
    }
    const operation = brought === "a copied page" ? "page.duplicate" : "item.restore";
    const messageId = await reply(operation, mergeRecordedChanges(all), scope);
    const other = place === "shared" ? member : person;
    if (since === "written in the page") await scope.as(other, () => write(pageId, "Two hundred for beams"));
    if (since === "written in the page below") await scope.as(other, () => write(belowId, "Oak"));

    const conflicts = await undo(messageId);
    const untouched = since === "untouched" || since === "with a line of the reply";
    // Nothing tells what others wrote below an item restored in a shared project.
    const goes = untouched && (place === "personal" || brought === "a copied page");
    const reported = brought === "a restored task" ? [rootId, pageId] : [hostId, rootId, pageId];
    expect(new Map(conflicts.map((conflict) => [conflict.itemId, conflict.reason]))).toEqual(
      new Map(goes ? [] : reported.map((itemId) => [itemId, "changedSince"])),
    );
    const live = () =>
      scope.as(person, async () => {
        const items = [];
        for (const itemId of [rootId, pageId, belowId]) items.push(await cp.findItemIncludingDeleted(itemId));
        return items.map((item) => item?.deletedAt === null);
      });
    const expected = [!goes, !goes, !goes];
    expect(await live()).toEqual(expected);
    await sweepAtNight(scope.tenantId);
    expect(await live()).toEqual(expected);
    if (goes) return;
    await scope.as(person, async () => {
      if (brought !== "a restored task") expect(await namedPages(hostId)).toContain(rootId);
      expect(await namedPages(rootId)).toEqual([pageId]);
      expect(await namedPages(pageId)).toEqual([belowId]);
      expect(await textsOf(pageId)).toContain("Costs of the beams");
    });
  });

  it.each(["with a page below it", "without one"])(
    "trashes a copy whose subpage, %s, the reply deleted itself",
    async (inner) => {
      const hostId = await newItem(personal(), "tasks", "Roof");
      const { copyId, pageId, changes } = await personal().as(person, async () => {
        const top = (await addSubpage(hostId, "Plan")).pages[0]!.pageItemId;
        const page = (await addSubpage(top, "Costs")).pages[0]!.pageItemId;
        await write(page, "Two hundred for beams");
        if (inner === "with a page below it") await addSubpage(page, "Beams");
        const copied = await recorded("page.duplicate", { pageItemId: top }, () =>
          withTransaction(pool, (client) => duplicatePageWithClient(client, top, { origin: "user", locale: "en" })),
        );
        const root = copied.find((change) => change.change === "created")!.itemId;
        const copiedPage = await subpageOf(root);
        const databaseId = await pagesDatabaseId();
        const deleted = await recorded("item.delete", { itemId: copiedPage }, () =>
          cp.softDeleteItem(databaseId, copiedPage),
        );
        return { copyId: root, pageId: copiedPage, changes: [...copied, ...deleted] };
      });
      const messageId = await reply("page.duplicate", mergeRecordedChanges(changes), personal());

      expect(await undo(messageId)).toEqual([]);

      await personal().as(person, async () => {
        for (const itemId of [copyId, pageId]) {
          expect((await cp.findItemIncludingDeleted(itemId))?.deletedAt).not.toBeNull();
        }
      });
    },
  );

  it.each(["task", "page"])("brings back a %s the reply deleted, with its subpage", async (kind) => {
    const hostId = await newItem(personal(), "tasks", "Roof");
    const { deletedId, pageId, changes } = await personal().as(person, async () => {
      const top = kind === "task" ? hostId : (await addSubpage(hostId, "Plan")).pages[0]!.pageItemId;
      const page = (await addSubpage(top, "Costs")).pages[0]!.pageItemId;
      const databaseId = (await cp.findItemIncludingDeleted(top))!.databaseId;
      const deleted = await recorded("item.delete", { itemId: top }, () => cp.softDeleteItem(databaseId, top));
      return { deletedId: top, pageId: page, changes: deleted };
    });
    const messageId = await reply("item.delete", changes, personal());

    expect(await undo(messageId)).toEqual([]);
    await sweepAtNight(person.tenantId);

    await personal().as(person, async () => {
      for (const itemId of [deletedId, pageId]) {
        expect((await cp.findItemIncludingDeleted(itemId))?.deletedAt).toBeNull();
      }
      expect(await namedPages(deletedId)).toEqual([pageId]);
      if (kind === "page") expect(await namedPages(hostId)).toEqual([deletedId]);
    });
  });

  it("brings back a page the reply deleted, with two pages below", async () => {
    const hostId = await newItem(personal(), "tasks", "Roof");
    const { chain, changes } = await personal().as(person, async () => {
      const ids = [hostId];
      for (const title of ["Plan", "Costs", "Beams"]) {
        ids.push((await addSubpage(ids.at(-1)!, title)).pages[0]!.pageItemId);
      }
      const databaseId = await pagesDatabaseId();
      const top = ids[1]!;
      return {
        chain: ids,
        changes: await recorded("item.delete", { itemId: top }, () => cp.softDeleteItem(databaseId, top)),
      };
    });
    const messageId = await reply("item.delete", changes, personal());

    expect(await undo(messageId)).toEqual([]);

    await personal().as(person, async () => {
      for (const [index, itemId] of chain.slice(0, -1).entries()) {
        expect(await namedPages(itemId)).toEqual([chain[index + 1]]);
      }
    });
  });

  it("does not take back what the person did between two undos while a restored page has no undo", async () => {
    const hostId = await newItem(personal(), "tasks", "Roof");
    const { topId, pageId, changes } = await personal().as(person, async () => {
      const top = (await addSubpage(hostId, "Plan")).pages[0]!.pageItemId;
      const page = (await addSubpage(top, "Costs")).pages[0]!.pageItemId;
      await write(page, "Two hundred for beams");
      const databaseId = await pagesDatabaseId();
      await cp.softDeleteItem(databaseId, top);
      const restored = await recorded("item.restore", { itemId: top }, () => cp.restoreItem(databaseId, top));
      const removed = await recorded("page.replace", {}, () => removeTexts(page));
      for (const change of restored) if (change.itemId === top && change.edit) change.edit.irreversible = true;
      return { topId: top, pageId: page, changes: [...restored, ...removed] };
    });
    const messageId = await reply("item.restore", mergeRecordedChanges(changes), personal());
    const texts = () => personal().as(person, () => textsOf(pageId));

    const first = await undo(messageId);
    expect(first).toContainEqual({ itemId: topId, reason: "notRevertible" });
    expect(await texts()).toEqual(["Two hundred for beams"]);
    await personal().as(person, () => removeTexts(pageId));
    expect(await undo(messageId)).toEqual(first);
    expect(await texts()).toEqual([]);
  });

  it("trashes a copy in whose subpage the reply replaced a line", async () => {
    const hostId = await newItem(personal(), "tasks", "Roof");
    const { pageId, changes } = await personal().as(person, async () => {
      const top = (await addSubpage(hostId, "Plan")).pages[0]!.pageItemId;
      const page = (await addSubpage(top, "Costs")).pages[0]!.pageItemId;
      await write(page, "Two hundred for beams");
      const copied = await recorded("page.duplicate", { pageItemId: top }, () =>
        withTransaction(pool, (client) => duplicatePageWithClient(client, top, { origin: "user", locale: "en" })),
      );
      const copiedPage = await subpageOf(copied.find((change) => change.change === "created")!.itemId);
      const replaced = await recorded("page.replace", {}, async () => {
        await removeTexts(copiedPage);
        await write(copiedPage, "Three hundred for beams");
      });
      return { pageId: copiedPage, changes: [...copied, ...replaced] };
    });
    const messageId = await reply("page.duplicate", mergeRecordedChanges(changes), personal());

    expect(await undo(messageId)).toEqual([]);

    await personal().as(person, async () => {
      expect((await cp.findItemIncludingDeleted(pageId))?.deletedAt).not.toBeNull();
      expect(await textsOf(pageId)).toEqual(["Two hundred for beams"]);
    });
  });

  it("trashes a subpage the reply made in a task that it deleted afterwards", async () => {
    const hostId = await newItem(personal(), "tasks", "Roof");
    const { pageId, changes } = await personal().as(person, async () => {
      const written = await recorded("page.insert", {}, () => write(hostId, "Beams are extra"));
      const made = await recorded("page.createSubpage", {}, () => addSubpage(hostId, "Costs"));
      const { databaseId } = (await cp.findItemIncludingDeleted(hostId))!;
      const deleted = await recorded("item.delete", { itemId: hostId }, () => cp.softDeleteItem(databaseId, hostId));
      return {
        pageId: made.find((change) => change.change === "created")!.itemId,
        changes: [...written, ...made, ...deleted],
      };
    });
    const messageId = await reply("item.delete", mergeRecordedChanges(changes), personal());

    expect(await undo(messageId)).toEqual([]);

    await personal().as(person, async () => {
      expect((await cp.findItemIncludingDeleted(hostId))?.deletedAt).toBeNull();
      expect((await cp.findItemIncludingDeleted(pageId))?.deletedAt).not.toBeNull();
      expect(await namedPages(hostId)).toEqual([]);
      expect(await textsOf(hostId)).toEqual([]);
    });
  });

  it("clears the conflict of what came along when a later call takes the item it came with to the trash", async () => {
    const hostId = await newItem(personal(), "tasks", "Roof");
    const { topId, pageId, changes } = await personal().as(person, async () => {
      const top = (await addSubpage(hostId, "Plan")).pages[0]!.pageItemId;
      const page = (await addSubpage(top, "Costs")).pages[0]!.pageItemId;
      await addSubpage(page, "Beams");
      const databaseId = await pagesDatabaseId();
      await cp.softDeleteItem(databaseId, top);
      const restored = await recorded("item.restore", { itemId: top }, () => cp.restoreItem(databaseId, top));
      const written = await recorded("page.insert", {}, () => write(page, "Beams are extra"));
      return { topId: top, pageId: page, changes: [...restored, ...written] };
    });
    const messageId = await reply("item.restore", mergeRecordedChanges(changes), personal());
    const revert = () =>
      runInTenant(person.tenantId, () => revertSempReply(pool, person.userId, messageId), person.userId);
    const conflictOfPage = async () => {
      const { rows } = await admin.query<{ conflict: string | null }>(
        `SELECT change->>'revertConflict' AS conflict FROM semp_messages, jsonb_array_elements(changes) AS change
          WHERE id = $1 AND change->>'itemId' = $2 AND change ? 'revertedAt'`,
        [messageId, pageId],
      );
      return rows.map((row) => row.conflict);
    };

    await admin.query(`CREATE FUNCTION refuse_trash() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'trash refused'; END $$`);
    try {
      // DDL takes no parameters; `topId` is a UUID the server generated.
      await admin.query(`CREATE TRIGGER refuse_trash BEFORE UPDATE OF deleted_at ON items FOR EACH ROW
        WHEN (NEW.deleted_at IS NOT NULL AND NEW.id = '${topId}') EXECUTE FUNCTION refuse_trash()`);
      await expect(revert()).rejects.toThrow("trash refused");
    } finally {
      await admin.query("DROP FUNCTION refuse_trash CASCADE");
    }
    expect(await conflictOfPage()).toEqual(["changedSince"]);

    expect((await revert()).conflicts).toEqual([]);
    expect(await conflictOfPage()).toEqual([null]);
    await personal().as(person, async () => {
      for (const itemId of [topId, pageId]) {
        expect((await cp.findItemIncludingDeleted(itemId))?.deletedAt).not.toBeNull();
      }
    });
  });
});
