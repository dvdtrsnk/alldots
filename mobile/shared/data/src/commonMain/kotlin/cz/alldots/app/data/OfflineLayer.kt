package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.OfflineStatus
import cz.alldots.app.domain.OfflineStatusSource
import cz.alldots.app.domain.RefusedChange
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.ContentType
import io.ktor.http.HttpMethod
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.coroutines.CoroutineContext
import kotlin.coroutines.EmptyCoroutineContext
import kotlin.random.Random
import kotlin.time.Clock
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlin.time.ExperimentalTime
import kotlin.time.TimeMark
import kotlin.time.TimeSource
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

/** How long a kept answer counts as fresh at most, even when nothing signalled a change. */
internal val KEPT_ANSWER_FRESH_FOR: Duration = 5.minutes

/** How often, at most, a request checks in the background whether the server can be reached again. */
internal val OFFLINE_PROBE_EVERY: Duration = 15.seconds

private const val OK_STATUS = 200
private const val NOT_FOUND_STATUS = 404

/**
 * One request as [AuthenticatedApi.send] got it, without the session it goes out with. [path] is always the personal
 * `/api/...` form, which every routing decision is made on; with a [space] the request goes to that space's form of it
 * ([wirePath]). [shown] is what the screen shows where a write of a space writes; it is not sent. With [followsItem] the
 * reader asks again where the item is, so a move it is told of that the device knows already is not told to the app.
 */
internal data class ApiRequest(
    val method: HttpMethod,
    val path: String,
    val query: List<Pair<String, String>> = emptyList(),
    val body: String? = null,
    val extraHeaders: List<Pair<String, String>> = emptyList(),
    val bodyContentType: ContentType = ContentType.Application.Json,
    val requestTimeoutMillis: Long? = null,
    val space: String? = null,
    val shown: ShownValues? = null,
    val readsOnly: Boolean = false,
    /** A write whose caller waits for the server's answer although its route is shown from the queue. */
    val awaitsAnswer: Boolean = false,
    val followsItem: Boolean = false,
) {
    /** The path the request goes out with: [path] for the personal tenant, else the form `/api/spaces/<id>` + [path]. */
    val wirePath: String get() = space?.let { "$SPACES_PATH/$it$path" } ?: path

    /**
     * The key a kept answer is found by: the method, the path, the query in the order sent and the body, and for a
     * request of a space the space as a fifth element, so the key of a personal request is the one it always had.
     */
    fun key(): String = JsonArray(
        listOfNotNull(
            JsonPrimitive(method.value),
            JsonPrimitive(path),
            JsonArray(query.map { (name, value) -> JsonArray(listOf(JsonPrimitive(name), JsonPrimitive(value))) }),
            body?.let(::JsonPrimitive) ?: JsonNull,
            space?.let(::JsonPrimitive),
        ),
    ).toString()
}

internal const val SPACES_PATH = "/api/spaces"

/** The key the list of the shared spaces is kept by. */
internal val SPACES_KEY = ApiRequest(HttpMethod.Get, SPACES_PATH).key()
private const val PATH_KEY_ELEMENT = 1
private const val SPACE_KEY_ELEMENT = 4

/** The personal reads about one space, such as its members, by the space they are about. */
private val ABOUT_ONE_SPACE = Regex("$SPACES_PATH/([^/]+)/.+")

internal fun keyParts(key: String): List<JsonElement> = try {
    (ApiJson.parseToJsonElement(key) as? JsonArray).orEmpty()
} catch (_: SerializationException) {
    emptyList()
}

internal fun keyElement(key: String, index: Int): String? =
    (keyParts(key).getOrNull(index) as? JsonPrimitive)?.contentOrNull

/** The space a request key ([ApiRequest.key]) is of, or `null` for a key of the personal tenant. */
internal fun requestSpaceOf(key: String): String? = keyElement(key, SPACE_KEY_ELEMENT)

/** The path a request key ([ApiRequest.key]) names, or `null` for a key that cannot be read. */
internal fun requestPathOf(key: String): String? = keyElement(key, PATH_KEY_ELEMENT)

/**
 * The space that what is kept for a request key belongs to, and is deleted with: the one the request is of, or the one
 * a personal request is about (`/api/spaces/<id>/members`); `null` for what belongs to the personal tenant.
 */
internal fun keptSpaceOf(key: String): String? =
    requestSpaceOf(key) ?: requestPathOf(key)?.let(ABOUT_ONE_SPACE::matchEntire)?.groupValues?.get(1)

