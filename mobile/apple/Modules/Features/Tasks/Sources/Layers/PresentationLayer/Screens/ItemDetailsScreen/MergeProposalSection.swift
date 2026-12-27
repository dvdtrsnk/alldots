import CoreKit
import DesignSystem
import SwiftUI

/// The offer to merge a personal event into an event of a space that looks like it. Merging asks first, because the
/// event leaves the personal calendar in Alldots; keeping the two apart does not.
struct MergeProposalSection: View {

    // MARK: - Dependencies
    let proposal: MergeProposal
    /// A merge is under way, which leaves nothing else to decide.
    let merging: Bool
    let send: (ItemDetailsAction) -> Void

    // MARK: - State
    @State private var confirming = false

    // MARK: - Body
    var body: some View {
        Section {
            Text(String(
                format: String(localized: "details.merge.looksLike", bundle: .module),
                locale: .current,
                proposal.spaceEventName,
                proposal.spaceName
            ))
            .accessibilityIdentifier(TasksIdentifiers.mergeProposal)
            acceptButton
            Button { send(.dismissMerge(proposalId: proposal.id)) } label: {
                Text("details.merge.dismiss", bundle: .module)
            }
            .listRowButton()
            .accessibilityIdentifier(TasksIdentifiers.mergeDismiss)
        }
        .disabled(merging)
    }
}

// MARK: - Subviews
private extension MergeProposalSection {

    var acceptButton: some View {
        Button { confirming = true } label: {
            Text("details.merge.accept", bundle: .module)
        }
        .listRowButton()
        .accessibilityIdentifier(TasksIdentifiers.mergeAccept)
        .confirmationDialog(
            Text("details.merge.confirm.title", bundle: .module),
            isPresented: $confirming,
            titleVisibility: .visible
        ) {
            Button { send(.acceptMerge(proposalId: proposal.id)) } label: {
                Text("details.merge.accept", bundle: .module)
            }
        } message: {
            Text("details.merge.confirm.message", bundle: .module)
        }
        .holdsScreen(confirming)
    }
}

// MARK: - Preview
#Preview("Merge proposal") {
    List {
        MergeProposalSection(
            proposal: MergeProposal(id: "m1", spaceName: "Family", spaceEventName: "Dentist"),
            merging: false,
            send: { _ in }
        )
    }
}
