package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SignedInPerson
import cz.alldots.app.domain.WrittenForKey
import kotlinx.coroutines.currentCoroutineContext

/** What [TestDevice.names] holds before each test. */
val KNOWN_PEOPLE = mapOf("me" to "me", "me-again" to "me", "other" to "other")

/** The device of the running test: who is [signedIn] on it. [MainDispatcherTest] signs `me` in before each test. */
object TestDevice {
    /** The account of the session signed in. */
    var signedIn: String? = "me"

    /** The name the device has for the person of each account; `me` and `me-again` are two sign-ins of one. */
    var names = KNOWN_PEOPLE

    fun signIn(): SignedInPerson? = signedIn?.let { account -> SignedInPerson(account) { names[account] } }
}

/**
 * Why a fake server does not see a request of this coroutine, or `null` when it does: as the real calls do, it settles
 * a [cz.alldots.app.domain.WrittenFor] that is open on the account signed in, and refuses a request of another one.
 */
suspend fun heldBack(): RepositoryResult.Failure? {
    val goesOut = TestDevice.signedIn?.let { currentCoroutineContext()[WrittenForKey]?.admits(it) != false } == true
    return if (goesOut) null else RepositoryResult.Failure(FailureKind.UNAUTHORIZED)
}