/**
 * Answers the reads of the offline set ([OfflineRoutes]) from what the device keeps in [store], keeps what the server
 * answers (docs/adr/2026-12-16-mobile-a-change-makes-stale-only-the-kept-answers-it-can-affect.md), and queues the
 * writes of the offline set made without a connection ([writes], docs/adr/2026-11-23-mobile-writes-wait-in-an-ordered-
 * queue-without-a-connection.md). Every window of the process shares the layer of its directory ([shared]);
 * [AuthenticatedApi] hands it each such request.
 *
 * A kept answer is fresh when this process kept it after the last change signal and less than
 * [KEPT_ANSWER_FRESH_FOR] ago; a fresh answer is returned without a request. The change signals are a write that
 * succeeded ([wrote]) or went out last, whatever came back ([sendLast]), the sync socket connecting ([connected]),
 * every frame it receives ([frameArrived]) and every queued write that reached the server or was dropped. A connect or a frame whose change names what it changed
 * ([KeptChange.Naming]) makes stale only the answers it may affect ([KeptChange.affects]). A kept answer that is not
 * fresh is still returned at once, its request going out behind it, unless a write went to the server after it was
 * asked for. Any other read goes out: a success is kept and returned, `404` removes the kept answer, and a request
 * that got no answer, a `5xx` or a `429` returns the kept answer when there is one; an item's own read
 * (`GET /api/items/:id`) without one returns the newest copy of the item that another kept answer holds, when one
 * holds it with its `databaseId`.
 *
 * An item the server says is gone from a space leaves everything kept of that space ([removeItem]); [AuthenticatedApi]
 * calls it for a frame that deleted the item and for a `404` of its own read.
 *
 * A request that got no answer makes the process offline until a request gets one, the socket connects or the socket
 * receives a frame. Offline, a read with a kept answer returns it at once, and at most once every
 * [OFFLINE_PROBE_EVERY] one of them goes out in [scope] to check the connection. When an answer or a frame ends the
 * offline state, every kept answer turns stale, [changes] emits, so the screens of every window read again, and the
 * queue is replayed.
 *
 * After every replay that finished, the note pages that wait are written ([pages]) and, when one is due, the window
 * that registered last ([warmUpWith]) reads the offline set ahead of its screens ([OfflineWarmupSchedule]). The Inbox
 * captures wait in their own outbox ([captures], docs/adr/2026-11-27-inbox-captures-wait-in-a-device-outbox-that-
 * outlives-the-session.md), which sends them when one is added, when the server is reached again or the socket
 * connects, and when a window starts. [status] tells whether the process is offline and how many changes of the
 * account signed in wait, the captures of its person included, or were refused, and how many a sign-out would delete.
 */
