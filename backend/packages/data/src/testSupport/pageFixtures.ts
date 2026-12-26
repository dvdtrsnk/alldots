import { randomUUID } from "node:crypto";
import { parseMarkdown, writeBlock } from "@alldots/block-model";
import type { Pool, PoolClient } from "pg";
import { withTransaction } from "../db/pool.js";
import { mutateDoc, mutateDocWithClient } from "../docs/docPersistence.js";
import { getOrCreateDoc } from "../docs/docsStore.js";
import { identifyBlocks } from "../docs/pageMarkdown.js";

/**
 * Appends one text block per entry through the block model writer and the production doc write path, so the
 * page-text job reads what the editor writes. One doc update per call.
 */
export async function writePageTextBlocks(pool: Pool, itemId: string, texts: string[]): Promise<void> {
  const doc = await withTransaction(pool, (client) => getOrCreateDoc(client, itemId, "page"));
  await mutateDoc(pool, doc.id, "user", (ydoc) => {
    for (const text of texts) writeBlock(ydoc, { id: randomUUID(), type: "text", text });
  });
}

/**
 * Writes the first text of an item's page in the caller's transaction and checks its keys at once, as its commit does,
 * so the transaction holds the lock on the item that the commit of a first page write takes.
 */
export async function writeFirstPageText(client: PoolClient, itemId: string, text: string): Promise<void> {
  await getOrCreateDoc(client, itemId, "page");
  await appendPageText(client, itemId, text);
  await client.query("SET CONSTRAINTS ALL IMMEDIATE");
}

/** Appends one text block to the item's existing page in the caller's transaction. */
export async function appendPageText(client: PoolClient, itemId: string, text: string): Promise<void> {
  const doc = await getOrCreateDoc(client, itemId, "page");
  await mutateDocWithClient(client, doc.id, "user", (ydoc) =>
    writeBlock(ydoc, { id: randomUUID(), type: "text", text }),
  );
}

/** Appends the blocks of the markdown as the editor writes them, item links of other tenants included. */
export async function writePageMarkdownBlocks(pool: Pool, itemId: string, markdown: string): Promise<void> {
  const doc = await withTransaction(pool, (client) => getOrCreateDoc(client, itemId, "page"));
  const parsed = parseMarkdown(markdown);
  const blocks = identifyBlocks(
    parsed,
    parsed.map(() => randomUUID()),
  );
  await mutateDoc(pool, doc.id, "user", (ydoc) => {
    for (const block of blocks) writeBlock(ydoc, block);
  });
}
