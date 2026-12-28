import CoreKit
import Foundation

/// What the new item form holds while the person types: native view state that becomes a `NewItemDraft` when the
/// form is submitted. Times are minutes of the day. An event always ends; `endDay` is its last day, `day` itself
/// unless it lasts several days. A task has a day and maybe a time, no end.
struct NewItemForm: Equatable {

    // MARK: - Constants
    static let hour = 60
    /// The latest default start, so that a default end of an hour later stays on the same day.
    static let latestDefaultStart = 22 * hour
    /// The latest end a time picker shows.
    static let latestEnd = 23 * hour + 55

    // MARK: - Properties
    var kind: NewItemKind = .event
    var title = ""
    var day: String
    var timed = true
    var startMinutes: Int
    var endMinutes: Int
    var endDay: String
    var place = ""
    /// Empty for the default calendar.
    var calendarId = ""
    /// The space a task is put in; empty for the person's own tasks. An event goes where its calendar is.
    var spaceId = ""
    /// The project of the new item, empty for none; it decides the item's tenant.
    var projectId = ""
    /// Whom a new task of a shared project is for, `nil` leaving it to the maker.
    var assignees: [String]?
    var notes = ""
    var url = ""
    /// Minutes before the start an event alerts, `nil` for no alert.
    var alertMinutes: Int?
    /// Minutes of travel before an event, `nil` for none.
    var travelMinutes: Int?
    var repeatRule: NewItemRepeat = .never
    /// The last day a repeating event occurs on, `nil` for one that repeats without an end.
    var repeatEnd: String?
    var flagged = false

    // MARK: - Init
    /// A form for `day` that starts at `startMinutes`, or at the next full hour after `now` when it is not given, and
    /// lasts an hour.
    init(day: String, startMinutes: Int? = nil, now: Date = Date(), calendar: Calendar = .current) {
        self.day = day
        endDay = day
        let parts = calendar.dateComponents([.hour], from: now)
        let start = startMinutes ?? ((parts.hour ?? 0) + 1) * Self.hour
        self.startMinutes = min(max(start, 0), Self.latestDefaultStart)
        endMinutes = self.startMinutes + Self.hour
    }

    // MARK: - Methods
    /// A title, and for a timed event an end after its start.
    var canSubmit: Bool {
        !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !endsBeforeStart
    }

    /// Whether a timed event's end comes before or at its start, which the form shows struck through. The shared
    /// layer compares the times snapped to quarter hours and keeps the start inside the day, so this does too.
    var endsBeforeStart: Bool {
        guard kind == .event else { return false }
        if endDay != day { return endDay < day }
        return timed && Self.snapped(endMinutes) <= min(Self.snapped(startMinutes), CalendarGeometry.minutesPerDay - 1)
    }

    /// The values handed to the shared ViewModel. A task has no end, place, calendar, link, alert or travel time and
    /// an event no space; an event without a time has no end time either.
    var draft: NewItemDraft {
        let isEvent = kind == .event
        return NewItemDraft(
            kind: kind,
            title: title.trimmingCharacters(in: .whitespacesAndNewlines),
            day: day,
            timed: timed,
            startMinutes: startMinutes,
            hasEnd: isEvent && timed,
            endMinutes: endMinutes,
            place: isEvent ? place.trimmingCharacters(in: .whitespacesAndNewlines) : "",
            calendarId: isEvent ? calendarId : "",
            endDay: isEvent && endDay != day ? endDay : "",
            notes: notes.trimmingCharacters(in: .whitespacesAndNewlines),
            url: isEvent ? url.trimmingCharacters(in: .whitespacesAndNewlines) : "",
            alertMinutes: isEvent ? alertMinutes : nil,
            travelMinutes: isEvent ? travelMinutes : nil,
            repeatRule: repeatRule,
            flagged: !isEvent && flagged,
            repeatEnd: isEvent && repeatRule != .never ? repeatEnd ?? "" : "",
            spaceId: isEvent ? "" : spaceId,
            projectId: projectId,
            assignees: isEvent ? nil : assignees
        )
    }

    /// The chosen project when it is a shared one's, whose tenant the item is then made in.
    func sharedProject(in projects: [ProjectRef]) -> ProjectRef? {
        projects.first { $0.id == projectId && $0.spaceId != nil }
    }

    /// Puts the item in another project. A project of another tenant, and none, forgets the people picked, who are
    /// members of the tenant left. The chosen space and calendar are kept for when the project is taken away again.
    mutating func setProject(_ id: String, in projects: [ProjectRef]) {
        if Self.space(of: id, in: projects) != Self.space(of: projectId, in: projects) { assignees = nil }
        projectId = id
    }

    /// The space the form shows as chosen: none under a project of the person's own, whose task is their own.
    func shownSpaceId(in projects: [ProjectRef]) -> String {
        isOwn(projectId, in: projects) ? "" : spaceId
    }

