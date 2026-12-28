package cz.alldots.app.data

import cz.alldots.app.core.AppBlockingSettings
import cz.alldots.app.core.AppBlockingStats
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.AppBlockingRepository
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.RepositoryResult
import io.ktor.http.HttpMethod
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val SETTINGS_KEY = "appBlockingSettings"
private const val PAUSES_KEY = "appBlockingPauses"
private const val PAGE_SIZE = 200
private const val MAX_PAGES = 50
private const val RECENT_OPENINGS = 5

/**
 * The ids of the App blocking databases of the tenant, found through `GET /api/schema` by their canonical keys and kept
 * for the session they were read in.
 */
private data class AppBlockingDatabases(val settings: String, val pauses: String)

/**
 * App blocking over the backend's generic item API: `/api/schema` finds the settings and pauses databases, the settings
 * are the one item of the first, and every pause is a row of the second (query, create, patch). A patch carries the
 * version the item had when it was read, which the query or a read of the item gives.
 */
class HttpAppBlockingRepository(private val api: AuthenticatedApi) : AppBlockingRepository {
    private var databases: Pair<StoredSession, AppBlockingDatabases>? = null

    override suspend fun settings(): RepositoryResult<AppBlockingSettings> =
        when (val item = settingsItem()) {
            is RepositoryResult.Failure -> item
            is RepositoryResult.Content -> item.value.properties.narrow<AppBlockingSettingsProperties>()?.toDomain()
                ?.let { RepositoryResult.Content(it) } ?: RepositoryResult.Failure(FailureKind.INVALID_DATA)
        }

    override suspend fun saveSettings(settings: AppBlockingSettings): RepositoryResult<Unit> =
        when (val item = settingsItem()) {
            is RepositoryResult.Failure -> item
            is RepositoryResult.Content -> patch(
                item.value,
                buildJsonObject {
                    put("landingPage", settings.landingPage.wireKey)
                    put("waitSeconds", settings.waitSeconds)
                    put("returnMinutes", settings.returnMinutes)
                    put("allowSkip", settings.allowSkip)
                },
            )
        }

    override suspend fun startPause(appName: String, appKey: String, day: CalendarDay): RepositoryResult<String> =
        when (val found = databaseIds()) {
            is RepositoryResult.Failure -> found
            is RepositoryResult.Content -> {
                val properties = buildJsonObject {
                    put("appName", appName)
                    put("appKey", appKey)
                    put("day", day.toString())
                    put("waitedSeconds", 0)
                    put("openedTarget", false)
                }
                val body = ApiJson.encodeToString(AppBlockingCreateRequest(properties))
                val response = api.send(HttpMethod.Post, "/api/databases/${found.value.pauses}/items", body = body)
                when (val created = response.decode<AppBlockingStoredItem>()) {
                    is RepositoryResult.Failure -> created
                    is RepositoryResult.Content -> RepositoryResult.Content(created.value.id)
                }
            }
        }

    override suspend fun endPause(pauseId: String, waitedSeconds: Int, openedTarget: Boolean): RepositoryResult<Unit> =
        when (val current = api.send(HttpMethod.Get, "/api/items/$pauseId").decode<AppBlockingStoredItem>()) {
            is RepositoryResult.Failure -> current
            is RepositoryResult.Content -> patch(
                current.value,
                buildJsonObject {
                    put("waitedSeconds", waitedSeconds)
                    put("openedTarget", openedTarget)
                },
            )
        }

    override suspend fun recentOpenings(appKey: String): RepositoryResult<List<String>> =
        when (val found = databaseIds()) {
            is RepositoryResult.Failure -> found
            is RepositoryResult.Content -> {
                val body = buildJsonObject {
                    put("filter", openedFilter(appKey))
                    put("sort", newestOpeningFirst)
                    put("limit", RECENT_OPENINGS)
                }.toString()
                val response = api.send(HttpMethod.Post, "/api/databases/${found.value.pauses}/query", body = body)
                when (val page = response.decode<AppBlockingItemPage>()) {
                    is RepositoryResult.Failure -> page
                    is RepositoryResult.Content -> RepositoryResult.Content(
                        page.value.items.mapNotNull { it.properties.narrow<AppBlockingOpenedProperties>()?.openedAt },
                    )
                }
            }
        }

