package cz.alldots.app.data

import cz.alldots.app.domain.AccountTrashItem
import cz.alldots.app.domain.Tenant
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** The server cursor of the page of one tenant the listing continues at; [space] is `null` for the person's own. */
@Serializable
internal data class TrashPosition(val space: String?, val cursor: String?) {
    val tenant: Tenant get() = space?.let { Tenant.Space(it) } ?: Tenant.Personal

    companion object {
        fun of(tenant: Tenant, cursor: String?) = TrashPosition((tenant as? Tenant.Space)?.id, cursor)
    }
}

/** The last item listed, in the order of the trash: newest deletion first, then by id. */
@Serializable
internal data class TrashMark(val deletedAt: String, val id: String) {
    fun isBefore(item: AccountTrashItem): Boolean =
        item.deletedAt < deletedAt || (item.deletedAt == deletedAt && item.id > id)
}

/** Everything the next page of the trash of several tenants needs; [unavailable] are the spaces that failed. */
@Serializable
internal data class TrashCursor(
    val positions: List<TrashPosition>,
    val last: TrashMark,
    val total: Int,
    val unavailable: List<String>,
) {
    fun encode(): String = Json.encodeToString(serializer(), this)

    companion object {
        /** `null` for a text that is no cursor. */
        fun decode(text: String): TrashCursor? = try {
            Json.decodeFromString(serializer(), text)
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}
