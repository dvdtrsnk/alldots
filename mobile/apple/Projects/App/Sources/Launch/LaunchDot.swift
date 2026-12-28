import SwiftUI

/// The gold dot of the logo. It is where the logo in the middle of this view has it, or covers `place`, and goes from
/// one to the next when `place` changes. On its way into Semp's button it turns from gold into the colour of the
/// symbols in the tab bar, so that it arrives as the dot of that button.
struct LaunchDot: View {

    // MARK: - Dependencies
    /// The size of the dot against its size in the logo.
    let scale: Double
    /// The frame the dot covers, in global coordinates; nil for its place in the logo.
    let place: CGRect?
    /// Whether `place` is the dot of Semp's button.
    let isInButton: Bool
    /// The appearance of the app, which the dot arrives in; the logo has the one of the device.
    @Environment(\.launchContentColorScheme)
    private var contentColorScheme

    // MARK: - Body
    var body: some View {
        GeometryReader { proxy in
            let flight = Self.flight(from: proxy.frame(in: .global), scale: scale, to: place)
            Image(decorative: "LaunchDot")
                .overlay {
                    Circle()
                        .fill(.primary)
                        .environment(\.colorScheme, contentColorScheme)
                        .frame(width: Self.diameter, height: Self.diameter)
                        .position(x: Self.logoSide * Self.anchor.x, y: Self.logoSide * Self.anchor.y)
                        .opacity(isInButton ? 1 : 0)
                        .animation(Self.recolouring, value: isInButton)
                }
                // One picture, so that the gold does not show through as the arrived dot fades out.
                .compositingGroup()
                .scaleEffect(scale, anchor: Self.anchor)
                .scaleEffect(flight.scale, anchor: Self.anchor)
                .offset(flight.offset)
                .position(x: proxy.size.width / 2, y: proxy.size.height / 2)
                .animation(.timingCurve(0.45, 0, 0.1, 1, duration: LaunchTimeline.flight), value: place)
        }
    }

    // MARK: - Flight
    /// How far the dot of the logo in the middle of `frame`, drawn at `scale`, is moved and scaled to cover
    /// `place` exactly.
    static func flight(from frame: CGRect, scale: Double, to place: CGRect?) -> (offset: CGSize, scale: CGFloat) {
        guard let place else { return (.zero, 1) }
        let start = CGPoint(
            x: frame.midX + (anchor.x - 0.5) * logoSide,
            y: frame.midY + (anchor.y - 0.5) * logoSide
        )
        return (
            CGSize(width: place.midX - start.x, height: place.midY - start.y),
            place.width / (diameter * CGFloat(scale))
        )
    }

    // MARK: - Measures
    /// The diameter of the dot in the logo, in points.
    static let diameter: CGFloat = 146 * logoSide / LaunchLetter.side
    private static let logoSide = LaunchDotGrid.logoSide
    /// The centre of the dot in the square of the logo.
    private static let anchor = UnitPoint(
        x: LaunchLetter.gold.x / LaunchLetter.side,
        y: LaunchLetter.gold.y / LaunchLetter.side
    )
    /// The dot leaves as the gold one and has the colour of the button before it arrives.
    private static let recolouring = Animation.easeInOut(duration: LaunchTimeline.flight * 0.5)
        .delay(LaunchTimeline.flight * 0.35)
}

// MARK: - Environment
extension EnvironmentValues {

    /// The appearance of the app under the launch cover, whose own `colorScheme` is the device's.
    @Entry var launchContentColorScheme = ColorScheme.light
}
