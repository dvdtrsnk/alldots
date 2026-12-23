package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.OpenedCollection
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.UpdatePropertyOption
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * Changing the name, colour or icon of the choice a section stands for, such as an area of the projects. The choice
 * belongs to the section property of the database, so the change is for every item; the database is opened again after
 * a write that went through, so the sections show it over the rows already on screen, and a refused write is shown as
 * a write failure. An edit that changes nothing is ignored. [changed] runs whenever [isSaving] may have changed.
 */
internal class CollectionSectionEdits(
    private val host: FlowHost<CollectionState, CollectionEffect>,
    private val open: suspend () -> RepositoryResult<OpenedCollection>,
    reads: CollectionReads,
    writes: CollectionWrites,
    private val loaded: () -> CollectionLoaded?,
    private val show: (CollectionLoaded) -> Unit,
    private val undo: CollectionUndo? = null,
    private val changed: () -> Unit = {},
) {
    private val updateOption = UpdatePropertyOption(reads, writes)
    private var job: Job? = null

    /** Whether an edit is being written. */
    val isSaving: Boolean get() = job?.isCompleted == false

    fun edit(action: CollectionAction.EditSection) {
        val current = loaded() ?: return
        val property = current.opened.database.sectionProperty()
        val label = action.label?.trim()
        val changes = label != null || action.color != null || action.icon != null
        val ignored = !changes || label?.isEmpty() == true || job?.isActive == true
        when {
            property == null || ignored -> Unit
            property.system || property.options.none { it.key == action.key } ->
                host.update { it.copy(writeFailure = Failed(FailureKind.REJECTED)) }
            else -> write {
                val written = answer { updateOption(property, action.key, label, action.color, action.icon) }
                currentCoroutineContext().ensureActive()
                when (written) {
                    is Answer.Rejected -> host.update { it.copy(writeFailure = Failed(written.kind)) }
                    is Answer.Done -> {
                        undo?.choiceEdited(property, action.key, label, action.color, action.icon)
                        reopen()
                    }
                }
            }
        }
    }

    private fun write(work: suspend () -> Unit) {
        val writing = host.scope.launch(start = CoroutineStart.LAZY) { work() }
        job = writing
        changed()
        writing.invokeOnCompletion { changed() }
        writing.start()
    }

    /** Shows the rows already on screen over the database as it is now, with the choice changed. */
    private suspend fun reopen() {
        val opening = answer(open)
        currentCoroutineContext().ensureActive()
        when (opening) {
            is Answer.Rejected -> host.update { it.copy(writeFailure = Failed(opening.kind)) }
            is Answer.Done -> loaded()?.let { now ->
                show(CollectionLoaded(opening.value, now.items, now.nextCursor, now.projects))
            }
        }
    }

    fun cancel() {
        job?.cancel()
    }
}
