package cz.alldots.app.data

import cz.alldots.app.core.FailureKind
import cz.alldots.app.core.SpaceRole
import cz.alldots.app.domain.BlobContent
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionItem
import cz.alldots.app.domain.CollectionPage
import cz.alldots.app.domain.CollectionQuery
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.CollectionSchema
import cz.alldots.app.domain.CollectionScope
import cz.alldots.app.domain.DeleteImpact
import cz.alldots.app.domain.FacetResult
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.FilterTree
import cz.alldots.app.domain.LoadProjectContext
import cz.alldots.app.domain.PROJECTS_DATABASE_KEY
import cz.alldots.app.domain.PROJECT_PARENT_KEY
import cz.alldots.app.domain.PageContent
import cz.alldots.app.domain.ProjectMailRef
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.QUERY_ALL_LIMIT
import cz.alldots.app.domain.QueryAllItems
import cz.alldots.app.domain.RelatedAnswer
import cz.alldots.app.domain.RelatedCollection
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.map
import cz.alldots.app.domain.tenantOf
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.concurrent.atomics.ExperimentalAtomicApi

private const val COMPANIES_KEY = "companies"
private const val FILES_KEY = "files"
private const val HEALTH_RECORDS_KEY = "healthRecords"
private const val TRANSCRIPTS_KEY = "transcripts"

/** The databases that list what every shared project of the person holds too. */
private val MERGED_DATABASES = setOf(
    WorkKeys.EVENTS, WorkKeys.TASKS, TRANSCRIPTS_KEY, FILES_KEY, WorkKeys.PEOPLE, COMPANIES_KEY, HEALTH_RECORDS_KEY,
)

/** The databases whose items are copied into a shared project that uses them. */
internal val COPIED_DATABASES = setOf(WorkKeys.PEOPLE, COMPANIES_KEY, FILES_KEY, HEALTH_RECORDS_KEY)

/**
 * [this] with the ids its scope names as the server knows them now: copies and the shared projects below are looked
 * for on the device, also for a screen that was opened with an id the device made.
 */
private suspend fun CollectionQuery.lasting(personal: AuthenticatedApi): CollectionQuery = when (val scope = scope) {
    CollectionScope.Everything -> this
    is CollectionScope.Related -> copy(scope = scope.copy(itemId = personal.lastingId(scope.itemId)))
    is CollectionScope.Matching -> {
        val tree = ApiJson.parseToJsonElement(scope.filter.json)
        val ids = referenced(tree).associate { it.second to personal.lastingId(it.second) }
            .filter { it.key != it.value }
        if (ids.isEmpty()) this
        else copy(scope = CollectionScope.Matching(FilterTree(replacing(tree, ids).toString())))
    }
}

/**
 * The reads of a screen of [own] where the person shares projects: its lists, counts and pages hold what every tenant
 * has of them, as one. Everything not merged goes to [reads], the reads of [own]. Every item answered says which tenant
 * it is of. Without a shared project everything is read as [reads] does it.
 */
