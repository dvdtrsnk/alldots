package cz.alldots.app.domain

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.ProjectRef

/** The deepest a project tree may grow, a top-level project being level 1; the server's guard refuses a deeper one. */
const val PROJECT_TREE_MAX_DEPTH = 10

/** What tells the names above a project from its own where a path is shown or searched: "Parent > Child". */
const val PROJECT_PATH_SEPARATOR = " > "

/**
 * Whether [search] is held, ignoring case, by this path of project names joined by [PROJECT_PATH_SEPARATOR], so that a
 * project is found by its own name and by the name of any project above it. A blank [search] matches every path.
 */
fun List<String>.pathMatches(search: String): Boolean {
    val wanted = search.trim().lowercase()
    return wanted.isEmpty() || joinToString(PROJECT_PATH_SEPARATOR).lowercase().contains(wanted)
}

/**
 * One live project as the tree reads it. [parentId] is what the project's `parent` relation names, `null` for none; a
 * parent the server did not send (trashed, or not shared) is simply not in the list the tree is built from. [closed]
 * is a project that is done or archived, [system] one a module keeps for itself, which the server never nests.
 */
data class ProjectNode(
    val id: String,
    val title: String,
    val parentId: String?,
    val color: String? = null,
    val closed: Boolean = false,
    val system: Boolean = false,
    val tenant: Tenant = Tenant.Personal,
    /** The root of a shared project. */
    val shared: Boolean = false,
    val readOnly: Boolean = false,
    /** The color of the person's own area of a shared project, which the server does not know. */
    val areaColor: String? = null,
) {
    /** The color the calendar draws the events of a shared project in; `null` for a personal one. */
    val eventColor: String?
        get() = if (tenant is Tenant.Space) areaColor ?: color ?: SHARED_EVENT_COLOR else null
}

/** The tenant the project lives in. */
val ProjectRef.tenant: Tenant get() = tenantOf(spaceId)

/** Why a project that [this], the tree just read or `null` without one, does not hold cannot be used. */
fun ProjectTree?.failureOfMissing(): FailureKind =
    if (this == null || unanswered.isNotEmpty()) FailureKind.UNAVAILABLE else FailureKind.NOT_FOUND

/** A space whose projects were not read is not known to hold none, so nothing is offered for it. */
suspend fun CatalogRepository.projectsOf(tree: ProjectTree, space: Tenant): RepositoryResult<List<ProjectRef>> =
    if (space in tree.unread) RepositoryResult.Failure(FailureKind.UNAVAILABLE) else projects()

/**
 * Whether choosing [projectId] (`null` for none) for an item of the tenant [from] that is in [currentProjectId] takes
 * the item to another tenant, which leaving a shared project for none does too. [chosen] is the project [projectId]
 * names; a project nobody offers takes the item nowhere.
 */
fun movesToAnotherTenant(from: Tenant, currentProjectId: String?, projectId: String?, chosen: ProjectRef?): Boolean =
    projectId != currentProjectId &&
        (projectId == null || chosen != null) &&
        (chosen?.tenant ?: Tenant.Personal) != from

/**
 * The projects as a forest, built from the `parent` relation of each. It is the one place that knows what lies below
 * a project: the task list, the tree of the all-projects page, the move picker and the close offer all ask it.
 *
 * A project whose parent is missing from the list, is itself, or would close a cycle reads as a top-level project; of
 * the projects of a cycle, the one that comes last in the incoming order is the one that is cut loose, so the same
 * list always gives the same tree. Roots and the children of each project keep the order they came in. Nothing here
 * recurses, so a tree of any depth builds and walks.
 */