@Suppress("TooManyFunctions") // The one entry of the offline layer for every read, write and change.
class OfflineLayer internal constructor(
    internal val store: OfflineStore,
    private val scope: CoroutineScope,
    timeSource: TimeSource = TimeSource.Monotonic,
    clock: QueueClock = QueueClock(::currentInstant, Random::nextDouble, ::localToday),
    newId: () -> String = ::randomId,
) : OfflineStatusSource {
    private val state = LayerState(timeSource)
    internal val writes = OfflineWrites(store, scope, state, clock, newId)
    private val views = QueuedViews(store, clock.today)
    private val warmups = OfflineWarmupSchedule(state, timeSource)
    private val reads = KeptReads(store, state, scope)

    /** The note pages read and written through the device. */
    val pages = OfflinePages(store, state, writes::refusePageText, writes::losePageText) { writes.sender }

    /** The Inbox captures that wait for the server, sent through the window's sender; never removed by [clear]. */
    internal val captures = CaptureOutbox(store, scope, state, clock, newId) { writes.sender }
    private val captureViews = CaptureViews(store, captures)

    init {
        writes.afterReplay = {
            pages.writeWaiting()
            warmups.runIfDue()
        }
        state.onReachedAgain = {
            warmups.due()
            writes.replaySoon()
            captures.sendSoon()
        }
    }

    /** Emits when what the screens of every window show may have changed. */
    val changes: Flow<Unit> = state.changes

    /**
     * Emits whenever what the device keeps may differ from what the server holds: with every emission of [changes],
     * after a write of a window reached the server or was queued, when the sync socket connects and with every frame
     * it receives.
     * For an owner without a window, such as the reminders the device schedules, which must read again then.
     */
    val keptMayHaveChanged: Flow<Unit> = state.signals

    /**
     * Whether the process is offline, and what the queue of the account signed in and the captures of its person
     * hold, as they change. What a sign-out deletes ([clear]) is the queue and the pages with an unsent text, not the
     * captures.
     */
    override val status: Flow<OfflineStatus> =
        combine(
            state.connectivity.offlineChanges,
            writes.status,
            captures.waiting,
            store.pages.unsent,
        ) { offline, queue, captured, pages ->
            val refused = queue.failures.map { failure ->
                RefusedChange(
                    failure.id,
                    failure.title,
                    failure.change,
                    failure.kind,
                    failure.inboxItem,
                    values = failure.values.map { it.toDomain() },
                    text = failure.writtenText(),
                    canRetry = failure.write != null,
                )
            }
            OfflineStatus(
                offline,
                waiting = queue.waiting + captured,
                failed = refused.size,
                refused,
                lostOnSignOut = queue.waiting + pages,
            )
        }.distinctUntilChanged()

    /**
     * Answers [request], a read of the offline set made with [session]; [transmit] sends it to the server. Every id
     * the device made that the server answered is replaced by the server's id first, the writes still queued are
     * applied to the answer ([QueuedViews]), and a day of the diary lists the Inbox captures of [session]'s person that
     * wait in the outbox ([CaptureViews]).
     */
    internal suspend fun read(
        session: StoredSession,
        request: ApiRequest,
        transmit: suspend (ApiRequest) -> ApiResponse,
    ): ApiResponse {
        val account = accountKey(session)
        val queued = store.queue.state(account)
        val resolved = queued?.let { request.resolved(it.ids) } ?: request
        val read = reads.answer(account, resolved, transmit)
        val answer = views.project(account, resolved, read.response, read.acknowledged, queued)
        return captureViews.project(session, account, resolved, answer)
    }

    /** Sends or queues [request], a write of [route] made with [session]; [transmit] sends it to the server. */
    internal suspend fun write(
        session: StoredSession,
        route: QueuedRoute,
        request: ApiRequest,
        transmit: suspend (ApiRequest) -> ApiResponse,
    ): ApiResponse = writes.write(session, route, request, transmit)

    /**
     * Sends [request], a write outside the offline set that changes what is kept, made with [session], after every
     * change that waits for the server: the queue and the kept note texts of the personal tenant, [withSpaceTexts] those
     * of the spaces too ([OfflineWrites.allSent]). It goes out with every id the device made replaced by the server's. When not all of
     * them reached the server it fails as `allSent` does, without having been sent. Once it was sent the kept answers
     * are stale even when it failed: the refusal may have changed what it is about, or its answer may have been lost. A
     * [ApiRequest.readsOnly] one leaves them as they are.
     */
    internal suspend fun sendLast(
        session: StoredSession,
        request: ApiRequest,
        withSpaceTexts: Boolean = false,
        transmit: suspend (ApiRequest) -> ApiResponse,
    ): ApiResponse =
        when (val sent = writes.allSent(accountKey(session)) { pages.writeWaiting(personalOnly = !withSpaceTexts) }) {
            is RepositoryResult.Failure -> ApiResponse.Failure(sent.kind, null)
            is RepositoryResult.Content -> transmit(request.resolved(sent.value)).also { response ->
                when {
                    request.readsOnly -> observed(response)
                    response is ApiResponse.Success -> wrote()
                    else -> {
                        state.locked { state.freshness.wrote() }
                        observed(response)
                    }
                }
            }
        }

    /**
     * The item [itemId] is gone from the tenant [space]: everything the device keeps of it there is removed
     * ([OfflineStore.removeItem]), a health record with what hangs on it ([purgeRecords]), and the windows are told
     * once that is done.
     */
    internal suspend fun removeItem(account: String, itemId: String, space: String?): Unit =
        // A caller that goes away meanwhile must not leave a part of the item on the device.
        withContext(NonCancellable) {
            // As after a frame that names the item, so an answer that still shows a name of it with no id beside it
            // is not given as fresh.
            state.stale(KeptChange.Naming(setOf(itemId)).inSpace(space), store.answers)
            val record = space != null && store.purgeRecords(account, space, MailGone.Named(setOf(itemId)))
            if (writes.removeItem(account, itemId, space) || record) state.tellWindows()
        }

    /** What the device keeps for [request], as [read] answers it, without sending it. */
    internal suspend fun kept(session: StoredSession, request: ApiRequest): ApiResponse {
        val account = accountKey(session)
        val queued = store.queue.state(account)
        val resolved = queued?.let { request.resolved(it.ids) } ?: request
        val kept = reads.kept(account, resolved)
        return views.project(account, resolved, kept.response, kept.acknowledged, queued)
    }

    /** Whether the process counts itself without a connection. */
    internal suspend fun isOffline(): Boolean = state.locked { state.connectivity.offline }

    /**
     * Reads [request] from the server with [transmit] whatever is kept of it, and keeps or forgets what it answers as
     * any read does.
     */
    internal suspend fun readKept(
        session: StoredSession,
        request: ApiRequest,
        transmit: suspend (ApiRequest) -> ApiResponse,
    ): ApiResponse = reads.refresh(accountKey(session), request, transmit)

    /** Where the change signals stand now, to tell what was read since ([readSince]). */
    internal suspend fun mark(): FreshnessStamp = state.locked { state.freshness.signal }

    /** Whether the answer kept for [key] was asked for after [mark]. */
    internal suspend fun readSince(account: String, key: String, mark: FreshnessStamp): Boolean =
        state.locked { state.freshness.sentSince(account, key, mark) }

    /**
     * The item [itemId] of [account] is in the tenant [to] now and was in [from]: what waits for the server and the
     * page kept of it are shown there, and the windows are told. It does not wait for a page under way, as it may run
     * inside that page's own request.
     */
    internal suspend fun itemMoved(account: String, itemId: String, from: String?, to: String?) {
        writes.moved(account, itemId, from, to)
    }

    /**
     * The shared project of the space [space] came back to the tenant [to]: what the device keeps of the space goes
     * there ([OfflineStore.moveSpace]).
     */
    internal suspend fun moveSpace(account: String, space: String, to: String?, projectId: String) {
        writes.moveSpace(account, space, to, projectId)
        state.signal()
    }

    /** Runs [block] behind the caller, in the scope of the layer. */
    internal fun launch(block: suspend () -> Unit) {
        scope.launch { block() }
    }

    /** A request outside the offline set got [response]; whether any answer came tells whether the server is reached. */
    internal suspend fun observed(response: ApiResponse) {
        state.answered(response)
    }

    /** A write of a window succeeded; the window announces it itself, so nothing is emitted. */
    internal suspend fun wrote() {
        state.locked {
            state.freshness.wrote()
            state.connectivity.offline = false
        }
        state.signal()
    }

    /**
     * The sync socket of a window connected: the server is reached, and [change] is what the server changed meanwhile,
     * [KeptChange.Everything] when that is unknown, and [inSpaces] what it changed in each space ([KeptChange.InSpace]).
     */
    internal suspend fun connected(
        change: KeptChange = KeptChange.Everything,
        inSpaces: List<KeptChange> = emptyList(),
    ) {
        state.stale(change, store.answers)
        inSpaces.forEach { state.stale(it, store.answers) }
        state.connected()
        state.signal()
        warmups.due()
        writes.replaySoon()
        captures.sendSoon()
    }

    /**
     * A window starts: its [warmup] reads the offline set ahead of the screens from now on, once the queue replayed,
     * and the captures that wait are sent.
     */
    fun warmUpWith(warmup: OfflineWarmup) {
        warmups.register(warmup)
        writes.replaySoon()
        captures.sendSoon()
    }

    /**
     * Sends the Inbox captures that wait now, through the layer's sender, or joins the round under way; answers
     * whether no capture of the person signed in is left ([CaptureOutbox.send]). Cancelling it cancels the round when
     * no other trigger waits for it. For an entry without a window, such as an App Intent's `InboxCaptureSDK`, which
     * cannot wait for a window's triggers.
     */
    suspend fun sendCaptures(): Boolean = captures.send()

    /**
     * Whether an Inbox capture of the person signed in waits for the server ([CaptureOutbox.waits]); `false` when
     * nobody is signed in. For an entry without a window that decides whether to send them later, such as the Apple
     * app's background tasks.
     */
    suspend fun capturesWait(): Boolean = captures.waits()

    /** The shared spaces the device keeps something of for [account]. */
    internal suspend fun keptSpaces(account: String): Set<String> = store.spaces.of(account)

    /**
     * What is known before `GET /api/spaces` goes out to the server for [account], to be handed to [keepSpaces] with
     * its answer. It counts as a change on the server that names what it changed, so a list asked for earlier that
     * arrives later is neither kept nor fresh.
     */
    internal suspend fun readingSpaces(account: String): Sent = reads.sendingAfterAChange(account, SPACES_KEY)

    /**
     * Keeps [answer], the list of the spaces that was read from the server as [sent] tells, as the answer of
     * `GET /api/spaces`. It neither ends an offline state nor tells the windows: the caller does what follows from it.
     */
    internal suspend fun keepSpaces(account: String, answer: ApiResponse.Success, sent: Sent) =
        reads.keep(account, SPACES_KEY, answer, sent)

    /**
     * Deletes what the device kept of each space of [spaces], which the person is not a member of any more: its kept
     * answers, the list of its members and its pages, its acknowledged writes and the refused texts of its pages, and
     * its place in the list of spaces kept; its queued writes are dropped, each but the text of a page counted as
     * refused ([OfflineWrites.forgetSpace]). It signals [keptMayHaveChanged], so what is planned from the kept answers
     * of a space is planned again without it.
     */
    internal suspend fun forgetSpaces(account: String, spaces: Set<String>) {
        spaces.forEach { writes.forgetSpace(account, it) }
        if (spaces.isNotEmpty()) state.signal()
    }

    /**
     * Deletes what the device kept of the mail and of the health records of the space [space] that the server says
     * [gone] may name. An answer of the space still on its way may name it too, so it is not kept.
     */
    internal suspend fun dropMail(account: String, space: String, gone: MailGone) {
        if (gone != MailGone.Named()) store.dropAnswersOnTheWay(account, space)
        store.purgeRecords(account, space, gone)
        store.purgeMail(account, space, gone)
    }

    /** Whether the device keeps mail or a health record of the space [space] ([OfflineStore.keepsMailOrRecords]). */
    internal suspend fun keepsMailOrRecords(account: String, space: String): Boolean =
        store.keepsMailOrRecords(account, space)

    /**
     * The sync socket of a window received a frame: [change] is what the server changed, and the server is reached, so
     * an offline state ends as it does for an answer.
     */
    internal suspend fun frameArrived(change: KeptChange = KeptChange.Everything) {
        state.stale(change, store.answers)
        state.reached()
        state.signal()
    }

    override suspend fun forgetFailures() {
        writes.forgetFailures()
    }

    override suspend fun retry(id: String) {
        writes.retry(id)
    }

    override suspend fun discard(id: String) {
        writes.forgetFailures(id)
    }

    /**
     * Removes everything kept, the queue included, as the session ended. The Inbox captures stay on the device until
     * the server created them; with nobody signed in none of them is counted.
     */
    suspend fun clear() {
        store.clear()
        writes.cleared()
        captures.cleared()
        state.locked { state.freshness.clear() }
    }

    /** Ends this process layer before a test copies or deletes its directory. */
    suspend fun closeForTesting() {
        scope.coroutineContext.job.cancelAndJoin()
    }

    companion object {
        @OptIn(ExperimentalAtomicApi::class)
        private val layers = AtomicReference<Map<String, OfflineLayer>>(emptyMap())

        /**
         * The layer of [directory] for the whole process: every window that keeps its data there shares it, so they
         * share one store, one freshness, one offline state and one queue. Its background work runs for as long as
         * the process.
         */
        @OptIn(ExperimentalAtomicApi::class)
        fun shared(directory: String): OfflineLayer {
            while (true) {
                val current = layers.load()
                current[directory]?.let { return it }
                val layer = OfflineLayer(OfflineStore(directory), CoroutineScope(SupervisorJob() + Dispatchers.Default))
                if (layers.compareAndSet(current, current + (directory to layer))) return layer
            }
        }
    }
}

