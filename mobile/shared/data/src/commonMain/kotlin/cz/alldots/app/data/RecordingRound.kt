package cz.alldots.app.data

import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.EndedSpaceTake
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.WrittenFor
import cz.alldots.app.domain.takeLeavesSpace
import cz.alldots.app.domain.takeOfEndedSpace
import kotlinx.coroutines.withContext
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.time.ExperimentalTime
import kotlin.time.Instant

/** The takes that wait on the device and what this process knows of them beside their notes. */
@OptIn(ExperimentalAtomicApi::class)
internal class TakesOnDevice(val offline: OfflineLayer, val files: KeptRecordingFiles) {
    /** The takes screens of this process hold: their screen decides them, not a round. */
    val held = AtomicReference<Set<String>>(emptySet())

    /**
     * The takes that are the person's own though their note could not be written so, each with the note it is to have: a
     * round writes it in any role.
     */
    val owed = AtomicReference<Map<String, RecordingNote>>(emptyMap())

    /**
     * The spaces, each with the person, that were found to have ended. Naming one to [SpaceMembership.refresh] again
     * would end it once more, which signals a change and so starts the next round at once.
     */
    val ended = AtomicReference<Set<Pair<String, String>>>(emptySet())

    /** Writes [note] of [owner] as [own], one of the person's own, or remembers that it is to be; whether it did. */
    fun makeOwn(owner: String, note: RecordingNote, own: RecordingNote = note.ofOwn()): Boolean {
        val written = files.write(owner, own)
        owed.change { if (written) it - note.id else it + (note.id to own) }
        return written
    }
}

/**
 * One round of [RecordingOutbox] over the takes of [owner], the person of [session]: it decides the takes of spaces and
 * sends what may be sent through [api], the one of the person's own tenant. [again] asks for another round.
 */
