package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.ChangeKind
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlin.concurrent.atomics.AtomicBoolean
import kotlin.concurrent.atomics.AtomicInt
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.concurrent.atomics.fetchAndIncrement
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

/**
 * How long a write made while others wait, and the server can be reached, waits for its own answer, and how long a
 * request that goes out last waits for everything before it ([OfflineWrites.allSent]).
 */
internal val QUEUED_WRITE_WAIT: Duration = 10.seconds

/** How often one read or one page follows an item that moved before it waits for a later try. */
internal const val MAX_FOLLOWED_MOVES = 3

/** What the server leaves out of a change of an item that left its space: the values of a member of the space. */
private val SPACE_ONLY_KEYS = setOf(WorkKeys.ASSIGNEES, WorkKeys.RESPONSE, WorkKeys.TIMELINE_VISIBILITY)

/** A queued write the server answers with a server error or a throttle this often is dropped. */
internal const val MAX_QUEUED_WRITE_ATTEMPTS = 8

private const val RETRY_BASE_MILLIS = 1_000L
private const val RETRY_MAX_MILLIS = 60_000L
private const val RETRY_CAPPED_ATTEMPT = 6
private const val UNAUTHORIZED_STATUS = 401
private const val FORBIDDEN_STATUS = 403
private const val NOT_FOUND_STATUS = 404
private const val CONFLICT_STATUS = 409
private const val NO_CONTENT_STATUS = 204
private const val IDEMPOTENCY_KEY_HEADER = "Idempotency-Key"

/** The segment of a queued write's path that names the item it is made to (`/api/items/:id`, `/api/tasks/:id/…`). */
private const val PATH_ITEM_SEGMENT = 3

/**
 * Sends what the device keeps: [session] is the session signed in now and [account] names it, both `null` when there
 * is none. [send] sends a request and [upload] sends [RawBody] as the raw body of a `POST`, each only with the session
 * of the account it is called for: once that account is not signed in any more nothing goes out, and the answer is
 * held back ([isHeldBack]).
 */
internal interface QueueSender {
    fun account(): String?

    fun session(): StoredSession?

    suspend fun send(account: String, request: ApiRequest): ApiResponse

    suspend fun upload(account: String, path: String, body: RawBody): ApiResponse
}

/** How many writes wait for the server and which the server refused, for the account signed in. */
internal data class QueueStatus(val waiting: Int, val failures: List<QueuedWriteFailure>)

/**
 * The time a queued write is stamped with, the jitter of its retries and the device's day queued writes are shown
 * against; tests fix all three.
 */
internal class QueueClock(val now: () -> String, val random: () -> Double, val today: () -> String)

/**
 * The delay before the next replay after the [attempt]-th that the server could not act on (0 after the first): its
 * ceiling doubles from 1 s up to 60 s, and the delay is jittered between the 1 s floor and that ceiling.
 */
internal fun nextReplayDelayMillis(attempt: Int, random: () -> Double): Long {
    val doubled = if (attempt >= RETRY_CAPPED_ATTEMPT) RETRY_MAX_MILLIS else RETRY_BASE_MILLIS shl attempt
    val ceiling = minOf(RETRY_MAX_MILLIS, doubled)
    return RETRY_BASE_MILLIS + (random() * (ceiling - RETRY_BASE_MILLIS)).toLong()
}

/**
 * The writes of the offline set
 * (docs/adr/2026-12-16-mobile-the-device-answers-a-write-at-once-and-the-server-decides.md). A write of a route the
 * device shows from the queue ([QueuedRoute.shownAtOnce]) is queued in the account's queue ([KeptQueue]) and answered
 * at once, with or without a connection, unless its caller asks to wait for the answer ([ApiRequest.awaitsAnswer]): it
 * then waits as below, and a refusal that reaches it while it waits is not listed among the refused changes. A write of
 * any other queued route is sent directly while nothing is queued and
 * the process is not offline, and waits in the queue only when it gets no answer, a `5xx` or a `429`; while the process
 * is offline it is queued at once, and while other writes wait it is queued behind them and its caller waits up to
 * [QUEUED_WRITE_WAIT] for its own answer. So does a write of a space that is compared with the server's item, also when
 * nothing else waits, since only the queue compares. A write that waits answers what [QueuedAnswers] makes up.
 * [replayer] sends the queue.
 */
