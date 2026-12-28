import CoreKit

/// The way up and down the levels of the axis with the keyboard: from a day to its month and its year, and back down to
/// the month and the day the person came from. A period they were not in opens on today's month or day when it holds
/// today and on its first one otherwise.
struct JournalPath: Equatable {

    // MARK: - Properties
    private var day: String?
    private var month: String?

    // MARK: - Methods
    /// Remembers the period the diary shows.
    mutating func follow(_ selection: JournalSelection) {
        switch selection.kind {
        case .day:
            day = selection.start
            month = Self.month(of: selection.start)
        case .month:
            month = selection.start
        case .week, .quarter, .year: break
        }
    }

    /// The period one level above `selection`; nil above a year.
    func longer(than selection: JournalSelection) -> JournalSelection? {
        switch selection.kind {
        case .day, .week: JournalSelection(kind: .month, start: Self.month(of: selection.start))
        case .month, .quarter: JournalSelection(kind: .year, start: "\(selection.start.prefix(4))-01-01")
        case .year: nil
        }
    }

    /// The period one level below `selection`; nil below a day.
    func shorter(than selection: JournalSelection, today: String) -> JournalSelection? {
        switch selection.kind {
        case .day, .week: return nil
        case .month, .quarter:
            let start = [day, today].compactMap(\.self).first { $0.hasPrefix(selection.start.prefix(7)) }
            return JournalSelection(kind: .day, start: start ?? selection.start)
        case .year:
            let months = [month, Self.month(of: today)].compactMap(\.self)
            let start = months.first { $0.hasPrefix(selection.start.prefix(4)) }
            return JournalSelection(kind: .month, start: start ?? selection.start)
        }
    }

    private static func month(of day: String) -> String { "\(day.prefix(7))-01" }
}
