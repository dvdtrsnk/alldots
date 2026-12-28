import Foundation

/// How the numbers of a habit read.
enum HabitFormatting {

    /// A share from 0 to 1 as a whole percentage in the person's locale, `-` before any day is judged.
    static func percent(_ share: Double?, locale: Locale = .current) -> String {
        guard let share else { return "–" }
        let formatter = NumberFormatter()
        formatter.numberStyle = .percent
        formatter.maximumFractionDigits = 0
        formatter.locale = locale
        return formatter.string(from: NSNumber(value: share)) ?? "–"
    }
}
