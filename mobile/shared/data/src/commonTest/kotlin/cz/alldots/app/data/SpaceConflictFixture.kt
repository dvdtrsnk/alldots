package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.InMemorySessionStorage
import cz.alldots.app.core.ItemKind
import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CalendarEntry
import cz.alldots.app.domain.CalendarEntryKind
import cz.alldots.app.domain.CalendarSchedule
import cz.alldots.app.domain.ChangeKind
import cz.alldots.app.domain.ClockTime
import cz.alldots.app.domain.ItemChange
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.WorkItem
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.MockEngineConfig
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.toByteArray
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.Url
import io.ktor.http.headersOf
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.assertIs
import kotlin.test.assertTrue
import kotlin.time.Duration.Companion.minutes

internal const val CONFLICT_ITEM = "i1"
internal const val CONFLICT_PATH = "/api/items/$CONFLICT_ITEM"
internal const val OCCURRENCE_PATH = "/api/events/series/series-1/occurrences/2026-11-23"
internal const val TASK_OCCURRENCE_PATH = "/api/tasks/series/series-1/occurrences/2026-11-23"
internal const val SERIES_PATH = "/api/items/series-1"
internal const val IN_SPACE = "/api/spaces/$SPACE_A"
internal const val CONFLICT_EVENT = "ev1"
private val PROJECT_EDGES = listOf("p1", "p2", "p3", "p4").map { "$CONFLICT_PATH/relations/project/$it" }
internal const val CONFLICT_SCHEMA = """{"tenant":{"timezone":"UTC","today":"2026-11-23"},"databases":[
    {"databaseId":"db-task","key":"tasks","name":"Tasks","properties":[
      {"id":"p1","key":"name","type":"title","name":"Name","owner":"user","filterable":false,"config":{}},
      {"id":"p2","key":"notifications","type":"checkbox","name":"Notify","owner":"user","filterable":false,
       "personal":true,"config":{}},
      {"id":"p3","key":"date","type":"date","name":"Date","owner":"user","filterable":true,"config":{}},
      {"id":"p4","key":"status","type":"select","name":"Status","owner":"user","filterable":true,"config":{},
       "options":[{"key":"done","label":"Done"},{"key":"wontDo","label":"Won't do"}]},
      {"id":"p8","key":"timeFrom","type":"time","name":"Starts","owner":"user","filterable":false,"config":{}},
      {"id":"p5","key":"project","type":"relation","name":"Project","owner":"user","filterable":true,"config":{}},
      {"id":"p6","key":"assignees","type":"member","name":"Assigned to","owner":"user","filterable":true,"config":{}},
      {"id":"p7","key":"recurrence","type":"json","name":"Repeat","owner":"system","filterable":false,"config":{}},
      {"id":"p9","key":"description","type":"longText","name":"Notes","owner":"user","filterable":false,"config":{}},
      {"id":"p10","key":"place","type":"longText","name":"Place","owner":"user","filterable":false,"config":{}}
    ]},
    {"databaseId":"db-event","key":"events","name":"Events","properties":[
      {"id":"e1","key":"name","type":"title","name":"Name","owner":"user","filterable":false,"config":{}}]}]}"""

/**
 * The server of one item, of a space or of the person's own tenant: it refuses a `PATCH` against another version than
 * the item has and, of the other writes, those that name a version (`ifVersion`, of a repetition and of a page's title)
 * or a target (`expectedTargetItemId`, of a relation) it no longer has. [edit] and [pickProject] are the writes of
 * another member.
 */
internal class SpaceItemServer {
    var reachable = true
    var gone = false
    var role = "editor"

    /** The next write is stored, but its answer does not reach the device. */
    var loseNextAnswer = false
    var version = 1

    /** Gives an event without an end the one the server gives it, as `deriveEventTimeProperties` does. */
    var fillsEnd = false

    /** The database the item is of: the tasks, or one the night does not touch. */
    var database = "db-task"

    /** Whether the occurrence the calendar shows is stored already, by the device or by another member. */
    var occurrenceStored = false

    /** The next read of the task is answered only when this is complete. */
    var readHeld: CompletableDeferred<Unit>? = null

