import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { GENERIC_OPERATION_NAMES, type GenericOperationName } from "@alldots/shared";
import { createItemWithClient, ensureJournalPeriodDoc } from "@alldots/data";
import {
  Caller,
  GET,
  POST,
  Request,
  SEEDED_MEDICATION_OPTION,
  SeededSubpage,
  TenantFixture,
  a,
  b,
  expectExcludesA,
  expectForeignLikeRandom,
  expectNoneOf,
  expectText,
  firstBlockIdOfPage,
  freshSearchWord,
  healthTagsPropertyId,
  inTenantTransaction,
  leavesAUnchanged,
  mcpRunCredential,
  moduleDatabase,
  readString,
  seedSearchTask,
  seedSubpage,
  send,
  sendOk,
  storedOptions,
} from "./tenantIsolationHarness.js";

/**
 * Seeded before the MCP cases: every MCP case runs inside `leavesAUnchanged`, so A's page cannot be
 * created inside one.
 */
let mcpPages: { foreign: SeededSubpage; own: SeededSubpage };

// ---------------------------------------------------------------------------------------------
// MCP cases, one per generic operation
// ---------------------------------------------------------------------------------------------

interface McpProbe {
  foreignLikeRandom(
    foreign: readonly string[],
    args: (values: readonly string[]) => Record<string, unknown>,
  ): Promise<void>;
  /** Also excludes `moreIdsOfA` (rows the case seeded for A) and requires every one of `ownIds`. */
  excludesA(args: Record<string, unknown>, ownIds: readonly string[], moreIdsOfA?: readonly string[]): Promise<void>;
  /**
   * Answers 200 without any id of A, whether the call ran or was held for approval (as a run
   * credential is for an operation that needs it). Returns the text so the case can tell the two
   * apart; an error in it is not a failure here.
   */
  touchesNoneOfA(args: Record<string, unknown>, moreIdsOfA: readonly string[]): Promise<string>;
}

type McpCase = (probe: McpProbe) => Promise<void>;

/** One day per caller. */
let mergedJournalDays = 0;

