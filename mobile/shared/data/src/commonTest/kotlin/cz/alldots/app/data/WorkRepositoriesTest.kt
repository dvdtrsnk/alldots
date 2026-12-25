package cz.alldots.app.data

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.ItemKind
import cz.alldots.app.core.LinkState
import cz.alldots.app.core.LinkedValue
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.RepeatFrequency
import cz.alldots.app.core.RepeatRule
import cz.alldots.app.core.StoredSession
import cz.alldots.app.core.TaskReminder
import cz.alldots.app.core.TaskRepeat
import cz.alldots.app.core.TaskStatus
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.NewTask
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Schedule
import cz.alldots.app.domain.SeriesPlace
import cz.alldots.app.domain.TaskScope
import cz.alldots.app.domain.WorkItem
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockRequestHandleScope
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.client.request.HttpRequestData
import io.ktor.client.request.HttpResponseData
import io.ktor.http.HttpHeaders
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
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val SERVER = "https://s.example"
private const val TASKS_ID = "11111111-1111-4111-8111-111111111111"
private const val TASK_ID = "22222222-2222-4222-8222-222222222222"
private const val DATABASES = """{"databases":[
    {"id":"$TASKS_ID","key":"tasks"},{"id":"db-events","key":"events"},
    {"id":"db-projects","key":"projects"},{"id":"db-people","key":"people"}]}"""
private const val BARE_TASK = """{"id":"$TASK_ID","databaseId":"$TASKS_ID"}"""
private const val TASK_JSON = """{"id":"$TASK_ID","databaseId":"$TASKS_ID",
    "updatedAt":"2026-10-16T08:00:00.000Z","version":"1","properties":{
    "name":"Odeslat fakturu","status":"notDone","date":"2026-10-13","effectiveDate":"2026-10-16",
    "timeFrom":"14:00","timeTo":"15:30","flagged":true,"description":"Za zari",
    "recurrence":{"preset":"daily","mode":"fixed"}},
    "relations":{
      "project":[{"id":"p1","title":"Ucetnictvi","color":"#8E8E93"}],
      "parent":[{"id":"t0","title":"Rodic"}],
      "people":[{"id":"u1","title":"Karel Zlaty"},{"id":"u2","hidden":true}],
      "files":[{"id":"f1","title":"Faktura.pdf"}],
      "hostEvents":[{"id":"e1","title":"Zubar"}]},
    "links":{"project":{"valueKind":"inheritedBroken","sources":[{"kind":"item","itemId":"e1","title":"Schuzka"}],
      "brokenBy":"agent"},"people":{"valueKind":"inherited","sources":[{"kind":"item","title":"Schuzka"}]}}}"""

class WorkRepositoriesTest {
    private val requests = mutableListOf<HttpRequestData>()
    private val bodies = mutableListOf<String>()

    private fun work(handler: suspend MockRequestHandleScope.(HttpRequestData) -> HttpResponseData): WorkData {
        val engine = MockEngine { request ->
            requests += request
            bodies += request.body.toByteArray().decodeToString()
            handler(request)
        }
        val storage = InMemorySessionStorage().apply { save(StoredSession(SERVER, "tok")) }
        return WorkData(AuthenticatedApi(ApiClient(engine), storage, onSessionRejected = {}))
    }