class ProjectTree private constructor(
    private val nodes: Map<String, ProjectNode>,
    private val parents: Map<String, String>,
    private val children: Map<String, List<String>>,
    /** The shared tenants nothing was ever read of: of theirs the tree holds the root alone. */
    val unread: Set<Tenant>,
    /** Every shared tenant whose last read failed, so a project of theirs that is missing is not known to be gone. */
    val unanswered: Set<Tenant>,
) {
    /** The ids of the top-level projects. */
    val roots: List<String> = nodes.keys.filter { it !in parents }

    /** Every project, each parent right before its children: the order a tree list shows them in. */
    val ids: List<String> by lazy { roots.flatMap { listOf(it) + descendantsOf(it) } }

    operator fun contains(id: String): Boolean = id in nodes

    fun node(id: String): ProjectNode? = nodes[id]

    /** The project [id] is nested under; `null` for a top-level or an unknown project. */
    fun parentOf(id: String): String? = parents[id]

    fun childrenOf(id: String): List<String> = children[id].orEmpty()

    /** Every project below [id], each parent before its children (depth first); [id] itself is not in it. */
    fun descendantsOf(id: String): List<String> {
        val found = ArrayList<String>()
        val pending = ArrayDeque<String>()
        children[id]?.asReversed()?.forEach(pending::addLast)
        while (pending.isNotEmpty()) {
            val next = pending.removeLast()
            found += next
            children[next]?.asReversed()?.forEach(pending::addLast)
        }
        return found
    }

    /** [id] and every project below it: what a task of the project's list or the project's content is read over. */
    fun subtreeOf(id: String): Set<String> = linkedSetOf(id).also { it.addAll(descendantsOf(id)) }

    /** The projects above [id], the top-level one first and the parent last; empty for a top-level project. */
    fun ancestorsOf(id: String): List<String> {
        val above = ArrayList<String>()
        var current = parents[id]
        while (current != null) {
            above += current
            current = parents[current]
        }
        return above.asReversed()
    }

    /** The level of [id], 1 for a top-level project; 0 for an unknown one. */
    fun levelOf(id: String): Int = if (id in nodes) ancestorsOf(id).size + 1 else 0

    /** The names from the top-level project down to [id] itself; empty for an unknown project. */
    fun pathOf(id: String): List<String> =
        if (id in nodes) (ancestorsOf(id) + id).mapNotNull { nodes[it]?.title } else emptyList()

    /** [id] as the reference a task, an event or a picker holds, with its parent and the names above it. */
    fun refOf(id: String): ProjectRef? = nodes[id]?.let { project ->
        ProjectRef(
            id = project.id,
            title = project.title,
            color = project.color,
            parentId = parents[id],
            ancestors = pathOf(id).dropLast(1),
            spaceId = project.tenant.spaceId,
            isShared = project.shared,
            readOnly = project.readOnly,
            eventColor = project.eventColor,
        )
    }

    companion object {
        /** The tree of [projects]; a project listed twice counts once, as its first entry says. */
        fun of(
            projects: List<ProjectNode>,
            unread: Set<Tenant> = emptySet(),
            unanswered: Set<Tenant> = unread,
        ): ProjectTree {
            val nodes = LinkedHashMap<String, ProjectNode>()
            projects.forEach { if (it.id !in nodes) nodes[it.id] = it }
            val parents = HashMap<String, String>()
            for (project in nodes.values) {
                val parent = project.parentId ?: continue
                if (parent in nodes && parent != project.id && !reaches(parents, parent, project.id)) {
                    parents[project.id] = parent
                }
            }
            val children = LinkedHashMap<String, MutableList<String>>()
            nodes.keys.forEach { id -> parents[id]?.let { children.getOrPut(it, ::mutableListOf).add(id) } }
            return ProjectTree(nodes, parents, children, unread, unanswered)
        }

        /** Whether walking up from [from] along [parents] meets [target]; [parents] holds no cycle. */
        private fun reaches(parents: Map<String, String>, from: String, target: String): Boolean {
            var current: String? = from
            while (current != null) {
                if (current == target) return true
                current = parents[current]
            }
            return false
        }
    }
}
