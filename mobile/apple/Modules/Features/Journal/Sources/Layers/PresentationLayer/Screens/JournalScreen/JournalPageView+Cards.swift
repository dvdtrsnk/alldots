import DesignSystem
import SwiftUI

// MARK: - Cards
extension JournalPageView {

    func section<Content: View>(
        _ title: Text,
        count: Int? = nil,
        @ViewBuilder content: () -> Content
    ) -> some View {
        section(title, count: count, trailing: { EmptyView() }, content: content)
    }

    /// A section of the day: its heading with a count and an action, then its rows, straight on the page.
    func section<Trailing: View, Content: View>(
        _ title: Text,
        count: Int? = nil,
        @ViewBuilder trailing: () -> Trailing,
        @ViewBuilder content: () -> Content
    ) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.medium) {
            HStack(spacing: Theme.Spacing.small) {
                title.font(.title2.weight(.bold)).tracking(-0.3)
                if let count {
                    Text(String(count))
                        .font(.subheadline.weight(.semibold))
                        .padding(.horizontal, 9)
                        .padding(.vertical, 3)
                        .background(Theme.Colors.secondaryText.opacity(0.14), in: .capsule)
                }
                Spacer(minLength: 0)
                trailing()
            }
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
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