@Suppress("TooManyFunctions") // The one place that settles every state a queued write can come to.
internal class OfflineWrites(
    private val store: OfflineStore,
    private val scope: CoroutineScope,
    private val state: LayerState,
    private val clock: QueueClock,
    private val newId: () -> String,
) {
    private val waiters = QueueWaiters()
    private val mutableStatus = MutableStateFlow(QueueStatus(0, emptyList()))
    private val replayer = QueueReplayer(store, scope, state, waiters, clock) { mutableStatus.value = it.status() }

    /** The queue of the account signed in, as it changes. */
    val status: StateFlow<QueueStatus> = mutableStatus.asStateFlow()

    /**
     * Runs after every replay that finished, whatever started it: the note pages wait for the ids the queue maps, and
     * the warm-up reads what the replay wrote.
     */
    var afterReplay: suspend () -> Unit
        get() = replayer.afterRun
        set(value) {
            replayer.afterRun = value
        }

    /** The sender of the window attached last, which sends what the device keeps; `null` before any attached. */
    val sender: QueueSender? get() = replayer.current

    /** The window's [sender] sends what is queued from now on; whatever waits is replayed. */
    fun attach(sender: QueueSender) {
        replayer.sender(sender)
        replaySoon()
    }

    /**
     * Attaches [sender] as [attach] does only when no sender is attached yet, so an entry without a window never
     * takes over the sender of a window, whose `401` signs that window out; a window attached later replaces it.
     */
    fun attachIfNone(sender: QueueSender) {
        if (replayer.sender(sender, replace = false)) replaySoon()
    }

    /** Sends or queues [request], a write of [route] made with [session]; [transmit] sends it to the server. */
    suspend fun write(
        session: StoredSession,
        route: QueuedRoute,
        request: ApiRequest,
        transmit: suspend (ApiRequest) -> ApiResponse,
    ): ApiResponse {
        val account = accountKey(session)
        val made = if (route.createsId) newId() else null
        val key = made ?: if (route.keyed) newId() else null
        val prepared = key?.let { request.withIdempotencyKey(route, it) } ?: request
        val queued = store.queue.state(account)
        val offline = state.locked { state.connectivity.offline }
        return when {
            queued == null -> transmit(prepared)
            route.shownAtOnce && !prepared.awaitsAnswer ->
                enqueue(account, route, prepared, made, wait = false)
            prepared.awaitsAnswer -> enqueue(account, route, prepared, made, wait = !offline)
            queued.writes.isNotEmpty() || offline || prepared.comparedChange() != null ->
                enqueue(account, route, prepared, made, wait = !offline)
            else -> sendDirectly(account, route, prepared.resolved(queued.ids), made, transmit)
        }
    }

    /**
     * Returns once no write of the signed-in account waits, the process is offline, or [QUEUED_WRITE_WAIT] passed, so
     * a read the device does not keep goes out after the writes made before it and shows them when it can.
     */
    suspend fun drained() {
        withTimeoutOrNull(QUEUED_WRITE_WAIT) {
            combine(mutableStatus, state.connectivity.offlineChanges) { queue, offline ->
                queue.waiting == 0 || offline
            }.first { it }
        }
    }

    /**
     * Sends what [account] has waiting, for a request that goes out after all of it: the queue is replayed at once,
     * even while a backoff runs or the process is offline, and [writeTexts] writes the note texts that wait and answers
     * whether one still does. Answers the server's id of each id the device made once the queue as stored is empty and
     * no such text waits. It fails as unavailable when the server cannot be reached or that takes longer than
     * [QUEUED_WRITE_WAIT] in all, and as rejected when a write other than the text of a page was dropped meanwhile.
     * What it started goes on when its caller goes away.
     */
    suspend fun allSent(account: String, writeTexts: suspend () -> Boolean): RepositoryResult<Map<String, String>> {
        val refusedBefore = store.queue.state(account)?.let(::refusedChanges).orEmpty()
        return withTimeoutOrNull(QUEUED_WRITE_WAIT) {
            scope.async { replayer.replayFromNow() }.await()
            var answer: RepositoryResult<Map<String, String>>? = null
            while (answer == null) {
                val ended = replayer.ended.value
                val textWaits = store.queue.state(account)?.writes?.isNotEmpty() == true ||
                    scope.async { writeTexts() }.await()
                val queue = store.queue.state(account)
                answer = when {
                    queue == null -> RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
                    !refusedBefore.containsAll(refusedChanges(queue)) ->
                        RepositoryResult.Failure(FailureKind.REJECTED)
                    queue.writes.isEmpty() && !textWaits -> RepositoryResult.Content(queue.ids)
                    state.locked { state.connectivity.offline } -> RepositoryResult.Failure(FailureKind.UNAVAILABLE)
                    // A write that stays is sent again by the replay's own backoff; nothing else sends a text again.
                    queue.writes.isEmpty() -> null.also { delay(RETRY_BASE_MILLIS) }
                    else -> null.also { replayer.ended.first { it != ended } }
                }
            }
            answer
        } ?: RepositoryResult.Failure(FailureKind.UNAVAILABLE)
    }

    /** The refused writes of [queue] other than the texts of pages, by the ids of their failures. */
    private fun refusedChanges(queue: QueueState): Set<String> =
        queue.failures.filterNot { it.route == PAGE_TEXT_ROUTE || it.write?.isPageText() == true }
            .map { it.id }.toSet()

    /** Replays the queue now, or once more after the replay under way; [afterReplay] runs when it finished. */
    fun replaySoon() {
        scope.launch { replayer.run() }
    }

    /** Forgets the failure [id] recorded for the account signed in, or with  every one of them. */
    suspend fun forgetFailures(id: String? = null) {
        val account = replayer.account ?: return
        store.queue.forgetFailures(account, id)?.let { mutableStatus.value = it.status() }
    }

    /**
     * Queues the write of the failure [id] of the account signed in once more and replays the queue; what it changes
     * is shown again at once when its route is shown from the queue.
     */
    suspend fun retry(id: String) {
        val account = replayer.account ?: return
        val next = store.queue.retry(account, id, clock.now()) ?: return
        mutableStatus.value = next.status()
        state.settled()
        replaySoon()
    }

    /**
     * The person lost the space [space]: what the device keeps of it is removed ([OfflineStore.forgetSpace]), the writes
     * that wait for it included, and a caller that waits for one of those is answered not found. Once the session
     * ended this removes nothing and refuses nobody: a waiting caller takes the answer made up for it.
     */
    suspend fun forgetSpace(account: String, space: String) {
        val refusal = ApiResponse.Failure(FailureKind.NOT_FOUND, NOT_FOUND_STATUS)
        val doomed = store.queue.state(account)?.writes.orEmpty().filter { it.shownIn == space }
        // The callers that still wait get the refusal, so their writes are not listed.
        val claimed = mutableMapOf<String, CompletableDeferred<ApiResponse?>>()
        var lost = emptySet<String>()
        try {
            doomed.forEach { write -> waiters.claim(write.id)?.let { claimed[write.id] = it } }
            val (next, removed) =
                store.forgetSpace(account, space, FailureKind.NOT_FOUND, clock.now(), claimed.keys) ?: return
            lost = removed.toSet()
            mutableStatus.value = next.status()
            removed.forEach { waiters.complete(it, refusal) }
        } finally {
            // A write that was not removed is refused to nobody: its caller takes the answer made up for it.
            claimed.forEach { (id, answer) -> answer.complete(refusal.takeIf { id in lost }) }
        }
    }

    /**
     * The server refused [request], a save of [page] of a space, because the member is a viewer there:
     * the text leaves the page and is listed among the refused changes, from where it can be sent again against the
     * version it was written for ([KeptQueue.refusePageText]).
     */
    suspend fun refusePageText(account: String, page: KeptPage, request: ApiRequest) {
        val now = clock.now()
        // The text may have followed its page: the write keeps the address it was sent to.
        val moved = MovedTo(page.space).takeIf { page.space != request.space }
        val write = QueuedWrite.of(newId(), request, null, now).copy(movedTo = moved)
        val failure = store.failureOf(account, write, FailureKind.REJECTED, now)
        store.queue.refusePageText(account, page.itemId, page.space, page.base, failure)
            ?.let { mutableStatus.value = it.status() }
    }

    /**
     * The server does not have the item of the page of [itemId] in [space] any more: the page is removed, and a text
     * of it that the server never took is listed among the refused changes ([OfflineStore.losePage]).
     */
    suspend fun losePageText(account: String, itemId: String, space: String?) {
        store.losePage(account, itemId, space, clock.now())?.let { mutableStatus.value = it.status() }
    }

    /**
     * The item [itemId] is gone from the tenant [space]: it is removed from what the device keeps of it
     * ([OfflineStore.removeItem]). Answers whether anything was.
     */
    suspend fun removeItem(account: String, itemId: String, space: String?): Boolean {
        val (next, removed) = store.removeItem(account, itemId, space, clock.now()) ?: return false
        mutableStatus.value = next.status()
        return removed
    }

    /** Shows what waits of the item [itemId] in the tenant [to] it moved to from [from], and tells the windows. */
    suspend fun moved(account: String, itemId: String, from: String?, to: String?) {
        store.move(account, itemId, from, to)?.let { mutableStatus.value = it.status() }
        state.settled()
    }

    /** As [moved], for the space [space], whose shared project [projectId] came back to [to]. */
    suspend fun moveSpace(account: String, space: String, to: String?, projectId: String) {
        store.moveSpace(account, space, to, projectId)?.let { mutableStatus.value = it.status() }
        state.settled()
    }

    /** The store forgot every queue: nothing waits and nothing failed any more. */
    fun cleared() {
        mutableStatus.value = QueueStatus(0, emptyList())
    }

    private suspend fun sendDirectly(
        account: String,
        route: QueuedRoute,
        request: ApiRequest,
        made: String?,
        transmit: suspend (ApiRequest) -> ApiResponse,
    ): ApiResponse {
        val response = transmit(request)
        state.answered(response)
        if (response.waitsInQueue()) return enqueue(account, route, request, made, wait = false)
        // A stale version means the server holds what the device has not read: the next read waits for it.
        if (response is ApiResponse.Success || response.isStaleVersion()) state.locked { state.freshness.wrote() }
        if (response is ApiResponse.Success) state.signal()
        return response
    }

    private suspend fun enqueue(
        account: String,
        route: QueuedRoute,
        request: ApiRequest,
        made: String?,
        wait: Boolean,
    ): ApiResponse {
        val write = QueuedWrite.of(newId(), request, made, clock.now())
        val waiter = if (wait) waiters.register(write.id, request.awaitsAnswer) else null
        var answered: ApiResponse? = null
        var taken = false
        val appended = try {
            store.queue.append(account, write, request.shown).also { appended ->
                if (appended != null) {
                    mutableStatus.value = appended.status()
                    state.signal()
                    replaySoon()
                }
                if (appended != null && waiter != null) {
                    answered = withTimeoutOrNull(QUEUED_WRITE_WAIT) { waiter.await() }
                    // Taken off the waiters by an answer under way, the caller takes it.
                    if (answered == null && !waiters.remove(write.id)) answered = waiter.await()
                }
                taken = true
            }
        } finally {
            val untaken = waiter?.takeIf { request.awaitsAnswer && !taken }
            withContext(NonCancellable) { leave(account, write, untaken) }
        }
        return when {
            appended == null -> ApiResponse.Failure(FailureKind.UNAUTHORIZED, null)
            else -> answered ?: run {
                val queued = appended.writes.firstOrNull { it.id == write.id } ?: write
                store.madeUp(account, route, request, queued, appended)
            }
        }
    }

    /**
     * Takes the caller of [write] off the waiters. One that leaves before it took the answer claimed for it
     * ([untaken]) has a refusal, which left the queue unlisted, listed among the refused changes after all.
     */
    private suspend fun leave(account: String, write: QueuedWrite, untaken: CompletableDeferred<ApiResponse?>?) {
        val claimed = !waiters.remove(write.id)
        val refusal = untaken?.takeIf { claimed }?.await() as? ApiResponse.Failure ?: return
        val failure = store.failureOf(account, write, refusal.kind, clock.now())
        // Only a space that was lost answers not found for a write of it: nothing of its values stays then.
        val lostSpace = write.space != null && refusal.kind == FailureKind.NOT_FOUND
        store.queue.list(account, failure, lostSpace)?.let { mutableStatus.value = it.status() }
        state.signal()
    }
}