    /** The repeating event the item is a stored occurrence of. */
    val series = mutableMapOf<String, JsonElement>(
        "name" to JsonPrimitive("Plan"),
        "date" to JsonPrimitive("2026-11-23"),
        "timeFrom" to JsonPrimitive("09:00"),
    )
    var seriesVersion = 1

    fun seriesText(key: String): String? = series[key]?.jsonPrimitive?.contentOrNull

    /** Another member changes the series. */
    fun editSeries(vararg changes: Pair<String, String>) {
        changes.forEach { (key, value) -> series[key] = JsonPrimitive(value) }
        seriesVersion += 1
    }

    /** Answers a server error to a write whose body this accepts. */
    var failing: (String) -> Boolean = { false }
    val values = mutableMapOf<String, JsonElement>(
        "name" to JsonPrimitive("Plan"),
        "status" to JsonPrimitive("notDone"),
        "date" to JsonPrimitive("2026-11-23"),
        "timeFrom" to JsonPrimitive("09:00"),
        "description" to JsonPrimitive("Old"),
        "title" to JsonPrimitive("Plan"),
    )
    var project: String? = "p1"
    val writes = mutableListOf<String>()

    /** The bodies of [writes], as they came. */
    val bodies = mutableListOf<String>()

    fun text(key: String): String? = values[key]?.jsonPrimitive?.contentOrNull

    fun preset(): String? = values["recurrence"]?.jsonObject?.get("preset")?.jsonPrimitive?.contentOrNull

    fun edit(vararg changes: Pair<String, String>) {
        changes.forEach { (key, value) -> values[key] = JsonPrimitive(value) }
        version += 1
    }

    fun pickProject(id: String) {
        project = id
    }

    /** Another member sets the repetition to [preset]. */
    fun repeat(preset: String) {
        values["recurrence"] = recurrence(preset)
        version += 1
    }

    /** Another member assigns the item to [userIds]. */
    fun assign(vararg userIds: String) {
        values["assignees"] = JsonArray(userIds.map(::JsonPrimitive))
        version += 1
    }

    /** The item as the real server answers it: with its relations only when the read asks for them. */
    private fun item(relations: Boolean = false): String {
        val target = project?.let { """{"id":"$it","title":"Project $it","databaseKey":"projects"}""" }.orEmpty()
        val included = if (relations) """"relations":{"project":[$target]},""" else ""
        return """{"id":"$CONFLICT_ITEM","databaseId":"$database","version":"$version",""" +
            """"properties":${JsonObject(values)},$included"links":{}}"""
    }

    /** Makes the item a stored occurrence of the event `series-1`. */
    fun becomeOccurrence() {
        values["seriesId"] = JsonPrimitive("series-1")
        values["occurrenceDate"] = JsonPrimitive("2026-11-23")
    }

    private fun series() = """{"id":"series-1","databaseId":"db-event","version":"$seriesVersion",""" +
        """"properties":${JsonObject(series)},"links":{}}"""

    /** Splits the series before its first occurrence, which only moves it and its stored occurrence to the day named. */
    private fun split(body: JsonObject): Pair<HttpStatusCode, String> {
        body["to"]?.let {
            if (series["endDate"] == series["date"]) series["endDate"] = it
            series["date"] = it
            seriesVersion += 1
            if ("seriesId" in values) moveOccurrence(it.jsonPrimitive.content)
        }
        return HttpStatusCode.OK to series()
    }

    /** The split moves a stored occurrence as a whole. */
    private fun moveOccurrence(day: String) {
        val shift = daysBetween(text("date"), day)
        val end = text("endDate")?.let(CalendarDay::parse)?.plusDays(shift)?.toString()
        edit(*listOfNotNull("date" to day, end?.let { "endDate" to it }).toTypedArray())
    }

    private fun patchSeries(body: JsonObject): Pair<HttpStatusCode, String> {
        if (body["ifVersion"]?.jsonPrimitive?.contentOrNull != "$seriesVersion") return conflict
        series += body.getValue("properties").jsonObject
        seriesVersion += 1
        return HttpStatusCode.OK to series()
    }

