import Foundation

/// Moving around the calendar and loading it.
public enum CalendarNavigation: Equatable, Sendable {

    case retry
    /// Reloads the window, for example when the app comes back to the front.
    case refresh
    case show(zoom: CalendarZoom, day: String)
    /// One step of the shown zoom: a day, a month or a year, forward for a positive count.
    case page(steps: Int)
    case goToday
}

/// Taps, selection, dragging and finishing a task: what is done with an item in place. Positions are raw minutes
/// of the day.
public enum CalendarGesture: Equatable, Sendable {

    case tap(itemId: String)
    case tapBackground
    case select(itemId: String)
    /// The checkbox of a task: on its own row, or in the event `inEventId` it sits in.
    case toggleDone(itemId: String, inEventId: String?)
    /// The quick second tap on the checkbox of a task, on its own row or in the event `inEventId`: it will not be done.
    case skipTask(itemId: String, inEventId: String?)
    /// A task dragged out of the events it sits in and dropped on `day`; `rawStart` is where its top is, in minutes.
    case pullFromEvent(itemId: String, day: String, rawStart: Int, overAllDayRow: Bool)
    /// A task's row dragged from its events onto the event `eventId`: it sits in that one only.
    case moveToEvent(itemId: String, eventId: String)
    case dragMove(itemId: String, day: String, rawStart: Int, overAllDayRow: Bool, overEventId: String?)
    /// The item is dragged to `day` with a pointer: it starts at `rawStart`, or keeps its times without one, and lasts
    /// as long as it did, past midnight and over days too.
    case dragToDay(itemId: String, day: String, rawStart: Int?)
    /// An edge is dragged with a pointer to `rawMinutes` of `day`, past midnight too; without them by whole days.
    case dragEdge(itemId: String, edge: CalendarEdge, day: String, rawMinutes: Int?)
    case dragResize(itemId: String, edge: CalendarEdge, rawMinutes: Int)
    case endDrag(commit: Bool)
    /// The answer to `CalendarState.askingScope`: the move is written for `scope`.
    case applyScope(CalendarChangeScope)
    /// The question of `CalendarState.askingScope` was cancelled: the event goes back to where it was.
    case cancelScope
    /// The night of the evening `night` moved (no `edge`) or stretched at one end, by `deltaMinutes`.
    case sleepDrag(night: String, edge: CalendarEdge?, deltaMinutes: Int)
    case endSleepDrag(commit: Bool)
    case moveToDay(itemId: String, day: String)
}

/// The clipboard, copies and deletes.
public enum CalendarEdit: Equatable, Sendable {

    case cut(itemId: String)
    case copy(itemId: String)
    case duplicate(itemId: String)
    case paste(day: String, rawStart: Int, allDay: Bool)
    /// Pastes on `day` at `rawStart`, or at the times the item has without one; an event keeps its length past
    /// midnight too.
    case pasteAt(day: String, rawStart: Int?)
    /// Makes a copy as `pasteAt` would, and leaves the clipboard as it is.
    case copyTo(itemId: String, day: String, rawStart: Int?, allDay: Bool)
    /// Deletes the item at once, as the system Calendar does.
    case delete(itemId: String)
    /// Deletes an occurrence of a repeating event and every later one.
    case deleteFollowing(itemId: String)
    case dismissProblem
}

public enum CalendarAction: Equatable, Sendable {

    case navigation(CalendarNavigation)
    case gesture(CalendarGesture)
    case edit(CalendarEdit)
    case open(CalendarOpen)
}

public enum CalendarEffect: Equatable, Sendable {

    /// `spaceId` is the shared space the item belongs to, nil for the person's own.
    case openDetails(itemId: String, kind: CalendarItemKind, day: String, spaceId: String? = nil)
    case openCalendars
    case openInvitations
    /// A new item on `day`, starting at `startMinutes` of the day when it is given.
    case openNewItem(day: String, startMinutes: Int? = nil)
    case openSleep(night: String)
    case openAgenda(day: String)
}

public typealias CalendarScreenModel = ScreenModel<CalendarState, CalendarAction, CalendarEffect>

/// Calendar screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedCalendarScreenModel = ScriptedScreenModel<CalendarState, CalendarAction, CalendarEffect>
