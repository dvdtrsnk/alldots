package cz.alldots.app.data

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.domain.AppModule
import kotlinx.serialization.Serializable

/** `GET` and `PATCH /api/app-modules`: every app module of the server's catalog, with its switch. */
@Serializable
internal data class AppModulesDto(val modules: List<AppModuleDto>)

@Serializable
internal data class AppModuleDto(val key: String, val enabled: Boolean)

/** The app modules this app knows; an entry of a key it does not know, which a newer server may add, is dropped. */
internal fun AppModulesDto.toModules(): List<AppModule> = modules.mapNotNull { entry ->
    AppModuleKey.entries.firstOrNull { it.wireKey == entry.key }?.let { AppModule(it, entry.enabled) }
}
