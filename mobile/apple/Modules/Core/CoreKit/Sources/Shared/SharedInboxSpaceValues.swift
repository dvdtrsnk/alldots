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
            omitsUnnamed: destination.omitsUnnamed,
            shared: destination.shared.map(CoreKit.InboxSharedContent.init)
        )
    }
}

// MARK: - Shared content
extension CoreKit.InboxSharedContent {

    init(_ content: SharedSDK.InboxSharedContent) {
        self.init(
            values: content.values.map(CoreKit.InboxSharedValue.init),
            items: content.items.map {
                CoreKit.InboxSharedItem(
                    name: $0.name,
                    database: $0.database,
                    values: $0.values.map(CoreKit.InboxSharedValue.init)
                )
            },
            hasUnnamed: content.hasUnnamed
        )
    }
}

// MARK: - Shared values
extension CoreKit.InboxSharedValue {

    init(_ value: SharedSDK.InboxSharedValue) {
        self.init(key: value.key, label: value.label, content: CoreKit.FieldContent(value.content))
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
