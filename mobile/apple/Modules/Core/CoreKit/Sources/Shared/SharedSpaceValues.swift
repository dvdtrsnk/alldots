@preconcurrency internal import SharedSDK

// MARK: - Roles
extension SharedSDK.SpaceRole {

    /// The Swift value of the role, case by case, so that a new Kotlin case fails the build here.
    var role: CoreKit.SpaceRole {
        switch self {
        case .owner: .owner
        case .editor: .editor
        case .viewer: .viewer
        }
    }
}

// MARK: - Kotlin values
extension CoreKit.SpaceRole {

    /// The Kotlin value of the role, case by case.
    var shared: SharedSDK.SpaceRole {
        switch self {
        case .owner: .owner
        case .editor: .editor
        case .viewer: .viewer
        }
    }
}

// MARK: - Refusals
extension SharedSDK.SpaceRefusal {

    /// The Swift value of the reason the server gave, case by case, so that a new Kotlin case fails the build here.
    var refusal: CoreKit.SpaceRefusal {
        switch self {
        case .notFound: .notFound
        case .ownerRequired: .ownerRequired
        case .ownerCannotLeave: .ownerCannotLeave
        case .memberIsOwner: .memberIsOwner
        case .rateLimited: .rateLimited
        case .validationFailed: .validationFailed
        case .transferRunning: .transferRunning
        }
    }
}

// MARK: - Failures
extension CoreKit.SpaceFailure {

    init(_ failure: SharedSDK.SpaceFailure) {
        self.init(kind: failure.kind.map(CoreKit.FailureKind.init), refusal: failure.refusal?.refusal)
    }
}
