package cz.alldots.app.presentation

import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.OpenCollection
import cz.alldots.app.domain.OpenedCollection

/**
 * Keeps the choices of an open collection up to date: a choice made after the collection was opened, in an item's page
 * or on another device, reaches it only as a key its items hold. Such a key has the schema read again with every read
 * of the items until it is known: a schema that did not arrive, or the kept one that is answered before the server's,
 * may still lack it.
 */
internal class CollectionSchemaFollower(
    private val reads: CollectionReads,
    private val openCollection: OpenCollection,
    private val config: CollectionConfig,
) {
    /** [opened], or the collection with the schema as it is now when [items] hold a choice [opened] does not know. */
    suspend fun follow(opened: OpenedCollection, items: List<CollectionItem>): OpenedCollection {
        if (!opened.database.lacksChoiceOf(items)) return opened
        val refreshed = answer { reads.refreshSchema() }
        if (refreshed !is Answer.Done) return opened
        val again = answer { openCollection(config.databaseKey, config.databaseId) }
        return (again as? Answer.Done)?.value ?: opened
    }
}

/** Whether [items] hold a choice that its property does not list. */
private fun CollectionDatabase.lacksChoiceOf(items: List<CollectionItem>): Boolean {
    val known = properties.associate { property -> property.key to property.options.map { it.key }.toSet() }
    return items.any { item ->
        item.values.any { (key, value) -> value is FieldValue.Choices && !known[key].orEmpty().containsAll(value.keys) }
    }
}
