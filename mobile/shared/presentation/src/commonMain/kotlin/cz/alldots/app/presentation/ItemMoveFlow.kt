package cz.alldots.app.presentation

import cz.alldots.app.core.BlockingEvent
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemMoveAudience
import cz.alldots.app.core.ItemMoveRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.ProjectSharingContents
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.ItemMoveOutcome
import cz.alldots.app.domain.ItemMovePreview
import cz.alldots.app.domain.ItemMoveRepository
import cz.alldots.app.domain.ItemMoveResult
import cz.alldots.app.domain.ProjectMoveOutcome
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.tenant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/** A move that changes who sees the item and waits for the person to confirm it. [projectId] `null` is no project. */
data class ItemMoveOffer(
    val itemId: String,
    val title: String,
    val projectId: String?,
    val projectTitle: String?,
    val audience: ItemMoveAudience,
    val contents: ProjectSharingContents?,
)

/**
 * What a screen shows of a move: the [offer] to confirm, that a request is out ([working]), that the files of a
 * confirmed move are being copied ([preparing]), and why a move did not happen ([refusal] or [failure]), with the
 * [events] that keep the item where it is.
 */
data class ItemMoveView(
    val offer: ItemMoveOffer? = null,
    val working: Boolean = false,
    val preparing: Boolean = false,
    val refusal: ItemMoveRefusal? = null,
    val failure: FailureKind? = null,
    val events: List<BlockingEvent> = emptyList(),
)

/**
 * Moving one item to a project of another tenant, for a screen's ViewModel on whose [scope] it runs. A move that
 * changes who sees the item is offered first. One request is out at a time. [show] takes what the screen shows now,
 * and [moved] runs once an item is in its new tenant.
 */
internal class ItemMoveFlow(
    private val scope: CoroutineScope,
    private val moves: ItemMoveRepository,
    private val show: (ItemMoveView) -> Unit,
    private val moved: (itemId: String, to: Tenant) -> Unit,
) {
    private class Target(val itemId: String, val from: Tenant, val projectId: String?, val to: Tenant)

    private var view = ItemMoveView()

    /** What the offer shown is about. */
    private var offered: Target? = null

    /** Whether the request that is out is a preview, which can be dropped; the answer of a sent move never is. */
    private var previewOut = false
    private var previewing: Job? = null

    /** Whether a move was sent and is not answered, so the item is on its way out of its tenant. */
    val sent: Boolean get() = view.working && !previewOut

    /** Moves [itemId] of the tenant [from] into [project], or with `null` to the personal tenant without one. */
    fun request(itemId: String, title: String, from: Tenant, project: ProjectRef?) {
        if (view.working) return
        offered = null
        val target = Target(itemId, from, project?.id, project?.tenant ?: Tenant.Personal)
        update(ItemMoveView(working = true))
        previewOut = true
        previewing = scope.launch {
            val answer = moves.preview(itemId, from, target.projectId)
            ensureActive()
            previewOut = false
            settle(answer) { preview ->
                if (preview.changesAudience) {
                    offered = target
                    update(ItemMoveView(offer = preview.offer(target, title, project?.title)))
                } else {
                    send(target)
                }
            }
        }
    }

    /** Shows why the screen itself does not move the item; a move that was sent is left to its answer. */
    fun refuse(refusal: ItemMoveRefusal) {
        if (sent) return
        drop()
        update(ItemMoveView(refusal = refusal))
    }

    fun confirm() {
        val target = offered ?: return
        if (view.working) return
        update(view.copy(working = true))
        send(target)
    }

    /** Takes down the offer and what is shown; the answer of a move that was sent is still shown when it comes. */
    fun dismiss() {
        val out = sent
        drop()
        update(ItemMoveView(working = out))
    }

    private fun drop() {
        previewing?.cancel()
        previewOut = false
        offered = null
    }

    private fun send(target: Target) {
        offered = null
        scope.launch {
            val answer = moves.move(target.itemId, target.from, target.projectId, target.to)
            ensureActive()
            settle(answer) { result ->
                when (result) {
                    ItemMoveResult.Moved -> {
                        update(ItemMoveView())
                        moved(target.itemId, target.to)
                    }
                    is ItemMoveResult.Preparing -> update(ItemMoveView(preparing = true))
                }
            }
        }
    }

    /** A refusal and a failure take the offer down and are shown. */
    private inline fun <T> settle(answer: RepositoryResult<ItemMoveOutcome<T>>, done: (T) -> Unit) {
        when (answer) {
            is RepositoryResult.Failure -> update(ItemMoveView(failure = answer.kind))
            is RepositoryResult.Content -> when (val outcome = answer.value) {
                is ItemMoveOutcome.Refused ->
                    update(ItemMoveView(refusal = outcome.refusal, events = outcome.events))
                is ItemMoveOutcome.Done -> done(outcome.value)
            }
        }
    }

    private fun ItemMovePreview.offer(target: Target, title: String, projectTitle: String?) = ItemMoveOffer(
        itemId = target.itemId,
        title = title,
        projectId = target.projectId,
        projectTitle = projectTitle,
        audience = when {
            target.from == Tenant.Personal -> ItemMoveAudience.OTHERS_SEE
            target.to == Tenant.Personal -> ItemMoveAudience.OTHERS_LOSE
            else -> ItemMoveAudience.OTHERS_CHANGE
        },
        contents = contents,
    )

    private fun update(next: ItemMoveView) {
        view = next
        show(next)
    }
}

/** Goes on with a move of the project [item] that the write of its parent did not make. */
internal fun ItemMoveFlow.takeOver(item: CollectionItem, title: String, outcome: ProjectMoveOutcome) {
    when (outcome) {
        is ProjectMoveOutcome.NeedsItemMove -> request(item.id, title, item.tenant, outcome.to)
        is ProjectMoveOutcome.RefusedBySharing -> refuse(outcome.refusal)
        ProjectMoveOutcome.Moved, is ProjectMoveOutcome.Refused -> Unit
    }
}
