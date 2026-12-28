package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.TimelineVisibility
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.isForOthersOnly
import io.ktor.http.HttpMethod
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.put

private const val OK_STATUS = 200
private const val NOT_FOUND_STATUS = 404
private const val DATABASE_SEGMENT = 3
private const val ITEM_SEGMENT = 3
private const val RELATION_TARGET_SEGMENT = 6
private const val SERIES_SEGMENT = 4
private const val OCCURRENCE_DATE_SEGMENT = 6
private const val INVITATION_SEGMENT = 4
private const val EVENTS_KEY = "events"
private const val TASKS_KEY = "tasks"
private const val STATUS_DONE = "done"
private const val STATUS_NOT_DONE = "notDone"

/** The timeline and agenda fields an item change sets, by the item property that holds each. */
internal val ENTRY_FIELDS = mapOf(
    "name" to "title",
    "date" to "date",
    "endDate" to "endDate",
    "timeFrom" to "timeFrom",
    "timeTo" to "timeTo",
    "status" to "status",
    "place" to "place",
    "alertMinutes" to "alertMinutes",
    "travelMinutes" to "travelMinutes",
    "notifications" to "notifications",
    "alarm" to "alarm",
)

/** [this] change of an item's properties, or of the member's own values of it, as the fields of its entries. */
private fun JsonObject.entryFields(): Map<String, JsonElement> =
    ENTRY_FIELDS.mapNotNull { (property, field) -> get(property)?.let { field to it } }.toMap()

/** The reads whose answers list the entries of the member's day. */
private val ENTRY_READS = setOf("/api/calendar/timeline", "/api/calendar/agenda")
private const val TRACE_KIND = "trace"
private const val PLACES_PATH = "/api/shared-projects/places"

/** A queued write as a projection reads it: its route, its request with the server ids known so far, its new id. */
internal class PendingWrite(val route: QueuedRoute, val request: ApiRequest, val newId: String?, val queuedAt: String)

/**
 * What a projection needs besides the answer: the ids of the databases by key (from the kept `GET /api/schema`), the
 * device's day, the title of each related item a write names, the item each queued create made up, by its id, and the
 * name of the tenant's zone (from the same schema), `null` when it is not kept.
 */
internal class ProjectionContext(
    val databases: Map<String, String>,
    val today: CalendarDay,
    val titles: Map<String, String>,
    val created: Map<String, JsonObject>,
    val timezone: String? = null,
    /** The space of each shared project, by the id of its project, for a place that has no row yet. */
    val spaces: Map<String, String> = emptyMap(),
    /** The user id of the person the queue belongs to, `null` while the device keeps none. */
    val me: String? = null,
)

/**
 * Shows the writes that wait in the queue in the answers of the offline set, so a screen shows what the person did
 * before the server has it (docs/adr/2026-11-23-mobile-writes-wait-in-an-ordered-queue-without-a-connection.md).
 * [apply] is pure; [QueuedViews] gathers what it needs.
 */
@Suppress("TooManyFunctions") // One function per write or read.
internal object QueuedWriteProjection {
    /**
     * [answer] to [read] with [writes] applied in queue order. With no write or an answer that is not JSON it is
     * returned unchanged; an item a queued create made is answered as the device made it, and an item a queued delete
     * removes answers `404`.
     */
    fun apply(
        read: ApiRequest,
        answer: ApiResponse,
        writes: List<PendingWrite>,
        context: ProjectionContext
    ): ApiResponse {
        if (writes.isEmpty()) return answer
        val itemRead = itemIdOf(read)
        val made = itemRead?.let(context.created::get)
        val base = if (made != null) ApiResponse.Success(OK_STATUS, made.toString()) else answer
        val removed = itemRead != null &&
            writes.any { it.route == QueuedRoute.DELETE_ITEM && it.targetId() == itemRead }
        val success = base as? ApiResponse.Success
        val root = success?.let { parseJsonObject(it.body) }
        return when {
            removed -> ApiResponse.Failure(FailureKind.NOT_FOUND, NOT_FOUND_STATUS, "")
            success == null || root == null -> base
            else -> {
                val projected = writes.fold<PendingWrite, JsonElement>(root) { element, write ->
                    applyOne(read, element, write, context)
                }.let { if (read.path in ENTRY_READS) it.withoutHidden(writes) else it }
                if (projected == root) success else success.copy(body = projected.toString())
            }
        }
    }

