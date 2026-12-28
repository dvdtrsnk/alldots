package cz.alldots.app.data

import cz.alldots.app.core.AppColorScheme
import cz.alldots.app.core.AppPreferences
import cz.alldots.app.core.AppPreferencesField
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SempBubbleSide
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private const val STORED = """{"colorScheme":"dark","calendarHourHeight":72.5,"calendarMonthRowHeight":119.0,
    "sempBubbleSide":"left","sempBubbleY":300.0,"updatedAt":"2026-12-15T10:00:00Z"}"""

class HttpAppPreferencesRepositoryTest {
    private fun recorder(status: HttpStatusCode = HttpStatusCode.OK, body: String = STORED) =
        Recorder { json(body, status) }

    @Test
    fun theStoredPreferencesAreRead() = runTest {
        val recorder = recorder()

        val preferences = assertIs<RepositoryResult.Content<AppPreferences>>(
            HttpAppPreferencesRepository(recorder.api).load(),
        ).value

        assertEquals(HttpMethod.Get, recorder.requests.single().method)
        assertEquals("/api/app-preferences", recorder.requests.single().url.encodedPath)
        assertEquals(
            AppPreferences(AppColorScheme.DARK, 72.5, 119.0, SempBubbleSide.LEFT, 300.0),
            preferences,
        )
    }

    @Test
    fun theDefaultsAreWhatAnEmptyAnswerAndAnUnknownNameMean() = runTest {
        val empty = HttpAppPreferencesRepository(recorder(body = "{}").api).load()
        val unknown = HttpAppPreferencesRepository(
            recorder(body = """{"colorScheme":"sepia","sempBubbleSide":"top"}""").api,
        ).load()

        assertEquals(RepositoryResult.Content(AppPreferences()), empty)
        assertEquals(RepositoryResult.Content(AppPreferences()), unknown)
    }

    @Test
    fun aWriteCarriesOnlyTheFieldsItNamesUnderTheirWireNames() = runTest {
        val preferences = AppPreferences(AppColorScheme.LIGHT, 80.0, 100.0, SempBubbleSide.LEFT, 12.0)
        val wire = mapOf(
            AppPreferencesField.COLOR_SCHEME to ("colorScheme" to JsonPrimitive("light")),
            AppPreferencesField.CALENDAR_HOUR_HEIGHT to ("calendarHourHeight" to JsonPrimitive(80.0)),
            AppPreferencesField.CALENDAR_MONTH_ROW_HEIGHT to ("calendarMonthRowHeight" to JsonPrimitive(100.0)),
            AppPreferencesField.SEMP_BUBBLE_SIDE to ("sempBubbleSide" to JsonPrimitive("left")),
            AppPreferencesField.SEMP_BUBBLE_Y to ("sempBubbleY" to JsonPrimitive(12.0)),
        )
        for ((field, entry) in wire) {
            val recorder = recorder()

            HttpAppPreferencesRepository(recorder.api).save(preferences, setOf(field))

            assertEquals(HttpMethod.Patch, recorder.requests.single().method)
            assertEquals(JsonObject(mapOf(entry)), recorder.bodyJson(), field.name)
        }
    }

    @Test
    fun aSizeBackAtTheDefaultIsWrittenAsNullAndEveryNamedFieldIsSentTogether() = runTest {
        val recorder = recorder()

        HttpAppPreferencesRepository(recorder.api).save(
            AppPreferences(AppColorScheme.SYSTEM),
            setOf(
                AppPreferencesField.CALENDAR_HOUR_HEIGHT,
                AppPreferencesField.SEMP_BUBBLE_Y,
                AppPreferencesField.COLOR_SCHEME,
            ),
        )

        assertEquals(
            JsonObject(
                mapOf(
                    "calendarHourHeight" to JsonNull,
                    "sempBubbleY" to JsonNull,
                    "colorScheme" to JsonPrimitive("system"),
                ),
            ),
            recorder.bodyJson(),
        )
    }

    @Test
    fun aRefusedWriteAndAnUnreadableAnswerAreFailuresOfTheirKind() = runTest {
        val refused = HttpAppPreferencesRepository(recorder(HttpStatusCode.BadRequest).api)
            .save(AppPreferences(), setOf(AppPreferencesField.COLOR_SCHEME))
        val broken = HttpAppPreferencesRepository(recorder(body = "[]").api).load()

        assertEquals(RepositoryResult.Failure(FailureKind.REJECTED), refused)
        assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), broken)
    }
}