/**
 * The kept answers of the reads of [OfflineLayer]: a fresh one, or any one while offline, answers at once. So does
 * one no write of this process made stale (one read from disk after a start, one older than
 * [KEPT_ANSWER_FRESH_FOR], or one a change on the server made stale): the request then goes out behind it
 * ([readAgain]), and when the server answers something else the windows are told, once for the answers that arrive
 * together. Otherwise the request goes out and its answer is settled ([settle]). An item's own read that gets no answer, a `5xx` or a `429`
 * and has no kept answer of its own is answered with the newest copy of the item that another kept answer holds
 * ([itemCopy]), so an item seen in a list opens, and reads back a write made to it, without a connection. Until the
 * app modules are loaded the kept answers of the databases an app module owns are neither answered nor used as a copy,
 * so such a read goes to the server alone, and what names such a database is left out of every other kept answer
 * ([UnloadedAppModules]). A process without a connection takes
 * the list the device kept as the loaded one ([adopted]), so it answers from the databases that list has on.
 */
@Suppress("TooManyFunctions") // The one place that decides what a read is answered from and what is kept of it.
private class KeptReads(
    private val store: OfflineStore,
    private val state: LayerState,
    private val scope: CoroutineScope,
) {
    private val unloaded = UnloadedAppModules(store)

    /** The reads on their way whose callers wait for the server, read and changed under [LayerState.locked]. */
    private val underWay = HashMap<SharedRead, Deferred<ReadAnswer>>()

    suspend fun answer(
        account: String,
        request: ApiRequest,
        transmit: suspend (ApiRequest) -> ApiResponse,
    ): ReadAnswer {
        val key = request.key()
        adopted(account, null)
        // Taken before the kept answer is read: the loaded list is stored after the answers of a switch it applies are
        // removed, so a read that finds the list loaded cannot be given an answer that the switch removed.
        val gate = gateOf(account, request)
        val kept = store.answers.answer(account, key)
            ?.let { answer -> if (gate == null) answer else gate.filter(request, answer) }
        val served = kept?.let {
            state.locked {
                when {
                    state.connectivity.offline -> Served(probe = state.connectivity.probeDue())
                    state.freshness.isFresh(account, key) -> Served(probe = false)
                    state.freshness.servesAtOnce(account, key) ->
                        Served(probe = false, readAgain = readingAgain.starts(account, key))
                    else -> null
                }
            }
        }
        if (kept != null && served != null) {
            if (served.probe) probe(account, key, request, transmit)
            if (served.readAgain) {
                val carrier = currentCoroutineContext()[ReadCarrier] ?: EmptyCoroutineContext
                readAgain(account, key, request, transmit, kept, carrier)
            }
            return ReadAnswer(kept.toResponse(), kept.acknowledged)
        }
        val sent = sending(account, key)
        return shared(SharedRead(account, request, sent)) {
            val response = transmit(request)
            val answered = if (adopted(account, response)) store.answers.answer(account, key) else kept
            settle(account, key, response, answered, sent) { itemCopy(account, request) }
        }
    }

    /**
     * The answer of [send], which runs in [scope] once for all who ask for [read] while it is under way: screens that
     * follow the same change ask for the same lists together. It goes on when the one who asked first leaves, so its
     * answer is kept for the next. Any signal since gives another [SharedRead], so nobody is given an answer that was
     * asked for before a change they know of.
     */
    private suspend fun shared(read: SharedRead, send: suspend () -> ReadAnswer): ReadAnswer {
        val carrier = currentCoroutineContext()[ReadCarrier] ?: EmptyCoroutineContext
        val answer = state.locked {
            underWay.getOrPut(read) {
                scope.async(carrier) {
                    try {
                        send()
                    } finally {
                        withContext(NonCancellable) { state.locked { underWay.remove(read) } }
                    }
                }
            }
        }
        return answer.await()
    }

    /**
     * Whether the process takes the list of the app modules the device kept as the loaded one: while it has no
     * connection, which is known before a read ([response] is `null`) or from the read that got no answer. The list is
     * read by the sync socket once it is connected, so a process that starts without a connection would hold back the
     * databases of every app module for good. The app modules the kept list has off stay hidden. The list the
     * connection returns with replaces it and applies a switch when it differs. The windows are told, as what they
     * showed left out the databases the gate held back, in [scope], so the read that adopted does not wait for them.
     */
    private suspend fun adopted(account: String, response: ApiResponse?): Boolean {
        val offline = if (response == null) {
            state.locked { state.connectivity.offline }
        } else {
            response is ApiResponse.Failure && response.status == null
        }
        val adopted = offline && unloaded.adoptKept(account)
        if (adopted) scope.launch { tellWindows() }
        return adopted
    }

    /** The app modules are the personal tenant's: what a space keeps is never held back for them. */
    private suspend fun gateOf(account: String, request: ApiRequest): ClosedDatabases? =
        if (request.space == null) unloaded.gate(account) else null

    /** The answer kept for [request], else a copy of the item it reads, else what a read without an answer is. */
    suspend fun kept(account: String, request: ApiRequest): ReadAnswer {
        val gate = gateOf(account, request)
        val kept = store.answers.answer(account, request.key())
            ?.let { answer -> if (gate == null) answer else gate.filter(request, answer) }
        return fallback(ApiResponse.Failure(FailureKind.UNAVAILABLE, null), kept) { itemCopy(account, request) }
    }

    /** Sends [request] and settles its answer ([settle]), without answering from what is kept. */
    suspend fun refresh(
        account: String,
        request: ApiRequest,
        transmit: suspend (ApiRequest) -> ApiResponse,
    ): ApiResponse {
        val key = request.key()
        val sent = sending(account, key)
        return transmit(request).also { settle(account, key, it, null, sent) }
    }

    /** What is known now, to be stored with the answer of the request of [key] that goes out. */
    private suspend fun sending(account: String, key: String) =
        sent(account, key, state.locked { state.freshness.signal })

    /** As [sending], after a change that makes every answer whose request is under way arrive stale. */
    suspend fun sendingAfterAChange(account: String, key: String) = sent(
        account,
        key,
        state.locked {
            state.freshness.namedChange()
            state.freshness.signal
        },
    )

    private suspend fun sent(account: String, key: String, signal: FreshnessStamp) =
        Sent(signal, store.clearedNow(keptSpaceOf(key)), store.queue.state(account)?.acknowledged ?: 0)

    /** Keeps [response] for [key], fresh unless a change followed [sent] or it could not be kept. */
    suspend fun keep(account: String, key: String, response: ApiResponse.Success, sent: Sent) {
        val answer = KeptAnswer(response.status, response.body, response.etag, sent.acknowledged)
        val keeps = store.answers.keep(account, key, answer, sent.clears, sent.signal.named)
        state.locked {
            if (keeps) state.freshness.kept(account, key, sent.signal) else state.freshness.unkept(account, key)
        }
    }

    /**
     * Keeps or forgets what [response] answered for [key]; a request that got no answer, a `5xx` or a `429` returns
     * [kept], else [copy], else the failure. A request that went out before the answers were cleared
     * ([OfflineStore.clearAnswers]) is returned but not kept, as it may hold what the clear removed. What is
     * returned names the acknowledged writes its answer may lack ([ReadAnswer]).
     */
    private suspend fun settle(
        account: String,
        key: String,
        response: ApiResponse,
        kept: KeptAnswer?,
        sent: Sent,
        copy: suspend () -> ApiResponse? = { null },
    ): ReadAnswer = when (response) {
        is ApiResponse.Success -> {
            keep(account, key, response, sent)
            state.reached()
            ReadAnswer(response, sent.acknowledged)
        }
        is ApiResponse.Failure -> when {
            response.status == null -> {
                state.answered(response)
                fallback(response, kept, copy)
            }
            // Asked before the kind: a moved item is not one to answer from what is kept.
            response.status == NOT_FOUND_STATUS || response.itemMoved() != null -> {
                // Before the answer itself is forgotten: it may tell what else is of the same conversation.
                if (response.status == NOT_FOUND_STATUS) {
                    purgeMissing(account, key)
                }
                store.answers.forget(account, key)
                state.locked { state.freshness.forgot(account, key) }
                state.reached()
                ReadAnswer(response, sent.acknowledged)
            }
            response.kind == FailureKind.UNAVAILABLE -> {
                state.reached()
                fallback(response, kept, copy)
            }
            else -> {
                state.reached()
                ReadAnswer(response, sent.acknowledged)
            }
        }
    }

    private suspend fun purgeMissing(account: String, key: String) {
        itemGoneByNotFound(key)?.let { (space, gone) -> store.purgeRecords(account, space, gone) }
        mailGoneByNotFound(key)?.let { (space, gone) -> store.purgeMail(account, space, gone) }
    }

    /**
     * [kept], else [copy], else [response]. A copy may predate every acknowledged write, so it is shown with all of
     * them; they apply to an answer that already holds them without changing it.
     */
    private suspend fun fallback(
        response: ApiResponse,
        kept: KeptAnswer?,
        copy: suspend () -> ApiResponse?,
    ): ReadAnswer {
        if (kept != null) return ReadAnswer(kept.toResponse(), kept.acknowledged)
        return ReadAnswer(copy() ?: response, 0)
    }

    /**
     * Sends [request] in [scope] behind [kept], which was answered at once, and again while [ReadingAgain.goesOn]
     * says so; an answer other than the one before it tells the windows ([tellWindows]).
     */
    private fun readAgain(
        account: String,
        key: String,
        request: ApiRequest,
        transmit: suspend (ApiRequest) -> ApiResponse,
        kept: KeptAnswer,
        context: CoroutineContext = EmptyCoroutineContext,
    ) {
        scope.launch(context) {
            var goesOn = true
            try {
                var before = kept
                while (goesOn) {
                    val sent = sending(account, key)
                    val response = transmit(request)
                    settle(account, key, response, before, sent)
                    adopted(account, response)
                    val changed = when (response) {
                        is ApiResponse.Success -> response.body != before.body
                        is ApiResponse.Failure ->
                            response.status == NOT_FOUND_STATUS || response.itemMoved() != null
                    }
                    if (response is ApiResponse.Success) {
                        before = KeptAnswer(response.status, response.body, response.etag, sent.acknowledged)
                    }
                    if (changed) scope.launch { tellWindows() }
                    goesOn = state.locked { readingAgain.goesOn(account, key, response) }
                }
            } finally {
                if (goesOn) withContext(NonCancellable) { state.locked { readingAgain.ends(account, key) } }
            }
        }
    }

    /**
     * Tells the windows that what they show changed, once for every answer read again within [TELL_WINDOWS_AFTER],
     * without making anything kept stale: their reads then find the new answers fresh.
     */
    private suspend fun tellWindows() {
        val first = state.locked { (!telling).also { telling = true } }
        if (!first) return
        delay(TELL_WINDOWS_AFTER)
        // Told under the lock: an answer that arrives right after starts its own wait only once this one is done.
        state.locked {
            telling = false
            state.tellWindows()
        }
    }

    /** Sends [request] in [scope] to find out whether the server can be reached again. */
    private fun probe(
        account: String,
        key: String,
        request: ApiRequest,
        transmit: suspend (ApiRequest) -> ApiResponse,
    ) {
        scope.launch {
            try {
                val sent = sending(account, key)
                settle(account, key, transmit(request), null, sent)
            } finally {
                withContext(NonCancellable) { state.locked { state.connectivity.probeEnded() } }
            }
        }
    }

    /**
     * The newest copy of the item [request] reads on its own that a kept answer holds whole, with its `databaseId`, as
     * a `200`; `null` for any other read, when no kept answer holds the item and when its database is held back.
     * What names a database that is held back is left out of the copy.
     */
    private suspend fun itemCopy(account: String, request: ApiRequest): ApiResponse? = itemIdOf(request)?.let { id ->
        val gate = gateOf(account, request)
        store.answers.newestObject(account, id, request.space, whole = true)
            ?.let { copy -> if (gate == null) copy else gate.filter(copy) }
            ?.let { copy -> ApiResponse.Success(OK_STATUS, copy.toString()) }
    }

    /** The requests going out behind an answer given at once, and whether the windows are about to be told. */
    private val readingAgain = ReadingAgain(state)
    private var telling = false

    private class Served(val probe: Boolean, val readAgain: Boolean = false)
}

