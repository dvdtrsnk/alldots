import AppKit
import Combine
import CoreKit
import MacKit
import SwiftUI

/// What the calendar page is showing and doing beyond the shared state: the view and the days in it, the selected item
/// and what stands beside it, and an event that is being drawn. The grids ask it for their days and hand it what the
/// pointer does; it passes that on to the shared calendar, which decides what it means.
@MainActor
final class CalendarBoard: ObservableObject {

    // MARK: - Types
    typealias Mode = MacCalendarPlace.Mode

    struct Selection: Equatable {

        /// The key stays the same when a write gives the item another id.
        let key: String
        let id: String
        let day: CalDay

        /// A search and a new series name a repeating event by its series, whose occurrence is on the day.
        func matches(_ item: CalendarItem) -> Bool {
            item.key == key || item.id == id || item.key.hasPrefix(id + "@")
        }
    }

    // MARK: - Dependencies
    let store: ScreenStore<CalendarState, CalendarAction, CalendarEffect>
    let defaults: UserDefaults
    /// Keeps what is being edited here until it is written.
    let desk: CalendarDesk
    /// Opens another page; nil as the disposition is what the page's kind asks for.
    var open: @MainActor (MacDestination, MacDisposition?) -> Void = { _, _ in }
    /// Opens Semp with the item attached.
    var askSemp: @MainActor (SempTarget) -> Void = { _ in }

    // MARK: - Published Properties
    @Published private(set) var state: CalendarState
    @Published private(set) var mode: Mode
    /// The day the calendar is on: in the week and the month one of the days in view.
    @Published private(set) var day: CalDay
    /// Raised by every change of the days, which the grids then ask for again.
    @Published private(set) var version = 0
    @Published var selection: Selection?
    @Published var isOpen = false
    @Published var draft: CalendarDraft?
    @Published var isDraftOpen = false
    /// The day of the month whose items are all listed in a popover.
    @Published var listedDay: CalDay?
    /// Where the selected item, the draft or the listed day lies in the grid; nil while it is out of sight.
    @Published var anchor: CGRect?
    @Published var hourHeight: CGFloat
    /// Whether the all-day row over the hours was given more room for its items.
    @Published var isAllDayRowExpanded = false
    /// The repeating event whose removal waits to be told which occurrences it is for.
    @Published var deleting: CalendarItem?

    // MARK: - Properties
    let days = CalendarDays()
    private(set) lazy var today = CalDay(key: state.today) ?? CalDay(0)
    private var following: AnyCancellable?
    weak var timeline: CalendarTimelineView?
    weak var month: CalendarMonthView?
    /// The last empty place that was clicked, where a paste goes.
    var pastePlace: (day: CalDay, minutes: Int?)?
    /// The colour of the calendar a new event goes to.
    var defaultColor = ""
    /// The selected item is to be scrolled into view once its day is there.
    var wantsReveal = false
    /// The form of the drawn event.
    @Published var newItem: CalendarNewItem?
    /// Forms that were left and wait for the server.
    @Published var sentItems: [CalendarNewItem] = []
    /// The selection of an item just made, which its day does not hold yet.
    var awaited: Selection?
    /// The selected item as it was last seen, with the ids of what was on its day then.
    private var lastSelected: (item: CalendarItem, ids: Set<String>)?
    /// An item that is to be shown on its day once the day is read.
    var wanted: CalendarWanted?
    /// The editor whose move the page asks about.
    @Published private(set) var asking: CalendarEditor?
    var lastToggle: (id: String, time: Date)?
    var scout: CalendarScout?
    private var refreshAhead: Task<Void, Never>?
    /// A move of the days while something is dragged, told to the shared calendar once it is let go.
    private var isBehind = false
    /// A drag was given up. The shared calendar does not hear of changes elsewhere while something is dragged; a drag
    /// that is written reads the days again, and one that is not leaves that to the page.
    private var wasDropped = false

    // MARK: - Init
    init(
        place: MacCalendarPlace,
        model: any CalendarScreenModel,
        defaults: UserDefaults = .standard,
        desk: CalendarDesk = .shared,
        makeAhead: (@MainActor (String) -> any CalendarScreenModel)? = nil
    ) {
        store = ScreenStore(model)
        let state = model.state
        self.state = state
        self.defaults = defaults
        self.desk = desk
        mode = place.mode ?? defaults.string(forKey: Keys.mode).flatMap(Mode.init(rawValue:)) ?? .week
        day = place.day.flatMap(CalDay.init(key:)) ?? CalDay(key: state.selectedDay) ?? CalDay(0)
        let height = defaults.double(forKey: Keys.hourHeight)
        hourHeight = height > 0 ? height : TimelineMetrics.standardHourHeight
        if let makeAhead {
            scout = CalendarScout(make: makeAhead) { [weak self] in self?.takeAhead($0) }
        }
        if let id = place.selectedItemId, place.day != nil { wanted = CalendarWanted(kind: nil, id: id, day: day) }
        following = store.$state.sink { [weak self] in self?.take($0) }
        desk.follow(self)
    }

