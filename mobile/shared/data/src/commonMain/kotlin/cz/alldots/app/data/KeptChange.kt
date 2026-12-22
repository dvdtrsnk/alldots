package cz.alldots.app.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive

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
}

/** The reads that show one item or one database, which a change makes stale only when it names what they show. */
private val NAMED_READS = listOf(
    "/api/items/[^/]+",
    "/api/items/[^/]+/related",
    "/api/items/[^/]+/page",
    "/api/databases/[^/]+/query",
    "/api/databases/[^/]+/facets",
).map(::Regex)

/**
 * Whether [change] may have made stale the answer kept for [key] ([ApiRequest.key]); [body] reads that answer's body,
 * `null` when nothing is kept.
 */
internal suspend fun KeptChange.affects(key: String, body: suspend () -> String?): Boolean = when {
    this !is KeptChange.Naming -> true
    !namesWhatItShows(key) || ids.any(key::contains) -> true
    else -> body()?.let { kept -> ids.any(kept::contains) } ?: false
}

/** Whether [key] is a kept page or a read that shows one item or one database. */
private fun namesWhatItShows(key: String): Boolean {
    if (key.startsWith(KEPT_PAGE_KEY)) return true
    val path = ((ApiJson.parseToJsonElement(key) as? JsonArray)?.getOrNull(1) as? JsonPrimitive)?.content
    return path != null && NAMED_READS.any { it.matches(path) }
}

/** The change a frame announces; a frame this client does not read may have changed anything. */
internal fun SyncFrame?.keptChange(): KeptChange = when (this) {
    null, SyncFrame.AppModulesChanged, SyncFrame.ApprovalsChanged -> KeptChange.Everything
    is SyncFrame.DatabaseChanged -> itemId?.let { KeptChange.Naming(setOf(databaseId, it)) } ?: KeptChange.Everything
    is SyncFrame.PageChanged -> KeptChange.Naming(setOf(itemId))
    is SyncFrame.MailThreadChanged -> KeptChange.Naming(setOf(threadId))
    is SyncFrame.Notified, SyncFrame.SummaryChanged -> KeptChange.Naming(emptySet())
}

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

/** What the changes a catch-up answered may have made stale, together. */
internal fun keptChangeOf(changes: List<SyncChangeDto>): KeptChange {
    val ids = HashSet<String>()
    for (change in changes) {
        if (change.scope !in NAMED_SCOPES || (change.scope == "item" && change.itemId == null)) {
            return KeptChange.Everything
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
    return KeptChange.Naming(ids)
}
