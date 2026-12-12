package cz.alldots.app.domain

import cz.alldots.app.core.AppModuleKey

/** An app module and whether the person has it switched on. */
data class AppModule(val key: AppModuleKey, val enabled: Boolean)

/** The app module switches of the signed-in person; a change answers the switches as the server now holds them. */
interface AppModulesRepository {
    suspend fun load(): RepositoryResult<List<AppModule>>

    suspend fun set(key: AppModuleKey, enabled: Boolean): RepositoryResult<List<AppModule>>
}

/** Loads the app modules, in the order the server's catalog lists them. */
class LoadAppModules(private val repository: AppModulesRepository) {
    suspend operator fun invoke(): RepositoryResult<List<AppModule>> = repository.load()
}

/** Switches one app module on or off and answers every app module as the server now holds them. */
class SetAppModule(private val repository: AppModulesRepository) {
    suspend operator fun invoke(key: AppModuleKey, enabled: Boolean): RepositoryResult<List<AppModule>> =
        repository.set(key, enabled)
}
