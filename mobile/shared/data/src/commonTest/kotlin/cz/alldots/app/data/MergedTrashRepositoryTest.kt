package cz.alldots.app.data

import cz.alldots.app.core.AccountRestoreStatus
import cz.alldots.app.domain.AccountRestoreResult
import cz.alldots.app.domain.AccountTrashDatabase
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
    private val databases = mutableMapOf<String?, List<Pair<String, String>>>()
    private val withoutSchema = mutableSetOf<String?>()

    /** The tenants are asked at once. */
    private val restoredLock = Mutex()

    private val server = PersonScreensServer { space, path, request ->
        statuses[space]?.let { failed(it) } ?: when (path) {
            "/api/schema" -> if (space in withoutSchema) {
                failed()
            } else {
                json("""{"tenant":{},"databases":[]}""")
            }
            "/api/trash/databases" -> json(
                """{"databases":[${databases[space].orEmpty().joinToString(",") {
                    """{"id":"${it.first}","name":"${it.first}","liveItemCount":1,"archivedAt":"${it.second}"}"""
                }}]}"""
            )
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
                    .jsonObject.values.flatMap { list -> list.jsonArray.map { it.jsonPrimitive.content } }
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

    @Test fun `two screens page the trash in turns without repeating a row`() = runTest {
        threeTenants()
        val first = page()
        val second = page()

        val firstNext = page(first.nextCursor)
        val secondNext = page(second.nextCursor)

        assertEquals(firstNext.items.map { it.id }, secondNext.items.map { it.id })
        assertEquals(emptySet(), firstNext.items.map { it.id }.toSet().intersect(first.items.map { it.id }.toSet()))
    }

    @Test fun `one screen paging far does not end the listing of another`() = runTest {
        threeTenants()
        trash[null] = deleted("p", 500, offset = 0)
        val kept = page()

        var cursor = page().nextCursor
        while (cursor != null) cursor = page(cursor).nextCursor

        val next = page(kept.nextCursor)
        assertEquals(emptySet(), next.items.map { it.id }.toSet().intersect(kept.items.map { it.id }.toSet()))
    }

    @Test fun `a cursor that cannot be read is an error and never the first page`() = runTest {
        threeTenants()

        for (cursor in listOf("merged-99", "merged-{}", "50")) {
            assertIs<RepositoryResult.Failure>(repository.items(cursor), cursor)
        }
    }

    @Test fun `a next page needs nothing but its cursor`() = runTest {
        threeTenants()
        val first = page()
        val other = MergedTrashRepository(
            HttpAccountTrashRepository(server.recorder.api, HttpCollectionReads(server.recorder.api)),
            server.shared,
        )

        val next = assertIs<RepositoryResult.Content<AccountTrashPage>>(other.items(first.nextCursor)).value

        assertEquals(page(first.nextCursor), next)
    }

    private enum class Answer { OK, REFUSED, FAILED }

    /** `null` is a failed restore; otherwise the status of the personal id and of the shared one. */
    private val outcomes = listOf(
        Triple(Answer.OK, Answer.OK, AccountRestoreStatus.RESTORED to AccountRestoreStatus.RESTORED),
        Triple(Answer.OK, Answer.REFUSED, AccountRestoreStatus.RESTORED to AccountRestoreStatus.NOT_FOUND),
        Triple(Answer.OK, Answer.FAILED, AccountRestoreStatus.RESTORED to AccountRestoreStatus.FAILED),
        Triple(Answer.REFUSED, Answer.OK, AccountRestoreStatus.FAILED to AccountRestoreStatus.RESTORED),
        Triple(Answer.REFUSED, Answer.REFUSED, AccountRestoreStatus.FAILED to AccountRestoreStatus.NOT_FOUND),
        Triple(Answer.REFUSED, Answer.FAILED, null),
        Triple(Answer.FAILED, Answer.OK, AccountRestoreStatus.FAILED to AccountRestoreStatus.RESTORED),
        Triple(Answer.FAILED, Answer.REFUSED, AccountRestoreStatus.FAILED to AccountRestoreStatus.NOT_FOUND),
        Triple(Answer.FAILED, Answer.FAILED, null),
    )

    @Test fun `a restore tells what each tenant answered and never calls a failed request not found`() = runTest {
        threeTenants()
        page()
        val codes =
            mapOf(Answer.REFUSED to HttpStatusCode.Forbidden, Answer.FAILED to HttpStatusCode.InternalServerError)
        for ((own, theirs, expected) in outcomes) {
            statuses.clear()
            codes[own]?.let { statuses[null] = it }
            codes[theirs]?.let { statuses[SPACE_A] = it }

            val result = repository.restore(listOf("p1", "a1"), emptyList())

            val case = "personal $own, shared $theirs"
            if (expected == null) {
                assertIs<RepositoryResult.Failure>(result, case)
            } else {
                val results = assertIs<RepositoryResult.Content<List<AccountRestoreResult>>>(result, case).value
                val byId = results.associateBy { it.id }
                assertEquals(expected, byId.getValue("p1").status to byId.getValue("a1").status, case)
                for (one in results) assertEquals(one.status == AccountRestoreStatus.FAILED, one.failure != null, case)
            }
        }
    }

    @Test fun `a restore in a shared project alone fails when its request does and counts a refusal`() = runTest {
        threeTenants()
        page()
        statuses[SPACE_A] = HttpStatusCode.InternalServerError

        assertIs<RepositoryResult.Failure>(repository.restore(listOf("a1"), emptyList()))

        statuses[SPACE_A] = HttpStatusCode.Forbidden
        val refused = repository.restore(listOf("a1"), emptyList())

        assertEquals(
            listOf(AccountRestoreResult("a1", AccountRestoreStatus.NOT_FOUND)),
            assertIs<RepositoryResult.Content<List<AccountRestoreResult>>>(refused).value,
        )
    }

    @Test fun `deleted databases of every tenant are listed newest first and restored where they are`() = runTest {
        threeTenants()
        databases[null] = listOf("own" to "2026-12-01")
        databases[SPACE_A] = listOf("cottage" to "2026-12-03")
        statuses[SPACE_B] = HttpStatusCode.NotFound

        val read = assertIs<RepositoryResult.Content<List<AccountTrashDatabase>>>(repository.databases()).value
        repository.restore(emptyList(), listOf("cottage"))

        assertEquals(listOf("cottage", "own"), read.map { it.id })
        assertEquals("Chata", read.first().projectName)
        assertEquals(emptyList(), repository.unavailableProjects)
        assertEquals(mapOf<String?, List<String>>(SPACE_A to listOf("cottage")), restored)

        statuses[SPACE_B] = HttpStatusCode.InternalServerError
        repository.databases()
        assertEquals(listOf("Loď"), repository.unavailableProjects)

        statuses[null] = HttpStatusCode.InternalServerError
        assertIs<RepositoryResult.Failure>(repository.databases())
    }

    @Test fun `what one screen could not read stays told whatever another screen reads`() = runTest {
        threeTenants()
        statuses[SPACE_A] = HttpStatusCode.InternalServerError
        repository.databases()
        val other = repository.forScreen()
        statuses.clear()

        other.databases()

        assertEquals(listOf("Chata"), repository.unavailableProjects)
        assertEquals(emptyList(), other.unavailableProjects)
    }

    @Test fun `a shared tenant whose schema cannot be read is named and lists nothing`() = runTest {
        threeTenants()
        withoutSchema += SPACE_A

        val read = page()

        assertEquals(listOf("Chata"), read.unavailableProjects)
        assertEquals(72, read.totalCount)
        assertEquals(emptyList(), read.items.filter { it.tenant == Tenant.Space(SPACE_A) })
    }

    @Test fun `an id two tenants hold is counted and listed once as the shared one has it`() = runTest {
        server.projects = mapOf(SPACE_A to "Chata")
        trash[null] = listOf("same" to "2026-12-02", "p1" to "2026-12-01")
        trash[SPACE_A] = listOf("same" to "2026-12-02")

        val read = page()

        assertEquals(2, read.totalCount)
        val expected = listOf("same" to Tenant.Space(SPACE_A), "p1" to Tenant.Personal)
        assertEquals(expected, read.items.map { it.id to it.tenant })
    }

    @Test fun `items deleted at the same time are neither lost nor repeated across pages`() = runTest {
        server.projects = mapOf(SPACE_A to "Chata", SPACE_B to "Loď")
        val ids = (100 until 250).map { "i$it" }
        listOf(null, SPACE_A, SPACE_B).forEachIndexed { index, space ->
            trash[space] = ids.filterIndexed { at, _ -> at % 3 == index }.map { it to "2026-12-01" }
        }
        val seen = mutableListOf<String>()
        var cursor: String? = null

        do {
            val read = page(cursor)
            seen += read.items.map { it.id }
            cursor = read.nextCursor
        } while (cursor != null)

        assertEquals(ids, seen)
    }

    @Test fun `without a shared project the pages are the personal requests with the server cursor`() = runTest {
        trash[null] = deleted("p", 70, offset = 0)

        val first = page()
        val second = page(first.nextCursor)

        assertEquals("50", first.nextCursor)
        assertEquals(20, second.items.size)
        assertEquals(emptyList(), server.paths().filter { it.startsWith("/api/spaces/") })
    }

    @Test fun `a shared project without a trash is not named`() = runTest {
        threeTenants()
        statuses[SPACE_A] = HttpStatusCode.NotFound

        assertEquals(emptyList(), page().unavailableProjects)
    }

    @Test fun `a shared project that failed on the first page is still named on the next`() = runTest {
        threeTenants()
        statuses[SPACE_A] = HttpStatusCode.InternalServerError
        val first = page()
        statuses.clear()

        assertEquals(listOf("Chata"), page(first.nextCursor).unavailableProjects)
    }

    @Test fun `on a later page a failed shared tenant is named and a failed personal one fails`() = runTest {
        threeTenants()
        val first = page()
        statuses[SPACE_A] = HttpStatusCode.InternalServerError

        assertEquals(listOf("Chata"), page(first.nextCursor).unavailableProjects)

        statuses[null] = HttpStatusCode.InternalServerError
        assertIs<RepositoryResult.Failure>(repository.items(first.nextCursor))
    }

    @Test fun `a project that stopped being shared between pages is not asked`() = runTest {
        threeTenants()
        val first = page()
        server.projects = mapOf(SPACE_B to "Loď")
        val before = server.paths().size

        val next = page(first.nextCursor)

        assertEquals(emptyList(), server.paths().drop(before).filter { it.startsWith("/api/spaces/$SPACE_A/") })
        assertEquals(emptyList(), next.items.filter { it.tenant == Tenant.Space(SPACE_A) })
    }
}
