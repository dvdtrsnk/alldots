import Foundation

/// A cubic Bézier timing curve from (0, 0) to (1, 1), as Core Animation's timing functions are.
struct CalendarTimingCurve: Hashable, Sendable {

    // MARK: - Properties
    /// The first control point.
    let startX: Double
    let startY: Double
    /// The second control point.
    let endX: Double
    let endY: Double

    /// The curve the system Calendar plays its day slides through.
    static let native = CalendarTimingCurve(startX: 0.2236, startY: 0.002, endX: 0.5534, endY: 0.9529)

    // MARK: - Methods
    /// The curve's value at the share `progress` of its time, both from 0 to 1.
    func value(at progress: Double) -> Double {
        guard progress > 0 else { return 0 }
        guard progress < 1 else { return 1 }
        return Self.bezier(parameter(at: progress), startY, endY)
    }
}

// MARK: - Private
private extension CalendarTimingCurve {

    /// The curve's parameter whose x is `progress`: Newton's method, falling back to bisection where the slope is
    /// too flat to step on.
    func parameter(at progress: Double) -> Double {
        var guess = progress
        for _ in 0..<8 {
            let error = Self.bezier(guess, startX, endX) - progress
            if abs(error) < 1e-7 { return guess }
            let slope = Self.slope(guess, startX, endX)
            guard abs(slope) > 1e-6 else { break }
            guess -= error / slope
        }
        var low = 0.0
        var high = 1.0
        guess = progress
        for _ in 0..<40 {
            let place = Self.bezier(guess, startX, endX)
            if abs(place - progress) < 1e-7 { break }
            if place < progress { low = guess } else { high = guess }
            guess = (low + high) / 2
        }
        return guess
    }

    /// One coordinate of the curve at `param`, its control points at `first` and `second` along it.
    static func bezier(_ param: Double, _ first: Double, _ second: Double) -> Double {
        let inverse = 1 - param
        return 3 * inverse * inverse * param * first + 3 * inverse * param * param * second + param * param * param
    }

    static func slope(_ param: Double, _ first: Double, _ second: Double) -> Double {
        let inverse = 1 - param
        return 3 * inverse * inverse * first + 6 * inverse * param * (second - first) + 3 * param * param * (1 - second)
    }
}
