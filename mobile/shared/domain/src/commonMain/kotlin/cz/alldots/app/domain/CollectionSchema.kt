package cz.alldots.app.domain

/**
 * A filter tree of the backend's filter grammar, kept as the JSON text the server declared or understands. Only the
 * data layer reads or builds one; everything else passes it on.
 */
data class FilterTree(val json: String)

/** What a property holds, as far as a screen draws or edits it differently. [OTHER] is shown as nothing. */
enum class PropertyKind {
    TITLE,
    TEXT,
    LONG_TEXT,
    NUMBER,
    SELECT,
    MULTI_SELECT,
    DATE,
    TIME,
    CHECKBOX,
    RELATION,
    FILE,
    IMAGE,
    URL,
    COLOR,

    /** A list of members of the space the database is in. */
    MEMBER,
    OTHER,
}

/** One choice of a select property; [label] is already in the language of the signed-in person. */
data class PropertyOption(val key: String, val label: String, val color: String?, val icon: String? = null)

/**
 * One property of a database. [system] is true for a property the system or a module owns: the person does not
 * edit it. [targetDatabaseId] is set for a relation. A [personal] property keeps one value per member in a space, which
 * a member writes through the personal route even where they may edit nothing else.
 */
data class CollectionProperty(
    val id: String,
    val key: String,
    val name: String,
    val kind: PropertyKind,
    val options: List<PropertyOption>,
    val targetDatabaseId: String?,
    val system: Boolean,
    val filterable: Boolean,
    val personal: Boolean = false,
)

/**
 * Whether a person may write the value of this property on an item: not one the system owns, not a file, and not a
 * value computed from another item, which [origin] tells.
 */
fun CollectionProperty.isWritable(origin: ValueKind = ValueKind.OWN, readOnly: Boolean = false): Boolean =
    !system && kind != PropertyKind.FILE && kind != PropertyKind.IMAGE && origin != ValueKind.DERIVED &&
        (!readOnly || personal)

/** The properties of an event that its calendar holds, which a [CollectionItem.calendarLock] keeps. */
val CALENDAR_DECIDED_KEYS: Set<String> = setOf(
    "name",
    "date",
    "endDate",
    "timeFrom",
    "timeTo",
    "timeZone",
    "place",
    "description",
    "url",
    "recurrence",
    "recurrenceEnd",
    "calendar",
)

/** The relation of a health record to its follow-up tasks, the one thing a copy in a shared project takes. */
const val RECORD_TASKS_KEY = "tasks"

/** Whether a person may write the value of [property] on this item, as a viewer of its space with [readOnly]. */
fun CollectionItem.canWrite(property: CollectionProperty, readOnly: Boolean = false): Boolean =
    property.isWritable(origins[property.key]?.kind ?: ValueKind.OWN, readOnly) &&
        (calendarLock == null || property.key !in CALENDAR_DECIDED_KEYS) &&
        (sharedRecord == null || property.key == RECORD_TASKS_KEY)

/** An order by a property of the database, or by an item timestamp ([systemKey] is `createdAt` or `updatedAt`). */
data class SortSpec(val propertyKey: String?, val systemKey: String?, val descending: Boolean)

/** A chip of the collection: a named filter, optionally with its own order; [filter] is `null` for "everything". */
data class QuickFilter(
    val key: String,
    val label: String,
    val filter: FilterTree?,
    val sort: List<SortSpec>,
    val isDefault: Boolean,
)

/** The headings of a date-grouped collection for items before today and for items without a date. */
data class DateLabels(val past: String, val noDate: String)

/**
 * One database as `/api/schema` describes it. [collectionFilter] selects the items that belong in the collection,
 * [pickerFilter] the items a picker of this database offers by default. [facetBarProperty] is the key of the select or
 * multi-select property whose values section the collection's list (`null` for none); the schema keeps the name it
 * had when those values were a bar of chips.
 */
data class CollectionDatabase(
    val id: String,
    val key: String?,
    val name: String,
    val icon: String?,
    val color: String?,
    val searchPlaceholder: String?,
    val properties: List<CollectionProperty>,
    val quickFilters: List<QuickFilter>,
    val defaultSort: SortSpec,
    val dateLabels: DateLabels?,
    val collectionFilter: FilterTree?,
    val pickerFilter: FilterTree?,
    val facetBarProperty: String? = null,
) {
    val title: CollectionProperty? get() = properties.firstOrNull { it.kind == PropertyKind.TITLE }

    fun property(key: String): CollectionProperty? = properties.firstOrNull { it.key == key }

    /**
     * The relation properties that say where an item belongs and who it involves, in the order they are expanded
     * (at most five can be expanded in one read). Other relations (a project's tasks, a company's files) are the item's
     * related collections.
     */
    fun contextRelations(): List<CollectionProperty> =
        CONTEXT_RELATIONS.mapNotNull { key -> property(key)?.takeIf { it.kind == PropertyKind.RELATION } }
            .take(MAX_EXPANDED_RELATIONS)

    /**
     * The query a collection screen sends when it opens: the default quick filter (else the first), its order (else the
     * database's default) and the context relations expanded. The offline warm-up sends the same query, so the screen
     * finds its answer on the device.
     */
    fun openingQuery(scope: CollectionScope = CollectionScope.Everything): CollectionQuery {
        val chip = quickFilters.firstOrNull { it.isDefault } ?: quickFilters.firstOrNull()
        return CollectionQuery(
            scope = scope,
            quickFilter = chip?.filter,
            sort = chip?.sort.orEmpty().ifEmpty { listOf(defaultSort) },
            expand = contextRelations().map { it.key },
        )
    }
}

/** The keys of the context relations, in the order they are expanded and shown in. */
val CONTEXT_RELATIONS: List<String> = listOf("project", "projects", "company", "companies", "people")

private const val MAX_EXPANDED_RELATIONS = 5

/**
 * The databases the server has, the calendar day of the tenant (`YYYY-MM-DD`) and the IANA name of the tenant's zone,
 * `null` when the server names none.
 */
data class CollectionSchema(
    val today: String,
    val databases: List<CollectionDatabase>,
    val timezone: String? = null,
) {
    fun database(key: String): CollectionDatabase? = databases.firstOrNull { it.key == key }

    fun databaseById(id: String): CollectionDatabase? = databases.firstOrNull { it.id == id }
}
