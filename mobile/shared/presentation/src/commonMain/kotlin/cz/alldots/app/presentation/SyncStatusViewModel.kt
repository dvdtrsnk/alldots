package cz.alldots.app.presentation

import androidx.lifecycle.viewModelScope
import cz.alldots.app.domain.OfflineStatusSource
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.flow.transformLatest
import kotlinx.coroutines.launch
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds

/**
 * What a signed-in window tells of the changes it has not brought to the server: whether it is [offline], how many
 * changes are [waiting] to be sent, and how many the server refused ([failed]) since they were dismissed.
 */
data class SyncStatusState(val offline: Boolean = false, val waiting: Int = 0, val failed: Int = 0)

sealed interface SyncStatusAction {
    /** The person saw the refused changes; they are forgotten until another one is refused. */
    data object DismissFailures : SyncStatusAction
}

/**
 * The status of the changes of the signed-in account (docs/adr/2026-11-23-mobile-writes-wait-in-an-ordered-queue-
 * without-a-connection.md): it follows [source] for as long as the ViewModel lives. The window is told it is offline only
 * once the connection has stayed lost for [offlineGrace], so a connection that drops for a moment shows nothing; it is
 * told it is back online at once.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class SyncStatusViewModel internal constructor(
    private val source: OfflineStatusSource,
    offlineGrace: Duration = OFFLINE_GRACE,
) : ScreenViewModel<SyncStatusState, SyncStatusAction, Nothing>(SyncStatusState()) {
    init {
        val offline = source.status
            .map { it.offline }
            .distinctUntilChanged()
            .transformLatest { lost ->
                if (lost) delay(offlineGrace)
                emit(lost)
            }
            .onStart { emit(false) }
            .distinctUntilChanged()
        combine(source.status, offline) { status, shownOffline ->
            SyncStatusState(shownOffline, status.waiting, status.failed)
        }
            .onEach { state -> update { state } }
            .launchIn(viewModelScope)
    }

    override fun onAction(action: SyncStatusAction) {
        if (isClosed) return
        when (action) {
            SyncStatusAction.DismissFailures -> viewModelScope.launch {
                // A forgetting that failed leaves the failures, which the status goes on showing.
                guarded {
                    source.forgetFailures()
                    RepositoryResult.Content(Unit)
                }
            }
        }
    }
}

/** How long the connection must stay lost before the window says it is offline. */
private val OFFLINE_GRACE = 1.seconds