    fun answer(method: HttpMethod, url: Url, path: String, body: String): Pair<HttpStatusCode, String> {
        val reads = method == HttpMethod.Get
        if (!reads) {
            writes += "${method.value} $path"
            bodies += body
        }
        return ofSpace(path) ?: when {
            gone -> refusal(HttpStatusCode.NotFound, "not_found")
            reads && path == CONFLICT_PATH -> read(url)
            reads && path == SERIES_PATH -> HttpStatusCode.OK to series()
            reads -> refusal(HttpStatusCode.NotFound, "not_found")
            failing(body) -> refusal(HttpStatusCode.ServiceUnavailable, "unavailable")
            role == "viewer" -> refusal(HttpStatusCode.Forbidden, "space_read_only")
            path in PROJECT_EDGES -> unrelate(path)
            else -> written(method, url, path, if (body.isEmpty()) null else Json.parseToJsonElement(body).jsonObject)
        }
    }

    /** What is read of the space itself, whatever became of the item. */
    private fun ofSpace(path: String): Pair<HttpStatusCode, String>? = when (path) {
        "/api/spaces" ->
            """{"spaces":[{"id":"$SPACE_A","role":"$role","timezone":"UTC","name":"S","locale":"en",""" +
                """"project":{"id":"p-$SPACE_A","name":"S"}}]}"""
        "/api/schema" -> CONFLICT_SCHEMA
        "/api/items/p4" ->
            """{"id":"p4","databaseId":"db-project","version":"1","properties":{"name":"Kept project"},"links":{}}"""
        "/api/calendar/timeline" ->
            """{"items":[{"kind":"task","id":"$CONFLICT_ITEM","title":"Plan","date":"${text("date")}",""" +
                """"timeFrom":"${text("timeFrom")}","version":"$version"}]}"""
        "/api/spaces/$SPACE_A/members" ->
            """{"members":[{"userId":"u1","displayName":"Eva","email":"e@s.example","role":"editor",""" +
                """"state":"active"}]}"""
        else -> null
    }?.let { HttpStatusCode.OK to it }

    private fun storeOccurrence(ofTask: Boolean): Pair<HttpStatusCode, String> {
        val status = if (occurrenceStored) HttpStatusCode.OK else HttpStatusCode.Created
        occurrenceStored = true
        // A stored occurrence of a task gets none of the relations its series is shown with.
        if (ofTask) project = null
        return status to item()
    }

    private fun written(method: HttpMethod, url: Url, path: String, sent: JsonObject?): Pair<HttpStatusCode, String> {
        val body = sent ?: JsonObject(emptyMap())
        return when (path) {
            CONFLICT_PATH -> patch(body).also { check(method == HttpMethod.Patch) }
            SERIES_PATH -> patchSeries(body)
            "/api/events/series/series-1/split" -> split(body)
            "$CONFLICT_PATH/relations/project" -> relate(body)
            "/api/tasks/$CONFLICT_ITEM/recurrence" -> repeat(sent, url.parameters["ifVersion"])
            "$CONFLICT_PATH/page/title" -> retitle(body)
            "/api/tasks/$CONFLICT_ITEM/completed-in-event/$CONFLICT_EVENT" -> completeInEvent(body)
            "/api/databases/db-project/items" ->
                HttpStatusCode.Created to
                    """{"id":"p-server","databaseId":"db-project","version":"1",""" +
                    """"properties":{"name":"New"},"links":{}}"""
            "/api/databases/db-task/items" -> HttpStatusCode.Created to item()
            OCCURRENCE_PATH, TASK_OCCURRENCE_PATH -> storeOccurrence(ofTask = path == TASK_OCCURRENCE_PATH)
            else -> error("Unexpected $method $path")
        }
    }

    /** Every relation of an item is more than the server expands at a time, so a read names the ones it wants. */
    private fun read(url: Url): Pair<HttpStatusCode, String> {
        val relations = "relations" in url.parameters["include"].orEmpty()
        val named = url.parameters.names().any { it.startsWith("relations.") }
        if (relations && !named) return refusal(HttpStatusCode.BadRequest, "invalid")
        return HttpStatusCode.OK to item(relations)
    }

    private val conflict get() = refusal(HttpStatusCode.Conflict, "version_conflict")

    private fun stale(ifVersion: String?) = ifVersion != null && ifVersion != "$version"

