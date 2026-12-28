import { z } from "zod";
import { createLogger } from "@alldots/shared";
import type { ProposalComputationResult, ProposalWorkspaceGroup } from "@alldots/data";

const logger = createLogger("journal-entry-proposal");

/**
 * Added to the system prompt for an item type with the `journal` processing method. The model
 * writes only the entry; the server supplies the Journal database as the target.
 */
export const JOURNAL_ENTRY_INSTRUCTION =
  "For a journal-method type, write one entry for a day of the person's Journal. Return 'markdown', the entry's nonempty Markdown body without page blocks or page links. Return 'date' (YYYY-MM-DD) only when the item names a day other than its own date; leave it out otherwise. Return 'projectId' only when the item clearly belongs to one of the projects of the workspace context, taking the id from that list; never invent one. Do not return a target or a properties object.";

/**
 * Validated before it leaves this module (`content` is `unknown` at the gateway boundary). Other
 * keys are ignored.
 */
const journalEntryAnswerSchema = z.object({
  date: z.string().min(1).optional(),
  markdown: z.string(),
  projectId: z.string().min(1).optional(),
  reason: z.string().optional(),
  confidence: z.number().min(0).max(1).optional(),
});

/**
 * `journalEntryAnswerSchema` as the Draft 2020-12 JSON Schema the gateway forwards to the provider.
 */
export const JOURNAL_ENTRY_RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    date: { type: "string", description: "The day of the entry as YYYY-MM-DD. Omit to use the item's own date." },
    markdown: { type: "string", description: "The entry's Markdown body." },
    projectId: { type: "string", description: "The id of a project of the workspace context. Omit when unsure." },
    reason: { type: "string", description: "A short explanation of the proposal." },
    confidence: { type: "number", minimum: 0, maximum: 1 },
  },
  required: ["markdown"],
  additionalProperties: false,
} as const;

/** A shared project is left out: a journal entry is the person's own and may not name one. */
function listedProjectIds(workspace: ProposalWorkspaceGroup[]): Set<string> {
  return new Set(
    workspace.flatMap((group) =>
      group.moduleId === "projects" ? group.items.filter((item) => !item.shared).map((item) => item.id) : [],
    ),
  );
}

/**
 * `properties` are `{markdown, date?, projectId?}` with no `target`. A project the workspace context
 * did not list is dropped, so the envelope never carries an id the model made up. A non-matching
 * answer throws.
 */
export function parseJournalEntryAnswer(
  content: unknown,
  workspace: ProposalWorkspaceGroup[],
): ProposalComputationResult {
  const answer = journalEntryAnswerSchema.parse(content);
  const { reason, confidence, ...entry } = answer;
  if (entry.projectId !== undefined && !listedProjectIds(workspace).has(entry.projectId)) {
    delete entry.projectId;
    logger.info("Dropped an unlisted projectId from a journal entry answer");
  }
  return {
    properties: entry,
    ...(reason === undefined ? {} : { reason }),
    ...(confidence === undefined ? {} : { confidence }),
  };
}
