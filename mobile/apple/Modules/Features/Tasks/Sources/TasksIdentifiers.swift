/// Accessibility identifiers of the Tasks feature's elements. Apple-only until Android has these screens.
enum TasksIdentifiers {

    static let screen = "tasks.screen"
    /// The line that names the shared projects whose tasks could not be read.
    static let unavailableProjects = "tasks.unavailableProjects"
    /// The switch that puts a task or event of a space in the member's day or takes it out.
    static let inMyDay = "details.inMyDay"
    /// The line that says the member can only read the space.
    static let readOnlyNotice = "tasks.readOnly"
    /// The lines of a space event's calendar bindings: whose calendar it is synced with, whose calendar holds a copy of
    /// it or its invitation, that it no longer follows one, that the provider cancelled it, and that its content is
    /// that member's to change.
    static let bindingSynced = "details.binding.synced"
    static let bindingObserver = "details.binding.observer"
    static let bindingAttendee = "details.binding.attendee"
    static let bindingEnded = "details.binding.ended"
    static let bindingCancelled = "details.binding.cancelled"
    static let bindingReadOnly = "details.binding.readOnly"
    static let historyButton = "tasks.details.history"
    static let historySheet = "tasks.history.sheet"
    static let historyClose = "tasks.history.close"
    static let tabPrefix = "tasks.tab."
    static let rowPrefix = "tasks.row."
    static let checkPrefix = "tasks.check."
    /// The glass menu button of the navigation bar that holds the filters.
    static let filter = "tasks.filter"
    static let filterProject = "tasks.filter.project"
    static let filterFlagged = "tasks.filter.flagged"
    static let filterAssignedToMe = "tasks.filter.assignedToMe"
    static let filterHabits = "tasks.filter.habits"
    /// The switch of the filter menu that leaves out the subprojects of the chosen project.
    static let filterOnlyThis = "tasks.filter.onlyThis"
    static let filterClear = "tasks.filter.clear"
    /// The button that clears the filters when they leave no task.
    static let clearFilters = "tasks.clearFilters"
    /// The glass menu button of the navigation bar with the switch of the done tasks.
    static let moreMenu = "tasks.moreMenu"
    static let showDone = "tasks.showDone"
    static let search = "tasks.search"
    /// The field of the search bar above the keyboard, and the button that closes it.
    static let searchField = "tasks.searchField"
    static let closeSearch = "tasks.closeSearch"
    /// The check mark of the navigation bar that ends the writing of a task.
    static let doneButton = "tasks.doneButton"
    /// The row with the dashed circle that opens the card of a new task.
    static let addRow = "tasks.addRow"
    /// The empty area under the list, which opens the card of a new task too.
    static let addArea = "tasks.addArea"
    /// Followed by the task's id: the label with the name of the project a task is in.
    static let projectLabelPrefix = "tasks.project."
    /// Followed by the task's id: the label with the tasks a subtask is below.
    static let parentTrailPrefix = "tasks.parentTrail."
    static let habitPrefix = "tasks.habit."
    /// Followed by the task's id: the initials of the people a task is assigned to.
    static let assigneesPrefix = "tasks.assignees."
    /// Followed by the task's id: the actions of a swiped row and of its menu.
    static let deletePrefix = "tasks.swipe.delete."
    static let flagPrefix = "tasks.swipe.flag."
    static let openDetailsPrefix = "tasks.swipe.details."
    static let indentPrefix = "tasks.swipe.indent."
    static let outdentPrefix = "tasks.swipe.outdent."
    /// The capsule that offers the task deleted last back, and its button.
    static let deletedBanner = "tasks.deleted"
    static let undoButton = "tasks.undo"

    static let editor = "tasks.editor"
    static let editorTitle = "tasks.editor.title"
    static let editorNotes = "tasks.editor.notes"
    static let editorDetails = "tasks.editor.details"
    static let editorDate = "tasks.editor.date"
    static let editorDateCustom = "tasks.editor.date.custom"
    static let editorDatePicker = "tasks.editor.date.picker"
    static let editorTime = "tasks.editor.time"
    static let editorTimeCustom = "tasks.editor.time.custom"
    static let editorTimePicker = "tasks.editor.time.picker"
    static let editorProject = "tasks.editor.project"
    static let editorAssignees = "tasks.editor.assignees"
    static let editorFlag = "tasks.editor.flag"

    static let detailsScreen = "taskDetails.screen"
    static let detailsTitle = "taskDetails.title"
    static let detailsDone = "taskDetails.done"
    static let detailsMissed = "taskDetails.missed"
    static let detailsClose = "taskDetails.close"
    static let detailsDelete = "taskDetails.delete"
    /// The offer of the Podrobnosti of a personal event to merge it into an event of a space that looks like it.
    static let mergeProposal = "taskDetails.merge"
    static let mergeAccept = "taskDetails.merge.accept"
    static let mergeDismiss = "taskDetails.merge.dismiss"
    static let detailsShare = "taskDetails.share"
    static let shareSheet = "taskDetails.share.sheet"
    static let shareClose = "taskDetails.share.close"
    static let shareSpace = "taskDetails.share.space"
    static let shareProject = "taskDetails.share.project"
    static let sharePrivate = "taskDetails.share.private"
    static let shareSubmit = "taskDetails.share.submit"
    static let detailsDate = "taskDetails.date"
    static let detailsLock = "details.lock"
    static let detailsProject = "taskDetails.project"
    /// The row that puts the item in no project.
    static let detailsProjectNone = "taskDetails.project.none"
    /// Followed by the project's id, e.g. `taskDetails.project.row.p1`.
    static let detailsProjectRowPrefix = "taskDetails.project.row."
    static let detailsProjectPicker = "taskDetails.project.picker"
    static let detailsPeople = "taskDetails.people"
    static let detailsRepeat = "taskDetails.repeat"
    static let detailsHabit = "taskDetails.habit"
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

    /// The row of the Podrobnosti of a task that names the assignees; it opens the member picker for an editor.
    static let assigneesRow = "taskDetails.assignees"
    /// Followed by the assignee's user id.
    static let assigneeNamePrefix = "taskDetails.assignees.name."
    /// The member's own values of an event of a space on its Podrobnosti.
    static let ownAlert = "taskDetails.own.alert"
    static let ownTravel = "taskDetails.own.travel"
    static let ownResponse = "taskDetails.own.response"
    static let ownNote = "taskDetails.own.note"
    static let createdByRow = "taskDetails.createdBy"
    static let lastChangedByRow = "taskDetails.lastChangedBy"

    static let memberPickerScreen = "members.screen"
    static let memberPickerCancel = "members.cancel"
    static let memberPickerDone = "members.done"
    /// Followed by the member's user id.
    static let memberPickerRowPrefix = "members.row."
}