    /** Takes the project the [path] ends with away; another one stays. */
    private fun unrelate(path: String): Pair<HttpStatusCode, String> {
        if (path.endsWith("/$project")) project = null
        return HttpStatusCode.NoContent to ""
    }

    private fun relate(body: JsonObject): Pair<HttpStatusCode, String> {
        val target = body.getValue("targetItemId").jsonPrimitive.contentOrNull
        val expected = body["expectedTargetItemId"]?.jsonPrimitive
        if (expected != null && expected.contentOrNull != project && target != project) return conflict
        project = target
        return HttpStatusCode.OK to "{}"
    }

    /** Stores a repetition as the real server does: `{preset}` with its mode and rule. */
    private fun repeat(body: JsonObject?, ifVersion: String?): Pair<HttpStatusCode, String> {
        if (stale(body?.get("ifVersion")?.jsonPrimitive?.contentOrNull ?: ifVersion)) return conflict
        val preset = body?.get("preset")?.jsonPrimitive?.contentOrNull
        values["recurrence"] = if (body == null) JsonNull else recurrence(preset)
        version += 1
        return HttpStatusCode.OK to item()
    }

    /** Closes the task in the event as the real route does, which refuses any field but `status`. */
    private fun completeInEvent(body: JsonObject): Pair<HttpStatusCode, String> {
        val status = body["status"]?.jsonPrimitive?.contentOrNull ?: "done"
        if (body.keys.any { it != "status" } || status !in listOf("done", "wontDo")) {
            return refusal(HttpStatusCode.BadRequest, "invalid")
        }
        edit("status" to status)
        return HttpStatusCode.OK to """{"tasks":[]}"""
    }

    private fun retitle(body: JsonObject): Pair<HttpStatusCode, String> {
        if (stale(body["ifVersion"]?.jsonPrimitive?.contentOrNull)) return conflict
        edit("title" to body.getValue("title").jsonPrimitive.content)
        return HttpStatusCode.OK to """{"pageItemId":"$CONFLICT_ITEM","title":"${text("title")}"}"""
    }

    /** Gives the series the rule it repeats by, every day. */
    fun repeatSeries() {
        val days = listOf("mon", "tue", "wed", "thu", "fri", "sat", "sun").map(::JsonPrimitive)
        series["recurrence"] = JsonObject(mapOf("kind" to JsonPrimitive("weekdays"), "days" to JsonArray(days)))
    }

    fun recurrence(preset: String?): JsonElement =
        Json.parseToJsonElement("""{"preset":"$preset","mode":"fixed","rule":{"unit":"$preset","interval":1}}""")

    private fun patch(body: JsonObject): Pair<HttpStatusCode, String> {
        if (body["ifVersion"]?.jsonPrimitive?.contentOrNull != "$version") return conflict
        body.getValue("properties").jsonObject.forEach { (key, value) ->
            // The times of an event with a zone of its own are sent on the clock of the space and stored on its own.
            val own = key == "timeFrom" && values["timeZone"] != null
            values[key] = if (own) JsonPrimitive("09:00") else value
        }
        if (fillsEnd) values["timeTo"] = JsonPrimitive("23:00")
        version += 1
        return HttpStatusCode.OK to item()
    }

    private fun refusal(status: HttpStatusCode, code: String) =
        status to """{"error":{"code":"$code","message":"No"}}"""
}

/**
 * A device of a member of a space, with the repositories of its screens and the real queue, and a server on which another
 * member changes the same item.
 */
@OptIn(ExperimentalCoroutinesApi::class)
open class SpaceConflictFixture : QueueReplayFixture() {
    internal val server = SpaceItemServer()

