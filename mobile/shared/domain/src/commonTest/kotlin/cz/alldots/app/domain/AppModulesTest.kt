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

private val ANSWER = listOf(
    AppModule(AppModuleKey.BOOKS, enabled = true),
    AppModule(AppModuleKey.MOVIES, enabled = true),
    AppModule(AppModuleKey.RECIPES, enabled = false),
)

class AppModulesTest {
    @Test fun `the app modules load as the repository answered them`() = runTest {
        val loaded = LoadAppModules(ScriptedAppModules(RepositoryResult.Content(ANSWER)))()

        assertEquals(RepositoryResult.Content(ANSWER), loaded)
    }

    @Test fun `a switch is sent as given and answers every app module as the repository answered`() = runTest {
        val repository = ScriptedAppModules(RepositoryResult.Content(ANSWER))

        val answer = SetAppModule(repository)(AppModuleKey.MOVIES, enabled = true)

        assertEquals(listOf(AppModuleKey.MOVIES to true), repository.sets)
        assertEquals(RepositoryResult.Content(ANSWER), answer)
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
                AppModuleKey.TRANSCRIPTS to "transcripts",
                AppModuleKey.FINANCE to "finance",
                AppModuleKey.HABITS to "habits",
                AppModuleKey.APP_BLOCKING to "appBlocking",
            ),
            AppModuleKey.entries.associateWith { it.wireKey },
        )
    }
}
