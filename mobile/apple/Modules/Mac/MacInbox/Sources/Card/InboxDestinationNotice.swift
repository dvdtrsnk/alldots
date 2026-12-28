import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// For a card that goes into a shared project, what the people of the project will see, with the values the card itself
/// does not show, and which values of the card stay behind. A refused confirmation says here why, also when the card
/// has no destination any more.
struct InboxDestinationNotice: View {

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
private extension InboxDestinationNotice {

    var waiting: some View {
        HStack(spacing: MacMetrics.Spacing.small) {
            ProgressView().controlSize(.small)
            Text("inbox.destination.confirming", bundle: .module)
        }
        .font(MacTypography.caption)
        .foregroundStyle(.secondary)
        .accessibilityElement(children: .combine)
    }

    func notice(_ destination: InboxDestination) -> some View {
        VStack(alignment: .leading, spacing: MacMetrics.Spacing.small) {
            Text(verbatim: destination.target.sharedText)
                .accessibilityIdentifier(MacInboxIdentifiers.destinationShared)
            if let shared = destination.shared { list(shared) }
            if let omitted = destination.omittedText { Text(verbatim: omitted) }
        }
        .font(MacTypography.caption)
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
    }

    func list(_ shared: InboxSharedContent) -> some View {
        VStack(alignment: .leading, spacing: MacMetrics.Spacing.small) {
            ForEach(shared.values, content: value)
            ForEach(Array(shared.items.enumerated()), id: \.offset) { _, item in
                VStack(alignment: .leading, spacing: MacMetrics.Spacing.small) {
                    Text(verbatim: item.title).fontWeight(.semibold).foregroundStyle(.primary)
                    ForEach(item.values, content: value)
                }
            }
            if shared.hasUnnamed { Text("inbox.destination.omitted.others", bundle: .module) }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 8))
        .accessibilityElement(children: .contain)
    }

    func value(_ value: InboxSharedValue) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: value.label)
            if let text = InboxFormatting.text(for: value.content) {
                Text(verbatim: text).foregroundStyle(.primary).textSelection(.enabled)
            }
        }
        .accessibilityElement(children: .combine)
    }

    func refused(_ refusal: InboxSpaceRefusal) -> some View {
        HStack(alignment: .top, spacing: MacMetrics.Spacing.small) {
            Image(systemName: "exclamationmark.triangle").accessibilityHidden(true)
            Text(verbatim: refusal.message).fixedSize(horizontal: false, vertical: true)
        }
        .font(MacTypography.body)
        .foregroundStyle(Theme.Colors.destructive)
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.Colors.destructive.opacity(0.08), in: .rect(cornerRadius: 8))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(MacInboxIdentifiers.destinationRefusal)
    }
}

// MARK: - Preview
#Preview("A shared project") {
    InboxDestinationNotice(card: .previewHeadedForProject).padding().frame(width: 520)
}

#Preview("Refused") {
    InboxDestinationNotice(card: InboxCard(id: "refused", type: .task, refusal: .projectUnavailable))
        .padding()
        .frame(width: 520)
}

private extension InboxCard {

    static let previewHeadedForProject = InboxCard(
        id: "headed",
        type: .task,
        destination: InboxDestination(
            target: InboxSpaceTarget(
                spaceId: "s",
                spaceName: "Cottage",
                project: ProjectRef(id: "p", title: "Cottage")
            ),
            omitted: ["People", "Tags"],
            shared: InboxSharedContent(
                values: [InboxSharedValue(key: "description", label: "Description", content: .text("Bring a ladder."))],
                items: [InboxSharedItem(name: "Jana", database: "People")],
                hasUnnamed: true
            )
        )
    )
}
