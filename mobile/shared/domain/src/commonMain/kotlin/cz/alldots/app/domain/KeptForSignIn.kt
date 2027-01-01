package cz.alldots.app.domain

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge

/**
 * Something a window keeps in memory for the person signed in, [empty] at first. It belongs to the sign-in it was kept
 * in: for any other one, also of the same person, and with nobody signed in it is [empty], and what was kept is dropped
 * when it is met.
 *
 * [signedIn] names the sign-in of now as [WrittenFor] names an account, `null` when nobody is signed in, and
 * [sessionChanges] emits when the window learned of a change of it. Only the main thread touches it.
 */
class KeptForSignIn<T>(
    private val empty: T,
    private val signedIn: () -> String?,
    private val sessionChanges: Flow<*>,
) {
    private class Kept<T>(val signIn: String?, val value: T)

    private val kept = MutableStateFlow(Kept(null, empty))

    /**
     * What a screen opened now reads and changes. It stays with the sign-in of now: once that is over it is empty for
     * good, and a screen still open can neither see nor change what the next one keeps.
     */
    fun opened(): Part = Part(signedIn())

    /** What is kept for the sign-in [signIn]. */
    inner class Part internal constructor(val signIn: String?) {
        val value: T
            get() {
                val now = signedIn()
                if (kept.value.signIn != now) kept.value = Kept(now, empty)
                return if (isOf(now)) kept.value.value else empty
            }

        /** [value] now and after each change of it, the end of the sign-in among them once the window learned of it. */
        val values: Flow<T> = merge(kept, sessionChanges).map { value }.distinctUntilChanged()

        /** Keeps what [next] makes of [value]; `false`, with nothing changed, once the sign-in is over. */
        fun change(next: (T) -> T): Boolean {
            val now = signedIn()
            if (isOf(now)) kept.value = Kept(now, next(value))
            return isOf(now)
        }

        private fun isOf(now: String?) = now != null && now == signIn
    }
}
