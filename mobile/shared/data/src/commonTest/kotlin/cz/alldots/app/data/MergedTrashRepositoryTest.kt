package cz.alldots.app.data

import cz.alldots.app.core.AccountRestoreStatus
import cz.alldots.app.domain.AccountRestoreResult
import cz.alldots.app.domain.AccountTrashItem
import cz.alldots.app.domain.AccountTrashPage
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

/** The items `$prefix1`.. deleted at descending seconds, [offset] apart from those of another tenant. */
private fun deleted(prefix: String, count: Int, offset: Int): List<Pair<String, String>> = (1..count).map {
    val second = 100_000 - (it * 10 + offset)
    "$prefix$it" to "2026-12-01T${second.toString().padStart(6, '0')}"
}

private fun row(item: Pair<String, String>) =
    """{"item":{"id":"${item.first}"},"deletedAt":"${item.second}","daysLeft":20}"""

class MergedTrashRepositoryTest {
    private val trash = mutableMapOf<String?, List<Pair<String, String>>>()
    private val statuses = mutableMapOf<String?, HttpStatusCode>()
    private val restored = mutableMapOf<String?, List<String>>()

    /** The tenants are asked at once. */
    private val restoredLock = Mutex()

    private val server = PersonScreensServer { space, path, request ->
        statuses[space]?.let { failed(it) } ?: when (path) {
            "/api/schema" -> json("""{"tenant":{},"databases":[]}""")
            "/api/trash/items" -> {
                val limit = request.url.parameters["limit"]?.toInt() ?: 50
                val from = request.url.parameters["cursor"]?.toInt() ?: 0
                val all = trash[space].orEmpty()
                val next = (from + limit).takeIf { it < all.size }
                json(
                    """{"items":[${all.drop(from).take(limit).joinToString(",") { row(it) }}],""" +
                        """"totalCount":${all.size},"nextCursor":${next?.let { "\"$it\"" }}}""",
                )
            }
            "/api/trash/restore" -> {
                val ids = Json.parseToJsonElement(request.body.toByteArray().decodeToString())
                    .jsonObject.getValue("itemIds").jsonArray.map { it.jsonPrimitive.content }
                restoredLock.withLock { restored[space] = ids }
                json("""{"results":[${ids.joinToString(",") { """{"id":"$it","status":"restored"}""" }}]}""")
            }
            else -> failed(HttpStatusCode.NotFound)
        }
    }

    private val repository = MergedTrashRepository(
        HttpAccountTrashRepository(server.recorder.api, HttpCollectionReads(server.recorder.api)),
        server.shared,
    )

    private suspend fun page(cursor: String? = null): AccountTrashPage =
        assertIs<RepositoryResult.Content<AccountTrashPage>>(repository.items(cursor)).value

    private fun threeTenants() {
        server.projects = mapOf(SPACE_A to "Chata", SPACE_B to "Loď")
        trash[null] = deleted("p", 70, offset = 0)
        trash[SPACE_A] = deleted("a", 60, offset = 3)
        trash[SPACE_B] = deleted("b", 2, offset = 5)
    }

    @Test fun `three tenants are one order over several pages each item once`() = runTest {
        threeTenants()
        val seen = mutableListOf<AccountTrashItem>()
        var cursor: String? = null

        do {
            val read = page(cursor)
            assertEquals(132, read.totalCount)
            seen += read.items
            cursor = read.nextCursor
        } while (cursor != null)

        assertEquals(132, seen.map { it.id }.toSet().size)
        assertEquals(132, seen.size)
        assertEquals(seen.sortedByDescending { it.deletedAt }.map { it.id }, seen.map { it.id })
        assertEquals("Chata", seen.first { it.id == "a1" }.projectName)
    }

    @Test fun `a restore goes to the tenant of each id and a refusing tenant restores none`() = runTest {
        threeTenants()
        page()
        statuses[SPACE_B] = HttpStatusCode.Forbidden

        val result = repository.restore(listOf("p1", "a1", "b1"), emptyList())

        assertEquals(
            setOf(
                AccountRestoreResult("p1", AccountRestoreStatus.RESTORED),
                AccountRestoreResult("a1", AccountRestoreStatus.RESTORED),
                AccountRestoreResult("b1", AccountRestoreStatus.NOT_FOUND),
            ),
            assertIs<RepositoryResult.Content<List<AccountRestoreResult>>>(result).value.toSet(),
        )
        assertEquals(mapOf<String?, List<String>>(null to listOf("p1"), SPACE_A to listOf("a1")), restored)
    }

    @Test fun `a failed shared tenant is named and a failed personal one fails`() = runTest {
        threeTenants()
        statuses[SPACE_A] = HttpStatusCode.InternalServerError

        val read = page()

        assertEquals(listOf("Chata"), read.unavailableProjects)
        assertEquals(72, read.totalCount)

        statuses[null] = HttpStatusCode.InternalServerError
        assertIs<RepositoryResult.Failure>(repository.items(null))
    }

    @Test fun `the number of deleted things of the shared tenants leaves out a failed one`() = runTest {
        threeTenants()
        assertEquals(62, repository.sharedCount())
        statuses[SPACE_A] = HttpStatusCode.InternalServerError

        assertEquals(2, repository.sharedCount())
        assertEquals(Tenant.Personal, server.shared.tenants.of("b1"))
    }
}
