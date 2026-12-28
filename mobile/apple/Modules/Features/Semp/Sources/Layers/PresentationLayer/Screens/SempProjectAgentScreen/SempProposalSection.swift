import CoreKit
import DesignSystem
import SwiftUI

/// The instructions somebody else wrote while the project was shared, shown as plain text until the person accepts or
/// discards them. Accepting replaces all four parts, so neither answer is offered while a part is half typed.
struct SempProposalSection: View {

    // MARK: - Dependencies
    let proposal: SempProposedText
    let isAnswering: Bool
    let isBlocked: Bool
    let answer: (Bool) -> Void

    // MARK: - Body
    var body: some View {
        Section {
            Text(verbatim: author).font(.footnote).foregroundStyle(.secondary)
            Text(verbatim: proposal.text).textSelection(.enabled)
            answers
        } header: {
            Text("semp.agent.proposal.title", bundle: .module)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier(SempIdentifiers.proposal)
        } footer: {
            Text(isBlocked ? "semp.agent.proposal.blocked" : "semp.agent.proposal.footer", bundle: .module)
        }
    }

    /// Whether an answer can be given now.
    var offersAnswer: Bool { !isAnswering && !isBlocked }

    /// Passes the answer on while one can be given.
    func decide(accept: Bool) {
        if offersAnswer { answer(accept) }
    }

    /// The section of what `state` proposes; nil while nothing is proposed.
    static func of(
        _ state: SempProjectAgentState,
        isBlocked: Bool,
        answer: @escaping (Bool) -> Void
    ) -> SempProposalSection? {
        state.proposed.map {
            SempProposalSection(
                proposal: $0,
                isAnswering: state.answeringProposal,
                isBlocked: isBlocked,
                answer: answer
            )
        }
    }
}

// MARK: - Subviews
private extension SempProposalSection {

    var author: String {
        guard let name = proposal.savedByName else {
            return String(localized: "semp.agent.proposal.byUnknown", bundle: .module)
        }
        let format = String(localized: "semp.agent.proposal.by", bundle: .module)
        return String(format: format, locale: .current, name)
    }

    var answers: some View {
        HStack(spacing: Theme.Spacing.small) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: Theme.Spacing.small) { buttons }
                VStack(alignment: .leading, spacing: Theme.Spacing.small) { buttons }
            }
            if isAnswering { ProgressView().controlSize(.small) }
        }
        .disabled(!offersAnswer)
    }

    @ViewBuilder var buttons: some View {
        Button { decide(accept: false) } label: { Text("semp.agent.proposal.discard", bundle: .module) }
            .buttonStyle(.bordered)
            .accessibilityIdentifier(SempIdentifiers.proposalDiscard)
        Button { decide(accept: true) } label: { Text("semp.agent.proposal.accept", bundle: .module) }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier(SempIdentifiers.proposalAccept)
    }
}

// MARK: - Preview
#Preview {
    List {
        SempProposalSection(
            proposal: SempProposedText(text: "## Účel\nPomáhat s domácností.", savedByName: "Lucie"),
            isAnswering: false,
            isBlocked: false,
            answer: { _ in }
        )
    }
}
