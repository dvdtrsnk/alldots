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
import cz.alldots.app.domain.FacetSelection
import cz.alldots.app.domain.FacetValue
import cz.alldots.app.domain.FieldValue
import cz.alldots.app.domain.FilterTree
import cz.alldots.app.domain.LoadProjectContext
import cz.alldots.app.domain.PROJECTS_DATABASE_KEY
import cz.alldots.app.domain.PROJECT_PARENT_KEY
import cz.alldots.app.domain.PageContent
import cz.alldots.app.domain.ProjectMailRef
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.PropertyOption
import cz.alldots.app.domain.QUERY_ALL_LIMIT
import cz.alldots.app.domain.QueryAllItems
import cz.alldots.app.domain.RelatedCollection
import cz.alldots.app.domain.RelationTarget
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.map
import cz.alldots.app.domain.spaceId
import cz.alldots.app.domain.tenantOf
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import io.ktor.http.encodeURLPathPart
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private const val COMPANIES_KEY = "companies"
private const val FILES_KEY = "files"
private const val HEALTH_RECORDS_KEY = "healthRecords"
private const val PERSONAL_TENANT = "personal"
private const val COLOR_KEY = "color"

/** The databases that list what every shared project of the person holds too. */
private val MERGED_DATABASES = setOf(
    WorkKeys.EVENTS, FILES_KEY, WorkKeys.PEOPLE, COMPANIES_KEY, HEALTH_RECORDS_KEY,
)

/** The databases whose items are copied into a shared project that uses them. */
private val COPIED_DATABASES = setOf(WorkKeys.PEOPLE, COMPANIES_KEY, FILES_KEY, HEALTH_RECORDS_KEY)

/** One tenant a list reads: the request it asks, in its own database. */
private class Source(
    val tenant: Tenant,
    val project: SharedProject?,
    val databaseId: String,
    val query: CollectionQuery,
)

/** Where a tenant's next items are: the server's [cursor] of the page taken from last, and how many of it are taken. */
@Serializable
private data class Position(val cursor: String? = null, val skip: Int = 0)

private val POSITIONS = MapSerializer(String.serializer(), Position.serializer())

/**
 * The reads of a screen of [own] where the person shares projects: its lists, counts and pages hold what every tenant
 * has of them, as one. Everything not merged goes to [reads], the reads of [own]. Every item answered says which tenant
 * it is of. Without a shared project, and in a space made by hand, everything is read as [reads] does it.
 */
