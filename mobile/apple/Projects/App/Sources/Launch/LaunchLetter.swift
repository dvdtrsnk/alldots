import Foundation

/// The letter A of the app icon (`AppIcon.icon`) in the icon's own coordinates, a square of `side` units: two mirrored
/// legs that lean against each other, and the gold dot between them. A leg can be given at any width between its axis
/// and its full outline, which is how it fills behind the stroke that draws it.
enum LaunchLetter {

    /// One of the letter's legs. The right one stands in front.
    enum Leg {

        case left
        case right
    }

    // MARK: - Measures
    static let side: CGFloat = 1_024
    static let middle: CGFloat = side / 2
    /// The centre of the gold dot, where `LaunchDot` of the asset catalog has it too.
    static let gold = CGPoint(x: middle, y: 698)
    /// Where the axes of the legs meet, and the foot of the right one.
    static let top = CGPoint(x: middle, y: 262)
    static let foot = CGPoint(x: 764, y: 756)

    // MARK: - Letter
    /// The point of the letter at `place`: the left foot at 0, the top at 0.5, the right foot at 1.
    static func point(at place: Double) -> CGPoint {
        let down = CGFloat(abs(place - 0.5) * 2)
        let across = (foot.x - top.x) * down
        return CGPoint(x: place < 0.5 ? top.x - across : top.x + across, y: top.y + (foot.y - top.y) * down)
    }

    /// The outline of `leg` with its width at each place of the letter scaled by `width`.
    static func outline(of leg: Leg, width: (_ place: Double) -> Double) -> [CGPoint] {
        rim.map { point in
            let place = leg == .left ? 0.5 - point.down / 2 : 0.5 + point.down / 2
            let scale = CGFloat(width(place))
            let across = point.axis.x + point.offset.width * scale
            return CGPoint(x: leg == .left ? side - across : across, y: point.axis.y + point.offset.height * scale)
        }
    }

    // MARK: - Outline of the right leg
    /// A point of the right leg's outline: the nearest point of the leg's axis, how far down the axis that is
    /// (`0...1`), and the way from there to the outline.
    private struct RimPoint {

        let axis: CGPoint
        let down: Double
        let offset: CGSize
    }

    /// The outline in `leg-front.svg` of the app icon, which closes on itself: cubic curves, each given by its two
    /// control points and its end, and starting where the one before it ends.
    private static let curves: [[CGPoint]] = [
        [CGPoint(x: 833.56, y: 707.37), CGPoint(x: 801.04, y: 642.94), CGPoint(x: 779.08, y: 598.91)],
        [CGPoint(x: 754.55, y: 549.75), CGPoint(x: 728.65, y: 499.01), CGPoint(x: 703.16, y: 450.35)],
        [CGPoint(x: 677.33, y: 401.04), CGPoint(x: 650.92, y: 352.22), CGPoint(x: 623.71, y: 303.66)],
        [CGPoint(x: 603.23, y: 267.10), CGPoint(x: 561.19, y: 188.30), CGPoint(x: 512.26, y: 188.00)],
        [CGPoint(x: 487.88, y: 187.86), CGPoint(x: 466.37, y: 205.74), CGPoint(x: 458.64, y: 229.50)],
        [CGPoint(x: 442.74, y: 278.38), CGPoint(x: 470.36, y: 353.94), CGPoint(x: 490.59, y: 399.13)],
        [CGPoint(x: 502.14, y: 424.94), CGPoint(x: 515.89, y: 452.99), CGPoint(x: 528.32, y: 478.57)],
        [CGPoint(x: 541.14, y: 504.96), CGPoint(x: 554.13, y: 531.18), CGPoint(x: 567.33, y: 557.39)],
        [CGPoint(x: 580.50, y: 583.52), CGPoint(x: 593.91, y: 609.70), CGPoint(x: 607.25, y: 635.75)],
        [CGPoint(x: 620.54, y: 661.70), CGPoint(x: 633.98, y: 688.14), CGPoint(x: 648.11, y: 713.62)],
        [CGPoint(x: 672.25, y: 757.14), CGPoint(x: 714.06, y: 828.72), CGPoint(x: 770.63, y: 829.18)],
        [CGPoint(x: 811.21, y: 829.50), CGPoint(x: 832.84, y: 794.90), CGPoint(x: 833.15, y: 756.63)]
    ]

    /// The point at `progress` (`0...1`) of the `curve` that starts at `start`.
    private static func point(of curve: [CGPoint], from start: CGPoint, at progress: CGFloat) -> CGPoint {
        let rest = 1 - progress
        let weights = [
            rest * rest * rest,
            3 * rest * rest * progress,
            3 * rest * progress * progress,
            progress * progress * progress
        ]
        return zip([start] + curve, weights).reduce(into: CGPoint.zero) { sum, part in
            sum.x += part.0.x * part.1
            sum.y += part.0.y * part.1
        }
    }

    private static let rim: [RimPoint] = {
        let steps = 20
        let axis = CGSize(width: foot.x - top.x, height: foot.y - top.y)
        let squaredLength = axis.width * axis.width + axis.height * axis.height
        var start = curves.last?.last ?? foot
        var points: [RimPoint] = []
        for curve in curves {
            for step in 0..<steps {
                let point = point(of: curve, from: start, at: CGFloat(step) / CGFloat(steps))
                let along = (point.x - top.x) * axis.width + (point.y - top.y) * axis.height
                let down = min(max(along / squaredLength, 0), 1)
                let nearest = CGPoint(x: top.x + axis.width * down, y: top.y + axis.height * down)
                let offset = CGSize(width: point.x - nearest.x, height: point.y - nearest.y)
                points.append(RimPoint(axis: nearest, down: Double(down), offset: offset))
            }
            start = curve.last ?? start
        }
        return points
    }()
}