    private fun applyOne(read: ApiRequest, element: JsonElement, write: PendingWrite, context: ProjectionContext) =
        when (write.route) {
            QueuedRoute.PATCH_ITEM -> patched(element, write, context)
            QueuedRoute.SET_PERSONAL -> personallyPatched(element, write)
            QueuedRoute.DELETE_ITEM -> deleted(element, write.targetId())
            QueuedRoute.CREATE_ITEM -> created(read, element, write, context)
            QueuedRoute.ADD_RELATION, QueuedRoute.REMOVE_RELATION, QueuedRoute.SET_RELATION ->
                related(element, write, context)
            QueuedRoute.OCCURRENCE -> occurrence(element, write)
            QueuedRoute.SHARED_PLACE -> placed(read, element, write, context)
            QueuedRoute.INVITATION_ANSWER -> answered(element, write)
            QueuedRoute.SLEEP_NIGHT -> QueuedSettingsViews.sleepNight(element, write)
            QueuedRoute.NOTIFICATION_PREFERENCES -> QueuedSettingsViews.preferences(read, element, write)
            QueuedRoute.OPTION_UPDATE, QueuedRoute.OPTION_REMOVE -> QueuedSettingsViews.option(element, write)
            QueuedRoute.PROPOSAL_CONFIRM, QueuedRoute.PROPOSAL_REJECT, QueuedRoute.APPROVAL_DECISION ->
                QueuedSettingsViews.decided(read, element, write)
            QueuedRoute.VALUE_LINK,
            QueuedRoute.SET_TASK_RECURRENCE,
            QueuedRoute.CLEAR_TASK_RECURRENCE,
            QueuedRoute.HOST_EVENT,
            QueuedRoute.COMPLETE_IN_EVENT,
            QueuedRoute.PULL_FROM_EVENTS,
            QueuedRoute.TASK_DAY_TIME,
            QueuedRoute.PERIOD_PAGE,
            QueuedRoute.EVENT_ATTENDANCE_ANSWER,
            QueuedRoute.EVENT_INVITEES,
            QueuedRoute.ACCOUNT_PROFILE,
            QueuedRoute.PAGE_TITLE,
            QueuedRoute.PAGE_SUBPAGES,
            QueuedRoute.PAGE_DUPLICATE,
            QueuedRoute.TASK_SKIP,
            QueuedRoute.SERIES_END,
            QueuedRoute.TRANSCRIPT_SPEAKER,
            QueuedRoute.ACTION_ITEM_STATE,
            QueuedRoute.ACTION_ITEM_TASK,
            QueuedRoute.ACTION_ITEM_TASK_REMOVE,
            QueuedRoute.INBOX_ITEM_EDIT,
            QueuedRoute.INBOX_ITEM_DELETE,
            QueuedRoute.INBOX_ITEM_TYPE,
            QueuedRoute.PROPOSAL_REOPEN,
            QueuedRoute.PROPOSAL_RECOMPUTE,
            -> element
        }

    private fun patched(element: JsonElement, write: PendingWrite, context: ProjectionContext): JsonElement {
        val id = write.targetId()
        val change = parseJsonObject(write.request.body)?.objectAt("properties") ?: return element
        val tasks = context.databases[TASKS_KEY]
        return element.rewritten(
            change = { node ->
                when {
                    node.isItem(id) -> {
                        val derived = derived(change, node.text("databaseId") == tasks, context.today)
                        val before = node.objectAt("properties") ?: JsonObject(emptyMap())
                        val properties = before + change.storedOver(before, context.timezone) + derived
                        JsonObject(node + ("properties" to JsonObject(properties)))
                    }
                    node.isEntry(id) -> JsonObject(node + change.entryFields())
                    else -> node
                }
            },
        )
    }

    /**
     * The member's own values of an item, which an answer of the space carries among the item's properties and an entry
     * of its calendar in the entry's own fields.
     */
    private fun personallyPatched(element: JsonElement, write: PendingWrite): JsonElement {
        val id = write.targetId()
        val values = parseJsonObject(write.request.body)?.objectAt("values") ?: return element
        return element.rewritten(
            change = { node ->
                when {
                    node.isItem(id) -> {
                        val properties = (node.objectAt("properties") ?: emptyMap()) + values
                        JsonObject(node + ("properties" to JsonObject(properties)))
                    }
                    node.isEntry(id) -> JsonObject(node + values.entryFields())
                    else -> node
                }
            },
        )
    }

