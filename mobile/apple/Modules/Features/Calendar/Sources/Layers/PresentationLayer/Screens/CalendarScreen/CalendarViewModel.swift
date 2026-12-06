import Combine
import CoreKit
import Foundation

/// Thin adapter between the calendar screen and its shared screen model: republishes the state, forwards intents and
/// turns effects into routing. It owns the model; releasing it closes the shared ViewModel behind the model.
@MainActor
final class CalendarViewModel: ObservableObject {

    // MARK: - Dependencies
    private let model: any CalendarScreenModel
    private let router: any CalendarRouting

    // MARK: - Published Properties
    @Published private(set) var state: CalendarState
    /// The new event a long press on an empty place of a day holds, drawn there until its sheet closes.
    @Published private(set) var newEvent: CalendarNewEvent?
    /// Whether the list the shared model opens next starts searching.
    private var searchesAgenda = false
    /// Whether `newEvent` stays drawn after its sheet closed, until the days shown hold what the sheet saved.
    private var newEventAwaitsWrite = false

    // MARK: - Init
    init(model: any CalendarScreenModel, router: any CalendarRouting) {
        self.model = model
        self.router = router
        state = model.state
    }

    // MARK: - Methods
    /// Applies shared state and effects until the screen's task is cancelled.
    func observe() async {
        await model.observe(
            onState: { [weak self] in self?.apply($0) },
            onEffect: { [weak self] in self?.route($0) }
        )
    }

    func send(_ action: CalendarAction) {
        model.send(action)
    }

    func navigate(_ action: CalendarNavigation) {
        model.send(.navigation(action))
    }

    func gesture(_ action: CalendarGesture) {
        model.send(.gesture(action))
    }

    func edit(_ action: CalendarEdit) {
        model.send(.edit(action))
    }

    func open(_ action: CalendarOpen) {
        model.send(.open(action))
    }

    /// A long press on an empty place of `day` holds a new event starting at `startMinutes`, or moves the one held.
    func holdNewEvent(day: String, startMinutes: Int) {
        let start = min(max(startMinutes, 0), CalendarNewEvent.latestStart)
        if newEvent?.day == day, newEvent?.startMinutes == start, !newEventAwaitsWrite { return }
        newEventAwaitsWrite = false
        newEvent = CalendarNewEvent(day: day, startMinutes: start, opened: false)
    }

    /// Opens the calendar as a list with the cursor in its search, as the search button of the system Calendar does.
    func search() {
        searchesAgenda = true
        open(.agenda(day: state.selectedDay))
    }

    /// The finger let go of the new event: its sheet opens at its time, and the event stays drawn until it closes.
    func openNewEvent() {
        guard var held = newEvent, !held.opened else { return }
        held.opened = true
        newEvent = held
        open(.newItem(day: held.day, startMinutes: held.startMinutes))
    }

    /// The new event is let go of without a sheet.
    func dropNewEvent() {
        if newEvent?.opened == false { newEvent = nil }
    }
}

// MARK: - Private
private extension CalendarViewModel {

    func apply(_ newState: CalendarState) {
        state = newState
        if newEventAwaitsWrite, !newState.awaitsWrite {
            newEventAwaitsWrite = false
            newEvent = nil
        }
    }

    /// The sheet of the new event closed: an event it saved is drawn in its place until the days shown hold it, so its
    /// place is never empty in between.
    func newItemClosed() {
        open(.newItemClosed)
        if model.state.awaitsWrite, newEvent != nil {
            newEventAwaitsWrite = true
        } else {
            newEvent = nil
        }
    }

    func route(_ effect: CalendarEffect) {
        switch effect {
        case .openDetails(let itemId, let kind, let day): router.showDetails(itemId: itemId, kind: kind, day: day)
        case .openCalendars: router.showCalendars()
        case .openInvitations: router.showInvitations()
        case .openNewItem(let day, let startMinutes):
            router.showNewItem(day: day, startMinutes: startMinutes) { [weak self] in self?.newItemClosed() }
        case .openSleep(let night): router.showSleepNight(night: night)
        case .openAgenda(let day):
            router.showAgenda(from: day, searching: searchesAgenda)
            searchesAgenda = false
        }
    }
}
