/// A calendar day without a zone, as the number of days since 1970-01-01, so that a scroll position, a column and a
/// difference of days are plain arithmetic. The shared layer writes days as `YYYY-MM-DD` (`key`).
struct CalDay: Hashable, Comparable, Sendable {

    // MARK: - Properties
    let number: Int

    // MARK: - Init
    init(_ number: Int) {
        self.number = number
    }

    init(year: Int, month: Int, day: Int) {
        // Days of the proleptic Gregorian calendar, counted in years that start in March so that a leap day is last.
        let shiftedYear = month <= 2 ? year - 1 : year
        let era = shiftedYear.floorDivided(by: 400)
        let yearOfEra = shiftedYear - era * 400
        let dayOfYear = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + day - 1
        number = era * 146_097 + yearOfEra * 365 + yearOfEra / 4 - yearOfEra / 100 + dayOfYear - 719_468
    }

    /// Reads `YYYY-MM-DD`; nil for text that is no day.
    init?(key: String) {
        let parts = key.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, (1...12).contains(parts[1]), (1...31).contains(parts[2]) else { return nil }
        self.init(year: parts[0], month: parts[1], day: parts[2])
    }

    static func < (first: CalDay, second: CalDay) -> Bool { first.number < second.number }

    static func + (day: CalDay, days: Int) -> CalDay { CalDay(day.number + days) }

    static func - (first: CalDay, second: CalDay) -> Int { first.number - second.number }
}

// MARK: - Parts
extension CalDay {

    struct Parts: Equatable {

        let year: Int
        let month: Int
        let day: Int
    }

    var parts: Parts {
        let shifted = number + 719_468
        let era = shifted.floorDivided(by: 146_097)
        let dayOfEra = shifted - era * 146_097
        let yearOfEra = (dayOfEra - dayOfEra / 1460 + dayOfEra / 36_524 - dayOfEra / 146_096) / 365
        let dayOfYear = dayOfEra - (365 * yearOfEra + yearOfEra / 4 - yearOfEra / 100)
        let monthIndex = (5 * dayOfYear + 2) / 153
        let month = monthIndex < 10 ? monthIndex + 3 : monthIndex - 9
        return Parts(
            year: yearOfEra + era * 400 + (month <= 2 ? 1 : 0),
            month: month,
            day: dayOfYear - (153 * monthIndex + 2) / 5 + 1
        )
    }

    var key: String {
        let parts = parts
        let year = String(parts.year)
        return String(repeating: "0", count: max(4 - year.count, 0)) + year
            + "-" + Self.twoDigits(parts.month) + "-" + Self.twoDigits(parts.day)
    }

    /// 1 for Monday up to 7 for Sunday.
    var weekday: Int { (number + 3).floorRemainder(by: 7) + 1 }

    var isWeekend: Bool { weekday >= 6 }

    private static func twoDigits(_ value: Int) -> String { value < 10 ? "0\(value)" : "\(value)" }
}

// MARK: - Weeks and months
extension CalDay {

    /// The Monday of the week this day is in.
    var monday: CalDay { self + (1 - weekday) }

    var firstOfMonth: CalDay { self + (1 - parts.day) }

    var monthLength: Int { firstOfMonth.adding(months: 1) - firstOfMonth }

    /// The same day of the month `months` away, or that month's last day when it is shorter.
    func adding(months: Int) -> CalDay {
        let parts = parts
        let total = parts.year * 12 + parts.month - 1 + months
        let year = total.floorDivided(by: 12)
        let month = total - year * 12 + 1
        let first = CalDay(year: year, month: month, day: 1)
        let next = month == 12 ? CalDay(year: year + 1, month: 1, day: 1) : CalDay(year: year, month: month + 1, day: 1)
        return first + (min(parts.day, next - first) - 1)
    }

    func isSameMonth(as other: CalDay) -> Bool {
        let (mine, theirs) = (parts, other.parts)
        return mine.year == theirs.year && mine.month == theirs.month
    }

    /// The first and the last day the shared calendar loads around this day: the six weeks of its month and a week on
    /// each side.
    var loadedWindow: ClosedRange<CalDay> {
        let grid = firstOfMonth.monday
        return (grid + -7)...(grid + 49)
    }
}

// MARK: - Arithmetic
extension Int {

    func floorDivided(by divisor: Int) -> Int {
        let quotient = self / divisor
        return self % divisor < 0 ? quotient - 1 : quotient
    }

    func floorRemainder(by divisor: Int) -> Int { self - floorDivided(by: divisor) * divisor }
}
