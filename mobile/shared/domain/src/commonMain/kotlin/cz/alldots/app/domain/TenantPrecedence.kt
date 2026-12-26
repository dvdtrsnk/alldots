package cz.alldots.app.domain

/**
 * The ids a shared tenant holds among [this]. Of one id in the person's own tenant and in a shared one, the shared entry
 * counts: a moved item can still be in the kept personal answer.
 */
fun List<CalendarEntry>.sharedIds(): Set<String> =
    filter { it.tenant != Tenant.Personal }.mapTo(mutableSetOf()) { it.id }

/** [this] without the personal entries whose id is among [sharedIds]. */
fun List<CalendarEntry>.withoutShadowedBy(sharedIds: Set<String>): List<CalendarEntry> =
    filterNot { it.tenant == Tenant.Personal && it.id in sharedIds }
