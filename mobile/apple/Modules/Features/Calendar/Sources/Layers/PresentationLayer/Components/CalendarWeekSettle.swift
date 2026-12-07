import Foundation

/// How the week strip settles onto a week once the finger lifts, as the system Calendar's strip does: the paging of a
/// system scroll view, which sets off at a speed proportional to the way left and slows at the same rate all the way,
/// covering about a tenth of what is left every hundredth of a second. It ends once the strip lies within a quarter
/// point of its place.
struct CalendarWeekSettle: CalendarPageCurve {

    // MARK: - Properties
    /// How far the strip has to go, in points, which decides when the rest of the way no longer shows.
    let distance: CGFloat

    // MARK: - CalendarPageCurve
    func progress(at time: TimeInterval) -> Double? {
        let remaining = exp(-Self.rate * max(time, 0))
        guard remaining * Double(abs(distance)) > 0.25 else { return nil }
        return 1 - remaining
    }
}

// MARK: - Private
private extension CalendarWeekSettle {

    /// The rate the strip slows at, per second: a system scroll view's fast deceleration, measured on the strip.
    static let rate = 9.7
}
