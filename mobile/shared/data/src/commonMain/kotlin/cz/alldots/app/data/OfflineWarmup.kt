package cz.alldots.app.data

import cz.alldots.app.domain.CalendarChanges
import cz.alldots.app.domain.CalendarDay
import cz.alldots.app.domain.CollectionDatabase
import cz.alldots.app.domain.CollectionReads
import cz.alldots.app.domain.JournalPeriod
import cz.alldots.app.domain.JournalPeriodType
import cz.alldots.app.domain.LoadItemDetail
import cz.alldots.app.domain.LoadProjectContext
import cz.alldots.app.domain.Overview
import cz.alldots.app.domain.OverviewRepository
import cz.alldots.app.domain.QueryAllItems
import cz.alldots.app.domain.RepositoryResult
import cz.alldots.app.domain.TaskScope
import cz.alldots.app.domain.Tenant
import cz.alldots.app.domain.nestsProjects
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async

/** How many days before and after today the diary is read ahead. */
internal const val WARMUP_DIARY_DAYS = 7

/** The months the calendar is read ahead for: the one before the current month up to the second after it. */
private val WARMUP_MONTHS = -1..2

private const val PROJECTS_DATABASE_KEY = "projects"

/** The reads that hold what every tenant of the person has, for what is read ahead to have the keys the lists ask with. */
class WarmupMerge(val collections: CollectionReads, val overview: OverviewRepository)

/**
 * Reads the offline set ahead of the screens of a window, with the requests those screens send, so that the answers
 * are kept under them and the screens open without a connection
 * (docs/adr/2026-12-16-mobile-a-change-makes-stale-only-the-kept-answers-it-can-affect.md).
 * In order: the schema and the databases, the
 * task lists of every [TaskScope], the calendar windows of the current month, the one before and the two after and the
 * agenda's first page from today, the projects and people, the calendars, the invitations, the diary's days
 * from [WARMUP_DIARY_DAYS] back to as many ahead with their pages, the overview with the first page of each collection
 * it lists and the detail and page of each project it lists, the sleep of tonight, the Inbox cards and types, the
 * recordings, and the mail: the first page of threads, the filter counts and the mailboxes. Each read goes through a
 * repository over the window's [api], as the screens' do; one that fails or throws is left as it is, the next one goes
 * on, and cancelling the caller stops the rest. [today] is the device's day, `yyyy-MM-dd`, as the screens are given
 * it. The task lists, the calendar windows and the agenda's page go out together, many in one request ([batched]).
 * [runProject] reads what the screens of one shared project need.
 */
