package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.PersonContact
import cz.alldots.app.domain.RepositoryResult
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private const val PEOPLE_ID = "33333333-3333-4333-8333-333333333333"
private const val DATABASES = """{"databases":[{"id":"$PEOPLE_ID","key":"people","name":"People"}]}"""

class HttpPeopleDirectoryTest {
    private val requests = mutableListOf<HttpRequestData>()
    private val bodies = mutableListOf<String>()
    private var answer: suspend MockRequestHandleScope.(HttpRequestData) -> HttpResponseData = { json("{}") }

    private fun directory(): HttpPeopleDirectory {
        val engine = MockEngine { request ->
            requests += request
            bodies += request.body.toByteArray().decodeToString()
            if (request.url.encodedPath == "/api/databases") json(DATABASES) else answer(request)
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
        val api = AuthenticatedApi(ApiClient(engine), storage) {}
        return HttpPeopleDirectory(ItemsApi(api), ItemWrites(api))
    }

    private fun MockRequestHandleScope.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))

    @Test fun `the search is the People query with the typed text and reads addresses and numbers`() = runTest {
        answer = {
            json(
                """{"items":[{"id":"p1","databaseId":"$PEOPLE_ID","properties":{"name":"Eva",""" +
                    """"emails":"eva@work.test\n eva@home.test, eva@old.test",""" +
                    """"phones":"+420 601 123 456\n\n602 000 111"}},""" +
                    """{"id":"p2","databaseId":"$PEOPLE_ID","properties":{"name":"Karel","emails":null}}]}""",
            )
        }
        val found = directory().search("eva")

        assertEquals(
            listOf(
                PersonContact(
                    "p1",
                    "Eva",
                    listOf("eva@work.test", "eva@home.test", "eva@old.test"),
                    listOf("+420 601 123 456", "602 000 111"),
                ),
                PersonContact("p2", "Karel", emptyList(), emptyList()),
            ),
            assertIs<RepositoryResult.Content<List<PersonContact>>>(found).value,
        )
        val query = requests.last()
        assertEquals(HttpMethod.Post, query.method)
        assertEquals("/api/databases/$PEOPLE_ID/query", query.url.encodedPath)
        assertEquals(
            Json.parseToJsonElement("""{"sort":[{"property":"name","direction":"asc"}],"q":"eva","limit":50}"""),
            Json.parseToJsonElement(bodies.last()),
        )
    }

    @Test fun `a new person is an item of People with the name and the address`() = runTest {
        answer = {
            json(
                """{"id":"p9","databaseId":"$PEOPLE_ID","properties":{"name":"new@x.test","emails":"new@x.test"}}""",
                HttpStatusCode.Created,
            )
        }
        val created = directory().create("new@x.test", "new@x.test")

        assertEquals(
            PersonContact("p9", "new@x.test", listOf("new@x.test"), emptyList()),
            assertIs<RepositoryResult.Content<PersonContact>>(created).value,
        )
        assertEquals("/api/databases/$PEOPLE_ID/items", requests.last().url.encodedPath)
        assertEquals(
            Json.parseToJsonElement("""{"properties":{"name":"new@x.test","emails":"new@x.test"}}"""),
            Json.parseToJsonElement(bodies.last()),
        )
    }

    @Test fun `a refused search is a failure`() = runTest {
        answer = { json("""{"error":"conflict"}""", HttpStatusCode.Conflict) }
        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(directory().search("eva")).kind)
    }
}
