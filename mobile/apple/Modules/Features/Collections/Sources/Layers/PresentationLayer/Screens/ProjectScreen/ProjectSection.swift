import DesignSystem
import SwiftUI

/// The heading of a section of a project's page, as the diary's sections have it: a bold title with an optional count.
struct ProjectHeading: View {

    // MARK: - Dependencies
    let title: LocalizedStringKey
    var count: Int?
    var isMinor = false

    // MARK: - Body
    var body: some View {
        HStack(spacing: Theme.Spacing.small) {
            Text(title, bundle: .module).font(isMinor ? .headline.weight(.bold) : .title2.weight(.bold)).tracking(-0.3)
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
    /// A section inside the page's main flow, with a smaller heading than the main ones.
    var isMinor = false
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
                    ChevronSlot(symbol: "chevron.right", rotation: .degrees(isOpen ? 90 : 0))
                    ProjectHeading(title: title, count: count, isMinor: isMinor)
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
                ChevronSlot(symbol: "chevron.right.2")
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

/// The chevron before a heading, in the room of the diary's single one whichever chevron it is, so the gap to the title
/// is the diary's and every title starts at the same place.
private struct ChevronSlot: View {

    // MARK: - Dependencies
    let symbol: String
    var rotation: Angle = .zero

    // MARK: - Body
    var body: some View {
        chevron("chevron.right")
            .hidden()
            .overlay(alignment: .leading) { chevron(symbol).rotationEffect(rotation) }
    }

    private func chevron(_ name: String) -> some View {
        Image(systemName: name)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Theme.Colors.secondaryText)
    }
}

/// A group of rows on a rounded card, the way the overview groups its rows; `Divider`s between rows start under the
/// text of `RowTile` rows.
struct ProjectCard<Content: View>: View {

    // MARK: - Dependencies
    @ViewBuilder let content: Content

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) { content }
            .background(Theme.Colors.groupedBackground, in: .rect(cornerRadius: Theme.Radius.card, style: .continuous))
    }
}

/// The colored tile with a white symbol the overview gives each of its rows.
struct RowTile: View {

    // MARK: - Dependencies
    let symbol: String
    let color: Color

    /// The room the tile and its gap take, where the text of its row begins.
    static let textInset: CGFloat = Theme.Spacing.medium + 30 + Theme.Spacing.medium

    // MARK: - Body
    var body: some View {
        Image(systemName: symbol)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.white)
            .frame(width: 30, height: 30)
            .background(color, in: .rect(cornerRadius: 8))
            .accessibilityHidden(true)
    }
}
