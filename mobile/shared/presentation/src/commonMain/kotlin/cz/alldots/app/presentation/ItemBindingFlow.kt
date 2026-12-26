package cz.alldots.app.presentation

import cz.alldots.app.core.EventLock
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.EventBinding
import cz.alldots.app.domain.EventBindingRepository
import cz.alldots.app.domain.EventBindingRole
import cz.alldots.app.domain.EventBindingState
import cz.alldots.app.domain.EventBindings
import cz.alldots.app.domain.RepositoryResult
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

/**
 * The calendar bindings of the space event of a Podrobnosti sheet, read again whenever the sheet reads its item. A
 * failed read keeps the bindings the sheet shows. [members] names the members a list of user ids stands for, those
 * it cannot name left out; [changed] runs whenever the bindings changed.
 */
internal class ItemBindingFlow(
    private val bindings: EventBindingRepository,
    private val scope: CoroutineScope,
    private val eventId: () -> String,
    private val members: suspend (List<String>) -> List<MemberView>,
    private val changed: () -> Unit,
) {
    private var read: EventBindings? = null
    private var job: Job? = null

    /** The active bindings as the sheet shows them, the source of truth first; empty until they were read. */
    var shown: List<ItemBinding> = emptyList()
        private set

    /** Reads the bindings of the event, the series' master for an occurrence. */
    fun load() {
        job?.cancel()
        job = scope.launch {
            val result = try {
                bindings.bindings(eventId())
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            }
            ensureActive()
            if (result !is RepositoryResult.Content) return@launch
            val active = result.value.bindings.filter { it.state == EventBindingState.ACTIVE }
            val named = members(active.mapNotNull { it.userId }).associateBy { it.userId }
            ensureActive()
            read = result.value
            shown = active.sortedBy { it.role }.map { ItemBinding(it.role.toItem(), it.userId?.let(named::get)) }
            changed()
        }
    }

    /** Whether the event has bindings and none of them is an active source of truth any more. */
    fun ended(): Boolean = read?.let { all -> all.bindings.isNotEmpty() && all.activeSourceOfTruth() == null } == true

    /**
     * Whether the person may change what the calendar holds of the event; `false` until the bindings were read, so that
     * nothing is changed that the server may refuse.
     */
    fun allowsCalendar(me: String?): Boolean = read?.allows(me) == true

    /**
     * Why the event's calendar keeps the person from changing it, `null` when it lets them. Until the bindings were read
     * it is [known], the lock of the item the sheet shows.
     */
    fun lock(known: EventLock?, me: String?): EventLock? {
        val bindings = read ?: return known
        return bindings.lock.takeUnless { bindings.allows(me) }
    }

    /** Whether the person's answer to the event goes through their own calendar: it carries their invitation. */
    fun answersThroughCalendar(me: String?): Boolean = me != null && read?.bindings.orEmpty().any {
        it.state == EventBindingState.ACTIVE && it.role == EventBindingRole.ATTENDEE && it.userId == me
    }
}

private fun EventBindings.activeSourceOfTruth(): EventBinding? =
    bindings.firstOrNull { it.role == EventBindingRole.SOURCE_OF_TRUTH && it.state == EventBindingState.ACTIVE }

/** A server that does not say [EventBindings.canChange] leaves the event to the member whose calendar holds it. */
private fun EventBindings.allows(me: String?): Boolean = canChange
    ?: activeSourceOfTruth().let { source -> source == null || source.userId == me || writeThrough }

private fun EventBindingRole.toItem(): ItemBindingRole = when (this) {
    EventBindingRole.SOURCE_OF_TRUTH -> ItemBindingRole.SOURCE_OF_TRUTH
    EventBindingRole.OBSERVER -> ItemBindingRole.OBSERVER
    EventBindingRole.ATTENDEE -> ItemBindingRole.ATTENDEE
}
