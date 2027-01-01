package cz.alldots.app.data

import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceAccess
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi

private const val LOST_BUFFER = 16
// Many items of a space may be told gone at once, and each is a name the app has to drop.
private const val GONE_ITEMS_BUFFER = 1_024
private const val FORBIDDEN_STATUS = 403
private const val BINDING_READ_ONLY_CODE = "calendar_binding_read_only"
private const val EVENT_LOCKED_CODE = "calendar_event_locked"
private const val RECORD_LOCKED_CODE = "health_record_locked"

/**
 * Which spaces the signed-in person is an active member of, as the device last read `GET /api/spaces` from the server
 * in the current session: nothing learned in one session is answered in another. [refresh] reads it again. Every space that is no longer listed and that the device knows of, from the earlier list,
 * from what it kept, or because a request of it answered the unknown-space `404`, is asked about ([whereIs]): a lost
 * one loses what the device kept of it ([OfflineLayer.forgetSpaces]), one whose shared project came back has it moved
 * ([OfflineLayer.moveSpace]), and both are emitted on [lost], for the screens of that space to end on; without an
 * answer that says either, the space is left for the next read. It is emitted once by each read that ends the space: a
 * later request of the space that answers `404` finds it again, so a screen opened late ends too. The list read is the
 * one the device keeps from then on ([OfflineLayer.keepSpaces]), before anything is told, so whoever reads the spaces
 * again on [lost] finds the space gone. A list that cannot be read changes nothing.
 */
@OptIn(ExperimentalAtomicApi::class)
internal class SpaceMembership(private val api: AuthenticatedApi) {
    private val mutableLost = MutableSharedFlow<String>(extraBufferCapacity = LOST_BUFFER)

    /** The id of each space that ended, lost or returned, once for each read that found it. */
    val lost: Flow<String> = mutableLost.asSharedFlow()

    // Written only under [lock]; read without it. Kept under the account it was learned in.
    private val goneNames = AtomicReference<Map<Pair<String, String>, String>>(emptyMap())

    /** The name of the project of [space], once [gone] told of it, `null` when the list never named one. */
    fun goneProjectName(space: String): String? {
        val session = api.session() ?: return null
        return goneNames.load()[accountKey(session) to space]
    }

    private val mutableGone = MutableSharedFlow<String>(extraBufferCapacity = LOST_BUFFER)

    /** The id of each space of [lost] the person lost, not one whose shared project came back to them. */
    val gone: Flow<String> = mutableGone.asSharedFlow()

    /** Each item of a space that the server says is gone ([AuthenticatedApi.goneItems]). */
    val goneItems = MutableSharedFlow<SpaceItem>(extraBufferCapacity = GONE_ITEMS_BUFFER)

    // Written only under [lock]; read without it.
    private val epochs = AtomicReference<Map<String, Int>>(emptyMap())

    /** How many times the device lost [space]; what a part keeps in memory of the space is of one epoch only. */
    fun epochOf(space: String): Int = epochs.load()[space] ?: 0

    private fun lose(space: String) {
        epochs.store(epochs.load() + (space to epochOf(space) + 1))
        while (true) {
            val current = accesses.load()
            if (accesses.compareAndSet(current, current.filterKeys { it.second != space })) return
        }
    }

    private val accesses = AtomicReference<Map<Pair<StoredSession?, String>, SpaceAccess>>(emptyMap())

    /** What the member may do in [space], the one object of the space in a session until it is lost. */
    fun accessOf(space: String): SpaceAccess {
        while (true) {
            val current = accesses.load()
            val key = api.session() to space
            current[key]?.let { return it }
            val created = SpaceAccess { fromServer ->
                if (!fromServer) api.listedRole(space) else if (refresh() == null) null else roles[space]
            }
            if (accesses.compareAndSet(current, current + (key to created))) return created
        }
    }