export const MCP_CASES = {
  "database.list": (p) => p.excludesA({ limit: 200 }, [b.databaseId, b.targetDatabaseId]),
  "database.get": (p) => p.foreignLikeRandom([a.databaseId], ([databaseId]) => ({ databaseId })),
  "database.create": (p) =>
    p.foreignLikeRandom([a.itemId], ([parentItemId]) => ({ name: "Child of a foreign item", parentItemId })),
  "database.patch": (p) =>
    p.foreignLikeRandom([a.databaseId], ([databaseId]) => ({ databaseId, patch: { name: "Renamed by B" } })),
  "database.archive": (p) => p.foreignLikeRandom([a.databaseId], ([databaseId]) => ({ databaseId })),
  "database.restore": (p) => p.foreignLikeRandom([a.archivedDatabaseId], ([databaseId]) => ({ databaseId })),
  "property.list": async (p) => {
    await p.foreignLikeRandom([a.databaseId], ([databaseId]) => ({ databaseId }));
    await p.excludesA({ databaseId: b.databaseId }, [b.propertyId, b.relationPropertyId]);
  },
  "property.get": (p) => p.foreignLikeRandom([a.propertyId], ([propertyId]) => ({ propertyId })),
  "property.getByKey": (p) =>
    p.foreignLikeRandom([a.databaseId], ([databaseId]) => ({ databaseId, key: a.propertyKey })),
  "property.create": async (p) => {
    await p.foreignLikeRandom([a.databaseId], ([databaseId]) => ({
      databaseId,
      key: "probe",
      name: "Probe",
      type: "text",
    }));
    await p.foreignLikeRandom([a.targetDatabaseId], ([targetDatabaseId]) => ({
      databaseId: b.databaseId,
      key: "probeRelation",
      name: "Probe relation",
      type: "relation",
      targetDatabaseId,
      cardinality: "many_to_many",
      locked: false,
    }));
  },
  "property.patch": (p) =>
    p.foreignLikeRandom([a.propertyId], ([propertyId]) => ({ propertyId, patch: { name: "Renamed by B" } })),
  "property.delete": (p) => p.foreignLikeRandom([a.propertyId], ([propertyId]) => ({ propertyId })),
  // REST-only: MCP answers each as an unknown tool.
  "property.option.add": async (p) => {
    const aTags = await healthTagsPropertyId(a);
    await p.foreignLikeRandom([aTags], ([propertyId]) => ({ propertyId, label: "Isolation MCP probe" }));
    expect((await storedOptions(a, aTags)).map((option) => option.label)).not.toContain("Isolation MCP probe");
  },
  "property.option.update": async (p) => {
    const aTags = await healthTagsPropertyId(a);
    await p.foreignLikeRandom([aTags], ([propertyId]) => ({
      propertyId,
      key: "medication",
      label: "Isolation MCP rename",
    }));
    expect(await storedOptions(a, aTags)).toContainEqual(SEEDED_MEDICATION_OPTION);
  },
  "property.option.remove": async (p) => {
    const aTags = await healthTagsPropertyId(a);
    await p.foreignLikeRandom([aTags], ([propertyId]) => ({ propertyId, key: "medication" }));
    expect(await storedOptions(a, aTags)).toContainEqual(SEEDED_MEDICATION_OPTION);
  },
  // Curated views only, as for `GET /api/views`.
  "view.list": (p) => p.excludesA({ limit: 200 }, [b.curatedViewId]),
  "view.get": (p) => p.foreignLikeRandom([a.viewId], ([viewId]) => ({ viewId })),
  "view.create": (p) =>
    p.foreignLikeRandom([a.databaseId], ([databaseId]) => ({ databaseId, type: "table", name: "Probe" })),
  "view.patch": (p) => p.foreignLikeRandom([a.viewId], ([viewId]) => ({ viewId, patch: { name: "Renamed by B" } })),
  "view.delete": (p) => p.foreignLikeRandom([a.viewId], ([viewId]) => ({ viewId })),
  "view.query": async (p) => {
    await p.foreignLikeRandom([a.viewId], ([viewId]) => ({ viewId }));
    await p.foreignLikeRandom([a.curatedViewId], ([viewId]) => ({ viewId }));
    await p.excludesA({ viewId: b.viewId }, [b.itemId]);
    await p.excludesA({ viewId: b.curatedViewId }, [b.itemId]);
  },
  "viewItem.add": async (p) => {
    await p.foreignLikeRandom([a.curatedViewId, a.itemId], ([viewId, itemId]) => ({ viewId, itemId }));
    await p.foreignLikeRandom([a.itemId], ([itemId]) => ({ viewId: b.curatedViewId, itemId }));
  },
  "viewItem.remove": async (p) => {
    await p.foreignLikeRandom([a.curatedViewId, a.itemId], ([viewId, itemId]) => ({ viewId, itemId }));
    await p.foreignLikeRandom([a.itemId], ([itemId]) => ({ viewId: b.curatedViewId, itemId }));
  },
  "viewItem.reorder": async (p) => {
    await p.foreignLikeRandom([a.curatedViewId, a.itemId], ([viewId, itemId]) => ({ viewId, itemId, position: 0 }));
    await p.foreignLikeRandom([a.itemId], ([itemId]) => ({ viewId: b.curatedViewId, itemId, position: 0 }));
  },
  "item.get": (p) => p.foreignLikeRandom([a.itemId], ([itemId]) => ({ itemId })),
  "item.create": (p) => p.foreignLikeRandom([a.databaseId], ([databaseId]) => ({ databaseId, properties: {} })),
  "item.patch": (p) =>
    p.foreignLikeRandom([a.itemId], ([itemId]) => ({
      itemId,
      properties: { [a.propertyKey]: "written by B" },
      ifVersion: a.itemVersion,
    })),
  "item.delete": (p) => p.foreignLikeRandom([a.itemId], ([itemId]) => ({ itemId })),
  "item.restore": (p) => p.foreignLikeRandom([a.trashedItemId], ([itemId]) => ({ itemId })),
  "database.query": async (p) => {
    await p.foreignLikeRandom([a.databaseId], ([databaseId]) => ({ databaseId }));
    await p.excludesA({ databaseId: b.databaseId }, [b.itemId]);
    await p.excludesA({ databaseId: b.databaseId, inTrash: true }, [b.trashedItemId]);
  },
  "relation.put": async (p) => {
    await p.foreignLikeRandom(
      [a.relationPropertyId, a.itemId, a.targetItemId],
      ([relationPropertyId, callerItemId, targetItemId]) => ({ relationPropertyId, callerItemId, targetItemId }),
    );
    await p.foreignLikeRandom([a.targetItemId], ([targetItemId]) => ({
      relationPropertyId: b.relationPropertyId,
      callerItemId: b.itemId,
      targetItemId,
    }));
  },
  "relation.set": async (p) => {
    const key = `single${randomUUID().replaceAll("-", "")}`;
    const propertyId = readString(
      await sendOk(
        b.member,
        POST(`/api/databases/${b.databaseId}/properties`, {
          key,
          name: "Single link",
          type: "relation",
          targetDatabaseId: b.targetDatabaseId,
          cardinality: "one_to_one",
          locked: false,
        }),
      ),
      "id",
    );
    await p.excludesA({ relationPropertyId: propertyId, callerItemId: b.itemId, targetItemId: b.targetItemId }, [
      b.itemId,
      b.targetItemId,
    ]);
    const before = await sendOk(b.member, GET(`/api/items/${b.itemId}/relations?propertyKey=${key}`));
    await p.foreignLikeRandom([a.targetItemId], ([targetItemId]) => ({
      relationPropertyId: propertyId,
      callerItemId: b.itemId,
      targetItemId,
    }));
    expect(await sendOk(b.member, GET(`/api/items/${b.itemId}/relations?propertyKey=${key}`))).toBe(before);
    await p.foreignLikeRandom([a.relationPropertyId, a.itemId], ([relationPropertyId, callerItemId]) => ({
      relationPropertyId,
      callerItemId,
      targetItemId: b.targetItemId,
    }));
  },
  "relation.delete": async (p) => {
    await p.foreignLikeRandom(
      [a.relationPropertyId, a.itemId, a.targetItemId],
      ([relationPropertyId, callerItemId, targetItemId]) => ({ relationPropertyId, callerItemId, targetItemId }),
    );
    await p.foreignLikeRandom([a.targetItemId], ([targetItemId]) => ({
      relationPropertyId: b.relationPropertyId,
      callerItemId: b.itemId,
      targetItemId,
    }));
  },
  "relation.list": async (p) => {
    await p.foreignLikeRandom([a.itemId], ([itemId]) => ({ itemId }));
  },
  "relation.related": async (p) => {
    // `a.targetItemId` has a collection of its own (the database holding the edge to it), which
    // must not be seen.
    await p.foreignLikeRandom([a.itemId], ([itemId]) => ({ itemId }));
    await p.foreignLikeRandom([a.targetItemId], ([itemId]) => ({ itemId }));
    await p.excludesA({ itemId: b.targetItemId }, [b.databaseId]);
  },
  "item.count": async (p) => {
    await p.foreignLikeRandom([a.databaseId], ([databaseId]) => ({ items: [{ databaseId }] }));
    await p.foreignLikeRandom([a.databaseId], ([databaseId]) => ({
      items: [{ databaseId: b.databaseId }, { databaseId, groupBy: a.relationPropertyKey }],
    }));
    await p.excludesA({ items: [{ databaseId: b.databaseId, groupBy: b.relationPropertyKey }] }, [
      b.databaseId,
      b.targetItemId,
    ]);
  },
  "database.facets": async (p) => {
    await p.foreignLikeRandom([a.databaseId], ([databaseId]) => ({ databaseId, facets: [a.propertyKey] }));
    await p.foreignLikeRandom([a.databaseId], ([databaseId]) => ({
      databaseId,
      facets: [a.relationPropertyKey, { path: [a.relationPropertyKey, a.propertyKey] }],
    }));
    await p.excludesA({ databaseId: b.databaseId, facets: [b.relationPropertyKey] }, [b.targetItemId]);
  },
  search: async (p) => {
    const word = freshSearchWord();
    const foreignTaskId = await seedSearchTask(a, `${word} of A`);
    const ownTaskId = await seedSearchTask(b, `${word} of B`);
    await p.excludesA({ q: word, scope: ["task"] }, [ownTaskId], [foreignTaskId]);
  },
  "link.unlink": (p) => p.foreignLikeRandom([a.itemId], ([itemId]) => ({ itemId, propertyKey: a.propertyKey })),
  "link.relink": (p) => p.foreignLikeRandom([a.itemId], ([itemId]) => ({ itemId, propertyKey: a.propertyKey })),
  "page.ensure": async (p) => {
    await p.foreignLikeRandom([a.itemId], ([itemId]) => ({ itemId }));
    await p.excludesA({ itemId: b.itemId }, []);
  },
  "page.createSubpage": async (p) => {
    await p.foreignLikeRandom([a.itemId], ([itemId]) => ({ parent: { itemId }, title: "Foreign subpage" }));
    await p.excludesA({ parent: { itemId: b.itemId }, title: "Own subpage" }, []);
  },
  "page.duplicate": async (p) => {
    // So does A's host item, which is not a page at all.
    await p.foreignLikeRandom([mcpPages.foreign.pageItemId], ([pageItemId]) => ({ pageItemId }));
    await p.foreignLikeRandom([a.itemId], ([pageItemId]) => ({ pageItemId }));
    await p.excludesA({ pageItemId: mcpPages.own.pageItemId }, []);
  },
  "page.rename": async (p) => {
    // So does A's host item, which is not a page at all.
    await p.foreignLikeRandom([mcpPages.foreign.pageItemId], ([pageItemId]) => ({
      pageItemId,
      title: "Foreign title",
    }));
    await p.foreignLikeRandom([a.itemId], ([pageItemId]) => ({ pageItemId, title: "Foreign title" }));
    await p.excludesA({ pageItemId: mcpPages.own.pageItemId, title: "Own title" }, [mcpPages.own.pageItemId]);
  },
  "page.convertToBlock": async (p) => {
    // Seeded per caller, because the caller that converts it leaves the page block gone.
    const foreignBlockId = await firstBlockIdOfPage(a.member, mcpPages.foreign.hostItemId);
    const own = await seedSubpage(b);
    const ownBlockId = await firstBlockIdOfPage(b.member, own.hostItemId);
    await p.foreignLikeRandom([mcpPages.foreign.hostItemId], ([parentItemId]) => ({
      parentItemId,
      blockId: foreignBlockId,
      type: "text",
      confirmedPageCount: 1,
    }));
    await p.foreignLikeRandom([foreignBlockId], ([blockId]) => ({
      parentItemId: own.hostItemId,
      blockId,
      type: "text",
      confirmedPageCount: 1,
    }));
    const answer = await p.touchesNoneOfA(
      { parentItemId: own.hostItemId, blockId: ownBlockId, type: "text", confirmedPageCount: 1 },
      [mcpPages.foreign.hostItemId, mcpPages.foreign.pageItemId, foreignBlockId],
    );
    // A session converts B's block; a run credential is held for approval or refused, and the page
    // stays.
    if (!answer.includes('"error"')) expect(answer).toContain("trashedPageCount");
  },
  "page.insert": async (p) => {
    await p.foreignLikeRandom([a.itemId], ([itemId]) => ({ itemId, placement: "end", markdown: "Foreign insert" }));
    await p.excludesA({ itemId: b.itemId, placement: "end", markdown: "Own insert" }, []);
  },
  "page.ensureJournalPeriod": async (p) => {
    // The call names no id and resolves the period in B's own Journal.
    const ensureDay = (tenant: TenantFixture) =>
      inTenantTransaction(tenant.tenantId, (client) => ensureJournalPeriodDoc(client, "day", "2026-10-16"));
    const ownA = await ensureDay(a);
    const ownB = await ensureDay(b);
    await p.excludesA({ type: "day", date: "2026-10-16" }, [ownB.itemId, ownB.docId], [ownA.itemId, ownA.docId]);
  },
  "page.mergeJournalDuplicates": async (p) => {
    // Both tenants hold two live entries of that day; each call gets its own day, because a merge
    // leaves its period without a duplicate.
    const period = `2026-12-${String(10 + ++mergedJournalDays)}`;
    const seedEntries = (tenant: TenantFixture) =>
      inTenantTransaction(tenant.tenantId, async (client) => {
        const journal = await moduleDatabase(client, "journal");
        const entries: string[] = [];
        for (let n = 0; n < 2; n += 1) {
          // Lazy creation never produces two live entries of one period, so the fixture creates
          // them directly.
          const entry = await createItemWithClient(
            client,
            { databaseId: journal.id, properties: { name: `\u{1F4D3} ${period}`, type: "day", period } },
            { allowedSystemKeys: ["name", "type", "period"] },
          );
          entries.push(entry.id);
        }
        return entries;
      });
    const liveOf = (tenant: TenantFixture, ids: readonly string[]) =>
      inTenantTransaction(tenant.tenantId, async (client) => {
        const { rows } = await client.query<{ id: string }>(
          "SELECT id FROM items WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL ORDER BY id",
          [ids],
        );
        return rows.map((row) => row.id);
      });
    const ownA = await seedEntries(a);
    const ownB = await seedEntries(b);

    const answer = await p.touchesNoneOfA({ type: "day", period }, ownA);

    expect(await liveOf(a, ownA)).toEqual([...ownA].sort());
    const liveB = await liveOf(b, ownB);
    if (answer.includes('"error"')) {
      // A run credential is held for approval; nothing is merged until the user decides.
      expect(liveB).toEqual([...ownB].sort());
    } else {
      // A session merges B's pair; one of the two is in B's Trash.
      for (const id of ownB) expect(answer).toContain(id);
      expect(liveB).toHaveLength(1);
    }
  },
  // The probe's version token never matches, and nothing is written.
  "page.replace": async (p) => {
    await p.foreignLikeRandom([a.itemId], ([itemId]) => ({
      itemId,
      markdown: "Foreign replace",
      expectedEtag: "A".repeat(43),
    }));
  },
  "page.changes": async (p) => {
    // After every fixture page document exists and not in the future.
    const since = new Date().toISOString();
    await p.foreignLikeRandom([a.itemId], ([itemId]) => ({ itemId, since }));
    await p.excludesA({ itemId: b.itemId, since }, []);
  },
  "page.get": async (p) => {
    await p.foreignLikeRandom([a.itemId], ([itemId]) => ({ itemId, format: "summary" }));
    await p.excludesA({ itemId: b.itemId, format: "summary" }, []);
    await p.foreignLikeRandom([a.itemId], ([itemId]) => ({ itemId, format: "markdown" }));
    await p.excludesA({ itemId: b.itemId, format: "markdown" }, []);
  },
  "page.restoreVersion": async (p) => {
    await p.foreignLikeRandom([a.itemId], ([itemId]) => ({
      itemId,
      at: new Date(Date.now() - 60 * 1000).toISOString(),
    }));
  },
} satisfies Record<GenericOperationName, McpCase>;

