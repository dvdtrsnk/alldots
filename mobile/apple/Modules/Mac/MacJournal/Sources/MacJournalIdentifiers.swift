/// Accessibility identifiers of the area's elements, `journal.<element>`.
enum MacJournalIdentifiers {

    static let page = "journal.page"
    static let previous = "journal.previous"
    static let today = "journal.today"
    static let next = "journal.next"

    // MARK: - Axis
    static let axis = "journal.axis"
    /// Followed by the kind and the first day of the period, e.g. `journal.axis.day.2026-10-16`.
    static let axisCellPrefix = "journal.axis."

    // MARK: - Page
    /// Followed by the ISO week number.
    static let weekTogglePrefix = "journal.week.toggle."
    /// Followed by the quarter's number, 1 to 4.
    static let quarterTogglePrefix = "journal.quarter.toggle."
    static let eventsToggle = "journal.events.toggle"
    static let eventsUnavailable = "journal.events.unavailable"
    /// Followed by the event id.
    static let eventPrefix = "journal.event."
    /// Followed by the person's id.
    static let birthdayPrefix = "journal.birthday."

    // MARK: - Inbox
    static let inboxToggle = "journal.inbox.toggle"
    static let inboxEarlier = "journal.inbox.earlier"
    /// Followed by the attachment id.
    static let inboxAttachmentPrefix = "journal.inbox.attachment."
    /// The following are followed by the Inbox item's id.
    static let inboxItemPrefix = "journal.inbox.item."
    static let inboxTimePrefix = "journal.inbox.time."
    static let inboxTypePrefix = "journal.inbox.type."
    static let inboxTargetPrefix = "journal.inbox.target."
    static let inboxMenuPrefix = "journal.inbox.menu."
    static let inboxTimePicker = "journal.inbox.timePicker"
    static let inboxTimeSave = "journal.inbox.timeSave"
    static let inboxEditText = "journal.inbox.editText"
    static let inboxEditSave = "journal.inbox.editSave"
    static let inboxDeleteConfirm = "journal.inbox.deleteConfirm"

    // MARK: - Capture
    static let captureText = "journal.capture.text"
    static let captureSend = "journal.capture.send"
    static let captureType = "journal.capture.type"
    static let captureAttach = "journal.capture.attach"
    static let captureRemove = "journal.capture.remove"
}
