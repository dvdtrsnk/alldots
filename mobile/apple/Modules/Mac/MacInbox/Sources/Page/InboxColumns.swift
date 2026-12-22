import MacKit
import SwiftUI

/// How wide the list is beside the card. In a narrow place, such as the panel at the side, the two take turns.
struct InboxColumns: Equatable {

    // MARK: - Limits
    static let listRange: ClosedRange<CGFloat> = 220...460
    static let listDefault: CGFloat = 330
    static let detailMinimum: CGFloat = 330

    // MARK: - Properties
    /// nil when the list and the card take turns.
    let list: CGFloat?

    // MARK: - Init
    /// `listWidth` is what the person dragged the list to.
    init(width: CGFloat, listWidth: CGFloat) {
        guard width >= Self.listRange.lowerBound + Self.detailMinimum else {
            list = nil
            return
        }
        list = min(Self.clamped(listWidth), width - Self.detailMinimum)
    }

    static func clamped(_ width: CGFloat) -> CGFloat {
        min(max(width, listRange.lowerBound), listRange.upperBound)
    }
}

/// The line between the list and the card. Dragging it changes the width of the list; a double click brings the
/// standard width back.
struct InboxColumnDivider: View {

    // MARK: - Dependencies
    @Binding var width: Double
    /// The width the drag began with.
    @State private var start: CGFloat?

    // MARK: - Body
    var body: some View {
        Rectangle()
            .fill(MacColors.separator)
            .frame(width: 1)
            .overlay {
                Color.clear
                    .frame(width: 9)
                    .contentShape(.rect)
                    .pointerStyle(.columnResize)
                    .gesture(drag)
                    .onTapGesture(count: 2) { width = InboxColumns.listDefault }
            }
            .zIndex(1)
            .accessibilityHidden(true)
    }

    private var drag: some Gesture {
        DragGesture(minimumDistance: 1, coordinateSpace: .global)
            .onChanged { value in
                let start = start ?? InboxColumns.clamped(width)
                self.start = start
                width = InboxColumns.clamped(start + value.translation.width)
            }
            .onEnded { _ in start = nil }
    }
}
