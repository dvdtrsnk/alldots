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

// MARK: - State
extension CoreKit.EventSharingState {

    @MainActor
    init(_ state: SharedSDK.ItemDetailsState) {
        self.init(
            canShare: state.canShare,
            spaces: state.shareSpaces.map(CoreKit.ShareSpace.init),
            projectsSpaceId: state.shareProjectsSpaceId,
            projects: state.shareProjects.map(CoreKit.ProjectRef.init),
            projectsPhase: SharedItemDetailsScreenModel.choices(state.shareProjectsPhase),
            saving: state.sharing,
            refusal: state.shareRefusal?.refusal
        )
    }
}
