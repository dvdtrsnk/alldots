package cz.alldots.app.data

import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.ListSempApprovals
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempApprovalTenants
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceProject
import io.ktor.client.engine.mock.toByteArray
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private const val NO_ROWS = """{"rows":[],"nextCursor":null}"""

class BatchedSempApprovalReadsTest {
    private val batches = mutableListOf<Int>()
    private val recorder = Recorder { request ->
        if (request.url.encodedPath != "/api/batch-read") return@Recorder json(NO_ROWS)
        val entries = Json.parseToJsonElement(request.body.toByteArray().decodeToString())
            .jsonObject.getValue("entries").jsonArray.size
        batches += entries
        val answer = """{"status":200,"etag":null,"body":$NO_ROWS}"""
        json("""{"entries":[${List(entries) { answer }.joinToString(",")}]}""")
    }

    private suspend fun list(owned: Int) {
        val tenants = SempApprovalTenants(
            HttpSempApprovalRepository(recorder.api),
            {
                RepositoryResult.Content(
                    (1..owned).map { Space("s$it", SpaceRole.OWNER, "UTC", "en", SpaceProject("p-s$it", "S$it")) },
                )
            },
            {},
            { HttpSempApprovalRepository(recorder.api.inSpace(it)) },
            BatchedSempApprovalReads(recorder.api),
        )
        assertIs<RepositoryResult.Content<*>>(ListSempApprovals(tenants)(true, null))
    }

    private fun paths() = recorder.requests.map { it.url.encodedPath }

    @Test fun `fifty owned projects are read in one batch`() = runTest {
        list(owned = 50)

        assertEquals(listOf("/api/batch-read"), paths())
        assertEquals(listOf(51), batches)
    }

    @Test fun `without a shared project the request is the one of today`() = runTest {
        list(owned = 0)

        assertEquals(listOf("/api/approval-requests"), paths())
    }
}
