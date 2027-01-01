package cz.alldots.app.data

import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

class TenantReadsTest {
    private var listed = listOf(SPACE_A, SPACE_B)

    /** Holds the answer of the space A until the space B was asked, so the answers arrive out of order. */
    private val asked = CompletableDeferred<Unit>()
    private var held: suspend (String) -> Unit = {}
    private val recorder = Recorder { request ->
        val path = request.url.encodedPath
        held(path)
        when {
            path == "/api/spaces" -> json(
                """{"spaces":[${listed.joinToString(",") {
                    """{"id":"$it","role":"editor","timezone":"UTC","name":"S","locale":"en",""" +
                        """"project":{"id":"p-$it","name":"S"}}"""
                }}]}""",
            )
            path.endsWith("/api/databases") -> json("""{"databases":[{"id":"db-${path.length}","key":"projects"}]}""")
            path.endsWith("/fails") -> json("{}", HttpStatusCode.InternalServerError)
            else -> json(path)
        }
    }
    private val inSpaces = mutableMapOf<String, AuthenticatedApi>()
    private val reads = TenantReads { tenant ->
        when (tenant) {
            Tenant.Personal -> recorder.api
            is Tenant.Space -> inSpaces.getOrPut(tenant.id) { recorder.api.inSpace(tenant.id) }
        }
    }

    private val tenants = listOf(Tenant.Space(SPACE_A), Tenant.Personal, Tenant.Space(SPACE_B))

    @Test fun `the answers come in the order of the requests each from its tenant and one failure leaves the others`() =
        runTest {
            held = { path ->
                if (path == "/api/spaces/$SPACE_A/api/items/a") asked.await()
                if (path == "/api/spaces/$SPACE_B/api/items/c") asked.complete(Unit)
            }
            val requests = listOf(
                TenantRequest(tenants[0], HttpMethod.Get, "/api/items/a"),
                TenantRequest(tenants[1], HttpMethod.Get, "/api/items/fails"),
                TenantRequest(tenants[2], HttpMethod.Get, "/api/items/c"),
            )

            val answers = reads.send(requests)

            assertEquals("/api/spaces/$SPACE_A/api/items/a", assertIs<ApiResponse.Success>(answers[0]).body)
            assertEquals(500, assertIs<ApiResponse.Failure>(answers[1]).status)
            assertEquals("/api/spaces/$SPACE_B/api/items/c", assertIs<ApiResponse.Success>(answers[2]).body)
        }

    @Test fun `the database id is read once per tenant and again after the space was lost and joined`() = runTest {
        recorder.api.spaces.refresh()
        fun reading() = recorder.requests.count { it.url.encodedPath.endsWith("/api/databases") }

        repeat(2) { tenants.forEach { assertIs<RepositoryResult.Content<String>>(reads.databaseId(it, "projects")) } }
        assertEquals(3, reading())

        listed = listOf(SPACE_B)
        recorder.api.spaces.refresh(unlisted = SPACE_A)
        listed = listOf(SPACE_A, SPACE_B)
        recorder.api.spaces.refresh()
        tenants.forEach { reads.databaseId(it, "projects") }

        assertEquals(4, reading())
    }

    @Test fun `the answer of a space that was lost while its request was out is a failure`() = runTest {
        recorder.api.spaces.refresh()
        held = { path ->
            if (path.endsWith("/api/items/a")) {
                listed = listOf(SPACE_B)
                recorder.api.spaces.refresh(unlisted = SPACE_A)
            }
        }

        val answer = reads.send(listOf(TenantRequest(tenants[0], HttpMethod.Get, "/api/items/a"))).single()

        assertIs<ApiResponse.Failure>(answer)
    }
}
