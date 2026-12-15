package cz.alldots.app.data

import cz.alldots.app.core.AppColorScheme
import cz.alldots.app.core.AppPreferences
import cz.alldots.app.core.AppPreferencesField
import cz.alldots.app.core.SempBubbleSide
import cz.alldots.app.domain.AppPreferencesRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import io.ktor.http.HttpMethod
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** `GET` and `PATCH /api/app-preferences`: the person's own row, or the defaults while there is none. */
class HttpAppPreferencesRepository(private val api: AuthenticatedApi) : AppPreferencesRepository {

    override suspend fun load(): RepositoryResult<AppPreferences> =
        api.send(HttpMethod.Get, PATH).decode<AppPreferencesDto>().map { it.toPreferences() }

    override suspend fun save(
        preferences: AppPreferences,
        fields: Set<AppPreferencesField>,
    ): RepositoryResult<AppPreferences> = api
        .send(HttpMethod.Patch, PATH, body = preferences.patchBody(fields).toString())
        .decode<AppPreferencesDto>()
        .map { it.toPreferences() }

    private companion object {
        const val PATH = "/api/app-preferences"
    }
}

private fun AppPreferences.patchBody(fields: Set<AppPreferencesField>): JsonObject = buildJsonObject {
    for (field in fields) {
        when (field) {
            AppPreferencesField.COLOR_SCHEME -> put("colorScheme", colorScheme.wireName())
            AppPreferencesField.CALENDAR_HOUR_HEIGHT -> put("calendarHourHeight", calendarHourHeight.orNull())
            AppPreferencesField.CALENDAR_MONTH_ROW_HEIGHT ->
                put("calendarMonthRowHeight", calendarMonthRowHeight.orNull())
            AppPreferencesField.SEMP_BUBBLE_SIDE -> put("sempBubbleSide", sempBubbleSide.wireName())
            AppPreferencesField.SEMP_BUBBLE_Y -> put("sempBubbleY", sempBubbleY.orNull())
        }
    }
}

private fun Double?.orNull() = if (this == null) JsonNull else JsonPrimitive(this)

private fun AppColorScheme.wireName(): String = when (this) {
    AppColorScheme.SYSTEM -> "system"
    AppColorScheme.LIGHT -> "light"
    AppColorScheme.DARK -> "dark"
}

private fun SempBubbleSide.wireName(): String = when (this) {
    SempBubbleSide.LEFT -> "left"
    SempBubbleSide.RIGHT -> "right"
}

private fun AppPreferencesDto.toPreferences() = AppPreferences(
    colorScheme = when (colorScheme) {
        "light" -> AppColorScheme.LIGHT
        "dark" -> AppColorScheme.DARK
        else -> AppColorScheme.SYSTEM
    },
    calendarHourHeight = calendarHourHeight,
    calendarMonthRowHeight = calendarMonthRowHeight,
    sempBubbleSide = if (sempBubbleSide == "left") SempBubbleSide.LEFT else SempBubbleSide.RIGHT,
    sempBubbleY = sempBubbleY,
)
