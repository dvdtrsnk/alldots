import Foundation

/// The dots of the dotted paper that comes out around the gold dot, in the coordinates of `LaunchLetter`. Every other
/// row is moved by half a column, so nine of the dots lie exactly on the letter's legs and none has to move to them.
enum LaunchDotGrid {

    struct Dot {

        let center: CGPoint
        /// The way from the gold dot, in points of the drawn logo.
        let distance: Double
        /// How visible the dot is at most: the grid thins out away from the gold dot.
        let strength: Double
        /// The dot's place along the letter (see `LaunchLetter.point(at:)`), nil for a dot of the paper only.
        let place: Double?
    }

    // MARK: - Measures
    /// The side of the drawn logo in points; the launch storyboard shows `LaunchDot` at the same size.
    static let logoSide: CGFloat = 240
    /// How far from the gold dot the grid reaches, in points.
    static let reach = 205.0

    private static let column: CGFloat = 126
    private static let row: CGFloat = 123.5
    /// The rows between the top of the letter and its feet.
    private static let letterRows = 4

    // MARK: - Dots
    static let dots: [Dot] = (-5...9).flatMap { row in
        (-7...7).compactMap { column in dot(row: row, column: column) }
    }

    private static func dot(row: Int, column: Int) -> Dot? {
        let halfColumns = column * 2 + (row.isMultiple(of: 2) ? 0 : 1)
        // The gold dot stands in for the one in the middle of the letter's last row.
        guard row != letterRows || halfColumns != 0 else { return nil }
        let center = CGPoint(
            x: LaunchLetter.middle + CGFloat(halfColumns) * Self.column / 2,
            y: LaunchLetter.top.y + CGFloat(row) * Self.row
        )
        let units = hypot(center.x - LaunchLetter.gold.x, center.y - LaunchLetter.gold.y)
        let distance = Double(units * logoSide / LaunchLetter.side)
        guard distance <= reach else { return nil }
        let isOnLetter = (0...letterRows).contains(row) && abs(halfColumns) == row
        return Dot(
            center: center,
            distance: distance,
            strength: 1 - LaunchTimeline.smooth(LaunchTimeline.progress(distance, from: 95, lasting: reach - 95)),
            place: isOnLetter ? 0.5 + Double(halfColumns) / Double(letterRows * 2) : nil
        )
    }
}
