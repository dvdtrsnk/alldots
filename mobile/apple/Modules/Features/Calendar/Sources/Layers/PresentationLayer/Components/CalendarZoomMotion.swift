#if os(iOS)
import SwiftUI

// MARK: - Motion
/// A move of some layers to new values, made in a spring without a bounce as long as the change's SwiftUI animation,
/// at up to the display's highest rate.
@MainActor
struct Motion {

    let layers: [CALayer]
    let change: () -> Void
    /// A change whose parts each move on their own course, which plays them itself.
    var script: (() -> Void)?

    init(layers: [CALayer], change: @escaping () -> Void) {
        self.layers = layers
        self.change = change
    }

    init(script: @escaping () -> Void) {
        layers = []
        change = {}
        self.script = script
    }

    func run() {
        if let script {
            script()
            return
        }
        let before = layers.map { (opacity: $0.opacity, transform: $0.transform) }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        change()
        CATransaction.commit()
        for (layer, old) in zip(layers, before) {
            if layer.opacity != old.opacity {
                layer.add(Self.spring("opacity", from: old.opacity), forKey: "calendar.zoom.opacity")
            }
            if !CATransform3DEqualToTransform(layer.transform, old.transform) {
                layer.add(Self.spring("transform", from: old.transform), forKey: "calendar.zoom.transform")
            }
        }
    }

    static func spring(_ keyPath: String, from value: Any) -> CASpringAnimation {
        let animation = CASpringAnimation(perceptualDuration: CalendarZoomTransition.duration, bounce: 0)
        animation.keyPath = keyPath
        animation.fromValue = value
        animation.duration = animation.settlingDuration
        animation.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        return animation
    }
}

/// Where the parts a change between a month and a day moves apart lie in the zoom space, and how large that is.
struct CalendarZoomGeometry {

    var monthRow: CGRect?
    var dayHeader: CGRect?
    var dayStrip: CGRect?
    /// The selected day's number in the week strip, and where the month's title and weekday initials lie.
    var dayDigits: CGRect?
    var monthTitle: CGRect?
    var monthLetters: CGRect?
    var space: CGSize
}
#endif
