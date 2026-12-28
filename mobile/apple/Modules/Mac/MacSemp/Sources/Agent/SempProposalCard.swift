import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// Instructions that somebody else left for the agent while the project was shared, to be accepted or discarded. The
/// text is shown as it is written, whole.
struct SempProposalCard: View {

    // MARK: - Dependencies
    let proposal: SempProposedText
    let isAnswering: Bool
    let isBlocked: Bool
    /// Accepts (true) or discards the proposal.
    let answer: (Bool) -> Void

    // MARK: - Init
    init(proposal: SempProposedText, isAnswering: Bool, isBlocked: Bool, answer: @escaping (Bool) -> Void) {
        self.proposal = proposal
        self.isAnswering = isAnswering
        self.isBlocked = isBlocked
        self.answer = answer
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("semp.agent.proposal.title", bundle: .module)
                .font(MacTypography.body.weight(.semibold))
                .accessibilityAddTraits(.isHeader)
            Text(verbatim: author)
                .font(MacTypography.body)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            Text(verbatim: proposal.text)
                .font(MacTypography.body)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            HStack(spacing: 8) {
                Button { answer(true) } label: { Text("semp.agent.proposal.accept", bundle: .module) }
                    .macButton(.primary)
                    .accessibilityIdentifier(MacSempIdentifiers.proposalAccept)
                Button { answer(false) } label: { Text("semp.agent.proposal.discard", bundle: .module) }
                    .macButton(.second())
                    .accessibilityIdentifier(MacSempIdentifiers.proposalDiscard)
                if isAnswering { ProgressView().controlSize(.small) }
            }
            .disabled(isAnswering || isBlocked)
            Text(isBlocked ? "semp.agent.proposal.blocked" : "semp.agent.proposal.footer", bundle: .module)
                .font(MacTypography.caption)
                .foregroundStyle(.secondary)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .sempCard(tint: Theme.Colors.sempWaiting)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacSempIdentifiers.proposal)
    }

    private var author: String {
        guard let name = proposal.savedByName else {
            return String(localized: "semp.agent.proposal.byUnknown", bundle: .module)
        }
        return String(format: String(localized: "semp.agent.proposal.by", bundle: .module), locale: .current, name)
    }
}

// MARK: - Preview
#Preview {
    SempProposalCard(
        proposal: SempProposedText(text: "Keep the shopping list in the garden project.", savedByName: "Jana"),
        isAnswering: false,
        isBlocked: false
    ) { _ in }
    .padding()
    .frame(width: 520)
}
