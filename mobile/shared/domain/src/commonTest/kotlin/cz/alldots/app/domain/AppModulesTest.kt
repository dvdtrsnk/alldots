package cz.alldots.app.domain

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.core.FailureKind
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

private class ScriptedAppModules(private val answer: RepositoryResult<List<AppModule>>) : AppModulesRepository {
    val sets = mutableListOf<Pair<AppModuleKey, Boolean>>()

    override suspend fun load(): RepositoryResult<List<AppModule>> = answer

    override suspend fun set(key: AppModuleKey, enabled: Boolean): RepositoryResult<List<AppModule>> {
        sets += key to enabled
        return answer
    }
}

private val SHUFFLED = listOf(
    AppModule(AppModuleKey.RECIPES, enabled = false),
    AppModule(AppModuleKey.BOOKS, enabled = true),
    AppModule(AppModuleKey.MOVIES, enabled = true),
)

private val ARRANGED = listOf(
    AppModule(AppModuleKey.BOOKS, enabled = true),
    AppModule(AppModuleKey.MOVIES, enabled = true),
    AppModule(AppModuleKey.RECIPES, enabled = false),
)

private val TWICE = RepositoryResult.Content(SHUFFLED + AppModule(AppModuleKey.BOOKS, enabled = false))

class AppModulesTest {
    @Test fun `the app modules load in the order of their keys whatever order the server answered in`() = runTest {
        val loaded = LoadAppModules(ScriptedAppModules(RepositoryResult.Content(SHUFFLED)))()

        assertEquals(RepositoryResult.Content(ARRANGED), loaded)
    }

    @Test fun `a switch is sent as given and answers every app module in the order of their keys`() = runTest {
        val repository = ScriptedAppModules(RepositoryResult.Content(SHUFFLED))

        val answer = SetAppModule(repository)(AppModuleKey.MOVIES, enabled = true)

        assertEquals(listOf(AppModuleKey.MOVIES to true), repository.sets)
        assertEquals(RepositoryResult.Content(ARRANGED), answer)
    }

    @Test fun `an answer that names an app module twice is invalid data`() = runTest {
        val repository = ScriptedAppModules(TWICE)

        assertEquals(RepositoryResult.Failure(FailureKind.INVALID_DATA), LoadAppModules(repository)())
        assertEquals(
            RepositoryResult.Failure(FailureKind.INVALID_DATA),
            SetAppModule(repository)(AppModuleKey.BOOKS, enabled = false),
        )
    }

    @Test fun `a failure of the repository is returned as it is`() = runTest {
        val repository = ScriptedAppModules(RepositoryResult.Failure(FailureKind.UNAVAILABLE))

        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), LoadAppModules(repository)())
        assertEquals(
            RepositoryResult.Failure(FailureKind.UNAVAILABLE),
            SetAppModule(repository)(AppModuleKey.RECIPES, enabled = true),
        )
        assertEquals(listOf(AppModuleKey.RECIPES to true), repository.sets)
    }

    @Test fun `every app module key is named by its canonical key`() {
        assertEquals(
            mapOf(
                AppModuleKey.BOOKS to "books",
                AppModuleKey.MOVIES to "movies",
                AppModuleKey.RECIPES to "recipes",
            ),
            AppModuleKey.entries.associateWith { it.wireKey },
        )
    }
}
