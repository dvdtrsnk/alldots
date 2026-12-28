package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.RepositoryResult
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * The mark of a shared project on the project of the sheet's item, which the item's own answer does not carry: the
 * projects of [catalog] tell which are the roots of shared ones. A list that cannot be read leaves the project without
 * the mark until the sheet shows the item again.
 */
internal class ItemDetailsSharedMark(
    private val scope: CoroutineScope,
    private val catalog: CatalogRepository,
    private val changed: () -> Unit,
) {
    private var roots: Set<String>? = null
    private var reading = false

    fun read() {
        if (reading || roots != null) return
        reading = true
        scope.launch {
            val found = guarded { catalog.projects() }
            ensureActive()
            reading = false
            if (found is RepositoryResult.Content) {
                roots = found.value.filter { it.isShared }.map { it.id }.toSet()
                changed()
            }
        }
    }

    fun on(project: ProjectRef?): ProjectRef? =
        if (project != null && roots?.contains(project.id) == true) project.copy(isShared = true) else project

    private suspend fun <T> guarded(call: suspend () -> RepositoryResult<T>): RepositoryResult<T> = try {
        call()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (_: Exception) {
        RepositoryResult.Failure(FailureKind.UNAVAILABLE)
    }
}
