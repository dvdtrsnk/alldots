import CoreKit
import Foundation

/// The periods of one row on the time line: where each starts and ends, in days since 1970. The rows of the axis show
/// one moment, each at its own scale, so a moment is what they agree on.
struct JournalAxisTrack: Equatable {

    // MARK: - Properties
    let starts: [Double]
    let ends: [Double]

    // MARK: - Init
    init(row: JournalAxisRow) {
        let starts = row.cells.map { Double(JournalDay.epochDay(year: $0.year, month: $0.month, day: $0.day)) }
        self.starts = starts
        ends = starts.indices.map { index in
            index + 1 < starts.count ? starts[index + 1] : starts[index] + row.kind.typicalSpan
        }
    }

    // MARK: - Moments
    var bounds: ClosedRange<Double>? {
        guard let first = starts.first, let last = ends.last, first < last else { return nil }
        return first...last
    }

    /// The middle of the period at `index`.
    func middle(of index: Int) -> Double {
        (starts[index] + ends[index]) / 2
    }

    /// The moment at `position` in periods, the inverse of `position(of:)`.
    func moment(at position: Double) -> Double {
        guard !starts.isEmpty else { return 0 }
        let index = min(max(Int(position.rounded(.down)), 0), starts.count - 1)
        return starts[index] + (position - Double(index)) * (ends[index] - starts[index])
    }

    /// The position of `moment` in periods: 3.5 is the middle of the fourth one.
    func position(of moment: Double) -> Double {
        guard !starts.isEmpty else { return 0 }
        let index = index(at: moment)
        return Double(index) + (moment - starts[index]) / max(ends[index] - starts[index], 1)
    }

    /// The period that holds `moment`, the nearest one for a moment outside the row.
    func index(at moment: Double) -> Int {
        var low = 0
        var high = max(starts.count - 1, 0)
        while low < high {
            let middle = (low + high + 1) / 2
            if starts[middle] <= moment { low = middle } else { high = middle - 1 }
        }
        return low
    }
}

/// The arithmetic between a day `YYYY-MM-DD` and the days since 1970. The rows count some two thousand days each time
/// their windows move, in the middle of a scroll, which a date formatter for each would stall.
enum JournalDay {

    /// Days since 1970-01-01 of a date of the proleptic Gregorian calendar.
    static func epochDay(year: Int, month: Int, day: Int) -> Int {
        let shifted = month <= 2 ? year - 1 : year
        let era = (shifted >= 0 ? shifted : shifted - 399) / 400
        let yearOfEra = shifted - era * 400
        let dayOfYear = (153 * ((month + 9) % 12) + 2) / 5 + day - 1
        let dayOfEra = yearOfEra * 365 + yearOfEra / 4 - yearOfEra / 100 + dayOfYear
        return era * 146_097 + dayOfEra - 719_468
    }

    static func epochDay(_ day: String) -> Double? {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return Double(epochDay(year: parts[0], month: parts[1], day: parts[2]))
    }

    /// The day `moment` falls in.
    static func day(at moment: Double) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let date = Date(timeIntervalSince1970: moment.rounded(.down) * 86_400)
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 1970, parts.month ?? 1, parts.day ?? 1)
    }
}

/// A row in brief: its window (consecutive periods, so the first one and their count) and the cells that stand out,
/// the only ones that a change of the selection or of today changes.
struct JournalAxisRowSignature: Equatable {

    // MARK: - Properties
    let kind: JournalPeriodKind
    let first: String?
    let count: Int
    let current: Int?
    let today: Int?

    // MARK: - Init
    init(row: JournalAxisRow) {
        kind = row.kind
        first = row.cells.first?.start
        count = row.cells.count
        current = row.cells.firstIndex(where: \.current)
        today = row.cells.firstIndex(where: \.today)
    }

    // MARK: - Window
    func hasWindow(of other: Self) -> Bool {
        kind == other.kind && first == other.first && count == other.count
    }
}
