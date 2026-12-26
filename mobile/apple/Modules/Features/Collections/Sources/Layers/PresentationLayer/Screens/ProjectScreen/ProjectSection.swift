import DesignSystem
import SwiftUI

/// How big a heading of a project's page is, the way the toggle headings of a note nest: each level is smaller than the
/// one it sits in and its content starts under the title of its heading.
enum ProjectHeadingLevel {

    case one
    case two
    case three

    // MARK: - Font
    var font: Font {
        switch self {
        case .one: .title2.weight(.bold)
        case .two: .title3.weight(.bold)
        case .three: .headline.weight(.bold)
        }
    }
}

/// The heading of a section of a project's page, as the diary's sections have it: a bold title with an optional count.
struct ProjectHeading: View {

    // MARK: - Dependencies
    let title: Text
    var count: Int?
    var level = ProjectHeadingLevel.one
    var isDimmed = false
    /// The project is the root of a shared one, which the mark of it says.
    var isShared = false

    // MARK: - Init
    init(title: LocalizedStringKey, count: Int? = nil, level: ProjectHeadingLevel = .one) {
        self.init(text: Text(title, bundle: .module), count: count, level: level)
    }

    init(
        verbatim title: String,
        count: Int? = nil,
        level: ProjectHeadingLevel,
        isDimmed: Bool = false,
        isShared: Bool = false
    ) {
        self.init(text: Text(verbatim: title), count: count, level: level, isDimmed: isDimmed)
        self.isShared = isShared
    }

    private init(text: Text, count: Int?, level: ProjectHeadingLevel, isDimmed: Bool = false) {
        title = text
        self.count = count
        self.level = level
        self.isDimmed = isDimmed
    }

    // MARK: - Body
    var body: some View {
        HStack(spacing: Theme.Spacing.small) {
            title
                .font(level.font)
                .tracking(-0.3)
                .foregroundStyle(isDimmed ? Theme.Colors.secondaryText : Color.primary)
            if isShared {
                SharedProjectMark().padding(.leading, 4 - Theme.Spacing.small)
            }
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

/// A section of a project's page that its heading opens and closes with the diary's chevron, its content straight on
/// the page without a card. The content of a section that holds headings starts under its title (`indentsContent`).
struct ProjectSection<Content: View>: View {

    // MARK: - Dependencies
    private let heading: ProjectHeading
    private let indentsContent: Bool
    @Binding private var isOpen: Bool
    private let identifier: String
    private let content: Content

    // MARK: - Init
    init(
        title: LocalizedStringKey,
        count: Int? = nil,
        level: ProjectHeadingLevel = .one,
        indentsContent: Bool = true,
        isOpen: Binding<Bool>,
        identifier: String,
        @ViewBuilder content: () -> Content
    ) {
        self.init(
            heading: ProjectHeading(title: title, count: count, level: level),
            indentsContent: indentsContent,
            isOpen: isOpen,
            identifier: identifier,
            content: content
        )
    }

    init(
        heading: ProjectHeading,
        indentsContent: Bool = true,
        isOpen: Binding<Bool>,
        identifier: String,
        @ViewBuilder content: () -> Content
    ) {
        self.heading = heading
        self.indentsContent = indentsContent
        _isOpen = isOpen
        self.identifier = identifier
        self.content = content()
    }

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.medium) {
            Button {
                withAnimation(.snappy(duration: 0.25)) { isOpen.toggle() }
            } label: {
                HStack(spacing: Theme.Spacing.medium) {
                    ChevronSlot(symbol: "chevron.right", rotation: .degrees(isOpen ? 90 : 0))
                    heading
                    Spacer(minLength: 0)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityValue(
                Text(isOpen ? "project.section.expanded" : "project.section.collapsed", bundle: .module)
            )
            .accessibilityIdentifier(identifier)
            if isOpen {
                if indentsContent {
                    HStack(alignment: .top, spacing: Theme.Spacing.medium) {
                        ChevronSlot(symbol: "chevron.right").hidden()
                        content.frame(maxWidth: .infinity, alignment: .leading)
                    }
                } else {
                    content
                }
            }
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