class OfflineWarmup(
    private val api: AuthenticatedApi,
    private val mailList: suspend () -> Unit = {},
    private val merged: WarmupMerge? = null,
    private val today: () -> String = ::localToday,
) {
    /** The account the window is signed in with, or `null` when nobody is. */
    internal fun account(): String? = api.session()?.let(::accountKey)

    /** The shared spaces the device last listed, in order; none before a list was read. */
    internal fun spaces(): List<String> = api.spaces.active.orEmpty().sorted()

    /** How many times the device lost [space] ([AuthenticatedApi.spaceEpoch]). */
    internal fun epochOf(space: String): Int = api.spaceEpoch(space)

    /** Sends every read in order while [online] holds; nothing when [today] is not a day. */
    internal suspend fun run(online: suspend () -> Boolean) {
        val day = CalendarDay.parse(today()) ?: return
        val reads = Reads(online)
        val schemas = HttpCollectionReads(api)
        reads.read { schemas.schema() }
        reads.read { ItemsApi(api).databases() }
        val work = WorkData(api)
        val calendar = HttpCalendarRepository(api, CalendarChanges())
        api.batched {
            taskLists(reads, work)
            calendarReads(reads, day, calendar, HttpCalendarAgendaRepository(api))
        }
        reads.read { work.catalog.projects() }
        reads.read { work.catalog.people() }
        val changes = CalendarChanges()
        reads.read { HttpCalendarCatalogRepository(api, changes).calendars() }
        reads.read { HttpInvitationRepository(api, changes).invitations() }
        diary(reads, day)
        var overview: Overview? = null
        reads.read {
            val repository = merged?.overview ?: HttpOverviewRepository(api)
            overview = (repository.load() as? RepositoryResult.Content)?.value
        }
        overview?.let { targets(reads, schemas, it) }
        reads.read { HttpSleepRepository(api).overview(day) }
        val inbox = HttpInboxRepository(api, schemas)
        reads.read { inbox.stack() }
        reads.read { inbox.types() }
        reads.read { HttpRecordingsRepository(api).list(null) }
        reads.read { mailList() }
        reads.read { HttpMailRepository(api).facets(includeSubprojects = true) }
        reads.read { HttpMailboxRepository(api).mailboxes() }
    }

    /**
     * What the rows of the overview open: the first page of every collection it lists, read as the collection screen
     * reads it when it opens, and the detail, the note summary and the page of every project it lists.
     */
    private suspend fun targets(reads: Reads, collections: HttpCollectionReads, overview: Overview) {
        val schema = (collections.schema() as? RepositoryResult.Content)?.value ?: return
        overview.collections.forEach { collection ->
            val database = schema.databaseById(collection.databaseId) ?: return@forEach
            opening(reads, collections, database)
        }
        val detail = LoadItemDetail(collections)
        val notes = HttpNotePageRepository(api, HttpJournalRepository(api))
        // A project of a space is read with its space.
        overview.projects.filter { it.tenant == Tenant.Personal }.forEach { project ->
            reads.read { detail(project.id, PROJECTS_DATABASE_KEY) }
            reads.read { notes.info(project.id) }
            reads.read { collections.page(project.id) }
        }
    }

    private suspend fun opening(reads: Reads, collections: HttpCollectionReads, database: CollectionDatabase) {
        val query = database.openingQuery()
        if (database.nestsProjects) {
            val all = merged?.collections ?: collections
            reads.read { QueryAllItems(all)(database, query) }
            reads.read { LoadProjectContext(all)(database, query.sort) }
        } else {
            reads.read { collections.query(database, query) }
        }
    }

    /**
     * Reads what the screens of the shared project of [space] show, while [online] holds, the same account is signed in and the space is listed: its
     * schema, then the project's item, page info and page, which are left out when the device does not know which item
     * it is, then its task lists, projects, calendar windows and agenda, many in one request. Nothing of the person's
     * own is read of a space: no diary, sleep, Inbox, recordings or mail.
     */
    internal suspend fun runProject(space: String, online: suspend () -> Boolean) {
        val day = CalendarDay.parse(today()) ?: return
        val account = account() ?: return
        val epoch = epochOf(space)
        // A space that is not listed any more, or another account than the one this began for, ends the reads.
        val reads = Reads { online() && account() == account && space in spaces() && epochOf(space) == epoch }
        val tenant = api.inSpace(space)
        val collections = HttpCollectionReads(tenant)
        reads.read { collections.schema() }
        val project = api.offline?.store?.spaces?.project(account, space)
        if (project != null) {
            val notes = HttpNotePageRepository(tenant, HttpJournalRepository(tenant))
            reads.read { LoadItemDetail(collections)(project, PROJECTS_DATABASE_KEY) }
            reads.read { notes.info(project) }
            reads.read { collections.page(project) }
        }
        val work = WorkData(tenant)
        val calendar = HttpCalendarRepository(tenant, CalendarChanges())
        tenant.batched {
            taskLists(reads, work)
            async { reads.read { work.catalog.projects() } }
            calendarReads(reads, day, calendar, HttpCalendarAgendaRepository(tenant))
        }
    }

    private fun CoroutineScope.taskLists(reads: Reads, work: WorkData) {
        TaskScope.entries.forEach { scope -> async { reads.read { work.tasks.tasks(scope) } } }
    }

    private fun CoroutineScope.calendarReads(
        reads: Reads,
        day: CalendarDay,
        calendar: HttpCalendarRepository,
        agenda: HttpCalendarAgendaRepository,
    ) {
        val windows = WARMUP_MONTHS.map { day.plusMonths(it).calendarWindow() }
        suspend fun read(window: Pair<CalendarDay, CalendarDay>) =
            reads.read { calendar.window(window.first, window.second) }
        async {
            // The first window keeps the calendars every window reads, so the others do not ask for them again.
            read(windows.first())
            windows.drop(1).forEach { async { read(it) } }
        }
        async { reads.read { agenda.page(day, null) } }
    }

    private suspend fun diary(reads: Reads, day: CalendarDay) {
        val journal = HttpJournalRepository(api)
        for (offset in -WARMUP_DIARY_DAYS..WARMUP_DIARY_DAYS) {
            reads.read {
                val period = journal.period(JournalPeriod.containing(JournalPeriodType.DAY, day.plusDays(offset)))
                val itemId = (period as? RepositoryResult.Content)?.value?.itemId
                if (itemId != null) journal.page(itemId)
            }
        }
    }

    /** Runs each read while [online] holds; once it does not, the rest is skipped. A read that throws is left too. */
    private class Reads(private val online: suspend () -> Boolean) {
        suspend fun read(read: suspend () -> Unit) {
            if (!online()) return
            try {
                read()
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                // A read ahead only fills what its screen would read itself; one that throws is left as a failed one,
                // so the reads after it still run and nothing escapes into the background scope of the layer.
            }
        }
    }
}
