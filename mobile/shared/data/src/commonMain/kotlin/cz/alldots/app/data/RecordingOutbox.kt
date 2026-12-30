package cz.alldots.app.data

import cz.alldots.app.core.CapturedAudio
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.KeptTake
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceTakes
import cz.alldots.app.domain.takeLeavesSpace
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

private const val RECORDINGS_PATH = "/api/recordings"
private const val SESSION_REJECTED_STATUS = 401

/**
 * The takes of shared spaces that wait on the device (docs/adr/2026-12-30-mobile-a-recording-outlives-an-event-that-
 * moved-or-went.md), one per process and offline layer ([of]), in the same way the captures wait ([CaptureOutbox]).
 *
 * A take that is the person's own ([RecordingNote.space] is `null`) is sent to `POST /api/recordings` of their own
 * tenant, one after the other, when it is handed over, when what the device keeps may differ from the server (which
 * includes reaching it again) and when a window starts, by the person it belongs to only. It goes from the device after
 * the server's success; anything else leaves it for the next time. The server takes the same bytes once, so one sent
 * again makes no second recording.
 *
 * A take of a space that no screen of this process made is decided once the server's list of spaces was read
 * ([SpaceMembership.refresh]): it is handed over when its space is lost or the list names the person as its viewer,
 * deleted when they may still write there or its shared project came back to them, and stays while nobody can say.
 * A take a screen could not hand over is remembered for the life of the process: each round tries that again in place
 * of deciding it.
 */
