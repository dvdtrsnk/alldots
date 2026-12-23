import CoreKit
import DesignSystem
import SwiftUI

/// Where a card goes: the row that opens the choice, and for a chosen space what its members will see, with the values
/// the card itself does not show, and which values of the card stay behind. A refused confirmation says here why, also
/// when the card cannot go into a space any more.
struct InboxDestinationView: View {

    // MARK: - Dependencies
    let card: InboxCard
    let send: (InboxAction) -> Void

    // MARK: - Body
    var body: some View {
        if let destination = card.destination { choice(destination) }
        if let refusal = card.refusal { refused(refusal) }
    }
}

// MARK: - Subviews
private extension InboxDestinationView {

    func choice(_ destination: InboxDestination) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) {
            row(destination.target)
            if let target = destination.target {
                Group {
                    Text(target.sharedText)
                    if let shared = destination.shared { list(shared) }
                    if let omitted = destination.omittedText { Text(omitted) }
                }
                .font(.footnote)
                .foregroundStyle(Theme.Colors.secondaryText)
                .padding(.horizontal, 2)
            }
        }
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

    func row(_ target: InboxSpaceTarget?) -> some View {
        Button {
            send(.openDestinations(cardId: card.id))
        } label: {
            HStack(spacing: Theme.Spacing.small) {
                Text("inbox.destination", bundle: .module).foregroundStyle(Theme.Colors.secondaryText)
                Spacer(minLength: 0)
                if card.confirming {
                    ProgressView().controlSize(.small)
                }
                VStack(alignment: .trailing, spacing: 2) {
                    if let target {
                        Label { Text(verbatim: target.spaceName) } icon: { Image(systemName: "person.2.fill") }
                        Text(verbatim: ProjectPath.text(target.project.path))
                            .font(.footnote)
                            .foregroundStyle(Theme.Colors.secondaryText)
                    } else {
                        Text("inbox.destination.personal", bundle: .module)
                    }
                }
                .lineLimit(1)
                Image(systemName: "chevron.up.chevron.down").font(.caption2).foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, Theme.Spacing.small)
            .frame(minHeight: Theme.Layout.rowHeight)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .background(Theme.Colors.groupedBackground.opacity(0.6), in: .rect(cornerRadius: 16))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("inbox.destination", bundle: .module))
        .accessibilityValue(Text(accessibilityValue(target)))
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier(InboxIdentifiers.destination)
    }

    func accessibilityValue(_ target: InboxSpaceTarget?) -> String {
        if card.confirming { return String(localized: "inbox.destination.confirming", bundle: .module) }
        guard let target else { return String(localized: "inbox.destination.personal", bundle: .module) }
        return ([target.spaceName] + target.project.path).joined(separator: ", ")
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
#Preview("Personal") {
    InboxDestinationView(card: InboxPreviewData.shareable, send: { _ in }).padding()
}

#Preview("A space") {
    InboxDestinationView(card: InboxPreviewData.headedForSpace, send: { _ in }).padding()
}

#Preview("Refused") {
    InboxDestinationView(card: InboxPreviewData.refused, send: { _ in }).padding()
}
