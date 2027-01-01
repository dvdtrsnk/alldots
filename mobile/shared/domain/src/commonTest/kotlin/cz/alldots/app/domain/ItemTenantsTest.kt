package cz.alldots.app.domain

import cz.alldots.app.core.StoredSession
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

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

    @Test fun `an answer of a session that ended tells nothing to the next one`() {
        var session = StoredSession("https://s.example", "first")
        val tenants = ItemTenants { session }
        val asked = tenants.asking()
        session = StoredSession("https://s.example", "second")

        tenants.learn(listOf("late"), Tenant.Space("a"), asked)

        assertEquals(Tenant.Personal, tenants.of("late"))
    }

    @Test fun `a session that changes while items are learned leaves them to the one read`() {
        val sessions = ArrayDeque(listOf("first", "second", "second"))
        val tenants = ItemTenants { StoredSession("https://s.example", sessions.removeFirst()) }

        tenants.learn(listOf("i"), Tenant.Space("a"))

        assertEquals(Tenant.Personal, tenants.of("i"))
    }

    @Test fun `an item nobody told of in this session is not known`() {
        var session: StoredSession? = StoredSession("https://s.example", "one")
        val tenants = ItemTenants { session }

        assertNull(tenants.known("x"))
        tenants.learn(listOf("x"), Tenant.Personal)
        assertEquals(Tenant.Personal, tenants.known("x"))
        session = StoredSession("https://s.example", "two")
        assertNull(tenants.known("x"))
    }
}
