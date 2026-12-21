package cz.alldots.app.data

import kotlinx.serialization.SerializationException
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
    val details = errorDocument()?.error?.details as? JsonObject
    return (details?.get(name) as? JsonPrimitive)?.takeIf { it.isString }?.content
}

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