    /** A waiting place in the kept places, field by field; a project without a row gets one. */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private fun placed(
        read: ApiRequest,
        element: JsonElement,
        write: PendingWrite,
        context: ProjectionContext,
    ): JsonElement {
        val root = element as? JsonObject
        val places = root?.get("places") as? JsonArray
        val id = segment(write.request.path, ITEM_SEGMENT)
        val change = parseJsonObject(write.request.body)
        if (read.path != PLACES_PATH || places == null) return element
        if (id == null || change == null) return element
        val found = places.filterIsInstance<JsonObject>().firstOrNull { it.text("projectId") == id }
        val space = found?.text("spaceId") ?: context.spaces[id] ?: return element
        val before = found ?: JsonObject(
            mapOf(
                "projectId" to JsonPrimitive(id),
                "spaceId" to JsonPrimitive(space),
                "areas" to JsonNull,
                "parentProjectId" to JsonNull,
            ),
        )
        val after = JsonObject(before + change)
        val rows = if (found == null) places + after else places.map { if (it == found) after else it }
        return JsonObject(root + ("places" to JsonArray(rows)))
    }

    private fun deleted(element: JsonElement, id: String): JsonElement = element.rewritten(
        drop = { node -> node.text("id") == id || node.text("seriesId") == id },
    )

    private fun created(
        read: ApiRequest,
        element: JsonElement,
        write: PendingWrite,
        context: ProjectionContext,
    ): JsonElement {
        val made = write.newId?.let(context.created::get)
        val database = segment(write.request.path, DATABASE_SEGMENT)
        val root = element as? JsonObject
        val kind = when (database) {
            context.databases[EVENTS_KEY] -> "event"
            context.databases[TASKS_KEY] -> "task"
            else -> null
        }
        val query = parseJsonObject(read.body)
        return when {
            made == null || root == null -> element
            read.isFirstQueryPage(database) && ItemFilterMatch.matches(query?.get("filter"), made, context.today) ->
                root.withItem(made, query?.get("sort"))
            kind != null && !(kind == "task" && isForOthersOnly(made.newAssignees(), context.me)) &&
                read.holdsDay(made.objectAt("properties")?.text("date"), root) ->
                root.withEntry(entryOf(made, kind))
            else -> root
        }
    }

    private fun related(element: JsonElement, write: PendingWrite, context: ProjectionContext): JsonElement {
        val path = write.request.path
        val id = write.targetId()
        val key = segment(path, RELATION_KEY_SEGMENT) ?: return element
        val target = segment(path, RELATION_TARGET_SEGMENT)
        val body = parseJsonObject(write.request.body)
        return element.rewritten(change = { node ->
            val relations = node.objectAt("relations")
            if (!node.isItem(id) || relations == null) return@rewritten node
            val before = (relations[key] as? JsonArray) ?: emptyList()
            val after = when (write.route) {
                QueuedRoute.ADD_RELATION ->
                    before.filterNot { it.idOf() == target } + listOfNotNull(target?.let { targetOf(it, context) })
                QueuedRoute.REMOVE_RELATION -> before.filterNot { it.idOf() == target }
                else -> setTargets(body).map { targetOf(it, context) }
            }
            JsonObject(node + ("relations" to JsonObject(relations + (key to JsonArray(after)))))
        })
    }

    private fun occurrence(element: JsonElement, write: PendingWrite): JsonElement {
        val series = segment(write.request.path, SERIES_SEGMENT)
        val day = segment(write.request.path, OCCURRENCE_DATE_SEGMENT)
        val made = write.newId ?: return element
        return element.rewritten(change = { node ->
            val stored = node.text("kind") != null && node.text("seriesId") == series &&
                node.text("occurrenceDate") == day
            // In a space the entry names the version of the item made up, not that of the series it was shown from.
            val version = write.queuedAt.takeIf { write.request.space != null }?.let { "version" to JsonPrimitive(it) }
            val storedFields =
                mapOf("id" to JsonPrimitive(made), "readOnly" to JsonPrimitive(false)) + listOfNotNull(version)
            if (stored) JsonObject(node + storedFields) else node
        })
    }

    private fun answered(element: JsonElement, write: PendingWrite): JsonElement {
        val id = segment(write.request.path, INVITATION_SEGMENT)
        val response = parseJsonObject(write.request.body)?.get("response") as? JsonPrimitive ?: return element
        return element.rewritten(change = { node ->
            val properties = node.objectAt("properties")
            if (node.text("id") == id && properties?.containsKey("status") == true) {
                JsonObject(node + ("properties" to JsonObject(properties + ("status" to response))))
            } else {
                node
            }
        })
    }

