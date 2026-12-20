import DesignSystem
import SwiftUI

/// The heading of a section of a project's page, as the diary's sections have it: a bold title with an optional count.
struct ProjectHeading: View {

    // MARK: - Dependencies
    let title: LocalizedStringKey
    var count: Int?

    /// The room of the chevron before a heading, whichever chevron it is, so every title starts at the same place.
    static let chevronWidth: CGFloat = 26

    // MARK: - Body
    var body: some View {
        HStack(spacing: Theme.Spacing.small) {
            Text(title, bundle: .module).font(.title2.weight(.bold)).tracking(-0.3)
            if let count {
                Text(String(count))
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 9)
                    .padding(.vertical, 3)
                    .background(Theme.Colors.secondaryText.opacity(0.14), in: .capsule)
            }
        }
    }
}

/// A section of a project's page that its heading opens and closes with the diary's chevron, its rows straight on the
/// page without a card.
struct ProjectSection<Content: View>: View {

    // MARK: - Dependencies
    let title: LocalizedStringKey
    var count: Int?
    @Binding var isOpen: Bool
    let identifier: String
    @ViewBuilder let content: Content

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.medium) {
            Button {
                withAnimation(.snappy(duration: 0.25)) { isOpen.toggle() }
            } label: {
                HStack(spacing: Theme.Spacing.medium) {
                    Image(systemName: "chevron.right")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.Colors.secondaryText)
                        .rotationEffect(.degrees(isOpen ? 90 : 0))
                        .frame(width: ProjectHeading.chevronWidth, alignment: .leading)
                    ProjectHeading(title: title, count: count)
                    Spacer(minLength: 0)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityValue(
                Text(isOpen ? "project.section.expanded" : "project.section.collapsed", bundle: .module)
            )
            .accessibilityIdentifier(identifier)
            if isOpen { content }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The heading of a section that leads to a screen of its own: two chevrons in the place of the open and close one.
struct ProjectLinkHeading: View {

    // MARK: - Dependencies
    let title: LocalizedStringKey
    let identifier: String
    let open: () -> Void

    // MARK: - Body
    var body: some View {
        Button(action: open) {
            HStack(spacing: Theme.Spacing.medium) {
                Image(systemName: "chevron.right.2")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.Colors.secondaryText)
                    .frame(width: ProjectHeading.chevronWidth, alignment: .leading)
                ProjectHeading(title: title)
                Spacer(minLength: 0)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier(identifier)
    }
}
