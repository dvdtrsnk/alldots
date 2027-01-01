package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InboxItemRefusal
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flowOf

/** What a change the device made did: created something, changed it, deleted it, or anything else. */
enum class ChangeKind { CREATED, CHANGED, DELETED, OTHER }

/**
 * One property that a refused change of a space did not write, since another member wrote it: what the [property] is
 * called, what the change set ([mine]) and what the other member has there ([theirs]). A text is empty for no value;
 * both are `null` for values the device has no words for. With [isNote] both are the stored Markdown of a note, which a
 * person reads through [noteText]; otherwise they are shown as they are.
 */
data class RefusedValue(
    val property: String,
    val mine: String?,
    val theirs: String?,
    val isNote: Boolean = false,
)

/**
 * A change the device made that the server refused: [id] names it for [OfflineStatusSource.retry] and
 * [OfflineStatusSource.discard], [title] is what the item it was made to is called when the device knew it, [kind]
 * what it did and [reason] why the server refused it; [inboxItem] says more for a captured Inbox item whose card is in
 * a space, and [values] what it did not write over another member's. [text] is what the person wrote in a page that
 * the server never took, as Markdown. A change with no [canRetry] cannot be sent again.
 */
data class RefusedChange(
    val id: String,
    val title: String?,
    val kind: ChangeKind,
    val reason: FailureKind,
    val inboxItem: InboxItemRefusal? = null,
    val values: List<RefusedValue> = emptyList(),
    val text: String? = null,
    val canRetry: Boolean = true,
)

/**
 * What the device has not brought to the server yet
 * (docs/adr/2026-12-16-mobile-the-device-answers-a-write-at-once-and-the-server-decides.md): whether the process is
 * [offline], how many changes of the signed-in account are [waiting] for the server, those in the queue and the
 * captures of the Inbox, and the changes the server refused ([refused], [failed] of them) since they were last
 * forgotten, oldest first.
 *
 * [lostOnSignOut] is how many changes ending the session would delete: those in the queue and the pages with a text the
 * server does not hold, of shared projects too, each kept copy of a page as one. The captures stay on the device and are
 * not among them.
 */
data class OfflineStatus(
    val offline: Boolean,
    val waiting: Int,
    val failed: Int,
    val refused: List<RefusedChange> = emptyList(),
    val lostOnSignOut: Int = 0,
)

/** The offline state and the queue of the signed-in account, as they change. */
interface OfflineStatusSource {
    /** The current status first, then every change. */
    val status: Flow<OfflineStatus>

    /** Forgets the refused changes recorded for the signed-in account. */
    suspend fun forgetFailures()

    /** Sends the refused change [id] once more, behind the changes that wait; nothing when it is not recorded. */
    suspend fun retry(id: String)

    /** Forgets the refused change [id]; nothing when it is not recorded. */
    suspend fun discard(id: String)
}

/** The status of a device that keeps nothing: online, with nothing waiting and nothing refused. */
object NoOfflineStatus : OfflineStatusSource {
    override val status: Flow<OfflineStatus> = flowOf(OfflineStatus(offline = false, waiting = 0, failed = 0))

    override suspend fun forgetFailures() = Unit

    override suspend fun retry(id: String) = Unit

    override suspend fun discard(id: String) = Unit
}
