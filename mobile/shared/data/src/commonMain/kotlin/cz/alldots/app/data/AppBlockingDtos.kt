package cz.alldots.app.data

import cz.alldots.app.core.AppBlockingLandingPage
import cz.alldots.app.core.AppBlockingRules
import cz.alldots.app.core.AppBlockingSettings
import cz.alldots.app.core.AppBlockingStats
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

/** `GET /api/schema`, reduced to what finds the two App blocking databases by their canonical key. */
@Serializable
internal data class AppBlockingSchemaResponse(val databases: List<AppBlockingSchemaDatabase>)

@Serializable
internal data class AppBlockingSchemaDatabase(val databaseId: String, val key: String? = null)

/** One stored item of the generic item API; [version] is the token a patch sends as `ifVersion`. */
@Serializable
internal data class AppBlockingStoredItem(
    val id: String,
    val properties: JsonObject = JsonObject(emptyMap()),
    val version: String,
)

/** One page of a database query; a [nextCursor] says that more items follow. */
@Serializable
internal data class AppBlockingItemPage(val items: List<AppBlockingStoredItem>, val nextCursor: String? = null)

@Serializable
internal data class AppBlockingPatchRequest(val properties: JsonObject, val ifVersion: String)

@Serializable
internal data class AppBlockingCreateRequest(val properties: JsonObject)

/** The settings item as the seed stores it; a property the item lacks keeps its default. */
@Serializable
internal data class AppBlockingSettingsProperties(
    val landingPage: String = AppBlockingLandingPage.OVERVIEW.wireKey,
    val waitSeconds: Int = AppBlockingSettings.DEFAULT.waitSeconds,
    val returnMinutes: Int = AppBlockingSettings.DEFAULT.returnMinutes,
    val allowSkip: Boolean = AppBlockingSettings.DEFAULT.allowSkip,
)

/** One pause row; a pause that was never ended has waited nothing and never opened the app. */
@Serializable
internal data class AppBlockingPauseProperties(
    val waitedSeconds: Int = 0,
    val openedTarget: Boolean = false,
)

/** A pause row that was let through: [openedAt] is the server time it was stamped, absent on a row that has none. */
@Serializable
internal data class AppBlockingOpenedProperties(val openedAt: String? = null)

internal fun AppBlockingSettingsProperties.toDomain(): AppBlockingSettings? {
    val page = AppBlockingLandingPage.ofWireKey(landingPage)
    val valid = AppBlockingRules.isValidWait(waitSeconds) && AppBlockingRules.isValidReturn(returnMinutes)
    return if (page == null || !valid) {
        null
    } else {
        AppBlockingSettings(page, waitSeconds, returnMinutes, allowSkip)
    }
}

/** Every row is a pause; a row is resisted when the app was not opened after it. */
internal fun List<AppBlockingPauseProperties>.toStats(): AppBlockingStats {
    val resisted = filter { !it.openedTarget }
    return AppBlockingStats(size, resisted.size, resisted.sumOf { it.waitedSeconds.toLong() })
}
