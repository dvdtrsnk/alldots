package cz.alldots.app.data

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

private const val MAIL_PATHS = "/api/mail/"
private val DATABASE_READ = Regex("/api/databases/([^/]+)/(?:query|facets)")
private val THREADS_AND_EMAILS = listOf("threads", "emails")

/** What the server may have removed of the mail of a space. */
internal sealed interface MailGone {
    /** What is gone cannot be told: all of it. */
    data object All : MailGone

    /**
     * The conversations or messages [ids] names, and the items of [items], each a database id and an item id, that
     * are of the space's mail.
     */
    data class Named(val ids: Set<String> = emptySet(), val items: List<Pair<String, String>> = emptyList()) : MailGone
}

/**
 * Deletes from the device every kept answer of the space [space] that names a conversation or message of [gone]: the
 * lists, the conversation, its contents, related items, collections and items. A conversation a kept answer tells to be
 * the one [gone] names is gone with its Threads item and its messages. [MailGone.All] deletes every kept answer of the
 * space's mail and what names what those named, or an item of its mail databases.
 */
internal suspend fun OfflineStore.purgeMail(account: String, space: String, gone: MailGone) {
    val databases = mailDatabases(account, space)
    val named = when (gone) {
        MailGone.All -> emptySet()
        is MailGone.Named ->
            gone.ids +
                gone.items.filter { (database, _) -> databases.isEmpty() || database in databases }.map { it.second }
    }
    if (gone is MailGone.Named && named.isEmpty()) return
    val conversations = keptConversations(account, space)
    val ids = if (gone is MailGone.All) {
        conversations.flatMap { it }.toSet()
    } else {
        named + conversations.filter { conversation -> conversation.any { it in named } }.flatten()
    }
    purge(account, space, ids) { key, body ->
        gone is MailGone.All && isKeptMail(key, body, databases)
    }
}

/**
 * Whether the device keeps mail or a health record of the space [space]: an answer of its mail, or one that shows a
 * record ([recordIdsIn]). When it keeps neither, what a request of the space that already went out answers is not kept
 * either, for it may be the first of either.
 */
internal suspend fun OfflineStore.keepsMailOrRecords(account: String, space: String): Boolean {
    suspend fun holds(): Boolean {
        val databases = mailDatabases(account, space)
        return answersOf(account, space).any { (key, body) ->
            isKeptMail(key, body, databases) || recordIdsIn(body).isNotEmpty()
        }
    }
    if (holds()) return true
    dropAnswersOnTheWay(account, space)
    // One may have arrived between the two.
    return holds()
}

private suspend fun OfflineStore.mailDatabases(account: String, space: String): Set<String> =
    THREADS_AND_EMAILS.mapNotNull(keptSchema(account, space).databases()::get).toSet()

private fun isKeptMail(key: String, body: String, databases: Set<String>): Boolean {
    val path = requestPathOf(key) ?: return false
    return path.startsWith(MAIL_PATHS) ||
        DATABASE_READ.matchEntire(path)?.groupValues?.get(1) in databases ||
        (path.startsWith("/api/items/") && databases.any { "\"databaseId\":\"$it\"" in body })
}

/** The ids each kept answer of the space's mail tells to be of one conversation. */
private suspend fun OfflineStore.keptConversations(account: String, space: String): List<Set<String>> =
    answersOf(account, space)
        .filter { (key, _) -> requestPathOf(key)?.startsWith(MAIL_PATHS) == true }
        .flatMap { (_, body) -> conversationsIn(parseJsonObject(body)) }

private fun conversationsIn(answer: JsonObject?): List<Set<String>> {
    if (answer == null) return emptyList()
    val listed = (answer["threads"] as? JsonArray)?.mapNotNull { row ->
        (row as? JsonObject)?.text("threadId")?.let(::setOf)
    }
    return listed ?: listOf(
        listOfNotNull(answer.text("threadId"), answer.text("itemId"), answer.text("emailId")).toSet() +
            (answer["messages"] as? JsonArray).emailIds(),
    )
}

private fun JsonElement?.emailIds(): Set<String> =
    (this as? JsonArray).orEmpty().mapNotNull { (it as? JsonObject)?.text("emailId") }.toSet()

private val MAIL_READ = Regex("/api/mail/(?:threads|messages)/([^/]+)(?:/content)?")

/** What a `404` of the request of [key] says is gone: a conversation or a message of the mail of a space. */
internal fun mailGoneByNotFound(key: String): Pair<String, MailGone>? =
    requestSpaceOf(key)?.let { space ->
        requestPathOf(key)?.let(MAIL_READ::matchEntire)?.groupValues?.get(1)?.let { id ->
            space to MailGone.Named(setOf(id))
        }
    }

/** What the changes a catch-up answered for a space say may be gone of its mail. */
internal fun mailGoneOf(changes: List<SyncChangeDto>): MailGone = MailGone.Named(
    changes.mapNotNull { if (it.scope == "mailThread") it.threadId else null }.toSet(),
    changes.mapNotNull { change ->
        val database = change.databaseId
        val item = change.itemId
        if (change.scope == "item" && database != null && item != null) database to item else null
    },
)

/** What a frame of a space says may be gone of its mail. */
internal fun SyncFrame.mailGone(): MailGone? = when (this) {
    is SyncFrame.MailThreadChanged -> MailGone.Named(setOf(threadId))
    is SyncFrame.DatabaseChanged ->
        if (deleted && itemId != null) MailGone.Named(items = listOf(databaseId to itemId)) else null
    is SyncFrame.Notified, is SyncFrame.PageChanged, SyncFrame.SummaryChanged, SyncFrame.ApprovalsChanged,
    SyncFrame.AppModulesChanged, SyncFrame.SpacesChanged, is SyncFrame.DocMoved,
    -> null
}
