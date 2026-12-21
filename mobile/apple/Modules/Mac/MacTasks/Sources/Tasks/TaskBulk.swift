import CoreKit

/// What changes several tasks at once: the actions of one gesture, which one undo takes back.
enum TaskBulk {

    /// Finishes every open one of `rows`, or opens them all again when none is open.
    static func toggleDone(_ rows: [TaskRow]) -> [TasksAction] {
        let open = rows.filter { !$0.done && !$0.skipped }
        return (open.isEmpty ? rows : open).map { .toggleDone(taskId: $0.id) }
    }

    /// Marks every one of `rows` as important, or none when all are.
    static func toggleFlag(_ rows: [TaskRow]) -> [TasksAction] {
        let flagged = !rows.allSatisfy(\.flagged)
        return rows.filter { $0.flagged != flagged }.map { .flag(taskId: $0.id, flagged: flagged) }
    }

    static func skip(_ rows: [TaskRow]) -> [TasksAction] {
        rows.filter { !$0.skipped }.map { .skip(taskId: $0.id) }
    }

    /// Moves `rows` to `day`, each with the times it has; a task without a day has none.
    static func move(_ rows: [TaskRow], to day: String?) -> [TasksAction] {
        rows.map {
            .reschedule(
                taskId: $0.id,
                date: day,
                timeFrom: day == nil ? nil : $0.timeFrom,
                timeTo: day == nil ? nil : $0.timeTo
            )
        }
    }

    // MARK: - Schedule
    /// The day and the times all of `rows` have; what differs is left out.
    static func commonSchedule(of rows: [TaskRow]) -> TaskSchedule {
        func common(_ value: KeyPath<TaskRow, String?>) -> String? {
            let values = Set(rows.map { $0[keyPath: value] })
            return values.count == 1 ? values.first ?? nil : nil
        }
        return TaskSchedule(date: common(\.date), timeFrom: common(\.timeFrom), timeTo: common(\.timeTo))
    }

    /// Writes to `rows` what changed between `old`, what they have in common, and `new`: a new day leaves each task its
    /// times, and a new time leaves each its day.
    static func reschedule(_ rows: [TaskRow], from old: TaskSchedule, to new: TaskSchedule) -> [TasksAction] {
        if new.date == nil || new.date != old.date { return move(rows, to: new.date) }
        return rows.map {
            .reschedule(taskId: $0.id, date: $0.date, timeFrom: new.timeFrom, timeTo: new.timeTo)
        }
    }

    // MARK: - Tree
    /// `ids` with the tasks shown below them in `groups`, which move along.
    static func withSubtasks(_ ids: Set<String>, in groups: [TaskGroup]) -> Set<String> {
        var found = ids
        for group in groups {
            var depth: Int?
            for row in group.rows {
                if let above = depth, row.depth > above {
                    found.insert(row.id)
                } else {
                    depth = ids.contains(row.id) ? row.depth : nil
                }
            }
        }
        return found
    }
}
