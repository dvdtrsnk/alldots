import Foundation

/// The slide of the system Calendar's day view when it moves to a day on its own: a tap on a day of the week, a turn
/// of the week, Today. It is the system's Core Animation spring of mass 2, stiffness 300 and damping 400, whose whole
/// settling time is played within 0.91 s through the timing curve (0.2236, 0.002, 0.5534, 0.9529): it sets off gently,
/// runs fast in the middle and eases into place without overshooting. Like the system's, it ends at half its
/// duration; the last of it is eased so that the page lies in its place right then, rather than being set there from
/// a hair away.
struct CalendarPageSlide: CalendarPageCurve {

    // MARK: - CalendarPageCurve
    func progress(at time: TimeInterval) -> Double? {
        guard time < Self.cutoff else { return nil }
        let time = max(time, 0)
        return Self.landing(Self.share(at: time), rawAtEnd: Self.share(at: Self.cutoff), time: time, end: Self.cutoff)
    }
}

// MARK: - Timing
extension CalendarPageSlide {

    /// The duration the system gives the spring.
    static let duration: TimeInterval = 0.91
    /// The time after which the system calls a move of its day view done.
    static let cutoff: TimeInterval = duration / 2
}

// MARK: - Private
private extension CalendarPageSlide {

    static let mass = 2.0
    static let stiffness = 300.0
    static let damping = 400.0
    /// The time the spring takes to settle, which Core Animation stretches over the whole duration; measured on the
    /// system Calendar's slides.
    static let settlingTime = 10.3

    /// The share of the way the spring has come `time` after it set off.
    static func share(at time: TimeInterval) -> Double {
        let springTime = CalendarTimingCurve.native.value(at: time / duration) * settlingTime
        return 1 - remaining(atSpringTime: springTime)
    }

    /// The share of the way the overdamped spring has left after `time` of its own, starting at rest.
    static func remaining(atSpringTime time: Double) -> Double {
        let omega = (stiffness / mass).squareRoot()
        let zeta = damping / (2 * (stiffness * mass).squareRoot())
        let root = (zeta * zeta - 1).squareRoot()
        let slow = -omega * (zeta - root)
        let fast = -omega * (zeta + root)
        let fastShare = -slow / (fast - slow)
        return (1 - fastShare) * exp(slow * time) + fastShare * exp(fast * time)
    }
}
