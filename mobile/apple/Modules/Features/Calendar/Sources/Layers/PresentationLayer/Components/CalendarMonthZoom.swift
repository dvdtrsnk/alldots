import Foundation

/// How tall a week of the month view is and what its days show, as the system Calendar changes them under two
/// fingers (measured on iOS 27). The height follows the vertical distance of the fingers alone, one to one: fingers
/// side by side zoom only as much as they move apart vertically. The height decides what a day shows: a line of
/// dots below `stackedHeight`, a bar per item below `detailsHeight`, items with their titles and times above.
/// When the fingers lift, a compact or stacked month takes its one height again, and a detailed one keeps the height,
/// cut down to a whole number of `detailsStep` lines.
enum CalendarMonthZoom {

    // MARK: - Types
    /// What the days of a week show.
    enum Density: Equatable {
        /// The day's number and a line of dots.
        case compact
        /// The day's number and a bar for each item that fits, then how many more there are.
        case stacked
        /// The day's number and each item that fits with its title on up to two lines and its time.
        case details
    }

    // MARK: - Properties
    /// Where the height a person zoomed the month to is kept for the next time.
    static let storageKey = "calendarMonthRowHeight"

    /// The height of a compact week, the least a pinch goes to.
    static let compactHeight: CGFloat = 69
    /// The height of a stacked week, from which the days show their items one line each.
    static let stackedHeight: CGFloat = 89
    /// The least height of a detailed week, from which the days show their items whole.
    static let detailsHeight: CGFloat = 119
    /// A line of a detailed day: the heights a detailed week rests at lie this far apart.
    static let detailsStep: CGFloat = 19
    /// The most a week rests at.
    static let maximumRestingHeight: CGFloat = 328
    /// The most a week grows to while the fingers are still on the screen.
    static let maximumHeight: CGFloat = 345

    /// How far above the middle of the fingers the point lies that stays in place while the weeks grow or shrink.
    static let anchorLift: CGFloat = 135

    // MARK: - Methods
    /// What a week of `height` shows.
    static func density(_ height: CGFloat) -> Density {
        if height < stackedHeight { return .compact }
        if height < detailsHeight { return .stacked }
        return .details
    }

    /// The height of a week while two fingers zoom it: the height it had when they began, grown or shrunk as much
    /// as their vertical distance did since then, within what a pinch allows. Fingers that began level (no vertical
    /// distance) close the month to its compact height.
    static func pinched(from height: CGFloat, startDistance: CGFloat, distance: CGFloat) -> CGFloat {
        guard startDistance > 0 else { return compactHeight }
        return min(max(height * distance / startDistance, compactHeight), maximumHeight)
    }

    /// The height a week of `height` rests at when the fingers lift.
    static func resting(_ height: CGFloat) -> CGFloat {
        switch density(height) {
        case .compact:
            return compactHeight
        case .stacked:
            return stackedHeight
        case .details:
            let lines = ((height - detailsHeight) / detailsStep).rounded(.down)
            return min(detailsHeight + lines * detailsStep, maximumRestingHeight)
        }
    }

    /// The height the month view keeps under `storageKey`, for a month that is not shown yet; compact when none is.
    static func storedHeight(in defaults: UserDefaults = .standard) -> CGFloat {
        restored(defaults.object(forKey: storageKey) as? Double ?? Double(compactHeight))
    }

    /// A stored height made one a week can rest at, so a value from an older version or out of range shows right.
    static func restored(_ height: Double) -> CGFloat {
        guard height.isFinite else { return compactHeight }
        return resting(min(max(CGFloat(height), compactHeight), maximumHeight))
    }
}
