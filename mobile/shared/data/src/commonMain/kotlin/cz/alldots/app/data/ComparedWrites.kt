package cz.alldots.app.data

import cz.alldots.app.domain.ShownTarget
import io.ktor.http.HttpMethod
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal const val RELATION_KEY_SEGMENT = 5
private const val CREATED_STATUS = 201
internal const val IF_VERSION = "ifVersion"
internal const val EXPECTED_TARGET = "expectedTargetItemId"
private const val TARGET = "targetItemId"
private const val TITLE = "title"
private const val DONE_STATUS = "done"

/**
 * What a screen shows of the item a change of a space is made to, passed beside the request and never sent: [over], the
 * values it shows where the change writes, by property key and encoded like the change, for a screen that knows them
 * better than the newest answer kept; and [version], that of the item it shows, for a route whose request names none.
 */
class ShownValues(val over: JsonObject? = null, val version: String? = null)

/** [this] target as what a screen shows of the relation [key]. */
internal fun ShownTarget.of(key: String) =
    ShownValues(over = JsonObject(mapOf(key to (id?.let(::JsonPrimitive) ?: JsonNull))))

/**
 * The values this write of a space sets, by property key, on the routes whose writes are compared with the server's
 * item; `null` for any other route and for the personal tenant. A repetition is the value it was sent as, and the
 * command that closes a task in an event sets its status, `done` when the body names none.
 */
internal fun ApiRequest.comparedChange(): JsonObject? = if (space == null) null else setValues()

/** The values this write sets, by property key, on the routes of [comparedChange] in either tenant. */
private fun ApiRequest.setValues(): JsonObject? {
    val sent = parseJsonObject(body) ?: JsonObject(emptyMap())
    fun one(key: String, value: JsonElement?) = JsonObject(mapOf(key to (value ?: JsonNull)))
    return when (QueuedRoute.of(method, path)) {
        QueuedRoute.PATCH_ITEM -> sent.objectAt("properties")
        QueuedRoute.SET_RELATION -> segment(path, RELATION_KEY_SEGMENT)?.let { one(it, sent[TARGET]) }
        QueuedRoute.SET_TASK_RECURRENCE -> one(WorkKeys.RECURRENCE, JsonObject(sent - IF_VERSION))
        QueuedRoute.CLEAR_TASK_RECURRENCE -> one(WorkKeys.RECURRENCE, null)
        QueuedRoute.PAGE_TITLE -> one(TITLE, sent[TITLE])
        QueuedRoute.COMPLETE_IN_EVENT -> one(WorkKeys.STATUS, sent[WorkKeys.STATUS] ?: JsonPrimitive(DONE_STATUS))
        QueuedRoute.CREATE_ITEM, QueuedRoute.SET_PERSONAL, QueuedRoute.DELETE_ITEM, QueuedRoute.ADD_RELATION,
        QueuedRoute.REMOVE_RELATION, QueuedRoute.VALUE_LINK, QueuedRoute.OCCURRENCE, QueuedRoute.HOST_EVENT,
        QueuedRoute.PULL_FROM_EVENTS, QueuedRoute.TASK_DAY_TIME,
        QueuedRoute.INVITATION_ANSWER, QueuedRoute.EVENT_ATTENDANCE_ANSWER, QueuedRoute.EVENT_INVITEES,
        QueuedRoute.PERIOD_PAGE, QueuedRoute.SLEEP_NIGHT, QueuedRoute.NOTIFICATION_PREFERENCES,
        QueuedRoute.ACCOUNT_PROFILE, QueuedRoute.PAGE_SUBPAGES, QueuedRoute.PAGE_DUPLICATE,
        QueuedRoute.OPTION_UPDATE, QueuedRoute.OPTION_REMOVE, QueuedRoute.TASK_SKIP, QueuedRoute.SERIES_END,
        QueuedRoute.TRANSCRIPT_SPEAKER, QueuedRoute.ACTION_ITEM_STATE, QueuedRoute.ACTION_ITEM_TASK,
        QueuedRoute.ACTION_ITEM_TASK_REMOVE, QueuedRoute.INBOX_ITEM_EDIT, QueuedRoute.INBOX_ITEM_DELETE,
        QueuedRoute.INBOX_ITEM_TYPE, QueuedRoute.PROPOSAL_CONFIRM, QueuedRoute.PROPOSAL_REJECT,
        QueuedRoute.PROPOSAL_REOPEN, QueuedRoute.PROPOSAL_RECOMPUTE, QueuedRoute.APPROVAL_DECISION,
        QueuedRoute.SHARED_PLACE, null,
        -> null
    }
}

