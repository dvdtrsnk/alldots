package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.spaceId
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

/**
 * Adding to the collection: a new item that is opened at once, or an uploaded file that joins the list. Both are
 * attached to the item [relation] names, the one a related collection is of.
 */
internal class CollectionWriteFlow(
    private val host: FlowHost<CollectionState, CollectionEffect>,
    private val writes: CollectionWrites,
    private val relation: () -> Pair<String, String>?,
    private val database: () -> CollectionDatabase?,
    private val onUploaded: () -> Unit,
    private val undo: CollectionUndo? = null,
    private val own: Tenant = Tenant.Personal,
) {
    private var job: Job? = null

    fun handle(action: CollectionAction.Write) {
        when (action) {
            is CollectionAction.Write.Create -> create(action.title.trim())
            is CollectionAction.Write.Upload -> upload(action)
        }
    }

    private fun create(title: String) {
        val target = database() ?: return
        if (title.isEmpty() || job?.isActive == true) return
        host.update { it.copy(creating = true, writeFailure = null) }
        job = host.scope.launch {
            val created = answer { writes.create(target, title, relation()) }
            ensureActive()
            when (created) {
                is Answer.Rejected -> {
                    host.update { it.copy(creating = false, writeFailure = Failed(created.kind)) }
                    host.emit(CollectionEffect.CreateRefused)
                }
                is Answer.Done -> {
                    undo?.created(created.value.id)
                    host.update { it.copy(creating = false) }
                    host.emit(CollectionEffect.OpenItem(created.value.id, target.key, own.spaceId))
                }
            }
        }
    }

    @OptIn(ExperimentalEncodingApi::class)
    private fun decode(base64: String): ByteArray? = try {
        Base64.decode(base64)
    } catch (_: IllegalArgumentException) {
        null
    }

    private fun upload(action: CollectionAction.Write.Upload) {
        if (job?.isActive == true) return
        val bytes = decode(action.base64)
        // A collection that is not read takes no file, and the person is told that this one is not in it.
        if (database() == null || bytes == null) {
            val kind = if (bytes == null) FailureKind.INVALID_DATA else null
            host.update { it.copy(uploadFailure = Failed(kind)) }
            return
        }
        host.update { it.copy(creating = true, uploadFailure = null) }
        job = host.scope.launch {
            val saved = answer { writes.upload(action.filename, action.mimeType, bytes, relation()) }
            ensureActive()
            when (saved) {
                is Answer.Rejected ->
                    host.update { it.copy(creating = false, uploadFailure = Failed(saved.kind)) }
                is Answer.Done -> {
                    host.update { it.copy(creating = false) }
                    onUploaded()
                }
            }
        }
    }
}
