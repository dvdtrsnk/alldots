package cz.alldots.app.data

import cz.alldots.app.core.AppBlockingLandingPage
import cz.alldots.app.core.AppBlockingSettings
import cz.alldots.app.core.AppBlockingStats
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CalendarDay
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
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private const val SERVER = "https://s.example"
private const val SCHEMA =
    """{"databases":[{"databaseId":"db-set","key":"appBlockingSettings"},""" +
        """{"databaseId":"db-pause","key":"appBlockingPauses"},{"databaseId":"db-x","key":null}]}"""
private const val SETTINGS_ITEM =
    """{"id":"set1","version":"4","properties":{"landingPage":"calendar","waitSeconds":30,""" +
        """"returnMinutes":10,"allowSkip":false}}"""

private fun pause(id: String, waited: Int, opened: Boolean, version: String = "1") =
    """{"id":"$id","version":"$version","properties":{"appName":"X","day":"2026-12-18",""" +
        """"waitedSeconds":$waited,"openedTarget":$opened}}"""

class HttpAppBlockingRepositoryTest {
    private val requests = mutableListOf<HttpRequestData>()
    private val bodies = mutableListOf<String>()

    private fun repository(
        handler: suspend MockRequestHandleScope.(HttpRequestData) -> HttpResponseData,
    ): HttpAppBlockingRepository {
        val storage = InMemorySessionStorage().apply { save(StoredSession(SERVER, "tok")) }
        val engine = MockEngine { request ->
            requests += request
            bodies += request.body.toByteArray().decodeToString()
            handler(request)
        }
        return HttpAppBlockingRepository(AuthenticatedApi(ApiClient(engine), storage) {})
    }

