import SwiftUI

/// The line between two columns. Dragging it changes the width of the column before it; a double click brings the
/// standard width back.
struct MailColumnDivider: View {

    // MARK: - Dependencies
    @Binding var width: Double
    let range: ClosedRange<CGFloat>
    let standard: CGFloat
    /// The width the drag began with.
    @State private var start: Double?

    // MARK: - Body
    var body: some View {
        Divider()
            .overlay {
                Color.clear
                    .frame(width: 9)
                    .contentShape(.rect)
                    .pointerStyle(.columnResize)
                    .gesture(drag)
                    .onTapGesture(count: 2) { width = standard }
            }
            .zIndex(1)
            .accessibilityHidden(true)
    }

    private var drag: some Gesture {
        DragGesture(minimumDistance: 1, coordinateSpace: .global)
            .onChanged { value in
                let start = start ?? Double(CGFloat(width).clamped(to: range))
                self.start = start
                width = Double(CGFloat(start + value.translation.width).clamped(to: range))
            }
            .onEnded { _ in start = nil }
    }
}
