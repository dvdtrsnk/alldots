import SwiftUI

/// Where the places a change of zoom moves between were last laid out, in the calendar's zoom space: the selected
/// day's digits in the day's week strip and in the month's grid, the month's row of that day, and the small months
/// of the selected year. The views write them as they are laid out, outside SwiftUI's state, and a change of zoom
/// reads them when it begins.
@MainActor
final class CalendarZoomMeasures {

    // MARK: - Properties
    var stripDay: CGRect?
    var monthDay: CGRect?
    var monthRow: CGRect?
    /// Which week of its month `monthRow` is.
    var monthRowIndex = 0
    var monthFrames: [Int: CGRect] = [:]
    /// The day's header and its week strip, which ride on the month's row in a change between them.
    var dayHeader: CGRect?
    var dayStrip: CGRect?
    /// The month view's large name, and its row of weekday initials, which a change to or from a day moves apart.
    var monthTitle: CGRect?
    var monthLetters: CGRect?
    /// The height of the month view's header, known from a hidden copy before a month is first shown.
    var monthHeaderHeight: CGFloat?
}

// MARK: - Measuring
extension View {

    /// Hands this view's frame in the calendar's zoom space to `report` whenever it changes, when `isMeasured`. Only
    /// the measured view observes its geometry; the others carry nothing.
    func measuresZoomFrame(if isMeasured: Bool, _ report: @escaping (CGRect) -> Void) -> some View {
        modifier(CalendarZoomMeasure(isMeasured: isMeasured, report: report))
    }
}

/// Measures a view's frame in the calendar's zoom space, when it is asked to and the calendar collects measures.
private struct CalendarZoomMeasure: ViewModifier {

    let isMeasured: Bool
    let report: (CGRect) -> Void
    @Environment(\.calendarZoomMeasures)
    private var measures

    func body(content: Content) -> some View {
        content.background {
            if isMeasured, measures != nil {
                Color.clear.onGeometryChange(
                    for: CGRect.self,
                    of: { $0.frame(in: .named(CalendarZoomTransition.space)) },
                    action: report
                )
            }
        }
    }
}

// MARK: - Environment
extension EnvironmentValues {

    /// Where the calendar's views write the places a change of zoom moves between.
    @Entry var calendarZoomMeasures = CalendarZoomMeasures?.none
}

// MARK: - Top of the screen
extension EnvironmentValues {

    /// How far the calendar's own place lies below the top of the screen, measured on the view that does not move in a
    /// change of zoom; the day view's own measure moves with the change.
    @Entry var calendarTopBarsHeight: CGFloat = 0
}