/** The requests of [KeptReads] that go out behind an answer given at once; used inside [LayerState.locked] only. */
private class ReadingAgain(private val state: LayerState) {
    /** Each request that is out, and whether a read asked for it once more since it went out. */
    private val askedMeanwhile = HashMap<String, Boolean>()

    /** Whether the request for [key] goes out now, as it is not out yet. */
    fun starts(account: String, key: String): Boolean =
        askedMeanwhile.put(freshnessKey(account, key), freshnessKey(account, key) in askedMeanwhile) == null

    /**
     * Whether the request for [key] that just got [response] goes out once more: a read asked for it while it was
     * out, and a change since it went out left its answer stale. That read was given the answer from before the
     * change, and nothing else would tell its window of the change. Otherwise the request is over.
     */
    fun goesOn(account: String, key: String, response: ApiResponse): Boolean {
        val asked = askedMeanwhile.put(freshnessKey(account, key), false) == true
        val stale = state.freshness.servesAtOnce(account, key) && !state.freshness.isFresh(account, key)
        val goesOn = response is ApiResponse.Success && asked && stale
        if (!goesOn) ends(account, key)
        return goesOn
    }

    fun ends(account: String, key: String) {
        askedMeanwhile.remove(freshnessKey(account, key))
    }
}

/**
 * What was known when a request went out: the change signals it followed, how often what it asks for was cleared
 * ([OfflineStore.clearedOf]) and how many queued writes the server had acknowledged.
 */
