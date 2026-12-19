package cz.alldots.app.domain

/** The tenant the data of a request, a kept answer or a change belongs to: the person's own, or one shared space. */
sealed interface Tenant {
    /** The person's own tenant, which every request outside a space goes to. */
    data object Personal : Tenant

    /** The shared space with the id [id]. */
    data class Space(val id: String) : Tenant
}
