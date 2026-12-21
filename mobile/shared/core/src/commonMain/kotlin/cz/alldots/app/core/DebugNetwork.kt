package cz.alldots.app.core

import kotlin.concurrent.atomics.AtomicBoolean
import kotlin.concurrent.atomics.ExperimentalAtomicApi

/**
 * A switch for measuring and testing what the app does without a connection: while [blocked] holds, every request the
 * app would send to a server fails as one that got no answer, and the sync socket does not open. Nothing sets it in a
 * normal run; a test or the debug menu does.
 */
@OptIn(ExperimentalAtomicApi::class)
object DebugNetwork {
    private val blockedFlag = AtomicBoolean(false)

    var blocked: Boolean
        get() = blockedFlag.load()
        set(value) = blockedFlag.store(value)
}
