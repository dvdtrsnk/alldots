import CoreKit
import DesignSystem
import SwiftUI

// MARK: - Style
extension HabitMark {

    /// The fill of a day.
    var fill: Color {
        switch self {
        case .done: Color.green
        case .skipped: Color.gray.opacity(0.4)
        case .missed: Color.red.opacity(0.35)
        case .pending: Color.clear
        }
    }

    /// An open day has no fill, only an outline in the accent color.
    var outline: Color? {
        self == .pending ? Theme.Colors.appAccent : nil
    }

    var name: String {
        switch self {
        case .done: String(localized: "habits.mark.done", bundle: .module)
        case .skipped: String(localized: "habits.mark.skipped", bundle: .module)
        case .missed: String(localized: "habits.mark.missed", bundle: .module)
        case .pending: String(localized: "habits.mark.pending", bundle: .module)
        }
    }
}

// MARK: - Cell
extension HabitCalendar.Cell {

    /// `Thursday, December 3, 2026 · Done`.
    var summary: String {
        let state = mark?.name ?? String(localized: "habits.day.unscheduled", bundle: .module)
        return "\(HabitFormatting.longDay(date)) \u{00B7} \(state)"
    }
}

/// One day as a rounded square; a day the schedule does not give is a faint one.
struct HabitSquare: View {

    let mark: HabitMark?
    let size: CGFloat

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: size / 4, style: .continuous)
        shape
            .fill(mark?.fill ?? Color.primary.opacity(0.06))
            .overlay { if let outline = mark?.outline { shape.strokeBorder(outline, lineWidth: 1.5) } }
            .frame(width: size, height: size)
    }
}
