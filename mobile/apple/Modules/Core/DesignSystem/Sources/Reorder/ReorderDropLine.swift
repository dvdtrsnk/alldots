import SwiftUI

/// The line showing where rows being dragged go when the finger lifts.
public struct ReorderDropLine: View {

    // MARK: - Dependencies
    /// Where in the rows' space the line is.
    let top: CGFloat
    let leading: CGFloat
    let trailing: CGFloat
    /// A marked line starts with a small ring, as a drop inside a toggle of a note does.
    let marked: Bool

    // MARK: - Init
    public init(top: CGFloat, leading: CGFloat = 0, trailing: CGFloat = 0, marked: Bool = false) {
        self.top = top
        self.leading = leading
        self.trailing = trailing
        self.marked = marked
    }

    // MARK: - Body
    public var body: some View {
        HStack(spacing: 0) {
            if marked {
                Circle()
                    .strokeBorder(Theme.Colors.accent, lineWidth: 2.5)
                    .frame(width: 10, height: 10)
            }
            Capsule()
                .fill(Theme.Colors.accent)
                .frame(height: 3)
        }
        .frame(height: 10)
        .padding(.leading, leading)
        .padding(.trailing, trailing)
        .offset(y: top - 5)
            .animation(.snappy(duration: 0.2), value: top)
            .animation(.snappy(duration: 0.2), value: leading)
            .allowsHitTesting(false)
    }
}
