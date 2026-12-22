@preconcurrency internal import SharedSDK

// The values of the automatic tasks, the databases and the tool servers of a project's agent, case by case, so that a
// new Kotlin case fails the build here.

// MARK: - SempTaskRule
extension CoreKit.SempTaskRule {

    init(_ rule: any SharedSDK.SempTaskRule) {
        switch onEnum(of: rule) {
        case .dailyTime(let rule): self = .dailyTime(time: rule.at)
        case .weekly(let rule): self = .weekly(weekdays: rule.weekdays.map { Int(truncating: $0) }, time: rule.at)
        case .everyDays(let rule): self = .everyDays(days: Int(rule.days), time: rule.at)
        case .interval(let rule): self = .interval(minutes: Int(rule.minutes))
        }
    }

    var shared: any SharedSDK.SempTaskRule {
        switch self {
        case .dailyTime(let time): SharedSDK.SempTaskRuleDailyTime(at: time)
        case .weekly(let weekdays, let time):
            SharedSDK.SempTaskRuleWeekly(weekdays: weekdays.map { KotlinInt(int: Int32(clamping: $0)) }, at: time)
        case .everyDays(let days, let time): SharedSDK.SempTaskRuleEveryDays(days: Int32(clamping: days), at: time)
        case .interval(let minutes): SharedSDK.SempTaskRuleInterval(minutes: Int32(clamping: minutes))
        }
    }
}

// MARK: - SempTaskField
extension CoreKit.SempTaskField {

    init(_ field: SharedSDK.SempTaskField) {
        switch field {
        case .name: self = .name
        case .rule: self = .rule
        case .task: self = .task
        }
    }
}

// MARK: - SempTaskStart
extension CoreKit.SempTaskStart {

    init(_ start: SharedSDK.SempTaskStart) {
        switch start {
        case .idle: self = .idle
        case .starting: self = .starting
        case .started: self = .started
        case .alreadyRunning: self = .alreadyRunning
        }
    }
}

// MARK: - SempTaskForm
extension CoreKit.SempTaskForm {

    init(_ form: SharedSDK.SempTaskForm) {
        self.init(
            taskId: form.taskId,
            name: form.name,
            task: form.task,
            rule: form.rule.map(CoreKit.SempTaskRule.init),
            ruleLabel: form.ruleLabel,
            saving: form.saving,
            refusal: form.refusal.map(CoreKit.SempTaskField.init),
            failed: form.failed
        )
    }
}

// MARK: - SempDatabaseAccess
extension CoreKit.SempDatabaseAccess {

    init(_ access: SharedSDK.SempDatabaseAccess) {
        switch access {
        case .none: self = .none
        case .read: self = .read
        case .write: self = .write
        }
    }

    var shared: SharedSDK.SempDatabaseAccess {
        switch self {
        case .none: .none
        case .read: .read
        case .write: .write
        }
    }
}

// MARK: - SempDatabaseRow
extension CoreKit.SempDatabaseRow {

    init(_ row: SharedSDK.SempDatabaseRow) {
        self.init(id: row.id, name: row.name, access: CoreKit.SempDatabaseAccess(row.access))
    }
}

// MARK: - SempServerConnection
extension CoreKit.SempServerConnection {

    init(_ connection: SharedSDK.SempServerConnection) {
        self.init(url: connection.url, sync: CoreKit.SempServerSync(connection.sync), busy: connection.busy)
    }
}

// MARK: - SempServerSync
extension CoreKit.SempServerSync {

    init(_ sync: SharedSDK.SempServerSync) {
        switch sync {
        case .ok: self = .ok
        case .error: self = .error
        case .never: self = .never
        }
    }
}

// MARK: - SempServerChoice
extension CoreKit.SempServerChoice {

    @MainActor
    init(_ choice: SharedSDK.SempServerChoice) {
        self.init(
            phase: SharedItemDetailsScreenModel.choices(choice.phase),
            servers: choice.servers.map { CoreKit.SempServerOption(id: $0.id, name: $0.name, url: $0.url) },
            connectingId: choice.connectingId,
            failure: choice.failure.map(CoreKit.SempConnectFailure.init)
        )
    }
}

// MARK: - SempConnectFailure
extension CoreKit.SempConnectFailure {

    init(_ failure: SharedSDK.SempConnectFailure) {
        switch failure {
        case .notCopyable: self = .notCopyable
        case .failed: self = .failed
        }
    }
}
