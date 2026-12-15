package cz.alldots.app.data

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.domain.CLOSED_PROJECT_STATUSES
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.PROJECT_PARENT_KEY
import cz.alldots.app.domain.ProjectNode
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/**
 * The projects and people of the person, read from their databases of the generic item API. The projects are
 * the ones a person can tie a task or an event to: neither done, archived nor a project a module keeps for itself
 * (one that carries `systemActive`, true or false, as the `pickerFilter` of the projects database says). A project is
 * read with its `parent`, so every project knows where it is nested; one whose parent is trashed comes back without
 * one and is top-level. The projects come in tree order: by the names from the top-level project down, each parent
 * before its children.
 */
internal class HttpCatalogRepository(private val items: ItemsApi) : CatalogRepository {
    override suspend fun projects(): RepositoryResult<List<ProjectRef>> = allProjects().map { found ->
        val nodes = found.map { it.toProjectNode() }
        val tree = ProjectTree.of(nodes)
        nodes
            .filterNot { it.closed || it.system }
            .mapNotNull { tree.refOf(it.id) }
            .sortedWith(byPath)
    }

    override suspend fun projectTree(): RepositoryResult<ProjectTree> =
        allProjects().map { found -> ProjectTree.of(found.map { it.toProjectNode() }) }

    override suspend fun people(): RepositoryResult<List<EntityRef>> =
        everything(WorkKeys.PEOPLE, ItemQuery()).map { found ->
            found.sortedBy { it.name().lowercase() }.map { EntityRef(it.id, it.name()) }
        }

    private suspend fun allProjects(): RepositoryResult<List<ItemDto>> =
        everything(WorkKeys.PROJECTS, ItemQuery(relations = mapOf(PROJECT_PARENT_KEY to emptyList())))

    private suspend fun everything(key: String, query: ItemQuery): RepositoryResult<List<ItemDto>> =
        items.databaseId(key).then { items.queryAll(it, query) }

    private fun ItemDto.name(): String = properties.text(WorkKeys.NAME).orEmpty()
}

/** The project [this] item is, as the tree reads it; its `parent` relation must have been asked for. */
internal fun ItemDto.toProjectNode(): ProjectNode = ProjectNode(
    id = id,
    title = properties.text(WorkKeys.NAME).orEmpty(),
    parentId = relations[PROJECT_PARENT_KEY].orEmpty().firstOrNull { !it.hidden }?.id,
    color = properties.text(WorkKeys.COLOR),
    closed = properties.text(WorkKeys.STATUS) in CLOSED_PROJECT_STATUSES,
    system = (properties[WorkKeys.SYSTEM_ACTIVE] as? JsonPrimitive)?.booleanOrNull != null,
)

/** Projects by the names from the top level down, name by name, ignoring case: a parent comes before its children. */
private val byPath = Comparator<ProjectRef> { first, second ->
    val above = (first.ancestors + first.title).map(String::lowercase)
    val below = (second.ancestors + second.title).map(String::lowercase)
    above.zip(below).firstNotNullOfOrNull { (a, b) -> a.compareTo(b).takeIf { it != 0 } } ?: (above.size - below.size)
}
