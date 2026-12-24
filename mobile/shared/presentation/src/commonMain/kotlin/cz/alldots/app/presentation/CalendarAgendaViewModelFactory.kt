package cz.alldots.app.presentation

import cz.alldots.app.domain.CalendarAgendaRepository
import cz.alldots.app.domain.SearchEverywhere
import cz.alldots.app.domain.SpaceZones
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlin.experimental.ExperimentalObjCRefinement
import kotlin.native.HiddenFromObjC

/**
 * Creates the calendar's agenda ViewModels, whose constructor is internal, for the SDK in the umbrella module. Hidden
 * from Objective-C and Swift so that the domain types it takes stay out of the exported native API.
 */
@OptIn(ExperimentalObjCRefinement::class)
@HiddenFromObjC
class CalendarAgendaViewModelFactory(
    private val repository: CalendarAgendaRepository,
    private val search: SearchEverywhere,
    private val zones: SpaceZones,
    private val changes: Flow<Unit> = emptyFlow(),
    private val lostSpaces: Flow<String> = emptyFlow(),
) {
    /** One new ViewModel per call; the caller owns it. [from] is the first day, `YYYY-MM-DD`. */
    fun calendarAgendaViewModel(from: String): CalendarAgendaViewModel =
        CalendarAgendaViewModel(from, repository, search, zones, changes, lostSpaces)
}
