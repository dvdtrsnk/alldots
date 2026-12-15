/// Accessibility identifiers of the Tasks feature's elements. Apple-only until Android has these screens.
enum TasksIdentifiers {

    static let screen = "tasks.screen"
    static let historyButton = "tasks.details.history"
    static let historySheet = "tasks.history.sheet"
    static let historyClose = "tasks.history.close"
    static let tabPrefix = "tasks.tab."
    static let rowPrefix = "tasks.row."
    static let checkPrefix = "tasks.check."
    static let detailsPrefix = "tasks.details."
    static let hideDone = "tasks.hideDone"
    static let filter = "tasks.filter"
    static let clearFilters = "tasks.clearFilters"
    static let add = "tasks.add"
    static let newTitle = "tasks.newTitle"
    static let filterSheet = "tasks.filterSheet"
    /// The switch of the filter sheet that leaves out the subprojects of the chosen project.
    static let filterOnlyThis = "tasks.filter.onlyThis"
    /// Followed by the task's id: the chip with the name of the subproject a task comes from.
    static let subprojectChipPrefix = "tasks.subproject."

    static let detailsScreen = "taskDetails.screen"
    static let detailsTitle = "taskDetails.title"
    static let detailsDone = "taskDetails.done"
    static let detailsMissed = "taskDetails.missed"
    static let detailsClose = "taskDetails.close"
    static let detailsDelete = "taskDetails.delete"
    static let detailsDate = "taskDetails.date"
    static let detailsProject = "taskDetails.project"
    /// The row that puts the item in no project.
    static let detailsProjectNone = "taskDetails.project.none"
    /// Followed by the project's id, e.g. `taskDetails.project.row.p1`.
    static let detailsProjectRowPrefix = "taskDetails.project.row."
    static let detailsProjectPicker = "taskDetails.project.picker"
    static let detailsPeople = "taskDetails.people"
    static let detailsRepeat = "taskDetails.repeat"
    static let detailsRepeatEnd = "taskDetails.repeatEnd"
    static let detailsSkipOccurrence = "taskDetails.skipOccurrence"
    static let detailsReminder = "taskDetails.reminder"

    static let repeatCustom = "taskDetails.repeat.custom"
    /// Followed by the preset's case name.
    static let repeatPresetPrefix = "taskDetails.repeat.preset."
    static let repeatBasis = "taskDetails.repeat.basis"
    static let repeatFrequency = "taskDetails.repeat.frequency"
    static let repeatInterval = "taskDetails.repeat.interval"
    static let repeatSkipWeekends = "taskDetails.repeat.skipWeekends"
    static let repeatMonthPattern = "taskDetails.repeat.monthPattern"
    static let repeatOrdinal = "taskDetails.repeat.ordinal"
    static let repeatWeekday = "taskDetails.repeat.weekday"
    static let repeatDates = "taskDetails.repeat.dates"
    static let repeatEnd = "taskDetails.repeat.end"
    static let repeatUntil = "taskDetails.repeat.until"
    static let repeatCount = "taskDetails.repeat.count"
    static let repeatSummary = "taskDetails.repeat.summary"
    static let repeatSave = "taskDetails.repeat.save"
    /// Followed by the ISO weekday, 1 (Monday) to 7.
    static let repeatWeekdayPrefix = "taskDetails.repeat.weekday."
    /// Followed by the day of the month, or -1 for its last day.
    static let repeatMonthDayPrefix = "taskDetails.repeat.monthDay."

    static let invitedSection = "taskDetails.invited"
    static let invitedOrganizer = "taskDetails.invited.organizer"
    /// Followed by the attendee's position in the provider's order, from 0.
    static let invitedAttendeePrefix = "taskDetails.invited.attendee."
    static let invitedAll = "taskDetails.invited.all"
    static let invitedPage = "taskDetails.invited.page"
    static let attendanceBar = "taskDetails.attendance.bar"
    static let attendanceAccept = "taskDetails.attendance.accept"
    static let attendanceTentative = "taskDetails.attendance.tentative"
    static let attendanceDecline = "taskDetails.attendance.decline"
    static let attendanceThisEvent = "taskDetails.attendance.thisEvent"
    static let attendanceAllEvents = "taskDetails.attendance.allEvents"
    static let invitedAdd = "taskDetails.invited.add"
    static let invitedRemove = "taskDetails.invited.remove"
    static let inviteesThisEvent = "taskDetails.invitees.thisEvent"
    static let inviteesAllEvents = "taskDetails.invitees.allEvents"

    static let inviteesScreen = "invitees.screen"
    static let inviteesCancel = "invitees.cancel"
    static let inviteesConfirm = "invitees.confirm"
    static let inviteesMailboxes = "invitees.mailboxes"
    static let inviteesNoMailbox = "invitees.noMailbox"
    /// Followed by the row's position in the results, from 0.
    static let inviteesRowPrefix = "invitees.row."
    /// Followed by the picked address.
    static let inviteesPickedPrefix = "invitees.picked."
    /// Followed by the picked address.
    static let inviteesSavePrefix = "invitees.save."
    static let inviteesSendLink = "invitees.sendLink"
}
