// The access values of `agent_database_grants` and the parser for its column. The access decision (including a
// missing row) is in `agentDatabaseAccess.ts`; writes are in `agentDatabaseGrantsAdminStore.ts`, kept off `index.ts` so
// agent code cannot reach them.

const AGENT_DATABASE_ACCESS_VALUES = ["none", "read", "write"] as const;
export type AgentDatabaseAccess = (typeof AGENT_DATABASE_ACCESS_VALUES)[number];

function isAgentDatabaseAccess(value: unknown): value is AgentDatabaseAccess {
  return AGENT_DATABASE_ACCESS_VALUES.some((access) => access === value);
}

/** Throws when the column holds a value its CHECK constraint forbids. */
export function parseAgentDatabaseAccess(value: unknown): AgentDatabaseAccess {
  if (!isAgentDatabaseAccess(value)) throw new Error("agent_database_grants holds an unknown access value");
  return value;
}