/**
 * What the device answers [request], a write of [route] queued as [write] in [queue], from what it keeps for [account]:
 * an answer that starts from a kept read ([QueuedAnswers.readOf]) also carries the writes to the same path that the
 * read does not show yet.
 */
private suspend fun OfflineStore.madeUp(
    account: String,
    route: QueuedRoute,
    request: ApiRequest,
    write: QueuedWrite,
    queue: QueueState,
): ApiResponse {
    val kept = QueuedAnswers.lookups(route, request).mapNotNull { id ->
        answers.newestObject(account, id, write.shownIn)?.let { id to it }
    }.toMap()
    val read = QueuedAnswers.readOf(route)?.let { answers.answer(account, it.copy(space = write.shownIn).key()) }
    val unshown = queue.settled.filter { it.seq > (read?.acknowledged ?: 0) }.map { it.write } + queue.writes
    val earlier = unshown.filter {
        it.id != write.id && it.method == write.method && it.path == write.path && it.shownIn == write.shownIn
    }
        .map { it.toRequest() }
    return QueuedAnswers.answer(route, request, write.newId, write.queuedAt, kept, parseJsonObject(read?.body), earlier)
}

/** The write being replayed and the account whose queue holds it, with whose session alone [send] sends. */
private class Replaying(
    val account: String,
    val write: QueuedWrite,
    private val sender: QueueSender,
    val ids: Map<String, String>,
) {
    suspend fun send(request: ApiRequest): ApiResponse = sender.send(account, request)

    /** The write with the server's ids; one of a relation names the target its person saw, where that is known. */
    fun request(): ApiRequest {
        val request = write.toRequest().resolved(ids)
        if (write.before == null || !request.setsRelation()) return request
        val seen = (write.over + write.before).resolvedValues(ids).values.singleOrNull()
        return if (seen == null) request else request.againstTarget(seen)
    }
}

