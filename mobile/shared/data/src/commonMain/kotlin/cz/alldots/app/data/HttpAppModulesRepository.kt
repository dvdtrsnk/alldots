package cz.alldots.app.data

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.domain.AppModule
import cz.alldots.app.domain.AppModulesRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import io.ktor.http.HttpMethod
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** `GET` and `PATCH /api/app-modules`: the app module switches of the person's account. */
class HttpAppModulesRepository(private val api: AuthenticatedApi) : AppModulesRepository {

    override suspend fun load(): RepositoryResult<List<AppModule>> =
        api.send(HttpMethod.Get, PATH).decode<AppModulesDto>().map { it.toModules() }

    override suspend fun set(key: AppModuleKey, enabled: Boolean): RepositoryResult<List<AppModule>> {
        val body = buildJsonObject { put("modules", buildJsonObject { put(key.wireKey, enabled) }) }
        return api.send(HttpMethod.Patch, PATH, body = body.toString()).decode<AppModulesDto>().map { it.toModules() }
    }

    private companion object {
        const val PATH = "/api/app-modules"
    }
}