    private fun TestScope.api(layer: OfflineLayer): AuthenticatedApi {
        val config = MockEngineConfig()
        config.dispatcher = StandardTestDispatcher(testScheduler)
        config.addHandler { request ->
            check(server.reachable) { "no network" }
            val asked = request.url.encodedPath
            val path = if (asked.endsWith("/members")) asked else asked.removePrefix(IN_SPACE)
            if (request.method == HttpMethod.Get && path == CONFLICT_PATH) server.readHeld?.await()
            val before = server.writes.size
            val body = request.body.toByteArray().decodeToString()
            val (status, answer) = server.answer(request.method, request.url, path, body)
            if (server.loseNextAnswer && server.writes.size > before) {
                server.loseNextAnswer = false
                error("the answer is lost")
            }
            respond(answer, status, headersOf(HttpHeaders.ContentType, "application/json"))
        }
        val storage = InMemorySessionStorage().apply { save(QUEUE_SESSION) }
        return AuthenticatedApi(ApiClient(MockEngine(config)), storage, offline = layer) {}
    }

    /** The device of the person, which has read the task and lost its connection. */
    internal inner class Device(private val scope: TestScope, inSpace: Boolean = true) {
        val layer = scope.layer()
        private val own = scope.api(layer)
        private val tenant: AuthenticatedApi = if (inSpace) own.inSpace(SPACE_A) else own
        private val repository = WorkData(tenant).details
        val calendar = HttpCalendarRepository(tenant, CalendarChanges())
        val pages = HttpNotePageRepository(tenant, HttpJournalRepository(tenant))
        val lists = HttpCollectionReads(tenant)
        val table = HttpCollectionWrites(tenant, lists)
        private val rows = ItemWrites(tenant)

        /** Makes the task as a new row of a table. */
        suspend fun createRow(): ItemDto =
            assertIs<RepositoryResult.Content<ItemDto>>(
                rows.create("db-task", JsonObject(mapOf("name" to JsonPrimitive("Plan")))),
            ).value

        /** Edits the task as a row of a table does: against the version of the answer to the edit before it. */
        suspend fun editRow(version: String, key: String, value: String, id: String = CONFLICT_ITEM): String {
            val sent = rows.patch(id, JsonObject(mapOf(key to JsonPrimitive(value))), version)
            return assertIs<RepositoryResult.Content<ItemDto>>(sent).value.version
        }

        suspend fun read(): WorkItem =
            assertIs<RepositoryResult.Content<WorkItem>>(repository.load(ItemKind.TASK, CONFLICT_ITEM)).value

        /** Reads the task again after the server told of a change, with what still waits laid over the answer. */
        suspend fun readAgain(): WorkItem {
            layer.wrote()
            return read()
        }

        /** Makes [change] to [item] and answers what the sheet shows then. */
        suspend fun change(item: WorkItem, change: ItemChange, over: ItemChange? = null): WorkItem =
            assertIs<RepositoryResult.Content<WorkItem>>(answerTo(item, change, over), "$change").value

        suspend fun answerTo(
            item: WorkItem,
            change: ItemChange,
            over: ItemChange? = null,
        ): RepositoryResult<WorkItem> = repository.update(item, change, over)

        /** Reads the stored occurrence of the repeating event as its sheet does. */
        suspend fun occurrence(): WorkItem =
            assertIs<RepositoryResult.Content<WorkItem>>(repository.load(ItemKind.EVENT, CONFLICT_ITEM)).value

        /** Makes [change] to the [item] and to the later occurrences of its series. */
        suspend fun changeFollowing(item: WorkItem, change: ItemChange, over: ItemChange? = null) {
            assertIs<RepositoryResult.Content<WorkItem>>(repository.updateFollowing(item, change, over))
        }

        /** Keeps the series, as the page of the event reads it. */
        suspend fun series(): WorkItem =
            assertIs<RepositoryResult.Content<WorkItem>>(repository.load(ItemKind.EVENT, "series-1")).value

        /** Makes a project of the space without waiting for the server, and answers its id. */
        suspend fun createProject(name: String): String =
            assertIs<RepositoryResult.Content<ItemDto>>(
                rows.create("db-project", JsonObject(mapOf("name" to JsonPrimitive(name)))),
            ).value.id

        /** Keeps the timeline of the space, which lists the task without its properties. */
        suspend fun timeline() {
            assertIs<ApiResponse.Success>(tenant.send(HttpMethod.Get, "/api/calendar/timeline"))
        }

        /** Keeps the members of the space, as its settings read them. */
        suspend fun members() {
            assertIs<ApiResponse.Success>(own.send(HttpMethod.Get, "/api/spaces/$SPACE_A/members"))
        }

        /** Keeps a project of the space, `p4`, as its page reads it. */
        suspend fun project() {
            assertIs<ApiResponse.Success>(tenant.send(HttpMethod.Get, "/api/items/p4"))
        }

        /** Keeps the schema of the space: its zone, and which database holds its tasks. */
        suspend fun schema() {
            tenant.send(HttpMethod.Get, "/api/schema")
        }

        fun disconnect() {
            server.reachable = false
        }

        /** The connection is back and everything that waits is sent. */
        suspend fun reconnect() {
            server.reachable = true
            layer.observed(success())
            layer.writes.replaySoon()
            scope.runCurrent()
            scope.advanceTimeBy(5.minutes)
            assertTrue(layer.queued().writes.isEmpty(), "still waiting: ${layer.queued().writes}")
        }

        /** What the refused changes did not write over another member's, the property, the own value and theirs. */
        suspend fun refusedValues(): List<Triple<String, String?, String?>> =
            layer.status.first().refused.flatMap { it.values }.map { Triple(it.property, it.mine, it.theirs) }

        suspend fun refused(): List<Pair<ChangeKind, FailureKind>> =
            layer.status.first().refused.map { it.kind to it.reason }

        suspend fun sendRefusedAgain() {
            layer.queued().failures.map { it.id }.forEach { layer.retry(it) }
            reconnect()
        }
    }

