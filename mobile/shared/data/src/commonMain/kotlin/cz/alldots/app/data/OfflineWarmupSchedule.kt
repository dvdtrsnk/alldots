package cz.alldots.app.data

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.concurrent.atomics.AtomicBoolean
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlin.time.TimeMark
import kotlin.time.TimeSource

/** How often, at most, the offline set of one account is read ahead of the screens. */
internal val WARMUP_EVERY: Duration = 30.minutes

/**
 * When the offline set is read ahead of the screens (docs/adr/2026-11-23-mobile-keeps-the-answers-of-the-offline-
 * set.md). A warm-up becomes due when a window registers its [OfflineWarmup] ([register]), when an answer ends the
 * offline state and when a sync socket connects ([due]); [runIfDue] runs once the queue replay that follows has
 * finished. It runs the warm-up of the window registered last: the person's own, then that of each shared project the
 * device lists ([OfflineWarmup.runProject]), each at most once every [WARMUP_EVERY] per account and tenant for the
 * whole process, so a project that is new is read at once. Nothing runs while the process is offline or without a
 * session, and the warm-up stops once the process turns offline; a due warm-up that cannot run then is dropped, and the
 * next trigger makes one due again.
 */
@OptIn(ExperimentalAtomicApi::class)
internal class OfflineWarmupSchedule(private val state: LayerState, private val timeSource: TimeSource) {
    private val pending = AtomicBoolean(false)
    private val warmup = AtomicReference<OfflineWarmup?>(null)
    private val lock = Mutex()
    private val started = HashMap<Started, TimeMark>()

    /** The window's [next] reads ahead from now on; a warm-up is due. */
    fun register(next: OfflineWarmup) {
        warmup.store(next)
        pending.store(true)
    }

    fun due() {
        pending.store(true)
    }

    /** Runs the registered warm-up when one is due and may run now. */
    suspend fun runIfDue() {
        val due = pending.exchange(false)
        val next = warmup.load()?.takeIf { due }
        val account = next?.account()
        if (next != null && account != null) run(next, account)
    }

    private suspend fun run(next: OfflineWarmup, account: String) {
        if (!offline() && startsNow(Started(account))) next.run { !offline() }
        for (space in next.spaces()) {
            if (offline() || next.account() != account) return
            // A space lost and joined again lost what was kept of it, so it is read again.
            if (startsNow(Started(account, space, next.epochOf(space)))) next.runProject(space) { !offline() }
        }
    }

    private suspend fun offline(): Boolean = state.locked { state.connectivity.offline }

    /** Whether the warm-up of [tenant] may start now, [WARMUP_EVERY] after the last one; marks it as started. */
    private suspend fun startsNow(tenant: Started): Boolean = lock.withLock {
        val last = started[tenant]
        val may = last == null || last.elapsedNow() >= WARMUP_EVERY
        if (may) started[tenant] = timeSource.markNow()
        may
    }

    /** The tenant of [account] a warm-up is of: its own, or the space [space] as it was joined in [epoch]. */
    private data class Started(val account: String, val space: String? = null, val epoch: Int = 0)
}
