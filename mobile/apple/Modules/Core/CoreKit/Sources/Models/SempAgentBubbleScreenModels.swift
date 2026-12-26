import Foundation

// MARK: - Project agent
/// Where the saving of the instructions stands. `conflict` is a save that met newer instructions and took them.
public enum SempSaveState: Equatable, Sendable {

    case idle
    case saving
    case saved
    case failed
    case conflict
}

/// The four parts of the project's instructions (AGENT.md).
public enum SempSection: Equatable, CaseIterable, Sendable {

    case purpose
    case allowed
    case notAllowed
    case general
}

public struct SempSections: Equatable, Sendable {

    public var purpose: String
    public var allowed: String
    public var notAllowed: String
    public var general: String

    public init(purpose: String, allowed: String, notAllowed: String, general: String) {
        self.purpose = purpose
        self.allowed = allowed
        self.notAllowed = notAllowed
        self.general = general
    }

    public func text(of section: SempSection) -> String {
        switch section {
        case .purpose: purpose
        case .allowed: allowed
        case .notAllowed: notAllowed
        case .general: general
        }
    }
}

public enum SempFindingKind: Equatable, Sendable {

    case permission
    case behavior
}

/// Something Semp does, or is told, that the instructions do not agree with.
public struct SempFinding: Equatable, Identifiable, Sendable {

    public let id: String
    public let kind: SempFindingKind
    public let claim: String
    public let blocking: Bool
    public let canAllow: Bool
    public let canForbid: Bool

    public init(id: String, kind: SempFindingKind, claim: String, blocking: Bool, canAllow: Bool, canForbid: Bool) {
        self.id = id
        self.kind = kind
        self.claim = claim
        self.blocking = blocking
        self.canAllow = canAllow
        self.canForbid = canForbid
    }
}

public struct SempToolRow: Equatable, Identifiable, Sendable {

    public var id: String { registrationId }
    public let registrationId: String
    public let label: String
    public let requiresApproval: Bool
    public let granted: Bool

    public init(registrationId: String, label: String, requiresApproval: Bool, granted: Bool) {
        self.registrationId = registrationId
        self.label = label
        self.requiresApproval = requiresApproval
        self.granted = granted
    }
}

/// A tool server with its tools. `connection` is set for a server of a space, which its owner syncs and disconnects.
public struct SempToolServer: Equatable, Identifiable, Sendable {

    public let id: String
    public let name: String
    public let online: Bool
    public let tools: [SempToolRow]
    public let connection: SempServerConnection?

    public init(
        id: String,
        name: String,
        online: Bool,
        tools: [SempToolRow],
        connection: SempServerConnection? = nil
    ) {
        self.id = id
        self.name = name
        self.online = online
        self.tools = tools
        self.connection = connection
    }
}

/// An automatic task of the project; `lastErrorSummary` is the server's text when the last run failed. `rule` is nil
/// for a kind the app only names. `canRun` is false for a task that is off or that an event starts.
public struct SempTaskRow: Equatable, Identifiable, Sendable {

    public let id: String
    public let name: String
    public let ruleLabel: String
    public let enabled: Bool
    public let threadId: String?
    public let lastAt: String?
    public let lastFailed: Bool
    public let lastWaiting: Bool
    public let lastErrorSummary: String?
    public let task: String
    public let rule: SempTaskRule?
    public let canRun: Bool
    public let start: SempTaskStart

    public init(
        id: String,
        name: String,
        ruleLabel: String,
        enabled: Bool,
        threadId: String?,
        lastAt: String?,
        lastFailed: Bool,
        lastWaiting: Bool,
        lastErrorSummary: String?,
        task: String,
        rule: SempTaskRule?,
        canRun: Bool,
        start: SempTaskStart = .idle
    ) {
        self.id = id
        self.name = name
        self.ruleLabel = ruleLabel
        self.enabled = enabled
        self.threadId = threadId
        self.lastAt = lastAt
        self.lastFailed = lastFailed
        self.lastWaiting = lastWaiting
        self.lastErrorSummary = lastErrorSummary
        self.task = task
        self.rule = rule
        self.canRun = canRun
        self.start = start
    }
}