internal data class Sent(val signal: FreshnessStamp, val clears: Long, val acknowledged: Long)

/** A read and what was known when it was asked for: two that are equal get the same answer. */
private data class SharedRead(val account: String, val request: ApiRequest, val sent: Sent)

/**
 * An answer of a read of the offline set, and how many queued writes the server had acknowledged when its request went
 * out: the acknowledged writes after those are shown in it.
 */
internal class ReadAnswer(val response: ApiResponse, val acknowledged: Long)

/** How long the answers read again behind those given at once are gathered before the windows are told. */
private val TELL_WINDOWS_AFTER: Duration = 150.milliseconds

private fun freshnessKey(account: String, key: String) = "$account\n$key"

/**
 * What the reads and the writes of [OfflineLayer] share: the freshness of the kept answers, whether the process is
 * offline, and the flow that tells the windows. [freshness] and [connectivity] are used inside [locked] only.
 * [onReachedAgain] runs when an answer or a connect ended the offline state.
 */
internal class LayerState(timeSource: TimeSource) {
    private val lock = Mutex()
    val freshness = Freshness(timeSource)
    val connectivity = Connectivity(timeSource)
    private val mutableChanges = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    val changes: Flow<Unit> = mutableChanges.asSharedFlow()
    private val mutableSignals = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    val signals: Flow<Unit> = merge(changes, mutableSignals)
    var onReachedAgain: () -> Unit = {}