/**
 * Sends the queue of the account signed in as a replay begins, one write at a time and in order, for the whole process: [run] while a
 * run is under way only asks it to run once more. Before a write is sent, every id the device made that the server
 * has answered is replaced by the server's id in its path, query and body; a write naming an id whose write was
 * dropped is dropped too. A write of a space is also compared with the item of the server ([ValueComparison]): when it
 * names a version or a target the server no longer has, and before it is sent when it names none. It goes out only while
 * the server holds what its person saw, and is refused whole otherwise. Each answer is decided by [replayOutcome];
 * every outcome that changes the queue makes the kept answers stale and tells every window, and a write that could not
 * be acted on is retried after [nextReplayDelayMillis]. When the replay stops before the queue is empty, every caller
 * that waits gets its made-up answer at once.
 */
@OptIn(ExperimentalAtomicApi::class)
internal class QueueReplayer(
    private val store: OfflineStore,
    private val scope: CoroutineScope,
    private val state: LayerState,
    private val waiters: QueueWaiters,
    private val clock: QueueClock,
    private val publish: (QueueState) -> Unit,
) {
    private val running = Mutex()
    private val again = AtomicBoolean(false)
    private val sender = AtomicReference<QueueSender?>(null)
    private val retry = AtomicReference<Job?>(null)
    private val unanswered = AtomicInt(0)

    /**
     * Stores [next] in place of the sender stored before, or, without [replace], only when none is stored; answers
     * whether it was stored.
     */
    fun sender(next: QueueSender, replace: Boolean = true): Boolean = if (replace) {
        sender.store(next)
        true
    } else {
        sender.compareAndSet(null, next)
    }

    val account: String? get() = current?.account()

    val current: QueueSender? get() = sender.load()

    private val mutableEnded = MutableStateFlow(0)

    /** How many replays ended so far, each with the queue empty or a write that stays in it. */
    val ended: StateFlow<Int> = mutableEnded.asStateFlow()

    /** Runs after every [run] that replayed, once its replay finished; a [run] that found one under way leaves it. */
    var afterRun: suspend () -> Unit = {}

    /**
     * Replays until the queue is empty, the server cannot act on the first write or nobody is signed in, then runs
     * [afterRun]. While a replay is under way it only asks that one to run once more, and that one runs [afterRun].
     */
    suspend fun run() {
        if (replay()) afterRun()
    }

    /**
     * Replays as [run] does and returns once a replay that began after this call has ended, whoever ran it; it does
     * not wait for [afterRun].
     */
    suspend fun replayFromNow() {
        do {
            if (replay()) scope.launch { afterRun() }
            // Another caller's replay under way takes over what was asked of it; it ends with the lock.
            running.withLock { }
        } while (again.load())
    }

    /** Whether this call replayed; `false` when a replay under way was asked to run once more. */
    private suspend fun replay(): Boolean {
        again.store(true)
        var replayed = false
        while (again.load() && running.tryLock()) {
            try {
                while (again.compareAndSet(expectedValue = true, newValue = false)) {
                    replayAll()
                    mutableEnded.update { it + 1 }
                }
                replayed = true
            } finally {
                running.unlock()
            }
        }
        return replayed
    }

    private suspend fun replayAll() {
        val sender = sender.load() ?: return
        val account = sender.account() ?: return
        var goesOn = true
        while (goesOn) goesOn = step(account, sender)
    }

    /** Replays the first write of the queue of [account]; whether another one may follow. */
    private suspend fun step(account: String, sender: QueueSender): Boolean {
        val queued = store.queue.state(account)?.also(publish)
        val write = queued?.writes?.firstOrNull()
        val failed = write?.let { queued.droppedNamedBy(it) }
        return when {
            queued == null || write == null -> false
            failed != null -> drop(Replaying(account, write, sender, queued.ids), failed, null)
            else -> {
                val replaying = Replaying(account, write, sender, queued.ids)
                val request = replaying.request()
                val goesOn = if (write.before != null && !request.isConditional()) {
                    readAndSend(replaying, request, answered = false)
                } else {
                    settle(replaying, request, replaying.send(request), retried = false)
                }
                if (goesOn) unanswered.store(0) else waiters.releaseAll()
                goesOn
            }
        }
    }

    private suspend fun settle(
        replaying: Replaying,
        request: ApiRequest,
        response: ApiResponse,
        retried: Boolean,
        unseen: Set<String> = emptySet(),
        /** Whether the write went out on a version of its item that held no one else's change. */
        alone: Boolean = true,
    ): Boolean {
        state.answered(response)
        val write = replaying.write
        return when (val outcome = replayOutcome(request, response, retried)) {
            is ReplayOutcome.Done -> {
                val serverId = write.newId?.let { createdId(request, outcome.answer.body) }
                val movedTo = outcome.answer.movedTo
                // What the server stored is read as the tenant that answered has it.
                val answering = if (movedTo == null) request else request.copy(space = movedTo.space)
                val personal = request.space == null && answering.space == null
                val left = answering.versionLeft(outcome.answer, personal, alone)
                val stored = answering.stored(outcome.answer).copy(movedTo = movedTo, left = left)
                store.queue.complete(replaying.account, write, serverId, stored, unseen)?.let(publish)
                waiters.complete(write.id, outcome.answer)
                state.settledOrChanged(write)
                true
            }
            is ReplayOutcome.Stays -> keepOrStop(replaying, outcome, response)
            ReplayOutcome.StaleVersion -> readAndSend(replaying, request, answered = true)
            is ReplayOutcome.Refused -> drop(replaying, outcome.kind, response)
        }
    }

    /**
     * Reads the item of a write refused as stale ([answered]), or of one of a space that names nothing it replaces and
     * was not sent yet, and sends the write against what was read. A change of the personal tenant goes out on the
     * current version whatever the item holds; a compared one only when no other member wrote what it replaces, and is
     * refused otherwise with the server's values. A change of the personal tenant whose item is in a space now is
     * compared with what the own acknowledged writes left of it ([ReadBack]). An item that moved is read where it is now, and the write still goes
     * to its own address.
     */
    private suspend fun readAndSend(replaying: Replaying, request: ApiRequest, answered: Boolean): Boolean {
        val (reading, current) = ReadBack.read(request, replaying::send)
        val outcome = replayOutcome(reading, current, retried = true)
        // A read without an answer does not make the process offline when the change just answered: flipping the state
        // back and forth would start a replay at once each time the change is answered again.
        if (!answered || outcome != ReplayOutcome.Unanswered) state.answered(current)
        val item = (current as? ApiResponse.Success)?.let { parseJsonObject(it.body) }
        val own = store.queue.state(replaying.account).acknowledgedOf(replaying.write.itemId(replaying.ids))
        val back = ReadBack(request, reading, replaying.write, item, own)
        val comparison = item?.takeIf { back.compared }?.let {
            val day = store.spaceDay(replaying.account, reading.space, clock.now())
            ValueComparison(back.comparing, back.write, replaying.ids, it, day)
        }
        val replaced = back.replaced(comparison)
        val resent = back.resent(comparison)
        return when {
            outcome is ReplayOutcome.Stays -> keepOrStop(replaying, outcome, current)
            item != null && replaced.isNotEmpty() -> {
                val values = store.refusedValues(replaying.account, back.comparing, item, replaced)
                val refusal = ApiResponse.Failure(FailureKind.REJECTED, CONFLICT_STATUS)
                drop(replaying, FailureKind.REJECTED, refusal) {
                    // Sent again, it is compared with what the person is shown here.
                    val seen = if (back.joined) it.write?.copy(before = back.write.before) else it.write
                    it.copy(write = seen, replaced = replaced, values = values)
                }
            }
            resent != null -> {
                val found = back.found(comparison)
                settle(replaying, resent, replaying.send(resent), retried = true, found, back.alone())
            }
            back.compared && outcome is ReplayOutcome.Refused -> drop(replaying, outcome.kind, current)
            else -> drop(replaying, FailureKind.REJECTED, null)
        }
    }

    /** The write stays: it is retried later, counted when the server answered with an error, or the replay stops. */
    private suspend fun keepOrStop(replaying: Replaying, outcome: ReplayOutcome.Stays, response: ApiResponse): Boolean {
        val write = replaying.write
        if (outcome != ReplayOutcome.Unanswered) unanswered.store(0)
        return when (outcome) {
            ReplayOutcome.Unanswered ->
                false.also { scope.replayLater(unanswered.fetchAndIncrement(), clock.random, retry, this::run) }
            ReplayOutcome.ServerError -> if (write.attempts + 1 >= MAX_QUEUED_WRITE_ATTEMPTS) {
                drop(replaying, FailureKind.UNAVAILABLE, response)
            } else {
                store.queue.attempted(replaying.account, write)?.let(publish)
                false.also { scope.replayLater(write.attempts + 1, clock.random, retry, this::run) }
            }
            ReplayOutcome.SessionRefused -> false
        }
    }

    /**
     * Drops the write with a failure of [kind], to which [adding] adds what is known of it besides; its caller, if it
     * still waits, gets [response]. Always goes on.
     */
    private suspend fun drop(
        replaying: Replaying,
        kind: FailureKind,
        response: ApiResponse?,
        adding: (QueuedWriteFailure) -> QueuedWriteFailure = { it },
    ): Boolean {
        // As it is queued now: it may have moved since it was taken.
        val write = store.queue.state(replaying.account)?.writes?.firstOrNull { it.id == replaying.write.id }
            ?: replaying.write
        // A 403 refuses the change, not the session that UNAUTHORIZED stands for.
        val forbidden = (response as? ApiResponse.Failure)?.status == FORBIDDEN_STATUS
        val reason = if (forbidden && kind == FailureKind.UNAUTHORIZED) FailureKind.REJECTED else kind
        val refusal = (response as? ApiResponse.Failure)?.inboxItemRefusal(HttpMethod.parse(write.method))
        val failure = store.failureOf(replaying.account, write, reason, clock.now()).copy(inboxItem = refusal)
        // Whether a caller still waits for this refusal is decided here, once.
        val claimed = waiters.claim(write.id)
        val answer = ApiResponse.Failure(reason, (response as? ApiResponse.Failure)?.status)
        var told: ApiResponse? = null
        try {
            store.queue.drop(replaying.account, write, adding(failure), record = claimed == null)?.let {
                publish(it)
                told = answer
            }
        } finally {
            claimed?.complete(told)
        }
        if (claimed == null) waiters.complete(write.id, response ?: ApiResponse.Failure(kind, null))
        state.settledOrChanged(write)
        return true
    }
}

