package cz.alldots.app.presentation

import cz.alldots.app.domain.SignedInPerson
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * The person one recording belongs to: whoever is signed in ([signedIn]) as this is made, just before the microphone
 * opens or a file is taken. Their [name] is read from then on, because it cannot be had once they signed out; it is
 * there at once when the person [before] had it in the same session. Nothing is requested.
 */
internal class TakePerson(
    private val signedIn: () -> SignedInPerson?,
    scope: CoroutineScope,
    before: TakePerson? = null,
) {
    private val beganWith = signedIn()

    /** Whether anybody was signed in, so that a recording has an owner; one without is not begun. */
    val isSomebody: Boolean get() = beganWith != null

    /** The name the device keeps their recordings under; `null` until it was read and when it knows none. */
    var name: String? = before?.takeIf { it.beganWith?.account == beganWith?.account }?.name
        private set

    private val naming: Job = scope.launch(start = CoroutineStart.UNDISPATCHED) {
        if (name == null) name = beganWith?.name()
    }

    val isNamed: Boolean get() = naming.isCompleted

    suspend fun named() = naming.join()

    /** Whether the recording began with the very session that is signed in now. */
    fun sessionGoesOn(): Boolean = beganWith != null && signedIn()?.account == beganWith.account

    /**
     * The sign-in of now when it is one of this person, else `null`. The session the recording began with is theirs
     * without a further question; another one is when the device has a name for both and they are the same.
     */
    suspend fun here(): SignedInPerson? {
        val now = signedIn()
        if (now == null || now.account == beganWith?.account) return now
        naming.join()
        return now.takeIf { name != null && it.name() == name }
    }
}
