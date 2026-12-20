import DesignSystem
import SwiftUI

/// The heading of a section of a project's page, as the diary's sections have it: a bold title with an optional count.
struct ProjectHeading: View {

    // MARK: - Dependencies
    let title: Text
    var count: Int?
    var isMinor = false
    var isGroup = false
    var isDimmed = false

    // MARK: - Init
    init(title: LocalizedStringKey, count: Int? = nil, isGroup: Bool = false) {
        self.init(text: Text(title, bundle: .module), count: count, isMinor: false, isGroup: isGroup)
    }

    init(verbatim title: String, count: Int? = nil, isMinor: Bool = false, isDimmed: Bool = false) {
        self.init(text: Text(verbatim: title), count: count, isMinor: isMinor, isDimmed: isDimmed)
    }

    private init(text: Text, count: Int?, isMinor: Bool, isGroup: Bool = false, isDimmed: Bool = false) {
        title = text
        self.count = count
        self.isMinor = isMinor
        self.isGroup = isGroup
        self.isDimmed = isDimmed
    }

    /// The main sections have the diary's heading, what they lead to a smaller one and a group inside a section the
    /// smallest.
    private var font: Font {
        if isGroup { return .subheadline.weight(.bold) }
        return isMinor ? .headline.weight(.bold) : .title2.weight(.bold)
    }

    // MARK: - Body
    var body: some View {
        HStack(spacing: Theme.Spacing.small) {
            title
                .font(font)
                .tracking(-0.3)
                .foregroundStyle(isDimmed ? Theme.Colors.secondaryText : Color.primary)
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
    /// A group inside another section, with the smallest heading.
    var isGroup = false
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
                    ProjectHeading(title: title, count: count, isGroup: isGroup)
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

/// The heading of what leads to a screen of its own: two chevrons in the place of the open and close one.
struct ProjectLinkHeading: View {

    // MARK: - Dependencies
    let heading: ProjectHeading
    let identifier: String
    let open: () -> Void

    // MARK: - Init
    init(title: LocalizedStringKey, identifier: String, open: @escaping () -> Void) {
        self.init(heading: ProjectHeading(title: title), identifier: identifier, open: open)
    }

    init(heading: ProjectHeading, identifier: String, open: @escaping () -> Void) {
        self.heading = heading
        self.identifier = identifier
        self.open = open
    }

    // MARK: - Body
    var body: some View {
        Button(action: open) {
            HStack(spacing: Theme.Spacing.medium) {
                ChevronSlot(symbol: "chevron.right.2")
                heading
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
