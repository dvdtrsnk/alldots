package cz.alldots.app.presentation

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.MailContentUnavailable
import cz.alldots.app.core.MailSharePreview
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
import cz.alldots.app.domain.PlaceChange
import cz.alldots.app.domain.ProjectNode
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.SharedProjectPlace
import cz.alldots.app.domain.SharedProjectsRepository
import cz.alldots.app.domain.Space
import cz.alldots.app.domain.SpaceProject
import cz.alldots.app.domain.Tenant

/** A second space the person owns, next to [FAMILY]. */
internal val CLUB = Space("s3", SpaceRole.OWNER, "UTC", SpaceProject("p-s3", "Klub"))

/** A subproject of the shared project of [FAMILY], as the choice shows it. */
internal val GARDEN = ProjectRef("p1", "Zahrada", parentId = "p0", ancestors = listOf("Dům"), spaceId = "s1")

/** The shared project that [space] holds, whose root project is [id]. */
internal fun sharedProject(space: Space, id: String, name: String = space.project.name) =
    SharedProject(space, id, name, emptyMap())

/** The shared projects of the person: [listed], or what [step] answers in its place. */
internal class FakeSharedProjects(
    var listed: List<SharedProject> = listOf(sharedProject(FAMILY, "p0"), sharedProject(TEAM, "t0")),
) : SharedProjectsRepository {
    var step: (suspend () -> RepositoryResult<List<SharedProject>>)? = null

    override suspend fun sharedProjects(): RepositoryResult<List<SharedProject>> =
        heldBack() ?: step?.invoke() ?: RepositoryResult.Content(listed)

    override suspend fun setPlace(projectId: String, change: PlaceChange): RepositoryResult<SharedProjectPlace> =
        heldBack() ?: RepositoryResult.Failure(FailureKind.REJECTED)
}

/** A project of the shared project of [CLUB]. */
internal val HALL = ProjectRef("c1", "Klubovna", spaceId = "s3")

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
    val unlinks: MailCall<Pair<String, MailSpaceProject>, MailSpaceOutcome<Unit>> = MailCall(spaceDone(Unit)),
    val previews: MailCall<Pair<String, MailSpaceProject>, MailSharePreview> =
        MailCall(mailContent(MailSharePreview(3, 1, 1024, true))),
    val tasks: MailCall<Triple<String, MailSpaceProject, MailSpaceTask>, MailSpaceOutcome<MailSpaceItemRef>> =
        MailCall(spaceDone(MailSpaceItemRef("s1", "k1"))),
    val copies: MailCall<Triple<String, String, MailSpaceProject>, MailSpaceOutcome<MailSpaceItemRef>> =
        MailCall(spaceDone(MailSpaceItemRef("s1", "f1"))),
) : MailSpaceRepository {
    override suspend fun link(threadId: String, project: MailSpaceProject) = links.answer(threadId to project)

    override suspend fun unlink(threadId: String, project: MailSpaceProject) = unlinks.answer(threadId to project)

    override suspend fun preview(threadId: String, project: MailSpaceProject) = previews.answer(threadId to project)

    override suspend fun createTask(threadId: String, project: MailSpaceProject, task: MailSpaceTask) =
        tasks.answer(Triple(threadId, project, task))

    override suspend fun copyAttachment(emailId: String, attachmentId: String, project: MailSpaceProject) =
        copies.answer(Triple(emailId, attachmentId, project))
}

/**
 * The projects of the person and of the shared ones: [open] are the ones offered, [tree] every live one. [asked] are
 * the reads made.
 */
internal class FakeSharedCatalog(
    var open: RepositoryResult<List<ProjectRef>> = RepositoryResult.Content(listOf(GARDEN, HALL)),
    var tree: RepositoryResult<ProjectTree> = RepositoryResult.Content(
        ProjectTree.of(
            listOf(
                ProjectNode("p0", "Dům", null, tenant = Tenant.Space("s1")),
                ProjectNode("p1", "Zahrada", "p0", tenant = Tenant.Space("s1")),
                ProjectNode("p2", "Hotovo", null, closed = true, tenant = Tenant.Space("s1")),
                ProjectNode("c1", "Klubovna", null, tenant = Tenant.Space("s3")),
            ),
        ),
    ),
) : CatalogRepository {
    val asked = mutableListOf<String>()

    /** What answers the open projects in the place of [open]. */
    var openStep: (suspend () -> RepositoryResult<List<ProjectRef>>)? = null

    override suspend fun projects(): RepositoryResult<List<ProjectRef>> {
        heldBack()?.let { return it }
        asked += "projects"
        return openStep?.invoke() ?: open
    }

    override suspend fun projectTree() = heldBack() ?: tree.also { asked += "tree" }

    override suspend fun people() = heldBack() ?: RepositoryResult.Content(emptyList<EntityRef>())
}

internal fun mailSpaces(
    projects: FakeSharedProjects = FakeSharedProjects(),
    writes: ScriptedMailSpaceRepository = ScriptedMailSpaceRepository(),
    catalog: FakeSharedCatalog = FakeSharedCatalog(),
) = MailSpaceSharing(projects, writes, catalog)
