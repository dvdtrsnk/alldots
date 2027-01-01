package cz.alldots.app.presentation

import cz.alldots.app.domain.KeptForSignIn
import cz.alldots.app.domain.SempRefInput
import cz.alldots.app.domain.SempRefKind
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.flow.Flow
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/** What kind of object a person drops on the Semp bubble; each has its own icon and colour on screen. */
enum class SempTargetKind {
    TASK,
    EVENT,
    MAIL,
    INBOX,
    JOURNAL,
    PROJECT,
    PERSON,
    COMPANY,
    FILE,
    NOTE,
    PAGE,
    RECORDING,
    FINANCE,
    HEALTH,
    RECIPE,
    BOOK,
    MOVIE,
    RUN,
    OTHER,
}

/**
 * The object under the bubble when it is let go: what it is, how it is named, and how the server names it. A target
 * with no [itemId] and [databaseId] (or [runId] for a run, [mailThreadId] for mail) cannot be sent to Semp.
 */
data class SempTarget(
    val kind: SempTargetKind,
    val title: String,
    val meta: String?,
    val itemId: String?,
    val databaseId: String?,
    val mailThreadId: String?,
    val runId: String?,
    /** The space the object is in; `null` for the person's own. */
    val spaceId: String? = null,
) {
    /** The [SempAttachment.key] this object is staged under; `null` when it cannot be sent. */
    val attachmentKey: String? get() = toRef()?.let { "${it.kind}:${it.id}" }
}

/** An object attached to the next message to Semp. [key] tells two attachments of the same object apart. */
data class SempAttachment(val key: String, val kind: SempTargetKind, val title: String, val meta: String?)

internal enum class SempStaging { ADDED, DUPLICATE, UNSENDABLE }

/**
 * What the bubble and the chat share while a window lives: the objects staged for the next message, and the notices
 * of the status the person already closed. Both belong to one sign-in ([KeptForSignIn]), which [signedIn] names and
 * [sessionChanges] tells the end of. A window has one session, so two windows never stage each other's objects.
 * Only the main thread touches it.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class SempSession(signedIn: () -> String?, sessionChanges: Flow<*>) {
    private val kept = KeptForSignIn(SempKept(), signedIn, sessionChanges)

    /** What the bubble or a chat opened now works with, until the sign-in of now ends. */
    internal fun opened() = SempScreenSession(kept.opened())
}

/** An object staged for the next message and the reference it is sent as. */
internal data class SempStaged(val attachment: SempAttachment, val ref: SempRefInput)

/** What a [SempSession] keeps: the objects in the order they were staged, and the notices closed. */
internal data class SempKept(val staged: List<SempStaged> = emptyList(), val closedNotices: Set<String> = emptySet()) {
    val attachments: List<SempAttachment> get() = staged.map { it.attachment }
}

/** The [SempSession] as one screen sees it: empty, and taking nothing, once the sign-in it was opened in ended. */
internal class SempScreenSession(private val kept: KeptForSignIn<SempKept>.Part) {
    /** The sign-in the screen was opened in, `null` when nobody was signed in. */
    val signIn: String? get() = kept.signIn
    val value: SempKept get() = kept.value
    val values: Flow<SempKept> get() = kept.values

    /** Stages [target] for the next message, unless it is already staged or cannot be sent. */
    fun stage(target: SempTarget): SempStaging {
        val ref = target.toRef()
        val key = target.attachmentKey
        return when {
            ref == null || key == null -> SempStaging.UNSENDABLE
            value.staged.any { it.attachment.key == key } -> SempStaging.DUPLICATE
            else -> {
                val staged = SempStaged(SempAttachment(key, target.kind, target.title, target.meta), ref)
                if (kept.change { it.copy(staged = it.staged + staged) }) SempStaging.ADDED else SempStaging.UNSENDABLE
            }
        }
    }

    /** Takes back exactly the attachments named by [keys]; ones staged meanwhile stay. */
    fun unstage(keys: Set<String>) {
        kept.change { now -> now.copy(staged = now.staged.filterNot { it.attachment.key in keys }) }
    }

    fun closeNotice(id: String) {
        kept.change { it.copy(closedNotices = it.closedNotices + id) }
    }
}

private fun SempTarget.toRef(): SempRefInput? = when (kind) {
    SempTargetKind.RUN -> runId?.let { SempRefInput(SempRefKind.AGENT_RUN, it, null) }
    // A conversation of a project's mail has no thread of the person's mail: it is handed over as its item.
    SempTargetKind.MAIL -> mailThreadId?.let { SempRefInput(SempRefKind.MAIL_THREAD, it, null) } ?: itemRef()
    SempTargetKind.TASK, SempTargetKind.EVENT, SempTargetKind.INBOX, SempTargetKind.JOURNAL,
    SempTargetKind.PROJECT, SempTargetKind.PERSON, SempTargetKind.COMPANY, SempTargetKind.FILE,
    SempTargetKind.NOTE, SempTargetKind.PAGE, SempTargetKind.RECORDING, SempTargetKind.FINANCE, SempTargetKind.HEALTH,
    SempTargetKind.RECIPE, SempTargetKind.BOOK, SempTargetKind.MOVIE, SempTargetKind.OTHER -> itemRef()
}

private fun SempTarget.itemRef(): SempRefInput? = itemId?.let {
    SempRefInput(SempRefKind.ITEM, it, databaseId, spaceId?.let(Tenant::Space) ?: Tenant.Personal)
}
