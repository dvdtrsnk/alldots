package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.LoadOlderSempMessages
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempConversation
import cz.alldots.app.domain.SempMessage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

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
}

/** Reads the thread, again and again while a reply is awaited, and the older messages on request. */
internal class SempThreadLoader(
    private val store: SempThreadStore,
    private val reader: SempThreadReader,
    private val olderMessages: LoadOlderSempMessages,
) {
    private var pollJob: Job? = null
    private var olderJob: Job? = null

    /** Every space the person lost while the chat is open, in order. */
    private val losses = mutableListOf<String>()

    /** The person lost [spaceId]: the runs of its hand-offs open nothing any more. */
    fun lose(spaceId: String) {
        losses += spaceId
        store.change { copy(spaces = spaces + (spaceId to false)) }
    }

    /** What the reader answers of the spaces, without one that was lost while it was asking. */
    private suspend fun spaces(messages: List<SempMessage>, again: Boolean): Map<String, Boolean> {
        val before = losses.size
        return reader.spaces(messages, store.data.spaces, again) - losses.drop(before)
    }

    fun stopPolling() {
        pollJob?.cancel()
    }

    suspend fun notice() {
        val summary = reader.notice()
        currentCoroutineContext().ensureActive()
        store.change { copy(summary = summary) }
    }

    /**
     * Takes a conversation just read as the newest state of the thread, and asks again if a reply is awaited.
     * [spacesAgain] also asks again which spaces of its hand-offs the person has.
     */
    suspend fun adopt(conversation: SempConversation, spacesAgain: Boolean = false) {
        val approvals = reader.approvals(conversation.messages, store.data.approvals)
        val answered = spaces(store.data.older + conversation.messages, spacesAgain)
        currentCoroutineContext().ensureActive()
        store.change {
            copy(
                phase = SempThreadPhase.READY,
                failure = null,
                type = conversation.thread.kind.toType(),
                thread = conversation.thread,
                tickRunning = conversation.thread.activeRunId != null,
                newest = conversation.messages,
                olderCursor = if (older.isEmpty()) conversation.olderCursor else olderCursor,
                approvals = approvals,
                spaces = spaces + answered,
            )
        }
        ensurePolling()
    }

    suspend fun reload(threadId: String, spacesAgain: Boolean = false) {
        val opened = reader.read(threadId)
        currentCoroutineContext().ensureActive()
        if (opened is SempOpened.Found) adopt(opened.conversation, spacesAgain)
    }

    fun refreshNow() {
        val id = store.data.threadId ?: return
        store.scope.launch { reload(id, spacesAgain = true) }
    }

    fun ensurePolling() {
        if (pollJob?.isActive == true || !store.data.awaitsReply) return
        pollJob = store.scope.launch {
            var polls = 0
            while (store.data.awaitsReply && polls < MAX_POLLS) {
                delay(if (polls < FAST_POLLS) FAST_POLL_MILLIS else SLOW_POLL_MILLIS)
                polls++
                store.data.threadId?.let { reload(it) }
            }
        }
    }

    fun loadOlder() {
        val threadId = store.data.threadId
        val cursor = store.data.olderCursor
        if (threadId == null || cursor == null || olderJob?.isActive == true) return
        store.change { copy(loadingOlder = true) }
        olderJob = store.scope.launch {
            val result = guarded { olderMessages(threadId, cursor) }
            val rows = (result as? RepositoryResult.Content)?.value?.rows.orEmpty()
            val answered = spaces(rows, again = false)
            currentCoroutineContext().ensureActive()
            store.change {
                when (result) {
                    is RepositoryResult.Content -> copy(
                        older = older + result.value.rows,
                        olderCursor = result.value.nextCursor,
                        loadingOlder = false,
                        spaces = spaces + answered,
                    )
                    else -> copy(loadingOlder = false)
                }
            }
        }
    }
}

internal fun SempThreadData.failedAction(kind: FailureKind?): SempThreadData =
    copy(actionFailed = true, actionFailure = kind)
