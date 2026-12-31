package cz.alldots.app.presentation

import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SEMP_MAX_CONTEXT
import cz.alldots.app.domain.SEMP_MAX_FILE_BYTES
import cz.alldots.app.domain.SempUpload
import cz.alldots.app.domain.UploadSempFile
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlin.io.encoding.Base64
import kotlin.io.encoding.ExperimentalEncodingApi

/** One byte past what a chat takes: a picked file is read no further and still refused as too large. */
val SEMP_FILE_READ_LIMIT: Int = (SEMP_MAX_FILE_BYTES + 1).toInt()

/** A file of the next message; [bytes] are kept until it is uploaded, for a retry. */
internal class SempLocalFile(
    val key: String,
    val name: String,
    val mimeType: String,
    val bytes: ByteArray?,
    val phase: SempFilePhase,
    val problem: SempFileProblem? = null,
    val upload: SempUpload? = null,
) {
    fun failed(problem: SempFileProblem) =
        SempLocalFile(key, name, mimeType, bytes, SempFilePhase.FAILED, problem, upload)

    fun uploading() = SempLocalFile(key, name, mimeType, bytes, SempFilePhase.UPLOADING)

    fun uploaded(upload: SempUpload) =
        SempLocalFile(key, name, mimeType, null, SempFilePhase.READY, upload = upload)
}

/** The files the person adds to the next message: each is uploaded as soon as it is chosen. */
internal class SempThreadFiles(private val store: SempThreadStore, private val upload: UploadSempFile) {
    private var counter = 0
    private val jobs = mutableMapOf<String, Job>()

    @OptIn(ExperimentalEncodingApi::class)
    fun attach(name: String, mimeType: String, base64: String) {
        if (store.data.type != SempThreadType.CHAT) return
        val bytes = try {
            Base64.decode(base64)
        } catch (_: IllegalArgumentException) {
            null
        }
        val file = SempLocalFile("file-${counter++}", name, mimeType, bytes, SempFilePhase.UPLOADING)
        val problem = when {
            bytes == null -> SempFileProblem.UPLOAD
            bytes.size > SEMP_MAX_FILE_BYTES -> SempFileProblem.TOO_LARGE
            store.data.attached >= SEMP_MAX_CONTEXT -> SempFileProblem.TOO_MANY
            else -> null
        }
        // A refused file keeps no bytes: nothing but removing it is possible.
        val added = if (problem == null) {
            file
        } else {
            SempLocalFile(file.key, name, mimeType, null, SempFilePhase.FAILED, problem)
        }
        store.change { copy(files = files + added) }
        if (problem == null) start(added)
    }

    fun retry(key: String) {
        val file = store.data.files.firstOrNull { it.key == key } ?: return
        if (file.phase != SempFilePhase.FAILED || file.bytes == null) return
        if (store.data.attached >= SEMP_MAX_CONTEXT) {
            replace(key) { it.failed(SempFileProblem.TOO_MANY) }
        } else {
            replace(key) { it.uploading() }
            start(file.uploading())
        }
    }

    fun remove(key: String) {
        jobs.remove(key)?.cancel()
        store.change { copy(files = files.filterNot { it.key == key }) }
    }

    private fun start(file: SempLocalFile) {
        val bytes = file.bytes ?: return
        jobs[file.key] = store.scope.launch {
            val result = guarded { upload(file.name, file.mimeType, bytes) }
            currentCoroutineContext().ensureActive()
            replace(file.key) {
                when (result) {
                    is RepositoryResult.Content -> it.uploaded(result.value)
                    // The size was checked when the file was added, so a refusal is not about it.
                    is RepositoryResult.Failure, null -> it.failed(SempFileProblem.UPLOAD)
                }
            }
        }
    }

    private fun replace(key: String, with: (SempLocalFile) -> SempLocalFile) =
        store.change { copy(files = files.map { if (it.key == key) with(it) else it }) }
}
