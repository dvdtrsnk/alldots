package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.FollowsMovedItems
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.WrittenFor
import cz.alldots.app.domain.WrittenForKey
import cz.alldots.app.domain.inverse
import cz.alldots.app.domain.map
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** What an undoable change was; native code names it in its own words ("Undo Delete Task"). */
enum class UndoKind {
    ADD_TASK,
    DELETE_TASK,
    EDIT_TASK,
    COMPLETE_TASK,
    FLAG_TASK,
    MOVE_TASK,
    EDIT_ITEM,
    DELETE_ITEM,
    ADD_ITEM,
    MOVE_ITEM,
    MARK_MAIL,
    FLAG_MAIL,
    ARCHIVE_MAIL,
    TRASH_MAIL,
    EDIT_NOTE,
}

/** A write that takes a change back or repeats it. */
internal typealias UndoWrite = suspend () -> RepositoryResult<Unit>

/**
 * The changes that a shake of the phone (or ⌘Z) takes back, newest last, and the ones taken back that can be repeated.
 * A screen stores a change once the server has it, with the writes that undo and redo it; the changes outlive the
 * screen that made them, so they only touch repositories. A new change ends the redo of the ones taken back.
 *
 * Each change belongs to the account it was made for, and only that account, while [signedIn] names it, takes it back
 * or repeats it: its writes go out with that session alone ([WrittenFor]). A change of another account is never told
 * of; it is dropped when it is met.
 */
class UndoCenter internal constructor(private val signedIn: () -> String?, scopeOf: () -> CoroutineScope) {

    /** [signedIn] names the account signed in now as [WrittenFor] does, `null` when nobody is. */
    constructor(signedIn: () -> String?) :
        this(signedIn, { CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate) })

    private val scope by lazy(scopeOf)

    private class Step(val account: String, val undo: UndoWrite, val redo: UndoWrite)

    private val undoable = ArrayDeque<Step>()
    private val redoable = ArrayDeque<Step>()
    private val running = Mutex()
    private val recordedChannel = Channel<UndoKind>(Channel.UNLIMITED)
    private val failedChannel = Channel<FailureKind>(Channel.UNLIMITED)
    private val mutableRevision = MutableStateFlow(0L)
    private val mutableReplays = MutableStateFlow(0L)
    private var storedChanges = 0L
    private var sessions = 0

    /** The kind of each change stored, for the native undo manager to list; collect it once. */
    val recorded: Flow<UndoKind> = recordedChannel.receiveAsFlow()

    /** Why a change could not be taken back or repeated; collect it once. */
    val failed: Flow<FailureKind> = failedChannel.receiveAsFlow()

    /** Counts every change stored, taken back and repeated, so a screen can tell that its change is no longer newest. */
    internal val revision: StateFlow<Long> = mutableRevision.asStateFlow()

    /** Counts the undo and redo that finished, so a screen can read what they wrote. */
    internal val replays: StateFlow<Long> = mutableReplays.asStateFlow()

    /**
     * Stores a change of the account the coroutine works for, the one signed in when it works for nobody yet, and
     * returns the [revision] it made; `null`, with nothing stored, when that account is not signed in any more.
     */
    internal suspend fun record(kind: UndoKind, undo: UndoWrite, redo: UndoWrite): Long? {
        val now = signedIn()
        val work = currentCoroutineContext()[WrittenForKey]
        return recordFor(if (work == null) now else work.accountOr(now), kind, undo, redo)
    }

    /** [record] for a change that names its [account] itself. */
    internal fun recordFor(account: String?, kind: UndoKind, undo: UndoWrite, redo: UndoWrite): Long? {
        if (account == null || account != signedIn()) return null
        undoable.addLast(Step(account, undo, redo))
        if (undoable.size > UNDO_LIMIT) undoable.removeFirst()
        redoable.clear()
        storedChanges += 1
        recordedChannel.trySend(kind)
        return bump()
    }

    /** Forgets every change, for a session that ended; one that is being taken back is not kept either. */
    fun clear() {
        undoable.clear()
        redoable.clear()
        sessions += 1
        bump()
    }

    fun undo() = replay(back = true)

    fun redo() = replay(back = false)

    /** The newest change in [changes] of [account], taken out with those of other accounts that were after it. */
    private fun newest(changes: ArrayDeque<Step>, account: String?): Step? {
        while (true) {
            val step = changes.removeLastOrNull()
            if (step == null || step.account == account) return step
        }
    }

    /**
     * Takes the newest change of one stack and runs it, one at a time; a refused one is dropped, a lost link kept. Who
     * asked is signed in no more when the turn comes: nothing is taken back then, nor told of a change under way.
     */
    private fun replay(back: Boolean) {
        val account = signedIn()
        scope.launch {
            running.withLock {
                if (signedIn() != account) return@withLock
                val step = newest(if (back) undoable else redoable, account) ?: return@withLock
                bump()
                val storedBefore = storedChanges
                val session = sessions
                val answer = made(step, back)
                if (session != sessions || signedIn() != account) return@withLock
                when (answer) {
                    // A change stored while an undo ran ends the redo of that undo.
                    is RepositoryResult.Content -> {
                        if (!back) undoable.addLast(step) else if (storedChanges == storedBefore) redoable.addLast(step)
                    }
                    is RepositoryResult.Failure -> {
                        if (answer.kind == FailureKind.UNAVAILABLE) (if (back) undoable else redoable).addLast(step)
                        failedChannel.trySend(answer.kind)
                    }
                }
                bump()
                if (answer is RepositoryResult.Content) mutableReplays.value += 1
            }
        }
    }

    private suspend fun made(step: Step, back: Boolean): RepositoryResult<Unit> = try {
        // The item of a step may have moved since it was stored: its reads go after it.
        withContext(FollowsMovedItems + WrittenFor(step.account)) { if (back) step.undo() else step.redo() }
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        RepositoryResult.Failure(FailureKind.UNAVAILABLE)
    }

    private fun bump(): Long {
        mutableRevision.value += 1
        return mutableRevision.value
    }
}

