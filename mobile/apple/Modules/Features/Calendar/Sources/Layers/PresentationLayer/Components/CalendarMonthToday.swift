import SwiftUI

/// What Today does in the month view: opens today when its number is on the screen, and otherwise scrolls today's
/// week to the top of the months, under the title.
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