    enum Keys {

        static let mode = "calendar.mac.mode"
        static let hourHeight = "calendar.mac.hourHeight"
        static let showsPanel = "calendar.mac.panel"
    }
}

// MARK: - State
extension CalendarBoard {

    /// Sends `action`; a change goes on when the page closes before it is written.
    func send(_ action: CalendarAction) {
        let drops: [CalendarAction] = [
            .gesture(.endDrag(commit: false)), .gesture(.cancelScope), .gesture(.endSleepDrag(commit: false))
        ]
        if drops.contains(action) { wasDropped = true }
        store.send(action, keepingWhile: \.busy)
    }

    func take(_ new: CalendarState) {
        let old = state
        if new != old { state = new }
        if let day = CalDay(key: new.today), day != today {
            let wasToday = self.day == today
            today = day
            // Midnight passed while the calendar was open on today: it goes on to the new one.
            if wasToday, old.timezone.isEmpty == false { goToday(animated: false) }
        }
        let (isChanged, isEdited) = days.take(own: new.days)
        if isChanged || new.nowMinutes != old.nowMinutes || new.today != old.today { version += 1 }
        if isChanged { followSelection() }
        if case .content = new.phase {
            if case .content = old.phase { if isEdited { readAheadAgain() } } else { readAhead() }
        }
        showWanted()
        if isBehind, new.isAtRest { tellDay() }
        if wasDropped, new.isAtRest {
            wasDropped = false
            send(.navigation(.refresh))
        }
    }

    private func takeAhead(_ states: [CalendarDayState]) {
        if days.take(ahead: states) { version += 1 }
    }

    /// The months beside the one in view; for the year all of its months, from the present one on.
    private func readAhead() {
        guard let scout else { return }
        let month = day.firstOfMonth
        guard mode == .year else {
            scout.read([month.adding(months: 1), month.adding(months: -1)])
            return
        }
        let first = CalDay(year: day.parts.year, month: 1, day: 1)
        let months = (0..<12).map { first.adding(months: $0) }
        scout.read(months.sorted { abs($0 - month) < abs($1 - month) }.filter { $0 != month })
    }

    /// After a change of the calendar the months read ahead may be out of date; they are read again once it calms down.
    private func readAheadAgain() {
        refreshAhead?.cancel()
        refreshAhead = Task { [weak self] in
            guard (try? await Task.sleep(for: .seconds(1.5))) != nil else { return }
            self?.readAhead()
        }
    }

    /// The selected item goes on being selected while a write moves it or gives it another id.
    private func followSelection() {
        guard let selection else { return }
        let around = [selection.day] + (-40...40).map { selection.day + $0 }
        for day in around {
            guard let item = days[day]?.items.first(where: selection.matches) else { continue }
            awaited = nil
            lastSelected = (item, Set(days[day]?.items.map(\.id) ?? []))
            let first = item.allDay ? max(item.firstDay ?? day, min(day, item.lastDay ?? day)) : item.firstDay ?? day
            let moved = Selection(key: item.key, id: item.id, day: day == selection.day ? day : first)
            if moved != selection { self.selection = moved }
            if isOpen, moved.day != selection.day { reveal(moved.day) }
            return
        }
        if let new = successor(on: selection.day) {
            self.selection = Selection(key: new.key, id: new.id, day: selection.day)
            lastSelected = (new, Set(days[selection.day]?.items.map(\.id) ?? []))
            return
        }
        // Gone from a day that is known: deleted, or on a calendar that is hidden now.
        if days.isLoaded(selection.day), state.drag == nil, selection != awaited {
            self.selection = nil
            isOpen = false
        }
    }

    /// The window of the page while its grid is on screen.
    var window: NSWindow? { timeline?.window ?? month?.window }

    /// An item just made has an id of the device until the server gives it its own: the same item under an id that was
    /// not on its day before.
    private func successor(on day: CalDay) -> CalendarItem? {
        guard let (item, known) = lastSelected, let selection, selection.key == item.key else { return nil }
        return days[day]?.items.first {
            !known.contains($0.id) && $0.kind == item.kind && $0.title == item.title && $0.date == item.date
                && $0.startMinutes == item.startMinutes && $0.timeTo == item.timeTo
        }
    }

