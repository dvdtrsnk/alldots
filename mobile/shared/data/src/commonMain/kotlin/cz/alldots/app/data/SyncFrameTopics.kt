package cz.alldots.app.data

import cz.alldots.app.domain.SyncTopic

/** The databases, by canonical key, whose changes each topic follows. */
private val TOPICS_BY_DATABASE_KEY: Map<String, Set<SyncTopic>> = mapOf(
    "calendars" to setOf(SyncTopic.CALENDAR),
    "events" to setOf(SyncTopic.CALENDAR),
    "tasks" to setOf(SyncTopic.CALENDAR),
    "invitations" to setOf(SyncTopic.INVITATIONS),
    "mailboxes" to setOf(SyncTopic.MAIL_ACCOUNTS),
    "folders" to setOf(SyncTopic.MAIL_ACCOUNTS),
    "emails" to setOf(SyncTopic.MAIL_ACCOUNTS),
)

/** The mail databases, whose changes raise only the mail topics: a mailbox syncing changes them all the time. */
private val MAIL_DATABASE_KEYS = setOf("mailboxes", "folders", "emails", "threads")

/** The notification kinds of the server whose arrival each topic follows. */
private val TOPICS_BY_NOTIFICATION_KIND: Map<String, Set<SyncTopic>> = mapOf(
    "calendar_invitation" to setOf(SyncTopic.INVITATIONS),
    "calendar_event_added" to setOf(SyncTopic.CALENDAR),
    "calendar_event_changed" to setOf(SyncTopic.CALENDAR),
    "calendar_event_cancelled" to setOf(SyncTopic.CALENDAR),
    "calendar_change_overwritten" to setOf(SyncTopic.CALENDAR),
    "mail_sync_error" to setOf(SyncTopic.MAIL_ACCOUNTS),
    "mail_sync_stalled" to setOf(SyncTopic.MAIL_ACCOUNTS),
)

/**
 * The topics this frame raises. [databaseKeys] maps database ids to canonical keys; without it (the schema could not
 * be read) a database change raises every topic, so no screen misses one. A frame of the space [spaceId] never raises
 * a topic of the person's mail: the mail of a shared project changes as any other content of the space does.
 */
internal fun SyncFrame.topics(databaseKeys: Map<String, String>?, spaceId: String? = null): Set<SyncTopic> {
    val topics = tenantTopics(databaseKeys)
    if (spaceId == null) return topics
    val ofMail = topics.any { it in MAIL_TOPICS } ||
        (this is SyncFrame.DatabaseChanged && databaseKeys?.get(databaseId) in MAIL_DATABASE_KEYS)
    return if (ofMail) topics - MAIL_TOPICS + SyncTopic.ITEMS else topics
}

private val MAIL_TOPICS = setOf(SyncTopic.MAIL_ACCOUNTS, SyncTopic.MAIL_THREADS)

private fun SyncFrame.tenantTopics(databaseKeys: Map<String, String>?): Set<SyncTopic> = when (this) {
    is SyncFrame.DatabaseChanged ->
        if (databaseKeys == null) {
            SyncTopic.entries.toSet()
        } else {
            databaseTopics(databaseKeys[databaseId])
        }
    is SyncFrame.Notified -> TOPICS_BY_NOTIFICATION_KIND[kind].orEmpty()
    is SyncFrame.MailThreadChanged -> setOf(SyncTopic.MAIL_THREADS)
    is SyncFrame.PageChanged, SyncFrame.SummaryChanged -> setOf(SyncTopic.ITEMS)
    SyncFrame.ApprovalsChanged -> setOf(SyncTopic.APPROVALS)
    SyncFrame.AppModulesChanged, SyncFrame.SpacesChanged -> SyncTopic.entries.toSet()
    is SyncFrame.DocMoved -> setOf(SyncTopic.ITEMS)
}

/** The topics of a change of the database with canonical [key] (`null` for a database without one). */
private fun databaseTopics(key: String?): Set<SyncTopic> {
    val named = key?.let { TOPICS_BY_DATABASE_KEY[it] }.orEmpty()
    return if (key in MAIL_DATABASE_KEYS) named else named + SyncTopic.ITEMS
}