    override suspend fun stats(): RepositoryResult<AppBlockingStats> =
        when (val found = databaseIds()) {
            is RepositoryResult.Failure -> found
            is RepositoryResult.Content -> when (val rows = queryAll(found.value.pauses)) {
                is RepositoryResult.Failure -> rows
                is RepositoryResult.Content -> {
                    val pauses = rows.value.map { it.properties.narrow<AppBlockingPauseProperties>() }
                    if (pauses.any { it == null }) {
                        RepositoryResult.Failure(FailureKind.INVALID_DATA)
                    } else {
                        RepositoryResult.Content(pauses.filterNotNull().toStats())
                    }
                }
            }
        }

    private suspend fun settingsItem(): RepositoryResult<AppBlockingStoredItem> =
        when (val found = databaseIds()) {
            is RepositoryResult.Failure -> found
            is RepositoryResult.Content -> {
                val response = api.send(
                    HttpMethod.Post,
                    "/api/databases/${found.value.settings}/query",
                    body = """{"limit":1}""",
                )
                when (val page = response.decode<AppBlockingItemPage>()) {
                    is RepositoryResult.Failure -> page
                    is RepositoryResult.Content -> page.value.items.firstOrNull()
                        ?.let { RepositoryResult.Content(it) } ?: RepositoryResult.Failure(FailureKind.NOT_FOUND)
                }
            }
        }

    /**
     * Every row of the database, following the pages of the query until the server names no next one. A database that
     * would take more than [MAX_PAGES] pages is invalid data: the statistics are not computed from part of the rows.
     */
    private suspend fun queryAll(databaseId: String): RepositoryResult<List<AppBlockingStoredItem>> {
        val items = mutableListOf<AppBlockingStoredItem>()
        var cursor: String? = null
        var pages = 0
        do {
            val body = buildJsonObject {
                put("limit", PAGE_SIZE)
                cursor?.let { put("cursor", it) }
            }.toString()
            val response = api.send(HttpMethod.Post, "/api/databases/$databaseId/query", body = body)
            val page = when (val decoded = response.decode<AppBlockingItemPage>()) {
                is RepositoryResult.Failure -> return decoded
                is RepositoryResult.Content -> decoded.value
            }
            items += page.items
            cursor = page.nextCursor
        } while (cursor != null && ++pages < MAX_PAGES)
        return if (cursor == null) {
            RepositoryResult.Content(items)
        } else {
            RepositoryResult.Failure(FailureKind.INVALID_DATA)
        }
    }

    private suspend fun patch(item: AppBlockingStoredItem, properties: JsonObject): RepositoryResult<Unit> {
        val body = ApiJson.encodeToString(AppBlockingPatchRequest(properties, item.version))
        return api.send(HttpMethod.Patch, "/api/items/${item.id}", body = body).ignoreBody()
    }

    private suspend fun databaseIds(): RepositoryResult<AppBlockingDatabases> {
        val session = api.session()
        val known = databases?.takeIf { it.first == session }?.second
        if (known != null) return RepositoryResult.Content(known)
        return when (val schema = api.send(HttpMethod.Get, "/api/schema").decode<AppBlockingSchemaResponse>()) {
            is RepositoryResult.Failure -> schema
            is RepositoryResult.Content -> {
                val byKey = schema.value.databases.filter { it.key != null }.associate { it.key to it.databaseId }
                val settings = byKey[SETTINGS_KEY]
                val pauses = byKey[PAUSES_KEY]
                if (settings == null || pauses == null) {
                    RepositoryResult.Failure(FailureKind.NOT_FOUND)
                } else {
                    val ids = AppBlockingDatabases(settings, pauses)
                    if (session != null) databases = session to ids
                    RepositoryResult.Content(ids)
                }
            }
        }
    }
}

private val newestOpeningFirst = JsonArray(
    listOf(
        buildJsonObject {
            put("property", "openedAt")
            put("direction", "desc")
        },
    ),
)

/** The pauses before [appKey] that ended with the app opened. */
private fun openedFilter(appKey: String): JsonObject = buildJsonObject {
    put("type", "and")
    put(
        "nodes",
        JsonArray(
            listOf(
                buildJsonObject {
                    put("type", "equals")
                    put("property", "appKey")
                    put("value", appKey)
                },
                buildJsonObject {
                    put("type", "equals")
                    put("property", "openedTarget")
                    put("value", true)
                },
            ),
        ),
    )
}
