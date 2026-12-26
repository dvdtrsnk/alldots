package cz.alldots.app.data

import cz.alldots.app.core.StoredSession
import cz.alldots.app.domain.Habits
import cz.alldots.app.domain.HabitsRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.SharedProject
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.spaceId
import cz.alldots.app.domain.then
import io.ktor.http.HttpMethod
import kotlin.concurrent.atomics.AtomicReference
import kotlin.concurrent.atomics.ExperimentalAtomicApi

/**
 * The habits of the person's own tenant and of every shared project, over the tenant reads of [shared]. A series is
 * completed and tracked in the tenant a [load] last saw it in, through [personal] or the repository [ofSpace] gives.
 */
@OptIn(ExperimentalAtomicApi::class)
class MergedHabitsRepository(
    private val personal: HabitsRepository,
    private val shared: SharedContent,
    private val ofSpace: (String) -> HabitsRepository,
) : HabitsRepository {
    private val seen = AtomicReference<Map<String, Tenant>>(emptyMap())

    override suspend fun load(days: Int): RepositoryResult<Habits> {
        val asked = shared.tenants.asking()
        return shared.sharedProjects.sharedProjects().then { projects -> loadOver(days, projects, asked) }
    }

    private suspend fun loadOver(
        days: Int,
        projects: List<SharedProject>,
        asked: StoredSession?,
    ): RepositoryResult<Habits> {
        val tenants = listOf<Tenant>(Tenant.Personal) + projects.map { Tenant.Space(it.space.id) }.distinct()
        val query = listOf("days" to days.toString())
        val answers = shared.reads.send(tenants.map { TenantRequest(it, HttpMethod.Get, "/api/habits", query) })
        val read = tenants.zip(answers) { tenant, answer -> tenant to answer.decode<HabitsDto>().toHabits() }.toMap()
        return when (val own = read.getValue(Tenant.Personal)) {
            is RepositoryResult.Failure -> own
            is RepositoryResult.Content -> {
                val theirs = tenants.drop(1).flatMap { tenant ->
                    val habits = (read[tenant] as? RepositoryResult.Content)?.value?.habits.orEmpty()
                    habits.map { it.copy(tenant = tenant) }
                }
                val held = theirs.mapTo(mutableSetOf()) { it.seriesId }
                val habits = own.value.habits.filterNot { it.seriesId in held } + theirs.distinctBy { it.seriesId }
                // A series of a space that did not answer stays where it was last seen.
                val unread = tenants.filter { read[it] is RepositoryResult.Failure }.toSet()
                seen.store(seen.load().filterValues { it in unread } + habits.associate { it.seriesId to it.tenant })
                habits.forEach {
                    shared.tenants.learn(listOfNotNull(it.currentItemId), it.tenant, asked)
                }
                RepositoryResult.Content(Habits(own.value.today, habits))
            }
        }
    }

    override suspend fun complete(seriesId: String, day: String): RepositoryResult<Unit> =
        holding(seriesId).complete(seriesId, day)

    override suspend fun setTracked(seriesId: String, tracked: Boolean): RepositoryResult<Unit> =
        holding(seriesId).setTracked(seriesId, tracked)

    override suspend fun isTracked(seriesId: String): RepositoryResult<Boolean> = holding(seriesId).isTracked(seriesId)

    private fun holding(seriesId: String): HabitsRepository = seen.load()[seriesId]?.spaceId?.let(ofSpace) ?: personal
}
