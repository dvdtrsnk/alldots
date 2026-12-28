package cz.alldots.app.data

import cz.alldots.app.domain.Overview
import cz.alldots.app.domain.OverviewCollection
import cz.alldots.app.domain.OverviewProject
import cz.alldots.app.domain.OverviewRepository
import cz.alldots.app.domain.OverviewSummary
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.counts
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope

/**
 * The overview of the signed-in person: the counts and collections of `GET /api/overview`, the names of the collections of
 * `GET /api/databases` and the pinned projects as items. Which of them are shown and in which order is
 * decided by the use case, not here.
 */
class HttpOverviewRepository internal constructor(private val items: ItemsApi) : OverviewRepository {
    constructor(api: AuthenticatedApi) : this(ItemsApi(api))

    /** The three reads go out together; the first that fails, in this order, is the answer. */
    override suspend fun load(): RepositoryResult<Overview> = coroutineScope {
        val summary = async { items.send(HttpMethod.Get, "/api/overview").decode<OverviewDto>() }
        val databases = async { items.databases() }
        val projects = async { readItems(PROJECTS_KEY, pinnedProjects) }
        summary.await().then { read ->
            databases.await().then { known ->
                projects.await().then { projectItems ->
                    RepositoryResult.Content(assemble(read, known, projectItems))
                }
            }
        }
    }

    private suspend fun readItems(databaseKey: String, query: ItemQuery): RepositoryResult<List<ItemDto>> =
        items.databaseId(databaseKey).then { items.queryAll(it, query) }

    private companion object {
        const val PROJECTS_KEY = "projects"
        val pinnedProjects = ItemQuery(filter = Filter.equals("pinned", true))
    }
}

/**
 * The overview of a shared space: its databases and the pinned projects of the member, read through the space's
 * [api]. The space has no `GET /api/overview`, so the summary counts are zero and every database that is not archived
 * is a collection, which the use case orders and filters as it does the personal ones.
 */
class HttpSpaceOverviewRepository internal constructor(private val items: ItemsApi) : OverviewRepository {
    constructor(api: AuthenticatedApi) : this(ItemsApi(api))

    override suspend fun load(): RepositoryResult<Overview> = coroutineScope {
        val databases = async { items.databases() }
        val projects = async { items.databaseId(PROJECTS_KEY).then { items.queryAll(it, pinnedProjects) } }
        databases.await().then { known ->
            projects.await().then { projectItems ->
                RepositoryResult.Content(
                    Overview(
                        summary = OverviewSummary(inboxPending = 0, mailUnread = 0, problemCount = 0),
                        projects = projectItems.map { it.toProject() },
                        collections = known.filter { it.archivedAt == null }.map { it.toCollection() },
                    ),
                )
            }
        }
    }

    private companion object {
        const val PROJECTS_KEY = "projects"
        val pinnedProjects = ItemQuery(filter = Filter.equals("pinned", true))
    }
}

/**
 * The overview of the person with what their shared projects add to it: the pinned projects of each, read with the same
 * query, and the numbers of its habits, so a habit does not leave the overview when its project is shared. A shared
 * project with a read that fails is named, and that read adds nothing.
 */
