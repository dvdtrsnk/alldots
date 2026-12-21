@preconcurrency internal import SharedSDK

// MARK: - Refusals
extension SharedSDK.EventShareRefusal {

    /// The Swift value of the reason the server gave, case by case, so that a new Kotlin case fails the build here.
    var refusal: CoreKit.EventShareRefusal {
        switch self {
        case .notFound: .notFound
        case .spaceReadOnly: .spaceReadOnly
        case .notAccountCalendar: .notAccountCalendar
        case .readOnlyCalendar: .readOnlyCalendar
        case .invitation: .invitation
        case .linkedContent: .linkedContent
        case .projectNotInSpace: .projectNotInSpace
        }
    }
}

// MARK: - Spaces
extension CoreKit.ShareSpace {

    init(_ space: SharedSDK.ShareSpace) {
        self.init(id: space.id, name: space.name)
    }
}