/**
 * The failure of the refused [write], with the title and the change its [QueuedRoute] tells; the text of a page is a
 * change of its item, called what a kept answer calls it.
 */
private suspend fun OfflineStore.failureOf(
    account: String,
    write: QueuedWrite,
    kind: FailureKind,
    at: String,
): QueuedWriteFailure {
    val kept = segment(write.path, PATH_ITEM_SEGMENT)?.let { id ->
        answers.newestObject(account, id, write.shownIn)?.let { id to it }
    }
    if (write.isPageText()) {
        return QueuedWriteFailure(PAGE_TEXT_ROUTE, kind, at, write, kept?.second?.titleOf(), ChangeKind.CHANGED)
    }
    val route = QueuedRoute.of(HttpMethod.parse(write.method), write.path)
    return QueuedWriteFailure(
        route = route?.template ?: write.method,
        kind = kind,
        at = at,
        write = write,
        title = route?.let { QueuedAnswers.title(it, write.toRequest(), listOfNotNull(kept).toMap()) },
        change = route?.change ?: ChangeKind.OTHER,
    )
}

/**
 * Tells what [write] reaching the server or being refused changed: the answers kept show a write of a route
 * [QueuedRoute.shownAtOnce] from the queue, so they are still answered at once ([LayerState.settled]); for any other
 * route a read waits for the server to show it ([LayerState.changed]).
 */
