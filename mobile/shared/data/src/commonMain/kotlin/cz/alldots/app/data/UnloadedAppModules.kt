package cz.alldots.app.data

import io.ktor.http.HttpMethod
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonObject
import kotlin.concurrent.atomics.ExperimentalAtomicApi

private val DATABASE_READ = Regex("^/api/databases/([^/]+)/(query|facets)$")
private val ITEM_READ = Regex("^/api/items/([^/]+)(/related|/page)?$")

/**
 * Which kept answers the offline layer holds back until the app modules are loaded: those of the databases an app
 * module owns. Until the first list of an account has loaded in this process ([OfflineStore.loadedAppModules]) every
 * app module counts as off, as it does for a tenant that switched none on, because what the device kept may be of an
 * app module that was switched off elsewhere since it was read.
 *
 * An answer is one of a database when its request names it (`POST /api/databases/:id/query` and `/facets`) or reads
 * an item of it (`GET /api/items/:id` and its `/related` and `/page`), the item's database being the `databaseId` of a
 * kept copy of it. The databases an app module owns are those that a kept `GET /api/databases` answer gives an
 * `ownerModuleId` that is the key of an app module ([KeptAnswers.appModuleDatabaseIds]); when none is kept, none is
 * held back. An answer that lists databases or counts (the schema, the catalog, the overview) is not one of a
 * database. A read whose kept answer is held back goes to the server alone, and the server's answer (`404` for a
 * closed app module) replaces the kept one.
 */
@OptIn(ExperimentalAtomicApi::class)
internal class UnloadedAppModules(private val store: OfflineStore) {
    private val lock = Mutex()
    private var owned: Pair<String, Set<String>>? = null

    /** Whether the answer kept for [request], a read of [account], is held back. */
    suspend fun holdsBack(account: String, request: ApiRequest): Boolean =
        !loaded(account) && databaseOf(account, request)?.let { it in databases(account) } == true

    /** Whether [item], a copy of an item that a kept answer holds, is of a database held back. */
    suspend fun holdsBack(account: String, item: JsonObject): Boolean =
        !loaded(account) && item.text("databaseId")?.let { it in databases(account) } == true

    private fun loaded(account: String): Boolean = store.loadedAppModules.load()?.account == account

    private suspend fun databaseOf(account: String, request: ApiRequest): String? {
        val route = request.path.substringBefore('?')
        val database = DATABASE_READ.matchEntire(route)?.takeIf { request.method == HttpMethod.Post }
        val item = ITEM_READ.matchEntire(route)?.takeIf { request.method == HttpMethod.Get }
        return when {
            database != null -> database.groupValues[1]
            item != null -> store.answers.newestObject(account, item.groupValues[1], whole = true)?.text("databaseId")
            else -> null
        }
    }

    /** The databases the app modules own; found once, as the ones that were found are the ones the server seeded. */
    private suspend fun databases(account: String): Set<String> = lock.withLock {
        owned?.takeIf { it.first == account }?.second ?: store.answers.appModuleDatabaseIds(account).also { found ->
            if (found.isNotEmpty()) owned = account to found
        }
    }
}
