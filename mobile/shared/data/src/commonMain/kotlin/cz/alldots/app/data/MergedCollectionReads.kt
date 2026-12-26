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
import cz.alldots.app.domain.PropertyKind
import cz.alldots.app.domain.PropertyOption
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
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.concurrent.atomics.ExperimentalAtomicApi

private const val COMPANIES_KEY = "companies"
private const val FILES_KEY = "files"
private const val HEALTH_RECORDS_KEY = "healthRecords"
private const val COLOR_KEY = "color"

/** The databases that list what every shared project of the person holds too. */
private val MERGED_DATABASES = setOf(
    WorkKeys.EVENTS, FILES_KEY, WorkKeys.PEOPLE, COMPANIES_KEY, HEALTH_RECORDS_KEY,
)

/** The databases whose items are copied into a shared project that uses them. */
internal val COPIED_DATABASES = setOf(WorkKeys.PEOPLE, COMPANIES_KEY, FILES_KEY, HEALTH_RECORDS_KEY)

/**
 * The reads of a screen of [own] where the person shares projects: its lists, counts and pages hold what every tenant
 * has of them, as one. Everything not merged goes to [reads], the reads of [own]. Every item answered says which tenant
 * it is of. Without a shared project, and in a space made by hand, everything is read as [reads] does it.
 */
