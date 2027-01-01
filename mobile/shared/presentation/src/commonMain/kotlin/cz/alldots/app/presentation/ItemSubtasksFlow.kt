package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.IsoDate
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.ItemChanges
import cz.alldots.app.domain.NewTask
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.TaskRepository
import cz.alldots.app.domain.TaskScope
import cz.alldots.app.domain.TaskSections
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.holding
import cz.alldots.app.domain.singleLineTitle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** A task below the one the Podrobnosti show, [depth] levels under its direct subtasks. */
data class SubtaskRow(
    val id: String,
    val title: String,
    val done: Boolean,
    val skipped: Boolean = false,
    val date: String? = null,
    val depth: Int = 0,
)

/**
 * What writes tasks from a sheet: the tasks, the undo of its writes, the signal of a change to the open lists and the
 * day it is on the device (`yyyy-MM-dd`).
 */
internal class SheetWork(
    val tasks: TaskRepository,
    val changes: ItemChanges,
    val undo: ItemUndo,
    val today: () -> String,
)

/**
 * The tasks below the task of a Podrobnosti sheet: the open ones and those closed today, as the task lists hold them.
 * Nothing is read until the first [load]; from then on they are read again whenever something the window shows changed.
 * A tick shows at once and goes back, with the reason sent to [failed] (`null` for a failure nobody expects), when it is
 * refused; so does a new subtask, which takes the day and the project of its parent. A failed read keeps what is shown.
 * A new subtask is made in the tenant [tenantOf] gives for its parent.
 * [changed] runs whenever [shown] or [saving] may have changed.
 */
internal class ItemSubtasksFlow(
    private val dependencies: SheetWork,
    private val scope: CoroutineScope,
    private val task: () -> WorkItem?,
    private val tenantOf: (WorkItem) -> Tenant,
    private val changed: () -> Unit,
    private val failed: (FailureKind?) -> Unit,
) {
    private var below: List<WorkItem> = emptyList()
    private var following: Job? = null
    private var reading: Job? = null
    private var pendingWrites = 0
    private val writes = Mutex()
    private val written = WrittenTasks()

    /** What the ticks left that were answered while later ones waited. */
    private val answered = AnsweredWrites()

    /** Whether a tick or a new subtask is being written. */
    val saving: Boolean get() = pendingWrites > 0

    val shown: List<SubtaskRow>
        get() = inOrder().nestedForDisplay().map { (item, depth) ->
            SubtaskRow(
                id = item.id,
                title = item.title,
                done = item.status == TaskStatus.DONE,
                skipped = item.status == TaskStatus.WONT_DO,
                date = item.effectiveDate ?: item.schedule.date,
                depth = depth,
            )
        }

    /** [below] in the order of the task lists. */
    private fun inOrder(): List<WorkItem> {
        val today = IsoDate.parse(dependencies.today()) ?: return below
        return below.sortedWith(TaskSections.order(today))
    }

    fun load() {
        read()
        if (following == null) {
            following = scope.launch { dependencies.changes.events.reloadAfterReads({ reading }, ::read) }
        }
    }

    /** The task was read anew, perhaps under an id of its own; the subtasks follow once they were asked for. */
    fun refresh() {
        if (following != null) read()
    }

    fun handle(action: ItemDetailsAction.Subtasks) {
        when (action) {
            ItemDetailsAction.LoadSubtasks -> load()
            is ItemDetailsAction.AddSubtask -> add(action.title)
            is ItemDetailsAction.ToggleSubtask -> toggle(action.taskId)
        }
    }

    private fun read() {
        if (pendingWrites > 0) return
        reading?.cancel()
        reading = scope.launch {
            val parent = task() ?: return@launch
            val result = answer { dependencies.tasks.tasks(TaskScope.ALL) }
            ensureActive()
            if (result !is Answer.Done || pendingWrites > 0) return@launch
            below = result.value.map(written::notOlderThan).below(parent)
            answered.clear()
            changed()
        }
    }

    private fun toggle(id: String) {
        val before = below.named(id) ?: return
        val done = before.finishesOnTick
        val change = ItemChange.Done(done)
        show(before.copy(status = if (done) TaskStatus.DONE else TaskStatus.NOT_DONE))
        var named = before
        write(
            {
                // The write before this one may have left another version.
                named = before.copy(version = below.named(id)?.version ?: before.version)
                dependencies.undo.items.update(named, change, answered.over(id, change, before.holding(change)))
            },
            refused = { show(before) },
        ) { saved ->
            written.record(id, named.version, saved)
            answered.record(id, change, saved)
            // A tick that waits for this one keeps showing itself, on the version this one left.
            val latest = below.named(id)?.takeIf { pendingWrites > 0 }
            if (latest == null) answered.taken(id)
            show(latest?.copy(version = saved.version) ?: saved)
            dependencies.undo.edited(before, saved, change)
        }
    }

    private fun add(typed: String) {
        val title = singleLineTitle(typed)
        val parent = task()?.takeIf { it.canJoinTaskTree } ?: return
        if (title.isEmpty()) return
        val draft = NewTask(
            title = title,
            date = parent.effectiveDate ?: parent.schedule.date,
            projectId = parent.project?.id,
            parentId = parent.id,
            tenant = tenantOf(parent),
        )
        write({ dependencies.tasks.create(draft) }) { created ->
            below = below + created.copy(parent = created.parent ?: EntityRef(parent.id, parent.title))
            changed()
            dependencies.undo.record(
                UndoKind.ADD_TASK,
                undo = dependencies.undo.delete(ItemKind.TASK, created.id),
                redo = dependencies.undo.restore(created.id),
            )
        }
    }

    private fun show(item: WorkItem) {
        below = below.map { if (it.id == item.id) item else it }
        changed()
    }

    private fun write(
        call: suspend () -> RepositoryResult<WorkItem>,
        refused: () -> Unit = {},
        done: suspend (WorkItem) -> Unit,
    ) {
        pendingWrites += 1
        changed()
        scope.launch {
            // One after the other: each names the version the one before it left.
            writes.withLock {
                val result = answer(call)
                ensureActive()
                pendingWrites -= 1
                when (result) {
                    is Answer.Done -> done(result.value)
                    is Answer.Rejected -> {
                        refused()
                        changed()
                        failed(result.kind)
                        // What was refused is most often an old version, so the subtasks are read as they are now.
                        read()
                    }
                }
                if (result is Answer.Done) dependencies.changes.announce()
            }
        }
    }
}

/** Every task of [this] below [parent], which itself need not be among them (a closed or a later one). */
private fun List<WorkItem>.below(parent: WorkItem): List<WorkItem> {
    val children = groupBy { it.parent?.id }
    val found = mutableListOf<WorkItem>()
    val seen = mutableSetOf(parent.id)
    fun add(id: String) {
        children[id].orEmpty().filter { seen.add(it.id) }.forEach {
            found += it
            add(it.id)
        }
    }
    add(parent.id)
    return found
}
