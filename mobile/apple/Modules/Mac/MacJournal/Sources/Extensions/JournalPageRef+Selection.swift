import CoreKit
import Foundation

// MARK: - Selection
extension JournalPageRef {

    /// The period the diary selects to show this page: the period itself, for a week the month that holds its
    /// Thursday, as ISO 8601 counts weeks to years, and for a quarter its year, which list them. Nil for a period that
    /// is not written the way the server writes it (`2026`, `2026-Q4`, `2026-10`, `2026-W42`, `2026-10-16`).
    var selection: JournalSelection? {
        let parts = period.split(separator: "-")
        guard let year = parts.first.flatMap({ Int($0) }), parts.count == kind.keyParts else { return nil }
        switch kind {
        case .day: return JournalDay.epochDay(period).map { _ in JournalSelection(kind: .day, start: period) }
        case .month: return JournalSelection(kind: .month, start: "\(period)-01")
        case .quarter, .year: return JournalSelection(kind: .year, start: String(format: "%04d-01-01", year))
        case .week:
            guard let week = Int(parts[1].dropFirst()) else { return nil }
            // The fourth of January is always in the first week; 1970-01-01 was a Thursday.
            let fourth = JournalDay.epochDay(year: year, month: 1, day: 4)
            let thursday = fourth - (fourth + 3) % 7 + 3 + (week - 1) * 7
            return JournalSelection(kind: .month, start: "\(JournalDay.day(at: Double(thursday)).prefix(7))-01")
        }
    }

    /// The page of the selected period.
    init(_ selection: JournalSelection) {
        let length = switch selection.kind {
        case .year, .quarter: 4
        case .month: 7
        case .week, .day: 10
        }
        self.init(kind: selection.kind, period: String(selection.start.prefix(length)))
    }
}

// MARK: - Keys
private extension JournalPeriodKind {

    /// How many parts, joined by dashes, the key of a period of this kind has.
    var keyParts: Int {
        switch self {
        case .year: 1
        case .quarter, .month, .week: 2
        case .day: 3
        }
    }
}
