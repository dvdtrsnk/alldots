package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.TraceOutcome
import io.ktor.http.HttpMethod
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.decodeFromJsonElement
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

private const val GONE = "11111111-0000-4000-8000-00000000d0d0"
private const val STAYS = "11111111-0000-4000-8000-0000000057a1"
private const val NAME = "Vanished"
private const val SPACE_ITEM = "11111111-0000-4000-8000-00000000bee1"

private fun read(path: String, space: String? = SPACE_A) = ApiRequest(HttpMethod.Get, path, space = space)

private fun query(path: String) = ApiRequest(HttpMethod.Post, path, body = "{}", space = SPACE_A)

/** An answer of [path] that carries [GONE] in [field], and whether that field names an item there. */
private class IdField(val field: String, val path: String, val body: String, val item: Boolean)

private const val TIMELINE = "/api/calendar/timeline"
private const val AGENDA = "/api/calendar/agenda"
private const val QUERY = "/api/databases/tasks/query"
private const val ONE = "/api/items/$STAYS"
private const val APPROVAL = "/api/approval-requests/$STAYS"

private fun entries(entry: String) = """{"items":[$entry]}"""

private fun row(rest: String) = """{"id":"$STAYS","databaseId":"tasks",$rest}"""

/** A value directly in `properties`, in a row of a list and in the answer about the item. */
private fun direct(key: String, database: String = "tasks"): List<IdField> {
    val row = """{"id":"$STAYS","databaseId":"$database","properties":{"name":"Kept","$key":"$GONE"},""" +
        """"relations":{}}"""
    return listOf(
        IdField("properties.$key of a row of $database", QUERY, entries(row), item = false),
        IdField("properties.$key of an item of $database", ONE, row, item = false),
    )
}

private fun named(field: String, path: String, body: String) = IdField(field, path, body, item = true)