private suspend fun LayerState.settledOrChanged(write: QueuedWrite) {
    if (QueuedRoute.of(HttpMethod.parse(write.method), write.path)?.shownAtOnce == true) settled() else changed()
}

/**
 * Runs [run] after the delay of the [attempt]-th retry, in place of a retry scheduled before it. A retry that is still
 * waiting is cancelled; the replay an earlier retry started is not, so it cannot cancel itself when it fails again.
 */
@OptIn(ExperimentalAtomicApi::class)
private fun CoroutineScope.replayLater(
    attempt: Int,
    random: () -> Double,
    retry: AtomicReference<Job?>,
    run: suspend () -> Unit,
) {
    val scope = this
    val next = launch {
        delay(nextReplayDelayMillis(attempt, random))
        scope.launch { run() }
    }
    retry.exchange(next)?.cancel()
}

/** What an answer to a queued write does to it. */
internal sealed interface ReplayOutcome {
    /** The server acted on it (or a deleted item was gone already); [answer] is what its caller gets. */
    data class Done(val answer: ApiResponse.Success) : ReplayOutcome

    /** An answer that leaves the write queued. */
    sealed interface Stays : ReplayOutcome

    /** No answer: it stays and is sent again later, after a backoff that grows with each one in a row. */
    data object Unanswered : Stays

