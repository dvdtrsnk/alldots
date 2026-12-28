package cz.alldots.app.domain

/** The tenant the data of a request, a kept answer or a change belongs to: the person's own, or one shared space. */
sealed interface Tenant {
    /** The person's own tenant, which every request outside a space goes to. */
    data object Personal : Tenant

    /** The shared space with the id [id]. */
    data class Space(val id: String) : Tenant
}

/** The id of the shared space, or `null` for the personal tenant: how a value outside this module names a tenant. */
val Tenant.spaceId: String? get() = (this as? Tenant.Space)?.id

/** The tenant a [spaceId] names; `null` is the personal one. */
fun tenantOf(spaceId: String?): Tenant = spaceId?.let { Tenant.Space(it) } ?: Tenant.Personal
