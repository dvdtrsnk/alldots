import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The bar under a card: where it is in the list, why it cannot be approved yet, and the two decisions with their keys.
struct InboxDecisionBar: View {

    // MARK: - Dependencies
    let card: InboxCard
    let content: InboxContent
    @ObservedObject var desk: InboxDesk
    @ObservedObject var drafts: InboxDrafts
    @State private var margin = InboxCardPane.margin(in: .infinity)

    // MARK: - Body
    var body: some View {
        HStack(spacing: 8) {
            if let position = desk.position {
                Text(verbatim: inboxText("inbox.position", position.index, position.count))
                    .font(MacTypography.caption)
                    .monospacedDigit()
                    .foregroundStyle(.tertiary)
                    .fixedSize()
            }
            Spacer(minLength: 4)
            if let missing {
                Text(verbatim: missing)
                    .font(MacTypography.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .multilineTextAlignment(.trailing)
                    .help(missing)
            }
            Button { desk.decide(approve: false) } label: { InboxKeyLabel(title: card.type.rejectTitle, key: "⌫") }
                .macButton(.second())
                .disabled(content.busy)
                .accessibilityIdentifier(MacInboxIdentifiers.reject)
            Button { desk.decide(approve: true) } label: { InboxKeyLabel(title: card.type.approveTitle, key: "⏎") }
                .macButton(.primary)
                .disabled(!isReady)
                .accessibilityIdentifier(MacInboxIdentifiers.approve)
        }
        .frame(minHeight: Self.height)
        // In line with the content of the card.
        .frame(maxWidth: InboxCardPane.width)
        .padding(.horizontal, margin)
        .frame(maxWidth: .infinity)
        .onGeometryChange(for: CGFloat.self) { InboxCardPane.margin(in: $0.size.width) } action: { margin = $0 }
    }

    // MARK: - Constants
    static let height: CGFloat = 48

    // MARK: - Private
    /// What is being typed may be the value that is missing; the decision takes it before it judges.
    private var isReady: Bool {
        guard !content.busy else { return false }
        return card.approvable == .ready || card.approvable == .missingFields && drafts.hasDraft(in: card.id)
    }

    private var missing: String? {
        guard card.approvable == .missingFields, card.type != .clarify, !card.missing.isEmpty else { return nil }
        return inboxText("inbox.missing", card.missing.map(\.title).joined(separator: ", "))
    }
}