    private fun MockRequestHandleScope.json(body: String, status: HttpStatusCode = HttpStatusCode.OK) =
        respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))

    private fun routes(request: HttpRequestData): String = "${request.method.value} ${request.url.encodedPath}"

    private suspend fun MockRequestHandleScope.standard(request: HttpRequestData): HttpResponseData =
        when (request.url.encodedPath) {
            "/api/databases" -> json(DATABASES)
            "/api/databases/$TASKS_ID/query" -> json("""{"items":[$TASK_JSON]}""")
            "/api/databases/$TASKS_ID/items" ->
                json("""{"id":"$TASK_ID","databaseId":"$TASKS_ID"}""", HttpStatusCode.Created)
            "/api/databases/db-projects/query" -> json(
                """{"items":[
                {"id":"p2","databaseId":"db-projects","properties":{"name":"Zeta","status":"inProgress"}},
                {"id":"p1","databaseId":"db-projects","properties":{"name":"Alfa","status":"longTerm","color":"#007AFF"}},
                {"id":"p3","databaseId":"db-projects","properties":{"name":"Hotovy","status":"done"}},
                {"id":"p4","databaseId":"db-projects","properties":{"name":"Kalendar","systemActive":true}}]}""",
            )
            "/api/databases/db-people/query" -> json(
                """{"items":[{"id":"u2","databaseId":"x","properties":{"name":"Zora"}},
                {"id":"u1","databaseId":"x","properties":{"name":"Adam"}}]}""",
            )
            "/api/items/$TASK_ID" ->
                if (request.method.value == "GET") json(TASK_JSON) else json(BARE_TASK)
            else -> json("""{}""")
        }

    private suspend fun loaded(data: WorkData): WorkItem =
        assertIs<RepositoryResult.Content<WorkItem>>(data.details.load(ItemKind.TASK, TASK_ID)).value

    @Test
    fun theTodayListAsksForVisibleTasksOfToday() = runTest {
        val data = work { standard(it) }

        val tasks = assertIs<RepositoryResult.Content<List<WorkItem>>>(data.tasks.tasks(TaskScope.TODAY)).value

        assertEquals(1, tasks.size)
        val query = Json.parseToJsonElement(bodies.last()).jsonObject
        val filter = query.getValue("filter").jsonObject
        assertEquals("and", filter.getValue("type").jsonPrimitive.content)
        val text = filter.toString()
        assertTrue("\"hiddenUntil\"" in text && "completedInEvent" in text && "\"effectiveDate\"" in text)
        assertTrue("\"completedOn\"" in text && "\"today\"" in text)
        val relations = query.getValue("include").jsonObject.getValue("relations").jsonObject
        assertTrue(relations.getValue("project").jsonArray.isEmpty())
        assertTrue(relations.getValue("parent").jsonArray.isEmpty())
        assertEquals(EntityRef("t0", "Rodic"), tasks.single().parent)
    }

    @Test
    fun thePlannedAndAllListsAskForOpenTasksAndTasksDoneToday() = runTest {
        val data = work { standard(it) }

        data.tasks.tasks(TaskScope.PLANNED)
        data.tasks.tasks(TaskScope.ALL)

        val planned = bodies[1]
        val all = bodies[2]
        assertTrue("\"is_not_empty\"" in planned && "notDone" in planned && "completedOn" in planned)
        assertTrue("\"is_not_empty\"" !in all && "notDone" in all && "completedOn" in all)
    }

    @Test
    fun aTaskIsMappedWithItsProjectPeopleAndLinks() = runTest {
        val data = work { standard(it) }

        val task = loaded(data)

        assertEquals("Odeslat fakturu", task.title)
        assertEquals("1", task.version)
        assertEquals(Schedule("2026-10-13", "14:00", "15:30", null), task.schedule)
        assertEquals("2026-10-16", task.effectiveDate)
        assertEquals(TaskStatus.NOT_DONE, task.status)
        assertEquals(TaskRepeat.DAILY, task.repeat)
        assertTrue(task.flagged)
        assertEquals("Za zari", task.description)
        assertEquals(ProjectRef("p1", "Ucetnictvi", "#8E8E93"), task.project)
        assertEquals(listOf("Karel Zlaty"), task.people.map { it.title })
        assertEquals(listOf("Faktura.pdf"), task.files.map { it.title })
        assertEquals(listOf("Zubar"), task.hostEvents.map { it.title })
        assertEquals(LinkState.BROKEN, task.projectLink?.state)
        assertTrue(task.projectLink?.brokenBySemp == true)
        assertEquals("Schuzka", task.projectLink?.sourceTitle)
        assertEquals(LinkState.INHERITED, task.peopleLink?.state)
        val url = requests.last().url
        assertEquals("links,relations", url.parameters["include"])
        assertEquals("", url.parameters["relations.project"])
    }

    @Test
    fun aTaskWithoutRecurrenceOrWithACustomRuleAndAnUnknownStatusIsMappedSafely() = runTest {
        val plain = """{"id":"t","databaseId":"d","properties":{"name":"A","status":"strange"}}"""
        val custom = """{"id":"t","databaseId":"d","properties":{"name":"A","recurrence":{"rule":{}}}}"""
        var answer = plain
        val data = work { json(answer) }

        val first = loaded(data)
        answer = custom
        val second = loaded(data)

        assertEquals(TaskRepeat.NONE, first.repeat)
        assertEquals(TaskStatus.NOT_DONE, first.status)
        assertNull(first.project)
        assertEquals(TaskRepeat.CUSTOM, second.repeat)
    }

    @Test
    fun anEventIsMappedWithItsPlaceCompanyAndAllDayShape() = runTest {
        val event = """{"id":"e","databaseId":"d","version":"2","properties":{"name":"Zubar","date":"2026-10-15",
            "endDate":"2026-10-16","place":"Praha"},"relations":{"company":[{"id":"c","title":"Firma"}]}}"""
        val data = work { json(event) }
        val item = assertIs<RepositoryResult.Content<WorkItem>>(data.details.load(ItemKind.EVENT, "e")).value

        assertEquals(ItemKind.EVENT, item.kind)
        assertEquals("Praha", item.place)
        assertEquals("Firma", item.company?.title)
        assertEquals(Schedule("2026-10-15", null, null, "2026-10-16"), item.schedule)
        assertEquals("", requests.single().url.parameters["relations.company"])
        val names = requests.single().url.parameters.names().filter { it.startsWith("relations.") }.toSet()
        assertEquals(setOf("project", "people", "files", "company", "calendar").map { "relations.$it" }.toSet(), names)
    }

    @Test
    fun anEventWithoutACompanyOfItsOwnShowsTheOneDerivedFromItsProject() = runTest {
        val event = """{"id":"e","databaseId":"d","version":"2","properties":{"name":"Zubar","date":"2026-10-15"},
            "relations":{"company":[]},"derived":{"company":{"values":[{"id":"c","title":"Firma","color":"#5AC8FA"}],
            "via":"project","projectIds":["p"]}},"links":{"company":{"valueKind":"derived","sources":[]}}}"""
        val data = work { json(event) }

        val item = assertIs<RepositoryResult.Content<WorkItem>>(data.details.load(ItemKind.EVENT, "e")).value

        assertEquals(EntityRef("c", "Firma", "#5AC8FA"), item.company)
        assertEquals("links,derived,relations", requests.single().url.parameters["include"])
    }

    @Test
    fun createAddsATaskForTodayInTheProjectAndReadsItBack() = runTest {
        val data = work { standard(it) }

        val created = data.tasks.create(NewTask("Nova", "2026-10-16", "p1"))

        assertEquals("Odeslat fakturu", assertIs<RepositoryResult.Content<WorkItem>>(created).value.title)
        val post = requests.indexOfFirst { it.method.value == "POST" && it.url.encodedPath.endsWith("/items") }
        val sent = Json.parseToJsonElement(bodies[post]).jsonObject
        val properties = sent.getValue("properties").jsonObject
        assertEquals("Nova", properties.getValue("name").jsonPrimitive.content)
        assertEquals("notDone", properties.getValue("status").jsonPrimitive.content)
        assertEquals("2026-10-16", properties.getValue("date").jsonPrimitive.content)
        val relation = sent.getValue("relations").jsonArray.single().jsonObject
        assertEquals("project", relation.getValue("propertyKey").jsonPrimitive.content)
        assertEquals("GET", requests.last().method.value)
    }

    @Test
    fun createPutsASubtaskUnderItsParent() = runTest {
        val data = work { standard(it) }

        data.tasks.create(NewTask("Nova", null, "p1", parentId = "t9"))

        val sent = Json.parseToJsonElement(bodies.first { it.contains("\"properties\"") }).jsonObject
        val keys = sent.getValue("relations").jsonArray
            .map { it.jsonObject.getValue("propertyKey").jsonPrimitive.content }
        assertEquals(listOf("project", "parent"), keys)
    }

    @Test
    fun createWithoutADateOrProjectSendsNeither() = runTest {
        val data = work { standard(it) }

        data.tasks.create(NewTask("Nova", null, null))

        val sent = Json.parseToJsonElement(bodies.first { it.contains("\"properties\"") }).jsonObject
        assertTrue("date" !in sent.getValue("properties").jsonObject)
        assertTrue("relations" !in sent)
    }

    @Test
    fun createSendsAssigneesOnlyWhenThePersonChoseThem() = runTest {
        val cases = listOf(null to null, emptyList<String>() to emptyList(), listOf("u1", "u2") to listOf("u1", "u2"))
        cases.forEach { (chosen, sent) ->
            val data = work { standard(it) }
            bodies.clear()

            data.tasks.create(NewTask("Nova", null, null, assignees = chosen))

            val body = Json.parseToJsonElement(bodies.first { it.contains("\"properties\"") }).jsonObject
            val assignees = body.getValue("properties").jsonObject["assignees"]
            assertEquals(sent, assignees?.jsonArray?.map { it.jsonPrimitive.content }, "$chosen")
        }
    }

    @Test
    fun createWritesTheNotesTheStartTimeAndTheFlagOfATaskWithADay() = runTest {
        val data = work { standard(it) }

        data.tasks.create(
            NewTask("Nova", "2026-10-16", null, timeFrom = "15:00", flagged = true, description = "Dve vety."),
        )

        val properties = Json.parseToJsonElement(bodies.first { it.contains("\"properties\"") })
            .jsonObject.getValue("properties").jsonObject
        assertEquals("15:00", properties.getValue("timeFrom").jsonPrimitive.content)
        assertEquals("true", properties.getValue("flagged").jsonPrimitive.content)
        assertEquals("Dve vety.", properties.getValue("description").jsonPrimitive.content)
    }

    @Test
    fun createSendsNoTimeFlagOrNotesForATaskWithoutThem() = runTest {
        val data = work { standard(it) }

        data.tasks.create(NewTask("Nova", "2026-10-16", null))

        val properties = Json.parseToJsonElement(bodies.first { it.contains("\"properties\"") })
            .jsonObject.getValue("properties").jsonObject
        assertTrue("timeFrom" !in properties)
        assertTrue("flagged" !in properties)
        assertTrue("description" !in properties)
    }

    @Test
    fun aTaskRemindsAsItsNotificationsAndAlarmSwitchesSayAndAnAlarmAloneRemindsOfNothing() = runTest {
        val cases = listOf(
            "" to TaskReminder.OFF,
            ""","alarm":true""" to TaskReminder.OFF,
            ""","notifications":true""" to TaskReminder.NOTIFICATION,
            ""","notifications":true,"alarm":false""" to TaskReminder.NOTIFICATION,
            ""","notifications":true,"alarm":true""" to TaskReminder.ALARM,
        )
        for ((switches, expected) in cases) {
            val json = TASK_JSON.replace(""""description":"Za zari"""", """"description":"Za zari"$switches""")
            val data = work {
                if (it.url.encodedPath == "/api/items/$TASK_ID") json(json) else standard(it)
            }

            assertEquals(expected, loaded(data).reminder, switches)
        }
    }

    @Test
    fun aWayToRemindIsWrittenAsBothSwitchesTogether() = runTest {
        val data = work { standard(it) }
        val task = loaded(data)
        requests.clear()
        bodies.clear()

        for (reminder in listOf(TaskReminder.OFF, TaskReminder.NOTIFICATION, TaskReminder.ALARM)) {
            assertIs<RepositoryResult.Content<WorkItem>>(data.details.update(task, ItemChange.Reminder(reminder)))
        }

        val sent = requests.indices.filter { requests[it].method.value == "PATCH" }.map {
            Json.parseToJsonElement(bodies[it]).jsonObject.getValue("properties").toString()
        }
        assertEquals(
            listOf(
                """{"notifications":false,"alarm":false}""",
                """{"notifications":true,"alarm":false}""",
                """{"notifications":true,"alarm":true}""",
            ),
            sent,
        )
    }

    @Test
    fun aTaskReadsItsManualOrderAndAnArrangementWritesItWithTheNewDayInOnePatch() = runTest {
        val json = TASK_JSON.replace(""""description":"Za zari"""", """"description":"Za zari","manualOrder":2.5""")
        val data = work { if (it.url.encodedPath == "/api/items/$TASK_ID") json(json) else standard(it) }
        val task = loaded(data)
        assertEquals(2.5, task.manualOrder)
        requests.clear()
        bodies.clear()

        data.details.update(task, ItemChange.Arrange(1.5))
        data.details.update(task, ItemChange.Arrange(3.0, Schedule("2026-10-20", "14:00", "15:30")))

        val sent = requests.indices.filter { requests[it].method.value == "PATCH" }.map {
            Json.parseToJsonElement(bodies[it]).jsonObject.getValue("properties").toString()
        }
        assertEquals(
            listOf(
                """{"manualOrder":1.5}""",
                """{"manualOrder":3.0,"date":"2026-10-20","timeFrom":"14:00","timeTo":"15:30"}""",
            ),
            sent,
        )
    }

    @Test
    fun everyChangeIsWrittenWithTheVersionAndTheItemIsReadAgain() = runTest {
        val data = work { standard(it) }
        val task = loaded(data)
        requests.clear()
        bodies.clear()

        val changes = listOf(
            ItemChange.Title("Nove"),
            ItemChange.Done(true),
            ItemChange.Done(false),
            ItemChange.Description("D"),
            ItemChange.Place("P"),
            ItemChange.Flagged(false),
            ItemChange.Reschedule(Schedule(null, null, null)),
            ItemChange.Project("p9"),
            ItemChange.Project(null),
            ItemChange.Parent("t9"),
            ItemChange.Parent(null),
            ItemChange.AddPerson("u9"),
            ItemChange.RemovePerson("u1"),
            ItemChange.RemoveFile("f1"),
            ItemChange.Unlink(LinkedValue.PROJECT),
            ItemChange.Relink(LinkedValue.PEOPLE),
            ItemChange.Repeat(TaskRepeat.NONE),
            ItemChange.Repeat(TaskRepeat.WEEKLY),
        )
        changes.forEach { assertIs<RepositoryResult.Content<WorkItem>>(data.details.update(task, it)) }

        val writes = requests.filter { it.method.value != "GET" }.map { routes(it) }
        assertEquals(
            listOf(
                "PATCH /api/items/$TASK_ID", "PATCH /api/items/$TASK_ID", "PATCH /api/items/$TASK_ID",
                "PATCH /api/items/$TASK_ID", "PATCH /api/items/$TASK_ID", "PATCH /api/items/$TASK_ID",
                "PATCH /api/items/$TASK_ID",
                "PUT /api/items/$TASK_ID/relations/project", "PUT /api/items/$TASK_ID/relations/project",
                "PUT /api/items/$TASK_ID/relations/parent", "PUT /api/items/$TASK_ID/relations/parent",
                "PUT /api/items/$TASK_ID/relations/people/u9", "DELETE /api/items/$TASK_ID/relations/people/u1",
                "DELETE /api/items/$TASK_ID/relations/files/f1",
                "POST /api/items/$TASK_ID/links/project/unlink", "POST /api/items/$TASK_ID/links/people/relink",
                "DELETE /api/tasks/$TASK_ID/recurrence", "PUT /api/tasks/$TASK_ID/recurrence",
            ),
            writes,
        )
        assertEquals(changes.size, requests.count { it.method.value == "GET" }, "Each write reads the item again")
        val patches = requests.indices.filter {
            requests[it].method.value == "PATCH"
        }.map { Json.parseToJsonElement(bodies[it]).jsonObject }
        assertTrue(patches.all { it.getValue("ifVersion").jsonPrimitive.content == "1" })
        fun JsonObject.props() = getValue("properties").jsonObject
        assertEquals("Nove", patches[0].props().getValue("name").jsonPrimitive.content)
        assertEquals("done", patches[1].props().getValue("status").jsonPrimitive.content)
        assertEquals("notDone", patches[2].props().getValue("status").jsonPrimitive.content)
        assertEquals("D", patches[3].props().getValue("description").jsonPrimitive.content)
        assertEquals("P", patches[4].props().getValue("place").jsonPrimitive.content)
        assertEquals("false", patches[5].props().getValue("flagged").jsonPrimitive.content)
        val cleared = patches[6].props()
        assertEquals(setOf("date", "timeFrom", "timeTo"), cleared.keys)
        assertTrue(cleared.values.all { it.toString() == "null" })
        val preset = requests.indices.last { requests[it].method.value == "PUT" }
        val sentPreset = Json.parseToJsonElement(bodies[preset]).jsonObject.getValue("preset")
        assertEquals("weekly", sentPreset.jsonPrimitive.content)
    }

    @Test
    fun anEventScheduleAlsoWritesTheEndDayAndACustomRepeatIsRefused() = runTest {
        val data = work { standard(it) }
        val task = loaded(data)
        val event = task.copy(kind = ItemKind.EVENT)
        requests.clear()
        bodies.clear()

        data.details.update(event, ItemChange.Reschedule(Schedule("2026-10-16", null, null, "2026-10-18")))
        val refused = data.details.update(task, ItemChange.Repeat(TaskRepeat.CUSTOM))

        val props = Json.parseToJsonElement(bodies.first()).jsonObject.getValue("properties").jsonObject
        assertEquals("2026-10-18", props.getValue("endDate").jsonPrimitive.content)
        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(refused).kind)
    }

    @Test
    fun aComposedRuleIsSentAsModeAndRuleAndASkipMovesTheOccurrence() = runTest {
        val data = work { standard(it) }
        val task = loaded(data)
        requests.clear()
        bodies.clear()

        val rule = RepeatRule(RepeatFrequency.DAILY, interval = 4)
        data.details.update(task, ItemChange.Repeat(TaskRepeat.CUSTOM, rule))
        data.details.update(task, ItemChange.SkipOccurrence)

        val writes = requests.filter { it.method.value != "GET" }.map { "${it.method.value} ${it.url.encodedPath}" }
        assertEquals(
            listOf("PUT /api/tasks/$TASK_ID/recurrence", "POST /api/tasks/$TASK_ID/recurrence/skip"),
            writes,
        )
        val put = requests.indexOfFirst { it.method.value == "PUT" }
        assertEquals(rule.toRecurrenceBody(), Json.parseToJsonElement(bodies[put]).jsonObject)
    }

    @Test
    fun aStoredRuleIsReadWithItsPresetAndAYearlyPresetIsKnown() = runTest {
        val yearly = """{"id":"t","databaseId":"d","properties":{"name":"A","recurrence":
            {"preset":"yearly","mode":"fixed","rule":{"kind":"yearDates","month":12,"day":5}}}}"""
        val data = work { json(yearly) }

        val item = loaded(data)

        assertEquals(TaskRepeat.YEARLY, item.repeat)
        assertEquals(RepeatRule(RepeatFrequency.YEARLY, month = 12, day = 5), item.repeatRule)
    }

    @Test
    fun aRejectedWriteIsAFailureAndTheItemIsNotReadAgain() = runTest {
        val data = work { request ->
            when (request.method.value) {
                "PATCH" -> json("""{"error":"stale"}""", HttpStatusCode.Conflict)
                else -> standard(request)
            }
        }
        val task = loaded(data)
        requests.clear()

        val result = data.details.update(task, ItemChange.Title("X"))

        assertEquals(FailureKind.REJECTED, assertIs<RepositoryResult.Failure>(result).kind)
        assertEquals(1, requests.size)
    }

    @Test
    fun anOccurrenceOfASeriesReadsAsTheSeriesOnItsDayUnderItsOwnId() = runTest {
        val series = """{"id":"s1","databaseId":"d","version":"4","properties":{"name":"Svatek","date":"2026-01-10",
            "endDate":"2026-01-11"}}"""
        val data = work { json(series) }

        val loaded = data.details.load(ItemKind.EVENT, "s1@2026-11-24")
        val item = assertIs<RepositoryResult.Content<WorkItem>>(loaded).value

        assertEquals("GET /api/items/s1", routes(requests.single()))
        assertEquals("s1@2026-11-24", item.id)
        assertEquals("Svatek", item.title)
        assertEquals(Schedule("2026-11-24", null, null, "2026-11-25"), item.schedule)
    }

    @Test
    fun aChangeToAnOccurrenceStoresItFirstAndChangesTheStoredRow() = runTest {
        val stored = """{"id":"o1","databaseId":"d","version":"1","properties":{"name":"Svatek","date":"2026-11-24"}}"""
        val data = work { request ->
            when (routes(request)) {
                "POST /api/events/series/s1/occurrences/2026-11-24" -> json(stored, HttpStatusCode.Created)
                else -> json(stored)
            }
        }
        val occurrence = WorkItem(ItemKind.EVENT, "s1@2026-11-24", "4", "Svatek", Schedule("2026-11-24", null, null))

        val item = assertIs<RepositoryResult.Content<WorkItem>>(
            data.details.update(occurrence, ItemChange.Title("Oslava")),
        ).value

        assertEquals(
            listOf(
                "POST /api/events/series/s1/occurrences/2026-11-24",
                "PATCH /api/items/o1",
                "GET /api/items/o1",
            ),
            requests.map(::routes),
        )
        // The write names the stored row's version, not the series'.
        assertTrue(bodies[1].contains("\"ifVersion\":\"1\""))
        assertEquals("o1", item.id)
    }

    @Test
    fun deletingAnOccurrenceStoresItAndDeletesTheStoredRow() = runTest {
        val data = work { request ->
            when (routes(request)) {
                "POST /api/tasks/series/s1/occurrences/2026-11-24" ->
                    json("""{"id":"o1","databaseId":"d","version":"1"}""", HttpStatusCode.Created)
                else -> json("{}")
            }
        }

        assertIs<RepositoryResult.Content<Unit>>(data.details.delete(ItemKind.TASK, "s1@2026-11-24"))

        assertEquals(
            listOf("POST /api/tasks/series/s1/occurrences/2026-11-24", "DELETE /api/items/o1"),
            requests.map(::routes),
        )
    }

    @Test
    fun anOccurrenceThatCannotBeStoredIsThatFailure() = runTest {
        val data = work { json("{}", HttpStatusCode.ServiceUnavailable) }
        val occurrence = WorkItem(ItemKind.EVENT, "s1@2026-11-24", "4", "Svatek", Schedule("2026-11-24", null, null))

        assertIs<RepositoryResult.Failure>(data.details.update(occurrence, ItemChange.Title("Oslava")))
        assertEquals(listOf("POST /api/events/series/s1/occurrences/2026-11-24"), requests.map(::routes))
    }

    @Test
    fun aStoredOccurrenceKnowsItsSeriesAndItsRuleDay() = runTest {
        val cases = listOf(
            """"seriesId":"s1","occurrenceDate":"2026-11-24",""" to SeriesPlace("s1", "2026-11-24"),
            """"seriesId":"s1",""" to null,
            """"occurrenceDate":"2026-11-24",""" to null,
            "" to null,
        )
        for ((properties, place) in cases) {
            val stored = """{"id":"o1","databaseId":"d","version":"1","properties":{$properties"name":"Svatek",""" +
                """"date":"2026-11-25"}}"""
            val data = work { json(stored) }
            val item = assertIs<RepositoryResult.Content<WorkItem>>(data.details.load(ItemKind.EVENT, "o1")).value
            assertEquals(place, item.series, properties)
        }
    }

    @Test
    fun anOccurrenceNotStoredYetKnowsItsSeriesAndItsDay() = runTest {
        val series = """{"id":"s1","databaseId":"d","version":"4","properties":{"name":"Svatek","date":"2026-01-10"}}"""
        val data = work { json(series) }

        val item = assertIs<RepositoryResult.Content<WorkItem>>(data.details.load(ItemKind.EVENT, "s1@2026-11-24"))

        assertEquals(SeriesPlace("s1", "2026-11-24"), item.value.series)
    }

    @Test
    fun deletingTheLaterOccurrencesEndsTheSeriesFromTheOccurrencesRuleDay() = runTest {
        val data = work { json("{}") }
        val occurrence = WorkItem(ItemKind.EVENT, "o1", "1", "Svatek", Schedule("2026-11-25", null, null))
            .copy(series = SeriesPlace("s1", "2026-11-24"))

        assertIs<RepositoryResult.Content<Unit>>(data.details.deleteFollowing(occurrence))

        assertEquals("POST /api/events/series/s1/end", routes(requests.single()))
        assertEquals(Json.parseToJsonElement("""{"from":"2026-11-24"}"""), Json.parseToJsonElement(bodies.single()))
    }

    @Test
    fun anEventSeriesReadsItsRuleAndItsEndAndAStoredOccurrenceReadsThemFromItsSeries() = runTest {
        val series = """{"id":"s1","databaseId":"d","version":"4","properties":{"name":"Kurz","date":"2026-12-14",""" +
            """"recurrence":{"kind":"weekdays","days":["mon","tue","wed","thu","fri","sat","sun"]},""" +
            """"recurrenceEnd":"2026-12-16"}}"""
        val stored = """{"id":"o1","databaseId":"d","version":"2","properties":{"name":"Kurz","date":"2026-12-15",""" +
            """"seriesId":"s1","occurrenceDate":"2026-12-15"}}"""
        val data = work { request -> json(if (request.url.encodedPath.endsWith("/s1")) series else stored) }
        val daily = RepeatRule(RepeatFrequency.DAILY, until = "2026-12-16")

        for (id in listOf("s1", "s1@2026-12-15", "o1")) {
            val item = assertIs<RepositoryResult.Content<WorkItem>>(data.details.load(ItemKind.EVENT, id)).value
            assertEquals(daily, item.repeatRule, id)
            assertEquals("2026-12-16", item.seriesEnd, id)
            assertEquals("s1", item.seriesEventId, id)
        }
    }

    @Test
    fun aStoredOccurrenceWhoseSeriesIsGoneHasNoRule() = runTest {
        val stored = """{"id":"o1","databaseId":"d","version":"2","properties":{"name":"Kurz","date":"2026-12-15",""" +
            """"seriesId":"s1","occurrenceDate":"2026-12-15"}}"""
        val data = work { request ->
            if (request.url.encodedPath.endsWith("/s1")) json("{}", HttpStatusCode.NotFound) else json(stored)
        }
        val item = assertIs<RepositoryResult.Content<WorkItem>>(data.details.load(ItemKind.EVENT, "o1")).value
        assertNull(item.repeatRule)
        assertNull(item.seriesEventId)
    }

    @Test
    fun theEndOfASeriesIsWrittenToTheSeriesAgainstItsVersion() = runTest {
        val series = """{"id":"s1","databaseId":"d","version":"4","properties":{"name":"Kurz","date":"2026-12-14",""" +
            """"recurrence":{"kind":"weekdays","days":["mon"]}}}"""
        val data = work { json(series) }
        val occurrence = WorkItem(ItemKind.EVENT, "s1@2026-12-21", "4", "Kurz", Schedule("2026-12-21", null, null))
            .copy(series = SeriesPlace("s1", "2026-12-21"), repeatRule = RepeatRule(RepeatFrequency.WEEKLY))

        val result = data.details.update(occurrence, ItemChange.SeriesEnd("2027-01-31"))

        assertIs<RepositoryResult.Content<WorkItem>>(result)
        assertEquals("PATCH /api/items/s1", routes(requests[1]))
        assertEquals(
            Json.parseToJsonElement("""{"properties":{"recurrenceEnd":"2027-01-31"},"ifVersion":"4"}"""),
            Json.parseToJsonElement(bodies[1]),
        )
        assertTrue(requests.none { it.url.encodedPath.contains("/occurrences/") }, "No occurrence is stored")
    }

    @Test
    fun aChangeOfTheLaterOccurrencesSplitsTheSeriesAndWritesTheNewOne() = runTest {
        val split = """{"id":"s2","databaseId":"d","version":"1","properties":{"name":"Kurz","date":"2026-12-17"}}"""
        val data = work { request ->
            if (request.url.encodedPath.endsWith("/split")) json(split, HttpStatusCode.Created) else json(split)
        }
        val occurrence = WorkItem(
            ItemKind.EVENT,
            "s1@2026-12-16",
            "4",
            "Kurz",
            Schedule("2026-12-16", "09:00", "10:00", "2026-12-17"),
        ).copy(series = SeriesPlace("s1", "2026-12-16"), repeatRule = RepeatRule(RepeatFrequency.DAILY))
        val moved = Schedule("2026-12-17", "10:00", "11:30", "2026-12-18")

        val result = data.details.updateFollowing(occurrence, ItemChange.Reschedule(moved))

        val written = assertIs<RepositoryResult.Content<WorkItem>>(result).value
        assertEquals(
            listOf("GET /api/items/s1", "POST /api/events/series/s1/split", "PATCH /api/items/s2", "GET /api/items/s2"),
            requests.map(::routes),
        )
        assertEquals(
            Json.parseToJsonElement("""{"from":"2026-12-16","to":"2026-12-17"}"""),
            Json.parseToJsonElement(bodies[1]),
        )
        assertEquals(
            Json.parseToJsonElement(
                """{"properties":{"timeFrom":"10:00","timeTo":"11:30","endDate":"2026-12-18"},"ifVersion":"1"}""",
            ),
            Json.parseToJsonElement(bodies[2]),
        )
        assertEquals("s2@2026-12-17", written.id, "The occurrence is now one of the new series")
    }

    @Test
    fun aStoredOccurrenceTakesTheChangeOfTheLaterOccurrencesItself() = runTest {
        val split = """{"id":"s2","databaseId":"d","version":"1","properties":{"name":"Kurz","date":"2026-12-16"}}"""
        val stored = """{"id":"o1","databaseId":"d","version":"3","properties":{"name":"Kurz","date":"2026-12-16",""" +
            """"seriesId":"s2","occurrenceDate":"2026-12-16"}}"""
        val data = work { request ->
            if (request.url.encodedPath.endsWith("/o1")) json(stored) else json(split)
        }
        val occurrence = WorkItem(ItemKind.EVENT, "o1", "2", "Kurz", Schedule("2026-12-16", null, null))
            .copy(series = SeriesPlace("s1", "2026-12-16"))

        val result = data.details.updateFollowing(occurrence, ItemChange.Title("Lekce"))

        assertIs<RepositoryResult.Content<WorkItem>>(result)
        assertEquals(Json.parseToJsonElement("""{"from":"2026-12-16"}"""), Json.parseToJsonElement(bodies[0]))
        val patches = requests.indices.filter { requests[it].method.value == "PATCH" }
        assertEquals(listOf("PATCH /api/items/s2", "PATCH /api/items/o1"), patches.map { routes(requests[it]) })
        for (index in patches) {
            val properties = Json.parseToJsonElement(bodies[index]).jsonObject["properties"]
            assertEquals(Json.parseToJsonElement("""{"name":"Lekce"}"""), properties)
        }
    }

    @Test
    fun theLaterOccurrencesOfAnEventOutsideASeriesAreNotChanged() = runTest {
        val data = work { json("{}") }
        val event = WorkItem(ItemKind.EVENT, "e1", "1", "Kurz", Schedule("2026-12-16", null, null))
        val result = assertIs<RepositoryResult.Failure>(data.details.updateFollowing(event, ItemChange.Title("x")))
        assertEquals(FailureKind.REJECTED, result.kind)
        assertTrue(requests.isEmpty())
    }

    @Test
    fun theLaterOccurrencesOfAnItemThatDoesNotRepeatAreRefusedWithoutARequest() = runTest {
        val data = work { json("{}") }
        val place = SeriesPlace("s1", "2026-11-24")
        val items = listOf(
            WorkItem(ItemKind.EVENT, "e1", "1", "Svatek", Schedule("2026-11-24", null, null)),
            WorkItem(ItemKind.TASK, "t1", "1", "Svatek", Schedule("2026-11-24", null, null)).copy(series = place),
        )
        for (item in items) {
            val result = assertIs<RepositoryResult.Failure>(data.details.deleteFollowing(item))
            assertEquals(FailureKind.REJECTED, result.kind, item.id)
        }
        assertTrue(requests.isEmpty())
    }

    @Test
    fun restoreAsksTheTrashForTheOneItemAndRefusesWhatWasNotRestored() = runTest {
        val restored = """{"results":[{"id":"$TASK_ID","status":"restored"}]}"""
        val skipped = """{"results":[{"id":"$TASK_ID","status":"notFound"}]}"""
        var answer = restored
        val data = work { json(answer) }

        assertIs<RepositoryResult.Content<Unit>>(data.details.restore(TASK_ID))
        answer = skipped
        val refused = assertIs<RepositoryResult.Failure>(data.details.restore(TASK_ID))

        assertEquals(FailureKind.REJECTED, refused.kind)
        assertEquals(List(2) { "POST /api/trash/restore" }, requests.map(::routes))
        val itemIds = Json.parseToJsonElement(bodies.first()).jsonObject.getValue("itemIds").jsonArray
        assertEquals(TASK_ID, itemIds.single().jsonPrimitive.content)
    }

    @Test
    fun deleteTrashesTheItem() = runTest {
        val data = work { standard(it) }

        assertIs<RepositoryResult.Content<Unit>>(data.details.delete(ItemKind.TASK, TASK_ID))

        assertEquals("DELETE /api/items/$TASK_ID", routes(requests.single()))
    }

    @Test
    fun theCatalogsAreSortedAndLeaveOutWhatIsHiddenClosedOrKeptByAModule() = runTest {
        val data = work { standard(it) }

        val projects = assertIs<RepositoryResult.Content<List<ProjectRef>>>(data.catalog.projects()).value
        val people = assertIs<RepositoryResult.Content<List<EntityRef>>>(data.catalog.people()).value

        assertEquals(listOf(ProjectRef("p1", "Alfa", "#007AFF"), ProjectRef("p2", "Zeta")), projects)
        assertEquals(listOf("Adam", "Zora"), people.map { it.title })
    }

    @Test
    fun aFailedReadIsThatFailure() = runTest {
        val data = work { json("""{}""", HttpStatusCode.Unauthorized) }

        val kinds = listOf(
            assertIs<RepositoryResult.Failure>(data.tasks.tasks(TaskScope.ALL)).kind,
            assertIs<RepositoryResult.Failure>(data.catalog.projects()).kind,
            assertIs<RepositoryResult.Failure>(data.details.load(ItemKind.TASK, "x")).kind,
        )
        assertEquals(List(3) { FailureKind.UNAUTHORIZED }, kinds)
    }
}
