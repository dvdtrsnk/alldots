package cz.alldots.app.presentation

import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.OpenCollection
import cz.alldots.app.domain.OpenedCollection

/**
 * Keeps the choices of an open collection up to date: a choice made after the collection was opened, in an item's page
 * or on another device, reaches it only as a key its items hold. Such a key has the schema read again, once for each
 * set of unknown keys, so that a key the server does not know either is not asked for with every read.
 */
internal class CollectionSchemaFollower(
    private val reads: CollectionReads,
    private val openCollection: OpenCollection,
    private val config: CollectionConfig,
) {
    private var asked: Set<String> = emptySet()

    /** [opened], or the collection with the schema as it is now when [items] hold a choice [opened] does not know. */
    suspend fun follow(opened: OpenedCollection, items: List<CollectionItem>): OpenedCollection {
        val unknown = opened.database.unknownChoices(items)
        if (unknown.isEmpty() || unknown == asked) return opened
        asked = unknown
        val refreshed = answer { reads.refreshSchema() }
        val again = if (refreshed is Answer.Done) answer { openCollection(config.databaseKey, config.databaseId) } else null
        return (again as? Answer.Done)?.value ?: opened
    }
}

/** The choices [items] hold that their properties do not list, each as its property and key. */
private fun CollectionDatabase.unknownChoices(items: List<CollectionItem>): Set<String> {
    val known = properties.associate { property -> property.key to property.options.map { it.key }.toSet() }
    return items.flatMapTo(mutableSetOf()) { item ->
        item.values.flatMap { (key, value) ->
            (value as? FieldValue.Choices)?.keys.orEmpty().filter { it !in known[key].orEmpty() }.map { "$key/$it" }
        }
    }
}
