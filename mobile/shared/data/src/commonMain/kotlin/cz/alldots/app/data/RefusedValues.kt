package cz.alldots.app.data

import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.RefusedValue
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.noteText
import io.ktor.http.HttpMethod
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

private const val LIST_SEPARATOR = ", "
private const val CZECH = "cs"
private const val DAY_LENGTH = 10
private const val TIME_START = 11
private const val TIME_END = 16
private const val ISO_DAY_PARTS = 3
private val MONTHS = listOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

/**
 * One property a refused change of a space did not write, as the device keeps it: what the property is called, what the
 * change set ([mine]) and what another member has there ([theirs]), as [RefusedValue] says them.
 */
@Serializable
internal data class KeptRefusedValue(
    val property: String,
    val mine: String? = null,
    val theirs: String? = null,
) {
    fun toDomain() = RefusedValue(property, mine, theirs)
}

/**
 * The values [request] did not write over the ones [replaced] another member has in [item], the item as it was just
 * read, in words: named by the kept schema of the space, on the clock of the space and in the language of the person of
 * [account]. A property the kept schema does not name is left out, and a note is the text a person reads of
 * its Markdown ([noteText]).
 */
internal suspend fun OfflineStore.refusedValues(
    account: String,
    request: ApiRequest,
    item: JsonObject,
    replaced: Map<String, JsonElement>,
): List<KeptRefusedValue> {
    val schema = keptSchema(account, request.space)?.let { it.decoded(SchemaDto.serializer()) }
    val database = schema?.databases?.firstOrNull { it.databaseId == item.text("databaseId") } ?: return emptyList()
    val change = request.comparedChange().orEmpty()
    val locale = people.person(account)?.locale
    val words = ValueWords(locale) { kind, id -> nameOf(account, request.space, item, kind, id) }
    val theirs = replaced.onClockOf(schema.tenant.timezone, item)
    return replaced.keys.mapNotNull { key ->
        val property = database.properties.firstOrNull { it.names(key) }?.takeIf { it.name.isNotBlank() }
        property?.let {
            val shown: (String) -> String = { text -> if (it.key == WorkKeys.DESCRIPTION) noteText(text) else text }
            val mine = words.of(it, change[key] ?: JsonNull)?.let(shown)
            val other = words.of(it, theirs[key] ?: JsonNull)?.let(shown)
            // One value alone would leave the person to guess the other.
            if (mine == null || other == null) {
                KeptRefusedValue(it.name)
            } else {
                KeptRefusedValue(it.name, mine, other)
            }
        }
    }
}

/** [this] kept body as what [serializer] reads, `null` when it is no such thing. */
private fun <T> JsonObject.decoded(serializer: KSerializer<T>): T? = try {
    ApiJson.decodeFromJsonElement(serializer, this)
} catch (_: SerializationException) {
    null
}

/** Whether a write names this property [key]; the title of a page is that of its item, whatever its key. */
private fun SchemaPropertyDto.names(key: String) =
    this.key == key || (key == PAGE_TITLE && propertyKind(type) == PropertyKind.TITLE)

private const val PAGE_TITLE = "title"

/** [this], values of [item], with the days and times of an event of another zone on the clock of the space's [zone]. */
private fun Map<String, JsonElement>.onClockOf(zone: String, item: JsonObject): Map<String, JsonElement> {
    val stored = item.objectAt("properties")
    val own = stored?.text(WorkKeys.TIME_ZONE)?.takeIf { zone.isNotEmpty() } ?: return this
    val zones = EventZones(own, zone)
    val shown = (stored.schedule().shownIn(zones) as? RepositoryResult.Content)?.value?.properties(ItemKind.EVENT)
    return mapValues { (key, value) -> shown?.get(key) ?: value }
}

/** What the target or the member [id] of a value is called, `null` when nothing the device has names it. */
private suspend fun OfflineStore.nameOf(
    account: String,
    space: String?,
    item: JsonObject,
    kind: PropertyKind,
    id: String,
): String? = if (kind == PropertyKind.MEMBER) {
    val path = "/api/spaces/$space/members"
    val members = answers.answer(account, ApiRequest(HttpMethod.Get, path).key())?.let { parseJsonObject(it.body) }
        ?.decoded(SpaceMembersDto.serializer())?.members
    members?.firstOrNull { it.userId == id }?.let { it.displayName?.ifBlank { null } ?: it.email }
} else {
    val targets = item.objectAt("relations")?.values.orEmpty().flatMap { (it as? JsonArray).orEmpty() }
    val target = targets.firstNotNullOfOrNull { (it as? JsonObject)?.takeIf { target -> target.text("id") == id } }
    target?.text("title")?.ifBlank { null } ?: answers.newestObject(account, id, space)?.titleOf()?.ifBlank { null }
}

/**
 * Says a raw value of a property in words, with [name] for the item or member an id stands for and the days as a person
 * who reads [locale] writes them. No value is an empty text; one that has no words, such as a repetition, is `null`.
 */
private class ValueWords(private val locale: String?, private val name: suspend (PropertyKind, String) -> String?) {

    suspend fun of(property: SchemaPropertyDto, value: JsonElement): String? {
        val texts = when {
            value is JsonPrimitive && !value.isString && value.booleanOrNull != null -> listOf(null)
            value.isNone() -> emptyList()
            value is JsonArray -> value.map { one(property, it) }
            else -> listOf(one(property, value))
        }
        return texts.takeIf { null !in it }?.joinToString(LIST_SEPARATOR)
    }

    private suspend fun one(property: SchemaPropertyDto, value: JsonElement): String? {
        val text = (value as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content ?: return null
        return when (val kind = propertyKind(property.type)) {
            PropertyKind.TITLE, PropertyKind.TEXT, PropertyKind.LONG_TEXT, PropertyKind.URL, PropertyKind.TIME -> text
            PropertyKind.NUMBER -> text.removeSuffix(".0")
            PropertyKind.SELECT, PropertyKind.MULTI_SELECT ->
                property.options.firstOrNull { it.key == text }?.label?.ifBlank { null }
            PropertyKind.DATE -> dayWords(text)
            PropertyKind.RELATION, PropertyKind.MEMBER -> name(kind, text)
            PropertyKind.CHECKBOX, PropertyKind.FILE, PropertyKind.IMAGE, PropertyKind.COLOR, PropertyKind.OTHER -> null
        }
    }

    /** `2026-11-24` or `2026-11-24T10:00` as a person writes it; as it is when it is neither. */
    private fun dayWords(value: String): String {
        val parts = value.take(DAY_LENGTH).split('-').mapNotNull { it.toIntOrNull() }
        if (parts.size != ISO_DAY_PARTS) return value
        val (year, month, day) = parts
        val time = if (value.length >= TIME_END) " " + value.substring(TIME_START, TIME_END) else ""
        val words = if (locale == CZECH) {
            "$day. $month. $year"
        } else {
            MONTHS.getOrNull(month - 1)?.let { "$day $it $year" }
        }
        return words?.plus(time) ?: value
    }
}