@OptIn(ExperimentalAtomicApi::class)
@Suppress("TooManyFunctions") // The reads of the generic item API, each with its merge.
class MergedCollectionReads(
    private val own: Tenant,
    private val reads: CollectionReads,
    private val shared: SharedContent,
) : CollectionReads {
    private val selections = TenantSelections(shared.states)

    private val targets = SharedTargets(shared)

    private val pages = MergedPages(shared, selections, ::parentsAround) { database, items, project, parents ->
        seen(database, items, project, parents)
    }

    private val counts = MergedFacets(selections, pages)

    override suspend fun schema(): RepositoryResult<CollectionSchema> = reads.schema().then { described(it) }

    override suspend fun refreshSchema(): RepositoryResult<CollectionSchema> =
        reads.refreshSchema().then { described(it) }

    @Suppress("ReturnCount") // Each early return is a failure or a case with nothing more to do.
    private suspend fun described(schema: CollectionSchema): RepositoryResult<CollectionSchema> {
        var areas = schema
        if (own != Tenant.Personal) {
            // A shared project is shown with the person's areas.
            when (val personal = shared.personalReads.schema()) {
                is RepositoryResult.Failure -> return personal
                is RepositoryResult.Content -> areas = schema.withAreasOf(personal.value)
            }
        }
        return RepositoryResult.Content(areas.copy(databases = areas.databases.map(withNotedOptions)))
    }

    override fun relationOfNew(database: CollectionDatabase, scope: CollectionScope): Pair<String, String>? =
        reads.relationOfNew(database, scope)

    override val withNotedOptions: (CollectionDatabase) -> CollectionDatabase
        get() = { it.withSpaceOptions(shared.states.options()) }

    override suspend fun query(
        database: CollectionDatabase,
        query: CollectionQuery,
    ): RepositoryResult<CollectionPage> = shared.tenants.startingHere {
        val projects = shared.projects()
        val read = listed(database, query.lasting(shared.personal), projects)
        // The list read the copies, where it shows the person's own items at all.
        return@startingHere when (read) {
            is RepositoryResult.Failure -> read
            is RepositoryResult.Content -> {
                val named = targets.named(database, read.value.items, projects)
                val items = if (own != Tenant.Personal) named
                else shared.withCopyProjects(database, named, query.expand, projects)
                RepositoryResult.Content(read.value.copy(items = items.map { it.withSharedProjects(projects) }))
            }
        }
    }

    @Suppress("ReturnCount") // Each early return is a failure or a case with nothing more to do.
    private suspend fun listed(
        database: CollectionDatabase,
        query: CollectionQuery,
        projects: List<SharedProject>,
    ): RepositoryResult<CollectionPage> {
        // The tenants a list reads can change while it is paged, so its next page follows the kind of its cursor.
        val merged = query.cursor?.let(::isMergedCursor)
        if (merged == false) return readOwn(database, query, projects)
        val copies = copiesFor(database, query, projects, anew = query.cursor == null)
        val sources = when (val read = sourcesOf(database, query, projects, copies)) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content -> read.value
        }
        return when {
            sources != null -> pages.merge(database, query, sources, copies)
            merged == null -> readOwn(database, query, projects)
            own != Tenant.Personal -> RepositoryResult.Failure(FailureKind.UNAVAILABLE)
            else -> pages.merge(database, query, listOf(personalSource(database.id, database, query)), copies)
        }
    }

    private fun personalSource(databaseId: String, database: CollectionDatabase, query: CollectionQuery): Source {
        val asked = if (database.key == PROJECTS_DATABASE_KEY) query.withParent() else query
        return Source(Tenant.Personal, null, databaseId, asked)
    }

    /** The copies a list of the personal tenant has to leave out or follow; none where it needs none. */
    private suspend fun copiesFor(
        database: CollectionDatabase,
        query: CollectionQuery,
        projects: List<SharedProject>,
        anew: Boolean,
    ): CopyList = when {
        own != Tenant.Personal || projects.isEmpty() -> CopyList()
        database.key == PROJECTS_DATABASE_KEY && query.scope == CollectionScope.Everything -> CopyList()
        database.key in COPIED_DATABASES || query.scope != CollectionScope.Everything -> shared.copies.copies(anew)
        else -> CopyList()
    }

    /** The list of [own] alone, each item saying it is of [own]. */
    private suspend fun readOwn(
        database: CollectionDatabase,
        query: CollectionQuery,
        projects: List<SharedProject>,
    ): RepositoryResult<CollectionPage> {
        val project = projects.firstOrNull { Tenant.Space(it.space.id) == own }
        val asked = if (project != null && database.key == PROJECTS_DATABASE_KEY) query.withParent() else query
        return reads.query(database, asked).then { page ->
            val items = page.items.map { it.copy(tenant = own) }
            val parents = parentsOf(database, project, items)
            parents.failure ?: RepositoryResult.Content(
                page.copy(
                    items = seen(database, items, project, parents),
                    unavailableProjects = (page.unavailableProjects + parents.unavailable).distinct(),
                ),
            )
        }
    }

    private fun CollectionQuery.withParent(): CollectionQuery =
        if (PROJECT_PARENT_KEY in expand) this else copy(expand = expand + PROJECT_PARENT_KEY)

    /** [items], read from the tenant of [project] (or the personal one for `null`), as the person knows them. */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private suspend fun seen(
        database: CollectionDatabase,
        items: List<CollectionItem>,
        project: SharedProject?,
        parents: Parents,
    ): List<CollectionItem> {
        if (project == null) return items
        val tenant = Tenant.Space(project.space.id)
        shared.noteOptions(database, items, tenant)
        val readOnly = project.space.role == SpaceRole.VIEWER
        if (database.key != PROJECTS_DATABASE_KEY) {
            val records = database.key == HEALTH_RECORDS_KEY
            return items.map { it.copy(readOnly = readOnly || records) }
        }
        val parent = project.parentId?.let(parents.targets::get)
        val view = SharedProjectView(project)
        return items.map { view.of(it, parents.inside::get, parent) }
    }

    /** An item may be read without its parent, so only a parent that is there says anything. */
    private fun List<CollectionItem>.parentIds(): Map<String, String> =
        mapNotNull { item -> item.parentId()?.let { item.id to it } }.toMap()

    /** [seen] for one item, with what it needs from elsewhere read first; a failed personal read of that fails. */
    private suspend fun seenAlone(
        database: CollectionDatabase,
        item: CollectionItem,
        project: SharedProject?,
    ): RepositoryResult<CollectionItem> {
        val parents = parentsOf(database, project, listOf(item))
        return parents.failure ?: RepositoryResult.Content(seen(database, listOf(item), project, parents).single())
    }

    private suspend fun parentsOf(
        database: CollectionDatabase,
        project: SharedProject?,
        items: List<CollectionItem>,
    ): Parents = parentsAround(database, if (project == null) emptyMap() else mapOf(project to items), items)

    /**
     * What the projects [answered] by the shared projects need that they do not hold: the parents inside a space that an
     * area depends on, and the projects their roots stand below. Each is read for all the shared projects at once and
     * belongs to this read alone; [loaded] are the items already in hand.
     */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private suspend fun parentsAround(
        database: CollectionDatabase,
        answered: Map<SharedProject, List<CollectionItem>>,
        loaded: List<CollectionItem>,
    ): Parents {
        if (database.key != PROJECTS_DATABASE_KEY) return Parents()
        val (inside, unreadInside) = readParents(database, answered)
        val wanted = answered.keys.mapNotNull { it.parentId }.toSet()
        val inHand = loaded.filter { it.id in wanted }.associateBy { it.id }
        val missing = wanted - inHand.keys
        val (read, unreadAbove) = when (val above = readProjects(database, missing)) {
            is RepositoryResult.Failure -> return Parents(failure = above)
            is RepositoryResult.Content -> above.value
        }
        val found = inHand + read.filterKeys { it in missing }
        val unavailable = (unreadInside + unreadAbove).distinct()
        if (found.isEmpty()) return Parents(inside, unavailable = unavailable)
        // Only a parent in a space can be a shared project itself.
        val roots = if (found.values.all { it.tenant == Tenant.Personal }) {
            emptySet()
        } else {
            shared.projects().mapTo(mutableSetOf()) { it.id }
        }
        val targets = found.mapValues { (_, item) -> parentTarget(database, item, roots) }
        return Parents(inside, targets, unavailable)
    }

    /**
     * The parent of each project of the items [answered], by id, after reading whole the projects of each space where an
     * area of an item depends on a project the items do not hold, and the names of the shared projects that did not
     * answer that read.
     */
    private suspend fun readParents(
        database: CollectionDatabase,
        answered: Map<SharedProject, List<CollectionItem>>,
    ): Pair<Map<String, String?>, List<String>> {
        val held = answered.values.flatten().parentIds()
        val sources = answered.mapNotNull { (project, items) ->
            if (items.all { resolves(it.id, project, held) }) return@mapNotNull null
            val tenant = Tenant.Space(project.space.id)
            val id = databaseIdOrNone(tenant, database)
            Source(tenant, project, id, CollectionQuery(expand = listOf(PROJECT_PARENT_KEY)))
        }
        if (sources.isEmpty()) return held to emptyList()
        val all = pages.readAll(sources, database, asRead = true)
        val read = all.items.values.flatten().associate { it.id to it.parentId() }
        return (held + read) to all.failed.mapNotNull { it.project?.name }
    }

    /**
     * Every project of each tenant that holds one of [ids], by id: a parent of a shared root is one of the person's own,
     * or one of a space, as a project of theirs is after it was shared. Each tenant's list is read once and all of them
     * side by side, as a query is what a batch carries. A shared tenant that does not answer is left out and its project
     * named beside them; a personal read that fails fails.
     */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private suspend fun readProjects(
        database: CollectionDatabase,
        ids: Set<String>,
    ): RepositoryResult<Pair<Map<String, CollectionItem>, List<String>>> {
        if (ids.isEmpty()) return RepositoryResult.Content(emptyMap<String, CollectionItem>() to emptyList())
        val projects = shared.projects()
        val roots = projects.associate { it.id to Tenant.Space(it.space.id) }
        val sources = ids.map { roots[it] ?: shared.tenants.of(it) }.distinct().map { tenant ->
            val id = when (val read = databaseIdIn(tenant, database)) {
                is RepositoryResult.Content -> read.value
                is RepositoryResult.Failure -> if (tenant == Tenant.Personal) return read else ""
            }
            val project = projects.firstOrNull { Tenant.Space(it.space.id) == tenant }
            Source(tenant, project, id, CollectionQuery(expand = listOf(PROJECT_PARENT_KEY)))
        }
        val all = pages.readAll(sources, database, asRead = true)
        // Every tenant is marked failed with the personal one, so none of them is named for it.
        all.failure?.let { return it }
        val found = all.items.values.flatten().associateBy { it.id }
        return RepositoryResult.Content(found to all.failed.mapNotNull { it.project?.name })
    }

    @Suppress("ReturnCount") // Each early return is a failure or a case with nothing more to do.
    private suspend fun personalProjects(): RepositoryResult<List<CollectionItem>> {
        val personal = if (own == Tenant.Personal) reads else shared.personalReads
        val database = when (val read = personal.schema()) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content ->
                read.value.database(PROJECTS_DATABASE_KEY) ?: return RepositoryResult.Content(emptyList())
        }
        return LoadProjectContext(personal)(database).map { it.items }
    }

    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private suspend fun databaseIdIn(tenant: Tenant, database: CollectionDatabase): RepositoryResult<String> {
        if (tenant == own) return RepositoryResult.Content(database.id)
        val key = database.key ?: return RepositoryResult.Failure(FailureKind.NOT_FOUND)
        return shared.reads.databaseId(tenant, key)
    }

    /** [databaseIdIn], empty where it cannot be found: a source without one counts as one that did not answer. */
    private suspend fun databaseIdOrNone(tenant: Tenant, database: CollectionDatabase): String =
        (databaseIdIn(tenant, database) as? RepositoryResult.Content)?.value.orEmpty()

    /**
     * The tenants a list reads and what it asks each, or `null` when [own] alone holds it. A shared tenant whose database
     * cannot be found is one that cannot be read.
     */
    @Suppress("CyclomaticComplexMethod", "ReturnCount") // One branch per case.
    private suspend fun sourcesOf(
        database: CollectionDatabase,
        query: CollectionQuery,
        projects: List<SharedProject>,
        copies: CopyList,
    ): RepositoryResult<List<Source>?> {
        val alone = RepositoryResult.Content(null)
        val key = database.key
        if (key == null || projects.isEmpty()) return alone
        val everything = query.scope == CollectionScope.Everything
        val queries: List<Pair<SharedProject, CollectionQuery>> = when {
            key == PROJECTS_DATABASE_KEY && everything -> projects.map { it to query }
            everything && own == Tenant.Personal && key in MERGED_DATABASES -> projects.map { it to query }
            everything -> return alone
            else -> when (val read = scoped(key, query, projects, copies)) {
                is RepositoryResult.Failure -> return read
                is RepositoryResult.Content -> read.value.ifEmpty { return alone }
            }
        }
        val expanded = key == PROJECTS_DATABASE_KEY
        // A page of a space has its own rows beside those of the projects below it, and the person's tenant has none.
        val first = if (own != Tenant.Personal && !everything) {
            val project = projects.firstOrNull { Tenant.Space(it.space.id) == own }
            Source(own, project, database.id, query, required = true)
        } else {
            val personalId = when {
                own == Tenant.Personal -> database.id
                else -> when (val read = shared.reads.databaseId(Tenant.Personal, key)) {
                    is RepositoryResult.Failure -> return read
                    is RepositoryResult.Content -> read.value
                }
            }
            personalSource(personalId, database, query)
        }
        val others = queries.mapNotNull { (project, asked) ->
            val tenant = Tenant.Space(project.space.id)
            val id = databaseIdOrNone(tenant, database)
            Source(tenant, project, id, if (expanded) asked.withParent() else asked)
        }
        return RepositoryResult.Content(listOf(first) + others)
    }

    /**
     * What each shared project is asked for a list related to a personal item: the same list of the copy a project has of
     * it, or of the shared projects that stand below a personal project.
     */
    private suspend fun scoped(
        key: String,
        query: CollectionQuery,
        projects: List<SharedProject>,
        copies: CopyList,
    ): RepositoryResult<List<Pair<SharedProject, CollectionQuery>>> = when (val scope = query.scope) {
        CollectionScope.Everything -> RepositoryResult.Content(emptyList())
        is CollectionScope.Related -> {
            val copied = copies.of(scope.itemId)
            if (copied.isNotEmpty()) {
                RepositoryResult.Content(
                    projects.mapNotNull { project ->
                        copied[project.space.id]?.let { project to query.copy(scope = scope.copy(itemId = it)) }
                    },
                )
            } else if (scope.includeSubprojects && key != PROJECTS_DATABASE_KEY) {
                below(scope.itemId, projects).map { under ->
                    under.map { it to query.copy(scope = scope.copy(itemId = it.id)) }
                }
            } else {
                RepositoryResult.Content(emptyList())
            }
        }
        is CollectionScope.Matching -> matched(key, query, scope.filter, projects, copies)
    }

    private suspend fun matched(
        key: String,
        query: CollectionQuery,
        filter: FilterTree,
        projects: List<SharedProject>,
        copies: CopyList,
    ): RepositoryResult<List<Pair<SharedProject, CollectionQuery>>> {
        val tree = ApiJson.parseToJsonElement(filter.json)
        val ids = referenced(tree)
        val copied = ids.filter { copies.of(it.second).isNotEmpty() }.map { it.second }
        val subtrees = ids.filter { it.first == SUBTREE && key != PROJECTS_DATABASE_KEY }.map { it.second }
        val under = subtrees.associateWith {
            when (val read = below(it, projects)) {
                is RepositoryResult.Failure -> return read
                is RepositoryResult.Content -> read.value
            }
        }
        val asked = projects.mapNotNull { project ->
            val replaced = buildMap {
                copied.forEach { id -> copies.of(id)[project.space.id]?.let { put(id, it) } }
                under.forEach { (id, shared) -> if (shared.any { it.id == project.id }) put(id, project.id) }
            }
            if (replaced.isEmpty()) null
            else {
                val scoped = CollectionScope.Matching(FilterTree(replacing(tree, replaced).toString()))
                project to query.copy(scope = scoped)
            }
        }
        return RepositoryResult.Content(asked)
    }

    /** The shared projects that stand below the project [projectId], directly or through others. */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private suspend fun below(
        projectId: String,
        projects: List<SharedProject>,
    ): RepositoryResult<List<SharedProject>> {
        if (own != Tenant.Personal) {
            return belowInSpace(own, reads, projectId, projects) { database, places ->
                // A personal project stands below no project of a space, so no place is looked for among them.
                readProjects(database, places.filterTo(mutableSetOf()) { shared.tenants.of(it) != Tenant.Personal })
            }
        }
        val none = RepositoryResult.Content(emptyList<SharedProject>())
        if (projects.any { it.id == projectId }) return none
        val personal = when (val read = personalProjects()) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content -> read.value
        }
        val database = when (val read = reads.schema()) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content -> read.value.database(PROJECTS_DATABASE_KEY) ?: return none
        }
        val parentOf = personal.associate { it.id to it.parentId() }
        return if (personal.none { it.id == projectId } || database.kindOfParent() == null) {
            none
        } else {
            // The way up leads over shared projects too: their root's place, and inside a space its own parent.
            val roots = projects.associateBy { it.id }
            // A parent in a space is read with all the others there, not one by one.
            val elsewhere = projects.mapNotNull { it.parentId }
                .filterTo(mutableSetOf()) { it !in parentOf && it !in roots }
            val theirs = when (val read = readProjects(database, elsewhere)) {
                is RepositoryResult.Failure -> return read
                is RepositoryResult.Content -> read.value.first.mapValues { it.value.parentId() }
            }
            RepositoryResult.Content(projects.filter { leadsTo(it, projectId, parentOf, roots, theirs) })
        }
    }

    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    override suspend fun facets(
        database: CollectionDatabase,
        query: CollectionQuery,
        propertyKeys: List<String>,
    ): RepositoryResult<List<FacetResult>> = shared.tenants.startingHere {
        val projects = shared.projects()
        val query = query.lasting(shared.personal)
        val copies = copiesFor(database, query, projects, anew = false)
        val sources = when (val read = sourcesOf(database, query, projects, copies)) {
            is RepositoryResult.Failure -> return@startingHere read
            is RepositoryResult.Content -> read.value ?: return@startingHere reads.facets(database, query, propertyKeys)
        }
        val counted = database.key == PROJECTS_DATABASE_KEY ||
            (database.key in COPIED_DATABASES && !copies.isEmpty)
        val first = sources.first()
        val others = sources.drop(1).filter { it.databaseId.isNotEmpty() }
        val routes = if (counted) listOf(first) else listOf(first) + others
        val asked = routes.mapNotNull { counts.asked(database, it, propertyKeys) }
        val answers = shared.reads.send(
            asked.map { (source, keys) ->
                TenantRequest(
                    source.tenant,
                    HttpMethod.Post,
                    "/api/databases/${source.databaseId.encodeURLPathPart()}/facets",
                    body = CollectionFilters.facetsBody(database, source.query, keys).toString(),
                )
            },
        )
        val results = mutableMapOf<Tenant, List<FacetResult>>()
        asked.map { it.first }.zip(answers).forEach { (source, answer) ->
            when (val read = answer.decode<FacetsDto>()) {
                is RepositoryResult.Failure -> if (source.required) return@startingHere read
                is RepositoryResult.Content -> results[source.tenant] = read.value.toDomain()
            }
        }
        if (counted) {
            val read = counts.counted(database, query, first to others, copies, propertyKeys)
            results += read
        }
        return@startingHere RepositoryResult.Content(counts.added(database, propertyKeys, results, first.tenant))
    }

    /** The item [itemId], read where it is: an item of a list of several tenants is read in its own. */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    override suspend fun item(
        itemId: String,
        expand: List<String>,
    ): RepositoryResult<CollectionItem> = shared.tenants.startingHere {
        val projects = shared.projects()
        val tenant = shared.tenants.of(itemId, own)
        if (tenant != own) return@startingHere itemElsewhere(tenant, itemId, expand, projects)
        val read = reads.item(itemId, expand)
        if (projects.isEmpty()) return@startingHere read.map { it.copy(tenant = own) }
        return@startingHere read.then { item -> described(item.copy(tenant = own), expand, projects) }
    }

    /** The item [itemId] of [tenant], naming the database of [own] that holds its kind. */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private suspend fun itemElsewhere(
        tenant: Tenant,
        itemId: String,
        expand: List<String>,
        projects: List<SharedProject>,
    ): RepositoryResult<CollectionItem> {
        val theirReads = HttpCollectionReads(shared.api(tenant))
        val theirs = when (val read = theirReads.schema()) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content -> read.value
        }
        val schema = when (val read = schema()) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content -> read.value
        }
        val asked = if (PROJECT_PARENT_KEY in expand) expand else expand + PROJECT_PARENT_KEY
        return theirReads.item(itemId, asked).then { item ->
            val database = theirs.databaseById(item.databaseId)?.key?.let(schema::database)
                ?: return@then RepositoryResult.Failure(FailureKind.NOT_FOUND)
            answeredBy(database, item.copy(databaseId = database.id), tenant).then {
                RepositoryResult.Content(withTargets(database, it, expand, projects))
            }
        }
    }

    /** [item] of [database] as a page shows it: its targets named and marked, then the projects of its copies. */
    private suspend fun withTargets(
        database: CollectionDatabase,
        item: CollectionItem,
        expand: List<String>,
        projects: List<SharedProject>,
    ): CollectionItem {
        val named = targets.named(database, listOf(item), projects, askCopies = true)
            .map { it.withSharedProjects(projects) }
        return shared.withCopyProjects(database, named, expand, projects).single()
    }

    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private suspend fun described(
        item: CollectionItem,
        expand: List<String>,
        projects: List<SharedProject>,
    ): RepositoryResult<CollectionItem> {
        val schema = when (val read = schema()) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content -> read.value
        }
        val database = schema.databaseById(item.databaseId) ?: return RepositoryResult.Content(item)
        val project = projects.firstOrNull { Tenant.Space(it.space.id) == own }
        val viewed = if (project != null) seenAlone(database, item, project) else RepositoryResult.Content(item)
        return viewed.then {
            RepositoryResult.Content(withTargets(database, it, expand, projects))
        }
    }

    /**
     * [item], the stored answer of a write to [tenant], as the person knows it, the projects it names marked as in a
     * list. What it cannot be shown with is left out, as the write is not undone by a read that fails.
     */
    internal suspend fun seenAs(database: CollectionDatabase, item: CollectionItem, tenant: Tenant): CollectionItem {
        val projects = shared.projects()
        val project = projects.firstOrNull { Tenant.Space(it.space.id) == tenant }
        val stamped = item.copy(tenant = tenant)
        val known = seen(database, listOf(stamped), project, parentsOf(database, project, listOf(stamped))).single()
        val named = targets.named(database, listOf(known), projects, askCopies = true)
        // The answer of a write names the relations of the item, so the projects of its copies stay among them.
        val written = shared.withCopyProjects(database, named, listOf(ITEM_PROJECTS_KEY), projects).single()
        return written.withSharedProjects(projects)
    }

    /** [item], just read from [tenant], as the person knows it. */
    private suspend fun answeredBy(
        database: CollectionDatabase,
        item: CollectionItem,
        tenant: Tenant,
    ): RepositoryResult<CollectionItem> {
        val project = shared.projects().firstOrNull { Tenant.Space(it.space.id) == tenant }
        return seenAlone(database, item.copy(tenant = tenant), project)
    }

    /** The project [itemId] read from [tenant], as the person knows it. */
    internal suspend fun itemIn(tenant: Tenant, itemId: String): RepositoryResult<CollectionItem> {
        val api = shared.api(tenant)
        return schema().then { schema ->
            val database = schema.database(PROJECTS_DATABASE_KEY)
                ?: return@then RepositoryResult.Failure(FailureKind.NOT_FOUND)
            HttpCollectionReads(api).item(itemId, listOf(PROJECT_PARENT_KEY)).then { item ->
                RepositoryResult.Content(seenAs(database, item.copy(databaseId = database.id), tenant))
            }
        }
    }

    override suspend fun related(
        itemId: String,
        includeSubprojects: Boolean,
    ): RepositoryResult<List<RelatedCollection>> = relatedAnswer(itemId, includeSubprojects).map { it.collections }

    override suspend fun relatedAnswer(
        itemId: String,
        includeSubprojects: Boolean,
    ): RepositoryResult<RelatedAnswer> = shared.tenants.startingHere {
        val mine = reads.related(itemId, includeSubprojects)
        val projects = shared.projects()
        return@startingHere mine.then { rows ->
            if (projects.isEmpty()) RepositoryResult.Content(RelatedAnswer(rows))
            else relatedOfAll(itemId, includeSubprojects, rows, projects)
        }
    }

    /** Which item of which space is asked for what is related to [itemId]: its copy, or a project below it. */
    private suspend fun relatedTargets(
        itemId: String,
        includeSubprojects: Boolean,
        copied: Map<String, String>,
        projects: List<SharedProject>,
    ): RepositoryResult<Map<Tenant, String>> = when {
        copied.isNotEmpty() ->
            RepositoryResult.Content(copied.map { (space, copy) -> tenantOf(space) to copy }.toMap())
        includeSubprojects -> below(itemId, projects).map { under ->
            under.associate { Tenant.Space(it.space.id) as Tenant to it.id }
        }
        else -> RepositoryResult.Content(emptyMap())
    }

    /** [rows] with what the shared projects have; one that does not answer is named and adds nothing. */
    @Suppress("CyclomaticComplexMethod", "ReturnCount") // One branch per case.
    private suspend fun relatedOfAll(
        itemId: String,
        includeSubprojects: Boolean,
        rows: List<RelatedCollection>,
        projects: List<SharedProject>,
    ): RepositoryResult<RelatedAnswer> {
        // Only the person's own items have copies in a shared project.
        val copies = if (own == Tenant.Personal) shared.copies.copies(anew = true) else CopyList()
        val lasting = shared.personal.lastingId(itemId)
        val targets = when (val read = relatedTargets(lasting, includeSubprojects, copies.of(lasting), projects)) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content -> read.value
        }
        if (targets.isEmpty()) return RepositoryResult.Content(RelatedAnswer(rows))
        val schema = when (val read = schema()) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content -> read.value
        }
        val below = if (copies.of(lasting).isEmpty()) projects.associateBy { Tenant.Space(it.space.id) as Tenant }
        else emptyMap()
        val projectMail = mutableListOf<RelatedCollection>()
        val asked = targets.entries.toList()
        val answers = shared.reads.send(
            asked.map { (tenant, id) ->
                TenantRequest(
                    tenant,
                    HttpMethod.Get,
                    "/api/items/${id.encodeURLPathPart()}/related",
                    listOf("includeSubprojects" to includeSubprojects.toString()),
                )
            },
        )
        val merged = LinkedHashMap<String, RelatedCollection>()
        rows.forEach { merged[it.databaseKey ?: it.databaseId] = it }
        val theirs = mutableSetOf<String>()
        val unavailable = LinkedHashSet<String>()
        asked.zip(answers).forEach { (target, answer) ->
            val found = when (val read = answer.decode<List<RelatedDto>>()) {
                is RepositoryResult.Content -> read.value.map(RelatedDto::toDomain)
                is RepositoryResult.Failure -> {
                    projects.firstOrNull { Tenant.Space(it.space.id) == target.key }?.let { unavailable += it.name }
                    emptyList()
                }
            }
            val project = below[target.key]
            val mailDatabase = schema.database(THREADS_KEY)
            val (mail, ordinary) = found.partition {
                it.databaseKey == THREADS_KEY && project != null && mailDatabase != null
            }
            if (project != null && mailDatabase != null) {
                mail.forEach { row ->
                    val ref = ProjectMailRef(project.space.id, target.value, project.name)
                    projectMail += RelatedCollection(THREADS_KEY, mailDatabase.id, row.count, null, ref)
                }
            }
            theirs += merged.add(ordinary, schema, mapOf(target.value to itemId))
        }
        if (!copies.isEmpty) {
            when (val read = recount(merged, theirs.filter { it in COPIED_DATABASES }, schema)) {
                is RepositoryResult.Failure -> return read
                is RepositoryResult.Content -> unavailable += read.value
            }
        }
        return RepositoryResult.Content(RelatedAnswer(underOwnMail(merged.values, projectMail), unavailable.toList()))
    }

    /**
     * Counts the rows of [keys] from their items, where the sum of the tenants holds an item and its copy twice, and
     * answers the shared projects that did not answer for it.
     */
    private suspend fun recount(
        rows: MutableMap<String, RelatedCollection>,
        keys: List<String>,
        schema: CollectionSchema,
    ): RepositoryResult<List<String>> {
        val unavailable = mutableListOf<String>()
        keys.forEach { key ->
            val row = rows.getValue(key)
            val database = schema.database(key) ?: return@forEach
            val filter = row.filter ?: return@forEach
            val scope = CollectionScope.Matching(filter)
            when (val listed = QueryAllItems(this).whole(database, CollectionQuery(scope = scope))) {
                // The sum counts an item twice where a project has a copy of it, so it is never answered.
                is RepositoryResult.Failure -> return listed
                is RepositoryResult.Content -> {
                    unavailable += listed.value.unavailableProjects
                    // A list cut at its limit counts less than there is, so the sum stays.
                    val size = listed.value.items.size
                    if (size < QUERY_ALL_LIMIT) rows[key] = row.copy(count = size)
                }
            }
        }
        return RepositoryResult.Content(unavailable)
    }

    override suspend fun deleteImpact(itemId: String): RepositoryResult<DeleteImpact> = reads.deleteImpact(itemId)

    override suspend fun page(itemId: String): RepositoryResult<PageContent> = reads.page(itemId)

    override suspend fun blob(blobId: String): RepositoryResult<BlobContent> = reads.blob(blobId)
}