/// One run of the project's agent; `messageId` is set for one answer of a chat run and `costUsd` is nil in a space.
public struct SempAgentRunRow: Equatable, Identifiable, Sendable {

    public let id: String
    public let runId: String
    public let messageId: String?
    public let title: String
    public let trigger: SempRunTriggerKind
    public let startedAt: String
    public let durationMs: Int64?
    public let costUsd: Double?
    public let display: SempRunDisplay
    public let errorSummary: String?

    public init(
        id: String,
        runId: String,
        messageId: String?,
        title: String,
        trigger: SempRunTriggerKind,
        startedAt: String,
        durationMs: Int64?,
        costUsd: Double?,
        display: SempRunDisplay,
        errorSummary: String?
    ) {
        self.id = id
        self.runId = runId
        self.messageId = messageId
        self.title = title
        self.trigger = trigger
        self.startedAt = startedAt
        self.durationMs = durationMs
        self.costUsd = costUsd
        self.display = display
        self.errorSummary = errorSummary
    }
}

/// The instructions waiting to be accepted or discarded, as one Markdown text.
public struct SempProposedText: Equatable, Sendable {

    public let text: String
    public let savedByName: String?

    public init(text: String, savedByName: String?) {
        self.text = text
        self.savedByName = savedByName
    }
}

/// The page of a project's agent. `sections` are the instructions as the person wrote them here, saved or not, else as
/// the server has them. `canEdit` says whether the person may edit the instructions and the automatic tasks and decide
/// a finding, `canAnswerFinding` whether they can right now, which they cannot while instructions are being saved or
/// wait to be; `canManage` says whether they manage the tools. `inSpace` marks the agent of a space's project, whose
/// owner also manages its `databases` and the connections of its `servers`. `form` is the open form of a task, `choice`
/// the open choice of a server to connect. What the person typed outlasts the right to edit: the open `form` stays, and
/// instructions that were not saved stay in `sections` with a failed `saveState`; both can then be copied.
public struct SempProjectAgentState: Equatable, Sendable {

    public var phase: SempPhase
    public var projectName: String?
    public var sections: SempSections
    public var saveState: SempSaveState
    public var finding: SempFinding?
    public var inSpace: Bool
    public var canEdit: Bool
    public var canManage: Bool
    public var canAnswerFinding: Bool
    public var servers: [SempToolServer]
    public var choice: SempServerChoice?
    public var databases: [SempDatabaseRow]
    public var form: SempTaskForm?
    public var tasks: [SempTaskRow]
    public var runs: [SempAgentRunRow]
    public var partialFailure: Bool
    public var changeFailed: Bool
    /// Whether the server lacks something of `sections`.
    public var hasUnsavedInstructions: Bool
    /// The parts written here that newer instructions took the place of; they are kept until the next save.
    public var refusedInstructions: [SempSection: String]
    /// What others proposed for the instructions; only in the person's own project, while they may edit.
    public var proposed: SempProposedText?
    /// While the proposal is being accepted or discarded.
    public var answeringProposal: Bool

    public init(
        phase: SempPhase,
        projectName: String? = nil,
        sections: SempSections = SempSections(purpose: "", allowed: "", notAllowed: "", general: ""),
        saveState: SempSaveState = .idle,
        finding: SempFinding? = nil,
        inSpace: Bool = false,
        canEdit: Bool = true,
        canManage: Bool = true,
        canAnswerFinding: Bool = true,
        servers: [SempToolServer] = [],
        choice: SempServerChoice? = nil,
        databases: [SempDatabaseRow] = [],
        form: SempTaskForm? = nil,
        tasks: [SempTaskRow] = [],
        runs: [SempAgentRunRow] = [],
        partialFailure: Bool = false,
        changeFailed: Bool = false,
        hasUnsavedInstructions: Bool = false,
        refusedInstructions: [SempSection: String] = [:],
        proposed: SempProposedText? = nil,
        answeringProposal: Bool = false
    ) {
        self.phase = phase
        self.projectName = projectName
        self.sections = sections
        self.saveState = saveState
        self.finding = finding
        self.inSpace = inSpace
        self.canEdit = canEdit
        self.canManage = canManage
        self.canAnswerFinding = canAnswerFinding
        self.servers = servers
        self.choice = choice
        self.databases = databases
        self.form = form
        self.tasks = tasks
        self.runs = runs
        self.partialFailure = partialFailure
        self.changeFailed = changeFailed
        self.hasUnsavedInstructions = hasUnsavedInstructions
        self.refusedInstructions = refusedInstructions
        self.proposed = proposed
        self.answeringProposal = answeringProposal
    }
}

