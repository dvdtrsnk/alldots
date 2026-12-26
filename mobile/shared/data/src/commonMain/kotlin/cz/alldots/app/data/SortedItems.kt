package cz.alldots.app.data

import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.SortSpec

private const val CREATED_AT = "createdAt"
private const val UPDATED_AT = "updatedAt"

/**
 * The order of items of several tenants under the sort of [query], comparing as the server does: an item without a
 * value comes last in both directions, a select by the position of its option in [database]; then the title, then the
 * id. Without a sort it is the id. Each tenant's own order is kept by the merge; this only decides between tenants.
 */
internal fun itemOrder(database: CollectionDatabase, query: CollectionQuery): Comparator<CollectionItem> {
    val titleKey = database.title?.key
    return Comparator { first, second ->
        var result = 0
        for (spec in query.sort) {
            result = compareBy(database, spec, first, second)
            if (result != 0) break
        }
        if (result == 0 && query.sort.isNotEmpty() && titleKey != null) {
            result = compareNames(first.text(titleKey), second.text(titleKey))
        }
        if (result != 0) result else first.id.compareTo(second.id)
    }
}

private fun CollectionItem.text(key: String): String = (values[key] as? FieldValue.Text)?.text.orEmpty()

private fun compareBy(
    database: CollectionDatabase,
    spec: SortSpec,
    first: CollectionItem,
    second: CollectionItem,
): Int {
    val property = spec.propertyKey?.let(database::property)
    val result = when {
        property == null -> missingLast(first.stamp(spec), second.stamp(spec), spec) { a, b -> a.compareTo(b) }
        property.kind == PropertyKind.SELECT -> {
            val positions = property.options.withIndex().associate { it.value.key to it.index }
            fun position(item: CollectionItem) =
                (item.values[property.key] as? FieldValue.Choices)?.keys?.firstOrNull()?.let(positions::get)
            missingLast(position(first), position(second), spec) { a, b -> a.compareTo(b) }
        }
        else -> missingLast(first.values[property.key], second.values[property.key], spec) { a, b ->
            compareValues(property.kind, a, b)
        }
    }
    return result
}

/** The item timestamp [spec] sorts by, `null` for none. */
private fun CollectionItem.stamp(spec: SortSpec): String? = when (spec.systemKey) {
    CREATED_AT -> createdAt
    UPDATED_AT -> updatedAt
    else -> ""
}.ifEmpty { null }

private fun <T : Any> missingLast(first: T?, second: T?, spec: SortSpec, compare: (T, T) -> Int): Int = when {
    first == null && second == null -> 0
    first == null -> 1
    second == null -> -1
    spec.descending -> compare(second, first)
    else -> compare(first, second)
}

private fun compareValues(kind: PropertyKind, first: FieldValue, second: FieldValue): Int = when {
    first is FieldValue.Number && second is FieldValue.Number -> first.number.compareTo(second.number)
    first is FieldValue.Flag && second is FieldValue.Flag -> first.on.compareTo(second.on)
    // Dates and times are ISO texts, which compare as they are written.
    first is FieldValue.Text && second is FieldValue.Text ->
        if (kind == PropertyKind.DATE || kind == PropertyKind.TIME) first.text.compareTo(second.text)
        else compareNames(first.text, second.text)
    else -> 0
}
