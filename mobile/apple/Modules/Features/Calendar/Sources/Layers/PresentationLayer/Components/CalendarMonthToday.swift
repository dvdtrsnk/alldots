import SwiftUI

/// What Today does in the month view: opens today when its number is on the screen, and otherwise scrolls to
/// today's week, with its month at the top when the week is then on the screen and in the middle of the screen
/// otherwise, as a zoomed month may not show its later weeks.
@MainActor
enum CalendarMonthToday {

    // MARK: - Properties
    /// How much of a week shows its day's number.
    static let numberHeight: CGFloat = CalendarMonthCell.digitTop + CalendarMonthCell.digitSize

    // MARK: - Methods
    /// Whether today's number is on the screen: its week, where it lies (`week`, nil while it is not laid out), shows
    /// its top within the scroll (`viewport`) and above the bars over the scroll's bottom (`bottomInset`).
    static func isShown(week: CGRect?, viewport: CGRect, bottomInset: CGFloat) -> Bool {
        guard let week else { return false }
        return week.minY >= viewport.minY - 1 && week.minY + numberHeight <= viewport.maxY - bottomInset
    }

    /// Whether week `index` of a month shows its numbers with the month at the top of a scroll whose visible part
    /// is `room` tall.
    static func fitsBelowMonthTop(index: Int, rowHeight: CGFloat, room: CGFloat) -> Bool {
        CGFloat(index) * rowHeight + numberHeight <= room
    }
}

/// Reports where today's week is while it is laid out, and nil once the scroll lets it go.
struct CalendarTodayWeekFrame: ViewModifier {

    let isToday: Bool
    let onChange: (CGRect?) -> Void

    func body(content: Content) -> some View {
        if isToday {
            content
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { onChange($0) }
                .onDisappear { onChange(nil) }
        } else {
            content
        }
    }
}
