import MacKit
import SwiftUI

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
