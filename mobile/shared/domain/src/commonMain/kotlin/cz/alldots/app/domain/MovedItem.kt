package cz.alldots.app.domain

/**
 * The item [itemId] is in the tenant [to] now, and was in [from]. With [everything] a whole shared project came back:
 * [itemId] is then an item of it, its root project where the device knows that, and every open screen of [from] belongs
 * to [to].
 */
data class MovedItem(val itemId: String, val from: Tenant, val to: Tenant, val everything: Boolean = false)
