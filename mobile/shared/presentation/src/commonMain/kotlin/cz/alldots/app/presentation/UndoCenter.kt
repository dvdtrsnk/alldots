package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.map
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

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
 * The changes of the signed-in session that a shake of the phone (or ⌘Z) takes back, newest last, and the ones taken
 * back that can be repeated. A screen stores a change once the server has it, with the writes that undo and redo it;
 * the changes outlive the screen that made them, so they only touch repositories. A new change ends the redo of the
 * ones taken back.
 */
class UndoCenter internal constructor(scopeOf: () -> CoroutineScope) {

    constructor() : this({ CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate) })

    private val scope by lazy(scopeOf)

    private class Step(val kind: UndoKind, val undo: UndoWrite, val redo: UndoWrite)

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

    /** Stores a change and returns the [revision] it made. */
    internal fun record(kind: UndoKind, undo: UndoWrite, redo: UndoWrite): Long {
        undoable.addLast(Step(kind, undo, redo))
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

    /** Takes the newest change of one stack and runs it, one at a time; a refused one is dropped, a lost link kept. */
    private fun replay(back: Boolean) {
        scope.launch {
            running.withLock {
                val step = (if (back) undoable.removeLastOrNull() else redoable.removeLastOrNull()) ?: return@withLock
                bump()
                val storedBefore = storedChanges
                val session = sessions
                val answer = try {
                    if (back) step.undo() else step.redo()
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    RepositoryResult.Failure(FailureKind.UNAVAILABLE)
                }
                if (session != sessions) return@withLock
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

    private fun bump(): Long {
        mutableRevision.value += 1
        return mutableRevision.value
    }
}

/** The writes of the changes of tasks and events: each reads the item as it is now, so a change made since is kept. */
internal class ItemUndo(val items: ItemRepository, private val center: UndoCenter) {

    /** [following] writes the change to the later occurrences of a series too. */
    fun change(kind: ItemKind, id: String, change: ItemChange, following: Boolean = false): UndoWrite = {
        when (val read = items.load(kind, id)) {
            is RepositoryResult.Failure -> read
            is RepositoryResult.Content ->
                (if (following) items.updateFollowing(read.value, change) else items.update(read.value, change)).map { }
        }
    }

    fun delete(kind: ItemKind, id: String): UndoWrite = { items.delete(kind, id) }

    fun restore(id: String): UndoWrite = { items.restore(id) }

    fun record(kind: UndoKind, undo: UndoWrite, redo: UndoWrite) {
        center.record(kind, undo, redo)
    }

    /** Stores the change of [before] that [written] answered, when it has an inverse. */
    fun edited(before: WorkItem, written: WorkItem, change: ItemChange, following: Boolean = false) {
        val back = before.inverse(change) ?: return
        center.record(
            UndoKind.EDIT_ITEM,
            undo = change(before.kind, written.id, back, following),
            redo = change(before.kind, written.id, change, following),
        )
    }

    /** Stores the delete of [item], which a restore takes back; an occurrence of a series has no row to restore. */
    fun deleted(item: WorkItem) {
        if (item.series != null) return
        center.record(UndoKind.DELETE_ITEM, undo = restore(item.id), redo = delete(item.kind, item.id))
    }
}

/** The change that puts back what [change] replaces, `null` for a change that cannot be taken back as one write. */
@Suppress("CyclomaticComplexMethod") // One branch per change.
private fun WorkItem.inverse(change: ItemChange): ItemChange? = when (change) {
    is ItemChange.Title -> ItemChange.Title(title)
    is ItemChange.Done -> ItemChange.Done(status == TaskStatus.DONE).takeIf { status != TaskStatus.WONT_DO }
    is ItemChange.Description -> ItemChange.Description(description)
    is ItemChange.Place -> ItemChange.Place(place)
    is ItemChange.Flagged -> ItemChange.Flagged(flagged)
    is ItemChange.Reminder -> ItemChange.Reminder(reminder)
    is ItemChange.Reschedule -> ItemChange.Reschedule(schedule)
    is ItemChange.Assignees -> ItemChange.Assignees(assignees)
    is ItemChange.Alert -> ItemChange.Alert(alertMinutes)
    is ItemChange.Travel -> ItemChange.Travel(travelMinutes)
    is ItemChange.Url -> ItemChange.Url(url)
    is ItemChange.Calendar -> calendar?.let { ItemChange.Calendar(it.id) }
    is ItemChange.Response -> ItemChange.Response(response)
    is ItemChange.PrivateNote -> ItemChange.PrivateNote(privateNote)
    ItemChange.WontDo,
    is ItemChange.InMyDay,
    is ItemChange.Arrange,
    is ItemChange.Repeat,
    is ItemChange.SeriesEnd,
    ItemChange.SkipOccurrence,
    is ItemChange.Project,
    is ItemChange.Parent,
    is ItemChange.AddPerson,
    is ItemChange.RemovePerson,
    is ItemChange.RemoveFile,
    is ItemChange.Unlink,
    is ItemChange.Relink,
    -> null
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
