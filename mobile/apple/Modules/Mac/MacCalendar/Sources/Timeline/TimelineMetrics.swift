import CoreKit
import Foundation

/// The measures of the hour grid, and where a time lies in it.
struct TimelineMetrics: Equatable {

    // MARK: - Constants
    static let standardHourHeight: CGFloat = 50
    static let hourHeights: ClosedRange<CGFloat> = 28...160
    /// The room of the hour labels at the leading edge.
    static let gutter: CGFloat = 58
    /// The room over midnight and under it, where the first and the last label stand.
    static let inset: CGFloat = 9
    static let headerHeight: CGFloat = 34
    static let barHeight: CGFloat = 19
    static let barPitch: CGFloat = 21
    /// How far a block that lies over another is set in from its leading edge.
    static let cascade: CGFloat = 9
    /// The height of one line of text, the least a block has.
    static let line: CGFloat = 15
    /// How long the shared layer draws an item without an end.
    static let shortBlock = 30

    // MARK: - Properties
    var hourHeight = Self.standardHourHeight

    // MARK: - Conversion
    var height: CGFloat { hourHeight * 24 + Self.inset * 2 }

    func y(_ minutes: Double) -> CGFloat { Self.inset + CGFloat(minutes / 60) * hourHeight }

    func y(_ minutes: Int) -> CGFloat { y(Double(minutes)) }

    /// The minutes of the day at `offset`, kept inside the day and not snapped.
    func minutes(at offset: CGFloat) -> Int {
        min(max(Int(((offset - Self.inset) / hourHeight * 60).rounded()), 0), CalendarFormats.minutesPerDay)
    }

    static func snapped(_ minutes: Int, step: Int = 15) -> Int { (minutes + step / 2) / step * step }
}

// MARK: - Blocks
extension TimelineMetrics {

    /// The frame of `item` drawn from `start` to `end` in a day `width` wide, beside the items it overlaps and over the
    /// ones it is a cascade on.
    func frame(of item: CalendarItem, start: Int, end: Int, width: CGFloat) -> CGRect {
        let columns = CGFloat(max(item.columns, 1))
        let columnWidth = (width - 4) / columns
        let set = min(CGFloat(item.depth) * Self.cascade, columnWidth * 0.5)
        return CGRect(
            x: 1.5 + CGFloat(item.column) * columnWidth + set,
            y: y(start),
            width: max(columnWidth - set - 1.5, 4),
            height: height(of: item, start: start, end: end)
        )
    }

    /// A task without an end of its own is one line of text however the hour is scaled.
    func height(of item: CalendarItem, start: Int, end: Int) -> CGFloat {
        if item.isTask, !item.hasEnd, end - start <= Self.shortBlock { return Self.line + 3 }
        return max(y(end) - y(start) - 1, Self.line)
    }
}
