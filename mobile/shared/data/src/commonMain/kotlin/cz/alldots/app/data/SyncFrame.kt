package cz.alldots.app.data

import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

/**
 * The frames of `WS /api/sync` that a screen of the app follows. The server's catalog has more (Semp threads, agent
 * runs, badge counts); those are dropped here, as is anything outside the catalog.
 */
internal sealed interface SyncFrame {
    /**
     * An `invalidate` frame of scope `item` or `relation`: an item of [databaseId], or one of its links, changed.
     * [itemId] is the item of an `item` frame, and `null` for a `relation` frame, which does not name the other end of
     * the link. [deleted] tells an `item` frame of an item that was deleted.
     */
    data class DatabaseChanged(val databaseId: String, val itemId: String? = null, val deleted: Boolean = false) :
        SyncFrame

    /** A `notification` frame: a notification of [kind] was created or read for this person. */
    data class Notified(val kind: String) : SyncFrame

    /** An `invalidate` frame of scope `mailThread`: the list row of the thread [threadId] changed. */
    data class MailThreadChanged(val threadId: String) : SyncFrame

    /** An `invalidate` frame of scope `doc`: the page of the item [itemId] changed. */
    data class PageChanged(val itemId: String) : SyncFrame

    /** An `invalidate` frame of scope `inboxCards`, `overview` or `badgeCounts`: a summary of items changed. */
    data object SummaryChanged : SyncFrame

    /** An `invalidate` frame of scope `approvalRequest`: a request of Semp was made or decided. */
    data object ApprovalsChanged : SyncFrame

    /** An `invalidate` frame of scope `appModules`: an app module was switched on or off, by any device. */
    data object AppModulesChanged : SyncFrame

    /** A `spaces` frame: the list of the spaces, a role in it or the list of the person's invitations changed. */
    data object SpacesChanged : SyncFrame

    /**
     * A `doc:moved` frame: the item [itemId], whose page is open, is in the tenant [movedTo] now; the frame's space, if
     * it names one, is the tenant it left.
     */
    data class DocMoved(val itemId: String, val movedTo: MovedTo) : SyncFrame
}

private val ITEM_OPS = setOf("create", "update", "delete")
private val RELATION_OPS = setOf("put", "delete", "metadata")

/** A text frame of the server: the shared space it is of, `null` for the personal tenant's, and what it announces. */
internal data class SpaceFrame(val spaceId: String?, val frame: SyncFrame?)

/**
 * Parses one text frame of the server with the field checks of the web client's `parseServerFrame` for the frames
 * kept here. Returns `null` for anything else, which the caller drops without breaking the connection.
 */
internal fun parseSyncFrame(raw: String): SyncFrame? = parseSpaceFrame(raw).frame

/** [parseSyncFrame] with the `spaceId` a frame of a shared space carries. */
internal fun parseSpaceFrame(raw: String): SpaceFrame {
    val root = try {
        ApiJson.parseToJsonElement(raw) as? JsonObject
    } catch (_: SerializationException) {
        null
    }
    return SpaceFrame(root?.text("spaceId"), root?.let(::frameOf))
}

private fun frameOf(root: JsonObject): SyncFrame? =
    when (root.text("type")) {
        "invalidate" -> when (root.text("scope")) {
            "item" -> itemFrame(root)
            "relation" -> relationFrame(root)
            "mailThread" -> root.text("threadId")?.let(SyncFrame::MailThreadChanged)
            "doc" -> docFrame(root)
            "inboxCards", "overview", "badgeCounts" -> SyncFrame.SummaryChanged
            "approvalRequest" -> SyncFrame.ApprovalsChanged
            "appModules" -> SyncFrame.AppModulesChanged
            else -> null
        }
        "notification" -> (root["notification"] as? JsonObject)?.let(::notificationFrame)
        "spaces" -> SyncFrame.SpacesChanged
        "doc:moved" -> docMovedFrame(root)
        else -> null
    }

private fun itemFrame(frame: JsonObject): SyncFrame? {
    val databaseId = frame.text("databaseId")
    val itemId = frame.text("itemId")
    val valid = frame.text("updatedAt") != null && frame.text("op") in ITEM_OPS
    if (!valid || databaseId == null || itemId == null) return null
    return SyncFrame.DatabaseChanged(databaseId, itemId, deleted = frame.text("op") == "delete")
}

private fun relationFrame(frame: JsonObject): SyncFrame? {
    val databaseId = frame.text("databaseId") ?: return null
    val propertyKey = frame["propertyKey"]
    val valid = frame.text("itemId") != null &&
        (propertyKey is JsonNull || frame.text("propertyKey") != null) &&
        frame.text("op") in RELATION_OPS
    return if (valid) SyncFrame.DatabaseChanged(databaseId) else null
}

private fun docFrame(frame: JsonObject): SyncFrame? {
    val itemId = frame.text("itemId") ?: return null
    return if (frame.text("docId") != null) SyncFrame.PageChanged(itemId) else null
}

private fun docMovedFrame(frame: JsonObject): SyncFrame? {
    val itemId = frame.text("itemId")
    val valid = frame.text("docId") != null && itemId != null && "movedTo" in frame
    if (!valid) return null
    val target = frame["movedTo"]
    val space = frame.text("movedTo")
    return when {
        target is JsonNull -> SyncFrame.DocMoved(itemId, MovedTo(null))
        space != null && isServerId(space) -> SyncFrame.DocMoved(itemId, MovedTo(space))
        else -> null
    }
}

private fun notificationFrame(notification: JsonObject): SyncFrame? {
    val kind = notification.text("kind") ?: return null
    val valid = notification.text("id") != null && notification.text("userId") != null
    return if (valid) SyncFrame.Notified(kind) else null
}
