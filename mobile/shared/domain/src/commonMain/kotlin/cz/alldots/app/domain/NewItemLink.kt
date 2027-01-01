package cz.alldots.app.domain

private val LINK_CONDITIONS = setOf("relation_contains", "relation_in_project_subtree")
private const val TRANSCRIPTS_DATABASE = "transcripts"
private const val SPEAKERS_KEY = "speakers"

/** A condition of a list's filter that compares the property [property] with [value]; [type] is how. */
data class FilterCondition(val type: String, val property: String, val value: String)

/**
 * The relation a new item of this database is linked by in a list with the filter [conditions], as the property's key
 * and the item's id: the first condition that ties an item to another by a relation a creation may set. A condition
 * along a path names no relation of the item itself.
 */
fun CollectionDatabase.relationForNew(conditions: List<FilterCondition>): Pair<String, String>? =
    conditions.firstOrNull { it.type in LINK_CONDITIONS && takesAtCreation(it.property) }
        ?.let { it.property to it.value }

/** A speaker of a recording stands for one of its voices, which a new item has none of. */
private fun CollectionDatabase.takesAtCreation(key: String): Boolean {
    val property = property(key) ?: return false
    val voice = this.key == TRANSCRIPTS_DATABASE && key == SPEAKERS_KEY
    return property.kind == PropertyKind.RELATION && !property.system && !voice
}
