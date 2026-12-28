/// Accessibility identifiers of the area's elements, `semp.<element>`. A name that ends with a dot is followed by the
/// id of what it marks.
enum MacSempIdentifiers {

    // MARK: - Conversation
    static let thread = "semp.thread"
    static let history = "semp.history"
    static let newChat = "semp.newChat"
    static let entryPrefix = "semp.entry."
    static let progress = "semp.progress"
    static let checkAgain = "semp.checkAgain"
    static let runChipPrefix = "semp.runLine."
    static let wholeRun = "semp.wholeRun"
    static let changePrefix = "semp.change."
    static let copy = "semp.copy"
    static let copyCode = "semp.copyCode"
    static let share = "semp.share"
    static let regenerate = "semp.regenerate"
    static let retryReply = "semp.retryReply"
    static let replyDetails = "semp.replyDetails"
    static let retrySend = "semp.retrySend"
    static let discardSend = "semp.discardSend"
    static let loadOlder = "semp.loadOlder"
    static let toEnd = "semp.toEnd"
    static let runAgain = "semp.runAgain"
    static let suggestionPrefix = "semp.suggestion."
    static let notice = "semp.notice"
    static let actionFailure = "semp.actionFailure"
    static let barClose = "semp.bar.close"
    static let toast = "semp.toast"

    // MARK: - Composer
    static let composer = "semp.composer"
    static let composerField = "semp.composer.field"
    static let send = "semp.send"
    static let dictate = "semp.dictate"
    static let attachSubject = "semp.attachSubject"
    static let attachmentPrefix = "semp.attachment."

    // MARK: - Chats
    static let chats = "semp.chats"
    static let chatsSearch = "semp.chats.search"
    static let chatsFilter = "semp.chats.filterMenu"
    static let chatsApprovals = "semp.chats.approvals"
    static let chatsMore = "semp.chats.more"
    static let chatRowPrefix = "semp.chats.row."

    // MARK: - Approvals
    static let approvals = "semp.approvals"
    static let approvalsTabs = "semp.approvals.tabs"
    static let approvalsMore = "semp.approvals.more"
    static let approvalPrefix = "semp.approval."
    static let approve = "semp.approval.approveButton"
    static let reject = "semp.approval.rejectButton"
    static let approvalDetails = "semp.approval.details"
    static let approvalOutcome = "semp.approval.outcome"
    static let approvalThread = "semp.approval.thread"
    static let approvalRun = "semp.approval.run"

    // MARK: - Status
    static let status = "semp.status"
    static let issuePrefix = "semp.status.issue."
    static let issueFix = "semp.status.fix"
    static let issueLink = "semp.status.link"
    static let resolved = "semp.status.resolved"

    // MARK: - Run
    static let run = "semp.run"
    static let runRetry = "semp.run.retryButton"
    static let runApprovals = "semp.run.approvals"
    static let runThread = "semp.run.thread"

    // MARK: - Project agent
    static let projectAgent = "semp.projectAgent"
    static let agentSave = "semp.projectAgent.save"
    static let agentChangeFailed = "semp.projectAgent.changeFailed"
    static let handoffRun = "semp.handoff.openRun"
    static let spacesUnavailable = "semp.approvals.spaces.unavailable"
    static let runResult = "semp.run.result"
    static let proposal = "semp.projectAgent.proposal"
    static let proposalAccept = "semp.projectAgent.proposalAccept"
    static let proposalDiscard = "semp.projectAgent.proposalDiscard"
    static let driftAllow = "semp.projectAgent.driftAllow"
    static let driftForbid = "semp.projectAgent.driftForbid"
    static let driftDismiss = "semp.projectAgent.driftDismiss"
    static let sectionPrefix = "semp.projectAgent.section."
    static let toolPrefix = "semp.projectAgent.tool."
    static let taskPrefix = "semp.projectAgent.task."
    static let runRowPrefix = "semp.projectAgent.run."
}
