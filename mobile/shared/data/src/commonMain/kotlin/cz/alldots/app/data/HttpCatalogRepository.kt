package cz.alldots.app.data

import cz.alldots.app.core.EntityRef
import cz.alldots.app.core.ProjectRef
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.CLOSED_PROJECT_STATUSES
import cz.alldots.app.domain.CatalogRepository
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.ItemTenants
import cz.alldots.app.domain.PROJECT_PARENT_KEY
import cz.alldots.app.domain.ProjectNode
import cz.alldots.app.domain.ProjectTree
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.SharedProjectsRepository
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.map
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlin.concurrent.atomics.ExperimentalAtomicApi

/**
 * The projects and people of the person, read from their databases of the generic item API. The projects are
 * the ones a person can tie a task or an event to: neither done, archived nor a project a module keeps for itself
 * (one that carries `systemActive`, true or false, as the `pickerFilter` of the projects database says). A project is
 * read with its `parent`, so every project knows where it is nested; one whose parent is trashed comes back without
 * one and is top-level. The projects come in tree order: by the names from the top-level project down, each parent
 * before its children.
 */
internal class HttpCatalogRepository(private val items: ItemsApi) : CatalogRepository {
    override suspend fun projects(): RepositoryResult<List<ProjectRef>> =
        allProjects().map { found -> found.map { it.toProjectNode() }.pickable() }

    override suspend fun projectTree(): RepositoryResult<ProjectTree> =
        allProjects().map { found -> ProjectTree.of(found.map { it.toProjectNode() }) }

    override suspend fun people(): RepositoryResult<List<EntityRef>> =
        everything(WorkKeys.PEOPLE, ItemQuery()).map { found ->
            found.sortedBy { it.name().lowercase() }.map { EntityRef(it.id, it.name()) }
        }

    private suspend fun allProjects(): RepositoryResult<List<ItemDto>> =
        everything(WorkKeys.PROJECTS, PROJECTS_QUERY)

    private suspend fun everything(key: String, query: ItemQuery): RepositoryResult<List<ItemDto>> =
        items.databaseId(key).then { items.queryAll(it, query) }

    private fun ItemDto.name(): String = properties.text(WorkKeys.NAME).orEmpty()
}

/**
 * The projects of every tenant of the person: their own and those of their shared projects, a shared one standing
 * below the project its place names and among the others by its name. The root of a listed shared project is always
 * the space's. Where the read of a shared tenant fails, what [states] remembers of its projects takes their place, or
 * its root alone when it was never read; the personal one and the list of [shared] projects, which is read from it,
 * must be read. The people are those of [personal]. [collections] reads the personal schema, whose `tags` give a
 * shared project the color of the person's area.
 */
