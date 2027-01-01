package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.LoadOlderSempMessages
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempConversation
import cz.alldots.app.domain.SempMessageStatus
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.datetime.Instant

private const val FAST_POLL_MILLIS = 1_500L
private const val SLOW_POLL_MILLIS = 5_000L
private const val FAST_POLLS = 40
private const val MAX_POLLS = 160

/** What a chat screen holds and how it shows it: every change is a copy of [data], published as state. */
internal class SempThreadStore(
    val scope: CoroutineScope,
    initial: SempThreadData,
    private val publish: (SempThreadState) -> Unit,
) {
    var data: SempThreadData = initial
        private set

    /** Applies [transform] to what the screen is made of and shows the result. */
    fun change(transform: SempThreadData.() -> SempThreadData) {
        data = data.transform()
        publish(data.render())
    }

    /** Shows what is staged for the next message and which notices are closed. */
    fun take(kept: SempKept) =
        change { copy(attachments = kept.attachments, closedNotices = kept.closedNotices) }
}

/** Reads the thread, again and again while a reply is awaited, and the older messages on request. */
internal class SempThreadLoader(
    private val store: SempThreadStore,
    private val reader: SempThreadReader,
    private val olderMessages: LoadOlderSempMessages,
    private val now: () -> Instant,
) {
    private var pollJob: Job? = null
    private var olderJob: Job? = null

    private var readsStarted = 0

    /** The number of the read whose conversation is shown. */
    private var shownRead = 0

    private var spacesJob: Job? = null

    /** Whether the spaces are read again when the read under way ends. */
    private var spacesDue = false

    /** Every space the person lost while the chat is open, in order. */
    private val losses = mutableListOf<String>()

    /** The person lost [spaceId]: the runs of its hand-offs open nothing any more. */
    fun lose(spaceId: String) {
        losses += spaceId
        store.change { copy(spaces = spaces + (spaceId to false)) }
    }

    /**
     * Fills in whether the person has the spaces of the hand-offs shown, beside the messages, which do not wait for it.
     * One read runs at a time, and one asked for meanwhile follows it. A space lost while it was read stays lost.
     */
    private fun readSpaces(again: Boolean) {
        if (spacesJob?.isActive == true) {
            spacesDue = true
            return
        }
        spacesJob = store.scope.launch {
            var anew = again
            do {
                spacesDue = false
                val before = losses.size
                val answered = reader.spaces(store.data.older + store.data.newest, store.data.spaces, anew)
                currentCoroutineContext().ensureActive()
                store.change { copy(spaces = spaces + (answered - losses.drop(before))) }
                anew = true
            } while (spacesDue)
        }
    }

    fun stopPolling() {
        pollJob?.cancel()
        store.change { copy(asking = false) }
    }

    suspend fun notice() {
        val summary = reader.notice()
        currentCoroutineContext().ensureActive()
        store.change { copy(summary = summary) }
    }

    /** The number of a read of the conversation that starts now, for [adopt]. */
    fun startRead(): Int {
        readsStarted += 1
        return readsStarted
    }

    /**
     * Shows the conversation that the read [read] answered, unless one that started later is shown already, and asks
     * again if a reply is awaited. [spacesAgain] also asks again which spaces of its hand-offs the person has.
     */
    suspend fun adopt(conversation: SempConversation, read: Int, spacesAgain: Boolean = false) {
        val known = store.data.approvals
        val found = reader.approvals(conversation.messages, known)
        currentCoroutineContext().ensureActive()
        if (read > shownRead) {
            val readAt = now()
            store.change {
                // A decision that moved on during the read is newer than what the read found.
                val newest = found.mapValues { (id, item) -> approvals[id]?.takeIf { it != known[id] } ?: item }
                showing(conversation, newest, readAt)
            }
        }
        shownRead = maxOf(shownRead, read)
        readSpaces(spacesAgain)
        ensurePolling()
    }

    suspend fun reload(threadId: String, spacesAgain: Boolean = false) {
        val read = startRead()
        val opened = reader.read(threadId)
        currentCoroutineContext().ensureActive()
        if (opened is SempOpened.Found) adopt(opened.conversation, read, spacesAgain)
    }

    fun refreshNow() {
        val id = store.data.threadId ?: return
        store.scope.launch { reload(id, spacesAgain = true) }
    }

    fun ensurePolling() {
        if (pollJob?.isActive == true || !store.data.awaitsReply) return
        store.change { copy(asking = true) }
        pollJob = store.scope.launch {
            var polls = 0
            while (store.data.awaitsReply && polls < MAX_POLLS) {
                delay(if (polls < FAST_POLLS) FAST_POLL_MILLIS else SLOW_POLL_MILLIS)
                polls++
                store.data.threadId?.let { reload(it) }
            }
            store.change { copy(asking = false) }
        }
    }

    fun loadOlder() {
        val threadId = store.data.threadId
        val cursor = store.data.olderCursor
        if (threadId == null || cursor == null || olderJob?.isActive == true) return
        store.change { copy(loadingOlder = true) }
        olderJob = store.scope.launch {
            val result = guarded { olderMessages(threadId, cursor) }
            currentCoroutineContext().ensureActive()
            store.change {
                when (result) {
                    is RepositoryResult.Content -> copy(
                        older = older + result.value.rows,
                        olderCursor = result.value.nextCursor,
                        loadingOlder = false,
                    )
                    else -> copy(loadingOlder = false)
                }
            }
            readSpaces(again = false)
        }
    }
}

internal fun SempThreadData.failedAction(kind: FailureKind?): SempThreadData =
    copy(actionFailed = true, actionFailure = kind)

private fun SempThreadData.showing(
    conversation: SempConversation,
    approvals: Map<String, SempApprovalItem>,
    readAt: Instant,
) = copy(
    phase = SempThreadPhase.READY,
    failure = null,
    type = conversation.thread.kind.toType(),
    thread = conversation.thread,
    tickRunning = conversation.thread.activeRunId != null,
    askedAt = readAt,
    queuedSince = conversation.messages.filter { it.status == SempMessageStatus.QUEUED }
        .associate { it.id to (queuedSince[it.id] ?: readAt) },
    newest = conversation.messages,
    olderCursor = if (older.isEmpty()) conversation.olderCursor else olderCursor,
    approvals = approvals,
)
