package cz.alldots.app.presentation

import cz.alldots.app.domain.WrittenForKey
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob

/**
 * What one part of a screen's logic (a flow) may do to the ViewModel that owns it: launch work in its scope, which
 * is cancelled when the ViewModel is closed, read and replace its state, and emit its effects.
 */
internal class FlowHost<State : Any, Effect : Any>(
    val scope: CoroutineScope,
    private val read: () -> State,
    private val replace: ((State) -> State) -> Unit,
    private val send: (Effect) -> Unit,
) {
    val state: State get() = read()

    fun update(transform: (State) -> State) = replace(transform)

    fun emit(effect: Effect) = send(effect)
}

/**
 * A scope for the writes of this screen's scope that closing the screen does not cancel; they belong to the same
 * account as its other work.
 */
internal fun CoroutineScope.forLastingWrites(): CoroutineScope = CoroutineScope(coroutineContext + SupervisorJob())

/**
 * The account the work of this screen's scope belongs to; [signedIn], the one signed in now, while the screen sent no
 * request yet.
 */
internal fun CoroutineScope.accountOr(signedIn: String?): String? {
    val work = coroutineContext[WrittenForKey]
    return if (work == null) signedIn else work.accountOr(signedIn)
}
