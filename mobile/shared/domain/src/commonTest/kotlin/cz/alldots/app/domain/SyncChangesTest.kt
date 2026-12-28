package cz.alldots.app.domain

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

@OptIn(ExperimentalCoroutinesApi::class)
class SyncChangesTest {
    @Test fun `a raise reaches the collectors of its topics only and nothing raised before they started`() = runTest {
        val changes = SyncChanges()
        changes.raise(setOf(SyncTopic.CALENDAR))
        val received = SyncTopic.entries.associateWith { 0 }.toMutableMap()
        SyncTopic.entries.forEach { topic ->
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                changes.changes(topic).collect { received[topic] = received.getValue(topic) + 1 }
            }
        }
        runCurrent()
        assertEquals(SyncTopic.entries.associateWith { 0 }, received)

        changes.raise(setOf(SyncTopic.CALENDAR, SyncTopic.INVITATIONS))
        changes.raise(setOf(SyncTopic.MAIL_ACCOUNTS))
        runCurrent()
        val raised = mapOf(
            SyncTopic.CALENDAR to 1,
            SyncTopic.INVITATIONS to 1,
            SyncTopic.MAIL_ACCOUNTS to 1,
            SyncTopic.MAIL_THREADS to 0,
            SyncTopic.ITEMS to 0,
            SyncTopic.APPROVALS to 0,
        )
        assertEquals(raised, received)
        changes.raise(emptySet())
        runCurrent()
        assertEquals(raised, received)
    }

    @Test fun `raises faster than the collector reads arrive as one`() = runTest {
        val changes = SyncChanges()
        var received = 0
        backgroundScope.launch { changes.changes(SyncTopic.CALENDAR).collect { received += 1 } }
        runCurrent()
        repeat(5) { changes.raise(setOf(SyncTopic.CALENDAR)) }
        runCurrent()
        assertEquals(1, received)
    }

    @Test fun `a raise in a tenant reaches the collectors of that tenant only`() = runTest {
        val changes = SyncChanges()
        val tenants = listOf(Tenant.Personal, Tenant.Space("a"), Tenant.Space("b"))
        val received = tenants.associateWith { 0 }.toMutableMap()
        tenants.forEach { tenant ->
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
                changes.changes(SyncTopic.ITEMS, tenant).collect { received[tenant] = received.getValue(tenant) + 1 }
            }
        }
        runCurrent()

        changes.raise(setOf(SyncTopic.ITEMS), Tenant.Space("a"))
        runCurrent()
        assertEquals(mapOf(Tenant.Personal to 0, Tenant.Space("a") to 1, Tenant.Space("b") to 0), received)

        changes.raise(setOf(SyncTopic.ITEMS))
        changes.raise(setOf(SyncTopic.CALENDAR), Tenant.Space("b"))
        runCurrent()
        assertEquals(mapOf(Tenant.Personal to 1, Tenant.Space("a") to 1, Tenant.Space("b") to 0), received)
    }

    @Test fun `a screen of every space follows the raises of any space and not the personal tenant`() = runTest {
        val changes = SyncChanges()
        var calendar = 0
        var items = 0
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            changes.changesOfSpaces(SyncTopic.CALENDAR).collect { calendar += 1 }
        }
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            changes.changesOfSpaces(SyncTopic.ITEMS).collect { items += 1 }
        }
        runCurrent()

        changes.raise(setOf(SyncTopic.CALENDAR), Tenant.Space("a"))
        runCurrent()
        changes.raise(setOf(SyncTopic.CALENDAR, SyncTopic.ITEMS), Tenant.Space("b"))
        runCurrent()
        changes.raise(setOf(SyncTopic.CALENDAR, SyncTopic.ITEMS))
        runCurrent()

        assertEquals(2, calendar)
        assertEquals(1, items)
    }
}
