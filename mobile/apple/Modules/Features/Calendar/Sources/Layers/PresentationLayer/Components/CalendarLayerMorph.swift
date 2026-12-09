#if os(iOS)
import SwiftUI

/// Carries layers from where they were to where a new layout put them, with Core Animation. It notes each layer's
/// place, size, corner and opacity before the layout changes and, once it has, adds to every layer that moved an
/// additive animation from the difference back to nothing. Being additive, the animations ride on whatever the layers
/// are set to afterwards: a layout the fingers change in every frame goes on under them.
@MainActor
struct CalendarLayerMorph {

    // MARK: - Types
    /// How the layers move.
    enum Timing {
        /// The settling of the month's weeks when the fingers lift: a spring without a bounce, as `CalendarMonthZoom`.
        case settle
        /// A day's items moving to a new arrangement, as `CalendarDayLayout.changeDuration` says.
        case change
    }

    private struct Noted {
        let layer: CALayer
        let position: CGPoint
        let size: CGSize
        let opacity: Float
        let cornerRadius: CGFloat
        let origin: CGPoint
    }

    // MARK: - Properties
    private var noted: [Noted] = []

    // MARK: - Methods
    /// Notes `layer` and, unless `deep` is false, every layer within it.
    mutating func note(_ layer: CALayer, deep: Bool = true) {
        noted.append(Noted(
            layer: layer,
            position: layer.position,
            size: layer.bounds.size,
            opacity: layer.opacity,
            cornerRadius: layer.cornerRadius,
            origin: layer.bounds.origin
        ))
        guard deep else { return }
        for sublayer in layer.sublayers ?? [] { note(sublayer) }
    }

    /// Animates every noted layer from where it was noted to where it is now.
    func animate(_ timing: Timing) {
        for item in noted {
            let layer = item.layer
            add(CGPoint(x: item.position.x - layer.position.x, y: item.position.y - layer.position.y),
                zero: CGPoint.zero, key: "position", to: layer, timing: timing)
            add(CGSize(width: item.size.width - layer.bounds.width, height: item.size.height - layer.bounds.height),
                zero: CGSize.zero, key: "bounds.size", to: layer, timing: timing)
            add(CGPoint(x: item.origin.x - layer.bounds.origin.x, y: item.origin.y - layer.bounds.origin.y),
                zero: CGPoint.zero, key: "bounds.origin", to: layer, timing: timing)
            add(item.opacity - layer.opacity, zero: Float(0), key: "opacity", to: layer, timing: timing)
            let radius = item.cornerRadius - layer.cornerRadius
            add(radius, zero: CGFloat(0), key: "cornerRadius", to: layer, timing: timing)
        }
    }

    /// How long the settling of the weeks lasts, until what is left of it no longer shows.
    static var settleDuration: TimeInterval { spring(.settle).settlingDuration }
}

// MARK: - Private
private extension CalendarLayerMorph {

    func add<Value: Equatable>(_ difference: Value, zero: Value, key: String, to layer: CALayer, timing: Timing) {
        guard difference != zero, !Self.isTiny(difference) else { return }
        let animation = Self.spring(timing)
        animation.keyPath = key
        animation.fromValue = difference
        animation.toValue = zero
        animation.isAdditive = true
        animation.duration = animation.settlingDuration
        animation.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        layer.add(animation, forKey: nil)
    }

    static func isTiny(_ value: Any) -> Bool {
        switch value {
        case let point as CGPoint: abs(point.x) < 0.01 && abs(point.y) < 0.01
        case let size as CGSize: abs(size.width) < 0.01 && abs(size.height) < 0.01
        case let number as CGFloat: abs(number) < 0.01
        case let number as Float: abs(number) < 0.001
        default: false
        }
    }

    static func spring(_ timing: Timing) -> CASpringAnimation {
        switch timing {
        case .settle:
            // Critically damped with the response the week's settling has: 1 - (1 + ωt)e^(-ωt), ω = 2π / response.
            let omega = 2 * Double.pi / CalendarMonthZoom.settleResponse
            let spring = CASpringAnimation()
            spring.mass = 1
            spring.stiffness = omega * omega
            spring.damping = 2 * omega
            return spring
        case .change:
            return CASpringAnimation(perceptualDuration: CalendarDayLayout.changeDuration, bounce: 0)
        }
    }
}
#endif
