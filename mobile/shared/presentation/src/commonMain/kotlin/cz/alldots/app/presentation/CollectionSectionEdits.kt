package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.UpdatePropertyOption
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * Changing the name, colour or icon of the choice a section stands for, such as an area of the projects. The choice
 * belongs to the section property of the database, so the change is for every item; the list is read again after a
 * write that went through, and a refused one is shown as a write failure. An edit that changes nothing is ignored.
 */
internal class CollectionSectionEdits(
    private val host: FlowHost<CollectionState, CollectionEffect>,
    reads: CollectionReads,
    writes: CollectionWrites,
    private val loaded: () -> CollectionLoaded?,
    private val onChanged: () -> Unit,
) {
    private val updateOption = UpdatePropertyOption(reads, writes)
    private var job: Job? = null

    fun edit(action: CollectionAction.EditSection) {
        val current = loaded() ?: return
        val property = current.opened.database.sectionProperty()
        val label = action.label?.trim()
        val changes = label != null || action.color != null || action.icon != null
        if (property == null || !changes || label?.isEmpty() == true || job?.isActive == true) return
        if (property.system || property.options.none { it.key == action.key }) {
            host.update { it.copy(writeFailure = Failed(FailureKind.REJECTED)) }
            return
        }
        job = host.scope.launch {
            val written = answer { updateOption(property, action.key, label, action.color, action.icon) }
            ensureActive()
            when (written) {
                is Answer.Rejected -> host.update { it.copy(writeFailure = Failed(written.kind)) }
                is Answer.Done -> onChanged()
            }
        }
    }

    fun cancel() {
        job?.cancel()
    }
}
