package cz.alldots.app.data

import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** The code of an error answer, or `null` when its body is missing or not an error document. */
internal fun ApiResponse.Failure.errorCode(): String? = errorDocument()?.let { it.error?.code ?: it.code }

/**
 * The reason a validation refusal names in its details (`{ "error": { "details": { "code" } } }`), or `null` when the
 * answer has none: a refusal with a reason of its own is told apart by it, whatever its error code says.
 */
internal fun ApiResponse.Failure.detailsCode(): String? = detailsText("code")

/** The text the error's details name under [name], or `null` when they have none. */
internal fun ApiResponse.Failure.detailsText(name: String): String? {
    val details = details()
    return (details?.get(name) as? JsonPrimitive)?.takeIf { it.isString }?.content
}

/** A read the server answered with: the item [itemId] is in the tenant [to] now. */
internal class ItemMoved(val itemId: String, val to: MovedTo)

private const val GONE_STATUS = 410
private const val ITEM_MOVED_CODE = "item_moved"

/** What [this] says of a moved item, or `null` when it is no `410 item_moved` that names one and where it went. */
internal fun ApiResponse.Failure.itemMoved(): ItemMoved? {
    if (status != GONE_STATUS || errorCode() != ITEM_MOVED_CODE) return null
    val details = details()
    val itemId = detailsText("itemId")?.takeIf(::isServerId)
    val to = when (val space = details?.get("spaceId")) {
        JsonNull -> MovedTo(null)
        is JsonPrimitive -> space.takeIf { it.isString && isServerId(it.content) }?.let { MovedTo(it.content) }
        else -> null
    }
    return if (itemId == null || to == null) null else ItemMoved(itemId, to)
}

/** The details of an error answer, or `null` when it has none. */
internal fun ApiResponse.Failure.details(): JsonObject? = errorDocument()?.error?.details as? JsonObject

private fun ApiResponse.Failure.errorDocument(): ApiErrorDto? {
    val text = body ?: return null
    return try {
        ApiJson.decodeFromString(ApiErrorDto.serializer(), text)
    } catch (_: SerializationException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }
}
