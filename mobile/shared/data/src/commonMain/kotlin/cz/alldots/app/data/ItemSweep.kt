package cz.alldots.app.data

import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.encodeURLPathPart
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlin.concurrent.Volatile

/** The item [itemId] of the space [space]. */
data class SpaceItem(val space: String, val itemId: String)

/**
 * Asks the server about the items of spaces that a connect or a `spaces` frame may have left stale without naming that
 * they are gone: the items the device keeps of a space and those the app keeps a name of ([name]). The answers tell the
 * rest ([AuthenticatedApi.goneItems], [AuthenticatedApi.movedItems]). A read with no answer is made again after the next
 * connect.
 */
internal class ItemSweep(
    private val api: AuthenticatedApi,
    private val offline: OfflineLayer?,
    private val timeoutMillis: Long,
) {
    @Volatile
    private var named: Set<SpaceItem> = emptySet()

    /** Guards [pending], [pendingNames] and [mark]. */
    private val lock = Mutex()

    /** What a connect left to be asked about, by the space: the ids it names, `null` for all of the space. */
    private val pending = HashMap<String, Set<String>?>()

    /** The names the app kept when the last [pending] came. */
    private var pendingNames: Set<SpaceItem> = emptySet()

    /** Where the change signals stood when the last [pending] came: an answer asked for since shows what is there. */
    private var mark: FreshnessStamp? = null

    /** Held by the one [read] under way; guards [due]. */
    private val reading = Mutex()
    private val due = LinkedHashSet<SpaceItem>()

    /** The app keeps a name of exactly [items]. */
    fun name(items: Set<SpaceItem>) {
        named = items
    }

    /**
     * A connect caught up [caught], by the space, and the offline layer was told; the personal tenant is not asked
     * about.
     */
    suspend fun caughtUp(caught: Map<out String?, Caught>) {
        val now = offline?.mark()
        lock.withLock {
            for ((space, tenant) in caught) {
                if (space != null) add(space, tenant.items)
            }
            pendingNames = named
            mark = now
        }
    }

    /** A `spaces` frame: anything of [spaces] may have left them. */
    suspend fun spacesChanged(spaces: Collection<String>) {
        val now = offline?.mark()
        lock.withLock {
            spaces.forEach { add(it, null) }
            pendingNames = named
            mark = now
        }
    }

    private fun add(space: String, items: Set<String>?) {
        val before = if (space in pending) pending[space] else emptySet()
        pending[space] = if (before == null || items == null) null else before + items
    }

    /**
     * Asks about each item still to be asked about: first the kept lists that show one are read again, many in one
     * request, then each item no answer has settled yet is read on its own, one after the other. A read without a
     * connection ends the round.
     */
    suspend fun read() = reading.withLock {
        val account = api.session()?.let(::accountKey) ?: return@withLock
        // What is taken from [pending] is in [due] before a connection that ends can stop this.
        val (kept, since) = withContext(NonCancellable) { takePending(account) }
        for ((space, of) in kept) readLists(account, space, of.lists, since)
        for (item in due.toList()) {
            val path = "/api/items/${item.itemId.encodeURLPathPart()}"
            val tenant = api.inSpace(item.space)
            val key = ApiRequest(HttpMethod.Get, path, space = item.space).key()
            if (since != null && offline?.readSince(account, key, since) == true) {
                due -= item
                continue
            }
            val response = tenant.readKept(path, requestTimeoutMillis = timeoutMillis)
            if (response.isAnswer()) due -= item
            if (response is ApiResponse.Failure && response.status == null) break
        }
    }

    /**
     * Adds to [due] what [pending] and the moves left to be settled ask about, and drops what nobody keeps any more.
     * Answers what the device keeps of each space that has something to ask about, and where the change signals stood.
     * A space with nothing to ask about is not read.
     */
    private suspend fun takePending(account: String): Pair<Map<String, KeptOfSpace>, FreshnessStamp?> {
        val asked: Map<String, Set<String>?>
        val namedThen: Set<SpaceItem>
        val since: FreshnessStamp?
        lock.withLock {
            asked = HashMap(pending)
            pending.clear()
            namedThen = pendingNames
            since = mark
        }
        val unsettled = api.moves.unsettled
        val spaces = (asked.filterValues { it == null || it.isNotEmpty() }.keys + (due + unsettled).map { it.space })
            .filter { api.spaces.active?.contains(it) != false }
            .toSet()
        val kept = spaces.associateWith { keptOf(account, it) }
        val held = kept.flatMap { (space, of) -> of.items.map { SpaceItem(space, it) } }
        due += (namedThen + held).filter { item ->
            item.space in asked && (asked[item.space]?.contains(item.itemId) != false)
        }
        due += unsettled
        val current = named + held + unsettled
        due.retainAll { it in current && it.space in spaces }
        return kept to since
    }

    /**
     * Drops from [due] what a list of [lists] read since [since] shows, and reads again the others that show an item
     * still due, the one kept last first.
     */
    private suspend fun readLists(account: String, space: String, lists: List<KeptList>, since: FreshnessStamp?) {
        val (fresh, stale) = lists.partition { list ->
            since != null && offline?.readSince(account, list.request.key(), since) == true
        }
        fresh.forEach { list -> list.rows.forEach { due -= SpaceItem(space, it) } }
        val open = due.filter { it.space == space }.mapTo(HashSet()) { it.itemId }
        val chosen = stale.filter { list -> open.removeAll(list.rows) }
        if (chosen.isEmpty()) return
        val tenant = api.inSpace(space)
        api.batched {
            chosen.forEach { list ->
                launch {
                    val request = list.request
                    val response = tenant.readKept(
                        request.path, request.method, request.query, request.body,
                    )
                    if (response is ApiResponse.Success) rowsOf(response.body).forEach { due -= SpaceItem(space, it) }
                }
            }
        }
    }

    private suspend fun keptOf(account: String, space: String): KeptOfSpace {
        val store = offline?.store ?: return KeptOfSpace(emptySet(), emptyList())
        val schema = store.keptSchema(account, space).databases()
        val mail = listOfNotNull(schema["threads"], schema["emails"]).map { "/api/databases/$it/" }
        return store.using(account, keeping = false) {
            val items = LinkedHashSet<String>()
            val lists = mutableListOf<KeptList>()
            for ((key, body) in store.answers.ofTenantNow(account, space)) {
                val request = requestOfKey(key) ?: continue
                val path = request.path
                if (path.startsWith(TRASH) || path.startsWith(MAIL) || mail.any(path::startsWith)) continue
                itemOfPath(path)?.takeIf(::isServerId)?.let(items::add)
                items += itemsNamedIn(body)
                if (isItemList(path)) lists += KeptList(request, rowsOf(body))
            }
            items += store.pages.items(account, space).filter(::isServerId)
            items.removeAll(store.queue.unmade(account))
            KeptOfSpace(items, lists)
        } ?: KeptOfSpace(emptySet(), emptyList())
    }

    /** Only these say whether the item is there; any other failure leaves it to be asked about. */
    private fun ApiResponse.isAnswer(): Boolean = when (this) {
        is ApiResponse.Success -> true
        is ApiResponse.Failure -> status == HttpStatusCode.NotFound.value || status == HttpStatusCode.Gone.value
    }

    private class KeptList(val request: ApiRequest, val rows: Set<String>)

    private class KeptOfSpace(val items: Set<String>, val lists: List<KeptList>)

    private companion object {
        const val TRASH = "/api/trash/"
        const val MAIL = "/api/mail/"
    }
}
