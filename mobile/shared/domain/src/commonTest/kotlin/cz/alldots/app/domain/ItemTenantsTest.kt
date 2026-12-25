package cz.alldots.app.domain

import kotlin.test.Test
import kotlin.test.assertEquals

class ItemTenantsTest {
    private val tenants = ItemTenants()

    @Test fun `an item nobody told of has the tenant of the asking screen`() {
        assertEquals(Tenant.Personal, tenants.of("i"))
        assertEquals(Tenant.Space("a"), tenants.of("i", own = Tenant.Space("a")))
    }

    @Test fun `the latest tenant wins`() {
        tenants.learn(listOf("i"), Tenant.Space("a"))
        tenants.learn(listOf("i"), Tenant.Personal)

        assertEquals(Tenant.Personal, tenants.of("i", own = Tenant.Space("a")))
    }

    @Test fun `forgetting a space removes its items only`() {
        tenants.learn(listOf("a1", "a2"), Tenant.Space("a"))
        tenants.learn(listOf("b1"), Tenant.Space("b"))
        tenants.learn(listOf("p1"), Tenant.Personal)

        tenants.forget("a")

        assertEquals(
            listOf(Tenant.Personal, Tenant.Personal, Tenant.Space("b"), Tenant.Personal),
            listOf("a1", "a2", "b1", "p1").map { tenants.of(it) },
        )
    }
}
