package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempMentionHit
import cz.alldots.app.domain.SempMessagesPage
import cz.alldots.app.domain.SempRefInput
import cz.alldots.app.domain.SempRefKind
import cz.alldots.app.domain.SempRepository
import cz.alldots.app.domain.SempRevertResult
import cz.alldots.app.domain.SempReview
import cz.alldots.app.domain.SempSendReceipt
import cz.alldots.app.domain.SempSendRequest
import cz.alldots.app.domain.SempThread
import cz.alldots.app.domain.SempThreadsPage
import cz.alldots.app.domain.SempThreadsQuery
import cz.alldots.app.domain.SempUpload
import cz.alldots.app.domain.map
import cz.alldots.app.domain.spaceId
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.serialization.encodeToString

private const val THREADS_PATH = "/api/semp/threads"
private const val MESSAGES_PAGE_SIZE = 50
private const val SEMP_MESSAGES_PATH = "/api/semp/messages"
private const val FILES_PATH = "/api/files"
private const val FILENAME_HEADER = "X-Filename"
private const val FILENAME_ENCODING_HEADER = "X-Filename-Encoding"
private const val MENTIONS_PATH = "/api/mentions"
private const val MENTIONS_LIMIT = 20

/** A header takes only Latin-1, so the name goes percent-encoded as UTF-8. */
private fun filenameHeaders(name: String) =
    listOf(FILENAME_HEADER to name.encodeURLPathPart(), FILENAME_ENCODING_HEADER to "percent")

/**
 * The Semp chats over the backend: `GET /api/semp/threads` for the history, the thread and its messages under
 * `/api/semp/threads/:id`, and `POST` to queue a message, retry a failed reply or write an answer again. A sent
 * message is answered with ids only; the reply is read later from the messages (the chat polls, the server does
 * not stream). An item a message is about is looked up through the api of the tenant [tenants] says it is in, which
 * [inSpace] gives for a space.
 */
class HttpSempRepository(
    private val api: AuthenticatedApi,
    private val inSpace: (String) -> AuthenticatedApi,
    private val tenants: ItemTenants,
) : SempRepository {

    override suspend fun threads(query: SempThreadsQuery): RepositoryResult<SempThreadsPage> {
        val parameters = buildList {
            add("kind" to query.kinds.joinToString(",") { it.wire() })
            add("limit" to query.limit.toString())
            query.search?.let { add("q" to it) }
            query.cursor?.let { add("cursor" to it) }
            query.subjectInboxItemId?.let { add("subjectInboxItemId" to it) }
        }
        return api.send(HttpMethod.Get, THREADS_PATH, query = parameters).decode<SempThreadListDto>().map { list ->
            SempThreadsPage(list.rows.mapNotNull { it.toDomain() }, list.nextCursor)
        }
    }

    override suspend fun thread(threadId: String): RepositoryResult<SempThread> =
        api.send(HttpMethod.Get, "$THREADS_PATH/$threadId").decode<SempThreadDetailDto>().then { dto ->
            dto.toDomain()?.let { RepositoryResult.Content(it) } ?: RepositoryResult.Failure(FailureKind.INVALID_DATA)
        }

    override suspend fun messages(threadId: String, before: String?): RepositoryResult<SempMessagesPage> {
        val parameters = buildList {
            add("limit" to MESSAGES_PAGE_SIZE.toString())
            before?.let { add("before" to it) }
        }
        return api.send(HttpMethod.Get, "$THREADS_PATH/$threadId/messages", query = parameters)
            .decode<SempMessageListDto>()
            .map { list -> SempMessagesPage(list.rows.mapNotNull { it.toDomain() }, list.nextCursor) }
    }

    override suspend fun send(request: SempSendRequest): RepositoryResult<SempSendReceipt> {
        val refs = request.context.map { ref ->
            when (val resolved = ref.stored().withDatabase()) {
                is RepositoryResult.Failure -> return resolved
                is RepositoryResult.Content -> resolved.value
            }
        }
        val context = refs.mapNotNull { it.toBody() }
        val body = SempSendBodyDto(
            text = request.text,
            context = context.takeIf { it.isNotEmpty() },
            subject = request.subjectInboxItemId?.let(::SempSendSubjectDto),
        )
        val path = request.threadId?.let { "$THREADS_PATH/$it/messages" } ?: THREADS_PATH
        return api.send(HttpMethod.Post, path, body = ApiJson.encodeToString(body)).decode<SempSendReceiptDto>()
            .map { SempSendReceipt(it.threadId, it.messageId, it.assistantMessageId) }
    }

    /** An occurrence the server has not stored has only an id of the device; the message names its series instead. */
    private fun SempRefInput.stored(): SempRefInput =
        SeriesOccurrence.parse(id)?.takeIf { kind == SempRefKind.ITEM }?.let { copy(id = it.seriesId) } ?: this

    /**
     * An item is given the database it is in: one named without it (a row that only knows its id), and one that moved
     * to another tenant since it was given to the chat, as its database there is another one.
     */
    private suspend fun SempRefInput.withDatabase(): RepositoryResult<SempRefInput> {
        if (kind != SempRefKind.ITEM) return RepositoryResult.Content(this)
        val now = tenants.of(id, own = tenant)
        return if (databaseId != null && now == tenant) {
            RepositoryResult.Content(this)
        } else {
            val there = now.spaceId?.let(inSpace) ?: api
            there.send(HttpMethod.Get, "/api/items/$id").decode<ItemDto>().map { copy(databaseId = it.databaseId) }
        }
    }

    override suspend fun uploadFile(name: String, mimeType: String, bytes: ByteArray): RepositoryResult<SempUpload> =
        api.upload(FILES_PATH, RawBody(mimeType, bytes), filenameHeaders(name)).decode<SempUploadedDto>()
            .map { SempUpload(it.id, it.databaseId) }

    override suspend fun mentions(query: String): RepositoryResult<List<SempMentionHit>> =
        api.send(HttpMethod.Get, MENTIONS_PATH, query = listOf("q" to query, "limit" to MENTIONS_LIMIT.toString()))
            .decode<SempMentionListDto>()
            .map { list ->
                list.results.map {
                    SempMentionHit(it.itemId, it.databaseId, it.databaseKey, it.title.orEmpty(), it.projectTitle)
                }
            }

    override suspend fun review(messageId: String, itemId: String): RepositoryResult<SempReview> =
        api.send(HttpMethod.Get, "$SEMP_MESSAGES_PATH/$messageId/changes/$itemId").decode<SempReviewDto>().then { dto ->
            dto.toDomain()?.let { RepositoryResult.Content(it) } ?: RepositoryResult.Failure(FailureKind.INVALID_DATA)
        }

    override suspend fun revert(messageId: String): RepositoryResult<SempRevertResult> =
        api.send(HttpMethod.Post, "$SEMP_MESSAGES_PATH/$messageId/revert").decode<SempRevertDto>()
            .map { it.toDomain() }

    override suspend fun retry(threadId: String, messageId: String): RepositoryResult<Unit> =
        api.send(HttpMethod.Post, "$THREADS_PATH/$threadId/messages/$messageId/retry").ignoreBody()

    override suspend fun regenerate(threadId: String, messageId: String): RepositoryResult<Unit> =
        api.send(HttpMethod.Post, "$THREADS_PATH/$threadId/messages/$messageId/regenerate").ignoreBody()
}