    /** Tells an owner without a window that what is kept may be stale, without telling the windows. */
    fun signal() {
        mutableSignals.tryEmit(Unit)
    }

    suspend fun <T> locked(block: () -> T): T = lock.withLock { block() }

    /**
     * A write the device kept reached the server or was refused, changing what every window shows: the kept answers
     * turn stale, a read waits for the server so it shows that, and the windows are told.
     */
    suspend fun changed() {
        locked { freshness.wrote() }
        mutableChanges.tryEmit(Unit)
    }

    /**
     * A queued write was acknowledged or refused: the kept answers turn stale but are still answered at once, as they
     * show the acknowledged write ([QueuedViews]) and no longer the refused one, and their requests go out behind them;
     * the windows are told.
     */
    suspend fun settled() {
        locked { freshness.changed() }
        mutableChanges.tryEmit(Unit)
    }

    /** Tells the windows that what they show changed, leaving what is kept fresh as it is. */
    fun tellWindows() {
        mutableChanges.tryEmit(Unit)
    }

    /**
     * A request got [response]: without an answer the process is offline, with one an offline state ends. One that was
     * held back says nothing of the server.
     */
    suspend fun answered(response: ApiResponse) {
        if (response.isHeldBack()) return
        if (response is ApiResponse.Failure && response.status == null) {
            locked { connectivity.offline = true }
        } else {
            reached()
        }
    }

    /** The server answered: an offline state ends, the kept answers turn stale and the windows are told. */
    suspend fun reached() {
        val ended = locked {
            val wasOffline = connectivity.offline
            if (wasOffline) {
                connectivity.offline = false
                freshness.changed()
            }
            wasOffline
        }
        if (ended) {
            mutableChanges.tryEmit(Unit)
            onReachedAgain()
        }
    }

    /**
     * A socket connected: an offline state ends, the kept answers turn stale and the windows are told. Online, the
     * caller made stale what the server changed meanwhile.
     */
    suspend fun connected() {
        val wasOffline = locked {
            connectivity.offline.also { wasOffline ->
                if (wasOffline) freshness.changed()
                connectivity.offline = false
            }
        }
        if (wasOffline) mutableChanges.tryEmit(Unit)
    }
}

/**
 * Makes stale what [change] may affect of the answers kept in [answers]. The fresh answers are listed under the lock
 * that starts the change, so an answer whose request went out before it is not taken as fresh when it arrives
 * ([Freshness.namedChange]); which of them it affects is decided outside it, as that may read their bodies from the
 * disk.
 */
private suspend fun LayerState.stale(change: KeptChange, answers: KeptAnswers) {
    when (change) {
        KeptChange.Everything -> locked { freshness.changed() }
        is KeptChange.Naming, is KeptChange.InSpace -> {
            val fresh = locked { freshness.namedChange() }
            val affected = fresh.filter { (account, key) -> change.affects(key) { answers.answer(account, key)?.body } }
            locked { affected.forEach { (account, key) -> freshness.staled(account, key) } }
        }
    }
}

/**
 * How many change signals, and of them how many writes, a process had seen when a request went out, and how many
 * changes that named what they changed.
 */