    private fun MockRequestHandleScope.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))

    private fun HttpRequestData.path() = url.encodedPath

    private fun cursorOf(body: String): String? =
        Json.parseToJsonElement(body).jsonObject["cursor"]?.jsonPrimitive?.content

    private fun sent(index: Int): JsonObject = Json.parseToJsonElement(bodies[index]).jsonObject

    private fun MockRequestHandleScope.reads(request: HttpRequestData): HttpResponseData = when (request.path()) {
        "/api/schema" -> json(SCHEMA)
        "/api/databases/db-set/query" -> json("""{"items":[$SETTINGS_ITEM],"nextCursor":null}""")
        else -> json("{}", HttpStatusCode.NotFound)
    }

    @Test
    fun theSettingsAreReadFromTheSeededItemFoundThroughTheSchema() = runTest {
        val repo = repository { reads(it) }

        val result = repo.settings()

        assertEquals(
            RepositoryResult.Content(AppBlockingSettings(AppBlockingLandingPage.CALENDAR, 30, 10, false)),
            result,
        )
        assertEquals(listOf("/api/schema", "/api/databases/db-set/query"), requests.map { it.path() })
        assertEquals("Bearer tok", requests.last().headers[HttpHeaders.Authorization])
    }

    @Test
    fun anItemWithoutPropertiesKeepsTheDefaultsAndAnUnknownPageOrWaitIsInvalidData() = runTest {
        val items = listOf(
            """{"id":"s","version":"1","properties":{}}""" to
                RepositoryResult.Content(AppBlockingSettings.DEFAULT),
            """{"id":"s","version":"1","properties":{"landingPage":"tasks"}}""" to
                RepositoryResult.Failure(FailureKind.INVALID_DATA),
            """{"id":"s","version":"1","properties":{"waitSeconds":4}}""" to
                RepositoryResult.Failure(FailureKind.INVALID_DATA),
            """{"id":"s","version":"1","properties":{"waitSeconds":301}}""" to
                RepositoryResult.Failure(FailureKind.INVALID_DATA),
            """{"id":"s","version":"1","properties":{"returnMinutes":-1}}""" to
                RepositoryResult.Failure(FailureKind.INVALID_DATA),
            """{"id":"s","version":"1","properties":{"returnMinutes":721}}""" to
                RepositoryResult.Failure(FailureKind.INVALID_DATA),
            """{"id":"s","version":"1","properties":{"allowSkip":false}}""" to
                RepositoryResult.Content(AppBlockingSettings.DEFAULT.copy(allowSkip = false)),
            """{"id":"s","version":"1","properties":{"allowSkip":"yes"}}""" to
                RepositoryResult.Failure(FailureKind.INVALID_DATA),
        )
        for ((item, expected) in items) {
            val repo = repository {
                if (it.path() == "/api/schema") json(SCHEMA) else json("""{"items":[$item]}""")
            }
            assertEquals(expected, repo.settings(), item)
        }
    }

    @Test
    fun withoutASeededItemOrDatabasesTheSettingsAreNotFound() = runTest {
        val noItem = repository { if (it.path() == "/api/schema") json(SCHEMA) else json("""{"items":[]}""") }
        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), noItem.settings())

        val onlySettings = """{"databases":[{"databaseId":"db-set","key":"appBlockingSettings"}]}"""
        val noDatabases = repository { json(onlySettings) }
        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), noDatabases.settings())
    }

    @Test
    fun savingPatchesTheSettingsItemAtTheVersionTheQueryGaveAndSendsBothValues() = runTest {
        val repo = repository { request ->
            if (request.method == HttpMethod.Patch) json("{}") else reads(request)
        }

        val result = repo.saveSettings(AppBlockingSettings(AppBlockingLandingPage.JOURNAL, 60, 15, false))

        assertIs<RepositoryResult.Content<*>>(result)
        val patch = requests.single { it.method == HttpMethod.Patch }
        assertEquals("/api/items/set1", patch.path())
        val body = sent(requests.indexOf(patch))
        assertEquals("4", body.getValue("ifVersion").jsonPrimitive.content)
        val properties = body.getValue("properties").jsonObject
        assertEquals("journal", properties.getValue("landingPage").jsonPrimitive.content)
        assertEquals("60", properties.getValue("waitSeconds").jsonPrimitive.content)
        assertEquals("15", properties.getValue("returnMinutes").jsonPrimitive.content)
        assertEquals("false", properties.getValue("allowSkip").jsonPrimitive.content)
    }

    @Test
    fun aRefusedSettingsWriteIsAFailureAndTheDatabaseIdsAreReadOncePerSession() = runTest {
        val repo = repository { request ->
            if (request.method == HttpMethod.Patch) json("{}", HttpStatusCode.Forbidden) else reads(request)
        }

        val first = repo.saveSettings(AppBlockingSettings.DEFAULT)
        repo.settings()

        assertIs<RepositoryResult.Failure>(first)
        assertEquals(1, requests.count { it.path() == "/api/schema" })
    }

    @Test
    fun startingAPauseCreatesARowThatIsResistedAndWaitedNothingAndAnswersItsId() = runTest {
        val repo = repository { request ->
            when (request.path()) {
                "/api/schema" -> json(SCHEMA)
                "/api/databases/db-pause/items" -> json("""{"id":"pause1","version":"1","properties":{}}""")
                else -> json("{}", HttpStatusCode.NotFound)
            }
        }

        val result = repo.startPause("Instagram", "com.burbn.instagram", CalendarDay(2026, 12, 18))

        assertEquals(RepositoryResult.Content("pause1"), result)
        val create = requests.single { it.method == HttpMethod.Post }
        assertEquals("/api/databases/db-pause/items", create.path())
        val properties = sent(requests.indexOf(create)).getValue("properties").jsonObject
        assertEquals("Instagram", properties.getValue("appName").jsonPrimitive.content)
        assertEquals("com.burbn.instagram", properties.getValue("appKey").jsonPrimitive.content)
        assertEquals("2026-12-18", properties.getValue("day").jsonPrimitive.content)
        assertEquals("0", properties.getValue("waitedSeconds").jsonPrimitive.content)
        assertEquals("false", properties.getValue("openedTarget").jsonPrimitive.content)
    }

    @Test
    fun endingAPauseReadsTheRowAndPatchesTheWaitAndWhetherTheAppWasOpened() = runTest {
        val repo = repository { request ->
            when {
                request.method == HttpMethod.Get -> json(pause("pause1", 0, false, version = "7"))
                else -> json("{}")
            }
        }

        val result = repo.endPause("pause1", 12, openedTarget = true)

        assertIs<RepositoryResult.Content<*>>(result)
        val patch = requests.single { it.method == HttpMethod.Patch }
        assertEquals("/api/items/pause1", patch.path())
        val body = sent(requests.indexOf(patch))
        assertEquals("7", body.getValue("ifVersion").jsonPrimitive.content)
        val properties = body.getValue("properties").jsonObject
        assertEquals("12", properties.getValue("waitedSeconds").jsonPrimitive.content)
        assertEquals("true", properties.getValue("openedTarget").jsonPrimitive.content)
    }

    @Test
    fun endingAPauseThatIsGoneOrRefusedIsAFailureAndWritesNothingWhenItCannotBeRead() = runTest {
        val gone = repository { json("{}", HttpStatusCode.NotFound) }
        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), gone.endPause("pause1", 5, false))
        assertEquals(0, requests.count { it.method == HttpMethod.Patch })
    }

    @Test
    fun theStatsCountEveryRowAndSumTheWaitOfTheResistedOnesAcrossPages() = runTest {
        val repo = repository { request ->
            when (request.path()) {
                "/api/schema" -> json(SCHEMA)
                "/api/databases/db-pause/query" -> {
                    when (cursorOf(bodies.last())) {
                        null -> json(
                            """{"items":[${pause("a", 15, false)},${pause("b", 9, true)}],"nextCursor":"c1"}""",
                        )
                        "c1" -> json("""{"items":[${pause("c", 20, false)}],"nextCursor":"c2"}""")
                        else -> json("""{"items":[${pause("d", 7, true)}],"nextCursor":null}""")
                    }
                }
                else -> json("{}", HttpStatusCode.NotFound)
            }
        }

        val result = repo.stats()

        assertEquals(RepositoryResult.Content(AppBlockingStats(pauses = 4, resisted = 2, resistedSeconds = 35)), result)
        val queries = requests.filter { it.path() == "/api/databases/db-pause/query" }
        assertEquals(3, queries.size)
        val cursors = queries.map { cursorOf(bodies[requests.indexOf(it)]) }
        assertEquals(listOf(null, "c1", "c2"), cursors)
    }

    @Test
    fun recentOpeningsAskTheServerForTheNewestOpenedPausesOfThatAppAndAnswerTheirStamps() = runTest {
        val repo = repository { request ->
            when (request.path()) {
                "/api/schema" -> json(SCHEMA)
                "/api/databases/db-pause/query" -> json(
                    """{"items":[{"id":"a","version":"1","properties":{"openedAt":"2026-12-18T11:59:00.000Z"}},""" +
                        """{"id":"b","version":"1","properties":{}},""" +
                        """{"id":"c","version":"1","properties":{"openedAt":"2026-12-18T10:00:00.000Z"}}],""" +
                        """"nextCursor":null}""",
                )
                else -> json("{}", HttpStatusCode.NotFound)
            }
        }

        val result = repo.recentOpenings("com.burbn.instagram")

        assertEquals(RepositoryResult.Content(listOf("2026-12-18T11:59:00.000Z", "2026-12-18T10:00:00.000Z")), result)
        val query = sent(requests.indexOfFirst { it.path() == "/api/databases/db-pause/query" })
        val conditions = query.getValue("filter").jsonObject.getValue("nodes").jsonArray.map { it.jsonObject }
        assertEquals(
            listOf(
                Triple("equals", "appKey", "com.burbn.instagram"),
                Triple("equals", "openedTarget", "true"),
            ),
            conditions.map {
                Triple(
                    it.getValue("type").jsonPrimitive.content,
                    it.getValue("property").jsonPrimitive.content,
                    it.getValue("value").jsonPrimitive.content,
                )
            },
        )
        assertEquals("and", query.getValue("filter").jsonObject.getValue("type").jsonPrimitive.content)
        val sort = query.getValue("sort").jsonArray.single().jsonObject
        assertEquals("openedAt", sort.getValue("property").jsonPrimitive.content)
        assertEquals("desc", sort.getValue("direction").jsonPrimitive.content)
        assertEquals("5", query.getValue("limit").jsonPrimitive.content)
    }

    @Test
    fun recentOpeningsOfAFailingServerOrAnUnknownDatabaseAreAFailure() = runTest {
        val failing = repository {
            if (it.path() == "/api/schema") json(SCHEMA) else json("{}", HttpStatusCode.InternalServerError)
        }
        assertIs<RepositoryResult.Failure>(failing.recentOpenings("k"))

        val noDatabases = repository { json("""{"databases":[]}""") }
        assertEquals(RepositoryResult.Failure(FailureKind.NOT_FOUND), noDatabases.recentOpenings("k"))
    }

    @Test
    fun noPausesAddUpToZeroAndAPageThatFailsFailsTheStats() = runTest {
        val empty = repository { if (it.path() == "/api/schema") json(SCHEMA) else json("""{"items":[]}""") }
        assertEquals(RepositoryResult.Content(AppBlockingStats(0, 0, 0)), empty.stats())

        val failing = repository {
            if (it.path() == "/api/schema") json(SCHEMA) else json("{}", HttpStatusCode.InternalServerError)
        }
        assertIs<RepositoryResult.Failure>(failing.stats())
    }

    @Test
    fun aRowThatIsNotAPauseFailsTheStatsAsInvalidData() = runTest {
        val repo = repository {
            if (it.path() == "/api/schema") {
                json(SCHEMA)
            } else {
                json("""{"items":[{"id":"x","version":"1","properties":{"waitedSeconds":"soon"}}]}""")
            }
        }
        assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), repo.stats())
    }

    @Test
    fun aDatabaseOfMorePagesThanTheLimitFailsTheStatsAsInvalidDataInsteadOfReadingOnWithoutEnd() = runTest {
        val repo = repository {
            if (it.path() == "/api/schema") {
                json(SCHEMA)
            } else {
                json("""{"items":[${pause("a", 15, false)}],"nextCursor":"more"}""")
            }
        }

        assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), repo.stats())
        assertEquals(50, requests.count { it.path() == "/api/databases/db-pause/query" })
    }
}
