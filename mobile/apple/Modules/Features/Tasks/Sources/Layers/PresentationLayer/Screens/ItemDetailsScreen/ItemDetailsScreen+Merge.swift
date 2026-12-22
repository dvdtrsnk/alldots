import CoreKit
import SwiftUI

// MARK: - Sections
extension ItemDetailsScreen {

    /// One offer per event of a space the event looks like.
    var mergeSections: some View {
        ForEach(state.merge.proposals) { proposal in
            MergeProposalSection(proposal: proposal, merging: state.merge.merging, send: viewModel.send)
        }
    }
}

// MARK: - Refusal
extension View {

    /// Tells why the server refused to merge the event, until the person closes the message.
    func mergeRefusalAlert(_ refusal: EventMergeRefusal?, send: @escaping (ItemDetailsAction) -> Void) -> some View {
        alert(
            Text("details.merge.refusal.title", bundle: .module),
            isPresented: Binding(
                get: { refusal != nil },
                set: { if !$0 { send(.dismissMergeRefusal) } }
            ),
            actions: {
                Button(role: .cancel) { send(.dismissMergeRefusal) } label: {
                    Text("tasks.notice.ok", bundle: .module)
                }
            },
            message: { Text(refusal?.message ?? "") }
        )
    }
}

// MARK: - Copy
extension EventMergeRefusal {

    /// What the person is told when the server refused to merge the event.
    var message: String {
        switch self {
        case .linkedContent: String(localized: "details.merge.refusal.linkedContent", bundle: .module)
        case .spaceEventGone: String(localized: "details.merge.refusal.spaceEventGone", bundle: .module)
        case .notPairable: String(localized: "details.merge.refusal.notPairable", bundle: .module)
        }
    }
}
