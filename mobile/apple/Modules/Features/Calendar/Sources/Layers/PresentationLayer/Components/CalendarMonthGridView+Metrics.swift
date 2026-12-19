#if os(iOS)
import SwiftUI

extension CalendarMonthGridView {

    /// The month whose weeks are at the top of the screen.
    var topMonth: String? {
        let line = contentOffset.y + 1
        let index = tops.lastIndex { $0 + Self.labelHeight <= line } ?? tops.indices.first
        guard let index else { return nil }
        return months[index]
    }

    // MARK: - Constants
    /// Months laid out on each side of the one they were laid out for; laid out again when the screen nears an end.
    static let monthsAround = 18
    /// The height of a month's short name above its first week.
    static let labelHeight: CGFloat = 34
    /// How far beyond the screen the weeks are laid out, so a quick scroll finds them ready.
    static let buffer: CGFloat = 200
}
#endif
