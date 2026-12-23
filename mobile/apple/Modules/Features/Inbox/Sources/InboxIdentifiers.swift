/// Accessibility identifiers of the Inbox feature's elements. Apple-only until Android has this screen.
enum InboxIdentifiers {

    static let screen = "inbox.screen"
    static let undo = "inbox.undo"
    static let approve = "inbox.approve"
    static let reject = "inbox.reject"
    static let card = "inbox.card"
    static let empty = "inbox.empty"
    static let toast = "inbox.toast"
    static let toastShow = "inbox.toast.show"
    static let toastUndo = "inbox.toast.undo"
    static let kept = "inbox.kept"
    static let destination = "inbox.destination"
    static let destinationShared = "inbox.destination.shared"
    static let destinationRefusal = "inbox.destination.refusal"
    static let destinationSheet = "inbox.destination.sheet"
    static let destinationClose = "inbox.destination.close"
    static let destinationPersonal = "inbox.destination.personal"
    static let destinationRetry = "inbox.destination.retry"
    /// Followed by the space id.
    static let destinationSpacePrefix = "inbox.destination.space."
    /// Followed by the project id.
    static let destinationProjectPrefix = "inbox.destination.project."
    static let problem = "inbox.problem"
    static let reset = "inbox.reset"
    static let recompute = "inbox.recompute"
    static let picker = "inbox.picker"
    static let fieldPrefix = "inbox.field."
    static let optionPrefix = "inbox.option."
    /// Followed by the attachment id.
    static let attachmentPrefix = "inbox.attachment."
}
