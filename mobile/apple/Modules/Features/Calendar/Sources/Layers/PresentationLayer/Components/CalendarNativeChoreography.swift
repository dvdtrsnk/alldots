#if os(iOS)
import SwiftUI

/// How the system Calendar moves a month and a day into one another, measured on a screen recording of it frame by
/// frame (sixty frames a second). Each part of the change has its own course: how far it has gone and how much of it
/// shows, at each frame from the first one that moves. Distances are in points, shares in the unit.
enum CalendarNativeChoreography {

    // MARK: - Properties
    /// The frames a change takes, at sixty a second; every series has this many values, the last one holding.
    static let frames = 40
    static let frameRate = 60.0

    // MARK: - Series
    /// A series through `points`, each a frame and a value, joined by straight lines; before the first point and
    /// after the last one the value holds.
    static func series(_ points: [(Int, Double)]) -> [Double] {
        (0..<frames).map { frame in
            guard let first = points.first, let last = points.last else { return 0 }
            if frame <= first.0 { return first.1 }
            if frame >= last.0 { return last.1 }
            let upper = points.firstIndex { $0.0 >= frame } ?? points.count - 1
            let (frame0, value0) = points[upper - 1]
            let (frame1, value1) = points[upper]
            guard frame1 != frame0 else { return value1 }
            return value0 + (value1 - value0) * Double(frame - frame0) / Double(frame1 - frame0)
        }
    }

    /// `values` as a series: the last value holds from the end of the list.
    private static func padded(_ values: [Double]) -> [Double] {
        (0..<frames).map { values[min($0, values.count - 1)] }
    }

    /// The same value for every frame.
    static func constant(_ value: Double) -> [Double] {
        Array(repeating: value, count: frames)
    }

    // MARK: - Courses
    /// A month to a day. The selected row's way up, from 0 to 1, with a hold of three frames at the start.
    static let rowToDay = padded([
        0, 1, 3, 19, 34, 53, 77, 102, 125, 155, 178, 198, 216, 231, 245, 255, 263, 270, 276, 280, 283, 286, 288, 290,
        291, 292, 292, 293, 293, 294, 294, 294, 294, 295
    ].map { $0 / 295 })

    /// The rows below the selected one, how far down they have gone, in points: at a steady pace that runs on off
    /// the screen.
    static let belowToDay: [Double] = {
        var distance = [0.0, 0, 4, 31, 57, 90, 129, 173, 212, 253, 290, 324, 353]
        var step = 27.0
        while distance.count < frames {
            distance.append(distance[distance.count - 1] + step)
            step *= 0.93
        }
        return distance
    }()

    /// The timeline of the day, how much of the way up from below is left, from 1 to 0.
    static let bodyToDay = padded([
        646, 643, 631, 606, 566, 522, 469, 412, 360, 305, 256, 210, 172, 138, 110, 87, 69, 54, 42, 33, 26, 20, 15, 12,
        9, 7, 6, 4, 4, 3, 2, 2, 1, 1, 1, 0
    ].map { $0 / 646 })

    /// How the date and the all-day row follow the timeline: three frames further on its course.
    static let dateToDay = (0..<frames).map { bodyToDay[min($0 + 3, frames - 1)] }

    /// A day to a month. The week strip's way down, from 0 to 1, a little up first.
    static let rowToMonth = padded([
        -6, -6, -5, -2, 4, 14, 27, 43, 60, 76, 93, 113, 127, 139, 150, 159, 166, 171, 176, 180, 183, 185, 187, 188,
        189, 190, 191, 191, 192, 192, 192, 192, 193
    ].map { $0 / 193 })

    /// The rows below the selected one, how far they still have to come, in points.
    static let belowToMonth: [Double] = {
        let pixels: [Double] = [
            1077, 1012, 947, 882, 817, 752, 687, 622, 552, 484, 414, 348, 288, 234, 189, 150, 119, 94, 74, 57, 45, 35,
            27, 21, 16, 13, 10, 8, 6, 5, 4, 3, 2, 1.5, 1, 0.5, 0
        ]
        return padded(pixels.map { $0 * 2 / 3 })
    }()

    /// The timeline, the date and the all-day row of the day, how far down they have gone, in points.
    static let bodyToMonth = (0..<frames).map { frame -> Double in
        let pixels: [Double] = [0, 0, 3, 11, 26, 49, 81, 120, 161, 201, 242, 281, 316, 352, 388]
        return pixels[min(frame, pixels.count - 1)] * 2 / 3
    }

    /// The rows above the selected one, how far above their place they still are, in points.
    static let aboveToMonth: [Double] = {
        let pixels: [Double] = [52, 43, 34, 27, 21, 17, 13, 10, 8, 6, 5, 4, 3, 2, 2, 1, 1, 0]
        return (0..<frames).map { frame in
            let index = frame - 13
            return (index >= 0 ? pixels[min(index, pixels.count - 1)] : 52 / pow(0.82, Double(-index))) * 2 / 3
        }
    }()

