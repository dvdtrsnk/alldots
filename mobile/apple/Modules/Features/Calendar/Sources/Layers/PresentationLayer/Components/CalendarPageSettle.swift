import Foundation

/// How the day settles onto a page once the finger lifts, as the system Calendar's day view does, measured frame by
/// frame on its slides. The page sets off from nearly at rest, keeping a tenth of the finger's speed, and springs into
/// place: after a slow lift softly, with no overshoot; after a fast flick quicker, past its place by a few points and
/// back. Like the system's, the settling ends 0.455 s after the lift; the last of it is eased so that the page lies in
/// its place right then, rather than being set there from a hair away.
struct CalendarPageSettle: CalendarPageCurve {

    // MARK: - Properties
    let omega: Double
    let zeta: Double
    /// The page's speed towards its place as the settling begins, in shares of the way a second.
    let initialVelocity: Double

    /// When the settling ends, measured on the system Calendar's settling after a lift. It equals the cutoff of
    /// `CalendarPageSlide` because the system ends both after the same time, not because one follows from the other.
    static let cutoff: TimeInterval = 0.455

    // MARK: - Init
    /// The settling of a page `distance` points from its place, which the finger left moving towards it at `speed`
    /// points a second (negative when moving away from it).
    init(distance: CGFloat, speed: CGFloat) {
        let pointsPerMillisecond = Double(abs(speed)) / 1000
        // The spring stiffens from a slow lift's to a flick's, and past a quick flick loses damping, so that it
        // overshoots further the faster the flick.
        let stiffening = min(max((pointsPerMillisecond - 0.5) / 1.6, 0), 1)
        omega = 12.5 + 7 * stiffening
        zeta = max(0.53, 0.88 - 0.16 * max(pointsPerMillisecond - 1.6, 0))
        initialVelocity = abs(distance) > 1 ? 0.1 * Double(speed) / Double(abs(distance)) : 0
    }

    // MARK: - CalendarPageCurve
    func progress(at time: TimeInterval) -> Double? {
        guard time < Self.cutoff else { return nil }
        let time = max(time, 0)
        return Self.landing(spring(at: time), rawAtEnd: spring(at: Self.cutoff), time: time, end: Self.cutoff)
    }

    /// The spring itself, which at the cutoff is still a few points short of or past its place.
    private func spring(at time: TimeInterval) -> Double {
        let damped = omega * (1 - zeta * zeta).squareRoot()
        let decay = exp(-zeta * omega * time)
        let sine = (zeta * omega - initialVelocity) / damped
        return 1 - decay * (cos(damped * time) + sine * sin(damped * time))
    }
}
