package cz.alldots.app.presentation

import cz.alldots.app.core.EventLock
import cz.alldots.app.core.SharedRecord
import cz.alldots.app.domain.CONTEXT_RELATIONS
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionProperty
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.SortSpec
import cz.alldots.app.domain.isWritable

/**
 * One property of the collection as a column of a table. [editable] is false for a property the system or a module
 * owns and for a file; [sortable] says whether the server orders by it.
 */
data class CollectionColumn(
    val propertyKey: String,
    val name: String,
    val kind: FieldKind,
    val options: List<OptionView>,
    val system: Boolean,
    val editable: Boolean,
    val sortable: Boolean,
)

/** What one item holds in the column [propertyKey]; a value computed from another item is not [editable]. */
data class CollectionCell(
    val propertyKey: String,
    val content: FieldContent,
    val editable: Boolean,
    val origin: OriginView?,
)

/**
 * The cells of the item [itemId], one per column and in the order of the columns, and the [picture] among them. With a
 * [calendarLock] the item is not deleted and the cells its calendar holds are not editable. A [sharedRecord] is not
 * deleted and only its relation to tasks is editable.
 */
data class CollectionTableRow(
    val itemId: String,
    val cells: List<CollectionCell>,
    val picture: ItemPicture?,
    val calendarLock: EventLock? = null,
    val sharedRecord: SharedRecord? = null,
)

/** The column the person ordered the table by. */
data class ColumnSort(val propertyKey: String, val descending: Boolean)

/**
 * The collection as a table: every property a person can read as a column besides the title, whose name is [titleName]
 * and key [titleKey], and the cells of every row the sections show. [sort] is the column the person ordered by,
 * `null` while the collection is in one of its own orders ([CollectionState.selectedSort]).
 */
data class CollectionTable(
    val titleKey: String,
    val titleName: String,
    val columns: List<CollectionColumn>,
    val rows: List<CollectionTableRow>,
    val sort: ColumnSort?,
)

private val SORTABLE_KINDS = setOf(
    PropertyKind.TITLE,
    PropertyKind.TEXT,
    PropertyKind.NUMBER,
    PropertyKind.SELECT,
    PropertyKind.DATE,
    PropertyKind.TIME,
    PropertyKind.CHECKBOX,
    PropertyKind.URL,
)

/** The order by the column [sort], or `null` when the database has no such column or cannot order by it. */
internal fun CollectionDatabase.sortSpec(sort: ColumnSort): SortSpec? =
    property(sort.propertyKey)?.takeIf { it.kind in SORTABLE_KINDS }?.let { SortSpec(it.key, null, sort.descending) }

/**
 * The table of what [loaded] holds; `null` when the screen draws none, and for a database without a title. With
 * [readOnly] only the member's own values are editable.
 */
internal fun tableOf(loaded: CollectionLoaded, inputs: Inputs, readOnly: Boolean = false): CollectionTable? {
    val database = loaded.opened.database
    val title = database.title?.takeIf { inputs.isTable } ?: return null
    val properties = database.properties.filter { it.isColumn() }
    // A project that does not match is shown above one that does, so the rows of the tree need the cells of both.
    val items = (loaded.items + loaded.projects?.items.orEmpty()).distinctBy { it.id }
    return CollectionTable(
        titleKey = title.key,
        titleName = title.name,
        columns = properties.mapNotNull { it.toColumn(readOnly) },
        rows = items.map { it.rowOf(database, properties, readOnly) },
        sort = inputs.column,
    )
}

/**
 * A relation is a column only when its targets come with the items ([CONTEXT_RELATIONS]). The members of a space are
 * none: an item holds their ids, and a collection does not read their names.
 */
private fun CollectionProperty.isColumn(): Boolean =
    fieldKind() != null && !isInternalText && kind != PropertyKind.MEMBER &&
        (kind != PropertyKind.RELATION || key in CONTEXT_RELATIONS)

private fun CollectionProperty.toColumn(readOnly: Boolean): CollectionColumn? = fieldKind()?.let { field ->
    CollectionColumn(
        propertyKey = key,
        name = name,
        kind = field,
        options = optionViews(),
        system = system,
        editable = isWritable(readOnly = readOnly),
        sortable = kind in SORTABLE_KINDS,
    )
}

private fun CollectionItem.rowOf(
    database: CollectionDatabase,
    properties: List<CollectionProperty>,
    readOnly: Boolean,
): CollectionTableRow {
    val cells = properties.map { cellOf(database, it, readOnly) }
    val picture = pictureAmong { key -> cells.firstOrNull { it.propertyKey == key }?.content }
    return CollectionTableRow(id, cells, picture, calendarLock, sharedRecord)
}

private fun CollectionItem.cellOf(
    database: CollectionDatabase,
    property: CollectionProperty,
    readOnly: Boolean,
): CollectionCell {
    val origin = origins[property.key]?.toView()
    return CollectionCell(
        propertyKey = property.key,
        content = contentOf(property, values[property.key]),
        editable = writableOn(database, property, readOnly),
        origin = origin,
    )
}
