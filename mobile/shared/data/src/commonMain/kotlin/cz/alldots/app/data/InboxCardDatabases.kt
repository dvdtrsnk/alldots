package cz.alldots.app.data

import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.InboxEntityKind
import cz.alldots.app.domain.InboxEnvelope
import cz.alldots.app.domain.InboxOmittedValue
import cz.alldots.app.domain.InboxSchema
import cz.alldots.app.domain.InboxSpaceFit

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

/** Names each omitted value as the card's editor does, else as the first of [databases] that has the property does. */
internal fun InboxSpaceFitDto.toFit(editor: InboxSchema?, databases: List<CollectionDatabase>) = InboxSpaceFit(
    omitted.map { key ->
        val shown = editor?.fields?.firstOrNull { it.key == key }?.label
        val named = databases.firstNotNullOfOrNull { it.property(key)?.name }
        InboxOmittedValue(key, listOfNotNull(shown, named).firstOrNull { it.isNotEmpty() })
    },
)

internal fun InboxEnvelope.stepDatabases(schema: CollectionSchema?): List<CollectionDatabase> =
    steps.mapNotNull { step -> step.databaseKey?.let { schema?.database(it) } }