/** Whether this is the compared write of a relation, whose value is the id of its one target. */
internal fun ApiRequest.setsRelation(): Boolean = QueuedRoute.of(method, path) == QueuedRoute.SET_RELATION

/** The version this write of an item is made against, or `null` when it names none. */
internal fun ApiRequest.namedVersion(): String? =
    parseJsonObject(body)?.text(IF_VERSION) ?: query.firstOrNull { (name, _) -> name == IF_VERSION }?.second

/**
 * This write refused by the server unless the item still has [version]; one that names no version for `null`. The
 * command of an event stays as it is: its route takes no other field.
 */
internal fun ApiRequest.againstVersion(version: String?): ApiRequest {
    val named = version?.let { mapOf(IF_VERSION to it) }.orEmpty()
    return when {
        QueuedRoute.of(method, path) == QueuedRoute.COMPLETE_IN_EVENT -> this
        method == HttpMethod.Delete ->
            copy(query = query.filterNot { (name, _) -> name == IF_VERSION } + named.toList())
        else -> parseJsonObject(body)?.let { sent ->
            copy(body = JsonObject(sent - IF_VERSION + named.mapValues { JsonPrimitive(it.value) }).toString())
        } ?: this
    }
}

/** This write of a relation refused by the server unless its target is still [target], `null` for none. */
internal fun ApiRequest.againstTarget(target: JsonElement): ApiRequest =
    parseJsonObject(body)?.let { copy(body = JsonObject(it + (EXPECTED_TARGET to target)).toString()) } ?: this

/** Whether the server refuses this write of a space with `409` when what it replaces is not what it names. */
internal fun ApiRequest.isConditional(): Boolean = comparedChange() != null &&
    (namedVersion() != null || parseJsonObject(body)?.containsKey(EXPECTED_TARGET) == true)

/**
 * What the server stored for this acknowledged write, by property key: the values of the [answer] for the
 * keys of an item change or a repetition, the status a command in an event sent, the target of a relation as it was sent, none for one whose target was
 * removed, the title a page got, and for an item or an occurrence this write created all its properties and the relations sent. A create answered with a later version
 * than the first was most often sent before and its answer lost, so the item may hold what others wrote since: it counts
 * as it was sent. Empty for a route that is not compared and for an occurrence somebody else had stored (`200`).
 */
