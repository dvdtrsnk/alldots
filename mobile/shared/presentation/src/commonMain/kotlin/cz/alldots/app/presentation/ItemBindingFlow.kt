package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.EventBinding
import cz.alldots.app.domain.EventBindingRepository
import cz.alldots.app.domain.EventBindingState
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * The calendar binding of the space event of a Podrobnosti sheet, read again whenever the sheet reads its item. A failed
 * read keeps the binding the sheet shows. [member] names the member a binding's user id stands for, `null` when it
 * cannot; [changed] runs whenever the binding changed.
 */
internal class ItemBindingFlow(
    private val bindings: EventBindingRepository,
    private val scope: CoroutineScope,
    private val eventId: () -> String,
    private val member: suspend (String) -> MemberView?,
    private val changed: () -> Unit,
) {
    private var binding: EventBinding? = null
    private var job: Job? = null

    /** The binding as the sheet shows it; `null` for an event without one or before it was read. */
    var shown: ItemBinding? = null
        private set

    /** Reads the binding of the event, the series' master for an occurrence. */
    fun load() {
        job?.cancel()
        job = scope.launch {
            val result = try {
                bindings.binding(eventId())
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            }
            ensureActive()
            if (result !is RepositoryResult.Content) return@launch
            val read = result.value
            val named = read?.userId?.let { member(it) }
            ensureActive()
            binding = read
            shown = read?.let { ItemBinding(it.state.toItem(), named) }
            changed()
        }
    }

    /** Whether the content of the event is another member's to change: they sync it with their calendar. */
    fun locks(me: String?): Boolean = binding?.let {
        it.state == EventBindingState.ACTIVE && it.userId != me && !it.writeThrough
    } == true
}

private fun EventBindingState.toItem(): ItemBindingState = when (this) {
    EventBindingState.ACTIVE -> ItemBindingState.ACTIVE
    EventBindingState.ENDED -> ItemBindingState.ENDED
}
