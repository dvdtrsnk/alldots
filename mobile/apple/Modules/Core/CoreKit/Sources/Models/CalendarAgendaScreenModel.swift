import Foundation

public enum CalendarAgendaKind: Equatable, Sendable {

    case event
    case task
}

/// One stored event or task of the agenda; `timeFrom` and `timeTo` are `HH:mm`, both nil for an all-day entry. `missed`
/// is an occurrence of a repeating task that was not done on its day. An entry of a shared space has its `spaceId`;
/// `key` tells it from an entry of another space or of the person that has the same `id`.
public struct CalendarAgendaEntry: Equatable, Sendable, Identifiable {

    public let id: String
    public let kind: CalendarAgendaKind
    public let title: String
    public let timeFrom: String?
    public let timeTo: String?
    public let allDay: Bool
    public let done: Bool
    public let place: String?
    public let missed: Bool
    public let spaceId: String?
    public let key: String

    public init(
        id: String,
        kind: CalendarAgendaKind,
        title: String,
        timeFrom: String? = nil,
        timeTo: String? = nil,
        allDay: Bool = false,
        done: Bool = false,
        place: String? = nil,
        missed: Bool = false,
        spaceId: String? = nil,
        key: String? = nil
    ) {
        self.id = id
        self.kind = kind
        self.title = title
        self.timeFrom = timeFrom
        self.timeTo = timeTo
        self.allDay = allDay
        self.done = done
        self.place = place
        self.missed = missed
        self.spaceId = spaceId
        self.key = key ?? id
    }
}

/// The entries of one day, `YYYY-MM-DD`.
public struct CalendarAgendaDay: Equatable, Sendable, Identifiable {

    public let day: String
    public let entries: [CalendarAgendaEntry]

    public var id: String { day }

    public init(day: String, entries: [CalendarAgendaEntry]) {
        self.day = day
        self.entries = entries
    }
}

public enum CalendarAgendaPhase: Equatable, Sendable {

    case loading
    case content
    /// `failure` is nil for an unexpected failure.
    case failure(FailureKind?)
}

/// Where a search of the whole calendar is: none typed, under way, answered with or without matches, or failed
/// (`failure` nil for an unexpected failure).
public enum CalendarAgendaSearchPhase: Equatable, Sendable {

    case idle
    case searching
    case results
    case empty
    case failure(FailureKind?)
}

/// The calendar as a list, by day; `hasMore` while a further page exists, `moreFailure` why the last one was not read.
/// `matches` are the events and tasks of the whole calendar that the search text matches, by day in date order.
public struct CalendarAgendaState: Equatable, Sendable {

    public var phase: CalendarAgendaPhase
    public var days: [CalendarAgendaDay]
    public var hasMore: Bool
    public var loadingMore: Bool
    public var moreFailure: Failed?
    public var searchPhase: CalendarAgendaSearchPhase
    public var matches: [CalendarAgendaDay]
    /// The names of the shared spaces whose entries are left out because they could not be read.
    public var unavailableSpaces: [String]

    public init(
        phase: CalendarAgendaPhase = .loading,
        days: [CalendarAgendaDay] = [],
        hasMore: Bool = false,
        loadingMore: Bool = false,
        moreFailure: Failed? = nil,
        searchPhase: CalendarAgendaSearchPhase = .idle,
        matches: [CalendarAgendaDay] = [],
        unavailableSpaces: [String] = []
    ) {
        self.phase = phase
        self.days = days
        self.hasMore = hasMore
        self.loadingMore = loadingMore
        self.moreFailure = moreFailure
        self.searchPhase = searchPhase
        self.matches = matches
        self.unavailableSpaces = unavailableSpaces
    }
}

public enum CalendarAgendaAction: Equatable, Sendable {

    case retry
    case loadMore
    /// Searches the whole calendar; a blank text ends the search.
    case search(String)
    /// Opens the entry with this `CalendarAgendaEntry.key`.
    case open(key: String)
}

public enum CalendarAgendaEffect: Equatable, Sendable {

    case openDetails(kind: CalendarAgendaKind, id: String, spaceId: String? = nil)
}

public typealias CalendarAgendaScreenModel =
    ScreenModel<CalendarAgendaState, CalendarAgendaAction, CalendarAgendaEffect>

/// An agenda that never starts the Kotlin runtime, for previews and feature tests.
public typealias ScriptedCalendarAgendaScreenModel =
    ScriptedScreenModel<CalendarAgendaState, CalendarAgendaAction, CalendarAgendaEffect>
