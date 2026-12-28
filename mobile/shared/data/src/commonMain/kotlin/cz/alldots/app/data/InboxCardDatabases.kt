package cz.alldots.app.data

import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.InboxCreatedItem
import cz.alldots.app.domain.InboxCreatedValue
import cz.alldots.app.domain.InboxEntityKind
import cz.alldots.app.domain.InboxEnvelope
import cz.alldots.app.domain.InboxFieldKeys
import cz.alldots.app.domain.InboxSchema
import cz.alldots.app.domain.InboxSpaceFit
import kotlinx.serialization.json.JsonPrimitive

/** The database the card writes its own values to; none for a card that writes no row. */
internal fun InboxEnvelope.targetDatabase(schema: CollectionSchema?): CollectionDatabase? = when (entityKind) {
    InboxEntityKind.DATABASE -> schema?.databaseById(target)
    InboxEntityKind.PAGE_CONTENT,
    InboxEntityKind.RELATION,
    InboxEntityKind.TRANSCRIPTION,
    InboxEntityKind.JOURNAL_ENTRY,
    InboxEntityKind.OTHER,
    -> steps.firstOrNull { it.primary }?.databaseKey?.let { schema?.database(it) }
}

/**
 * Names each omitted value as the card's editor does, else as the first of [databases] that has the property does, and
 * reads the created items by the databases of [schema].
 */
internal fun InboxSpaceFitDto.toFit(
    editor: InboxSchema?,
    databases: List<CollectionDatabase>,
    schema: CollectionSchema?,
) = InboxSpaceFit(
    omitted = omitted.map { key ->
        val shown = editor?.fields?.firstOrNull { it.key == key }?.label
        val named = databases.firstNotNullOfOrNull { it.property(key)?.name }
        listOfNotNull(shown, named).firstOrNull { it.isNotEmpty() }
    },
    created = created.map { it.toItem(schema?.database(it.databaseKey)) },
)

private fun InboxCreatedItemDto.toItem(database: CollectionDatabase?) = InboxCreatedItem(
    primary = primary,
    databaseName = database?.name,
    name = (values[InboxFieldKeys.NAME] as? JsonPrimitive)?.takeIf { it.isString }?.content,
    values = values.map { (key, value) ->
        val property = database?.property(key)
        InboxCreatedValue(key, property, property?.let { decodeValue(it.kind, value) })
    },
)

internal fun InboxEnvelope.stepDatabases(schema: CollectionSchema?): List<CollectionDatabase> =
    steps.mapNotNull { step -> step.databaseKey?.let { schema?.database(it) } }
