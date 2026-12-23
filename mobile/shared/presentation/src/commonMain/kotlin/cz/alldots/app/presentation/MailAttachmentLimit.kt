package cz.alldots.app.presentation

/**
 * How large the files of a message can be together, for an app that asks before it reads them. It is the upload limit of
 * the server (`MAX_FILE_SIZE_MB`, 100 unless set otherwise), which also limits the files of a draft. Some mail providers
 * allow less; the server refuses those files with `MailRefusal.ATTACHMENT_TOO_LARGE`.
 */
object MailAttachmentLimit {
    const val totalBytes: Long = 100L * 1024 * 1024
}
