import SwiftUI

/// A view nobody sees that moves a long way in the animation of a change of zoom.
///
/// The system gives an animation the frame rate its movement asks for: a change between a year and a month only fades
/// and scales its views, and is drawn at 60 Hz, while one that moves a view far is drawn at up to 120 Hz. This moves
/// a clear view by `distance` in the same animation, and does nothing else.
struct CalendarFrameRateBeacon: View {

    // MARK: - Properties
    /// Flips with each change of zoom, inside its animation.
    let isMoved: Bool

    static let distance: CGFloat = 200

    // MARK: - Body
    var body: some View {
        Color.black
            .opacity(0)
            .frame(width: 4, height: 4)
            .offset(y: isMoved ? Self.distance : 0)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}