/**
 * The writes of the changes of tasks and events. Each reads the item as it is now, so a change made since to another
 * property is kept, and says what the step it takes back or repeats left, so in a space what another member wrote to
 * the same property since is kept too.
 */
internal class ItemUndo(val items: ItemRepository, private val center: UndoCenter) {

    /**
     * Writes [change] where the step left [over]. [following] writes the change to the later occurrences of a series
     * too.
     */
    fun change(
        kind: ItemKind,
        id: String,
        change: ItemChange,
        over: ItemChange,
        following: Boolean = false,
    ): UndoWrite = {
        when (val read = items.load(kind, id)) {
            is RepositoryResult.Failure -> read
            is RepositoryResult.Content ->
                if (following) {
                    items.updateFollowing(read.value, change, over)
                } else {
                    items.update(read.value, change, over)
                }.map { }
        }
    }

    fun delete(kind: ItemKind, id: String): UndoWrite = { items.delete(kind, id) }

    fun restore(id: String): UndoWrite = { items.restore(id) }

    suspend fun record(kind: UndoKind, undo: UndoWrite, redo: UndoWrite) {
        center.record(kind, undo, redo)
    }

    /** Stores the change of [before] that [written] answered, when it has an inverse. */
    suspend fun edited(before: WorkItem, written: WorkItem, change: ItemChange, following: Boolean = false) {
        val back = before.inverse(change) ?: return
        center.record(
            UndoKind.EDIT_ITEM,
            undo = change(before.kind, written.id, back, over = change, following),
            redo = change(before.kind, written.id, change, over = back, following),
        )
    }

    /** Stores the delete of [item], which a restore takes back; an occurrence of a series has no row to restore. */
    suspend fun deleted(item: WorkItem) {
        if (item.series != null) return
        center.record(UndoKind.DELETE_ITEM, undo = restore(item.id), redo = delete(item.kind, item.id))
    }
}

/** Runs [this] one after the other, up to the first that fails. */
internal fun List<UndoWrite>.inOrder(): UndoWrite = {
    var answer: RepositoryResult<Unit> = RepositoryResult.Content(Unit)
    for (write in this) {
        answer = write()
        if (answer is RepositoryResult.Failure) break
    }
    answer
}

/** The changes kept, as many as the system's undo manager keeps by default on a phone. */
internal const val UNDO_LIMIT = 50
