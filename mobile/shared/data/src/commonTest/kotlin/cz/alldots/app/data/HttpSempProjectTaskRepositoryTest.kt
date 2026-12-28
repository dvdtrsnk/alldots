package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SempTaskField
import cz.alldots.app.core.SempTaskRule
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SempProjectTask
import cz.alldots.app.domain.SempTaskChange
import cz.alldots.app.domain.SempTaskDraft
import cz.alldots.app.domain.SempTaskTrigger
import cz.alldots.app.domain.SempTaskWrite
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Each rule the app edits with the document the server keeps of it. */
private val RULES = listOf(
    SempTaskRule.DailyTime("08:30") to """{"kind":"dailyTime","at":"08:30"}""",
    SempTaskRule.Weekly(listOf(1, 5, 7), "09:00") to """{"kind":"weekly","days":["mon","fri","sun"],"at":"09:00"}""",
    SempTaskRule.EveryDays(3, "10:15") to """{"kind":"everyNDays","n":3,"at":"10:15"}""",
    SempTaskRule.Interval(90) to """{"kind":"interval","minutes":90}""",
)

private fun entry(rule: String, id: String = "h1") =
    """{"id":"$id","name":"Morning","rule":$rule,"ruleLabel":"Label","enabled":true,"nextFireAt":null,""" +
        """"lastOccurrence":null,"threadId":null,"task":"Plan the day"}"""

private fun document(text: String) = Json.parseToJsonElement(text).jsonObject

class HttpSempProjectTaskRepositoryTest {
    private fun Recorder.sent(index: Int = 0) =
        requests[index].let { "${it.method.value} ${it.url.encodedPath}" }

    @Test fun `the tasks map their thread their text and how the last run went`() = runTest {
        val recorder = Recorder {
            json(
                """{"rows":[{"id":"h1","name":"Morning","rule":{"kind":"cron"},"ruleLabel":"Mon-Fri 8:30",""" +
                    """"enabled":true,"nextFireAt":null,""" +
                    """"lastOccurrence":{"at":"t1","status":"ok","errorSummary":null},""" +
                    """"threadId":"th","task":"Plan the day"},""" +
                    """{"id":"h2","name":"Backlog","ruleLabel":"Fridays","enabled":false,"lastOccurrence":""" +
                    """{"at":"t2","status":"failed","errorSummary":"GitHub down"},"threadId":null},""" +
                    """{"id":"h3","name":"Issues","ruleLabel":"On issue","enabled":true,"lastOccurrence":""" +
                    """{"at":"t3","status":"waiting_approval","errorSummary":null}},""" +
                    """{"id":"h4","name":"New","ruleLabel":"Daily","enabled":true,"lastOccurrence":null}]}""",
            )
        }

        val tasks = (HttpSempProjectTaskRepository(recorder.api).tasks("p1") as RepositoryResult.Content).value

        assertEquals("GET /api/projects/p1/heartbeats", recorder.sent())
        assertEquals("th", tasks[0].threadId)
        assertEquals("Mon-Fri 8:30", tasks[0].ruleLabel)
        assertEquals("Plan the day", tasks[0].task)
        assertTrue(!tasks[0].lastFailed && !tasks[0].lastWaiting)
        assertTrue(tasks[1].lastFailed)
        assertEquals("GitHub down", tasks[1].lastErrorSummary)
        assertTrue(tasks[2].lastWaiting)
        assertNull(tasks[3].lastAt)
    }

    @Test fun `each rule the app edits is read as it is and any other kind keeps only its label`() = runTest {
        val others = listOf(
            """{"kind":"onItemEvent","databaseId":"d1","event":"created"}""",
            """{"kind":"sleepWake"}""",
            """{"kind":"weekly","days":["someday"],"at":"09:00"}""",
        )
        val cases = RULES.map { (rule, document) -> document to rule } + others.map { it to null }
        for ((document, rule) in cases) {
            val api = Recorder { json("""{"rows":[${entry(document)}]}""") }.api

            val task = (HttpSempProjectTaskRepository(api).tasks("p1") as RepositoryResult.Content).value.single()

            assertEquals(rule, task.rule, document)
            assertEquals("onItemEvent" in document, task.onEvent, document)
            assertEquals("Label", task.ruleLabel)
        }
    }

    @Test fun `creating a task sends its name rule and task and answers the entry`() = runTest {
        for ((rule, wire) in RULES) {
            val recorder = Recorder { json(entry(wire, "new"), HttpStatusCode.Created) }

            val answer = HttpSempProjectTaskRepository(recorder.api)
                .createTask("p1", SempTaskDraft("Morning", rule, "Plan the day"))

            assertEquals("POST /api/projects/p1/heartbeats", recorder.sent())
            assertEquals(document("""{"name":"Morning","rule":$wire,"task":"Plan the day"}"""), recorder.bodyJson())
            val created = assertIs<SempTaskWrite.Done<*>>((answer as RepositoryResult.Content).value).value
            assertEquals("new", (created as SempProjectTask).id)
            assertEquals(rule, created.rule)
        }
    }

