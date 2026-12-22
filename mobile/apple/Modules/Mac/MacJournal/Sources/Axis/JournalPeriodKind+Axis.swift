import CoreKit
import Foundation

// MARK: - Sizes
extension JournalPeriodKind {

    /// The width of a period on its row of the axis.
    var cellWidth: CGFloat {
        switch self {
        case .year: 80
        case .quarter, .month: 64
        case .week, .day: 62
        }
    }

    /// The height of the row.
    var rowHeight: CGFloat {
        switch self {
        case .year: 32
        case .quarter, .month, .week: 27
        case .day: 30
        }
    }

    var fontSize: CGFloat { self == .year ? 17 : 13 }

    /// The average length of the period, in days.
    var typicalSpan: Double {
        switch self {
        case .year: 365.25
        case .quarter: 91.31
        case .month: 30.44
        case .week: 7
        case .day: 1
        }
    }
}

// MARK: - Levels
extension JournalPeriodKind {

    /// The kinds the axis shows, from the row at the top to the one at the bottom.
    static let axisLevels: [JournalPeriodKind] = [.year, .month, .day]

    /// How long the period is, from a day (0) to a year (4).
    var level: Int {
        switch self {
        case .day: 0
        case .week: 1
        case .month: 2
        case .quarter: 3
        case .year: 4
        }
    }

    var name: String {
        switch self {
        case .year: "year"
        case .quarter: "quarter"
        case .month: "month"
        case .week: "week"
        case .day: "day"
        }
    }
}

// MARK: - Cells
@MainActor
extension JournalAxisCell {

    /// What the axis writes for the period: `2026`, `Pro`, `Po 21`.
    var title: String {
        switch kind {
        case .year, .quarter: String(year)
        case .month: JournalDates.monthShort(month)
        case .week, .day: "\(JournalDates.weekdayShort(weekday)) \(day)"
        }
    }

    var isWeekend: Bool { kind == .day && weekday > 5 }

    var selection: JournalSelection { JournalSelection(kind: kind, start: start) }

    var identifier: String { "\(MacJournalIdentifiers.axisCellPrefix)\(kind.name).\(start)" }
}
