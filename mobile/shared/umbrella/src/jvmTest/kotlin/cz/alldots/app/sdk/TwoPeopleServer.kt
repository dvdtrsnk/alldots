package cz.alldots.app.sdk

import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.cio.CIO
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.request.receive
import io.ktor.server.response.header
import io.ktor.server.response.respondText
import io.ktor.server.routing.route
import io.ktor.server.routing.routing
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

internal const val BOTH_SPACE = "eeeeeeee-4444-4444-8444-eeeeeeeeeeee"
internal const val BOTH_PROJECT = "50000000-0000-4000-8000-000000000001"
internal const val FIRST_TASK = "50000000-0000-4000-8000-000000000002"
internal const val SECOND_TASK = "50000000-0000-4000-8000-000000000003"
internal const val NOTE = "50000000-0000-4000-8000-000000000004"
internal const val SUBPAGE = "50000000-0000-4000-8000-000000000005"
internal const val EVENT = "50000000-0000-4000-8000-000000000006"
internal const val SERIES = "50000000-0000-4000-8000-000000000007"
internal const val OWN_PERSON = "50000000-0000-4000-8000-000000000008"
internal const val PERSON_COPY = "50000000-0000-4000-8000-000000000009"
internal const val SLEEP_NIGHT = "2026-10-16"

private val ANY_SPACE = Regex("^/api/spaces/[^/]+(/api/.*)$")

private val SUBPAGE_LINE = Regex("""^\[[^]]*]\(alldots://page/([^)]+)\)$""")

/** The line of a page that is the subpage [SUBPAGE]. */
internal const val SUBPAGE_BLOCK = "[Inside](alldots://page/$SUBPAGE)"

private fun property(key: String, type: String, target: String? = null) =
    """{"id":"id-$key","key":"$key","name":"$key","type":"$type","config":""" +
        (target?.let { """{"targetDatabaseId":"$it"}""" } ?: "{}") + "}"

private fun database(id: String, key: String, vararg properties: String) =
    """{"id":"$id","databaseId":"$id","key":"$key","name":"$key","properties":[${properties.joinToString(",")}]}"""

private val DATABASES = listOf(
    database("db-projects", "projects", property("name", "title")),
    database("db-tasks", "tasks", property("name", "title"), property("project", "relation", "db-projects")),
    database("db-events", "events", property("name", "title"), property("people", "relation", "db-people")),
    database("db-people", "people", property("name", "title")),
    database("db-pages", "pages", property("name", "title")),
    database("db-settings", "sleepSettings"),
    database("db-plans", "sleepPlans"),
).joinToString(",")

private const val SETTINGS =
    """{"enabled":true,"showInCalendar":true,"muteSemp":false,"alarmSound":"piano","alarmSnooze":true,""" +
        """"goalMinutes":480,"prepReminder":true,"prepReminderMinutes":30,"systemActive":true}"""
private const val PLAN = """{"name":"Weekdays","wakeDays":["fri"],"bedTime":"23:00","wakeTime":"06:45","alarm":true}"""
private const val NIGHT = """{"night":"$SLEEP_NIGHT","planId":"plan","planName":"Weekdays","bedTime":"23:00",""" +
    """"wakeTime":"06:45","alarm":true,"changed":false,"durationMinutes":465}"""

/** A request as the server got it: with whose session, the method and the path without the space it was for. */
internal data class Went(val token: String?, val call: String) {
    override fun toString() = "$token: $call"
}

private class Stored(val database: String, @Volatile var properties: String) {
    val version = AtomicInteger(1)
}

/**
 * A server on the loopback interface with a shared project that two people are members of, so that it takes a write of
 * either. `POST /api/auth/login` signs in whoever the part of the address before the `@` names, whose token that part
 * is. It answers the same things under a space as without one.
 */
internal class TwoPeopleServer {
    val went = CopyOnWriteArrayList<Went>()

