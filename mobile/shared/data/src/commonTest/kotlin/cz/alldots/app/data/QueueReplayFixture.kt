package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.StoredSession
import io.ktor.http.HttpMethod
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlin.time.TestTimeSource

internal val QUEUE_SESSION = StoredSession("https://s.example", "tok")
internal val UNANSWERED = ApiResponse.Failure(FailureKind.UNAVAILABLE, null)
internal const val QUEUED_AT = "2026-11-23T10:00:00Z"

internal fun success(body: String = "{}", status: Int = 200) = ApiResponse.Success(status, body)

internal fun failure(status: Int, kind: FailureKind) = ApiResponse.Failure(kind, status)

/** Refuses a `DELETE` as invalid and accepts every other write. */
internal fun refusingDeletes(request: ApiRequest): ApiResponse =
    if (request.method == HttpMethod.Delete) failure(400, FailureKind.REJECTED) else success()

/**
 * Sends queued writes as the window's sender would, answering each with [answer], and records what it sent. Like the
 * window, it forgets the session when an answer is `401`.
 */
internal class FakeSender(account: String?) : QueueSender {
    /** The account signed in, whose requests alone go out. */
    var signedIn: String? = account

    val sent = mutableListOf<ApiRequest>()
    var answer: suspend (ApiRequest) -> ApiResponse = { success() }

    override fun account(): String? = signedIn

    override fun session(): StoredSession? = signedIn?.let { QUEUE_SESSION }

    override suspend fun send(account: String, request: ApiRequest): ApiResponse {
        if (account != account()) return ApiResponse.Failure(FailureKind.UNAUTHORIZED, null)
        sent += request
        return answer(request).also { if (it is ApiResponse.Failure && it.status == 401) signedIn = null }
    }

    override suspend fun upload(account: String, path: String, body: RawBody): ApiResponse =
        error("No queued write uploads")
}

/** The layer, the account and the writes that every queue replay test starts from. */
@OptIn(ExperimentalCoroutinesApi::class)
open class QueueReplayFixture {
    internal val directory = newTestDirectory()
    internal val account = accountKey(QUEUE_SESSION)
    internal var lastId = 0

    internal fun TestScope.layer(random: () -> Double = { 0.0 }) = OfflineLayer(
        OfflineStore(directory, StandardTestDispatcher(testScheduler)),
        backgroundScope,
        TestTimeSource(),
        QueueClock(now = { QUEUED_AT }, random = random, today = { "2026-11-23" }),
        newId = { "n${++lastId}" },
    )

    internal val patch =
        ApiRequest(HttpMethod.Patch, "/api/items/i1", body = """{"properties":{"name":"A"},"ifVersion":"v1"}""")
    /** A queued write the device does not show from the queue: sent directly while online and nothing waits. */
    internal val direct = ApiRequest(HttpMethod.Put, "/api/tasks/t1/host-events/e1")
    internal val create =
        ApiRequest(HttpMethod.Post, "/api/databases/d1/items", body = """{"properties":{"name":"T"}}""")

    internal suspend fun OfflineLayer.write(
        request: ApiRequest,
        transmit: suspend (ApiRequest) -> ApiResponse = { UNANSWERED },
    ): ApiResponse = write(QUEUE_SESSION, checkNotNull(QueuedRoute.of(request.method, request.path)), request, transmit)

    internal suspend fun OfflineLayer.queued(): QueueState = checkNotNull(store.queue.state(account))

    /** Makes [layer] offline, as a request without an answer does. */
    internal suspend fun offline(layer: OfflineLayer) = layer.observed(UNANSWERED)

    /** Counts what [OfflineLayer.keptMayHaveChanged] emits while the test runs. */
    internal fun TestScope.signals(layer: OfflineLayer): () -> Int {
        var count = 0
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler), start = CoroutineStart.UNDISPATCHED) {
            layer.keptMayHaveChanged.collect { count += 1 }
        }
        return { count }
    }
}