@OptIn(ExperimentalAtomicApi::class)
internal class MergedCatalogRepository(
    private val personal: CatalogRepository,
    private val shared: SharedProjectsRepository,
    private val reads: TenantReads,
    private val tenants: ItemTenants,
    private val collections: CollectionReads,
    private val states: TenantStates,
) : CatalogRepository {
    override suspend fun projects(): RepositoryResult<List<ProjectRef>> = allNodes().map { it.nodes.pickable() }

    override suspend fun projectTree(): RepositoryResult<ProjectTree> =
        allNodes().map { ProjectTree.of(it.nodes, it.unread, it.unanswered) }

    override suspend fun people(): RepositoryResult<List<EntityRef>> = personal.people()

    /**
     * The [nodes] of every tenant; [unanswered] are the shared tenants whose read failed and [unread] those of them
     * nothing is remembered of.
     */
    private class AllNodes(val nodes: List<ProjectNode>, val unread: Set<Tenant>, val unanswered: Set<Tenant>)

    /** The nodes of the shared tenants before the personal ones: of a project in two answers the shared one counts. */
    private suspend fun allNodes(): RepositoryResult<AllNodes> {
        val asked = tenants.asking()
        return shared.sharedProjects().then { nodesWith(it, asked) }
    }

    private suspend fun nodesWith(
        projects: List<SharedProject>,
        asked: StoredSession?,
    ): RepositoryResult<AllNodes> {
        val spaces = projects.map { Tenant.Space(it.space.id) }.distinct()
        val epochs = spaces.associateWith { reads.epochOf(it) }
        // Taken before the reads are sent, so an answer that comes after a change is not remembered past it.
        val before = spaces.associateWith { states.of(it) }
        val moments = before.mapValues { it.value.moment() }
        val read = readProjects(listOf<Tenant>(Tenant.Personal) + spaces)
        return read.getValue(Tenant.Personal).map { own ->
            tenants.learn(own.map { it.id }, Tenant.Personal, asked)
            val areaColors = areaColorsFor(projects)
            // A space may be lost while another tenant is still read: nothing of it is told or handed on.
            val kept = projects.filter {
                val space = Tenant.Space(it.space.id)
                reads.epochOf(space) == epochs[space]
            }
            val theirs = kept.map { project ->
                val tenant = Tenant.Space(project.space.id)
                val found = (read.getValue(tenant) as? RepositoryResult.Content)?.value
                if (found != null) before.getValue(tenant).remember(moments.getValue(tenant), found)
                tenants.learn(found.orEmpty().map { it.id } + project.id, tenant, asked)
                tenants.learnRole(tenant, project.space.role == SpaceRole.VIEWER, asked)
                SpaceProjects(project, fresh = found != null, found ?: states.of(tenant).projects.load()?.items)
            }
            val answered = theirs.filter { it.fresh }.mapTo(mutableSetOf<Tenant>()) { it.tenant }
            val remembered = theirs.filter { it.items != null }.map { it.tenant }
            AllNodes(
                merged(theirs, own, areaColors),
                unread = spaces.toSet<Tenant>() - answered - remembered.toSet(),
                unanswered = spaces.toSet<Tenant>() - answered,
            )
        }
    }

    /** Keeps [items], unless a read sent after the one [asked] then has answered already. */
    private fun TenantState.remember(asked: Int, items: List<ItemDto>) = projects.change { kept ->
        kept?.takeIf { it.asked > asked } ?: RememberedProjects(asked, items)
    }

    /** The projects of one shared tenant: [items] just read when [fresh], else remembered, `null` when never read. */
    private class SpaceProjects(val project: SharedProject, val fresh: Boolean, val items: List<ItemDto>?) {
        val tenant: Tenant = Tenant.Space(project.space.id)
    }

    /**
     * The nodes of the shared tenants before the personal ones. The root of a shared project is its space's alone, and
     * a remembered project that was just read in any tenant counts where it was read.
     */
    private fun merged(
        theirs: List<SpaceProjects>,
        own: List<ItemDto>,
        areaColors: Map<String, String>,
    ): List<ProjectNode> {
        val roots = theirs.mapTo(mutableSetOf()) { it.project.id }
        val fresh = (theirs.filter { it.fresh }.flatMap { it.items.orEmpty() } + own).mapTo(mutableSetOf()) { it.id }
        val shared = theirs.flatMap { space ->
            val root = space.project.id
            val found = space.items?.map { it.toProjectNode() }
                ?: listOf(ProjectNode(root, space.project.name, parentId = null))
            space.project.nodesOf(found, areaColors).filter { node ->
                node.id == root || node.id !in roots && (space.fresh || node.id !in fresh)
            }
        }
        return shared + own.filterNot { it.id in roots }.map { it.toProjectNode() }
    }

    private fun SharedProject.nodesOf(nodes: List<ProjectNode>, areaColors: Map<String, String>): List<ProjectNode> {
        val parents = nodes.associate { it.id to it.parentId }
        return nodes.map { node ->
            val root = node.id == id
            node.copy(
                tenant = Tenant.Space(space.id),
                shared = root,
                parentId = if (root) parentId else node.parentId,
                readOnly = space.role == SpaceRole.VIEWER,
                areaColor = areasOf(node.id, parents::get).firstNotNullOfOrNull { areaColors[it] },
            )
        }
    }

    /** The color of each area of the person that has one; empty when no place names an area or without the schema. */
    private suspend fun areaColorsFor(projects: List<SharedProject>): Map<String, String> {
        val named = projects.any { project -> project.places.values.any { !it.areas.isNullOrEmpty() } }
        val schema = if (named) (collections.schema() as? RepositoryResult.Content)?.value else null
        val areas = schema?.database(WorkKeys.PROJECTS)?.properties?.firstOrNull { it.key == WorkKeys.TAGS }
        return areas?.options.orEmpty().mapNotNull { option -> option.color?.let { option.key to it } }.toMap()
    }

    /** Every project of each of [from], a page of every tenant that has one in each round. */
    private suspend fun readProjects(from: List<Tenant>): Map<Tenant, RepositoryResult<List<ItemDto>>> {
        val ids = coroutineScope {
            from.map { tenant -> async { tenant to reads.databaseId(tenant, WorkKeys.PROJECTS) } }.awaitAll()
        }
        val results = mutableMapOf<Tenant, RepositoryResult<List<ItemDto>>>()
        val found = mutableMapOf<Tenant, MutableList<ItemDto>>()
        var pending = ids.mapNotNull { (tenant, id) ->
            when (id) {
                is RepositoryResult.Content -> ProjectPage(tenant, id.value, cursor = null)
                is RepositoryResult.Failure -> {
                    results[tenant] = id
                    null
                }
            }
        }
        while (pending.isNotEmpty()) {
            val answers = reads.send(pending.map { it.request() })
            pending = pending.zip(answers).mapNotNull { (page, answer) ->
                when (val decoded = answer.decode<ItemPageDto>()) {
                    is RepositoryResult.Failure -> {
                        results[page.tenant] = decoded
                        null
                    }
                    is RepositoryResult.Content -> {
                        val items = found.getOrPut(page.tenant, ::mutableListOf)
                        items += decoded.value.items
                        val next = decoded.value.nextCursor?.takeIf { items.size < ItemsApi.MAX_ITEMS }
                        if (next == null) {
                            results[page.tenant] = RepositoryResult.Content(items.take(ItemsApi.MAX_ITEMS))
                        }
                        next?.let { page.copy(cursor = it) }
                    }
                }
            }
        }
        return results
    }

    private data class ProjectPage(val tenant: Tenant, val databaseId: String, val cursor: String?) {
        fun request() = TenantRequest(
            tenant,
            HttpMethod.Post,
            "/api/databases/$databaseId/query",
            body = PROJECTS_QUERY.copy(cursor = cursor, limit = ItemsApi.PAGE_SIZE).toJson(),
        )
    }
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

/** The query every project is read with: its `parent` expanded, so it knows where it is nested. */
private val PROJECTS_QUERY = ItemQuery(relations = mapOf(PROJECT_PARENT_KEY to emptyList()))

/** The projects of [this] work can be tied to, as references in tree order; a project listed twice counts once. */
private fun List<ProjectNode>.pickable(): List<ProjectRef> {
    val tree = ProjectTree.of(this)
    return distinctBy { it.id }
        .filterNot { it.closed || it.system }
        .mapNotNull { tree.refOf(it.id) }
        .sortedWith(byPath)
}

/** Projects by the names from the top level down, name by name, ignoring case: a parent comes before its children. */
private val byPath = Comparator<ProjectRef> { first, second ->
    val above = (first.ancestors + first.title).map(String::lowercase)
    val below = (second.ancestors + second.title).map(String::lowercase)
    above.zip(below).firstNotNullOfOrNull { (a, b) -> a.compareTo(b).takeIf { it != 0 } } ?: (above.size - below.size)
}
