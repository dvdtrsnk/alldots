import AppKit

/// Moves a value to a goal on the display's own beat, slowing down as it comes near. A new goal takes over from where
/// the value is, so quick swipes one after another run into each other.
@MainActor
final class CalendarMotion: NSObject {

    // MARK: - Properties
    private let view: NSView
    private let move: @MainActor (_ value: CGFloat, _ isDone: Bool) -> Void
    private var link: CADisplayLink?
    private var value: CGFloat
    private var velocity: CGFloat
    private let goal: CGFloat
    private var last: CFTimeInterval?

    // MARK: - Constants
    /// The pull of the spring; critically damped, so the value never runs past its goal.
    private static let stiffness: CGFloat = 260

    // MARK: - Init
    init(
        in view: NSView,
        from value: CGFloat,
        to goal: CGFloat,
        velocity: CGFloat = 0,
        move: @escaping @MainActor (_ value: CGFloat, _ isDone: Bool) -> Void
    ) {
        self.view = view
        self.value = value
        self.goal = goal
        self.velocity = velocity
        self.move = move
        super.init()
        link = view.displayLink(target: self, selector: #selector(tick))
        link?.add(to: .main, forMode: .common)
    }

    func stop() {
        link?.invalidate()
        link = nil
    }

    @objc
    private func tick(_ link: CADisplayLink) {
        let step = min(link.targetTimestamp - (last ?? link.timestamp), 1.0 / 30)
        last = link.targetTimestamp
        // Integrated exactly, so that a dropped frame does not change the curve.
        let rate = Self.stiffness.squareRoot()
        let distance = value - goal
        let pull = velocity + rate * distance
        let decay = exp(-rate * CGFloat(step))
        value = goal + (distance + pull * CGFloat(step)) * decay
        velocity = (velocity - rate * pull * CGFloat(step)) * decay
        let isDone = abs(value - goal) < 0.0008 && abs(velocity) < 0.02
        if isDone { stop() }
        move(isDone ? goal : value, isDone)
    }
}
