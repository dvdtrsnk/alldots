package cz.alldots.app.presentation

import cz.alldots.app.core.FailureKind

enum class OverviewPhase { LOADING, CONTENT, ERROR }

/**
 * A pinned project row; [status] is the stored key (`inProgress`, `longTerm`, `done`, `archived`), and [closed] is
 * whether it is one of a project that is over.
 */
data class OverviewProjectItem(
    val id: String,
    val name: String,
    val color: String?,
    val status: String?,
    val closed: Boolean,
    val spaceId: String? = null,
    val isShared: Boolean = false,
)

/** A shared space of the person, listed below the rows of the personal overview. */
data class OverviewSpaceItem(val id: String, val name: String)

/** A collection row; [ownerModuleId] says which collection it is, [icon] and [color] come from the database. */
data class OverviewCollectionItem(
    val databaseId: String,
    val ownerModuleId: String,
    val name: String,
    val icon: String?,
    val color: String?,
)

/**
 * The overview. [accountEmail] and [accountName] are who is signed in (the profile button shows the initials
 * of the name, or of the e-mail when the account has no name); [problemCount] is the
 * number of problems with Semp (the profile button shows a dot when there are any). [refreshing] is `true` while a
 * pull to refresh reloads the content that is shown; a refresh that fails leaves that content as it was.
 * [transcriptsEnabled] is whether the Transcripts app module is switched on, which is what the Recordings row depends
 * on; [financeEnabled] is whether the Finance app module is switched on, which is what the Finance row depends on;
 * [habitsEnabled] and [appBlockingEnabled] are the same for Habits and App blocking and their rows. All are `false`
 * until the window has learned the app modules. [spaces] are the shared spaces below the rows of the personal
 * overview, [inSpace] is whether this overview is the one of a space.
 */
data class OverviewState(
    val phase: OverviewPhase = OverviewPhase.LOADING,
    val failure: FailureKind? = null,
    val refreshing: Boolean = false,
    val accountEmail: String? = null,
    val accountName: String? = null,
    val inboxPending: Int = 0,
    val mailUnread: Int = 0,
    val problemCount: Int = 0,
    val habitCount: Int = 0,
    val habitsScheduledToday: Int = 0,
    val habitsDoneToday: Int = 0,
    val projects: List<OverviewProjectItem> = emptyList(),
    val collections: List<OverviewCollectionItem> = emptyList(),
    val transcriptsEnabled: Boolean = false,
    val financeEnabled: Boolean = false,
    val habitsEnabled: Boolean = false,
    val appBlockingEnabled: Boolean = false,
    /** The shared spaces the person is an active member of, sorted by name; empty in the overview of a space. */
    val spaces: List<OverviewSpaceItem> = emptyList(),
    /** The overview is the one of a shared space: it has no Inbox, mail, search, habits, recordings or profile. */
    val inSpace: Boolean = false,
    /** The names of the shared projects that could not be read. */
    val unavailableProjects: List<String> = emptyList(),
)
