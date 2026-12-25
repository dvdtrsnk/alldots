package cz.alldots.app.domain

/** The counts of the overview that the server assembles in one read: what waits for the person. */
data class OverviewSummary(
    val inboxPending: Int,
    val mailUnread: Int,
    val problemCount: Int,
    /** How many habits the person tracks, running or ended; the overview shows its Habits row from one on. */
    val habitCount: Int = 0,
    val habitsScheduledToday: Int = 0,
    val habitsDoneToday: Int = 0,
)

/** A project of the overview; [status] is the stored key (`inProgress`, `longTerm`, `done`, `archived`). */
data class OverviewProject(
    val id: String,
    val name: String,
    val color: String?,
    val status: String?,
    val pinned: Boolean,
    val pinnedOrder: Double?,
    val tenant: Tenant = Tenant.Personal,
    /** The root of a shared project. */
    val shared: Boolean = false,
) {
    /** Whether the project is over. */
    val closed: Boolean get() = status in CLOSED_PROJECT_STATUSES
}

/** A collection (a database the person browses) and how the server wants it listed. */
data class OverviewCollection(
    val databaseId: String,
    val ownerModuleId: String,
    val name: String,
    val icon: String?,
    val color: String?,
    val order: Int?,
    val clientVisible: Boolean,
    val hidden: Boolean,
)

/** Everything the overview shows. */
data class Overview(
    val summary: OverviewSummary,
    val projects: List<OverviewProject>,
    val collections: List<OverviewCollection>,
    /** The names of the shared projects that could not be read. */
    val unavailableProjects: List<String> = emptyList(),
)

/** Reads the overview from the server. */
interface OverviewRepository {
    suspend fun load(): RepositoryResult<Overview>
}
