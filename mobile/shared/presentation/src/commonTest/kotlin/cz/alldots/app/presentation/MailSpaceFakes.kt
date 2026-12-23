package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.MailContentUnavailable
import cz.alldots.app.core.MailSpaceRefusal
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.MailSpaceItemRef
import cz.alldots.app.domain.MailSpaceOutcome
import cz.alldots.app.domain.MailSpaceProject
import cz.alldots.app.domain.MailSpaceRepository
import cz.alldots.app.domain.MailSpaceSharing
import cz.alldots.app.domain.MailSpaceTask
import cz.alldots.app.domain.ProjectNode
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Space

/** A second space the person owns, next to [FAMILY]. */
internal val CLUB = Space("s3", SpaceRole.OWNER, "UTC", "Klub", "cs")

/** A project of [FAMILY] below another one, as the choice shows it. */
internal val GARDEN = ProjectRef("p1", "Zahrada", parentId = "p0", ancestors = listOf("Dům"))

/** The link to [GARDEN]. */
internal val GARDEN_LINK = MailSpaceProject("s1", "p1")

internal fun <T> spaceDone(value: T): ScriptedStep<MailSpaceOutcome<T>> =
    { RepositoryResult.Content(MailSpaceOutcome.Done(value)) }

internal fun <T> spaceRefused(refusal: MailSpaceRefusal): ScriptedStep<MailSpaceOutcome<T>> =
    { RepositoryResult.Content(MailSpaceOutcome.Refused(refusal)) }

internal fun <T> spaceUnavailable(reason: MailContentUnavailable): ScriptedStep<MailSpaceOutcome<T>> =
    { RepositoryResult.Content(MailSpaceOutcome.Unavailable(reason)) }

/** The writes that name a space from the mail, each answered by its own script. */
internal class ScriptedMailSpaceRepository(
    val links: MailCall<Pair<String, MailSpaceProject>, MailSpaceOutcome<Unit>> = MailCall(spaceDone(Unit)),
    val unlinks: MailCall<String, MailSpaceOutcome<Unit>> = MailCall(spaceDone(Unit)),
    val tasks: MailCall<Triple<String, MailSpaceProject, MailSpaceTask>, MailSpaceOutcome<MailSpaceItemRef>> =
        MailCall(spaceDone(MailSpaceItemRef("s1", "k1"))),
    val copies: MailCall<Triple<String, String, MailSpaceProject>, MailSpaceOutcome<MailSpaceItemRef>> =
        MailCall(spaceDone(MailSpaceItemRef("s1", "f1"))),
) : MailSpaceRepository {
    override suspend fun link(threadId: String, project: MailSpaceProject) = links.answer(threadId to project)

    override suspend fun unlink(threadId: String) = unlinks.answer(threadId)

    override suspend fun createTask(threadId: String, project: MailSpaceProject, task: MailSpaceTask) =
        tasks.answer(Triple(threadId, project, task))

    override suspend fun copyAttachment(emailId: String, attachmentId: String, project: MailSpaceProject) =
        copies.answer(Triple(emailId, attachmentId, project))
}

/** The projects of every space: [open] are the ones offered, [tree] every live one. [asked] are the spaces read. */
internal class FakeSpaceCatalogs(
    var open: RepositoryResult<List<ProjectRef>> = RepositoryResult.Content(listOf(GARDEN)),
    var tree: RepositoryResult<ProjectTree> = RepositoryResult.Content(
        ProjectTree.of(
            listOf(
                ProjectNode("p0", "Dům", null),
                ProjectNode("p1", "Zahrada", "p0"),
                ProjectNode("p2", "Hotovo", null, closed = true),
            ),
        ),
    ),
) {
    val asked = mutableListOf<String>()

    /** What answers the open projects of a space in the place of [open]. */
    var openStep: (suspend (String) -> RepositoryResult<List<ProjectRef>>)? = null

    fun of(spaceId: String) = object : CatalogRepository {
        override suspend fun projects(): RepositoryResult<List<ProjectRef>> {
            asked += "projects:$spaceId"
            return openStep?.invoke(spaceId) ?: open
        }

        override suspend fun projectTree() = tree.also { asked += "tree:$spaceId" }

        override suspend fun people() = RepositoryResult.Content(emptyList<EntityRef>())
    }
}

internal fun mailSpaces(
    spaces: FakeSpaces = FakeSpaces(),
    writes: ScriptedMailSpaceRepository = ScriptedMailSpaceRepository(),
    catalogs: FakeSpaceCatalogs = FakeSpaceCatalogs(),
) = MailSpaceSharing(spaces, writes, catalogs::of)