    // MARK: - Shares
    // A month to a day.
    static let titleToDay = series([
        (0, 1), (2, 0.99), (3, 0.93), (4, 0.89), (5, 0.84), (6, 0.77), (7, 0.68), (8, 0.60), (9, 0.52), (10, 0.44),
        (11, 0.37), (12, 0.30), (13, 0.24), (14, 0.19), (15, 0.16), (16, 0.11), (17, 0.05), (19, 0)
    ])
    static let aboveToDayShare = series([
        (0, 1), (2, 0.97), (3, 0.91), (4, 0.86), (5, 0.84), (6, 0.75), (7, 0.65), (8, 0.58), (9, 0.33), (10, 0.15),
        (11, 0)
    ])
    static let belowToDayShare = series([
        (0, 1), (2, 0.99), (3, 0.95), (4, 0.90), (5, 0.84), (6, 0.77), (7, 0.67), (8, 0.59), (9, 0.52), (10, 0.44),
        (11, 0.36), (12, 0.29), (14, 0)
    ])
    /// The month's row hands over to the day's week strip at the ninth frame, which brings its coloured bars to an end.
    static let rowHandsOver = series([(0, 1), (8, 1), (9, 0)])
    static let stripTakesOver = series([(0, 0), (8, 0), (9, 1)])
    static let bodyToDayShare = series([
        (0, 0), (3, 0), (4, 0.14), (5, 0.21), (6, 0.26), (7, 0.36), (8, 0.45), (9, 1)
    ])
    static let dateToDayShare = series([
        (0, 0), (12, 0), (13, 0.06), (14, 0.12), (15, 0.22), (16, 0.35), (17, 0.41), (18, 0.53), (19, 0.62),
        (20, 0.74), (21, 0.76), (22, 0.78), (23, 0.82), (24, 0.84), (25, 0.88), (27, 0.94), (31, 1)
    ])
    static let backdropToDay = series([(0, 0), (12, 1)])

    // A day to a month.
    static let titleToMonth = series([
        (0, 0), (4, 0), (5, 0.12), (6, 0.18), (7, 0.28), (8, 0.37), (9, 0.46), (10, 0.55), (11, 0.63), (12, 0.70),
        (13, 0.76), (14, 0.81), (15, 0.85), (16, 0.88), (17, 0.90), (18, 0.92), (19, 0.94), (20, 0.95), (22, 0.95),
        (23, 0.97), (25, 0.98), (26, 0.99), (27, 1)
    ])
    static let dateToMonthShare = series([
        (0, 0.95), (1, 0.90), (2, 0.84), (3, 0.68), (4, 0.55), (5, 0.43), (6, 0.32), (7, 0.24), (8, 0.17), (9, 0.11),
        (10, 0.08), (11, 0.05), (12, 0)
    ])
    /// The timeline goes down whole and is cut off at the twelfth frame.
    static let bodyToMonthShare = series([(0, 1), (11, 0.97), (12, 0)])
    static let stripHandsOver = series([(0, 1), (10, 1), (11, 0)])
    static let rowTakesOver = series([(0, 0), (10, 0), (11, 1)])
    static let aboveToMonthShare = series([(0, 0), (12, 0), (13, 0.36), (14, 0.62), (15, 0.90), (16, 0.98), (17, 1)])
    static let backdropToMonth = series([(0, 1), (6, 0)])
}

// MARK: - Playback
/// Plays a series on a layer with Core Animation, one value for each frame, joined by straight lines.
@MainActor
enum CalendarNativePlayback {

    static func opacity(_ layer: CALayer, _ values: [Double]) {
        play(layer, keyPath: "opacity", values: values) { layer.opacity = Float($0) }
    }

    static func translationY(_ layer: CALayer, _ values: [Double]) {
        play(layer, keyPath: "transform.translation.y", values: values) {
            layer.transform = CATransform3DMakeTranslation(0, CGFloat($0), 0)
        }
    }

    private static func play(_ layer: CALayer, keyPath: String, values: [Double], set: (Double) -> Void) {
        guard let last = values.last else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        set(last)
        CATransaction.commit()
        guard values.contains(where: { $0 != last }) else { return }
        let animation = CAKeyframeAnimation(keyPath: keyPath)
        animation.values = values.map { NSNumber(value: $0) }
        animation.calculationMode = .linear
        animation.duration = Double(values.count - 1) / CalendarNativeChoreography.frameRate
        animation.fillMode = .both
        animation.isRemovedOnCompletion = false
        animation.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        layer.add(animation, forKey: "calendar.native." + keyPath)
    }
}
#endif
