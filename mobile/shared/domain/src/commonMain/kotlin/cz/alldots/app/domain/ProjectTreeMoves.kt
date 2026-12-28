package cz.alldots.app.domain

import cz.alldots.app.core.ProjectTreeRefusal

/**
 * Why [projectId] cannot be put under [parentId] (`null`, a top-level project, is always allowed), by the server's own
 * order of checks: itself, a system project on either side, a parent that lies below it, a tree that would pass
 * [PROJECT_TREE_MAX_DEPTH]. The cycle check needs both projects in the tree; a project or parent the tree does not
 * know is otherwise judged by what is known of it: a parent that is the project itself, a system project on either
 * side, the level of the parent. Moving a project under the parent it already has is no refusal.
 */
fun ProjectTree.refusalOfMove(projectId: String, parentId: String?): ProjectTreeRefusal? {
    val project = node(projectId)
    val parent = parentId?.let(::node)
    return when {
        parentId == null -> null
        parentId == projectId -> ProjectTreeRefusal.OWN_PARENT
        project?.system == true || parent?.system == true -> ProjectTreeRefusal.SYSTEM_NOT_NESTABLE
        project != null && parent != null && parent.id in descendantsOf(projectId) -> ProjectTreeRefusal.CYCLE
        parent != null && levelOf(parent.id) + heightOf(projectId) > PROJECT_TREE_MAX_DEPTH ->
            ProjectTreeRefusal.DEPTH_EXCEEDED
        else -> null
    }
}

/**
 * The projects [projectId] may be put under, in tree order: the ones [refusalOfMove] has nothing against, which leaves
 * out the project itself, everything below it, a system project (on either side, so a system [projectId] has no target
 * at all) and a project so deep that [projectId] and what is below it would pass [PROJECT_TREE_MAX_DEPTH]. It asks
 * [refusalOfMove] for each candidate, so a picker built on it can never offer a move the domain refuses.
 */
fun ProjectTree.moveTargetsOf(projectId: String): List<String> =
    ids.filter { it != projectId && refusalOfMove(projectId, it) == null }

/** The levels [id] and what is below it take up: 1 for a project without children. */
private fun ProjectTree.heightOf(id: String): Int {
    val level = levelOf(id)
    val deepest = descendantsOf(id).maxOfOrNull(::levelOf) ?: level
    return deepest - level + 1
}