/** Reads the options of a space for the keys of its items the person's own schema lacks. */
@Suppress("ReturnCount") // Each early return is a case with nothing more to do.
@OptIn(ExperimentalAtomicApi::class)
private suspend fun SharedContent.noteOptions(
    database: CollectionDatabase,
    items: List<CollectionItem>,
    tenant: Tenant,
) {
    val key = database.key ?: return
    val kept = states.of(tenant).options
    val options = kept.load()
    val unknown = database.properties.filter { property ->
        (property.kind == PropertyKind.SELECT || property.kind == PropertyKind.MULTI_SELECT) &&
            property.key != WorkKeys.TAGS &&
            items.any { item ->
                val chosen = (item.values[property.key] as? FieldValue.Choices)?.keys.orEmpty()
                chosen.any { choice ->
                    property.options.none { it.key == choice } &&
                        options[key to property.key].orEmpty().none { it.key == choice }
                }
            }
    }
    if (unknown.isEmpty()) return
    val theirs = (HttpCollectionReads(api(tenant)).schema() as? RepositoryResult.Content)?.value
        ?.database(key) ?: return
    unknown.forEach { property ->
        val more = theirs.property(property.key)?.options.orEmpty()
        val entry = key to property.key
        kept.change { it + (entry to (it[entry].orEmpty() + more).distinctBy { option -> option.key }) }
    }
}