    @Test fun `the days of a weekly rule are sent from Monday on`() = runTest {
        val recorder = Recorder { json("{}") }
        val rule = SempTaskRule.Weekly(listOf(7, 2, 1), "09:00")

        HttpSempProjectTaskRepository(recorder.api).editTask("h1", SempTaskChange(rule = rule))

        assertEquals(
            document("""{"rule":{"kind":"weekly","days":["mon","tue","sun"],"at":"09:00"}}"""),
            recorder.bodyJson(),
        )
    }

    @Test fun `an edit patches only what changed`() = runTest {
        val cases = listOf(
            SempTaskChange(name = "Evening") to """{"name":"Evening"}""",
            SempTaskChange(task = "Sum up") to """{"task":"Sum up"}""",
            SempTaskChange("Evening", SempTaskRule.Interval(5), "Sum up") to
                """{"name":"Evening","rule":{"kind":"interval","minutes":5},"task":"Sum up"}""",
        )
        for ((change, body) in cases) {
            val recorder = Recorder { json("""{"id":"h1","enabled":true,"nextFireAt":null}""") }

            val answer = HttpSempProjectTaskRepository(recorder.api).editTask("h1", change)

            assertEquals("PATCH /api/heartbeats/h1", recorder.sent())
            assertEquals(document(body), recorder.bodyJson())
            assertEquals(RepositoryResult.Content(SempTaskWrite.Done(Unit)), answer)
        }
    }

    @Test fun `a refusal that names a field is that field's and any other one stays a failure`() = runTest {
        fun refusal(code: String, field: String) =
            """{"error":{"code":"$code","message":"No","details":{"field":"$field"}}}"""
        val cases = listOf(
            refusal("validation_failed", "name") to RepositoryResult.Content(SempTaskWrite.Refused(SempTaskField.NAME)),
            refusal("validation_failed", "rule") to RepositoryResult.Content(SempTaskWrite.Refused(SempTaskField.RULE)),
            refusal("validation_failed", "task") to RepositoryResult.Content(SempTaskWrite.Refused(SempTaskField.TASK)),
            refusal("validation_failed", "body") to RepositoryResult.Failure(FailureKind.REJECTED),
            refusal("something_else", "rule") to RepositoryResult.Failure(FailureKind.REJECTED),
        )
        for ((body, expected) in cases) {
            val repository = HttpSempProjectTaskRepository(Recorder { json(body, HttpStatusCode.BadRequest) }.api)
            val draft = SempTaskDraft("Morning", SempTaskRule.DailyTime("25:00"), "Plan")

            assertEquals<RepositoryResult<*>>(expected, repository.createTask("p1", draft), body)
            assertEquals<RepositoryResult<*>>(expected, repository.editTask("h1", SempTaskChange(name = "A")), body)
        }
    }

    @Test fun `a task is switched with a patch and run now by its trigger`() = runTest {
        val recorder = Recorder { json("""{"jobKey":"k","activeRun":null}""", HttpStatusCode.Accepted) }
        val repository = HttpSempProjectTaskRepository(recorder.api)

        assertEquals(RepositoryResult.Content(Unit), repository.setTaskEnabled("h1", false))
        assertEquals(RepositoryResult.Content(SempTaskTrigger.STARTED), repository.runTask("h1"))

        assertEquals("PATCH /api/heartbeats/h1", recorder.sent())
        assertEquals(document("""{"enabled":false}"""), recorder.bodyJson())
        assertEquals("POST /api/heartbeats/h1/trigger", recorder.sent(1))
    }

    @Test fun `only a refusal because another run is under way says that the task runs already`() = runTest {
        val cases = listOf(
            "heartbeat_running" to RepositoryResult.Content(SempTaskTrigger.ALREADY_RUNNING),
            "heartbeat_disabled" to RepositoryResult.Failure(FailureKind.REJECTED),
            "heartbeat_event_triggered" to RepositoryResult.Failure(FailureKind.REJECTED),
        )
        for ((code, expected) in cases) {
            val refused = Recorder { json("""{"error":{"code":"$code"}}""", HttpStatusCode.Conflict) }

            assertEquals<RepositoryResult<*>>(
                expected,
                HttpSempProjectTaskRepository(refused.api).runTask("h1"),
                code,
            )
        }
    }
}
