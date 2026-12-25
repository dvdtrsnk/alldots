package cz.alldots.app.data

import cz.alldots.app.domain.RepositoryResult

private const val CHANGES_PATH = "/api/sync/changes"
private val CURSOR = Regex("[0-9]{1,18}")

/**
 * How far the sync socket has read each tenant, by the space it is of (`null` for the personal one): the cursor of
 * its last catch-up and the version of the schema read for it. A catch-up of its own takes at most [timeoutMillis].
 */
internal class SyncPositions(
    private val api: AuthenticatedApi,
    private val offline: OfflineLayer?,
    private val timeoutMillis: Long,
) {
    /** The account key the cursors belong to. */
    private var cursorsOf: String? = null

    /** The cursor of the last catch-up that was answered. */
    private val cursors = HashMap<String?, String>()

    /** The version of the schema of each tenant whose full schema was read for it. */
    private val schemaVersions = HashMap<String?, String>()

    /** The cursors to send for the account signed in. */
    fun sent(): Map<String?, String> {
        keepsCursors()
        return cursors.toMap()
    }

    /** The account key of who is signed in, or `null`. */
    fun account(): String? = api.session()?.let(::accountKey)

    /** Drops what is kept of every space that is not one of [spaces]. */
    fun retain(spaces: List<String>) {
        val kept = spaces.toSet() + null
        cursors.keys.retainAll(kept)
        schemaVersions.keys.retainAll(kept)
    }

    fun forget(space: String) {
        cursors.remove(space)
    }

    fun isNewSchema(space: String?, version: String): Boolean = schemaVersions[space] != version

    fun schemaRead(space: String?, version: String) {
        schemaVersions[space] = version
    }

    /**
     * What [tenant] may have made stale, as it was answered to [askedBy]; its cursor is kept only while that account is
     * the one signed in. A tenant with an error is caught up on its own.
     */
    suspend fun changeOf(tenant: ConnectTenant, askedBy: String?): KeptChange {
        val caughtUp = tenant.caughtUp
        return when {
            caughtUp == null -> catchUp(tenant.space)
            askedBy != account() || !keepsCursors() -> KeptChange.Everything.inSpace(tenant.space)
            else -> {
                val since = cursors.put(tenant.space, caughtUp.cursor)
                if (since == null || caughtUp.reset) {
                    KeptChange.Everything.inSpace(tenant.space)
                } else {
                    keptChangeOf(caughtUp.changes, tenant.space)
                }
            }
        }
    }

    /**
     * What the server changed while the socket was away, read from `GET /api/sync/changes` since the cursor of the last
     * catch-up of the account signed in, for at most [timeoutMillis]; the cursor it answers is kept for
     * the next connect. [KeptChange.Everything] without an offline layer, on the first connect of an account, when the
     * server answers `reset` and when the read fails, which keeps the cursor as it was. The read starts once the socket
     * is open, so a change the socket was not there for is either answered or arrives as a frame.
     */
    suspend fun catchUp(space: String?): KeptChange {
        if (!keepsCursors()) return KeptChange.Everything.inSpace(space)
        val since = cursors[space]
        val path = if (since == null) CHANGES_PATH else "$CHANGES_PATH?since=$since"
        val tenant = space?.let(api::inSpace) ?: api
        val read = tenant.readFromServer(path, timeoutMillis).decode<SyncChangesAnswer>()
        val answer = (read as? RepositoryResult.Content)?.value?.takeIf { CURSOR.matches(it.cursor) }
        answer?.let { cursors[space] = it.cursor }
        return when {
            answer == null || since == null || answer.reset -> KeptChange.Everything.inSpace(space)
            else -> keptChangeOf(answer.changes, space)
        }
    }

    /**
     * Whether cursors are kept: with an offline layer and somebody signed in. Those of another account than the one
     * signed in are dropped first, with what else is kept of it, so that they are never sent.
     */
    private fun keepsCursors(): Boolean {
        val account = account()
        if (offline == null || account == null) return false
        if (cursorsOf != account) {
            cursorsOf = account
            cursors.clear()
            schemaVersions.clear()
        }
        return true
    }
}
