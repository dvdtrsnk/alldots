package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.MailDraftFields
import cz.alldots.app.domain.MailDraftFile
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
                if (file == null || host.state.attachments.none { it.id == row.id }) continue
                val result = session.attach(fields, file)
                ensureActive()
                finished(row.id, result)
            }
        }
    }

    fun remove(id: String) {
        val row = host.state.attachments.firstOrNull { it.id == id }
        host.update { it.copy(attachments = it.attachments.filterNot { file -> file.id == id }) }
        detach(id, row)
    }

    /** Takes the file out of the draft, if it is in it; [row] shows again when that fails. */
    private fun detach(id: String, row: MailComposeAttachment?) {
        val fileItemId = stored.remove(id) ?: return
        host.scope.launch {
            val result = session.detach(fileItemId)
            ensureActive()
            if (result is MailWrite.Failed) {
                stored[id] = fileItemId
                val back = row?.copy(failure = result.failure, refusal = result.refusal)
                host.update { it.copy(attachments = it.attachments + listOfNotNull(back)) }
            }
        }
    }

    private fun finished(id: String, result: MailWrite<MailDraft>) {
        val shown = host.state.attachments.any { it.id == id }
        if (result is MailWrite.Done) {
            result.value.attachments.map { it.fileItemId }.firstOrNull { it !in stored.values }?.let { stored[id] = it }
            if (!shown) detach(id, row = null)
        }
        val failed = result as? MailWrite.Failed
        host.update { state ->
            state.copy(
                attachments = state.attachments.map {
                    if (it.id != id) return@map it
                    val phase =
                        if (failed == null) MailComposeAttachmentPhase.READY else MailComposeAttachmentPhase.FAILED
                    it.copy(phase = phase, failure = failed?.failure, refusal = failed?.refusal)
                },
            )
        }
    }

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
