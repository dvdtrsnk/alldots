package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.WrittenForKey
import kotlinx.coroutines.currentCoroutineContext

/** The device of the running test: who is [signedIn] on it. [MainDispatcherTest] signs `me` in before each test. */
object TestDevice {
    var signedIn: String? = "me"
}

/**
 * Why a fake server does not see a request of this coroutine, or `null` when it does: as the real calls do, it settles
 * a [cz.alldots.app.domain.WrittenFor] that is open on the account signed in, and refuses a request of another one.
 */
suspend fun heldBack(): RepositoryResult.Failure? {
    val goesOut = TestDevice.signedIn?.let { currentCoroutineContext()[WrittenForKey]?.admits(it) != false } == true
    return if (goesOut) null else RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
}
