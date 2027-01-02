package cz.alldots.app.data

import cz.alldots.app.core.CapturedAudio
import cz.alldots.app.domain.KeptTake
import cz.alldots.app.domain.SignedInPerson
import cz.alldots.app.domain.SpaceAccess
import cz.alldots.app.domain.SpaceTakes
import cz.alldots.app.domain.TakeKeeper
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.time.Clock
import kotlin.time.ExperimentalTime
import kotlin.time.Instant
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

/**
 * The takes that wait on the device
 * (docs/adr/2027-01-01-mobile-only-the-person-throws-a-recording-away.md), one per process and offline layer ([of]), in
 * the same way the captures wait ([CaptureOutbox]): every file a recorder made and the server does not have yet.
 *
 * A screen of this process holds the takes it made until it is done with them ([KeptTake]), and no round touches one
 * meanwhile. The others, those of an earlier run among them, are sent one after the other, when a screen leaves one,
 * when what the device keeps may differ from the server (which includes reaching it again) and when a window starts, by
 * the person they belong to only, to where their note says ([sendKeptTake]). One goes from the device once the server
 * has it. One the server refuses waits for [REFUSED_CAPTURE_WAIT] and the round goes on; one made at an event whose
 * creation still waits on the device waits for that. The server takes the same bytes once within a tenant, so one sent
 * again to the same one makes no second recording.
 *
 * A take of a space is decided first, once the server's list of spaces was read ([SpaceMembership.refresh]): it is
 * handed over when its space is lost or the list names the person as its viewer, sent to the space when they may write
 * there, sent to their own recordings with its event when its shared project came back to them, and stays while nobody
 * can say. A take that could not be handed over is remembered for the life of the process: each round tries that again
 * in place of sending it to the space.
 */
@OptIn(ExperimentalAtomicApi::class, ExperimentalTime::class, ExperimentalUuidApi::class)
class RecordingOutbox internal constructor(
    private val offline: OfflineLayer,
    private val scope: CoroutineScope,
    private val newId: () -> String = { Uuid.random().toString() },
    writeNote: (path: String, text: String) -> Boolean = ::writeCacheFile,
    private val now: () -> Instant = { Clock.System.now() },
) {
    private val files = KeptRecordingFiles(offline.store.directory, offline.store.json, writeNote)
    private val device = TakesOnDevice(offline, files)
    private val sender = AtomicReference<AuthenticatedApi?>(null)

    private val rounds = OneRoundAtATime(scope) { pass() }
    private val following = AtomicReference(false)

    /** A window starts: the takes go out through its [api], that of the person's own tenant, from now on. */
    fun attach(api: AuthenticatedApi) {
        sender.store(api)
        if (following.compareAndSet(false, true)) scope.launch { offline.keptMayHaveChanged.collect { sendSoon() } }
        sendSoon()
    }

    /** Starts a round in the background, or makes the one under way look at the directory once more. */
    internal fun sendSoon() {
        scope.launch { rounds.join() }
    }

    /** The takes of one recorder of the space [spaceId], whose api is [api]. */
    fun takesOf(api: AuthenticatedApi, spaceId: String): SpaceTakes = Takes(api, spaceId)

    /** Keeps the file of [audio] for [owner] with the note of [noteOf]; `null` when it cannot be kept. */
    internal fun keep(
        owner: String,
        audio: CapturedAudio,
        noteOf: (id: String) -> RecordingNote,
    ): KeptTake? {
        val bytes = readRecordedFile(audio.path) ?: return null
        val note = noteOf(newId())
        // Named before the bytes are written, so that no round takes them for the rest of a take that never was.
        device.held.change { it + note.id }
        val written = files.add(owner, note, bytes)
        if (!written) files.delete(owner, note.id)
        return if (written) Take(owner, note) else null
    }

    private inner class Takes(private val api: AuthenticatedApi, private val spaceId: String) : SpaceTakes {
        private val epoch = api.spaceEpoch(spaceId)
        private var projectId: String? = null

        override val lost: Flow<Unit> = api.lostSpaces.filter { it == spaceId }.map { }

        override val changed: Flow<Unit> = offline.keptMayHaveChanged

        override fun isLost(): Boolean =
            api.spaceEpoch(spaceId) != epoch && api.moves.tenantOf("", spaceId) == spaceId

        override suspend fun prepare() {
            val signedIn = api.account() ?: return
            projectId = offline.store.spaces.project(signedIn, spaceId)
        }

        override fun keep(audio: CapturedAudio, eventId: String?, person: String): KeptTake? =
            keep(person, audio) { id -> noteOf(id, audio, eventId, spaceId, projectId) }
    }

    private inner class Take(
        private val owner: String,
        private val note: RecordingNote,
    ) : KeptTake {
        // It stays among the held ones: a round that listed it before must not send it.
        override fun drop() = files.delete(owner, note.id)

        override fun leave() = giveUp()

        override fun handOver(): Boolean {
            val written = note == note.ofOwn() || files.write(owner, note.ofOwn())
            val isOwn = written || note.space == null
            if (isOwn && !written) device.owed.change { it + (note.id to note.ofOwn()) }
            if (isOwn) giveUp()
            return isOwn
        }

        override fun handOverLater() {
            // Owed before it is given up, so that a round that no longer sees it as a screen's sees it as owed.
            device.owed.change { it + (note.id to note.ofOwn()) }
            giveUp()
        }

        private fun giveUp() {
            device.held.change { it - note.id }
            sendSoon()
        }
    }

    private suspend fun pass() {
        val api = sender.load()
        val session = api?.session()
        val owner = session?.let { offline.captures.ownerOf(it) }
        if (api != null && session != null && owner != null) {
            RecordingRound(device, api, session, owner, now, ::sendSoon).run()
        }
    }

    companion object {
        private val outboxes = AtomicReference<Map<OfflineLayer, RecordingOutbox>>(emptyMap())

        /** The outbox of [layer] for the whole process; its background work runs for as long as the process. */
        fun of(layer: OfflineLayer): RecordingOutbox {
            while (true) {
                val current = outboxes.load()
                current[layer]?.let { return it }
                val outbox = RecordingOutbox(layer, CoroutineScope(SupervisorJob() + Dispatchers.Default))
                if (outboxes.compareAndSet(current, current + (layer to outbox))) return outbox
            }
        }
    }
}

/** Keeps takes of a person's own things, each as one that is theirs from the start, with its event. */
fun RecordingOutbox.ownTakes(): TakeKeeper =
    TakeKeeper { audio, eventId, person -> keep(person, audio) { id -> noteOf(id, audio, eventId) } }

private fun noteOf(
    id: String,
    audio: CapturedAudio,
    eventId: String?,
    space: String? = null,
    projectId: String? = null,
) = RecordingNote(
    RECORDING_NOTE_VERSION,
    id,
    space,
    eventId,
    projectId,
    audio.fileName,
    audio.mimeType,
    audio.recordedAt,
)

/** The sign-in of now, `null` when nobody is signed in; without an offline layer the device has no name for anybody. */
fun AuthenticatedApi.signIn(): SignedInPerson? = session()?.let { session ->
    SignedInPerson(accountKey(session)) { offline?.captures?.ownerOf(session) }
}

/**
 * What whoever is signed in may do in [spaceId]: the one access of the session of this call while that one goes on or
 * nobody is signed in, and then the one of the next session, which is where the refusals of its requests are noted.
 */
fun AuthenticatedApi.spaceAccessNow(spaceId: String): () -> SpaceAccess {
    val opened = spaceAccess(spaceId)
    val session = session()
    return { if (session().let { it == null || it == session }) opened else spaceAccess(spaceId) }
}
