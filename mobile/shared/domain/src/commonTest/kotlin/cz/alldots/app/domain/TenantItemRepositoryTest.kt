package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ItemKind
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

class TenantItemRepositoryTest {
    private val calls = mutableListOf<String>()
    private val tenants = ItemTenants()

    private fun repository(tenant: String) = object : ItemRepository {
        override suspend fun load(kind: ItemKind, id: String) = record("$tenant load $id")

        override suspend fun update(item: WorkItem, change: ItemChange, over: ItemChange?) =
            record("$tenant update ${item.id}")

        override suspend fun delete(kind: ItemKind, id: String) = record("$tenant delete $id")

        override suspend fun restore(id: String) = record("$tenant restore $id")

        override suspend fun deleteFollowing(item: WorkItem) = record("$tenant deleteFollowing ${item.id}")

        override suspend fun updateFollowing(item: WorkItem, change: ItemChange, over: ItemChange?) =
            record("$tenant updateFollowing ${item.id}")

        private fun record(call: String): RepositoryResult.Failure {
            calls += call
            return RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        }
    }

    @Test fun `each call goes to the tenant learned last`() = runTest {
        val items = TenantItemRepository(
            { repository(it.spaceId ?: "personal") },
            tenants,
            own = Tenant.Personal,
        )
        val item = WorkItem(ItemKind.TASK, "i", "1", "T", Schedule(null, null, null))
        val change = ItemChange.Title("x")
        suspend fun callAll() {
            items.load(ItemKind.TASK, "i")
            items.update(item, change)
            items.delete(ItemKind.TASK, "i")
            items.restore("i")
            items.deleteFollowing(item)
            items.updateFollowing(item, change)
        }
        val calledOf = { tenant: String ->
            listOf("load", "update", "delete", "restore", "deleteFollowing", "updateFollowing")
                .map { "$tenant $it i" }
        }

        callAll()
        tenants.learn(listOf("i"), Tenant.Space("a"))
        callAll()
        tenants.learn(listOf("i"), Tenant.Space("b"))
        callAll()

        assertEquals(calledOf("personal") + calledOf("a") + calledOf("b"), calls)
    }
}
