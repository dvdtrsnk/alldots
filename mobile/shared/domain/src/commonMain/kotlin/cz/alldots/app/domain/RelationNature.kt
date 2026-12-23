package cz.alldots.app.domain

/**
 * The relations of the system databases that hold one item, by the key of their database: the side of a one-to-many
 * relation that names the one, as the server's modules declare it. The schema route does not say it.
 */
private val SINGLE_RELATIONS: Map<String, Set<String>> = mapOf(
    "projects" to setOf("company", "parent"),
    "tasks" to setOf("project", "parent", "completedInEvent"),
    "events" to setOf("project", "calendar"),
    "transcripts" to setOf("project", "company", "event"),
    "calendars" to setOf("account"),
    "folders" to setOf("mailbox"),
    "subscribedEvents" to setOf("calendar"),
)

/**
 * Whether the relation [propertyKey] of this database holds several items; `null` for a database a person created, whose
 * relations are not known here. A write that waits in the queue is answered before the server can refuse a single value
 * for a relation of several, so the caller has to know it beforehand.
 */
fun CollectionDatabase.holdsSeveral(propertyKey: String): Boolean? =
    key?.let { propertyKey !in SINGLE_RELATIONS[it].orEmpty() }
