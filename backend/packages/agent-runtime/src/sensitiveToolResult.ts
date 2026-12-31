import type { AgentMessage } from "./types.js";

/** Replaces the content of a stored `tool_result` of a content-bearing operation on a sensitive database. */
export const REDACTED_SENSITIVE_MARKER = "[redacted: sensitive]";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `details.sensitive === true`. */
export function carriesSensitiveMark(message: AgentMessage): boolean {
  const { result } = message;
  return isRecord(result) && isRecord(result.details) && result.details.sensitive === true;
}

/**
 * The `tool_result` without the content kept to show and revert its writes: the entries stay listed, but can be neither
 * drawn nor reverted.
 */
export function withoutRecordedContent(message: AgentMessage): AgentMessage {
  const { result } = message;
  if (!isRecord(result) || !isRecord(result.details) || !Array.isArray(result.details.edits)) return message;
  const edits = result.details.edits.map((entry: unknown) => {
    if (!isRecord(entry)) return entry;
    const { edit: _edit, before: _before, ...listed } = entry;
    return listed;
  });
  return { ...message, result: { ...result, details: { ...result.details, edits } } };
}

/**
 * The `agent_run_events` form of a `tool_result`. A result with `details.sensitive` keeps its identity fields and
 * `toolCallId` (so a replay still pairs it), but its content becomes `REDACTED_SENSITIVE_MARKER`, the mark is dropped,
 * `details.changes` keeps only the changed keys and `details.edits` loses its content. Other results are returned as they are. The input is not modified:
 * the running turn keeps the real result.
 */
export function redactSensitiveToolResult(message: AgentMessage): AgentMessage {
  const { result } = message;
  if (!carriesSensitiveMark(message) || !isRecord(result) || !isRecord(result.details)) return message;
  const details = { ...result.details };
  delete details.sensitive;
  if (Object.hasOwn(details, "changes")) {
    details.changes = Array.isArray(details.changes)
      ? details.changes.flatMap((change: unknown) =>
          isRecord(change) && typeof change.key === "string" ? [{ key: change.key }] : [],
        )
      : [];
  }
  return withoutRecordedContent({
    ...message,
    result: { ...result, content: [{ type: "text", text: REDACTED_SENSITIVE_MARKER }], details },
  });
}
