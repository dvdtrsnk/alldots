package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

internal class ItemDetailsZone(
    private val host: FlowHost<ItemDetailsState, ItemDetailsEffect>,
    private val source: (suspend () -> RepositoryResult<String?>)?,
) {
    var value: String? = null
        private set
    private var job: Job? = null

    fun read() {
        val read = source ?: return
        job?.cancel()
        job = host.scope.launch {
            val zone = try {
                read()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            }
            ensureActive()
            if (zone is RepositoryResult.Content) {
                value = zone.value
                host.update { it }
            }
        }
    }
}
