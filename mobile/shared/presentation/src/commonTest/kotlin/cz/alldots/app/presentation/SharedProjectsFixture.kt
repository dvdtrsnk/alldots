package cz.alldots.app.presentation

import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.ProjectNode
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SpaceDirectory
import cz.alldots.app.domain.TaskList
import cz.alldots.app.domain.TaskLists
import cz.alldots.app.domain.TaskScope
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.WorkItem
import cz.alldots.app.domain.spaceId

val OWN_PROJECT = ProjectRef("p-own", "Domov", "#111111")
val SHARED_PROJECT = ProjectRef("p-shared", "Chata", "#222222", spaceId = "s1", isShared = true)
val SHARED_SUBPROJECT = ProjectRef("p-sub", "Střecha", "#333333", "p-shared", listOf("Chata"), spaceId = "s1")
val OTHER_SHARED = ProjectRef("p-other", "Klub", "#444444", spaceId = "s3", isShared = true)
val READ_ONLY_PROJECT = ProjectRef("p-view", "Spolek", "#555555", spaceId = "s2", isShared = true, readOnly = true)

private fun ProjectRef.node() = ProjectNode(
    id = id,
    title = title,
    parentId = parentId,
    color = color,
    tenant = spaceId?.let { Tenant.Space(it) } ?: Tenant.Personal,
    shared = isShared,
    readOnly = readOnly,
)

/** The merged task list and catalog of a person with [projects]; [tasks] is what every tab of the list holds. */
class SharedProjectsFixture(
    private val fake: FakeWork,
    projects: List<ProjectRef> = listOf(OWN_PROJECT, SHARED_PROJECT, SHARED_SUBPROJECT, OTHER_SHARED, READ_ONLY_PROJECT),
) {
    var tasks: List<WorkItem> = emptyList()
    var unavailable: List<String> = emptyList()
    val spaces = FakeSpaces()

    init {
        fake.projectAnswer = RepositoryResult.Content(projects)
        fake.projectTreeAnswer = RepositoryResult.Content(ProjectTree.of(projects.map { it.node() }))
    }

    val lists = object : TaskLists {
        override suspend fun list(scope: TaskScope): RepositoryResult<TaskList> =
            RepositoryResult.Content(TaskList(tasks, unavailable))
    }

    fun directoryOf(spaceId: String) = SpaceDirectory(spaceId, spaces) { "u1" }
}

fun WorkItem.inSpace(spaceId: String = "s1") = copy(tenant = Tenant.Space(spaceId))

val WorkItem.spaceId: String? get() = tenant.spaceId
