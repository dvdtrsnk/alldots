package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.domain.LoadOverview
import cz.alldots.app.domain.Overview
import cz.alldots.app.domain.OverviewProject
import cz.alldots.app.domain.OverviewRepository
import cz.alldots.app.domain.OverviewSummary
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs

private class PersonalOverview(private val answer: RepositoryResult<Overview>) : OverviewRepository {
    override suspend fun load(): RepositoryResult<Overview> = answer
}

class MergedOverviewRepositoryTest {
    private val own = Overview(
        OverviewSummary(0, 0, 0, habitCount = 2, habitsScheduledToday = 2, habitsDoneToday = 1),
        listOf(OverviewProject("mine", "mine", null, "inProgress", true, 2.0)),
        emptyList(),
    )

    private fun server() = ScriptedTenants().apply {
        projects = listOf(Shared("s1", "a", name = "Garden"), Shared("s2", "b", name = "Roof"))
        fun pinned(id: String, order: Int) =
            Scripted(id, "projects", mapOf("name" to id, "pinned" to true, "pinnedOrder" to order))
        add("s1", pinned("a", 1))
        add("s2", pinned("b", 3))
        habits["s1"] = listOf("done", "missed")
        habits["s2"] = listOf("done")
    }

    private suspend fun load(server: ScriptedTenants, personal: Overview = own): Overview {
        val repository = MergedOverviewRepository(PersonalOverview(RepositoryResult.Content(personal)), server.shared)
        val result = LoadOverview(repository)()
        return assertIs<RepositoryResult.Content<Overview>>(result).value
    }

    @Test fun `the pins of every tenant are one list in their order and the habit numbers are added`() = runTest {
        val loaded = load(server())

        assertEquals(listOf("a", "mine", "b"), loaded.projects.map { it.id })
        assertEquals(listOf(Tenant.Space("s1"), Tenant.Personal, Tenant.Space("s2")), loaded.projects.map { it.tenant })
        assertEquals(listOf(true, false, true), loaded.projects.map { it.shared })
        assertEquals(5 to 3, loaded.summary.habitsScheduledToday to loaded.summary.habitsDoneToday)
        assertEquals(5, loaded.summary.habitCount)
    }

    @Test fun `a shared project that fails is named and its numbers are left out`() = runTest {
        val server = server().apply { failing += "s2" }

        val loaded = load(server)

        assertEquals(listOf("a", "mine"), loaded.projects.map { it.id })
        assertEquals(listOf("Roof"), loaded.unavailableProjects)
        assertEquals(4, loaded.summary.habitCount)
    }

    @Test fun `a pin the personal answer still holds after sharing counts once, as shared`() = runTest {
        val twice = own.copy(projects = listOf(OverviewProject("a", "a", null, null, true, 9.0)))

        val loaded = load(server(), twice)

        assertEquals(listOf("a" to true, "b" to true), loaded.projects.map { it.id to it.shared })
    }

    @Test fun `without a shared project the overview is the personal one and a failure is kept`() = runTest {
        val server = ScriptedTenants()

        assertEquals(own, load(server))
        val failed = MergedOverviewRepository(
            PersonalOverview(RepositoryResult.Failure(FailureKind.UNAVAILABLE)),
            server.shared,
        ).load()
        assertEquals(RepositoryResult.Failure(FailureKind.UNAVAILABLE), failed)
    }
}
