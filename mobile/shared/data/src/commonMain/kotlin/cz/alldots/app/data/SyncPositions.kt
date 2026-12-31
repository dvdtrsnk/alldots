package cz.alldots.app.data

import cz.alldots.app.domain.RepositoryResult

private const val CHANGES_PATH = "/api/sync/changes"
private val CURSOR = Regex("[0-9]{1,18}")

/**
 * What a tenant may have made stale, and in a space what [mail] may have left it. [applied] keeps the cursor the change
 * goes up to, and is called once the change is applied: a connect that is stopped before that asks for the same changes
 * again. [items] are the items the catch-up names, `null` when it could not tell the changes.
 */
internal class Caught(
    val change: KeptChange,
    val mail: MailGone? = null,
    val items: Set<String>? = null,
    val applied: () -> Unit = {},
)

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

    /**
     * The mark of the schema [version] of [space] when its full schema has to be read, else `null`. A space that was
     * lost and joined again lost what was kept of it, so its mark is a new one.
     */
    fun newSchema(space: String?, version: String): String? {
        val mark = "${space?.let(api::spaceEpoch) ?: 0}:$version"
        return mark.takeIf { schemaVersions[space] != it }
    }

    fun schemaRead(space: String?, mark: String) {
        schemaVersions[space] = mark
    }

    /**
     * What [tenant] may have made stale, as it was answered to [askedBy]; its cursor is kept only while that account is
     * the one signed in. A tenant with an error is caught up on its own.
     */
    suspend fun changeOf(tenant: ConnectTenant, askedBy: String?): Caught {
        val caughtUp = tenant.caughtUp
        return when {
            caughtUp == null -> catchUp(tenant.space)
            askedBy != account() || !keepsCursors() -> Caught(KeptChange.Everything.inSpace(tenant.space))
            else -> {
                val since = cursors[tenant.space]
                val unknown = since == null || caughtUp.reset
                val change = if (unknown) {
                    KeptChange.Everything.inSpace(tenant.space)
                } else {
                    keptChangeOf(caughtUp.changes, tenant.space)
                }
                val items = itemsOf(caughtUp.changes).takeUnless { unknown }
                Caught(change, mailGone(tenant.space, unknown, caughtUp.changes), items) {
                    keep(tenant.space, caughtUp.cursor, askedBy)
                }
            }
        }
    }

    /**
     * What the server changed while the socket was away, read from `GET /api/sync/changes` since the cursor of the last
     * catch-up of the account signed in, for at most [timeoutMillis]; the cursor it answers is kept for the next
     * connect once the change is applied ([Caught.applied]). [KeptChange.Everything] without an offline layer, on the
     * first connect of an account, when the server answers `reset` and when the read fails, which keeps the cursor as
     * it was. The read starts once the socket is open, so a change the socket was not there for is either answered or
     * arrives as a frame. A `spaces` frame reads it for the spaces the device keeps mail or a health record of.
     */
    suspend fun catchUp(space: String?): Caught {
        if (!keepsCursors()) return Caught(KeptChange.Everything.inSpace(space))
        val askedBy = cursorsOf
        val since = cursors[space]
        val path = if (since == null) CHANGES_PATH else "$CHANGES_PATH?since=$since"
        val tenant = space?.let(api::inSpace) ?: api
        val read = tenant.readFromServer(path, timeoutMillis).decode<SyncChangesAnswer>()
        val answer = (read as? RepositoryResult.Content)?.value?.takeIf { CURSOR.matches(it.cursor) }
        val change = when {
            answer == null || since == null || answer.reset -> KeptChange.Everything.inSpace(space)
            else -> keptChangeOf(answer.changes, space)
        }
        // A read that failed tells nothing: the next connect asks from the same cursor.
        val mail = answer?.let { mailGone(space, since == null || it.reset, it.changes) }
        val items = answer?.takeUnless { since == null || it.reset }?.let { itemsOf(it.changes) }
        return Caught(change, mail, items) { answer?.let { keep(space, it.cursor, askedBy) } }
    }

    private fun keep(space: String?, cursor: String, askedBy: String?) {
        if (askedBy == account() && askedBy == cursorsOf) cursors[space] = cursor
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

private fun itemsOf(changes: List<SyncChangeDto>): Set<String> = changes.mapNotNullTo(mutableSetOf()) { it.itemId }

/** What may be gone of the mail of [space]; all of it when the server could not tell the changes. */
private fun mailGone(space: String?, unknown: Boolean, changes: List<SyncChangeDto>): MailGone? = when {
    space == null -> null
    unknown -> MailGone.All
    else -> mailGoneOf(changes)
}
