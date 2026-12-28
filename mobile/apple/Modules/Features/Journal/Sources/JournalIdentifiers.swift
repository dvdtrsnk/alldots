/// Accessibility identifiers of the Journal feature's elements. The diary is Apple-only for now, so no Android test
/// tag mirrors them.
enum JournalIdentifiers {

    static let screen = "journal.screen"
    static let today = "journal.today"
    /// Followed by the start day of the period, e.g. `journal.axis.day.2026-10-16`.
    static let axisCellPrefix = "journal.axis."
    /// Followed by the ISO week number.
    static let weekTogglePrefix = "journal.week.toggle."
    /// Followed by the quarter's number, 1 to 4.
    static let quarterTogglePrefix = "journal.quarter.toggle."
    /// Followed by the event id.
    static let eventPrefix = "journal.event."
    static let eventsToggle = "journal.events.toggle"
    static let eventsUnavailable = "journal.events.unavailable"
    static let inboxToggle = "journal.inbox.toggle"
    /// Followed by the attachment id.
    static let inboxAttachmentPrefix = "journal.inbox.attachment."
    /// The following are followed by the Inbox item's id.
    static let inboxItemPrefix = "journal.inbox.item."
    static let inboxTimePrefix = "journal.inbox.time."
    static let inboxTypePrefix = "journal.inbox.type."
    static let inboxTargetPrefix = "journal.inbox.target."
    static let inboxTimePicker = "journal.inbox.timePicker"
    static let inboxTimeSave = "journal.inbox.timeSave"
    static let inboxEditText = "journal.inbox.editText"
    static let inboxEditSave = "journal.inbox.editSave"
    static let inboxEditMenu = "journal.inbox.editMenu"
    static let inboxDeleteMenu = "journal.inbox.deleteMenu"
    static let inboxDeleteConfirm = "journal.inbox.deleteConfirm"
    static let captureText = "journal.capture.text"
    static let captureSend = "journal.capture.send"
    static let captureType = "journal.capture.type"
    static let captureAttach = "journal.capture.attach"
    static let captureScan = "journal.capture.scan"
    static let captureRemove = "journal.capture.remove"
}
