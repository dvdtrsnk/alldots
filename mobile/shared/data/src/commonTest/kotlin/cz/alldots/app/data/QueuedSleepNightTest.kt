package cz.alldots.app.data

import cz.alldots.app.domain.CalendarDay
import io.ktor.http.HttpMethod
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private const val NIGHTS = """{"nights":[
{"night":"2026-12-16","planId":"p1","planName":"Work","bedTime":"22:30","wakeTime":"06:30","alarm":true,
"changed":false,"durationMinutes":480,"skippedTriggerIds":[]},
{"night":"2026-12-17","planId":"p1","planName":"Work","bedTime":"22:30","wakeTime":"06:30","alarm":true,
"changed":false,"durationMinutes":480,"skippedTriggerIds":[]}]}"""

class QueuedSleepNightTest {
    private val read = ApiRequest(HttpMethod.Get, "/api/sleep/nights?from=2026-12-16&to=2026-12-17")
    private val context = ProjectionContext(emptyMap(), CalendarDay(2026, 12, 16), emptyMap(), emptyMap())

    private fun change(body: String) = ApiRequest(HttpMethod.Put, "/api/sleep/nights/2026-12-16", body = body)

    private fun night(answer: ApiResponse, index: Int): JsonObject {
        val body = assertIs<ApiResponse.Success>(answer).body
        return nightOf(body, index)
    }

    private fun nightOf(body: String, index: Int): JsonObject {
        val nights = ApiJson.parseToJsonElement(body).jsonObject["nights"]
        return assertIs<JsonArray>(nights)[index].jsonObject
    }

    private fun projected(body: String): ApiResponse {
        val write = PendingWrite(QueuedRoute.SLEEP_NIGHT, change(body), null, "2026-12-16T10:00:00Z")
        return QueuedWriteProjection.apply(read, ApiResponse.Success(200, NIGHTS), listOf(write), context)
    }

    @Test
    fun `a change of a night is queued`() {
        assertEquals(QueuedRoute.SLEEP_NIGHT, QueuedRoute.of(HttpMethod.Put, "/api/sleep/nights/2026-12-16"))
    }

    @Test
    fun `the nights show a queued change of the times as an exception with its length, and leave the other nights`() {
        val answer = projected("""{"bedTime":"23:00","wakeTime":"07:30"}""")

        assertEquals(
            ApiJson.parseToJsonElement(
                """{"night":"2026-12-16","planId":"p1","planName":"Work","bedTime":"23:00","wakeTime":"07:30",
                "alarm":true,"changed":true,"durationMinutes":510,"skippedTriggerIds":[]}""",
            ),
            night(answer, 0),
        )
        assertEquals(nightOf(NIGHTS, 1), night(answer, 1))
    }

    @Test
    fun `skipped triggers alone do not make the night an exception, and a reset is left to the server`() {
        val skipped = night(projected("""{"skippedTriggerIds":["t1"]}"""), 0)
        assertEquals("""["t1"]""", skipped["skippedTriggerIds"].toString())
        assertEquals("false", skipped["changed"].toString())

        val reset = projected("""{"bedTime":null,"wakeTime":null,"alarm":null}""")
        assertEquals(ApiResponse.Success(200, NIGHTS), reset)
    }

    @Test
    fun `the made-up answer is the night when the change names both times and the alarm, else no night`() {
        val full = QueuedAnswers.answer(
            QueuedRoute.SLEEP_NIGHT,
            change("""{"bedTime":"23:00","wakeTime":"07:00","alarm":false}"""),
            null,
            "2026-12-16T10:00:00Z",
            emptyMap(),
        )
        assertEquals(
            ApiJson.parseToJsonElement(
                """{"night":{"night":"2026-12-16","bedTime":"23:00","wakeTime":"07:00","alarm":false,"changed":true,
                "durationMinutes":480,"skippedTriggerIds":[]}}""",
            ),
            ApiJson.parseToJsonElement(full.body),
        )

        val partial = QueuedAnswers.answer(
            QueuedRoute.SLEEP_NIGHT,
            change("""{"bedTime":"23:00","wakeTime":"07:00"}"""),
            null,
            "2026-12-16T10:00:00Z",
            emptyMap(),
        )
        assertEquals("""{"night":null}""", partial.body)
    }
}