    /** What the server derives from a task's change: the day it was completed, the day it counts for. */
    private fun derived(change: JsonObject, isTask: Boolean, today: CalendarDay): Map<String, JsonElement> = buildMap {
        if (!isTask) return@buildMap
        val status = (change["status"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        if (status != null && !change.containsKey("completedOn")) {
            put("completedOn", if (status == STATUS_DONE) JsonPrimitive(today.toString()) else JsonNull)
        }
        change["date"]?.let { put("effectiveDate", it) }
    }
}

/** [this] tree with every object passed through [change] (its children first) and the array elements [drop] names left out. */
internal fun JsonElement.rewritten(
    drop: (JsonObject) -> Boolean = { false },
    change: (JsonObject) -> JsonObject = { it },
): JsonElement = when (this) {
    is JsonObject -> change(JsonObject(mapValues { (_, value) -> value.rewritten(drop, change) }))
    is JsonArray -> JsonArray(filterNot { it is JsonObject && drop(it) }.map { it.rewritten(drop, change) })
    else -> this
}

/** The id a write of an item names: the item of its path. */
private fun PendingWrite.targetId(): String = segment(request.path, ITEM_SEGMENT).orEmpty()

/**
 * [this] list of entries without those of the items that the last of [writes] naming their visibility on the member's
 * day hides; the trace of a task goes with its task.
 */
private fun JsonElement.withoutHidden(writes: List<PendingWrite>): JsonElement {
    val hidden = writes.filter { it.route == QueuedRoute.SET_PERSONAL }.mapNotNull { write ->
        val values = parseJsonObject(write.request.body)?.objectAt("values")
        values?.takeIf { WorkKeys.TIMELINE_VISIBILITY in it }
            ?.let { write.targetId() to timelineVisibilityOf(it.text(WorkKeys.TIMELINE_VISIBILITY)) }
    }.toMap().filterValues { it == TimelineVisibility.HIDDEN }.keys
    if (hidden.isEmpty()) return this
    return rewritten(drop = { node ->
        val item = if (node.text("kind") == TRACE_KIND) node.text("taskId") else node.text("id")
        item != null && item in hidden && node.isEntry(node.text("id"))
    })
}

/** The id of the item [read] reads on its own (`GET /api/items/:id`), or `null` for any other request. */
internal fun itemIdOf(read: ApiRequest): String? =
    if (read.method == HttpMethod.Get && QueuedRoute.of(HttpMethod.Patch, read.path) == QueuedRoute.PATCH_ITEM) {
        segment(read.path, ITEM_SEGMENT)
    } else {
        null
    }

private fun JsonObject.isItem(id: String) = text("id") == id && this["properties"] is JsonObject

internal fun JsonObject.isEntry(id: String?) = text("id") == id && text("kind") != null && this["properties"] == null

internal fun JsonObject.objectAt(key: String): JsonObject? = this[key] as? JsonObject

internal fun JsonElement.idOf(): String? = (this as? JsonObject)?.text("id")

/** [text] as a JSON object, or `null` when it is none or not JSON. */
internal fun parseJsonObject(text: String?): JsonObject? = text?.let {
    try {
        ApiJson.parseToJsonElement(it) as? JsonObject
    } catch (_: SerializationException) {
        null
    }
}

/**
 * Applies the queue of an account to the answers its reads get ([QueuedWriteProjection]), gathering what that needs
 * from the store: the database ids and the zone of the kept `GET /api/schema`, the kept objects of the items the writes
 * relate to, the item each queued create made up, and [today]. The writes applied are the acknowledged ones the
 * answer's request went out before, then the ones still waiting, in the order they were made.
 */
internal class QueuedViews(private val store: OfflineStore, private val today: () -> String) {
    /**
     * [answer] to [read], whose request went out when the server had acknowledged [acknowledged] writes, with the
     * writes of [queued] applied; unchanged when none applies.
     */
    suspend fun project(
        account: String,
        read: ApiRequest,
        answer: ApiResponse,
        acknowledged: Long,
        queued: QueueState?,
    ): ApiResponse {
        val ids = queued?.ids.orEmpty()
        val settled = queued?.settled.orEmpty().filter { it.seq > acknowledged }.map { it.write }
        val writes = (settled + queued?.writes.orEmpty())
            .filter { it.shownIn == read.space }
            .mapNotNull { it.inTenantOf(account, read.space)?.pending(ids) }
        val day = CalendarDay.parse(today())
        if (writes.isEmpty() || day == null) return answer
        val related = writes.flatMap(::relatedIds).distinct().mapNotNull { id ->
            store.answers.newestObject(account, id, read.space)?.let { id to it }
        }.toMap()
        val schema = store.keptSchema(account, read.space)
        val databases = schema.databases()
        val created = writes.mapNotNull { write ->
            val made = write.newId?.takeIf { write.route == QueuedRoute.CREATE_ITEM } ?: return@mapNotNull null
            val item =
                parseJsonObject(QueuedAnswers.answer(write.route, write.request, made, write.queuedAt, related).body)
            val isTask = segment(write.request.path, DATABASE_SEGMENT) == databases[TASKS_KEY]
            item?.let { made to if (isTask) it.withTaskDefaults() else it }
        }.toMap()
        val titles = related.mapNotNull { (id, kept) -> kept.titleOf()?.let { id to it } }.toMap()
        val placing = read.path == PLACES_PATH && writes.any { it.route == QueuedRoute.SHARED_PLACE }
        val context = ProjectionContext(
            databases,
            day,
            titles,
            created,
            schema?.objectAt("tenant")?.text("timezone"),
            if (placing) sharedSpaces(account) else emptyMap(),
            // Only a new item can be for others, and reading the person takes a turn of the store.
            if (created.isEmpty()) null else store.people.person(account)?.id,
        )
        return QueuedWriteProjection.apply(read, answer, writes, context)
    }

    /** The space of each shared project of the kept list of the spaces, by the id of the project. */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private suspend fun sharedSpaces(account: String): Map<String, String> {
        val kept = store.answers.answer(account, ApiRequest(HttpMethod.Get, "/api/spaces").key()) ?: return emptyMap()
        val spaces = parseJsonObject(kept.body)?.get("spaces") as? JsonArray ?: return emptyMap()
        return spaces.filterIsInstance<JsonObject>().mapNotNull { space ->
            val project = space.objectAt("project")?.text("id")
            val id = space.text("id")
            if (project != null && id != null) project to id else null
        }.toMap()
    }

    /**
     * [this] write as the tenant [space] that shows it has it: a create made in another tenant names its database by
     * the id of the same key there; `null` when the device does not know that id.
     */
    private suspend fun QueuedWrite.inTenantOf(account: String, space: String?): QueuedWrite? {
        val database = segment(path, DATABASE_SEGMENT)?.takeIf { path.startsWith("/api/databases/") }
        if (this.space == space || newId == null || database == null) return this
        val there = store.databaseIdIn(account, database, this.space, space)
        return there?.let { copy(path = path.replaceFirst("/$database/", "/$it/")) }
    }

    /** The items a write names besides the one it writes: the targets of its relations. */
    private fun relatedIds(write: PendingWrite): List<String> = when (write.route) {
        QueuedRoute.ADD_RELATION -> listOfNotNull(segment(write.request.path, RELATION_TARGET_SEGMENT))
        QueuedRoute.SET_RELATION -> setTargets(parseJsonObject(write.request.body))
        QueuedRoute.CREATE_ITEM -> QueuedAnswers.lookups(write.route, write.request)
        else -> emptyList()
    }

    /**
     * [this] task as the server stores a new one: open unless the create says otherwise, and counting for the day it has
     * (the server would move that day to a host event's; a new task has none).
     */
    private fun JsonObject.withTaskDefaults(): JsonObject {
        val properties = objectAt("properties") ?: JsonObject(emptyMap())
        val defaults = buildMap {
            if (!properties.containsKey("status")) put("status", JsonPrimitive(STATUS_NOT_DONE))
            properties["date"]?.takeIf { !properties.containsKey("effectiveDate") }?.let { put("effectiveDate", it) }
        }
        return if (defaults.isEmpty()) this else JsonObject(this + ("properties" to JsonObject(properties + defaults)))
    }

    /**
     * [this] queued write as a projection reads it, with every server id of [ids] in place of the id made for it, its
     * own new id included once the server answered it.
     */
    private fun QueuedWrite.pending(ids: Map<String, String>): PendingWrite? {
        val request = toRequest().resolved(ids)
        val route = QueuedRoute.of(request.method, request.path) ?: return null
        return PendingWrite(route, request, newId?.let { ids[it] ?: it }, queuedAt)
    }
}
