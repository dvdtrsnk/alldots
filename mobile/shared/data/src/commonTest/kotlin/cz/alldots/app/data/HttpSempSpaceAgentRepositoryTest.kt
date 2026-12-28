package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.SempDatabaseAccess
import cz.alldots.app.core.SempServerSync
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempDatabaseGrant
import cz.alldots.app.domain.SempMcpServer
import cz.alldots.app.domain.SempServerConnect
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals

private const val SPACE_API = "/api/spaces/$SPACE_A/api"
private const val OWNER_REQUIRED = """{"error":{"code":"space_owner_required","message":"No"}}"""
private const val SERVERS = """[
    {"id":"s1","name":"GitHub","active":true,"transport":"http","url":"https://mcp.example","syncStatus":"ok"},
    {"id":"s2","name":"Local","active":false,"transport":null,"url":null,"syncStatus":"never"},
    {"id":"s3","name":"Broken","active":true,"transport":"sse","url":"https://b.example","syncStatus":"error"}]"""
private const val OWNED_SPACE =
    """{"spaces":[{"id":"$SPACE_A","role":"owner","timezone":"UTC","name":"S","locale":"en",""" +
        """"project":{"id":"p-$SPACE_A","name":"S"}}]}"""

private fun repositoryOf(recorder: Recorder) = HttpSempSpaceAgentRepository(recorder.api.inSpace(SPACE_A), SPACE_A)

@OptIn(ExperimentalCoroutinesApi::class)
class HttpSempSpaceAgentRepositoryTest {
    private fun Recorder.sent() = requests.map { "${it.method.value} ${it.url.encodedPath}" }

    @Test fun `the databases of the space name what the agent may do with each`() = runTest {
        val rows = listOf("none", "read", "write").joinToString(",") {
            """{"databaseId":"d-$it","key":"k","name":"N $it","sensitive":false,"system":false,"access":"$it"}"""
        }
        val recorder = Recorder { json("""{"rows":[$rows]}""") }

        val answer = repositoryOf(recorder).databases("p1")

        assertEquals(listOf("GET $SPACE_API/projects/p1/database-grants"), recorder.sent())
        assertEquals(
            RepositoryResult.Content(
                listOf(
                    SempDatabaseGrant("d-none", "N none", SempDatabaseAccess.NONE),
                    SempDatabaseGrant("d-read", "N read", SempDatabaseAccess.READ),
                    SempDatabaseGrant("d-write", "N write", SempDatabaseAccess.WRITE),
                ),
            ),
            answer,
        )
    }

    @Test fun `the access to a database is patched with its name`() = runTest {
        val names = mapOf(
            SempDatabaseAccess.NONE to "none",
            SempDatabaseAccess.READ to "read",
            SempDatabaseAccess.WRITE to "write",
        )
        for ((access, name) in names) {
            val recorder = Recorder { json("{}") }

            assertEquals(RepositoryResult.Content(Unit), repositoryOf(recorder).setDatabaseAccess("p1", "d1", access))

            assertEquals(listOf("PATCH $SPACE_API/projects/p1/database-grants"), recorder.sent())
            val body = Json.parseToJsonElement("""{"databaseId":"d1","access":"$name"}""").jsonObject
            assertEquals(body, recorder.bodyJson())
        }
    }

    @Test fun `the servers of the space and the person's own are read from their own tenants`() = runTest {
        val recorder = Recorder { json(SERVERS) }
        val repository = repositoryOf(recorder)
        val expected = listOf(
            SempMcpServer("s1", "GitHub", active = true, "https://mcp.example", SempServerSync.OK),
            SempMcpServer("s2", "Local", active = false, null, SempServerSync.NEVER),
            SempMcpServer("s3", "Broken", active = true, "https://b.example", SempServerSync.ERROR),
        )

        assertEquals(RepositoryResult.Content(expected), repository.servers())
        assertEquals(RepositoryResult.Content(expected), repository.ownServers())

        assertEquals(listOf("GET $SPACE_API/mcp-servers", "GET /api/mcp-servers"), recorder.sent())
    }

