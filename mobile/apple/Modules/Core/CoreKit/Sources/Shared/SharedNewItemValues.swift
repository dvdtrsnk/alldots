@preconcurrency internal import SharedSDK

// MARK: - New item
extension NewItemPhase {

    init(_ phase: SharedSDK.NewItemPhase, failure: SharedSDK.FailureKind?) {
        switch phase {
        case .loading: self = .loading
        case .editing: self = .editing
        case .saving: self = .saving
        case .failed: self = .failed(failure.map(FailureKind.init))
        }
    }
}

// MARK: - NewItemKind
extension NewItemKind {

    var shared: SharedSDK.NewItemKind {
        switch self {
        case .event: .event
        case .task: .task
        }
    }
}

// MARK: - NewItemCalendarGroup
extension NewItemCalendarGroup {

    init(_ group: SharedSDK.NewItemCalendarGroup) {
        self.init(account: group.account.map(NewItemAccount.init), calendars: group.calendars.map(NewItemCalendar.init))
    }
}

// MARK: - NewItemAccount
extension NewItemAccount {

    init(_ account: SharedSDK.NewItemAccount) {
        self.init(id: account.id, name: account.name, address: account.address)
    }
}

// MARK: - NewItemCalendar
extension NewItemCalendar {

    init(_ calendar: SharedSDK.NewItemCalendar) {
        self.init(
            id: calendar.id,
            name: calendar.name,
            color: calendar.color,
            isDefault: calendar.isDefault,
            account: calendar.account.map(NewItemAccount.init),
            qualifier: NewItemCalendarQualifier(calendar.qualifier),
            space: calendar.space.map(NewItemSpace.init)
        )
    }
}

// MARK: - NewItemSpace
extension NewItemSpace {

    init(_ space: SharedSDK.NewItemSpace) {
        self.init(id: space.id, name: space.name)
    }
}

// MARK: - NewItemCalendarQualifier
extension NewItemCalendarQualifier {

    init(_ qualifier: SharedSDK.NewItemCalendarQualifier) {
        switch qualifier {
        case .none: self = .unqualified
        case .own: self = .own
        case .accountName: self = .accountName
        case .accountAddress: self = .accountAddress
        case .space: self = .space
        }
    }
}
