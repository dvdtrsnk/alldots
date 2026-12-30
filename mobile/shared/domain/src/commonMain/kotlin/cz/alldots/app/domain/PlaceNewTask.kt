package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import kotlin.coroutines.cancellation.CancellationException

/** Where a new task of a project goes: to a [Known] tenant, or nowhere, for the reason of [Refused]. */
sealed interface NewTaskPlace {
    data class Known(val tenant: Tenant) : NewTaskPlace

    data class Refused(val failure: FailureKind) : NewTaskPlace
}

/** Finds the tenant a new task of a project is made in. A project the person only reads is refused. */
class PlaceNewTask(
    private val catalog: CatalogRepository,
    private val tenants: ItemTenants,
    private val lastingIds: LastingIds,
) {
    /**
     * The place of a new task of [projectId] (`null` for none): that of the project as the screen [shown] it or as
     * [last], the tree read last, has it, else in the projects read once more, else the one the registry has for it.
     * A space of the registry is refused as unavailable when the second read fails and [last] holds nothing of it.
     */
    suspend operator fun invoke(projectId: String?, shown: ProjectNode?, last: () -> ProjectTree?): NewTaskPlace {
        if (projectId == null) return NewTaskPlace.Known(Tenant.Personal)
        val known = shown ?: last()?.node(projectId)
        return if (known != null) place(known.tenant, known.readOnly) else readAgain(projectId, last)
    }

    private suspend fun readAgain(projectId: String, last: () -> ProjectTree?): NewTaskPlace {
        val read = read()
        // The server's answer may have come while the projects were read.
        val lasting = lastingIds.of(projectId)
        val found = read?.node(lasting)
        val registered = tenants.known(lasting)
        return when {
            found != null -> place(found.tenant, found.readOnly)
            registered != null -> registeredPlace(registered, read, last())
            else -> NewTaskPlace.Refused(read.failureOfMissing())
        }
    }

    private fun registeredPlace(tenant: Tenant, read: ProjectTree?, last: ProjectTree?): NewTaskPlace {
        val tree = read ?: last
        val theirs = tree?.ids.orEmpty().mapNotNull { tree?.node(it) }.filter { it.tenant == tenant }
        return if (read == null && theirs.isEmpty() && tenant != Tenant.Personal) {
            NewTaskPlace.Refused(FailureKind.UNAVAILABLE)
        } else {
            place(tenant, theirs.any { it.readOnly })
        }
    }

    private fun place(tenant: Tenant, readOnly: Boolean): NewTaskPlace =
        if (readOnly) NewTaskPlace.Refused(FailureKind.REJECTED) else NewTaskPlace.Known(tenant)

    private suspend fun read(): ProjectTree? {
        val result = try {
            catalog.projectTree()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            null
        }
        return (result as? RepositoryResult.Content)?.value
    }
}
