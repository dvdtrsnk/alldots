import DesignSystem
import SwiftUI

// MARK: - Cards
extension JournalPageView {

    func section<Content: View>(
        _ title: Text,
        count: Int? = nil,
        collapsing: JournalSectionCollapsing? = nil,
        @ViewBuilder content: () -> Content
    ) -> some View {
        section(title, count: count, collapsing: collapsing, trailing: { EmptyView() }, content: content)
    }

    /// A section of the day: its heading with a count and an action, then its rows, straight on the page. With
    /// `collapsing`, the heading opens and closes the rows with the week's chevron, and they are open or closed by
    /// default as it says.
    func section<Trailing: View, Content: View>(
        _ title: Text,
        count: Int? = nil,
        collapsing: JournalSectionCollapsing? = nil,
        @ViewBuilder trailing: () -> Trailing,
        @ViewBuilder content: () -> Content
    ) -> some View {
        let isOpen = collapsing.map { flippedSections.contains($0.key) != $0.openByDefault } ?? true
        return VStack(alignment: .leading, spacing: Theme.Spacing.medium) {
            HStack(spacing: Theme.Spacing.small) {
                if let collapsing {
                    Button { toggle(collapsing.key) } label: {
                        HStack(spacing: Theme.Spacing.medium) {
                            chevron(isOpen: isOpen)
                            heading(title, count: count)
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityValue(
                        Text(isOpen ? "journal.week.expanded" : "journal.week.collapsed", bundle: .module)
                    )
                    .accessibilityIdentifier(collapsing.identifier)
                } else {
                    heading(title, count: count)
                }
                Spacer(minLength: 0)
                trailing()
            }
            if isOpen { content() }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The title of a section and the count beside it.
    func heading(_ title: Text, count: Int?) -> some View {
        HStack(spacing: Theme.Spacing.small) {
            title.font(.title2.weight(.bold)).tracking(-0.3)
            if let count {
                Text(String(count))
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 9)
                    .padding(.vertical, 3)
                    .background(Theme.Colors.secondaryText.opacity(0.14), in: .capsule)
            }
        }
    }

    /// Flips the open state of the week, quarter or section `key` from what the page shows by default, animated as a
    /// toggle of a note opens and closes, and tells the screen, for the haptic.
    func toggle(_ key: String) {
        onFold()
        withAnimation(.snappy(duration: 0.25)) {
            if flippedSections.contains(key) {
                flippedSections.remove(key)
            } else {
                flippedSections.insert(key)
            }
        }
    }

    /// The chevron that opens and closes a section, a week or a quarter: pointing right when closed, down when open.
    func chevron(isOpen: Bool) -> some View {
        Image(systemName: "chevron.right")
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Theme.Colors.secondaryText)
            .rotationEffect(.degrees(isOpen ? 90 : 0))
    }

    /// A period's own note, straight on the page.
    func card<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.small) { content() }
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The line between two rows of a section, from under the rows' text to the edge of the screen.
    var rowDivider: some View {
        Divider().padding(.leading, 26).padding(.trailing, -JournalPageView.margin)
    }
}

/// How a section of the day opens and closes: the key it is flipped by in `flippedSections`, the identifier of its
/// heading, and whether it is open until the person closes it.
struct JournalSectionCollapsing {

    let key: String
    let identifier: String
    var openByDefault = false
}
