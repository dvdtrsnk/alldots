// The page and upload listeners' side of a late request: they read their own bodies, so they follow a moved item here.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import { z } from "zod";
import {
  inPlace,
  personalPlace,
  isEndedProjectSpace,
  itemsHeldIn,
  listPlaces,
  locateMovedItems,
  readRequestTranslation,
  resolveSpaceIdentity,
  translateText,
} from "@alldots/data";
import { authenticateRequest } from "../authHandler.js";
import { ItemMovedError, SPACE_HEADER, isRefusal, userOf } from "./movedItems.js";
import { authenticateSpaceSession } from "./requestScope.js";

const uuid = z.uuid();
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function uuidsIn(value: unknown): string[] {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "");
  return (text.match(UUID) ?? []).map((id) => id.toLowerCase());
}

/**
 * Runs a request that names no item, refused with `error` for the space of a project that has come back to the user,
 * in their personal tenant. `translate` says an id the space had as that tenant has it.
 */
export async function runFromEndedSpace(
  pool: Pool,
  page: Omit<PageRequest, "itemId">,
  error: unknown,
  run: (
    session: Awaited<ReturnType<typeof authenticateSpaceSession>>,
    translate: (id: string) => Promise<string>,
  ) => Promise<void>,
): Promise<void> {
  const { spaceId } = page;
  if (!isRefusal(error) || spaceId === undefined) throw error;
  const session = await authenticateSpaceSession(pool, page.req);
  const user = userOf(session);
  if (!(await isEndedProjectSpace(pool, user.userId, spaceId))) throw error;
  page.res.setHeader(SPACE_HEADER, "personal");
  const translate = async (id: string) => {
    const { ids } = await readRequestTranslation(pool, user, { endedSpaceId: spaceId }, personalPlace(user));
    return ids.get(id.toLowerCase()) ?? id;
  };
  await inPlace(user, personalPlace(user), () => run(session, translate));
}

/** A request for the page of one item, by a session user. */
export interface PageRequest {
  req: IncomingMessage;
  res: ServerResponse;
  spaceId: string | undefined;
  itemId: string;
}

/** Where the page's item lives when the tenant the request names does not have it. */
async function movedPage(pool: Pool, page: PageRequest) {
  // A malformed id was refused as such and names nothing to look for.
  if (!uuid.safeParse(page.itemId).success) return null;
  const itemId = page.itemId.toLowerCase();
  // In the space form a run credential is no session and stays the unknown-space 404.
  const session = await (page.spaceId === undefined
    ? authenticateRequest(pool, page.req)
    : authenticateSpaceSession(pool, page.req));
  const user = userOf(session);
  const places = await listPlaces(pool, user);
  const requested = places.find((place) => place.tenantId === (page.spaceId ?? session.tenantId));
  if (requested) {
    const target = (await locateMovedItems(pool, user, requested.tenantId, [itemId])).get(itemId);
    return { session, user, requested, source: { place: requested }, target };
  }
  if (page.spaceId === undefined || !(await isEndedProjectSpace(pool, user.userId, page.spaceId))) return null;
  const personal = personalPlace(user);
  const onward = (await locateMovedItems(pool, user, personal.tenantId, [itemId])).get(itemId);
  const home = onward ?? ((await itemsHeldIn(pool, user, personal, [itemId])).size > 0 ? personal : undefined);
  return { session, user, requested: undefined, source: { endedSpaceId: page.spaceId }, target: home };
}

/** Throws where the item of a page that could not be read has gone, or `error` when nothing explains it. */
export async function refuseMovedPage(pool: Pool, page: PageRequest, error: unknown): Promise<never> {
  if (!isRefusal(error)) throw error;
  const moved = await movedPage(pool, page);
  if (moved?.target) throw new ItemMovedError(page.itemId, moved.target);
  throw error;
}

/**
 * Runs a refused page write again where its item is, or, when the item is where the request says, with the links of
 * `markdown` to people, companies and files turned into the copies that tenant has.
 */
export async function writeMovedPage<T>(
  pool: Pool,
  page: PageRequest,
  error: unknown,
  /** Reads the request's text, only once something of the user's explains the refusal. */
  readMarkdown: () => Promise<string>,
  /** `work` runs as `userId` in the tenant the page is in. */
  write: (userId: string, work: <R>(run: () => Promise<R>) => Promise<R>, markdown: string) => Promise<T>,
): Promise<T> {
  if (!isRefusal(error)) throw error;
  const moved = await movedPage(pool, page);
  if (!moved) throw error;
  const { session, user, requested, source, target } = moved;
  const subjectPlace = target ?? requested;
  if (!subjectPlace) throw error;
  const markdown = await readMarkdown();

  let translated = markdown;
  if (!target) {
    const named = await locateMovedItems(pool, user, subjectPlace.tenantId, uuidsIn(markdown));
    for (const place of new Set(named.values())) {
      const { ids } = await readRequestTranslation(pool, user, { place }, subjectPlace);
      translated = translateText(translated, ids);
    }
    if (translated === markdown) throw error;
  }
  page.res.setHeader(SPACE_HEADER, subjectPlace.member ? subjectPlace.tenantId : "personal");
  if (subjectPlace.member) await resolveSpaceIdentity(pool, session, subjectPlace.tenantId, "write");
  if (target) {
    translated = translateText(markdown, (await readRequestTranslation(pool, user, source, target)).ids);
  }
  return write(user.userId, (run) => inPlace(user, subjectPlace, run), translated);
}
