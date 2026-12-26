package cz.alldots.app.presentation

import cz.alldots.app.domain.CLOSED_PROJECT_STATUSES
import cz.alldots.app.domain.CloseSubprojects
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.LoadProjectContext
import cz.alldots.app.domain.PROJECT_STATUS_KEY
import cz.alldots.app.domain.ProjectContext
import cz.alldots.app.domain.map
import cz.alldots.app.domain.nestsProjects
import cz.alldots.app.domain.then
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * Offers to close the active projects below a project of the collection that was set to done or archived
 * ([CollectionState.closeOffer]), as the detail of a project does for its own. The projects are read for each offer and
 * again for the closing, because the collection may hold only some of them, and older versions. An offer whose read
 * fails is not made: the status itself is saved. The collection is read again after the closing whatever came of it,
 * and one that failed is offered again for the projects still active. [changed] runs whenever [isClosing] may have
 * changed.
 */
internal class CollectionCloseOffers(
    private val host: FlowHost<CollectionState, CollectionEffect>,
    reads: CollectionReads,
    writes: CollectionWrites,
    private val refresh: () -> Unit,
    private val changed: () -> Unit,
) {
    /** The project the offer is about, with the choices its status holds. */
    private class Closed(val database: CollectionDatabase, val projectId: String, val keys: List<String>)

    private val loadProjects = LoadProjectContext(reads)
    private val closeSubprojects = CloseSubprojects(writes)
    private var closed: Closed? = null
    private var reading: Job? = null
    private var closing: Job? = null

    /** Whether the projects below one are being closed. */
    val isClosing: Boolean get() = closing?.isCompleted == false

    fun handle(action: CollectionAction.Table.Subprojects) {
        when (action) {
            CollectionAction.Table.Subprojects.Close -> close()
            CollectionAction.Table.Subprojects.Leave -> show(null)
        }
    }

    /**
     * After the [change] of the item [itemId] went through: when it set the status of a project, makes the offer or
     * takes the last one back.
     */
    fun offer(database: CollectionDatabase, itemId: String, change: Map<String, FieldValue?>) {
        if (!database.nestsProjects || PROJECT_STATUS_KEY !in change) return
        offer(Closed(database, itemId, (change[PROJECT_STATUS_KEY] as? FieldValue.Choices)?.keys.orEmpty()))
    }

    private fun offer(project: Closed) {
        reading?.cancel()
        show(null)
        closed = project
        if (project.keys.none { it in CLOSED_PROJECT_STATUSES }) return
        reading = host.scope.launch {
            closing?.join()
            val projects = answer { loadProjects(project.database) }
            ensureActive()
            if (projects is Answer.Done) show(projects.value.closeOffer(project.projectId, project.keys))
        }
    }

    fun cancel() {
        reading?.cancel()
        closing?.cancel()
    }

    private fun close() {
        val offer = host.state.closeOffer
        val project = closed
        if (offer == null || project == null || isClosing) return
        show(null)
        val job = host.scope.launch {
            val answered = answer {
                loadProjects(project.database).then { closeSubprojects(it, project.projectId, offer.status) }.map { }
            }
            ensureActive()
            refresh()
            if (answered is Answer.Rejected) {
                host.update { it.copy(writeFailure = Failed(answered.kind)) }
                // Another project may have been closed meanwhile, whose offer is the newer one.
                if (closed === project) offer(project)
            }
        }
        closing = job
        changed()
        job.invokeOnCompletion { changed() }
    }

    private fun show(offer: CloseOffer?) = host.update { it.copy(closeOffer = offer) }
}

/** The offer to close the active projects below [projectId] once its status is [keys]; `null` when there is none. */
internal fun ProjectContext.closeOffer(projectId: String, keys: List<String>): CloseOffer? {
    val status = keys.singleOrNull()?.takeIf { it in CLOSED_PROJECT_STATUSES }
    val active = tree.descendantsOf(projectId).count { id ->
        tree.node(id)?.let { !it.closed && !it.readOnly } == true
    }
    return status?.takeIf { active > 0 }?.let { CloseOffer(it, active) }
}