    var selectedItem: CalendarItem? {
        guard let selection else { return nil }
        return days[selection.day]?.items.first(where: selection.matches)
    }
}

// MARK: - Moving around
extension CalendarBoard {

    func show(_ mode: Mode, day: CalDay? = nil) {
        let target = day ?? self.day
        closeAll()
        if mode != self.mode {
            self.mode = mode
            isAllDayRowExpanded = false
            defaults.set(mode.rawValue, forKey: Keys.mode)
        }
        self.day = target
        leaveOtherDays()
        tellDay()
        readAhead()
        reopenRefused()
    }

    /// One step of the view: a day, a week, a month or a year.
    func page(_ steps: Int) {
        closeAll()
        switch mode {
        case .day, .week:
            guard let timeline else { return }
            timeline.go(to: timeline.target + steps * timeline.span, animated: true)
        case .month: month?.go(toMonth: day.firstOfMonth.adding(months: steps), animated: true)
        case .year: move(to: day.adding(months: steps * 12))
        }
        reopenRefused()
    }

    func goToday(animated: Bool = true) { reveal(today, animated: animated, atPresent: true) }

    /// Brings `day` into view in the present mode.
    func reveal(_ day: CalDay, animated: Bool = true, atPresent: Bool = false) {
        self.day = day
        leaveOtherDays()
        switch mode {
        case .day, .week:
            timeline?.go(to: mode == .day ? day : day.monday, animated: animated)
            if atPresent { timeline?.placeHours() }
        case .month: month?.go(toWeekOf: day, animated: animated)
        case .year: break
        }
        tellDay()
        if mode == .year { readAhead() }
    }

    func move(to day: CalDay) {
        guard day != self.day else { return }
        let hasNewMonth = !day.isSameMonth(as: self.day)
        self.day = day
        leaveOtherDays()
        tellDay()
        if hasNewMonth || mode == .year { readAhead() }
    }

    /// Beside a single day stand the details of what is on it: an item of another day is let go of, and one that goes
    /// on over this day stays selected on it.
    private func leaveOtherDays() {
        guard mode == .day, let selection, selection.day != day else { return }
        if let item = selectedItem, days[day]?.items.contains(where: { $0.key == item.key }) == true {
            self.selection = Selection(key: selection.key, id: selection.id, day: day)
        } else {
            self.selection = nil
            isOpen = false
        }
    }

    /// Tells the shared calendar the day, so that it holds the days around it. While something is dragged it keeps the
    /// ones it has, because the dragged item is among them.
    private func tellDay() {
        guard [state, store.currentState].allSatisfy(\.isAtRest) else {
            isBehind = true
            return
        }
        isBehind = false
        let zoom: CalendarZoom = switch mode {
        case .day, .week: .day
        case .month: .month
        case .year: .year
        }
        send(.navigation(.show(zoom: zoom, day: day.key)))
    }

    /// Closes what stands beside the grid; a new item with a title is created, as with a click beside its form.
    func closeAll() {
        isOpen = false
        handOver()
        if draft != nil { draft = nil }
        listedDay = nil
    }

    /// The list of a day closed.
    func endList() {
        listedDay = nil
        reopenRefused()
    }
}

// MARK: - Moves
extension CalendarBoard {

    func findAsking() { asking = desk.asking(in: self) }
}

// MARK: - An item from elsewhere
extension CalendarBoard {

    /// Goes to the day of an item that a search or a list names, and opens it there.
    func show(_ item: CalendarWanted) {
        if mode == .year { show(.week, day: item.day) } else { reveal(item.day) }
        wanted = item
        showWanted()
    }

    private func showWanted() {
        guard let wanted, days.isLoaded(wanted.day) else { return }
        self.wanted = nil
        let selection = Selection(key: wanted.id, id: wanted.id, day: wanted.day)
        guard let item = days[wanted.day]?.items.first(where: selection.matches) else {
            // On a calendar that is hidden it has no place in the grid.
            if let kind = wanted.kind { open(.item(kind: kind, id: wanted.id, spaceId: wanted.spaceId), .peek) }
            return
        }
        self.selection = Selection(key: item.key, id: item.id, day: wanted.day)
        wantsReveal = true
        isOpen = true
    }
}

// MARK: - Rest
private extension CalendarState {

    /// Nothing is dragged, asked or written, so the days can be turned without losing any of it.
    var isAtRest: Bool { drag == nil && sleepDrag == nil && askingScope == nil && !busy }
}

/// An item to show, by its id and its day.
struct CalendarWanted {

    /// nil when who asked did not say; an item without a place in the grid cannot be opened then.
    let kind: ItemKind?
    let id: String
    let day: CalDay
    var spaceId: String?
}
