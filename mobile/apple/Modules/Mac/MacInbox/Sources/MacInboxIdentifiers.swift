/// Accessibility identifiers of the area's elements, `inbox.<element>`; what the iPhone app has too has its value.
enum MacInboxIdentifiers {

    static let page = "inbox.page"

    // MARK: - Capture
    static let captureText = "inbox.capture.text"
    static let captureType = "inbox.capture.type"
    static let captureAttach = "inbox.capture.attach"
    static let captureSend = "inbox.capture.send"
    static let captureRemove = "inbox.capture.remove"
    static let captureNotice = "inbox.capture.notice"

    // MARK: - List
    static let list = "inbox.list"
    static let filter = "inbox.filter"
    static let decidedToggle = "inbox.decided.toggle"
    /// Followed by the id of the card or the item.
    static let rowPrefix = "inbox.row."

    // MARK: - Card
    static let card = "inbox.card"
    static let empty = "inbox.empty"
    static let approve = "inbox.approve"
    static let reject = "inbox.reject"
    static let confirmApproval = "inbox.approve.confirm"
    static let undo = "inbox.undo"
    static let back = "inbox.back"
    static let reset = "inbox.reset"
    static let recompute = "inbox.recompute"
    static let destinationShared = "inbox.destination.shared"
    static let destinationRefusal = "inbox.destination.refusal"
    static let showInSemp = "inbox.approval.show"
    static let editSource = "inbox.source.edit"
    static let toast = "inbox.toast"
    static let toastShow = "inbox.toast.show"
    static let toastUndo = "inbox.toast.undo"
    static let problem = "inbox.problem"
    static let problemDismiss = "inbox.problem.dismiss"
    static let kept = "inbox.kept"
    static let keptDismiss = "inbox.kept.dismiss"
    /// Followed by the attachment id.
    static let attachmentPrefix = "inbox.attachment."

    // MARK: - Fields
    static let picker = "inbox.picker"
    static let pickerSearch = "inbox.picker.search"
    /// Followed by the key of the field, and `.date` or `.time` for a part of one.
    static let fieldPrefix = "inbox.field."
    static let optionPrefix = "inbox.option."

    // MARK: - Captured item
    static let item = "inbox.item"
    static let itemTime = "inbox.item.time"
    static let itemType = "inbox.item.type"
    static let itemEdit = "inbox.item.edit"
    static let itemEditText = "inbox.item.edit.text"
    static let itemEditSave = "inbox.item.edit.save"
    static let itemAttach = "inbox.item.attach"
    static let itemDeleteConfirm = "inbox.item.delete.confirm"
    static let itemTarget = "inbox.item.target"
}
