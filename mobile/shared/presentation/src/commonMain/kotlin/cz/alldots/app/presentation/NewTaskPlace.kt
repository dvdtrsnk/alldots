package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.ProjectNode
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.spaceId
import kotlinx.coroutines.CancellationException

/** Where a new task of a project goes: to a [Known] tenant, or nowhere, for the reason of [Refused]. */
internal sealed interface NewTaskPlace {
    data class Known(val tenant: Tenant) : NewTaskPlace

    data class Refused(val failure: FailureKind) : NewTaskPlace
}

/**
 * The place of a new task of [projectId] (`null` for none): that of the project as the screen [shown] it or as
 * [catalog], the one read last, has it, else in the projects read once more, else the one the registry has for it. A
 * project the person only reads is refused.
 */
internal suspend fun TasksDependencies.placeOfNew(
    projectId: String?,
    shown: ProjectNode?,
    catalog: () -> TasksCatalog,
): NewTaskPlace {
    if (projectId == null) return NewTaskPlace.Known(Tenant.Personal)
    val last = catalog()
    val known = shown ?: last.tree?.node(projectId)
    return if (known != null) place(known.tenant, known.readOnly) else placeReadAgain(projectId, last)
}

private suspend fun TasksDependencies.placeReadAgain(projectId: String, last: TasksCatalog): NewTaskPlace {
    val read = readProjectsAgain()
    // The server's answer may have come while the projects were read.
    val lasting = lastingIds.of(projectId)
    val found = read?.node(lasting)
    val registered = tenants.known(lasting)
    return when {
        found != null -> place(found.tenant, found.readOnly)
        registered != null -> place(registered, (read?.let { TasksCatalog(tree = it) } ?: last).readsOnly(registered))
        else -> NewTaskPlace.Refused(read.failureOfMissing())
    }
}

private fun place(tenant: Tenant, readOnly: Boolean): NewTaskPlace =
    if (readOnly) NewTaskPlace.Refused(FailureKind.REJECTED) else NewTaskPlace.Known(tenant)

private suspend fun TasksDependencies.readProjectsAgain(): ProjectTree? {
    val result = try {
        catalog.projectTree()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        null
    }
    return (result as? RepositoryResult.Content)?.value
}

/** Why a project that [this], the tree just read or `null` without one, does not hold cannot be used. */
internal fun ProjectTree?.failureOfMissing(): FailureKind =
    if (this == null || unanswered.isNotEmpty()) FailureKind.UNAVAILABLE else FailureKind.NOT_FOUND

/** Whether the person can only read the space of [tenant]. */
private fun TasksCatalog.readsOnly(tenant: Tenant): Boolean = tenant.spaceId?.let { it in viewerSpaces } == true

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
