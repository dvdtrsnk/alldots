import CoreKit

/// The days the calendar has read, by day. The shared calendar holds one window of about two months around the day it
/// is on; the grids scroll beyond it, so what a window showed stays here until a newer read of the same day.
@MainActor
final class CalendarDays {

    // MARK: - Properties
    private var days: [CalDay: CalendarDayState] = [:]
    /// The days the page's own model holds now, whose word is the last.
    private var own: ClosedRange<CalDay>?

    // MARK: - Methods
    subscript(_ day: CalDay) -> CalendarDayState? { days[day] }

    func isLoaded(_ day: CalDay) -> Bool { days[day] != nil }

    /// Takes the days of the page's own model. Answers whether a day changed that had been read before, which is a
    /// change of the calendar and not only another window of it.
    func take(own states: [CalendarDayState]) -> (isChanged: Bool, isEdited: Bool) {
        guard let first = states.first.flatMap({ CalDay(key: $0.date) }) else { return (false, false) }
        own = first...(first + (states.count - 1))
        return store(states, from: first)
    }

    /// Takes the days another model read ahead, without those the page's own model holds.
    func take(ahead states: [CalendarDayState]) -> Bool {
        guard let first = states.first.flatMap({ CalDay(key: $0.date) }) else { return false }
        return store(states, from: first, besides: own).isChanged
    }

    private func store(
        _ states: [CalendarDayState], from first: CalDay, besides kept: ClosedRange<CalDay>? = nil
    ) -> (isChanged: Bool, isEdited: Bool) {
        var isChanged = false
        var isEdited = false
        for (offset, state) in states.enumerated() {
            let day = first + offset
            guard kept?.contains(day) != true else { continue }
            let known = days[day]
            guard known != state else { continue }
            days[day] = state
            isChanged = true
            isEdited = isEdited || known != nil
        }
        return (isChanged, isEdited)
    }
}

/// Reads the months around the one on screen, and in the year view all of its months, with a calendar model of its own
/// that nobody sees, one month after another, so that a scroll finds them filled.
@MainActor
final class CalendarScout {

    // MARK: - Dependencies
    private let make: @MainActor (String) -> any CalendarScreenModel
    private let found: @MainActor ([CalendarDayState]) -> Void

    // MARK: - Properties
    private var model: (any CalendarScreenModel)?
    private var watch: Task<Void, Never>?
    private var queue: [CalDay] = []
    private var month: CalDay?
    private var isReading = false

    // MARK: - Init
    init(
        make: @escaping @MainActor (String) -> any CalendarScreenModel,
        found: @escaping @MainActor ([CalendarDayState]) -> Void
    ) {
        self.make = make
        self.found = found
    }

    isolated deinit { watch?.cancel() }

    // MARK: - Methods
    /// Reads `months`, the first days of months, in this order and instead of the ones still waiting.
    func read(_ months: [CalDay]) {
        queue = months
        next()
    }

    private func next() {
        guard !isReading, !queue.isEmpty else { return }
        let wanted = queue.removeFirst()
        // The month the model is on is kept up to date by the model itself.
        guard wanted != month else {
            next()
            return
        }
        month = wanted
        isReading = true
        guard let model else {
            let made = make(wanted.key)
            model = made
            watch = Task { [weak self] in
                for await state in made.states() { self?.take(state) }
            }
            return
        }
        model.send(.navigation(.show(zoom: .month, day: wanted.key)))
    }

    private func take(_ state: CalendarState) {
        guard let month else { return }
        if case .failure = state.phase { return fail() }
        if state.problem { return fail() }
        guard case .content = state.phase, let first = state.days.first,
            CalDay(key: first.date) == month.loadedWindow.lowerBound
        else { return }
        found(state.days)
        isReading = false
        next()
    }

    /// Reading ahead is only a help: without an answer the days are read when they are on screen.
    private func fail() {
        queue = []
        month = nil
        isReading = false
        model?.send(.edit(.dismissProblem))
        watch?.cancel()
        model = nil
    }
}
