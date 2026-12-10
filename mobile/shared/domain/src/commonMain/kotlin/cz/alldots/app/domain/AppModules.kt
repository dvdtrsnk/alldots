package cz.alldots.app.domain

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind

/** An app module and whether the person has it switched on. */
data class AppModule(val key: AppModuleKey, val enabled: Boolean)

/** The app module switches of the signed-in person; a change answers the switches as the server now holds them. */
interface AppModulesRepository {
    suspend fun load(): RepositoryResult<List<AppModule>>

    suspend fun set(key: AppModuleKey, enabled: Boolean): RepositoryResult<List<AppModule>>
}

/** Loads the app modules in the order of [AppModuleKey]; an answer that names a key twice is `INVALID_DATA`. */
class LoadAppModules(private val repository: AppModulesRepository) {
    suspend operator fun invoke(): RepositoryResult<List<AppModule>> = repository.load().arranged()
}

/** Switches one app module on or off and answers every app module, in the order of [AppModuleKey]. */
class SetAppModule(private val repository: AppModulesRepository) {
    suspend operator fun invoke(key: AppModuleKey, enabled: Boolean): RepositoryResult<List<AppModule>> =
        repository.set(key, enabled).arranged()
}

private fun RepositoryResult<List<AppModule>>.arranged(): RepositoryResult<List<AppModule>> = when (this) {
    is RepositoryResult.Failure -> this
    is RepositoryResult.Content ->
        if (value.map { it.key }.toSet().size == value.size) {
            RepositoryResult.Content(value.sortedBy { it.key.ordinal })
        } else {
            RepositoryResult.Failure(FailureKind.INVALID_DATA)
        }
}
