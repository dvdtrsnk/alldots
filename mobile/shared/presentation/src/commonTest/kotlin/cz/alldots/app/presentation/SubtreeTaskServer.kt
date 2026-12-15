package cz.alldots.app.presentation

import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.ProjectContext
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RelationTarget
import cz.alldots.app.domain.WorkItem

/**
 * The tasks of a server whose projects nest, kept the way the server keeps them: each task with every project edge it
 * was written with. A read of one project answers the way the server's subtree filter does: the tasks tied to the
 * project and, with its subprojects on, those tied to any project below it. The tree is built from the project items
 * of the test by the code the app builds it with, and the server holds no task a test did not store or ask to create.
 */
internal class SubtreeTaskServer(projects: List<CollectionItem>) {
    val tree: ProjectTree = ProjectContext(nestedProjectsDb, projects).tree

    /** One stored task. [projectIds] is every project edge it carries: a task made in one project's list has one. */
    data class Stored(val id: String, val title: String, val projectIds: List<String>)

    private val rows = mutableListOf<Stored>()

    /** Every task, in the order they were stored. */
    val tasks: List<Stored> get() = rows.toList()

    /** Stores a task with the [projectIds] it was written with, as a create or a seeding of the server does. */
    fun store(title: String, projectIds: List<String>): Stored =
        Stored("t${rows.size + 1}", title, projectIds).also { rows += it }

    /** What the server answers for [projectId]: its own tasks, and with [includeSubprojects] those below it too. */
    fun tasksOf(projectId: String, includeSubprojects: Boolean): List<Stored> {
        val reached = if (includeSubprojects) tree.subtreeOf(projectId) else setOf(projectId)
        return rows.filter { task -> task.projectIds.any { it in reached } }
    }

    /** [task] as the Tasks list reads it: its first project edge as the project, with the names above it. */
    fun asWork(task: Stored): WorkItem =
        aTask(task.id, project = task.projectIds.firstOrNull()?.let(tree::refOf)).copy(title = task.title)

    /** [task] as a collection reads it: a name and a `project` relation with a target for each edge. */
    fun asCollectionItem(task: Stored): CollectionItem {
        val targets = task.projectIds.mapNotNull(tree::node).map { project ->
            RelationTarget(project.id, "projects", project.title, project.color)
        }
        val values = buildMap<String, FieldValue> {
            put("name", FieldValue.Text(task.title))
            if (targets.isNotEmpty()) put("project", FieldValue.Targets(targets))
        }
        return CollectionItem(task.id, TASKS_DB, values, emptyMap(), "2026-10-01", "v-${task.id}")
    }
}