    @Test fun `an access or a sync state the app does not know makes the whole list invalid`() = runTest {
        val invalid = RepositoryResult.Failure(FailureKind.INVALID_DATA)
        val rows = listOf("read", "admin").joinToString(",") {
            """{"databaseId":"d-$it","key":"k","name":"N $it","sensitive":false,"system":false,"access":"$it"}"""
        }
        val grants = Recorder { json("""{"rows":[$rows]}""") }
        assertEquals(invalid, repositoryOf(grants).databases("p1"))

        val servers = Recorder { json(SERVERS.replace("never", "pending")) }
        assertEquals(invalid, repositoryOf(servers).servers())
    }

    @Test fun `connecting copies the person's own server into the space`() = runTest {
        val recorder =
            Recorder { json("""{"spaceId":"$SPACE_A","mcpServerItemId":"c1"}""", HttpStatusCode.Created) }

        assertEquals(RepositoryResult.Content(SempServerConnect.CONNECTED), repositoryOf(recorder).connect("s1"))

        assertEquals(listOf("POST /api/mcp-servers/s1/copy-to-space"), recorder.sent())
        assertEquals(Json.parseToJsonElement("""{"spaceId":"$SPACE_A"}""").jsonObject, recorder.bodyJson())
    }

    @Test fun `a server that cannot be copied is told apart from any other conflict`() = runTest {
        val cases = listOf(
            "mcp_server_not_copyable" to RepositoryResult.Content(SempServerConnect.NOT_COPYABLE),
            "conflict" to RepositoryResult.Failure(FailureKind.REJECTED),
        )
        for ((code, expected) in cases) {
            val recorder = Recorder { json("""{"error":{"code":"$code"}}""", HttpStatusCode.Conflict) }

            assertEquals(expected, repositoryOf(recorder).connect("s1"), code)
        }
    }

    @Test fun `a copy refused because it is the owner's ends the person's ownership of the space`() = runTest {
        val recorder = Recorder { request ->
            if (request.url.encodedPath == "/api/spaces") {
                json(OWNED_SPACE)
            } else {
                json(OWNER_REQUIRED, HttpStatusCode.Forbidden)
            }
        }
        val access = recorder.api.spaceAccess(SPACE_A)
        access.refresh()
        assertEquals(true, access.owner.value)

        val answer = repositoryOf(recorder).connect("s1")

        assertEquals(RepositoryResult.Failure(FailureKind.UNAUTHORIZED), answer)
        assertEquals(false, access.owner.value)
        assertEquals(1, access.ownerRefusals.value)
    }

    @Test fun `a server of the space is synced and disconnected in the space`() = runTest {
        val recorder = Recorder { json("""{"toolCount":2,"syncStatus":"ok"}""") }
        val repository = repositoryOf(recorder)

        assertEquals(RepositoryResult.Content(Unit), repository.sync("c1"))
        assertEquals(RepositoryResult.Content(Unit), repository.disconnect("c1"))

        assertEquals(listOf("POST $SPACE_API/mcp-servers/c1/sync", "DELETE $SPACE_API/items/c1"), recorder.sent())
    }

    @Test fun `a server that cannot be reached fails its sync`() = runTest {
        val recorder = Recorder { json("""{"error":"unreachable","reason":"timeout"}""", HttpStatusCode.BadGateway) }

        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), repositoryOf(recorder).sync("c1"))
    }

    @Test fun `a disconnect is answered by the server and never by the queue of the device`() = runTest {
        for ((status, expected) in listOf(
            HttpStatusCode.OK to RepositoryResult.Content(Unit),
            HttpStatusCode.Forbidden to RepositoryResult.Failure(FailureKind.UNAUTHORIZED),
        )) {
            val engine = MockEngine {
                respond(OWNER_REQUIRED, status, headersOf(HttpHeaders.ContentType, "application/json"))
            }
            val storage = InMemorySessionStorage().apply { save(StoredSession("https://s.example", "tok")) }
            val layer = OfflineLayer(
                OfflineStore(newTestDirectory(), StandardTestDispatcher(testScheduler)),
                backgroundScope,
            )
            val api = AuthenticatedApi(ApiClient(engine), storage, offline = layer) {}

            val answer = HttpSempSpaceAgentRepository(api.inSpace(SPACE_A), SPACE_A).disconnect("c1")

            assertEquals(expected, answer, "$status")
            assertEquals(1, engine.requestHistory.size, "$status")
        }
    }
}