export function mcpCall(name: GenericOperationName, args: Record<string, unknown>): Request {
  return POST("/mcp", {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: `alldots.${name}`, arguments: args },
  });
}

function mcpProbe(caller: Caller, operation: GenericOperationName): McpProbe {
  return {
    async foreignLikeRandom(foreign, args) {
      const answer = await expectForeignLikeRandom(caller, foreign, (values) => mcpCall(operation, args(values)));
      expect(answer.status).toBe(200);
    },
    async touchesNoneOfA(args, moreIdsOfA) {
      const request = mcpCall(operation, args);
      const answer = await send(caller, request);
      expect(answer.status).toBe(200);
      expectNoneOf(answer.text, [...a.ids, ...moreIdsOfA], `${request.method} ${request.path}`);
      return answer.text;
    },
    async excludesA(args, ownIds, moreIdsOfA) {
      const answer = await expectExcludesA(caller, mcpCall(operation, args), ownIds, moreIdsOfA);
      expect(answer.status).toBe(200);
      // A list or query that errors would contain no ids trivially.
      expect(answer.text).not.toContain('"error"');
    },
  };
}

/** The MCP generic operations, each through a session bearer and through a run credential, on A's rows as B. */
export function registerMcpOperationCases(): void {
  describe("MCP generic operations", () => {
    beforeAll(async () => {
      mcpPages = { foreign: await seedSubpage(a), own: await seedSubpage(b) };
    });

    it("serves B's own rows to both callers, so a foreign answer is a real refusal", async () => {
      for (const caller of [b.member, mcpRunCredential]) {
        const own = await send(caller, mcpCall("item.get", { itemId: b.itemId }));
        expect(own.status).toBe(200);
        expectText(own.text, [b.itemId], ['"error"']);
      }
    });

    for (const operation of GENERIC_OPERATION_NAMES) {
      for (const via of ["session bearer", "mcp run credential"] as const) {
        it(`${operation} via ${via}`, async () => {
          const caller = via === "session bearer" ? b.member : mcpRunCredential;
          await leavesAUnchanged(() => MCP_CASES[operation](mcpProbe(caller, operation)));
        });
      }
    }
  });
}