internal data class FreshnessStamp(val changes: Long, val writes: Long, val named: Long = 0)

/** An answer this process kept: whose and of what, the change signals its request went out after, and when. */
private class KeptAt(val account: String, val key: String, val sentAt: FreshnessStamp, val at: TimeMark) {
    /** Whether no change signal other than [signal]'s named changes followed it and it is recent enough. */
    fun followedNoChange(signal: FreshnessStamp): Boolean =
        sentAt.changes == signal.changes && sentAt.writes == signal.writes && at.elapsedNow() < KEPT_ANSWER_FRESH_FOR
}

/**
 * When each answer of this process was kept: the change signals its request went out after and the time it arrived.
 * An answer is fresh while no change signal followed and [KEPT_ANSWER_FRESH_FOR] has not passed. A change signal is
 * either a change on the server ([changed]: a frame, a connect, reaching the server again) or a write that went to the
 * server ([wrote]), which is a change too. A change on the server that names what it changed makes stale only the
 * answers it affects ([namedChange], [staled]).
 */
@Suppress("TooManyFunctions") // The one record of what is fresh: each signal and each question about it is one.
internal class Freshness(private val timeSource: TimeSource) {
    var signal = FreshnessStamp(changes = 0, writes = 0)
        private set
    private val kept = HashMap<String, KeptAt>()
    private val unkept = HashSet<String>()

    /** The answers a change that named what it changed made stale; any other change makes every answer stale. */
    private val staledByName = HashSet<String>()

    fun changed() {
        signal = signal.copy(changes = signal.changes + 1)
        staledByName.clear()
    }

    fun wrote() {
        signal = signal.copy(changes = signal.changes + 1, writes = signal.writes + 1)
        staledByName.clear()
    }

    /**
     * Starts a change on the server that names what it changed, and answers the fresh answers, by account and key,
     * that it may make stale ([staled]). An answer whose request went out before it and arrives after it is never fresh
     * ([kept]), as it may predate the change.
     */
    fun namedChange(): List<Pair<String, String>> {
        signal = signal.copy(named = signal.named + 1)
        return kept
            .filter { (freshnessKey, entry) -> freshnessKey !in staledByName && entry.followedNoChange(signal) }
            .values.map { it.account to it.key }
    }

    /** The answer of [key] turned stale through a change that named it ([namedChange]). */
    fun staled(account: String, key: String) {
        val freshnessKey = freshnessKey(account, key)
        if (freshnessKey in kept) staledByName.add(freshnessKey)
    }

    fun kept(account: String, key: String, sentAt: FreshnessStamp) {
        val freshnessKey = freshnessKey(account, key)
        unkept.remove(freshnessKey)
        kept[freshnessKey] = KeptAt(account, key, sentAt, timeSource.markNow())
        if (sentAt.named == signal.named) staledByName.remove(freshnessKey) else staledByName.add(freshnessKey)
    }

    /** The answer of [key] arrived but could not be kept: the answer kept before it is never served online again. */
    fun unkept(account: String, key: String) {
        kept.remove(freshnessKey(account, key))
        staledByName.remove(freshnessKey(account, key))
        unkept.add(freshnessKey(account, key))
    }

    /** Whether the answer of [key] this process kept was asked for after the change signals of [mark]. */
    fun sentSince(account: String, key: String, mark: FreshnessStamp): Boolean =
        kept[freshnessKey(account, key)]?.sentAt?.let { it.changes >= mark.changes && it.named >= mark.named } == true

    fun forgot(account: String, key: String) {
        kept.remove(freshnessKey(account, key))
        staledByName.remove(freshnessKey(account, key))
        unkept.remove(freshnessKey(account, key))
    }

    fun isFresh(account: String, key: String): Boolean {
        val freshnessKey = freshnessKey(account, key)
        return freshnessKey !in staledByName && kept[freshnessKey]?.followedNoChange(signal) == true
    }

    /**
     * Whether a kept answer that is not fresh may still be given at once, its request going out behind it: when no write
     * went to the server after its request went out (only time or a change on the server made it stale), or, for one
     * this process has not kept (it was read from disk), when this process has written nothing yet. After a write the
     * read waits, so it shows the write. An answer that arrived but could not be kept is never served at once: the
     * kept one is older.
     */
    fun servesAtOnce(account: String, key: String): Boolean {
        val freshnessKey = freshnessKey(account, key)
        val sentAt = kept[freshnessKey]?.sentAt
        return when {
            freshnessKey in unkept -> false
            sentAt == null -> signal.writes == 0L
            else -> sentAt.writes == signal.writes
        }
    }

    fun clear() {
        kept.clear()
        unkept.clear()
        staledByName.clear()
    }
}

/** Whether the process is offline, and when the last probe went out. */
internal class Connectivity(private val timeSource: TimeSource) {
    private val mutableOffline = MutableStateFlow(false)

    /** [offline] as it changes. */
    val offlineChanges: StateFlow<Boolean> = mutableOffline.asStateFlow()

    var offline: Boolean
        get() = mutableOffline.value
        set(value) {
            mutableOffline.value = value
        }
    private var lastProbe: TimeMark? = null
    private var probing = false

    /** Whether a probe may go out now; marks it as going out. */
    fun probeDue(): Boolean {
        val last = lastProbe
        if (probing || (last != null && last.elapsedNow() < OFFLINE_PROBE_EVERY)) return false
        probing = true
        lastProbe = timeSource.markNow()
        return true
    }

    fun probeEnded() {
        probing = false
    }
}

@OptIn(ExperimentalTime::class)
private fun currentInstant(): String = Clock.System.now().toString()

@OptIn(ExperimentalUuidApi::class)
private fun randomId(): String = Uuid.random().toString()
