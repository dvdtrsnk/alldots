package cz.alldots.app.data

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private val OWN_READ = Regex("/api/(?:items|events|transcripts)/([^/]+)(?:/.*)?")
private val LISTS = Regex("/api/databases/[^/]+/query|/api/calendar/(?:timeline|agenda)|/api/transcripts")

/** The answers that stay whatever they name: the lists, and what every list of the tenant is read with. */
private val STAYS = Regex("/api/schema|/api/databases")
private const val TRASH_PATHS = "/api/trash/"

private val ENTRY_KINDS = setOf("event", "task")

/** The fields that name an item by their text value, besides the series of an event ([seriesEvent]). */
private val ID_FIELDS = listOf("itemId", "taskId", "personId", "transcriptId", "eventId")

/** The fields whose value is an item as an object with its `id`. */
private val ITEM_FIELDS = listOf("project", "company", "event", "hostEvent", "outcome")

/** The item a request of [path] is about, when the path names one. */
internal fun itemOfPath(path: String): String? = OWN_READ.matchEntire(path)?.groupValues?.get(1)

/** Whether [path] is a list of items a kept answer is read again as: a query, a calendar window, the recordings. */
internal fun isItemList(path: String): Boolean = LISTS.matches(path)

/** What becomes of a kept answer once an item is gone. */
internal sealed interface Left {
    data object Unchanged : Left

    data object Removed : Left

    class Rewritten(val body: String) : Left
}

/**
 * What is left of the answer [body] of a request of [path] without the item [id]. A request about the item itself goes.
 * Any other answer loses the array elements that are the item and the fields whose value is the item. In a list, an
 * element that names it as a task or a person and has no item id of its own is a row about it and goes too; one with
 * such an id is a thing of its own, which stays without the reference and the name. An answer in which the id still
 * stands as the value of a field that can name an item goes, but for the lists, the schema and the catalog of databases.
 * The fields directly in `properties`, the arguments of an approval request, a `seriesId` beside no event and a facet's
 * choice without a name cannot. The trash list is left as it is.
 */
internal fun leftWithout(path: String, body: String, id: String): Left {
    if (itemOfPath(path) == id) return Left.Removed
    val root = parseJson(body)?.takeIf { !path.startsWith(TRASH_PATHS) && id in body }
    return if (root == null) Left.Unchanged else rootWithout(path, root, id)
}

private fun rootWithout(path: String, root: JsonElement, id: String): Left {
    val list = isItemList(path)
    val arguments = root.argumentsOf(path)
    val read = root.without(arguments)
    val left = read.itemsRewritten(
        drop = { it.isTheItem(id, list) },
        change = { original ->
            val node = original.withoutNamesOf(id, path)
            val references = if (list) node.referencesTo(id) else emptySet()
            val kept = node.filterKeys { it !in references }.mapNotNull { (key, value) ->
                when {
                    key == VALUES_FIELD || value !is JsonObject || !value.isTheItem(id, list = false) -> key to value
                    // Without its outcome a trace is not shown at all; only what names the event goes.
                    key == "outcome" -> key to JsonObject(value - "id" - "title")
                    else -> null
                }
            }.toMap()
            if (kept == original) original else JsonObject(kept)
        },
    )
    return when {
        !list && !STAYS.matches(path) && left.holdsValue(id) -> Left.Removed
        left == read -> Left.Unchanged
        else -> Left.Rewritten(left.with(arguments).toString())
    }
}

private fun JsonObject.isTheItem(id: String, list: Boolean): Boolean =
    text("id") == id || text("itemId") == id || seriesEvent() == id ||
        (list && text("id")?.let(::isServerId) != true && referencesTo(id).isNotEmpty())

/** The fields by which this names the item [id] as a task or a person, with the name that goes with it. */
private fun JsonObject.referencesTo(id: String): Set<String> = buildSet {
    if (text("taskId") == id) add("taskId")
    if (text("personId") == id) addAll(listOf("personId", "personName"))
}

/** Whether [id] still stands in [this] as the value of a field that can name an item. */
private fun JsonElement.holdsValue(id: String, values: Boolean = false): Boolean = when (this) {
    is JsonPrimitive -> false
    is JsonArray -> any { it.holdsValue(id) }
    is JsonObject -> entries.any { (key, value) ->
        (!values && canName(key) && value is JsonPrimitive && value.isString && value.content == id) ||
            value.holdsValue(id, key == VALUES_FIELD)
    }
}

/** The fields a list holds its rows in: the recordings under their own name, every other list under `items`. */
private val ROW_FIELDS = listOf("items", "transcripts")

/** The rows of the list [body]: the items it shows as rows of its own. */
internal fun rowsOf(body: String): Set<String> =
    parseJsonObject(body)
        ?.let { root -> ROW_FIELDS.flatMap { (root[it] as? JsonArray).orEmpty() } }
        .orEmpty().filterIsInstance<JsonObject>()
        .flatMap { row -> listOfNotNull(row.text("id"), row.text("itemId"), row.seriesEvent()) }
        .filterTo(LinkedHashSet(), ::isServerId)

/** Every item the answer [body] of a request of [path] names: its rows, and what they refer to. */
internal fun itemsNamedIn(body: String, path: String = ""): Set<String> {
    val found = LinkedHashSet<String>(rowsOf(body))
    fun walk(element: JsonElement, values: Boolean) {
        when (element) {
            is JsonPrimitive -> Unit
            is JsonArray -> element.forEach { walk(it, values = false) }
            is JsonObject -> {
                if (!values) found += element.namedItems()
                element.forEach { (key, value) -> walk(value, key == VALUES_FIELD) }
            }
        }
    }
    parseJson(body)?.let { walk(it.without(it.argumentsOf(path)), values = false) }
    return found.filterTo(LinkedHashSet(), ::isServerId)
}

/** The items [this] object names itself. */
private fun JsonObject.namedItems(): List<String> {
    val own = text("id").takeIf {
        (containsKey("databaseId") && get("properties") is JsonObject) || text("kind") in ENTRY_KINDS
    }
    // A facet's choice of a relation: the item it stands for, shown under its name.
    val choice = text("value").takeIf { containsKey("label") && containsKey("count") }
    val fields = ITEM_FIELDS.mapNotNull { (get(it) as? JsonObject)?.text("id") }
    val related = (get("relations") as? JsonObject)?.values.orEmpty()
        .flatMap { targets -> (targets as? JsonArray).orEmpty().mapNotNull { it.idOf() } }
    val people = (get("people") as? JsonArray).orEmpty().mapNotNull { it.idOf() }
    val derived = (((get("derived") as? JsonObject)?.get("company") as? JsonObject)?.get("values") as? JsonArray)
        .orEmpty().mapNotNull { it.idOf() }
    val named = listOfNotNull(own, choice, seriesEvent()) + ID_FIELDS.mapNotNull(::text)
    return named + fields + related + people + derived
}