/** Every field a kept answer carries an id in, in the shape the server writes it. */
private val ID_TABLE: List<IdField> = buildList {
    val day = """"id":"$STAYS@2026-12-01","seriesId":"$GONE","title":"Standup""""
    add(named("seriesId of an event of the timeline", TIMELINE, entries("""{"kind":"event",$day}""")))
    add(named("seriesId of an event of the agenda", AGENDA, entries("""{"kind":"event",$day}""")))
    add(IdField("seriesId of a task of the timeline", TIMELINE, entries("""{"kind":"task",$day}"""), false))
    add(IdField("seriesId of a task of the agenda", AGENDA, entries("""{"kind":"task",$day}"""), false))
    addAll(direct("seriesId"))
    addAll(direct("seriesId", database = "events"))
    listOf("note", "itemId", "taskId", "personId", "transcriptId", "eventId", "id").forEach { addAll(direct(it)) }
    val log = """"properties":{"sinceTime":{"log":[{"day":"2026-12-01","eventId":"$GONE","eventName":"$NAME"}]}}"""
    add(named("sinceTime.log of a row", QUERY, entries(row(log))))
    add(named("sinceTime.log of an item", ONE, row(log)))
    val sent = """"arguments":{"itemId":"$GONE","id":"$GONE","kind":"event","seriesId":"$GONE",""" +
        """"rows":[{"itemId":"$GONE"}],"project":{"id":"$GONE"},"taskId":"$GONE"}"""
    add(IdField("arguments of an approval", APPROVAL, """{"id":"$STAYS","toolName":"mcp",$sent}""", false))
    val source = """{"itemId":"$GONE","propertyKey":"company","sourceName":"$NAME"}"""
    val links = """"properties":{},"links":{"company":{"sources":[$source]}}"""
    add(named("links sources itemId", ONE, row(links)))
    add(named("breaksLinks itemId", APPROVAL, """{"id":"$STAYS","breaksLinks":[$source]}"""))
    add(named("endsInheritance itemId", APPROVAL, """{"id":"$STAYS","endsInheritance":[$source]}"""))
    add(named("taskId of a trace", TIMELINE, entries("""{"kind":"trace","id":"trace:x","taskId":"$GONE"}""")))
    add(named("taskId of the tasks of an event", "/api/events/$STAYS/tasks", """[{"taskId":"$GONE"}]"""))
    add(named("taskId of the tasks of an entry", TIMELINE, entries("""{"tasks":[{"taskId":"$GONE"}]}""")))
    val actions = "/api/events/$STAYS/transcript-action-items"
    add(named("taskId of an action item", actions, """[{"id":1,"taskId":"$GONE"}]"""))
    add(named("transcriptId", actions, """[{"id":1,"transcriptId":"$GONE"}]"""))
    add(named("eventId of the tasks of an event", "/api/events/$STAYS/tasks", """[{"eventId":"$GONE"}]"""))
    add(named("personId of a birthday", TIMELINE, entries("""{"kind":"birthday","personId":"$GONE"}""")))
    val recording = "/api/transcripts/$STAYS"
    add(named("personId of a speaker", recording, """{"id":"$STAYS","speakers":[{"personId":"$GONE"}]}"""))
    listOf("project", "company", "event", "hostEvent", "outcome").forEach { key ->
        add(named("$key id", recording, """{"id":"$STAYS","$key":{"id":"$GONE","name":"$NAME"}}"""))
    }
    add(named("people id", recording, """{"id":"$STAYS","people":[{"id":"$GONE","name":"$NAME"}]}"""))
    val relations = """"properties":{},"relations":{"parent":[{"id":"$GONE","title":"$NAME"}]}"""
    add(named("relations id", ONE, row(relations)))
    val derived = """"properties":{},"derived":{"company":{"values":[{"id":"$GONE"}]}}"""
    add(named("derived company id", ONE, row(derived)))
    val facets = "/api/databases/tasks/facets"
    fun facet(choice: String) = """{"facets":[{"property":"p","values":[$choice]}]}"""
    add(named("value of a relation facet", facets, facet("""{"value":"$GONE","label":"$NAME","count":1}""")))
    add(IdField("value of a member facet", facets, facet("""{"value":"$GONE","count":1}"""), false))
}

@OptIn(ExperimentalCoroutinesApi::class)
class RemovedItemTest : QueueReplayFixture() {
    private suspend fun OfflineLayer.keep(request: ApiRequest, body: String) =
        read(QUEUE_SESSION, request) { success(body) }

    private suspend fun OfflineLayer.kept(request: ApiRequest): String? =
        store.answers.answer(account, request.key())?.body

    @Test fun `only a field that is an item names one`() {
        for (case in ID_TABLE) {
            assertEquals(case.item, GONE in itemsNamedIn(case.body, case.path), case.field)
        }
    }

    @Test fun `a gone id leaves a field that is not an item as it is`() {
        for (case in ID_TABLE) {
            val left = leftWithout(case.path, case.body, GONE)

            assertEquals(!case.item, left == Left.Unchanged, case.field)
        }
    }

    @Test fun `a row settles the series of an event and not of a task`() {
        for ((kind, settled) in listOf("event" to true, "task" to false)) {
            val body = entries("""{"kind":"$kind","id":"$STAYS@2026-12-01","seriesId":"$GONE"}""")

            assertEquals(settled, GONE in rowsOf(body), kind)
        }
    }

    @Test fun `the arguments of an approval stay while the rest of it loses a gone item`() {
        val arguments = """"arguments":{"itemId":"$GONE","ids":["$GONE"]}"""
        val body = """{"id":"$STAYS",$arguments,"breaksLinks":[{"itemId":"$GONE"}]}"""

        val left = leftWithout(APPROVAL, body, GONE)

        assertEquals("""{"id":"$STAYS","breaksLinks":[],$arguments}""", assertIs<Left.Rewritten>(left).body)
    }

