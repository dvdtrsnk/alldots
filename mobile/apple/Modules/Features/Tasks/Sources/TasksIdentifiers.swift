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

    static let detailsScreen = "taskDetails.screen"
    static let detailsTitle = "taskDetails.title"
    static let detailsDone = "taskDetails.done"
    static let detailsClose = "taskDetails.close"
    static let detailsDelete = "taskDetails.delete"
    static let detailsDate = "taskDetails.date"
    static let detailsProject = "taskDetails.project"
    static let detailsPeople = "taskDetails.people"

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
    /// Followed by the row's position in the results, from 0.
    static let inviteesRowPrefix = "invitees.row."
    /// Followed by the picked address.
    static let inviteesPickedPrefix = "invitees.picked."
    /// Followed by the picked address.
    static let inviteesSavePrefix = "invitees.save."
    static let inviteesSendLink = "invitees.sendLink"
}
