package cz.alldots.app.presentation

import cz.alldots.app.core.AppModuleKey
import cz.alldots.app.domain.AuthRepository
import cz.alldots.app.domain.LoadOverview
import cz.alldots.app.domain.RecentSearches
import cz.alldots.app.domain.RememberRecentSearch
import cz.alldots.app.domain.SearchEverywhere
import cz.alldots.app.domain.SpacesRepository
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.merge
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC
import kotlin.time.Duration.Companion.milliseconds

private val MAIL_PAUSE = 400.milliseconds

/**
 * Creates the overview and search ViewModels, whose constructors are internal, for the SDK in the umbrella module.
 * Hidden from Objective-C and Swift so that the domain types it takes stay out of the exported native API.
 * [mailChanges] are the changes of mail threads on the server, which are not among [changes].
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class OverviewViewModelFactory(
    private val loadOverview: LoadOverview,
    private val search: SearchEverywhere,
    private val recents: RecentSearches,
    private val auth: AuthRepository,
    private val changes: Flow<Unit> = emptyFlow(),
    private val enabledAppModules: Flow<Set<AppModuleKey>> = emptyFlow(),
    private val spaces: SpacesRepository? = null,
    private val lostSpaces: Flow<String> = emptyFlow(),
    private val inSpace: Boolean = false,
    private val mailChanges: Flow<Unit> = emptyFlow(),
) {
    /** One new ViewModel per call; the caller owns it (see [ScreenViewModel]). */
    fun overviewViewModel(): OverviewViewModel =
        OverviewViewModel(loadOverview, auth, changes, enabledAppModules, spaces, lostSpaces, inSpace)

    /**
     * The same for a window that shows the overview all the time and does not open it again: its unread mail follows
     * the server too, once a burst of changes, as a mailbox being synced sends, is over.
     */
    @OptIn(FlowPreview::class)
    fun lastingOverviewViewModel(): OverviewViewModel = OverviewViewModel(
        loadOverview,
        auth,
        merge(changes, mailChanges.debounce(MAIL_PAUSE)),
        enabledAppModules,
        spaces,
        lostSpaces,
        inSpace,
    )

    /** One new ViewModel per call; the caller owns it (see [ScreenViewModel]). */
    fun searchViewModel(): SearchViewModel =
        SearchViewModel(search, RememberRecentSearch(recents), recents, lostSpaces)
}
