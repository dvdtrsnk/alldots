package cz.alldots.app.presentation

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.domain.WrittenFor
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Base for shared screen logic. A screen has one immutable [State], user intents as [Action], and
 * one-time native requests (navigation, dialogs) as [Effect].
 *
 * Lifetime: on Android a `ViewModelStore` owns the instance and clears it when its owner is gone; Android
 * never calls [close]. An owner without a store (the Apple CoreKit bridge, through its lease) calls [close]
 * when the screen is gone. Clearing and [close] both cancel [viewModelScope] and close the effect channel:
 * [isClosed] turns `true`, [effects] completes, an effect emitted afterwards is dropped, and [state] keeps
 * its last value.
 *
 * Account: the work in [viewModelScope], what runs under `NonCancellable` included, belongs to one account
 * ([WrittenFor]), that of its first request. An instance that is still there when another person signs in sends nothing
 * more; its requests fail as unauthorized.
 */
abstract class ScreenViewModel<State : Any, Action : Any, Effect : Any>(initialState: State) :
    ViewModel(CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate + WrittenFor.open())) {
    private val mutableState = MutableStateFlow(initialState)
    private val effectChannel = Channel<Effect>(Channel.UNLIMITED)

    /** The app modules the window last reported as switched off to [finishWhenSwitchedOff]; `null` before the first. */
    private var reportedOff: Set<AppModuleKey>? = null

    /** The app modules that were off when the window first reported and have not been on since. */
    private var offAtOpening: Set<AppModuleKey> = emptySet()

    /** How [finishWhenSwitchedOff] ends this screen; `null` for a screen that does not. */
    private var departure: (() -> Unit)? = null

    /** Current screen state. Collectors always receive the latest value first. */
    val state: StateFlow<State> = mutableState.asStateFlow()

    /**
     * One-time requests to the native owner, carried by an unlimited channel. Effects are delivered in
     * emission order, each to at most one collector, and never replayed; effects emitted while nobody collects
     * wait for the next collector. A collector that is cancelled after the channel handed it an effect but
     * before it resumed drops that effect (the prompt cancellation of kotlinx.coroutines), so on its own this
     * flow delivers each effect at most once.
     *
     * Collect it once per ViewModel, in a host that cannot be cancelled in that window: Android's
     * `CollectEffects` (`:android:core:ui`) collects on `Dispatchers.Main.immediate`, so an effect emitted on
     * the main thread is processed before any lifecycle event can cancel the collector, and each Apple CoreKit
     * bridge collects once for its whole life into its `EffectQueue`. A second collector would split the
     * effects. Because every effect is emitted on the main thread (see [emit]), each one is delivered exactly
     * once while the ViewModel (Android) or its bridge (Apple) lives.
     *
     * After clearing or [close], the flow hands out the effects emitted before and then completes.
     */
    val effects: Flow<Effect> = effectChannel.receiveAsFlow()

    /** `true` once [close] ran or the owning `ViewModelStore` cleared this instance; never `false` again. */
    val isClosed: Boolean get() = !viewModelScope.isActive

    /** The only input; hosts call it on the main thread. A concrete ViewModel ignores it once [isClosed]. */
    abstract fun onAction(action: Action)

    /**
     * Ends this ViewModel for an owner without a `ViewModelStore`, as clearing does: cancels [viewModelScope]
     * and closes the effect channel. Idempotent; see the class documentation for what stays and what is
     * dropped.
     */
    fun close() {
        viewModelScope.cancel()
        effectChannel.close()
    }

    /**
     * Called when the owning `ViewModelStore` clears this instance, which also cancels [viewModelScope].
     * Closes the effect channel, so clearing ends everything [close] ends.
     */
    override fun onCleared() {
        effectChannel.close()
    }

    protected fun update(transform: (State) -> State) {
        mutableState.update { lifelong(transform(it)) }
    }

    /**
     * Applied to every state [update] publishes, for what a screen keeps for its whole life (the space it shows, what
     * its member may do there), which a state replaced wholesale would otherwise lose.
     */
    protected open val lifelong: (State) -> State get() = { it }

    /**
     * Sends a one-time request to the native owner, dropped once this ViewModel is closed. Call it only on the
     * main thread, from [onAction] or from work in [viewModelScope] (which runs on `Dispatchers.Main.immediate`):
     * an effect emitted on another thread keeps only the at-most-once guarantee of [effects].
     */
    protected fun emit(effect: Effect) {
        effectChannel.trySend(effect)
    }

    /**
     * Runs [reload] on every event of [changes], the writes of the window this screen belongs to, for as long as
     * the screen lives (docs/adr/2026-11-16-open-mobile-screens-reload-after-any-write-of-their-window.md).
     * [reload] is the screen's own quiet refresh, so what is on screen stays until the answer replaces it. A screen
     * whose load replaces the one under way names it in [reading], so a change does not interrupt it
     * ([reloadAfterReads]).
     */
    protected fun reloadOnChanges(changes: Flow<Unit>, reading: () -> Job? = { null }, reload: () -> Unit) {
        viewModelScope.launch { changes.reloadAfterReads(reading, reload) }
    }

    /**
     * Ends the screen on its own, for a screen whose owner is to remove it from its stack: shows [last], sends
     * [farewell] once and closes this ViewModel ([close]), so nothing runs for the screen any more and the effect is
     * still handed to the host. [last] shows nothing of what the screen showed.
     */
    protected fun finish(last: State, farewell: Effect) {
        update { last }
        emit(farewell)
        close()
    }

    /**
     * Ends the screen ([finish]) when the window reports the app module [module] names as switched off
     * ([switchedOff]), for as long as the screen lives. [module] is the app module the screen shows data of right now,
     * or `null` while it shows none, so a screen that has not read its data yet, or whose database belongs to no app
     * module, never ends this way: a screen that is still reading asks [finishIfSwitchedOff] when its read answers,
     * because the report this collects has come and gone by then.
     */
    protected fun finishWhenSwitchedOff(
        switchedOff: Flow<Set<AppModuleKey>>,
        module: () -> AppModuleKey?,
        last: State,
        farewell: Effect,
    ) {
        departure = { finish(last, farewell) }
        followSwitchedOff(switchedOff) { off -> if (module()?.let { it in off } == true) departure?.invoke() }
    }

    /**
     * Follows the app modules the window reports as switched off ([switchedOff]) for as long as the screen lives,
     * without ending it, for a screen that cannot tell which app module it belongs to: it asks
     * [anAppModuleWentOffSinceOpening] when something it reads says its data is gone. [reported] runs on every report.
     */
    protected fun followSwitchedOff(
        switchedOff: Flow<Set<AppModuleKey>>,
        reported: (Set<AppModuleKey>) -> Unit = {},
    ) {
        viewModelScope.launch {
            switchedOff.collect { off ->
                offAtOpening = reportedOff?.let { offAtOpening intersect off } ?: off
                reportedOff = off
                reported(off)
            }
        }
    }

    /**
     * Ends the screen as [finishWhenSwitchedOff] does when the window last reported [module] as switched off, and says
     * whether it did. With [sinceOpening] only an app module that was reported off after this screen opened counts,
     * so the screen was reading it, or showing it, when it went off: a module that was off already when the screen
     * opened and has not been on since does not, because the failure of such a screen's read is the answer it was
     * opened for, and stays shown.
     */
    protected fun finishIfSwitchedOff(module: AppModuleKey?, sinceOpening: Boolean = false): Boolean {
        val leave = departure
        val off = module != null && reportedOff?.contains(module) == true && (!sinceOpening || module !in offAtOpening)
        if (leave != null && off) leave()
        return leave != null && off
    }

    /**
     * Whether the window reported an app module that owns databases as switched off that was not off, without a break,
     * since this screen opened: what a screen that cannot name its app module knows about why its data may be gone.
     * `false` before the window reported anything and for the app modules that were off when the screen opened, as for
     * [finishIfSwitchedOff] with `sinceOpening`.
     */
    protected fun anAppModuleWentOffSinceOpening(): Boolean =
        reportedOff?.any { it.ownsDatabases && it !in offAtOpening } == true
}
