import type { DatabaseRow, ItemRow } from "../types.js";

// The inline databases that `seedAppModuleLeakData` hangs under what an app module hides.

/**
 * What an inline database hangs under: the app module's item, or one of the things the app module hides. The last one
 * hangs under the item of the live inline database that hangs under the item's subpage, so the item of the app module is
 * three steps above it (an item of an inline database, the subpage, the item).
 */
export type InlineDatabaseHost = "item" | "satellite" | "pageUnderSatellite" | "pageUnderItem" | "itemOfInlineDatabase";

/** A live inline database with one item, whose page holds a block, and the texts a reader of them would see. */
export interface LiveInlineDatabase {
  host: InlineDatabaseHost;
  /** The item the database hangs under (`databases.parent_item_id`). */
  hostItemId: string;
  database: DatabaseRow;
  name: string;
  item: ItemRow;
  itemTitle: string;
  pageText: string;
}

/**
 * An archived inline database below a trashed page, whose item holds a blob that only what the app module hides holds.
 * The page hangs under `host`: the app module's item, or the Files item (a satellite) that only it links to.
 */
export interface BlobInlineDatabase {
  host: Extract<InlineDatabaseHost, "item" | "satellite">;
  pageId: string;
  database: DatabaseRow;
  name: string;
  item: ItemRow;
  itemTitle: string;
  blobId: string;
}

/** An archived inline database that hangs under what the app module hides without being in a database it owns. */
export interface HostedInlineDatabase {
  host: Exclude<InlineDatabaseHost, "item" | "itemOfInlineDatabase">;
  database: DatabaseRow;
  name: string;
}

/** An archived inline database that holds a live item, and the title of the item. */
export interface ArchivedInlineDatabaseWithItem {
  database: DatabaseRow;
  name: string;
  item: ItemRow;
  itemTitle: string;
}

/**
 * A Pages item that hangs two steps below what the app module hides: under the item's subpage, or under the item of the
 * live inline database below the item. Its page holds a block with `text`.
 */
export interface DeepPage {
  host: "subpage" | "inlineItem";
  hostItemId: string;
  page: ItemRow;
  title: string;
  text: string;
}
