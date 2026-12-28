package cz.alldots.app.data

import kotlinx.serialization.Serializable

/**
 * What a change on the server may have made stale of the answers the device keeps
 * (docs/adr/2026-12-16-mobile-a-change-makes-stale-only-the-kept-answers-it-can-affect.md).
 */
internal sealed interface KeptChange {
    /** Anything may have changed: every kept answer turns stale. */
    data object Everything : KeptChange

    /**
     * What changed is named by [ids]: an answer of a read that shows one item or one database turns stale when its
     * request or its body names one of them, and every other answer turns stale, as it sums up many items. With no
     * ids only those others turn stale.
     */
    data class Naming(val ids: Set<String>) : KeptChange

    /**
     * [change] as it concerns the shared space [spaceId]: it affects the answers kept for that space only
     * ([keptSpaceOf]), and [Everything] in it every one of them. A [Naming] without it concerns the answers the personal
     * tenant gave only.
     */
    data class InSpace(val spaceId: String, val change: KeptChange) : KeptChange
}

/** The reads that show one item or one database, which a change makes stale only when it names what they show. */
private val NAMED_READS = listOf(
    "/api/items/[^/]+",
    "/api/items/[^/]+/related",
    "/api/items/[^/]+/page",
    "/api/items/[^/]+/page\\.md",
    "/api/databases/[^/]+/query",
    "/api/databases/[^/]+/facets",
).map(::Regex)

/**
 * Whether [change] may have made stale the answer kept for [key] ([ApiRequest.key]); [body] reads that answer's body,
 * `null` when nothing is kept. A key that cannot be read is taken as affected, whatever the tenant of the change.
 */
internal suspend fun KeptChange.affects(key: String, body: suspend () -> String?): Boolean {
    val path = requestPathOf(key) ?: return true
    return when (this) {
        KeptChange.Everything -> true
        is KeptChange.InSpace -> keptSpaceOf(key) == spaceId && change.affectsInTenant(key, path, body)
        is KeptChange.Naming -> requestSpaceOf(key) == null && namedAffects(key, path, body)
    }
}

private suspend fun KeptChange.affectsInTenant(key: String, path: String, body: suspend () -> String?): Boolean =
    when (this) {
        is KeptChange.Naming -> namedAffects(key, path, body)
        KeptChange.Everything, is KeptChange.InSpace -> true
    }

private suspend fun KeptChange.Naming.namedAffects(key: String, path: String, body: suspend () -> String?): Boolean =
    when {
        NAMED_READS.none { it.matches(path) } || ids.any(key::contains) -> true
        else -> body()?.let { kept -> ids.any(kept::contains) } ?: false
    }

/**
 * The change a frame announces; a frame this client does not read may have changed anything. A frame of the space
 * [spaceId] changes that space's answers only, but for a `spaces` frame, which may change those of every tenant.
 */
internal fun SyncFrame?.keptChange(spaceId: String? = null): KeptChange {
    val change = when (this) {
        null, SyncFrame.AppModulesChanged, SyncFrame.ApprovalsChanged, SyncFrame.SpacesChanged -> KeptChange.Everything
        is SyncFrame.DocMoved -> KeptChange.Naming(setOf(itemId))
        is SyncFrame.DatabaseChanged ->
            itemId?.let { KeptChange.Naming(setOf(databaseId, it)) } ?: KeptChange.Everything
        is SyncFrame.PageChanged -> KeptChange.Naming(setOf(itemId))
        is SyncFrame.MailThreadChanged -> KeptChange.Naming(setOf(threadId))
        is SyncFrame.Notified, SyncFrame.SummaryChanged -> KeptChange.Naming(emptySet())
    }
    return if (this == SyncFrame.SpacesChanged) change else change.inSpace(spaceId)
}

/** [this] as a change of the space [spaceId], or as it is for the personal tenant without one. */
internal fun KeptChange.inSpace(spaceId: String?): KeptChange =
    if (spaceId == null) this else KeptChange.InSpace(spaceId, this)

/** The answer of `GET /api/sync/changes`. */
@Serializable
internal data class SyncChangesAnswer(val cursor: String, val reset: Boolean, val changes: List<SyncChangeDto>)

/** One change of `GET /api/sync/changes`, by the identifiers its frame names. */
@Serializable
internal data class SyncChangeDto(
    val scope: String,
    val databaseId: String? = null,
    val itemId: String? = null,
    val threadId: String? = null,
    val cardId: String? = null,
    val approvalRequestId: String? = null,
    val projectItemId: String? = null,
    val agentRunId: String? = null,
)

/**
 * The scopes whose change is told by what it names: an item or a page names itself, and the others change no read of
 * one item or one database. Any other scope may have changed anything, as a link, whose other end is not named, a
 * schema, which every read of its database follows, an app module switch and a scope this client does not know.
 */
private val NAMED_SCOPES = setOf(
    "item",
    "doc",
    "mailThread",
    "inboxCards",
    "overview",
    "badgeCounts",
    "notifications",
    "notificationPreferences",
    "approvalRequest",
    "projectAgent",
    "agentRuns",
    "sempThread",
    "sempStatus",
    "account",
    "mcpServers",
)

/** What the changes a catch-up answered for [spaceId] (the personal tenant without one) may have made stale. */
internal fun keptChangeOf(changes: List<SyncChangeDto>, spaceId: String? = null): KeptChange {
    val ids = HashSet<String>()
    for (change in changes) {
        if (change.scope !in NAMED_SCOPES || (change.scope == "item" && change.itemId == null)) {
            return KeptChange.Everything.inSpace(spaceId)
        }
        ids += listOfNotNull(
            change.databaseId,
            change.itemId,
            change.threadId,
            change.cardId,
            change.approvalRequestId,
            change.projectItemId,
            change.agentRunId,
        )
    }
    return KeptChange.Naming(ids).inSpace(spaceId)
}
