package cz.alldots.app.data

import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SyncChanges
import cz.alldots.app.domain.SyncTopic
import cz.alldots.app.domain.Tenant
import io.ktor.http.HttpMethod
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.Serializable

/**
 * What the sync socket reads of the tenants: on a connect and after a `spaces` frame, with the database keys its
 * frames are told apart by. A read of a connect or of the list of spaces takes at most [timeoutMillis].
 */
internal class SyncTenants(
    private val api: AuthenticatedApi,
    private val changes: SyncChanges,
    private val offline: OfflineLayer?,
    private val timeoutMillis: Long,
    private val sweep: ItemSweep,
) {
    private val positions = SyncPositions(api, offline, timeoutMillis)

    /** The canonical key of every database by its id, by the space they are of; `null` when a schema cannot be read. */
    private val databaseKeys = HashMap<String?, Map<String, String>?>()

    /**
     * Reads every tenant and raises every topic of each. Returns the tenants whose schema is to be read, with its mark.
     */
    suspend fun connected(): List<Pair<String?, String>> = connectedInOneRequest() ?: connectedTenantByTenant()

    /**
     * [connected] with the one request of [SyncConnect], whose list of spaces is applied as one read from
     * `GET /api/spaces` is. `null`, having applied nothing, when there is no readable answer.
     */
    private suspend fun connectedInOneRequest(): List<Pair<String?, String>>? {
        var answer: ConnectAnswer? = null
        val askedBy = positions.account()
        val listed = api.spaces.refreshBy(timeoutMillis) {
            SyncConnect(api).read(positions.sent(), timeoutMillis).also { answer = it }?.spaces
        }
        val tenants = answer?.tenants?.takeIf { listed != null }?.sortedBy { it.space.orEmpty() } ?: return null
        val spaces = tenants.mapNotNull { it.space }
        positions.retain(spaces)
        val caught = tenants.associate { it.space to positions.changeOf(it, askedBy) }
        dropMail(caught)
        offline?.connected(caught.getValue(null).change, spaces.map { caught.getValue(it).change })
        sweep.caughtUp(caught)
        caught.values.forEach { it.applied() }
        databaseKeys.clear()
        tenants.forEach { databaseKeys[it.space] = it.caughtUp?.databaseKeys ?: readDatabaseKeys(it.space) }
        raiseEveryTopic(spaces)
        return tenants.takeIf { offline != null }.orEmpty().mapNotNull { tenant ->
            tenant.caughtUp?.schemaVersion
                ?.let { positions.newSchema(tenant.space, it) }
                ?.let { tenant.space to it }
        }
    }

    /** [connected] against a server without the one request: the list is read, then each tenant is caught up. */
    private suspend fun connectedTenantByTenant(): List<Pair<String?, String>> {
        val spaces = (api.spaces.refresh(requestTimeoutMillis = timeoutMillis) ?: api.spaces.active).orEmpty().sorted()
        positions.retain(spaces)
        val personal = positions.catchUp(null)
        val shared = spaces.map { positions.catchUp(it) }
        dropMail(spaces.zip(shared).toMap())
        offline?.connected(personal.change, shared.map { it.change })
        sweep.caughtUp(spaces.zip(shared).toMap())
        (listOf(personal) + shared).forEach { it.applied() }
        databaseKeys.clear()
        (listOf(null) + spaces).forEach { space -> databaseKeys[space] = readDatabaseKeys(space) }
        raiseEveryTopic(spaces)
        return emptyList()
    }

    /**
     * Drops what the catch-up of each tenant says may be gone of its mail and health records, before the windows are
     * told to read.
     */
    private suspend fun dropMail(caught: Map<out String?, Caught>) {
        val account = positions.account() ?: return
        caught.forEach { (space, tenant) ->
            val gone = tenant.mail
            if (space != null && gone != null) offline?.dropMail(account, space, gone)
        }
    }

    private fun raiseEveryTopic(spaces: List<String>) {
        changes.raise(SyncTopic.entries.toSet())
        spaces.forEach { changes.raise(SyncTopic.entries.toSet(), Tenant.Space(it)) }
    }

    /**
     * Reads the schema of each tenant of [due], one after the other, so that the offline layer keeps it. A read that
     * gets no answer leaves the mark new, so the next connect reads it again. One answered from what the layer keeps
     * counts as read: an answer it holds as stale is read from the server behind, and stays stale until that succeeds.
     */
    suspend fun readSchemas(due: List<Pair<String?, String>>) {
        for ((space, mark) in due) {
            val answer = (space?.let(api::inSpace) ?: api).send(HttpMethod.Get, "/api/schema")
            if (answer is ApiResponse.Success) positions.schemaRead(space, mark)
        }
    }

    /**
     * What a `spaces` frame does: the list of the spaces is read, the mail and health records that may have left a
     * listed space are dropped, then the offline layer is told that anything may have changed, and every topic of the personal tenant
     * and of each listed space is raised. `false`, having done none of it, when the list cannot be read.
     */
    suspend fun followSpaces(): Boolean {
        val spaces = api.spaces.refresh(requestTimeoutMillis = timeoutMillis) ?: return false
        val caught = positions.catchUpKept(offline, spaces)
        dropMail(caught)
        offline?.connected(KeptChange.Everything)
        sweep.spacesChanged(spaces)
        caught.values.forEach { it.applied() }
        raiseEveryTopic(spaces.sorted())
        return true
    }

    /** The person lost [space]: what was read of it is read again should it come back. */
    fun forget(space: String) = positions.forget(space)

    /** The canonical keys of the databases of the tenant of [space]; a space met only now by one of its frames. */
    suspend fun keysOf(space: String?): Map<String, String>? =
        if (space in databaseKeys) databaseKeys[space] else readDatabaseKeys(space).also { databaseKeys[space] = it }

    /** The canonical key of every database of the tenant by its id, or `null` when the schema cannot be read. */
    private suspend fun readDatabaseKeys(space: String?): Map<String, String>? =
        when (val schema = (space?.let(api::inSpace) ?: api).send(HttpMethod.Get, "/api/schema").decode<SyncSchema>()) {
            is RepositoryResult.Failure -> null
            is RepositoryResult.Content ->
                schema.value.databases
                    .mapNotNull { database -> database.key?.let { database.databaseId to it } }
                    .toMap()
        }
}

/**
 * What changed since its cursor in each space of [spaces] the device keeps mail or a health record of. The reads run at
 * the same time, so that they hold the caller for one time limit at most.
 */
private suspend fun SyncPositions.catchUpKept(offline: OfflineLayer?, spaces: Collection<String>): Map<String, Caught> {
    val account = account()
    if (offline == null || account == null) return emptyMap()
    val keeping = spaces.filter { offline.keepsMailOrRecords(account, it) }
    return coroutineScope {
        // Started undispatched: a read takes its cursor before the next one starts.
        keeping.map { space -> async(start = CoroutineStart.UNDISPATCHED) { space to catchUp(space) } }
            .awaitAll()
            .toMap()
    }
}

@Serializable
private data class SyncSchema(val databases: List<SyncSchemaDatabase>)

@Serializable
private data class SyncSchemaDatabase(val databaseId: String, val key: String? = null)
