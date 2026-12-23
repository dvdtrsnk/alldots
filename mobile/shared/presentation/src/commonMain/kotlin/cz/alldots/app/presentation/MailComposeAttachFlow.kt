package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.MailDraftFields
import cz.alldots.app.domain.MailDraftFile
import cz.alldots.app.domain.MailWrite
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

/** The files of a message being written: each is uploaded into its draft and shown with its own progress. */
internal class MailComposeAttachFlow(
    private val host: FlowHost<MailComposeState, MailComposeEffect>,
    private val session: MailDraftSession,
) {
    /** The Files item of each attachment that is in the draft, by the attachment's id. */
    private val stored = mutableMapOf<String, String>()
    private var attached = 0

    /** Shows the files the draft came with. */
    fun opened(draft: MailDraft?): List<MailComposeAttachment> = draft?.attachments.orEmpty().map { file ->
        val id = nextId()
        stored[id] = file.fileItemId
        MailComposeAttachment(id, file.filename, file.byteSize, MailComposeAttachmentPhase.READY)
    }

    fun attach(files: List<MailComposeFile>, fields: MailDraftFields) {
        val added = files.map { file ->
            val bytes = decode(file.base64)
            val row = MailComposeAttachment(
                nextId(),
                file.filename,
                bytes?.size?.toLong() ?: 0,
                if (bytes == null) MailComposeAttachmentPhase.FAILED else MailComposeAttachmentPhase.UPLOADING,
                failure = FailureKind.INVALID_DATA.takeIf { bytes == null },
            )
            row to bytes?.let { MailDraftFile(file.filename, file.mimeType, it) }
        }
        host.update { it.copy(attachments = it.attachments + added.map { (row, _) -> row }) }
        host.scope.launch {
            for ((row, file) in added) {
                // A file taken off again while an earlier one was uploaded is not sent.
                if (file == null || !isShown(row.id)) continue
                val result = session.attach(fields, file, wanted = { isShown(row.id) })
                ensureActive()
                finished(row, result)
            }
        }
    }

    /** Takes the file off the message, one being uploaded once it is there; it shows again when the draft keeps it. */
    fun remove(id: String) {
        val row = host.state.attachments.firstOrNull { it.id == id } ?: return
        host.update { it.copy(attachments = it.attachments.filterNot { file -> file.id == id }) }
        val fileItemId = stored.remove(id) ?: return
        host.scope.launch {
            val result = session.detach(fileItemId)
            ensureActive()
            if (result is MailWrite.Failed) showAgain(row, fileItemId, result)
        }
    }

    private fun showAgain(row: MailComposeAttachment, fileItemId: String, failed: MailWrite.Failed) {
        stored[row.id] = fileItemId
        val back = row.copy(
            phase = MailComposeAttachmentPhase.READY,
            failure = failed.failure,
            refusal = failed.refusal,
        )
        host.update { it.copy(attachments = it.attachments + back) }
    }

    private fun finished(row: MailComposeAttachment, result: MailWrite<MailAttachedFile>) {
        val attached = (result as? MailWrite.Done)?.value
        val fileItemId = attached?.fileItemId
        if (fileItemId != null && attached.notTakenOff != null) {
            return showAgain(row, fileItemId, attached.notTakenOff)
        }
        if (fileItemId != null) stored[row.id] = fileItemId
        val failed = result as? MailWrite.Failed
        val phase = if (failed == null) MailComposeAttachmentPhase.READY else MailComposeAttachmentPhase.FAILED
        host.update { state ->
            val files = state.attachments.map {
                if (it.id != row.id) return@map it
                it.copy(phase = phase, failure = failed?.failure, refusal = failed?.refusal)
            }
            state.copy(attachments = files)
        }
    }

    private fun isShown(id: String) = host.state.attachments.any { it.id == id }

    private fun nextId(): String {
        attached += 1
        return "file-$attached"
    }

    @OptIn(ExperimentalEncodingApi::class)
    private fun decode(base64: String): ByteArray? = try {
        Base64.decode(base64)
    } catch (_: IllegalArgumentException) {
        null
    }
}