class MergedOverviewRepository(
    private val personal: OverviewRepository,
    private val shared: SharedContent,
) : OverviewRepository {
    override suspend fun load(): RepositoryResult<Overview> = coroutineScope {
        val own = async { personal.load() }
        val projects = shared.projects()
        if (projects.isEmpty()) return@coroutineScope own.await()
        val tenants = projects.map { Tenant.Space(it.space.id) }
        val ids = tenants.map { async { shared.reads.databaseId(it, WorkKeys.PROJECTS) } }.awaitAll()
        val requests = projects.indices.flatMap { index ->
            val tenant = tenants[index]
            val databaseId = (ids[index] as? RepositoryResult.Content)?.value
            listOfNotNull(
                databaseId?.let {
                    TenantRequest(
                        tenant,
                        HttpMethod.Post,
                        "/api/databases/$it/query",
                        body = PINNED_PROJECTS.copy(limit = ItemsApi.PAGE_SIZE).toJson(),
                    )
                },
                TenantRequest(tenant, HttpMethod.Get, "/api/habits", listOf("days" to "1")),
            )
        }
        val answers = requests.zip(shared.reads.send(requests))
        own.await().then { read -> RepositoryResult.Content(read.with(projects, ids, answers)) }
    }

    private fun Overview.with(
        shared: List<SharedProject>,
        ids: List<RepositoryResult<String>>,
        answers: List<Pair<TenantRequest, ApiResponse>>,
    ): Overview {
        val pinned = mutableListOf<OverviewProject>()
        val unavailable = mutableListOf<String>()
        var total = summary.habitCount
        var scheduled = summary.habitsScheduledToday
        var done = summary.habitsDoneToday
        shared.forEachIndexed { index, project ->
            val tenant = Tenant.Space(project.space.id)
            val mine = answers.filter { it.first.tenant == tenant }
            val query = mine.firstOrNull { it.first.method == HttpMethod.Post }?.second?.decode<ItemPageDto>()
            val habits = mine.firstOrNull { it.first.method == HttpMethod.Get }?.second
                ?.decode<HabitsDto>()?.toHabits()
            val failed = listOf(ids[index], query, habits).any { it is RepositoryResult.Failure }
            if (failed) unavailable += project.name
            (query as? RepositoryResult.Content)?.value?.items?.forEach { item ->
                pinned += item.toProject().copy(tenant = tenant, shared = item.id == project.id)
            }
            (habits as? RepositoryResult.Content)?.value?.habits?.counts()?.let {
                total += it.total
                scheduled += it.scheduledToday
                done += it.doneToday
            }
        }
        val theirs = pinned.map { it.id }.toSet()
        return copy(
            summary = summary.copy(habitCount = total, habitsScheduledToday = scheduled, habitsDoneToday = done),
            projects = projects.filterNot { it.id in theirs } + pinned,
            unavailableProjects = unavailable,
        )
    }
}

private val PINNED_PROJECTS = ItemQuery(filter = Filter.equals("pinned", true))

private fun DatabaseDto.toCollection() = OverviewCollection(
    databaseId = id,
    ownerModuleId = ownerModuleId.orEmpty(),
    name = name,
    icon = icon,
    color = color,
    order = overviewOrder,
    clientVisible = clientVisible,
    hidden = overviewHidden,
)

private fun assemble(
    summary: OverviewDto,
    databases: List<DatabaseDto>,
    projects: List<ItemDto>,
): Overview {
    val byId = databases.associateBy { it.id }
    return Overview(
        summary = OverviewSummary(
            inboxPending = summary.inboxPending,
            mailUnread = summary.mailUnread,
            problemCount = summary.problemCount,
            habitCount = summary.habits.total,
            habitsScheduledToday = summary.habits.scheduledToday,
            habitsDoneToday = summary.habits.doneToday,
        ),
        projects = projects.map { it.toProject() },
        collections = summary.collections.mapNotNull { collection ->
            byId[collection.databaseId]?.let { collection.toCollection(it) }
        },
    )
}

private fun ItemDto.toProject() = OverviewProject(
    id = id,
    name = properties.text("name").orEmpty(),
    color = properties.text("color"),
    status = properties.text("status"),
    pinned = properties.flag("pinned"),
    pinnedOrder = properties.number("pinnedOrder"),
)

private fun OverviewCollectionDto.toCollection(database: DatabaseDto) = OverviewCollection(
    databaseId = databaseId,
    ownerModuleId = ownerModuleId,
    name = database.name,
    icon = database.icon,
    color = database.color,
    order = database.overviewOrder,
    clientVisible = database.clientVisible,
    hidden = database.overviewHidden,
)
