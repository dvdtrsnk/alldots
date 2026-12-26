package cz.alldots.app.data

import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import io.ktor.http.formUrlEncode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

private const val BATCH_PATH = "/api/batch-read"
private const val BATCH_SIZE = 60
private const val BATCH_WAIT_MILLIS = 20L

/** How often an entry the server had no room for is put into a batch again before it goes out alone. */
private const val ASKED_AGAIN = 1

private val BATCHED_QUERIES = Regex("/api/databases/[^/]+/(query|facets)")
private val BATCHED_READS = setOf(
    "/api/calendar/timeline",
    "/api/calendar/agenda",
    "/api/calendar/reminders",
    "/api/search",
    "/api/habits",
    "/api/transcripts",
    "/api/approval-requests",
    "/api/approval-requests/count",
)

/**
 * Runs [block] with the reads it makes, of any tenant, sent many in one ([BatchedReads]). Each answer reaches the read
 * that asked, which keeps and handles it as the answer of a request of its own.
 */
internal suspend fun <T> AuthenticatedApi.batched(block: suspend CoroutineScope.() -> T): T = coroutineScope {
    val carrier = BatchedReads(personal, this)
    try {
        withContext(carrier, block)
    } finally {
        withContext(NonCancellable) { carrier.close() }
    }
}

/**
 * Collects the queries and reads of a coroutine that `POST /api/batch-read` takes and sends them together, after
 * [BATCH_WAIT_MILLIS] or once there are [BATCH_SIZE] of them. A request it does not take, one whose batch cannot be read
 * and every request after such a batch or after [close] goes out alone. Its requests are sent in [scope], so a caller
 * that is cancelled leaves the others waiting for theirs.
 */
internal class BatchedReads(private val api: AuthenticatedApi, private val scope: CoroutineScope) : ReadCarrier() {
    private class Entry(val request: ApiRequest) {
        val answer = CompletableDeferred<ApiResponse?>()
        var askedAgain = 0
    }

    private val lock = Mutex()
    private var pending = mutableListOf<Entry>()
    private var timer: Job? = null
    private var ended = false

    /** The session the batch opened under: a read of another one is not carried, nor sent with those of this one. */
    private val token = api.session()?.token

    override suspend fun carry(request: ApiRequest): ApiResponse? {
        val entry = if (takes(request) && sameSession()) Entry(request) else null
        return if (entry != null && add(entry)) entry.answer.await() else null
    }

    /** Takes nothing more; what waits to be sent goes out alone. */
    suspend fun close() = lock.withLock {
        ended = true
        timer?.cancel()
        timer = null
        drain().forEach { it.answer.complete(null) }
    }

    private fun sameSession(): Boolean = token != null && api.session()?.token == token

    private fun takes(request: ApiRequest): Boolean {
        if (request.extraHeaders.isNotEmpty() || request.requestTimeoutMillis != null) return false
        val route = request.path.substringBefore('?')
        return when (request.method) {
            HttpMethod.Get -> route in BATCHED_READS
            HttpMethod.Post -> BATCHED_QUERIES.matches(route) &&
                (request.body == null || parseJsonObject(request.body) != null)
            else -> false
        }
    }

    private suspend fun add(entry: Entry): Boolean = lock.withLock {
        if (ended) return@withLock false
        pending += entry
        if (pending.size >= BATCH_SIZE) {
            timer?.cancel()
            timer = null
            val batch = drain()
            // A scope that ends before this starts would leave its callers waiting.
            scope.launch { send(batch) }.invokeOnCompletion { cause ->
                if (cause != null) batch.forEach { it.answer.complete(null) }
            }
        } else if (timer == null) {
            timer = scope.launch {
                delay(BATCH_WAIT_MILLIS)
                send(
                    lock.withLock {
                        timer = null
                        drain()
                    },
                )
            }
        }
        true
    }

    private fun drain(): List<Entry> = pending.also { pending = mutableListOf() }

    private suspend fun send(batch: List<Entry>) {
        if (batch.isEmpty()) return
        var answers: List<BatchEntryDto>? = null
        try {
            answers = read(batch)
        } finally {
            if (answers == null) {
                withContext(NonCancellable) { close() }
                batch.forEach { it.answer.complete(null) }
            }
        }
        answers?.let { batch.zip(it) }?.forEach { (entry, answer) ->
            if (answer.status == 0) {
                askAgain(entry)
            } else {
                entry.answer.complete(answerOf(answer.status, answer.body?.toString(), answer.etag, movedTo = null))
            }
        }
    }

    private suspend fun askAgain(entry: Entry) {
        val again = entry.askedAgain < ASKED_AGAIN
        entry.askedAgain += 1
        if (!again || !add(entry)) entry.answer.complete(null)
    }

    /** The answers of [batch] in its order, or `null` when there are none for all of it. */
    private suspend fun read(batch: List<Entry>): List<BatchEntryDto>? {
        // What one account asked is not sent, and so not answered, under the session of another.
        if (!sameSession()) return null
        val body = buildJsonObject {
            putJsonArray("entries") { batch.forEach { add(wireEntry(it.request)) } }
        }
        val answer = api.exchange(ApiRequest(HttpMethod.Post, BATCH_PATH, body = body.toString()))
        val entries = (answer.decode<BatchDto>() as? RepositoryResult.Content)?.value?.entries
        return entries?.takeIf { it.size == batch.size }
    }

    private fun wireEntry(request: ApiRequest): JsonObject = buildJsonObject {
        put("tenant", request.space ?: "personal")
        put("method", request.method.value)
        val query = request.query.formUrlEncode()
        val separator = if ('?' in request.path) "&" else "?"
        put("path", if (query.isEmpty()) request.path else request.path + separator + query)
        parseJsonObject(request.body)?.let { put("body", it) }
    }
}

@Serializable
private data class BatchDto(val entries: List<BatchEntryDto>)

@Serializable
private data class BatchEntryDto(val status: Int, val etag: String? = null, val body: JsonElement? = null)
