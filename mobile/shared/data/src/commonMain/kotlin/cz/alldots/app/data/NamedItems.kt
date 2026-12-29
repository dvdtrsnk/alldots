package cz.alldots.app.data

import io.ktor.http.HttpStatusCode
import io.ktor.http.encodeURLPathPart
import kotlin.concurrent.Volatile

/** The item [itemId] of the space [space]. */
data class SpaceItem(val space: String, val itemId: String)

/**
 * The items of spaces the app keeps a name of, and those of them still to be asked whether they are there. What a
 * connect catches up names the items that changed, not that one was deleted, so such an item is read once from the
 * server; the answer tells the rest ([AuthenticatedApi.goneItems]). A read with no answer is made again on the next
 * connect.
 */
internal class NamedItems(private val api: AuthenticatedApi, private val timeoutMillis: Long) {
    @Volatile
    private var named: Set<SpaceItem> = emptySet()
    private var due: Set<SpaceItem> = emptySet()

    /** The app keeps a name of exactly [items]. */
    fun name(items: Set<SpaceItem>) {
        named = items
    }

    /** A connect caught up [caught], by the space; the personal tenant is not asked about. */
    fun caughtUp(caught: Map<out String?, Caught>) {
        val names = named
        due = due + names.filter { item ->
            val tenant = caught[item.space]
            tenant != null && tenant.items?.contains(item.itemId) != false
        }
    }

    /** Reads each item still to be asked about, one after the other. */
    suspend fun read() {
        due = due.intersect(named)
        for (item in due) {
            val path = "/api/items/${item.itemId.encodeURLPathPart()}"
            val response = api.inSpace(item.space).readFromServer(path, timeoutMillis)
            if (response.isAnswer()) due = due - item
        }
    }

    /** Only these say whether the item is there; any other failure leaves it to be asked about. */
    private fun ApiResponse.isAnswer(): Boolean = when (this) {
        is ApiResponse.Success -> true
        is ApiResponse.Failure -> status == HttpStatusCode.NotFound.value || status == HttpStatusCode.Gone.value
    }
}
