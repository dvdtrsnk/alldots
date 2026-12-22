@preconcurrency internal import SharedSDK

// MARK: - Refusals
extension SharedSDK.EventMergeRefusal {

    /// The Swift value of the reason the server gave, case by case, so that a new Kotlin case fails the build here.
    var refusal: CoreKit.EventMergeRefusal {
        switch self {
        case .linkedContent: .linkedContent
        case .spaceEventGone: .spaceEventGone
        case .notPairable: .notPairable
        }
    }
}

// MARK: - Proposals
extension CoreKit.MergeProposal {

    init(_ proposal: SharedSDK.ItemMergeProposal) {
        self.init(id: proposal.id, spaceName: proposal.spaceName, spaceEventName: proposal.spaceEventName)
    }
}

// MARK: - State
extension CoreKit.EventMergeState {

    init(_ state: SharedSDK.ItemDetailsState) {
        self.init(
            proposals: state.mergeProposals.map(CoreKit.MergeProposal.init),
            merging: state.merging,
            refusal: state.mergeRefusal?.refusal
        )
    }
}