    @Test fun `a gone subproject and person leave every name of them and the lists keep their rows`() = runTest {
        val layer = layer()
        var told = 0
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler), CoroutineStart.UNDISPATCHED) {
            layer.keptMayHaveChanged.collect { told += 1 }
        }
        val project = """{"id":"$GONE","name":"$NAME","color":null}"""
        val target = """[{"id":"$GONE","title":"$NAME"}]"""
        val lists = listOf(
            read("/api/calendar/timeline") to
                """{"items":[{"kind":"task","id":"$STAYS","title":"Kept","project":$project},""" +
                """{"kind":"birthday","id":"birthday:$GONE:2026","personId":"$GONE","title":"$NAME"}]}""",
            query("/api/databases/tasks/query") to
                """{"items":[{"id":"$STAYS","databaseId":"tasks","properties":{},""" +
                """"relations":{"project":$target}}]}""",
        )
        val others = listOf(
            query("/api/databases/tasks/facets") to
                """{"facets":[{"property":"project","values":[{"value":"$GONE","label":"$NAME","count":1}]}]}""",
            read("/api/transcripts/$STAYS") to
                """{"id":"$STAYS","context":{"people":[{"personId":"$GONE","name":"$NAME"}]}}""",
        )
        (lists + others).forEach { (request, body) -> layer.keep(request, body) }
        runCurrent()
        val before = told

        layer.removeItem(account, GONE, SPACE_A)
        runCurrent()

        lists.forEach { (request, _) ->
            val body = checkNotNull(layer.kept(request)) { request.path }
            assertTrue(STAYS in body && NAME !in body, body)
        }
        (lists + others).forEach { (request, _) -> assertTrue(NAME !in layer.kept(request).orEmpty()) }
        assertTrue(told > before, "the reminders are not told to plan again")
    }

    @Test fun `a row about a gone task or person leaves a list, a thing that only refers to one stays`() {
        // Every element of a list that names a task or a person, as the server writes them today: all are rows about
        // it. The last two are things of their own, which only refer to it.
        val cases = listOf(
            """{"kind":"trace","id":"trace:$GONE:2026-12-01","taskId":"$GONE","day":"2026-12-01"}""" to null,
            """{"kind":"birthday","id":"birthday:$GONE:2026","personId":"$GONE","personName":"$NAME"}""" to null,
            """{"taskId":"$GONE","title":"$NAME","state":{}}""" to null,
            """{"kind":"event","id":"$STAYS","title":"Kept","taskId":"$GONE"}""" to
                """{"kind":"event","id":"$STAYS","title":"Kept"}""",
            """{"id":"$STAYS","title":"Kept","personId":"$GONE","personName":"$NAME"}""" to
                """{"id":"$STAYS","title":"Kept"}""",
            """{"kind":"event","id":"$STAYS","tasks":[{"taskId":"$GONE","title":"$NAME","state":{}}]}""" to
                """{"kind":"event","id":"$STAYS","tasks":[]}""",
        )
        for ((element, left) in cases) {
            val body = """{"items":[$element]}"""

            val outcome = leftWithout("/api/calendar/timeline", body, GONE)

            assertEquals("""{"items":[${left.orEmpty()}]}""", assertIs<Left.Rewritten>(outcome).body, element)
        }
    }

    @Test fun `a trace whose task moved into a gone event is still shown, without the title of the event`() {
        val trace = """{"kind":"trace","id":"trace:$STAYS:2026-12-01","taskId":"$STAYS","day":"2026-12-01",""" +
            """"outcome":{"kind":"movedToEvent","id":"$GONE","title":"$NAME"}}"""

        val outcome = leftWithout("/api/calendar/timeline", """{"items":[$trace]}""", GONE)

        val body = assertIs<Left.Rewritten>(outcome).body
        val left = checkNotNull(parseJsonObject(body)?.get("items") as? JsonArray).single()
        val entry = Json { ignoreUnknownKeys = true }.decodeFromJsonElement<TimelineEntryDto>(left)
        assertEquals(TraceOutcome.MOVED_TO_EVENT, entry.toTrace(emptyMap())?.trace)
        assertTrue(GONE !in body && NAME !in body, body)
    }

    @Test fun `a task whose own answer goes with an event of its log opens from its row in a list`() = runTest {
        val layer = layer()
        val log = """"sinceTime":{"log":[{"day":"2026-12-01","eventId":"$GONE","eventName":"$NAME"}]}"""
        val task = """{"id":"$STAYS","databaseId":"tasks","properties":{"name":"Kept",$log}}"""
        val own = read(ONE)
        layer.keep(own, task)
        layer.keep(query(QUERY), entries(task))

        layer.removeItem(account, GONE, SPACE_A)
        offline(layer)

        assertEquals(null, layer.kept(own))
        val opened = assertIs<ApiResponse.Success>(layer.read(QUEUE_SESSION, own) { UNANSWERED })
        assertTrue("Kept" in opened.body && GONE !in opened.body, opened.body)
    }

    @Test fun `the schema and the list of databases stay whatever they name`() = runTest {
        val layer = layer()
        val kept = listOf(read("/api/schema"), read("/api/databases"))
        kept.forEach { layer.keep(it, """{"databases":[{"databaseId":"tasks","defaultItem":"$GONE"}]}""") }

        layer.removeItem(account, GONE, SPACE_A)

        kept.forEach { assertTrue(layer.kept(it) != null, it.path) }
    }

    @Test fun `an acknowledged write of a gone item is forgotten`() = runTest {
        val layer = layer()
        layer.write(patch.copy(space = SPACE_A))
        layer.writes.attach(FakeSender(account))
        runCurrent()
        assertEquals(1, layer.queued().settled.size)

        layer.removeItem(account, "i1", SPACE_A)

        assertTrue(layer.queued().settled.isEmpty())
    }

    @Test fun `the people of an entry and the recording of a proposal are named items`() {
        val body = """[{"id":"$STAYS","transcriptId":"$GONE","people":[{"id":"$SPACE_ITEM","name":"$NAME"}]}]"""

        assertEquals(setOf(GONE, SPACE_ITEM), itemsNamedIn(body))
    }

    @Test fun `an answer that is a list at its root and still holds a gone id goes`() = runTest {
        val layer = layer()
        val request = read("/api/events/$STAYS/transcript-action-items")
        layer.keep(request, """[{"id":1,"transcriptId":"$GONE","text":"$NAME"}]""")

        layer.removeItem(account, GONE, SPACE_A)

        assertEquals(null, layer.kept(request))
    }

    @Test fun `a name of a gone event goes from a recording and from the history of a task, which stay`() {
        val event = """"event":{"id":"$GONE","name":"$NAME"}"""
        val cases = listOf(
            Triple(
                "/api/transcripts",
                """{"transcripts":[{"id":"$STAYS","displayName":"$NAME","suggestedName":null,$event}]}""",
                """{"transcripts":[{"id":"$STAYS","displayName":"","suggestedName":null}]}""",
            ),
            Triple(
                "/api/transcripts/$STAYS",
                """{"id":"$STAYS","displayName":"Own","suggestedName":"$NAME",$event}""",
                """{"id":"$STAYS","displayName":"Own","suggestedName":""}""",
            ),
            Triple(
                "/api/databases/tasks/query",
                """{"items":[{"id":"$STAYS","properties":{"sinceTime":{"log":[""" +
                    """{"day":"2026-12-01","eventId":"$GONE","eventName":"$NAME"}]}}}]}""",
                """{"items":[{"id":"$STAYS","properties":{"sinceTime":{"log":[{"day":"2026-12-01"}]}}}]}""",
            ),
        )
        for ((path, body, left) in cases) {
            assertEquals(left, assertIs<Left.Rewritten>(leftWithout(path, body, GONE)).body, path)
        }
    }

    @Test fun `acknowledged writes of a gone recording or event attendance are forgotten`() = runTest {
        val writes = listOf(
            ApiRequest(HttpMethod.Put, "/api/transcripts/$GONE/speakers/1", body = """{"personId":null}"""),
            ApiRequest(HttpMethod.Post, "/api/calendar/events/$GONE/attendance/respond", body = """{"a":1}"""),
        )
        for (request in writes) {
            val layer = layer()
            layer.write(request.copy(space = SPACE_A))
            layer.writes.attach(FakeSender(account))
            runCurrent()
            assertEquals(1, layer.queued().settled.size, request.path)

            layer.removeItem(account, GONE, SPACE_A)

            assertTrue(layer.queued().settled.isEmpty(), request.path)
            layer.clear()
        }
    }

    @Test fun `a choice of a facet names its item, a choice that is a key does not`() {
        val body = """{"facets":[{"property":"project","values":[{"value":"$GONE","label":"$NAME","count":1},""" +
            """{"value":"done","label":"Done","count":2}]}]}"""

        assertEquals(setOf(GONE), itemsNamedIn(body))
    }

    @Test fun `a 404 of an item the device made and has not sent leaves its page and text`() = runTest {
        val layer = layer()
        layer.write(create.copy(space = SPACE_A))
        val made = checkNotNull(layer.queued().writes.single().newId)
        layer.store.pages.keep(account, KeptPage(made, null, null, "Typed", SPACE_A))

        layer.removeItem(account, made, SPACE_A)

        assertEquals("Typed", layer.store.pages.page(account, made, SPACE_A)?.local)
        assertTrue(layer.queued().failures.isEmpty())
    }

    @Test fun `a waiting change of a value of a gone item is listed once after the replay`() = runTest {
        val layer = layer()
        layer.write(patch.copy(space = SPACE_A))
        layer.removeItem(account, "i1", SPACE_A)
        assertEquals(1, layer.queued().writes.size)

        layer.writes.attach(
            FakeSender(account).apply { answer = { failure(404, FailureKind.NOT_FOUND) } },
        )
        runCurrent()

        assertTrue(layer.queued().writes.isEmpty())
        assertEquals(1, layer.queued().failures.size)
    }

    @Test fun `an answer asked for before the removal and arriving after it is not kept`() = runTest {
        val layer = layer()
        val answer = CompletableDeferred<ApiResponse>()
        val request = query("/api/databases/tasks/query")
        val reading = async { layer.read(QUEUE_SESSION, request) { answer.await() } }
        runCurrent()

        layer.removeItem(account, GONE, SPACE_A)
        answer.complete(success("""{"items":[{"id":"$GONE","properties":{"name":"$NAME"}}]}"""))

        assertIs<ApiResponse.Success>(reading.await())
        assertEquals(null, layer.kept(request))
    }

    @Test fun `a list read a moment ago is read from the server again after a removal`() = runTest {
        val layer = layer()
        val request = read("/api/calendar/timeline")
        val body = """{"items":[{"kind":"task","id":"$STAYS","eventName":"$NAME"}]}"""
        layer.keep(request, body)
        layer.keep(read("/api/items/$GONE"), """{"id":"$GONE"}""")
        var asked = 0
        val open = suspend {
            layer.read(QUEUE_SESSION, request) { success(body).also { asked += 1 } }
            runCurrent()
        }
        open()
        assertEquals(0, asked, "a fresh answer is given without a request")

        layer.removeItem(account, GONE, SPACE_A)
        open()

        assertEquals(1, asked)
    }

    @Test fun `a deleted item stays in the kept trash list`() = runTest {
        val layer = layer()
        val request = read("/api/trash/items")
        val body = """{"items":[{"id":"$GONE","title":"$NAME"}]}"""
        layer.keep(request, body)

        layer.removeItem(account, GONE, SPACE_A)

        assertEquals(body, layer.kept(request))
    }
}
