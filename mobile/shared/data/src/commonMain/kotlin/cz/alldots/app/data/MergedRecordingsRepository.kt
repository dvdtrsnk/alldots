package cz.alldots.app.data

import cz.alldots.app.core.CapturedAudio
import cz.alldots.app.domain.RecordingEntry
import cz.alldots.app.domain.RecordingsRepository
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.map
import cz.alldots.app.domain.processing
import io.ktor.http.HttpMethod
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope

private const val LIMIT = 100

/** The newest first, those without a date last. */
private val newestFirst = compareByDescending<RecordingEntry> { it.date != null }.thenByDescending { it.date }

/**
 * The recordings of the person's own tenant ([personal]) and of every shared project, newest first. A shared project
 * that cannot be read is left out and named in [unavailableProjects], one without Transcripts is left out unnamed, and
 * a failed personal read fails the list. A recording of an event and an upload are the personal tenant's.
 */
class MergedRecordingsRepository(
    private val personal: RecordingsRepository,
    private val shared: SharedContent,
) : RecordingsRepository {
    /** The shared projects of the last list, by their tenant, and the ones whose last read failed. */
    private var projects: Map<Tenant, String> = emptyMap()
    private var failed: Set<Tenant> = emptySet()

    override fun forScreen(): RecordingsRepository = MergedRecordingsRepository(personal, shared)

    override val unavailableProjects: List<String>
        get() = projects.filterKeys { it in failed }.values.toList()

    override suspend fun list(eventId: String?): RepositoryResult<List<RecordingEntry>> {
        if (eventId != null) return personal.list(eventId)
        val found = (shared.sharedProjects.sharedProjects() as? RepositoryResult.Content)?.value.orEmpty()
        val named: Map<Tenant, String> = found.associate { Tenant.Space(it.space.id) to it.name }
        return if (named.isEmpty()) {
            personal.list(null).also {
                projects = named
                failed = emptySet()
            }
        } else {
            coroutineScope {
                val own = async { personal.list(null) }
                val theirs = async { read(named.keys) }
                own.await().map { mine ->
                    val read = theirs.await()
                    projects = named
                    failed = read.failed
                    merged(mine, read.entries)
                }
            }
        }
    }

    override suspend fun refreshProcessing(shown: List<RecordingEntry>): RepositoryResult<List<RecordingEntry>> {
        if (projects.isEmpty()) return personal.list(null)
        val waiting = shown.filter { it.processing }.map { it.tenant }.toSet()
        return coroutineScope {
            val own = if (Tenant.Personal in waiting) async { personal.list(null) } else null
            val asked = waiting.filter { it in projects }.toSet()
            val theirs = async { read(asked) }
            val mine = own?.await()
                ?: RepositoryResult.Content(shown.filter { it.tenant == Tenant.Personal })
            mine.map { entries ->
                val read = theirs.await()
                failed = failed - asked + read.failed
                val kept = shown.filter { it.tenant != Tenant.Personal && it.tenant !in asked }
                merged(entries, kept + read.entries)
            }
        }
    }

    override suspend fun upload(audio: CapturedAudio, eventId: String?): RepositoryResult<Unit> =
        personal.upload(audio, eventId)

    private class Read(val entries: List<RecordingEntry>, val failed: Set<Tenant>)

    private suspend fun read(tenants: Set<Tenant>): Read {
        val asked = tenants.toList()
        val answers = shared.reads.send(
            asked.map { TenantRequest(it, HttpMethod.Get, "/api/transcripts", listOf("limit" to "$LIMIT")) },
        )
        val entries = mutableListOf<RecordingEntry>()
        val failed = mutableSetOf<Tenant>()
        asked.zip(answers).forEach { (tenant, answer) ->
            when (val page = answer.decode<RecordingPageDto>()) {
                is RepositoryResult.Content ->
                    entries += page.value.transcripts.map { it.toEntry().copy(tenant = tenant) }
                is RepositoryResult.Failure ->
                    if ((answer as? ApiResponse.Failure)?.status != AuthenticatedApi.NOT_FOUND_STATUS) {
                        failed += tenant
                    }
            }
        }
        return Read(entries, failed)
    }

    /** One list of both; an id in two tenants counts once, as the shared one has it. */
    private fun merged(own: List<RecordingEntry>, others: List<RecordingEntry>): List<RecordingEntry> {
        val all = (others + own).distinctBy { it.id }
        all.groupBy { it.tenant }.forEach { (tenant, entries) -> shared.tenants.learn(entries.map { it.id }, tenant) }
        return all.sortedWith(newestFirst).take(LIMIT)
    }
}
