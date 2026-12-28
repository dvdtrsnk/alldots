import Foundation

/// How much of the calendar is shown: a year of months, a month of days or one day hour by hour.
public enum CalendarZoom: Equatable, Sendable {

    case year
    case month
    case day
}

public enum CalendarPhase: Equatable, Sendable {

    case loading
    case content
    /// `nil` for an unexpected failure, which has no typed reason.
    case failure(FailureKind?)
}

/// What an item of the calendar is. Birthdays, holidays, sleep nights and traces are not stored by the person.
public enum CalendarItemKind: Equatable, Sendable {

    case event
    case task
    case birthday
    case holiday
    case sleep
    case trace
}

/// What happened to a task in relation to the event it sits in.
public enum CalendarTaskInEvent: Equatable, Sendable {

    case open
    case missed
    case done
    case doneElsewhere
    case moved
}

/// How the chain of a carried-over task ended on the day of a trace.
public enum CalendarTraceOutcome: Equatable, Sendable {

    case carried
    case done
    case wontDoOn
    case movedToEvent
    case missed
}

/// The edge of a timed item a handle drags.
public enum CalendarEdge: Equatable, Sendable {

    case start
    case end
}

/// Which occurrences of a repeating event a change is for: the one changed, or it and every later one.
public enum CalendarChangeScope: Equatable, Sendable {

    case thisEvent
    case futureEvents
}

public enum CalendarClipboardMode: Equatable, Sendable {

    case cut
    case copied
}

/// A task that sits in an event; `note` is the day (`YYYY-MM-DD`) or the event name a state refers to.
public struct CalendarEventTask: Equatable, Sendable, Identifiable {

    public let id: String
    public let title: String
    public let state: CalendarTaskInEvent
    public let note: String?
    /// The person decided not to do the task: a cross where a done task has a check.
    public let skipped: Bool

    public init(id: String, title: String, state: CalendarTaskInEvent, note: String?, skipped: Bool = false) {
        self.id = id
        self.title = title
        self.state = state
        self.note = note
        self.skipped = skipped
    }
}

/// One item of one day. A timed item has `startMinutes` and `endMinutes` (minutes of the day, `endMinutes` a short
/// block after the start when `hasEnd` is false); `column` of `columns` places it next to the ones it overlaps, and
/// `depth` steps it in from the left of its column when it starts well after one it overlaps and is drawn over it.
/// `timeFrom` and `timeTo` are its own start and end as minutes of the day, whichever day it is drawn on (`timeTo` the
/// end the server decides for an event without a stored one); both are `nil` for an item without a time.
public struct CalendarItem: Equatable, Sendable {

    public let id: String
    /// Tells the item drawn before a write from the same item read after it, when the write gave it another `id`.
    public let key: String
    public let kind: CalendarItemKind
    public let title: String
    /// The colour of its calendar, `#RRGGBB`.
    public let color: String
    public let date: String
    public let endDate: String?
    public let allDay: Bool
    public let startMinutes: Int?
    public let endMinutes: Int?
    public let hasEnd: Bool
    public let done: Bool
    public let missed: Bool
    /// The person decided not to do the task: a cross where a done task has a check.
    public let skipped: Bool
    public let place: String?
    public let tentative: Bool
    public let editable: Bool
    public let column: Int
    public let columns: Int
    public let depth: Int
    public let tasks: [CalendarEventTask]
    public let hostEventTitle: String?
    public let carriedFrom: String?
    public let trace: CalendarTraceOutcome?
    public let traceNote: String?
    public let timeFrom: Int?
    public let timeTo: Int?
    /// One occurrence of a repeating event: a change or a removal asks whether it is for the later ones too.
    public let repeating: Bool
    /// The shared space the item belongs to, nil for the person's own.
    public let spaceId: String?
    /// Why the event's calendar keeps the person from moving or removing it, which its menu says.
    public let calendarLock: EventLock?
    /// A role in the item's shared project lets the person only read it, so it takes no click.
    public let onlyReads: Bool
    /// The person can copy it: they can change it, or only its calendar keeps them from moving it.
    public let copyable: Bool

    public init(
        id: String,
        key: String? = nil,
        kind: CalendarItemKind,
        title: String,
        color: String,
        date: String,
        endDate: String? = nil,
        allDay: Bool,
        startMinutes: Int? = nil,
        endMinutes: Int? = nil,
        hasEnd: Bool = false,
        done: Bool = false,
        missed: Bool = false,
        skipped: Bool = false,
        place: String? = nil,
        tentative: Bool = false,
        editable: Bool = true,
        column: Int = 0,
        columns: Int = 1,
        depth: Int = 0,
        tasks: [CalendarEventTask] = [],
        hostEventTitle: String? = nil,
        carriedFrom: String? = nil,
        trace: CalendarTraceOutcome? = nil,
        traceNote: String? = nil,
        timeFrom: Int? = nil,
        timeTo: Int? = nil,
        repeating: Bool = false,
        spaceId: String? = nil,
        calendarLock: EventLock? = nil,
        onlyReads: Bool = false,
        copyable: Bool? = nil
    ) {
        self.id = id
        self.key = key ?? id
        self.kind = kind
        self.title = title
        self.color = color
        self.date = date
        self.endDate = endDate
        self.allDay = allDay
        self.startMinutes = startMinutes
        self.endMinutes = endMinutes
        self.hasEnd = hasEnd
        self.done = done
        self.missed = missed
        self.skipped = skipped
        self.place = place
        self.tentative = tentative
        self.editable = editable
        self.column = column
        self.columns = columns
        self.depth = depth
        self.tasks = tasks
        self.hostEventTitle = hostEventTitle
        self.carriedFrom = carriedFrom
        self.trace = trace
        self.traceNote = traceNote
        self.timeFrom = timeFrom
        self.timeTo = timeTo
        self.repeating = repeating
        self.spaceId = spaceId
        self.calendarLock = calendarLock
        self.onlyReads = onlyReads
        self.copyable = copyable ?? editable
    }
}

