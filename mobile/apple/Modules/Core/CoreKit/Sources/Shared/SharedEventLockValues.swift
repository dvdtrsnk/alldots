@preconcurrency internal import SharedSDK

extension CoreKit.EventLock {

    /// Case by case, so that a new Kotlin case fails the build here.
    init(_ lock: SharedSDK.EventLock) {
        switch lock {
        case .organizedByOthers: self = .organizedByOthers
        case .readOnlyCalendar: self = .readOnlyCalendar
        case .guestsInvited: self = .guestsInvited
        }
    }
}

extension CoreKit.LockRefusal {

    init(_ refusal: SharedSDK.LockRefusal) {
        switch refusal {
        case .eventLocked: self = .eventLocked
        case .recordLocked: self = .recordLocked
        }
    }
}
