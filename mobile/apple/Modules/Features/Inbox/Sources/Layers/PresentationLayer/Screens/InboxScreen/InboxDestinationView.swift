import CoreKit
import DesignSystem
import SwiftUI

/// For a card that goes into a shared project, what its members will see, with the values the card itself does not show,
/// and which values of the card stay behind. A refused confirmation says here why, also when the card cannot go into a
/// space any more.
struct InboxDestinationView: View {

    // MARK: - Dependencies
    let card: InboxCard

    // MARK: - Body
    var body: some View {
        if let destination = card.destination { notice(destination) }
        if let refusal = card.refusal { refused(refusal) }
        if card.confirming { waiting }
    }
}

// MARK: - Subviews
private extension InboxDestinationView {

    var waiting: some View {
        HStack(spacing: Theme.Spacing.small) {
            ProgressView()
            Text("inbox.card.confirming", bundle: .module)
        }
        .font(.footnote)
        .foregroundStyle(Theme.Colors.secondaryText)
        .padding(.horizontal, 2)
        .accessibilityElement(children: .combine)
    }

    func notice(_ destination: InboxDestination) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            Text(destination.target.sharedText)
                .accessibilityIdentifier(InboxIdentifiers.destinationNotice)
            if let shared = destination.shared { list(shared) }
            if let omitted = destination.omittedText { Text(omitted) }
        }
        .font(.footnote)
        .foregroundStyle(Theme.Colors.secondaryText)
        .padding(.horizontal, 2)
    }

    func list(_ shared: InboxSharedContent) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            ForEach(shared.values, content: value)
            ForEach(Array(shared.items.enumerated()), id: \.offset) { _, item in
                VStack(alignment: .leading, spacing: Theme.Spacing.small) {
                    Text(verbatim: item.title).fontWeight(.semibold).foregroundStyle(.primary)
                    ForEach(item.values, content: value)
                }
            }
            if shared.hasUnnamed { Text("inbox.destination.omitted.others", bundle: .module) }
        }
        .padding(Theme.Spacing.small + 2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.Colors.groupedBackground.opacity(0.6), in: .rect(cornerRadius: 16))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(InboxIdentifiers.destinationShared)
    }

    func value(_ value: InboxSharedValue) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: value.label)
            if let text = InboxFormatting.text(for: value.content) {
                Text(verbatim: text).foregroundStyle(.primary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    func refused(_ refusal: InboxSpaceRefusal) -> some View {
        HStack(alignment: .top, spacing: Theme.Spacing.small) {
            Image(systemName: "exclamationmark.triangle").accessibilityHidden(true)
            Text(refusal.message).font(.subheadline)
        }
        .foregroundStyle(Theme.Colors.destructive)
        .padding(Theme.Spacing.small + 2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.Colors.destructive.opacity(0.08), in: .rect(cornerRadius: 16))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(InboxIdentifiers.destinationRefusal)
    }
}

// MARK: - Preview
#Preview("A shared project") {
    InboxDestinationView(card: InboxPreviewData.headedForSpace).padding()
}

#Preview("Refused") {
    InboxDestinationView(card: InboxPreviewData.refused).padding()
}
