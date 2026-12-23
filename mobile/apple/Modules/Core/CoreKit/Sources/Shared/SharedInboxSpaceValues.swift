@preconcurrency internal import SharedSDK

// MARK: - Destination
extension CoreKit.InboxDestination {

    init(_ destination: SharedSDK.InboxDestinationState) {
        self.init(
            target: destination.target.map {
                CoreKit.InboxSpaceTarget(
                    spaceId: $0.spaceId,
                    spaceName: $0.spaceName,
                    project: CoreKit.ProjectRef($0.project)
                )
            },
            omitted: destination.omitted,
            omitsUnnamed: destination.omitsUnnamed
        )
    }
}

// MARK: - Choice
extension CoreKit.InboxDestinationPicker {

    @MainActor
    init(_ picker: SharedSDK.InboxDestinationPicker) {
        self.init(
            cardId: picker.cardId,
            spaces: picker.spaces.map(CoreKit.ShareSpace.init),
            spaceId: picker.spaceId,
            projects: picker.projects.map(CoreKit.ProjectRef.init),
            projectsPhase: SharedItemDetailsScreenModel.choices(picker.projectsPhase)
        )
    }
}

// MARK: - Refusals
extension SharedSDK.InboxSpaceRefusal {

    /// The Swift value of the reason the server gave, case by case, so that a new Kotlin case fails the build here.
    var refusal: CoreKit.InboxSpaceRefusal {
        switch self {
        case .notFound: .notFound
        case .notOwner: .notOwner
        case .projectUnavailable: .projectUnavailable
        case .moduleOff: .moduleOff
        case .notForSpace: .notForSpace
        case .projectHasCompany: .projectHasCompany
        case .cardChanged: .cardChanged
        }
    }
}

// MARK: - Captured items
extension SharedSDK.InboxItemRefusal {

    var refusal: CoreKit.InboxItemRefusal {
        switch self {
        case .cardInSpace: .cardInSpace
        case .cardEnteringSpace: .cardEnteringSpace
        }
    }
}