private const val THREADS_KEY = "threads"
private const val SUBTREE = "relation_in_project_subtree"

/** Every `(node type, value)` a filter tree compares a relation with. */
private fun referenced(node: JsonElement): List<Pair<String, String>> = when (node) {
    is JsonObject -> {
        val type = (node["type"] as? JsonPrimitive)?.content
        val value = (node["value"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        listOfNotNull(if (type != null && value != null) type to value else null) +
            node.values.flatMap(::referenced)
    }
    is JsonArray -> node.flatMap(::referenced)
    is JsonPrimitive -> emptyList()
}

/** [node] with every id of [ids] a condition compares with replaced by the other one. */
internal fun replacing(node: JsonElement, ids: Map<String, String>): JsonElement = when (node) {
    is JsonObject -> JsonObject(
        node.mapValues { (key, value) ->
            val text = (value as? JsonPrimitive)?.takeIf { it.isString }?.content
            if (key == "value" && text != null && text in ids) JsonPrimitive(ids.getValue(text))
            else replacing(value, ids)
        },
    )
    is JsonArray -> JsonArray(node.map { replacing(it, ids) })
    is JsonPrimitive -> node
}

/**
 * The shared projects standing below a project of the space [own], by the places the person gave those of other spaces.
 * Without one that has a place nothing is read.
 */
@Suppress("ReturnCount") // Each early return is a case with nothing more to do.
private suspend fun belowInSpace(
    own: Tenant,
    reads: CollectionReads,
    projectId: String,
    projects: List<SharedProject>,
    readProjects: suspend (CollectionDatabase, Set<String>) ->
    RepositoryResult<Pair<Map<String, CollectionItem>, List<String>>>,
): RepositoryResult<List<SharedProject>> {
    val none = RepositoryResult.Content(emptyList<SharedProject>())
    val placed = projects.filter { Tenant.Space(it.space.id) != own && it.parentId != null && it.id != projectId }
    if (placed.isEmpty()) return none
    val database = when (val read = reads.schema()) {
        is RepositoryResult.Failure -> return read
        is RepositoryResult.Content -> read.value.database(PROJECTS_DATABASE_KEY) ?: return none
    }
    if (database.kindOfParent() == null) return none
    val roots = projects.associateBy { it.id }
    val places = projects.mapNotNull { it.parentId }.filter { it != projectId && it !in roots }
    // A place that is neither the page's project nor a shared one is looked for in the page's space first.
    val inside = if (places.isEmpty()) {
        emptyMap()
    } else {
        when (val read = LoadProjectContext(reads)(database)) {
            is RepositoryResult.Failure -> return read
            is RepositoryResult.Content -> read.value.items.associate { it.id to it.parentId() }
        }
    }
    val elsewhere = places.filterTo(mutableSetOf()) { it !in inside }
    val theirs = when (val read = readProjects(database, elsewhere)) {
        is RepositoryResult.Failure -> return read
        is RepositoryResult.Content -> read.value.first.mapValues { it.value.parentId() }
    }
    return RepositoryResult.Content(placed.filter { leadsTo(it, projectId, inside, roots, theirs) })
}

/** The rows of the shared projects' mail stand right under the person's own mail, by the project's name. */
private fun underOwnMail(
    rows: Collection<RelatedCollection>,
    projectMail: List<RelatedCollection>,
): List<RelatedCollection> {
    val shown = rows.toMutableList()
    val own = shown.indexOfFirst { it.databaseKey == THREADS_KEY }
    shown.addAll(if (own < 0) shown.size else own + 1, projectMail.sortedBy { it.projectMail?.projectName })
    return shown
}
