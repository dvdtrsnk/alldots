package cz.alldots.app.data

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.AppModule
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals

private const val MODULES = """{"modules":[{"key":"books","enabled":true},{"key":"movies","enabled":false},
    {"key":"recipes","enabled":true},{"key":"finance","enabled":true}]}"""

private val STORED = listOf(
    AppModule(AppModuleKey.BOOKS, enabled = true),
    AppModule(AppModuleKey.MOVIES, enabled = false),
    AppModule(AppModuleKey.RECIPES, enabled = true),
    AppModule(AppModuleKey.FINANCE, enabled = true),
)

class HttpAppModulesRepositoryTest {
    private fun recorder(status: HttpStatusCode = HttpStatusCode.OK, body: String = MODULES) =
        Recorder { json(body, status) }

    private suspend fun load(body: String) = HttpAppModulesRepository(recorder(body = body).api).load()

    @Test
    fun theAppModulesAreReadInTheOrderTheServerAnswered() = runTest {
        val recorder = recorder()

        val loaded = HttpAppModulesRepository(recorder.api).load()

        assertEquals(HttpMethod.Get, recorder.requests.single().method)
        assertEquals("/api/app-modules", recorder.requests.single().url.encodedPath)
        assertEquals(RepositoryResult.Content(STORED), loaded)
    }

    @Test
    fun anEntryOfAnUnknownKeyIsDroppedAndTheOthersAreKept() = runTest {
        val loaded = load(
            """{"modules":[{"key":"books","enabled":true},{"key":"unknownYet","enabled":true,"since":"2027"},
                {"key":"Books","enabled":false},{"key":"recipes","enabled":false}]}""",
        )

        assertEquals(
            RepositoryResult.Content(
                listOf(AppModule(AppModuleKey.BOOKS, true), AppModule(AppModuleKey.RECIPES, false)),
            ),
            loaded,
        )
    }

    @Test
    fun aServerThatKnowsNoAppModuleOfThisAppAnswersAnEmptyList() = runTest {
        assertEquals(
            RepositoryResult.Content(emptyList()),
            load("""{"modules":[{"key":"unknownYet","enabled":true}]}"""),
        )
        assertEquals(RepositoryResult.Content(emptyList()), load("""{"modules":[]}"""))
    }

    @Test
    fun aMalformedBodyIsInvalidData() = runTest {
        listOf(
            "not json",
            "[]",
            "{}",
            """{"modules":{"books":true}}""",
            """{"modules":[{"key":"books"}]}""",
            """{"modules":[{"key":"books","enabled":"yes"}]}""",
            """{"modules":[{"key":"books","enabled":null}]}""",
            """{"modules":[{"key":7,"enabled":true}]}""",
            """{"modules":[{"enabled":true}]}""",
            """{"modules":["books"]}""",
            """{"modules":[{"key":"unknownYet","enabled":"yes"}]}""",
        ).forEach { body ->
            assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), load(body), body)
        }
    }

    @Test
    fun eachAppModuleIsPatchedUnderItsCanonicalKeyAndTheAnswerIsTheStateAfterTheWrite() = runTest {
        for ((key, name) in mapOf(
            AppModuleKey.BOOKS to "books",
            AppModuleKey.MOVIES to "movies",
            AppModuleKey.RECIPES to "recipes",
            AppModuleKey.TRANSCRIPTS to "transcripts",
            AppModuleKey.FINANCE to "finance",
            AppModuleKey.HABITS to "habits",
            AppModuleKey.APP_BLOCKING to "appBlocking",
        )) {
            val recorder = recorder()

            val answer = HttpAppModulesRepository(recorder.api).set(key, enabled = true)

            assertEquals(HttpMethod.Patch, recorder.requests.single().method)
            assertEquals("/api/app-modules", recorder.requests.single().url.encodedPath)
            assertEquals(
                JsonObject(mapOf("modules" to JsonObject(mapOf(name to JsonPrimitive(true))))),
                recorder.bodyJson(),
            )
            assertEquals(RepositoryResult.Content(STORED), answer)
        }
    }

    @Test
    fun aSwitchOffIsPatchedAsFalse() = runTest {
        val recorder = recorder()

        HttpAppModulesRepository(recorder.api).set(AppModuleKey.RECIPES, enabled = false)

        assertEquals(
            JsonObject(mapOf("modules" to JsonObject(mapOf("recipes" to JsonPrimitive(false))))),
            recorder.bodyJson(),
        )
    }

    @Test
    fun aRefusedPatchAndAMalformedAnswerToItAreFailuresOfTheirKind() = runTest {
        val refused = HttpAppModulesRepository(recorder(HttpStatusCode.BadRequest).api)
            .set(AppModuleKey.BOOKS, enabled = true)
        val broken = HttpAppModulesRepository(recorder(body = "{}").api).set(AppModuleKey.BOOKS, enabled = true)

        assertEquals(RepositoryResult.Failure(FailureKind.REJECTED), refused)
        assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), broken)
    }

    @Test
    fun aRefusedReadIsAFailureOfItsKind() = runTest {
        val recorder = recorder(HttpStatusCode.Unauthorized, """{"error":"unauthorized"}""")

        assertEquals(RepositoryResult.Failure(FailureKind.UNAUTHORIZED), HttpAppModulesRepository(recorder.api).load())
    }
}
