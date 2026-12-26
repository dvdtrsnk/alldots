package cz.alldots.app.data

import kotlinx.serialization.Serializable

/** The header in which the server names the tenant that answered a write that followed its item. */
internal const val MOVED_HEADER = "X-Alldots-Space"

private const val PERSONAL_TENANT = "personal"
private val UUID = Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")

/** Whether [value] is an id as the server writes one. */
internal fun isServerId(value: String): Boolean = UUID.matches(value)

/** A tenant an item is in: the shared space [space], or the personal tenant for `null`. */
@Serializable
data class MovedTo(val space: String?)

/** The tenant the header [header] names; `null` without one and for a value that names none. */
internal fun movedTo(header: String?): MovedTo? = when {
    header == null -> null
    header == PERSONAL_TENANT -> MovedTo(null)
    isServerId(header) -> MovedTo(header)
    else -> null
}
