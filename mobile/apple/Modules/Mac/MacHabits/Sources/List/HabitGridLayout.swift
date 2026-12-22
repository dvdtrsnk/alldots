import CoreGraphics
import CoreKit

/// How the columns of the list share its width: the names keep a readable width, the numbers give way in a narrow
/// place, and the rest is filled with days.
struct HabitGridLayout: Equatable {

    // MARK: - Constants
    static let cell: CGFloat = 22
    static let square: CGFloat = 15
    /// The gap before each Monday, which tells the weeks apart.
    static let weekGap: CGFloat = 7
    static let check: CGFloat = 34
    static let number: CGFloat = 62
    /// Beside the last column, inside the fill of a line.
    static let trailing: CGFloat = 10
    private static let days = 7...42

    // MARK: - Properties
    let name: CGFloat
    let dayCount: Int
    /// Whether the longest streak and the success rate have columns.
    let showsNumbers: Bool

    // MARK: - Init
    init(width: CGFloat) {
        showsNumbers = width >= 560
        let numbers = Self.number * (showsNumbers ? 3 : 1)
        let free = width - Self.check - numbers - Self.trailing
        let leastName: CGFloat = free >= 520 ? 220 : 150
        let weeks = (free - leastName - Self.weekGap) / (7 * Self.cell + Self.weekGap)
        dayCount = min(max(Int(weeks * 7), Self.days.lowerBound), Self.days.upperBound)
        let used = CGFloat(dayCount) * Self.cell + CGFloat((dayCount + 6) / 7) * Self.weekGap
        name = max(free - used, 90)
    }
}

// MARK: - Sections
/// The habits as the list groups them.
struct HabitSections: Equatable {

    /// Running habits that have a day to do today or an occurrence still open.
    let today: [HabitRow]
    let running: [HabitRow]
    let ended: [HabitRow]

    init(_ habits: [HabitRow]) {
        let isForToday = { (habit: HabitRow) in habit.todayMark != nil || habit.openDay != nil }
        today = habits.filter { !$0.ended && isForToday($0) }
        running = habits.filter { !$0.ended && !isForToday($0) }
        ended = habits.filter(\.ended)
    }

    var doneToday: Int { today.count { $0.todayMark == .done } }
    /// The rows in the order they show.
    var ids: [String] { (today + running + ended).map(\.id) }
}
