package cz.alldots.app.presentation

/**
 * Where a row of the overview leads. The screen raises one as the effect of [OverviewAction.Open]; the app decides
 * which screen shows it.
 */
sealed interface OverviewTarget {
    data object Inbox : OverviewTarget
    data object Mail : OverviewTarget
    data object Recordings : OverviewTarget
    data object Tasks : OverviewTarget
    data object Habits : OverviewTarget
    data object Finance : OverviewTarget
    data object AppBlocking : OverviewTarget
    data object Profile : OverviewTarget
    data object AllProjects : OverviewTarget

    /** The overview of the shared space [spaceId]. */
    data class Space(val spaceId: String) : OverviewTarget

    data class Project(val id: String, val spaceId: String? = null) : OverviewTarget
    data class Collection(val ownerModuleId: String, val databaseId: String) : OverviewTarget
}