    /**
     * A write of [space] that the server refused as read-only ends what the member may do there, and a request refused
     * because it is the owner's ends what they do as one. A binding refusal is counted for the event the answer names;
     * a calendar lock refusal uses that event when present, or the request's item otherwise. The named event is the
     * series master of an occurrence. Neither ends the right to write; a health record refusal is counted for the
     * space. A space that was lost has no access any more, and a refusal that arrives late
     * does not make a new one.
     */
    fun refused(response: ApiResponse.Failure, space: String?, itemId: String? = null) {
        if (space == null || response.status != FORBIDDEN_STATUS) return
        val access = accesses.load()[api.session() to space]
        when (response.errorCode()) {
            SPACE_READ_ONLY_CODE -> access?.writeRefused()
            SPACE_OWNER_REQUIRED_CODE -> access?.ownerRefused()
            BINDING_READ_ONLY_CODE ->
                response.detailsText("eventId")?.let { access?.bindingRefused(it) }
            EVENT_LOCKED_CODE ->
                if (response.detailsText("reason") != null) {
                    (response.detailsText("eventId") ?: itemId)?.let { access?.lockRefused(it) }
                }
            RECORD_LOCKED_CODE -> access?.recordRefused()
        }
    }

    /**
     * A request of the person's own tenant that names [space] was refused: its `403` counts as one of the space, and
     * after that or a `404`, which may stand for a space they are no member of any more, the list is read again.
     */
    suspend fun refusedNaming(response: ApiResponse.Failure, space: String) {
        refused(response, space)
        when (response.status) {
            FORBIDDEN_STATUS -> refresh()
            AuthenticatedApi.NOT_FOUND_STATUS -> refresh(unlisted = space)
        }
    }

    private val lock = Mutex()
    private var known: Set<String> = emptySet()

    /** The account [known] was learned under. */
    private var knownOf: String? = null
    private var readsStarted = 0

    /** The member's role in each active space by the list read last. */
    private var roles: Map<String, SpaceRole> = emptyMap()

    private class Listing(val session: StoredSession, val active: Set<String>)

    private var listing: Listing? = null

    private val current: Listing? get() = listing?.takeIf { it.session == api.session() }

    /** The ids of the active spaces by the list read last in this session, or `null` where none was read in it. */
    val active: Set<String>? get() = current?.active

    /**
     * Reads the list and ends each space it no longer names, by what became of it: lost, returned, or left for the next
     * read. [unlisted] is a space a request of which answered `404`, which is ended too when the list does not hold
     * it. A read that started after this call was made and finished while it
     * waited is used instead of another one, unless it does not list [unlisted]. Returns the ids of the active spaces,
     * or `null` when the list could not be read.
     */
    suspend fun refresh(unlisted: String? = null, requestTimeoutMillis: Long? = null): Set<String>? =
        refresh(unlisted, requestTimeoutMillis) {
            api.readFromServer(SPACES_PATH, requestTimeoutMillis) as? ApiResponse.Success
        }

    /** [refresh] with another way to [read] the list: a body of the shape of `GET /api/spaces`, `null` for none. */
    internal suspend fun refreshBy(
        requestTimeoutMillis: Long,
        read: suspend () -> ApiResponse.Success?,
    ): Set<String>? = refresh(null, requestTimeoutMillis, read)

    private suspend fun refresh(
        unlisted: String?,
        requestTimeoutMillis: Long?,
        read: suspend () -> ApiResponse.Success?,
    ): Set<String>? {
        val seen = readsStarted
        return lock.withLock {
            if (readsStarted > seen && (unlisted == null || active?.contains(unlisted) == true)) return@withLock active
            readsStarted += 1
            val session = api.session() ?: return@withLock null
            val account = accountKey(session)
            val sent = api.offline?.readingSpaces(account)
            val answer = read() ?: return@withLock null
            val spaces = (answer.decode<SpacesDto>() as? RepositoryResult.Content)?.value?.spaces
                ?: return@withLock null
            val listed = spaces.map { it.id }.toSet()
            val kept = api.offline?.keptSpaces(account).orEmpty()
            val before = known.takeIf { knownOf == account }.orEmpty()
            val unnamed = (before + kept + listOfNotNull(unlisted)) - listed
            // Asked before the list is kept: a caller that goes away here leaves everything as it was.
            val fates = unnamed.map { it to api.fateOf(account, it, requestTimeoutMillis) }
            // An answer that outlived its session tells nothing of the one that followed.
            if (api.session() != session) return@withLock null
            // No reader asks a space again that the kept list does not name, so nobody would find the loss once more if
            // a caller that goes away stopped the rest.
            withContext(NonCancellable) {
                if (sent != null) api.offline?.keepSpaces(account, answer, sent)
                val named = projectsOf(answer.body)
                api.offline?.store?.spaces?.noteProjects(account, named.ids, named.names)
                // A space nothing was decided of is asked about again.
                known = listed + fates.filter { it.second == Fate.Undecided }.map { it.first }
                knownOf = account
                listing = Listing(session, listed)
                roles = spaces.mapNotNull { space -> space.role.toRole()?.let { space.id to it } }.toMap()
                fates.forEach { (space, fate) -> end(account, space, fate) }
            }
            listed
        }
    }

