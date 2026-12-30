/// Accessibility identifiers of the Semp feature's elements. Android has no Semp screens yet, so none is shared.
enum SempIdentifiers {

    // MARK: - Bubble
    static let bubble = "semp.bubble"
    static let bubbleToast = "semp.bubble.toast"

    // MARK: - Chat
    static let thread = "semp.thread"
    static let history = "semp.history"
    static let newChat = "semp.newChat"
    static let composer = "semp.composer"
    static let composerField = "semp.composer.field"
    static let send = "semp.send"
    static let notice = "semp.notice"
    static let noticeClose = "semp.notice.close"
    static let runAgain = "semp.runAgain"
    static let loadOlder = "semp.loadOlder"
    /// Followed by the entry id.
    static let entryPrefix = "semp.entry."
    /// Followed by the message id.
    static let runChipPrefix = "semp.run."
    /// Followed by the entry id.
    static let regenerate = "semp.regenerate"
    static let retryReply = "semp.retryReply"
    static let retrySend = "semp.retrySend"
    static let discardSend = "semp.discardSend"
    /// Followed by the suggestion's position.
    static let suggestionPrefix = "semp.suggestion."
    /// Followed by the run id.
    static let handoffRunPrefix = "semp.handoff.run."
    /// Followed by the attachment key.
    static let attachmentPrefix = "semp.attachment."
    static let attach = "semp.attach"
    static let attachPhotos = "semp.attach.photos"
    static let attachCamera = "semp.attach.camera"
    static let attachFiles = "semp.attach.files"
    /// Followed by the file id.
    static let filePrefix = "semp.file."
    static let mentions = "semp.mentions"
    /// Followed by the item id.
    static let mentionPrefix = "semp.mention."
    /// Followed by the item id.
    static let showChangesPrefix = "semp.showChanges."
    /// Followed by the entry id.
    static let undoPrefix = "semp.undo."

    // MARK: - Review
    static let review = "semp.review"
    static let reviewDone = "semp.review.done"
    static let reviewUndo = "semp.review.undo"
    /// Followed by the block id.
    static let reviewBlockPrefix = "semp.review.block."

    // MARK: - Chats
    static let chats = "semp.chats"
    /// Followed by the thread id.
    static let chatRowPrefix = "semp.chats.row."
    static let chatsFilter = "semp.chats.filterPicker"
    static let chatsApprovals = "semp.chats.approvalsSection"

    // MARK: - Approvals
    static let approvals = "semp.approvals"
    static let approvalsTabs = "semp.approvals.tabs"
    static let approvalsSpacesNotice = "semp.approvals.spacesNotice"
    /// Followed by the request id.
    static let approvalPrefix = "semp.approval."
    static let approve = "semp.approval.approveButton"
    static let reject = "semp.approval.rejectButton"
    static let approvalDetails = "semp.approval.details"

    // MARK: - Status
    static let status = "semp.status"
    /// Followed by the problem id.
    static let issuePrefix = "semp.status.issue."
    static let issueFix = "semp.status.fix"
    static let issueLink = "semp.status.link"
    static let history7 = "semp.status.history"

    // MARK: - Run
    static let run = "semp.run"
    static let runRetry = "semp.run.retryButton"
    static let runApprovals = "semp.run.approvals"
    static let runResult = "semp.run.result"

    // MARK: - Project agent
    static let projectAgent = "semp.projectAgent"
    static let driftAllow = "semp.projectAgent.driftAllow"
    static let driftForbid = "semp.projectAgent.driftForbid"
    static let driftDismiss = "semp.projectAgent.driftDismiss"
    static let proposal = "semp.projectAgent.proposal"
    static let proposalAccept = "semp.projectAgent.proposalAccept"
    static let proposalDiscard = "semp.projectAgent.proposalDiscard"
    /// Followed by the section name.
    static let sectionPrefix = "semp.projectAgent.section."
    /// Followed by the registration id.
    static let toolPrefix = "semp.projectAgent.tool."
    /// Followed by the task id.
    static let taskPrefix = "semp.projectAgent.task."
    /// Followed by the task id.
    static let taskMenuPrefix = "semp.projectAgent.taskMenu."
    static let taskAdd = "semp.projectAgent.taskAdd"
    /// Followed by the server id.
    static let serverMenuPrefix = "semp.projectAgent.serverMenu."
    static let serverDisconnectConfirm = "semp.projectAgent.serverDisconnectConfirm"
    static let serverConnect = "semp.projectAgent.serverConnect"
    /// Followed by the database id.
    static let databasePrefix = "semp.projectAgent.database."
    /// Followed by the row id.
    static let runRowPrefix = "semp.projectAgent.run."

    // MARK: - Automatic task form
    static let taskForm = "semp.taskForm"
    static let taskFormCancel = "semp.taskForm.cancel"
    static let taskFormSave = "semp.taskForm.save"
    static let taskFormName = "semp.taskForm.name"
    static let taskFormTask = "semp.taskForm.task"
    static let taskFormKind = "semp.taskForm.kind"
    static let taskFormTime = "semp.taskForm.time"
    /// Followed by the ISO weekday, 1 (Monday) to 7 (Sunday).
    static let taskFormWeekdayPrefix = "semp.taskForm.weekday."
    static let taskFormDays = "semp.taskForm.days"
    static let taskFormInterval = "semp.taskForm.interval"
    static let taskFormRefusal = "semp.taskForm.refusal"

    // MARK: - Connecting a tool server
    static let serverChoice = "semp.serverChoice"
    static let serverChoiceCancel = "semp.serverChoice.cancel"
    static let serverChoiceFailure = "semp.serverChoice.failure"
    /// Followed by the id of the person's own server.
    static let serverOptionPrefix = "semp.serverChoice.server."
}
