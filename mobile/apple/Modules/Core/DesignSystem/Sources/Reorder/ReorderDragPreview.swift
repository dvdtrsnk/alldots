import SwiftUI

/// The rows being dragged, lifted under the finger: the first one as it looks in its place and, for several, how many
/// there are.
public struct ReorderDragPreview<Content: View>: View {

    // MARK: - Dependencies
    let count: Int
    /// The width of the space the rows are shown in.
    let width: CGFloat
    let content: Content

    // MARK: - Init
    public init(count: Int = 1, width: CGFloat, @ViewBuilder content: () -> Content) {
        self.count = count
        self.width = width
        self.content = content()
    }

    // MARK: - Body
    public var body: some View {
        HStack(alignment: .top, spacing: Theme.Spacing.small) {
            content.frame(maxWidth: .infinity, alignment: .leading)
            if count > 1 {
                Text(verbatim: "\(count)")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Theme.Colors.accent, in: .capsule)
            }
        }
        .padding(.horizontal, Theme.Spacing.medium)
        .padding(.vertical, Theme.Spacing.small)
        .frame(width: max(width - 2 * Theme.Spacing.small, 0), alignment: .leading)
        .background(Theme.Colors.card.opacity(0.45), in: .rect(cornerRadius: 8))
        .shadow(color: .black.opacity(0.12), radius: 12, y: 4)
        .opacity(0.85)
        .offset(x: Theme.Spacing.small)
        .allowsHitTesting(false)
    }
}