    /** A server error or a throttle: it stays, counted, until it is dropped after [MAX_QUEUED_WRITE_ATTEMPTS]. */
    data object ServerError : Stays

    /**
     * The session was refused, and the window forgets it and the queue with it, or the account of the queue is not
     * signed in any more ([isHeldBack]): nothing more of this queue is sent.
     */
    data object SessionRefused : Stays

    /** A `PATCH` against a version the item no longer has, or a write of a space against what it no longer holds. */
    data object StaleVersion : ReplayOutcome

    /** The server refused it: it is dropped. */
    data class Refused(val kind: FailureKind) : ReplayOutcome
}

/** The outcome of [response] to the queued [request]; [retried] tells that a stale version was already read again. */
internal fun replayOutcome(request: ApiRequest, response: ApiResponse, retried: Boolean): ReplayOutcome = when {
    response is ApiResponse.Success -> ReplayOutcome.Done(response)
    response !is ApiResponse.Failure -> ReplayOutcome.Refused(FailureKind.INVALID_DATA)
    response.isHeldBack() -> ReplayOutcome.SessionRefused
    // A read told that its item moved is asked again later; it is no failure of the server.
    response.status == null || response.itemMoved() != null -> ReplayOutcome.Unanswered
    response.kind == FailureKind.UNAVAILABLE -> ReplayOutcome.ServerError
    response.status == UNAUTHORIZED_STATUS -> ReplayOutcome.SessionRefused
    response.status == NOT_FOUND_STATUS && request.method == HttpMethod.Delete ->
        ReplayOutcome.Done(ApiResponse.Success(NO_CONTENT_STATUS, ""))
    response.status == CONFLICT_STATUS && !retried && request.isVersionedPatch() -> ReplayOutcome.StaleVersion
    else -> ReplayOutcome.Refused(response.kind)
}

/** The callers that wait for the answer to their queued write, by write id. */
internal class QueueWaiters {
    private class Waiter(val answer: CompletableDeferred<ApiResponse?>, val takesRefusal: Boolean)

    private val lock = Mutex()
    private val waiting = HashMap<String, Waiter>()

    /** A caller that [takesRefusal] shows it to the person itself, so the refused write is not listed. */
    suspend fun register(id: String, takesRefusal: Boolean): CompletableDeferred<ApiResponse?> =
        CompletableDeferred<ApiResponse?>().also { lock.withLock { waiting[id] = Waiter(it, takesRefusal) } }

