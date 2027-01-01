package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.failureOfMissing

/**
 * The notice for a move [this] asks for, alone or in a batch, to a project that neither the list nor its tree knows,
 * `null` when it asks for none. A task the person only reads takes no move, so nothing is said of it.
 */
internal fun TasksAction.unknownMoveFailure(loaded: List<WorkItem>, catalog: TasksCatalog): FailureKind? {
    val parts = if (this is TasksAction.Batch) actions else listOf(this)
    val unknown = parts.filterIsInstance<TasksAction.MoveToProject>().any { part ->
        val id = part.projectId ?: return@any false
        val task = loaded.named(part.taskId)?.takeUnless(catalog::readsOnly) ?: return@any false
        id != task.project?.id && catalog.projects.none { it.id == id } && catalog.tree?.node(id) == null
    }
    return if (unknown) catalog.tree.failureOfMissing() else null
}
