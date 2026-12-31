/**
 * The items the person can name with `@` in a chat message: a title match over tasks, events, projects, pages (those of
 * projects included), contacts, companies and files, the recently changed ones for a blank query. A person's query, so
 * it applies no agent's grants.
 */
import type { Pool, PoolClient } from "pg";
import type { MentionResult } from "@alldots/shared";
import { listAppModuleHiddenItemIds } from "../appModules/appModuleHiddenItems.js";
import { appModuleSatelliteHiddenSql } from "../appModules/closedAppModuleDatabases.js";
import { withTransaction } from "../db/pool.js";
import { PAGES_MODULE_ID } from "../seed/pagesModuleKey.js";
import {
  COMPANIES_MODULE_ID,
  EVENTS_MODULE_ID,
  FILES_MODULE_ID,
  PEOPLE_MODULE_ID,
  PROJECTS_MODULE_ID,
  TASKS_MODULE_ID,
} from "../seed/tenDatabaseKeys.js";
import { buildSubtitleParts } from "./searchSubtitleParts.js";

const MENTION_MODULE_IDS = [
  TASKS_MODULE_ID,
  EVENTS_MODULE_ID,
  PROJECTS_MODULE_ID,
  PAGES_MODULE_ID,
  PEOPLE_MODULE_ID,
  COMPANIES_MODULE_ID,
  FILES_MODULE_ID,
];

/** A page nested deeper than this names no project. */
const MAX_PAGE_DEPTH = 10;

interface MentionDbRow {
  id: string;
  database_id: string;
  module_id: string;
  database_key: string;
  title: string;
  properties: Record<string, unknown>;
}

interface PageRootDbRow {
  page_id: string;
  title: string | null;
}

/** The title of the project that holds each page, for the pages a project holds. */
async function projectsOfPages(client: PoolClient, pageIds: readonly string[]): Promise<Map<string, string>> {
  if (pageIds.length === 0) return new Map();
  const { rows } = await client.query<PageRootDbRow>(
    `WITH RECURSIVE chain (page_id, item_id, depth) AS (
       SELECT id, id, 0 FROM items WHERE id = ANY($1::uuid[])
       UNION ALL
       SELECT chain.page_id, parent.id, chain.depth + 1
         FROM chain
         JOIN items child ON child.id = chain.item_id
         JOIN items parent ON parent.id::text = child.properties ->> 'parentItemId' AND parent.deleted_at IS NULL
        WHERE chain.depth < $3
     )
     SELECT chain.page_id, host.properties ->> (
              SELECT p.key FROM properties p WHERE p.database_id = host.database_id AND p.type = 'title'
               ORDER BY p.id LIMIT 1) AS title
       FROM chain
       JOIN items host ON host.id = chain.item_id
       JOIN databases d ON d.id = host.database_id AND d.owner_module_id = $2`,
    [pageIds, PROJECTS_MODULE_ID, MAX_PAGE_DEPTH],
  );
  return new Map(rows.flatMap((row) => (row.title ? [[row.page_id, row.title] as const] : [])));
}

function likePattern(q: string): string {
  return q.replace(/[\\%_]/g, "\\$&");
}

export async function searchMentions(pool: Pool, input: { q: string; limit: number }): Promise<MentionResult[]> {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query<MentionDbRow>(
      `WITH searchable AS (
         SELECT d.id, d.owner_module_id, COALESCE(d.key, d.owner_module_id) AS database_key,
                (SELECT p.key FROM properties p WHERE p.database_id = d.id AND p.type = 'title' ORDER BY p.id LIMIT 1)
                  AS title_key
           FROM databases d
          WHERE d.owner_module_id = ANY($1::text[]) AND d.archived_at IS NULL
       )
       SELECT i.id, i.database_id, s.owner_module_id AS module_id, s.database_key,
              i.properties ->> s.title_key AS title, i.properties
         FROM items i
         JOIN searchable s ON s.id = i.database_id
        WHERE i.deleted_at IS NULL
          AND i.properties ->> s.title_key <> ''
          AND i.properties ->> 'systemActive' IS DISTINCT FROM 'true'
          AND public.unaccent(i.properties ->> s.title_key) ILIKE '%' || public.unaccent($2) || '%'
          AND NOT ${appModuleSatelliteHiddenSql({ itemId: "i.id", databaseId: "i.database_id" })}
        ORDER BY public.unaccent(i.properties ->> s.title_key) ILIKE public.unaccent($2) || '%' DESC,
                 i.updated_at DESC, i.id
        LIMIT $3`,
      [MENTION_MODULE_IDS, likePattern(input.q), input.limit],
    );
    const databases = await client.query<{ id: string }>("SELECT id FROM databases WHERE archived_at IS NULL");
    const subtitles = await buildSubtitleParts(
      client,
      rows.map((row) => ({
        id: row.id,
        databaseId: row.database_id,
        moduleId: row.module_id,
        properties: row.properties,
      })),
      databases.rows.map((row) => row.id),
      new Set(),
    );
    const pageProjects = await projectsOfPages(
      client,
      rows.filter((row) => row.module_id === PAGES_MODULE_ID).map((row) => row.id),
    );
    // A visible item can be linked to the system project of a switched-off app module, whose name is not told.
    const hiddenProjects = await listAppModuleHiddenItemIds(
      client,
      [...subtitles.values()].flatMap((parts) =>
        parts.flatMap((part) => (part.kind === "project" && part.itemId !== undefined ? [part.itemId] : [])),
      ),
      { lock: "" },
    );
    return rows.map((row) => ({
      itemId: row.id,
      databaseId: row.database_id,
      databaseKey: row.database_key,
      title: row.title,
      projectTitle:
        pageProjects.get(row.id) ??
        subtitles
          .get(row.id)
          ?.find((part) => part.kind === "project" && !(part.itemId !== undefined && hiddenProjects.has(part.itemId)))
          ?.value ??
        null,
    }));
  });
}
