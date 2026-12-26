package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.MailAddress
import cz.alldots.app.domain.MailContact
import cz.alldots.app.domain.MailDraft
import cz.alldots.app.domain.MailDraftFields
import cz.alldots.app.domain.MailDraftFile
import cz.alldots.app.domain.MailDraftMode
import cz.alldots.app.domain.MailDraftRepository
import cz.alldots.app.domain.MailOutcome
import cz.alldots.app.domain.MailPrefill
import cz.alldots.app.domain.MailSentDraft
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val DRAFTS_PATH = "/api/mail/drafts"

/**
 * The drafts of `/api/mail/drafts*`. A person's send goes through the server as that person; the server refuses a
 * send that is not the person's own, and an agent's send is a proposal the person approves elsewhere. A refusal with a
 * known code is [MailOutcome.Refused].
 */
class HttpMailDraftRepository internal constructor(
    private val api: AuthenticatedApi,
    private val items: ItemsApi,
) : MailDraftRepository {
    constructor(api: AuthenticatedApi) : this(api, ItemsApi(api))

    /** The drafts the last list read, by id. A change of a draft's files need not change its version, so it leaves here. */
    private var listed = emptyMap<String, MailDraft>()

    /** How many changes of files were made here, and which was the last of each draft: a list read before it is stale. */
    private var fileChanges = 0
    private val lastFileChange = mutableMapOf<String, Int>()

    override suspend fun create(
        fields: MailDraftFields,
        threadId: String?,
    ): RepositoryResult<MailOutcome<MailDraft>> {
        val body = buildJsonObject {
            putFields(fields)
            put("mode", MODE_NEW)
            if (threadId != null) put("threadId", threadId)
        }
        return api.send(HttpMethod.Post, DRAFTS_PATH, body = body.toString()).draftOutcome()
    }

    override suspend fun createPrefilled(prefill: MailPrefill): RepositoryResult<MailOutcome<MailDraft>> {
        val body = buildJsonObject {
            put("mailboxId", prefill.mailboxId)
            put("mode", prefill.mode.wire())
            prefill.sourceEmailId?.let { put("sourceEmailId", it) }
            prefill.replyTo?.let { message ->
                put(
                    "replyTo",
                    buildJsonObject {
                        put("spaceId", message.spaceId)
                        put("emailId", message.emailId)
                    },
                )
            }
            put("body", prefill.body)
        }
        return api.send(HttpMethod.Post, DRAFTS_PATH, body = body.toString()).draftOutcome()
    }

    override suspend fun read(draftId: String): RepositoryResult<MailDraft> =
        api.send(HttpMethod.Get, draftPath(draftId)).decode<MailDraftDto>().map { it.toDomain() }

    /**
     * No route lists the drafts, so the messages in the Drafts folders are read as items and each of them as a draft. The
     * server answers `404` or `409` for one it holds only as a copy.
     */
    override suspend fun unsent(): RepositoryResult<List<MailDraft>> =
        items.queryAll(FOLDERS_KEY, Filter.equals("specialPurpose", "drafts"))
            .then { folders ->
                val found = folders.map { queryMessages(it.id) }
                found.firstNotNullOfOrNull { it as? RepositoryResult.Failure }
                    ?: RepositoryResult.Content(found.filterIsInstance<RepositoryResult.Content<List<ItemDto>>>())
            }
            .then { found -> readAll(found.flatMap { it.value }.distinctBy { it.id }) }

    private suspend fun queryMessages(folderId: String): RepositoryResult<List<ItemDto>> =
        items.queryAll(EMAILS_KEY, RelationFilter.contains("folder", folderId))

    private suspend fun ItemsApi.queryAll(databaseKey: String, filter: JsonObject): RepositoryResult<List<ItemDto>> =
        databaseId(databaseKey).then { queryAll(it, ItemQuery(filter = filter), DRAFT_LIMIT) }

    /** Reads the drafts of [messages]; one whose version was read before is not read again. */
    private suspend fun readAll(messages: List<ItemDto>): RepositoryResult<List<MailDraft>> {
        val drafts = mutableListOf<MailDraft>()
        val before = fileChanges
        for (message in messages) {
            val known = listed[message.id]?.takeIf { it.version == message.version }
            when (val answer = if (known == null) read(message.id) else RepositoryResult.Content(known)) {
                is RepositoryResult.Content -> drafts += answer.value
                is RepositoryResult.Failure ->
                    if (answer.kind != FailureKind.NOT_FOUND && answer.kind != FailureKind.REJECTED) return answer
            }
        }
        listed = drafts.filter { (lastFileChange[it.id] ?: 0) <= before }.associateBy { it.id }
        return RepositoryResult.Content(drafts.sortedByDescending { it.updatedAt })
    }

    override suspend fun update(
        draftId: String,
        version: String,
        fields: MailDraftFields,
    ): RepositoryResult<MailOutcome<MailDraft>> {
        val body = buildJsonObject {
            put("ifVersion", version)
            putFields(fields)
        }
        return api.send(HttpMethod.Patch, draftPath(draftId), body = body.toString()).draftOutcome()
    }

    override suspend fun discard(draftId: String): RepositoryResult<Unit> =
        api.send(HttpMethod.Delete, draftPath(draftId)).ignoreBody()

    /**
     * The upload comes first; a file the draft then refuses is deleted again, also when the caller was cancelled, so no
     * stray copy stays in Files. Without an answer the draft may have taken the file, so the draft is asked; a file it
     * does not tell of stays in Files, because the attaching may still go through.
     */
    override suspend fun attach(draftId: String, file: MailDraftFile): RepositoryResult<MailOutcome<MailDraft>> {
        val uploaded = api.upload(
            "/api/files",
            RawBody(file.mimeType, file.bytes),
            listOf("X-Filename" to file.filename),
        ).decode<MailUploadedFileDto>()
        val fileItemId = when (uploaded) {
            is RepositoryResult.Failure -> return uploaded
            is RepositoryResult.Content -> uploaded.value.id
        }
        val attached = withContext(NonCancellable) { attachUploaded(draftId, fileItemId) }
        currentCoroutineContext().ensureActive()
        return attached
    }

    private suspend fun attachUploaded(draftId: String, fileItemId: String): RepositoryResult<MailOutcome<MailDraft>> {
        val answer = sendAttach(draftId, fileItemId)
        val attached = answer.draftOutcome()
        val isRefused = answer.isRefused() ||
            (attached is RepositoryResult.Content && attached.value is MailOutcome.Refused)
        if (isRefused) api.send(HttpMethod.Delete, "/api/items/${fileItemId.encodeURLPathPart()}")
        if (isRefused || attached is RepositoryResult.Content) return attached
        val draft = (read(draftId) as? RepositoryResult.Content)?.value
        val holdsFile = draft?.attachments.orEmpty().any { it.fileItemId == fileItemId }
        return if (draft != null && holdsFile) RepositoryResult.Content(MailOutcome.Done(draft)) else attached
    }

    override suspend fun attachStored(
        draftId: String,
        fileItemId: String,
    ): RepositoryResult<MailOutcome<MailDraft>> = sendAttach(draftId, fileItemId).draftOutcome()

    override suspend fun detach(draftId: String, fileItemId: String): RepositoryResult<MailOutcome<MailDraft>> =
        changingFiles(draftId) {
            api.send(HttpMethod.Delete, "${draftPath(draftId)}/attachments/${fileItemId.encodeURLPathPart()}")
        }.draftOutcome()

    private suspend fun sendAttach(draftId: String, fileItemId: String): ApiResponse {
        val body = buildJsonObject { put("fileItemId", fileItemId) }
        return changingFiles(draftId) {
            api.send(HttpMethod.Post, "${draftPath(draftId)}/attachments", body = body.toString())
        }
    }

    /**
     * Runs [change] of the draft's files to its answer, also when the caller is cancelled, and then forgets the draft as
     * a list knows it or is just reading it.
     */
    private suspend fun changingFiles(draftId: String, change: suspend () -> ApiResponse): ApiResponse {
        val answer = withContext(NonCancellable) {
            change().also {
                fileChanges += 1
                lastFileChange[draftId] = fileChanges
                listed = listed - draftId
            }
        }
        currentCoroutineContext().ensureActive()
        return answer
    }

    override suspend fun send(draftId: String): RepositoryResult<MailOutcome<MailSentDraft>> =
        api.send(HttpMethod.Post, "${draftPath(draftId)}/send", body = "{}").mailOutcome {
            decode<MailSentDto>().map { MailSentDraft(it.emailId, it.threadId, it.mailbox.name) }
        }

    override suspend fun contacts(query: String, exclude: List<String>): RepositoryResult<List<MailContact>> {
        val parameters = listOfNotNull(
            "q" to query.trim(),
            "limit" to CONTACT_LIMIT,
            exclude.takeIf { it.isNotEmpty() }?.let { "exclude" to it.joinToString(",") },
        )
        return api.send(HttpMethod.Get, "/api/mail/contacts", parameters).decode<MailContactsDto>()
            .map { answer -> answer.contacts.map { MailContact(it.name, it.email, it.relationship) } }
    }

    private companion object {
        const val MODE_NEW = "new"
        const val CONTACT_LIMIT = "8"
        const val DRAFT_LIMIT = 200
        const val EMAILS_KEY = "emails"
        const val FOLDERS_KEY = "folders"
    }
}

private fun draftPath(draftId: String) = "$DRAFTS_PATH/${draftId.encodeURLPathPart()}"

private fun ApiResponse.draftOutcome(): RepositoryResult<MailOutcome<MailDraft>> =
    mailOutcome { decode<MailDraftDto>().map { it.toDomain() } }

private fun MailDraftMode.wire(): String = when (this) {
    MailDraftMode.NEW -> "new"
    MailDraftMode.REPLY -> "reply"
    MailDraftMode.REPLY_ALL -> "replyAll"
    MailDraftMode.FORWARD -> "forward"
}

private fun JsonObjectBuilder.putFields(fields: MailDraftFields) {
    put("mailboxId", fields.mailboxId)
    put("from", fields.from)
    put("to", fields.to.toJson())
    put("cc", fields.cc.toJson())
    put("bcc", fields.bcc.toJson())
    put("subject", fields.subject)
    put("body", fields.body)
}

private fun List<MailAddress>.toJson() = JsonArray(
    map { recipient ->
        buildJsonObject {
            put("address", JsonPrimitive(recipient.address))
            put("name", JsonPrimitive(recipient.name))
        }
    },
)