public enum SempDriftAnswer: Equatable, Sendable {

    case allow
    case forbid
    case dismiss
}

/// What a person does with an automatic task besides switching it.
public enum SempTaskAction: Equatable, Sendable {

    case run(taskId: String)
    /// Opens the form of a task, or of a new one when `taskId` is nil.
    case openForm(taskId: String?)
    /// Closes the form; ignored while it is being saved.
    case closeForm
    /// Saves the open form; `rule` is ignored for a task whose rule the app does not edit.
    case saveForm(name: String, task: String, rule: SempTaskRule?)
}

/// What the owner of a space does with the connections of its tool servers.
public enum SempServerAction: Equatable, Sendable {

    case sync(serverId: String)
    case disconnect(serverId: String)
    /// Opens the choice of the person's own servers.
    case choose
    case closeChoice
    case connect(ownServerId: String)
}

public enum SempProjectAgentAction: Equatable, Sendable {

    case retry
    /// Leaves the field of a section with `text` in it; `from` is what the field showed when the person began to change
    /// it. A changed `text` gives way when the section holds another one by now.
    case saveSection(SempSection, from: String, text: String)
    case retrySave
    /// Takes what is proposed as the instructions; it replaces all four parts.
    case acceptProposal
    case discardProposal
    case resolveDrift(SempDriftAnswer)
    case setTool(registrationId: String, granted: Bool)
    case setTask(taskId: String, enabled: Bool)
    case setDatabase(databaseId: String, access: SempDatabaseAccess)
    case task(SempTaskAction)
    case server(SempServerAction)
    case openTask(taskId: String)
    case openRun(rowId: String)
    case dismissFailure
}

public enum SempProjectAgentEffect: Equatable, Sendable {

    case openThread(threadId: String)
    case openRun(runId: String, messageId: String?)
}

public typealias SempProjectAgentScreenModel =
    ScreenModel<SempProjectAgentState, SempProjectAgentAction, SempProjectAgentEffect>

/// Project agent screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedSempProjectAgentScreenModel =
    ScriptedScreenModel<SempProjectAgentState, SempProjectAgentAction, SempProjectAgentEffect>

// MARK: - Bubble
/// What the bubble tells the person after an object was dropped on it.
public enum SempBubbleToast: Equatable, Sendable {

    case added
    case alreadyAdded
    case cannotAdd
    case newThread
    case continueThread
}

public struct SempBubbleState: Equatable, Sendable {

    public var badge: Int
    public var attachments: Int
    public var toast: SempBubbleToast?

    public init(badge: Int = 0, attachments: Int = 0, toast: SempBubbleToast? = nil) {
        self.badge = badge
        self.attachments = attachments
        self.toast = toast
    }
}

public enum SempBubbleAction: Equatable, Sendable {

    case refresh
    case drop(SempTarget)
}

public enum SempBubbleEffect: Equatable, Sendable {

    /// The dropped Inbox item gets a thread of its own, which the chat opens on.
    case openItemThread(inboxItemId: String, title: String, meta: String?)
}

public typealias SempBubbleScreenModel = ScreenModel<SempBubbleState, SempBubbleAction, SempBubbleEffect>

/// Bubble screen model for previews and tests; it never starts the Kotlin runtime.
public typealias ScriptedSempBubbleScreenModel =
    ScriptedScreenModel<SempBubbleState, SempBubbleAction, SempBubbleEffect>