    /**
     * The answer of the caller of [id] that takes its own refusal and still waits, taken off the waiters; the one who
     * claims it completes it. `null` when there is none.
     */
    suspend fun claim(id: String): CompletableDeferred<ApiResponse?>? =
        lock.withLock { waiting[id]?.takeIf { it.takesRefusal }?.also { waiting.remove(id) }?.answer }

    suspend fun complete(id: String, response: ApiResponse) {
        lock.withLock { waiting.remove(id) }?.answer?.complete(response)
    }

    /** Whether the caller of [id] still waited. */
    suspend fun remove(id: String): Boolean = lock.withLock { waiting.remove(id) != null }

    /** The replay stopped: every caller gets the answer made up for it at once instead of waiting on. */
    suspend fun releaseAll() {
        val released = lock.withLock { waiting.values.toList().also { waiting.clear() } }
        released.forEach { it.answer.complete(null) }
    }
}

private fun QueueState.status() = QueueStatus(writes.size, failures)

/** Whether [this] answer refuses a write made against a version the item no longer has. */
private fun ApiResponse.isStaleVersion(): Boolean = this is ApiResponse.Failure && status == CONFLICT_STATUS

/** Whether [this] answer means the write waits in the queue: no answer, a server error or a throttle. */
private fun ApiResponse.waitsInQueue(): Boolean =
    this is ApiResponse.Failure && (status == null || kind == FailureKind.UNAVAILABLE)

/**
 * A create or a [QueuedRoute.keyed] write without an `Idempotency-Key` gets [key] as its key, so a repeat after a lost
 * answer does nothing more.
 */
private fun ApiRequest.withIdempotencyKey(route: QueuedRoute, key: String): ApiRequest {
    val keyed = extraHeaders.any { (name, _) -> name.equals(IDEMPOTENCY_KEY_HEADER, ignoreCase = true) }
    if (!(route == QueuedRoute.CREATE_ITEM || route.keyed) || keyed) return this
    return copy(extraHeaders = extraHeaders + (IDEMPOTENCY_KEY_HEADER to key))
}

/**
 * How [request], the write [queued], goes out against the [item] that [reading] answered. A change queued in the
 * personal tenant whose item is in a space now is compared there. What is known of what the person saw is what the
 * [own] acknowledged writes of the item stored: it goes out where the server holds that, nothing or the same, and
 * whenever the item still has the version the last of them left.
 */
private class ReadBack(
    private val request: ApiRequest,
    private val reading: ApiRequest,
    queued: QueuedWrite,
    private val item: JsonObject?,
    private val own: Acknowledged,
) {
    val joined = request.space == null && reading.space != null
    val comparing = if (joined) request.copy(space = reading.space) else request
    val write = if (joined && queued.before == null) {
        queued.copy(before = own.stored(comparing.comparedChange()?.keys.orEmpty()))
    } else {
        queued
    }
    val compared = write.before != null

    /** Over another version than the person named or their own last one, the item holds what others wrote. */
    fun alone(): Boolean {
        val held = item?.text("version") ?: return false
        return held == own.version || held == request.namedVersion()
    }

    /**
     * The status key when the server held it already as the write sets it, so that the write did not store it. A change
     * that is not compared has no [comparison] to tell, and holds it whenever the item does.
     */
    fun found(comparison: ValueComparison?): Set<String> = comparison?.foundSet() ?: setOfNotNull(
        WorkKeys.STATUS.takeIf { key ->
            val sent = parseJsonObject(request.body)?.objectAt("properties")?.get(key)
            sent != null && item?.objectAt("properties")?.get(key)?.sameAs(sent) == true
        },
    )

    /** The server's values that [comparison] keeps the write from replacing. */
    fun replaced(comparison: ValueComparison?): Map<String, JsonElement> {
        val untouched = joined && own.version?.let { it == item?.text("version") } == true
        if (untouched) return emptyMap()
        val left = request.space != null && reading.space == null
        return comparison?.replaced().orEmpty() - (if (left) SPACE_ONLY_KEYS else emptySet())
    }

    /** The write to send, to the address it was made with; `null` when there is nothing to send it against. */
    fun resent(comparison: ValueComparison?): ApiRequest? = if (compared) {
        comparison?.conditional()?.copy(space = request.space)
    } else {
        item?.let(request::onVersionOf)
    }

    companion object {
        /** The item [request] writes, read in the space it is in by the moves the server answers. */
        suspend fun read(
            request: ApiRequest,
            send: suspend (ApiRequest) -> ApiResponse,
        ): Pair<ApiRequest, ApiResponse> {
            var reading = readingWrittenItem(request)
            var current = send(reading)
            var followed = 0
            while (followed < MAX_FOLLOWED_MOVES) {
                val moved = (current as? ApiResponse.Failure)?.itemMoved() ?: break
                reading = reading.copy(space = moved.to.space)
                current = send(reading)
                followed += 1
            }
            return reading to current
        }
    }
}
