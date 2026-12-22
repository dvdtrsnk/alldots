import Foundation

// MARK: - Automatic tasks
/// When an automatic task of a project's agent runs, for the kinds a person edits in the app. A time of day is
/// `HH:mm` in the time zone of the person or of the space.
public enum SempTaskRule: Equatable, Sendable {

    /// Every day at one time.
    case dailyTime(time: String)
    /// On some days of the week; `weekdays` are ISO numbers, 1 (Monday) to 7 (Sunday).
    case weekly(weekdays: [Int], time: String)
    /// Once in `days` days.
    case everyDays(days: Int, time: String)
    /// Again and again, `minutes` apart.
    case interval(minutes: Int)
}

/// A field of an automatic task the server can refuse.
public enum SempTaskField: CaseIterable, Equatable, Sendable {

    case name
    case rule
    case task
}

/// Running a task on request: `started` once the server took it, `alreadyRunning` when it refused a second run.
public enum SempTaskStart: CaseIterable, Equatable, Sendable {

    case idle
    case starting
    case started
    case alreadyRunning
}

/// The form of an automatic task: a new one when `taskId` is nil. `refusal` is the field the server refused, `failed`
/// any other failure. `rule` is nil for a kind the app does not edit, which `ruleLabel` names.
public struct SempTaskForm: Equatable, Sendable {

    public let taskId: String?
    public let name: String
    public let task: String
    public let rule: SempTaskRule?
    public let ruleLabel: String
    public let saving: Bool
    public let refusal: SempTaskField?
    public let failed: Bool

    public init(
        taskId: String?,
        name: String,
        task: String,
        rule: SempTaskRule?,
        ruleLabel: String,
        saving: Bool = false,
        refusal: SempTaskField? = nil,
        failed: Bool = false
    ) {
        self.taskId = taskId
        self.name = name
        self.task = task
        self.rule = rule
        self.ruleLabel = ruleLabel
        self.saving = saving
        self.refusal = refusal
        self.failed = failed
    }
}

// MARK: - Databases
/// What the agent may do with a database of the space; `write` includes reading.
public enum SempDatabaseAccess: CaseIterable, Equatable, Sendable {

    case none
    case read
    case write
}

public struct SempDatabaseRow: Equatable, Identifiable, Sendable {

    public let id: String
    public let name: String
    public let access: SempDatabaseAccess

    public init(id: String, name: String, access: SempDatabaseAccess) {
        self.id = id
        self.name = name
        self.access = access
    }
}

// MARK: - Tool servers
/// How the last reading of a tool server's tools ended; `never` when they were not read yet.
public enum SempServerSync: CaseIterable, Equatable, Sendable {

    case ok
    case error
    case never
}

/// How a space is connected to a tool server. `url` is nil for one that is not reached over the network; `busy` while
/// its tools are being read or it is being disconnected.
public struct SempServerConnection: Equatable, Sendable {

    public let url: String?
    public let sync: SempServerSync
    public let busy: Bool

    public init(url: String?, sync: SempServerSync, busy: Bool = false) {
        self.url = url
        self.sync = sync
        self.busy = busy
    }
}

/// A tool server of the person's own that they can connect to the space.
public struct SempServerOption: Equatable, Identifiable, Sendable {

    public let id: String
    public let name: String
    public let url: String?

    public init(id: String, name: String, url: String?) {
        self.id = id
        self.name = name
        self.url = url
    }
}

/// Why connecting a server failed: the server only works for the person it belongs to, or any other reason.
public enum SempConnectFailure: CaseIterable, Equatable, Sendable {

    case notCopyable
    case failed
}

/// The choice of a server to connect to the space; `connectingId` is the one being connected.
public struct SempServerChoice: Equatable, Sendable {

    public let phase: ChoicesPhase
    public let servers: [SempServerOption]
    public let connectingId: String?
    public let failure: SempConnectFailure?

    public init(
        phase: ChoicesPhase,
        servers: [SempServerOption] = [],
        connectingId: String? = nil,
        failure: SempConnectFailure? = nil
    ) {
        self.phase = phase
        self.servers = servers
        self.connectingId = connectingId
        self.failure = failure
    }
}