/// A day of the window: its items, and the sleep that starts on it (evening) and ends on it (morning).
public struct CalendarDayState: Equatable, Sendable, Identifiable {

    public let date: String
    public let items: [CalendarItem]
    public let sleepEvening: CalendarSleep?
    public let sleepMorning: CalendarSleep?

    public var id: String { date }

    public init(
        date: String,
        items: [CalendarItem] = [],
        sleepEvening: CalendarSleep? = nil,
        sleepMorning: CalendarSleep? = nil
    ) {
        self.date = date
        self.items = items
        self.sleepEvening = sleepEvening
        self.sleepMorning = sleepMorning
    }
}

/// A month of the year view: `leading` empty cells (the week starts on Monday), then `length` days.
public struct CalendarMonthState: Equatable, Sendable, Identifiable {

    public let year: Int
    public let month: Int
    public let leading: Int
    public let length: Int

    public var id: Int { year * 100 + month }

    public init(year: Int, month: Int, leading: Int, length: Int) {
        self.year = year
        self.month = month
        self.leading = leading
        self.length = length
    }
}

/// The item being dragged and where it would land; `intoEventId` is set when a task is over an event.
public struct CalendarDrag: Equatable, Sendable {

    public let itemId: String
    public let date: String
    /// The last day of an item that ends on a later day than `date`.
    public let endDate: String?
    public let allDay: Bool
    public let startMinutes: Int?
    public let endMinutes: Int?
    public let intoEventId: String?
    /// True from the drop until the answer of the server is shown.
    public let committing: Bool

    public init(
        itemId: String,
        date: String,
        allDay: Bool,
        startMinutes: Int?,
        endMinutes: Int?,
        intoEventId: String?,
        committing: Bool,
        endDate: String? = nil
    ) {
        self.itemId = itemId
        self.date = date
        self.endDate = endDate
        self.allDay = allDay
        self.startMinutes = startMinutes
        self.endMinutes = endMinutes
        self.intoEventId = intoEventId
        self.committing = committing
    }
}

public struct CalendarClipboard: Equatable, Sendable {

    public let mode: CalendarClipboardMode
    public let title: String

    public init(mode: CalendarClipboardMode, title: String) {
        self.mode = mode
        self.title = title
    }
}

/// The calendar. `days` are the days of the loaded window (the six weeks of the selected month and a week on each
/// side), `monthGrid` the 42 days of the month view in order, `months` the twelve months of the selected year.
/// `nowMinutes` is the time of day on `today`, in `timezone`, the IANA zone of the server every time of the state is
/// in (empty until the server first answers). `problem` is true after a write that failed, with `problemFailure`.
/// `unavailableSpaces` are the names of the shared spaces whose entries are left out because they could not be read.
public struct CalendarState: Equatable, Sendable {

    public var phase: CalendarPhase
    public var zoom: CalendarZoom
    public var selectedDay: String
    public var today: String
    public var nowMinutes: Int
    public var timezone: String
    public var days: [CalendarDayState]
    public var monthGrid: [String]
    public var months: [CalendarMonthState]
    public var pendingInvitations: Int
    public var selectedItemId: String?
    public var drag: CalendarDrag?
    public var sleepDrag: CalendarSleepDrag?
    public var clipboard: CalendarClipboard?
    public var busy: Bool
    public var problem: Bool
    public var problemFailure: FailureKind?
    /// The repeating event whose dropped move waits for the person to say which occurrences it is for; the event is
    /// shown where it was dropped meanwhile.
    public var askingScope: String?
    public var unavailableSpaces: [String]

    public init(
        phase: CalendarPhase,
        zoom: CalendarZoom = .day,
        selectedDay: String,
        today: String,
        nowMinutes: Int = 0,
        timezone: String = "",
        days: [CalendarDayState] = [],
        monthGrid: [String] = [],
        months: [CalendarMonthState] = [],
        pendingInvitations: Int = 0,
        selectedItemId: String? = nil,
        drag: CalendarDrag? = nil,
        sleepDrag: CalendarSleepDrag? = nil,
        clipboard: CalendarClipboard? = nil,
        busy: Bool = false,
        problem: Bool = false,
        problemFailure: FailureKind? = nil,
        askingScope: String? = nil,
        unavailableSpaces: [String] = []
    ) {
        self.phase = phase
        self.zoom = zoom
        self.selectedDay = selectedDay
        self.today = today
        self.nowMinutes = nowMinutes
        self.timezone = timezone
        self.days = days
        self.monthGrid = monthGrid
        self.months = months
        self.pendingInvitations = pendingInvitations
        self.selectedItemId = selectedItemId
        self.drag = drag
        self.sleepDrag = sleepDrag
        self.clipboard = clipboard
        self.busy = busy
        self.problem = problem
        self.problemFailure = problemFailure
        self.askingScope = askingScope
        self.unavailableSpaces = unavailableSpaces
    }
}