@OptIn(ExperimentalAtomicApi::class)
@Suppress("TooManyFunctions") // The reads of the generic item API, each with its merge.
class MergedCollectionReads(
    private val own: Tenant,
    private val reads: CollectionReads,
    private val shared: SharedContent,
) : CollectionReads {
    private val selections = TenantSelections(shared.states)

    private val pages = MergedPages(shared, selections) { database, items, project -> seen(database, items, project) }

    private val counts = MergedFacets(selections, pages)

    override suspend fun schema(): RepositoryResult<CollectionSchema> = reads.schema().then { described(it) }

    override suspend fun refreshSchema(): RepositoryResult<CollectionSchema> =
        reads.refreshSchema().then { described(it) }

    private suspend fun described(schema: CollectionSchema): RepositoryResult<CollectionSchema> {
        val personal = own.spaceId?.let { space ->
            if (shared.projects().none { it.space.id == space }) null
            else (shared.personalReads.schema() as? RepositoryResult.Content)?.value
        }
        val areas = if (personal == null) schema else schema.withAreasOf(personal)
        val options = shared.states.all().flatMap { it.options.load().entries }.groupBy({ it.key }, { it.value })
        if (options.isEmpty()) return RepositoryResult.Content(areas)
        return RepositoryResult.Content(
            areas.copy(databases = areas.databases.map { database -> database.withSpaceOptions(options) }),
        )
    }

    private fun CollectionDatabase.withSpaceOptions(
        options: Map<Pair<String, String>, List<List<PropertyOption>>>,
    ): CollectionDatabase = copy(
        properties = properties.map { property ->
            val more = options[key.orEmpty() to property.key].orEmpty().flatten().distinctBy { it.key }
                .filter { option -> property.options.none { it.key == option.key } }
            if (more.isEmpty()) property else property.copy(options = property.options + more)
        },
    )

    /** A read from the start takes nothing over from the parents an earlier one saw. */
    private fun forgetParents() = shared.states.all().forEach { it.parents.store(emptyMap()) }

    override suspend fun query(
        database: CollectionDatabase,
        query: CollectionQuery,
    ): RepositoryResult<CollectionPage> {
        val projects = shared.projects()
        if (query.cursor == null) forgetParents()
        // The tenants a list reads can change while it is paged, so its next page follows the kind of its cursor.
        val merged = query.cursor?.let(::isMergedCursor)
        if (merged == false) return readOwn(database, query, projects)
        val copies = copiesFor(database, query, projects, anew = query.cursor == null)
        val sources = sourcesOf(database, query, projects, copies)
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
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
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
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private suspend fun parentsOf(
        database: CollectionDatabase,
        tenant: Tenant,
        project: SharedProject,
        items: List<CollectionItem>,
    ): Map<String, String?> {
        val kept = shared.states.of(tenant).parents
        val known = kept.load().toMutableMap()
        // An item may be read without its parent, so only a parent that is there says anything.
        items.forEach { item -> item.parentId()?.let { known[item.id] = it } }
        if (items.all { resolves(it.id, project, known) }) {
            kept.change { it + known }
            return known
        }
        val id = databaseIdIn(tenant, database) ?: return known
        val all =
            pages.readAll(
                listOf(Source(tenant, project, id, CollectionQuery(expand = listOf(PROJECT_PARENT_KEY)))),
                database,
                asRead = true,
            )
        all.items.getValue(tenant).forEach { known[it.id] = it.parentId() }
        // A parent the whole list does not hold is no project there, so it is not looked for again.
        if (all.failed.isEmpty()) {
            known.values.filterNotNull().filterNot(known::containsKey).forEach { known[it] = null }
        }
        kept.change { it + known }
        return known
    }

    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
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

    /**
     * The project [parentId] as the target of a shared root, `null` when the person has none of that id: one of their
     * own, or one of a space, as a project of theirs is after it was shared.
     */
    private suspend fun parentTarget(
        database: CollectionDatabase,
        parentId: String,
        items: List<CollectionItem>,
    ): RelationTarget? {
        val mine = items.firstOrNull { it.id == parentId && it.tenant == Tenant.Personal }
            ?: personalProjects().firstOrNull { it.id == parentId }
        val found = mine ?: spaceProject(parentId) ?: return null
        val root = mine == null && shared.projects().any { it.id == parentId }
        return RelationTarget(
            found.id,
            PROJECTS_DATABASE_KEY,
            (database.title?.let { title -> found.values[title.key] } as? FieldValue.Text)?.text.orEmpty(),
            (found.values[COLOR_KEY] as? FieldValue.Text)?.text,
            tenant = found.tenant,
            shared = root,
        )
    }

    /** The project [id] of a space, read with its parent; `null` where no space is known to hold it. */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private suspend fun spaceProject(id: String): CollectionItem? {
        val tenant = shared.projects().firstOrNull { it.id == id }?.let { Tenant.Space(it.space.id) }
            ?: shared.tenants.of(id)
        if (tenant == Tenant.Personal) return null
        val read = shared.states.of(tenant).reads.item(id, listOf(PROJECT_PARENT_KEY))
        return (read as? RepositoryResult.Content)?.value?.copy(tenant = tenant)
    }

    private suspend fun personalProjects(): List<CollectionItem> {
        val personal = if (own == Tenant.Personal) reads else shared.personalReads
        val database = (personal.schema() as? RepositoryResult.Content)?.value?.database(PROJECTS_DATABASE_KEY)
            ?: return emptyList()
        val read = LoadProjectContext(personal)(database)
        return (read as? RepositoryResult.Content)?.value?.items.orEmpty()
    }

    /** Reads the options of a space for the keys of its items the person's own schema lacks. */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private suspend fun noteOptions(database: CollectionDatabase, items: List<CollectionItem>, tenant: Tenant) {
        val key = database.key ?: return
        val kept = shared.states.of(tenant).options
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
        val theirs = (HttpCollectionReads(shared.api(tenant)).schema() as? RepositoryResult.Content)?.value
            ?.database(key) ?: return
        unknown.forEach { property ->
            val more = theirs.property(property.key)?.options.orEmpty()
            val entry = key to property.key
            kept.change { it + (entry to (it[entry].orEmpty() + more).distinctBy { option -> option.key }) }
        }
    }

    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private suspend fun databaseIdIn(tenant: Tenant, database: CollectionDatabase): String? {
        if (tenant == own) return database.id
        val key = database.key ?: return null
        return (shared.reads.databaseId(tenant, key) as? RepositoryResult.Content)?.value
    }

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
        val personalId = databaseIdIn(Tenant.Personal, database) ?: return null
        val personal = personalSource(personalId, database, query)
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
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    private suspend fun below(projectId: String, projects: List<SharedProject>): List<SharedProject> {
        if (projects.any { it.id == projectId }) return emptyList()
        val personal = personalProjects()
        val database = (reads.schema() as? RepositoryResult.Content)?.value?.database(PROJECTS_DATABASE_KEY)
            ?: return emptyList()
        val parentOf = personal.associate { it.id to it.parentId() }
        return if (personal.none { it.id == projectId } || database.kindOfParent() == null) {
            emptyList()
        } else {
            // The way up leads over shared projects too: their root's place, and inside a space its own parent.
            val roots = projects.associateBy { it.id }
            projects.filter { project ->
                var current = project.parentId
                val visited = mutableSetOf<String>()
                while (current != null && current != projectId && visited.add(current)) {
                    val root = roots[current]
                    current = parentOf[current]
                        ?: if (root != null) root.parentId else spaceProject(current)?.parentId()
                }
                current == projectId
            }
        }
    }

    private fun CollectionDatabase.kindOfParent() = property(PROJECT_PARENT_KEY)?.kind

    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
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
            (database.key in COPIED_DATABASES && !copies.isEmpty)
        val personal = sources.first()
        val others = sources.drop(1).filter { it.databaseId.isNotEmpty() }
        val routes = if (counted) listOf(personal) else listOf(personal) + others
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
                is RepositoryResult.Failure -> if (source.tenant == Tenant.Personal) return read
                is RepositoryResult.Content -> results[source.tenant] = read.value.toDomain()
            }
        }
        if (counted) {
            val read = counts.counted(database, query, personal to others, copies, propertyKeys)
            results += read
        }
        return RepositoryResult.Content(counts.added(database, propertyKeys, results))
    }

    /** The item [itemId], read where it is: an item of a list of several tenants is read in its own. */
    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
    override suspend fun item(itemId: String, expand: List<String>): RepositoryResult<CollectionItem> {
        val projects = shared.projects()
        forgetParents()
        val tenant = shared.tenants.of(itemId, own)
        if (tenant != own) return itemElsewhere(tenant, itemId, expand, projects)
        val read = reads.item(itemId, expand)
        if (projects.isEmpty() || isMadeByHand(projects)) return read.map { it.copy(tenant = own) }
        return read.then { item -> RepositoryResult.Content(described(item.copy(tenant = own), projects)) }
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
            val viewed = seenAs(database, item.copy(databaseId = database.id), tenant)
            RepositoryResult.Content(SharedTargets(shared.reads, schema).of(viewed, projects))
        }
    }

    @Suppress("ReturnCount") // Each early return is a case with nothing more to do.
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

    @Suppress("CyclomaticComplexMethod", "ReturnCount") // One branch per case.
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
                val current = merged[key]
                theirs += key
                merged[key] = current?.copy(count = current.count + row.count)
                    ?: RelatedCollection(
                        key,
                        database.id,
                        row.count,
                        row.filter?.let {
                            val inPersonal = mapOf(target.value to itemId)
                            FilterTree(replacing(ApiJson.parseToJsonElement(it.json), inPersonal).toString())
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
        return merged.values.toList()
    }

    override suspend fun deleteImpact(itemId: String): RepositoryResult<DeleteImpact> = reads.deleteImpact(itemId)

    override suspend fun page(itemId: String): RepositoryResult<PageContent> = reads.page(itemId)

    override suspend fun blob(blobId: String): RepositoryResult<BlobContent> = reads.blob(blobId)
}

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
private fun replacing(node: JsonElement, ids: Map<String, String>): JsonElement = when (node) {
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