    /** Ends the space [space], which the list does not name any more, by what became of it. */
    private suspend fun end(account: String, space: String, fate: Fate) {
        when (fate) {
            Fate.Undecided -> return
            Fate.Lost -> {
                // Forgetting the space deletes its name too.
                api.offline?.store?.spaces?.projectName(account, space)?.let {
                    goneNames.store(goneNames.load() + ((account to space) to it))
                }
                api.offline?.forgetSpaces(account, setOf(space))
            }
            is Fate.Returned -> api.offline?.moveSpace(account, space, fate.to, fate.itemId)
            // What could not be moved when the space came back is still kept of it.
            is Fate.ReturnedBefore ->
                if (space in api.offline?.keptSpaces(account).orEmpty()) {
                    api.offline?.moveSpace(account, space, fate.to, fate.itemId)
                }
        }
        lose(space)
        mutableLost.emit(space)
        if (fate == Fate.Lost) mutableGone.emit(space)
    }
}

/** The member's role in [space] by the list the device keeps of the spaces. */
private suspend fun AuthenticatedApi.listedRole(space: String): SpaceRole? {
    val listed = (HttpSpacesRepository(this).spaces() as? RepositoryResult.Content)?.value ?: return null
    return listed.firstOrNull { it.id == space }?.role
}

/**
 * Whether the space [space] is lost or its shared project came back to the person, as its server tells of its root
 * project, or of an item the device shows in it. Without an answer that says either, nothing is decided.
 */
private suspend fun AuthenticatedApi.fateOf(account: String, space: String, requestTimeoutMillis: Long?): Fate {
    val store = offline?.store
    val item = store?.let { it.spaces.project(account, space) ?: it.itemShownIn(account, space) }
    return when {
        moves.tenantOf("", space) != space -> Fate.ReturnedBefore(moves.tenantOf("", space), item.orEmpty())
        item == null -> Fate.Lost
        else -> fateBy(whereIs(space, item, requestTimeoutMillis), item)
    }
}

private fun fateBy(answer: ApiResponse, item: String): Fate {
    val failure = answer as? ApiResponse.Failure
    val moved = failure?.itemMoved()
    return when {
        moved != null -> Fate.Returned(moved.to.space, item)
        failure?.status == AuthenticatedApi.NOT_FOUND_STATUS -> Fate.Lost
        else -> Fate.Undecided
    }
}

private sealed interface Fate {
    data object Lost : Fate

    data object Undecided : Fate

    data class ReturnedBefore(val to: String?, val itemId: String) : Fate

    data class Returned(val to: String?, val itemId: String) : Fate
}

/** The root project of each space of a list of spaces, by the id of the space: its id and its name. */
private class ListedProjects(val ids: Map<String, String>, val names: Map<String, String>)

private fun projectsOf(body: String): ListedProjects {
    val ids = mutableMapOf<String, String>()
    val names = mutableMapOf<String, String>()
    (parseJsonObject(body)?.get("spaces") as? JsonArray).orEmpty().forEach { element ->
        val space = element as? JsonObject
        val id = space?.text("id") ?: return@forEach
        val project = space.objectAt("project") ?: return@forEach
        project.text("id")?.let { ids[id] = it }
        project.text("name")?.let { names[id] = it }
    }
    return ListedProjects(ids, names)
}

private fun JsonArray?.orEmpty(): List<JsonElement> = this ?: emptyList()