@OptIn(ExperimentalAtomicApi::class, ExperimentalTime::class)
internal class RecordingRound(
    private val device: TakesOnDevice,
    private val api: AuthenticatedApi,
    private val session: StoredSession,
    private val owner: String,
    private val now: () -> Instant,
    private val again: () -> Unit,
) {
    private val files = device.files

    suspend fun run() {
        val writable = decide()
        withContext(WrittenFor(accountKey(session))) { send(writable) }
    }

    /**
     * The takes that may be sent now: no screen of this process holds them, and no refusal is recent. Ask for the
     * [TakesOnDevice.owed] ones only after this, as a screen names one there before it lets go of it.
     */
    private fun due(): List<RecordingNote> =
        files.list(owner) { device.held.load() }.filter { isDue(it.nextAttemptAt, now()) }

    /** Whether the event of this take is one the device made and the server does not know yet. */
    private suspend fun RecordingNote.waitsForItsEvent(): Boolean =
        eventId != null && device.offline.creationWaits(accountKey(session), eventId)

    /** Decides the takes of spaces, and answers the spaces whose takes are to be sent there. */
    private suspend fun decide(): Set<String> {
        val due = due()
        val owed = device.owed.load()
        val (own, others) = due.partition { it.id in owed }
        own.forEach { device.makeOwn(owner, it, owed.getValue(it.id)) }
        val writable = mutableSetOf<String>()
        for ((space, notes) in others.filter { !it.waitsForItsEvent() }.groupBy { it.space }) {
            val settled = if (space == null) Settled.DECIDED else settle(space, notes)
            if (settled == Settled.UNREADABLE) break
            if (space != null && settled == Settled.WRITABLE) writable += space
        }
        return writable
    }

    /** What a round learned of the takes of one space. */
    private enum class Settled {
        /** The server's list of spaces could not be read, or the person changed meanwhile. */
        UNREADABLE,

        /** The person may write in the space, so the takes are sent there. */
        WRITABLE,

        /** The takes are the person's own from now on, or nobody can say what is to become of them. */
        DECIDED,
    }

    /** Decides the takes of [space]. */
    private suspend fun settle(space: String, notes: List<RecordingNote>): Settled {
        val epoch = api.spaceEpoch(space)
        val knownToHaveEnded = (owner to space) in device.ended.load()
        val active = api.spaces.refresh(unlisted = space.takeUnless { knownToHaveEnded })
        return when {
            active == null -> Settled.UNREADABLE
            space in active -> settleActive(space, notes)
            knownToHaveEnded || api.spaceEpoch(space) != epoch -> settleEnded(space, notes)
            // What became of the space could not be read, so its takes stay.
            else -> Settled.DECIDED
        }
    }

    private suspend fun settleActive(space: String, notes: List<RecordingNote>): Settled {
        val role = roleIn(space)
        // Another person may have signed in while the list or the role was read.
        if (api.session() != session) return Settled.UNREADABLE
        device.ended.change { it - (owner to space) }
        return when {
            role == null -> Settled.DECIDED
            takeLeavesSpace(lost = false, readOnly = role == SpaceRole.VIEWER) -> {
                notes.forEach { device.makeOwn(owner, it) }
                Settled.DECIDED
            }
            else -> Settled.WRITABLE
        }
    }

    private suspend fun settleEnded(space: String, notes: List<RecordingNote>): Settled {
        val lost = isLost(api, space, notes)
        // Another person may have signed in while the list or the project was read.
        if (api.session() != session) return Settled.UNREADABLE
        device.ended.change { it + (owner to space) }
        when (takeOfEndedSpace(lost)) {
            EndedSpaceTake.STAYS -> Unit
            EndedSpaceTake.OWN -> notes.forEach { device.makeOwn(owner, it) }
            EndedSpaceTake.OWN_WITH_ITS_EVENT -> notes.forEach { device.makeOwn(owner, it, it.ofOwn(it.eventId)) }
        }
        return Settled.DECIDED
    }

    private suspend fun roleIn(space: String): SpaceRole? {
        val listed = HttpSpacesRepository(api).spaces() as? RepositoryResult.Content
        return listed?.value?.firstOrNull { it.id == space }?.role
    }

    /**
     * Sends the takes that are the person's own or of a space of [writable]. Once they signed out nothing more goes
     * out, which ends the round.
     */
    private suspend fun send(writable: Set<String>) {
        val due = due()
        val owed = device.owed.load()
        val notes = due
            .map { if (it.space == null) owed[it.id] ?: it else it }
            .filter { it.space == null || (it.space in writable && it.id !in owed) }
        for (note in notes) {
            if (!note.waitsForItsEvent() && !goesOnAfter(note)) break
        }
    }

    /** Sends [note] and does what the answer says; `false` when the round ends with it. */
    private suspend fun goesOnAfter(note: RecordingNote): Boolean {
        val bytes = files.bytes(owner, note.id) ?: return true
        val answer = sendKeptTake(api, note, bytes)
        when (answer) {
            KeptTakeAnswer.ON_SERVER -> files.delete(owner, note.id)
            KeptTakeAnswer.OWN_FROM_NOW -> if (device.makeOwn(owner, note)) again()
            KeptTakeAnswer.SPACE_ENDED -> again()
            // One whose note cannot be written is only sent again sooner.
            KeptTakeAnswer.REFUSED ->
                files.write(owner, note.copy(nextAttemptAt = (now() + REFUSED_CAPTURE_WAIT).toString()))
            KeptTakeAnswer.BUSY, KeptTakeAnswer.ROUND_ENDS -> Unit
        }
        return answer != KeptTakeAnswer.ROUND_ENDS
    }
}

/**
 * Whether the space [space], which ended, is lost, not one whose shared project came back to the person; `null`
 * when nobody can say. A run that applied a return forgot the space, so it then reads as lost: the project a take
 * names is asked about once more.
 */
private suspend fun isLost(api: AuthenticatedApi, space: String, notes: List<RecordingNote>): Boolean? {
    val projectId = notes.firstNotNullOfOrNull { it.projectId }
    return when {
        api.moves.tenantOf("", space) != space -> false
        projectId == null -> true
        else -> {
            val answer = api.whereIs(space, projectId) as? ApiResponse.Failure
            when {
                answer?.itemMoved() != null -> false
                answer?.status == AuthenticatedApi.NOT_FOUND_STATUS -> true
                else -> null
            }
        }
    }
}

/** The take as one of the person's own recordings, without an event unless [eventId] names one of theirs. */
internal fun RecordingNote.ofOwn(eventId: String? = null) =
    copy(space = null, eventId = eventId, projectId = null, nextAttemptAt = null)
