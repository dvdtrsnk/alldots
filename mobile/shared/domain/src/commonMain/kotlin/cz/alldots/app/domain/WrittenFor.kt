package cz.alldots.app.domain

import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext

/**
 * Names the account the requests of a coroutine are made for, as [cz.alldots.app.domain.note.NotePageRepository.author]
 * names it: a request goes out only with the session of that account, and fails as unauthorized without being sent
 * once another person, or nobody, is signed in. `WrittenFor(null)` names nobody, so nothing is sent for it.
 *
 * One that is [open] names nobody yet: the first request that takes a session settles it on the account of that
 * session, once and for all. Work that starts other coroutines hands the same element on to them, so all of it
 * belongs to one account.
 */
@OptIn(ExperimentalAtomicApi::class)
class WrittenFor private constructor(named: Named?) : AbstractCoroutineContextElement(WrittenForKey) {
    constructor(account: String?) : this(Named(account))

    private class Named(val account: String?)

    private val settled = AtomicReference(named)

    /** Whether a request may go out with the session of [account]; an open element is settled on it. */
    fun admits(account: String): Boolean {
        settled.compareAndSet(null, Named(account))
        return settled.load()?.account == account
    }

    /** The account named, `null` for nobody; while the element is open, [signedIn], the one signed in now. */
    fun accountOr(signedIn: String?): String? {
        val named = settled.load() ?: return signedIn
        return named.account
    }

    companion object {
        /** An element that the first request settles. */
        fun open(): WrittenFor = WrittenFor(named = null)
    }
}

/** The key of [WrittenFor]. */
object WrittenForKey : CoroutineContext.Key<WrittenFor>