    /// The calendar the form shows as chosen, empty for the default one, which also stands in for a space's calendar
    /// under a project of the person's own.
    func shownCalendarId(in projects: [ProjectRef], groups: [NewItemCalendarGroup]) -> String {
        isOwn(projectId, in: projects) && Self.isSpaceCalendar(calendarId, in: groups) ? "" : calendarId
    }

    /// Puts a task in a space, which takes the place of a project of the person's own.
    mutating func setSpace(_ id: String, in projects: [ProjectRef]) {
        spaceId = id
        if !id.isEmpty && isOwn(projectId, in: projects) { projectId = "" }
    }

    /// Puts an event on a calendar; a space's calendar takes the place of a project of the person's own.
    mutating func setCalendar(_ id: String, in projects: [ProjectRef], groups: [NewItemCalendarGroup]) {
        calendarId = id
        if Self.isSpaceCalendar(id, in: groups) && isOwn(projectId, in: projects) { projectId = "" }
    }

    private func isOwn(_ id: String, in projects: [ProjectRef]) -> Bool {
        projects.contains { $0.id == id && $0.spaceId == nil }
    }

    private static func isSpaceCalendar(_ id: String, in groups: [NewItemCalendarGroup]) -> Bool {
        groups.contains { group in group.space != nil && group.calendars.contains { $0.id == id } }
    }

    /// A chosen project that is gone leaves the item without one; what was typed stays.
    mutating func keep(_ projects: [ProjectRef], previous: [ProjectRef]) {
        guard !projectId.isEmpty, !projects.contains(where: { $0.id == projectId }) else { return }
        if Self.space(of: projectId, in: previous) != nil { assignees = nil }
        projectId = ""
    }

    private static func space(of id: String, in projects: [ProjectRef]) -> String? {
        projects.first { $0.id == id }?.spaceId
    }

    /// Moves the start and keeps the duration, so the end follows; the end stops at the last time of the day.
    mutating func moveStart(to minutes: Int) {
        let duration = max(endMinutes - startMinutes, Self.hour)
        startMinutes = minutes
        endMinutes = min(minutes + duration, Self.latestEnd)
    }

    /// Moves the first day and keeps the length, so the last day follows.
    mutating func moveDay(to newDay: String, calendar: Calendar = IsoDay.calendar) {
        let length = Self.days(from: day, to: endDay, calendar: calendar)
        day = newDay
        let first = Self.date(ofDay: newDay, calendar: calendar)
        let last = calendar.date(byAdding: .day, value: max(length, 0), to: first)
        endDay = last.map { Self.day(of: $0, calendar: calendar) } ?? newDay
        // A series cannot end before its first day.
        if let end = repeatEnd, end < newDay { repeatEnd = newDay }
    }

    /// A repeat the new kind cannot have, as an event cannot repeat every year, becomes no repeat.
    mutating func fitRepeatToKind() {
        if !NewItemRepeat.choices(for: kind).contains(repeatRule) { repeatRule = .never }
    }
}

// MARK: - Dates
extension NewItemForm {

    /// The midnight of `day` (`YYYY-MM-DD`, Gregorian) in the device's time zone for a date picker; today for a key
    /// that is no day.
    static func date(ofDay day: String, calendar: Calendar = IsoDay.calendar) -> Date {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3,
            let date = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
        else { return calendar.startOfDay(for: Date()) }
        return date
    }

    /// The `YYYY-MM-DD` key of the Gregorian day of `date` in the device's time zone.
    static func day(of date: Date, calendar: Calendar = IsoDay.calendar) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 1970, parts.month ?? 1, parts.day ?? 1)
    }

    /// A date whose local time is `minutes` after midnight, for a time picker. It sits on a January day, which no
    /// zone shifts for daylight saving, so every time of the day exists.
    static func time(minutes: Int, calendar: Calendar = .current) -> Date {
        let components = DateComponents(year: 2001, month: 1, day: 1, hour: minutes / hour, minute: minutes % hour)
        return calendar.date(from: components) ?? Date()
    }

    /// How many days `end` is after `start`.
    static func days(from start: String, to end: String, calendar: Calendar = IsoDay.calendar) -> Int {
        let first = date(ofDay: start, calendar: calendar)
        let last = date(ofDay: end, calendar: calendar)
        return calendar.dateComponents([.day], from: first, to: last).day ?? 0
    }

    /// `minutes` rounded to the nearest quarter hour and kept inside the day, as the shared layer snaps a time.
    static func snapped(_ minutes: Int) -> Int {
        let step = CalendarRowDragPreview.stepMinutes
        return min(max((minutes + step / 2) / step * step, 0), CalendarGeometry.minutesPerDay)
    }

    /// The minutes after local midnight of `date`.
    static func minutes(of date: Date, calendar: Calendar = .current) -> Int {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return (parts.hour ?? 0) * hour + (parts.minute ?? 0)
    }
}