internal fun ApiRequest.storedValues(answer: ApiResponse.Success): Map<String, JsonElement> {
    val stored = parseJsonObject(answer.body)
    val properties = stored?.objectAt("properties")
    val change = setValues().orEmpty()
    return when (QueuedRoute.of(method, path)) {
        QueuedRoute.CREATE_ITEM ->
            if (properties == null) {
                emptyMap()
            } else {
                val sent = parseJsonObject(body)?.objectAt("properties").orEmpty()
                sentRelations() + if (stored.text("version") == FIRST_VERSION) properties else sent
            }
        QueuedRoute.OCCURRENCE ->
            properties?.takeIf { answer.status == CREATED_STATUS }?.let { it + sentRelations() }.orEmpty()
        // The answer of the command lists the event's tasks and no property.
        QueuedRoute.SET_RELATION, QueuedRoute.REMOVE_RELATION, QueuedRoute.COMPLETE_IN_EVENT -> change + emptied()
        QueuedRoute.PAGE_TITLE -> stored?.get(TITLE)?.let { mapOf(TITLE to it) } ?: change
        QueuedRoute.PATCH_ITEM, QueuedRoute.SET_TASK_RECURRENCE, QueuedRoute.CLEAR_TASK_RECURRENCE ->
            properties?.let { change.keys.associateWith { key -> it[key] ?: JsonNull } }.orEmpty()
        QueuedRoute.SET_PERSONAL, QueuedRoute.DELETE_ITEM, QueuedRoute.ADD_RELATION,
        QueuedRoute.VALUE_LINK, QueuedRoute.HOST_EVENT, QueuedRoute.PULL_FROM_EVENTS,
        QueuedRoute.TASK_DAY_TIME, QueuedRoute.INVITATION_ANSWER, QueuedRoute.EVENT_ATTENDANCE_ANSWER,
        QueuedRoute.EVENT_INVITEES, QueuedRoute.PERIOD_PAGE, QueuedRoute.SLEEP_NIGHT,
        QueuedRoute.NOTIFICATION_PREFERENCES, QueuedRoute.ACCOUNT_PROFILE, QueuedRoute.PAGE_SUBPAGES,
        QueuedRoute.PAGE_DUPLICATE, QueuedRoute.OPTION_UPDATE, QueuedRoute.OPTION_REMOVE, QueuedRoute.TASK_SKIP,
        QueuedRoute.SERIES_END, QueuedRoute.TRANSCRIPT_SPEAKER, QueuedRoute.ACTION_ITEM_STATE,
        QueuedRoute.ACTION_ITEM_TASK, QueuedRoute.ACTION_ITEM_TASK_REMOVE, QueuedRoute.INBOX_ITEM_EDIT,
        QueuedRoute.INBOX_ITEM_DELETE, QueuedRoute.INBOX_ITEM_TYPE, QueuedRoute.PROPOSAL_CONFIRM,
        QueuedRoute.PROPOSAL_REJECT, QueuedRoute.PROPOSAL_REOPEN, QueuedRoute.PROPOSAL_RECOMPUTE,
        QueuedRoute.APPROVAL_DECISION, QueuedRoute.SHARED_PLACE, null,
        -> emptyMap()
    }
}

/**
 * The version [answer] says this write left its item in, for a write made on a version alone: a change that names the one
 * it replaces, and a create nobody changed since. `null` for any other write, whose answer may hold what others wrote.
 */
internal fun ApiRequest.versionLeft(answer: ApiResponse.Success): String? {
    val version = parseJsonObject(answer.body)?.text("version")
    return when (QueuedRoute.of(method, path)) {
        QueuedRoute.CREATE_ITEM -> version?.takeIf { it == FIRST_VERSION }
        QueuedRoute.PATCH_ITEM -> version?.takeIf { namedVersion() != null }
        else -> null
    }
}

/** What [answer] of the server tells of this write that later changes of the item need. */
internal fun ApiRequest.stored(answer: ApiResponse.Success): StoredAnswer {
    val from = namedVersion()?.takeIf { comparedChange() != null }
    return StoredAnswer(storedValues(answer), from, from?.let { parseJsonObject(answer.body)?.text("version") })
}

/** The version of an item nobody changed since it was created. */
private const val FIRST_VERSION = "1"

/** The first target of each relation this create sets, by key. */
internal fun ApiRequest.sentRelations(): Map<String, JsonElement> =
    (parseJsonObject(body)?.get("relations") as? JsonArray).orEmpty().mapNotNull { element ->
        val relation = element as? JsonObject
        val target = (relation?.get("targetItemIds") as? JsonArray)?.firstOrNull()
        relation?.text("propertyKey")?.let { it to (target ?: JsonNull) }
    }.toMap()
