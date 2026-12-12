#if os(iOS)
import SwiftUI

/// The pictures of a month in the parts that move apart in a change to or from a day.
struct MonthPictures {

    var title: UIView?
    var letters: UIView?
    var above: UIView?
    var kept: UIView?
    var below: UIView?
}

/// The pictures of a day in the parts that move apart: its timeline and glass, and its header from the top down.
struct DayPictures {

    var body: UIView?
    var backdrop: UIView?
    var letters: UIView?
    var digits: UIView?
    var divider: UIView?
    var lower: UIView?
}

/// Where the day's header is cut into the parts that move apart, in the zoom space the animator pictures it in.
struct DayCut {

    let header: CGRect
    let strip: CGRect
    let digits: CGRect
    let origin: CGPoint
    let band: (CGFloat, CGFloat) -> CGRect
}

// MARK: - Courses
extension CalendarZoomAnimator {

    /// A month to a day.
    static func playToDay(month: MonthPictures, day: DayPictures, shift: CGFloat, off: CGFloat) {
        typealias Course = CalendarNativeChoreography
        typealias Play = CalendarNativePlayback
        let rise = Course.rowToDay.map { -shift * CGFloat($0) }
        let below = Self.scaled(Course.belowToDay, toReach: off)
        let timeline = shift + 238
        // The weekday initials and the line under them are the day's from the first frame.
        month.letters.map { Play.opacity($0.layer, Course.constant(0)) }
        day.letters.map { Play.opacity($0.layer, Course.constant(1)) }
        day.divider.map { Play.opacity($0.layer, Course.constant(1)) }
        day.backdrop.map { Play.opacity($0.layer, Course.backdropToDay) }

        month.title.map { Play.opacity($0.layer, Course.titleToDay) }
        month.above.map {
            Play.translationY($0.layer, rise.map { Double($0) })
            Play.opacity($0.layer, Course.aboveToDayShare)
        }
        month.kept.map {
            Play.translationY($0.layer, rise.map { Double($0) })
            Play.opacity($0.layer, Course.rowHandsOver)
        }
        day.digits.map {
            Play.translationY($0.layer, Course.rowToDay.map { Double(shift) * (1 - $0) })
            Play.opacity($0.layer, Course.stripTakesOver)
        }
        month.below.map {
            Play.translationY($0.layer, below)
            Play.opacity($0.layer, Course.belowToDayShare)
        }
        day.body.map {
            Play.translationY($0.layer, Course.bodyToDay.map { Double(timeline) * $0 })
            Play.opacity($0.layer, Course.bodyToDayShare)
        }
        day.lower.map {
            Play.translationY($0.layer, Course.dateToDay.map { Double(timeline) * $0 })
            Play.opacity($0.layer, Course.dateToDayShare)
        }
    }

    /// A day to a month.
    static func playToMonth(month: MonthPictures, day: DayPictures, shift: CGFloat, off: CGFloat) {
        typealias Course = CalendarNativeChoreography
        typealias Play = CalendarNativePlayback
        let down = Course.rowToMonth.map { Double(shift) * $0 }
        let below = Self.scaled(Course.belowToMonth, toStartAt: off)
        day.letters.map { Play.opacity($0.layer, Course.constant(0)) }
        day.divider.map { Play.opacity($0.layer, Course.constant(0)) }
        month.letters.map { Play.opacity($0.layer, Course.constant(1)) }
        day.backdrop.map { Play.opacity($0.layer, Course.backdropToMonth) }

        month.title.map { Play.opacity($0.layer, Course.titleToMonth) }
        day.digits.map {
            Play.translationY($0.layer, down)
            Play.opacity($0.layer, Course.stripHandsOver)
        }
        month.kept.map {
            Play.translationY($0.layer, Course.rowToMonth.map { -Double(shift) * (1 - $0) })
            Play.opacity($0.layer, Course.rowTakesOver)
        }
        month.above.map {
            Play.translationY($0.layer, Course.aboveToMonth.map { -$0 })
            Play.opacity($0.layer, Course.aboveToMonthShare)
        }
        month.below.map { Play.translationY($0.layer, below) }
        day.body.map {
            Play.translationY($0.layer, Course.bodyToMonth)
            Play.opacity($0.layer, Course.bodyToMonthShare)
        }
        day.lower.map {
            Play.translationY($0.layer, Course.bodyToMonth)
            Play.opacity($0.layer, Course.dateToMonthShare)
        }
    }

    /// `distance`, made longer when it does not reach `limit` by the end.
    static func scaled(_ distance: [Double], toReach limit: CGFloat) -> [Double] {
        let reach = distance.last ?? 0
        let factor = reach > 0 ? max(1, Double(limit) / reach) : 1
        return distance.map { $0 * factor }
    }

    /// `distance`, made longer when it starts nearer than `limit`.
    static func scaled(_ distance: [Double], toStartAt limit: CGFloat) -> [Double] {
        let start = distance.first ?? 0
        let factor = start > 0 ? max(1, Double(limit) / start) : 1
        return distance.map { $0 * factor }
    }
}
#endif
