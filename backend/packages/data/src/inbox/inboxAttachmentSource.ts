/** Where an inbox attachment came from. Must match the `inbox_attachments` table's CHECK constraint. */
export type InboxAttachmentSource = "camera" | "scan" | "photoLibrary" | "files" | "share";