@OptIn(ExperimentalAtomicApi::class, ExperimentalUuidApi::class)
class RecordingOutbox internal constructor(
    private val offline: OfflineLayer,
    private val scope: CoroutineScope,
    private val newId: () -> String = { Uuid.random().toString() },
) {
    private val files = KeptRecordingFiles(offline.store.directory, offline.store.json)
    private val sender = AtomicReference<AuthenticatedApi?>(null)

    /** The takes screens of this process made: their screen decides them, not a round. */
    private val made = AtomicReference<Set<String>>(emptySet())

    /** The takes screens of this process could not hand over: a round hands them over, whatever the role. */
    private val owed = AtomicReference<Set<String>>(emptySet())

    /** A test sets it: the disk takes no note that makes a take the person's own. */
    var refusesOwnNotes: Boolean = false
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

    private inner class Takes(private val api: AuthenticatedApi, private val spaceId: String) : SpaceTakes {
        private val epoch = api.spaceEpoch(spaceId)
        private var session: StoredSession? = null
        private var owner: String? = null
        private var projectId: String? = null

        override val lost: Flow<Unit> = api.lostSpaces.filter { it == spaceId }.map { }

        override val changed: Flow<Unit> = offline.keptMayHaveChanged

        override fun isLost(): Boolean =
            api.spaceEpoch(spaceId) != epoch && api.moves.tenantOf("", spaceId) == spaceId

        override suspend fun prepare() {
            val signedIn = api.session() ?: return
            owner = offline.captures.ownerOf(signedIn)
            projectId = offline.store.spaces.project(accountKey(signedIn), spaceId)
            session = signedIn
        }

        override fun keep(audio: CapturedAudio, eventId: String?): KeptTake? {
            val owner = owner?.takeIf { api.session() == session }
            val bytes = owner?.let { readRecordedFile(audio.path) }
            if (owner == null || bytes == null) return null
            val note = RecordingNote(
                RECORDING_NOTE_VERSION,
                newId(),
                spaceId,
                eventId,
                projectId,
                audio.fileName,
                audio.mimeType,
                audio.recordedAt,
            )
            // Named before the bytes are written, so that no round takes them for the rest of a take that never was.
            made.change { it + note.id }
            val written = files.add(owner, note, bytes)
            if (!written) files.delete(owner, note.id)
            return if (written) Take(owner, note, api, session) else null
        }
    }

    private inner class Take(
        private val owner: String,
        private val note: RecordingNote,
        private val api: AuthenticatedApi,
        private val session: StoredSession?,
    ) : KeptTake {
        override fun drop() = files.delete(owner, note.id)

        override fun leave() {
            if (api.session() == session) drop() else giveUp(note.id)
        }

        override fun handOver(): Boolean {
            val written = writeOwn(owner, note)
            if (written) sendSoon()
            return written
        }

        override fun handOverLater() {
            // Owed before it is given up, so that a round that no longer sees it as a screen's sees it as owed.
            owed.change { it + note.id }
            giveUp(note.id)
        }
    }

    /** The screen that made the take [id] is done with it and left its files: a round decides them. */
    private fun giveUp(id: String) = made.change { it - id }

    private fun writeOwn(owner: String, note: RecordingNote): Boolean =
        !refusesOwnNotes && files.write(owner, note.ofOwn())

    private suspend fun pass() {
        val api = sender.load()
        val session = api?.session()
        val owner = session?.let { offline.captures.ownerOf(it) }
        if (api != null && session != null && owner != null) {
            decide(api, session, owner)
            send(api, session, owner)
        }
    }

    /** Decides the takes of spaces that no screen of this process made. */
    private suspend fun decide(api: AuthenticatedApi, session: StoredSession, owner: String) {
        val listed = files.list(owner) { made.load() }
        // Asked after the listing, so a take a screen of this process made is never taken for an earlier run's.
        val open = made.load()
        val (due, earlier) = listed.filter { it.space != null && it.id !in open }.partition { it.id in owed.load() }
        due.forEach { note -> if (writeOwn(owner, note)) owed.change { it - note.id } }
        for ((space, notes) in earlier.groupBy { checkNotNull(it.space) }) {
            if (!settle(api, session, owner, space, notes)) break
        }
    }

    /** Decides the takes of [space]; `false` when the server's list of spaces could not be read. */
    private suspend fun settle(
        api: AuthenticatedApi,
        session: StoredSession,
        owner: String,
        space: String,
        notes: List<RecordingNote>,
    ): Boolean {
        val epoch = api.spaceEpoch(space)
        val active = api.spaces.refresh(unlisted = space)
        val role = if (active?.contains(space) == true) roleIn(api, space) else null
        val ended = space !in active.orEmpty() && api.spaceEpoch(space) != epoch
        val lost = if (ended) isLost(api, space, notes) else false
        // Another person may have signed in while the list, the role or the project was read.
        val told = active != null && api.session() == session
        if (told) {
            when {
                // Nobody can say what the person may do there, or what became of the space, so its takes stay.
                role == null && !ended || lost == null -> Unit
                takeLeavesSpace(lost, role == SpaceRole.VIEWER) -> handOver(owner, notes)
                else -> notes.forEach { files.delete(owner, it.id) }
            }
        }
        return told
    }

    private suspend fun roleIn(api: AuthenticatedApi, space: String): SpaceRole? {
        val listed = HttpSpacesRepository(api).spaces() as? RepositoryResult.Content
        return listed?.value?.firstOrNull { it.id == space }?.role
    }

    private fun handOver(owner: String, notes: List<RecordingNote>) {
        notes.forEach { writeOwn(owner, it) }
    }

    private suspend fun send(api: AuthenticatedApi, session: StoredSession, owner: String) {
        for (note in files.list(owner) { made.load() }.filter { it.space == null }) {
            val bytes = files.bytes(owner, note.id) ?: continue
            // Another person may have signed in while the take before this one was sent.
            if (api.session() != session) return
            val headers = listOf("X-Filename" to note.fileName, "X-Recorded-At" to note.recordedAt)
            when (val response = api.upload(RECORDINGS_PATH, RawBody(note.mimeType, bytes), headers)) {
                is ApiResponse.Success -> files.delete(owner, note.id)
                is ApiResponse.Failure -> if (response.endsRound()) return
            }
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

@OptIn(ExperimentalAtomicApi::class)
private fun AtomicReference<Set<String>>.change(to: (Set<String>) -> Set<String>) {
    while (true) {
        val current = load()
        if (compareAndSet(current, to(current))) break
    }
}

private fun RecordingNote.ofOwn() = copy(space = null, eventId = null, projectId = null)

/** No answer, a server that is unavailable or a rejected session: the takes behind would fare the same. */
private fun ApiResponse.Failure.endsRound(): Boolean =
    status == null || kind == FailureKind.UNAVAILABLE || status == SESSION_REJECTED_STATUS
