package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals

class NamedEventMergesTest {
    private fun proposal(space: String) = EventMergeProposal("p-$space", space, "Space $space", "e", "Event")

    private val merges = object : EventMergeRepository {
        var answer: RepositoryResult<List<EventMergeProposal>> =
            RepositoryResult.Content(listOf(proposal("a"), proposal("hand")))

        override suspend fun proposals(eventId: String) = answer

        override suspend fun accept(proposalId: String) = error("not used")

        override suspend fun dismiss(proposalId: String) = error("not used")
    }

    private var projects: RepositoryResult<List<SharedProject>> = RepositoryResult.Content(
        listOf(
            SharedProject(
                Space("a", SpaceRole.EDITOR, "UTC", "en", SpaceProject("p-a", "S")),
                "p",
                "Project",
                emptyMap(),
            ),
        ),
    )
    private var reads = 0

    private val shared = object : SharedProjectsRepository {
        override suspend fun sharedProjects(): RepositoryResult<List<SharedProject>> = projects.also { reads += 1 }

        override suspend fun setPlace(projectId: String, change: PlaceChange) = error("not used")
    }

    private suspend fun names(): List<String>? =
        (NamedEventMerges(merges, shared).proposals("event") as? RepositoryResult.Content)?.value?.map { it.spaceName }

    @Test fun `a proposal into an event of a shared project names the project`() = runTest {
        assertEquals(listOf("Project", "Space hand"), names())
    }

    @Test fun `proposals stay as they came when the projects cannot be read`() = runTest {
        projects = RepositoryResult.Failure(FailureKind.UNAVAILABLE)

        assertEquals(listOf("Space a", "Space hand"), names())
    }

    @Test fun `no project is read without a proposal and a failure is handed on`() = runTest {
        merges.answer = RepositoryResult.Content(emptyList())
        assertEquals(emptyList(), names())
        merges.answer = RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        assertEquals(null, names())
        assertEquals(0, reads)
    }
}