@Suppress("TooManyFunctions") // The reads of the generic item API, each with its merge.
class MergedCollectionReads(
    private val own: Tenant,
    private val reads: CollectionReads,
    private val shared: SharedContent,
) : CollectionReads {
    /** The options of a select property that only a space has, by database key and property key. */
    private val spaceOptions = mutableMapOf<Pair<String, String>, List<PropertyOption>>()

    /** The parent of every project of a space read so far, by tenant. */
    private val parents = mutableMapOf<Tenant, MutableMap<String, String?>>()

    /** The ids a relation choice of the filter sheet stands for, by property, shown id and tenant. */
    private val relationIds = mutableMapOf<String, MutableMap<String, MutableMap<Tenant, MutableSet<String>>>>()

    override suspend fun schema(): RepositoryResult<CollectionSchema> = reads.schema().then { described(it) }

    override suspend fun refreshSchema(): RepositoryResult<CollectionSchema> =
        reads.refreshSchema().then { described(it) }

    private suspend fun described(schema: CollectionSchema): RepositoryResult<CollectionSchema> {
        val personal = own.spaceId?.let { space ->
            if (shared.projects().none { it.space.id == space }) null
            else (shared.personalReads.schema() as? RepositoryResult.Content)?.value
        }
        val areas = if (personal == null) schema else schema.withAreasOf(personal)
        if (spaceOptions.isEmpty()) return RepositoryResult.Content(areas)
        return RepositoryResult.Content(
            areas.copy(databases = areas.databases.map { database -> database.withSpaceOptions() }),
        )
    }

    private fun CollectionDatabase.withSpaceOptions(): CollectionDatabase = copy(
        properties = properties.map { property ->
            val more = spaceOptions[key.orEmpty() to property.key]
                ?.filter { option -> property.options.none { it.key == option.key } }
            if (more.isNullOrEmpty()) property else property.copy(options = property.options + more)
        },
    )

    override suspend fun query(
        database: CollectionDatabase,
        query: CollectionQuery,
    ): RepositoryResult<CollectionPage> {
        val projects = shared.projects()
        val copies = copiesFor(database, query, projects, anew = query.cursor == null)
        val sources = sourcesOf(database, query, projects, copies)
            ?: return readOwn(database, query, projects)
        return merge(database, query, sources, projects, copies)
    }

    /** The copies a list of the personal tenant has to leave out or follow; none where it needs none. */
    private suspend fun copiesFor(
        database: CollectionDatabase,
        query: CollectionQuery,
        projects: List<SharedProject>,
        anew: Boolean,
    ): CopyList = when {
        own != Tenant.Personal || projects.isEmpty() -> CopyList()
        database.key == PROJECTS_DATABASE_KEY -> CopyList()
        database.key in COPIED_DATABASES || query.scope != CollectionScope.Everything -> shared.copies.copies(anew)
        else -> CopyList()
    }

    /** Whether [own] is a space that is no shared project's, whose screens hold what is in it alone. */
    private fun isMadeByHand(projects: List<SharedProject>): Boolean =
        own != Tenant.Personal && projects.none { Tenant.Space(it.space.id) == own }

    /** The list of [own] alone, each item saying it is of [own]. */
    private suspend fun readOwn(
        database: CollectionDatabase,
        query: CollectionQuery,
        projects: List<SharedProject>,
    ): RepositoryResult<CollectionPage> {
        val project = projects.firstOrNull { Tenant.Space(it.space.id) == own }
        val asked = if (project != null && database.key == PROJECTS_DATABASE_KEY) query.withParent() else query
        return reads.query(database, asked).then { page ->
            RepositoryResult.Content(
                page.copy(items = seen(database, page.items.map { it.copy(tenant = own) }, project)),
            )
        }
    }

    private fun CollectionQuery.withParent(): CollectionQuery =
        if (PROJECT_PARENT_KEY in expand) this else copy(expand = expand + PROJECT_PARENT_KEY)

    /** [items], read from the tenant of [project] (or the personal one for `null`), as the person knows them. */
    private suspend fun seen(
        database: CollectionDatabase,
        items: List<CollectionItem>,
        project: SharedProject?,
    ): List<CollectionItem> {
        if (project == null) return items
        noteOptions(database, items, Tenant.Space(project.space.id))
        val readOnly = project.space.role == SpaceRole.VIEWER
        if (database.key != PROJECTS_DATABASE_KEY) {
            val records = database.key == HEALTH_RECORDS_KEY
            return items.map { it.copy(readOnly = readOnly || records) }
        }
        val tenant = Tenant.Space(project.space.id)
        val known = parentsOf(database, tenant, project, items)
        val parent = project.parentId?.let { parentTarget(database, it, items) }
        val view = SharedProjectView(project)
        return items.map { view.of(it, known::get, parent) }
    }

    /**
     * The parents of the projects of [tenant], read whole when an area of [items] depends on a project the items do not
     * hold.
     */
    private suspend fun parentsOf(
        database: CollectionDatabase,
        tenant: Tenant,
        project: SharedProject,
        items: List<CollectionItem>,
    ): Map<String, String?> {
        val known = parents.getOrPut(tenant) { mutableMapOf() }
        items.forEach { known[it.id] = it.parentId() }
        if (items.all { resolves(it.id, project, known) }) return known
        val id = databaseIdIn(tenant, database) ?: return known
        val all =
            readAll(listOf(Source(tenant, project, id, CollectionQuery(expand = listOf(PROJECT_PARENT_KEY)))), database)
        all.items.getValue(tenant).forEach { known[it.id] = it.parentId() }
        return known
    }

    private fun resolves(itemId: String, project: SharedProject, known: Map<String, String?>): Boolean {
        var current: String? = itemId
        val visited = mutableSetOf<String>()
        while (current != null && visited.add(current)) {
            if (current == project.id || project.places[current]?.areas != null) return true
            if (current !in known) return false
            current = known[current]
        }
        return true
    }

    private fun CollectionItem.parentId(): String? =
        (values[PROJECT_PARENT_KEY] as? FieldValue.Targets)?.targets?.firstOrNull()?.id

    /** The project [parentId] as the target of a shared root, `null` when the person has none of that id. */
    private suspend fun parentTarget(
        database: CollectionDatabase,
        parentId: String,
        items: List<CollectionItem>,
    ): RelationTarget? {
        val found = items.firstOrNull { it.id == parentId && it.tenant == Tenant.Personal }
            ?: personalProjects().firstOrNull { it.id == parentId }
        return found?.let {
            RelationTarget(
                it.id,
                PROJECTS_DATABASE_KEY,
                (database.title?.let { title -> it.values[title.key] } as? FieldValue.Text)?.text.orEmpty(),
                (it.values[COLOR_KEY] as? FieldValue.Text)?.text,
            )
        }
    }

    private suspend fun personalProjects(): List<CollectionItem> {
        val personal = if (own == Tenant.Personal) reads else shared.personalReads
        val database = (personal.schema() as? RepositoryResult.Content)?.value?.database(PROJECTS_DATABASE_KEY)
            ?: return emptyList()
        val read = LoadProjectContext(personal)(database)
        return (read as? RepositoryResult.Content)?.value?.items.orEmpty()
    }

    /** Reads the options of a space for the keys of its items the person's own schema lacks. */
    private suspend fun noteOptions(database: CollectionDatabase, items: List<CollectionItem>, tenant: Tenant) {
        val key = database.key ?: return
        val unknown = database.properties.filter { property ->
            (property.kind == PropertyKind.SELECT || property.kind == PropertyKind.MULTI_SELECT) &&
                property.key != WorkKeys.TAGS &&
                items.any { item ->
                    val chosen = (item.values[property.key] as? FieldValue.Choices)?.keys.orEmpty()
                    chosen.any { choice ->
                        property.options.none { it.key == choice } &&
                            spaceOptions[key to property.key].orEmpty().none { it.key == choice }
                    }
                }
        }
        if (unknown.isEmpty()) return
        val theirs = (HttpCollectionReads(shared.api(tenant)).schema() as? RepositoryResult.Content)?.value
            ?.database(key) ?: return
        unknown.forEach { property ->
            val more = theirs.property(property.key)?.options.orEmpty()
            spaceOptions[key to property.key] =
                (spaceOptions[key to property.key].orEmpty() + more).distinctBy { it.key }
        }
    }

    private suspend fun databaseIdIn(tenant: Tenant, database: CollectionDatabase): String? {
        if (tenant == own) return database.id
        val key = database.key ?: return null
        return (shared.reads.databaseId(tenant, key) as? RepositoryResult.Content)?.value
    }

    /**
     * The tenants a list reads and what it asks each, or `null` when [own] alone holds it. A shared tenant whose database
     * cannot be found is one that cannot be read.
     */
    private suspend fun sourcesOf(
        database: CollectionDatabase,
        query: CollectionQuery,
        projects: List<SharedProject>,
        copies: CopyList,
    ): List<Source>? {
        val key = database.key
        if (key == null || projects.isEmpty() || isMadeByHand(projects)) return null
        val everything = query.scope == CollectionScope.Everything
        val queries: List<Pair<SharedProject, CollectionQuery>> = when {
            key == PROJECTS_DATABASE_KEY && everything -> projects.map { it to query }
            own != Tenant.Personal -> return null
            everything && key in MERGED_DATABASES -> projects.map { it to query }
            everything -> return null
            else -> scoped(key, query, projects, copies).ifEmpty { return null }
        }
        val expanded = key == PROJECTS_DATABASE_KEY
        val personalQuery = if (expanded) query.withParent() else query
        val personal = if (own == Tenant.Personal) {
            Source(Tenant.Personal, null, database.id, personalQuery)
        } else {
            val id = databaseIdIn(Tenant.Personal, database) ?: return null
            Source(Tenant.Personal, null, id, personalQuery)
        }
        val others = queries.mapNotNull { (project, asked) ->
            val tenant = Tenant.Space(project.space.id)
            val id = databaseIdIn(tenant, database).orEmpty()
            Source(tenant, project, id, if (expanded) asked.withParent() else asked)
        }
        return listOf(personal) + others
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
    ): List<Pair<SharedProject, CollectionQuery>> = when (val scope = query.scope) {
        CollectionScope.Everything -> emptyList()
        is CollectionScope.Related -> {
            val copied = copies.of(scope.itemId)
            if (copied.isNotEmpty()) {
                projects.mapNotNull { project ->
                    copied[project.space.id]?.let { project to query.copy(scope = scope.copy(itemId = it)) }
                }
            } else if (scope.includeSubprojects && key != PROJECTS_DATABASE_KEY) {
                below(scope.itemId, projects).map { it to query.copy(scope = scope.copy(itemId = it.id)) }
            } else {
                emptyList()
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
    ): List<Pair<SharedProject, CollectionQuery>> {
        val tree = ApiJson.parseToJsonElement(filter.json)
        val ids = referenced(tree)
        val copied = ids.filter { copies.of(it.second).isNotEmpty() }.map { it.second }
        val subtrees = ids.filter { it.first == SUBTREE && key != PROJECTS_DATABASE_KEY }.map { it.second }
        val under = subtrees.associateWith { below(it, projects) }
        return projects.mapNotNull { project ->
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
    }

    /** The shared projects that stand below the personal project [projectId], directly or through others. */
    private suspend fun below(projectId: String, projects: List<SharedProject>): List<SharedProject> {
        if (projects.any { it.id == projectId }) return emptyList()
        val personal = personalProjects()
        val database = (reads.schema() as? RepositoryResult.Content)?.value?.database(PROJECTS_DATABASE_KEY)
            ?: return emptyList()
        val parentOf = personal.associate { it.id to it.parentId() }
        return if (personal.none { it.id == projectId } || database.kindOfParent() == null) {
            emptyList()
        } else {
            projects.filter { project ->
                var current = project.parentId
                val visited = mutableSetOf<String>()
                while (current != null && current != projectId && visited.add(current)) current = parentOf[current]
                current == projectId
            }
        }
    }

    private fun CollectionDatabase.kindOfParent() = property(PROJECT_PARENT_KEY)?.kind

    /** One page out of several tenants, each asked the same from where it is. */
    private suspend fun merge(
        database: CollectionDatabase,
        query: CollectionQuery,
        sources: List<Source>,
        projects: List<SharedProject>,
        copies: CopyList,
    ): RepositoryResult<CollectionPage> {
        val asked = sources.mapNotNull { narrowed(database, it, projects) }
        var positions: Map<String, Position> = query.cursor?.let { ApiJson.decodeFromString(POSITIONS, it) }
            ?: asked.associate { it.tenant.key() to Position() }
        val originals = if (!copies.isEmpty && query.scope != CollectionScope.Everything) {
            personalIds(database, asked) ?: return RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        } else {
            null
        }
        val found = mutableListOf<CollectionItem>()
        val unavailable = LinkedHashSet<String>()
        val order = itemOrder(database, query)
        val tagFilter = tagSelection(database, query)
        do {
            val active = asked.filter { it.tenant.key() in positions }
            val pages = when (val read = readPages(database, active, positions)) {
                is RepositoryResult.Failure -> return read
                is RepositoryResult.Content -> read.value
            }
            pages.failed.forEach { source -> source.project?.let { unavailable += it.name } }
            val read = active.filter { it !in pages.failed }
            val queues = read.associate { source ->
                source.tenant to ArrayDeque(pages.items.getValue(source.tenant).drop(positions.getValue(source.tenant.key()).skip))
            }
            val sharedIds = queues.filterKeys { it != Tenant.Personal }.values.flatten().map { it.id }.toSet()
            val taken = read.associate { it.tenant to positions.getValue(it.tenant.key()).skip }.toMutableMap()
            val cut = positions.toMutableMap()
            pages.failed.forEach { cut.remove(it.tenant.key()) }
            while (found.size < query.limit) {
                val waiting = read.any { queues.getValue(it.tenant).isEmpty() && pages.next[it.tenant] != null }
                val next = if (waiting) null else {
                    read.filter { queues.getValue(it.tenant).isNotEmpty() }
                        .minWithOrNull { a, b -> order.compare(queues.getValue(a.tenant).first(), queues.getValue(b.tenant).first()) }
                } ?: break
                val item = queues.getValue(next.tenant).removeFirst()
                taken[next.tenant] = taken.getValue(next.tenant) + 1
                val kept = shown(item, next.tenant, sharedIds, copies, originals, tagFilter)
                if (kept) found += item
            }
            read.forEach { source ->
                val tenant = source.tenant
                val left = queues.getValue(tenant)
                val following = pages.next[tenant]
                when {
                    left.isNotEmpty() -> cut[tenant.key()] =
                        Position(positions.getValue(tenant.key()).cursor, taken.getValue(tenant))
                    following != null -> cut[tenant.key()] = Position(following)
                    else -> cut.remove(tenant.key())
                }
            }
            val moved = cut != positions
            positions = cut
        } while (found.isEmpty() && positions.isNotEmpty() && moved)
        val next = positions.takeIf { it.isNotEmpty() }?.let { ApiJson.encodeToString(POSITIONS, it) }
        return RepositoryResult.Content(CollectionPage(found, next, unavailable.toList()))
    }

    private fun shown(
        item: CollectionItem,
        tenant: Tenant,
        sharedIds: Set<String>,
        copies: CopyList,
        originals: Set<String>?,
        tags: Set<String>?,
    ): Boolean {
        if (tenant == Tenant.Personal) return item.id !in sharedIds
        val original = copies.originalOf(item.id)
        val copy = original != null && (originals == null || original in originals)
        val chosen = (item.values[WorkKeys.TAGS] as? FieldValue.Choices)?.keys.orEmpty()
        return !copy && (tags == null || chosen.any { it in tags })
    }

    private fun tagSelection(database: CollectionDatabase, query: CollectionQuery): Set<String>? =
        query.selections.filterIsInstance<FacetSelection.OneOf>()
            .firstOrNull { database.key == PROJECTS_DATABASE_KEY && it.propertyKey == WorkKeys.TAGS }
            ?.values?.toSet()?.takeIf { it.isNotEmpty() }

    /**
     * [source] with the selections of its own tenant: areas are judged on the device, and a relation choice is sent as
     * the ids it stands for there. `null` for a tenant that has nothing of a choice.
     */
    private fun narrowed(database: CollectionDatabase, source: Source, projects: List<SharedProject>): Source? {
        val tenant = source.tenant
        val project = source.project
        val selections = mutableListOf<FacetSelection>()
        for (selection in source.query.selections) {
            if (selection !is FacetSelection.OneOf || selection.values.isEmpty()) {
                selections += selection
                continue
            }
            val property = database.property(selection.propertyKey)
            if (database.key == PROJECTS_DATABASE_KEY && selection.propertyKey == WorkKeys.TAGS && project != null) {
                val places = project.places.values.flatMap { it.areas.orEmpty() }
                if (selection.values.none { it in places }) return null
            } else if (property?.kind == PropertyKind.RELATION) {
                val ids = selection.values.flatMap { id ->
                    val byTenant = relationIds[choiceKey(database, selection.propertyKey)]?.get(id)
                    when {
                        byTenant == null -> if (tenant == Tenant.Personal) listOf(id) else emptyList()
                        else -> byTenant[tenant].orEmpty().toList()
                    }
                }
                if (ids.isEmpty()) return null
                selections += selection.copy(values = ids)
            } else {
                selections += selection
            }
        }
        return Source(tenant, project, source.databaseId, source.query.copy(selections = selections))
    }

    /** Every id of the personal answer to the list, read to its end, so a copy is judged by its original. */
    private suspend fun personalIds(database: CollectionDatabase, sources: List<Source>): Set<String>? {
        val personal = sources.firstOrNull { it.tenant == Tenant.Personal } ?: return emptySet()
        val read = readAll(listOf(personal), database)
        return if (read.failed.isEmpty()) read.items.getValue(Tenant.Personal).map { it.id }.toSet() else null
    }

    private class Pages(
        val items: Map<Tenant, List<CollectionItem>>,
        val next: Map<Tenant, String>,
        val failed: Set<Source>,
    )

    /** A page of each of [sources] from its position; a failed personal page fails the whole. */
    private suspend fun readPages(
        database: CollectionDatabase,
        sources: List<Source>,
        positions: Map<String, Position>,
    ): RepositoryResult<Pages> {
        val readable = sources.filter { it.databaseId.isNotEmpty() }
        val answers = shared.reads.send(
            readable.map { source ->
                val cursor = positions[source.tenant.key()]?.cursor
                queryRequest(database, source, source.query.copy(cursor = cursor))
            },
        )
        val items = mutableMapOf<Tenant, List<CollectionItem>>()
        val next = mutableMapOf<Tenant, String>()
        val failed = (sources - readable.toSet()).toMutableSet()
        readable.zip(answers).forEach { (source, answer) ->
            when (val page = answer.decode<CollectionItemPageDto>()) {
                is RepositoryResult.Failure -> {
                    if (source.tenant == Tenant.Personal) return page
                    failed += source
                }
                is RepositoryResult.Content -> {
                    val read = page.value.items.map { it.toDomain(database).copy(databaseId = database.id, tenant = source.tenant) }
                    shared.tenants.learn(read.map { it.id }, source.tenant)
                    items[source.tenant] = seen(database, read, source.project)
                    page.value.nextCursor?.let { next[source.tenant] = it }
                }
            }
        }
        return RepositoryResult.Content(Pages(items, next, failed))
    }

    /** Every item of each of [sources], a page of every tenant that has one in each round; a tenant that fails is told. */
    private suspend fun readAll(sources: List<Source>, database: CollectionDatabase): Pages {
        val items = sources.associate { it.tenant to mutableListOf<CollectionItem>() }
        val failed = mutableSetOf<Source>()
        var positions = sources.associate { it.tenant.key() to Position() }
        while (positions.isNotEmpty()) {
            val active = sources.filter { it.tenant.key() in positions }
            val paged = active.map { Source(it.tenant, it.project, it.databaseId, it.query.copy(limit = QUERY_ALL_PAGE)) }
            val read = when (val page = readPages(database, paged, positions)) {
                is RepositoryResult.Failure -> return Pages(items, emptyMap(), sources.toSet())
                is RepositoryResult.Content -> page.value
            }
            failed += active.filter { source -> read.failed.any { it.tenant == source.tenant } }
            val next = mutableMapOf<String, Position>()
            active.forEach { source ->
                val found = read.items[source.tenant] ?: return@forEach
                items.getValue(source.tenant) += found
                val cursor = read.next[source.tenant]
                if (cursor != null && found.isNotEmpty() && items.getValue(source.tenant).size < QUERY_ALL_LIMIT) {
                    next[source.tenant.key()] = Position(cursor)
                }
            }
            positions = next
        }
        return Pages(items, emptyMap(), failed)
    }

    private fun queryRequest(database: CollectionDatabase, source: Source, query: CollectionQuery) = TenantRequest(
        source.tenant,
        HttpMethod.Post,
        "/api/databases/${source.databaseId.encodeURLPathPart()}/query",
        body = CollectionFilters.queryBody(database, query).toString(),
    )

    private fun choiceKey(database: CollectionDatabase, propertyKey: String) = "${database.key}/$propertyKey"

    private fun Tenant.key(): String = spaceId ?: PERSONAL_TENANT

    override suspend fun facets(
        database: CollectionDatabase,
        query: CollectionQuery,
        propertyKeys: List<String>,
    ): RepositoryResult<List<FacetResult>> {
        val projects = shared.projects()
        val copies = copiesFor(database, query, projects, anew = false)
        val sources = sourcesOf(database, query, projects, copies)
            ?: return reads.facets(database, query, propertyKeys)
        val counted = database.key == PROJECTS_DATABASE_KEY ||
            (database.key in setOf(FILES_KEY, WorkKeys.PEOPLE, COMPANIES_KEY) && !copies.isEmpty)
        val personal = sources.first()
        val others = sources.drop(1).filter { it.databaseId.isNotEmpty() }
        val routes = if (counted) listOf(personal) else listOf(personal) + others
        val asked = routes.mapNotNull { facetsAsked(database, it, projects, propertyKeys) }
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
                is RepositoryResult.Failure -> if (source.tenant == Tenant.Personal) return read
                is RepositoryResult.Content -> results[source.tenant] = read.value.toDomain()
            }
        }
        if (counted) countedOnDevice(database, query, others, projects, copies, propertyKeys).forEach { (tenant, found) ->
            results[tenant] = found
        }
        return RepositoryResult.Content(added(database, propertyKeys, results))
    }

    /**
     * What the facets of [source] are asked with, and for which properties. A tenant without any of one relation choice
     * still counts the facet of that choice, as a facet ignores its own; `null` where it has nothing to count.
     */
    private fun facetsAsked(
        database: CollectionDatabase,
        source: Source,
        projects: List<SharedProject>,
        propertyKeys: List<String>,
    ): Pair<Source, List<String>>? {
        narrowed(database, source, projects)?.let { return it to propertyKeys }
        val lacking = source.query.selections.filter { selection ->
            val alone = source.query.copy(selections = listOf(selection))
            narrowed(database, Source(source.tenant, source.project, source.databaseId, alone), projects) == null
        }
        val key = lacking.singleOrNull()?.propertyKey?.takeIf { it in propertyKeys } ?: return null
        val rest = source.query.copy(selections = source.query.selections - lacking.single())
        val without = narrowed(database, Source(source.tenant, source.project, source.databaseId, rest), projects)
        return without?.let { it to listOf(key) }
    }

    /**
     * The counts of the items of [sources] by their values: one read with every selection, and one more for each facet
     * that has one, without it, as a facet ignores its own.
     */
    private suspend fun countedOnDevice(
        database: CollectionDatabase,
        query: CollectionQuery,
        sources: List<Source>,
        projects: List<SharedProject>,
        copies: CopyList,
        propertyKeys: List<String>,
    ): Map<Tenant, List<FacetResult>> {
        val selected = query.selections.map { it.propertyKey }.filter { it in propertyKeys }.toSet()
        suspend fun itemsWithout(key: String?): Map<Tenant, List<CollectionItem>> {
            val kept = query.selections.filter { it.propertyKey != key }
            val variant = sources.mapNotNull { source ->
                narrowed(database, Source(source.tenant, source.project, source.databaseId, source.query.copy(selections = kept)), projects)
            }
            val tags = tagSelection(database, query.copy(selections = kept))
            val expand = database.contextRelations().map { it.key }
            val read = readAll(
                variant.map { Source(it.tenant, it.project, it.databaseId, it.query.copy(cursor = null, expand = expand)) },
                database,
            )
            return read.items.mapValues { (tenant, items) ->
                items.filter { shown(it, tenant, emptySet(), copies, null, tags) }
            }
        }
        val full = itemsWithout(null)
        val without = selected.associateWith { itemsWithout(it) }
        // A tenant a selection leaves out altogether still counts in the facet that ignores it.
        val counted = full.keys + without.values.flatMap { it.keys }
        return counted.associateWith { tenant ->
            propertyKeys.map { key ->
                FacetResult(key, countsOf(database, key, (without[key] ?: full)[tenant].orEmpty()))
            }
        }
    }

    private fun countsOf(database: CollectionDatabase, key: String, items: List<CollectionItem>): List<FacetValue> {
        val property = database.property(key)
        val values = items.flatMap { item ->
            when (val value = item.values[key]) {
                is FieldValue.Choices -> value.keys.map { choice ->
                    val option = property?.options?.firstOrNull { it.key == choice }
                    FacetValue(choice, option?.label, option?.color, 1)
                }
                is FieldValue.Targets -> value.targets.map { FacetValue(it.id, it.title, it.color, 1) }
                is FieldValue.Flag -> listOf(FacetValue(value.on.toString(), null, null, 1))
                else -> listOf(FacetValue(null, null, null, 1))
            }.ifEmpty { listOf(FacetValue(null, null, null, 1)) }
        }
        return values.groupBy { it.value }.map { (_, same) -> same.first().copy(count = same.size) }
    }

    /**
     * The counts of every tenant added, a relation choice by its name and any other by its key; the values keep the
     * order of the personal answer, and new ones follow by name.
     */
    private fun added(
        database: CollectionDatabase,
        propertyKeys: List<String>,
        results: Map<Tenant, List<FacetResult>>,
    ): List<FacetResult> = propertyKeys.map { key ->
        val relation = database.property(key)?.kind == PropertyKind.RELATION
        val merged = LinkedHashMap<String?, FacetValue>()
        val ids = LinkedHashMap<String?, MutableMap<Tenant, MutableSet<String>>>()
        val ordered = results.entries.sortedBy { if (it.key == Tenant.Personal) 0 else 1 }
        ordered.forEach { (tenant, facets) ->
            val values = facets.firstOrNull { it.propertyKey == key }?.values.orEmpty()
            val fresh = if (tenant == Tenant.Personal) values
            else values.sortedWith { a, b -> compareNames(a.label.orEmpty(), b.label.orEmpty()) }
            fresh.forEach { value ->
                val group = if (relation && value.value != null) value.label ?: value.value else value.value
                val current = merged[group]
                merged[group] = current?.copy(count = current.count + value.count) ?: value
                value.value?.let { id ->
                    ids.getOrPut(group) { mutableMapOf() }.getOrPut(tenant, ::mutableSetOf) += id
                }
            }
        }
        if (relation) {
            merged.forEach { (group, value) ->
                val shownId = value.value ?: return@forEach
                val known = relationIds.getOrPut(choiceKey(database, key), ::mutableMapOf)
                    .getOrPut(shownId, ::mutableMapOf)
                ids[group]?.forEach { (tenant, found) -> known.getOrPut(tenant, ::mutableSetOf) += found }
            }
        }
        FacetResult(key, merged.values.toList())
    }

    /** The item [itemId], read where it is: an item of a list of several tenants is read in its own. */
    override suspend fun item(itemId: String, expand: List<String>): RepositoryResult<CollectionItem> {
        val projects = shared.projects()
        val tenant = shared.tenants.of(itemId, own)
        if (tenant != own) return itemElsewhere(tenant, itemId, expand, projects)
        val read = reads.item(itemId, expand)
        if (projects.isEmpty() || isMadeByHand(projects)) return read.map { it.copy(tenant = own) }
        return read.then { item -> RepositoryResult.Content(described(item.copy(tenant = own), projects)) }
    }

    /** The item [itemId] of [tenant], naming the database of [own] that holds its kind. */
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
            val viewed = seenAs(database, item.copy(databaseId = database.id), tenant)
            RepositoryResult.Content(SharedTargets(shared.reads, schema).of(viewed, projects))
        }
    }

    private suspend fun described(item: CollectionItem, projects: List<SharedProject>): CollectionItem {
        val schema = (schema() as? RepositoryResult.Content)?.value ?: return item
        val database = schema.databaseById(item.databaseId) ?: return item
        val project = projects.firstOrNull { Tenant.Space(it.space.id) == own }
        val viewed = if (project != null) seen(database, listOf(item), project).single() else item
        return SharedTargets(shared.reads, schema).of(viewed, projects)
    }

    /** [item], just answered by [tenant], as the person knows it. */
    internal suspend fun seenAs(
        database: CollectionDatabase,
        item: CollectionItem,
        tenant: Tenant,
    ): CollectionItem {
        val project = shared.projects().firstOrNull { Tenant.Space(it.space.id) == tenant }
        return seen(database, listOf(item.copy(tenant = tenant)), project).single()
    }

    /** The project [itemId] read from [tenant], as the person knows it. */
    internal suspend fun itemIn(tenant: Tenant, itemId: String): RepositoryResult<CollectionItem> {
        val api = shared.api(tenant)
        val database = (schema() as? RepositoryResult.Content)?.value?.database(PROJECTS_DATABASE_KEY)
            ?: return RepositoryResult.Failure(FailureKind.UNAVAILABLE)
        return HttpCollectionReads(api).item(itemId, listOf(PROJECT_PARENT_KEY)).then { item ->
            RepositoryResult.Content(seenAs(database, item.copy(databaseId = database.id), tenant))
        }
    }

    override suspend fun related(
        itemId: String,
        includeSubprojects: Boolean,
    ): RepositoryResult<List<RelatedCollection>> {
        val own = reads.related(itemId, includeSubprojects)
        val projects = shared.projects()
        if (this.own != Tenant.Personal || projects.isEmpty()) return own
        return own.then { rows -> RepositoryResult.Content(relatedOfAll(itemId, includeSubprojects, rows, projects)) }
    }

    private suspend fun relatedOfAll(
        itemId: String,
        includeSubprojects: Boolean,
        rows: List<RelatedCollection>,
        projects: List<SharedProject>,
    ): List<RelatedCollection> {
        val copies = shared.copies.copies(anew = true)
        val copied = copies.of(itemId)
        val targets: Map<Tenant, String> = if (copied.isNotEmpty()) {
            copied.map { (space, copy) -> tenantOf(space) to copy }.toMap()
        } else if (includeSubprojects) {
            below(itemId, projects).associate { Tenant.Space(it.space.id) to it.id }
        } else {
            emptyMap()
        }
        if (targets.isEmpty()) return rows
        val schema = (schema() as? RepositoryResult.Content)?.value ?: return rows
        // The mail of a shared project below is opened on its own, so it is not added to the person's own.
        val below = if (copied.isEmpty()) projects.associateBy { Tenant.Space(it.space.id) as Tenant } else emptyMap()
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
        asked.zip(answers).forEach { (target, answer) ->
            val found = (answer.decode<List<RelatedDto>>() as? RepositoryResult.Content)?.value.orEmpty()
            found.map(RelatedDto::toDomain).forEach { row ->
                val key = row.databaseKey ?: return@forEach
                val database = schema.database(key) ?: return@forEach
                val project = below[target.key]
                if (key == THREADS_KEY && project != null) {
                    val mail = ProjectMailRef(project.space.id, target.value, project.name)
                    projectMail += RelatedCollection(key, database.id, row.count, null, mail)
                    return@forEach
                }
                val current = merged[key]
                theirs += key
                merged[key] = current?.copy(count = current.count + row.count)
                    ?: RelatedCollection(
                        key,
                        database.id,
                        row.count,
                        row.filter?.let {
                            FilterTree(replacing(ApiJson.parseToJsonElement(it.json), mapOf(target.value to itemId)).toString())
                        },
                    )
            }
        }
        if (!copies.isEmpty) {
            theirs.filter { it in COPIED_DATABASES }.forEach { key ->
                val row = merged.getValue(key)
                val database = schema.database(key) ?: return@forEach
                val filter = row.filter ?: return@forEach
                val listed = QueryAllItems(this)(database, CollectionQuery(scope = CollectionScope.Matching(filter)))
                if (listed is RepositoryResult.Content) merged[key] = row.copy(count = listed.value.size)
            }
        }
        return merged.values + projectMail.sortedBy { it.projectMail?.projectName }
    }

    override suspend fun deleteImpact(itemId: String): RepositoryResult<DeleteImpact> = reads.deleteImpact(itemId)

    override suspend fun page(itemId: String): RepositoryResult<PageContent> = reads.page(itemId)

    override suspend fun blob(blobId: String): RepositoryResult<BlobContent> = reads.blob(blobId)
}

private const val QUERY_ALL_PAGE = 200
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
    else -> emptyList()
}

/** [node] with every id of [ids] a condition compares with replaced by the other one. */
private fun replacing(node: JsonElement, ids: Map<String, String>): JsonElement = when (node) {
    is JsonObject -> JsonObject(
        node.mapValues { (key, value) ->
            val text = (value as? JsonPrimitive)?.takeIf { it.isString }?.content
            if (key == "value" && text != null && text in ids) JsonPrimitive(ids.getValue(text))
            else replacing(value, ids)
        },
    )
    is JsonArray -> JsonArray(node.map { replacing(it, ids) })
    else -> node
}