    internal val listed = listOf(ChangeKind.CHANGED to FailureKind.REJECTED)

    /** Reads the task, makes [change] without a connection, lets [meanwhile] happen, and reconnects. */
    internal suspend fun TestScope.offlineChange(
        change: ItemChange,
        inSpace: Boolean = true,
        meanwhile: SpaceItemServer.() -> Unit,
    ): Device = Device(this, inSpace).also { device ->
        device.schema()
        val item = device.read()
        device.disconnect()
        device.change(item, change)
        server.meanwhile()
        device.reconnect()
    }

    /** The task as the timeline of the calendar lists it, at [from] on the clock of the space. */
    internal fun entry(kind: CalendarEntryKind, from: ClockTime) = CalendarEntry(
        id = CONFLICT_ITEM,
        kind = kind,
        title = "Plan",
        calendarId = null,
        date = CalendarDay(2026, 11, 23),
        endDate = null,
        timeFrom = from,
        timeTo = null,
        effectiveTo = null,
        allDay = false,
        status = null,
        place = null,
        readOnly = false,
        version = "${server.version}",
    )

    /**
     * Drags the [entry] of the calendar to the next day without a connection while [meanwhile] happens, on a device that
     * did [before] with it: read the task, by default.
     */
    internal suspend fun TestScope.offlineDrag(
        entry: CalendarEntry,
        before: (suspend Device.() -> Unit)? = null,
        meanwhile: SpaceItemServer.() -> Unit,
    ): Device =
        Device(this).also { device ->
            if (before == null) device.read() else device.before()
            device.disconnect()
            val moved = CalendarSchedule(CalendarDay(2026, 11, 24), null, entry.timeFrom, null)
            assertIs<RepositoryResult.Content<Unit>>(device.calendar.reschedule(entry, moved))
            server.meanwhile()
            device.reconnect()
        }

    /** One occurrence of a repeating event that the timeline shows and that is not stored as far as the device knows. */
    internal fun occurrence() = entry(CalendarEntryKind.EVENT, ClockTime(9 * 60)).copy(
        id = "series-1@2026-11-23",
        readOnly = true,
        version = null,
        seriesId = "series-1",
        occurrenceDate = CalendarDay(2026, 11, 23),
    )

    /**
     * Changes the title of a stored occurrence and of the later ones, after
     * [meanwhile] happened to an open sheet of a device that did [before] first.
     */
    internal suspend fun TestScope.followingTitle(
        before: suspend Device.() -> Unit = {},
        meanwhile: SpaceItemServer.() -> Unit = {},
    ): Device {
        server.becomeOccurrence()
        return Device(this).also { device ->
            val sheet = device.occurrence()
            device.before()
            server.meanwhile()
            device.changeFollowing(sheet, ItemChange.Title("Mine"))
            device.reconnect()
        }
    }
}
