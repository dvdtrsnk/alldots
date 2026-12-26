// The scope in which the calendar facts of a space's Events and the addresses of its members' calendars are read.
import { currentTenantScope } from "@alldots/shared";

export const outsideSpaceScope = (): Error =>
  new Error("The calendar facts and addresses of a space are read in its own scope");

/**
 * Row-level security shows none of them to any other scope, where a locked Event would read as an open one; so whoever
 * reads them says of which space and is refused outside it.
 */
export function assertSpaceScope(spaceId: string): void {
  const scope = currentTenantScope();
  if (scope?.kind !== "tenant" || scope.tenantId !== spaceId) throw outsideSpaceScope();
}