    private val rows = ConcurrentHashMap(
        mapOf(
            BOTH_PROJECT to Stored("db-projects", named("Cottage")),
            FIRST_TASK to Stored("db-tasks", task("Paint")),
            SECOND_TASK to Stored("db-tasks", task("Mow")),
            NOTE to Stored("db-pages", named("Notes")),
            SUBPAGE to Stored("db-pages", named("Inside")),
            OWN_PERSON to Stored("db-people", named("Eva")),
            PERSON_COPY to Stored("db-people", named("Eva")),
            SERIES to Stored("db-events", event(""""recurrence":{"kind":"weekdays","days":["mon"]}""")),
            EVENT to Stored("db-events", event(""""seriesId":"$SERIES","occurrenceDate":"2026-11-23"""")),
            "settings" to Stored("db-settings", SETTINGS),
            "plan" to Stored("db-plans", PLAN),
        ),
    )

    @Volatile var page = "Garden\n"

    @Volatile private var pageVersion = 1

    /** The answer of the next request this names waits for [release], after the server did what it asked. */
    @Volatile private var holds: Regex? = null
    private var held = CompletableDeferred<Unit>()
    private var released = CompletableDeferred<Unit>()

    /** Requests the server answers with an error of its own, without doing them. */
    @Volatile var failing: Regex? = null

    /** The body of each new chat with Semp, with whose session it came. */
    val messages = CopyOnWriteArrayList<Pair<String?, String>>()

    /** The role the check of a session answers. */
    @Volatile var role = "member"

    /** The token whose session the server does not know any more. */
    @Volatile var refused: String? = null

    private val server = embeddedServer(CIO, port = 0, host = "127.0.0.1") {
        routing { route("{...}") { handle { call.answer() } } }
    }.start(wait = false)

    val url = "http://127.0.0.1:${runBlocking { server.engine.resolvedConnectors().first().port }}"

    fun stop() = server.stop(gracePeriodMillis = 0, timeoutMillis = 500)

    fun hold(call: Regex) {
        held = CompletableDeferred()
        released = CompletableDeferred()
        holds = call
    }

    suspend fun isHeld() = held.await()

    fun release() {
        holds = null
        released.complete(Unit)
    }

    fun name(id: String): String? = NAME.find(rows.getValue(id).properties)?.groupValues?.get(1)

    private suspend fun ApplicationCall.answer() {
        val path = ANY_SPACE.matchEntire(request.path())?.groupValues?.get(1) ?: request.path()
        val method = request.httpMethod
        val body = if (method == HttpMethod.Get) "" else receive<ByteArray>().decodeToString()
        val call = "${method.value} $path"
        val token = request.headers[HttpHeaders.Authorization]?.removePrefix("Bearer ")
        went += Went(token, call)
        if (token != null && token == refused) {
            return respondText("{}", ContentType.Application.Json, HttpStatusCode.Unauthorized)
        }
        if (call == "POST /api/semp/threads") messages += token to body
        val fails = failing?.matches(call) == true
        val answer = if (fails) null else answer(method, path, body, token)
        if (holds?.matches(call) == true) {
            holds = null
            held.complete(Unit)
            released.await()
        }
        if (path.endsWith("/page.md")) response.header(HttpHeaders.ETag, "\"$pageVersion\"")
        if (answer == null) {
            val status = if (fails) HttpStatusCode.InternalServerError else HttpStatusCode.NotFound
            respondText("""{"error":{"code":"none"}}""", ContentType.Application.Json, status)
        } else {
            val type = if (call.startsWith("GET") && path.endsWith("/page.md")) ContentType.Text.Plain else null
            respondText(answer, type ?: ContentType.Application.Json)
        }
    }

    @Suppress("CyclomaticComplexMethod") // A fake server: one branch per route.
    private fun answer(method: HttpMethod, path: String, body: String, token: String?): String? {
        val id = path.removePrefix("/api/items/").substringBefore('/')
        return when {
            path == "/api/auth/login" -> {
                val person = checkNotNull(EMAIL.find(body)).groupValues[1]
                """{"token":"$person","user":${user(person)}}"""
            }
            path == "/api/auth/session" -> token?.let { """{"user":${user(it, role)}}""" }
            path == "/api/schema" || path == "/api/databases" ->
                """{"tenant":{"timezone":"UTC","today":"2026-11-23"},"databases":[$DATABASES]}"""
            path == "/api/spaces" ->
                """{"spaces":[{"id":"$BOTH_SPACE","role":"editor","timezone":"UTC","name":"S","locale":"en",""" +
                    """"project":{"id":"$BOTH_PROJECT","name":"Cottage"}}]}"""
            path.endsWith("/query") -> items(path.removePrefix("/api/databases/").removeSuffix("/query"))
            path.endsWith("/page.md") -> if (method == HttpMethod.Put) replaced(body) else page
            path.endsWith("/page") -> """{"title":"${name(id)}","blocks":[${blocks()}]}"""
            path.endsWith("/page/title") -> "{}"
            path.endsWith("/page/subpages") -> """{"pages":[{"pageItemId":"$SUBPAGE"}]}"""
            path.endsWith("/page/duplicate") -> "{}"
            path == "/api/trash/restore" -> restored(body)
            path == "/api/shared-projects/places" -> """{"places":[]}"""
            path == "/api/shared-projects/copies" -> """{"copies":[]}"""
            path.startsWith("/api/shared-projects/") -> copied(body)
            path == "/api/events/series/$SERIES/split" -> item(SERIES)
            path == "/api/databases/db-tasks/items" -> item(SECOND_TASK)
            path.startsWith("/api/events/pages/") -> """{"eventId":"$EVENT"}"""
            path == "/api/events/$EVENT/tasks" -> """{"tasks":[],"counts":{"open":0,"total":0}}"""
            path.endsWith("/bindings") ->
                """{"bindings":[],"privateDetails":false,"writeThrough":true,"canChange":true}"""
            path == "/api/events/$EVENT/transcript-action-items" -> "[]"
            path.startsWith("/api/tasks/") && "/host-events/" in path -> "{}"
            path == "/api/sleep/nights" -> """{"nights":[$NIGHT],"enabled":true}"""
            path.startsWith("/api/sleep/nights/") -> """{"night":$NIGHT}"""
            path == "/api/semp/threads" -> """{"threadId":"t1","messageId":"m1","assistantMessageId":"m2"}"""
            path.endsWith("/revoke") -> """{"revoked":true}"""
            path == "/api/auth/logout" || path == "/api/auth/password-reset/consume" -> "{}"
            path == "/api/space-invitations" ->
                """{"invitations":[{"id":"invitation","project":{"id":"$BOTH_PROJECT","name":"Cottage"},""" +
                    """"inviterName":"Eva","role":"editor","createdAt":"2026-11-20","expiresAt":"2026-12-20"}]}"""
            path == "/api/space-invitations/invitation/accept" ->
                """{"spaceId":"$BOTH_SPACE","project":{"id":"$BOTH_PROJECT","name":"Cottage"}}"""
            path.startsWith("/api/items/") && rows.containsKey(id) -> {
                if (method == HttpMethod.Patch) change(id, body)
                item(id)
            }
            else -> null
        }
    }

    /** The paragraphs of the page as its summary lists them. */
    private fun blocks() = page.trim().split("\n\n").filter { it.isNotEmpty() }.mapIndexed { at, text ->
        val subpage = SUBPAGE_LINE.matchEntire(text)?.groupValues?.get(1)
        val of = subpage?.let { ""","pageId":"$it"""" }.orEmpty()
        """{"id":"b$at","type":"${if (subpage == null) "text" else "page"}","text":"$text"$of}"""
    }.joinToString(",")

    private fun replaced(body: String): String {
        page = body
        pageVersion += 1
        return """{"trashedPages":[]}"""
    }

    /** A change of an item: the values the body gives in place of its own, and a new version. */
    private fun change(id: String, body: String) {
        val row = rows.getValue(id)
        val values = (VALUE.findAll(row.properties) + VALUE.findAll(body.substringAfter(""""properties":""", "")))
            .filter { it.groupValues[1] != "ifVersion" }
            .associate { it.groupValues[1] to it.value }
        row.properties = values.values.joinToString(",", "{", "}")
        row.version.incrementAndGet()
    }

    private fun item(id: String): String {
        val row = rows.getValue(id)
        return """{"id":"$id","databaseId":"${row.database}","version":"${row.version.get()}",""" +
            """"properties":${row.properties},"relations":{},"links":{}}"""
    }

    private fun items(database: String): String {
        val found = rows.filterValues { it.database == database }.keys.sorted()
        return """{"items":[${found.joinToString(",", transform = ::item)}],"nextCursor":null}"""
    }

    private fun restored(body: String): String {
        val ids = Regex("[0-9a-f-]{36}").findAll(body).map { it.value }
        return """{"results":[${ids.joinToString(",") { """{"id":"$it","status":"restored"}""" }}]}"""
    }

    private fun copied(body: String): String = if ("dryRun" in body) {
        """{"preview":{"hasNotes":false,"companies":0,"files":0}}"""
    } else {
        """{"copy":{"spaceId":"$BOTH_SPACE","itemId":"$PERSON_COPY"}}"""
    }

    private companion object {
        val NAME = Regex(""""name":"([^"]*)"""")

        /** A value of an item by its key; of the objects only the rule of a series is one, which nothing changes. */
        val VALUE = Regex(""""(\w+)":(?:"[^"]*"|\[[^]]*]|\{"kind"[^}]*}|[\w.]+)""")
        val EMAIL = Regex(""""email":"([^@"]*)@""")

        fun named(name: String) = """{"name":"$name"}"""

        fun task(name: String) = """{"name":"$name","status":"notDone","date":"2026-11-23"}"""

        fun event(more: String) = """{"name":"Review","date":"2026-11-23","timeFrom":"09:00",$more}"""

        fun user(person: String, role: String = "member") =
            """{"id":"id-${person.first()}","email":"$person@example.com","locale":"en","role":"$role",""" +
                """"createdAt":"2026-01-01"}"""
    }
}
