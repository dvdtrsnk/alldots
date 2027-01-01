package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.CloseSubprojects
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionWrites
import cz.alldots.app.domain.ItemDetail
import cz.alldots.app.domain.PROJECT_PARENT_KEY
import cz.alldots.app.domain.PROJECT_STATUS_KEY
import cz.alldots.app.domain.ProjectMoveOutcome
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * What only a project's detail does: reads its related collections over its own items or over its subprojects' too
 * ([includeSubprojects], `true` until the person says otherwise, and kept while the screen lives), and offers, once the
 * project was set to done or archived while projects below it are active, to close those too. The offer is made by
 * [offerClose] after the status write went through and is taken or dismissed by an action; closing writes the
 * project's own new status on each active subproject, and the detail is read again whatever the outcome.
 */
internal class ItemProjectFlow(
    private val host: FlowHost<ItemState, ItemEffect>,
    writes: CollectionWrites,
    /** The project's id, as the server knew it at the last read. */
    private val itemId: () -> String,
    private val detail: () -> ItemDetail?,
    private val reload: () -> Unit,
    private val moveFlow: ItemMoveFlow? = null,
) {
    private val closeSubprojects = CloseSubprojects(writes)
    private var job: Job? = null

    /** What the related collections of the project are read with. */
    var includeSubprojects: Boolean = true
        private set

    fun handle(action: ItemAction.Project) {
        when (action) {
            is ItemAction.Project.SetIncludeSubprojects -> include(action.include)
            ItemAction.Project.CloseSubprojects -> close()
            ItemAction.Project.DismissCloseOffer ->
                host.update { it.copy(project = it.project?.copy(closeOffer = null)) }
        }
    }

    /**
     * What a write of the parent of this project came to, [item] titled [title]; [done] runs once it is moved. A move
     * that sharing refuses or asks about goes on as a move between tenants.
     */
    fun moved(outcome: ProjectMoveOutcome, item: CollectionItem, title: String, done: () -> Unit) {
        when (outcome) {
            ProjectMoveOutcome.Moved -> done()
            is ProjectMoveOutcome.Refused -> host.update {
                it.copy(writeFailure = ItemWriteFailure(PROJECT_PARENT_KEY, FailureKind.REJECTED))
            }
            is ProjectMoveOutcome.NeedsItemMove, is ProjectMoveOutcome.RefusedBySharing ->
                moveFlow?.takeOver(item, title, outcome)
        }
    }

    /** After the write of [keys] to [propertyKey] went through: offers the close, or takes the offer back. */
    fun offerClose(propertyKey: String, keys: List<String>) {
        if (propertyKey != PROJECT_STATUS_KEY) return
        val context = detail()?.projects ?: return
        host.update { it.copy(project = it.project?.copy(closeOffer = context.closeOffer(itemId(), keys))) }
    }

    private fun include(include: Boolean) {
        if (host.state.project == null || include == includeSubprojects) return
        includeSubprojects = include
        host.update { it.copy(project = it.project?.copy(includeSubprojects = include)) }
        reload()
    }

    private fun close() {
        val offer = host.state.project?.closeOffer
        val context = detail()?.projects
        if (offer == null || context == null || job?.isActive == true) return
        host.update { it.copy(project = it.project?.copy(closing = true)) }
        job = host.scope.launch {
            val closed = answer { closeSubprojects(context, itemId(), offer.status) }
            ensureActive()
            host.update { state ->
                val project = state.project?.copy(closing = false)
                when (closed) {
                    is Answer.Done -> state.copy(project = project?.copy(closeOffer = null))
                    is Answer.Rejected ->
                        state.copy(project = project, writeFailure = ItemWriteFailure(PROJECT_STATUS_KEY, closed.kind))
                }
            }
            reload()
        }
    }
}
