import SwiftUI

/// Reads two fingers zooming the month: how far apart they are vertically, at any angle, and where their middle is.
/// Unlike the day's pinch it takes fingers side by side too, as the system Calendar's month does, which counts only
/// their vertical distance. It reports nothing while `isActive` says the month is not the shown view, so the parked
/// month does not zoom under a pinch meant for the day.
///
/// On iOS the fingers are read by a recognizer of two touches (`CalendarPinchSource`), so a single finger scrolls the
/// months and taps a day as before.
struct CalendarMonthPinch: ViewModifier {

    // MARK: - Types
    /// The fingers of a zoom under way, in global coordinates.
    struct Fingers: Equatable {
        /// The vertical distance of the fingers when the zoom began, and now.
        let startDistance: CGFloat
        let distance: CGFloat
        /// The vertical middle of the fingers when the zoom began, and now.
        let startMiddle: CGFloat
        let middle: CGFloat
    }

    // MARK: - Dependencies
    let isActive: () -> Bool
    let onChange: (Fingers) -> Void
    let onEnd: () -> Void

    // MARK: - State
    @State private var start: (distance: CGFloat, middle: CGFloat)?
    @State private var isRejected = false

    // MARK: - Body
    func body(content: Content) -> some View {
        #if os(iOS)
        content.background(CalendarPinchSource(onChange: { track($0) }, onEnd: { end() }))
        #else
        content.simultaneousGesture(zoom)
        #endif
    }
}

// MARK: - Private
private extension CalendarMonthPinch {

    /// The fingers on the screen: two zoom, any other number ends the zoom.
    func track(_ touches: [CGPoint]) {
        guard touches.count == 2 else {
            finish()
            isRejected = touches.count > 2
            return
        }
        let (first, second) = (touches[0], touches[1])
        let distance = abs(first.y - second.y)
        if start == nil {
            guard !isRejected, isActive() else {
                isRejected = true
                return
            }
            start = (distance, (first.y + second.y) / 2)
        }
        guard let start else { return }
        onChange(Fingers(
            startDistance: start.distance,
            distance: distance,
            startMiddle: start.middle,
            middle: (first.y + second.y) / 2
        ))
    }

    func end() {
        finish()
        isRejected = false
    }

    func finish() {
        guard start != nil else { return }
        start = nil
        onEnd()
    }

    #if os(macOS)
    var zoom: some Gesture {
        SpatialEventGesture(coordinateSpace: .global)
            .onChanged { events in track(events.filter { $0.phase == .active }.map(\.location)) }
            .onEnded { _ in end() }
    }
    #endif
}
