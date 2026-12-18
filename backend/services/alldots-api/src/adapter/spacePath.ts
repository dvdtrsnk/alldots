import type { IncomingMessage } from "node:http";

const SPACE_PATH_PATTERN = /^\/api\/spaces\/([^/]+)(\/api\/.*)$/;
const CANONICAL_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The space form of an `/api/` request: the space it names and the request target without the prefix. */
export interface SpaceScopedTarget {
  /** `null` for a segment that is no canonical UUID. */
  spaceId: string | null;
  /** The inner path with the query string kept. */
  target: string;
}

/** `null` for a request that is not in the form `/api/spaces/<id>/api/<rest>`. */
export function parseSpaceScopedTarget(req: IncomingMessage): SpaceScopedTarget | null {
  const url = new URL(req.url ?? "/", "http://localhost");
  const match = SPACE_PATH_PATTERN.exec(url.pathname);
  if (!match) return null;
  const [, segment, inner] = match as unknown as [string, string, string];
  return {
    spaceId: CANONICAL_UUID_PATTERN.test(segment) ? segment.toLowerCase() : null,
    target: `${inner}${url.search}`,
  };
}
