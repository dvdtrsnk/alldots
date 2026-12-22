import CoreKit

/// One item of a run of days (a week of the month, the all-day row of a week, one day), on its line.
struct CalendarBar: Equatable {

    let item: CalendarItem
    /// The first and the last column of the run it covers, 0 for the first day.
    let columns: ClosedRange<Int>
    let lane: Int
    /// Whether the item began before the run and goes on after it.
    let continuesBefore: Bool
    let continuesAfter: Bool
}

/// The items of a run of days put on lines: what lasts several days first, the earliest and then the longest on top,
/// each on the first line free on all of its days, then the items of one day under them in order.
struct CalendarLanes: Equatable {

    // MARK: - Properties
    let bars: [CalendarBar]
    let laneCount: Int

    // MARK: - Init
    /// `days` are the items of each day of the run, which begins on `first`.
    init(first: CalDay, days: [[CalendarItem]]) {
        var spans: [Placed] = []
        var singles: [Placed] = []
        var seen: Set<String> = []
        for (column, items) in days.enumerated() {
            for item in items where seen.insert(item.key).inserted {
                let placed = Placed(item: item, column: column, first: first, count: days.count)
                if placed.isSpan { spans.append(placed) } else { singles.append(placed) }
            }
        }
        spans.sort(by: Placed.comesFirst)
        singles.sort(by: Placed.comesFirst)
        var taken: [Set<Int>] = Array(repeating: [], count: days.count)
        var bars: [CalendarBar] = []
        for placed in spans + singles {
            var lane = 0
            while placed.columns.contains(where: { taken[$0].contains(lane) }) { lane += 1 }
            for column in placed.columns { taken[column].insert(lane) }
            bars.append(CalendarBar(
                item: placed.item,
                columns: placed.columns,
                lane: lane,
                continuesBefore: placed.continuesBefore,
                continuesAfter: placed.continuesAfter
            ))
        }
        self.bars = bars
        laneCount = (taken.compactMap { $0.max() }.max() ?? -1) + 1
    }

    // MARK: - Methods
    /// The bars that show on `lines` lines and how many each of `columns` days leaves out. A day that leaves some out
    /// says so on its last line, which a bar gives up on all of its days.
    func fitted(lines: Int, columns: Int) -> (shown: [CalendarBar], hidden: [Int]) {
        var overflows = Array(repeating: false, count: columns)
        for bar in bars where bar.lane >= lines {
            for column in bar.columns { overflows[column] = true }
        }
        var hidden = Array(repeating: 0, count: columns)
        let shown = bars.filter { bar in
            let isShown = bar.lane < lines - 1 || (bar.lane == lines - 1 && !bar.columns.contains { overflows[$0] })
            if !isShown { for column in bar.columns { hidden[column] += 1 } }
            return isShown
        }
        return (shown, hidden)
    }
}

// MARK: - Order
private extension CalendarLanes {

    struct Placed {

        let item: CalendarItem
        let columns: ClosedRange<Int>
        let continuesBefore: Bool
        let continuesAfter: Bool

        init(item: CalendarItem, column: Int, first: CalDay, count: Int) {
            self.item = item
            // A timed event past midnight is one line on the day it starts.
            let start = item.firstDay.map { $0 - first } ?? column
            let end = item.allDay ? item.lastDay.map { $0 - first } ?? column : column
            columns = column...min(max(end, column), count - 1)
            continuesBefore = item.allDay && start < column
            continuesAfter = item.allDay && end > count - 1
        }

        var isSpan: Bool { columns.count > 1 || continuesBefore || continuesAfter }

        static func comesFirst(_ one: Placed, _ other: Placed) -> Bool {
            if one.columns.lowerBound != other.columns.lowerBound {
                return one.columns.lowerBound < other.columns.lowerBound
            }
            if one.columns.count != other.columns.count { return one.columns.count > other.columns.count }
            return one.item.comesBefore(other.item)
        }
    }
}

// MARK: - Order in a day
extension CalendarItem {

    /// How the items of one day follow each other in a list: the events of the whole day, what has a time by its time,
    /// the tasks without one, and last what is done or only tells of a day that is over.
    func comesBefore(_ other: CalendarItem) -> Bool {
        if rank != other.rank { return rank < other.rank }
        let (start, otherStart) = (startMinutes ?? 0, other.startMinutes ?? 0)
        return start == otherStart ? key < other.key : start < otherStart
    }

    private var rank: Int {
        switch kind {
        case .holiday: 0
        case .birthday: 2
        case .event: allDay ? 1 : 3
        case .task, .trace, .sleep: taskRank
        }
    }

    private var taskRank: Int {
        if isClosed || isGhost { return 5 }
        return allDay ? 4 : 3
    }
}
