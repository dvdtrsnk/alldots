import CoreKit

/// Accessibility identifiers of the area's elements, `calendar.<element>`.
enum MacCalendarIdentifiers {

    // MARK: - Page
    static let page = "calendar.page"
    static let title = "calendar.title"
    static let modes = "calendar.modes"
    static let previous = "calendar.previous"
    static let next = "calendar.next"
    static let today = "calendar.today"
    static let new = "calendar.new"
    static let search = "calendar.search"
    static let searchClose = "calendar.search.close"
    static let searchPanel = "calendar.search.results"
    static let panelToggle = "calendar.panel.toggle"
    static let invitationsButton = "calendar.invitations.open"
    static let clipboard = "calendar.clipboard"

    // MARK: - Grids
    static let grid = "calendar.grid"
    static let hook = "calendar.popover"
    static let year = "calendar.year"
    static let miniMonth = "calendar.miniMonth"
    static let side = "calendar.side"
    static let fact = "calendar.fact"
    static let listDay = "calendar.list.day"
    static let allDayArrow = "calendar.allDay.arrow"

    static func night(_ night: String) -> String { "calendar.night.\(night)" }

    static func item(_ id: String) -> String { "calendar.item.\(id)" }
    static func day(_ key: String) -> String { "calendar.day.\(key)" }
    static func header(_ key: String) -> String { "calendar.header.\(key)" }
    static func gridDay(_ key: String) -> String { "calendar.miniDay.\(key)" }
    static func yearMonth(_ month: Int) -> String { "calendar.year.month.\(month)" }
    static func listItem(_ id: String) -> String { "calendar.list.item.\(id)" }
    static func result(_ id: String) -> String { "calendar.result.\(id)" }

    // MARK: - Calendars
    static let panel = "calendar.panel"
    static let addCalendar = "calendar.panel.add"
    static let calendarDetail = "calendar.settings"
    static let calendarName = "calendar.settings.name"
    static let calendarNotify = "calendar.settings.notify"
    static let calendarDelete = "calendar.settings.delete"

    static func calendar(_ id: String) -> String { "calendar.panel.toggle.\(id)" }
    static func calendarSettings(_ id: String) -> String { "calendar.panel.settings.\(id)" }

    // MARK: - Details
    static let editor = "calendar.editor"
    static let editorTitle = "calendar.editor.title"
    static let editorPlace = "calendar.editor.place"
    static let editorNotes = "calendar.editor.notes"
    static let editorUrl = "calendar.editor.url"
    static let editorDone = "calendar.editor.done"
    static let editorCalendar = "calendar.editor.calendar"
    static let editorAllDay = "calendar.editor.allDay"
    static let editorStart = "calendar.editor.start"
    static let editorEnd = "calendar.editor.end"
    static let editorRepeat = "calendar.editor.repeat"
    static let editorRepeatEnd = "calendar.editor.repeatEnd"
    static let editorAlert = "calendar.editor.alert"
    static let editorTravel = "calendar.editor.travel"
    static let editorFlag = "calendar.editor.flag"
    static let editorProject = "calendar.editor.project"
    static let editorDetails = "calendar.editor.details"
    static let editorMeeting = "calendar.editor.meeting"
    static let editorLock = "calendar.editor.lock"
    static let editorDelete = "calendar.editor.delete"
    static let projectSearch = "calendar.editor.project.search"
    static let attendance = "calendar.editor.invited"
    static let invite = "calendar.editor.invite"
    static let inviteeSearch = "calendar.invitees.search"
    static let inviteeConfirm = "calendar.invitees.confirm"

    static func answer(_ reply: AttendanceReply) -> String {
        switch reply {
        case .accept: "calendar.editor.answer.accept"
        case .tentative: "calendar.editor.answer.tentative"
        case .decline: "calendar.editor.answer.decline"
        }
    }

    // MARK: - New item
    static let newItem = "calendar.newItem"
    static let newItemKind = "calendar.newItem.kind"
    static let newItemTitle = "calendar.newItem.title"
    static let newItemPlace = "calendar.newItem.place"
    static let newItemCalendar = "calendar.newItem.calendar"
    static let newItemAllDay = "calendar.newItem.allDay"
    static let newItemRepeat = "calendar.newItem.repeat"
    static let newItemNotes = "calendar.newItem.notes"
    static let newItemUrl = "calendar.newItem.url"
    static let newItemFailure = "calendar.newItem.failure"
    static let newItemAdd = "calendar.newItem.add"
    static let newItemCancel = "calendar.newItem.cancel"
    static let newItemProject = "newItem.project"
    static let newItemProjectNone = "newItem.project.none"
    static let newItemProjectRowPrefix = "newItem.project."
    static let newItemAssignees = "calendar.newItem.assignees"
    static let unavailableProjects = "calendar.unavailableProjects"

    // MARK: - Invitations
    static let invitations = "calendar.invitations"
    static let invitationTabs = "calendar.invitations.tabs"

    static func invitation(_ id: String) -> String { "calendar.invitation.\(id)" }
    static func invitationAnswer(_ answer: String) -> String { "calendar.invitations.\(answer)" }
}
